"""Prepare BEAT2 (SMPL-X .npz + .wav) conversational gesture datasets for Colab GPU training."""

from __future__ import annotations

import argparse
import json
import wave
from pathlib import Path
from typing import List

import numpy as np

from .smplx_to_vrm22 import extract_audio_features_27d, smplx_poses_to_vrm22_deg


def read_wav_mono(wav_path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    dtype = np.int16 if sw == 2 else np.int32
    arr = np.frombuffer(raw, dtype=dtype).astype(np.float32) / float(2 ** (8 * sw - 1))
    if ch > 1:
        arr = arr.reshape(-1, ch).mean(axis=1)
    return arr, sr


def prepare_directory(beat2_dir: Path, out_dir: Path, fps: float = 30.0) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_files = sorted(beat2_dir.rglob("*.npz"))
    manifest: List[dict] = []

    for npz_path in npz_files:
        wav_cand = npz_path.with_suffix(".wav")
        if not wav_cand.exists():
            alt = beat2_dir / "wave16k" / f"{npz_path.stem}.wav"
            wav_cand = alt if alt.exists() else wav_cand
        if not wav_cand.exists():
            continue

        data = np.load(npz_path, allow_pickle=True)
        if "poses" not in data:
            continue
        poses = smplx_poses_to_vrm22_deg(data["poses"])
        src_fps = float(data["mocap_frame_rate"]) if "mocap_frame_rate" in data else fps
        if abs(src_fps - fps) > 1.0:
            step = max(1, int(round(src_fps / fps)))
            poses = poses[::step]

        pcm, sr = read_wav_mono(wav_cand)
        feats = extract_audio_features_27d(pcm, sample_rate=sr, fps=fps)
        n = min(len(poses), len(feats))
        if n < 45:
            continue

        out_npz = out_dir / f"{npz_path.stem}.npz"
        np.savez_compressed(
            out_npz,
            audio=feats[:n].astype(np.float32),
            bones_deg=poses[:n].astype(np.float32),
            style_id=np.int64(0),
        )
        manifest.append({"file": out_npz.name, "frames": int(n), "style_id": 0})

    man_path = out_dir / "manifest.json"
    man_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return man_path


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input-dir", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    args = p.parse_args()
    print("Prepared BEAT2 manifest:", prepare_directory(args.input_dir, args.out_dir))
