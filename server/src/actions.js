// The steps behind the `act` tool.
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

const REF = /^(f\d+)?e\d+$/;
const MAX_UPLOAD = 45 * 1024 * 1024; // Playwright's in-memory limit is 50 MB
const list = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

/** Turns "e12" or a Playwright selector into a locator that points at exactly one element. */
export async function locate(page, target) {
  if (!target) throw new Error("This action needs a target: a ref such as e12 from the snapshot, or a selector.");
  if (!REF.test(target)) return page.locator(target);
  const locator = page.getByRef(target);
  if (!(await locator.count().catch(() => 0))) throw new Error(`Element ${target} is not on the page any more. Use a ref from the newest snapshot.`);
  return locator;
}

async function files(paths) {
  if (!paths.length) throw new Error("upload needs value: one or more absolute file paths.");
  return Promise.all(paths.map(async (path) => {
    if ((await stat(path)).size > MAX_UPLOAD) throw new Error(`${path} is larger than 45 MB, the most that can be uploaded.`);
    return { name: basename(path), mimeType: "", buffer: await readFile(path) };
  }));
}

const point = (s) => (s.x != null && s.y != null ? [s.x, s.y] : null);

async function click(page, s, options = {}) {
  const at = point(s);
  if (!at) return (await locate(page, s.target)).click({ ...options, modifiers: s.modifiers, timeout: s.timeout });
  for (const m of s.modifiers ?? []) await page.keyboard.down(m);
  try { await page.mouse.click(...at, options); }
  finally { for (const m of s.modifiers ?? []) await page.keyboard.up(m); }
}

const ACTIONS = {
  click: (page, s) => click(page, s),
  double_click: (page, s) => click(page, s, { clickCount: 2 }),
  right_click: (page, s) => click(page, s, { button: "right" }),
  middle_click: (page, s) => click(page, s, { button: "middle" }),
  async hover(page, s) {
    const at = point(s);
    return at ? page.mouse.move(...at) : (await locate(page, s.target)).hover({ timeout: s.timeout });
  },
  async fill(page, s) {
    const field = await locate(page, s.target);
    await field.fill(String(s.value ?? ""), { timeout: s.timeout });
    if (s.submit) await field.press("Enter");
  },
  async type(page, s) {
    const text = String(s.value ?? "");
    if (s.target) await (await locate(page, s.target)).pressSequentially(text, { delay: 20, timeout: 10_000 + text.length * 60 });
    else await page.keyboard.type(text, { delay: 20 });
    if (s.submit) await page.keyboard.press("Enter");
  },
  async press(page, s) {
    if (!s.value) throw new Error('press needs value: a key such as "Enter" or "Control+A".');
    for (const key of list(s.value)) await (s.target ? (await locate(page, s.target)).press(key, { timeout: s.timeout }) : page.keyboard.press(key));
  },
  async select(page, s) {
    const field = await locate(page, s.target);
    await field.selectOption(list(s.value).map(String), { timeout: s.timeout });
  },
  check: async (page, s) => (await locate(page, s.target)).check({ timeout: s.timeout }),
  uncheck: async (page, s) => (await locate(page, s.target)).uncheck({ timeout: s.timeout }),
  async upload(page, s) {
    const payload = await files(list(s.value));
    const target = await locate(page, s.target);
    const isInput = await target.evaluate((el) => el instanceof HTMLInputElement && el.type === "file");
    if (isInput) return target.setInputFiles(payload);
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), target.click()]);
    await chooser.setFiles(payload);
  },
  async drag(page, s) {
    const from = point(s);
    if (!from) return (await locate(page, s.target)).dragTo(await locate(page, s.to), { timeout: s.timeout });
    if (s.to_x == null || s.to_y == null) throw new Error("drag from x, y needs to_x and to_y.");
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(s.to_x, s.to_y, { steps: 12 });
    await page.mouse.up();
  },
  async scroll(page, s) {
    if (!s.value) {
      if (!s.target) throw new Error('scroll needs a target to bring into view, or value: "up", "down", "left", "right", "top" or "bottom".');
      return (await locate(page, s.target)).scrollIntoViewIfNeeded({ timeout: s.timeout });
    }
    const move = (el, [direction, amount]) => {
      const box = el === document.documentElement ? document.scrollingElement ?? el : el;
      const page = (size) => amount ?? size * 0.85;
      if (direction === "top") box.scrollTo({ top: 0, behavior: "instant" });
      else if (direction === "bottom") box.scrollTo({ top: box.scrollHeight, behavior: "instant" });
      else box.scrollBy({
        top: { up: -1, down: 1 }[direction] * page(box.clientHeight) || 0,
        left: { left: -1, right: 1 }[direction] * page(box.clientWidth) || 0, behavior: "instant",
      });
    };
    if (!["up", "down", "left", "right", "top", "bottom"].includes(s.value)) throw new Error(`scroll does not understand "${s.value}".`);
    await (s.target ? await locate(page, s.target) : page.locator("html")).evaluate(move, [s.value, s.amount]);
  },
  async wait(page, s) {
    if (s.target || s.value) {
      const locator = s.target ? (REF.test(s.target) ? page.getByRef(s.target) : page.locator(s.target)) : page.getByText(String(s.value));
      return locator.first().waitFor({ state: s.gone ? "hidden" : "visible", timeout: s.timeout ?? 15_000 });
    }
    await new Promise((r) => setTimeout(r, Math.min(s.ms ?? 1000, 30_000)));
  },
};
export const ACTION_NAMES = Object.keys(ACTIONS);

export const describeStep = (s) => [s.action, s.target ?? (point(s) ? `(${s.x}, ${s.y})` : null), s.to && `to ${s.to}`].filter(Boolean).join(" ");

/** Runs one step. Returns false if a dialog opened and is now waiting for an answer. */
export async function runStep(state, step) {
  const { page } = state;
  const started = new Set();
  let navigating = false;
  const onRequest = (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigating = true;
    if (["document", "xhr", "fetch", "script"].includes(r.resourceType())) started.add(r);
  };
  const onDone = (r) => started.delete(r);
  page.on("request", onRequest).on("requestfinished", onDone).on("requestfailed", onDone);
  try {
    return await state.unlessDialog(async () => {
      try { await ACTIONS[step.action](page, step); }
      catch (error) { if (page.isClosed()) return; throw error; } // the step closed its own tab; the report says so
      // Give the page a moment to react, so the snapshot shows the result and not the state before it.
      await new Promise((r) => setTimeout(r, 120));
      if (navigating) await page.waitForLoadState("load", { timeout: 8000 }).catch(() => {});
      const deadline = Date.now() + 2500;
      while (started.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      if (navigating || step.action !== "hover") await new Promise((r) => setTimeout(r, 80));
    });
  } finally {
    page.off("request", onRequest).off("requestfinished", onDone).off("requestfailed", onDone);
  }
}
