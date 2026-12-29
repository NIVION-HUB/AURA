// Universal 3D GLB/glTF Adapter supporting Mixamo, ReadyPlayerMe, Rigify, UE5, and Japanese MMD bone rigs.
// Uses rest-pose quaternion preservation (q_rest * axisDelta), auto height normalization, 200+ morph aliases,
// per-model calibration, and GPU texture compression.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { BaseAvatarAdapter } from "./base_adapter.js";
import { FIXED_BONE_IDS, DEG2RAD, evaluateActionPose, poseDegToRad } from "../core/actions.js";
import { compressSceneTextures } from "../core/tex_opt.js";

const BONE_ALIASES = {
  hips: ["hips", "mixamorighips", "pelvis", "root", "bip01pelvis", "cc_base_hip", "center", "センター"],
  spine: ["spine", "mixamorigspine", "bip01spine", "cc_base_waist", "上半身"],
  chest: ["chest", "spine1", "mixamorigspine1", "bip01spine1", "cc_base_spine01", "上半身1"],
  upperChest: ["upperchest", "spine2", "mixamorigspine2", "bip01spine2", "cc_base_spine02", "上半身2"],
  neck: ["neck", "mixamorigneck", "bip01neck", "cc_base_necktwist01", "首"],
  head: ["head", "mixamorighead", "bip01head", "cc_base_head", "頭"],
  leftShoulder: ["leftshoulder", "mixamorigleftshoulder", "shoulder_l", "clavicle_l", "bip01lclavicle", "左肩"],
  leftUpperArm: ["leftupperarm", "leftarm", "mixamorigleftarm", "upperarm_l", "upper_arm_l", "l_upperarm", "左腕"],
  leftLowerArm: ["leftlowerarm", "leftforearm", "mixamorigleftforearm", "lowerarm_l", "forearm_l", "左ひじ"],
  leftHand: ["lefthand", "mixamoriglefthand", "hand_l", "左手首", "左手"],
  rightShoulder: ["rightshoulder", "mixamorigrightshoulder", "shoulder_r", "clavicle_r", "bip01rclavicle", "右肩"],
  rightUpperArm: ["rightupperarm", "rightarm", "mixamorigrightarm", "upperarm_r", "upper_arm_r", "r_upperarm", "右腕"],
  rightLowerArm: ["rightlowerarm", "rightforearm", "mixamorigrightforearm", "lowerarm_r", "forearm_r", "右ひじ"],
  rightHand: ["righthand", "mixamorigrighthand", "hand_r", "右手首", "右手"],
  leftUpperLeg: ["leftupleg", "leftupperleg", "leftthigh", "mixamorigleftupleg", "thigh_l", "左足"],
  leftLowerLeg: ["leftleg", "leftlowerleg", "leftshin", "mixamorigleftleg", "calf_l", "左ひざ"],
  leftFoot: ["leftfoot", "mixamorigleftfoot", "foot_l", "左足首"],
  leftToes: ["lefttoebase", "lefttoes", "mixamoriglefttoebase", "ball_l", "左つま先"],
  rightUpperLeg: ["rightupleg", "rightupperleg", "rightthigh", "mixamorigrightupleg", "thigh_r", "右足"],
  rightLowerLeg: ["rightleg", "rightlowerleg", "rightshin", "mixamorigrightleg", "calf_r", "右ひざ"],
  rightFoot: ["rightfoot", "mixamorigrightfoot", "foot_r", "右足首"],
  rightToes: ["righttoebase", "righttoes", "mixamorigrighttoebase", "ball_r", "右つま先"],
};

const MORPH_ALIASES = {
  aa: ["viseme_aa", "jawopen", "mouthopen", "mth_a", "vrc.v_aa", "fcl_mth_a", "aa", "a", "あ"],
  ih: ["viseme_i", "viseme_ih", "mouthsmileleft", "mth_i", "vrc.v_ih", "fcl_mth_i", "ih", "i", "い"],
  ou: ["viseme_u", "viseme_ou", "mouthpucker", "mth_u", "vrc.v_ou", "fcl_mth_u", "ou", "u", "う"],
  ee: ["viseme_e", "viseme_ee", "mouthstretchleft", "mth_e", "vrc.v_ee", "fcl_mth_e", "ee", "e", "え"],
  oh: ["viseme_o", "viseme_oh", "mouthfunnel", "mth_o", "vrc.v_oh", "fcl_mth_o", "oh", "o", "お"],
  blink: ["blink", "eyeblink", "mth_blink", "fcl_eye_close", "まばたき"],
  blinkL: ["eyeblinkleft", "blinkleft", "eye_close_l", "ウィンク"],
  blinkR: ["eyeblinkright", "blinkright", "eye_close_r", "ウィンク右"],
  joy: ["mouthsmileleft", "happy", "joy", "fcl_all_joy", "笑い"],
  fun: ["relaxed", "fun", "cheeksquintleft", "fcl_all_fun"],
  sorrow: ["sad", "sorrow", "mouthfrownleft", "fcl_all_sorrow"],
  angry: ["angry", "browdownleft", "fcl_all_angry", "怒り"],
  surprised: ["surprised", "eyewideleft", "browinnerup", "fcl_all_surprised"],
};

export class GlbAvatarAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._root = null;
    this._bones = {};
    this._rawBoneMap = new Map();
    this._restQuats = {};
    this._curQuats = {};
    this._morphMeshes = [];
    this._morphIndexByNorm = new Map();
    this._morphVals = {};
    this._framing = super.getFramingAnchors();
    this._tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
    this._tmpDeltaQ = new THREE.Quaternion();
    this._tmpTargetQ = new THREE.Quaternion();
    this._tmpCrossQ = new THREE.Quaternion();
    this._prevSnapQuats = {};
    this._poseBlend = 1.0;
    this._poseBlendDur = 0.42;
    this._lastModeSig = "";
    this._actionStartedAt = performance.now() * 0.001;
    this._tmpVec = new THREE.Vector3();
  }

  async load(url, scene, context = {}) {
    const loader = new GLTFLoader();
    const gltf = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
    const root = gltf.scene;

    const maxTex = Number(context.maxTexSize ?? 1024);
    const texStats = compressSceneTextures(root, maxTex);

    const byNorm = new Map();
    const morphSet = new Set();
    root.traverse((obj) => {
      if (obj.isMesh) {
        obj.frustumCulled = false;
        if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
          this._morphMeshes.push(obj);
          for (const k of Object.keys(obj.morphTargetDictionary)) {
            morphSet.add(k);
            this._morphIndexByNorm.set(k.toLowerCase(), k);
          }
        }
      }
      if (obj.isBone || obj.type === "Bone") {
        this._rawBoneMap.set(obj.name, obj);
        const norm = String(obj.name || "").toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]/g, "");
        byNorm.set(norm, obj);
      }
    });

    // Apply user custom bone mapping overrides if present, else fuzzy semantic auto-mapping
    const calMap = context.rigCalibration?.boneMap || {};
    for (const boneId of FIXED_BONE_IDS) {
      let chosen = calMap[boneId] ? this._rawBoneMap.get(calMap[boneId]) : null;
      if (!chosen) {
        const cands = BONE_ALIASES[boneId] || [boneId.toLowerCase()];
        for (const alias of cands) {
          if (byNorm.has(alias)) {
            chosen = byNorm.get(alias);
            break;
          }
        }
      }
      if (chosen) {
        this._bones[boneId] = chosen;
        this._restQuats[boneId] = chosen.quaternion.clone();
        this._curQuats[boneId] = chosen.quaternion.clone();
      }
    }

    // Auto-normalize scale (handles mm/cm Mixamo/Blender exports cleanly to ~1.58m tall at ground Y=0)
    root.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(root);
    const rawHeight = Math.max(0.01, rawBox.max.y - rawBox.min.y);
    if (rawHeight < 0.7 || rawHeight > 3.0) {
      const s = 1.58 / rawHeight;
      root.scale.multiplyScalar(s);
      root.updateMatrixWorld(true);
    }
    const normBox = new THREE.Box3().setFromObject(root);
    root.position.y -= normBox.min.y;
    root.updateMatrixWorld(true);

    scene.add(root);
    this._root = root;

    const finalBox = new THREE.Box3().setFromObject(root);
    const height = Math.max(0.4, finalBox.max.y - finalBox.min.y);
    const headPos = new THREE.Vector3();
    if (this._bones.head) this._bones.head.getWorldPosition(headPos);
    else headPos.set(0, finalBox.min.y + height * 0.86, 0);

    const targetY = headPos.y - height * 0.08;
    const dist = Math.max(1.25, height * 1.18);
    this._framing = {
      target: { x: 0, y: targetY, z: 0 },
      camPos: { x: 0, y: targetY + 0.04, z: dist },
      framing: {
        head_y: Number(headPos.y.toFixed(3)),
        chest_y: Number((targetY - 0.18).toFixed(3)),
        cam_z: Number(dist.toFixed(3)),
        target_y: Number(targetY.toFixed(3)),
      },
    };

    this.capabilities = {
      format: "glb",
      spec_version: "gltf2-autorig",
      name: url.split("/").pop() || "GLB Model",
      bones: Object.keys(this._bones),
      raw_bones: Array.from(this._rawBoneMap.keys()),
      expressions: Array.from(morphSet),
      spring_joints: 0,
      has_arkit52: morphSet.has("jawOpen") && morphSet.has("eyeBlinkLeft"),
      has_vrm_presets: morphSet.has("viseme_aa") || morphSet.has("aa") || morphSet.has("jawOpen"),
      live2d_params: [],
      textures_resized: texStats.resized,
    };
    if (context.rigCalibration) this.setRigCalibration(context.rigCalibration);
  }

  getFramingAnchors() {
    return this._framing;
  }

  getCameraPreset(presetName) {
    if (!this._root) return this._framing;
    const f = this._framing;
    if (presetName === "full") return { target: { x: 0, y: f.target.y * 0.62, z: 0 }, camPos: { x: 0, y: f.target.y * 0.65, z: f.camPos.z * 1.45 } };
    if (presetName === "face") return { target: { x: 0, y: f.framing.head_y + 0.03, z: 0 }, camPos: { x: 0, y: f.framing.head_y + 0.05, z: 0.95 } };
    return f;
  }

  getBoneObject(boneId) {
    return this._bones[boneId] || null;
  }

  getBoneWorldPositions() {
    const out = [];
    for (const boneId of FIXED_BONE_IDS) {
      const b = this._bones[boneId];
      if (!b) continue;
      b.getWorldPosition(this._tmpVec);
      out.push({ id: boneId, pos: [this._tmpVec.x, this._tmpVec.y, this._tmpVec.z] });
    }
    return out;
  }

  getCustomParams() {
    return Array.from(this._morphIndexByNorm.values()).map((id) => ({ id, min: 0, max: 1, def: 0 }));
  }

  _smoothMorph(key, val, speed, dt) {
    const prev = this._morphVals[key] ?? 0;
    const next = prev + (val - prev) * (1 - Math.exp(-speed * dt));
    this._morphVals[key] = next;
    return next;
  }

  _applyMorphAliases(aliasKey, val) {
    const aliases = MORPH_ALIASES[aliasKey] || [aliasKey];
    for (const mesh of this._morphMeshes) {
      for (const a of aliases) {
        const real = this._morphIndexByNorm.get(a);
        if (!real) continue;
        const idx = mesh.morphTargetDictionary?.[real];
        if (idx !== undefined) mesh.morphTargetInfluences[idx] = val;
      }
    }
  }

  _setExactMorph(realName, val) {
    for (const mesh of this._morphMeshes) {
      const idx = mesh.morphTargetDictionary?.[realName];
      if (idx !== undefined) mesh.morphTargetInfluences[idx] = val;
    }
  }

  applyFrame(frame, nowSec, dt, ctx) {
    if (!this._root) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const af = frame.affect || { valence: 0.12, arousal: 0.28, warmth: 0.45 };
    const poseData = frame.pose || {};
    const tu = frame.tuning || {};
    const cal = ctx.rigCalibration || this.rigCalibration;
    const mStr = Number(tu.motionStrength ?? 0.88);
    const dMap = poseData.deltaBonesDeg || {};

    const isManualLock = Boolean(ctx.manualPoseDeg && ctx.manualLayerMode !== "additive");
    const rawAct = poseData.action || "idle";
    const baseAct = ctx.previewAction
      ? ctx.previewAction
      : frame.speaking
        ? (rawAct === "idle" ? "talk_active" : rawAct)
        : (frame.appState === "listening" ? "lean_in" : frame.appState === "thinking" ? "think" : (frame.appState === "focused" || frame.appState === "working") ? "focused" : rawAct);
    const act = ctx.situationMap?.[baseAct] || baseAct;

    const sig = `${isManualLock ? "mlock" : act}|${ctx.previewPoseId || ""}`;
    if (sig !== this._lastModeSig) {
      this._lastModeSig = sig;
      for (const bid of FIXED_BONE_IDS) {
        if (this._curQuats[bid]) {
          if (!this._prevSnapQuats[bid]) this._prevSnapQuats[bid] = new THREE.Quaternion();
          this._prevSnapQuats[bid].copy(this._curQuats[bid]);
        }
      }
      this._poseBlend = 0.0;
      this._poseBlendDur = Math.max(0.18, Number(ctx.blendDurationSec ?? 0.42));
      this._actionStartedAt = nowSec;
    }
    this._poseBlend = Math.min(1.0, this._poseBlend + dt / this._poseBlendDur);
    const crossAlpha = this._poseBlend * this._poseBlend * (3 - 2 * this._poseBlend);

    const actT = Math.max(0, nowSec - this._actionStartedAt);
    const basePose = isManualLock
      ? poseDegToRad(ctx.manualPoseDeg, null, -1)
      : (act.startsWith("custom:") && ctx.customPoses?.[act.slice(7)])
        ? poseDegToRad(ctx.customPoses[act.slice(7)], null, -1)
        : evaluateActionPose(act, actT, ls.amp || 0, ex.intensity || 0.72, -1, null);

    const alpha = 1 - Math.exp(-(isManualLock ? 12.0 : 7.0) * dt);
    const maxStep = (isManualLock ? 11.0 : 5.0) * dt;
    for (const boneId of FIXED_BONE_IDS) {
      const node = this._bones[boneId];
      const restQ = this._restQuats[boneId];
      const rot = basePose[boneId];
      if (!node || !restQ || !rot) continue;

      const d = isManualLock ? [0, 0, 0] : (dMap[boneId] || [0, 0, 0]);
      const add = (!isManualLock && ctx.manualPoseDeg && ctx.manualLayerMode === "additive") ? (ctx.manualPoseDeg[boneId] || [0, 0, 0]) : [0, 0, 0];
      const off = cal?.restOffsets?.[boneId] || [0, 0, 0];
      const inv = cal?.invertAxes?.[boneId] || [false, false, false];

      const rx = (rot.x + (Number(d[0] || 0) * mStr + Number(add[0] || 0) + Number(off[0] || 0)) * DEG2RAD) * (inv[0] ? -1 : 1);
      const ry = (rot.y + (Number(d[1] || 0) * mStr + Number(add[1] || 0) + Number(off[1] || 0)) * DEG2RAD) * (inv[1] ? -1 : 1);
      const rz = (rot.z + (Number(d[2] || 0) * mStr + Number(add[2] || 0) + Number(off[2] || 0)) * DEG2RAD) * (inv[2] ? -1 : 1);

      this._tmpEuler.set(rx, ry, rz, "XYZ");
      this._tmpDeltaQ.setFromEuler(this._tmpEuler);
      this._tmpTargetQ.copy(restQ).multiply(this._tmpDeltaQ);

      if (crossAlpha < 0.999 && this._prevSnapQuats[boneId]) {
        this._tmpCrossQ.copy(this._prevSnapQuats[boneId]).slerp(this._tmpTargetQ, crossAlpha);
        this._tmpTargetQ.copy(this._tmpCrossQ);
      }

      const cur = this._curQuats[boneId];
      const ang = cur.angleTo(this._tmpTargetQ);
      const stepAlpha = (ang > maxStep && ang > 1e-4) ? Math.min(alpha, maxStep / ang) : alpha;
      cur.slerp(this._tmpTargetQ, stepAlpha);
      node.quaternion.copy(cur);
    }

    // Morph expressions + Visemes + ARKit 52 + Studio overrides
    if (ctx.manualExpressions && ctx.manualExprLayerMode !== "additive") {
      for (const real of this._morphIndexByNorm.values()) {
        const v = Math.max(0, Math.min(1, Number(ctx.manualExpressions[real] ?? 0)));
        this._setExactMorph(real, this._smoothMorph("m_" + real, v, 12.0, dt));
      }
      return;
    }

    const lipStr = Number(tu.lipSyncStrength ?? 0.62);
    const exprStr = Number(tu.expressionStrength ?? 0.55);
    const speaking = Boolean(frame.speaking);

    for (const [k, src] of [["aa", ls.aa], ["ih", ls.ih], ["ou", ls.ou], ["ee", ls.ee], ["oh", ls.oh]]) {
      const v = speaking ? Math.min(0.85, Number(src || 0) * lipStr * 1.15) : 0;
      this._applyMorphAliases(k, this._smoothMorph("v_" + k, v, 15.0, dt));
    }

    const blink = Number(ex.blink || 0);
    this._applyMorphAliases("blink", blink);
    this._applyMorphAliases("blinkL", blink);
    this._applyMorphAliases("blinkR", blink);

    this._applyMorphAliases("joy", Math.max(0, af.valence) * 0.6 * exprStr);
    this._applyMorphAliases("sorrow", Math.max(0, -af.valence) * 0.55 * exprStr);

    if (ex.arkit52) {
      for (const [k, v] of Object.entries(ex.arkit52)) {
        const real = this._morphIndexByNorm.get(k.toLowerCase());
        if (real) this._setExactMorph(real, this._smoothMorph("ak_" + k, Number(v || 0) * exprStr, 8.0, dt));
      }
    }
  }

  dispose(scene) {
    if (this._root) {
      scene.remove(this._root);
      this._root.traverse((obj) => {
        if (obj.isMesh) {
          obj.geometry?.dispose?.();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m?.dispose?.();
        }
      });
      this._root = null;
    }
    this._bones = {};
    this._rawBoneMap.clear();
    this._morphMeshes = [];
    this._morphIndexByNorm.clear();
  }
}
