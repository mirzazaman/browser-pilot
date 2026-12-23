import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startAgent, startChrome, startSite } from "./harness.js";

const PORT = Number(process.env.TEST_PORT) || 18100;
let site, chrome, agent, home;
const ref = (snapshot, label) => { const m = new RegExp(`${label}[^\\n]*?\\[ref=(\\w+)\\]`).exec(snapshot); assert.ok(m, `no ref for ${label} in:\n${snapshot}`); return m[1]; };
const open = (path) => agent.ok("navigate", { url: site.url + path });
const act = (...steps) => agent.ok("act", { steps });

before(async () => {
  home = await mkdtemp(join(tmpdir(), "cp-home-"));
  [site, chrome, agent] = await Promise.all([startSite(), startChrome(PORT), startAgent("tester", home, PORT)]);
});
after(async () => { await agent?.close(); await chrome?.stop(); site?.stop(); await rm(home, { recursive: true, force: true }); });

test("connects without any click and opens a page in its own background tab", async () => {
  const page = await open("/");
  assert.match(page, /heading "Welcome"/);
  assert.match(page, /Working in the Chrome profile/);
  assert.match(await agent.ok("tabs"), /Home \| .*CURRENT, group "tester"/);
});

test("fills and sends a whole form in one call, including a file", async () => {
  const file = join(home, "note.txt");
  await writeFile(file, "hello");
  const form = await open("/form");
  const result = await act(
    { action: "fill", target: ref(form, "Name"), value: "Ana" }, { action: "select", target: ref(form, "Colour"), value: "Blue" },
    { action: "check", target: ref(form, "Agree") }, { action: "upload", target: "#fake", value: file }, { action: "click", target: ref(form, "Send") },
  );
  assert.match(result, /5\. click \w+: done/);
  assert.match(await agent.ok("evaluate", { code: "out.textContent" }), /\["name","Ana"\],\["colour","Blue"\],\["agree","on"\],\["file","note.txt:5"\]/);
});

test("submit presses Enter, and press and type go to the focused field", async () => {
  await open("/form");
  await act({ action: "fill", target: "[name=name]", value: "abc" }, { action: "press", value: ["Control+A", "Backspace"] }, { action: "type", value: "xyz", submit: true });
  assert.match(await agent.ok("evaluate", { code: "out.textContent" }), /"name","xyz"/);
});

test("works inside shadow DOM and a frame from another site, right after loading", async () => {
  for (let i = 0; i < 4; i++) {
    const page = await open("/advanced");
    const result = await act({ action: "click", target: ref(page, '"Shadow"') }, { action: "click", target: ref(page, '"In frame"') });
    assert.match(result, /Shadow clicked/);
    assert.match(result, /Frame clicked/, `round ${i}`);
  }
});

test("waits for late content, drags, clicks a canvas by coordinates and scrolls", async () => {
  await open("/advanced");
  assert.match(await act({ action: "click", target: "text=Load" }), /loaded late/);
  assert.match(await act({ action: "drag", target: "#a", to: "#b" }), /dropped/);
  const [x, y] = JSON.parse(/\[[^\]]*\]/.exec(await agent.ok("evaluate", { target: "#c", code: "const r=element.getBoundingClientRect(); return [r.x+10, r.y+20]" }))[0]);
  assert.match(await act({ action: "click", x, y }), /canvas 10,20/);
  await act({ action: "scroll", value: "bottom" });
  assert.match(await agent.ok("evaluate", { code: "scrollY > 1000" }), /true/);
  await act({ action: "scroll", value: "up", amount: 500 }, { action: "scroll", value: "top" });
  assert.match(await agent.ok("evaluate", { code: "scrollY" }), /\n0\n/);
});

test("reports a dialog instead of hanging, and answers it", async () => {
  const home = await open("/");
  const asked = await act({ action: "click", target: ref(home, '"Ask"') });
  assert.match(asked, /confirm dialog is open[\s\S]*Sure\?/);
  assert.match(await agent.fails("read_page"), /dialog is open/);
  assert.match(await agent.ok("snapshot"), /dialog is open/);
  assert.match(await agent.ok("dialog", { accept: true }), /yes/);
});

test("follows pop-ups and links that open a new tab, and notices when they close", async () => {
  const start = await open("/");
  for (const label of ['"Pop up"', '"Form in new tab"']) {
    const result = await act({ action: "click", target: ref(start, label) }, { action: "wait", ms: 300 });
    const id = Number(/New tab (\d+) opened/.exec(result)?.[1]);
    assert.ok(id, result);
    const popup = await agent.ok("snapshot", { tab: id });
    if (label === '"Pop up"') {
      assert.match(popup, /I am a popup/);
      assert.match(await agent.ok("act", { tab: id, steps: [{ action: "click", target: "text=Close me" }] }), /was closed/);
    } else { assert.match(popup, /textbox "Name"/); await agent.ok("tabs", { action: "close", tab: id }); }
    const main = /(\d+) \[[^\n]*Home/.exec(await agent.ok("tabs"))[1];
    await agent.ok("tabs", { action: "select", tab: Number(main) });
  }
});

test("screenshots of a hidden tab are quick, and can show one element, the full page or go to a file", async () => {
  await open("/advanced");
  for (const args of [{}, {}, { target: "#c" }, { full_page: true }]) {
    const start = Date.now();
    const { content, isError } = await agent.raw("screenshot", args);
    assert.ok(!isError && content[0].data.length > 200, JSON.stringify(content).slice(0, 200));
    assert.ok(Date.now() - start < 4000, `${JSON.stringify(args)} took ${Date.now() - start} ms`);
  }
  const path = join(home, "shot.png");
  assert.equal((await agent.raw("screenshot", { path })).content[0].mimeType, "image/png");
  assert.match(await agent.fails("screenshot", { path }), /already exists/);
  assert.match(await agent.ok("save_pdf", { path: join(home, "page.pdf") }), /Saved/);
});

test("reads text as Markdown, and works on pages with a strict security policy", async () => {
  await open("/");
  const page = await agent.ok("read_page");
  assert.match(page, /# Welcome/);
  assert.match(page, /\| Item \| Price \|\n\| --- \| --- \|\n\| Tea \| 3 \|/);
  assert.match(page, /\[Form\]\(http/);
  await open("/csp");
  assert.match(await agent.ok("evaluate", { code: "return document.title" }), /CSP/);
  assert.match(await agent.ok("read_page"), /# Strict/);
});

test("keeps long pages short and finds things in them", async () => {
  const big = await open("/big");
  assert.ok(big.length < 26_000);
  assert.match(big, /more characters/);
  const found = await agent.ok("snapshot", { search: "Item number 2999" });
  assert.match(found, /^1 matching/);
  assert.match(await act({ action: "click", target: ref(found, "Item number 2999") }), /item2999/);
  const start = Date.now();
  assert.match(await agent.ok("navigate", { action: "back" }), /Big/);
  assert.match(await agent.ok("navigate", { action: "forward" }), /item2999/);
  assert.ok(Date.now() - start < 8000, "back and forward are quick even from Chrome's page cache");
  assert.match(await agent.fails("navigate", { action: "forward" }), /no page to go forward/);
});

test("shows console and network logs without revealing cookies", async () => {
  await open("/advanced");
  assert.match(await agent.ok("logs", { kind: "console" }), /test error/);
  const network = await agent.ok("logs", { kind: "network", filter: "/advanced" });
  const detail = await agent.ok("logs", { kind: "network", request: Number(/^(\d+)\. GET 200 document/m.exec(network.split("\n").findLast((l) => l.includes("document")))[1]) });
  assert.match(detail, /Response 200/);
  assert.doesNotMatch(detail, /secret123/);
});

test("emulates a phone and goes back to normal", async () => {
  await open("/");
  await agent.ok("emulate", { width: 390, height: 844, mobile: true, color_scheme: "dark", timezone: "Asia/Tokyo" });
  assert.match(await agent.ok("evaluate", { code: "[screen.width, matchMedia('(prefers-color-scheme: dark)').matches, Intl.DateTimeFormat().resolvedOptions().timeZone].join()" }), /390,true,Asia\/Tokyo/);
  await agent.ok("emulate", { reset: true });
  assert.doesNotMatch(await agent.ok("evaluate", { code: "screen.width+Intl.DateTimeFormat().resolvedOptions().timeZone" }), /390|Tokyo/);
});

test("errors say what went wrong and what to do", async () => {
  await open("/");
  const failed = await agent.raw("act", { steps: [{ action: "click", target: "text=Nope", timeout: 500 }, { action: "click", target: "text=Ask" }] });
  assert.ok(failed.isError);
  assert.match(failed.content[0].text, /FAILED[\s\S]*Later steps were not run[\s\S]*Home/);
  assert.match(await agent.fails("act", { steps: [{ action: "click", target: "e99999" }] }), /newest snapshot/);
  assert.match(await agent.fails("navigate", { url: "javascript:alert(1)" }), /cannot open/);
  assert.match(await agent.fails("snapshot", { tab: 1 }), /not open any more/);
  assert.match(await agent.fails("navigate", { url: "http://127.0.0.1:1/" }), /ERR_/);
  assert.match(await open("/"), /Welcome/, "still usable afterwards");
});
