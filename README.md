<p align="center">
  <img src="./public/assets/aistudio/Gemini_Generated_Image_98yyw198yyw198yy_3b83aad3.jpeg" alt="WJ_Fikiyubir (WJF) Logo" width="160" />
</p>

# WJ_Fikiyubir (WJF) — `v0.14.0 BETA`

Self-hosted, single-node Backend-as-a-Service (BaaS) with an AI-native Model Context Protocol (MCP) bridge, relational database + RLS + anti-injection engine, local object storage, subprocess-isolated edge functions, API gateway, TOTP MFA, and verified backup/uninstall tooling.

---

## Status Notice

> **Indefinite Beta (`v0.14.0 BETA`)**: WJ_Fikiyubir is provided in **indefinite beta**. Code is untested in places, features may be incomplete or change without notice, and **security measures are implemented but have not been independently audited**. **Do not use this software for production workloads or real user data.**

---

## Why WJF vs. PocketBase / Supabase?

- **vs. PocketBase**: PocketBase excels as a single Go binary backed by SQLite with rock-solid CRUD and realtime subscriptions. WJF targets TypeScript/Node stacks and centers on an **AI-native MCP control plane** with graduated authority (`read_only`, `read_propose`, `full_authority`), human-in-the-loop challenge-response approvals, and Censored Mode inference protection.
- **vs. Supabase**: Supabase is a production-grade multi-container platform (PostgreSQL, PostgREST, GoTrue, Kong, Realtime, Studio). WJF is a **lightweight single-node stack** you can spin up on one VPS or locally with zero external dependencies (or attach a single PostgreSQL 16 container) while letting agents propose backend changes safely under admin sign-off.

---

## Core Capabilities

- **Database Engine & RLS**: Zero-config single-node JSON snapshot store (atomic `fsync` writes + `.bak.json` recovery) for local prototyping, or optional external **PostgreSQL 16** via `DATABASE_URL` (provisioned automatically by `install.sh` / Docker Compose `--profile postgres`). Public Data API (`/api/v1/db/[table]`) uses structured JSON CRUD with Row-Level Security (`public`, `authenticated`, `owner_only`, `admin_only`) rather than raw SQL; Admin/MCP SQL runs through a quote-aware SQL lexer + allowlisted grammar (`SHOW TABLES`, `SELECT ... ORDER BY ... LIMIT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`, `DROP TABLE`).
- **Auth, Tokens & MFA**: Scrypt password hashing, HMAC-SHA256 session cookies (`HttpOnly; Secure; SameSite=None; Partitioned` on HTTPS, `HttpOnly; SameSite=Lax` on local HTTP) with server-side `jti` / `sessionVersion` revocation, scoped API keys (`public_anon`, `service_role`, `mcp_agent`, `storage_rw`) with optional expiration, usage counters, notes, and secret rotation, one-time onboarding key & deletion-seed confirmation gate, and RFC 6238 TOTP Multi-Factor Authentication.
- **Object Storage**: Bucket isolation with public/private read controls, multipart upload & static serving (`/api/v1/storage/files/[bucket]/[...key]`), path-traversal confinement, SVG script sanitization, and sandboxed MCP deletion.
- **Edge Functions & API Gateway**: Process-isolated async `(input, context)` JavaScript handlers executed in a fresh Node.js child process (`--permission` on Node 22+, empty `env`, 64 MB V8 heap limit, outbound TCP/UDP/DNS/HTTP/WebSocket/`fetch` egress blocked, `SIGKILL` timeout) at `/api/v1/fn/[slug]`, plus configurable gateway routes (`/api/v1/gateway/[...path]`) and execution logs.
- **MCP Bridge & Universal Agent Compatibility**: Streamable HTTP (`2025-03-26` & `2024-11-05`), SSE streaming (`Accept: text/event-stream`), JSON-RPC batching, `resources/list` + `resources/read` (`wjf://docs/*`), `prompts/list` + `prompts/get` (`wjf_quickstart`), built-in `get_mcp_docs` & `/api/v1/mcp/docs`, Censored Mode redaction, review-first `read_propose` challenge-response handshake (default, with 15-minute TTL and 5-attempt lockout), phrase-gated `full_authority` mode (with mandatory token auth lock), and one-click Cloudflared quick tunnels (`trycloudflare.com`) routed through an MCP-only local reverse proxy. Works out of the box with **OpenAI Codex CLI**, **Claude Code**, **Antigravity**, **Grok Build**, **OpenCode**, **Pi**, **OpenBot**, **Cursor**, **Windsurf**, and any standard MCP agent.
- **Lifecycle, Retention & Uninstall**: Scheduled/manual retention cleanup policies, atomic `fsync` state snapshots (`wjf-state.bak.json`), `/api/v1/health` probe, browser + persistent server ZIP export (`WJF_BACKUP_DIR`), and seed-verified full instance wipe.

---

## MCP Challenge-Response Approval Flow

By default, MCP connects in **`read_propose`** mode: an external AI agent proposes changes via `propose_change` and gives the admin a 6-character Challenge Code, the admin inspects the exact SQL/code payload in WJF before issuing a 6-character Response Code, and the AI submits that Response Code to commit the reviewed change.

![WJ_Fikiyubir MCP Challenge-Response Approval Flow](./public/docs/mcp-approval-flow.png)

---

## Quick Start (Local Bun + Node.js)

Requires **Bun** (`bun.lock`) and **Node.js 22+** (used for isolated `--permission` edge-function subprocesses).

```bash
git clone https://github.com/Andijabir/WJ_Fikiyubir.git
cd WJ_Fikiyubir
cp .env.example .env
bun install
bun run dev
```

Open `http://localhost:3000` in your browser:
1. Claim the initial **Admin Account** (email + passcode).
2. Copy both your **Starter Public API Key** and your **8-Word Deletion Seed** from the onboarding gate, then click **Done**.
3. Open **Database**, **Storage**, **Functions**, **API Tokens**, **Security**, or **MCP Bridge** from the console sidebar.

For production builds:

```bash
bun run build
bun run start
```

---

## Docker & Self-Hosted Deployment

### Option A — Docker Compose (from cloned repo)

```bash
docker compose up -d --build
```

`docker-compose.yml` provisions:
- `wjf-backend` on port `3000` (`node:22-alpine`) with persistent volumes `wjf_data` (`/app/.wjf-data`) and `wjf_backup_data` (`/app/.wjf-backups`), plus a container healthcheck on `/api/v1/health`.
- Optional `wjf-postgres` (`postgres:16-alpine`) behind the `--profile postgres` flag:

```bash
docker compose --profile postgres up -d --build
```

### Option B — Linux Installer (`install.sh`) with Tag Pinning & Checksum Verification

Inspect [`public/install.sh`](./public/install.sh) or pin a release tag and verify the script SHA-256 before running with `sudo`:

```bash
curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh -o install.sh
sha256sum install.sh
less install.sh
sudo bash install.sh --branch main
```

One-line convenience command (same script):

```bash
curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash
```

Supported flags and environment variables:
- `--dir /opt/wjf` (`WJF_DIR`): target host directory
- `--port 3000` (`WJF_PORT`): exposed HTTP port
- `--repo <https-git-url>` (`WJF_REPO_URL`): HTTPS Git repository URL to clone or update
- `--branch <tag-or-branch>` (`WJF_BRANCH`): Git tag or branch to check out (default `main`)
- `--uninstall`: stop and remove WJF containers while preserving backups in `./backups`
- `--uninstall --purge`: stop containers **and** delete `./data`, `./postgres`, and `./backups`

A running WJF instance also serves `GET /api/install.sh` (validates `repo`, `branch`, and `uninstall`; returns `X-Wjf-Script-Sha256` header and supports `?format=sha256`).

---

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `APP_URL` | No | Public origin URL shown in MCP config and health metadata (default `http://localhost:3000`). |
| `DATABASE_URL` | No | PostgreSQL connection string. If unset, WJF runs its single-node JSON snapshot store in `WJF_DATA_DIR`. |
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
- **SSRF Protection (DNS Rebinding, IPv6 & Redirects)**: Webhook deliveries and Gateway upstream proxies route through `safeExternalFetch()`, validating IPv4/IPv6/IPv4-mapped IPv6/metadata hosts (`169.254.169.254`, `::ffff:...`, `fc00::/7`, `fe80::/10`, `metadata.google.internal`), inspecting DNS-returned IPs at socket lookup time (`dns.lookup` hook) to stop DNS rebinding, and re-validating every redirect hop manually (`maxRedirects = 3`).
- **Installer Parameter Validation & Storage Confinement**: `/api/install.sh` validates HTTPS `repo` URLs and safe `branch` names (`400` on invalid values) and `install.sh` passes `--` end-of-options delimiters to Git; object storage resolves paths inside `<dataDir>/storage/<bucket>/<key>` and blocks `..` escapes and wildcards.
- **MCP-Only Tunnel Proxy & Prompt-Injection Friction**: One-click Cloudflared quick tunnels route through a dedicated local HTTP proxy restricted exclusively to `/api/v1/mcp`, `/api/v1/mcp/docs`, and `/api/v1/health` (returning `403` for the Admin Console and all `/api/admin/*` routes). `read_propose` is the default mode; switching to `full_authority` requires explicit prompt-injection acknowledgment + typing `ENABLE FULL AUTHORITY` and permanently locks bearer token authentication ON. Censored Mode redacts sensitive row/storage/email data while blocking `WHERE` / `SUBSTR` probes.
- **8-Word Deletion Seed & Safe Uninstall**: Generated once at initial setup. Deleting the instance requires verifying the seed, choosing **Download Backup ZIP + Wipe** (saves ZIP locally and in `WJF_BACKUP_DIR`) or **Wipe Clean Immediately** (requires re-entering the seed), and accepting three explicit waivers.

---

## MCP Bridge & AI Agent Guide (Codex, Claude Code, Antigravity, Grok Build, OpenCode, Pi & More)

WJF exposes a standard MCP endpoint at **`/api/v1/mcp`** and live documentation at **`/api/v1/mcp/docs`**, allowing it to connect to **any** Model Context Protocol agent — including **OpenAI Codex CLI**, **Claude Code**, **Antigravity**, **Grok Build**, **OpenCode**, **Pi**, **OpenBot**, **Cursor**, and **Windsurf**.

### Authentication Headers
Create a token with **`mcp_agent`** or **`service_role`** scope in **API Tokens** (note: `public_anon` tokens cannot access MCP). Agents may authenticate using any of:
- `Authorization: Bearer wjf_mcp_...`
- `Authorization: wjf_mcp_...`
- `x-wjf-key: wjf_mcp_...`

### Authority Modes
1. **`read_only`**: Schema, buckets, functions, gateway routes, analytics, and health only.
2. **`read_propose`** *(Default)*: AI proposes SQL, functions, gateway routes, or `storage_delete` actions via `propose_change`, receiving a 6-char `challengeCode`. The admin approves via Challenge -> Response -> Commit in **MCP Bridge**, inspecting payloads before launch.
3. **`full_authority`** *(Explicit Confirmation Required)*: Requires typing `ENABLE FULL AUTHORITY` to unlock; AI can execute `apply_change`, `delete_storage_object`, `invoke_function`, and sandboxed terminal storage deletes (`rm -rf <bucket>/<key>` / `wjf storage rm <bucket>/<key>`) immediately. Host OS paths remain permanently blocked (`403`).

### Built-in MCP Documentation & Resources
External agents can inspect the contract programmatically at any time:
- Call tool `get_mcp_docs` (`topic`: `"all" | "modes" | "payloads" | "handler" | "storage" | "ui"`).
- Read MCP resources `wjf://docs` or `wjf://docs/modes`, `/payloads`, `/handler`, `/storage`, `/ui`.
- Fetch `GET /api/v1/mcp/docs` (append `?format=json` for structured JSON sections).

### Connecting Codex, Claude Code, Antigravity, Grok Build, OpenCode, Pi & Any MCP Agent
AI Studio preview URLs (`*.run.app` on `ais-dev-*`) sit behind a browser cookie wall that blocks headless agents before requests reach WJF. To connect external agents:
- **Public deployment**: Host WJF on Cloud Run, Docker, or a VPS and set **Public Base URL** in **MCP Bridge**, OR
- **Quick Tunnel**: Click **Start Cloudflared Tunnel** in **MCP Bridge** to open a `trycloudflare.com` endpoint routed through a local MCP-only proxy (only `/api/v1/mcp`, `/api/v1/mcp/docs`, and `/api/v1/health` are reachable; `/` and `/api/admin/*` return `403`).

Use the **MCP Bridge -> Agent Client Configuration** selector in the console to copy native presets, or configure directly:

```bash
# OpenAI Codex CLI
export WJF_MCP_TOKEN="YOUR_WJF_MCP_TOKEN"
codex mcp add wj-fikiyubir --url "https://YOUR_WJF_URL/api/v1/mcp" --bearer-token-env-var WJF_MCP_TOKEN

# Claude Code
claude mcp add --transport http wj-fikiyubir "https://YOUR_WJF_URL/api/v1/mcp" \
  --header "Authorization: Bearer YOUR_WJF_MCP_TOKEN"
```

```json
// OpenCode (opencode.json)
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "wj-fikiyubir": {
      "type": "remote",
      "url": "https://YOUR_WJF_URL/api/v1/mcp",
      "enabled": true,
      "oauth": false,
      "headers": {
        "Authorization": "Bearer {env:WJF_MCP_TOKEN}"
      }
    }
  }
}
```

```json
// Antigravity (mcp_config.json uses "serverUrl"), Grok Build, Pi, OpenBot, Cursor, Windsurf & Generic MCP
{
  "mcpServers": {
    "wj-fikiyubir": {
      "url": "https://YOUR_WJF_URL/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_WJF_MCP_TOKEN"
      }
    }
  }
}
```

---

## Public API v1 Reference

| Endpoint | Method(s) | Purpose |
| --- | --- | --- |
| `/api/v1/health` | `GET` | Health, configuration, database mode, and MCP status probe (`200`). |
| `/api/v1/auth/register`, `/verify`, `/login` | `POST` | App-user signup, email verification, and sign-in. |
| `/api/v1/db/[table]` | `GET`, `POST`, `PATCH`, `DELETE` | RLS-enforced structured JSON CRUD. |
| `/api/v1/storage/upload`, `/files/[bucket]/[...key]` | `GET`, `POST`, `PUT`, `DELETE` | Bucket-scoped file upload, download, and delete. |
| `/api/v1/fn/[slug]` | `POST` | Execute deployed edge function `(input, context)`. |
| `/api/v1/gw/[...path]` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | Dispatch custom gateway routes to functions, tables, or SSRF-safe upstreams. |
| `/api/v1/mcp` | `GET`, `POST`, `DELETE`, `OPTIONS` | Streamable HTTP, SSE, and batch JSON-RPC MCP server. |
| `/api/v1/mcp/docs` | `GET` | Markdown or JSON documentation for agents and admins. |
| `/api/install.sh` | `GET` | Parameterized installer/uninstaller shell script (`?format=sha256` for checksum). |

---

## Verification & Testing

Run the automated test suite:

```bash
bunx tsx --test lib/wjf/wjf.test.ts
```

Run ESLint and a full production build check:

```bash
bun run lint
bun run build
```

Validate installer shell syntax:

```bash
bash -n public/install.sh
```

---

## Security & Vulnerability Reporting

Security measures are implemented but have not been independently audited. If you discover a security vulnerability, please follow [SECURITY.md](./SECURITY.md) and report it privately to `workandi000@gmail.com` — I will respond within **72 hours**.

---

## License

WJ_Fikiyubir (`v0.14.0 BETA`) is licensed under the **Contribute-Back License (CBL-1.0)** — Copyright (c) 2026 Andi Jabir (`workandi000@gmail.com`). See [LICENSE](./LICENSE) for the complete terms.

- **Definitions & API-Client Carve-Out**: Applies to modified versions and works embedding or linking WJF server source code; standalone frontends, scripts, or AI agents talking over WJF's HTTP REST or MCP interfaces are excluded from Section 3 obligations.
- **Contribute Back**: If you modify or build upon this Software and distribute it or make it available over a network, you must make the complete corresponding source code of your modified Software available under the same license.
- **No Warranty (Indefinite Beta) & No Liability**: Provided in indefinite beta with no warranty of any kind. To the maximum extent permitted by applicable law, the copyright holders and contributors are not liable for any damages, data loss, security breaches, or other losses arising from use of the software. Users are solely responsible for securing deployments and backing up data.
