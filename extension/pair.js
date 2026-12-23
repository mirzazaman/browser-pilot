const params = new URLSearchParams(location.search);
document.getElementById("client").textContent = params.get("client") || "An AI agent";
const decide = (allow) => chrome.runtime.sendMessage({ type: "pair", port: Number(params.get("port")), allow });
document.getElementById("allow").onclick = () => decide(true);
document.getElementById("deny").onclick = () => decide(false);
