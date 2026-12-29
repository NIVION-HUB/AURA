// Unified transport bridge with zero-GC binary motion unpacking (440-byte Float32Array),
// delta string cue updates, QWebChannel support, and preview fallback.
import { FIXED_BONE_IDS } from "./actions.js";

const EMOTION_BY_CODE = ["neutral", "joy", "fun", "sorrow", "angry", "surprised", "shy"];
const STATE_BY_CODE = ["idle", "listening", "thinking", "speaking"];
const ACTION_BY_CODE = [
  "idle", "talk_active", "wave", "nod", "shake_head", "think",
  "celebrate", "shrug", "bow", "lean_in", "tilt_curious", "sigh", "point",
  "present", "shy_pose", "focused", "surprised_pose",
  "hands_hips", "arms_crossed", "hands_behind", "peace_pose",
];
const MICRO_FACE_NAMES = [
  "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
  "cheekSquintLeft", "cheekSquintRight",
  "eyeSquintLeft", "eyeSquintRight",
  "eyeWideLeft", "eyeWideRight",
  "mouthSmileDelta", "noseSneerLeft", "jawForward",
  "mouthPressLeft", "cheekPuff", "eyeLookInLeft", "eyeLookOutLeft",
];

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
    const cbId = window.__TAURI_INTERNALS__.transformCallback((e) => handler(e.payload));
    return tauriInvoke("plugin:event|listen", {
      event: eventName,
      target: { kind: "Any" },
      handler: cbId,
    });
  }
  return () => {};
}

function createReusableFrame() {
  const deltaBonesDeg = {};
  for (const bid of FIXED_BONE_IDS) deltaBonesDeg[bid] = [0, 0, 0];
  const arkit52 = {};
  for (const nm of MICRO_FACE_NAMES) arkit52[nm] = 0;
  return {
    v: 2,
    appState: "idle",
    speaking: false,
    lipSync: { amp: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, word: "", phoneme: "", cueText: "", wordOnset: false },
    expression: { emotion: "neutral", intensity: 0.35, blink: 0, gaze: [0, 0], arkit52 },
    affect: { valence: 0.12, arousal: 0.28, warmth: 0.45 },
    pose: { anchorMode: "talking_vrma", action: "idle", deltaBonesDeg },
    tuning: { expressionStrength: 0.55, lipSyncStrength: 0.62, jiggleStrength: 1.25, motionStrength: 0.88, naturalMode: true, micLevel: 0 },
    onnxActive: false,
  };
}

export class BridgeClient {
  constructor() {
    this.mode = isTauriEnv() ? "tauri" : (window.qt?.webChannelTransport ? "qt" : "web");
    this._qtHost = null;
    this._frameHandlers = new Set();
    this._eventHandlers = new Map();
    this._frame = createReusableFrame();
    this._scratchU8 = new Uint8Array(440);
    this._scratchF32 = new Float32Array(this._scratchU8.buffer);
  }

  onFrame(cb) {
    this._frameHandlers.add(cb);
  }

  onEvent(name, cb) {
    if (!this._eventHandlers.has(name)) this._eventHandlers.set(name, new Set());
    this._eventHandlers.get(name).add(cb);
  }

  _dispatchFrame(frame) {
    for (const cb of this._frameHandlers) cb(frame);
  }

  _emitFrame(payload) {
    const obj = typeof payload === "string" ? safeParse(payload) : payload;
    if (!obj) return;
    this._dispatchFrame(obj);
  }

  _applyBinaryPacket(b64) {
    if (typeof b64 !== "string" || !b64.length) return;
    const raw = atob(b64);
    const n = Math.min(raw.length, 440);
    for (let i = 0; i < n; i++) this._scratchU8[i] = raw.charCodeAt(i);
    const f = this._scratchF32;
    const dst = this._frame;

    dst.appState = STATE_BY_CODE[Math.round(f[1])] || "idle";
    dst.speaking = f[2] > 0.5;

    const ls = dst.lipSync;
    ls.amp = f[3];
    ls.aa = f[4];
    ls.ih = f[5];
    ls.ou = f[6];
    ls.ee = f[7];
    ls.oh = f[8];
    ls.wordOnset = f[106] > 0.5;

    const ex = dst.expression;
    ex.emotion = EMOTION_BY_CODE[Math.round(f[9])] || "neutral";
    ex.intensity = f[10];
    dst.affect.valence = f[11];
    dst.affect.arousal = f[12];
    dst.affect.warmth = f[13];
    ex.blink = f[14];
    ex.gaze[0] = f[15];
    ex.gaze[1] = f[16];

    const tu = dst.tuning;
    tu.expressionStrength = f[17];
    tu.lipSyncStrength = f[18];
    tu.jiggleStrength = f[19];
    tu.motionStrength = f[20];
    tu.naturalMode = f[21] > 0.5;
    tu.micLevel = f[22];
    dst.onnxActive = f[23] > 0.5;

    const db = dst.pose.deltaBonesDeg;
    for (let b = 0; b < FIXED_BONE_IDS.length; b++) {
      const arr = db[FIXED_BONE_IDS[b]];
      const off = 24 + b * 3;
      arr[0] = f[off];
      arr[1] = f[off + 1];
      arr[2] = f[off + 2];
    }

    const ak = ex.arkit52;
    for (let i = 0; i < MICRO_FACE_NAMES.length; i++) {
      ak[MICRO_FACE_NAMES[i]] = f[90 + i];
    }
    dst.pose.action = ACTION_BY_CODE[Math.round(f[107])] || dst.pose.action || "talk_active";
    this._dispatchFrame(dst);
  }

  _applyCueDelta(c) {
    if (!c || typeof c !== "object") return;
    if (c.appState) this._frame.appState = c.appState;
    if (c.emotion) this._frame.expression.emotion = c.emotion;
    if (c.action) this._frame.pose.action = c.action;
    this._frame.lipSync.word = c.word || "";
    this._frame.lipSync.phoneme = c.phoneme || "";
    this._frame.lipSync.cueText = c.cueText || "";
  }

  _emitEvent(name, payload) {
    const set = this._eventHandlers.get(name);
    if (!set) return;
    for (const cb of set) cb(payload);
  }

  async connect() {
    if (this.mode === "tauri") {
      await tauriListen("aura://motion-cues", (c) => this._applyCueDelta(c));
      await tauriListen("aura://motion-bin", (b64) => this._applyBinaryPacket(b64));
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
    if (this.mode === "tauri") return tauriInvoke(cmd, payload);
    if (this._qtHost && typeof this._qtHost[cmd] === "function") {
      return this._qtHost[cmd](JSON.stringify(payload));
    }
    return null;
  }

  async notifyReady(meta) {
    if (this.mode === "tauri") return tauriInvoke("avatar_ready", { meta }).catch(() => {});
    if (this._qtHost?.on_avatar_ready) this._qtHost.on_avatar_ready(JSON.stringify(meta));
  }

  async notifyError(error) {
    if (this.mode === "tauri") return tauriInvoke("avatar_error", { error: String(error) }).catch(() => {});
    if (this._qtHost?.on_avatar_error) this._qtHost.on_avatar_error(JSON.stringify({ error: String(error) }));
  }
}

function safeParse(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}
