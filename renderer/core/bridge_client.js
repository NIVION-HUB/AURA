// Unified transport bridge auto-detecting Tauri v2, QWebChannel (Qt), or browser preview.

export function isTauriEnv() {
  return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
}

export async function tauriInvoke(cmd, args = {}) {
  const core = window.__TAURI__?.core;
  if (core?.invoke) return core.invoke(cmd, args);
  if (window.__TAURI_INTERNALS__?.invoke) return window.__TAURI_INTERNALS__.invoke(cmd, args);
  throw new Error(`Tauri invoke unavailable for ${cmd}`);
}

export async function tauriListen(eventName, handler) {
  const ev = window.__TAURI__?.event;
  if (ev?.listen) return ev.listen(eventName, (e) => handler(e.payload));
  if (window.__TAURI_INTERNALS__?.transformCallback) {
    // Tauri v2 core event plugin fallback via invoke("plugin:event|listen", ...)
    const cbId = window.__TAURI_INTERNALS__.transformCallback((e) => handler(e.payload));
    return tauriInvoke("plugin:event|listen", {
      event: eventName,
      target: { kind: "Any" },
      handler: cbId,
    });
  }
  return () => {};
}

export class BridgeClient {
  constructor() {
    this.mode = isTauriEnv() ? "tauri" : (window.qt?.webChannelTransport ? "qt" : "web");
    this._qtHost = null;
    this._frameHandlers = new Set();
    this._eventHandlers = new Map();
  }

  onFrame(cb) {
    this._frameHandlers.add(cb);
  }

  onEvent(name, cb) {
    if (!this._eventHandlers.has(name)) this._eventHandlers.set(name, new Set());
    this._eventHandlers.get(name).add(cb);
  }

  _emitFrame(payload) {
    const obj = typeof payload === "string" ? safeParse(payload) : payload;
    if (!obj) return;
    for (const cb of this._frameHandlers) cb(obj);
  }

  _emitEvent(name, payload) {
    const set = this._eventHandlers.get(name);
    if (!set) return;
    for (const cb of set) cb(payload);
  }

  async connect() {
    if (this.mode === "tauri") {
      await tauriListen("aura://motion-frame", (p) => this._emitFrame(p));
      for (const evName of [
        "aura://chat-message",
        "aura://status",
        "aura://mic-level",
        "aura://audio-updated",
        "aura://studio-updated",
        "aura://model-changed",
      ]) {
        await tauriListen(evName, (p) => this._emitEvent(evName, p));
      }
      return;
    }

    if (this.mode === "qt" && typeof QWebChannel !== "undefined") {
      await new Promise((resolve) => {
        new QWebChannel(window.qt.webChannelTransport, (channel) => {
          this._qtHost = channel.objects.akiraHost;
          if (this._qtHost?.stateUpdated?.connect) {
            this._qtHost.stateUpdated.connect((s) => this._emitFrame(s));
          }
          if (this._qtHost?.commandIssued?.connect) {
            this._qtHost.commandIssued.connect((cmd, val) => this._emitEvent("qt://command", { cmd, val }));
          }
          resolve();
        });
      });
    }
  }

  async invoke(cmd, payload = {}) {
    if (this.mode === "tauri") {
      return tauriInvoke(cmd, payload);
    }
    if (this._qtHost && typeof this._qtHost[cmd] === "function") {
      return this._qtHost[cmd](JSON.stringify(payload));
    }
    return null;
  }

  async notifyReady(meta) {
    if (this.mode === "tauri") {
      return tauriInvoke("avatar_ready", { meta }).catch(() => {});
    }
    if (this._qtHost?.on_avatar_ready) {
      this._qtHost.on_avatar_ready(JSON.stringify(meta));
    }
  }

  async notifyError(error) {
    if (this.mode === "tauri") {
      return tauriInvoke("avatar_error", { error: String(error) }).catch(() => {});
    }
    if (this._qtHost?.on_avatar_error) {
      this._qtHost.on_avatar_error(JSON.stringify({ error: String(error) }));
    }
  }
}

function safeParse(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}
