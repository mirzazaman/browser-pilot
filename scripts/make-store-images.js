// npm run store:images: draws the store pictures from the real extension, running in a throwaway Chrome.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { svg } from "./icon.js";
import { sleep, startAgent, startChrome } from "../test/harness.js";

const PORT = 18900, AGENT = "My AI agent";
const out = (name) => new URL(`../store/${name}`, import.meta.url);
const SHOP = `<!doctype html><html lang=en><title>Leaf & Kettle: order</title><style>body{font:17px/1.5 system-ui;margin:0;color:#23312a;background:#f6f4ec}header{background:#2f5d46;color:#fff;padding:18px 40px;font-weight:700;font-size:21px}
main{display:grid;grid-template-columns:1fr 1fr;gap:18px 28px;max-width:640px;padding:32px 40px}h1{grid-column:1/-1;margin:0;font-size:30px}label{display:grid;gap:6px;font-weight:600}input,select{font:inherit;padding:10px;border:1px solid #b9c4bb;border-radius:8px;background:#fff}button{grid-column:1/-1;justify-self:start;font:inherit;font-weight:700;background:#2f5d46;color:#fff;border:0;border-radius:8px;padding:12px 24px}</style>
<header>Leaf & Kettle</header><main><h1>Order tea</h1><label>Tea<select><option>Assam</option><option>Darjeeling</option><option>Sencha</option></select></label><label>Bags<input id=n type=number></label><label>Name<input id=name></label><label>Deliver on<input id=day></label><button type=button>Review order</button></main></html>`;

const home = await mkdtemp(join(tmpdir(), "cp-home-"));
const site = createServer((_, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SHOP));
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const chrome = await startChrome(PORT, { store: true });
const agent = await startAgent(AGENT, home, PORT, { CHROME_PILOT_STORE_ID: chrome.id });

async function capture(targetId, width, height, before) {
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  await chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false }, sessionId);
  await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, sessionId);
  await sleep(1200);
  if (before) await chrome.send("Runtime.evaluate", { expression: before }, sessionId);
  await sleep(300);
  const { result } = await chrome.send("Runtime.evaluate", { expression: "Math.ceil(document.querySelector('body > :last-of-type, main').parentElement.getBoundingClientRect().height)" }, sessionId);
  const clip = { x: 0, y: 0, width, height: Math.min(height, result.value), scale: 1 };
  const { data } = await chrome.send("Page.captureScreenshot", { clip }, sessionId);
  await chrome.send("Target.detachFromTarget", { sessionId });
  return `data:image/png;base64,${data}`;
}
const popup = async (height, before) => {
  const { targetId } = await chrome.send("Target.createTarget", { url: `chrome-extension://${chrome.id}/popup.html` });
  const image = await capture(targetId, 340, height, before);
  await chrome.send("Target.closeTarget", { targetId });
  return image;
};

const opening = agent.ok("navigate", { url: `http://127.0.0.1:${site.address().port}/` });
const pairImage = await capture((await chrome.pairPage(AGENT)).targetId, 480, 700);
await chrome.answer(AGENT, true);
await opening;
await agent.ok("act", { steps: [{ action: "select", target: "select", value: "Darjeeling" }, { action: "fill", target: "#n", value: "40" }, { action: "fill", target: "#name", value: "Ana Lopez" }, { action: "fill", target: "#day", value: "Friday" }] });
const pageTarget = (await chrome.targets()).find((t) => t.title.startsWith("Leaf"));
const pageImage = await capture(pageTarget.targetId, 900, 560);
await chrome.popup({ type: "rename", name: "Personal" });
await chrome.popup({ type: "settings", change: { blocked: ["mybank.example"] } });
const popupImage = await popup(900);
const settingsImage = await popup(900, "document.querySelectorAll('details').forEach(d=>d.open=true)");
await agent.close(); await chrome.stop(); site.close(); await rm(home, { recursive: true, force: true });

const STYLE = `<style>*{box-sizing:border-box}body{margin:0;width:1280px;height:800px;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;background:#ede8fa;color:#1b1826}h1{font-size:46px;line-height:1.12;margin:0;letter-spacing:-.01em;text-wrap:balance}p{font-size:22px;line-height:1.45;margin:18px 0 0;color:#4a4460}
img{display:block;border-radius:14px;box-shadow:0 18px 50px #2b185f38}.split{display:grid;grid-template-columns:470px 1fr;gap:70px;align-items:center;height:100%;padding:0 80px}.split img{justify-self:center}</style>`;
const pages = {
  "screenshot-1.png": `${STYLE}<div style="padding:52px 80px 0"><h1>Your AI agent, in your own browser</h1><p>It fills in forms, clicks and reads. The toolbar button shows what it controls.</p></div>
    <img src="${pageImage}" style="position:absolute;left:80px;top:206px;width:900px"><img src="${popupImage}" style="position:absolute;right:80px;top:252px;width:340px;border-radius:10px">`,
  "screenshot-2.png": `${STYLE}<div class="split"><div><h1>Nothing happens until you click Allow</h1><p>You approve once. It talks only to the program on your own computer.</p></div><img src="${pairImage}" style="max-width:100%"></div>`,
  "screenshot-3.png": `${STYLE}<div class="split"><div><h1>You decide what it can use</h1><p>Bookmarks, history and downloads stay off until you want them. Block any site, or pause everything.</p></div><img src="${settingsImage}" style="max-height:720px"></div>`,
};
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
for (const [name, html] of Object.entries(pages)) { await page.setContent(html); await writeFile(out(name), await page.screenshot()); }
await page.setViewportSize({ width: 440, height: 280 });
await page.setContent(`<body style="margin:0;height:280px;display:grid;place-items:center;background:#ede8fa">${svg(170)}`);
await writeFile(out("promo-440x280.png"), await page.screenshot());
await page.setViewportSize({ width: 300, height: 300 });
await page.setContent(`<style>*{margin:0}svg{display:block}</style>${svg(300)}`);
await writeFile(out("logo-300.png"), await page.screenshot({ omitBackground: true }));
await browser.close();
process.exit(0);
