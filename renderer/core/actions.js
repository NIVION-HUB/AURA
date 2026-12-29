// Fixed 22-bone keyframed pose library (matching VRM Poser hierarchy) + degree clamps.
// Verified on VRM 0.x (after VRMUtils.rotateVRM0):
//   - Left side (+X, viewer's right):  +Z lowers DOWN, -Z raises UP.
//   - Right side (-X, viewer's left): -Z lowers DOWN, +Z raises UP.

export const FIXED_BONE_LIMITS = {
  hips:          [[-35, 35], [-45, 45], [-25, 25]],
  spine:         [[-25, 35], [-30, 30], [-20, 20]],
  chest:         [[-20, 30], [-25, 25], [-18, 18]],
  upperChest:    [[-18, 25], [-20, 20], [-15, 15]],
  neck:          [[-30, 35], [-45, 45], [-25, 25]],
  head:          [[-32, 35], [-55, 55], [-28, 28]],
  leftShoulder:  [[-20, 20], [-20, 20], [-28, 20]],
  leftUpperArm:  [[-95, 75], [-60, 60], [-85, 92]],
  leftLowerArm:  [[-60, 45], [-85, 95], [-145, 20]],
  leftHand:      [[-50, 50], [-40, 40], [-45, 45]],
  rightShoulder: [[-20, 20], [-20, 20], [-20, 28]],
  rightUpperArm: [[-95, 75], [-60, 60], [-92, 85]],
  rightLowerArm: [[-60, 45], [-95, 85], [-20, 145]],
  rightHand:     [[-50, 50], [-40, 40], [-45, 45]],
  leftUpperLeg:  [[-95, 45], [-40, 40], [-35, 35]],
  leftLowerLeg:  [[-10, 120], [-15, 15], [-10, 10]],
  leftFoot:      [[-40, 45], [-25, 25], [-20, 20]],
  leftToes:      [[-35, 35], [-10, 10], [-10, 10]],
  rightUpperLeg: [[-95, 45], [-40, 40], [-35, 35]],
  rightLowerLeg: [[-10, 120], [-15, 15], [-10, 10]],
  rightFoot:     [[-40, 45], [-25, 25], [-20, 20]],
  rightToes:     [[-35, 35], [-10, 10], [-10, 10]],
};

export const BONE_GROUPS = [
  ["Body", [
    { id: "hips", label: "Hips" }, { id: "spine", label: "Spine" },
    { id: "chest", label: "Chest" }, { id: "upperChest", label: "Upper chest" },
    { id: "neck", label: "Neck" }, { id: "head", label: "Head" },
  ]],
  ["Left arm", [
    { id: "leftShoulder", label: "L shoulder" }, { id: "leftUpperArm", label: "L upper arm" },
    { id: "leftLowerArm", label: "L forearm" }, { id: "leftHand", label: "L hand" },
  ]],
  ["Right arm", [
    { id: "rightShoulder", label: "R shoulder" }, { id: "rightUpperArm", label: "R upper arm" },
    { id: "rightLowerArm", label: "R forearm" }, { id: "rightHand", label: "R hand" },
  ]],
  ["Left leg", [
    { id: "leftUpperLeg", label: "L thigh" }, { id: "leftLowerLeg", label: "L shin" },
    { id: "leftFoot", label: "L foot" }, { id: "leftToes", label: "L toes" },
  ]],
  ["Right leg", [
    { id: "rightUpperLeg", label: "R thigh" }, { id: "rightLowerLeg", label: "R shin" },
    { id: "rightFoot", label: "R foot" }, { id: "rightToes", label: "R toes" },
  ]],
];

export const FIXED_BONE_IDS = Object.keys(FIXED_BONE_LIMITS);
export const DEG2RAD = Math.PI / 180;

export const BASE_REST_DEG = {
  hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], upperChest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
  leftShoulder: [0, 0, 0], leftUpperArm: [2.5, 0, 71], leftLowerArm: [0, 9, 4.5], leftHand: [0, 0, 2],
  rightShoulder: [0, 0, 0], rightUpperArm: [2.5, 0, -71], rightLowerArm: [0, -9, -4.5], rightHand: [0, 0, -2],
  leftUpperLeg: [0, 0, 0], leftLowerLeg: [0, 0, 0], leftFoot: [0, 0, 0], leftToes: [0, 0, 0],
  rightUpperLeg: [0, 0, 0], rightLowerLeg: [0, 0, 0], rightFoot: [0, 0, 0], rightToes: [0, 0, 0],
};

export const POSE_LIBRARY_DEG = {
  idle: {
    duration: 4.2, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], upperChest: [0, 0, 0], head: [0, 0, 0], leftUpperArm: [2.5, 0, 71], rightUpperArm: [2.5, 0, -71] } },
      { t: 0.5, pose: { spine: [0.8, 0, 0.4], chest: [1.3, 0, 0], upperChest: [0.9, 0, 0], head: [-1.0, 0, 0.6], leftUpperArm: [2.5, 0, 69.5], rightUpperArm: [2.5, 0, -69.5] } },
      { t: 1.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], upperChest: [0, 0, 0], head: [0, 0, 0], leftUpperArm: [2.5, 0, 71], rightUpperArm: [2.5, 0, -71] } },
    ],
  },
  talk_active: {
    duration: 2.8, loop: true,
    keys: [
      { t: 0.0, pose: { head: [0, 0, 0], spine: [0.5, 0, 0], rightUpperArm: [-5, -4, -64], rightLowerArm: [-12, 16, 14], leftUpperArm: [-4, 4, 66], leftLowerArm: [-10, -14, -12] } },
      { t: 0.35, pose: { head: [2.5, 2.5, 1.5], spine: [1.2, 0, 0], rightUpperArm: [-10, -6, -60], rightLowerArm: [-18, 22, 22], leftUpperArm: [-6, 4, 64], leftLowerArm: [-14, -18, -16] } },
      { t: 0.7, pose: { head: [-1, -2, -1.2], spine: [0.8, 0, 0], rightUpperArm: [-6, -4, -65], rightLowerArm: [-12, 14, 15], leftUpperArm: [-9, 6, 61], leftLowerArm: [-18, -22, -20] } },
      { t: 1.0, pose: { head: [0, 0, 0], spine: [0.5, 0, 0], rightUpperArm: [-5, -4, -64], rightLowerArm: [-12, 16, 14], leftUpperArm: [-4, 4, 66], leftLowerArm: [-10, -14, -12] } },
    ],
  },
  wave: {
    duration: 1.6, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, -1.5], head: [0, -2.5, 4.0], rightShoulder: [0, 0, 3.5], rightUpperArm: [-12, 6, -4], rightLowerArm: [-10, 10, 112], rightHand: [0, 0, -12] } },
      { t: 0.5, pose: { spine: [0, 0, -1.5], head: [0, -2.5, 4.5], rightShoulder: [0, 0, 3.5], rightUpperArm: [-12, 6, -4], rightLowerArm: [-10, 10, 130], rightHand: [0, 0, 14] } },
      { t: 1.0, pose: { spine: [0, 0, -1.5], head: [0, -2.5, 4.0], rightShoulder: [0, 0, 3.5], rightUpperArm: [-12, 6, -4], rightLowerArm: [-10, 10, 112], rightHand: [0, 0, -12] } },
    ],
  },
  nod: {
    duration: 1.3, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [-1, 0, 0] } },
      { t: 0.35, pose: { spine: [1.5, 0, 0], neck: [3.5, 0, 0], head: [9.5, 0, 0] } },
      { t: 0.7, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [-1, 0, 0] } },
      { t: 1.0, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0] } },
    ],
  },
  shake_head: {
    duration: 1.6, loop: true,
    keys: [
      { t: 0.0, pose: { neck: [0, 0, 0], head: [1, 0, 0] } },
      { t: 0.25, pose: { neck: [0, -3.5, 0], head: [1, -11, 0] } },
      { t: 0.75, pose: { neck: [0, 3.5, 0], head: [1, 11, 0] } },
      { t: 1.0, pose: { neck: [0, 0, 0], head: [1, 0, 0] } },
    ],
  },
  think: {
    duration: 3.6, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [1, 0, 0], head: [-3, 3, 6.5], rightShoulder: [0, 0, 2.5], rightUpperArm: [-22, 0, -72], rightLowerArm: [0, -20, 134], rightHand: [5, 6, 4] } },
      { t: 0.5, pose: { spine: [1.6, 0, 0], head: [-4, 4, 7.5], rightShoulder: [0, 0, 2.5], rightUpperArm: [-24, 0, -72], rightLowerArm: [0, -20, 138], rightHand: [6, 6, 5] } },
      { t: 1.0, pose: { spine: [1, 0, 0], head: [-3, 3, 6.5], rightShoulder: [0, 0, 2.5], rightUpperArm: [-22, 0, -72], rightLowerArm: [0, -20, 134], rightHand: [5, 6, 4] } },
    ],
  },
  celebrate: {
    duration: 1.4, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-2.5, 0, 0], chest: [-2, 0, 0], head: [-2, 0, 2], leftShoulder: [0, 0, -5], rightShoulder: [0, 0, 5], leftUpperArm: [-12, 4, -24], rightUpperArm: [-12, -4, 24], leftLowerArm: [-10, 14, -36], rightLowerArm: [-10, -14, 36] } },
      { t: 0.5, pose: { spine: [-3, 0, 0], chest: [-2.5, 0, 0], head: [-4, 0, -2], leftShoulder: [0, 0, -6], rightShoulder: [0, 0, 6], leftUpperArm: [-12, 4, -32], rightUpperArm: [-12, -4, 32], leftLowerArm: [-10, 14, -42], rightLowerArm: [-10, -14, 42] } },
      { t: 1.0, pose: { spine: [-2.5, 0, 0], chest: [-2, 0, 0], head: [-2, 0, 2], leftShoulder: [0, 0, -5], rightShoulder: [0, 0, 5], leftUpperArm: [-12, 4, -24], rightUpperArm: [-12, -4, 24], leftLowerArm: [-10, 14, -36], rightLowerArm: [-10, -14, 36] } },
    ],
  },
  shrug: {
    duration: 2.2, loop: true,
    keys: [
      { t: 0.0, pose: { head: [0, 0, 5.5], leftShoulder: [0, 0, -7], rightShoulder: [0, 0, 7], leftUpperArm: [-4, 8, 56], rightUpperArm: [-4, -8, -56], leftLowerArm: [-8, 32, -28], rightLowerArm: [-8, -32, 28], leftHand: [6, 0, -10], rightHand: [6, 0, 10] } },
      { t: 0.5, pose: { head: [0, 0, 7], leftShoulder: [0, 0, -10], rightShoulder: [0, 0, 10], leftUpperArm: [-5, 8, 53], rightUpperArm: [-5, -8, -53], leftLowerArm: [-8, 36, -33], rightLowerArm: [-8, -36, 33], leftHand: [8, 0, -12], rightHand: [8, 0, 12] } },
      { t: 1.0, pose: { head: [0, 0, 5.5], leftShoulder: [0, 0, -7], rightShoulder: [0, 0, 7], leftUpperArm: [-4, 8, 56], rightUpperArm: [-4, -8, -56], leftLowerArm: [-8, 32, -28], rightLowerArm: [-8, -32, 28], leftHand: [6, 0, -10], rightHand: [6, 0, 10] } },
    ],
  },
  bow: {
    duration: 2.4, loop: false,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0] } },
      { t: 0.45, pose: { spine: [12, 0, 0], chest: [8, 0, 0], neck: [6, 0, 0], head: [7, 0, 0], leftUpperArm: [4, 0, 73], rightUpperArm: [4, 0, -73] } },
      { t: 0.75, pose: { spine: [12, 0, 0], chest: [8, 0, 0], neck: [6, 0, 0], head: [7, 0, 0], leftUpperArm: [4, 0, 73], rightUpperArm: [4, 0, -73] } },
      { t: 1.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0] } },
    ],
  },
  lean_in: {
    duration: 3.0, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [3.5, 0, 0], chest: [2.2, 0, 0], head: [-2.5, 0, 1.8], leftUpperArm: [-2, 5, 67], rightUpperArm: [-2, -5, -67] } },
      { t: 0.5, pose: { spine: [4.2, 0, 0], chest: [2.8, 0, 0], head: [-3.0, 0, -1.8], leftUpperArm: [-2, 5, 67], rightUpperArm: [-2, -5, -67] } },
      { t: 1.0, pose: { spine: [3.5, 0, 0], chest: [2.2, 0, 0], head: [-2.5, 0, 1.8], leftUpperArm: [-2, 5, 67], rightUpperArm: [-2, -5, -67] } },
    ],
  },
  tilt_curious: {
    duration: 2.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 1.2], neck: [0, 0, -2.5], head: [-1.5, 0, -8.5] } },
      { t: 0.5, pose: { spine: [0, 0, 1.5], neck: [0, 0, -3.0], head: [-2.0, 0, -10.5] } },
      { t: 1.0, pose: { spine: [0, 0, 1.2], neck: [0, 0, -2.5], head: [-1.5, 0, -8.5] } },
    ],
  },
  sigh: {
    duration: 2.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [2.5, 0, 0], head: [5, 0, 2], leftShoulder: [0, 0, 2.5], rightShoulder: [0, 0, -2.5] } },
      { t: 0.55, pose: { spine: [4.5, 0, 0], head: [8.5, 0, 2], leftShoulder: [0, 0, 4.5], rightShoulder: [0, 0, -4.5] } },
      { t: 1.0, pose: { spine: [2.5, 0, 0], head: [5, 0, 2], leftShoulder: [0, 0, 2.5], rightShoulder: [0, 0, -2.5] } },
    ],
  },
  point: {
    duration: 2.4, loop: true,
    keys: [
      { t: 0.0, pose: { head: [-1, 0, 0], rightUpperArm: [-44, 12, -46], rightLowerArm: [-12, 22, 26], rightHand: [-4, 0, 2] } },
      { t: 0.5, pose: { head: [-1, 0, 0], rightUpperArm: [-46, 12, -44], rightLowerArm: [-12, 22, 30], rightHand: [-4, 0, 4] } },
      { t: 1.0, pose: { head: [-1, 0, 0], rightUpperArm: [-44, 12, -46], rightLowerArm: [-12, 22, 26], rightHand: [-4, 0, 2] } },
    ],
  },
};

export function clampDeg(boneId, idx, val) {
  const lim = FIXED_BONE_LIMITS[boneId]?.[idx];
  if (!lim) return val;
  return Math.max(lim[0], Math.min(lim[1], val));
}

function easeInOut(u) {
  return u * u * (3 - 2 * u);
}

export function poseDegToRad(degMap, deltaMap = null, signZ = 1) {
  const out = {};
  for (const boneId of FIXED_BONE_IDS) {
    const base = BASE_REST_DEG[boneId];
    const src = degMap?.[boneId] || base;
    const d = deltaMap?.[boneId];
    const dx = d ? Number(d[0] || 0) : 0;
    const dy = d ? Number(d[1] || 0) : 0;
    const dz = d ? Number(d[2] || 0) : 0;
    // Note: VRM 1.0 has inverted arm Z vs VRM 0.x normalized bones; signZ handles both cleanly!
    const zSign = (signZ < 0 && (boneId.includes("Arm") || boneId.includes("Shoulder") || boneId.includes("Hand"))) ? -1 : 1;
    out[boneId] = {
      x: clampDeg(boneId, 0, Number(src[0] || 0) + dx) * DEG2RAD,
      y: clampDeg(boneId, 1, Number(src[1] || 0) + dy) * DEG2RAD,
      z: clampDeg(boneId, 2, Number(src[2] || 0) + dz) * zSign * DEG2RAD,
    };
  }
  return out;
}

export function evaluateActionPose(action, t, amp = 0, intensity = 0.55, signZ = 1, deltaMap = null) {
  const track = POSE_LIBRARY_DEG[action] || POSE_LIBRARY_DEG.idle;
  const dur = Math.max(0.4, track.duration || 2.0);
  const u = track.loop ? ((t % dur) / dur) : Math.min(1.0, t / dur);
  const keys = track.keys;

  let k0 = keys[0];
  let k1 = keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (u >= keys[i].t && u <= keys[i + 1].t) {
      k0 = keys[i];
      k1 = keys[i + 1];
      break;
    }
  }
  const span = Math.max(1e-4, k1.t - k0.t);
  const alpha = easeInOut(Math.max(0, Math.min(1, (u - k0.t) / span)));
  const blendScale = action === "idle" ? 1.0 : Math.max(0.35, Math.min(1.0, intensity + 0.25));

  const degOut = {};
  for (const boneId of FIXED_BONE_IDS) {
    const base = BASE_REST_DEG[boneId];
    const p0 = k0.pose[boneId] || base;
    const p1 = k1.pose[boneId] || base;
    const raw = [
      p0[0] + (p1[0] - p0[0]) * alpha,
      p0[1] + (p1[1] - p0[1]) * alpha,
      p0[2] + (p1[2] - p0[2]) * alpha,
    ];
    degOut[boneId] = [
      base[0] + (raw[0] - base[0]) * blendScale,
      base[1] + (raw[1] - base[1]) * blendScale,
      base[2] + (raw[2] - base[2]) * blendScale,
    ];
  }
  if (amp > 0.05 && action !== "bow") {
    degOut.head[0] += Math.min(3.5, amp * 3.8);
  }
  return poseDegToRad(degOut, deltaMap, signZ);
}
