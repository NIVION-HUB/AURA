// Dual VRM 0.x & VRM 1.0 Adapter with MToon cel-shading, 79-joint spring jiggle physics,
// global .vrma talking pose anchor + ONNX delta compositor, and non-forced expression blending.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { BaseAvatarAdapter } from "./base_adapter.js";
import { FIXED_BONE_IDS, evaluateActionPose, poseDegToRad } from "../core/actions.js";

const EXPR_MAP = {
  joy: ["happy", "joy", "Joy"],
  fun: ["relaxed", "fun", "Fun"],
  sorrow: ["sad", "sorrow", "Sorrow"],
  angry: ["angry", "Angry"],
  surprised: ["Surprised", "surprised"],
  shy: ["relaxed", "fun", "happy"],
  blink: ["blink", "Blink"],
  a: ["aa", "a", "A"],
  i: ["ih", "i", "I"],
  u: ["ou", "u", "U"],
  e: ["ee", "e", "E"],
  o: ["oh", "o", "O"],
  extra: ["Extra", "extra"],
};

export class VrmAvatarAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this.vrm = null;
    this.isVrm0 = true;
    this.exprNames = new Set();
    this.curExpr = {};
    this.curQuats = {};
    this.springDefaults = [];
    this.talkingPoseQuats = {};
    this.lookTarget = new THREE.Object3D();
    this._nextBlinkAt = performance.now() * 0.001 + 2.8;
    this._blinkPhase = 0;
    this._blinkActive = false;
    this._actionStartedAt = performance.now() * 0.001;
    this._lastAction = "idle";
    this._tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
    this._tmpQuat = new THREE.Quaternion();
    this._tmpMicro = new THREE.Quaternion();
    this._framing = super.getFramingAnchors();
  }

  setTalkingPoseObj(obj) {
    const next = {};
    if (obj && typeof obj === "object") {
      for (const boneId of FIXED_BONE_IDS) {
        const entry = obj[boneId];
        const q = Array.isArray(entry) ? entry : (Array.isArray(entry?.rotation) ? entry.rotation : null);
        if (q && q.length === 4) {
          // Convert VRM 1.0 VRMA pose quaternions into VRM 0.x space ONLY when loaded model is VRM 0.x!
          const qx = this.isVrm0 ? -Number(q[0]) : Number(q[0]);
          const qy = Number(q[1]);
          const qz = this.isVrm0 ? -Number(q[2]) : Number(q[2]);
          const qw = Number(q[3]);
          next[boneId] = new THREE.Quaternion(qx, qy, qz, qw).normalize();
        }
      }
    }
    this.talkingPoseQuats = next;
    this.capabilities.talking_bones = Object.keys(next).length;
    console.info("Talking VRMA bones bound:", this.capabilities.talking_bones, "vrm0=", this.isVrm0);
  }

  async load(url, scene, context = {}) {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    const loaded = gltf.userData?.vrm;
    if (!loaded) throw new Error("Loaded GLB/VRM did not contain VRM extension data.");

    const specVer = String(loaded.meta?.metaVersion ?? "0");
    this.isVrm0 = specVer === "0" || specVer.startsWith("0");

    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    if (typeof VRMUtils.combineSkeletons === "function") {
      VRMUtils.combineSkeletons(gltf.scene);
    }
    if (this.isVrm0) {
      VRMUtils.rotateVRM0(loaded);
    }

    loaded.scene.traverse((obj) => {
      if (obj.isMesh) obj.frustumCulled = false;
    });

    this.lookTarget.position.set(0, 1.38, 1.85);
    scene.add(this.lookTarget);
    if (loaded.lookAt) loaded.lookAt.target = this.lookTarget;
    scene.add(loaded.scene);
    this.vrm = loaded;

    // Cache original spring bone settings for real-time jiggle scaling.
    this.springDefaults = [];
    const joints = loaded.springBoneManager?.joints;
    if (joints) {
      for (const joint of joints) {
        if (!joint?.settings) continue;
        this.springDefaults.push({
          joint,
          stiffness: Number(joint.settings.stiffness ?? 0.5),
          dragForce: Number(joint.settings.dragForce ?? 0.4),
          gravityPower: Number(joint.settings.gravityPower ?? 0.0),
        });
      }
    }
    this.setJiggleStrength(context.jiggleStrength ?? 1.25);

    this.exprNames = new Set(Object.keys(loaded.expressionManager?.expressionMap || {}));
    this._computeFraming(loaded);

    // Initialize natural standing rest pose immediately (avoid T-pose flash).
    const signZ = this.isVrm0 ? 1 : -1;
    const initPose = evaluateActionPose("idle", 0, 0, 0.35, signZ);
    for (const boneId of FIXED_BONE_IDS) {
      const node = loaded.humanoid?.getNormalizedBoneNode(boneId);
      if (node && initPose[boneId]) {
        node.rotation.set(initPose[boneId].x, initPose[boneId].y, initPose[boneId].z);
        this.curQuats[boneId] = node.quaternion.clone();
      }
    }
    loaded.update(0.016);

    const arkitProbes = ["browInnerUp", "cheekSquintLeft", "jawOpen", "mouthSmileLeft"];
    const hasArkit = arkitProbes.filter((k) => this.exprNames.has(k)).length >= 2;
    this.capabilities = {
      format: this.isVrm0 ? "vrm0" : "vrm1",
      spec_version: this.isVrm0 ? "0.x" : "1.0",
      name: String(loaded.meta?.name || loaded.meta?.title || "VRM Avatar"),
      bones: FIXED_BONE_IDS.filter((b) => Boolean(loaded.humanoid?.getNormalizedBoneNode(b))),
      expressions: Array.from(this.exprNames),
      spring_joints: this.springDefaults.length,
      talking_bones: Object.keys(this.talkingPoseQuats).length,
      has_arkit52: hasArkit,
      has_vrm_presets: true,
      live2d_params: [],
    };

    if (context.talkingPoseRaw) {
      this.setTalkingPoseObj(context.talkingPoseRaw);
    }
  }

  _computeFraming(loadedVrm) {
    loadedVrm.scene.updateMatrixWorld(true);
    const head = loadedVrm.humanoid?.getNormalizedBoneNode("head");
    const chest = loadedVrm.humanoid?.getNormalizedBoneNode("chest") || loadedVrm.humanoid?.getNormalizedBoneNode("spine");
    const headPos = new THREE.Vector3();
    const chestPos = new THREE.Vector3();
    if (head) head.getWorldPosition(headPos);
    else headPos.set(0, 1.42, 0);
    if (chest) chest.getWorldPosition(chestPos);
    else chestPos.set(0, 1.10, 0);

    const targetY = chestPos.y * 0.36 + headPos.y * 0.64 + 0.01;
    const dist = Math.max(1.65, (headPos.y - chestPos.y) * 6.2);
    this._framing = {
      target: { x: 0, y: targetY, z: 0 },
      camPos: { x: 0, y: targetY + 0.05, z: dist },
      framing: {
        head_y: Number(headPos.y.toFixed(3)),
        chest_y: Number(chestPos.y.toFixed(3)),
        cam_z: Number(dist.toFixed(3)),
        target_y: Number(targetY.toFixed(3)),
      },
    };
  }

  getFramingAnchors() {
    return this._framing;
  }

  setJiggleStrength(strength) {
    const s = Math.max(0, Math.min(2, Number(strength)));
    for (const entry of this.springDefaults) {
      const cfg = entry.joint.settings;
      if (s <= 0.02) {
        cfg.stiffness = 10.0;
        cfg.dragForce = 1.0;
      } else {
        cfg.stiffness = Math.max(0.08, entry.stiffness / Math.pow(s, 0.78));
        cfg.dragForce = Math.max(0.02, Math.min(0.95, entry.dragForce * Math.max(0.22, 1.0 - 0.5 * (s - 1.0))));
        cfg.gravityPower = entry.gravityPower;
      }
    }
  }

  _pickExprName(candidates) {
    for (const c of candidates) if (this.exprNames.has(c)) return c;
    return null;
  }

  _smoothVal(key, target, speed, dt) {
    const prev = this.curExpr[key] ?? 0;
    const alpha = 1 - Math.exp(-speed * dt);
    const next = prev + (target - prev) * alpha;
    this.curExpr[key] = next;
    return next;
  }

  _setBoneQuatSmooth(boneId, targetQuat, speed, dt) {
    const node = this.vrm?.humanoid?.getNormalizedBoneNode(boneId);
    if (!node) return;
    let prev = this.curQuats[boneId];
    if (!prev) {
      prev = node.quaternion.clone();
      this.curQuats[boneId] = prev;
    }
    const alpha = 1 - Math.exp(-speed * dt);
    prev.slerp(targetQuat, alpha);
    node.quaternion.copy(prev);
  }

  _setBoneEulerSmooth(boneId, rot, speed, dt) {
    this._tmpEuler.set(rot.x, rot.y, rot.z, "XYZ");
    this._tmpQuat.setFromEuler(this._tmpEuler);
    this._setBoneQuatSmooth(boneId, this._tmpQuat, speed, dt);
  }

  applyFrame(frame, nowSec, dt, ctx) {
    if (!this.vrm) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const poseData = frame.pose || {};
    const tu = frame.tuning || {};

    const jiggleAmt = Number(tu.jiggleStrength ?? 1.25);
    const action = poseData.action || "idle";
    if (action !== this._lastAction) {
      this._lastAction = action;
      this._actionStartedAt = nowSec;
    }

    const signZ = this.isVrm0 ? 1 : -1;
    const hasTalkPose = Object.keys(this.talkingPoseQuats).length > 0;
    const speaking = Boolean(frame.speaking);
    const amp = Number(ls.amp || 0);

    // 1) Bones: manual 22-bone lock > global VRMA talking pose (+ ONNX delta) > idle/listening/think keyframes.
    if (ctx.manualPoseDeg) {
      const pose = poseDegToRad(ctx.manualPoseDeg, null, signZ);
      for (const boneId of FIXED_BONE_IDS) {
        if (pose[boneId]) this._setBoneEulerSmooth(boneId, pose[boneId], 14.0, dt);
      }
    } else if (speaking && hasTalkPose) {
      const sway = Math.sin(nowSec * 1.6) * 0.018 * Math.min(1.5, jiggleAmt);
      const breath = Math.sin(nowSec * 2.1) * 0.022 * Math.max(0.3, Math.min(1.4, jiggleAmt));
      const speakPulse = amp * 0.032;
      const dMap = poseData.deltaBonesDeg || {};
      const mStr = Number(tu.motionStrength ?? 0.85);
      const d2r = Math.PI / 180;

      for (const boneId of FIXED_BONE_IDS) {
        const baseQ = this.talkingPoseQuats[boneId];
        if (!baseQ) continue;
        const delta = dMap[boneId];
        let mx = delta ? Number(delta[0] || 0) * d2r * mStr : 0;
        let my = delta ? Number(delta[1] || 0) * d2r * mStr : 0;
        let mz = delta ? Number(delta[2] || 0) * d2r * mStr : 0;

        if (boneId === "chest" || boneId === "upperChest" || boneId === "spine") {
          mx += breath + speakPulse * 0.7;
          mz += sway * 0.5;
        } else if (boneId === "head") {
          mx += speakPulse * 1.4 - breath * 0.5;
          my += sway * 1.2;
          mz += sway * 0.8;
        }
        if (mx !== 0 || my !== 0 || mz !== 0) {
          this._tmpEuler.set(mx, my, mz, "XYZ");
          this._tmpMicro.setFromEuler(this._tmpEuler);
          this._tmpQuat.copy(baseQ).multiply(this._tmpMicro);
          this._setBoneQuatSmooth(boneId, this._tmpQuat, 6.4, dt);
        } else {
          this._setBoneQuatSmooth(boneId, baseQ, 6.0, dt);
        }
      }
    } else {
      const appSt = frame.appState || "idle";
      const act = appSt === "listening" ? "lean_in" : (appSt === "thinking" ? "think" : action);
      const actT = act === "idle" ? nowSec : Math.max(0, nowSec - this._actionStartedAt);
      const pose = evaluateActionPose(act, actT, amp, Number(ex.intensity ?? 0.45), signZ, poseData.deltaBonesDeg);
      const impulse = Math.sin(nowSec * 1.85) * 0.018 * Math.min(1.5, jiggleAmt);
      for (const boneId of FIXED_BONE_IDS) {
        const rot = pose[boneId];
        if (!rot) continue;
        if (boneId === "chest" || boneId === "upperChest") rot.x += impulse;
        else if (boneId === "hips") rot.z += Math.sin(nowSec * 0.92) * 0.01 * Math.min(1.5, jiggleAmt);
        const spd = boneId.includes("Arm") || boneId.includes("Hand") ? 5.8 : 4.8;
        this._setBoneEulerSmooth(boneId, rot, spd, dt);
      }
    }

    // 2) Gaze target.
    if (ex.emotion === "shy" && !ctx.manualPoseDeg) {
      this.lookTarget.position.set(0.45, 1.18, 1.45);
    } else if (!speaking && (frame.appState === "thinking" || action === "think") && !ctx.manualPoseDeg) {
      this.lookTarget.position.set(0.32, 1.66, 1.45);
    } else {
      const gx = ctx.mouseNdcX * 0.52 + Number(ex.gaze?.[0] || 0) * 0.25;
      const gy = this._framing.target.y + 0.14 + ctx.mouseNdcY * 0.28 + Number(ex.gaze?.[1] || 0) * 0.2;
      this.lookTarget.position.set(gx, gy, 1.85);
    }

    // 3) Expressions + Lip Sync.
    this._updateExpressions(frame, nowSec, dt, ctx);

    // 4) Substepped spring-bone physics (<= 16.7 ms per step).
    const subSteps = Math.max(1, Math.min(3, Math.ceil(dt / 0.0167)));
    const subDt = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.vrm.update(subDt);
    }
  }

  _updateExpressions(frame, nowSec, dt, ctx) {
    const em = this.vrm?.expressionManager;
    if (!em) return;

    if (ctx.manualExpressions) {
      for (const name of this.exprNames) {
        const tv = Math.max(0, Math.min(1, Number(ctx.manualExpressions[name] ?? 0)));
        em.setValue(name, this._smoothVal("m_" + name, tv, 12.0, dt));
      }
      return;
    }

    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const tu = frame.tuning || {};
    const naturalMode = tu.naturalMode !== false;
    const exprStr = Number(tu.expressionStrength ?? 0.55);
    const lipStr = Number(tu.lipSyncStrength ?? 0.62);
    const emotion = ex.emotion || "neutral";
    const inten = Math.max(0.2, Math.min(1.0, Number(ex.intensity ?? 0.45)));
    const speaking = Boolean(frame.speaking);
    const amp = Number(ls.amp || 0);

    // Blink
    const strongSmile = emotion === "joy" && exprStr > 0.78 && inten > 0.75;
    if (!this._blinkActive && nowSec >= this._nextBlinkAt && !strongSmile) {
      this._blinkActive = true;
      this._blinkPhase = 0;
    }
    let blinkVal = Number(ex.blink || 0);
    if (this._blinkActive) {
      this._blinkPhase += dt * 6.8;
      if (this._blinkPhase >= Math.PI) {
        this._blinkActive = false;
        this._nextBlinkAt = nowSec + 2.8 + Math.random() * 3.8;
      } else {
        blinkVal = Math.max(blinkVal, Math.sin(this._blinkPhase));
      }
    }

    const isEngaged = speaking || frame.appState === "listening" || frame.appState === "thinking";
    const idleDecay = isEngaged ? 1.0 : (naturalMode ? 0.1 : 0.35);
    const mouthDamp = (naturalMode && speaking && amp > 0.08) ? (1.0 - 0.42 * Math.min(1.0, amp * 1.4)) : 1.0;
    const mult = inten * exprStr * idleDecay * mouthDamp;

    const targets = { joy: 0, fun: 0, sorrow: 0, angry: 0, surprised: 0, extra: 0 };
    if (naturalMode) {
      switch (emotion) {
        case "joy":       targets.joy = 0.56 * mult; targets.fun = 0.16 * mult; break;
        case "fun":       targets.fun = 0.52 * mult; break;
        case "sorrow":    targets.sorrow = 0.52 * mult; break;
        case "angry":     targets.angry = 0.46 * mult; break;
        case "surprised": targets.surprised = 0.50 * mult; break;
        case "shy":       targets.fun = 0.40 * mult; targets.extra = 0.16 * mult; break;
        default:          targets.fun = isEngaged ? 0.05 : 0.0; break;
      }
    } else {
      switch (emotion) {
        case "joy":       targets.joy = 0.85 * mult; targets.fun = 0.25 * mult; break;
        case "fun":       targets.fun = 0.80 * mult; break;
        case "sorrow":    targets.sorrow = 0.82 * mult; break;
        case "angry":     targets.angry = 0.78 * mult; break;
        case "surprised": targets.surprised = 0.82 * mult; break;
        case "shy":       targets.fun = 0.62 * mult; targets.extra = 0.30 * mult; break;
        default:          break;
      }
    }

    for (const key of ["joy", "fun", "sorrow", "angry", "surprised", "extra"]) {
      const name = this._pickExprName(EXPR_MAP[key]);
      if (!name) continue;
      const spd = targets[key] > (this.curExpr[key] ?? 0) ? 4.2 : 2.0;
      em.setValue(name, this._smoothVal(key, targets[key], spd, dt));
    }

    // Apply optional direct ARKit 52 micro-expressions if supported by model.
    if (this.capabilities.has_arkit52 && ex.arkit52) {
      for (const [k, v] of Object.entries(ex.arkit52)) {
        if (this.exprNames.has(k)) {
          em.setValue(k, this._smoothVal("ak_" + k, Number(v || 0) * exprStr, 6.0, dt));
        }
      }
    }

    const blinkName = this._pickExprName(EXPR_MAP.blink);
    if (blinkName) em.setValue(blinkName, blinkVal);

    // Visemes A(aa), I(ih), U(ou), E(ee), O(oh).
    const rawV = {
      a: speaking ? Math.max(0, Number(ls.aa ?? ls.a ?? 0) * lipStr) : 0,
      i: speaking ? Math.max(0, Number(ls.ih ?? ls.i ?? 0) * lipStr) : 0,
      u: speaking ? Math.max(0, Number(ls.ou ?? ls.u ?? 0) * lipStr) : 0,
      e: speaking ? Math.max(0, Number(ls.ee ?? ls.e ?? 0) * lipStr) : 0,
      o: speaking ? Math.max(0, Number(ls.oh ?? ls.o ?? 0) * lipStr) : 0,
    };
    const vSum = rawV.a + rawV.i + rawV.u + rawV.e + rawV.o;
    const maxSum = naturalMode ? 0.68 : 0.95;
    const normScale = vSum > maxSum ? (maxSum / vSum) : 1.0;

    for (const v of ["a", "i", "u", "e", "o"]) {
      const name = this._pickExprName(EXPR_MAP[v]);
      if (!name) continue;
      const tv = rawV[v] * normScale;
      const spd = tv > (this.curExpr["v_" + v] ?? 0) ? 14.0 : 10.0;
      em.setValue(name, this._smoothVal("v_" + v, tv, spd, dt));
    }
  }

  dispose(scene) {
    if (this.vrm) {
      scene.remove(this.vrm.scene);
      VRMUtils.deepDispose?.(this.vrm.scene);
      this.vrm = null;
    }
    scene.remove(this.lookTarget);
    this.springDefaults = [];
    this.curQuats = {};
    this.curExpr = {};
  }
}
