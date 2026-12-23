// Starts a throwaway Chrome with the extension loaded, a small test site, and MCP clients that talk to the server.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { unzipSync } from "fflate";
import { buildStore } from "../scripts/build-store.js";
import { EXTENSION_ID } from "../server/src/constants.js";
import { getKey } from "../server/src/link.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

function chromePath() {
  const found = [process.env.CHROME_PATH, `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
  if (!found) throw new Error("Chrome not found. Set CHROME_PATH.");
  return found;
}

/** Chrome driven over its debugging pipe, used only to install the extension and press its own buttons. */
export async function startChrome(firstPort, { key, store } = {}) {
  const work = await mkdtemp(join(tmpdir(), "chrome-pilot-test-"));
  const profile = join(work, "profile"), extension = join(work, "extension");
  await getKey(); // make sure the key exists before copying
  // The same extension, listening on this test's own ports, so tests can run side by side with each other and with real use.
  if (store) for (const [name, data] of Object.entries(unzipSync((await buildStore()).zip))) {
    await mkdir(dirname(join(extension, name)), { recursive: true });
    await writeFile(join(extension, name), data);
  }
  else await cp(join(ROOT, "extension"), extension, { recursive: true });
  const source = await readFile(join(extension, "background.js"), "utf8");
  if (!source.includes("17310")) throw new Error("Port constant not found in background.js");
  await writeFile(join(extension, "background.js"), source.replace("17310", String(firstPort)));
  if (key) await writeFile(join(extension, "pairing.json"), JSON.stringify({ key }));
  const child = spawn(chromePath(), [
    `--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--window-size=1200,900",
    ...(process.env.HEADED ? [] : ["--headless=new"]), "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const exited = new Promise((r) => child.once("exit", r));
  const pending = new Map();
  let nextId = 1, buffer = "";
  child.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    const parts = buffer.split("\0");
    buffer = parts.pop();
    for (const part of parts) {
      const m = JSON.parse(part);
      if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(nextId, { resolve, reject });
    child.stdio[3].write(`${JSON.stringify({ id: nextId++, method, params, sessionId })}\0`);
  });
  const { id } = await send("Extensions.loadUnpacked", { path: extension });
  if (!store && id !== EXTENSION_ID) throw new Error(`Extension id is ${id}, expected ${EXTENSION_ID}`);

  const targets = async () => (await send("Target.getTargets")).targetInfos;
  const evalIn = async (targetId, expression) => {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    try {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    } finally { await send("Target.detachFromTarget", { sessionId }).catch(() => {}); }
  };
  return {
    send, targets, evalIn, profile, extension, id,
    pairPage: (client, ms) => until(async () => (await targets()).find((t) => t.url.includes("/pair.html") && new URL(t.url).searchParams.get("client") === client), "the approval window", ms),
    async answer(client, allow) { const { targetId } = await this.pairPage(client); await until(() => evalIn(targetId, "typeof document.getElementById('allow')?.onclick === 'function'").catch(() => false), "working approval buttons"); await evalIn(targetId, `document.getElementById("${allow ? "allow" : "deny"}").click()`); },
    /** Sends a message as the popup would. */
    popup: async (message) => {
      const { targetId } = await send("Target.createTarget", { url: `chrome-extension://${id}/popup.html`, background: true });
      try {
        await until(() => evalIn(targetId, "document.readyState === 'complete' && !!globalThis.chrome?.runtime?.sendMessage").catch(() => false), "the popup page");
        return await evalIn(targetId, `chrome.runtime.sendMessage(${JSON.stringify(message)})`);
      } finally { await send("Target.closeTarget", { targetId }); }
    },
    async stop() {
      send("Browser.close").catch(() => {});
      await Promise.race([exited, sleep(5000).then(() => child.kill())]);
      await exited;
      await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    },
  };
}

export async function startAgent(name, home, firstPort, env = {}) {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, "server/index.js")], env: { ...process.env, CHROME_PILOT_HOME: home, CHROME_PILOT_TEST_PORT: String(firstPort), ...env }, stderr: "inherit" }));
  const raw = (tool, args = {}) => client.callTool({ name: tool, arguments: args }, undefined, { timeout: 90_000 });
  const textOf = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  return {
    client, raw,
    async ok(tool, args) { const r = await raw(tool, args); if (r.isError) throw new Error(`${tool} failed: ${textOf(r)}`); return textOf(r); },
    async fails(tool, args) { const r = await raw(tool, args); if (!r.isError) throw new Error(`${tool} should have failed but said: ${textOf(r)}`); return textOf(r); },
    close: () => client.close(),
  };
}

const PAGES = {
  "/": `<title>Home</title><main><h1>Welcome</h1><p>Hello <b>agent</b>.</p><a href="/form">Form</a> <a href="/form" target="_blank">Form in new tab</a>
    <button onclick="window.open('/popup')">Pop up</button><button onclick="document.getElementById('o').textContent=confirm('Sure?')?'yes':'no'">Ask</button><p id="o" role="status"></p>
    <table><tr><th>Item</th><th>Price</th></tr><tr><td>Tea</td><td>3</td></tr></table></main>`,
  "/form": `<title>Form</title><form onsubmit="event.preventDefault();const d=new FormData(this);out.textContent=JSON.stringify([...d].map(([k,v])=>[k,v instanceof File?v.name+':'+v.size:v]))">
    <label>Name <input name="name"></label><label>Colour <select name="colour"><option>Red</option><option>Blue</option></select></label>
    <label><input type="checkbox" name="agree"> Agree</label><label>File <input type="file" name="file"></label><button>Send</button></form>
    <button id="fake" onclick="document.querySelector('[type=file]').click()">Choose…</button><output id="out"></output>`,
  "/popup": `<title>Popup</title><h1>I am a popup</h1><button onclick="window.close()">Close me</button>`,
  "/advanced": `<title>Advanced</title><x-box></x-box><iframe title="other site" src="http://localhost:PORT/inner"></iframe>
    <button onclick="setTimeout(()=>fetch('/slow').then(r=>r.text()).then(t=>late.textContent=t),50)">Load</button><p id="late"></p>
    <div id="a" draggable="true" style="width:80px;height:40px;background:red">drag me</div><div id="b" role="region" aria-label="drop" style="width:120px;height:60px;background:#ccc">empty</div>
    <canvas id="c" width="100" height="100"></canvas><p id="hit"></p><div style="height:3000px"></div><p>the end</p>
    <script>customElements.define('x-box',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<button>Shadow</button>';this.shadowRoot.firstChild.onclick=e=>e.target.textContent='Shadow clicked'}});
    b.ondragover=e=>e.preventDefault();b.ondrop=e=>{b.textContent='dropped'};c.onclick=e=>hit.textContent='canvas '+Math.round(e.offsetX)+','+Math.round(e.offsetY);console.error('test error');</script>`,
  "/inner": `<title>Inner</title><button onclick="this.textContent='Frame clicked'">In frame</button>`,
  "/big": `<title>Big</title><ul>${Array.from({ length: 3000 }, (_, i) => `<li><a href="/item${i}">Item number ${i}</a></li>`).join("")}</ul>`,
};
export async function startSite() {
  const server = createServer((req, res) => {
    const { port } = server.address();
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/slow") return setTimeout(() => res.end("loaded late"), 500);
    if (path === "/file.txt") return res.writeHead(200, { "content-disposition": "attachment; filename=file.txt" }).end("downloaded");
    if (path === "/csp") return res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'self'; script-src 'self'" }).end("<title>CSP</title><h1>Strict</h1>");
    if (!Object.hasOwn(PAGES, path)) return res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "session=secret123; HttpOnly" }).end(`<!doctype html><html lang=en>${PAGES[path].replaceAll("PORT", port)}`);
  });
  await new Promise((r) => server.listen(0, r));
  return { url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}
