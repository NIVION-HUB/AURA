import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { FIXED_BONE_IDS, POSE_LIBRARY_DEG, evaluateActionPose, poseDegToRad } from "./actions.js";

const params = new URLSearchParams(window.location.search);
const MODEL_URL = params.get("model") || "/model.vrm";
const TALK_POSE_URL = params.get("talk_pose") || "";
let targetFps = Math.max(15, Math.min(60, Number(params.get("fps") || 60)));
let idleFps = Math.max(15, Math.min(60, Number(params.get("idle_fps") || 30)));
let maxDpr = Math.max(0.75, Math.min(2.0, Number(params.get("dpr") || 1.25)));
let cameraMode = params.get("cam") === "2d_locked" ? "2d_locked" : "free_orbit";

// Natural, non-forced studio calibration defaults (live-tunable via Studio drawer & .env).
const studioTuning = {
  expressionStrength: Math.max(0, Math.min(1, Number(params.get("expr_strength") ?? 0.55))),
  lipSyncStrength: Math.max(0, Math.min(1, Number(params.get("lip_strength") ?? 0.62))),
  naturalMode: params.get("natural") !== "0",
  jiggleStrength: Math.max(0, Math.min(2, Number(params.get("jiggle") ?? 1.25))),
};

const canvas = document.getElementById("stage");
const loadingEl = document.getElementById("loading");
const subtitleEl = document.getElementById("subtitle");

const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  powerPreference: "low-power",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const gl = renderer.getContext();
const dbg = gl.getExtension("WEBGL_debug_renderer_info");
const gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "unknown";
const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuName);
if (isSoftware) {
  maxDpr = Math.min(maxDpr, 1.0);
  targetFps = Math.min(targetFps, 20);
  idleFps = Math.min(idleFps, 10);
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(26, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 20);
camera.position.set(0, 1.32, 1.95);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 0.85;
controls.maxDistance = 4.2;
controls.target.set(0, 1.31, 0);
controls.enabled = cameraMode === "free_orbit";
controls.update();

const keyLight = new THREE.DirectionalLight(0xffffff, 1.30);
keyLight.position.set(0.55, 1.9, 2.2);
scene.add(keyLight);

const ambientLight = new THREE.AmbientLight(0xdfe9ff, 0.72);
scene.add(ambientLight);

const rimLight = new THREE.DirectionalLight(0x8be9fd, 0.40);
rimLight.position.set(-1.1, 1.6, -1.6);
scene.add(rimLight);

const lookTarget = new THREE.Object3D();
lookTarget.position.set(0, 1.38, 1.85);
scene.add(lookTarget);

let vrm = null;
let exprNames = new Set();
let homeCamPos = camera.position.clone();
let homeTarget = controls.target.clone();
let qtHost = null;

const liveState = {
  appState: "idle",
  speaking: false,
  amp: 0,
  a: 0,
  i: 0,
  u: 0,
  e: 0,
  o: 0,
  emotion: "neutral",
  action: "idle",
  intensity: 0.45,
  word: "",
  cueText: "",
  micLevel: 0,
};

// Studio overrides (when user manually poses any of the 22 bones or dials blendshapes).
let manualPoseDeg = null;
let manualExpressions = null;
let talkingPoseQuats = {}; // Exact VRM0 quaternions decoded from talking.vrma (zero gimbal lock)
const springDefaults = []; // Original stiffness/dragForce/gravityPower per VRM spring joint

let currentAction = "idle";
let actionStartedAt = performance.now() * 0.001;
const curExpr = {};
const curQuats = {};
const tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
const tmpQuat = new THREE.Quaternion();
const tmpMicroQuat = new THREE.Quaternion();
let mouseNdcX = 0;
let mouseNdcY = 0;

let nextBlinkAt = performance.now() * 0.001 + 2.8;
let blinkPhase = 0;
let blinkActive = false;

function resize() {
  const w = window.innerWidth;
  const h = Math.max(1, window.innerHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
window.addEventListener("resize", resize);
resize();

window.addEventListener("pointermove", (ev) => {
  mouseNdcX = (ev.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
  mouseNdcY = -((ev.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
});

function pickExprName(candidates) {
  for (const name of candidates) {
    if (exprNames.has(name)) return name;
  }
  return null;
}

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

function applyFrameState(raw) {
  const prevAction = liveState.action;
  Object.assign(liveState, raw);
  if (liveState.action !== prevAction) {
    currentAction = liveState.action || "idle";
    actionStartedAt = performance.now() * 0.001;
  }
  document.body.dataset.state = liveState.appState || (liveState.speaking ? "speaking" : "idle");
  document.body.dataset.emotion = liveState.emotion || "neutral";
  const pulse = liveState.speaking ? liveState.amp : liveState.micLevel;
  document.documentElement.style.setProperty("--pulse", String(Math.min(1, Math.max(0, pulse || 0)).toFixed(3)));

  if (liveState.speaking && liveState.cueText) {
    subtitleEl.textContent = liveState.cueText;
    subtitleEl.hidden = false;
  } else {
    subtitleEl.hidden = true;
  }
}

window.akiraSetFrame = function (payload) {
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return; }
  }
  if (payload && typeof payload === "object") applyFrameState(payload);
};

window.akiraSetCameraMode = function (mode) {
  cameraMode = mode === "free_orbit" ? "free_orbit" : "2d_locked";
  controls.enabled = cameraMode === "free_orbit";
  if (cameraMode === "2d_locked") {
    camera.position.copy(homeCamPos);
    controls.target.copy(homeTarget);
    controls.update();
  }
};

window.akiraResetView = function () {
  camera.position.copy(homeCamPos);
  controls.target.copy(homeTarget);
  controls.update();
};

function handleCommand(cmd, val) {
  if (cmd === "camera_mode") {
    window.akiraSetCameraMode(val);
    return;
  }
  if (cmd === "reset_view") {
    window.akiraResetView();
    return;
  }
  let data = null;
  if (typeof val === "string" && val) {
    try { data = JSON.parse(val); } catch { data = val; }
  } else {
    data = val;
  }
  if (cmd === "set_studio_tuning" && data && typeof data === "object") {
    if (typeof data.expression_strength === "number") studioTuning.expressionStrength = Math.max(0, Math.min(1, data.expression_strength));
    if (typeof data.lipsync_strength === "number") studioTuning.lipSyncStrength = Math.max(0, Math.min(1, data.lipsync_strength));
    if (typeof data.natural_mode === "boolean") studioTuning.naturalMode = data.natural_mode;
    if (typeof data.jiggle_strength === "number") {
      studioTuning.jiggleStrength = Math.max(0, Math.min(2, data.jiggle_strength));
      applyJiggleStrength(studioTuning.jiggleStrength);
    }
  } else if (cmd === "set_talking_pose" && data && typeof data === "object") {
    loadTalkingPoseFromObj(data);
  } else if (cmd === "set_manual_pose") {
    manualPoseDeg = data && typeof data === "object" ? data : null;
  } else if (cmd === "clear_manual_pose") {
    manualPoseDeg = null;
  } else if (cmd === "set_manual_expressions") {
    manualExpressions = data && typeof data === "object" ? data : null;
  } else if (cmd === "clear_manual_expressions") {
    manualExpressions = null;
  } else if (cmd === "set_action" && typeof data === "string") {
    currentAction = data in POSE_LIBRARY_DEG ? data : "idle";
    actionStartedAt = performance.now() * 0.001;
  }
}

function smoothVal(key, target, speed, dt) {
  const prev = curExpr[key] ?? 0;
  const alpha = 1 - Math.exp(-speed * dt);
  const next = prev + (target - prev) * alpha;
  curExpr[key] = next;
  return next;
}

function loadTalkingPoseFromObj(obj) {
  const next = {};
  for (const boneId of FIXED_BONE_IDS) {
    const q = obj?.[boneId];
    if (Array.isArray(q) && q.length === 4) {
      next[boneId] = new THREE.Quaternion(Number(q[0]), Number(q[1]), Number(q[2]), Number(q[3])).normalize();
    } else if (q && Array.isArray(q.rotation) && q.rotation.length === 4) {
      next[boneId] = new THREE.Quaternion(Number(q.rotation[0]), Number(q.rotation[1]), Number(q.rotation[2]), Number(q.rotation[3])).normalize();
    }
  }
  talkingPoseQuats = next;
  console.info("Talking VRMA bones loaded:", Object.keys(talkingPoseQuats).length);
}

async function fetchTalkingPose() {
  if (!TALK_POSE_URL) return;
  try {
    const resp = await fetch(TALK_POSE_URL, { cache: "no-store" });
    if (resp.ok) {
      const obj = await resp.json();
      loadTalkingPoseFromObj(obj);
    }
  } catch (err) {
    console.warn("Talking pose fetch failed:", err);
  }
}

function captureSpringDefaults(loadedVrm) {
  springDefaults.length = 0;
  const joints = loadedVrm.springBoneManager?.joints;
  if (!joints) return 0;
  for (const joint of joints) {
    if (!joint?.settings) continue;
    springDefaults.push({
      joint,
      stiffness: Number(joint.settings.stiffness ?? 0.5),
      dragForce: Number(joint.settings.dragForce ?? 0.4),
      gravityPower: Number(joint.settings.gravityPower ?? 0.0),
    });
  }
  applyJiggleStrength(studioTuning.jiggleStrength);
  return springDefaults.length;
}

function applyJiggleStrength(strength) {
  const s = Math.max(0, Math.min(2, Number(strength)));
  for (const entry of springDefaults) {
    const cfg = entry.joint.settings;
    if (s <= 0.02) {
      cfg.stiffness = 10.0;
      cfg.dragForce = 1.0;
    } else {
      // Scale stiffness inversely and reduce drag so bust, skirt & hair jiggle silkily.
      cfg.stiffness = Math.max(0.08, entry.stiffness / Math.pow(s, 0.78));
      cfg.dragForce = Math.max(0.02, Math.min(0.95, entry.dragForce * Math.max(0.22, 1.0 - 0.50 * (s - 1.0))));
      cfg.gravityPower = entry.gravityPower;
    }
  }
}

function setBoneQuatSmooth(boneName, targetQuat, speed, dt) {
  if (!vrm || !vrm.humanoid) return;
  const node = vrm.humanoid.getNormalizedBoneNode(boneName);
  if (!node) return;
  let prev = curQuats[boneName];
  if (!prev) {
    prev = node.quaternion.clone();
    curQuats[boneName] = prev;
  }
  const alpha = 1 - Math.exp(-speed * dt);
  prev.slerp(targetQuat, alpha);
  node.quaternion.copy(prev);
}

function setBoneSmooth(boneName, targetRot, speed, dt) {
  tmpEuler.set(targetRot.x, targetRot.y, targetRot.z, "XYZ");
  tmpQuat.setFromEuler(tmpEuler);
  setBoneQuatSmooth(boneName, tmpQuat, speed, dt);
}

function updateExpressions(nowSec, dt) {
  if (!vrm || !vrm.expressionManager) return;
  const em = vrm.expressionManager;

  // Direct manual Blendshape Editor override mode.
  if (manualExpressions) {
    for (const name of exprNames) {
      const target = Math.max(0, Math.min(1, Number(manualExpressions[name] ?? 0)));
      em.setValue(name, smoothVal("m_" + name, target, 12.0, dt));
    }
    return;
  }

  // Natural blinking (rarely suppressed unless eyes are already strongly narrowed).
  const strongSmile = liveState.emotion === "joy" && studioTuning.expressionStrength > 0.78 && liveState.intensity > 0.75;
  if (!blinkActive && nowSec >= nextBlinkAt && !strongSmile) {
    blinkActive = true;
    blinkPhase = 0;
  }
  let blinkVal = 0;
  if (blinkActive) {
    blinkPhase += dt * 6.8;
    if (blinkPhase >= Math.PI) {
      blinkActive = false;
      nextBlinkAt = nowSec + 2.8 + Math.random() * 3.8;
    } else {
      blinkVal = Math.sin(blinkPhase);
    }
  }

  // Natural, non-forced emotion targets + automatic mouth-conflict damping during speech.
  const inten = Math.max(0.2, Math.min(1.0, liveState.intensity || 0.45));
  const strength = studioTuning.expressionStrength;
  const isEngaged = liveState.speaking || liveState.appState === "listening" || liveState.appState === "thinking";
  const idleDecay = isEngaged ? 1.0 : (studioTuning.naturalMode ? 0.10 : 0.35);
  const speakMouthDamp = (studioTuning.naturalMode && liveState.speaking && liveState.amp > 0.08)
    ? (1.0 - 0.42 * Math.min(1.0, liveState.amp * 1.4))
    : 1.0;

  const mult = inten * strength * idleDecay * speakMouthDamp;
  const targets = { joy: 0, fun: 0, sorrow: 0, angry: 0, surprised: 0, extra: 0 };

  if (studioTuning.naturalMode) {
    switch (liveState.emotion) {
      case "joy":       targets.joy = 0.56 * mult; targets.fun = 0.16 * mult; break;
      case "fun":       targets.fun = 0.52 * mult; break;
      case "sorrow":    targets.sorrow = 0.52 * mult; break;
      case "angry":     targets.angry = 0.46 * mult; break;
      case "surprised": targets.surprised = 0.50 * mult; break;
      case "shy":       targets.fun = 0.40 * mult; targets.extra = 0.16 * mult; break;
      default:          targets.fun = isEngaged ? 0.05 : 0.0; break;
    }
  } else {
    switch (liveState.emotion) {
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
    const name = pickExprName(EXPR_MAP[key]);
    if (!name) continue;
    // Slow organic ease-in / gentle release so expressions never snap abruptly.
    const speed = targets[key] > (curExpr[key] ?? 0) ? 4.2 : 2.0;
    em.setValue(name, smoothVal(key, targets[key], speed, dt));
  }

  const blinkName = pickExprName(EXPR_MAP.blink);
  if (blinkName) em.setValue(blinkName, blinkVal);

  // Soft normalized A/I/U/E/O vowel lip-sync (sum clamped so mouth never overstretches).
  const visScale = liveState.speaking ? studioTuning.lipSyncStrength : 0.0;
  let vSum = 0;
  const rawV = {};
  for (const v of ["a", "i", "u", "e", "o"]) {
    rawV[v] = Math.max(0, (liveState[v] || 0) * visScale);
    vSum += rawV[v];
  }
  const maxSum = studioTuning.naturalMode ? 0.68 : 0.95;
  const normScale = vSum > maxSum ? (maxSum / vSum) : 1.0;

  for (const v of ["a", "i", "u", "e", "o"]) {
    const name = pickExprName(EXPR_MAP[v]);
    if (!name) continue;
    const tv = rawV[v] * normScale;
    const vSpeed = tv > (curExpr["v_" + v] ?? 0) ? 14.0 : 10.0;
    em.setValue(name, smoothVal("v_" + v, tv, vSpeed, dt));
  }
}

function frameAvatar(loadedVrm) {
  loadedVrm.scene.updateMatrixWorld(true);
  const head = loadedVrm.humanoid?.getNormalizedBoneNode("head");
  const chest = loadedVrm.humanoid?.getNormalizedBoneNode("chest") || loadedVrm.humanoid?.getNormalizedBoneNode("spine");
  const headPos = new THREE.Vector3();
  const chestPos = new THREE.Vector3();
  if (head) head.getWorldPosition(headPos);
  else headPos.set(0, 1.45, 0);
  if (chest) chest.getWorldPosition(chestPos);
  else chestPos.set(0, 1.15, 0);

  const targetY = chestPos.y * 0.36 + headPos.y * 0.64 + 0.01;
  const dist = Math.max(1.92, (headPos.y - chestPos.y) * 6.2);
  homeTarget = new THREE.Vector3(0, targetY, 0);
  homeCamPos = new THREE.Vector3(0, targetY + 0.05, dist);
  camera.position.copy(homeCamPos);
  controls.target.copy(homeTarget);
  controls.update();
  return {
    head_y: Number(headPos.y.toFixed(3)),
    chest_y: Number(chestPos.y.toFixed(3)),
    cam_z: Number(dist.toFixed(3)),
    target_y: Number(targetY.toFixed(3)),
  };
}

function notifyHost(method, payload) {
  if (qtHost && typeof qtHost[method] === "function") {
    try { qtHost[method](JSON.stringify(payload)); } catch {}
  }
}

function initQtChannel() {
  if (typeof QWebChannel === "undefined" || !window.qt || !window.qt.webChannelTransport) {
    return;
  }
  new QWebChannel(window.qt.webChannelTransport, (channel) => {
    qtHost = channel.objects.akiraHost;
    if (qtHost && qtHost.stateUpdated && typeof qtHost.stateUpdated.connect === "function") {
      qtHost.stateUpdated.connect((jsonStr) => window.akiraSetFrame(jsonStr));
    }
    if (qtHost && qtHost.commandIssued && typeof qtHost.commandIssued.connect === "function") {
      qtHost.commandIssued.connect((cmd, val) => handleCommand(cmd, val));
    }
    if (vrm) {
      notifyHost("on_avatar_ready", {
        expressions: Array.from(exprNames),
        bones: FIXED_BONE_IDS,
        spring_joints: springDefaults.length,
        talking_bones: Object.keys(talkingPoseQuats).length,
        gpu: gpuName,
        software: isSoftware,
        camera_mode: cameraMode,
      });
    }
  });
}

function loadModel() {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  loader.load(
    MODEL_URL,
    (gltf) => {
      const loaded = gltf.userData.vrm;
      if (!loaded) {
        loadingEl.querySelector("span").textContent = "Invalid VRM file.";
        notifyHost("on_avatar_error", { error: "Missing gltf.userData.vrm" });
        return;
      }
      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      if (typeof VRMUtils.combineSkeletons === "function") {
        VRMUtils.combineSkeletons(gltf.scene);
      }
      VRMUtils.rotateVRM0(loaded);
      loaded.scene.traverse((obj) => {
        if (obj.isMesh) obj.frustumCulled = false;
      });
      if (loaded.lookAt) loaded.lookAt.target = lookTarget;
      scene.add(loaded.scene);
      vrm = loaded;

      const box = new THREE.Box3().setFromObject(loaded.scene);
      console.info("VRM bounds", box.min.y.toFixed(3), box.max.y.toFixed(3));

      exprNames = new Set(Object.keys(vrm.expressionManager?.expressionMap || {}));
      const springJointCount = captureSpringDefaults(vrm);
      const framing = frameAvatar(vrm);
      console.info("Spring bone joints active:", springJointCount);

      const initPose = evaluateActionPose("idle", 0, 0, 0.35);
      for (const boneId of FIXED_BONE_IDS) {
        const node = vrm.humanoid?.getNormalizedBoneNode(boneId);
        if (node && initPose[boneId]) {
          node.rotation.set(initPose[boneId].x, initPose[boneId].y, initPose[boneId].z);
          curQuats[boneId] = node.quaternion.clone();
        }
      }
      vrm.update(0.016);
      renderer.render(scene, camera);
      loadingEl.classList.add("hidden");
      loadingEl.style.display = "none";

      notifyHost("on_avatar_ready", {
        expressions: Array.from(exprNames),
        bones: FIXED_BONE_IDS,
        spring_joints: springJointCount,
        talking_bones: Object.keys(talkingPoseQuats).length,
        gpu: gpuName,
        software: isSoftware,
        camera_mode: cameraMode,
        framing,
      });
    },
    undefined,
    (err) => {
      const msg = String(err?.message || err || "Failed to load VRM");
      loadingEl.querySelector("span").textContent = "VRM load error: " + msg;
      notifyHost("on_avatar_error", { error: msg });
    }
  );
}

let lastRenderMs = 0;
let lastTickMs = performance.now();

function animate(nowMs) {
  requestAnimationFrame(animate);
  const busy = manualPoseDeg || manualExpressions || liveState.speaking || liveState.appState === "listening" || liveState.appState === "thinking" || currentAction !== "idle";
  const fpsCap = busy ? targetFps : idleFps;
  const minInterval = 1000 / Math.max(8, fpsCap);
  if (nowMs - lastRenderMs < minInterval) return;

  const dt = Math.min(0.05, Math.max(0.008, (nowMs - lastTickMs) * 0.001));
  lastTickMs = nowMs;
  lastRenderMs = nowMs;

  if (vrm) {
    const nowSec = nowMs * 0.001;
    const hasTalkPose = Object.keys(talkingPoseQuats).length > 0;
    const jiggleAmt = studioTuning.jiggleStrength;

    if (manualPoseDeg) {
      const pose = poseDegToRad(manualPoseDeg);
      for (const boneId of FIXED_BONE_IDS) {
        if (pose[boneId]) setBoneSmooth(boneId, pose[boneId], 14.0, dt);
      }
    } else {
      const actionT = Math.max(0, nowSec - actionStartedAt);
      // Global talking pose: always use the user's VRMA pose while responding/speaking,
      // regardless of the action tag returned by Gemini or the fallback classifier.
      const useGlobalTalkPose = liveState.speaking && hasTalkPose;
      const activeAction = liveState.speaking
        ? "talk_active"
        : (liveState.appState === "listening" ? "lean_in" : liveState.appState === "thinking" ? "think" : currentAction);

      if (useGlobalTalkPose) {
        const sway = Math.sin(nowSec * 1.6) * 0.018 * Math.min(1.5, jiggleAmt);
        const breath = Math.sin(nowSec * 2.1) * 0.022 * Math.max(0.3, Math.min(1.4, jiggleAmt));
        const speakPulse = (liveState.speaking ? liveState.amp : 0) * 0.032;
        for (const boneId of FIXED_BONE_IDS) {
          const baseQ = talkingPoseQuats[boneId];
          if (!baseQ) continue;
          if (boneId === "chest" || boneId === "upperChest" || boneId === "spine") {
            tmpEuler.set(breath + speakPulse * 0.7, 0, sway * 0.5, "XYZ");
            tmpMicroQuat.setFromEuler(tmpEuler);
            tmpQuat.copy(baseQ).multiply(tmpMicroQuat);
            setBoneQuatSmooth(boneId, tmpQuat, 6.2, dt);
          } else if (boneId === "head") {
            tmpEuler.set(speakPulse * 1.4 - breath * 0.5, sway * 1.2, sway * 0.8, "XYZ");
            tmpMicroQuat.setFromEuler(tmpEuler);
            tmpQuat.copy(baseQ).multiply(tmpMicroQuat);
            setBoneQuatSmooth(boneId, tmpQuat, 6.5, dt);
          } else {
            setBoneQuatSmooth(boneId, baseQ, 6.0, dt);
          }
        }
      } else {
        const pose = evaluateActionPose(activeAction, activeAction === "idle" ? nowSec : actionT, liveState.amp, liveState.intensity);
        // Gentle torso breathing motion impulse keeps spring-bone hair, skirt & bust visibly alive.
        const impulse = Math.sin(nowSec * 1.85) * 0.018 * Math.min(1.5, jiggleAmt);
        for (const boneId of FIXED_BONE_IDS) {
          if (!pose[boneId]) continue;
          const rot = pose[boneId];
          if (boneId === "chest" || boneId === "upperChest") {
            rot.x += impulse;
          } else if (boneId === "hips") {
            rot.z += Math.sin(nowSec * 0.92) * 0.010 * Math.min(1.5, jiggleAmt);
          }
          const spd = boneId.includes("Arm") || boneId.includes("Hand") ? 5.8 : 4.8;
          setBoneSmooth(boneId, rot, spd, dt);
        }
      }
    }

    if (liveState.emotion === "shy" && !manualPoseDeg) {
      lookTarget.position.set(0.45, 1.18, 1.45);
    } else if (currentAction === "think" && !manualPoseDeg) {
      lookTarget.position.set(0.32, 1.66, 1.45);
    } else {
      lookTarget.position.set(mouseNdcX * 0.52, homeTarget.y + 0.14 + mouseNdcY * 0.28, 1.85);
    }

    updateExpressions(nowSec, dt);

    // Substep spring-bone simulation (<=16.7ms per step) so jiggle physics stays smooth & bouncy.
    const subSteps = Math.max(1, Math.min(3, Math.ceil(dt / 0.0167)));
    const subDt = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      vrm.update(subDt);
    }
  }

  if (controls.enabled) controls.update();
  renderer.render(scene, camera);
}

initQtChannel();
fetchTalkingPose();
loadModel();
requestAnimationFrame(animate);
