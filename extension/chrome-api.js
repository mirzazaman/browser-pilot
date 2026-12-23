// The browser-level actions an agent may ask for. Anything not listed here is refused.
import { isBlocked } from "./settings.js";

const BLOCKED = "The user has blocked this site for agents. Do not try to reach it another way.";
const guardUrl = (url, settings) => { if (url && isBlocked(url, settings.blocked)) throw new Error(BLOCKED); };
const guardTab = async (tabId, settings) => {
  const tab = await chrome.tabs.get(tabId);
  guardUrl(tab.pendingUrl || tab.url, settings);
  return tab;
};
const guardTabs = (ids, settings) => Promise.all(ids.map((id) => guardTab(id, settings)));

async function describeTabs(link, settings) {
  const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
  const groupTitles = new Map(groups.map((g) => [g.id, g.title || g.color]));
  return tabs.map((t) => {
    const url = t.pendingUrl || t.url || "";
    const blocked = isBlocked(url, settings.blocked);
    return {
      id: t.id, windowId: t.windowId, index: t.index,
      title: blocked ? "(site blocked by the user)" : t.title, url: blocked ? "" : url,
      active: t.active, pinned: t.pinned, audible: !!t.audible, muted: !!t.mutedInfo?.muted, discarded: !!t.discarded,
      lastAccessed: t.lastAccessed, group: groupTitles.get(t.groupId) ?? null, blocked,
      control: link.controlOf(t.id),
    };
  });
}

async function createTab(p, link, settings) {
  guardUrl(p.url, settings);
  const url = p.url || "about:blank";
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  let tab;
  if (!windows.length) tab = (await chrome.windows.create({ url })).tabs[0];
  else {
    let windowId = p.windowId;
    if (windowId == null) {
      const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
      windowId = last?.type === "normal" ? last.id : windows[0].id;
    }
    tab = await chrome.tabs.create({ url, active: !!p.active, windowId });
  }
  await link.addToGroup(tab).catch(() => {}); // grouping is cosmetic
  return { id: tab.id, windowId: tab.windowId };
}

// name -> [capability or null, handler(params, link, settings)]
export const API = {
  "tabs.list": [null, (_, link, s) => describeTabs(link, s)],
  "tabs.create": [null, createTab],
  "tabs.update": [null, async ({ tabId, ...change }, _, s) => {
    await guardTab(tabId, s);
    guardUrl(change.url, s);
    await chrome.tabs.update(tabId, change);
  }],
  "tabs.activate": [null, async ({ tabId, focusWindow }) => {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (focusWindow) await chrome.windows.update(tab.windowId, { focused: true });
  }],
  "tabs.close": [null, async ({ tabIds }, _, s) => { await guardTabs(tabIds, s); await chrome.tabs.remove(tabIds); }],
  "tabs.reload": [null, async ({ tabId, bypassCache }, _, s) => { await guardTab(tabId, s); await chrome.tabs.reload(tabId, { bypassCache: !!bypassCache }); }],
  "tabs.duplicate": [null, async ({ tabId }, _, s) => { await guardTab(tabId, s); return { id: (await chrome.tabs.duplicate(tabId)).id }; }],
  "tabs.move": [null, ({ tabIds, index = -1, windowId }) => chrome.tabs.move(tabIds, windowId == null ? { index } : { index, windowId }).then(() => {})],
  "tabs.discard": [null, async ({ tabId }, _, s) => { await guardTab(tabId, s); await chrome.tabs.discard(tabId); }],
  "tabs.zoom": [null, async ({ tabId, factor }, _, s) => { await guardTab(tabId, s); await chrome.tabs.setZoom(tabId, factor); }],
  "tabs.group": [null, async ({ tabIds, title, color, collapsed }) => {
    const existing = title ? (await chrome.tabGroups.query({ title }))[0] : null;
    const groupId = await chrome.tabs.group(existing ? { tabIds, groupId: existing.id } : { tabIds });
    const change = Object.fromEntries(Object.entries({ title, color, collapsed }).filter(([, v]) => v !== undefined));
    if (Object.keys(change).length) await chrome.tabGroups.update(groupId, change);
    return { groupId };
  }],
  "tabs.ungroup": [null, ({ tabIds }) => chrome.tabs.ungroup(tabIds)],
  "tabs.reopenClosed": [null, async (_, __, s) => {
    if (!chrome.sessions) throw new Error("This edition of Browser Pilot cannot reopen closed tabs.");
    const [last] = await chrome.sessions.getRecentlyClosed({ maxResults: 1 });
    if (!last) throw new Error("There is no recently closed tab.");
    for (const t of last.tab ? [last.tab] : last.window.tabs) guardUrl(t.url, s);
    const restored = await chrome.sessions.restore((last.tab || last.window).sessionId);
    return (restored.tab ? [restored.tab] : restored.window.tabs ?? []).map((t) => ({ id: t.id, title: t.title, url: t.url }));
  }],

  "windows.list": [null, async () => (await chrome.windows.getAll({ populate: true })).map((w) => ({
    id: w.id, focused: w.focused, type: w.type, state: w.state, incognito: w.incognito,
    left: w.left, top: w.top, width: w.width, height: w.height, tabs: w.tabs?.length ?? 0,
  }))],
  "windows.create": [null, async ({ url, ...options }, _, s) => {
    guardUrl(url, s);
    const w = await chrome.windows.create({ url: url || "about:blank", ...options });
    return { id: w.id, tabs: w.tabs?.map((t) => t.id) };
  }],
  "windows.update": [null, ({ windowId, ...change }) => chrome.windows.update(windowId, change).then(() => {})],
  "windows.close": [null, async ({ windowId }, _, s) => {
    for (const t of await chrome.tabs.query({ windowId })) guardUrl(t.url, s);
    await chrome.windows.remove(windowId);
  }],

  "bookmarks.search": ["bookmarks", async ({ query, limit = 50 }) => (await chrome.bookmarks.search(query)).slice(0, limit)],
  "bookmarks.list": ["bookmarks", ({ id }) => (id ? chrome.bookmarks.getSubTree(id) : chrome.bookmarks.getTree())],
  "bookmarks.create": ["bookmarks", (p) => chrome.bookmarks.create(p)],
  "bookmarks.update": ["bookmarks", ({ id, ...change }) => chrome.bookmarks.update(id, change)],
  "bookmarks.move": ["bookmarks", ({ id, ...to }) => chrome.bookmarks.move(id, to)],
  "bookmarks.remove": ["bookmarks", ({ id, recursive }) => (recursive ? chrome.bookmarks.removeTree(id) : chrome.bookmarks.remove(id))],

  "history.search": ["history", async ({ text = "", startTime = 0, endTime, limit = 50 }, _, s) =>
    (await chrome.history.search({ text, startTime, ...(endTime ? { endTime } : {}), maxResults: limit }))
      .filter((h) => !isBlocked(h.url, s.blocked))
      .map(({ url, title, lastVisitTime, visitCount }) => ({ url, title, lastVisitTime, visitCount }))],
  "history.delete": ["history", ({ url }) => chrome.history.deleteUrl({ url })],

  "downloads.list": ["downloads", async ({ id, query, limit = 20 }) =>
    (await chrome.downloads.search({ ...(id != null ? { id } : {}), ...(query ? { query: [query] } : {}), orderBy: ["-startTime"], limit }))
      .map(({ id, filename, url, state, error, danger, bytesReceived, totalBytes, paused, exists, startTime }) =>
        ({ id, filename, url, state, error, danger, bytesReceived, totalBytes, paused, exists, startTime }))],
  "downloads.start": ["downloads", async ({ url, filename }, _, s) => {
    guardUrl(url, s);
    return { id: await chrome.downloads.download({ url, conflictAction: "uniquify", ...(filename ? { filename } : {}) }) };
  }],
  "downloads.pause": ["downloads", ({ id }) => chrome.downloads.pause(id)],
  "downloads.resume": ["downloads", ({ id }) => chrome.downloads.resume(id)],
  "downloads.cancel": ["downloads", ({ id }) => chrome.downloads.cancel(id)],
  "downloads.erase": ["downloads", ({ id }) => chrome.downloads.erase({ id })],

  "cookies.list": ["cookies", async (filter, _, s) =>
    (await chrome.cookies.getAll(filter)).filter((c) => !isBlocked(`https://${c.domain.replace(/^\./, "")}`, s.blocked))],
  "cookies.set": ["cookies", (cookie, _, s) => { guardUrl(cookie.url, s); return chrome.cookies.set(cookie); }],
  "cookies.remove": ["cookies", ({ url, name }, _, s) => { guardUrl(url, s); return chrome.cookies.remove({ url, name }); }],

  "siteSettings.get": ["siteSettings", async ({ url, permission }, _, s) => {
    guardUrl(url, s);
    return { permission, setting: (await contentSetting(permission).get({ primaryUrl: url })).setting };
  }],
  "siteSettings.set": ["siteSettings", async ({ url, permission, setting }, _, s) => {
    guardUrl(url, s);
    await contentSetting(permission).set({ primaryPattern: `${new URL(url).origin}/*`, setting });
  }],

  "extensions.list": ["extensions", async () => (await chrome.management.getAll())
    .map(({ id, name, version, enabled, type, description }) => ({ id, name, version, enabled, type, description }))],
  "extensions.setEnabled": ["extensions", ({ id, enabled }) => {
    if (id === chrome.runtime.id) throw new Error("Browser Pilot cannot turn itself off.");
    return chrome.management.setEnabled(id, enabled);
  }],

  "clearData": ["clearData", ({ since, types, origins }) =>
    chrome.browsingData.remove({ since, ...(origins?.length ? { origins } : {}) }, Object.fromEntries(types.map((t) => [t, true])))],
};

function contentSetting(name) {
  const setting = chrome.contentSettings[name];
  if (!setting?.get) throw new Error(`Unknown site permission "${name}".`);
  return setting;
}
