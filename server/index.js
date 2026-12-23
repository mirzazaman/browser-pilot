#!/usr/bin/env node
// Browser Pilot MCP server. Speaks MCP on stdin/stdout, so nothing else may be printed to stdout.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Hub } from "./src/hub.js";
import { INSTRUCTIONS, cleanError, defineTools } from "./src/tools.js";

const server = new McpServer({ name: "chrome-pilot", version: "1.0.0" }, { instructions: INSTRUCTIONS });
const hub = new Hub(() => {
  const client = server.server.getClientVersion();
  return client?.title || client?.name || "AI agent";
});

// One tool at a time: they share the current profile and tab, so overlapping calls would get in each other's way.
let queue = Promise.resolve();
for (const { name, config, handler } of defineTools(hub)) {
  server.registerTool(name, config, (args) => {
    const run = queue.then(() => handler(args)).catch((error) => ({ content: [{ type: "text", text: cleanError(error) }], isError: true }));
    queue = run;
    return run;
  });
}

const stop = () => { hub.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.stdin.on("close", stop);
process.on("unhandledRejection", (error) => console.error("[chrome-pilot]", error)); // a closing tab must not end the session

await server.connect(new StdioServerTransport());
