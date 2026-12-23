// Lets Playwright believe it is talking to a whole browser over CDP, while every command goes through the
// extension to individual tabs. Uses Playwright's public ConnectOverCDPTransport interface.

const CONTEXT_ID = "chrome-pilot";
const rootSession = (tabId) => `tab-${tabId}`;

export class ExtensionTransport {
  onmessage; onclose;
  #link; #hooks; #tabs = new Map(); #children = new Map(); #closed = false;

  /** hooks: createTab(url) and closeTab(tabId), for when Playwright code opens or closes pages itself. */
  constructor(link, hooks) { this.#link = link; this.#hooks = hooks; }

  // ---- Playwright -> Chrome ----

  send(message) {
    this.#handle(message).then(
      (result) => this.#deliver({ id: message.id, sessionId: message.sessionId, result: result ?? {} }),
      (error) => this.#deliver({ id: message.id, sessionId: message.sessionId, error: { code: -32000, message: error.message } }),
    );
  }

  async #handle({ sessionId, method, params }) {
    if (!sessionId) return this.#handleBrowser(method, params);
    const root = this.#tabBySession(sessionId);
    const tabId = root ?? this.#children.get(sessionId);
    if (tabId == null) throw new Error("Session closed");
    if (method === "Browser.getWindowForTarget") throw new Error("Not supported"); // Playwright carries on without it
    // No timeout: Playwright applies its own, and evaluations may run for long.
    return this.#link.call("cdp.send", { tabId, sessionId: root == null ? sessionId : undefined, method, params }, 0);
  }

  async #handleBrowser(method, params) {
    switch (method) {
      case "Browser.getVersion": {
        const { userAgent } = this.#link.info;
        return { protocolVersion: "1.3", product: `Chrome/${/Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? "125.0.0.0"}`, revision: "", userAgent, jsVersion: "" };
      }
      case "Target.setAutoAttach": case "Target.getTargetInfo": case "Browser.setDownloadBehavior": return {};
      case "Target.createTarget": return { targetId: await this.#hooks.createTab(params.url) };
      case "Target.closeTarget": {
        const tab = [...this.#tabs].find(([, t]) => t.targetId === params.targetId);
        if (tab) await this.#hooks.closeTab(tab[0]);
        return { success: !!tab };
      }
      case "Target.detachFromTarget": {
        const tabId = this.#tabBySession(params.sessionId);
        if (tabId != null) await this.#link.call("cdp.detach", { tabId });
        return {};
      }
      default: throw new Error(`${method} is not available when controlling Chrome through the extension.`);
    }
  }

  close() { this.disconnected(); }

  // ---- Chrome -> Playwright ----

  attached(tabId, targetInfo, openerTabId) {
    this.#tabs.set(tabId, { targetId: targetInfo.targetId });
    this.#deliver({
      method: "Target.attachedToTarget",
      params: {
        sessionId: rootSession(tabId), waitingForDebugger: false,
        targetInfo: { ...targetInfo, type: "page", attached: true, browserContextId: CONTEXT_ID, openerId: this.#tabs.get(openerTabId)?.targetId },
      },
    });
  }

  detached(tabId) {
    const tab = this.#tabs.get(tabId);
    if (!tab) return;
    this.#tabs.delete(tabId);
    for (const [session, owner] of this.#children) if (owner === tabId) this.#children.delete(session);
    this.#deliver({ method: "Target.detachedFromTarget", params: { sessionId: rootSession(tabId), targetId: tab.targetId } });
  }

  event({ tabId, sessionId, method, params }) {
    if (!this.#tabs.has(tabId)) return;
    if (method === "Target.attachedToTarget") this.#children.set(params.sessionId, tabId);
    this.#deliver({ sessionId: sessionId || rootSession(tabId), method, params: params ?? {} });
    if (method === "Target.detachedFromTarget") this.#children.delete(params.sessionId);
  }

  disconnected() {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.();
  }

  #tabBySession(sessionId) {
    const match = /^tab-(\d+)$/.exec(sessionId);
    return match && this.#tabs.has(+match[1]) ? +match[1] : null;
  }
  #deliver(message) { if (!this.#closed) this.onmessage?.(message); }
}
