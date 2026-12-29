"""Causal Dilated TCN v2 predicting VRM 22-bone X/Y/Z deltas + 16-channel ARKit micro-face affect."""

from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F

from .smplx_to_vrm22 import BONE_LIMITS_DEG


class ChannelLayerNorm1d(nn.Module):
    """Per-timestep channel LayerNorm across [B, C, T] with ZERO temporal future leakage."""

    def __init__(self, channels: int) -> None:
        super().__init__()
        self.ln = nn.LayerNorm(channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.ln(x.transpose(1, 2)).transpose(1, 2)


class CausalConv1dBlock(nn.Module):
    """Left-only causal padded dilated 1D conv residual block."""

    def __init__(self, channels: int, kernel_size: int = 3, dilation: int = 1, dropout: float = 0.1) -> None:
        super().__init__()
        self.pad = (kernel_size - 1) * dilation
        self.conv1 = nn.Conv1d(channels, channels, kernel_size, dilation=dilation)
        self.norm1 = ChannelLayerNorm1d(channels)
        self.conv2 = nn.Conv1d(channels, channels, kernel_size, dilation=dilation)
        self.norm2 = ChannelLayerNorm1d(channels)
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.pad(x, (self.pad, 0))
        h = F.gelu(self.norm1(self.conv1(h)))
        h = self.drop(h)
        h = F.pad(h, (self.pad, 0))
        h = F.gelu(self.norm2(self.conv2(h)))
        return x + h


class CausalMotionNet(nn.Module):
    """Compact (~380K params) causal co-speech generator outputting 22-bone X/Y/Z + 16-ch ARKit micro-face."""

    def __init__(
        self,
        audio_dim: int = 27,
        hidden_dim: int = 128,
        num_styles: int = 8,
        style_dim: int = 16,
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        self.audio_dim = audio_dim
        self.style_emb = nn.Embedding(num_styles, style_dim)
        self.in_proj = nn.Linear(audio_dim + style_dim, hidden_dim)
        self.tcn = nn.Sequential(
            CausalConv1dBlock(hidden_dim, kernel_size=3, dilation=1, dropout=dropout),
            CausalConv1dBlock(hidden_dim, kernel_size=3, dilation=2, dropout=dropout),
            CausalConv1dBlock(hidden_dim, kernel_size=3, dilation=4, dropout=dropout),
            CausalConv1dBlock(hidden_dim, kernel_size=3, dilation=8, dropout=dropout),
            CausalConv1dBlock(hidden_dim, kernel_size=3, dilation=16, dropout=dropout),
        )
        self.out_norm = nn.LayerNorm(hidden_dim)
        # 22*3 bone Euler XYZ + 16 ARKit micro-face affect channels
        self.head = nn.Linear(hidden_dim, 22 * 3 + 16)

        limits = torch.from_numpy(BONE_LIMITS_DEG)
        half_span = 0.5 * (limits[:, :, 1] - limits[:, :, 0])
        mid_pt = 0.5 * (limits[:, :, 1] + limits[:, :, 0])
        self.register_buffer("bone_mid", mid_pt.reshape(1, 1, 66))
        self.register_buffer("bone_half", half_span.reshape(1, 1, 66))

    def forward(self, audio_feats: torch.Tensor, style_id: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        """
        Args:
            audio_feats: [B, T, 27]
            style_id: [B] int64 style index (0=natural, 1=cute_female, 2=happy, 3=calm, 4=sorrow, 5=energetic, 6=male_natural, 7=shy)
        Returns:
            bones_deg: [B, T, 22, 3] clamped within anatomical VRM limits
            face_affect: [B, T, 16] continuous ARKit brow/cheek/eye/gaze weights
        """
        bsz, seq_len, _ = audio_feats.shape
        st = self.style_emb(style_id).unsqueeze(1).expand(bsz, seq_len, -1)
        x = F.gelu(self.in_proj(torch.cat([audio_feats, st], dim=-1)))
        x = self.tcn(x.transpose(1, 2)).transpose(1, 2)
        raw = self.head(self.out_norm(x))

        bones_raw = torch.tanh(raw[..., :66])
        bones_deg = (self.bone_mid + bones_raw * self.bone_half).reshape(bsz, seq_len, 22, 3)

        # Channels 0..13 are [0..1] ARKit blendshapes (brow, cheek, squint, smile), 14..15 signed gaze X/Y
        face_pos = torch.sigmoid(raw[..., 66:80])
        face_gaze = torch.tanh(raw[..., 80:82]) * 0.14
        face_affect = torch.cat([face_pos, face_gaze], dim=-1)
        return bones_deg, face_affect
