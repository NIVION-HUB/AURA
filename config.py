"""Configuration and live .env loader for AKIRA Standalone (VRM Companion)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Dict


APP_DIR = Path(__file__).resolve().parent
ENV_FILE = APP_DIR / ".env"
ASSETS_DIR = APP_DIR / "assets"
MODELS_DIR = ASSETS_DIR / "models"
WEB_DIR = APP_DIR / "web"
MIC_PRIORITY_FILE = APP_DIR / "mic_priority.json"
STUDIO_PREFS_FILE = APP_DIR / "studio_prefs.json"
POSES_DIR = APP_DIR / "poses"
DEFAULT_VRM_PATH = MODELS_DIR / "akira.vrm"
FALLBACK_ROOT_VRM_PATH = APP_DIR.parent / "Sendagaya Shino.vrm"
PIPER_MODELS_DIR = APP_DIR.parent / "akira" / "runtime" / "tts_models"

DEFAULT_MODEL = "gemini-3.5-flash-lite"
TTS_SAMPLE_RATE = 22050
MIC_SAMPLE_RATE = 16000


def _parse_bool(raw: str, default: bool = False) -> bool:
    val = (raw or "").strip().lower()
    if val in ("1", "true", "yes", "on"):
        return True
    if val in ("0", "false", "no", "off"):
        return False
    return default


def _parse_int(raw: str, default: int) -> int:
    try:
        return int(str(raw).strip())
    except Exception:
        return default


def _parse_float(raw: str, default: float) -> float:
    try:
        return float(str(raw).strip())
    except Exception:
        return default


def load_dotenv(env_path: Path = ENV_FILE, override: bool = False) -> Dict[str, str]:
    """Parse key=value pairs from .env without external dependency failures."""
    loaded: Dict[str, str] = {}
    path = Path(env_path)
    if not path.exists():
        return loaded
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        clean = line.strip()
        if not clean or clean.startswith("#") or "=" not in clean:
            continue
        k, v = clean.split("=", 1)
        key = k.strip()
        val = v.strip().strip('"').strip("'")
        loaded[key] = val
        if override or key not in os.environ:
            os.environ[key] = val
    return loaded


def reload_env(env_path: Path = ENV_FILE) -> Dict[str, str]:
    """Reload .env values live so users can paste a key without restarting."""
    return load_dotenv(env_path=env_path, override=True)


def get_api_key(env_path: Path = ENV_FILE) -> str:
    load_dotenv(env_path=env_path)
    for name in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "AKIRA_FACE_API_KEY"):
        val = os.environ.get(name, "").strip()
        if val:
            return val
    return ""


def mask_api_key(key: str) -> str:
    clean = (key or "").strip()
    if not clean:
        return ""
    if len(clean) <= 8:
        return "*" * len(clean)
    return f"{clean[:4]}...{clean[-4:]}"


def get_model_id() -> str:
    load_dotenv()
    return os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL


def get_use_vertex() -> bool:
    load_dotenv()
    return _parse_bool(os.environ.get("USE_VERTEX_EXPRESS", "false"), False)


def get_tts_backend() -> str:
    load_dotenv()
    val = os.environ.get("TTS_BACKEND", "sapi").strip().lower()
    return val if val in ("sapi", "edge", "piper") else "sapi"


def get_tts_rate() -> int:
    load_dotenv()
    return max(-4, min(6, _parse_int(os.environ.get("TTS_RATE", "1"), 1)))


def get_edge_tts_voice() -> str:
    load_dotenv()
    return os.environ.get("EDGE_TTS_VOICE", "en-US-AriaNeural").strip() or "en-US-AriaNeural"


def get_vrm_model_path() -> Path:
    load_dotenv()
    configured = os.environ.get("VRM_MODEL_PATH", "").strip()
    if configured:
        cand = Path(configured)
        if not cand.is_absolute():
            cand = APP_DIR / cand
        if cand.exists():
            return cand
    if DEFAULT_VRM_PATH.exists():
        return DEFAULT_VRM_PATH
    if FALLBACK_ROOT_VRM_PATH.exists():
        return FALLBACK_ROOT_VRM_PATH
    return DEFAULT_VRM_PATH


def get_talking_vrma_path() -> Path:
    load_dotenv()
    configured = os.environ.get("TALKING_VRMA_PATH", "assets/poses/talking.vrma").strip()
    if configured:
        cand = Path(configured)
        if not cand.is_absolute():
            cand = APP_DIR / cand
        if cand.exists():
            return cand
    fallback = APP_DIR.parent / "akiravrmposes" / "vroid-sendagaya-shibu-custom.vrma"
    if fallback.exists():
        return fallback
    return APP_DIR / "assets" / "poses" / "talking.vrma"


def get_avatar_settings() -> Dict[str, object]:
    load_dotenv()
    cam = os.environ.get("AVATAR_CAMERA_MODE", "free_orbit").strip().lower()
    if cam not in ("2d_locked", "free_orbit"):
        cam = "free_orbit"
    return {
        "target_fps": max(15, min(60, _parse_int(os.environ.get("AVATAR_TARGET_FPS", "60"), 60))),
        "idle_fps": max(15, min(60, _parse_int(os.environ.get("AVATAR_IDLE_FPS", "30"), 30))),
        "max_dpr": max(0.75, min(2.0, _parse_float(os.environ.get("AVATAR_MAX_DPR", "1.25"), 1.25))),
        "camera_mode": cam,
        "expression_strength": max(0.0, min(1.0, _parse_float(os.environ.get("EXPRESSION_STRENGTH", "0.55"), 0.55))),
        "lipsync_strength": max(0.0, min(1.0, _parse_float(os.environ.get("LIPSYNC_STRENGTH", "0.62"), 0.62))),
        "natural_mode": _parse_bool(os.environ.get("NATURAL_MODE", "true"), True),
        "jiggle_strength": max(0.0, min(2.0, _parse_float(os.environ.get("JIGGLE_STRENGTH", "1.25"), 1.25))),
    }


def get_mic_settings() -> Dict[str, float]:
    load_dotenv()
    return {
        "sample_rate": float(max(8000, min(48000, _parse_int(os.environ.get("MIC_SAMPLE_RATE", "16000"), 16000)))),
        "silence_rms": max(0.002, min(0.15, _parse_float(os.environ.get("MIC_SILENCE_RMS", "0.012"), 0.012))),
        "silence_stop_sec": max(0.4, min(4.0, _parse_float(os.environ.get("MIC_SILENCE_STOP_SEC", "1.15"), 1.15))),
    }


def build_generate_endpoint(model: str = DEFAULT_MODEL, use_vertex: bool = False) -> str:
    """Resolve Gemini Developer v1beta or Vertex Express generateContent URL."""
    m = (model or DEFAULT_MODEL).strip()
    if use_vertex:
        return f"https://aiplatform.googleapis.com/v1/publishers/google/models/{m}:generateContent"
    return f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent"
