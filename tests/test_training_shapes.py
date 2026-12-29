"""Verification tests for AURA v2 training pipeline: SMPL-X/EMAGE/BVH retargeting, causal invariance, bounds."""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.causal_motion_net import CausalMotionNet
from training.losses import CausalMotionLoss
from training.prepare_emage import flame_exp_to_face16
from training.prepare_zeroeggs import parse_bvh_rotations
from training.smplx_to_vrm22 import (
    BONE_LIMITS_DEG,
    FIXED_BONES_22,
    extract_audio_features_27d,
    smplx_poses_to_vrm22_deg,
)


def test_smplx_and_audio_feature_shapes():
    t_mocap = 60
    poses = np.random.randn(t_mocap, 55, 3).astype(np.float32) * 0.4
    bones = smplx_poses_to_vrm22_deg(poses)
    assert bones.shape == (t_mocap, 22, 3)
    assert np.all(bones >= BONE_LIMITS_DEG[..., 0] - 1e-4)
    assert np.all(bones <= BONE_LIMITS_DEG[..., 1] + 1e-4)
    assert len(FIXED_BONES_22) == 22

    face16 = flame_exp_to_face16(np.random.randn(t_mocap, 50).astype(np.float32))
    assert face16.shape == (t_mocap, 16)
    assert np.all(face16 >= 0.0) and np.all(face16 <= 1.0)

    sr = 16000
    t_sec = 2.0
    t_grid = np.linspace(0, t_sec, int(sr * t_sec), dtype=np.float32)
    sine = 0.4 * np.sin(2.0 * np.pi * 220.0 * t_grid)
    feats = extract_audio_features_27d(sine, sample_rate=sr, fps=30.0)
    assert feats.ndim == 2 and feats.shape[1] == 27
    assert feats.shape[0] >= 55


def test_causal_invariance_and_bounds():
    model = CausalMotionNet().eval()
    style = torch.tensor([1], dtype=torch.long)

    # Perturbing future frames [16..] must NOT change predictions for [0..15] on BOTH bones and 16-ch face affect
    x1 = torch.randn(1, 32, 27)
    x2 = x1.clone()
    x2[:, 16:, :] += 5.0

    with torch.no_grad():
        b1, f1 = model(x1, style)
        b2, f2 = model(x2, style)

    assert b1.shape == (1, 32, 22, 3)
    assert f1.shape == (1, 32, 16)
    max_bone_leak = float(torch.max(torch.abs(b1[:, :16] - b2[:, :16])).item())
    max_face_leak = float(torch.max(torch.abs(f1[:, :16] - f2[:, :16])).item())
    assert max_bone_leak < 1e-5, f"Future frames leaked into causal bone prefix: {max_bone_leak}"
    assert max_face_leak < 1e-5, f"Future frames leaked into causal face prefix: {max_face_leak}"

    low = torch.from_numpy(BONE_LIMITS_DEG[..., 0]).view(1, 1, 22, 3)
    high = torch.from_numpy(BONE_LIMITS_DEG[..., 1]).view(1, 1, 22, 3)
    assert torch.all(b1 >= low - 1e-4) and torch.all(b1 <= high + 1e-4)

    crit = CausalMotionLoss()
    losses = crit(b1, torch.zeros_like(b1), x1, f1, torch.zeros_like(f1))
    assert float(losses["total"].item()) > 0.0 and float(losses["face"].item()) >= 0.0


def test_bvh_parser_and_optional_onnx():
    bvh_sample = """HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Spine
  {
    OFFSET 0 10 0
    CHANNELS 3 Zrotation Xrotation Yrotation
    JOINT Head
    {
      OFFSET 0 12 0
      CHANNELS 3 Zrotation Xrotation Yrotation
      End Site
      {
        OFFSET 0 5 0
      }
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.033333
0 0 0 1.0 2.0 3.0 4.0 5.0 6.0 7.0 8.0 9.0
0 0 0 2.0 3.0 4.0 5.0 6.0 7.0 8.0 9.0 10.0
"""
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "sample.bvh"
        p.write_text(bvh_sample, encoding="utf-8")
        ft, arr = parse_bvh_rotations(p)
        assert abs(ft - 0.033333) < 1e-4
        assert arr.shape == (2, 22, 3)
        assert np.isclose(arr[0, 0, 0], 2.0, atol=1e-4)

    try:
        import onnx  # noqa: F401
        from training.export_onnx import export_and_verify_onnx
        with tempfile.TemporaryDirectory() as tmp:
            res = export_and_verify_onnx(None, Path(tmp) / "m.onnx", seq_len=16, bench_runs=5)
            assert res["max_bone_diff"] < 1e-3
    except ImportError:
        pass


if __name__ == "__main__":
    test_smplx_and_audio_feature_shapes()
    test_causal_invariance_and_bounds()
    test_bvh_parser_and_optional_onnx()
    print("TRAINING_PIPELINE_TESTS_OK")
