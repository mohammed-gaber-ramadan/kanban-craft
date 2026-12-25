// What to type or paste to connect an AI client. The commands were run against
// a real server with Claude Code 2.1 and Codex 0.172 (docs/guides/mcp-integration.md).

export type ClientId = "claude" | "codex" | "other";
export type System = "windows" | "unix";

export const SERVER_NAME = "kanban-craft";
/** What the Claude Desktop extension uses unless told otherwise (packaging/claude-desktop/manifest.json). */
export const EXTENSION_ENDPOINT = "http://127.0.0.1:8787/mcp";
export const TOKEN_VARIABLE = "KANBAN_CRAFT_TOKEN";

export interface Step {
  id: string;
  /** Plain text to copy. */
  code: string;
}

export const claudeAdd = (endpoint: string, token: string) =>
  `claude mcp add --transport http --scope user ${SERVER_NAME} ${endpoint} --header "Authorization: Bearer ${token}"`;
export const claudeList = "claude mcp list";
export const claudeRemove = `claude mcp remove ${SERVER_NAME} --scope user`;

/** For a file shared by a team: everyone's own token stays in an environment variable. */
export const claudeProject = (endpoint: string) =>
  JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "http", url: endpoint, headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` } } } }, null, 2);

export const setVariable = (system: System, token: string) =>
  system === "windows" ? `[Environment]::SetEnvironmentVariable("${TOKEN_VARIABLE}", "${token}", "User")` : `echo 'export ${TOKEN_VARIABLE}="${token}"' >> ~/.profile`;
export const codexAdd = (endpoint: string) => `codex mcp add ${SERVER_NAME} --url ${endpoint} --bearer-token-env-var ${TOKEN_VARIABLE}`;
export const codexList = "codex mcp list";
export const codexConfig = (endpoint: string) => `[mcp_servers.${SERVER_NAME}]\nurl = "${endpoint}"\nbearer_token_env_var = "${TOKEN_VARIABLE}"`;

export const otherConfig = (endpoint: string, token: string) =>
  JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "http", url: endpoint, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

/** Only this computer can reach a loopback address. */
export const onlyThisComputer = (host: string) => /^(localhost|127\.|\[?::1)/.test(host);
