# WJ_Fikiyubir (WJF) — `v0.11.0 BETA`

Self-hosted, single-node Backend-as-a-Service (BaaS) with an AI-native Model Context Protocol (MCP) bridge, relational database + RLS + anti-injection engine, local object storage, sandboxed edge functions, API gateway, TOTP MFA, and verified backup/uninstall tooling.

---

## Status Notice

> **Indefinite Beta (`v0.11.0 BETA`)**: WJ_Fikiyubir is provided in **indefinite beta**. Code is untested in places, features may be incomplete or change without notice, and **security measures are implemented but have not been independently audited**. **Do not use this software for production workloads or real user data.**

---

## Core Capabilities

- **Database Engine & RLS**: Zero-config single-node JSON snapshot store (atomic `fsync` writes + `.bak.json` recovery) for local prototyping, or optional external **PostgreSQL 16** via `DATABASE_URL` (provisioned automatically by `install.sh` / Docker Compose `--profile postgres`). Public Data API (`/api/v1/db/[table]`) uses structured JSON CRUD with Row-Level Security (`public`, `authenticated`, `owner_only`, `admin_only`) rather than raw SQL; Admin/MCP SQL runs through a quote-aware SQL lexer + allowlisted grammar (`SHOW TABLES`, `SELECT ... ORDER BY ... LIMIT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`, `DROP TABLE`).
- **Auth, Tokens & MFA**: Scrypt password hashing, HMAC-SHA256 session cookies (`HttpOnly; Secure; SameSite=None; Partitioned` on HTTPS, `HttpOnly; SameSite=Lax` on local HTTP) with server-side `jti` / `sessionVersion` revocation, scoped API keys (`public_anon`, `service_role`, `mcp_agent`), one-time onboarding key & deletion-seed confirmation gate, and RFC 6238 TOTP Multi-Factor Authentication.
- **Object Storage**: Bucket isolation with public/private read controls, multipart upload & static serving (`/api/v1/storage/files/[bucket]/[...key]`), path-traversal confinement, and sandboxed MCP deletion.
- **Edge Functions & API Gateway**: Process-isolated async `(input, context)` JavaScript handlers executed in a fresh Node.js child process (`--permission` / `--experimental-permission`, empty `env`, 64 MB V8 heap limit, outbound TCP/UDP/DNS/HTTP/WebSocket/fetch egress blocked, `SIGKILL` timeout) at `/api/v1/fn/[slug]`, plus configurable gateway routes (`/api/v1/gateway/[...path]`) and execution logs.
- **MCP Bridge & OpenBot Compatibility**: Streamable HTTP (`2025-03-26` & `2024-11-05`), SSE streaming (`Accept: text/event-stream`), JSON-RPC batching, `resources/list` + `resources/read` (`wjf://docs/*`), `prompts/list` + `prompts/get` (`wjf_quickstart`), built-in `get_mcp_docs` & `/api/v1/mcp/docs`, Censored Mode redaction, 3-step `read_propose` challenge-response-commit handshake, `full_authority` immediate apply (with mandatory token auth lock), and one-click Cloudflared quick tunnels (`trycloudflare.com`) routed through an MCP-only local reverse proxy.
- **Lifecycle, Retention & Uninstall**: Scheduled/manual retention cleanup policies, atomic `fsync` state snapshots (`wjf-state.bak.json`), `/api/v1/health` probe, browser + persistent server ZIP export (`WJF_BACKUP_DIR`), and seed-verified full instance wipe.

---

## Quick Start (Local Node.js)

Requires Node.js 20+.

```bash
git clone https://github.com/Andijabir/WJ_Fikiyubir.git
cd WJ_Fikiyubir
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:3000` in your browser:
1. Claim the initial **Admin Account** (email + passcode).
2. Copy both your **Starter Public API Key** and your **8-Word Deletion Seed** from the onboarding gate, then click **Done**.
3. Open **Database**, **Storage**, **Functions**, **API Tokens**, **Security**, or **MCP Bridge** from the console sidebar.

For production builds:

```bash
npm run build
npm run start
```

---

## Docker & One-Line Server Deployment

### Option A — Docker Compose (from cloned repo)

```bash
docker compose up -d --build
```

`docker-compose.yml` provisions:
- `wjf-backend` on port `3000` with persistent volumes `wjf_data` (`/app/.wjf-data`) and `wjf_backup_data` (`/app/.wjf-backups`), plus a container healthcheck on `/api/v1/health`.
- Optional `wjf-postgres` (`postgres:16-alpine`) behind the `--profile postgres` flag:

```bash
docker compose --profile postgres up -d --build
```

### Option B — One-Line Linux Installer (`install.sh`)

When deploying from GitHub onto a fresh Linux host (requires `root`/`sudo`; installs Docker Engine + Compose automatically if absent):

```bash
curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash
```

Supported flags and environment variables:
- `--dir /opt/wjf` (`WJF_DIR`): target host directory
- `--port 3000` (`WJF_PORT`): exposed HTTP port
- `--repo <git-url>` (`WJF_REPO_URL`): repository to clone or update
- `--branch main` (`WJF_BRANCH`): Git branch to check out
- `--uninstall`: stop and remove WJF containers while preserving backups in `./backups`
- `--uninstall --purge`: stop containers **and** delete `./data`, `./postgres`, and `./backups`

A running WJF instance also serves a configured copy of the script at `GET /api/install.sh` (supports `?repo=...&branch=...&uninstall=1`). You can inspect the full script directly in [`public/install.sh`](./public/install.sh) before piping it to `sudo bash`, or clone and run `docker compose up -d --build` instead.

---

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `APP_URL` | No | Public origin URL shown in MCP config and health metadata (default `http://localhost:3000`). |
| `DATABASE_URL` | No | PostgreSQL connection string. If unset, WJF runs its embedded relational store in `WJF_DATA_DIR`. |
| `WJF_ADMIN_PASSWORD` | No | Optional env passcode fallback for headless/pre-seeded admin setups. |
| `WJF_SESSION_SECRET` | No | Optional HMAC signing secret. When omitted, WJF generates and persists a secret in `WJF_DATA_DIR/.wjf-session.secret`. |
| `WJF_DATA_DIR` | No | Directory for state JSON, backup snapshot, secret file, and uploaded objects (default `./.wjf-data`). |
| `WJF_BACKUP_DIR` | No | Directory for uninstall ZIP archives (default `<parent-of-WJF_DATA_DIR>/.wjf-backups`, outside data wipe scope). |

---

## Security Architecture

- **Admin Passcode & Revocable Sessions**: Passcodes use per-salt `crypto.scryptSync` + constant-time `crypto.timingSafeEqual`. Sessions and deletion tokens are HMAC-SHA256 signed (`HttpOnly; Secure; SameSite=None; Partitioned` on HTTPS deployments; `HttpOnly; SameSite=Lax` on local `http://localhost`), carry unique `jti` + `sessionVersion` claims, and are revoked server-side on logout or `revoke_all`.
- **Two-Factor Authentication (TOTP MFA)**: Enroll standard authenticator apps (`otpauth://` + manual secret) under **Security**. Login requires a valid 6-digit TOTP code whenever MFA is enabled.
- **Sliding-Window Rate Limiting**: Built-in rate limiting on admin login, app user login/signup, MCP requests, and gateway invocations.
- **Structured Data API, SQL Lexer & RLS**: Public `/api/v1/db/[table]` requests never accept raw SQL — they execute structured JSON CRUD with identifier allowlisting and table RLS enforcement. Admin/MCP SQL runs through a quote-aware lexer and allowlisted statement grammar (blocking comments, stacked queries, dollar-quoting, and `pg_*` / `lo_*` / `dblink` identifiers outside string literals), plus a 5s `statement_timeout` on external PostgreSQL.
- **Process-Isolated Edge Functions (No Egress)**: Handlers run in an ephemeral Node.js child process with `--permission` / `--experimental-permission` (blocking filesystem reads/writes, `child_process`, and `worker_threads`), an empty `env` (`{}`), a 64 MB V8 heap cap, outbound network egress disabled (`node:net`, `tls`, `dgram`, `dns`, `http`, `https`, `http2`, `fetch`, and `WebSocket` blocked), and a `SIGKILL` timeout — not `node:vm`.
- **Installer Parameter Validation & SSRF Confinement**: `/api/install.sh` validates HTTPS `repo` URLs and safe `branch` names (`400` on invalid values) and `install.sh` passes `--` end-of-options delimiters to Git; outbound webhooks reject loopback, link-local, and RFC1918 private IPs; object storage resolves paths inside `<dataDir>/storage/<bucket>/<key>` and blocks `..` escapes and wildcards.
- **MCP-Only Tunnel Proxy & Exposure Guardrails**: One-click Cloudflared quick tunnels route through a dedicated local HTTP proxy restricted exclusively to `/api/v1/mcp`, `/api/v1/mcp/docs`, and `/api/v1/health` (returning `403` for the Admin Console and all `/api/admin/*` routes). Enabling `full_authority`, Public Base URL, or the tunnel locks bearer token authentication ON and logs security alerts. Keep `read_propose` enabled for untrusted workflows, and enable Censored Mode to redact sensitive values while blocking `WHERE` / `SUBSTR` probes.
- **8-Word Deletion Seed & Safe Uninstall**: Generated once at initial setup. Deleting the instance requires verifying the seed, choosing **Download Backup ZIP + Wipe** (saves ZIP locally and in `WJF_BACKUP_DIR`) or **Wipe Clean Immediately** (requires re-entering the seed), and accepting three explicit waivers.

---

## MCP Bridge & OpenBot Guide

WJF exposes an MCP-compliant endpoint at **`/api/v1/mcp`** and full live documentation at **`/api/v1/mcp/docs`**.

### Authentication Headers
Create a token with **`mcp_agent`** or **`service_role`** scope in **API Tokens** (note: `public_anon` tokens cannot access MCP). Agents may authenticate using any of:
- `Authorization: Bearer wjf_mcp_...`
- `Authorization: wjf_mcp_...`
- `x-wjf-key: wjf_mcp_...`

### Authority Modes
1. **`read_only`**: Schema, buckets, functions, gateway routes, analytics, and health only.
2. **`read_propose`**: AI proposes SQL, functions, gateway routes, or `storage_delete` actions via `propose_change`, receiving a 6-char `challengeCode`. The admin approves via Challenge -> Response -> Commit in **MCP Bridge**, inspecting payloads before launch.
3. **`full_authority`**: AI can execute `apply_change`, `delete_storage_object`, `invoke_function`, and sandboxed terminal storage deletes (`rm -rf <bucket>/<key>` / `wjf storage rm <bucket>/<key>`) immediately. Host OS paths remain permanently blocked (`403`).

### Built-in MCP Documentation & Resources
External agents can inspect the contract programmatically at any time:
- Call tool `get_mcp_docs` (`topic`: `"all" | "modes" | "payloads" | "handler" | "storage" | "ui"`).
- Read MCP resources `wjf://docs` or `wjf://docs/modes`, `/payloads`, `/handler`, `/storage`, `/ui`.
- Fetch `GET /api/v1/mcp/docs` (append `?format=json` for structured JSON sections).

### Connecting OpenBot via Public URL or Tunnel
AI Studio preview URLs (`*.run.app` on `ais-dev-*`) sit behind a browser cookie wall that blocks headless agents before requests reach WJF. To connect OpenBot:
- **Public deployment**: Host WJF on Cloud Run, Docker, or a VPS and set **Public Base URL** in **MCP Bridge**, OR
- **Quick Tunnel**: Click **Start Cloudflared Tunnel** in **MCP Bridge** to open a `trycloudflare.com` endpoint routed through a local MCP-only proxy (only `/api/v1/mcp`, `/api/v1/mcp/docs`, and `/api/v1/health` are reachable; `/` and `/api/admin/*` return `403`).

---

## Public API v1 Reference

| Endpoint | Method(s) | Purpose |
| --- | --- | --- |
| `/api/v1/health` | `GET` | Health, configuration, database mode, and MCP status probe (`200`). |
| `/api/v1/auth` | `POST`, `GET` | App-user signup, sign-in, and current user lookup. |
| `/api/v1/db/[table]` | `GET`, `POST` | RLS-enforced table read and row insert. |
| `/api/v1/storage/files/[bucket]/[...key]` | `GET`, `PUT`, `DELETE` | Bucket-scoped file download, upload, and delete. |
| `/api/v1/fn/[slug]` | `POST` | Execute deployed edge function `(input, context)`. |
| `/api/v1/gateway/[...path]` | `GET`, `POST`, `PUT`, `DELETE` | Dispatch custom gateway routes to functions, tables, or storage. |
| `/api/v1/mcp` | `GET`, `POST`, `DELETE`, `OPTIONS` | Streamable HTTP, SSE, and batch JSON-RPC MCP server. |
| `/api/v1/mcp/docs` | `GET` | Markdown or JSON documentation for agents and admins. |
| `/api/install.sh` | `GET` | Parameterized installer/uninstaller shell script. |

---

## Verification & Testing

Run the automated test suite:

```bash
npx tsx --test lib/wjf/wjf.test.ts
```

Run ESLint and a full production build check:

```bash
npm run lint
npm run build
```

Validate installer shell syntax:

```bash
bash -n public/install.sh
```

---

## Security & Vulnerability Reporting

Security measures are implemented but have not been independently audited. If you discover a security vulnerability, please follow [SECURITY.md](./SECURITY.md) and report it privately to `andijabirtrilaksana759@gmail.com` — I will respond within **72 hours**.

---

## License

WJ_Fikiyubir (`v0.11.0 BETA`) is licensed under the **Contribute-Back License (CBL-1.0)** — see [LICENSE](./LICENSE) for the complete terms.

- **Contribute Back**: If you modify or build upon this software and distribute it or make it available over a network, you must make your complete corresponding source code available under the same license.
- **No Warranty (Indefinite Beta) & No Liability**: Provided in indefinite beta with no warranty of any kind. To the maximum extent permitted by applicable law, the copyright holders and contributors are not liable for any damages, data loss, security breaches, or other losses arising from use of the software. Users are solely responsible for securing deployments and backing up data.
