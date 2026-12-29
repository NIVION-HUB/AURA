# AURA Co-Speech Neural Motion v2 — Colab GPU Training Guide

Train AURA's lightweight (`~380K` params, `< 2 ms` CPU inference) causal motion & micro-face generator on **Google Colab (T4 / A100 GPU)** using **BEAT2**, **ZeroEGGS**, **EMAGE/TalkSHOW**, **MEAD/RAVDESS**, or custom talking `.mp4` clips, then drop the exported `.onnx` model into `D:\AI\AURA\models_ml\causal_motion_v2.onnx`.

## 1. Colab Environment Setup
```bash
git clone <your-aura-repo> && cd AURA
pip install -r requirements-ml.txt
```

## 2. Prepare Unified 30 Hz `.npz` Shards (`audio [T,27] + bones_deg [T,22,3] + face_affect [T,16]`)
- **BEAT / BEAT2 (real men & women conversational timing):**
  ```bash
  python -m training.prepare_beat2 --input-dir /content/beat2_data --out-dir /content/prepared/beat2
  ```
- **ZeroEGGS (style conditioning: cute, cheerful, relaxed, sad):**
  ```bash
  python -m training.prepare_zeroeggs --input-dir /content/zeroeggs_data --out-dir /content/prepared/zeroeggs
  ```
- **EMAGE / TalkSHOW (SMPL-X + FLAME facial timing):**
  ```bash
  python -m training.prepare_emage --input-dir /content/emage_data --out-dir /content/prepared/emage
  ```
- **MEAD / RAVDESS / Custom Reference `.mp4` Clips (MediaPipe Holistic + FaceLandmarker ARKit):**
  ```bash
  python -m training.extract_mediapipe --video /content/actor_talk.mp4 --out /content/prepared/custom/clip_01.npz --style-id 1 --face-task /content/face_landmarker.task
  ```

## 3. Train CausalMotionNet v2 on Colab GPU (Mixed Precision)
```bash
python -m training.train \
  --data-dir /content/prepared/beat2 /content/prepared/zeroeggs /content/prepared/emage /content/prepared/custom \
  --out-ckpt checkpoints/best_causal_motion_v2.pt \
  --epochs 30
```

## 4. Export Opset-17 ONNX & Verify CPU Parity
```bash
python -m training.export_onnx \
  --ckpt checkpoints/best_causal_motion_v2.pt \
  --out models_ml/causal_motion_v2.onnx
```
Copy `models_ml/causal_motion_v2.onnx` into your local `D:\AI\AURA\models_ml\` directory—Rust (`ort` dynamic runtime) detects and runs it automatically!
