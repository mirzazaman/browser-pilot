// npm run store: builds the Chrome Web Store edition, store/browser-pilot-<version>.zip.
// Same code as extension/, but it asks the user to approve, and has only the permissions it cannot do without.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NEVER = new Set(["pairing.json"]); // holds this computer's private key

export async function buildStore() {
  const files = {};
  const entries = await readdir(join(ROOT, "extension"), { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((e) => e.isFile() && !NEVER.has(e.name) && !e.name.startsWith("."))) {
    const path = join(entry.parentPath, entry.name);
    files[path.slice(join(ROOT, "extension").length + 1).replaceAll("\\", "/")] = await readFile(path);
  }
  const manifest = JSON.parse(files["manifest.json"]);
  delete manifest.key; // the store assigns its own
  Object.assign(manifest, {
    name: "Browser Pilot for AI Agents",
    short_name: "Browser Pilot",
    description: "Let an AI agent on your computer open pages, click, type and read for you. Works only with your approval, and you can pause it.",
    permissions: ["alarms", "debugger", "storage", "tabGroups", "tabs", "webNavigation"],
    optional_permissions: ["bookmarks", "downloads", "history"],
    host_permissions: ["http://127.0.0.1/*"],
  });
  if (manifest.name.length > 75 || manifest.description.length > 132) throw new Error("Name or description is too long for the store.");
  files["manifest.json"] = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);

  const flag = files["build.js"].toString();
  if (!flag.includes("STORE = false")) throw new Error("STORE flag not found in extension/build.js");
  files["build.js"] = Buffer.from(flag.replace("STORE = false", "STORE = true"));

  const { key } = JSON.parse(await readFile(join(ROOT, "extension", "pairing.json"), "utf8").catch(() => "{}"));
  for (const [name, data] of Object.entries(files)) if (key && Buffer.from(data).includes(key)) throw new Error(`${name} contains the private key.`);
  return { version: manifest.version, files, zip: zipSync(files, { level: 9 }) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, files, zip } = await buildStore();
  const path = join(ROOT, "store", `browser-pilot-${version}.zip`);
  await mkdir(join(ROOT, "store"), { recursive: true });
  await writeFile(path, zip);
  console.log(`${path}\n${Object.keys(files).sort().join("\n")}`);
}
