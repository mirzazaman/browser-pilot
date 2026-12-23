import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";
import { EXTENSION_ORIGIN } from "../server/src/constants.js";
import { sleep, startAgent, startChrome, startSite, until } from "./harness.js";

const PORT = Number(process.env.TEST_PORT) || 18300;
let site, home, agent, work, personal;
before(async () => {
  home = await mkdtemp(join(tmpdir(), "cp-home-"));
  [site, agent, work, personal] = await Promise.all([startSite(), startAgent("tester", home, PORT), startChrome(PORT), startChrome(PORT)]);
  await Promise.all([work.popup({ type: "rename", name: "Work" }), personal.popup({ type: "rename", name: "Personal" })]);
});
after(async () => { await agent?.close(); await Promise.all([work?.stop(), personal?.stop()]); site?.stop(); await rm(home, { recursive: true, force: true }); });

test("with several profiles it asks which one, then stays in it", async () => {
  await until(async () => { const l = await agent.ok("profiles"); return l.includes('"Work"') && l.includes('"Personal"'); }, "both profiles");
  assert.match(await agent.fails("navigate", { url: `${site.url}/` }), /Several Chrome profiles are connected/);
  assert.match(await agent.fails("profiles", { action: "select", name: "Nobody" }), /No connected profile/);
  await agent.ok("profiles", { action: "select", name: "personal" });
  await agent.ok("navigate", { url: `${site.url}/form` });
  await agent.ok("profiles", { action: "select", name: "Work" });
  await agent.ok("navigate", { url: `${site.url}/popup` });
  assert.doesNotMatch(await agent.ok("tabs"), /\/form/);
  await agent.ok("profiles", { action: "select", name: "Personal" });
  assert.match(await agent.ok("snapshot"), /textbox "Name"/, "each profile keeps its own current tab");
});

test("a second agent connects by itself, but cannot take a tab that is in use", async () => {
  const other = await startAgent("other", home, PORT);
  try {
    await until(async () => (await other.ok("profiles")).includes("Personal"), "second agent", 20_000);
    await other.ok("profiles", { action: "select", name: "Personal" });
    const line = (await other.ok("tabs")).split("\n").find((l) => l.includes("/form"));
    assert.match(line, /used by another agent/);
    assert.match(await other.fails("snapshot", { tab: Number(line.split(" ")[0]) }), /Another agent is controlling/);
    assert.match(await other.ok("navigate", { url: `${site.url}/` }), /Welcome/);
  } finally { await other.close(); }
});

test("websites, fake extensions and extensions with another key are turned away", async () => {
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/chrome-pilot`)).headers.get("access-control-allow-origin"), null);
  const outcome = (origin, answer) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/extension`, { origin });
    ws.on("message", (m) => { if (JSON.parse(m).type === "hello") ws.send(JSON.stringify(answer)); else resolve("accepted"); });
    ws.on("error", () => resolve("refused"));
    ws.on("close", () => resolve("closed"));
  });
  const hello = { type: "hello", installId: "x", nonce: "y", proof: "0".repeat(64) };
  assert.equal(await outcome("https://evil.example", hello), "refused");
  assert.equal(await outcome(EXTENSION_ORIGIN, hello), "closed");
  assert.equal(await outcome(EXTENSION_ORIGIN, { type: "ready", info: { name: "x" } }), "closed");
});

test("a renamed profile is also found by the name that Chrome gives it", async () => {
  const chromeName = await until(async () => {
    const state = JSON.parse(await readFile(join(work.profile, "Local State"), "utf8").catch(() => "{}"));
    return state.profile?.info_cache?.Default?.name;
  }, "Chrome's own profile name", 30_000);
  const other = await startAgent("names", home, PORT, { CHROME_PILOT_USER_DATA: work.profile });
  try {
    const list = await until(async () => { const l = JSON.parse(await other.ok("profiles")).connected; return l.length === 2 && l; }, "both profiles", 20_000);
    assert.equal(list.find((p) => p.name === "Work").browserName, chromeName);
    assert.equal(list.find((p) => p.name === "Personal").browserName, undefined);
    assert.ok((await other.ok("profiles", { action: "select", name: chromeName.toUpperCase() })).includes(`"Work" (Chrome calls it "${chromeName}")`));
    await other.ok("profiles", { action: "select", name: "Work" });
    // Two different accounts that answer to one name: never guess.
    await personal.popup({ type: "rename", name: chromeName });
    assert.match(await other.fails("profiles", { action: "select", name: chromeName }), /Several profiles are called/);
    await other.ok("profiles", { action: "select", name: list.find((p) => p.name === "Personal").id });
  } finally {
    await personal.popup({ type: "rename", name: "Personal" });
    await other.close();
  }
});

test("says so when the profile in use is closed", async () => {
  await personal.stop();
  personal = null;
  await sleep(300);
  assert.match(await agent.fails("snapshot"), /closed or paused/);
  await agent.ok("profiles", { action: "select", name: "Work" });
  assert.match(await agent.ok("snapshot"), /popup/i);
});
