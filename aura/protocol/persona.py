"""Persona profile loader."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass
class PersonaProfile:
    id: str
    display_name: str
    voice_id: str = "en-US-AriaNeural"
    default_model: str = "assets/models/akira.vrm"
    talking_pose: str = "assets/poses/talking.vrma"
    style: str = "calm_thoughtful"
    expression_scale: float = 0.55
    lipsync_scale: float = 0.62
    jiggle_scale: float = 1.25
    motion_scale: float = 0.85
    natural_mode: bool = True

    @classmethod
    def load(cls, path: Path) -> "PersonaProfile":
        data = json.loads(path.read_text(encoding="utf-8"))
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})

