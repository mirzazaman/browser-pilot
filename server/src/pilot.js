// Works in one Chrome profile: owns the Playwright connection, which tab is current, and what has happened in each controlled tab.
import { chromium } from "playwright-core";
import { ExtensionTransport } from "./transport.js";

const LOG_LIMIT = 300;
const push = (list, item) => { list.push(item); if (list.length > LOG_LIMIT) list.shift(); };
const canControl = (url) => /^(https?|file|data|blob|about):/.test(url);

/** What we remember about one controlled tab. */
class TabState {
  console = []; requests = []; dialog = null; snapshot = null;
  constructor(id, page) {
    this.id = id;
    this.page = page;
    page.on("console", (m) => push(this.console, { level: m.type(), text: m.text(), at: m.location()?.url }));
    page.on("pageerror", (e) => push(this.console, { level: "error", text: String(e?.stack || e) }));
    page.on("request", (request) => push(this.requests, { request, started: Date.now(), status: null }));
    const finish = (request, status) => { const r = this.requests.findLast((x) => x.request === request); if (r) { r.status = status; r.ms = Date.now() - r.started; } };
    page.on("response", (r) => finish(r.request(), r.status()));
    page.on("requestfailed", (r) => finish(r, r.failure()?.errorText ?? "failed"));
    // Having a listener stops Playwright from dismissing dialogs, so the agent can decide.
    page.on("dialog", (dialog) => { this.dialog = dialog; for (const f of this.dialogWaiters.splice(0)) f(); });
  }
  dialogWaiters = [];
  /** Runs work, but returns early with false if a dialog opens, because dialogs freeze the page. */
  async unlessDialog(work) {
    if (this.dialog) return false;
    let waiter;
    const opened = new Promise((resolve) => { waiter = () => resolve(false); this.dialogWaiters.push(waiter); });
    const running = work().then(() => true);
    running.catch(() => {});
    try { return await Promise.race([running, opened]); }
    finally { this.dialogWaiters = this.dialogWaiters.filter((w) => w !== waiter); }
  }
}

export class Pilot {
  #browser = null; #context = null; #transport = null; #connecting = null; #attachQueue = Promise.resolve();
  tabs = new Map(); // tabId -> TabState
  current = null;
  news = []; // things that happened by themselves: new tabs, downloads, lost tabs

  constructor(link) {
    this.link = link;
    this.link.on("event", (name, params) => this.#onEvent(name, params));
    this.link.on("closed", () => this.#transport?.disconnected());
  }

  get name() { return this.link.info?.name ?? "Chrome"; }
  /** What the browser calls this profile, if the user gave it another name in the extension. */
  get browserName() { const name = this.link.browserProfile?.name; return name && name !== this.name ? name : undefined; }
  /** Both names, so that neither the agent nor the user has to know which one is meant. */
  get label() { return this.browserName ? `"${this.name}" (${this.link.browserProfile.browser} calls it "${this.browserName}")` : `"${this.name}"`; }

  api(method, params) { return this.link.call(method, params); }

  async connect() {
    if (this.#browser?.isConnected()) return;
    await (this.#connecting ??= this.#connectPlaywright().finally(() => { this.#connecting = null; }));
  }

  async #connectPlaywright() {
    this.tabs.clear();
    this.#transport = new ExtensionTransport(this.link, {
      createTab: async (url) => {
        const { id } = await this.api("tabs.create", { url: "about:blank" });
        const { targetInfo } = await this.api("cdp.attach", { tabId: id });
        this.#announce(id, targetInfo).then(() => url && url !== "about:blank" && this.tabs.get(id)?.page.goto(url)).catch(() => {});
        return targetInfo.targetId;
      },
      closeTab: (tabId) => this.api("tabs.close", { tabIds: [tabId] }),
    });
    // noDefaults: leave the user's own browser settings (downloads, colour scheme, fonts) alone.
    this.#browser = await chromium.connectOverCDP(this.#transport, { noDefaults: true });
    this.#context = this.#browser.contexts()[0];
    this.#context.setDefaultTimeout(10_000);
    this.#context.setDefaultNavigationTimeout(30_000);
  }

  #onEvent(name, params) {
    if (name === "cdp.event") return this.#transport?.event(params);
    if (name === "cdp.detached") {
      this.tabs.delete(params.tabId);
      this.#transport?.detached(params.tabId);
      if (params.reason === "blocked") this.news.push(`Tab ${params.tabId} went to a site the user has blocked, so control of it was dropped.`);
    } else if (name === "tab.popup") {
      this.news.push(`New tab ${params.tabId} opened: ${params.targetInfo.url || "about:blank"} (pass tab: ${params.tabId} to use it)`);
      this.#announce(params.tabId, params.targetInfo, params.openerTabId).catch((e) => console.error("[chrome-pilot]", e.message));
    } else if (name === "download.created") {
      this.news.push(`Download ${params.id} started: ${params.url.slice(0, 200)} (see the downloads tool)`);
    }
  }

  takeNews() { return this.news.splice(0); }

  /** Playwright does not say which page belongs to which tab, so tabs are introduced strictly one at a time. */
  #announce(tabId, targetInfo, openerTabId) {
    const job = this.#attachQueue.then(async () => {
      const waiting = this.#context.waitForEvent("page", { timeout: 15_000 });
      waiting.catch(() => {});
      this.#transport.attached(tabId, targetInfo, openerTabId);
      try {
        const state = new TabState(tabId, await waiting);
        this.tabs.set(tabId, state);
        return state;
      } catch {
        this.#transport.detached(tabId);
        await this.api("cdp.detach", { tabId }).catch(() => {});
        throw new Error(`Tab ${tabId} did not respond. It may be showing a dialog, have crashed, or be frozen. Try reloading it with the tabs tool.`);
      }
    });
    this.#attachQueue = job.catch(() => {});
    return job;
  }

  async listTabs() { return this.api("tabs.list"); }

  async #activeTabId() {
    const [tabs, windows] = await Promise.all([this.listTabs(), this.api("windows.list")]);
    const focused = windows.find((w) => w.focused && w.type === "normal")?.id;
    const active = tabs.filter((t) => t.active).sort((a, b) => (b.windowId === focused) - (a.windowId === focused) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    return active[0]?.id;
  }

  /** The tab to work on: the one asked for, else the current one, else the one the user is looking at. */
  async tab(tabId) {
    await this.connect();
    const id = tabId ?? this.current ?? (await this.#activeTabId());
    if (id == null) throw new Error("No tab is open. Use navigate with a url to open one.");
    let state = this.tabs.get(id);
    if (!state) {
      const info = (await this.listTabs()).find((t) => t.id === id);
      if (!info) {
        if (this.current === id) this.current = null;
        throw new Error(`Tab ${id} is not open any more. Use tabs to list what is open.`);
      }
      if (info.blocked) throw new Error("The user has blocked this site for agents. Do not try to reach it another way.");
      if (info.url && !canControl(info.url)) throw new Error(`Tab ${id} shows ${info.url}, an internal Chrome page that extensions may not control. Use navigate to open a website.`);
      if (info.discarded) await this.api("tabs.reload", { tabId: id });
      const { targetInfo } = await this.api("cdp.attach", { tabId: id });
      state = this.tabs.get(id) ?? (await this.#announce(id, targetInfo));
    }
    this.current = id;
    return state;
  }

  async newTab({ active, windowId } = {}) {
    await this.connect();
    const { id } = await this.api("tabs.create", { url: "about:blank", active, windowId });
    return this.tab(id);
  }

  /** Opens an address. An earlier load, or Chrome's own error page, may still be arriving and get in the way, so try again. */
  async goto(state, url) {
    for (let attempt = 1; ; attempt++) {
      try { return await state.page.goto(url, { waitUntil: "domcontentloaded" }); }
      catch (error) {
        if (attempt === 4 || !/interrupted by another navigation/.test(error.message)) throw error;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }

  async release(tabId) {
    await this.api("cdp.detach", { tabId });
    this.tabs.delete(tabId);
    this.#transport?.detached(tabId);
    if (this.current === tabId) this.current = null;
  }

  forget(tabId) { if (this.current === tabId) this.current = null; }

  cdp(tabId, method, params) { return this.link.call("cdp.send", { tabId, method, params }); }

  close() { this.link.close(); }
}
