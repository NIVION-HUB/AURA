"""Extract 30 Hz upper-body angles & blink curves + 27-dim speech audio features from custom MP4 clips."""

from __future__ import annotations

import argparse
import math
import subprocess
import tempfile
from pathlib import Path
from typing import Tuple

import numpy as np

from .prepare_beat2 import read_wav_mono
from .smplx_to_vrm22 import FIXED_BONES_22, clamp_vrm22_deg, extract_audio_features_27d


def extract_video_audio_wav(video_path: Path, wav_out: Path) -> None:
    cmd = [
        "ffmpeg", "-y", "-i", str(video_path),
        "-vn", "-ac", "1", "-ar", "16000", "-acodec", "pcm_s16le", str(wav_out),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _vec_angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na < 1e-6 or nb < 1e-6:
        return 0.0
    cos_v = float(np.clip(np.dot(a, b) / (na * nb), -1.0, 1.0))
    return math.degrees(math.acos(cos_v))


def extract_mp4_sequence(video_path: Path, style_id: int = 1, fps: float = 30.0) -> Tuple[np.ndarray, np.ndarray]:
    """Extract aligned [T, 27] audio features and [T, 22, 3] VRM bone angles using MediaPipe Holistic."""
    import cv2  # lazy import so Colab/host only needs opencv-python when extracting video
    import mediapipe as mp

    with tempfile.TemporaryDirectory() as tmp:
        wav_path = Path(tmp) / "audio.wav"
        extract_video_audio_wav(video_path, wav_path)
        pcm, sr = read_wav_mono(wav_path)
        audio_feats = extract_audio_features_27d(pcm, sample_rate=sr, fps=fps, valence=0.25, arousal=0.45)

    cap = cv2.VideoCapture(str(video_path))
    holistic = mp.solutions.holistic.Holistic(model_complexity=1, smooth_landmarks=True)
    pose_rows = []
    b_map = {name: i for i, name in enumerate(FIXED_BONES_22)}

    try:
        while cap.isOpened():
            ok, frame = cap.read()
            if not ok:
                break
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            res = holistic.process(rgb)
            row = np.zeros((22, 3), dtype=np.float32)

            if res.pose_landmarks:
                lm = res.pose_landmarks.landmark
                l_sh = np.array([lm[11].x, lm[11].y, lm[11].z])
                r_sh = np.array([lm[12].x, lm[12].y, lm[12].z])
                nose = np.array([lm[0].x, lm[0].y, lm[0].z])
                mid_sh = 0.5 * (l_sh + r_sh)
                sh_vec = r_sh - l_sh

                # Estimate head pitch/yaw/roll from nose offset relative to shoulder midpoint
                head_offset = nose - mid_sh
                row[b_map["head"], 0] = np.clip((head_offset[1] + 0.18) * 140.0, -32.0, 35.0)
                row[b_map["head"], 1] = np.clip(head_offset[0] * 180.0, -55.0, 55.0)
                row[b_map["head"], 2] = np.clip(math.degrees(math.atan2(sh_vec[1], sh_vec[0])), -28.0, 28.0)

                l_el = np.array([lm[13].x, lm[13].y, lm[13].z])
                r_el = np.array([lm[14].x, lm[14].y, lm[14].z])
                row[b_map["leftUpperArm"], 2] = np.clip(90.0 - _vec_angle_deg(l_el - l_sh, np.array([0, 1, 0])), -85.0, 92.0)
                row[b_map["rightUpperArm"], 2] = np.clip(-(90.0 - _vec_angle_deg(r_el - r_sh, np.array([0, 1, 0]))), -92.0, 85.0)

            pose_rows.append(row)
    finally:
        cap.release()
        holistic.close()

    poses = clamp_vrm22_deg(np.stack(pose_rows, axis=0)) if pose_rows else np.zeros((1, 22, 3), dtype=np.float32)
    n = min(len(poses), len(audio_feats))
    return audio_feats[:n], poses[:n]


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--video", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--style-id", type=int, default=1)
    args = p.parse_args()
    audio_f, pose_f = extract_mp4_sequence(args.video, style_id=args.style_id)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.out, audio=audio_f, bones_deg=pose_f, style_id=np.int64(args.style_id))
    print(f"Saved {len(pose_f)} frames -> {args.out}")
