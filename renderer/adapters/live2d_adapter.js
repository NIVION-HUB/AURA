// Universal Live2D (.model3.json) Adapter mounted cleanly inside #canvas-wrap
// with pan/zoom, dynamic cdi3/coreModel parameter discovery, and smooth X/Y/Z affect sync.
import { BaseAvatarAdapter } from "./base_adapter.js";

export class Live2DAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._app = null;
    this._model = null;
    this._wrap = null;
    this._smooth = {};
    this._discoveredParams = [];
    this._customVals = {};
    this._zoom = 1.0;
    this._panX = 0;
    this._panY = 0;
  }

  async load(url, _scene, context = {}) {
    if (!window.Live2DCubismCore || !window.PIXI?.live2d?.Live2DModel) {
      throw new Error(
        "Live2D Cubism Core runtime not installed in renderer/vendor/live2d/ (see README licensing note)."
      );
    }

    const hostEl = context.wrapEl || document.getElementById("canvas-wrap") || document.body;
    const wrap = document.createElement("div");
    wrap.id = "aura-live2d-layer";
    wrap.style.cssText = "position:absolute;inset:0;z-index:4;";
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "width:100%;height:100%;display:block;";
    wrap.appendChild(canvas);
    hostEl.appendChild(wrap);
    this._wrap = wrap;

    const app = new window.PIXI.Application({
      view: canvas,
      transparent: true,
      backgroundAlpha: 0,
      resizeTo: hostEl,
      antialias: true,
    });
    const model = await window.PIXI.live2d.Live2DModel.from(url, { autoInteract: false });
    this._fitModel(model, hostEl);
    app.stage.addChild(model);

    // Wheel zoom & drag pan inside #canvas-wrap
    wrap.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      this._zoom = Math.max(0.45, Math.min(2.6, this._zoom * (ev.deltaY < 0 ? 1.08 : 0.92)));
      this._fitModel(model, hostEl);
    }, { passive: false });

    this._app = app;
    this._model = model;

    // Discover dynamic Live2D coreModel parameters + min/max/default ranges for Studio sliders
    const core = model.internalModel?.coreModel;
    const ids = core?._parameterIds || core?.parameters?.ids || [];
    const mins = core?._parameterMinimumValues || core?.parameters?.minimumValues || [];
    const maxs = core?._parameterMaximumValues || core?.parameters?.maximumValues || [];
    const defs = core?._parameterDefaultValues || core?.parameters?.defaultValues || [];
    this._discoveredParams = [];
    for (let i = 0; i < ids.length; i++) {
      this._discoveredParams.push({
        id: String(ids[i]),
        min: Number(mins[i] ?? -30),
        max: Number(maxs[i] ?? 30),
        def: Number(defs[i] ?? 0),
      });
    }

    this.capabilities = {
      format: "live2d",
      spec_version: "cubism",
      name: url.split("/").pop() || "Live2D",
      bones: ["head", "spine", "chest", "leftUpperArm", "rightUpperArm"],
      expressions: ["happy", "relaxed", "sad", "angry", "Surprised", "aa", "ih", "ou", "ee", "oh", "blink"],
      spring_joints: 0,
      has_arkit52: false,
      has_vrm_presets: true,
      live2d_params: this._discoveredParams.map((p) => p.id),
      textures_resized: 0,
    };
    if (context.rigCalibration) this.setRigCalibration(context.rigCalibration);
  }

  _fitModel(model, hostEl) {
    const w = Math.max(200, hostEl.clientWidth || window.innerWidth);
    const h = Math.max(200, hostEl.clientHeight || window.innerHeight);
    const scale = Math.min(w / Math.max(1, model.internalModel?.width || model.width), (h * 0.92) / Math.max(1, model.internalModel?.height || model.height)) * this._zoom;
    model.scale.set(scale);
    model.x = (w - model.width) * 0.5 + this._panX;
    model.y = (h - model.height) * 0.45 + this._panY;
  }

  getCustomParams() {
    return this._discoveredParams;
  }

  setCustomParam(id, val) {
    this._customVals[id] = Number(val);
  }

  _lerpParam(coreModel, id, target, speed, dt) {
    if (!coreModel?.setParameterValueById) return;
    const prev = this._smooth[id] ?? 0;
    const next = prev + (target - prev) * (1 - Math.exp(-speed * dt));
    this._smooth[id] = next;
    try { coreModel.setParameterValueById(id, next); } catch {}
  }

  applyFrame(frame, nowSec, dt, ctx) {
    const core = this._model?.internalModel?.coreModel;
    if (!core) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const af = frame.affect || { valence: 0.1, arousal: 0.3, warmth: 0.5 };
    const cal = this.rigCalibration;
    const dHead = ctx.manualPoseDeg?.head || frame.pose?.deltaBonesDeg?.head || [0, 0, 0];
    const dSpine = ctx.manualPoseDeg?.spine || frame.pose?.deltaBonesDeg?.spine || [0, 0, 0];
    const breath = Math.sin(nowSec * (1.4 + af.arousal * 0.5));

    const pitch = Number(dHead[0] || 0);
    const yaw = Number(dHead[1] || 0);
    const roll = Number(dHead[2] || 0);
    const invH = cal?.invertAxes?.head || [false, false, false];
    const sx = invH[1] ? -1 : 1;
    const sy = invH[0] ? -1 : 1;
    const sz = invH[2] ? -1 : 1;

    this._lerpParam(core, "ParamAngleX", yaw * 1.9 * sx + breath * 1.5, 8.0, dt);
    this._lerpParam(core, "ParamAngleY", -pitch * 1.9 * sy, 8.0, dt);
    this._lerpParam(core, "ParamAngleZ", roll * 1.8 * sz, 8.0, dt);
    this._lerpParam(core, "ParamBodyAngleX", Number(dSpine[1] || yaw * 0.45) * 1.4, 5.5, dt);
    this._lerpParam(core, "ParamBodyAngleY", -Number(dSpine[0] || pitch * 0.35) * 1.2, 5.5, dt);
    this._lerpParam(core, "ParamBodyAngleZ", Number(dSpine[2] || 0) * 1.2 + breath * 1.4, 5.0, dt);

    const strength = frame.tuning?.lipSyncStrength ?? 0.62;
    const open = frame.speaking ? Math.min(1, Number(ls.amp || 0) * strength * 1.55) : 0;
    const form = ((ls.ih || 0) + (ls.ee || 0)) - ((ls.ou || 0) + (ls.oh || 0));
    this._lerpParam(core, "ParamMouthOpenY", open, 18.0, dt);
    this._lerpParam(core, "ParamMouthForm", Math.max(-1, Math.min(1, form + af.valence * 0.45)), 12.0, dt);

    const blink = 1.0 - Number(ex.blink || 0);
    const squint = (ex.arkit52?.eyeSquintLeft || 0) * 0.35;
    this._lerpParam(core, "ParamEyeLOpen", Math.max(0, blink - squint), 18.0, dt);
    this._lerpParam(core, "ParamEyeROpen", Math.max(0, blink - squint), 18.0, dt);
    this._lerpParam(core, "ParamEyeBallX", Number(ex.gaze?.[0] || 0) * 10.0, 10.0, dt);
    this._lerpParam(core, "ParamEyeBallY", Number(ex.gaze?.[1] || 0) * 10.0, 10.0, dt);

    const brow = Number(ex.arkit52?.browOuterUpLeft || 0) - (ex.emotion === "angry" ? 0.5 : 0);
    this._lerpParam(core, "ParamBrowLY", brow, 9.0, dt);
    this._lerpParam(core, "ParamBrowRY", brow, 9.0, dt);

    const smile = Math.max(0, af.valence) * 0.7 * (frame.tuning?.expressionStrength ?? 0.55);
    this._lerpParam(core, "ParamEyeLSmile", smile, 5.5, dt);
    this._lerpParam(core, "ParamEyeRSmile", smile, 5.5, dt);
    this._lerpParam(core, "ParamBreath", 0.5 + 0.5 * breath, 6.0, dt);

    // Apply any user Studio overrides or custom parameter bindings
    for (const [pid, pval] of Object.entries(this._customVals)) {
      this._lerpParam(core, pid, pval, 12.0, dt);
    }
  }

  dispose() {
    try { this._app?.destroy(true); } catch {}
    if (this._wrap) this._wrap.remove();
    this._app = null;
    this._model = null;
    this._wrap = null;
  }
}
