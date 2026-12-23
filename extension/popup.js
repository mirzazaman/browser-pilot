import { STORE } from "./build.js";
import { CAPABILITIES, normalizeHost } from "./settings.js";

const $ = (id) => document.getElementById(id);
const ask = (type, data) => chrome.runtime.sendMessage({ type, ...data });
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

async function render() {
  const { agents, settings, profileName } = await ask("status");
  const { paused } = settings;
  const state = $("state");
  state.textContent = paused ? "Paused" : agents.length ? "Connected" : "Waiting for an agent";
  state.dataset.kind = paused ? "paused" : agents.length ? "ok" : "";
  $("pause").textContent = paused ? "Resume" : "Pause";
  $("pause").className = paused ? "primary" : "";
  $("pause").onclick = async () => { await ask("pause", { paused: !paused }); render(); };

  $("agents").replaceChildren(...(agents.length ? agents.map((agent) => el("div", {},
    el("h2", { textContent: agent.name }),
    agent.tabs.length
      ? el("ul", {}, ...agent.tabs.map((tab) => el("li", {},
          el("span", { textContent: tab.title, title: tab.title }),
          el("button", { className: "small", textContent: "Release", onclick: async () => { await ask("release", { tabId: tab.id }); render(); } }))))
      : el("p", { className: "muted", textContent: "Not controlling any tab right now." })))
    : [el("p", { className: "muted", textContent: paused ? "Agents cannot do anything in this browser until you resume." : "Ready. Ask your agent to use this browser and it connects by itself." })]));
  if (document.activeElement !== $("name")) $("name").value = profileName ?? "";
  return settings;
}

const settings = await render();
$("capabilities").append(...Object.entries(CAPABILITIES).map(([key, { label, hint, optional, permission }]) => el("label", { className: "toggle" },
  el("span", {}, label, el("small", { textContent: hint })),
  el("input", {
    type: "checkbox", checked: settings.capabilities[key],
    onchange: async (e) => {
      if (optional) { // Chrome shows its own question; the background worker saves the answer
        const box = e.target;
        if (box.checked) box.checked = await chrome.permissions.request({ permissions: [permission] });
        else await chrome.permissions.remove({ permissions: [permission] });
        return;
      }
      settings.capabilities[key] = e.target.checked; ask("settings", { change: { capabilities: settings.capabilities } });
    },
  }))));

$("name").onchange = (e) => ask("rename", { name: e.target.value });

$("blocked").value = settings.blocked.join("\n");
$("save").onclick = async () => {
  const lines = $("blocked").value.split("\n").filter((l) => l.trim());
  const hosts = lines.map(normalizeHost);
  const bad = lines.find((_, i) => !hosts[i]);
  if (bad) { $("saved").textContent = `"${bad.trim()}" is not a site address.`; return; }
  const blocked = [...new Set(hosts)];
  await ask("settings", { change: { blocked } });
  $("blocked").value = blocked.join("\n");
  $("saved").textContent = "Saved";
  render();
};
$("forget").hidden = !STORE;
$("forget-button").onclick = async () => { await ask("forget"); render(); };
ask("scan");
setInterval(render, 2000);
