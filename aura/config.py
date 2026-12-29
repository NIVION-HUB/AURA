"""Path discovery for AURA shared by training scripts and AKIRA OS IPC integration."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class AuraPaths:
    root: Path
    assets: Path
    models: Path
    poses: Path
    personas: Path
    profiles: Path
    models_ml: Path
    renderer: Path
    desktop_exe: Path


def get_aura_paths() -> AuraPaths:
    root = Path(os.environ.get("AURA_ROOT_DIR", "") or Path(__file__).resolve().parent.parent)
    release_exe = root / "desktop_tauri" / "src-tauri" / "target" / "release" / "aura-desktop.exe"
    debug_exe = root / "desktop_tauri" / "src-tauri" / "target" / "debug" / "aura-desktop.exe"
    exe = release_exe if release_exe.exists() else debug_exe
    return AuraPaths(
        root=root,
        assets=root / "assets",
        models=root / "assets" / "models",
        poses=root / "assets" / "poses",
        personas=root / "assets" / "personas",
        profiles=root / "profiles",
        models_ml=root / "models_ml",
        renderer=root / "renderer",
        desktop_exe=exe,
    )

