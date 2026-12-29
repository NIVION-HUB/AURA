"""Colab GPU PyTorch mixed-precision training loop for CausalMotionNet v2 (22-bone X/Y/Z + 16-ch face affect)."""

from __future__ import annotations

import argparse
import random
from pathlib import Path
from typing import List, Tuple

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from .causal_motion_net import CausalMotionNet
from .losses import CausalMotionLoss


class CoSpeechWindowDataset(Dataset):
    """Slices sliding 4-second (120-frame @ 30 Hz) aligned audio -> VRM 22-bone + 16-ch face windows."""

    def __init__(self, npz_paths: List[Path], seq_len: int = 120, stride: int = 30) -> None:
        self.samples: List[Tuple[np.ndarray, np.ndarray, np.ndarray, int]] = []
        for p in npz_paths:
            d = np.load(p)
            audio = d["audio"].astype(np.float32)
            bones = d["bones_deg"].astype(np.float32)
            face = d["face_affect"].astype(np.float32) if "face_affect" in d else np.zeros((len(bones), 16), dtype=np.float32)
            style = int(d["style_id"]) if "style_id" in d else 0
            n = min(len(audio), len(bones), len(face))
            for start in range(0, max(1, n - seq_len + 1), stride):
                if start + seq_len <= n:
                    self.samples.append((
                        audio[start : start + seq_len],
                        bones[start : start + seq_len],
                        face[start : start + seq_len],
                        style,
                    ))

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int):
        a, b, f, s = self.samples[idx]
        return torch.from_numpy(a), torch.from_numpy(b), torch.from_numpy(f), torch.tensor(s, dtype=torch.long)


def train_model(
    data_dirs: List[Path],
    out_ckpt: Path,
    epochs: int = 25,
    batch_size: int = 32,
    lr: float = 8e-4,
    seq_len: int = 120,
) -> Path:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    files = sorted({p for d in data_dirs for p in d.glob("*.npz")})
    if not files:
        raise FileNotFoundError("No prepared .npz shards found in data directories.")

    random.Random(42).shuffle(files)
    split = max(1, int(len(files) * 0.9))
    train_ds = CoSpeechWindowDataset(files[:split], seq_len=seq_len, stride=30)
    val_ds = CoSpeechWindowDataset(files[split:] or files[:1], seq_len=seq_len, stride=60)

    train_dl = DataLoader(train_ds, batch_size=batch_size, shuffle=True, drop_last=len(train_ds) > batch_size)
    val_dl = DataLoader(val_ds, batch_size=batch_size, shuffle=False)

    model = CausalMotionNet().to(device)
    criterion = CausalMotionLoss().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs))
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")

    best_val = float("inf")
    out_ckpt.parent.mkdir(parents=True, exist_ok=True)

    for ep in range(1, epochs + 1):
        model.train()
        tr_loss = 0.0
        for audio, bones, face, style in train_dl:
            audio, bones, face, style = audio.to(device), bones.to(device), face.to(device), style.to(device)
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=device.type == "cuda"):
                pred_bones, pred_face = model(audio, style)
                losses = criterion(pred_bones, bones, audio, pred_face, face)
                loss = losses["total"]
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(opt)
            scaler.update()
            tr_loss += float(loss.item())
        sched.step()

        model.eval()
        val_loss = 0.0
        with torch.no_grad():
            for audio, bones, face, style in val_dl:
                audio, bones, face, style = audio.to(device), bones.to(device), face.to(device), style.to(device)
                pb, pf = model(audio, style)
                val_loss += float(criterion(pb, bones, audio, pf, face)["total"].item())
        val_mean = val_loss / max(1, len(val_dl))
        print(f"Epoch {ep:02d}/{epochs} | train={tr_loss / max(1, len(train_dl)):.4f} | val={val_mean:.4f}")
        if val_mean < best_val:
            best_val = val_mean
            torch.save({"model": model.state_dict(), "val_loss": best_val}, out_ckpt)

    return out_ckpt


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--data-dir", type=Path, nargs="+", required=True)
    p.add_argument("--out-ckpt", type=Path, default=Path("checkpoints/best_causal_motion_v2.pt"))
    p.add_argument("--epochs", type=int, default=25)
    args = p.parse_args()
    print("Saved best checkpoint:", train_model(args.data_dir, args.out_ckpt, epochs=args.epochs))
