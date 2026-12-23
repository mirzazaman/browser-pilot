// Knows the Chrome and Edge profiles on this computer: their names, which one an extension install lives in, and how to open one.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { EXTENSION_ID, STORE_IDS } from "./constants.js";

const { env, platform } = process;
const programs = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
const support = join(homedir(), "Library", "Application Support");
const BROWSERS = {
  win32: [
    { browser: "Chrome", data: join(env.LOCALAPPDATA ?? "", "Google", "Chrome", "User Data"), paths: programs.map((d) => join(d, "Google", "Chrome", "Application", "chrome.exe")) },
    { browser: "Edge", data: join(env.LOCALAPPDATA ?? "", "Microsoft", "Edge", "User Data"), paths: programs.map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe")) },
  ],
  darwin: [
    { browser: "Chrome", data: join(support, "Google", "Chrome"), paths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] },
    { browser: "Edge", data: join(support, "Microsoft Edge"), paths: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"] },
  ],
}[platform] ?? [
  { browser: "Chrome", data: join(homedir(), ".config", "google-chrome"), paths: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"] },
  { browser: "Edge", data: join(homedir(), ".config", "microsoft-edge"), paths: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"] },
];
// A browser started with its own data folder can be named here.
if (env.CHROME_PILOT_USER_DATA) BROWSERS.splice(0, BROWSERS.length, { browser: "Chrome", data: env.CHROME_PILOT_USER_DATA, paths: [env.CHROME_PATH, ...BROWSERS[0].paths].filter(Boolean) });

const storage = (profile, extensionId) => join(profile.data, profile.directory, "Local Extension Settings", extensionId);

/** [{ browser: "Edge", directory: "Profile 1", name: "Work", ... }]. Only names are read, never account details. */
export async function listProfiles() {
  const lists = await Promise.all(BROWSERS.map(async (b) => {
    try {
      const { profile } = JSON.parse(await readFile(join(b.data, "Local State"), "utf8"));
      return Object.entries(profile.info_cache).map(([directory, { name }]) => ({ ...b, directory, name }));
    } catch { return []; }
  }));
  return lists.flat();
}

/** Finds the profile an install belongs to by looking for its id in our own extension's storage. Best effort. */
export async function profileOfInstall(installId, extensionId) {
  for (const profile of await listProfiles()) {
    const folder = storage(profile, extensionId);
    const files = await readdir(folder).catch(() => []);
    for (const file of files.filter((f) => /\.(log|ldb)$/.test(f))) {
      const data = await readFile(join(folder, file)).catch(() => null);
      if (data?.includes(installId)) return profile;
    }
  }
  return null;
}

/** Opens a profile, or without one the browser that has the extension, or else whichever is installed. */
export async function launchBrowser(profile) {
  const withExtension = profile ?? (await listProfiles()).find((p) => [EXTENSION_ID, ...STORE_IDS].some((id) => existsSync(storage(p, id))));
  const path = (withExtension ? withExtension.paths : BROWSERS.flatMap((b) => b.paths)).find((p) => existsSync(p));
  if (!path) throw new Error("Could not find Chrome or Edge on this computer. Ask the user to open their browser.");
  spawn(path, profile ? [`--profile-directory=${profile.directory}`] : [], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}
