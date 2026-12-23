// Draws extension/icons/*.png with the installed Chrome. Run after changing the design: node scripts/make-icons.js
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { svg } from "./icon.js";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block}</style>${svg(size)}`);
  await writeFile(new URL(`../extension/icons/${size}.png`, import.meta.url), await page.screenshot({ omitBackground: true }));
}
await browser.close();
