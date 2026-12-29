"""Extract 30 Hz upper-body angles, ARKit micro-face cues (MEAD/RAVDESS/Custom MP4) & 27-dim audio."""

from __future__ import annotations

import argparse
import math
import subprocess
import tempfile
from pathlib import Path
from typing import Optional, Tuple

import numpy as np

from .prepare_beat2 import read_wav_mono
from .smplx_to_vrm22 import FIXED_BONES_22, clamp_vrm22_deg, extract_audio_features_27d

ARKIT_14_NAMES = (
    "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
    "cheekSquintLeft", "cheekSquintRight",
    "eyeSquintLeft", "eyeSquintRight",
    "eyeWideLeft", "eyeWideRight",
    "mouthSmileLeft", "noseSneerLeft", "jawForward",
    "mouthPressLeft", "cheekPuff",
)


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


def extract_mp4_sequence(
    video_path: Path,
    style_id: int = 1,
    fps: float = 30.0,
    face_landmarker_task: Optional[Path] = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extract [T, 27] audio features, [T, 22, 3] VRM bone angles, and [T, 16] ARKit micro-face affect."""
    import cv2
    import mediapipe as mp

    with tempfile.TemporaryDirectory() as tmp:
        wav_path = Path(tmp) / "audio.wav"
        extract_video_audio_wav(video_path, wav_path)
        pcm, sr = read_wav_mono(wav_path)
        audio_feats = extract_audio_features_27d(pcm, sample_rate=sr, fps=fps, valence=0.25, arousal=0.45)

    cap = cv2.VideoCapture(str(video_path))
    holistic = mp.solutions.holistic.Holistic(model_complexity=1, smooth_landmarks=True, refine_face_landmarks=True)

    face_landmarker = None
    if face_landmarker_task and face_landmarker_task.exists():
        try:
            BaseOpts = mp.tasks.BaseOptions
            FLOpts = mp.tasks.vision.FaceLandmarkerOptions
            face_landmarker = mp.tasks.vision.FaceLandmarker.create_from_options(
                FLOpts(base_options=BaseOpts(model_asset_path=str(face_landmarker_task)), output_face_blendshapes=True)
            )
        except Exception:
            face_landmarker = None

    pose_rows = []
    face_rows = []
    b_map = {name: i for i, name in enumerate(FIXED_BONES_22)}

    try:
        while cap.isOpened():
            ok, frame = cap.read()
            if not ok:
                break
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            res = holistic.process(rgb)
            row = np.zeros((22, 3), dtype=np.float32)
            frow = np.zeros(16, dtype=np.float32)

            if res.pose_landmarks:
                lm = res.pose_landmarks.landmark
                l_sh = np.array([lm[11].x, lm[11].y, lm[11].z])
                r_sh = np.array([lm[12].x, lm[12].y, lm[12].z])
                nose = np.array([lm[0].x, lm[0].y, lm[0].z])
                mid_sh = 0.5 * (l_sh + r_sh)
                sh_vec = r_sh - l_sh

                head_offset = nose - mid_sh
                row[b_map["head"], 0] = np.clip((head_offset[1] + 0.18) * 140.0, -32.0, 35.0)
                row[b_map["head"], 1] = np.clip(head_offset[0] * 180.0, -55.0, 55.0)
                row[b_map["head"], 2] = np.clip(math.degrees(math.atan2(sh_vec[1], sh_vec[0])), -28.0, 28.0)

                l_el = np.array([lm[13].x, lm[13].y, lm[13].z])
                r_el = np.array([lm[14].x, lm[14].y, lm[14].z])
                row[b_map["leftUpperArm"], 2] = np.clip(90.0 - _vec_angle_deg(l_el - l_sh, np.array([0, 1, 0])), -85.0, 92.0)
                row[b_map["rightUpperArm"], 2] = np.clip(-(90.0 - _vec_angle_deg(r_el - r_sh, np.array([0, 1, 0]))), -92.0, 85.0)

            if face_landmarker is not None:
                mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                fl_res = face_landmarker.detect(mp_img)
                if fl_res.face_blendshapes:
                    bs = {c.category_name: c.score for c in fl_res.face_blendshapes[0]}
                    for idx, cname in enumerate(ARKIT_14_NAMES):
                        frow[idx] = float(bs.get(cname, 0.0))
            elif res.face_landmarks:
                flm = res.face_landmarks.landmark
                # Eyebrow height & eye squint proxies when FaceLandmarker .task file isn't attached
                brow_l = max(0.0, (flm[159].y - flm[65].y) * 8.0)
                brow_r = max(0.0, (flm[386].y - flm[295].y) * 8.0)
                frow[0] = np.clip(0.5 * (brow_l + brow_r), 0.0, 1.0)
                frow[1] = np.clip(brow_l, 0.0, 1.0)
                frow[2] = np.clip(brow_r, 0.0, 1.0)

            pose_rows.append(row)
            face_rows.append(frow)
    finally:
        cap.release()
        holistic.close()
        if face_landmarker is not None:
            face_landmarker.close()

    poses = clamp_vrm22_deg(np.stack(pose_rows, axis=0)) if pose_rows else np.zeros((1, 22, 3), dtype=np.float32)
    faces = np.stack(face_rows, axis=0) if face_rows else np.zeros((1, 16), dtype=np.float32)
    n = min(len(poses), len(faces), len(audio_feats))
    return audio_feats[:n], poses[:n], faces[:n]


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--video", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--style-id", type=int, default=1)
    p.add_argument("--face-task", type=Path, default=None)
    args = p.parse_args()
    audio_f, pose_f, face_f = extract_mp4_sequence(args.video, style_id=args.style_id, face_landmarker_task=args.face_task)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.out, audio=audio_f, bones_deg=pose_f, face_affect=face_f, style_id=np.int64(args.style_id))
    print(f"Saved {len(pose_f)} frames (with 16-ch face affect) -> {args.out}")
