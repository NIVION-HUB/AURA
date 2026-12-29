import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { BridgeClient, isTauriEnv } from "./core/bridge_client.js";
import { AdapterRegistry } from "./adapters/adapter_registry.js";
import {
  BASE_REST_DEG,
  BONE_GROUPS,
  FIXED_BONE_IDS,
  FIXED_BONE_LIMITS,
  clampDeg,
} from "./core/actions.js";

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

const DEMO_LINES = [
  ["Wave & Greet", "Hey there! Nice to see you today."],
  ["Think", "Hmm, let me think carefully about the cleanest solution."],
  ["Celebrate", "Awesome! Everything worked cleanly on the first try!"],
  ["Surprise", "Whoa, really? That was unexpected!"],
  ["Apologize", "Thank you for waiting, and sorry for the delay."],
  ["A-I-U-E-O Sweep", "Ah, ee, oo, eh, oh! Hi, how are you doing?"],
];

const bridge = new BridgeClient();
const registry = new AdapterRegistry();

// Three.js WebGL Stage
const canvas = document.getElementById("stage");
const wrapEl = document.getElementById("canvas-wrap");
const loadingEl = document.getElementById("loading");
const loadingTxt = document.getElementById("loading-txt");
const subtitleEl = document.getElementById("subtitle");
const statusDot = document.getElementById("status-dot");
const statusLbl = document.getElementById("status-lbl");

let targetFps = 60;
let idleFps = 30;
let maxDpr = 1.25;
let cameraMode = "free_orbit";

const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const gl = renderer.getContext();
const dbg = gl.getExtension("WEBGL_debug_renderer_info");
const gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "WebGL";
const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuName);
if (isSoftware) {
  maxDpr = 1.0;
  targetFps = 20;
  idleFps = 12;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 20);
camera.position.set(0, 1.36, 1.95);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 0.7;
controls.maxDistance = 4.5;
controls.target.set(0, 1.31, 0);
controls.enabled = true;

const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
keyLight.position.set(0.55, 1.9, 2.2);
scene.add(keyLight);
scene.add(new THREE.AmbientLight(0xdfe9ff, 0.72));
const rimLight = new THREE.DirectionalLight(0x8be9fd, 0.40);
rimLight.position.set(-1.1, 1.6, -1.6);
scene.add(rimLight);

let homeTarget = controls.target.clone();
let homeCamPos = camera.position.clone();
let talkingPoseRaw = null;
let currentAdapter = null;

// Live synchronized state
let liveFrame = {
  v: 2,
  appState: "idle",
  speaking: false,
  lipSync: { amp: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, word: "", cueText: "" },
  expression: { emotion: "neutral", intensity: 0.45, blink: 0, gaze: [0, 0], arkit52: {} },
  pose: { anchorMode: "talking_vrma", action: "idle", deltaBonesDeg: {} },
  tuning: { expressionStrength: 0.55, lipSyncStrength: 0.62, jiggleStrength: 1.25, motionStrength: 0.85, naturalMode: true, micLevel: 0 },
};

const renderCtx = {
  manualPoseDeg: null,
  manualExpressions: null,
  mouseNdcX: 0,
  mouseNdcY: 0,
};

const manualPoseDeg = {};
for (const bid of FIXED_BONE_IDS) manualPoseDeg[bid] = [...BASE_REST_DEG[bid]];
let selectedBoneId = "rightUpperArm";
const manualExprVals = {};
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
  const r = wrapEl.getBoundingClientRect();
  renderCtx.mouseNdcX = ((ev.clientX - r.left) / Math.max(1, r.width)) * 2 - 1;
  renderCtx.mouseNdcY = -(((ev.clientY - r.top) / Math.max(1, r.height)) * 2 - 1);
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
  loadingTxt.textContent = `Loading ${fileName || "AKIRA"}...`;
  loadingEl.hidden = false;
  try {
    const adapter = await registry.loadAvatar(url, scene, {
      fileName,
      jiggleStrength: liveFrame.tuning.jiggleStrength,
      talkingPoseRaw,
    });
    currentAdapter = adapter;
    const anchors = adapter.getFramingAnchors();
    homeTarget.set(anchors.target.x, anchors.target.y, anchors.target.z);
    homeCamPos.set(anchors.camPos.x, anchors.camPos.y, anchors.camPos.z);
    camera.position.copy(homeCamPos);
    controls.target.copy(homeTarget);
    controls.update();

    currentAdapter.applyFrame(liveFrame, performance.now() * 0.001, 0.016, renderCtx);
    renderer.render(scene, camera);

    const caps = adapter.getCapabilities();
    document.getElementById("cap-card").textContent = JSON.stringify({
      format: caps.format,
      spec: caps.spec_version,
      bones: caps.bones.length,
      expressions: caps.expressions.length,
      spring_joints: caps.spring_joints,
      talking_bones: caps.talking_bones,
      gpu: gpuName,
    }, null, 2);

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
  if (liveFrame.speaking) {
    setStatus(`Speaking · ${liveFrame.expression?.emotion || "neutral"} · talking`, "speaking");
  } else if (listening) {
    setStatus("Listening...", "listening");
  } else if (liveFrame.appState === "thinking") {
    setStatus("Thinking...", "thinking");
  } else if (currentAdapter) {
    setStatus("Ready", "ready");
  }

  // Update live LIP SYNC meters
  for (const [k] of LIP_VISEMES) {
    const val = renderCtx.manualExpressions ? Number(manualExprVals[k] || 0) : Number(ls[k] || 0);
    const bar = document.getElementById("bar-" + k);
    const lbl = document.getElementById("lval-" + k);
    if (bar) bar.style.width = `${Math.min(100, Math.round(val * 100))}%`;
    if (lbl) lbl.textContent = val.toFixed(2);
  }
}

// ---------- Drawers & Controls ----------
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
  document.getElementById("btn-audio").classList.toggle("active", id === "drawer-audio");
  document.getElementById("btn-models").classList.toggle("active", id === "drawer-models");
}

for (const b of document.querySelectorAll("[data-close-drawer]")) {
  b.addEventListener("click", () => openDrawer("drawer-chat"));
}
document.getElementById("btn-studio").addEventListener("click", () => {
  const cur = document.getElementById("drawer-studio").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-studio");
});
document.getElementById("btn-audio").addEventListener("click", async () => {
  const cur = document.getElementById("drawer-audio").classList.contains("active");
  openDrawer(cur ? "drawer-chat" : "drawer-audio");
  if (!cur) await refreshAudioPanel(false);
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
    <div style="color:#9fb0c7;font-size:12px;">Speak with the mic button or type below. Lip sync &amp; talking pose stay reactive word-for-word.</div>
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

// Studio UI (22 Fixed Bones + LIP SYNC + Expressions + Jiggle)
for (const tb of document.querySelectorAll("[data-studio-tab]")) {
  tb.addEventListener("click", () => {
    for (const o of document.querySelectorAll("[data-studio-tab]")) o.classList.remove("active");
    tb.classList.add("active");
    const isBones = tb.dataset.studioTab === "bones";
    document.getElementById("studio-bones").style.display = isBones ? "flex" : "none";
    document.getElementById("studio-expr").style.display = isBones ? "none" : "flex";
  });
}

function buildBoneList() {
  const host = document.getElementById("bone-select");
  host.innerHTML = "";
  for (const [grp, items] of BONE_GROUPS) {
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
      });
      host.appendChild(btn);
    }
  }
}

function syncBoneSliders() {
  const lim = FIXED_BONE_LIMITS[selectedBoneId] || [[-90, 90], [-90, 90], [-90, 90]];
  const vals = manualPoseDeg[selectedBoneId] || [0, 0, 0];
  [["sl-bx", "val-bx", 0], ["sl-by", "val-by", 1], ["sl-bz", "val-bz", 2]].forEach(([sId, vId, idx]) => {
    const sl = document.getElementById(sId);
    sl.min = lim[idx][0];
    sl.max = lim[idx][1];
    sl.value = Math.round(vals[idx]);
    document.getElementById(vId).textContent = `${vals[idx] >= 0 ? "+" : ""}${Math.round(vals[idx])}°`;
  });
}

[["sl-bx", "val-bx", 0], ["sl-by", "val-by", 1], ["sl-bz", "val-bz", 2]].forEach(([sId, vId, idx]) => {
  document.getElementById(sId).addEventListener("input", (ev) => {
    const v = clampDeg(selectedBoneId, idx, Number(ev.target.value));
    manualPoseDeg[selectedBoneId][idx] = v;
    document.getElementById(vId).textContent = `${v >= 0 ? "+" : ""}${Math.round(v)}°`;
  });
});

document.getElementById("chk-manual-pose").addEventListener("change", (ev) => {
  renderCtx.manualPoseDeg = ev.target.checked ? manualPoseDeg : null;
  document.getElementById("pose-status").textContent = ev.target.checked
    ? "Manual 22-bone pose LOCKED"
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
    currentAdapter?.setTalkingPoseObj?.(res.pose);
    document.getElementById("pose-status").textContent = "Loaded talking VRMA: " + res.name;
  }
});
document.getElementById("btn-export-pose").addEventListener("click", async () => {
  const res = await bridge.invoke("export_pose_dialog", { poseDeg: manualPoseDeg });
  if (res?.saved) document.getElementById("pose-status").textContent = "Exported: " + res.saved;
});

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
      for (const key of Object.keys(manualExprVals)) manualExprVals[key] = key === k ? 0.65 : 0;
      manualExprVals[k] = 0.65;
      renderCtx.manualExpressions = { ...manualExprVals };
      syncExprSliders();
      setTimeout(() => {
        for (const key of Object.keys(manualExprVals)) manualExprVals[key] = 0;
        renderCtx.manualExpressions = null;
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
        const fv = Number(ev.target.value) / 100;
        manualExprVals[k] = fv;
        document.getElementById("eval-" + k).textContent = fv.toFixed(2);
        if (document.getElementById("chk-manual-expr").checked) {
          renderCtx.manualExpressions = { ...manualExprVals };
        }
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
document.getElementById("chk-manual-expr").addEventListener("change", (ev) => {
  renderCtx.manualExpressions = ev.target.checked ? { ...manualExprVals } : null;
});
document.getElementById("btn-reset-expr").addEventListener("click", () => {
  for (const k of Object.keys(manualExprVals)) manualExprVals[k] = 0;
  syncExprSliders();
  if (document.getElementById("chk-manual-expr").checked) renderCtx.manualExpressions = { ...manualExprVals };
});

function pushStudioTuning() {
  const prefs = {
    expression_strength: Number(document.getElementById("sl-expr-str").value) / 100,
    lipsync_strength: Number(document.getElementById("sl-lip-str").value) / 100,
    jiggle_strength: Number(document.getElementById("sl-jiggle-str").value) / 100,
    natural_mode: document.getElementById("chk-natural").checked,
  };
  document.getElementById("val-expr-str").textContent = prefs.expression_strength.toFixed(2);
  document.getElementById("val-lip-str").textContent = prefs.lipsync_strength.toFixed(2);
  document.getElementById("val-jiggle-str").textContent = prefs.jiggle_strength.toFixed(2);
  liveFrame.tuning.expressionStrength = prefs.expression_strength;
  liveFrame.tuning.lipSyncStrength = prefs.lipsync_strength;
  liveFrame.tuning.jiggleStrength = prefs.jiggle_strength;
  liveFrame.tuning.naturalMode = prefs.natural_mode;
  currentAdapter?.setJiggleStrength?.(prefs.jiggle_strength);
  bridge.invoke("save_studio_prefs", { prefs });
}
for (const id of ["sl-expr-str", "sl-lip-str", "sl-jiggle-str", "chk-natural"]) {
  document.getElementById(id).addEventListener("input", pushStudioTuning);
  document.getElementById(id).addEventListener("change", pushStudioTuning);
}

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
  document.getElementById("tts-select").value = data.tts_backend || "sapi";
  document.getElementById("sl-rate").value = data.tts_rate ?? 1;
  document.getElementById("val-rate").textContent = `${(data.tts_rate ?? 1) >= 0 ? "+" : ""}${data.tts_rate ?? 1}`;
}

document.getElementById("speaker-select").addEventListener("change", (ev) => bridge.invoke("set_speaker", { name: ev.target.value }));
document.getElementById("tts-select").addEventListener("change", (ev) => bridge.invoke("set_tts_backend", { backend: ev.target.value }));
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
  const txt = "Hello! My voice, lips, and talking pose are synced in Rust and WebView2!";
  appendBubble("ai", txt, "fun");
  bridge.invoke("speak_preview", { text: txt });
});
document.getElementById("btn-reload-env").addEventListener("click", async () => {
  const info = await bridge.invoke("reload_env", {});
  updateApiBadge(info);
});

function updateApiBadge(info) {
  const badge = document.getElementById("api-badge");
  const envSt = document.getElementById("env-status");
  if (info?.has_key) {
    badge.textContent = `● ${info.model} connected`;
    badge.className = "sub-status ok";
    envSt.textContent = `Key: ${info.masked_key} (${info.model})`;
  } else {
    badge.textContent = "● Offline preview (add GEMINI_API_KEY in .env)";
    badge.className = "sub-status warn";
    envSt.textContent = "Missing GEMINI_API_KEY in .env";
  }
}

// Replaceable Models Drawer + Drag & Drop
async function refreshModelsPanel() {
  const list = await bridge.invoke("list_assets", {});
  const host = document.getElementById("model-list");
  host.innerHTML = "";
  for (const m of (list?.models || [])) {
    const b = document.createElement("button");
    b.className = "btn";
    b.style.textAlign = "left";
    b.textContent = `${m.name} (${m.kind})`;
    b.addEventListener("click", () => loadAvatarUrl(m.url, m.name));
    host.appendChild(b);
  }
}
document.getElementById("btn-pick-model").addEventListener("click", async () => {
  const picked = await bridge.invoke("pick_avatar_file", {});
  if (picked?.url) await loadAvatarUrl(picked.url, picked.name);
});
document.getElementById("btn-pick-vrma").addEventListener("click", async () => {
  const picked = await bridge.invoke("import_pose_dialog", {});
  if (picked?.kind === "vrma" && picked.pose) {
    talkingPoseRaw = picked.pose;
    currentAdapter?.setTalkingPoseObj?.(picked.pose);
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
  if (low.endsWith(".vrma")) {
    const res = await bridge.invoke("parse_vrma_bytes", { name: file.name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
    if (res?.pose) { talkingPoseRaw = res.pose; currentAdapter?.setTalkingPoseObj?.(res.pose); }
    return;
  }
  const objUrl = URL.createObjectURL(file);
  await loadAvatarUrl(objUrl, file.name);
});

// Animation loop
let lastRenderMs = 0;
let lastTickMs = performance.now();
function animate(nowMs) {
  requestAnimationFrame(animate);
  const busy = Boolean(renderCtx.manualPoseDeg || renderCtx.manualExpressions || liveFrame.speaking || listening || liveFrame.appState === "thinking");
  const minInterval = 1000 / Math.max(8, busy ? targetFps : idleFps);
  if (nowMs - lastRenderMs < minInterval) return;

  const dt = Math.min(0.05, Math.max(0.008, (nowMs - lastTickMs) * 0.001));
  lastTickMs = nowMs;
  lastRenderMs = nowMs;

  try {
    if (currentAdapter) {
      currentAdapter.applyFrame(liveFrame, nowMs * 0.001, dt, renderCtx);
    }
    if (controls.enabled) controls.update();
    renderer.render(scene, camera);
  } catch (err) {
    setStatus("Render err: " + (err?.message || err), "error");
    bridge.notifyError("animate: " + (err?.message || err));
  }
}

// Bootstrap
async function boot() {
  buildBoneList();
  syncBoneSliders();
  buildExpressionUI();
  appendWelcome();

  await bridge.connect();
  bridge.onFrame(updateLiveFrame);
  bridge.onEvent("aura://chat-message", (m) => appendBubble(m.role || "ai", m.text || "", m.emotion || "", m.segments || null));
  bridge.onEvent("aura://status", (st) => { listening = Boolean(st.listening); });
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
        document.getElementById("sl-expr-str").value = Math.round((sp.expression_strength ?? 0.55) * 100);
        document.getElementById("sl-lip-str").value = Math.round((sp.lipsync_strength ?? 0.62) * 100);
        document.getElementById("sl-jiggle-str").value = Math.round((sp.jiggle_strength ?? 1.25) * 100);
        document.getElementById("chk-natural").checked = sp.natural_mode !== false;
        pushStudioTuning();
      }
      talkingPoseRaw = init.talking_pose || null;
      await refreshAudioPanel(false);
      await loadAvatarUrl(init.model_url, init.model_name || "akira.vrm");
    }
  } else {
    const qp = new URLSearchParams(window.location.search);
    if (qp.get("cam")) applyCameraMode(qp.get("cam"));
    if (qp.get("talk_pose")) {
      try { talkingPoseRaw = await (await fetch(qp.get("talk_pose"))).json(); } catch {}
    }
    await loadAvatarUrl(qp.get("model") || "../assets/models/akira.vrm", "akira.vrm");
  }

  requestAnimationFrame(animate);
}

boot();
