"""Realism, smoothness, facial expression, and acoustic prosody alignment losses for CausalMotionNet v2."""

from __future__ import annotations

from typing import Optional

import torch
import torch.nn as nn
import torch.nn.functional as F

from .smplx_to_vrm22 import FIXED_BONES_22


def build_joint_weights() -> torch.Tensor:
    """Emphasize upper-body conversational posture (spine, chest, neck, head, arms)."""
    weights = torch.ones(22, dtype=torch.float32)
    high = {
        "chest": 2.2, "upperChest": 2.5, "neck": 2.6, "head": 3.0,
        "leftUpperArm": 1.8, "rightUpperArm": 1.8, "leftLowerArm": 1.5, "rightLowerArm": 1.5,
    }
    low = {"leftFoot": 0.35, "rightFoot": 0.35, "leftToes": 0.2, "rightToes": 0.2}
    for i, name in enumerate(FIXED_BONES_22):
        if name in high:
            weights[i] = high[name]
        elif name in low:
            weights[i] = low[name]
    return weights.view(1, 1, 22, 1)


class CausalMotionLoss(nn.Module):
    def __init__(self, vel_w: float = 0.65, jerk_w: float = 0.35, beat_w: float = 0.20, face_w: float = 0.80) -> None:
        super().__init__()
        self.vel_w = vel_w
        self.jerk_w = jerk_w
        self.beat_w = beat_w
        self.face_w = face_w
        self.register_buffer("j_weights", build_joint_weights())

    def forward(
        self,
        pred_bones: torch.Tensor,
        gt_bones: torch.Tensor,
        audio_feats: torch.Tensor,
        pred_face: Optional[torch.Tensor] = None,
        gt_face: Optional[torch.Tensor] = None,
    ) -> dict[str, torch.Tensor]:
        pose_err = F.smooth_l1_loss(pred_bones, gt_bones, reduction="none") * self.j_weights
        pose_loss = pose_err.mean()

        vel_pred = pred_bones[:, 1:] - pred_bones[:, :-1]
        vel_gt = gt_bones[:, 1:] - gt_bones[:, :-1]
        vel_loss = F.smooth_l1_loss(vel_pred, vel_gt)

        acc_pred = vel_pred[:, 1:] - vel_pred[:, :-1]
        jerk_loss = (acc_pred * acc_pred).mean()

        onset = audio_feats[:, 1:, 2] * audio_feats[:, 1:, 24]
        head_speed = torch.norm(vel_pred[:, :, 5, :], dim=-1)
        beat_corr = -torch.mean(onset * torch.tanh(head_speed * 0.2))

        face_loss = torch.zeros((), device=pred_bones.device, dtype=pred_bones.dtype)
        if pred_face is not None and gt_face is not None:
            face_loss = F.smooth_l1_loss(pred_face, gt_face)

        total = pose_loss + self.vel_w * vel_loss + self.jerk_w * jerk_loss + self.beat_w * beat_corr + self.face_w * face_loss
        return {
            "total": total,
            "pose": pose_loss.detach(),
            "vel": vel_loss.detach(),
            "jerk": jerk_loss.detach(),
            "face": face_loss.detach(),
        }
