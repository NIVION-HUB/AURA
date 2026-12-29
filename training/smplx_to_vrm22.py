"""Retargeting utilities mapping SMPL-X (BEAT2) and BVH (ZeroEGGS) to AURA's 22 fixed VRM bones + 27-dim audio features."""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

import numpy as np

FIXED_BONES_22: Tuple[str, ...] = (
    "hips", "spine", "chest", "upperChest", "neck", "head",
    "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
    "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
    "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
    "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
)

BONE_LIMITS_DEG: np.ndarray = np.array([
    [[-35, 35], [-45, 45], [-25, 25]],     # hips
    [[-25, 35], [-30, 30], [-20, 20]],     # spine
    [[-20, 30], [-25, 25], [-18, 18]],     # chest
    [[-18, 25], [-20, 20], [-15, 15]],     # upperChest
    [[-30, 35], [-45, 45], [-25, 25]],     # neck
    [[-32, 35], [-55, 55], [-28, 28]],     # head
    [[-20, 20], [-20, 20], [-28, 20]],     # leftShoulder
    [[-95, 75], [-60, 60], [-85, 92]],     # leftUpperArm
    [[-60, 45], [-85, 95], [-145, 20]],    # leftLowerArm
    [[-50, 50], [-40, 40], [-45, 45]],     # leftHand
    [[-20, 20], [-20, 20], [-20, 28]],     # rightShoulder
    [[-95, 75], [-60, 60], [-92, 85]],     # rightUpperArm
    [[-60, 45], [-95, 85], [-20, 145]],    # rightLowerArm
    [[-50, 50], [-40, 40], [-45, 45]],     # rightHand
    [[-95, 45], [-40, 40], [-35, 35]],     # leftUpperLeg
    [[-10, 120], [-15, 15], [-10, 10]],    # leftLowerLeg
    [[-40, 45], [-25, 25], [-20, 20]],     # leftFoot
    [[-35, 35], [-10, 10], [-10, 10]],     # leftToes
    [[-95, 45], [-40, 40], [-35, 35]],     # rightUpperLeg
    [[-10, 120], [-15, 15], [-10, 10]],    # rightLowerLeg
    [[-40, 45], [-25, 25], [-20, 20]],     # rightFoot
    [[-35, 35], [-10, 10], [-10, 10]],     # rightToes
], dtype=np.float32)

# SMPL-X 55-joint indices mapped onto VRM 22 bones (pelvis=0, ..., r_wrist=21)
SMPLX_TO_VRM22_INDEX: Dict[str, int] = {
    "hips": 0,
    "leftUpperLeg": 1,
    "rightUpperLeg": 2,
    "spine": 3,
    "leftLowerLeg": 4,
    "rightLowerLeg": 5,
    "chest": 6,
    "leftFoot": 7,
    "rightFoot": 8,
    "upperChest": 9,
    "leftToes": 10,
    "rightToes": 11,
    "neck": 12,
    "leftShoulder": 13,
    "rightShoulder": 14,
    "head": 15,
    "leftUpperArm": 16,
    "rightUpperArm": 17,
    "leftLowerArm": 18,
    "rightLowerArm": 19,
    "leftHand": 20,
    "rightHand": 21,
}


def axis_angle_to_euler_xyz_deg(aa: np.ndarray) -> np.ndarray:
    """Convert (..., 3) axis-angle radians (SMPL-X convention) into XYZ Euler degrees."""
    aa = np.asarray(aa, dtype=np.float32)
    theta = np.linalg.norm(aa, axis=-1, keepdims=True)
    safe_theta = np.where(theta > 1e-6, theta, 1.0)
    axis = aa / safe_theta
    half = 0.5 * theta
    sin_h = np.sin(half)
    x = axis[..., 0] * sin_h[..., 0]
    y = axis[..., 1] * sin_h[..., 0]
    z = axis[..., 2] * sin_h[..., 0]
    w = np.cos(half[..., 0])

    # Quaternion -> extrinsic/intrinsic XYZ Euler degrees matching desktop VRM bones
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    m02 = np.clip(2.0 * (xz + wy), -1.0, 1.0)
    m12 = 2.0 * (yz - wx)
    m22 = 1.0 - 2.0 * (xx + yy)
    m01 = 2.0 * (xy - wz)
    m00 = 1.0 - 2.0 * (yy + zz)

    ey = np.arcsin(m02)
    ex = np.arctan2(-m12, m22)
    ez = np.arctan2(-m01, m00)
    return np.degrees(np.stack([ex, ey, ez], axis=-1)).astype(np.float32)


def clamp_vrm22_deg(pose_deg: np.ndarray) -> np.ndarray:
    """Clamp (..., 22, 3) degrees inside anatomical VRM bone bounds."""
    low = BONE_LIMITS_DEG[..., 0]
    high = BONE_LIMITS_DEG[..., 1]
    return np.clip(pose_deg, low, high).astype(np.float32)


def smplx_poses_to_vrm22_deg(poses: np.ndarray) -> np.ndarray:
    """Convert SMPL-X poses [T, >=66] or [T, >=22, 3] into clamped VRM 22-bone Euler degrees [T, 22, 3]."""
    arr = np.asarray(poses, dtype=np.float32)
    if arr.ndim == 2:
        t = arr.shape[0]
        arr = arr[:, : 55 * 3].reshape(t, -1, 3)
    t = arr.shape[0]
    out = np.zeros((t, 22, 3), dtype=np.float32)
    for b_idx, b_name in enumerate(FIXED_BONES_22):
        s_idx = SMPLX_TO_VRM22_INDEX[b_name]
        if s_idx < arr.shape[1]:
            deg = axis_angle_to_euler_xyz_deg(arr[:, s_idx, :])
            # Coordinate alignment: SMPL-X X-fwd, +Y-up vs VRM flipped Z yaw/roll on arms
            if b_name.startswith("leftUpper") or b_name.startswith("leftLower"):
                deg[:, 1] *= -1.0
                deg[:, 2] *= -1.0
            out[:, b_idx, :] = deg
    return clamp_vrm22_deg(out)


def extract_audio_features_27d(
    pcm_mono: np.ndarray,
    sample_rate: int = 16000,
    fps: float = 30.0,
    valence: float = 0.0,
    arousal: float = 0.35,
) -> np.ndarray:
    """Compute [T, 27] aligned causal acoustic-affect features at 30 Hz without requiring heavy runtime libs.

    Columns:
      [0] RMS energy
      [1] F0 / pitch proxy normalized
      [2] Spectral onset flux
      [3] dRMS (temporal delta)
      [4:24] 20 log-mel-like filterbank bands (120..7600 Hz)
      [24] speaking flag
      [25] valence (-1..1)
      [26] arousal (0..1)
    """
    pcm = np.asarray(pcm_mono, dtype=np.float32)
    if pcm.size == 0 or sample_rate <= 0:
        return np.zeros((1, 27), dtype=np.float32)
    peak = max(float(np.percentile(np.abs(pcm), 99.5)), 1e-4)
    pcm = pcm / peak

    hop = max(int(round(sample_rate / fps)), 1)
    win_len = 512
    hann = np.hanning(win_len).astype(np.float32)
    freqs = np.fft.rfftfreq(win_len, d=1.0 / sample_rate)

    # 20 triangular filter edges log-spaced 120 Hz -> 7600 Hz
    edges = np.geomspace(120.0, min(7600.0, sample_rate * 0.48), 22)
    n_frames = max(1, 1 + max(0, len(pcm) - hop) // hop)
    feats = np.zeros((n_frames, 27), dtype=np.float32)

    prev_spec = None
    prev_rms = 0.0
    for t in range(n_frames):
        s0 = t * hop
        seg = pcm[s0 : s0 + win_len]
        if len(seg) < win_len:
            seg = np.pad(seg, (0, win_len - len(seg)))
        hop_seg = pcm[s0 : s0 + hop]
        rms = float(np.sqrt(np.mean(hop_seg * hop_seg))) if hop_seg.size else 0.0

        spec = np.abs(np.fft.rfft(seg * hann))
        flux = 0.0
        if prev_spec is not None:
            flux = float(np.sum(np.maximum(spec - prev_spec, 0.0)) / (np.sum(prev_spec) + 1e-5))
        prev_spec = spec

        # Simple F0 / harmonic centroid proxy in voiced band 85..420 Hz
        voiced_mask = (freqs >= 85.0) & (freqs <= 420.0)
        v_spec = spec[voiced_mask]
        if v_spec.size and float(v_spec.sum()) > 1e-5:
            centroid_hz = float(np.sum(freqs[voiced_mask] * v_spec) / np.sum(v_spec))
            f0_norm = np.clip((centroid_hz - 85.0) / 335.0, 0.0, 1.0)
        else:
            f0_norm = 0.0

        bands = np.zeros(20, dtype=np.float32)
        for b in range(20):
            mask = (freqs >= edges[b]) & (freqs <= edges[b + 2])
            e = float(np.mean(spec[mask])) if np.any(mask) else 0.0
            bands[b] = math.log1p(e * 4.0) / 4.0

        feats[t, 0] = min(1.0, rms * 2.2)
        feats[t, 1] = f0_norm
        feats[t, 2] = min(1.0, flux)
        feats[t, 3] = np.clip((rms - prev_rms) * 4.0, -1.0, 1.0)
        feats[t, 4:24] = np.clip(bands, 0.0, 1.5)
        feats[t, 24] = 1.0 if rms > 0.04 else 0.0
        feats[t, 25] = np.clip(valence, -1.0, 1.0)
        feats[t, 26] = np.clip(arousal, 0.0, 1.0)
        prev_rms = rms

    return feats
