"""Export CausalMotionNet checkpoint -> ONNX opset 17 with PyTorch vs ONNX Runtime parity + latency check."""

from __future__ import annotations

import argparse
import time
from pathlib import Path
from typing import Optional

import numpy as np
import onnxruntime as ort
import torch

from .causal_motion_net import CausalMotionNet


def export_and_verify_onnx(
    ckpt_path: Optional[Path],
    onnx_out: Path,
    seq_len: int = 32,
    bench_runs: int = 30,
) -> dict:
    model = CausalMotionNet()
    if ckpt_path and ckpt_path.exists():
        state = torch.load(ckpt_path, map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"] if "model" in state else state)
    model.eval()

    onnx_out.parent.mkdir(parents=True, exist_ok=True)
    dummy_audio = torch.randn(1, seq_len, 27, dtype=torch.float32)
    dummy_style = torch.tensor([1], dtype=torch.long)

    try:
        import onnxscript  # noqa: F401
        use_dynamo = True
    except ImportError:
        use_dynamo = False

    torch.onnx.export(
        model,
        (dummy_audio, dummy_style),
        str(onnx_out),
        input_names=["audio_feats", "style_id"],
        output_names=["bones_deg", "face_affect"],
        dynamic_axes={
            "audio_feats": {0: "batch", 1: "time"},
            "style_id": {0: "batch"},
            "bones_deg": {0: "batch", 1: "time"},
            "face_affect": {0: "batch", 1: "time"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=use_dynamo,
    )

    with torch.no_grad():
        pt_bones, pt_micro = model(dummy_audio, dummy_style)

    sess_opts = ort.SessionOptions()
    sess_opts.intra_op_num_threads = 2
    sess = ort.InferenceSession(str(onnx_out), sess_options=sess_opts, providers=["CPUExecutionProvider"])

    np_audio = dummy_audio.numpy()
    np_style = dummy_style.numpy()
    ort_bones, ort_micro = sess.run(None, {"audio_feats": np_audio, "style_id": np_style})

    max_bone_diff = float(np.max(np.abs(pt_bones.numpy() - ort_bones)))
    max_micro_diff = float(np.max(np.abs(pt_micro.numpy() - ort_micro)))

    # Dynamic time-axis check (64 frames)
    dyn_audio = np.random.randn(1, 64, 27).astype(np.float32)
    dyn_bones, _ = sess.run(None, {"audio_feats": dyn_audio, "style_id": np_style})
    assert dyn_bones.shape == (1, 64, 22, 3), f"Unexpected ONNX shape: {dyn_bones.shape}"

    t0 = time.perf_counter()
    for _ in range(bench_runs):
        sess.run(None, {"audio_feats": np_audio, "style_id": np_style})
    mean_ms = (time.perf_counter() - t0) * 1000.0 / bench_runs

    return {
        "onnx_path": str(onnx_out),
        "size_kb": round(onnx_out.stat().st_size / 1024.0, 1),
        "max_bone_diff": max_bone_diff,
        "max_micro_diff": max_micro_diff,
        "mean_cpu_ms": round(mean_ms, 3),
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--ckpt", type=Path, default=None)
    p.add_argument("--out", type=Path, default=Path("models_ml/causal_motion_v2.onnx"))
    args = p.parse_args()
    stats = export_and_verify_onnx(args.ckpt, args.out)
    print("ONNX export verified:", stats)
