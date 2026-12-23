// User-controlled settings. They are enforced here in the extension, so an agent cannot get around them.
const ALL = {
  bookmarks: { permission: "bookmarks", label: "Bookmarks", hint: "Search, add, edit and remove", on: true },
  history: { permission: "history", label: "History", hint: "Search and remove entries", on: true },
  downloads: { permission: "downloads", label: "Downloads", hint: "Start, list and manage", on: true },
  cookies: { permission: "cookies", label: "Cookies", hint: "Can expose your logged-in sessions", on: false },
  siteSettings: { permission: "contentSettings", label: "Site permissions", hint: "Camera, location, pop-ups and similar", on: false },
  extensions: { permission: "management", label: "Other extensions", hint: "List, turn on and turn off", on: false },
  clearData: { permission: "browsingData", label: "Clear browsing data", hint: "Cannot be undone", on: false },
};
const { permissions, optional_permissions: optional = [] } = chrome.runtime.getManifest();
/** What this edition can offer. Optional ones start off, and Chrome asks the user when they switch one on. */
export const CAPABILITIES = Object.fromEntries(Object.entries(ALL)
  .filter(([, c]) => permissions.includes(c.permission) || optional.includes(c.permission))
  .map(([key, c]) => [key, optional.includes(c.permission) ? { ...c, on: false, optional: true } : c]));

const DEFAULTS = {
  paused: false,
  blocked: [],
  capabilities: Object.fromEntries(Object.entries(CAPABILITIES).map(([k, v]) => [k, v.on])),
};

// Kept in memory because every agent command checks them.
let cached = null;
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.settings) cached = null; });

export async function getSettings() {
  if (!cached) cached = chrome.storage.local.get("settings");
  const { settings = {} } = await cached;
  return { ...DEFAULTS, ...settings, capabilities: { ...DEFAULTS.capabilities, ...settings.capabilities } };
}

let writing = Promise.resolve();
export function updateSettings(change) {
  const next = writing.then(async () => {
    const settings = { ...(await getSettings()), ...change };
    await chrome.storage.local.set({ settings });
    cached = null;
    return settings;
  });
  writing = next.catch(() => {});
  return next;
}

/** "bank.com" also covers "www.bank.com". */
export function isBlocked(url, blocked) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return blocked.some((entry) => host === entry || host.endsWith("." + entry));
}

/** Turns what a person types ("https://www.Bank.com/login", "*.bank.com") into a bare host. */
export function normalizeHost(text) {
  const value = text.trim().toLowerCase().replace(/^\*\./, "");
  if (!value) return null;
  try { return new URL(value.includes("://") ? value : `http://${value}`).hostname || null; } catch { return null; }
}
