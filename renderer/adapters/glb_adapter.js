// Generic 3D GLB/glTF Adapter supporting Mixamo, ReadyPlayerMe, and Blender rigged models.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { BaseAvatarAdapter } from "./base_adapter.js";
import { FIXED_BONE_IDS, evaluateActionPose, poseDegToRad } from "../core/actions.js";

const BONE_ALIASES = {
  hips: ["hips", "mixamorighips", "pelvis", "root"],
  spine: ["spine", "mixamorigspine"],
  chest: ["chest", "spine1", "mixamorigspine1"],
  upperChest: ["upperchest", "spine2", "mixamorigspine2"],
  neck: ["neck", "mixamorigneck"],
  head: ["head", "mixamorighead"],
  leftShoulder: ["leftshoulder", "mixamorigleftshoulder", "shoulder_l"],
  leftUpperArm: ["leftupperarm", "leftarm", "mixamorigleftarm", "upper_arm_l"],
  leftLowerArm: ["leftlowerarm", "leftforearm", "mixamorigleftforearm", "forearm_l"],
  leftHand: ["lefthand", "mixamoriglefthand", "hand_l"],
  rightShoulder: ["rightshoulder", "mixamorigrightshoulder", "shoulder_r"],
  rightUpperArm: ["rightupperarm", "rightarm", "mixamorigrightarm", "upper_arm_r"],
  rightLowerArm: ["rightlowerarm", "rightforearm", "mixamorigrightforearm", "forearm_r"],
  rightHand: ["righthand", "mixamorigrighthand", "hand_r"],
  leftUpperLeg: ["leftupleg", "leftupperleg", "leftthigh", "mixamorigleftupleg"],
  leftLowerLeg: ["leftleg", "leftlowerleg", "leftshin", "mixamorigleftleg"],
  leftFoot: ["leftfoot", "mixamorigleftfoot"],
  leftToes: ["lefttoebase", "lefttoes", "mixamoriglefttoebase"],
  rightUpperLeg: ["rightupleg", "rightupperleg", "rightthigh", "mixamorigrightupleg"],
  rightLowerLeg: ["rightleg", "rightlowerleg", "rightshin", "mixamorigrightleg"],
  rightFoot: ["rightfoot", "mixamorigrightfoot"],
  rightToes: ["righttoebase", "righttoes", "mixamorigrighttoebase"],
};

export class GlbAvatarAdapter extends BaseAvatarAdapter {
  constructor() {
    super();
    this._root = null;
    this._bones = {};
    this._restQuats = {};
    this._curQuats = {};
    this._morphMeshes = [];
    this._framing = { target: { x: 0, y: 1.35, z: 0 }, camPos: { x: 0, y: 1.40, z: 1.95 }, framing: {} };
    this._tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
    this._tmpQuat = new THREE.Quaternion();
  }

  async load(url, scene) {
    const loader = new GLTFLoader();
    const gltf = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
    const root = gltf.scene;

    const byNorm = new Map();
    const morphSet = new Set();
    root.traverse((obj) => {
      if (obj.isMesh) {
        obj.frustumCulled = false;
        if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
          this._morphMeshes.push(obj);
          for (const k of Object.keys(obj.morphTargetDictionary)) morphSet.add(k);
        }
      }
      if (obj.isBone || obj.type === "Bone") {
        const norm = String(obj.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        byNorm.set(norm, obj);
      }
    });

    for (const boneId of FIXED_BONE_IDS) {
      const cands = BONE_ALIASES[boneId] || [boneId.toLowerCase()];
      for (const alias of cands) {
        if (byNorm.has(alias)) {
          const b = byNorm.get(alias);
          this._bones[boneId] = b;
          this._restQuats[boneId] = b.quaternion.clone();
          this._curQuats[boneId] = b.quaternion.clone();
          break;
        }
      }
    }

    scene.add(root);
    this._root = root;
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const height = Math.max(0.4, box.max.y - box.min.y);
    const headPos = new THREE.Vector3();
    if (this._bones.head) this._bones.head.getWorldPosition(headPos);
    else headPos.set(0, box.min.y + height * 0.85, 0);

    const targetY = headPos.y - height * 0.08;
    const dist = Math.max(1.2, height * 1.15);
    this._framing = {
      target: { x: 0, y: targetY, z: 0 },
      camPos: { x: 0, y: targetY + 0.04, z: dist },
      framing: { head_y: Number(headPos.y.toFixed(3)), chest_y: Number((targetY - 0.18).toFixed(3)), cam_z: Number(dist.toFixed(3)), target_y: Number(targetY.toFixed(3)) },
    };

    this.capabilities = {
      format: "glb",
      spec_version: "gltf2",
      name: url.split("/").pop() || "GLB Model",
      bones: Object.keys(this._bones),
      expressions: Array.from(morphSet),
      spring_joints: 0,
      has_arkit52: morphSet.has("jawOpen") && morphSet.has("eyeBlinkLeft"),
      has_vrm_presets: morphSet.has("viseme_aa"),
      live2d_params: [],
    };
  }

  getFramingAnchors() {
    return this._framing;
  }

  _setMorph(names, val) {
    for (const mesh of this._morphMeshes) {
      for (const n of names) {
        const idx = mesh.morphTargetDictionary?.[n];
        if (idx !== undefined) mesh.morphTargetInfluences[idx] = val;
      }
    }
  }

  applyFrame(frame, nowSec, dt, ctx) {
    if (!this._root) return;
    const ls = frame.lipSync || {};
    const ex = frame.expression || {};
    const poseData = frame.pose || {};

    let pose = null;
    if (ctx.manualPoseDeg) {
      pose = poseDegToRad(ctx.manualPoseDeg, null, -1);
    } else {
      const act = frame.speaking ? "talk_active" : (poseData.action || "idle");
      pose = evaluateActionPose(act, nowSec, ls.amp || 0, ex.intensity || 0.45, -1, poseData.deltaBonesDeg);
    }

    const alpha = 1 - Math.exp(-6.0 * dt);
    for (const boneId of FIXED_BONE_IDS) {
      const node = this._bones[boneId];
      const rot = pose[boneId];
      if (!node || !rot) continue;
      this._tmpEuler.set(rot.x, rot.y, rot.z, "XYZ");
      this._tmpQuat.setFromEuler(this._tmpEuler);
      const cur = this._curQuats[boneId];
      cur.slerp(this._tmpQuat, alpha);
      node.quaternion.copy(cur);
    }

    const mouthOpen = frame.speaking ? Math.min(0.65, Number(ls.amp || 0) * (frame.tuning?.lipSyncStrength ?? 0.62)) : 0;
    this._setMorph(["jawOpen", "mouthOpen", "viseme_aa"], mouthOpen);
    this._setMorph(["eyeBlinkLeft", "eyeBlinkRight", "blink"], Number(ex.blink || 0));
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
    this._morphMeshes = [];
  }
}
