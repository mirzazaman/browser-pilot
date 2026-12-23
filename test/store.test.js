// Runs the exact zip that goes to the Chrome Web Store.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildStore } from "../scripts/build-store.js";
import { sleep, startAgent, startChrome, startSite, until } from "./harness.js";

const PORT = Number(process.env.TEST_PORT) || 18400;
let site, chrome, home;
const agents = [];
const agent = async (name) => { const a = await startAgent(name, home, PORT, { CHROME_PILOT_STORE_ID: chrome.id }); agents.push(a); return a; };
before(async () => {
  home = await mkdtemp(join(tmpdir(), "cp-home-"));
  [site, chrome] = await Promise.all([startSite(), startChrome(PORT, { store: true })]);
});
after(async () => { await Promise.all(agents.map((a) => a.close())); await chrome?.stop(); site?.stop(); await rm(home, { recursive: true, force: true }); });

test("the package has no private key and only the permissions it needs", async () => {
  const { files } = await buildStore();
  const manifest = JSON.parse(files["manifest.json"]);
  assert.ok(!files["pairing.json"] && !manifest.key);
  assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1/*"]);
  assert.ok(!["cookies", "management", "browsingData", "contentSettings", "sessions"].some((p) => [...manifest.permissions, ...manifest.optional_permissions].includes(p)));
  assert.doesNotMatch(manifest.name, /chrome|google/i);
});

test("nothing works until the user clicks Allow, and Don't allow is respected", async () => {
  const refused = await agent("refused");
  const waiting = refused.fails("tabs");
  await chrome.answer("refused", false);
  assert.match(await waiting, /not connected/);
  await sleep(4000);
  assert.ok(!(await chrome.targets()).some((t) => t.url.includes("/pair.html")), "does not ask again straight away");
  await refused.close();
});

test("after Allow it works, with no access beyond this computer's address", async () => {
  await chrome.popup({ type: "scan" });
  const first = await agent("first");
  const opening = first.ok("navigate", { url: `${site.url}/advanced` });
  await chrome.answer("first", true);
  const page = await opening;
  const ref = (label) => new RegExp(`"${label}"[^\\n]*?\\[ref=(\\w+)\\]`).exec(page)[1];
  const result = await first.ok("act", { steps: [{ action: "click", target: ref("Shadow") }, { action: "click", target: ref("In frame") }] });
  assert.match(result, /Shadow clicked[\s\S]*Frame clicked/);
  assert.ok((await first.raw("screenshot")).content[0].data.length > 200);
  const popped = await (await first.ok("navigate", { url: `${site.url}/` }), first.ok("act", { steps: [{ action: "click", target: "text=Pop up" }, { action: "wait", ms: 300 }] }));
  assert.match(popped, /New tab \d+ opened/);
  assert.equal(Object.keys(JSON.parse(await readFile(join(home, "approved.json"), "utf8"))).length, 1);
});

test("sensitive features are left out, and optional ones wait for the user", async () => {
  const [, first] = agents;
  assert.match(await first.fails("cookies", { url: site.url }), /does not include "cookies"/);
  assert.match(await first.fails("cdp", { method: "Network.getAllCookies" }), /does not include "cookies"/);
  assert.match(await first.fails("browser_settings", { action: "list_extensions" }), /does not include/);
  assert.match(await first.fails("bookmarks", { query: "x" }), /not allowed "bookmarks"/);
  assert.match(await first.fails("tabs", { action: "reopen_closed" }), /cannot reopen/);
});

test("later agents connect without asking, until the user withdraws the approval", async () => {
  const second = await agent("second");
  assert.match(await second.ok("navigate", { url: `${site.url}/form` }), /textbox "Name"/);
  await chrome.popup({ type: "forget" });
  await until(async () => !(await chrome.popup({ type: "status" })).agents.length, "agents to be disconnected");
  assert.match(await second.fails("snapshot"), /not connected|asking the user/);
});
