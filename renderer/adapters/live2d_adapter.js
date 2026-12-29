// Live2D (.model3.json) 2D Adapter mapping canonical MotionFrame v2 -> Cubism Param* IDs.
// Note: Proprietary Live2D Cubism Core (live2dcubismcore.min.js) is NOT bundled in public AURA repos;
// if users drop Cubism Core + pixi-live2d-display into renderer/vendor/live2d/, this adapter activates automatically.
import { BaseAvatarAdapter } from "./base_adapter.js";

export class Live2DAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._app = null;
    this._model = null;
    this._wrap = null;
    this._smooth = {};
  }

  async load(url) {
    if (!window.Live2DCubismCore || !window.PIXI?.live2d?.Live2DModel) {
      throw new Error(
        "Live2D Cubism Core runtime not installed in renderer/vendor/live2d/ (see README licensing note)."
      );
    }

    const wrap = document.createElement("div");
    wrap.id = "aura-live2d-layer";
    wrap.style.cssText = "position:fixed;inset:0;z-index:2;pointer-events:none;";
    const canvas = document.createElement("canvas");
    wrap.appendChild(canvas);
    document.body.appendChild(wrap);
    this._wrap = wrap;

    const app = new window.PIXI.Application({
      view: canvas,
      transparent: true,
      backgroundAlpha: 0,
      resizeTo: window,
      antialias: true,
    });
    const model = await window.PIXI.live2d.Live2DModel.from(url, { autoInteract: false });
    const scale = Math.min(window.innerWidth / Math.max(1, model.width), (window.innerHeight * 0.92) / Math.max(1, model.height));
    model.scale.set(scale);
    model.x = (window.innerWidth - model.width * scale) * 0.5;
    model.y = window.innerHeight * 0.06;
    app.stage.addChild(model);

    this._app = app;
    this._model = model;
    this.capabilities = {
      format: "live2d",
      spec_version: "cubism",
      name: url.split("/").pop() || "Live2D",
      bones: ["head", "spine"],
      expressions: ["happy", "relaxed", "sad", "angry", "Surprised", "aa", "ih", "ou", "ee", "oh", "blink"],
      spring_joints: 0,
      has_arkit52: false,
      has_vrm_presets: true,
      live2d_params: [
        "ParamAngleX", "ParamAngleY", "ParamAngleZ",
        "ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ",
        "ParamMouthOpenY", "ParamMouthForm",
        "ParamEyeLOpen", "ParamEyeROpen", "ParamEyeLSmile", "ParamEyeRSmile",
        "ParamEyeBallX", "ParamEyeBallY", "ParamBrowLY", "ParamBrowRY",
      ],
    };
  }

  _lerpParam(coreModel, id, target, speed, dt) {
    if (!coreModel?.setParameterValueById) return;
    const prev = this._smooth[id] ?? 0;
    const next = prev + (target - prev) * (1 - Math.exp(-speed * dt));
    this._smooth[id] = next;
    try { coreModel.setParameterValueById(id, next); } catch {}
  }

  applyFrame(frame, nowSec, dt) {
    const core = this._model?.internalModel?.coreModel;
    if (!core) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const dHead = frame.pose?.deltaBonesDeg?.head || [0, 0, 0];
    const breath = Math.sin(nowSec * 1.6);

    const pitch = Number(dHead[0] || 0);
    const yaw = Number(dHead[1] || 0);
    const roll = Number(dHead[2] || 0);

    this._lerpParam(core, "ParamAngleX", yaw * 1.8 + breath * 1.5, 6.5, dt);
    this._lerpParam(core, "ParamAngleY", -pitch * 1.8, 6.5, dt);
    this._lerpParam(core, "ParamAngleZ", roll * 1.6, 6.5, dt);
    this._lerpParam(core, "ParamBodyAngleX", yaw * 0.45, 4.5, dt);
    this._lerpParam(core, "ParamBodyAngleZ", breath * 1.2, 4.0, dt);

    const strength = frame.tuning?.lipSyncStrength ?? 0.62;
    const open = frame.speaking ? Math.min(1, Number(ls.amp || 0) * strength * 1.45) : 0;
    const form = ((ls.ih || 0) + (ls.ee || 0)) - ((ls.ou || 0) + (ls.oh || 0));
    this._lerpParam(core, "ParamMouthOpenY", open, 16.0, dt);
    this._lerpParam(core, "ParamMouthForm", Math.max(-1, Math.min(1, form)), 12.0, dt);

    const blink = 1.0 - Number(ex.blink || 0);
    this._lerpParam(core, "ParamEyeLOpen", blink, 18.0, dt);
    this._lerpParam(core, "ParamEyeROpen", blink, 18.0, dt);

    const em = ex.emotion || "neutral";
    const smile = (em === "joy" || em === "fun") ? 0.55 * (frame.tuning?.expressionStrength ?? 0.55) : 0.0;
    this._lerpParam(core, "ParamEyeLSmile", smile, 5.0, dt);
    this._lerpParam(core, "ParamEyeRSmile", smile, 5.0, dt);
    this._lerpParam(core, "ParamBreath", 0.5 + 0.5 * breath, 6.0, dt);
  }

  dispose() {
    try { this._app?.destroy(true); } catch {}
    if (this._wrap) this._wrap.remove();
    this._app = null;
    this._model = null;
    this._wrap = null;
  }
}
