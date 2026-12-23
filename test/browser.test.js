import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startAgent, startChrome, startSite, until } from "./harness.js";

const PORT = Number(process.env.TEST_PORT) || 18200;
let site, chrome, agent, home;
before(async () => {
  home = await mkdtemp(join(tmpdir(), "cp-home-"));
  [site, chrome, agent] = await Promise.all([startSite(), startChrome(PORT), startAgent("tester", home, PORT)]);
  await agent.ok("navigate", { url: `${site.url}/` });
});
after(async () => { await agent?.close(); await chrome?.stop(); site?.stop(); await rm(home, { recursive: true, force: true }); });
const currentTab = async () => Number(/^(\d+) .*CURRENT/m.exec(await agent.ok("tabs"))[1]);
const allow = (capabilities) => chrome.popup({ type: "settings", change: { capabilities } });

test("manages tabs and windows", async () => {
  const first = await currentTab();
  await agent.ok("tabs", { action: "new", url: `${site.url}/form` });
  const second = await currentTab();
  assert.notEqual(first, second);
  for (const action of ["pin", "unpin", "mute", "unmute", "activate"]) await agent.ok("tabs", { action, tab: second });
  await agent.ok("tabs", { action: "zoom", tab: second, factor: 1.5 });
  await agent.ok("tabs", { action: "group", tabs: [first, second], title: "Research", color: "blue" });
  assert.equal((await agent.ok("tabs")).match(/group "Research"/g).length, 2);
  await agent.ok("tabs", { action: "ungroup", tabs: [first, second] });
  const win = JSON.parse(await agent.ok("windows", { action: "new", url: `${site.url}/popup` }));
  await agent.ok("tabs", { action: "move", tab: second, window: win.id });
  assert.match(await agent.ok("tabs", { search: "form" }), new RegExp(`${second} \\[window ${win.id}\\]`));
  assert.match(await agent.ok("snapshot", { tab: second }), /textbox "Name"/);
  await agent.ok("windows", { action: "resize", window: win.id, width: 700, height: 600 });
  await agent.ok("tabs", { action: "close", tab: second });
  assert.match(await agent.ok("tabs", { action: "reopen_closed" }), /form/);
  await agent.ok("windows", { action: "close", window: win.id });
  await agent.ok("tabs", { action: "select", tab: first });
});

test("opens internal pages for the user but explains they cannot be controlled", async () => {
  const id = Number(/tab (\d+)/.exec(await agent.ok("tabs", { action: "new", url: "chrome://version" }))[1]);
  assert.match(await agent.fails("snapshot", { tab: id }), /internal Chrome page/);
  assert.match(await agent.ok("navigate", { tab: id, url: `${site.url}/form` }), /textbox "Name"/, "can leave the internal page");
  await agent.ok("tabs", { action: "close", tab: id });
});

test("bookmarks, history and downloads", async () => {
  const folder = JSON.parse(await agent.ok("bookmarks", { action: "add", title: "Pilot" }));
  const mark = JSON.parse(await agent.ok("bookmarks", { action: "add", title: "Test site", url: `${site.url}/`, parent: folder.id }));
  await agent.ok("bookmarks", { action: "update", id: mark.id, title: "Renamed" });
  assert.match(await agent.ok("bookmarks", { query: "Renamed" }), new RegExp(mark.id));
  await agent.ok("bookmarks", { action: "remove", id: folder.id, recursive: true });
  assert.equal(await agent.ok("bookmarks", { query: "Renamed" }), "[]");

  await until(async () => (await agent.ok("history", { query: "Home" })).includes(site.url), "history");
  const { id } = JSON.parse(await agent.ok("downloads", { action: "start", url: `${site.url}/file.txt`, filename: `chrome-pilot-test-${process.pid}.txt` }));
  const done = JSON.parse(await agent.ok("downloads", { action: "wait", id }));
  assert.equal(done.state, "complete");
  assert.equal(await readFile(done.filename, "utf8"), "downloaded");
  await rm(done.filename);
});

test("cookies and other sensitive features stay off until the user allows them", async () => {
  await agent.ok("navigate", { url: `${site.url}/` });
  assert.match(await agent.fails("cookies", { url: site.url }), /not allowed "cookies"/);
  assert.match(await agent.fails("cdp", { method: "Network.getAllCookies" }), /not allowed "cookies"/);
  assert.match(await agent.fails("cdp", { method: "Target.createTarget", params: { url: "about:blank" } }), /not available/);
  assert.match(await agent.fails("browser_settings", { action: "list_extensions" }), /not allowed "extensions"/);
  assert.match(await agent.fails("browser_settings", { action: "clear_data", data: ["cache"], hours: 1 }), /not allowed "clearData"/);
  await allow({ cookies: true, siteSettings: true, extensions: true, clearData: true });
  assert.match(await agent.ok("cookies", { url: site.url }), /secret123/);
  await agent.ok("cookies", { action: "set", url: site.url, name: "a", value: "b" });
  await agent.ok("cookies", { action: "remove", url: site.url, name: "session" });
  assert.doesNotMatch(await agent.ok("cookies", { url: site.url }), /secret123/);
  await agent.ok("browser_settings", { action: "set_permission", url: site.url, permission: "popups", setting: "allow" });
  assert.match(await agent.ok("browser_settings", { action: "get_permission", url: site.url, permission: "popups" }), /allow/);
  assert.match(await agent.ok("browser_settings", { action: "list_extensions" }), /Browser Pilot/);
  await agent.ok("browser_settings", { action: "clear_data", data: ["cache"], hours: 1 });
});

test("a blocked site cannot be opened, read or reached by a link", async () => {
  await agent.ok("navigate", { url: `${site.url}/advanced` });
  await chrome.popup({ type: "settings", change: { blocked: ["localhost"] } });
  const blocked = site.url.replace("127.0.0.1", "localhost");
  assert.match(await agent.fails("navigate", { url: `${blocked}/` }), /blocked/);
  assert.match(await agent.fails("tabs", { action: "new", url: `${blocked}/` }), /blocked/);
  const tab = await currentTab();
  await agent.raw("evaluate", { code: `location.href = "${blocked}/form"` });
  await until(async () => (await agent.ok("tabs")).includes("site blocked by the user"), "the tab to be hidden");
  assert.match(await agent.fails("snapshot", { tab }), /blocked/);
  await chrome.popup({ type: "settings", change: { blocked: [] } });
});

test("pause stops everything at once and resume brings it back", async () => {
  await agent.ok("navigate", { url: `${site.url}/`, new_tab: true });
  assert.equal((await chrome.popup({ type: "status" })).agents[0].name, "tester");
  await chrome.popup({ type: "pause", paused: true });
  assert.match(await agent.fails("snapshot"), /paused/);
  assert.match(await agent.fails("tabs"), /paused/);
  await chrome.popup({ type: "pause", paused: false });
  assert.match(await agent.ok("snapshot"), /Welcome/);
});
