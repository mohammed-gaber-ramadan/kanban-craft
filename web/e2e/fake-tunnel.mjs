// Stands in for OpenAI's `tunnel-client` in browser tests, so that they never
// download anything or talk to OpenAI: it reads the same settings, answers the
// same health request, and accepts one key. The real program is checked by
// scripts/verify-chatgpt-tunnel.mjs.
import { writeFileSync } from "node:fs";
import http from "node:http";

const { CONTROL_PLANE_API_KEY: key, CONTROL_PLANE_TUNNEL_ID: id, MCP_SERVER_URL: url, HEALTH_URL_FILE: file } = process.env;
if (process.argv[2] !== "run" || !key || !id || !url || !file) process.exit(2);
// A clean environment: nothing of the server's own settings.
if (Object.keys(process.env).some((k) => k.startsWith("TC_"))) process.exit(3);

const service = key === "sk-proj-good" ? { status: "ok", details: {} } : { status: "degraded", details: { http_status: 401 } };
const server = http.createServer((_, res) => {
  res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
  res.end(JSON.stringify({ schema_version: 1, components: { "control-plane": service } }));
});
server.listen(0, "127.0.0.1", () => writeFileSync(file, `http://127.0.0.1:${server.address().port}`));
