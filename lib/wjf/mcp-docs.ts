export type McpDocsTopic = 'all' | 'modes' | 'payloads' | 'handler' | 'storage' | 'ui';

export const WJF_MCP_INITIALIZE_INSTRUCTIONS =
  'WJ_Fikiyubir (WJF) MCP Server. Call get_mcp_docs, read wjf://docs/* resources, or GET /api/v1/mcp/docs for authority modes (read_only, read_propose, full_authority), exact propose_change / apply_change payload schemas (sql, function, gateway_route, storage_delete), edge handler (input, context) contract, sandboxed storage deletion, and console live-sync behavior.';

export interface WjfMcpDocsSections {
  modes: string;
  payloads: string;
  handler: string;
  storage: string;
  ui: string;
}

export function getWjfMcpDocSections(baseUrl?: string): WjfMcpDocsSections {
  const origin = (baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const mcpUrl = `${origin}/api/v1/mcp`;
  const docsUrl = `${origin}/api/v1/mcp/docs`;

  const modes = [
    '## 1. Authority Modes, Censored Mode & Transports',
    '',
    '- **read_only**: Inspect schema (`SHOW TABLES`, `SELECT`), buckets, functions, gateway routes, analytics, and server health. All mutating tools (`propose_change`, `apply_change`, `invoke_function`, `delete_storage_object`, `wjf retention run`, `rm`) are rejected.',
    '- **read_propose**: AI calls `propose_change({ kind, title, payload })` and receives a 6-character `challengeCode` (e.g. `azx9jo`). Proposals expire after 15 minutes and lock after 5 invalid response guesses. The handshake signing secret rotates automatically once every 12 hours when no proposal payload is active (deferred while a proposal awaits review), and the derived `responseCode` is always distinct from `challengeCode`.',
    '  1. Share the 6-char `challengeCode` with the WJF admin.',
    '  2. Admin enters `challengeCode` in **MCP Bridge -> Read & Propose**, inspects the full proposed code/SQL/route/delete payload before approval, and clicks **Approve Review & Generate Response Code** to receive the 6-char `responseCode`.',
    '  3. Admin gives `responseCode` back to the AI; AI calls `submit_response({ challengeCode, responseCode })` which verifies the code and commits the reviewed change directly to WJF.',
    '- **full_authority**: AI calls `apply_change({ kind, title, payload })` (or `propose_change`) or `delete_storage_object({ bucket, key })` to apply SQL changes, deploy functions, add gateway routes, or delete storage objects immediately without challenge codes.',
    '- **Censored Mode (`censored: true`)**: AI can read schemas and author code/DDL, while table row strings/URLs, auth user emails, storage keys, analytics paths, and notification bodies are redacted. `WHERE` and `SUBSTR` probing queries are blocked to prevent data exfiltration.',
    '',
    '### Endpoints, Discovery & Multi-Agent Connection',
    `- **MCP Streamable HTTP / SSE Endpoint**: \`${mcpUrl}\``,
    `- **Public Docs (Markdown / JSON)**: \`${docsUrl}\` (\`?format=json\` or \`?topic=modes|payloads|handler|storage|ui\`)`,
    '- **Compatible Agents**: Connects to **OpenAI Codex CLI**, **Claude Code**, **Antigravity**, **Grok Build**, **OpenCode**, **Pi**, **OpenBot**, **Cursor**, **Windsurf**, and any standard Streamable HTTP / SSE MCP client.',
    '- **Supported JSON-RPC Methods**: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read` (`wjf://docs`, `wjf://docs/modes`, `wjf://docs/payloads`, `wjf://docs/handler`, `wjf://docs/storage`, `wjf://docs/ui`), `prompts/list`, `prompts/get` (`wjf_quickstart`), and JSON-RPC batch arrays.',
    '- **Accepted Auth Headers** (`mcp_agent` or `service_role` scoped API token):',
    '  - `Authorization: Bearer <token>`',
    '  - `Authorization: <wjf_token>` (raw token)',
    '  - `x-wjf-key: <token>`',
    '- **Note on Preview URLs**: AI Studio preview links (`*.run.app` behind `ais-dev-*`) enforce a browser cookie redirect before requests reach `/api/v1/mcp`. Use the **Cloudflared Public Tunnel** in **MCP Bridge** or deploy via Docker / `install.sh` to connect external agents (Codex CLI, Claude Code, Antigravity, Grok Build, OpenCode, Pi, OpenBot, etc.).',
  ].join('\n');

  const payloads = [
    '## 2. Exact `propose_change` & `apply_change` Payload Examples',
    '',
    'Supported SQL engine statements: `SHOW TABLES`, `SELECT ... [WHERE col = val] [ORDER BY col ASC|DESC] [LIMIT n]`, `INSERT INTO ...`, `UPDATE ... SET ... [WHERE col = val]`, `DELETE FROM ... [WHERE ...]`, `CREATE TABLE ...`, `ALTER TABLE ... ADD COLUMN ...`, and `DROP TABLE [IF EXISTS] ...`.',
    '',
    '### SQL Table / DDL (`kind: "sql"`)',
    '```json',
    JSON.stringify(
      {
        kind: 'sql',
        title: 'Create ayaka_test table',
        payload: {
          sql: 'CREATE TABLE ayaka_test (id uuid NOT NULL, note text NOT NULL, active boolean)',
        },
      },
      null,
      2
    ),
    '```',
    '',
    '### Edge Function (`kind: "function"`)',
    '```json',
    JSON.stringify(
      {
        kind: 'function',
        title: 'Deploy ayaka-test handler',
        payload: {
          slug: 'ayaka-test',
          name: 'Ayaka Test Handler',
          description: 'Echoes input and table count',
          code: 'return { ok: true, received: input, tables: context.tables.length };',
        },
      },
      null,
      2
    ),
    '```',
    '',
    '### Gateway Route (`kind: "gateway_route"`)',
    '```json',
    JSON.stringify(
      {
        kind: 'gateway_route',
        title: 'Expose ayaka-test via gateway',
        payload: {
          method: 'POST',
          pathPrefix: '/ayaka',
          targetType: 'function',
          targetValue: 'ayaka-test',
          requireApiKey: false,
        },
      },
      null,
      2
    ),
    '```',
    '',
    '### Storage Object Delete (`kind: "storage_delete"`)',
    '```json',
    JSON.stringify(
      {
        kind: 'storage_delete',
        title: 'Delete old sample banner',
        payload: {
          bucket: 'public-assets',
          key: 'wjf-sample-banner.svg',
        },
      },
      null,
      2
    ),
    '```',
  ].join('\n');

  const handler = [
    '## 3. Edge Function Handler Contract',
    '',
    '- WJF compiles `payload.code` inside `(async function(input, context) { <code> })`.',
    '- **Return a JSON-serializable value** directly with `return { ... }` (top-level `await` is supported). Do NOT write `export default`, `module.exports`, or Express `(req, res)` handlers.',
    '- **`input`**: Parsed JSON request body from `POST /api/v1/fn/<slug>`, Gateway route, or MCP `invoke_function`.',
    '- **`context`**: `{ tables: Array<{ name: string; rowCount: number }>, buckets: string[], instance: string }`.',
    '- **Available sandbox globals**: `JSON`, `Math`, `Date`, `Array`, `Object`, `String`, `Number`, `Boolean`, `RegExp`, `Promise` (Node `fs`, `process`, and `require` are isolated out of the function sandbox).',
    '- Invoking via HTTP: `POST ' + origin + '/api/v1/fn/<slug>` with `Content-Type: application/json`.',
  ].join('\n');

  const storage = [
    '## 4. Storage Deletion & Sandboxed `rm -rf` Flow',
    '',
    'Storage deletion follows your configured MCP Authority Mode without any extra toggle:',
    '- **Option A — Delete directly as Admin (Web UI)**: Open **Storage** -> pick the bucket -> click the **Delete** button on the file card.',
    '- **Option B — Delete in `full_authority` mode (AI Agents / Full Authority)**:',
    '  - Call MCP tool `delete_storage_object({ bucket: "public-assets", key: "wjf-sample-banner.svg" })`, OR',
    '  - Call `apply_change({ kind: "storage_delete", title: "...", payload: { bucket: "public-assets", key: "wjf-sample-banner.svg" } })`, OR',
    '  - Run `rm -rf public-assets/wjf-sample-banner.svg` or `wjf storage rm public-assets/wjf-sample-banner.svg` inside `run_terminal`.',
    '- **Option C — Approve a single delete in `read_propose` mode**: AI calls `propose_change({ kind: "storage_delete", title: "...", payload: { bucket, key } })`, admin reviews the target and generates the 6-char `responseCode`, and AI commits with `submit_response`.',
    '- **Host Sandbox Rule**: Operating-system paths and wildcards (`rm -rf /`, `/etc`, `..`, `*`) are always rejected with exit code `403`. `rm` only targets objects inside `<bucket>/<key>`.',
  ].join('\n');

  const ui = [
    '## 5. Console Refresh, Live Sync & Instance Uninstall',
    '',
    '- **In-Place Refresh**: **Tables**, **Functions**, **Storage**, and the sticky console header each provide a **Refresh** button that reloads data from the server without losing your open section or table selection.',
    '- **Automatic Live Sync**: Active browser tabs silently synchronize server state every 5 seconds and whenever window focus returns, so MCP-created tables, functions, and deletes appear automatically.',
    '- **URL / Session Persistence**: Your active console section is preserved in the URL hash across manual reloads.',
    '- **Instance Backup & Uninstall**: Under **Security -> Danger Zone**, admins can verify their 8-word deletion seed to either export a full ZIP snapshot (downloaded to the browser and saved in `WJF_BACKUP_DIR` outside `.wjf-data`) or wipe the instance immediately.',
  ].join('\n');

  return { modes, payloads, handler, storage, ui };
}

export function buildWjfMcpDocsMarkdown(baseUrl?: string, topic: McpDocsTopic = 'all'): string {
  const sections = getWjfMcpDocSections(baseUrl);
  if (topic !== 'all' && topic in sections) {
    return `# WJ_Fikiyubir (WJF) MCP Reference\n\n${sections[topic]}`;
  }
  return [
    '# WJ_Fikiyubir (WJF) MCP & Agent Documentation',
    '',
    sections.modes,
    '',
    sections.payloads,
    '',
    sections.handler,
    '',
    sections.storage,
    '',
    sections.ui,
  ].join('\n');
}
