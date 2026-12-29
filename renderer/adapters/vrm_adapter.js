// Dual VRM 0.x & VRM 1.0 Adapter with multi-keyframe .vrma playback, 79-joint spring physics,
// 4-layer X/Y/Z all-22-bone affect composer, hybrid VRM+ARKit52 expressions, and texture diet.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { BaseAvatarAdapter } from "./base_adapter.js";
import {
  FIXED_BONE_IDS,
  FINGER_BONE_IDS,
  DEG2RAD,
  clampDeg,
  evaluateActionPose,
  evaluateActionPoseDeg,
  evaluateHandBonesRad,
  getActionHandConfig,
  poseDegToRad,
} from "../core/actions.js";
import { compressSceneTextures } from "../core/tex_opt.js";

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
    this.talkingClip = null;
    this._talkingClipDynamic = false;
    this._vrmaBlend = 0.0;
    this._prevSnapQuats = {};
    this._poseBlend = 1.0;
    this._poseBlendDur = 0.42;
    this._lastModeSig = "";
    this.lookTarget = new THREE.Object3D();
    this._nextBlinkAt = performance.now() * 0.001 + 2.8;
    this._blinkPhase = 0;
    this._blinkActive = false;
    this._actionStartedAt = performance.now() * 0.001;
    this._lastAction = "idle";
    this._tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
    this._tmpQuat = new THREE.Quaternion();
    this._tmpMicro = new THREE.Quaternion();
    this._tmpCross = new THREE.Quaternion();
    this._tmpQa = new THREE.Quaternion();
    this._tmpQb = new THREE.Quaternion();
    this._tmpVec = new THREE.Vector3();
    this._framing = super.getFramingAnchors();
  }

  _convertVrmaQuat(q) {
    const qx = this.isVrm0 ? -Number(q[0]) : Number(q[0]);
    const qy = Number(q[1]);
    const qz = this.isVrm0 ? -Number(q[2]) : Number(q[2]);
    const qw = Number(q[3]);
    return new THREE.Quaternion(qx, qy, qz, qw).normalize();
  }

  setTalkingPoseObj(pose0, clip = null) {
    const next = {};
    if (pose0 && typeof pose0 === "object") {
      for (const boneId of FIXED_BONE_IDS) {
        const entry = pose0[boneId];
        const q = Array.isArray(entry) ? entry : (Array.isArray(entry?.rotation) ? entry.rotation : null);
        if (q && q.length === 4) next[boneId] = this._convertVrmaQuat(q);
      }
    }
    this.talkingPoseQuats = next;

    // Parse full multi-keyframe animation clip if available and detect static vs multi-frame VRMA
    let isDynamic = false;
    if (clip && clip.tracks && Number(clip.duration_sec || 0) > 0.08) {
      const parsedTracks = {};
      for (const boneId of FIXED_BONE_IDS) {
        const tr = clip.tracks[boneId];
        if (tr?.times?.length && tr?.quats?.length) {
          const qs = tr.quats.map((q) => this._convertVrmaQuat(q));
          if (!isDynamic && qs.length >= 2) {
            const q0 = qs[0];
            for (let k = 1; k < qs.length; k++) {
              if (Math.abs(q0.dot(qs[k])) < 0.999) {
                isDynamic = true;
                break;
              }
            }
          }
          parsedTracks[boneId] = { times: tr.times.map(Number), quats: qs };
        }
      }
      this.talkingClip = Object.keys(parsedTracks).length
        ? { durationSec: Number(clip.duration_sec), tracks: parsedTracks }
        : null;
    } else {
      this.talkingClip = null;
    }
    this._talkingClipDynamic = isDynamic;
    this.capabilities.talking_bones = Object.keys(next).length;
    this.capabilities.talking_dynamic = isDynamic;
  }

  _sampleClipBone(boneId, clipT) {
    const tr = this.talkingClip?.tracks?.[boneId];
    if (!tr || !tr.quats.length) return this.talkingPoseQuats[boneId] || null;
    if (tr.quats.length === 1 || tr.times.length === 1) return tr.quats[0];

    const times = tr.times;
    const quats = tr.quats;
    const t = Math.max(times[0], Math.min(times[times.length - 1], clipT));
    for (let i = 0; i < times.length - 1; i++) {
      if (t >= times[i] && t <= times[i + 1]) {
        const span = Math.max(1e-4, times[i + 1] - times[i]);
        const alpha = (t - times[i]) / span;
        this._tmpQa.copy(quats[i]);
        this._tmpQb.copy(quats[i + 1]);
        return this._tmpQa.slerp(this._tmpQb, alpha);
      }
    }
    return quats[quats.length - 1];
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

    const maxTex = Number(context.maxTexSize ?? 1024);
    const texStats = compressSceneTextures(loaded.scene, maxTex);

    loaded.scene.traverse((obj) => {
      if (obj.isMesh) obj.frustumCulled = false;
    });

    this.lookTarget.position.set(0, 1.38, 1.85);
    scene.add(this.lookTarget);
    if (loaded.lookAt) loaded.lookAt.target = this.lookTarget;
    scene.add(loaded.scene);
    this.vrm = loaded;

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
    const fingerCount = FINGER_BONE_IDS.filter((f) => Boolean(loaded.humanoid?.getNormalizedBoneNode(f))).length;
    this.capabilities = {
      format: this.isVrm0 ? "vrm0" : "vrm1",
      spec_version: this.isVrm0 ? "0.x" : "1.0",
      name: String(loaded.meta?.name || loaded.meta?.title || "VRM Avatar"),
      bones: FIXED_BONE_IDS.filter((b) => Boolean(loaded.humanoid?.getNormalizedBoneNode(b))),
      finger_bones: fingerCount,
      expressions: Array.from(this.exprNames),
      spring_joints: this.springDefaults.length,
      talking_bones: Object.keys(this.talkingPoseQuats).length,
      has_arkit52: hasArkit,
      has_vrm_presets: true,
      live2d_params: [],
      textures_resized: texStats.resized,
    };

    if (context.talkingPoseRaw) {
      this.setTalkingPoseObj(context.talkingPoseRaw, context.talkingClip || null);
    }
    if (context.rigCalibration) {
      this.setRigCalibration(context.rigCalibration);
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

  getCameraPreset(presetName) {
    if (!this.vrm) return this._framing;
    this.vrm.scene.updateMatrixWorld(true);
    const vPos = (id, fx, fy, fz) => {
      const n = this.vrm.humanoid?.getNormalizedBoneNode(id);
      const v = new THREE.Vector3(fx, fy, fz);
      if (n) n.getWorldPosition(v);
      return v;
    };
    const head = vPos("head", 0, 1.42, 0);
    const chest = vPos("chest", 0, 1.12, 0);
    const hips = vPos("hips", 0, 0.86, 0);
    const foot = vPos("leftFoot", 0, 0.08, 0);

    if (presetName === "full") {
      const ty = foot.y * 0.42 + head.y * 0.58;
      const dist = Math.max(2.6, (head.y - foot.y) * 2.45);
      return { target: { x: 0, y: ty, z: 0 }, camPos: { x: 0, y: ty + 0.06, z: dist } };
    }
    if (presetName === "face") {
      const ty = head.y + 0.04;
      return { target: { x: head.x, y: ty, z: head.z }, camPos: { x: 0, y: ty + 0.02, z: 0.95 } };
    }
    if (presetName === "lhand" || presetName === "rhand") {
      const h = presetName === "lhand" ? vPos("leftHand", 0.25, 0.98, 0.1) : vPos("rightHand", -0.25, 0.98, 0.1);
      return { target: { x: h.x, y: h.y, z: h.z }, camPos: { x: h.x * 1.1, y: h.y + 0.05, z: h.z + 0.78 } };
    }
    if (presetName === "upper") {
      const ty = hips.y * 0.25 + head.y * 0.75;
      const dist = Math.max(1.55, (head.y - chest.y) * 5.8);
      return { target: { x: 0, y: ty, z: 0 }, camPos: { x: 0, y: ty + 0.04, z: dist } };
    }
    return this._framing;
  }

  getBoneObject(boneId) {
    return this.vrm?.humanoid?.getNormalizedBoneNode(boneId) || null;
  }

  getBoneWorldPositions() {
    if (!this.vrm) return [];
    const out = [];
    for (const boneId of FIXED_BONE_IDS) {
      const node = this.vrm.humanoid?.getNormalizedBoneNode(boneId);
      if (!node) continue;
      node.getWorldPosition(this._tmpVec);
      out.push({ id: boneId, pos: [this._tmpVec.x, this._tmpVec.y, this._tmpVec.z] });
    }
    return out;
  }

  getCustomParams() {
    return Array.from(this.exprNames).map((id) => ({ id, min: 0, max: 1, def: 0 }));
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

  _setBoneQuatSmooth(boneId, targetQuat, speed, dt, maxRadPerSec = 5.4) {
    const node = this.vrm?.humanoid?.getNormalizedBoneNode(boneId);
    if (!node) return;
    let prev = this.curQuats[boneId];
    if (!prev) {
      prev = node.quaternion.clone();
      this.curQuats[boneId] = prev;
    }
    let alpha = 1 - Math.exp(-speed * dt);
    if (maxRadPerSec > 0) {
      const ang = prev.angleTo(targetQuat);
      const maxStep = maxRadPerSec * dt;
      if (ang > maxStep && ang > 1e-4) {
        alpha = Math.min(alpha, maxStep / ang);
      }
    }
    prev.slerp(targetQuat, alpha);
    node.quaternion.copy(prev);
  }

  _setBoneEulerSmooth(boneId, rot, speed, dt, maxRadPerSec = 5.4) {
    this._tmpEuler.set(rot.x, rot.y, rot.z, "XYZ");
    this._tmpQuat.setFromEuler(this._tmpEuler);
    this._setBoneQuatSmooth(boneId, this._tmpQuat, speed, dt, maxRadPerSec);
  }

  _snapshotPoseForCrossfade(blendDur = 0.42) {
    for (const bid of FIXED_BONE_IDS) {
      if (this.curQuats[bid]) {
        if (!this._prevSnapQuats[bid]) this._prevSnapQuats[bid] = new THREE.Quaternion();
        this._prevSnapQuats[bid].copy(this.curQuats[bid]);
      }
    }
    for (const fid of FINGER_BONE_IDS) {
      if (this.curQuats[fid]) {
        if (!this._prevSnapQuats[fid]) this._prevSnapQuats[fid] = new THREE.Quaternion();
        this._prevSnapQuats[fid].copy(this.curQuats[fid]);
      }
    }
    this._poseBlend = 0.0;
    this._poseBlendDur = Math.max(0.18, blendDur);
  }

  applyFrame(frame, nowSec, dt, ctx) {
    if (!this.vrm) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const af = frame.affect || { valence: 0.12, arousal: 0.28, warmth: 0.45 };
    const poseData = frame.pose || {};
    const tu = frame.tuning || {};
    const cal = ctx.rigCalibration || this.rigCalibration;

    const jiggleAmt = Number(tu.jiggleStrength ?? 1.25);
    const appSt = frame.appState || "idle";
    const speaking = Boolean(frame.speaking);
    const rawAct = poseData.action || "idle";
    const baseAction = ctx.previewAction
      ? ctx.previewAction
      : speaking
        ? (rawAct === "idle" ? "talk_active" : rawAct)
        : (appSt === "listening" ? "lean_in" : appSt === "thinking" ? "think" : (appSt === "focused" || appSt === "working") ? "focused" : rawAct);
    const action = ctx.situationMap?.[baseAction] || baseAction;

    const isManualLock = Boolean(ctx.manualPoseDeg && ctx.manualLayerMode !== "additive");
    const modeSig = `${isManualLock ? "mlock" : action}|${ctx.previewPoseId || ""}`;
    if (modeSig !== this._lastModeSig) {
      this._lastModeSig = modeSig;
      this._snapshotPoseForCrossfade(Number(ctx.blendDurationSec ?? 0.42));
      if (!speaking || action !== "idle") this._actionStartedAt = nowSec;
    }

    this._poseBlend = Math.min(1.0, this._poseBlend + dt / this._poseBlendDur);
    const crossAlpha = this._poseBlend * this._poseBlend * (3 - 2 * this._poseBlend);

    const signZ = this.isVrm0 ? 1 : -1;
    const hasTalkPose = Object.keys(this.talkingPoseQuats).length > 0;
    const mStr = Number(tu.motionStrength ?? 0.88);
    const dMap = poseData.deltaBonesDeg || {};

    // Smooth VRMA weight ramp (no sudden branch switch jump on speaking start/stop!)
    const targetVrmaW = (!isManualLock && speaking && hasTalkPose && ctx.useTalkVrma !== false)
      ? (this._talkingClipDynamic ? 0.78 : (action === "talk_active" ? 0.14 : 0.0))
      : 0.0;
    this._vrmaBlend += (targetVrmaW - this._vrmaBlend) * (1 - Math.exp(-5.0 * dt));

    // 1) Unified Single-Pipeline 22-Bone Choreography (Pose/Situation + VRMA Flavor + Delta + Additive + Calibration)
    const clipT = this.talkingClip ? (nowSec - this._actionStartedAt) % Math.max(0.1, this.talkingClip.durationSec) : 0;
    const actT = Math.max(0, nowSec - this._actionStartedAt);

    let degPose;
    if (isManualLock) {
      degPose = ctx.manualPoseDeg;
    } else if (action.startsWith("custom:") && ctx.customPoses?.[action.slice(7)]) {
      degPose = ctx.customPoses[action.slice(7)];
    } else {
      degPose = evaluateActionPoseDeg(action, actT, Number(ex.intensity ?? 0.72));
    }

    const addMap = (!isManualLock && ctx.manualPoseDeg && ctx.manualLayerMode === "additive") ? ctx.manualPoseDeg : null;

    for (const boneId of FIXED_BONE_IDS) {
      const baseDeg = degPose[boneId];
      if (!baseDeg) continue;

      const d = isManualLock ? [0, 0, 0] : (dMap[boneId] || [0, 0, 0]);
      const add = addMap?.[boneId] || [0, 0, 0];
      const off = cal?.restOffsets?.[boneId] || [0, 0, 0];
      const inv = cal?.invertAxes?.[boneId] || [false, false, false];
      const zSign = (signZ < 0 && (boneId.includes("Arm") || boneId.includes("Shoulder") || boneId.includes("Hand"))) ? -1 : 1;

      const rx = clampDeg(boneId, 0, Number(baseDeg[0] || 0) + Number(d[0] || 0) * mStr + Number(add[0] || 0) + Number(off[0] || 0)) * (inv[0] ? -1 : 1) * DEG2RAD;
      const ry = clampDeg(boneId, 1, Number(baseDeg[1] || 0) + Number(d[1] || 0) * mStr + Number(add[1] || 0) + Number(off[1] || 0)) * (inv[1] ? -1 : 1) * DEG2RAD;
      const rz = clampDeg(boneId, 2, Number(baseDeg[2] || 0) + Number(d[2] || 0) * mStr + Number(add[2] || 0) + Number(off[2] || 0)) * (inv[2] ? -1 : 1) * zSign * DEG2RAD;

      this._tmpEuler.set(rx, ry, rz, "XYZ");
      this._tmpQuat.setFromEuler(this._tmpEuler);

      if (this._vrmaBlend > 0.01) {
        const vrmaQ = this._sampleClipBone(boneId, clipT);
        if (vrmaQ) {
          this._tmpQuat.slerp(vrmaQ, this._vrmaBlend);
        }
      }

      if (crossAlpha < 0.999 && this._prevSnapQuats[boneId]) {
        this._tmpCross.copy(this._prevSnapQuats[boneId]).slerp(this._tmpQuat, crossAlpha);
        this._tmpQuat.copy(this._tmpCross);
      }

      const spd = isManualLock ? 13.0 : (boneId.includes("Arm") || boneId.includes("Hand") ? 7.2 : 5.8);
      const maxVel = isManualLock ? 12.0 : 4.8;
      this._setBoneQuatSmooth(boneId, this._tmpQuat, spd, dt, maxVel);
    }

    // 1b) Full 30-Bone VRM Finger & Hand Gestures (relaxed curl, open palm, point, peace, fist, thumbs-up)
    const autoHands = getActionHandConfig(action, nowSec);
    const leftHandCfg = ctx.manualHands?.active ? ctx.manualHands.left : autoHands.left;
    const rightHandCfg = ctx.manualHands?.active ? ctx.manualHands.right : autoHands.right;
    const leftFingers = evaluateHandBonesRad("left", leftHandCfg, signZ);
    const rightFingers = evaluateHandBonesRad("right", rightHandCfg, signZ);
    const fingerTargets = { ...leftFingers, ...rightFingers };

    for (const fid of FINGER_BONE_IDS) {
      const fRot = fingerTargets[fid];
      if (!fRot) continue;
      this._tmpEuler.set(fRot.x, fRot.y, fRot.z, "XYZ");
      this._tmpQuat.setFromEuler(this._tmpEuler);
      if (crossAlpha < 0.999 && this._prevSnapQuats[fid]) {
        this._tmpCross.copy(this._prevSnapQuats[fid]).slerp(this._tmpQuat, crossAlpha);
        this._tmpQuat.copy(this._tmpCross);
      }
      this._setBoneQuatSmooth(fid, this._tmpQuat, 9.5, dt, 7.5);
    }

    // 2) Gaze target driven by cursor, shyness, or affect gaze
    if (ex.emotion === "shy" && !ctx.manualPoseDeg) {
      this.lookTarget.position.set(0.45, 1.18, 1.45);
    } else if (!speaking && (frame.appState === "thinking" || action === "think") && !ctx.manualPoseDeg) {
      this.lookTarget.position.set(0.32, 1.66, 1.45);
    } else {
      const gx = ctx.mouseNdcX * 0.52 + Number(ex.gaze?.[0] || 0) * 0.45 + Math.sin(nowSec * 0.7) * 0.04 * af.arousal;
      const gy = this._framing.target.y + 0.14 + ctx.mouseNdcY * 0.28 + Number(ex.gaze?.[1] || 0) * 0.35;
      this.lookTarget.position.set(gx, gy, 1.85);
    }

    // 3) Expressions + ARKit Micro-Face + Lip Sync + Custom Bindings
    this._updateExpressions(frame, nowSec, dt, ctx, cal);

    // 4) Substepped spring-bone physics (<= 16.7 ms per step)
    const subSteps = Math.max(1, Math.min(3, Math.ceil(dt / 0.0167)));
    const subDt = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.vrm.update(subDt);
    }
  }

  _updateExpressions(frame, nowSec, dt, ctx, cal) {
    const em = this.vrm?.expressionManager;
    if (!em) return;

    if (ctx.manualExpressions && ctx.manualExprLayerMode !== "additive") {
      for (const name of this.exprNames) {
        const tv = Math.max(0, Math.min(1, Number(ctx.manualExpressions[name] ?? 0)));
        em.setValue(name, this._smoothVal("m_" + name, tv, 12.0, dt));
      }
      return;
    }

    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const af = frame.affect || { valence: 0.12, arousal: 0.28, warmth: 0.45 };
    const tu = frame.tuning || {};
    const naturalMode = tu.naturalMode !== false;
    const exprStr = Number(tu.expressionStrength ?? 0.55);
    const lipStr = Number(tu.lipSyncStrength ?? 0.62);
    const emotion = ex.emotion || "neutral";
    const inten = Math.max(0.2, Math.min(1.0, Number(ex.intensity ?? 0.45)));
    const speaking = Boolean(frame.speaking);
    const amp = Number(ls.amp || 0);

    // Natural blink driven cleanly by Rust motion stream OR fallback timer
    const blinkVal = Math.max(0, Math.min(1, Number(ex.blink || 0)));

    // Dynamic valence/warmth expression mixing (keeps face alive & warm even between words, never frozen)
    const mouthDamp = (naturalMode && speaking && amp > 0.08) ? (1.0 - 0.40 * Math.min(1.0, amp * 1.4)) : 1.0;
    const mult = inten * exprStr * mouthDamp;

    const targets = { joy: 0, fun: 0, sorrow: 0, angry: 0, surprised: 0, extra: 0 };
    if (af.valence > 0.15) {
      targets.joy = Math.max(0, (af.valence - 0.15) * 0.72) * mult;
      targets.fun = af.warmth * 0.35 * mult;
    } else if (af.valence < -0.15) {
      if (emotion === "angry" || af.arousal > 0.55) {
        targets.angry = Math.abs(af.valence) * 0.62 * mult;
      } else {
        targets.sorrow = Math.abs(af.valence) * 0.65 * mult;
      }
    } else {
      targets.fun = af.warmth * 0.18 * mult;
    }
    if (emotion === "surprised" || af.arousal > 0.78) {
      targets.surprised = Math.max(targets.surprised, (af.arousal - 0.45) * 0.85 * mult);
    }
    if (emotion === "shy") {
      targets.fun = Math.max(targets.fun, 0.42 * mult);
      targets.extra = 0.22 * mult;
    }

    for (const key of ["joy", "fun", "sorrow", "angry", "surprised", "extra"]) {
      const name = this._pickExprName(EXPR_MAP[key]);
      if (!name) continue;
      let tv = targets[key];
      if (ctx.manualExpressions && ctx.manualExprLayerMode === "additive") {
        tv = Math.min(1, tv + Number(ctx.manualExpressions[name] ?? ctx.manualExpressions[key] ?? 0));
      }
      const spd = tv > (this.curExpr[key] ?? 0) ? 5.2 : 2.6;
      em.setValue(name, this._smoothVal(key, tv, spd, dt));
    }

    // Apply ARKit 52 + micro-face channels & custom Studio morph bindings
    if (ex.arkit52) {
      for (const [k, v] of Object.entries(ex.arkit52)) {
        if (this.exprNames.has(k)) {
          em.setValue(k, this._smoothVal("ak_" + k, Number(v || 0) * exprStr, 8.0, dt));
        }
      }
    }

    if (cal?.customMorphBindings) {
      for (const [morphName, cfg] of Object.entries(cal.customMorphBindings)) {
        if (!this.exprNames.has(morphName)) continue;
        let bv = 0;
        const gain = Number(cfg?.gain ?? 1.0);
        if (cfg?.trigger === "speech_amp") bv = speaking ? amp * gain : 0;
        else if (cfg?.trigger === "emotion_joy") bv = emotion === "joy" ? inten * gain : 0;
        else if (cfg?.trigger === "emotion_shy") bv = emotion === "shy" ? inten * gain : 0;
        else if (cfg?.trigger === "periodic") bv = (0.5 + 0.5 * Math.sin(nowSec * 1.8)) * gain;
        else if (cfg?.trigger === "constant") bv = gain;
        em.setValue(morphName, this._smoothVal("cb_" + morphName, Math.max(0, Math.min(1, bv)), 7.0, dt));
      }
    }

    const blinkName = this._pickExprName(EXPR_MAP.blink);
    if (blinkName) em.setValue(blinkName, blinkVal);

    // Visemes A(aa), I(ih), U(ou), E(ee), O(oh)
    const rawV = {
      a: speaking ? Math.max(0, Number(ls.aa ?? ls.a ?? 0) * lipStr) : 0,
      i: speaking ? Math.max(0, Number(ls.ih ?? ls.i ?? 0) * lipStr) : 0,
      u: speaking ? Math.max(0, Number(ls.ou ?? ls.u ?? 0) * lipStr) : 0,
      e: speaking ? Math.max(0, Number(ls.ee ?? ls.e ?? 0) * lipStr) : 0,
      o: speaking ? Math.max(0, Number(ls.oh ?? ls.o ?? 0) * lipStr) : 0,
    };
    const vSum = rawV.a + rawV.i + rawV.u + rawV.e + rawV.o;
    const maxSum = naturalMode ? 0.72 : 0.98;
    const normScale = vSum > maxSum ? (maxSum / vSum) : 1.0;

    for (const v of ["a", "i", "u", "e", "o"]) {
      const name = this._pickExprName(EXPR_MAP[v]);
      if (!name) continue;
      const tv = rawV[v] * normScale;
      const spd = tv > (this.curExpr["v_" + v] ?? 0) ? 16.0 : 11.0;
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
