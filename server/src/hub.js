// Listens for Chrome profiles and decides which one the agent is working in.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { HOST, ORIGINS, PORTS } from "./constants.js";
import { HOME, ProfileLink, getKey } from "./link.js";
import { Pilot } from "./pilot.js";

const SEEN = join(HOME, "profiles.json"); // installs seen before, so we know how many to wait for
const readSeen = () => readFile(SEEN, "utf8").then(JSON.parse).catch(() => []);
async function remember(installId) {
  const seen = await readSeen();
  if (seen.includes(installId)) return;
  await mkdir(HOME, { recursive: true });
  await writeFile(SEEN, JSON.stringify([...seen, installId]));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTLE_MS = 6000; // the extension looks for agents every 3 s, so by now every open profile has answered

export class Hub {
  #server; #starting = null; #startedAt = 0;
  #waiting = new Set(); // links that have not proved themselves yet
  pilots = new Map(); // installId -> Pilot
  selected = null;

  constructor(clientName) { this.clientName = clientName; }

  start() { return (this.#starting ??= this.#listen().catch((e) => { this.#starting = null; throw e; })); }

  async #listen() {
    await getKey();
    for (const port of PORTS) {
      const server = createServer((req, res) => {
        // The Host check stops web pages from reaching us through DNS tricks.
        if (req.headers.host !== `${HOST}:${port}` || req.url !== "/chrome-pilot") return res.writeHead(404).end();
        res.writeHead(200, { "content-type": "application/json" }).end('{"app":"chrome-pilot"}');
      });
      const bound = await new Promise((resolve, reject) => {
        server.once("error", (e) => (["EADDRINUSE", "EACCES"].includes(e.code) ? resolve(false) : reject(e)));
        server.listen({ port, host: HOST, exclusive: true }, () => resolve(true));
      });
      if (!bound) continue;
      const wss = new WebSocketServer({
        server, path: "/extension", maxPayload: 256 * 1024 * 1024,
        verifyClient: ({ origin, req }) => ORIGINS.includes(origin) && req.headers.host === `${HOST}:${port}`,
      });
      wss.on("connection", (socket, req) => this.#accept(new ProfileLink(socket, port, this.clientName(), new URL(req.headers.origin).host)));
      this.#server = server;
      this.#startedAt = Date.now();
      return;
    }
    throw new Error(`Ports ${PORTS[0]}-${PORTS.at(-1)} are all in use. Close another agent that is using Browser Pilot and try again.`);
  }

  #accept(link) {
    this.#waiting.add(link);
    link.on("ready", () => {
      this.#waiting.delete(link);
      this.pilots.get(link.installId)?.close(); // a restarted extension replaces its old connection
      this.pilots.set(link.installId, new Pilot(link));
      remember(link.installId).catch(() => {}); // only makes the next start faster
    });
    link.on("closed", () => {
      this.#waiting.delete(link);
      if (this.pilots.get(link.installId)?.link === link) this.pilots.delete(link.installId);
    });
  }

  /** Waits until every known profile has answered, or a few seconds have passed since we started listening. */
  async waitForProfiles(ms = 20_000) {
    await this.start();
    const deadline = Date.now() + ms;
    const known = (await readSeen()).length;
    for (;;) {
      const count = this.pilots.size;
      if (this.selected ? this.pilots.has(this.selected) : count && (count >= known || Date.now() - this.#startedAt > SETTLE_MS)) return;
      const patience = this.selected && count ? Math.min(ms, 5000) : ms; // a restarting extension is back within that
      if (Date.now() > deadline - ms + patience) return;
      await sleep(50);
    }
  }

  /** The profile to work in. Never guesses between several, because they are different accounts. */
  async pilot(ms) {
    await this.waitForProfiles(ms);
    if (this.selected) {
      const pilot = this.pilots.get(this.selected);
      if (pilot) return pilot;
      if (this.pilots.size) throw new Error(`The Chrome profile you were using is closed or paused. Tell the user, or use profiles to switch to: ${this.names()}.`);
    }
    if (this.pilots.size === 1) {
      const [id, pilot] = [...this.pilots][0];
      this.selected = id;
      pilot.news.push(`Working in the Chrome profile ${pilot.label}.`);
      return pilot;
    }
    if (this.pilots.size) throw new Error(`Several Chrome profiles are connected: ${this.names()}. Choose one with the profiles tool (action "select"). If the task does not make clear which, ask the user.`);
    if ([...this.#waiting].some((l) => l.awaitingApproval)) throw new Error('Chrome is asking the user to approve this agent. Ask them to click "Allow" in the Browser Pilot window, then try again.');
    throw new Error('Chrome is not connected. Chrome may be closed (call status with launch_chrome: true, or profiles with action "open"), the Browser Pilot extension may not be installed in this profile, or the user may have paused it from its toolbar button. If opening Chrome does not help, tell the user.');
  }

  names() { return [...this.pilots.values()].map((p) => p.label).join(", "); }

  /** Takes the name from the extension, the browser's own name or the id. */
  select(name) {
    const wanted = name.trim().toLowerCase();
    const matches = [...this.pilots].filter(([id, p]) => id === wanted || [p.name, p.browserName].some((n) => n?.toLowerCase() === wanted));
    if (matches.length > 1) throw new Error(`Several profiles are called "${name}": ${matches.map(([id, p]) => `${p.label} is ${id}`).join(", ")}. Use the id from the profiles list instead.`);
    if (!matches.length) throw new Error(`No connected profile is called "${name}". Connected: ${this.names() || "none"}.`);
    [[this.selected]] = matches;
    return matches[0][1];
  }

  close() { for (const p of this.pilots.values()) p.close(); for (const l of this.#waiting) l.close(); this.#server?.close(); }
}
