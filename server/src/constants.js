// Shared facts about the extension. This ID is fixed by the "key" in extension/manifest.json.
export const EXTENSION_ID = "dmjffknlhjbhlnofnanikhffgkoahlpg";
// The IDs that extension stores give their edition (Edge Add-ons, Chrome Web Store). Add each one after the first upload;
// until then that edition cannot connect.
export const STORE_IDS = [
  "haopkapjjbbkoaedmgdepagafiiobejn", // Edge Add-ons
  process.env.CHROME_PILOT_STORE_ID,
].filter(Boolean);
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const ORIGINS = [EXTENSION_ID, ...STORE_IDS].map((id) => `chrome-extension://${id}`);
export const HOST = "127.0.0.1";
// Keep in step with extension/background.js. One port per running agent.
const FIRST_PORT = Number(process.env.CHROME_PILOT_TEST_PORT) || 17310; // tests use their own range
export const PORTS = Array.from({ length: 10 }, (_, i) => FIRST_PORT + i);
