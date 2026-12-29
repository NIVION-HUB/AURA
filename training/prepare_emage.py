"""Prepare EMAGE / TalkSHOW (SMPL-X + FLAME facial expression + WAV) shards for CausalMotionNet v2."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List

import numpy as np

from .prepare_beat2 import read_wav_mono
from .smplx_to_vrm22 import extract_audio_features_27d, smplx_poses_to_vrm22_deg


def flame_exp_to_face16(expressions: np.ndarray) -> np.ndarray:
    """Project FLAME / ARKit facial expression vectors into AURA's 16 micro-face channels."""
    arr = np.asarray(expressions, dtype=np.float32)
    t = arr.shape[0]
    out = np.zeros((t, 16), dtype=np.float32)
    cols = min(14, arr.shape[1]) if arr.ndim == 2 else 0
    if cols > 0:
        # Smooth bounded sigmoid projection of leading FLAME affect components onto brow/cheek/eye channels
        out[:, :cols] = 1.0 / (1.0 + np.exp(-np.clip(arr[:, :cols], -4.0, 4.0)))
    return out


def prepare_emage_dir(src_dir: Path, out_dir: Path, fps: float = 30.0) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest: List[dict] = []

    for npz_path in sorted(src_dir.rglob("*.npz")):
        wav = npz_path.with_suffix(".wav")
        if not wav.exists():
            continue
        data = np.load(npz_path, allow_pickle=True)
        if "poses" not in data:
            continue
        bones = smplx_poses_to_vrm22_deg(data["poses"])
        face = flame_exp_to_face16(data["expressions"]) if "expressions" in data else np.zeros((len(bones), 16), dtype=np.float32)

        src_fps = float(data["mocap_frame_rate"]) if "mocap_frame_rate" in data else fps
        if abs(src_fps - fps) > 1.0:
            step = max(1, int(round(src_fps / fps)))
            bones = bones[::step]
            face = face[::step]

        pcm, sr = read_wav_mono(wav)
        feats = extract_audio_features_27d(pcm, sample_rate=sr, fps=fps)
        n = min(len(bones), len(face), len(feats))
        if n < 45:
            continue

        out_npz = out_dir / f"emage_{npz_path.stem}.npz"
        np.savez_compressed(
            out_npz,
            audio=feats[:n].astype(np.float32),
            bones_deg=bones[:n].astype(np.float32),
            face_affect=face[:n].astype(np.float32),
            style_id=np.int64(0),
        )
        manifest.append({"file": out_npz.name, "frames": int(n), "style_id": 0})

    man = out_dir / "manifest_emage.json"
    man.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return man


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input-dir", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    args = p.parse_args()
    print("Prepared EMAGE manifest:", prepare_emage_dir(args.input_dir, args.out_dir))
