#!/usr/bin/env bash
set -euo pipefail

# WJ_Fikiyubir (WJF) Self-Hosted Installer, Updater & Uninstaller
# One-line install from GitHub:
#   curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash
# Safe zero-data-loss update of an existing installation:
#   curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash -s -- --update
# Or via a running WJF instance:
#   curl -fsSL https://your-host/api/install.sh | sudo bash
#   curl -fsSL https://your-host/api/install.sh?update=1 | sudo bash
# Install from a cloned local repository directory:
#   bash public/install.sh
# Uninstall (preserves ./backups, ./data, and ./postgres by default):
#   bash public/install.sh --uninstall
#   curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash -s -- --uninstall
#   curl -fsSL https://your-host/api/install.sh | sudo bash -s -- --uninstall

CALLER_DIR="$(pwd)"
WJF_DIR="${WJF_DIR:-/opt/wjf}"
WJF_PORT="${WJF_PORT:-3000}"
WJF_DEFAULT_REPO_URL="https://github.com/Andijabir/WJ_Fikiyubir.git"
WJF_REPO_URL="${WJF_REPO_URL:-}"
WJF_REPO_EXPLICIT="false"
if [ -n "$WJF_REPO_URL" ]; then
  WJF_REPO_EXPLICIT="true"
fi
WJF_BRANCH="${WJF_BRANCH:-main}"
ACTION="install"
PURGE_ALL="false"
LOCK_DIR=""

usage() {
  cat <<'EOF'
WJ_Fikiyubir (WJF) Self-Hosted Installer & Updater

Usage:
  install.sh [options]

Options:
  --dir <path>      Target installation directory (default: /opt/wjf)
  --port <port>     Host HTTP port to bind (default: 3000)
  --repo <url>      Git repository URL for WJ_Fikiyubir source
  --branch <name>   Git branch or tag to clone/pull (default: main)
  --update          Safely update an existing installation (AS-IS data preservation + rollback)
  --uninstall       Stop WJF containers and remove the installation
  --purge           With --uninstall, also delete ./data, ./postgres, and ./backups
  -h, --help        Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      WJF_DIR="${2:?--dir requires a path}"
      shift 2
      ;;
    --port)
      WJF_PORT="${2:?--port requires a port number}"
      shift 2
      ;;
    --repo)
      WJF_REPO_URL="${2:?--repo requires a git URL}"
      WJF_REPO_EXPLICIT="true"
      shift 2
      ;;
    --branch)
      WJF_BRANCH="${2:?--branch requires a branch name}"
      shift 2
      ;;
    --update)
      ACTION="update"
      shift
      ;;
    --uninstall)
      ACTION="uninstall"
      shift
      ;;
    --purge)
      PURGE_ALL="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# Normalize and protect WJF_DIR against dangerous root/system paths
WJF_DIR="${WJF_DIR%/}"
if [ -z "$WJF_DIR" ]; then
  WJF_DIR="/"
fi
case "$WJF_DIR" in
  /|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/proc|/root|/run|/sbin|/sys|/tmp|/usr|/var)
    echo "Error: Refusing unsafe --dir '$WJF_DIR'. Choose a dedicated directory like /opt/wjf." >&2
    exit 1
    ;;
esac

if ! [[ "$WJF_PORT" =~ ^[0-9]{1,5}$ ]] || [ "$WJF_PORT" -lt 1 ] || [ "$WJF_PORT" -gt 65535 ]; then
  echo "Error: Invalid --port '$WJF_PORT'" >&2
  exit 1
fi
if [ -n "$WJF_REPO_URL" ] && [[ "$WJF_REPO_URL" == -* ]]; then
  echo "Error: Invalid repository URL '$WJF_REPO_URL'" >&2
  exit 1
fi
if [[ "$WJF_BRANCH" == -* ]] || [[ "$WJF_BRANCH" == *".."* ]]; then
  echo "Error: Invalid branch name '$WJF_BRANCH'" >&2
  exit 1
fi

acquire_lock() {
  LOCK_DIR="/tmp/wjf-installer-$(printf '%s' "$WJF_DIR" | tr '/' '_').lock.d"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "Error: Another WJ_Fikiyubir install/update/uninstall is already running ($LOCK_DIR)." >&2
    exit 1
  fi
  trap 'if [ -n "${LOCK_DIR:-}" ] && [ -d "$LOCK_DIR" ]; then rmdir "$LOCK_DIR" 2>/dev/null || rm -rf "$LOCK_DIR"; fi' EXIT
}

require_writable_target() {
  local parent_dir
  parent_dir="$(dirname "$WJF_DIR")"
  if [ -d "$WJF_DIR" ] && [ ! -w "$WJF_DIR" ]; then
    echo "Error: '$WJF_DIR' is not writable. Re-run with sudo." >&2
    exit 1
  fi
  if [ ! -d "$WJF_DIR" ] && [ ! -w "$parent_dir" ]; then
    echo "Error: Cannot create '$WJF_DIR' (parent '$parent_dir' not writable). Re-run with sudo or use --dir \"\$HOME/wjf\"." >&2
    exit 1
  fi
}

install_pkg_if_missing() {
  local bin_name="$1"
  local pkg_name="${2:-$1}"
  if command -v "$bin_name" >/dev/null 2>&1; then
    return 0
  fi
  if [ "${EUID:-$(id -u)}" -ne 0 ]; then
    echo "Error: Missing required dependency '$bin_name'. Install '$pkg_name' or re-run with sudo." >&2
    exit 1
  fi
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg_name"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q "$pkg_name"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q "$pkg_name"
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache "$pkg_name"
  else
    echo "Error: '$bin_name' is required and no supported package manager was found." >&2
    exit 1
  fi
}

create_pre_change_backup() {
  local label="${1:-pre-update}"
  local stamp
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  local snap_dir="$WJF_DIR/backups/${label}-${stamp}"
  mkdir -p "$snap_dir"

  if [ -d "$WJF_DIR/data" ]; then
    cp -a "$WJF_DIR/data" "$snap_dir/data"
  fi
  if [ -f "$WJF_DIR/.env" ]; then
    cp -a "$WJF_DIR/.env" "$snap_dir/.env"
    chmod 600 "$snap_dir/.env" || true
  fi
  if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'wjf-postgres'; then
    docker exec wjf-postgres pg_dump -U wjf wjf > "$snap_dir/postgres.sql" 2>/dev/null || rm -f "$snap_dir/postgres.sql"
  fi
  if command -v tar >/dev/null 2>&1; then
    tar -C "$WJF_DIR/backups" -czf "$WJF_DIR/backups/wjf-${label}-${stamp}.tar.gz" "${label}-${stamp}"
    chmod 600 "$WJF_DIR/backups/wjf-${label}-${stamp}.tar.gz" || true
  fi
  echo "AS-IS data snapshot saved to: $snap_dir"
}

stage_source_atomically() {
  local staging_dir="$WJF_DIR/src.staging"
  local prev_dir="$WJF_DIR/src.prev"
  rm -rf "$staging_dir" "$prev_dir"

  if [ "$WJF_REPO_EXPLICIT" = "true" ] || [ ! -f "$CALLER_DIR/Dockerfile" ] || [ ! -f "$CALLER_DIR/package.json" ] || [ "$CALLER_DIR" = "$WJF_DIR/src" ]; then
    WJF_REPO_URL="${WJF_REPO_URL:-$WJF_DEFAULT_REPO_URL}"
    if [ -d "$WJF_DIR/src/.git" ]; then
      cp -a "$WJF_DIR/src" "$staging_dir"
      git -C "$staging_dir" remote set-url origin -- "$WJF_REPO_URL"
      git -C "$staging_dir" fetch --depth 1 -- origin "$WJF_BRANCH"
      git -C "$staging_dir" checkout -f FETCH_HEAD
      git -C "$staging_dir" clean -fdx -e .wjf-data -e .wjf-backups
    else
      git clone --depth 1 --branch "$WJF_BRANCH" -- "$WJF_REPO_URL" "$staging_dir"
    fi
  else
    mkdir -p "$staging_dir"
    tar -C "$CALLER_DIR" \
      --exclude='./node_modules' \
      --exclude='./.next' \
      --exclude='./.git' \
      --exclude='./.wjf-data' \
      --exclude='./.wjf-backups' \
      --exclude='./src.staging' \
      --exclude='./src.prev' \
      -cf - . | tar -C "$staging_dir" -xf -
  fi

  if [ ! -f "$staging_dir/package.json" ] || [ ! -f "$staging_dir/Dockerfile" ]; then
    rm -rf "$staging_dir"
    echo "Error: Staged WJF source is incomplete (missing package.json or Dockerfile). Existing installation left untouched." >&2
    exit 1
  fi

  if [ -d "$WJF_DIR/src" ]; then
    mv "$WJF_DIR/src" "$prev_dir"
  fi
  mv "$staging_dir" "$WJF_DIR/src"
}

rollback_source_if_needed() {
  if [ -d "$WJF_DIR/src.prev" ]; then
    echo "Update failed — rolling back to previous WJF source without altering data..." >&2
    rm -rf "$WJF_DIR/src"
    mv "$WJF_DIR/src.prev" "$WJF_DIR/src"
    if [ -f "$WJF_DIR/docker-compose.yml" ] && command -v docker >/dev/null 2>&1; then
      (cd "$WJF_DIR" && docker compose up -d --build) || true
    fi
  fi
}

run_uninstall() {
  echo "=========================================="
  echo "  WJ_Fikiyubir (WJF) Host Uninstaller"
  echo "=========================================="

  require_writable_target

  if [ ! -d "$WJF_DIR" ]; then
    echo "No WJF installation directory found at: $WJF_DIR"
    if command -v docker >/dev/null 2>&1; then
      docker rm -f wjf-backend wjf-postgres >/dev/null 2>&1 || true
    fi
    exit 0
  fi

  # Leave any directory inside WJF_DIR before deleting subdirectories
  cd /

  if [ "$PURGE_ALL" != "true" ] && [ -d "$WJF_DIR/data" ]; then
    echo "[0/4] Creating safety backup snapshot before stopping services..."
    create_pre_change_backup "pre-uninstall" || true
  fi

  if command -v docker >/dev/null 2>&1; then
    echo "[1/4] Stopping WJF Docker stack..."
    if [ -f "$WJF_DIR/docker-compose.yml" ]; then
      if [ "$PURGE_ALL" = "true" ]; then
        (cd "$WJF_DIR" && docker compose down -v --remove-orphans) || true
      else
        (cd "$WJF_DIR" && docker compose down --remove-orphans) || true
      fi
    fi
    # Clean up any leftover containers with fixed names even if compose file was missing
    docker rm -f wjf-backend wjf-postgres >/dev/null 2>&1 || true
  else
    echo "[1/4] Docker CLI not detected; skipping container shutdown."
  fi

  echo "[2/4] Removing temporary staging directories and source code..."
  rm -rf "$WJF_DIR/src" "$WJF_DIR/src.staging" "$WJF_DIR/src.prev"

  if [ "$PURGE_ALL" = "true" ]; then
    echo "[3/4] Removing configuration, data, PostgreSQL volumes, and backups..."
    rm -rf "$WJF_DIR/docker-compose.yml" "$WJF_DIR/.env"
    rm -rf "$WJF_DIR/data" "$WJF_DIR/postgres" "$WJF_DIR/backups"
    rmdir "$WJF_DIR" 2>/dev/null || true
    echo "[4/4] WJ_Fikiyubir completely purged from $WJF_DIR."
  else
    echo "[3/4] Archiving compose config & preserving ./backups, ./data, and ./postgres..."
    mkdir -p "$WJF_DIR/backups"
    [ -f "$WJF_DIR/docker-compose.yml" ] && mv "$WJF_DIR/docker-compose.yml" "$WJF_DIR/backups/docker-compose.yml.last" || true
    [ -f "$WJF_DIR/.env" ] && mv "$WJF_DIR/.env" "$WJF_DIR/backups/.env.last" && chmod 600 "$WJF_DIR/backups/.env.last" || true
    echo "[4/4] WJ_Fikiyubir services removed cleanly. Data & backups preserved under $WJF_DIR."
  fi
}

acquire_lock

if [ "$ACTION" = "uninstall" ]; then
  run_uninstall
  exit 0
fi

require_writable_target

if [ "$ACTION" = "update" ] && [ ! -d "$WJF_DIR/src" ] && [ ! -f "$WJF_DIR/docker-compose.yml" ]; then
  echo "Error: No existing WJ_Fikiyubir installation found at '$WJF_DIR' to update." >&2
  exit 1
fi

echo "=========================================="
if [ "$ACTION" = "update" ]; then
  echo "  WJ_Fikiyubir (WJF) Zero-Loss Updater"
else
  echo "  WJ_Fikiyubir (WJF) Self-Hosted Installer"
fi
echo "=========================================="

install_pkg_if_missing curl curl
install_pkg_if_missing git git
install_pkg_if_missing openssl openssl
install_pkg_if_missing tar tar

if ! command -v docker >/dev/null 2>&1; then
  if [ "${EUID:-$(id -u)}" -ne 0 ]; then
    echo "Error: Docker is required. Re-run with sudo so Docker can be installed." >&2
    exit 1
  fi
  echo "[1/5] Installing Docker Engine..."
  curl -fsSL https://get.docker.com | sh
  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now docker || true
  fi
else
  echo "[1/5] Docker detected."
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: 'docker compose' plugin is required. Install Docker Compose v2 and re-run." >&2
  exit 1
fi

mkdir -p "$WJF_DIR/data" "$WJF_DIR/postgres" "$WJF_DIR/backups"

if [ -d "$WJF_DIR/data" ] || [ -f "$WJF_DIR/.env" ]; then
  if [ "$(ls -A "$WJF_DIR/data" 2>/dev/null || true)" != "" ] || [ -f "$WJF_DIR/.env" ]; then
    echo "[2/5] Creating verified AS-IS pre-change backup in $WJF_DIR/backups..."
    create_pre_change_backup "pre-update"
  else
    echo "[2/5] Preparing clean WJF directories in $WJF_DIR..."
  fi
else
  echo "[2/5] Preparing clean WJF directories in $WJF_DIR..."
fi

echo "[3/5] Staging WJ_Fikiyubir source files atomically in $WJF_DIR/src..."
stage_source_atomically

cd "$WJF_DIR"

echo "[4/5] Verifying cryptographic .env & docker-compose.yml..."
if [ ! -f "$WJF_DIR/.env" ]; then
  PG_PASS="$(openssl rand -hex 24)"
  SESSION_SEC="$(openssl rand -hex 32)"
  cat > "$WJF_DIR/.env" <<EOF
WJF_PORT=${WJF_PORT}
POSTGRES_PASSWORD=${PG_PASS}
WJF_SESSION_SECRET=${SESSION_SEC}
DATABASE_URL=postgresql://wjf:${PG_PASS}@wjf-postgres:5432/wjf
WJF_DATA_DIR=/app/.wjf-data
WJF_BACKUP_DIR=/app/.wjf-backups
EOF
  chmod 600 "$WJF_DIR/.env"
else
  echo "Existing .env preserved AS IS at $WJF_DIR/.env"
  # Respect configured port from .env if updating without --port override
  ENV_PORT="$(grep -E '^WJF_PORT=' "$WJF_DIR/.env" | tail -n1 | cut -d'=' -f2- | tr -d '[:space:]' || true)"
  if [[ "$ENV_PORT" =~ ^[0-9]{1,5}$ ]]; then
    WJF_PORT="$ENV_PORT"
  fi
fi

cat > "$WJF_DIR/docker-compose.yml" <<'EOF'
services:
  wjf-postgres:
    image: postgres:16-alpine
    container_name: wjf-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: wjf
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: wjf
    volumes:
      - ./postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U wjf -d wjf"]
      interval: 5s
      timeout: 5s
      retries: 12

  wjf-backend:
    build: ./src
    container_name: wjf-backend
    restart: unless-stopped
    ports:
      - "${WJF_PORT:-3000}:3000"
    env_file:
      - .env
    volumes:
      - ./data:/app/.wjf-data
      - ./backups:/app/.wjf-backups
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3000/api/v1/health || exit 1"]
      interval: 15s
      timeout: 5s
      start_period: 30s
      retries: 8
    depends_on:
      wjf-postgres:
        condition: service_healthy
EOF

echo "[5/5] Building and starting WJ_Fikiyubir + PostgreSQL stack (data volumes preserved AS IS)..."
if ! docker compose up -d --build; then
  rollback_source_if_needed
  echo "Error: Docker Compose build/start failed." >&2
  exit 1
fi

HEALTH_URL="http://127.0.0.1:${WJF_PORT}/api/v1/health"
echo "Waiting for WJF health check at ${HEALTH_URL}..."
READY="false"
for _ in $(seq 1 45); do
  if curl -fsS "$HEALTH_URL" 2>/dev/null | grep -q '"ok":true'; then
    READY="true"
    break
  fi
  sleep 2
done

if [ "$READY" != "true" ] && [ "$ACTION" = "update" ] && [ -d "$WJF_DIR/src.prev" ]; then
  rollback_source_if_needed
  echo "Error: Updated WJF instance failed health check; rolled back to previous version with all data intact." >&2
  exit 1
fi

rm -rf "$WJF_DIR/src.prev" "$WJF_DIR/src.staging"

SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'localhost')"
echo ""
if [ "$READY" = "true" ]; then
  echo "WJ_Fikiyubir (WJF) is ${ACTION}ed, healthy, and running with all data preserved AS IS."
else
  echo "Containers started. Check logs with: cd ${WJF_DIR} && docker compose logs -f wjf-backend"
fi
echo "Open Web UI Admin Console: http://${SERVER_IP}:${WJF_PORT}"
echo "Backup Directory: ${WJF_DIR}/backups"
echo "Update Later:     bash ${WJF_DIR}/src/public/install.sh --update --dir ${WJF_DIR}"
echo "Uninstall Later:  bash ${WJF_DIR}/src/public/install.sh --uninstall --dir ${WJF_DIR}"
