// Fixed 22-bone + 30-finger keyframed situation/animation library + Shapeweld-style Pose-It presets.
// Verified on VRM 0.x (after VRMUtils.rotateVRM0):
//   - Left side (+X, viewer's right):  +Z lowers DOWN, -Z raises UP; +Y bends forearm FORWARD/IN, -Z bends forearm UP/IN.
//   - Right side (-X, viewer's left): -Z lowers DOWN, +Z raises UP; -Y bends forearm FORWARD/IN, +Z bends forearm UP/IN.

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
  leftHand:      [[-50, 50], [-45, 45], [-45, 45]],
  rightShoulder: [[-20, 20], [-20, 20], [-20, 28]],
  rightUpperArm: [[-95, 75], [-60, 60], [-92, 85]],
  rightLowerArm: [[-60, 45], [-95, 85], [-20, 145]],
  rightHand:     [[-50, 50], [-45, 45], [-45, 45]],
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

export const FINGER_BONE_IDS = [
  "leftThumbMetacarpal", "leftThumbProximal", "leftThumbDistal",
  "leftIndexProximal", "leftIndexIntermediate", "leftIndexDistal",
  "leftMiddleProximal", "leftMiddleIntermediate", "leftMiddleDistal",
  "leftRingProximal", "leftRingIntermediate", "leftRingDistal",
  "leftLittleProximal", "leftLittleIntermediate", "leftLittleDistal",
  "rightThumbMetacarpal", "rightThumbProximal", "rightThumbDistal",
  "rightIndexProximal", "rightIndexIntermediate", "rightIndexDistal",
  "rightMiddleProximal", "rightMiddleIntermediate", "rightMiddleDistal",
  "rightRingProximal", "rightRingIntermediate", "rightRingDistal",
  "rightLittleProximal", "rightLittleIntermediate", "rightLittleDistal",
];

export const FIXED_BONE_IDS = Object.keys(FIXED_BONE_LIMITS);
export const DEG2RAD = Math.PI / 180;

// Grounded natural standing baseline (arms relaxed close to sides with gentle elbow curve)
export const BASE_REST_DEG = {
  hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], upperChest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
  leftShoulder: [0, 0, 1.5], leftUpperArm: [-6, 2, 70], leftLowerArm: [0, -18, 12], leftHand: [6, 0, 0],
  rightShoulder: [0, 0, -1.5], rightUpperArm: [-6, -2, -70], rightLowerArm: [0, 18, -12], rightHand: [6, 0, 0],
  leftUpperLeg: [0, 0, 0], leftLowerLeg: [0, 0, 0], leftFoot: [0, 0, 0], leftToes: [0, 0, 0],
  rightUpperLeg: [0, 0, 0], rightLowerLeg: [0, 0, 0], rightFoot: [0, 0, 0], rightToes: [0, 0, 0],
};

// Studio Hand / Finger Pose Library (0..1 per-finger curl + spread)
export const HAND_PRESETS = {
  relaxed:   { label: "Relaxed",   curl: 0.34, spread: 0.08, thumb: 0.25, index: 0.24, middle: 0.33, ring: 0.42, little: 0.50 },
  open:      { label: "Open Palm", curl: 0.14, spread: 0.22, thumb: 0.10, index: 0.08, middle: 0.12, ring: 0.17, little: 0.22 },
  present:   { label: "Present",   curl: 0.15, spread: 0.14, thumb: 0.16, index: 0.08, middle: 0.11, ring: 0.16, little: 0.21 },
  point:     { label: "Point",     curl: 0.85, spread: 0.04, thumb: 0.62, index: 0.03, middle: 0.86, ring: 0.90, little: 0.92 },
  peace:     { label: "Peace",     curl: 0.88, spread: 0.40, thumb: 0.72, index: 0.02, middle: 0.04, ring: 0.88, little: 0.90, vSpread: true },
  fist:      { label: "Fist",      curl: 0.90, spread: 0.00, thumb: 0.72, index: 0.88, middle: 0.92, ring: 0.92, little: 0.92 },
  thumbs_up: { label: "Thumbs Up", curl: 0.88, spread: 0.04, thumb: 0.00, index: 0.85, middle: 0.90, ring: 0.90, little: 0.92 },
  wave:      { label: "Wave",      curl: 0.10, spread: 0.28, thumb: 0.10, index: 0.05, middle: 0.06, ring: 0.10, little: 0.14 },
  shy:       { label: "Coy Soft",  curl: 0.46, spread: 0.02, thumb: 0.34, index: 0.38, middle: 0.46, ring: 0.52, little: 0.58 },
};

export function evaluateHandBonesRad(side, presetOrCfg, signZ = 1) {
  const isLeft = side === "left";
  const cfg = typeof presetOrCfg === "string" ? (HAND_PRESETS[presetOrCfg] || HAND_PRESETS.relaxed) : (presetOrCfg || HAND_PRESETS.relaxed);
  // Verified on VRM 0.x normalized rig: palm faces -Y, so +Z (left) and -Z (right) curl fingers DOWN into palm.
  const zSign = (isLeft ? 1 : -1) * (signZ < 0 ? -1 : 1);
  const ySide = isLeft ? 1 : -1;

  const baseCurl = Number(cfg.curl ?? 0.34);
  const sp = Number(cfg.spread ?? 0.08);
  const th = Number(cfg.thumb ?? baseCurl * 0.75);
  const idx = Number(cfg.index ?? baseCurl * 0.75);
  const mid = Number(cfg.middle ?? baseCurl * 0.95);
  const rng = Number(cfg.ring ?? Math.min(1, baseCurl * 1.1));
  const lit = Number(cfg.little ?? Math.min(1, baseCurl * 1.2));

  const prefix = isLeft ? "left" : "right";
  const out = {};

  // Thumb folds cleanly inward (+Y left / -Y right toward palm center) and down into palm (+Z left / -Z right)
  out[`${prefix}ThumbMetacarpal`] = { x: (zSign * (4 + th * 8)) * DEG2RAD, y: (ySide * (10 + th * 18)) * DEG2RAD, z: (zSign * (8 + th * 10)) * DEG2RAD };
  out[`${prefix}ThumbProximal`]   = { x: 0,                                 y: (ySide * (6 + th * 14)) * DEG2RAD,  z: (zSign * (6 + th * 16)) * DEG2RAD };
  out[`${prefix}ThumbDistal`]     = { x: 0,                                 y: (ySide * (th * 8)) * DEG2RAD,       z: (zSign * (th * 24)) * DEG2RAD };

  const fingerEntries = [
    ["Index",  idx, cfg.vSpread ? -12 : sp * 12],
    ["Middle", mid, cfg.vSpread ? 10 : sp * 2],
    ["Ring",   rng, -sp * 6],
    ["Little", lit, -sp * 14],
  ];
  for (const [fn, c, sDeg] of fingerEntries) {
    out[`${prefix}${fn}Proximal`]     = { x: 0, y: (ySide * sDeg) * DEG2RAD, z: (zSign * c * 74) * DEG2RAD };
    out[`${prefix}${fn}Intermediate`] = { x: 0, y: 0,                       z: (zSign * c * 84) * DEG2RAD };
    out[`${prefix}${fn}Distal`]       = { x: 0, y: 0,                       z: (zSign * c * 52) * DEG2RAD };
  }
  return out;
}

export function getActionHandConfig(action, t = 0) {
  switch (action) {
    case "wave":
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.wave };
    case "point":
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.point };
    case "peace_pose":
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.peace };
    case "present":
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.present };
    case "celebrate":
      return { left: HAND_PRESETS.wave, right: HAND_PRESETS.wave };
    case "shrug":
      return { left: HAND_PRESETS.open, right: HAND_PRESETS.open };
    case "surprised_pose":
      return { left: HAND_PRESETS.open, right: HAND_PRESETS.open };
    case "shy_pose":
      return { left: HAND_PRESETS.shy, right: HAND_PRESETS.shy };
    case "think":
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.shy };
    case "talk_active": {
      const cyc = (t % 6.4) / 6.4;
      return {
        left:  cyc > 0.45 && cyc < 0.88 ? HAND_PRESETS.present : HAND_PRESETS.relaxed,
        right: cyc < 0.48 || cyc > 0.72 ? HAND_PRESETS.present : HAND_PRESETS.relaxed,
      };
    }
    case "hands_hips":
    case "arms_crossed":
    case "hands_behind":
    case "bow":
    case "focused":
    case "lean_in":
    default:
      return { left: HAND_PRESETS.relaxed, right: HAND_PRESETS.relaxed };
  }
}

export const POSE_LIBRARY_DEG = {
  idle: {
    duration: 5.2, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, 0, 1.0], spine: [-0.6, 0, -0.5], chest: [-0.8, 0, 0], upperChest: [-0.5, 0, 0], head: [1.0, 1.0, 0.8], leftUpperArm: [-6, 2, 70], leftLowerArm: [0, -18, 12], leftHand: [6, 0, 0], rightUpperArm: [-6, -2, -70], rightLowerArm: [0, 18, -12], rightHand: [6, 0, 0], leftUpperLeg: [0, 0, -1.0], rightUpperLeg: [0, 0, -1.0] } },
      { t: 0.5, pose: { hips: [0, 0, -1.0], spine: [-1.4, 0, 0.5], chest: [-1.8, 0, 0], upperChest: [-1.1, 0, 0], head: [1.8, -1.2, -0.8], leftUpperArm: [-5, 2, 69], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0], rightUpperArm: [-5, -2, -69], rightLowerArm: [0, 22, -10], rightHand: [8, 0, 0], leftUpperLeg: [0, 0, 1.0], rightUpperLeg: [0, 0, 1.0] } },
      { t: 1.0, pose: { hips: [0, 0, 1.0], spine: [-0.6, 0, -0.5], chest: [-0.8, 0, 0], upperChest: [-0.5, 0, 0], head: [1.0, 1.0, 0.8], leftUpperArm: [-6, 2, 70], leftLowerArm: [0, -18, 12], leftHand: [6, 0, 0], rightUpperArm: [-6, -2, -70], rightLowerArm: [0, 18, -12], rightHand: [6, 0, 0], leftUpperLeg: [0, 0, -1.0], rightUpperLeg: [0, 0, -1.0] } },
    ],
  },
  // Solver-verified conversational presenter cycle (rightUpperArm +X=fwd, rightLowerArm +Y=flex, rightHand +X=palm up)
  talk_active: {
    duration: 6.4, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, -1.2, 1.2], spine: [-1.0, -2.0, -0.6], chest: [-0.8, -2.2, 0], head: [-1.2, 2.5, 1.6], rightUpperArm: [4, -2, -70], rightLowerArm: [0, 80, 4], rightHand: [38, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -28, 10], leftHand: [10, 0, 0] } },
      { t: 0.28, pose: { hips: [0, 0, -0.5], spine: [-0.5, 0, 0.4], chest: [-0.5, 0.5, 0.4], head: [1.0, -1.0, -1.5], rightUpperArm: [2, -2, -70], rightLowerArm: [0, 74, 2], rightHand: [36, 0, 2], leftUpperArm: [2, 2, 70], leftLowerArm: [0, -74, -2], leftHand: [36, 0, -2] } },
      { t: 0.56, pose: { hips: [0, 1.2, -1.2], spine: [-1.0, 2.2, 0.6], chest: [-0.8, 2.4, 0], head: [-1.5, -2.6, -1.8], rightUpperArm: [-4, 0, -72], rightLowerArm: [0, 28, -10], rightHand: [10, 0, 0], leftUpperArm: [4, 2, 70], leftLowerArm: [0, -80, -4], leftHand: [38, 0, -4] } },
      { t: 0.80, pose: { hips: [0, 0, 0.8], spine: [-1.2, -1.0, 0], chest: [-0.8, -1.0, 0], head: [-1.8, 1.4, 1.2], rightUpperArm: [0, 0, -72], rightLowerArm: [0, 68, 0], rightHand: [32, 0, 0], leftUpperArm: [0, 0, 72], leftLowerArm: [0, -42, 4], leftHand: [20, 0, 0] } },
      { t: 1.0, pose: { hips: [0, -1.2, 1.2], spine: [-1.0, -2.0, -0.6], chest: [-0.8, -2.2, 0], head: [-1.2, 2.5, 1.6], rightUpperArm: [4, -2, -70], rightLowerArm: [0, 80, 4], rightHand: [38, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -28, 10], leftHand: [10, 0, 0] } },
    ],
  },
  present: {
    duration: 3.4, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-1.2, -3.5, 0], chest: [-1.0, -4.0, 0], head: [-0.8, 4.0, 1.8], rightUpperArm: [20, -12, -64], rightLowerArm: [0, 72, -8], rightHand: [36, 5, 6], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -56, 18], leftHand: [24, 0, -6] } },
      { t: 0.5, pose: { spine: [-1.8, -2.5, 0], chest: [-1.4, -3.0, 0], head: [-1.5, 2.5, 2.5], rightUpperArm: [24, -14, -62], rightLowerArm: [0, 66, -10], rightHand: [38, 5, 6], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -52, 16], leftHand: [22, 0, -4] } },
      { t: 1.0, pose: { spine: [-1.2, -3.5, 0], chest: [-1.0, -4.0, 0], head: [-0.8, 4.0, 1.8], rightUpperArm: [20, -12, -64], rightLowerArm: [0, 72, -8], rightHand: [36, 5, 6], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -56, 18], leftHand: [24, 0, -6] } },
    ],
  },
  wave: {
    duration: 1.6, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, 0, -1.5], spine: [0, 0, -1.5], head: [0, -2.5, 4.0], rightShoulder: [0, 0, 3.5], rightUpperArm: [32, 7, -14], rightLowerArm: [0, 102, 34], rightHand: [-12, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0] } },
      { t: 0.5, pose: { hips: [0, 0, -1.5], spine: [0, 0, -1.5], head: [0, -2.5, 4.8], rightShoulder: [0, 0, 3.5], rightUpperArm: [32, 7, -4], rightLowerArm: [0, 102, 42], rightHand: [-12, 0, 18], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0] } },
      { t: 1.0, pose: { hips: [0, 0, -1.5], spine: [0, 0, -1.5], head: [0, -2.5, 4.0], rightShoulder: [0, 0, 3.5], rightUpperArm: [32, 7, -14], rightLowerArm: [0, 102, 34], rightHand: [-12, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0] } },
    ],
  },
  nod: {
    duration: 1.4, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [1, 0, 0], rightUpperArm: [2, 0, -71], rightLowerArm: [0, 48, 0], rightHand: [20, 0, 0] } },
      { t: 0.35, pose: { spine: [-1.6, 0, 0], neck: [-3.5, 0, 0], head: [-10.0, 0, 0], rightUpperArm: [4, 0, -70], rightLowerArm: [0, 54, 2], rightHand: [22, 0, 0] } },
      { t: 0.72, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [1, 0, 0], rightUpperArm: [2, 0, -71], rightLowerArm: [0, 48, 0], rightHand: [20, 0, 0] } },
      { t: 1.0, pose: { spine: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], rightUpperArm: [2, 0, -71], rightLowerArm: [0, 48, 0], rightHand: [20, 0, 0] } },
    ],
  },
  shake_head: {
    duration: 1.7, loop: true,
    keys: [
      { t: 0.0, pose: { neck: [0, 0, 0], head: [-1, 0, 0], leftUpperArm: [2, 0, 71], leftLowerArm: [0, -48, 0], leftHand: [20, 0, 0] } },
      { t: 0.25, pose: { neck: [0, -3.5, 0], head: [-1, -10.5, 0], leftUpperArm: [4, 0, 70], leftLowerArm: [0, -52, -2], leftHand: [22, 0, 0] } },
      { t: 0.75, pose: { neck: [0, 3.5, 0], head: [-1, 10.5, 0], leftUpperArm: [4, 0, 70], leftLowerArm: [0, -52, -2], leftHand: [22, 0, 0] } },
      { t: 1.0, pose: { neck: [0, 0, 0], head: [-1, 0, 0], leftUpperArm: [2, 0, 71], leftLowerArm: [0, -48, 0], leftHand: [20, 0, 0] } },
    ],
  },
  think: {
    duration: 3.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-1.0, 0, 0], head: [2.5, 3.5, 6.2], rightShoulder: [0, 0, 2.0], rightUpperArm: [30, 11, -72], rightLowerArm: [0, 118, 0], rightHand: [24, 10, 12], leftUpperArm: [2, 8, 68], leftLowerArm: [0, -68, 22], leftHand: [28, 0, 14] } },
      { t: 0.5, pose: { spine: [-1.6, 0, 0], head: [3.5, 4.5, 7.5], rightShoulder: [0, 0, 2.0], rightUpperArm: [31, 11, -71], rightLowerArm: [0, 120, 2], rightHand: [24, 10, 12], leftUpperArm: [2, 8, 68], leftLowerArm: [0, -66, 20], leftHand: [28, 0, 14] } },
      { t: 1.0, pose: { spine: [-1.0, 0, 0], head: [2.5, 3.5, 6.2], rightShoulder: [0, 0, 2.0], rightUpperArm: [30, 11, -72], rightLowerArm: [0, 118, 0], rightHand: [24, 10, 12], leftUpperArm: [2, 8, 68], leftLowerArm: [0, -68, 22], leftHand: [28, 0, 14] } },
    ],
  },
  celebrate: {
    duration: 1.5, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [2.5, 0, 0], chest: [2, 0, 0], head: [2, 0, 2], leftShoulder: [0, 0, -5], rightShoulder: [0, 0, 5], rightUpperArm: [46, 24, -8], rightLowerArm: [0, 82, 38], rightHand: [6, -10, 0], leftUpperArm: [46, -24, 8], leftLowerArm: [0, -82, -38], leftHand: [6, 10, 0] } },
      { t: 0.5, pose: { spine: [3.2, 0, 0], chest: [2.5, 0, 0], head: [4, 0, -2], leftShoulder: [0, 0, -6], rightShoulder: [0, 0, 6], rightUpperArm: [48, 24, -2], rightLowerArm: [0, 76, 44], rightHand: [6, -10, 6], leftUpperArm: [48, -24, 2], leftLowerArm: [0, -76, -44], leftHand: [6, 10, -6] } },
      { t: 1.0, pose: { spine: [2.5, 0, 0], chest: [2, 0, 0], head: [2, 0, 2], leftShoulder: [0, 0, -5], rightShoulder: [0, 0, 5], rightUpperArm: [46, 24, -8], rightLowerArm: [0, 82, 38], rightHand: [6, -10, 0], leftUpperArm: [46, -24, 8], leftLowerArm: [0, -82, -38], leftHand: [6, 10, 0] } },
    ],
  },
  shrug: {
    duration: 2.2, loop: true,
    keys: [
      { t: 0.0, pose: { head: [-1, 0, 5.5], leftShoulder: [0, 0, -7], rightShoulder: [0, 0, 7], rightUpperArm: [-6, 0, -72], rightLowerArm: [-8, 86, 34], rightHand: [54, 0, 8], leftUpperArm: [-6, 0, 72], leftLowerArm: [-8, -86, -34], leftHand: [54, 0, -8] } },
      { t: 0.5, pose: { head: [-1, 0, 7], leftShoulder: [0, 0, -10], rightShoulder: [0, 0, 10], rightUpperArm: [-4, 0, -70], rightLowerArm: [-8, 90, 38], rightHand: [58, 0, 10], leftUpperArm: [-4, 0, 70], leftLowerArm: [-8, -90, -38], leftHand: [58, 0, -10] } },
      { t: 1.0, pose: { head: [-1, 0, 5.5], leftShoulder: [0, 0, -7], rightShoulder: [0, 0, 7], rightUpperArm: [-6, 0, -72], rightLowerArm: [-8, 86, 34], rightHand: [54, 0, 8], leftUpperArm: [-6, 0, 72], leftLowerArm: [-8, -86, -34], leftHand: [54, 0, -8] } },
    ],
  },
  bow: {
    duration: 2.4, loop: false,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], leftUpperArm: [-6, 2, 70], leftLowerArm: [0, -18, 12], leftHand: [6, 0, 0], rightUpperArm: [-6, -2, -70], rightLowerArm: [0, 18, -12], rightHand: [6, 0, 0] } },
      { t: 0.45, pose: { spine: [-14, 0, 0], chest: [-9, 0, 0], neck: [-6, 0, 0], head: [-10, 0, 0], leftUpperArm: [-4, 2, 71], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0], rightUpperArm: [-4, -2, -71], rightLowerArm: [0, 22, -10], rightHand: [8, 0, 0] } },
      { t: 0.75, pose: { spine: [-14, 0, 0], chest: [-9, 0, 0], neck: [-6, 0, 0], head: [-10, 0, 0], leftUpperArm: [-4, 2, 71], leftLowerArm: [0, -22, 10], leftHand: [8, 0, 0], rightUpperArm: [-4, -2, -71], rightLowerArm: [0, 22, -10], rightHand: [8, 0, 0] } },
      { t: 1.0, pose: { spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], leftUpperArm: [-6, 2, 70], leftLowerArm: [0, -18, 12], leftHand: [6, 0, 0], rightUpperArm: [-6, -2, -70], rightLowerArm: [0, 18, -12], rightHand: [6, 0, 0] } },
    ],
  },
  lean_in: {
    duration: 3.2, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-4.0, 0, 0], chest: [-2.4, 0, 0], head: [2.5, 0, 2.2], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -48, 12], leftHand: [18, 0, 0], rightUpperArm: [-2, -2, -72], rightLowerArm: [0, 48, -12], rightHand: [18, 0, 0] } },
      { t: 0.5, pose: { spine: [-4.6, 0, 0], chest: [-2.8, 0, 0], head: [3.0, 0, -2.2], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -46, 10], leftHand: [18, 0, 0], rightUpperArm: [-2, -2, -72], rightLowerArm: [0, 46, -10], rightHand: [18, 0, 0] } },
      { t: 1.0, pose: { spine: [-4.0, 0, 0], chest: [-2.4, 0, 0], head: [2.5, 0, 2.2], leftUpperArm: [-2, 2, 72], leftLowerArm: [0, -48, 12], leftHand: [18, 0, 0], rightUpperArm: [-2, -2, -72], rightLowerArm: [0, 48, -12], rightHand: [18, 0, 0] } },
    ],
  },
  tilt_curious: {
    duration: 2.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, 0, 1.2], neck: [0, 0, -2.5], head: [1.5, 0, -8.5], rightUpperArm: [4, -2, -70], rightLowerArm: [0, 62, 4], rightHand: [26, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 10], leftHand: [10, 0, 0] } },
      { t: 0.5, pose: { spine: [0, 0, 1.6], neck: [0, 0, -3.0], head: [2.0, 0, -10.5], rightUpperArm: [6, -2, -69], rightLowerArm: [0, 66, 6], rightHand: [28, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 10], leftHand: [10, 0, 0] } },
      { t: 1.0, pose: { spine: [0, 0, 1.2], neck: [0, 0, -2.5], head: [1.5, 0, -8.5], rightUpperArm: [4, -2, -70], rightLowerArm: [0, 62, 4], rightHand: [26, 0, 4], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 10], leftHand: [10, 0, 0] } },
    ],
  },
  sigh: {
    duration: 3.0, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-2.2, 0, 0], head: [-4.5, 0, 2], leftShoulder: [0, 0, 2.5], rightShoulder: [0, 0, -2.5], leftUpperArm: [-6, 2, 72], leftLowerArm: [0, -18, 10], leftHand: [8, 0, 0], rightUpperArm: [-6, -2, -72], rightLowerArm: [0, 18, -10], rightHand: [8, 0, 0] } },
      { t: 0.55, pose: { spine: [-4.2, 0, 0], head: [-7.5, 0, 2], leftShoulder: [0, 0, 4.5], rightShoulder: [0, 0, -4.5], leftUpperArm: [-5, 2, 73], leftLowerArm: [0, -20, 8], leftHand: [8, 0, 0], rightUpperArm: [-5, -2, -73], rightLowerArm: [0, 20, -8], rightHand: [8, 0, 0] } },
      { t: 1.0, pose: { spine: [-2.2, 0, 0], head: [-4.5, 0, 2], leftShoulder: [0, 0, 2.5], rightShoulder: [0, 0, -2.5], leftUpperArm: [-6, 2, 72], leftLowerArm: [0, -18, 10], leftHand: [8, 0, 0], rightUpperArm: [-6, -2, -72], rightLowerArm: [0, 18, -10], rightHand: [8, 0, 0] } },
    ],
  },
  point: {
    duration: 2.6, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [0, -2.5, 0], head: [1, 2.5, 0], rightUpperArm: [48, 11, -72], rightLowerArm: [0, 52, -8], rightHand: [12, 0, 0], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -28, 10], leftHand: [10, 0, 0] } },
      { t: 0.5, pose: { spine: [0, -2.5, 0], head: [1, 2.5, 0], rightUpperArm: [50, 11, -70], rightLowerArm: [0, 48, -6], rightHand: [14, 0, 0], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -28, 10], leftHand: [10, 0, 0] } },
      { t: 1.0, pose: { spine: [0, -2.5, 0], head: [1, 2.5, 0], rightUpperArm: [48, 11, -72], rightLowerArm: [0, 52, -8], rightHand: [12, 0, 0], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -28, 10], leftHand: [10, 0, 0] } },
    ],
  },
  shy_pose: {
    duration: 3.4, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, 0, 2.2], spine: [-1.5, 0, -1.2], chest: [-1.0, 0, -0.8], head: [-4.5, -4.5, 6.8], leftShoulder: [0, 0, 3.0], rightShoulder: [0, 0, -3.0], rightUpperArm: [2, 10, -66], rightLowerArm: [0, 74, -28], rightHand: [36, 0, -24], leftUpperArm: [2, -10, 66], leftLowerArm: [0, -74, 28], leftHand: [36, 0, 24] } },
      { t: 0.5, pose: { hips: [0, 0, 2.8], spine: [-2.0, 0, -1.6], chest: [-1.4, 0, -1.0], head: [-5.5, -5.5, 8.0], leftShoulder: [0, 0, 3.5], rightShoulder: [0, 0, -3.5], rightUpperArm: [4, 11, -65], rightLowerArm: [0, 76, -30], rightHand: [38, 0, -24], leftUpperArm: [4, -11, 65], leftLowerArm: [0, -76, 30], leftHand: [38, 0, 24] } },
      { t: 1.0, pose: { hips: [0, 0, 2.2], spine: [-1.5, 0, -1.2], chest: [-1.0, 0, -0.8], head: [-4.5, -4.5, 6.8], leftShoulder: [0, 0, 3.0], rightShoulder: [0, 0, -3.0], rightUpperArm: [2, 10, -66], rightLowerArm: [0, 74, -28], rightHand: [36, 0, -24], leftUpperArm: [2, -10, 66], leftLowerArm: [0, -74, 28], leftHand: [36, 0, 24] } },
    ],
  },
  surprised_pose: {
    duration: 2.0, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [3.2, 0, 0], chest: [2.5, 0, 0], head: [3.5, 0, 2.0], leftShoulder: [0, 0, -6.0], rightShoulder: [0, 0, 6.0], rightUpperArm: [14, -8, -64], rightLowerArm: [0, 96, 26], rightHand: [10, 10, 12], leftUpperArm: [14, 8, 64], leftLowerArm: [0, -96, -26], leftHand: [10, -10, -12] } },
      { t: 0.5, pose: { spine: [3.8, 0, 0], chest: [3.0, 0, 0], head: [4.2, 0, -1.5], leftShoulder: [0, 0, -7.0], rightShoulder: [0, 0, 7.0], rightUpperArm: [16, -8, -62], rightLowerArm: [0, 98, 28], rightHand: [12, 10, 12], leftUpperArm: [16, 8, 62], leftLowerArm: [0, -98, -28], leftHand: [12, -10, -12] } },
      { t: 1.0, pose: { spine: [3.2, 0, 0], chest: [2.5, 0, 0], head: [3.5, 0, 2.0], leftShoulder: [0, 0, -6.0], rightShoulder: [0, 0, 6.0], rightUpperArm: [14, -8, -64], rightLowerArm: [0, 96, 26], rightHand: [10, 10, 12], leftUpperArm: [14, 8, 64], leftLowerArm: [0, -96, -26], leftHand: [10, -10, -12] } },
    ],
  },
  focused: {
    duration: 4.0, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-2.0, 0, 0], chest: [-1.2, 0, 0], head: [-3.0, -2.0, -1.5], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -32, 10], leftHand: [12, 0, 0], rightUpperArm: [8, 2, -70], rightLowerArm: [0, 76, 6], rightHand: [26, 0, 0] } },
      { t: 0.5, pose: { spine: [-2.4, 0, 0], chest: [-1.5, 0, 0], head: [-2.2, 2.5, 1.5], leftUpperArm: [-2, 0, 71], leftLowerArm: [0, -38, 10], leftHand: [14, 0, 0], rightUpperArm: [10, 2, -69], rightLowerArm: [0, 80, 8], rightHand: [28, 0, 0] } },
      { t: 1.0, pose: { spine: [-2.0, 0, 0], chest: [-1.2, 0, 0], head: [-3.0, -2.0, -1.5], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -32, 10], leftHand: [12, 0, 0], rightUpperArm: [8, 2, -70], rightLowerArm: [0, 76, 6], rightHand: [26, 0, 0] } },
    ],
  },
  hands_hips: {
    duration: 3.6, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, 0, 2.5], spine: [1.5, 0, -1.5], head: [1, 2, 2.5], rightUpperArm: [-22, 0, -54], rightLowerArm: [-12, 64, -28], rightHand: [36, 0, 6], leftUpperArm: [-22, 0, 54], leftLowerArm: [-12, -64, 28], leftHand: [36, 0, -6] } },
      { t: 0.5, pose: { hips: [0, 0, 3.0], spine: [1.8, 0, -1.8], head: [1.5, 2.5, 3.0], rightUpperArm: [-22, 0, -53], rightLowerArm: [-12, 66, -28], rightHand: [36, 0, 6], leftUpperArm: [-22, 0, 53], leftLowerArm: [-12, -66, 28], leftHand: [36, 0, -6] } },
      { t: 1.0, pose: { hips: [0, 0, 2.5], spine: [1.5, 0, -1.5], head: [1, 2, 2.5], rightUpperArm: [-22, 0, -54], rightLowerArm: [-12, 64, -28], rightHand: [36, 0, 6], leftUpperArm: [-22, 0, 54], leftLowerArm: [-12, -64, 28], leftHand: [36, 0, -6] } },
    ],
  },
  arms_crossed: {
    duration: 3.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [-0.5, 0, 0], chest: [-0.5, 0, 0], head: [0, -2, -2], rightUpperArm: [20, 22, -82], rightLowerArm: [-16, 82, -22], rightHand: [0, 5, 0], leftUpperArm: [14, -26, 86], leftLowerArm: [-12, -76, 30], leftHand: [0, -5, 0] } },
      { t: 0.5, pose: { spine: [-1.0, 0, 0], chest: [-1.0, 0, 0], head: [-0.5, -2.5, -2.5], rightUpperArm: [20, 22, -82], rightLowerArm: [-16, 82, -22], rightHand: [0, 5, 0], leftUpperArm: [14, -26, 86], leftLowerArm: [-12, -76, 30], leftHand: [0, -5, 0] } },
      { t: 1.0, pose: { spine: [-0.5, 0, 0], chest: [-0.5, 0, 0], head: [0, -2, -2], rightUpperArm: [20, 22, -82], rightLowerArm: [-16, 82, -22], rightHand: [0, 5, 0], leftUpperArm: [14, -26, 86], leftLowerArm: [-12, -76, 30], leftHand: [0, -5, 0] } },
    ],
  },
  hands_behind: {
    duration: 3.8, loop: true,
    keys: [
      { t: 0.0, pose: { spine: [1.5, 0, 0], chest: [1.5, 0, 0], head: [1, 0, 3.0], rightUpperArm: [-40, 0, -72], rightLowerArm: [-8, 44, -28], rightHand: [36, -20, -24], leftUpperArm: [-40, 0, 72], leftLowerArm: [-8, -44, 28], leftHand: [36, 20, 24] } },
      { t: 0.5, pose: { spine: [1.0, 0, 0], chest: [1.0, 0, 0], head: [1.5, 1.5, 3.8], rightUpperArm: [-40, 0, -72], rightLowerArm: [-8, 46, -28], rightHand: [36, -20, -24], leftUpperArm: [-40, 0, 72], leftLowerArm: [-8, -46, 28], leftHand: [36, 20, 24] } },
      { t: 1.0, pose: { spine: [1.5, 0, 0], chest: [1.5, 0, 0], head: [1, 0, 3.0], rightUpperArm: [-40, 0, -72], rightLowerArm: [-8, 44, -28], rightHand: [36, -20, -24], leftUpperArm: [-40, 0, 72], leftLowerArm: [-8, -44, 28], leftHand: [36, 20, 24] } },
    ],
  },
  peace_pose: {
    duration: 2.8, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0, 0, 2.0], spine: [0, -2, -1], head: [-1, 3, 6], rightUpperArm: [32, -5, -56], rightLowerArm: [12, 118, 8], rightHand: [-36, 0, 18], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 8], leftHand: [8, 0, 0] } },
      { t: 0.5, pose: { hips: [0, 0, 2.4], spine: [0, -2, -1], head: [-1.5, 3.5, 7], rightUpperArm: [34, -5, -55], rightLowerArm: [12, 118, 10], rightHand: [-36, 0, 18], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 8], leftHand: [8, 0, 0] } },
      { t: 1.0, pose: { hips: [0, 0, 2.0], spine: [0, -2, -1], head: [-1, 3, 6], rightUpperArm: [32, -5, -56], rightLowerArm: [12, 118, 8], rightHand: [-36, 0, 18], leftUpperArm: [-4, 0, 72], leftLowerArm: [0, -24, 8], leftHand: [8, 0, 0] } },
    ],
  },
  t_pose: {
    duration: 1.0, loop: true,
    keys: [
      { t: 0.0, pose: { hips: [0,0,0], spine: [0,0,0], chest: [0,0,0], upperChest: [0,0,0], neck: [0,0,0], head: [0,0,0], leftShoulder: [0,0,0], leftUpperArm: [0,0,0], leftLowerArm: [0,0,0], leftHand: [0,0,0], rightShoulder: [0,0,0], rightUpperArm: [0,0,0], rightLowerArm: [0,0,0], rightHand: [0,0,0] } },
      { t: 1.0, pose: { hips: [0,0,0], spine: [0,0,0], chest: [0,0,0], upperChest: [0,0,0], neck: [0,0,0], head: [0,0,0], leftShoulder: [0,0,0], leftUpperArm: [0,0,0], leftLowerArm: [0,0,0], leftHand: [0,0,0], rightShoulder: [0,0,0], rightUpperArm: [0,0,0], rightLowerArm: [0,0,0], rightHand: [0,0,0] } },
    ],
  },
};

export const POSE_PRESET_GROUPS = [
  ["Situations", [
    { id: "idle", label: "Relaxed Idle" },
    { id: "talk_active", label: "Conversational" },
    { id: "lean_in", label: "Listening" },
    { id: "think", label: "Thinking" },
    { id: "present", label: "Presenting" },
    { id: "point", label: "Pointing" },
    { id: "wave", label: "Wave Greet" },
    { id: "celebrate", label: "Celebrate" },
    { id: "shrug", label: "Shrug / Unsure" },
    { id: "bow", label: "Bow / Sorry" },
    { id: "shy_pose", label: "Shy / Coy" },
    { id: "surprised_pose", label: "Surprised" },
    { id: "sigh", label: "Sad / Sigh" },
    { id: "focused", label: "Focused Work" },
  ]],
  ["Pose It Stances", [
    { id: "peace_pose", label: "Peace Sign" },
    { id: "hands_hips", label: "Hands on Hips" },
    { id: "arms_crossed", label: "Arms Crossed" },
    { id: "hands_behind", label: "Hands Behind" },
    { id: "nod", label: "Agree / Nod" },
    { id: "shake_head", label: "Disagree Shake" },
    { id: "tilt_curious", label: "Curious Tilt" },
    { id: "t_pose", label: "T-Pose Rest" },
  ]],
];

export const SITUATION_CATALOG = [
  { key: "idle", label: "Idle / Resting", defaultAnim: "idle" },
  { key: "listening", label: "Listening (Mic Active)", defaultAnim: "lean_in" },
  { key: "thinking", label: "Thinking / Reasoning", defaultAnim: "think" },
  { key: "talk_active", label: "Normal Speaking", defaultAnim: "talk_active" },
  { key: "present", label: "Explaining / Presenting", defaultAnim: "present" },
  { key: "wave", label: "Greeting / Farewell", defaultAnim: "wave" },
  { key: "celebrate", label: "Happy / Celebrate", defaultAnim: "celebrate" },
  { key: "shy_pose", label: "Shy / Flattered", defaultAnim: "shy_pose" },
  { key: "surprised_pose", label: "Surprised / Amazed", defaultAnim: "surprised_pose" },
  { key: "sigh", label: "Sad / Empathetic", defaultAnim: "sigh" },
  { key: "bow", label: "Thankful / Apologetic", defaultAnim: "bow" },
  { key: "shrug", label: "Unsure / Question", defaultAnim: "shrug" },
  { key: "focused", label: "Working / AKIRA Task", defaultAnim: "focused" },
];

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
    const zSign = (signZ < 0 && (boneId.includes("Arm") || boneId.includes("Shoulder") || boneId.includes("Hand"))) ? -1 : 1;
    out[boneId] = {
      x: clampDeg(boneId, 0, Number(src[0] || 0) + dx) * DEG2RAD,
      y: clampDeg(boneId, 1, Number(src[1] || 0) + dy) * DEG2RAD,
      z: clampDeg(boneId, 2, Number(src[2] || 0) + dz) * zSign * DEG2RAD,
    };
  }
  return out;
}

export function evaluateActionPoseDeg(action, t = 0, intensity = 0.72) {
  const track = POSE_LIBRARY_DEG[action] || POSE_LIBRARY_DEG.idle;
  const dur = Math.max(0.4, track.duration || 2.0);
  const u = track.loop ? (((t % dur) + dur) % dur / dur) : Math.min(1.0, Math.max(0, t / dur));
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
  // Keep solved anatomical bone targets crisp across poses; subtle emotion amplitude comes from live motion engine deltas.
  const blendScale = 1.0;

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
    degOut[boneId] = action === "t_pose"
      ? raw
      : [
          base[0] + (raw[0] - base[0]) * blendScale,
          base[1] + (raw[1] - base[1]) * blendScale,
          base[2] + (raw[2] - base[2]) * blendScale,
        ];
  }
  return degOut;
}

export function evaluateActionPose(action, t, _amp = 0, intensity = 0.72, signZ = 1, deltaMap = null) {
  const degOut = evaluateActionPoseDeg(action, t, intensity);
  return poseDegToRad(degOut, deltaMap, signZ);
}
