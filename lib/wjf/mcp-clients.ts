export type WjfMcpClientId =
  | 'generic'
  | 'codex'
  | 'claude-code'
  | 'antigravity'
  | 'grok-build'
  | 'opencode'
  | 'pi'
  | 'cursor-windsurf'
  | 'openbot';

export interface WjfMcpClientPreset {
  id: WjfMcpClientId;
  label: string;
  configPathHint: string;
  formatLabel: string;
  code: string;
}

export const WJF_MCP_SUPPORTED_AGENTS = [
  'OpenAI Codex CLI',
  'Claude Code',
  'Antigravity',
  'Grok Build',
  'OpenCode',
  'Pi',
  'OpenBot',
  'Cursor',
  'Windsurf',
] as const;

export function buildWjfMcpClientPresets(mcpUrl: string): WjfMcpClientPreset[] {
  const normalizedUrl = mcpUrl.trim() || 'http://localhost:3000/api/v1/mcp';
  const standardJson = JSON.stringify(
    {
      mcpServers: {
        'wj-fikiyubir': {
          url: normalizedUrl,
          headers: {
            Authorization: 'Bearer YOUR_WJF_MCP_TOKEN',
          },
        },
      },
    },
    null,
    2
  );

  return [
    {
      id: 'generic',
      label: 'Standard JSON',
      configPathHint: 'Works with any Streamable HTTP / SSE MCP client',
      formatLabel: 'JSON',
      code: standardJson,
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      configPathHint: 'CLI command or ~/.codex/config.toml (export WJF_MCP_TOKEN first)',
      formatLabel: 'CLI + TOML',
      code: `# Terminal command (Codex CLI)
export WJF_MCP_TOKEN="YOUR_WJF_MCP_TOKEN"
codex mcp add wj-fikiyubir --url "${normalizedUrl}" --bearer-token-env-var WJF_MCP_TOKEN

# Or add to ~/.codex/config.toml:
[mcp_servers.wj-fikiyubir]
url = "${normalizedUrl}"
bearer_token_env_var = "WJF_MCP_TOKEN"`,
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      configPathHint: 'CLI command or project .mcp.json',
      formatLabel: 'CLI + JSON',
      code: `# Terminal command (Claude Code)
claude mcp add --transport http wj-fikiyubir "${normalizedUrl}" \\
  --header "Authorization: Bearer YOUR_WJF_MCP_TOKEN"

# Or add to .mcp.json:
${JSON.stringify(
  {
    mcpServers: {
      'wj-fikiyubir': {
        type: 'http',
        url: normalizedUrl,
        headers: {
          Authorization: 'Bearer YOUR_WJF_MCP_TOKEN',
        },
      },
    },
  },
  null,
  2
)}`,
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      configPathHint: '~/.gemini/antigravity/mcp_config.json',
      formatLabel: 'JSON',
      code: JSON.stringify(
        {
          mcpServers: {
            'wj-fikiyubir': {
              serverUrl: normalizedUrl,
              headers: {
                Authorization: 'Bearer YOUR_WJF_MCP_TOKEN',
              },
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: 'grok-build',
      label: 'Grok Build',
      configPathHint: 'Grok Build remote MCP server configuration',
      formatLabel: 'JSON',
      code: standardJson,
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      configPathHint: 'opencode.json (project root or ~/.config/opencode/opencode.json)',
      formatLabel: 'JSON',
      code: JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          mcp: {
            'wj-fikiyubir': {
              type: 'remote',
              url: normalizedUrl,
              enabled: true,
              oauth: false,
              headers: {
                Authorization: 'Bearer {env:WJF_MCP_TOKEN}',
              },
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: 'pi',
      label: 'Pi',
      configPathHint: 'Pi coding agent MCP server configuration',
      formatLabel: 'JSON',
      code: standardJson,
    },
    {
      id: 'cursor-windsurf',
      label: 'Cursor / Windsurf',
      configPathHint: '.cursor/mcp.json or ~/.codeium/windsurf/mcp_config.json',
      formatLabel: 'JSON',
      code: standardJson,
    },
    {
      id: 'openbot',
      label: 'OpenBot',
      configPathHint: 'OpenBot MCP client configuration',
      formatLabel: 'JSON',
      code: standardJson,
    },
  ];
}
