# AURA Co-Speech Neural Motion — Colab GPU Training Guide

Train AURA's lightweight (`~330K` params, `< 2 ms` CPU inference) causal motion generator on **Google Colab (T4 / A100 GPU)** using **BEAT2**, **ZeroEGGS**, or any custom speaking `.mp4` reference clips, then drop the exported `.onnx` model into `D:\AI\AURA\models_ml\causal_motion_v1.onnx`.

## 1. Colab Environment Setup
```bash
git clone <your-aura-repo> && cd AURA
pip install -r requirements-ml.txt
```

## 2. Prepare Datasets into 30 Hz Aligned `.npz` Shards
- **BEAT2 (natural conversational cadence):**
  ```bash
  python -m training.prepare_beat2 --input-dir /content/beat2_data --out-dir /content/prepared/beat2
  ```
- **ZeroEGGS (expressive / cute / happy / relaxed style tokens):**
  ```bash
  python -m training.prepare_zeroeggs --input-dir /content/zeroeggs_data --out-dir /content/prepared/zeroeggs
  ```
- **Optional Custom Character `.mp4` Fine-Tune (MediaPipe):**
  ```bash
  python -m training.extract_mediapipe --video /content/actor_talk.mp4 --out /content/prepared/custom/clip_01.npz --style-id 1
  ```

## 3. Train on Colab GPU (Mixed Precision)
```bash
python -m training.train \
  --data-dir /content/prepared/beat2 /content/prepared/zeroeggs \
  --out-ckpt checkpoints/best_causal_motion.pt \
  --epochs 30
```

## 4. Export Opsets-17 ONNX & Verify CPU Parity
```bash
python -m training.export_onnx \
  --ckpt checkpoints/best_causal_motion.pt \
  --out models_ml/causal_motion_v1.onnx
```
Copy the generated `models_ml/causal_motion_v1.onnx` back into your local `D:\AI\AURA\models_ml\` directory.
