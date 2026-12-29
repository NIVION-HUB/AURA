// Zero-rig 2D PNGTuber / Layered Sprite Adapter (lightweight 2D fallback & .aura2d.json loader).
import { BaseAvatarAdapter } from "./base_adapter.js";

export class PngSpriteAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._layer = null;
    this._img = null;
    this._canvas = null;
    this._ctx = null;
    this._manifest = null;
    this._smoothBounce = 0;
  }

  async load(url, _scene, _context) {
    const parent = document.body;
    const wrap = document.createElement("div");
    wrap.id = "aura-2d-layer";
    wrap.style.cssText = "position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:2;";

    if (url.toLowerCase().endsWith(".json")) {
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) throw new Error(`Failed loading 2D manifest HTTP ${resp.status}`);
      this._manifest = await resp.json();
      const baseImg = document.createElement("img");
      baseImg.src = this._manifest.base || this._manifest.idle || "";
      baseImg.style.cssText = "max-height:76vh;max-width:85vw;object-fit:contain;filter:drop-shadow(0 12px 32px rgba(0,0,0,0.45));transition:transform 60ms linear;";
      wrap.appendChild(baseImg);
      this._img = baseImg;
    } else {
      const img = document.createElement("img");
      img.src = url;
      img.style.cssText = "max-height:76vh;max-width:85vw;object-fit:contain;filter:drop-shadow(0 12px 32px rgba(0,0,0,0.45));transition:transform 60ms linear;";
      wrap.appendChild(img);
      this._img = img;
    }

    parent.appendChild(wrap);
    this._layer = wrap;
    this.capabilities = {
      format: "png",
      spec_version: "2d-sprite",
      name: this._manifest?.name || "2D Sprite Avatar",
      bones: ["head", "spine"],
      expressions: ["neutral", "happy", "relaxed", "sad", "angry", "Surprised", "aa", "ih", "ou", "ee", "oh", "blink"],
      spring_joints: 0,
      has_arkit52: false,
      has_vrm_presets: true,
      live2d_params: [],
    };
  }

  applyFrame(frame, nowSec, dt) {
    if (!this._img) return;
    const ls = frame.lipSync || {};
    const amp = Number(ls.amp || 0);
    const targetBounce = frame.speaking ? amp : 0;
    this._smoothBounce += (targetBounce - this._smoothBounce) * Math.min(1, dt * 16);

    if (this._manifest && this._manifest.states) {
      const states = this._manifest.states;
      let chosen = states.idle || this._manifest.base;
      if (frame.speaking && amp > 0.14) {
        const dominant = ["aa", "ih", "ou", "ee", "oh"].reduce((best, k) => ((ls[k] || 0) > (ls[best] || 0) ? k : best), "aa");
        chosen = states[`mouth_${dominant}`] || states.speaking || chosen;
      } else if (frame.expression?.emotion && states[frame.expression.emotion]) {
        chosen = states[frame.expression.emotion];
      }
      if (chosen && this._img.getAttribute("src") !== chosen) {
        this._img.src = chosen;
      }
    }

    const breathY = Math.sin(nowSec * 1.8) * 3.0;
    const talkLift = -this._smoothBounce * 7.0;
    const tilt = Math.sin(nowSec * 0.9) * 1.1 + (frame.pose?.deltaBonesDeg?.head?.[2] || 0) * 0.35;
    const scaleY = 1 + this._smoothBounce * 0.018;
    this._img.style.transform = `translateY(${(breathY + talkLift).toFixed(2)}px) rotate(${tilt.toFixed(2)}deg) scaleY(${scaleY.toFixed(4)})`;
  }

  dispose() {
    if (this._layer) {
      this._layer.remove();
      this._layer = null;
      this._img = null;
    }
  }
}
