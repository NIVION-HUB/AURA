"""Model adapter capability flags reported by renderer adapters."""

from dataclasses import dataclass, field
from typing import List


@dataclass
class AvatarCapabilities:
    adapter: str = "vrm"
    has_skeleton: bool = True
    has_spring_bones: bool = True
    visemes: List[str] = field(default_factory=lambda: ["aa", "ih", "ou", "ee", "oh"])
    has_arkit52: bool = False

