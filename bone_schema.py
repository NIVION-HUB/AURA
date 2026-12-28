"""Canonical fixed 22-bone humanoid schema (matching Shapeweld VRM Poser) and VRMPose JSON tools."""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Any, Dict, List, Tuple


# Exact 22 fixed humanoid bones & anatomical rotation limits (degrees [min, max] for X, Y, Z).
BONE_GROUPS: List[Tuple[str, List[Dict[str, Any]]]] = [
    (
        "Body",
        [
            {"id": "hips",       "label": "Hips",        "lim": [[-35, 35], [-45, 45], [-25, 25]]},
            {"id": "spine",      "label": "Spine",       "lim": [[-25, 35], [-30, 30], [-20, 20]]},
            {"id": "chest",      "label": "Chest",       "lim": [[-20, 30], [-25, 25], [-18, 18]]},
            {"id": "upperChest", "label": "Upper chest", "lim": [[-18, 25], [-20, 20], [-15, 15]]},
            {"id": "neck",       "label": "Neck",        "lim": [[-30, 35], [-45, 45], [-25, 25]]},
            {"id": "head",       "label": "Head",        "lim": [[-32, 35], [-55, 55], [-28, 28]]},
        ],
    ),
    (
        "Left arm",
        [
            {"id": "leftShoulder", "label": "L shoulder",  "lim": [[-20, 20], [-20, 20], [-28, 20]]},
            {"id": "leftUpperArm", "label": "L upper arm", "lim": [[-95, 75], [-60, 60], [-85, 92]]},
            {"id": "leftLowerArm", "label": "L forearm",   "lim": [[-60, 45], [-85, 95], [-145, 20]]},
            {"id": "leftHand",     "label": "L hand",      "lim": [[-50, 50], [-40, 40], [-45, 45]]},
        ],
    ),
    (
        "Right arm",
        [
            {"id": "rightShoulder", "label": "R shoulder",  "lim": [[-20, 20], [-20, 20], [-20, 28]]},
            {"id": "rightUpperArm", "label": "R upper arm", "lim": [[-95, 75], [-60, 60], [-92, 85]]},
            {"id": "rightLowerArm", "label": "R forearm",   "lim": [[-60, 45], [-95, 85], [-20, 145]]},
            {"id": "rightHand",     "label": "R hand",      "lim": [[-50, 50], [-40, 40], [-45, 45]]},
        ],
    ),
    (
        "Left leg",
        [
            {"id": "leftUpperLeg", "label": "L thigh", "lim": [[-95, 45], [-40, 40], [-35, 35]]},
            {"id": "leftLowerLeg", "label": "L shin",  "lim": [[-10, 120], [-15, 15], [-10, 10]]},
            {"id": "leftFoot",     "label": "L foot",  "lim": [[-40, 45], [-25, 25], [-20, 20]]},
            {"id": "leftToes",     "label": "L toes",  "lim": [[-35, 35], [-10, 10], [-10, 10]]},
        ],
    ),
    (
        "Right leg",
        [
            {"id": "rightUpperLeg", "label": "R thigh", "lim": [[-95, 45], [-40, 40], [-35, 35]]},
            {"id": "rightLowerLeg", "label": "R shin",  "lim": [[-10, 120], [-15, 15], [-10, 10]]},
            {"id": "rightFoot",     "label": "R foot",  "lim": [[-40, 45], [-25, 25], [-20, 20]]},
            {"id": "rightToes",     "label": "R toes",  "lim": [[-35, 35], [-10, 10], [-10, 10]]},
        ],
    ),
]

BONE_BY_ID: Dict[str, Dict[str, Any]] = {
    item["id"]: item for _grp, items in BONE_GROUPS for item in items
}
FIXED_BONE_IDS: Tuple[str, ...] = tuple(BONE_BY_ID.keys())

LIP_SYNC_VISEMES: List[Tuple[str, str]] = [
    ("aa", "A (aa)"),
    ("ih", "I (ih)"),
    ("ou", "U (ou)"),
    ("ee", "E (ee)"),
    ("oh", "O (oh)"),
]

EXPRESSION_GROUPS: List[Tuple[str, List[Tuple[str, str]]]] = [
    (
        "EXPRESSIONS",
        [
            ("neutral", "Neutral"),
            ("happy", "Happy (Joy)"),
            ("relaxed", "Relaxed (Fun)"),
            ("sad", "Sad (Sorrow)"),
            ("angry", "Angry"),
            ("Surprised", "Surprised"),
            ("Extra", "Extra"),
        ],
    ),
    (
        "BLINK",
        [
            ("blink", "Blink"),
            ("blinkLeft", "Blink L"),
            ("blinkRight", "Blink R"),
        ],
    ),
    (
        "LIP SYNC",
        LIP_SYNC_VISEMES,
    ),
]

EXPRESSION_SLIDERS: List[Tuple[str, str]] = [
    item for _grp, items in EXPRESSION_GROUPS for item in items
]

# Natural resting base pose in degrees (exact 22 fixed bones, arms lowered naturally).
REST_POSE_DEG: Dict[str, List[float]] = {
    "leftUpperArm":  [2.5, 0.0, 71.0],
    "rightUpperArm": [2.5, 0.0, -71.0],
    "leftLowerArm":  [0.0, 9.0, 4.5],
    "rightLowerArm": [0.0, -9.0, -4.5],
    "leftHand":      [0.0, 0.0, 2.0],
    "rightHand":     [0.0, 0.0, -2.0],
}


def clamp_bone_deg(bone_id: str, xyz_deg: List[float] | Tuple[float, float, float]) -> List[float]:
    spec = BONE_BY_ID.get(bone_id)
    if not spec:
        return [0.0, 0.0, 0.0]
    lims = spec["lim"]
    out: List[float] = []
    for i in range(3):
        val = float(xyz_deg[i]) if i < len(xyz_deg) else 0.0
        out.append(round(max(float(lims[i][0]), min(float(lims[i][1]), val)), 2))
    return out


def euler_xyz_deg_to_quat(xyz_deg: List[float]) -> List[float]:
    """Convert Three.js intrinsic XYZ Euler angles (degrees) to [x, y, z, w] quaternion."""
    rx, ry, rz = (math.radians(float(xyz_deg[0])), math.radians(float(xyz_deg[1])), math.radians(float(xyz_deg[2])))
    c1, c2, c3 = math.cos(rx / 2.0), math.cos(ry / 2.0), math.cos(rz / 2.0)
    s1, s2, s3 = math.sin(rx / 2.0), math.sin(ry / 2.0), math.sin(rz / 2.0)
    x = s1 * c2 * c3 + c1 * s2 * s3
    y = c1 * s2 * c3 - s1 * c2 * s3
    z = c1 * c2 * s3 + s1 * s2 * c3
    w = c1 * c2 * c3 - s1 * s2 * s3
    return [round(x, 6), round(y, 6), round(z, 6), round(w, 6)]


def quat_to_euler_xyz_deg(q: List[float]) -> List[float]:
    """Convert [x, y, z, w] quaternion to Three.js intrinsic XYZ Euler degrees."""
    x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
    norm = math.sqrt(x * x + y * y + z * z + w * w)
    if norm > 1e-8:
        x, y, z, w = x / norm, y / norm, z / norm, w / norm

    # Rotation matrix matching Three.js Euler XYZ order.
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z

    m02 = 2.0 * (xz + wy)
    m12 = 2.0 * (yz - wx)
    m22 = 1.0 - 2.0 * (xx + yy)
    m01 = 2.0 * (xy - wz)
    m00 = 1.0 - 2.0 * (yy + zz)

    sy = max(-1.0, min(1.0, m02))
    ey = math.asin(sy)
    if abs(m02) < 0.9999999:
        ex = math.atan2(-m12, m22)
        ez = math.atan2(-m01, m00)
    else:
        m21 = 2.0 * (yz + wx)
        m11 = 1.0 - 2.0 * (xx + zz)
        ex = math.atan2(m21, m11)
        ez = 0.0
    return [round(math.degrees(ex), 2), round(math.degrees(ey), 2), round(math.degrees(ez), 2)]


def export_vrm_pose_json(pose_deg: Dict[str, List[float]], out_path: Path) -> Dict[str, Any]:
    """Export pose using standard @pixiv/three-vrm VRMPose quaternion JSON schema."""
    payload: Dict[str, Any] = {}
    for bone_id in FIXED_BONE_IDS:
        vals = clamp_bone_deg(bone_id, pose_deg.get(bone_id, [0.0, 0.0, 0.0]))
        if any(abs(v) > 0.01 for v in vals):
            payload[bone_id] = {"rotation": euler_xyz_deg_to_quat(vals)}
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def import_vrm_pose_json(raw_data: Dict[str, Any]) -> Dict[str, List[float]]:
    """Import either VRMPose quaternion JSON ({bone: {rotation: [x,y,z,w]}}) or degree JSON ({bone: [x,y,z]})."""
    pose_deg: Dict[str, List[float]] = {bid: [0.0, 0.0, 0.0] for bid in FIXED_BONE_IDS}
    if not isinstance(raw_data, dict):
        return pose_deg
    for bone_id in FIXED_BONE_IDS:
        entry = raw_data.get(bone_id)
        if entry is None:
            continue
        if isinstance(entry, dict) and isinstance(entry.get("rotation"), (list, tuple)) and len(entry["rotation"]) == 4:
            pose_deg[bone_id] = clamp_bone_deg(bone_id, quat_to_euler_xyz_deg(list(entry["rotation"])))
        elif isinstance(entry, dict) and isinstance(entry.get("deg"), (list, tuple)) and len(entry["deg"]) == 3:
            pose_deg[bone_id] = clamp_bone_deg(bone_id, list(entry["deg"]))
        elif isinstance(entry, (list, tuple)) and len(entry) == 3:
            pose_deg[bone_id] = clamp_bone_deg(bone_id, list(entry))
    return pose_deg


def load_vrma_pose_quats(vrma_path: Path, for_vrm0: bool = True) -> Dict[str, List[float]]:
    """Decode first-frame normalized bone quaternions [x, y, z, w] from a .vrma (VRMC_vrm_animation) file."""
    raw = Path(vrma_path).read_bytes()
    if len(raw) < 20:
        return {}
    magic, _ver, _total_len = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF":
        raise ValueError(f"Not a valid GLB/VRMA file: {vrma_path}")

    jlen, jtype = struct.unpack_from("<I4s", raw, 12)
    if jtype != b"JSON":
        raise ValueError("Missing JSON chunk in VRMA")
    gltf = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bin_off = 20 + jlen
    blen, _btype = struct.unpack_from("<I4s", raw, bin_off)
    bin_data = raw[bin_off + 8 : bin_off + 8 + blen]

    def _read_vec4_first(acc_idx: int) -> List[float]:
        acc = gltf["accessors"][acc_idx]
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        q = list(struct.unpack_from("<4f", bin_data, off))
        return q

    ext = (gltf.get("extensions") or {}).get("VRMC_vrm_animation") or {}
    hb = ((ext.get("humanoid") or {}).get("humanBones")) or {}
    node_to_bone = {int(v["node"]): k for k, v in hb.items() if isinstance(v, dict) and "node" in v}

    anims = gltf.get("animations") or []
    if not anims:
        return {}
    anim = anims[0]
    samplers = anim.get("samplers") or []
    out: Dict[str, List[float]] = {}
    for ch in anim.get("channels") or []:
        tgt = ch.get("target") or {}
        if tgt.get("path") != "rotation":
            continue
        bone_id = node_to_bone.get(int(tgt.get("node", -1)))
        if bone_id not in FIXED_BONE_IDS:
            continue
        samp = samplers[int(ch["sampler"])]
        qx, qy, qz, qw = _read_vec4_first(int(samp["output"]))
        # VRM 0.x rotated 180 deg around Y (VRMUtils.rotateVRM0) flips X and Z quaternion components.
        if for_vrm0:
            qx, qz = -qx, -qz
        out[bone_id] = [round(qx, 6), round(qy, 6), round(qz, 6), round(qw, 6)]
    return out

