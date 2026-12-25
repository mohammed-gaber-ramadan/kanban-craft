// Puts the Claude Desktop extension back into dist after the web build, which
// empties that folder. It is made by scripts/build-extension.ps1.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "target", "extension", "kanban-craft.mcpb");
if (existsSync(file)) {
  mkdirSync(join(root, "dist", "downloads"), { recursive: true });
  copyFileSync(file, join(root, "dist", "downloads", "kanban-craft.mcpb"));
  console.log("Claude Desktop extension -> dist/downloads/kanban-craft.mcpb");
} else {
  console.log("No Claude Desktop extension yet (scripts/build-extension.ps1 makes it).");
}
