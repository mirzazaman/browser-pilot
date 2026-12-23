// npm run setup              shows what to do, with the right paths for this computer
// npm run setup -- --claude  also adds Browser Pilot to Claude Code (all projects)
import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getKey } from "../server/src/link.js";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const entry = { command: "node", args: [path("../server/index.js")] };
await getKey();

console.log(`1. Install the extension in every Chrome profile you want an agent to use:
     open chrome://extensions, turn on "Developer mode", click "Load unpacked" and choose
     ${path("../extension")}
`);
if (process.argv.includes("--claude")) {
  const file = join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");
  let config = {};
  try {
    config = JSON.parse(await readFile(file, "utf8"));
    await copyFile(file, `${file}.before-chrome-pilot`);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  config.mcpServers = { ...config.mcpServers, "chrome-pilot": { type: "stdio", ...entry } };
  await writeFile(`${file}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  console.log(`2. Added to Claude Code in ${file}. Start a new session to use it.`);
} else {
  console.log(`2. Add the server to your agent. For Claude Code run: npm run setup -- --claude
   For any other MCP app, add this to its configuration:
${JSON.stringify({ mcpServers: { "chrome-pilot": entry } }, null, 2)}`);
}
