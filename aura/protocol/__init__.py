"""AURA shared wire protocol v2 (mirrors Rust desktop_tauri/src-tauri/src/protocol.rs)."""

from .capabilities import AvatarCapabilities
from .motion_frame import ExpressionState, LipSyncState, MotionFrameV2, PoseState, TuningState
from .persona import PersonaProfile

__all__ = [
    "AvatarCapabilities",
    "ExpressionState",
    "LipSyncState",
    "MotionFrameV2",
    "PersonaProfile",
    "PoseState",
    "TuningState",
]

