// Finds agents running on this computer, checks that they belong to this extension, and carries out their requests.
import { STORE } from "./build.js";
import { API } from "./chrome-api.js";
import { CAPABILITIES, getSettings, isBlocked, updateSettings } from "./settings.js";

const PORTS = Array.from({ length: 10 }, (_, i) => 17310 + i); // keep in step with server/src/constants.js
const SCAN_MS = 1500;
const PAUSED = "The user has paused agent control from the Browser Pilot button. Stop and tell them; only they can resume it.";
const BLOCKED = "The user has blocked this site for agents. Do not try to reach it another way.";

const links = new Map(); // port -> AgentLink
const snoozed = new Map(); // port -> time until which it is ignored
let pairing = null; // { link, windowId } while the user is being asked (store edition)

// ---------- signing ----------

const randomHex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sign(secret, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/**
 * The key shared with the server. Normally the server puts it in this extension's folder, which only programs on this
 * computer can read. The store edition makes one when the user clicks Allow; until then there is none.
 */
const getKey = async () => (STORE ? (await chrome.storage.local.get("key")).key : (await (await fetch(chrome.runtime.getURL("pairing.json"), { cache: "no-store" })).json()).key);

let installId;
const getInstallId = () => (installId ??= (async () => {
  const stored = await chrome.storage.local.get("installId");
  if (stored.installId) return stored.installId;
  const fresh = crypto.randomUUID(); // how an agent tells Chrome profiles apart
  await chrome.storage.local.set({ installId: fresh });
  return fresh;
})());

// ---------- which Chrome profile this is ----------

/** The name the user typed, else the one the server read from Chrome, else null. */
async function getProfileName() {
  const { profileName, chromeName } = await chrome.storage.local.get(["profileName", "chromeName"]);
  return profileName || chromeName || null;
}
async function setProfileName(name) {
  const profileName = String(name).trim().slice(0, 40);
  await chrome.storage.local.set({ profileName }); // empty goes back to Chrome's own name
  const current = await getProfileName();
  for (const link of links.values()) link.emit("profile.renamed", { name: current });
}

// ---------- one connection per agent ----------

class AgentLink {
  constructor(port) {
    this.port = port;
    this.name = "AI agent";
    this.ready = false;
    this.tabs = new Set();
    this.groupId = null;
    this.queue = Promise.resolve();
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/extension`);
    // The handshake is ordered; requests afterwards run side by side.
    this.ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (this.ready && message.id !== undefined) this.handleRequest(message);
      else this.queue = this.queue.then(() => this.handshake(message)).catch((e) => { console.warn(e); this.close(); });
    };
    this.ws.onerror = () => {};
    this.ws.onclose = () => this.onClosed();
    // Give up on a connection or an approval window that never comes, so the next scan can start afresh.
    setTimeout(() => { if (!this.ready && !(pairing?.link === this && pairing.windowId != null)) this.close(); }, 10_000);
  }

  send(message) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message)); }
  emit(event, params) { if (this.ready) this.send({ event, params }); }
  close() { this.ws.close(); }

  async handshake(message) {
    if (message.type === "ping") return this.send({ type: "pong" });
    if (message.type === "name") return chrome.storage.local.set({ chromeName: message.name });
    if (message.type === "hello") {
      this.name = String(message.client || "AI agent").slice(0, 60);
      this.serverNonce = message.nonce;
      this.nonce = randomHex();
      this.key = await getKey();
      this.send({ type: "hello", installId: await getInstallId(), nonce: this.nonce, proof: this.key ? await sign(this.key, `ext:${this.port}:${this.serverNonce}:${this.nonce}`) : null });
    } else if (message.type === "pair" && STORE) {
      await askToPair(this);
    } else if (message.type === "auth" && this.key) {
      if (message.proof !== (await sign(this.key, `srv:${this.port}:${this.nonce}:${this.serverNonce}`))) throw new Error("This agent does not have the right key.");
      this.ready = true;
      const settings = await getSettings();
      this.send({ type: "ready", info: { name: await getProfileName(), userAgent: navigator.userAgent, extension: chrome.runtime.getManifest().version, paused: settings.paused, capabilities: settings.capabilities, blocked: settings.blocked } });
      refreshBadge();
    }
  }

  /** The user clicked Allow: agree on a new key with this server. */
  async approve() {
    this.key = randomHex();
    await chrome.storage.local.set({ key: this.key });
    this.send({ type: "paired", key: this.key });
  }

  onClosed() {
    if (pairing?.link === this) closePairing();
    if (links.get(this.port) === this) links.delete(this.port);
    if (!this.ready && !(snoozed.get(this.port) > Date.now())) snoozed.set(this.port, Date.now() + (STORE ? 3000 : 15_000)); // not ours, or a key that is not there yet
    this.ready = false;
    this.releaseAll();
    refreshBadge();
  }

  controlOf(tabId) {
    if (this.tabs.has(tabId)) return "you";
    return ownerOf(tabId) ? "another agent" : null;
  }

  async handleRequest({ id, method, params = {} }) {
    try {
      this.send({ id, result: (await this.run(method, params)) ?? null });
    } catch (error) {
      this.send({ id, error: { message: String(error?.message ?? error) } });
    }
  }

  async run(method, params) {
    const settings = await getSettings();
    if (settings.paused) throw new Error(PAUSED);
    if (method === "cdp.send") return this.sendCdp(params, settings);
    if (method === "cdp.attach") return this.attach(params.tabId, settings);
    if (method === "cdp.detach") return this.detach(params.tabId);
    if (method === "settings.get") return { capabilities: settings.capabilities, blocked: settings.blocked };
    const entry = Object.hasOwn(API, method) ? API[method] : null;
    if (!entry) throw new Error(`Unknown method ${method}`);
    const [capability, handler] = entry;
    requireCapability(settings, capability);
    return handler(params, this, settings);
  }

  async sendCdp({ tabId, sessionId, method, params }, settings) {
    if (!this.tabs.has(tabId)) throw new Error(`Tab ${tabId} is not under this agent's control.`);
    checkCdp(method, params, settings);
    return chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params);
  }

  async attach(tabId, settings) {
    const tab = await chrome.tabs.get(tabId);
    if (isBlocked(tab.pendingUrl || tab.url, settings.blocked)) throw new Error(BLOCKED);
    if (!this.tabs.has(tabId)) {
      if (ownerOf(tabId)) throw new Error("Another agent is controlling this tab. Use a different tab.");
      this.tabs.add(tabId); // reserve first, so two agents cannot race for the same tab
      try {
        await chrome.debugger.attach({ tabId }, "1.3");
      } catch (error) {
        this.tabs.delete(tabId);
        throw error;
      }
    }
    try {
      const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo");
      // Chrome does not draw hidden tabs, which makes the first screenshot of one take about ten seconds.
      // A tiny screencast keeps it drawing. Its frames are never acknowledged, so Chrome sends only a few.
      await chrome.debugger.sendCommand({ tabId }, "Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 16, maxHeight: 16 }).catch(() => {});
      refreshBadge();
      return { targetInfo };
    } catch (error) {
      await this.detach(tabId);
      throw error;
    }
  }

  async detach(tabId) {
    if (!this.tabs.delete(tabId)) return;
    await chrome.debugger.detach({ tabId }).catch(() => {});
    refreshBadge();
  }

  dropped(tabId, reason) {
    if (this.tabs.delete(tabId)) this.emit("cdp.detached", { tabId, reason });
    refreshBadge();
  }

  releaseAll() { for (const tabId of [...this.tabs]) this.detach(tabId); }

  /** New tabs opened by the agent are kept together in their own group. */
  async addToGroup(tab) {
    if (this.groupId != null) {
      const group = await chrome.tabGroups.get(this.groupId).catch(() => null);
      if (group && group.windowId === tab.windowId) return chrome.tabs.group({ tabIds: tab.id, groupId: this.groupId });
    }
    this.groupId = await chrome.tabs.group({ tabIds: tab.id, createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(this.groupId, { title: this.name, color: "purple" });
  }
}

const ownerOf = (tabId) => [...links.values()].find((l) => l.tabs.has(tabId));

function requireCapability(settings, capability) {
  if (capability && !CAPABILITIES[capability]) throw new Error(`This edition of Browser Pilot does not include "${capability}".`);
  if (capability && !settings.capabilities[capability]) {
    throw new Error(`The user has not allowed "${capability}". Ask them to switch it on from the Browser Pilot toolbar button.`);
  }
}

const CDP_COOKIES = /^(Network\.(getCookies|getAllCookies|setCookies?|deleteCookies|clearBrowserCookies)|Storage\.(getCookies|setCookies|clearCookies))$/;
const CDP_CLEAR = /^(Network\.clearBrowserCache|Storage\.clearDataFor\w+)$/;
const CDP_TARGET = new Set(["Target.setAutoAttach", "Target.detachFromTarget", "Target.getTargetInfo"]);
function checkCdp(method, params, settings) {
  if (CDP_COOKIES.test(method)) requireCapability(settings, "cookies");
  if (CDP_CLEAR.test(method)) requireCapability(settings, "clearData");
  if (method.startsWith("Target.") && !CDP_TARGET.has(method)) throw new Error(`${method} is not available through Browser Pilot.`);
  if (method === "Page.navigate" && isBlocked(params?.url, settings.blocked)) throw new Error(BLOCKED);
}

// ---------- asking the user (store edition) ----------

async function askToPair(link) {
  if (pairing) return link.close(); // one question at a time; the next scan finds it again
  pairing = { link };
  const url = `pair.html?${new URLSearchParams({ port: link.port, client: link.name })}`;
  const win = await chrome.windows.create({ url, type: "popup", width: 480, height: 640, focused: true });
  if (pairing?.link === link) pairing.windowId = win.id;
  else chrome.windows.remove(win.id).catch(() => {});
}
function closePairing() {
  const windowId = pairing?.windowId;
  pairing = null;
  if (windowId != null) chrome.windows.remove(windowId).catch(() => {});
}
async function decidePairing(port, allow) {
  const link = pairing?.link;
  if (link?.port !== port) return;
  if (allow) await link.approve();
  else { snoozed.set(port, Date.now() + 10 * 60_000); link.close(); }
  closePairing();
}
chrome.windows.onRemoved.addListener((windowId) => { if (pairing?.windowId === windowId) decidePairing(pairing.link.port, false); });

/** Withdraws the approval: every agent has to ask again. */
async function forgetAgents() {
  await chrome.storage.local.remove("key");
  for (const link of [...links.values()]) { snoozed.set(link.port, Date.now() + 10 * 60_000); link.close(); }
}

// ---------- finding agents ----------

const probing = new Set(); // Windows takes two seconds to report a closed port, so each port is checked on its own
let round = 0;
async function scan() {
  // Agents take the lowest free port, so look at the first few every time and at the others now and then.
  const ports = round++ % 5 ? PORTS.slice(0, 3) : PORTS;
  await chrome.runtime.getPlatformInfo(); // an API call resets Chrome's idle timer and keeps this worker alive
  if ((await getSettings()).paused) return;
  await Promise.all(ports.map(async (port) => {
    if (links.has(port) || probing.has(port) || snoozed.get(port) > Date.now()) return;
    probing.add(port);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/chrome-pilot`, { signal: AbortSignal.timeout(2500), cache: "no-store" });
      if ((await response.json()).app === "chrome-pilot" && !links.has(port)) links.set(port, new AgentLink(port));
    } catch { /* nothing is listening there */ } finally { probing.delete(port); }
  }));
}
setInterval(scan, SCAN_MS);
chrome.alarms.create("scan", { periodInMinutes: 0.5 }); // wakes this worker if Chrome has stopped it
chrome.alarms.onAlarm.addListener(scan);
chrome.runtime.onStartup.addListener(scan);
chrome.runtime.onInstalled.addListener(scan);
scan();

// ---------- browser events ----------

chrome.debugger.onEvent.addListener(({ tabId, sessionId }, method, params) => {
  if (method !== "Page.screencastFrame") ownerOf(tabId)?.emit("cdp.event", { tabId, sessionId, method, params });
});

chrome.debugger.onDetach.addListener(async ({ tabId }, reason) => {
  ownerOf(tabId)?.dropped(tabId, reason);
  if (reason === "canceled_by_user") await setPaused(true); // "Cancel" on Chrome's yellow bar means stop
});

// Follow pop-ups and links that a controlled tab opens in a new tab.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId }) => {
  const link = ownerOf(sourceTabId);
  if (!link) return;
  try {
    const { targetInfo } = await link.attach(tabId, await getSettings());
    link.emit("tab.popup", { tabId, openerTabId: sourceTabId, targetInfo });
  } catch (error) { console.debug("pop-up not followed:", error); }
});

chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  const link = change.url && ownerOf(tabId);
  if (link && isBlocked(change.url, (await getSettings()).blocked)) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    link.dropped(tabId, "blocked");
  }
});

const watchDownloads = () => chrome.downloads?.onCreated.addListener(({ id, url }) => { for (const l of links.values()) if (l.tabs.size) l.emit("download.created", { id, url }); });
watchDownloads();

// Chrome asks the user about optional features itself, and may close our popup while it does. So follow its answer here.
async function followPermission(changed, on) {
  const { capabilities } = await getSettings();
  for (const [key, c] of Object.entries(CAPABILITIES)) if (c.optional && changed.includes(c.permission)) capabilities[key] = on;
  await updateSettings({ capabilities });
}
chrome.permissions.onAdded.addListener(({ permissions = [] }) => { followPermission(permissions, true); if (permissions.includes("downloads")) watchDownloads(); });
chrome.permissions.onRemoved.addListener(({ permissions = [] }) => followPermission(permissions, false));

// ---------- popup ----------

async function setPaused(paused) {
  await updateSettings({ paused });
  if (paused) for (const link of links.values()) for (const tabId of [...link.tabs]) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    link.dropped(tabId, "paused");
  }
  else { snoozed.clear(); scan(); }
  refreshBadge();
}

async function status() {
  const agents = await Promise.all([...links.values()].filter((l) => l.ready).map(async (l) => ({
    port: l.port, name: l.name,
    tabs: (await Promise.all([...l.tabs].map((id) => chrome.tabs.get(id).catch(() => null)))).filter(Boolean)
      .map((t) => ({ id: t.id, title: t.title, favIconUrl: t.favIconUrl })),
  })));
  return { agents, settings: await getSettings(), profileName: await getProfileName() };
}

const MESSAGES = {
  status,
  pause: ({ paused }) => setPaused(paused),
  release: async ({ tabId }) => {
    const link = ownerOf(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
    link?.dropped(tabId, "released");
  },
  settings: async ({ change }) => {
    const settings = await updateSettings(change);
    for (const link of links.values()) for (const tabId of [...link.tabs]) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && isBlocked(tab.url, settings.blocked)) await MESSAGES.release({ tabId });
    }
  },
  rename: ({ name }) => setProfileName(name),
  ...(STORE ? { pair: ({ port, allow }) => decidePairing(port, allow), forget: forgetAgents } : {}),
  scan: () => { snoozed.clear(); round = 0; scan(); },
};
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("")) || !Object.hasOwn(MESSAGES, message.type)) return;
  Promise.resolve(MESSAGES[message.type](message)).then((r) => reply(r ?? null), (e) => reply({ error: String(e) }));
  return true;
});

async function refreshBadge() {
  const { paused } = await getSettings();
  const ready = [...links.values()].filter((l) => l.ready);
  const tabs = ready.reduce((n, l) => n + l.tabs.size, 0);
  const [text, color, title] = paused ? ["II", "#b45309", "paused"]
    : tabs ? [String(tabs), "#6d28d9", `agent controlling ${tabs} tab${tabs > 1 ? "s" : ""}`]
    : ready.length ? ["•", "#15803d", "agent connected"] : ["", "#6b7280", "no agent connected"];
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title: `Browser Pilot: ${title}` });
}
refreshBadge();
