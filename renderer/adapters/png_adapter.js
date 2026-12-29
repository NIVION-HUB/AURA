// Multi-layer 2.5D PNG / .aura2d.json Adapter supporting layered pupils, eyelids, brows,
// viseme mouths (aa/ih/ou/ee/oh), hair swing lag, and continuous X/Y/Z affective tilt inside #canvas-wrap.
import { BaseAvatarAdapter } from "./base_adapter.js";

export class PngSpriteAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._layer = null;
    this._img = null;
    this._parts = {};
    this._manifest = null;
    this._smoothBounce = 0;
    this._hairLag = 0;
  }

  async load(url, _scene, context = {}) {
    const parent = context.wrapEl || document.getElementById("canvas-wrap") || document.body;
    const wrap = document.createElement("div");
    wrap.id = "aura-2d-layer";
    wrap.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:4;perspective:800px;";

    if (url.toLowerCase().endsWith(".json")) {
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) throw new Error(`Failed loading 2D manifest HTTP ${resp.status}`);
      this._manifest = await resp.json();

      if (this._manifest.layers && typeof this._manifest.layers === "object") {
        // Multi-layer 2.5D stacked rig (backHair, body, head, eyeL/R, brow, mouth_*, frontHair)
        const rigBox = document.createElement("div");
        rigBox.style.cssText = "position:relative;height:78%;aspect-ratio:1/1.25;transform-style:preserve-3d;";
        for (const [key, src] of Object.entries(this._manifest.layers)) {
          if (!src) continue;
          const img = document.createElement("img");
          img.src = src;
          img.dataset.part = key;
          img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:50% 60%;";
          if (key.startsWith("mouth_") && key !== "mouth_idle") img.style.display = "none";
          rigBox.appendChild(img);
          this._parts[key] = img;
        }
        wrap.appendChild(rigBox);
        this._img = rigBox;
      } else {
        const baseImg = document.createElement("img");
        baseImg.src = this._manifest.base || this._manifest.idle || "";
        baseImg.style.cssText = "max-height:78%;max-width:86%;object-fit:contain;filter:drop-shadow(0 12px 32px rgba(0,0,0,0.45));";
        wrap.appendChild(baseImg);
        this._img = baseImg;
      }
    } else {
      const img = document.createElement("img");
      img.src = url;
      img.style.cssText = "max-height:78%;max-width:86%;object-fit:contain;filter:drop-shadow(0 12px 32px rgba(0,0,0,0.45));";
      wrap.appendChild(img);
      this._img = img;
    }

    parent.appendChild(wrap);
    this._layer = wrap;
    this.capabilities = {
      format: "png",
      spec_version: this._manifest?.layers ? "2d-layered" : "2d-sprite",
      name: this._manifest?.name || url.split("/").pop() || "2D Avatar",
      bones: ["head", "spine", "chest"],
      expressions: ["neutral", "happy", "relaxed", "sad", "angry", "Surprised", "aa", "ih", "ou", "ee", "oh", "blink"],
      spring_joints: this._parts.frontHair || this._parts.backHair ? 2 : 0,
      has_arkit52: false,
      has_vrm_presets: true,
      live2d_params: [],
      textures_resized: 0,
    };
  }

  applyFrame(frame, nowSec, dt, ctx) {
    if (!this._img) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const af = frame.affect || { valence: 0.1, arousal: 0.3, warmth: 0.5 };
    const amp = Number(ls.amp || 0);
    const targetBounce = frame.speaking ? amp : 0;
    this._smoothBounce += (targetBounce - this._smoothBounce) * Math.min(1, dt * 16);

    const dHead = ctx.manualPoseDeg?.head || frame.pose?.deltaBonesDeg?.head || [0, 0, 0];
    const dChest = ctx.manualPoseDeg?.chest || frame.pose?.deltaBonesDeg?.chest || [0, 0, 0];
    const pitch = Number(dHead[0] || 0);
    const yaw = Number(dHead[1] || 0);
    const roll = Number(dHead[2] || 0);

    // State-swapping manifest support
    if (this._manifest?.states) {
      const states = this._manifest.states;
      let chosen = states.idle || this._manifest.base;
      if (frame.speaking && amp > 0.14) {
        const dominant = ["aa", "ih", "ou", "ee", "oh"].reduce((best, k) => ((ls[k] || 0) > (ls[best] || 0) ? k : best), "aa");
        chosen = states[`mouth_${dominant}`] || states.speaking || chosen;
      } else if (ex.emotion && states[ex.emotion]) {
        chosen = states[ex.emotion];
      }
      if (chosen && this._img.tagName === "IMG" && this._img.getAttribute("src") !== chosen) {
        this._img.src = chosen;
      }
    }

    const breathY = Math.sin(nowSec * (1.5 + af.arousal * 0.4)) * 3.0;
    const talkLift = -this._smoothBounce * 7.0;
    const scaleY = 1 + this._smoothBounce * 0.02 + Math.max(0, af.arousal) * 0.01;
    this._img.style.transform =
      `translate3d(${(Number(dChest[1] || 0) * 0.6).toFixed(2)}px, ${(breathY + talkLift).toFixed(2)}px, 0) ` +
      `rotateX(${(-pitch * 0.45).toFixed(2)}deg) rotateY(${(yaw * 0.55).toFixed(2)}deg) rotateZ(${(roll * 0.65).toFixed(2)}deg) ` +
      `scaleY(${scaleY.toFixed(4)})`;

    // Drive individual 2.5D layered parts when present
    if (Object.keys(this._parts).length > 0) {
      const jiggle = Number(frame.tuning?.jiggleStrength ?? 1.25);
      this._hairLag += (roll * 0.4 - this._hairLag) * Math.min(1, dt * 5.0);
      for (const hk of ["frontHair", "backHair"]) {
        if (this._parts[hk]) {
          this._parts[hk].style.transform = `rotate(${(this._hairLag * jiggle * 0.35).toFixed(2)}deg) translateY(${(-this._smoothBounce * 3 * jiggle).toFixed(2)}px)`;
        }
      }
      const blinkScale = Math.max(0.08, 1.0 - Number(ex.blink || 0));
      for (const ek of ["eyeL", "eyeR", "eyes"]) {
        if (this._parts[ek]) this._parts[ek].style.transform = `scaleY(${blinkScale.toFixed(3)})`;
      }
      const gx = Number(ex.gaze?.[0] || 0) * 18;
      const gy = Number(ex.gaze?.[1] || 0) * 12;
      for (const pk of ["pupilL", "pupilR", "pupils"]) {
        if (this._parts[pk]) this._parts[pk].style.transform = `translate(${gx.toFixed(1)}px, ${gy.toFixed(1)}px)`;
      }
      const activeMouth = frame.speaking && amp > 0.12
        ? "mouth_" + ["aa", "ih", "ou", "ee", "oh"].reduce((best, k) => ((ls[k] || 0) > (ls[best] || 0) ? k : best), "aa")
        : "mouth_idle";
      for (const [k, el] of Object.entries(this._parts)) {
        if (k.startsWith("mouth_")) {
          const want = this._parts[activeMouth] ? k === activeMouth : k === "mouth_idle";
          el.style.display = want ? "" : "none";
        }
      }
    }
  }

  dispose() {
    if (this._layer) {
      this._layer.remove();
      this._layer = null;
      this._img = null;
      this._parts = {};
    }
  }
}
