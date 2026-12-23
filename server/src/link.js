// The connection to one Chrome profile: a WebSocket on localhost that only our own extension can use.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { profileOfInstall } from "./chrome-profiles.js";
import { STORE_IDS } from "./constants.js";

// The key sits in the extension's own folder, so installing the extension is all the setup there is.
// Chrome does not let websites read it. Keep the project inside your own user folder, so other accounts cannot either.
const KEY_FILE = new URL("../../extension/pairing.json", import.meta.url);
// The store edition has no shared folder. Its key is made when the user clicks Allow, and kept here per Chrome profile.
export const HOME = process.env.CHROME_PILOT_HOME || join(homedir(), ".chrome-pilot");
const APPROVED = join(HOME, "approved.json");
const readApproved = async () => { try { return JSON.parse(await readFile(APPROVED, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; } };
async function saveApproved(installId, key) {
  await mkdir(HOME, { recursive: true, mode: 0o700 });
  const temp = `${APPROVED}.${process.pid}`;
  await writeFile(temp, JSON.stringify({ ...(await readApproved()), [installId]: key }), { mode: 0o600 });
  await rename(temp, APPROVED);
}
const PING_MS = 20_000; // Chrome stops an extension worker after 30 s without traffic

const sign = (secret, text) => createHmac("sha256", secret).update(text).digest("hex");
const same = (a, b) => typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

let key;
export const getKey = () => (key ??= (async () => {
  const fresh = JSON.stringify({ key: randomBytes(32).toString("hex") });
  await writeFile(KEY_FILE, fresh, { flag: "wx", mode: 0o600 }).catch((e) => { if (e.code !== "EEXIST") throw e; });
  return JSON.parse(await readFile(KEY_FILE, "utf8")).key;
})().catch((e) => { key = null; throw e; }));

/** Emits "ready" once both sides have proved they hold the key, "event" (name, params) from the extension, and "closed". */
export class ProfileLink extends EventEmitter {
  #socket; #port; #nonce = randomBytes(32).toString("hex"); #peerNonce = null; #authenticated = false; #nextId = 1; #pending = new Map();
  installId = null;
  browserProfile = null; // { browser, name, directory } as the browser itself knows it, when it could be found
  info = null;
  awaitingApproval = false;

  constructor(socket, port, clientName, extensionId) {
    super();
    this.extensionId = extensionId;
    this.#socket = socket;
    this.#port = port;
    const ping = setInterval(() => this.#send({ type: "ping" }), PING_MS);
    // The handshake waits on disk; everything after it is handled in the order it arrives.
    let handshake = Promise.resolve();
    socket.on("message", (data) => {
      const message = JSON.parse(data);
      if (this.info) this.#receive(message);
      else handshake = handshake.then(() => (this.info ? this.#receive(message) : this.#handshake(message))).catch((e) => { console.error("[chrome-pilot]", e); socket.close(); });
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearInterval(ping);
      this.info = null;
      this.awaitingApproval = false;
      for (const { reject } of this.#pending.values()) reject(new Error("Chrome disconnected."));
      this.#pending.clear();
      this.emit("closed");
    });
    this.#send({ type: "hello", nonce: this.#nonce, client: clientName });
  }

  get fallbackName() { return `Profile ${this.installId.slice(0, 4)}`; }
  get connected() { return !!this.info; }
  #send(message) { if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(JSON.stringify(message)); }

  #authenticate(secret) {
    this.awaitingApproval = false;
    this.#authenticated = true;
    this.#send({ type: "auth", proof: sign(secret, `srv:${this.#port}:${this.#peerNonce}:${this.#nonce}`) });
  }

  async #handshake(message) {
    if (message.type === "hello" && !this.installId) {
      this.installId = String(message.installId);
      this.#peerNonce = String(message.nonce);
      const store = STORE_IDS.includes(this.extensionId);
      const approved = store ? await readApproved() : null;
      const secret = store ? (Object.hasOwn(approved, this.installId) ? approved[this.installId] : "") : await getKey();
      const proven = secret && same(message.proof, sign(secret, `ext:${this.#port}:${this.#nonce}:${this.#peerNonce}`));
      if (!proven && store) {
        this.awaitingApproval = true;
        return this.#send({ type: "pair" });
      }
      if (!proven) throw new Error("A Chrome extension with the wrong key tried to connect. If you moved or reinstalled Browser Pilot, load the extension again from the current folder.");
      this.#authenticate(secret);
    } else if (message.type === "paired" && this.awaitingApproval && /^[0-9a-f]{64}$/.test(message.key)) {
      await saveApproved(this.installId, message.key);
      this.#authenticate(message.key);
    } else if (message.type === "ready" && this.#authenticated) {
      this.browserProfile = await profileOfInstall(this.installId, this.extensionId);
      const chromeName = this.browserProfile?.name;
      if (chromeName) this.#send({ type: "name", name: chromeName });
      this.info = { ...message.info, name: message.info.name || chromeName || this.fallbackName };
      this.emit("ready");
    } else if (message.type !== "pong") throw new Error("Unexpected message before the key check.");
  }

  #receive(message) {
    if (message.event === "profile.renamed") this.info.name = message.params.name || this.fallbackName;
    else if (message.event) this.emit("event", message.event, message.params);
    else if (message.id) {
      const call = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message));
      else call?.resolve(message.result);
    }
  }

  call(method, params = {}, timeout = 60_000) {
    return new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error("Chrome disconnected."));
      const id = this.#nextId++;
      const timer = timeout && setTimeout(() => { this.#pending.delete(id); reject(new Error(`Chrome did not answer ${method} within ${timeout / 1000} s.`)); }, timeout);
      const settle = (fn) => (value) => { clearTimeout(timer); fn(value); };
      this.#pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.#send({ id, method, params });
    });
  }

  close() { this.#socket.terminate(); }
}
