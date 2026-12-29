"""Prepare ZeroEGGS expressive style-conditioned BVH + WAV datasets for cute/calm/happy talking motion."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

from .prepare_beat2 import read_wav_mono
from .smplx_to_vrm22 import FIXED_BONES_22, clamp_vrm22_deg, extract_audio_features_27d

ZEROEGGS_STYLE_MAP: Dict[str, Tuple[int, float, float]] = {
    "neutral": (0, 0.0, 0.35),
    "agreement": (1, 0.45, 0.55),
    "happy": (2, 0.80, 0.70),
    "relaxed": (3, 0.25, 0.25),
    "sad": (4, -0.65, 0.25),
    "sneaky": (1, 0.35, 0.50),
    "speech": (0, 0.15, 0.45),
}

BVH_ALIAS_MAP: Dict[str, str] = {
    "hips": "hips",
    "spine": "spine",
    "spine1": "chest",
    "spine2": "upperChest",
    "neck": "neck",
    "head": "head",
    "leftshoulder": "leftShoulder",
    "leftarm": "leftUpperArm",
    "leftforearm": "leftLowerArm",
    "lefthand": "leftHand",
    "rightshoulder": "rightShoulder",
    "rightarm": "rightUpperArm",
    "rightforearm": "rightLowerArm",
    "righthand": "rightHand",
    "leftupleg": "leftUpperLeg",
    "leftleg": "leftLowerLeg",
    "leftfoot": "leftFoot",
    "lefttoebase": "leftToes",
    "rightupleg": "rightUpperLeg",
    "rightleg": "rightLowerLeg",
    "rightfoot": "rightFoot",
    "righttoebase": "rightToes",
}


def parse_bvh_rotations(bvh_path: Path) -> Tuple[float, np.ndarray]:
    """Parse BVH joint hierarchy rotation channels into [T, 22, 3] degrees."""
    lines = bvh_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    stack: List[str] = []
    channels: List[Tuple[str, str]] = []
    in_motion = False
    frame_time = 1.0 / 30.0
    motion_rows: List[List[float]] = []

    for raw in lines:
        s = raw.strip()
        if not s:
            continue
        if s == "MOTION":
            in_motion = True
            continue
        if not in_motion:
            toks = s.split()
            if toks[0] in ("ROOT", "JOINT") and len(toks) > 1:
                stack.append(toks[1].lower())
            elif toks[0] == "End":
                stack.append("endsite")
            elif toks[0] == "}":
                if stack:
                    stack.pop()
            elif toks[0] == "CHANNELS":
                cnt = int(toks[1])
                jname = stack[-1] if stack else ""
                for ch in toks[2 : 2 + cnt]:
                    channels.append((jname, ch))
        else:
            if s.startswith("Frames:"):
                continue
            if s.startswith("Frame Time:"):
                frame_time = float(s.split(":")[-1].strip())
                continue
            vals = [float(v) for v in s.split()]
            if len(vals) == len(channels):
                motion_rows.append(vals)

    t = len(motion_rows)
    out = np.zeros((max(t, 1), 22, 3), dtype=np.float32)
    b_idx = {name: i for i, name in enumerate(FIXED_BONES_22)}
    ax_idx = {"Xrotation": 0, "Yrotation": 1, "Zrotation": 2}
    mat = np.array(motion_rows, dtype=np.float32) if t else np.zeros((1, len(channels)), dtype=np.float32)

    for col, (jname, cname) in enumerate(channels):
        vrm_name = BVH_ALIAS_MAP.get(jname)
        if vrm_name and cname in ax_idx:
            out[:, b_idx[vrm_name], ax_idx[cname]] = mat[:, col]
    return frame_time, clamp_vrm22_deg(out)


def infer_style(stem: str) -> Tuple[int, float, float]:
    low = stem.lower()
    for key, val in ZEROEGGS_STYLE_MAP.items():
        if key in low:
            return val
    return (1, 0.2, 0.45)


def prepare_zeroeggs_dir(src_dir: Path, out_dir: Path, target_fps: float = 30.0) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = []
    for bvh in sorted(src_dir.rglob("*.bvh")):
        wav = bvh.with_suffix(".wav")
        if not wav.exists():
            continue
        ft, bones = parse_bvh_rotations(bvh)
        src_fps = 1.0 / max(ft, 1e-4)
        if abs(src_fps - target_fps) > 1.0:
            step = max(1, int(round(src_fps / target_fps)))
            bones = bones[::step]
        style_id, val, aro = infer_style(bvh.stem)
        pcm, sr = read_wav_mono(wav)
        feats = extract_audio_features_27d(pcm, sample_rate=sr, fps=target_fps, valence=val, arousal=aro)
        n = min(len(bones), len(feats))
        if n < 45:
            continue
        out_npz = out_dir / f"ze_{bvh.stem}.npz"
        np.savez_compressed(
            out_npz,
            audio=feats[:n],
            bones_deg=bones[:n],
            style_id=np.int64(style_id),
        )
        manifest.append({"file": out_npz.name, "frames": int(n), "style_id": style_id})

    man = out_dir / "manifest_zeroeggs.json"
    man.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return man


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input-dir", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    args = p.parse_args()
    print("Prepared ZeroEGGS manifest:", prepare_zeroeggs_dir(args.input_dir, args.out_dir))
