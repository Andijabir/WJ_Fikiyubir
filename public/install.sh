#!/usr/bin/env bash
set -euo pipefail

# WJ_Fikiyubir (WJF) Self-Hosted Installer & Uninstaller
# One-line install from GitHub:
#   curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash
# Or via a running WJF instance:
#   curl -fsSL https://your-host/api/install.sh | sudo bash
# Install from a cloned local repository directory:
#   bash public/install.sh
# Uninstall (preserves ./backups by default):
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

usage() {
  cat <<'EOF'
WJ_Fikiyubir (WJF) Self-Hosted Installer

Usage:
  install.sh [options]

Options:
  --dir <path>      Target installation directory (default: /opt/wjf)
  --port <port>     Host HTTP port to bind (default: 3000)
  --repo <url>      Git repository URL for WJ_Fikiyubir source
  --branch <name>   Git branch to clone/pull (default: main)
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

if ! [[ "$WJF_PORT" =~ ^[0-9]{1,5}$ ]] || [ "$WJF_PORT" -lt 1 ] || [ "$WJF_PORT" -gt 65535 ]; then
  echo "Error: Invalid --port '$WJF_PORT'" >&2
  exit 1
fi
if [ -n "$WJF_REPO_URL" ] && [[ "$WJF_REPO_URL" == -* ]]; then
  echo "Error: Invalid repository URL '$WJF_REPO_URL'" >&2
  exit 1
fi
if [[ "$WJF_BRANCH" == -* ]]; then
  echo "Error: Invalid branch name '$WJF_BRANCH'" >&2
  exit 1
fi

install_pkg_if_missing() {
  local bin_name="$1"
  local pkg_name="${2:-$1}"
  if command -v "$bin_name" >/dev/null 2>&1; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq && apt-get install -y -qq "$pkg_name"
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

run_uninstall() {
  echo "=========================================="
  echo "  WJ_Fikiyubir (WJF) Host Uninstaller"
  echo "=========================================="

  if [ ! -d "$WJF_DIR" ]; then
    echo "No WJF installation directory found at: $WJF_DIR"
    exit 0
  fi

  cd "$WJF_DIR"
  if command -v docker >/dev/null 2>&1 && [ -f "$WJF_DIR/docker-compose.yml" ]; then
    echo "[1/3] Stopping WJF Docker stack..."
    if [ "$PURGE_ALL" = "true" ]; then
      docker compose down -v --remove-orphans || true
    else
      docker compose down --remove-orphans || true
    fi
  else
    echo "[1/3] No running Docker Compose stack detected."
  fi

  echo "[2/3] Removing runtime source and configuration..."
  rm -rf "$WJF_DIR/src" "$WJF_DIR/docker-compose.yml" "$WJF_DIR/.env"

  if [ "$PURGE_ALL" = "true" ]; then
    echo "[3/3] Purging data, PostgreSQL volume, and backups..."
    rm -rf "$WJF_DIR/data" "$WJF_DIR/postgres" "$WJF_DIR/backups"
    rmdir "$WJF_DIR" 2>/dev/null || true
    echo "WJ_Fikiyubir completely purged from $WJF_DIR."
  else
    echo "[3/3] Preserving ./backups, ./data, and ./postgres (re-run with --purge to delete all volumes)."
    if [ -d "$WJF_DIR/backups" ]; then
      echo "Backup directory kept at: $WJF_DIR/backups"
    fi
    echo "WJ_Fikiyubir services removed."
  fi
}

if [ "$ACTION" = "uninstall" ]; then
  run_uninstall
  exit 0
fi

echo "=========================================="
echo "  WJ_Fikiyubir (WJF) Self-Hosted Installer"
echo "=========================================="

install_pkg_if_missing curl curl
install_pkg_if_missing git git
install_pkg_if_missing openssl openssl

if ! command -v docker >/dev/null 2>&1; then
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

mkdir -p "$WJF_DIR/data" "$WJF_DIR/postgres" "$WJF_DIR/backups" "$WJF_DIR/src"

echo "[2/5] Preparing WJF source files in $WJF_DIR/src..."
if [ "$WJF_REPO_EXPLICIT" = "true" ]; then
  if [ -d "$WJF_DIR/src/.git" ]; then
    git -C "$WJF_DIR/src" fetch --depth 1 -- origin "$WJF_BRANCH"
    git -C "$WJF_DIR/src" checkout -f FETCH_HEAD
  else
    rm -rf "$WJF_DIR/src"
    git clone --depth 1 --branch "$WJF_BRANCH" -- "$WJF_REPO_URL" "$WJF_DIR/src"
  fi
elif [ -f "$CALLER_DIR/Dockerfile" ] && [ -f "$CALLER_DIR/package.json" ]; then
  rm -rf "$WJF_DIR/src"
  mkdir -p "$WJF_DIR/src"
  tar -C "$CALLER_DIR" \
    --exclude='./node_modules' \
    --exclude='./.next' \
    --exclude='./.git' \
    --exclude='./.wjf-data' \
    --exclude='./.wjf-backups' \
    -cf - . | tar -C "$WJF_DIR/src" -xf -
else
  WJF_REPO_URL="${WJF_REPO_URL:-$WJF_DEFAULT_REPO_URL}"
  if [ -d "$WJF_DIR/src/.git" ]; then
    git -C "$WJF_DIR/src" fetch --depth 1 -- origin "$WJF_BRANCH"
    git -C "$WJF_DIR/src" checkout -f FETCH_HEAD
  else
    rm -rf "$WJF_DIR/src"
    git clone --depth 1 --branch "$WJF_BRANCH" -- "$WJF_REPO_URL" "$WJF_DIR/src"
  fi
fi

cd "$WJF_DIR"

echo "[3/5] Generating cryptographic secrets..."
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
  echo "Existing .env preserved at $WJF_DIR/.env"
fi

echo "[4/5] Writing docker-compose.yml..."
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
      retries: 10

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
      start_period: 20s
      retries: 5
    depends_on:
      wjf-postgres:
        condition: service_healthy
EOF

echo "[5/5] Building and starting WJ_Fikiyubir + PostgreSQL stack..."
docker compose up -d --build

HEALTH_URL="http://127.0.0.1:${WJF_PORT}/api/v1/health"
echo "Waiting for WJF health check at ${HEALTH_URL}..."
READY="false"
for _ in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    READY="true"
    break
  fi
  sleep 2
done

SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'localhost')"
echo ""
if [ "$READY" = "true" ]; then
  echo "WJ_Fikiyubir (WJF) is installed, healthy, and running."
else
  echo "Containers started. Check logs with: cd ${WJF_DIR} && docker compose logs -f wjf-backend"
fi
echo "Open Web UI Admin Setup: http://${SERVER_IP}:${WJF_PORT}"
echo "Backup Directory: ${WJF_DIR}/backups"
echo "Uninstall Later:  cd ${WJF_DIR} && docker compose down && bash src/public/install.sh --uninstall --dir ${WJF_DIR}"
