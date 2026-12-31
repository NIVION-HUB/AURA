import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { BridgeClient, isTauriEnv } from "./core/bridge_client.js";
import { AdapterRegistry } from "./adapters/adapter_registry.js";
import {
  BASE_REST_DEG,
  BONE_GROUPS,
  FIXED_BONE_IDS,
  FIXED_BONE_LIMITS,
  HAND_PRESETS,
  POSE_LIBRARY_DEG,
  POSE_PRESET_GROUPS,
  SITUATION_CATALOG,
  clampDeg,
  evaluateActionPoseDeg,
  getActionHandConfig,
} from "./core/actions.js";
import {
  BLEND_MODES,
  THEME_PRESETS,
  applyThemeToDom,
  createThemeConfig,
  mergeThemeConfig,
} from "./core/themes.js";

const LIP_VISEMES = [
  ["aa", "A (aa)"],
  ["ih", "I (ih)"],
  ["ou", "U (ou)"],
  ["ee", "E (ee)"],
  ["oh", "O (oh)"],
];

const EXPR_GROUPS = [
  ["EXPRESSIONS", [
    ["neutral", "Neutral"], ["happy", "Happy (Joy)"], ["relaxed", "Relaxed (Fun)"],
    ["sad", "Sad (Sorrow)"], ["angry", "Angry"], ["Surprised", "Surprised"], ["Extra", "Extra"],
  ]],
  ["BLINK", [["blink", "Blink"], ["blinkLeft", "Blink L"], ["blinkRight", "Blink R"]]],
  ["LIP SYNC", LIP_VISEMES],
];

const EMOTION_MODES = [
  ["neutral", "Neutral", 0.12, 0.26, 0.48],
  ["joy", "Joy", 0.85, 0.72, 0.85],
  ["fun", "Fun", 0.65, 0.56, 0.78],
  ["shy", "Shy", 0.45, 0.42, 0.90],
  ["surprised", "Surprised", 0.25, 0.88, 0.55],
  ["sorrow", "Sorrow", -0.68, 0.22, 0.40],
  ["angry", "Angry", -0.72, 0.80, 0.15],
];

const DEMO_LINES = [
  ["Wave & Greet", "Hey there! Nice to see you today."],
  ["Explain & Present", "Let me show you how every step works cleanly from start to finish!"],
  ["Think", "Hmm, let me think carefully about the cleanest solution."],
  ["Celebrate", "Awesome! Everything worked cleanly on the first try!"],
  ["Shy & Warm", "Aww, you are sweet! Thank you so much for noticing."],
  ["Surprise", "Whoa, really? That was unexpected!"],
  ["Focused Work", "Analyzing system performance and executing the task now."],
  ["Apologize", "Thank you for waiting, and sorry for the delay."],
  ["A-I-U-E-O Sweep", "Ah, ee, oo, eh, oh! Hi, how are you doing?"],
];

const bridge = new BridgeClient();
const registry = new AdapterRegistry();

// Three.js WebGL Stage
const canvas = document.getElementById("stage");
const wrapEl = document.getElementById("canvas-wrap");
const boneOverlayEl = document.getElementById("bone-overlay");
const loadingEl = document.getElementById("loading");
const loadingTxt = document.getElementById("loading-txt");
const subtitleEl = document.getElementById("subtitle");
const statusDot = document.getElementById("status-dot");
const statusLbl = document.getElementById("status-lbl");

let targetFps = 60;
let idleFps = 30;
let maxDpr = 1.15;
let cameraMode = "free_orbit";
let lastInteractMs = performance.now();

const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: (window.devicePixelRatio || 1) < 1.5,
  powerPreference: "low-power",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const gl = renderer.getContext();
const dbg = gl.getExtension("WEBGL_debug_renderer_info");
const gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "WebGL";
const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuName);
if (isSoftware) {
  maxDpr = 1.0;
  targetFps = 24;
  idleFps = 15;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 20);
camera.position.set(0, 1.36, 1.95);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 0.65;
controls.maxDistance = 4.5;
controls.target.set(0, 1.31, 0);
controls.enabled = true;
controls.addEventListener("change", () => { lastInteractMs = performance.now(); });

const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
keyLight.position.set(0.55, 1.9, 2.2);
scene.add(keyLight);
const ambLight = new THREE.AmbientLight(0xdfe9ff, 0.72);
scene.add(ambLight);
const rimLight = new THREE.DirectionalLight(0x8be9fd, 0.40);
rimLight.position.set(-1.1, 1.6, -1.6);
scene.add(rimLight);
const sceneLights = { keyLight, ambLight, rimLight };

let homeTarget = controls.target.clone();
let homeCamPos = camera.position.clone();
let talkingPoseRaw = null;
let talkingClipRaw = null;
let currentAdapter = null;
let currentModelName = "akira.vrm";
let currentModelUrl = "";
let maxTexSize = 1024;
let rigCalibration = { modelName: "akira.vrm", invertAxes: {}, restOffsets: {}, boneMap: {}, customMorphBindings: {} };

// Reusable frame state
let liveFrame = {
  v: 2,
  appState: "idle",
  speaking: false,
  lipSync: { amp: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, word: "", cueText: "" },
  expression: { emotion: "neutral", intensity: 0.45, blink: 0, gaze: [0, 0], arkit52: {} },
  affect: { valence: 0.12, arousal: 0.28, warmth: 0.45 },
  pose: { anchorMode: "talking_vrma", action: "idle", deltaBonesDeg: {} },
  tuning: { expressionStrength: 0.55, lipSyncStrength: 0.62, jiggleStrength: 1.25, motionStrength: 0.88, naturalMode: true, micLevel: 0 },
};

let savedCustomPoses = {};
let situationMap = {};
let defaultModelRel = "";
let voiceStudioCfg = {
  language: "auto",
  en_voice: "af_bella",
  en_blend_voice: "af_sarah",
  en_blend_mix: 0.15,
  hi_voice: "piper-hi",
  edge_hi_voice: "hi-IN-SwaraNeural",
  voice_emotion: "auto",
  emotion_strength: 0.85,
  pitch_semitones: 0.0,
  pause_scale: 1.0,
  unload_ttl_sec: 45,
};
let activeBoneGroup = "All";
let rawMouseX = 0;
let rawMouseY = 0;
let camGlide = null;

const renderCtx = {
  manualPoseDeg: null,
  manualLayerMode: "lock",
  manualExpressions: null,
  manualExprLayerMode: "additive",
  manualHands: {
    active: false,
    left: { ...HAND_PRESETS.relaxed },
    right: { ...HAND_PRESETS.relaxed },
  },
  situationMap,
  customPoses: savedCustomPoses,
  blendDurationSec: 0.42,
  useTalkVrma: true,
  previewAction: null,
  previewPoseId: "",
  rigCalibration,
  wrapEl,
  mouseNdcX: 0,
  mouseNdcY: 0,
};

const manualPoseDeg = {};
for (const bid of FIXED_BONE_IDS) manualPoseDeg[bid] = [...BASE_REST_DEG[bid]];
let selectedBoneId = "rightUpperArm";
const manualExprVals = {};
let keyframes = [];
let kfPlaying = false;
let kfPlayStart = 0;
let listening = false;
let compact = false;

function resize() {
  const r = wrapEl.getBoundingClientRect();
  const w = Math.max(1, Math.floor(r.width));
  const h = Math.max(1, Math.floor(r.height));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
window.addEventListener("resize", resize);
new ResizeObserver(resize).observe(wrapEl);
resize();

window.addEventListener("pointermove", (ev) => {
  lastInteractMs = performance.now();
  const r = wrapEl.getBoundingClientRect();
  rawMouseX = ((ev.clientX - r.left) / Math.max(1, r.width)) * 2 - 1;
  rawMouseY = -(((ev.clientY - r.top) / Math.max(1, r.height)) * 2 - 1);
});

function setStatus(text, kind = "ready") {
  statusLbl.textContent = text;
  statusDot.className = "dot " + kind;
}

function applyCameraMode(mode) {
  cameraMode = mode === "2d_locked" ? "2d_locked" : "free_orbit";
  controls.enabled = cameraMode === "free_orbit";
  const btn = document.getElementById("btn-cam");
  btn.textContent = cameraMode === "free_orbit" ? "Free Orbit" : "2D Locked";
  btn.classList.toggle("active", cameraMode === "free_orbit");
  if (cameraMode === "2d_locked") {
    camera.position.copy(homeCamPos);
    controls.target.copy(homeTarget);
    controls.update();
  }
}

async function loadAvatarUrl(url, fileName = "") {
  currentModelUrl = url;
  currentModelName = fileName || url.split("/").pop() || "akira.vrm";
  loadingTxt.textContent = `Loading ${currentModelName}...`;
  loadingEl.hidden = false;
  try {
    if (isTauriEnv()) {
      const cal = await bridge.invoke("load_rig_calibration", { modelName: currentModelName }).catch(() => null);
      if (cal) rigCalibration = cal;
    }
    renderCtx.rigCalibration = rigCalibration;

    const adapter = await registry.loadAvatar(url, scene, {
      fileName: currentModelName,
      jiggleStrength: liveFrame.tuning.jiggleStrength,
      talkingPoseRaw,
      talkingClip: talkingClipRaw,
      rigCalibration,
      maxTexSize,
      wrapEl,
    });
    currentAdapter = adapter;

    const anchors = adapter.getFramingAnchors();
    homeTarget.set(anchors.target.x, anchors.target.y, anchors.target.z);
    homeCamPos.set(anchors.camPos.x, anchors.camPos.y, anchors.camPos.z);
    camera.position.copy(homeCamPos);
    controls.target.copy(homeTarget);
    controls.update();

    adapter.applyFrame(liveFrame, performance.now() * 0.001, 0.016, renderCtx);
    renderer.render(scene, camera);

    const caps = adapter.getCapabilities();
    document.getElementById("cap-card").textContent = JSON.stringify({
      format: caps.format,
      spec: caps.spec_version,
      bones: caps.bones.length,
      expressions: caps.expressions.length,
      spring_joints: caps.spring_joints,
      talking_bones: caps.talking_bones,
      tex_resized: caps.textures_resized || 0,
      gpu: gpuName,
    }, null, 2);

    document.getElementById("perf-stats").textContent =
      `Format: ${caps.format} • Tris: ${renderer.info.render.triangles} • Tex compressed: ${caps.textures_resized || 0} • Max: ${maxTexSize}px`;

    populateRigRemapper(caps);
    populateCustomBinder(caps);
    syncRigControls();

    loadingEl.hidden = true;
    setStatus("Ready", "ready");
    await bridge.notifyReady({
      ...caps,
      gpu: gpuName,
      software: isSoftware,
      camera_mode: cameraMode,
      framing: anchors.framing,
      canvas_size: [canvas.width, canvas.height],
      render_triangles: renderer.info.render.triangles,
      render_calls: renderer.info.render.calls,
    });
  } catch (err) {
    loadingTxt.textContent = "Avatar load error: " + (err?.message || err);
    setStatus("Load error", "error");
    await bridge.notifyError(err?.message || err);
  }
}

function updateLiveFrame(f) {
  if (!f || typeof f !== "object") return;
  if (f.v >= 2 && f.lipSync) {
    liveFrame = f;
  } else {
    liveFrame.appState = f.appState || (f.speaking ? "speaking" : "idle");
    liveFrame.speaking = Boolean(f.speaking);
    liveFrame.lipSync = {
      amp: Number(f.amp || 0),
      aa: Number(f.a || 0), ih: Number(f.i || 0), ou: Number(f.u || 0), ee: Number(f.e || 0), oh: Number(f.o || 0),
      word: f.word || "", cueText: f.cueText || "",
    };
    liveFrame.expression = { ...liveFrame.expression, emotion: f.emotion || "neutral", intensity: Number(f.intensity ?? 0.45) };
    liveFrame.pose = { ...liveFrame.pose, action: f.action || "idle" };
    if (typeof f.micLevel === "number") liveFrame.tuning.micLevel = f.micLevel;
  }

  document.body.dataset.state = liveFrame.appState;
  document.body.dataset.emotion = liveFrame.expression?.emotion || "neutral";
  const ls = liveFrame.lipSync || {};
  const pulse = liveFrame.speaking ? (ls.amp || 0) : (liveFrame.tuning?.micLevel || 0);
  document.documentElement.style.setProperty("--pulse", String(Math.min(1, Math.max(0, pulse)).toFixed(3)));

  if (liveFrame.speaking && ls.cueText) {
    subtitleEl.textContent = ls.cueText;
    subtitleEl.hidden = false;
  } else {
    subtitleEl.hidden = true;
  }

  const micBtn = document.getElementById("mic-btn");
  micBtn.className = liveFrame.speaking ? "speaking" : (listening ? "listening" : (liveFrame.appState === "thinking" ? "thinking" : ""));
  const curAct = liveFrame.pose?.action || "talking";
  if (liveFrame.speaking) {
    setStatus(`Speaking · ${liveFrame.expression?.emotion || "neutral"} · ${curAct}`, "speaking");
  } else if (listening) {
    setStatus("Listening...", "listening");
  } else if (liveFrame.appState === "thinking") {
    setStatus("Thinking...", "thinking");
  } else if (liveFrame.appState === "focused" || liveFrame.appState === "working") {
    setStatus("Focused · Task Running", "thinking");
  } else if (currentAdapter) {
    setStatus("Ready", "ready");
  }

  for (const [k] of LIP_VISEMES) {
    const val = (renderCtx.manualExpressions && renderCtx.manualExprLayerMode !== "additive")
      ? Number(manualExprVals[k] || 0)
      : Number(ls[k] || 0);
    const bar = document.getElementById("bar-" + k);
    const lbl = document.getElementById("lval-" + k);
    if (bar) bar.style.width = `${Math.min(100, Math.round(val * 100))}%`;
    if (lbl) lbl.textContent = val.toFixed(2);
    const vbar = document.getElementById("vbar-" + k);
    const vlbl = document.getElementById("vlval-" + k);
    if (vbar) vbar.style.width = `${Math.min(100, Math.round(val * 100))}%`;
    if (vlbl) vlbl.textContent = val.toFixed(2);
  }
  const wordLbl = document.getElementById("audio-lip-word");
  if (wordLbl) {
    wordLbl.textContent = ls.word ? `Word: ${ls.word} (${ls.phoneme || "—"})` : "Word: —";
  }
}

// ---------- Drawers & Top Controls ----------
function openDrawer(id) {
  for (const el of document.querySelectorAll("#side-pane .drawer")) {
    el.classList.toggle("active", el.id === id);
  }
  const side = document.getElementById("side-pane");
  if (compact) {
    compact = false;
    document.getElementById("btn-compact").classList.remove("active");
  }
  side.classList.remove("hidden");
  document.getElementById("btn-studio").classList.toggle("active", id === "drawer-studio");
  document.getElementById("btn-theme").classList.toggle("active", id === "drawer-theme");
  document.getElementById("btn-audio").classList.toggle("active", id === "drawer-audio");
  document.getElementById("btn-models").classList.toggle("active", id === "drawer-models");
  syncBoneOverlayVisibility();
}

for (const b of document.querySelectorAll("[data-close-drawer]")) {
  b.addEventListener("click", () => openDrawer("drawer-chat"));
}
document.getElementById("btn-studio").addEventListener("click", () => {
  const cur = document.getElementById("drawer-studio").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-studio");
});
document.getElementById("btn-theme").addEventListener("click", () => {
  const cur = document.getElementById("drawer-theme").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-theme");
});
document.getElementById("btn-audio").addEventListener("click", async () => {
  const cur = document.getElementById("drawer-audio").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-audio");
  if (!cur) {
    await refreshAudioPanel(false);
    await refreshTtsStatus();
  }
});
document.getElementById("btn-models").addEventListener("click", async () => {
  const cur = document.getElementById("drawer-models").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-models");
  if (!cur) await refreshModelsPanel();
});
document.getElementById("btn-cam").addEventListener("click", () => {
  applyCameraMode(cameraMode === "free_orbit" ? "2d_locked" : "free_orbit");
});
document.getElementById("btn-compact").addEventListener("click", () => {
  compact = !compact;
  document.getElementById("btn-compact").classList.toggle("active", compact);
  document.getElementById("side-pane").classList.toggle("hidden", compact);
});

// Chat UI
const chatFeed = document.getElementById("chat-feed");
const chatInput = document.getElementById("chat-input");

function appendWelcome() {
  chatFeed.innerHTML = "";
  const box = document.createElement("div");
  box.className = "bubble ai";
  box.innerHTML = `
    <div style="font-weight:600;margin-bottom:4px;">Hi! I'm AKIRA.</div>
    <div style="color:#9fb0c7;font-size:12px;">Speak with the mic button or type below. Lip sync, talking pose &amp; X/Y/Z emotion stay reactive word-for-word.</div>
    <div class="chips">
      <button class="chip" data-p="Say hello warmly!">Say hi</button>
      <button class="chip" data-p="Brainstorm one cool weekend robotics project.">Think</button>
      <button class="chip" data-p="React like I just surprised you with great news!">Surprise me</button>
    </div>`;
  for (const ch of box.querySelectorAll(".chip")) {
    ch.addEventListener("click", () => submitTextPrompt(ch.dataset.p));
  }
  chatFeed.appendChild(box);
}

function appendBubble(role, text, emotion = "", segments = null) {
  const div = document.createElement("div");
  div.className = "bubble " + (role === "user" ? "user" : "ai");
  if (role !== "user" && emotion) {
    const top = document.createElement("div");
    top.className = "bubble-top";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = `${emotion} · talking`;
    const rep = document.createElement("button");
    rep.className = "ghost";
    rep.style.fontSize = "10.5px";
    rep.textContent = "Replay";
    rep.addEventListener("click", () => bridge.invoke("speak_reply", { text, segments: segments || [] }));
    top.appendChild(tag);
    top.appendChild(rep);
    div.appendChild(top);
  }
  const msg = document.createElement("div");
  msg.textContent = text;
  div.appendChild(msg);
  chatFeed.appendChild(div);
  chatFeed.scrollTop = chatFeed.scrollHeight;
}

async function submitTextPrompt(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  appendBubble("user", clean);
  setStatus("Thinking...", "thinking");
  await bridge.invoke("send_chat_message", { text: clean });
}

document.getElementById("send-btn").addEventListener("click", () => {
  const v = chatInput.value;
  chatInput.value = "";
  submitTextPrompt(v);
});
chatInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    const v = chatInput.value;
    chatInput.value = "";
    submitTextPrompt(v);
  }
});
document.getElementById("btn-clear").addEventListener("click", async () => {
  appendWelcome();
  await bridge.invoke("clear_chat", {});
});

// Demo menu + Mic + Stop
const demoMenu = document.getElementById("demo-menu");
for (const [label, line] of DEMO_LINES) {
  const b = document.createElement("button");
  b.textContent = label;
  b.addEventListener("click", () => {
    demoMenu.hidden = true;
    appendBubble("ai", line, "fun");
    bridge.invoke("speak_preview", { text: line });
  });
  demoMenu.appendChild(b);
}
document.getElementById("btn-demo").addEventListener("click", (ev) => {
  ev.stopPropagation();
  demoMenu.hidden = !demoMenu.hidden;
});
document.addEventListener("click", () => { demoMenu.hidden = true; });
document.getElementById("mic-btn").addEventListener("click", () => bridge.invoke("toggle_mic", {}));
document.getElementById("btn-stop").addEventListener("click", () => bridge.invoke("stop_all", {}));

window.addEventListener("keydown", (ev) => {
  if (ev.code === "Space" && document.activeElement !== chatInput) {
    ev.preventDefault();
    bridge.invoke("toggle_mic", {});
  } else if (ev.code === "Escape") {
    bridge.invoke("stop_all", {});
  }
});

// Studio Tab Switcher
for (const tb of document.querySelectorAll("[data-studio-tab]")) {
  tb.addEventListener("click", () => {
    for (const o of document.querySelectorAll("[data-studio-tab]")) o.classList.remove("active");
    tb.classList.add("active");
    const tgt = tb.dataset.studioTab;
    document.getElementById("studio-bones").style.display = tgt === "bones" ? "flex" : "none";
    document.getElementById("studio-situations").style.display = tgt === "situations" ? "flex" : "none";
    document.getElementById("studio-expr").style.display = tgt === "expr" ? "flex" : "none";
    document.getElementById("studio-rig").style.display = tgt === "rig" ? "flex" : "none";
    syncBoneOverlayVisibility();
  });
}

// Voice Studio Tab Switcher
for (const tb of document.querySelectorAll("[data-audio-tab]")) {
  tb.addEventListener("click", () => {
    for (const o of document.querySelectorAll("[data-audio-tab]")) o.classList.remove("active");
    tb.classList.add("active");
    const tgt = tb.dataset.audioTab;
    document.getElementById("audio-voice").style.display = tgt === "voice" ? "flex" : "none";
    document.getElementById("audio-sync").style.display = tgt === "sync" ? "flex" : "none";
    document.getElementById("audio-devices").style.display = tgt === "devices" ? "flex" : "none";
  });
}

// Camera Focus Presets (Upper / Full / Face / L Hand / R Hand)
for (const cb of document.querySelectorAll("[data-cam-preset]")) {
  cb.addEventListener("click", () => {
    if (!currentAdapter?.getCameraPreset) return;
    const targetPose = currentAdapter.getCameraPreset(cb.dataset.camPreset);
    if (!targetPose) return;
    camGlide = {
      startPos: camera.position.clone(),
      startTgt: controls.target.clone(),
      endPos: new THREE.Vector3(targetPose.camPos.x, targetPose.camPos.y, targetPose.camPos.z),
      endTgt: new THREE.Vector3(targetPose.target.x, targetPose.target.y, targetPose.target.z),
      t: 0,
    };
    lastInteractMs = performance.now();
  });
}

// 3D Viewport Interactive Bone Overlay Handles (#group-view color-coded pins + X/Y/Z drag)
function syncBoneOverlayVisibility() {
  const show = document.getElementById("chk-show-handles").checked
    && document.getElementById("drawer-studio").classList.contains("active")
    && document.getElementById("studio-bones").style.display !== "none";
  boneOverlayEl.hidden = !show;
  if (!show) boneOverlayEl.innerHTML = "";
}
document.getElementById("chk-show-handles").addEventListener("change", syncBoneOverlayVisibility);

function boneGroupClass(bid) {
  if (bid.startsWith("leftUpperLeg") || bid.startsWith("leftLowerLeg") || bid.startsWith("leftFoot") || bid.startsWith("leftToes") ||
      bid.startsWith("rightUpperLeg") || bid.startsWith("rightLowerLeg") || bid.startsWith("rightFoot") || bid.startsWith("rightToes")) return "grp-legs";
  if (bid.startsWith("left")) return "grp-left";
  if (bid.startsWith("right")) return "grp-right";
  return "grp-body";
}

function boneInGroupFilter(bid) {
  if (activeBoneGroup === "All") return true;
  if (activeBoneGroup === "Body") return ["hips", "spine", "chest", "upperChest", "neck", "head"].includes(bid);
  if (activeBoneGroup === "Left arm") return bid.startsWith("left") && !bid.includes("Leg") && !bid.includes("Foot") && !bid.includes("Toes");
  if (activeBoneGroup === "Right arm") return bid.startsWith("right") && !bid.includes("Leg") && !bid.includes("Foot") && !bid.includes("Toes");
  if (activeBoneGroup === "Legs") return bid.includes("Leg") || bid.includes("Foot") || bid.includes("Toes");
  return true;
}

let _dragBoneState = null;
window.addEventListener("pointermove", (ev) => {
  if (!_dragBoneState) return;
  const dx = ev.clientX - _dragBoneState.startX;
  const dy = ev.clientY - _dragBoneState.startY;
  document.getElementById("chk-manual-pose").checked = true;
  renderCtx.manualLayerMode = document.getElementById("sel-pose-layer").value;
  renderCtx.manualPoseDeg = manualPoseDeg;
  const bid = _dragBoneState.id;
  if (ev.shiftKey) {
    manualPoseDeg[bid][2] = clampDeg(bid, 2, _dragBoneState.baseZ + dx * 0.50);
  } else {
    manualPoseDeg[bid][1] = clampDeg(bid, 1, _dragBoneState.baseY + dx * 0.45);
    manualPoseDeg[bid][0] = clampDeg(bid, 0, _dragBoneState.baseX + dy * 0.45);
  }
  syncBoneSliders();
});
window.addEventListener("pointerup", () => { _dragBoneState = null; });

const _projVec = new THREE.Vector3();
function updateBoneOverlay() {
  if (boneOverlayEl.hidden || !currentAdapter) return;
  const allPts = currentAdapter.getBoneWorldPositions?.() || [];
  const pts = allPts.filter((p) => boneInGroupFilter(p.id));
  if (!pts.length) { boneOverlayEl.innerHTML = ""; return; }
  const w = wrapEl.clientWidth;
  const h = wrapEl.clientHeight;

  const sig = pts.map((p) => p.id).join(",");
  if (boneOverlayEl.dataset.sig !== sig) {
    boneOverlayEl.dataset.sig = sig;
    boneOverlayEl.innerHTML = "";
    for (const pt of pts) {
      const pin = document.createElement("div");
      pin.className = `bone-pin ${boneGroupClass(pt.id)}`;
      pin.dataset.bid = pt.id;
      const tag = document.createElement("span");
      tag.className = "bone-tag";
      tag.textContent = pt.id;
      pin.appendChild(tag);
      pin.addEventListener("pointerdown", (ev) => {
        ev.stopPropagation();
        selectedBoneId = pt.id;
        for (const el of document.querySelectorAll("#bone-select .bone-opt")) {
          el.classList.toggle("selected", el.dataset.bid === selectedBoneId);
        }
        syncBoneSliders();
        syncRigControls();
        _dragBoneState = {
          id: pt.id,
          startX: ev.clientX,
          startY: ev.clientY,
          baseX: manualPoseDeg[pt.id][0],
          baseY: manualPoseDeg[pt.id][1],
          baseZ: manualPoseDeg[pt.id][2],
        };
      });
      boneOverlayEl.appendChild(pin);
    }
  }

  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const pin = boneOverlayEl.children[i];
    if (!pin) continue;
    _projVec.set(pt.pos[0], pt.pos[1], pt.pos[2]).project(camera);
    const sx = (_projVec.x * 0.5 + 0.5) * w;
    const sy = (-_projVec.y * 0.5 + 0.5) * h;
    pin.style.left = `${sx.toFixed(1)}px`;
    pin.style.top = `${sy.toFixed(1)}px`;
    pin.classList.toggle("selected", pt.id === selectedBoneId);
  }
}

function buildBoneGroupTabs() {
  const host = document.getElementById("bone-group-tabs");
  host.innerHTML = "";
  for (const grpName of ["All", "Body", "Left arm", "Right arm", "Legs"]) {
    const b = document.createElement("button");
    b.className = "chip" + (grpName === activeBoneGroup ? " active" : "");
    b.textContent = grpName;
    b.addEventListener("click", () => {
      activeBoneGroup = grpName;
      buildBoneGroupTabs();
      buildBoneList();
    });
    host.appendChild(b);
  }
}

function buildBoneList() {
  const host = document.getElementById("bone-select");
  host.innerHTML = "";
  for (const [grp, items] of BONE_GROUPS) {
    if (activeBoneGroup === "Body" && grp !== "Body") continue;
    if (activeBoneGroup === "Left arm" && grp !== "Left arm") continue;
    if (activeBoneGroup === "Right arm" && grp !== "Right arm") continue;
    if (activeBoneGroup === "Legs" && !grp.includes("leg")) continue;
    const gEl = document.createElement("div");
    gEl.className = "bone-grp";
    gEl.textContent = grp;
    host.appendChild(gEl);
    for (const item of items) {
      const btn = document.createElement("button");
      btn.className = "bone-opt" + (item.id === selectedBoneId ? " selected" : "");
      btn.dataset.bid = item.id;
      btn.textContent = item.label;
      btn.addEventListener("click", () => {
        selectedBoneId = item.id;
        for (const el of host.querySelectorAll(".bone-opt")) el.classList.toggle("selected", el.dataset.bid === selectedBoneId);
        syncBoneSliders();
        syncRigControls();
      });
      host.appendChild(btn);
    }
  }
}

function syncBoneSliders() {
  const badge = document.getElementById("sel-bone-badge");
  if (badge) badge.textContent = selectedBoneId;
  const lim = FIXED_BONE_LIMITS[selectedBoneId] || [[-90, 90], [-90, 90], [-90, 90]];
  const vals = manualPoseDeg[selectedBoneId] || [0, 0, 0];
  [["sl-bx", "val-bx", 0], ["sl-by", "val-by", 1], ["sl-bz", "val-bz", 2]].forEach(([sId, vId, idx]) => {
    const sl = document.getElementById(sId);
    sl.min = lim[idx][0];
    sl.max = lim[idx][1];
    sl.value = vals[idx];
    document.getElementById(vId).textContent = `${vals[idx] >= 0 ? "+" : ""}${Number(vals[idx]).toFixed(1)}°`;
  });
}

[["sl-bx", "val-bx", 0], ["sl-by", "val-by", 1], ["sl-bz", "val-bz", 2]].forEach(([sId, vId, idx]) => {
  document.getElementById(sId).addEventListener("input", (ev) => {
    lastInteractMs = performance.now();
    const v = clampDeg(selectedBoneId, idx, Number(ev.target.value));
    manualPoseDeg[selectedBoneId][idx] = v;
    document.getElementById(vId).textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)}°`;
    if (!document.getElementById("chk-manual-pose").checked) {
      document.getElementById("chk-manual-pose").checked = true;
      renderCtx.manualPoseDeg = manualPoseDeg;
    }
  });
});

document.getElementById("sel-pose-layer").addEventListener("change", (ev) => {
  renderCtx.manualLayerMode = ev.target.value;
});
document.getElementById("chk-manual-pose").addEventListener("change", (ev) => {
  renderCtx.manualLayerMode = document.getElementById("sel-pose-layer").value;
  renderCtx.manualPoseDeg = ev.target.checked ? manualPoseDeg : null;
  document.getElementById("pose-status").textContent = ev.target.checked
    ? `Pose edits active (${renderCtx.manualLayerMode})`
    : "22 fixed humanoid bones • Anatomical clamps ON";
});
document.getElementById("btn-reset-bone").addEventListener("click", () => {
  manualPoseDeg[selectedBoneId] = [...BASE_REST_DEG[selectedBoneId]];
  syncBoneSliders();
});
document.getElementById("btn-reset-pose").addEventListener("click", () => {
  for (const bid of FIXED_BONE_IDS) manualPoseDeg[bid] = [...BASE_REST_DEG[bid]];
  syncBoneSliders();
});
document.getElementById("btn-mirror-pose").addEventListener("click", () => {
  const pairs = [
    ["leftShoulder", "rightShoulder"],
    ["leftUpperArm", "rightUpperArm"],
    ["leftLowerArm", "rightLowerArm"],
    ["leftHand", "rightHand"],
    ["leftUpperLeg", "rightUpperLeg"],
    ["leftLowerLeg", "rightLowerLeg"],
    ["leftFoot", "rightFoot"],
    ["leftToes", "rightToes"],
  ];
  for (const [l, r] of pairs) {
    const src = selectedBoneId.startsWith("right") ? manualPoseDeg[r] : manualPoseDeg[l];
    const dstId = selectedBoneId.startsWith("right") ? l : r;
    manualPoseDeg[dstId] = [src[0], -src[1], -src[2]];
  }
  document.getElementById("chk-manual-pose").checked = true;
  renderCtx.manualPoseDeg = manualPoseDeg;
  syncBoneSliders();
});

// Keyframe Sequencer
function renderKeyframeList() {
  const el = document.getElementById("kf-list");
  if (!keyframes.length) { el.textContent = "No keyframes captured yet."; return; }
  el.textContent = `${keyframes.length} keyframes (${((keyframes.length - 1) * 0.65).toFixed(1)}s loop)`;
}
document.getElementById("btn-kf-add").addEventListener("click", () => {
  const snap = {};
  for (const bid of FIXED_BONE_IDS) snap[bid] = [...manualPoseDeg[bid]];
  keyframes.push(snap);
  renderKeyframeList();
});
document.getElementById("btn-kf-clear").addEventListener("click", () => {
  keyframes = [];
  kfPlaying = false;
  document.getElementById("btn-kf-play").classList.remove("active");
  renderKeyframeList();
});
document.getElementById("btn-kf-play").addEventListener("click", () => {
  if (keyframes.length < 2) return;
  kfPlaying = !kfPlaying;
  kfPlayStart = performance.now();
  document.getElementById("btn-kf-play").classList.toggle("active", kfPlaying);
  if (kfPlaying) {
    document.getElementById("chk-manual-pose").checked = true;
    renderCtx.manualPoseDeg = manualPoseDeg;
  }
});

document.getElementById("btn-import-pose").addEventListener("click", async () => {
  const res = await bridge.invoke("import_pose_dialog", {});
  if (res?.kind === "pose_deg" && res.pose) {
    Object.assign(manualPoseDeg, res.pose);
    document.getElementById("chk-manual-pose").checked = true;
    renderCtx.manualPoseDeg = manualPoseDeg;
    syncBoneSliders();
    document.getElementById("pose-status").textContent = "Loaded pose: " + res.name;
  } else if (res?.kind === "vrma" && res.pose) {
    talkingPoseRaw = res.pose;
    talkingClipRaw = res.clip || null;
    currentAdapter?.setTalkingPoseObj?.(res.pose, res.clip || null);
    document.getElementById("pose-status").textContent = "Loaded talking VRMA: " + res.name;
  }
});
document.getElementById("btn-export-pose").addEventListener("click", async () => {
  const res = await bridge.invoke("export_pose_dialog", { poseDeg: manualPoseDeg });
  if (res?.saved) document.getElementById("pose-status").textContent = "Exported JSON: " + res.saved;
});
document.getElementById("btn-export-vrma").addEventListener("click", async () => {
  const frames = keyframes.length >= 2 ? keyframes : [manualPoseDeg];
  const res = await bridge.invoke("export_vrma_dialog", { frames, frameStepSec: 0.65 });
  if (res?.saved) document.getElementById("pose-status").textContent = "Exported .vrma: " + res.saved;
});
document.getElementById("btn-snap-png").addEventListener("click", async () => {
  renderer.render(scene, camera);
  const url = canvas.toDataURL("image/png");
  const res = await bridge.invoke("save_png_dialog", { dataUrlB64: url, defaultName: "aura_pose_it.png" });
  if (res?.saved) document.getElementById("pose-status").textContent = "Saved PNG: " + res.saved;
});
document.getElementById("btn-release-pose").addEventListener("click", () => {
  document.getElementById("chk-manual-pose").checked = false;
  renderCtx.manualPoseDeg = null;
  renderCtx.previewAction = null;
  renderCtx.previewPoseId = "";
  renderCtx.manualHands.active = false;
  document.getElementById("chk-manual-hands").checked = false;
  document.getElementById("pose-status").textContent = "Returned to Live AI Situation control.";
  buildPosePresets();
});
document.getElementById("btn-save-custom-pose").addEventListener("click", () => {
  const raw = document.getElementById("inp-save-pose-name").value.trim();
  const nm = raw.replace(/[^a-zA-Z0-9_\- ]+/g, "").trim();
  if (!nm) return;
  const copy = {};
  for (const bid of FIXED_BONE_IDS) copy[bid] = [...manualPoseDeg[bid]];
  savedCustomPoses[nm] = copy;
  renderCtx.customPoses = savedCustomPoses;
  document.getElementById("inp-save-pose-name").value = "";
  document.getElementById("pose-status").textContent = `Saved custom pose "${nm}" to My Poses & Situations`;
  buildPosePresets();
  buildSituationsPanel();
  pushStudioTuning();
});

function applyPosePreset(id) {
  let deg;
  if (id.startsWith("custom:") && savedCustomPoses[id.slice(7)]) {
    deg = savedCustomPoses[id.slice(7)];
  } else {
    deg = evaluateActionPoseDeg(id, 0, 0.85);
  }
  for (const bid of FIXED_BONE_IDS) {
    manualPoseDeg[bid] = [...(deg[bid] || BASE_REST_DEG[bid])];
  }
  document.getElementById("sel-pose-layer").value = "lock";
  renderCtx.manualLayerMode = "lock";
  document.getElementById("chk-manual-pose").checked = true;
  renderCtx.manualPoseDeg = manualPoseDeg;
  renderCtx.previewPoseId = id;
  const hCfg = getActionHandConfig(id, 0);
  renderCtx.manualHands.left = { ...(hCfg.left || HAND_PRESETS.relaxed) };
  renderCtx.manualHands.right = { ...(hCfg.right || HAND_PRESETS.relaxed) };
  renderCtx.manualHands.active = true;
  const chkHands = document.getElementById("chk-manual-hands");
  if (chkHands) chkHands.checked = true;
  const lCurlEl = document.getElementById("sl-lh-curl");
  const lSpEl = document.getElementById("sl-lh-sp");
  const rCurlEl = document.getElementById("sl-rh-curl");
  const rSpEl = document.getElementById("sl-rh-sp");
  if (lCurlEl) lCurlEl.value = Math.round((renderCtx.manualHands.left.curl ?? 0.34) * 100);
  if (lSpEl) lSpEl.value = Math.round((renderCtx.manualHands.left.spread ?? 0.08) * 100);
  if (rCurlEl) rCurlEl.value = Math.round((renderCtx.manualHands.right.curl ?? 0.34) * 100);
  if (rSpEl) rSpEl.value = Math.round((renderCtx.manualHands.right.spread ?? 0.08) * 100);
  syncBoneSliders();
  document.getElementById("pose-status").textContent = `Pose It: ${id} (Lock ready for fine edits)`;
  buildPosePresets();
}

function buildPosePresets() {
  const host = document.getElementById("pose-preset-host");
  if (!host) return;
  host.innerHTML = "";
  for (const [grpName, items] of POSE_PRESET_GROUPS) {
    const lbl = document.createElement("div");
    lbl.className = "sub-status";
    lbl.style.marginTop = "4px";
    lbl.textContent = grpName;
    host.appendChild(lbl);
    const grid = document.createElement("div");
    grid.className = "pose-grid";
    for (const item of items) {
      const b = document.createElement("button");
      b.className = "chip" + (renderCtx.previewPoseId === item.id ? " active" : "");
      b.textContent = item.label;
      b.addEventListener("click", () => applyPosePreset(item.id));
      grid.appendChild(b);
    }
    host.appendChild(grid);
  }
  const customNames = Object.keys(savedCustomPoses || {});
  if (customNames.length) {
    const lbl = document.createElement("div");
    lbl.className = "sub-status";
    lbl.style.marginTop = "4px";
    lbl.textContent = "My Poses";
    host.appendChild(lbl);
    const grid = document.createElement("div");
    grid.className = "pose-grid";
    for (const nm of customNames) {
      const cid = "custom:" + nm;
      const b = document.createElement("button");
      b.className = "chip" + (renderCtx.previewPoseId === cid ? " active" : "");
      b.textContent = nm;
      b.addEventListener("click", () => applyPosePreset(cid));
      grid.appendChild(b);
    }
    host.appendChild(grid);
  }
}

function buildHandControls() {
  for (const side of ["left", "right"]) {
    const host = document.getElementById(`hand-chips-${side}`);
    if (!host) continue;
    host.innerHTML = "";
    for (const [key, cfg] of Object.entries(HAND_PRESETS)) {
      const b = document.createElement("button");
      b.className = "chip";
      b.textContent = cfg.label;
      b.addEventListener("click", () => {
        renderCtx.manualHands[side] = { ...cfg };
        renderCtx.manualHands.active = true;
        document.getElementById("chk-manual-hands").checked = true;
        const pfx = side === "left" ? "lh" : "rh";
        document.getElementById(`sl-${pfx}-curl`).value = Math.round(cfg.curl * 100);
        document.getElementById(`sl-${pfx}-sp`).value = Math.round(cfg.spread * 100);
      });
      host.appendChild(b);
    }
  }
  document.getElementById("chk-manual-hands").addEventListener("change", (ev) => {
    renderCtx.manualHands.active = ev.target.checked;
  });
  for (const [side, pfx] of [["left", "lh"], ["right", "rh"]]) {
    const applySl = () => {
      renderCtx.manualHands.active = true;
      document.getElementById("chk-manual-hands").checked = true;
      const c = Number(document.getElementById(`sl-${pfx}-curl`).value) / 100;
      const sp = Number(document.getElementById(`sl-${pfx}-sp`).value) / 100;
      renderCtx.manualHands[side] = { curl: c, spread: sp };
    };
    document.getElementById(`sl-${pfx}-curl`).addEventListener("input", applySl);
    document.getElementById(`sl-${pfx}-sp`).addEventListener("input", applySl);
  }
}

function buildSituationsPanel() {
  const host = document.getElementById("situation-list");
  if (!host) return;
  host.innerHTML = `<div class="sec-lbl">SITUATION ANIMATIONS (LIVE AI &amp; AKIRA EVENTS)</div>`;
  const allAnims = [];
  for (const [grp, items] of POSE_PRESET_GROUPS) {
    for (const it of items) allAnims.push({ id: it.id, label: `${it.label} (${grp})` });
  }
  for (const nm of Object.keys(savedCustomPoses || {})) {
    allAnims.push({ id: "custom:" + nm, label: `Custom: ${nm}` });
  }

  for (const sit of SITUATION_CATALOG) {
    const row = document.createElement("div");
    row.className = "sit-row";
    const lbl = document.createElement("span");
    lbl.textContent = sit.label;
    lbl.title = sit.label;
    const sel = document.createElement("select");
    const curVal = situationMap[sit.key] || sit.defaultAnim;
    for (const optInfo of allAnims) {
      const o = document.createElement("option");
      o.value = optInfo.id;
      o.textContent = optInfo.label;
      if (optInfo.id === curVal) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      situationMap[sit.key] = sel.value;
      renderCtx.situationMap = { ...situationMap };
      pushStudioTuning();
    });
    const prevBtn = document.createElement("button");
    const activePrev = renderCtx.previewAction === sit.key;
    prevBtn.className = "btn sm" + (activePrev ? " active" : "");
    prevBtn.textContent = activePrev ? "Stop" : "Test";
    prevBtn.addEventListener("click", () => {
      document.getElementById("chk-manual-pose").checked = false;
      renderCtx.manualPoseDeg = null;
      renderCtx.previewAction = (renderCtx.previewAction === sit.key) ? null : sit.key;
      buildSituationsPanel();
    });
    row.appendChild(lbl);
    row.appendChild(sel);
    row.appendChild(prevBtn);
    host.appendChild(row);
  }
}

document.getElementById("sl-blend-dur").addEventListener("input", (ev) => {
  blendDurationSec = Number(ev.target.value) / 100;
  renderCtx.blendDurationSec = blendDurationSec;
  document.getElementById("val-blend-dur").textContent = `${blendDurationSec.toFixed(2)}s`;
});
document.getElementById("sl-blend-dur").addEventListener("change", pushStudioTuning);
document.getElementById("chk-use-vrma").addEventListener("change", (ev) => {
  renderCtx.useTalkVrma = ev.target.checked;
});
document.getElementById("btn-reset-situations").addEventListener("click", () => {
  situationMap = {};
  renderCtx.situationMap = {};
  renderCtx.previewAction = null;
  blendDurationSec = 0.42;
  renderCtx.blendDurationSec = 0.42;
  document.getElementById("sl-blend-dur").value = 42;
  document.getElementById("val-blend-dur").textContent = "0.42s";
  buildSituationsPanel();
  pushStudioTuning();
});

// Emotion Choreography Lab
let selectedEmoId = "neutral";
function buildEmotionChoreography() {
  const host = document.getElementById("emo-chips");
  host.innerHTML = "";
  for (const [id, label, v, a, w] of EMOTION_MODES) {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = label;
    btn.addEventListener("click", () => {
      selectedEmoId = id;
      document.getElementById("chk-emo-preview").checked = true;
      document.getElementById("sl-val").value = Math.round(v * 100);
      document.getElementById("sl-aro").value = Math.round(a * 100);
      document.getElementById("sl-warm").value = Math.round(w * 100);
      pushEmotionOverride();
    });
    host.appendChild(btn);
  }
}

function pushEmotionOverride() {
  const active = document.getElementById("chk-emo-preview").checked;
  const val = Number(document.getElementById("sl-val").value) / 100;
  const aro = Number(document.getElementById("sl-aro").value) / 100;
  const warm = Number(document.getElementById("sl-warm").value) / 100;
  const cute = Number(document.getElementById("sl-cute").value) / 100;
  document.getElementById("val-val").textContent = `${val >= 0 ? "+" : ""}${val.toFixed(2)}`;
  document.getElementById("val-aro").textContent = aro.toFixed(2);
  document.getElementById("val-warm").textContent = warm.toFixed(2);
  document.getElementById("val-cute").textContent = cute.toFixed(2);
  bridge.invoke("set_emotion_override", {
    overrideState: {
      active,
      emotion: selectedEmoId,
      intensity: Math.max(0.35, aro),
      valence: val,
      arousal: aro,
      warmth: warm,
      cuteBias: cute,
      styleId: 1,
      lock: active,
    },
  }).catch(() => {});
}
for (const id of ["chk-emo-preview", "sl-val", "sl-aro", "sl-warm", "sl-cute"]) {
  document.getElementById(id).addEventListener("input", pushEmotionOverride);
  document.getElementById(id).addEventListener("change", pushEmotionOverride);
}

// Build LIP SYNC bars & manual Expression sliders
function buildExpressionUI() {
  const lsHost = document.getElementById("lipsync-bars");
  lsHost.innerHTML = "";
  for (const [k, label] of LIP_VISEMES) {
    const r = document.createElement("div");
    r.className = "row";
    r.innerHTML = `<span class="mono" style="width:52px;">${label}</span><div class="meter"><div id="bar-${k}"></div></div><span id="lval-${k}" class="mono" style="width:30px;text-align:right;">0.00</span>`;
    const tryBtn = document.createElement("button");
    tryBtn.className = "btn sm";
    tryBtn.textContent = "Try";
    tryBtn.addEventListener("click", () => {
      document.getElementById("chk-manual-expr").checked = true;
      renderCtx.manualExprLayerMode = "override";
      for (const key of Object.keys(manualExprVals)) manualExprVals[key] = key === k ? 0.65 : 0;
      manualExprVals[k] = 0.65;
      renderCtx.manualExpressions = { ...manualExprVals };
      syncExprSliders();
      setTimeout(() => {
        for (const key of Object.keys(manualExprVals)) manualExprVals[key] = 0;
        renderCtx.manualExpressions = null;
        renderCtx.manualExprLayerMode = document.getElementById("sel-expr-layer").value;
        document.getElementById("chk-manual-expr").checked = false;
        syncExprSliders();
      }, 900);
    });
    r.appendChild(tryBtn);
    lsHost.appendChild(r);
  }

  const exHost = document.getElementById("expr-sliders");
  exHost.innerHTML = "";
  for (const [grp, items] of EXPR_GROUPS) {
    const lbl = document.createElement("div");
    lbl.className = "sec-lbl";
    lbl.style.marginTop = "4px";
    lbl.textContent = grp;
    exHost.appendChild(lbl);
    for (const [k, name] of items) {
      manualExprVals[k] = 0;
      const r = document.createElement("div");
      r.className = "row";
      r.innerHTML = `<span style="width:88px;font-size:11px;color:#b8c8df;">${name}</span><input id="esl-${k}" type="range" min="0" max="100" value="0" style="flex:1;" /><span id="eval-${k}" class="mono" style="width:32px;text-align:right;">0.00</span>`;
      exHost.appendChild(r);
      r.querySelector("input").addEventListener("input", (ev) => {
        lastInteractMs = performance.now();
        const fv = Number(ev.target.value) / 100;
        manualExprVals[k] = fv;
        document.getElementById("eval-" + k).textContent = fv.toFixed(2);
        if (!document.getElementById("chk-manual-expr").checked) {
          document.getElementById("chk-manual-expr").checked = true;
        }
        renderCtx.manualExprLayerMode = document.getElementById("sel-expr-layer").value;
        renderCtx.manualExpressions = { ...manualExprVals };
      });
    }
  }
}

function syncExprSliders() {
  for (const [k, v] of Object.entries(manualExprVals)) {
    const sl = document.getElementById("esl-" + k);
    const lb = document.getElementById("eval-" + k);
    if (sl) sl.value = Math.round(v * 100);
    if (lb) lb.textContent = v.toFixed(2);
  }
}

document.getElementById("btn-sweep").addEventListener("click", () => {
  const txt = "Ah, ee, oo, eh, oh! Hi, how are you doing today?";
  appendBubble("ai", txt, "fun");
  bridge.invoke("speak_preview", { text: txt });
});
document.getElementById("sel-expr-layer").addEventListener("change", (ev) => {
  renderCtx.manualExprLayerMode = ev.target.value;
});
document.getElementById("chk-manual-expr").addEventListener("change", (ev) => {
  renderCtx.manualExprLayerMode = document.getElementById("sel-expr-layer").value;
  renderCtx.manualExpressions = ev.target.checked ? { ...manualExprVals } : null;
});
document.getElementById("btn-reset-expr").addEventListener("click", () => {
  for (const k of Object.keys(manualExprVals)) manualExprVals[k] = 0;
  syncExprSliders();
  if (document.getElementById("chk-manual-expr").checked) renderCtx.manualExpressions = { ...manualExprVals };
});

// Custom Morph Auto-Binder
function populateCustomBinder(caps) {
  const sel = document.getElementById("sel-bind-morph");
  sel.innerHTML = "";
  const list = [...(caps.expressions || []), ...(caps.live2d_params || [])];
  for (const name of list) {
    const o = document.createElement("option");
    o.value = name;
    o.textContent = name;
    sel.appendChild(o);
  }
  renderBindingsList();
}
function renderBindingsList() {
  const host = document.getElementById("bind-list");
  const map = rigCalibration.customMorphBindings || {};
  const entries = Object.entries(map);
  if (!entries.length) { host.textContent = "No custom morph bindings saved."; return; }
  host.innerHTML = "";
  for (const [m, cfg] of entries) {
    const r = document.createElement("div");
    r.className = "row";
    r.innerHTML = `<span class="mono" style="flex:1;">${m} ← ${cfg.trigger}</span>`;
    const del = document.createElement("button");
    del.className = "btn sm";
    del.textContent = "×";
    del.addEventListener("click", () => {
      delete rigCalibration.customMorphBindings[m];
      renderBindingsList();
    });
    r.appendChild(del);
    host.appendChild(r);
  }
}
document.getElementById("btn-bind-add").addEventListener("click", () => {
  const morph = document.getElementById("sel-bind-morph").value;
  const trig = document.getElementById("sel-bind-trig").value;
  if (!morph) return;
  rigCalibration.customMorphBindings = rigCalibration.customMorphBindings || {};
  rigCalibration.customMorphBindings[morph] = { trigger: trig, gain: 0.85 };
  renderBindingsList();
});

let blendDurationSec = 0.42;
let themeCfg = createThemeConfig("studio_dark");
let _themeSaveTimer = null;

function scheduleThemeSave() {
  if (_themeSaveTimer) clearTimeout(_themeSaveTimer);
  _themeSaveTimer = setTimeout(() => {
    _themeSaveTimer = null;
    pushStudioTuning();
  }, 120);
}

function applyPerfTier() {
  const eco = themeCfg.perfMode === "eco" || (themeCfg.perfMode === "auto" && isSoftware);
  if (eco) {
    targetFps = 24;
    idleFps = 14;
    renderer.setPixelRatio(1.0);
  } else {
    targetFps = 60;
    idleFps = 30;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  }
}

function syncThemeControls() {
  const p = THEME_PRESETS[themeCfg.presetId] || THEME_PRESETS.studio_dark;
  const statusEl = document.getElementById("theme-status");
  if (statusEl) {
    statusEl.textContent = `${p.name} • ${p.mode === "light" ? "Light" : "Dark"}`;
  }
  for (const card of document.querySelectorAll("#theme-preset-grid .theme-card")) {
    card.classList.toggle("active", card.dataset.presetId === themeCfg.presetId);
  }
  for (const btn of document.querySelectorAll(".seg-btn[data-bg-style]")) {
    btn.classList.toggle("active", btn.dataset.bgStyle === (themeCfg.bgStyle || "gradient"));
  }
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  const setTxt = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  const setChk = (id, c) => { const el = document.getElementById(id); if (el) el.checked = Boolean(c); };

  setVal("col-stage-tint", themeCfg.customStageColor || p.stageTop);
  setVal("col-accent", themeCfg.accentOverride || p.accent);
  setVal("sel-bg-blend", themeCfg.blendMode || "normal");
  setVal("sl-bg-opacity", Math.round((themeCfg.imageOpacity ?? 0.90) * 100));
  setTxt("val-bg-opacity", `${Math.round((themeCfg.imageOpacity ?? 0.90) * 100)}%`);
  setVal("sl-bg-blur", Math.round(themeCfg.imageBlur ?? 0));
  setTxt("val-bg-blur", `${Math.round(themeCfg.imageBlur ?? 0)}px`);
  setChk("chk-sync-lights", themeCfg.syncStageLights !== false);
  setVal("sel-perf-tier", themeCfg.perfMode || "auto");

  const dropEl = document.getElementById("theme-bg-drop");
  if (dropEl) {
    dropEl.textContent = themeCfg.customImageUrl
      ? `Image: ${themeCfg.customImageName || "Custom"}`
      : 'Click "Choose Image..." or drop PNG / JPG / WEBP here';
  }
}

function applyAndSyncTheme(save = true) {
  applyPerfTier();
  applyThemeToDom(themeCfg, sceneLights, isSoftware);
  syncThemeControls();
  if (save) scheduleThemeSave();
}

function setCustomBackdropImage(url, name, path = "") {
  if (!url) return;
  const img = new Image();
  img.onload = () => {
    themeCfg.customImageUrl = url;
    themeCfg.customImageName = name || "Backdrop";
    themeCfg.customImagePath = path || "";
    themeCfg.bgStyle = "image";
    applyAndSyncTheme(true);
  };
  img.onerror = () => {
    const dropEl = document.getElementById("theme-bg-drop");
    if (dropEl) dropEl.textContent = `Could not load image: ${name || url}`;
  };
  img.src = url;
}

async function applyBackdropFileDrop(file) {
  if (!file) return;
  if (isTauriEnv()) {
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const res = await bridge.invoke("save_backdrop_bytes", { name: file.name, bytes });
      if (res?.url) {
        setCustomBackdropImage(res.url, res.name || file.name, res.path || "");
        return;
      }
    } catch (_err) {
      // Fallback to object URL below
    }
  }
  setCustomBackdropImage(URL.createObjectURL(file), file.name, "");
}

function applyThemePreset(presetId) {
  const next = createThemeConfig(presetId);
  themeCfg = {
    ...next,
    bgStyle: themeCfg.customImageUrl && themeCfg.bgStyle === "image" ? "image" : (themeCfg.bgStyle === "solid" ? "solid" : "gradient"),
    customImageUrl: themeCfg.customImageUrl || "",
    customImagePath: themeCfg.customImagePath || "",
    customImageName: themeCfg.customImageName || "",
    blendMode: themeCfg.blendMode || "normal",
    imageOpacity: themeCfg.imageOpacity ?? 0.90,
    imageBlur: themeCfg.imageBlur ?? 0,
    syncStageLights: themeCfg.syncStageLights !== false,
    perfMode: themeCfg.perfMode || "auto",
  };
  applyAndSyncTheme(true);
}

function buildThemeStudioPanel() {
  const grid = document.getElementById("theme-preset-grid");
  if (grid) {
    grid.innerHTML = "";
    for (const preset of Object.values(THEME_PRESETS)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "theme-card";
      btn.dataset.presetId = preset.id;
      btn.innerHTML = `
        <span class="palette-dots">
          <span class="palette-dot" style="background:${preset.bgBase};"></span>
          <span class="palette-dot" style="background:${preset.bgSurface};"></span>
          <span class="palette-dot" style="background:${preset.text};"></span>
          <span class="palette-dot" style="background:${preset.accent};"></span>
        </span>
        <span class="theme-name">${preset.name}</span>
      `;
      btn.addEventListener("click", () => applyThemePreset(preset.id));
      grid.appendChild(btn);
    }
  }

  for (const btn of document.querySelectorAll(".seg-btn[data-bg-style]")) {
    btn.addEventListener("click", () => {
      const st = btn.dataset.bgStyle;
      if (st === "image" && !themeCfg.customImageUrl) {
        document.getElementById("btn-bg-pick")?.click();
        return;
      }
      themeCfg.bgStyle = st;
      applyAndSyncTheme(true);
    });
  }

  const blendSel = document.getElementById("sel-bg-blend");
  if (blendSel) {
    blendSel.innerHTML = "";
    for (const bm of BLEND_MODES) {
      const opt = document.createElement("option");
      opt.value = bm.id;
      opt.textContent = bm.label;
      blendSel.appendChild(opt);
    }
  }

  document.getElementById("btn-theme-reset")?.addEventListener("click", () => {
    themeCfg = createThemeConfig("studio_dark");
    applyAndSyncTheme(true);
  });

  const bind = (id, evName, fn) => document.getElementById(id)?.addEventListener(evName, fn);
  bind("col-stage-tint", "input", (e) => { themeCfg.customStageColor = e.target.value; applyAndSyncTheme(true); });
  bind("btn-stage-tint-clear", "click", () => { themeCfg.customStageColor = ""; applyAndSyncTheme(true); });
  bind("col-accent", "input", (e) => { themeCfg.accentOverride = e.target.value; applyAndSyncTheme(true); });
  bind("btn-accent-reset", "click", () => { themeCfg.accentOverride = ""; applyAndSyncTheme(true); });

  bind("sel-bg-blend", "change", (e) => { themeCfg.blendMode = e.target.value; applyAndSyncTheme(true); });
  bind("sl-bg-opacity", "input", (e) => { themeCfg.imageOpacity = Number(e.target.value) / 100; applyAndSyncTheme(true); });
  bind("sl-bg-blur", "input", (e) => { themeCfg.imageBlur = Number(e.target.value); applyAndSyncTheme(true); });
  bind("btn-bg-clear", "click", () => {
    themeCfg.customImageUrl = "";
    themeCfg.customImagePath = "";
    themeCfg.customImageName = "";
    if (themeCfg.bgStyle === "image") themeCfg.bgStyle = "gradient";
    applyAndSyncTheme(true);
  });

  bind("btn-bg-pick", "click", async () => {
    if (isTauriEnv()) {
      try {
        const picked = await bridge.invoke("pick_backdrop_file", {});
        if (picked?.url) {
          setCustomBackdropImage(picked.url, picked.name, picked.path || "");
        }
        return;
      } catch (_err) {
        // Fallback to browser file input if backend command is unavailable
      }
    }
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.onchange = () => {
      const f = inp.files?.[0];
      if (!f) return;
      setCustomBackdropImage(URL.createObjectURL(f), f.name, "");
    };
    inp.click();
  });

  const dropEl = document.getElementById("theme-bg-drop");
  if (dropEl) {
    dropEl.addEventListener("click", () => document.getElementById("btn-bg-pick")?.click());
    dropEl.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); dropEl.classList.add("drag"); });
    dropEl.addEventListener("dragleave", () => dropEl.classList.remove("drag"));
    dropEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropEl.classList.remove("drag");
      await applyBackdropFileDrop(e.dataTransfer?.files?.[0]);
    });
  }

  bind("chk-sync-lights", "change", (e) => { themeCfg.syncStageLights = e.target.checked; applyAndSyncTheme(true); });
  bind("sel-perf-tier", "change", (e) => { themeCfg.perfMode = e.target.value; applyAndSyncTheme(true); });
}

// Global Studio Tuning Persistence
function pushStudioTuning() {
  const { customImageUrl: _transientUrl, ...persistedTheme } = themeCfg;
  const prefs = {
    expression_strength: Number(document.getElementById("sl-expr-str").value) / 100,
    lipsync_strength: Number(document.getElementById("sl-lip-str").value) / 100,
    jiggle_strength: Number(document.getElementById("sl-jiggle-str").value) / 100,
    motion_strength: Number(document.getElementById("sl-motion-str").value) / 100,
    cute_bias: Number(document.getElementById("sl-cute").value) / 100,
    natural_mode: document.getElementById("chk-natural").checked,
    max_tex_size: maxTexSize,
    blend_duration_sec: blendDurationSec,
    situation_animations: situationMap,
    saved_custom_poses: savedCustomPoses,
    theme_config: persistedTheme,
    default_model_rel: defaultModelRel,
    voice_studio: voiceStudioCfg,
  };
  document.getElementById("val-expr-str").textContent = prefs.expression_strength.toFixed(2);
  document.getElementById("val-lip-str").textContent = prefs.lipsync_strength.toFixed(2);
  document.getElementById("val-motion-str").textContent = prefs.motion_strength.toFixed(2);
  document.getElementById("val-jiggle-str").textContent = prefs.jiggle_strength.toFixed(2);
  liveFrame.tuning.expressionStrength = prefs.expression_strength;
  liveFrame.tuning.lipSyncStrength = prefs.lipsync_strength;
  liveFrame.tuning.jiggleStrength = prefs.jiggle_strength;
  liveFrame.tuning.motionStrength = prefs.motion_strength;
  liveFrame.tuning.naturalMode = prefs.natural_mode;
  currentAdapter?.setJiggleStrength?.(prefs.jiggle_strength);
  bridge.invoke("save_studio_prefs", { prefs });
}
for (const id of ["sl-expr-str", "sl-lip-str", "sl-motion-str", "sl-jiggle-str", "chk-natural"]) {
  document.getElementById(id).addEventListener("input", pushStudioTuning);
  document.getElementById(id).addEventListener("change", pushStudioTuning);
}

// Per-Model Rig Calibration Tab
function syncRigControls() {
  document.getElementById("rig-bone-lbl").textContent = `Bone: ${selectedBoneId}`;
  const inv = rigCalibration.invertAxes?.[selectedBoneId] || [false, false, false];
  const off = rigCalibration.restOffsets?.[selectedBoneId] || [0, 0, 0];
  document.getElementById("chk-inv-x").checked = Boolean(inv[0]);
  document.getElementById("chk-inv-y").checked = Boolean(inv[1]);
  document.getElementById("chk-inv-z").checked = Boolean(inv[2]);
  [["sl-off-x", "val-off-x", 0], ["sl-off-y", "val-off-y", 1], ["sl-off-z", "val-off-z", 2]].forEach(([s, l, i]) => {
    document.getElementById(s).value = off[i];
    document.getElementById(l).textContent = `${off[i] >= 0 ? "+" : ""}${Math.round(off[i])}°`;
  });
}
function updateSelectedRigCalibration() {
  rigCalibration.invertAxes = rigCalibration.invertAxes || {};
  rigCalibration.restOffsets = rigCalibration.restOffsets || {};
  rigCalibration.invertAxes[selectedBoneId] = [
    document.getElementById("chk-inv-x").checked,
    document.getElementById("chk-inv-y").checked,
    document.getElementById("chk-inv-z").checked,
  ];
  const ox = Number(document.getElementById("sl-off-x").value);
  const oy = Number(document.getElementById("sl-off-y").value);
  const oz = Number(document.getElementById("sl-off-z").value);
  rigCalibration.restOffsets[selectedBoneId] = [ox, oy, oz];
  document.getElementById("val-off-x").textContent = `${ox >= 0 ? "+" : ""}${ox}°`;
  document.getElementById("val-off-y").textContent = `${oy >= 0 ? "+" : ""}${oy}°`;
  document.getElementById("val-off-z").textContent = `${oz >= 0 ? "+" : ""}${oz}°`;
}
for (const id of ["chk-inv-x", "chk-inv-y", "chk-inv-z", "sl-off-x", "sl-off-y", "sl-off-z"]) {
  document.getElementById(id).addEventListener("input", updateSelectedRigCalibration);
  document.getElementById(id).addEventListener("change", updateSelectedRigCalibration);
}

function populateRigRemapper(caps) {
  const sSlot = document.getElementById("sel-remap-slot");
  const sRaw = document.getElementById("sel-remap-raw");
  sSlot.innerHTML = "";
  for (const bid of FIXED_BONE_IDS) {
    const o = document.createElement("option");
    o.value = bid;
    o.textContent = bid;
    sSlot.appendChild(o);
  }
  sRaw.innerHTML = `<option value="">-- Auto-Mapped --</option>`;
  for (const rb of (caps.raw_bones || caps.bones || [])) {
    const o = document.createElement("option");
    o.value = rb;
    o.textContent = rb;
    sRaw.appendChild(o);
  }
}
document.getElementById("btn-remap-apply").addEventListener("click", async () => {
  const slot = document.getElementById("sel-remap-slot").value;
  const raw = document.getElementById("sel-remap-raw").value;
  rigCalibration.boneMap = rigCalibration.boneMap || {};
  if (raw) rigCalibration.boneMap[slot] = raw;
  else delete rigCalibration.boneMap[slot];
  if (currentModelUrl) await loadAvatarUrl(currentModelUrl, currentModelName);
});
document.getElementById("sel-max-tex").addEventListener("change", async (ev) => {
  maxTexSize = Number(ev.target.value || 1024);
  pushStudioTuning();
  if (currentModelUrl) await loadAvatarUrl(currentModelUrl, currentModelName);
});
document.getElementById("btn-save-rig").addEventListener("click", async () => {
  rigCalibration.modelName = currentModelName;
  await bridge.invoke("save_rig_calibration", { modelName: currentModelName, calibration: rigCalibration });
  document.getElementById("perf-stats").textContent = `Saved calibration for ${currentModelName}`;
});

// Audio & Mic Priority UI
async function refreshAudioPanel(forceRescan = false) {
  const data = await bridge.invoke("get_audio_state", { forceRescan });
  if (!data) return;
  const host = document.getElementById("mic-list");
  host.innerHTML = "";
  const active = (data.mics || []).find((r) => r.active);
  document.getElementById("active-mic-lbl").textContent = active
    ? `Active Mic #${active.rank}: ${active.name}${active.pinned ? " (pinned)" : ""}`
    : "Active Mic: System Default";

  for (const row of (data.mics || [])) {
    const el = document.createElement("div");
    el.className = "mic-row" + (row.active ? " active" : "");
    el.innerHTML = `<b style="color:#7dd3fc;">#${row.rank}</b>`;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = row.enabled;
    cb.addEventListener("change", async () => { await bridge.invoke("set_mic_enabled", { name: row.name, enabled: cb.checked }); await refreshAudioPanel(false); });
    el.appendChild(cb);

    const nm = document.createElement("div");
    nm.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    nm.innerHTML = `<div style="font-weight:600;color:${row.connected ? "#e6edf3" : "#7d8da6"};">${row.name}</div><div style="font-size:9.5px;color:#7d8da6;">${row.active ? "ACTIVE • " : ""}${row.hostapi}${row.pinned ? " • PINNED" : ""}</div>`;
    nm.title = row.label;
    el.appendChild(nm);

    const pinBtn = document.createElement("button");
    pinBtn.className = "btn sm";
    pinBtn.textContent = row.pinned ? "Unpin" : "Pin";
    pinBtn.addEventListener("click", async () => { await bridge.invoke("set_mic_pinned", { name: row.pinned ? "" : row.name }); await refreshAudioPanel(false); });
    el.appendChild(pinBtn);

    const up = document.createElement("button");
    up.className = "btn sm";
    up.textContent = "▲";
    up.disabled = row.rank === 1;
    up.addEventListener("click", async () => { await bridge.invoke("move_mic", { name: row.name, delta: -1 }); await refreshAudioPanel(false); });
    el.appendChild(up);

    const dn = document.createElement("button");
    dn.className = "btn sm";
    dn.textContent = "▼";
    dn.disabled = row.rank === data.mics.length;
    dn.addEventListener("click", async () => { await bridge.invoke("move_mic", { name: row.name, delta: 1 }); await refreshAudioPanel(false); });
    el.appendChild(dn);

    host.appendChild(el);
  }

  const spk = document.getElementById("speaker-select");
  spk.innerHTML = `<option value="">System Default Speaker</option>`;
  for (const out of (data.outputs || [])) {
    const opt = document.createElement("option");
    opt.value = out.name;
    opt.textContent = out.label;
    if (data.output_device && data.output_device.toLowerCase() === out.name.toLowerCase()) opt.selected = true;
    spk.appendChild(opt);
  }
  document.getElementById("tts-select").value = data.tts_backend || "offline_neural";
  document.getElementById("sl-rate").value = data.tts_rate ?? 1;
  document.getElementById("val-rate").textContent = `${(data.tts_rate ?? 1) >= 0 ? "+" : ""}${data.tts_rate ?? 1}`;
  syncVoiceStudioControls();
}

const VOICE_EMOTION_OPTS = [
  ["auto", "Auto"],
  ["joy", "Joy"],
  ["fun", "Fun"],
  ["shy", "Shy"],
  ["surprised", "Surprised"],
  ["sorrow", "Sorrow"],
  ["angry", "Angry"],
  ["think", "Think"],
];

function applyTtsStatusBadge(st) {
  const badge = document.getElementById("tts-ram-badge");
  const note = document.getElementById("tts-cap-note");
  if (!st) return;
  if (badge) {
    const rss = Number(st.rssMb || 0);
    const eng = st.activeEngine || "unloaded";
    const lastB = st.lastBackend || "";
    const loaded = st.workerRunning && eng !== "unloaded";
    badge.classList.toggle("loaded", loaded);
    if (loaded) {
      badge.textContent = `${rss.toFixed(0)} MB · ${eng}`;
    } else if (lastB === "sapi") {
      badge.textContent = "0 MB · SAPI";
    } else if (lastB === "edge") {
      badge.textContent = "0 MB · Edge";
    } else {
      badge.textContent = `${rss.toFixed(0)} MB · Idle`;
    }
  }
  if (note) {
    const engSel = document.getElementById("tts-select")?.value || "offline_neural";
    const parts = [];
    parts.push(st.hasKokoro ? "EN: Kokoro OK" : "EN: SAPI");
    parts.push(st.hasPiperHi ? "HI: Piper OK" : "HI: Edge/SAPI");
    if (engSel === "sapi") {
      note.textContent = "SAPI 0 MB mode active (Female/Male voice only). Pick Offline Neural for Kokoro + Piper HI.";
    } else {
      note.textContent = `${parts.join(" · ")} · Single-slot auto unload`;
    }
  }
}

async function refreshTtsStatus() {
  if (!isTauriEnv()) return;
  try {
    const st = await bridge.invoke("get_tts_status", {});
    applyTtsStatusBadge(st);
  } catch { /* ignore */ }
}

function syncVoiceStudioControls() {
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = String(v); };
  setVal("sel-tts-lang", voiceStudioCfg.language || "auto");
  setVal("sel-en-voice", voiceStudioCfg.en_voice || "af_bella");
  setVal("sel-en-blend", voiceStudioCfg.en_blend_voice ?? "af_sarah");
  setVal("sel-tts-ttl", String(voiceStudioCfg.unload_ttl_sec ?? 45));
  setVal("sel-hi-voice", (voiceStudioCfg.hi_voice && voiceStudioCfg.hi_voice !== "piper-hi") ? voiceStudioCfg.hi_voice : "piper-hi");

  const mixPct = Math.round(Number(voiceStudioCfg.en_blend_mix ?? 0.15) * 100);
  setVal("sl-en-mix", mixPct);
  const vMix = document.getElementById("val-en-mix");
  if (vMix) vMix.textContent = `${mixPct}%`;

  const emoStr = Number(voiceStudioCfg.emotion_strength ?? 0.85);
  setVal("sl-tts-emo-str", Math.round(emoStr * 100));
  const vES = document.getElementById("val-tts-emo-str");
  if (vES) vES.textContent = emoStr.toFixed(2);

  const pitch = Number(voiceStudioCfg.pitch_semitones ?? 0);
  setVal("sl-tts-pitch", Math.round(pitch * 10));
  const vPt = document.getElementById("val-tts-pitch");
  if (vPt) vPt.textContent = `${pitch >= 0 ? "+" : ""}${pitch.toFixed(1)}`;

  const pause = Number(voiceStudioCfg.pause_scale ?? 1.0);
  setVal("sl-tts-pause", Math.round(pause * 100));
  const vPs = document.getElementById("val-tts-pause");
  if (vPs) vPs.textContent = `${pause.toFixed(2)}x`;

  for (const ch of document.querySelectorAll("#voice-emo-chips .chip")) {
    ch.classList.toggle("active", ch.dataset.vemoChoice === (voiceStudioCfg.voice_emotion || "auto"));
  }
}

function buildVoiceStudioUI() {
  const emoHost = document.getElementById("voice-emo-chips");
  if (emoHost) {
    emoHost.innerHTML = "";
    for (const [id, label] of VOICE_EMOTION_OPTS) {
      const b = document.createElement("button");
      b.className = "chip" + (voiceStudioCfg.voice_emotion === id ? " active" : "");
      b.dataset.vemoChoice = id;
      b.textContent = label;
      b.addEventListener("click", () => {
        voiceStudioCfg.voice_emotion = id;
        syncVoiceStudioControls();
        pushStudioTuning();
      });
      emoHost.appendChild(b);
    }
  }

  const lipHost = document.getElementById("audio-lip-bars");
  if (lipHost) {
    lipHost.innerHTML = "";
    for (const [k, label] of LIP_VISEMES) {
      const r = document.createElement("div");
      r.className = "row";
      r.innerHTML = `<span class="mono" style="width:52px;">${label}</span><div class="meter"><div id="vbar-${k}"></div></div><span id="vlval-${k}" class="mono" style="width:30px;text-align:right;">0.00</span>`;
      lipHost.appendChild(r);
    }
  }

  const bindSel = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("change", (ev) => { fn(ev.target.value); pushStudioTuning(); });
  };
  const ensureNeuralBackendFor = (choice) => {
    const ttsSel = document.getElementById("tts-select");
    if (!ttsSel) return;
    if (choice === "piper-hi" && ttsSel.value !== "offline_neural") {
      ttsSel.value = "offline_neural";
      bridge.invoke("set_tts_backend", { backend: "offline_neural" });
    } else if (choice === "kokoro" && ttsSel.value === "sapi") {
      ttsSel.value = "offline_neural";
      bridge.invoke("set_tts_backend", { backend: "offline_neural" });
    }
    refreshTtsStatus();
  };
  bindSel("sel-tts-lang", (v) => { voiceStudioCfg.language = v; });
  bindSel("sel-en-voice", (v) => { voiceStudioCfg.en_voice = v; ensureNeuralBackendFor("kokoro"); });
  bindSel("sel-en-blend", (v) => { voiceStudioCfg.en_blend_voice = v; });
  bindSel("sel-hi-voice", (v) => {
    if (v === "piper-hi") {
      voiceStudioCfg.hi_voice = "piper-hi";
      ensureNeuralBackendFor("piper-hi");
    } else {
      voiceStudioCfg.hi_voice = v;
      voiceStudioCfg.edge_hi_voice = v;
    }
  });
  bindSel("sel-tts-ttl", (v) => { voiceStudioCfg.unload_ttl_sec = Number(v); });

  const bindRange = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", (ev) => { fn(Number(ev.target.value)); syncVoiceStudioControls(); });
    el.addEventListener("change", () => pushStudioTuning());
  };
  bindRange("sl-en-mix", (v) => { voiceStudioCfg.en_blend_mix = v / 100; });
  bindRange("sl-tts-emo-str", (v) => { voiceStudioCfg.emotion_strength = v / 100; });
  bindRange("sl-tts-pitch", (v) => { voiceStudioCfg.pitch_semitones = v / 10; });
  bindRange("sl-tts-pause", (v) => { voiceStudioCfg.pause_scale = v / 100; });

  for (const ch of document.querySelectorAll("#voice-sample-chips .chip")) {
    ch.addEventListener("click", () => {
      const inp = document.getElementById("inp-voice-test");
      if (inp) inp.value = ch.dataset.vsample || "";
      if (ch.dataset.vemo) {
        voiceStudioCfg.voice_emotion = ch.dataset.vemo;
        syncVoiceStudioControls();
      }
      document.getElementById("btn-test-voice")?.click();
    });
  }

  document.getElementById("btn-tts-unload")?.addEventListener("click", async () => {
    const st = await bridge.invoke("unload_tts_models", { killProcess: true });
    applyTtsStatusBadge(st);
  });
  document.getElementById("btn-voice-stop")?.addEventListener("click", () => {
    bridge.invoke("stop_all", {});
  });
  document.getElementById("btn-voice-sweep")?.addEventListener("click", () => {
    const txt = "Ah, ee, oo, eh, oh! नमस्ते, आ इ उ ए ओ!";
    const inp = document.getElementById("inp-voice-test");
    if (inp) inp.value = txt;
    bridge.invoke("speak_voice_studio_preview", {
      text: txt,
      voiceStudio: voiceStudioCfg,
      backend: document.getElementById("tts-select")?.value || null,
      rate: Number(document.getElementById("sl-rate")?.value ?? 1),
    });
  });

  syncVoiceStudioControls();
}

document.getElementById("speaker-select").addEventListener("change", (ev) => bridge.invoke("set_speaker", { name: ev.target.value }));
document.getElementById("tts-select").addEventListener("change", (ev) => {
  bridge.invoke("set_tts_backend", { backend: ev.target.value });
  refreshTtsStatus();
});
document.getElementById("sl-rate").addEventListener("input", (ev) => {
  const r = Number(ev.target.value);
  document.getElementById("val-rate").textContent = `${r >= 0 ? "+" : ""}${r}`;
  bridge.invoke("set_tts_rate", { rate: r });
});
document.getElementById("btn-refresh-audio").addEventListener("click", () => refreshAudioPanel(true));
document.getElementById("btn-test-mic").addEventListener("click", async (ev) => {
  const active = ev.target.classList.toggle("active");
  await bridge.invoke("toggle_mic_meter", { enable: active });
});
document.getElementById("btn-test-voice").addEventListener("click", () => {
  const inp = document.getElementById("inp-voice-test");
  const txt = (inp?.value || "").trim() || "Hello! नमस्ते, हर शब्द और emotion अब बिल्कुल natural है।";
  const emo = voiceStudioCfg.voice_emotion && voiceStudioCfg.voice_emotion !== "auto" ? voiceStudioCfg.voice_emotion : "fun";
  const badge = document.getElementById("tts-ram-badge");
  if (badge) badge.textContent = "Loading voice...";
  appendBubble("ai", txt, emo);
  bridge.invoke("speak_voice_studio_preview", {
    text: txt,
    voiceStudio: voiceStudioCfg,
    backend: document.getElementById("tts-select")?.value || null,
    rate: Number(document.getElementById("sl-rate")?.value ?? 1),
  });
});
document.getElementById("btn-reload-env").addEventListener("click", async () => {
  const info = await bridge.invoke("reload_env", {});
  updateApiBadge(info);
});

function updateApiBadge(info) {
  const badge = document.getElementById("api-badge");
  const envSt = document.getElementById("env-status");
  if (info?.has_key) {
    badge.className = "sub-status ok";
    badge.textContent = `● ${info.model} connected`;
    envSt.textContent = `API key loaded (${info.masked_key})`;
  } else {
    badge.className = "sub-status warn";
    badge.textContent = "Offline Preview Mode (add GEMINI_API_KEY in .env)";
    envSt.textContent = "No API key in .env";
  }
}

// Replaceable Models Drawer + Drag & Drop
async function refreshModelsPanel() {
  const list = await bridge.invoke("list_assets", {});
  const models = list?.models || [];
  if (list?.defaultRelPath) defaultModelRel = list.defaultRelPath;

  const countEl = document.getElementById("model-count-lbl");
  if (countEl) countEl.textContent = `${models.length} saved`;

  const quickSel = document.getElementById("sel-quick-model");
  if (quickSel) {
    quickSel.innerHTML = "";
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.relPath || "";
      opt.textContent = `${m.name} (${m.kind})${m.isDefault ? " ★ Default" : ""}`;
      if (m.name === currentModelName || m.isDefault) opt.selected = m.name === currentModelName;
      quickSel.appendChild(opt);
    }
    quickSel.dataset.urls = JSON.stringify(Object.fromEntries(models.map((m) => [m.relPath, m])));
  }

  const host = document.getElementById("model-list");
  if (!host) return;
  host.innerHTML = "";
  for (const m of models) {
    const isLoaded = m.name === currentModelName;
    const row = document.createElement("div");
    row.className = "model-row" + (isLoaded ? " active" : "");

    const info = document.createElement("div");
    info.className = "model-info";
    info.title = `Switch to ${m.name}`;
    info.innerHTML = `
      <div class="model-name">${m.name}</div>
      <div class="model-meta">
        <span class="tag">${m.kind}</span>
        ${m.isDefault ? '<span class="tag">Default</span>' : ""}
        ${isLoaded ? '<span>Active now</span>' : ""}
      </div>
    `;
    info.addEventListener("click", async () => {
      await loadAvatarUrl(m.url, m.name);
      await refreshModelsPanel();
    });
    row.appendChild(info);

    const defBtn = document.createElement("button");
    defBtn.className = "btn sm" + (m.isDefault ? " active" : "");
    defBtn.textContent = m.isDefault ? "Default" : "Set Default";
    defBtn.disabled = Boolean(m.isDefault);
    defBtn.title = m.isDefault ? "Current startup default" : `Make ${m.name} the permanent startup default`;
    defBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const res = await bridge.invoke("set_default_model", { relPath: m.relPath });
      if (res?.defaultRelPath) {
        defaultModelRel = res.defaultRelPath;
        if (m.name !== currentModelName && res.url) await loadAvatarUrl(res.url, res.name || m.name);
        document.getElementById("model-status").textContent = `Default set permanently: ${m.name}`;
        await refreshModelsPanel();
      }
    });
    row.appendChild(defBtn);

    if (m.canDelete) {
      const delBtn = document.createElement("button");
      delBtn.className = "btn sm";
      delBtn.textContent = "Delete";
      delBtn.title = `Delete ${m.name} from assets/models/`;
      delBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const res = await bridge.invoke("delete_model_file", { relPath: m.relPath });
        if (res?.deleted) {
          defaultModelRel = res.defaultRelPath || "";
          document.getElementById("model-status").textContent = `Deleted ${m.name}`;
          if ((isLoaded || res.wasDefault) && res.fallbackUrl) {
            await loadAvatarUrl(res.fallbackUrl, res.fallbackName || "akira.vrm");
          }
          await refreshModelsPanel();
        }
      });
      row.appendChild(delBtn);
    }

    host.appendChild(row);
  }
}

document.getElementById("sel-quick-model")?.addEventListener("change", async (ev) => {
  const relPath = ev.target.value;
  if (!relPath) return;
  let map = {};
  try { map = JSON.parse(ev.target.dataset.urls || "{}"); } catch {}
  const m = map[relPath];
  if (isTauriEnv()) {
    const res = await bridge.invoke("set_default_model", { relPath });
    if (res?.defaultRelPath) defaultModelRel = res.defaultRelPath;
  }
  if (m?.url) await loadAvatarUrl(m.url, m.name);
  await refreshModelsPanel();
});

document.getElementById("btn-pick-model").addEventListener("click", async () => {
  const picked = await bridge.invoke("pick_avatar_file", {});
  if (picked?.url) {
    if (picked.relPath) defaultModelRel = picked.relPath;
    await loadAvatarUrl(picked.url, picked.name);
    document.getElementById("model-status").textContent = `Copied & set as default: ${picked.name}`;
    await refreshModelsPanel();
  }
});
document.getElementById("btn-pick-vrma").addEventListener("click", async () => {
  const picked = await bridge.invoke("import_pose_dialog", {});
  if (picked?.kind === "vrma" && picked.pose) {
    talkingPoseRaw = picked.pose;
    talkingClipRaw = picked.clip || null;
    currentAdapter?.setTalkingPoseObj?.(picked.pose, picked.clip || null);
  }
});

const stagePane = document.getElementById("stage-pane");
stagePane.addEventListener("dragover", (e) => { e.preventDefault(); stagePane.classList.add("drag-over"); });
stagePane.addEventListener("dragleave", () => stagePane.classList.remove("drag-over"));
stagePane.addEventListener("drop", async (e) => {
  e.preventDefault();
  stagePane.classList.remove("drag-over");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const low = file.name.toLowerCase();
  if (document.getElementById("drawer-theme")?.classList.contains("active") && /\.(png|jpe?g|webp|gif|svg)$/i.test(low)) {
    await applyBackdropFileDrop(file);
    return;
  }
  if (low.endsWith(".vrma")) {
    const res = await bridge.invoke("parse_vrma_bytes", { name: file.name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
    if (res?.pose) {
      talkingPoseRaw = res.pose;
      talkingClipRaw = res.clip || null;
      currentAdapter?.setTalkingPoseObj?.(res.pose, res.clip || null);
    }
    return;
  }
  if (isTauriEnv()) {
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const saved = await bridge.invoke("save_avatar_bytes", { name: file.name, bytes });
      if (saved?.url) {
        if (saved.relPath) defaultModelRel = saved.relPath;
        await loadAvatarUrl(saved.url, saved.name || file.name);
        document.getElementById("model-status").textContent = `Copied & set as default: ${saved.name || file.name}`;
        await refreshModelsPanel();
        return;
      }
    } catch (_err) {
      // Fallback below if command unavailable
    }
  }
  const objUrl = URL.createObjectURL(file);
  await loadAvatarUrl(objUrl, file.name);
});

// Animation Loop with Adaptive Idle Throttling & Keyframe Sequencer
let lastRenderMs = 0;
let lastTickMs = performance.now();

function animate(nowMs) {
  requestAnimationFrame(animate);
  const recentlyActive = (nowMs - lastInteractMs) < 1800;
  const busy = Boolean(
    recentlyActive || camGlide || kfPlaying || renderCtx.manualPoseDeg || renderCtx.manualExpressions ||
    renderCtx.previewAction || liveFrame.speaking || listening || liveFrame.appState === "thinking"
  );
  const minInterval = 1000 / Math.max(12, busy ? targetFps : idleFps);
  if (nowMs - lastRenderMs < minInterval) return;

  const dt = Math.min(0.033, Math.max(0.004, (nowMs - lastTickMs) * 0.001));
  lastTickMs = nowMs;
  lastRenderMs = nowMs;

  // Smooth pointer parallax + camera focus glide (zero snap!)
  const mAlpha = 1 - Math.exp(-8.0 * dt);
  renderCtx.mouseNdcX += (rawMouseX - renderCtx.mouseNdcX) * mAlpha;
  renderCtx.mouseNdcY += (rawMouseY - renderCtx.mouseNdcY) * mAlpha;

  if (camGlide) {
    camGlide.t = Math.min(1, camGlide.t + dt / 0.36);
    const e = camGlide.t * camGlide.t * (3 - 2 * camGlide.t);
    camera.position.lerpVectors(camGlide.startPos, camGlide.endPos, e);
    controls.target.lerpVectors(camGlide.startTgt, camGlide.endTgt, e);
    controls.update();
    if (camGlide.t >= 1) camGlide = null;
  }

  if (kfPlaying && keyframes.length >= 2) {
    const spanSec = 0.65;
    const totalSec = (keyframes.length - 1) * spanSec;
    const el = ((nowMs - kfPlayStart) * 0.001) % totalSec;
    const idx = Math.min(keyframes.length - 2, Math.floor(el / spanSec));
    const u = (el - idx * spanSec) / spanSec;
    const ease = u * u * (3 - 2 * u);
    for (const bid of FIXED_BONE_IDS) {
      const a = keyframes[idx][bid];
      const b = keyframes[idx + 1][bid];
      manualPoseDeg[bid] = [
        a[0] + (b[0] - a[0]) * ease,
        a[1] + (b[1] - a[1]) * ease,
        a[2] + (b[2] - a[2]) * ease,
      ];
    }
    syncBoneSliders();
  }

  try {
    if (currentAdapter) {
      currentAdapter.applyFrame(liveFrame, nowMs * 0.001, dt, renderCtx);
    }
    if (controls.enabled) controls.update();
    renderer.render(scene, camera);
    updateBoneOverlay();
  } catch (err) {
    setStatus("Render err: " + (err?.message || err), "error");
    bridge.notifyError("animate: " + (err?.message || err));
  }
}

async function boot() {
  buildBoneGroupTabs();
  buildBoneList();
  syncBoneSliders();
  buildPosePresets();
  buildHandControls();
  buildSituationsPanel();
  buildEmotionChoreography();
  buildExpressionUI();
  buildThemeStudioPanel();
  buildVoiceStudioUI();
  applyAndSyncTheme(false);
  appendWelcome();

  await bridge.connect();
  bridge.onFrame(updateLiveFrame);
  bridge.onEvent("aura://chat-message", (m) => appendBubble(m.role || "ai", m.text || "", m.emotion || "", m.segments || null));
  bridge.onEvent("aura://status", (st) => {
    if ("listening" in (st || {})) listening = Boolean(st.listening);
    const stopBtn = document.getElementById("btn-voice-stop");
    if (stopBtn && "speaking" in (st || {})) {
      stopBtn.classList.toggle("active", Boolean(st.speaking));
    }
    if ("speaking" in (st || {}) && !st.speaking) refreshTtsStatus();
  });
  bridge.onEvent("aura://tts-status", (st) => applyTtsStatusBadge(st));
  bridge.onEvent("aura://mic-level", (lvl) => {
    const fill = document.getElementById("mic-meter-fill");
    if (fill) fill.style.width = `${Math.min(100, Math.round((lvl?.level || 0) * 100))}%`;
  });
  bridge.onEvent("aura://model-changed", (m) => {
    if (m?.url) loadAvatarUrl(m.url, m.name || "avatar");
  });

  if (isTauriEnv()) {
    const init = await bridge.invoke("get_init_state", {});
    if (init) {
      updateApiBadge(init.api_info);
      applyCameraMode(init.camera_mode || "free_orbit");
      if (init.studio_prefs) {
        const sp = init.studio_prefs;
        maxTexSize = Number(sp.max_tex_size ?? 1024);
        blendDurationSec = Number(sp.blend_duration_sec ?? 0.42);
        renderCtx.blendDurationSec = blendDurationSec;
        situationMap = sp.situation_animations || {};
        renderCtx.situationMap = situationMap;
        savedCustomPoses = sp.saved_custom_poses || {};
        renderCtx.customPoses = savedCustomPoses;
        defaultModelRel = sp.default_model_rel || "";
        if (sp.voice_studio && typeof sp.voice_studio === "object") {
          voiceStudioCfg = { ...voiceStudioCfg, ...sp.voice_studio };
        }
        syncVoiceStudioControls();
        if (sp.theme_config && typeof sp.theme_config === "object") {
          themeCfg = mergeThemeConfig(sp.theme_config);
          applyAndSyncTheme(false);
        }
        document.getElementById("sel-max-tex").value = String(maxTexSize);
        document.getElementById("sl-blend-dur").value = Math.round(blendDurationSec * 100);
        document.getElementById("val-blend-dur").textContent = `${blendDurationSec.toFixed(2)}s`;
        document.getElementById("sl-expr-str").value = Math.round((sp.expression_strength ?? 0.55) * 100);
        document.getElementById("sl-lip-str").value = Math.round((sp.lipsync_strength ?? 0.62) * 100);
        document.getElementById("sl-motion-str").value = Math.round((sp.motion_strength ?? 0.88) * 100);
        document.getElementById("sl-jiggle-str").value = Math.round((sp.jiggle_strength ?? 1.25) * 100);
        document.getElementById("sl-cute").value = Math.round((sp.cute_bias ?? 0.55) * 100);
        document.getElementById("val-cute").textContent = Number(sp.cute_bias ?? 0.55).toFixed(2);
        document.getElementById("chk-natural").checked = sp.natural_mode !== false;
        buildPosePresets();
        buildSituationsPanel();
        pushStudioTuning();
      }
      talkingPoseRaw = init.talking_pose || null;
      talkingClipRaw = init.talking_clip || null;
      if (init.rig_calibration) rigCalibration = init.rig_calibration;
      await refreshAudioPanel(false);
      await loadAvatarUrl(init.model_url, init.model_name || "akira.vrm");
      await refreshModelsPanel();
    }
  } else {
    const qp = new URLSearchParams(window.location.search);
    if (qp.get("cam")) applyCameraMode(qp.get("cam"));
    await loadAvatarUrl(qp.get("model") || "../assets/models/akira.vrm", "akira.vrm");
  }

  requestAnimationFrame(animate);
}

boot();
