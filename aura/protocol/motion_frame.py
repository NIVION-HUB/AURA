"""MotionFrameV2 schema shared across Rust runtime, JS Three.js stage, and AKIRA IPC."""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List


@dataclass
class LipSyncState:
    amp: float = 0.0
    aa: float = 0.0
    ih: float = 0.0
    ou: float = 0.0
    ee: float = 0.0
    oh: float = 0.0
    word: str = ""
    phoneme: str = ""
    cueText: str = ""


@dataclass
class ExpressionState:
    emotion: str = "neutral"
    intensity: float = 0.35
    blink: float = 0.0
    gaze: List[float] = field(default_factory=lambda: [0.0, 0.0])
    arkit52: Dict[str, float] = field(default_factory=dict)


@dataclass
class PoseState:
    anchorMode: str = "talking_vrma"
    bonesDeg: Dict[str, List[float]] = field(default_factory=dict)
    deltaBonesDeg: Dict[str, List[float]] = field(default_factory=dict)
    action: str = "idle"


@dataclass
class TuningState:
    expressionStrength: float = 0.55
    lipSyncStrength: float = 0.62
    jiggleStrength: float = 1.25
    motionStrength: float = 0.85
    naturalMode: bool = True
    micLevel: float = 0.0


@dataclass
class MotionFrameV2:
    v: int = 2
    tMs: int = field(default_factory=lambda: int(time.time() * 1000))
    appState: str = "idle"
    speaking: bool = False
    lipSync: LipSyncState = field(default_factory=LipSyncState)
    expression: ExpressionState = field(default_factory=ExpressionState)
    pose: PoseState = field(default_factory=PoseState)
    tuning: TuningState = field(default_factory=TuningState)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

