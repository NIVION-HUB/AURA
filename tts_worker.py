"""Isolated ultra-low-RAM offline neural TTS worker for AURA.

Supports:
- English: Kokoro ONNX with single-slot ONNX arena-disabled loading + speaker vector emotion blending.
- Hindi: Piper ONNX (piper-hi.onnx) with SynthesisConfig expressive pacing/variance control.
- Mutual exclusion: keeps at most ONE neural model loaded at a time, and auto-unloads after idle TTL
  so TTS RSS drops back to ~0 MB between conversations on 4 GB RAM PCs.
"""

from __future__ import annotations

import base64
import gc
import json
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import numpy as np
import psutil

_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_CLAUSE_SPLIT_RE = re.compile(r"(?<=[.!?।,;:\n])\s+")

EMOTION_PIPER_STYLE: Dict[str, Tuple[float, float, float, float]] = {
    # emotion: (length_scale, noise_scale, noise_w_scale, volume)
    "neutral":   (1.00, 0.667, 0.80, 1.00),
    "joy":       (0.92, 0.840, 0.90, 1.02),
    "fun":       (0.94, 0.790, 0.86, 1.02),
    "shy":       (1.06, 0.520, 0.72, 0.90),
    "warm":      (1.03, 0.600, 0.78, 0.96),
    "surprised": (0.88, 0.880, 0.94, 1.04),
    "sorrow":    (1.12, 0.480, 0.68, 0.90),
    "angry":     (0.93, 0.740, 0.82, 1.04),
}

EMOTION_KOKORO_MOD: Dict[str, Tuple[str, float, float]] = {
    # emotion: (secondary_color_voice, extra_blend_weight, speed_mul)
    "neutral":   ("af_sarah",  0.00, 1.00),
    "joy":       ("af_sky",    0.14, 1.06),
    "fun":       ("af_bella",  0.12, 1.04),
    "shy":       ("af_nicole", 0.16, 0.92),
    "warm":      ("af_bella",  0.14, 0.96),
    "surprised": ("af_sky",    0.16, 1.08),
    "sorrow":    ("af_nicole", 0.14, 0.89),
    "angry":     ("af_sarah",  0.12, 1.05),
}


def find_models_dir(cli_dir: Optional[str] = None) -> Optional[Path]:
    cands = []
    if cli_dir:
        cands.append(Path(cli_dir))
    env_dir = os.environ.get("AURA_TTS_MODELS_DIR", "").strip()
    if env_dir:
        cands.append(Path(env_dir))
    here = Path(__file__).resolve().parent
    cands.extend([
        here / "models_tts",
        here / "assets" / "tts_models",
        here.parent / "akira" / "runtime" / "tts_models",
    ])
    for d in cands:
        if d.is_dir():
            return d
    return None


class LowRamTTSWorker:
    def __init__(self, models_dir: Path, idle_ttl_sec: float = 45.0) -> None:
        self.models_dir = models_dir
        self.idle_ttl_sec = max(0.0, float(idle_ttl_sec))
        self.lock = threading.Lock()
        self.last_used_mono = time.monotonic()
        self.active_engine = "unloaded"
        self.kokoro = None
        self.kokoro_voices = None
        self.piper_hi = None
        self._proc = psutil.Process(os.getpid())
        self._stop_requested = False

    def rss_mb(self) -> float:
        return round(self._proc.memory_info().rss / (1024.0 * 1024.0), 1)

    def unload(self) -> Dict[str, Any]:
        with self.lock:
            self.kokoro = None
            self.kokoro_voices = None
            self.piper_hi = None
            self.active_engine = "unloaded"
            gc.collect()
            return {"ok": True, "engine": "unloaded", "rss_mb": self.rss_mb()}

    def _ensure_kokoro(self) -> Any:
        if self.kokoro is not None:
            return self.kokoro
        # Mutual exclusion: release Hindi Piper before loading English Kokoro
        if self.piper_hi is not None:
            self.piper_hi = None
            gc.collect()

        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        model_path = None
        for name in ["kokoro-v1.0.int8.onnx", "kokoro-v0_19.int8.onnx", "kokoro-v0_19.onnx"]:
            cand = self.models_dir / name
            if cand.is_file():
                model_path = cand
                break
        if model_path is None:
            raise FileNotFoundError(f"Kokoro ONNX model not found in {self.models_dir}")

        voices_path = None
        for vname in ["voices-v1.0.bin", "voices.bin"]:
            cand = self.models_dir / vname
            if cand.is_file():
                voices_path = cand
                break
        if voices_path is None:
            raise FileNotFoundError(f"Kokoro voices.bin not found in {self.models_dir}")

        so = ort.SessionOptions()
        so.enable_cpu_mem_arena = False
        so.enable_mem_pattern = False
        so.intra_op_num_threads = 2
        so.inter_op_num_threads = 1
        sess = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])
        self.kokoro = Kokoro.from_session(sess, str(voices_path))
        self.kokoro_voices = self.kokoro.voices
        self.active_engine = "kokoro_int8" if "int8" in model_path.name else "kokoro_fp32"
        return self.kokoro

    def _ensure_piper_hi(self) -> Any:
        if self.piper_hi is not None:
            return self.piper_hi
        # Mutual exclusion: release Kokoro before loading Piper Hindi
        if self.kokoro is not None:
            self.kokoro = None
            self.kokoro_voices = None
            gc.collect()

        from piper.voice import PiperVoice

        m_path = self.models_dir / "piper-hi.onnx"
        c_path = self.models_dir / "piper-hi.onnx.json"
        if not m_path.is_file():
            raise FileNotFoundError(f"Piper Hindi model not found: {m_path}")
        self.piper_hi = PiperVoice.load(str(m_path), str(c_path) if c_path.is_file() else None)
        self.active_engine = "piper_hi"
        return self.piper_hi

    def _build_kokoro_voice(
        self,
        primary: str,
        secondary: str,
        blend_mix: float,
        emotion: str,
        emotion_strength: float,
    ) -> Any:
        voices = self.kokoro_voices
        if voices is None:
            return primary or "af_bella"
        keys = set(getattr(voices, "files", [])) or set(voices.keys()) if hasattr(voices, "keys") else set()
        p_name = primary if primary in keys else ("af_bella" if "af_bella" in keys else next(iter(keys), "af_sarah"))
        vec = np.array(voices[p_name], dtype=np.float32)

        if secondary and secondary in keys and secondary != p_name and blend_mix > 0.01:
            w = max(0.0, min(0.65, float(blend_mix)))
            vec = (1.0 - w) * vec + w * np.array(voices[secondary], dtype=np.float32)

        emo_voice, emo_w, _ = EMOTION_KOKORO_MOD.get(emotion, EMOTION_KOKORO_MOD["neutral"])
        eff_w = max(0.0, min(0.45, emo_w * max(0.0, min(1.5, emotion_strength))))
        if eff_w > 0.02 and emo_voice in keys:
            vec = (1.0 - eff_w) * vec + eff_w * np.array(voices[emo_voice], dtype=np.float32)
        return vec

    def synthesize_clause(self, req: Dict[str, Any]) -> Dict[str, Any]:
        text = (req.get("text") or "").strip()
        if not text:
            return {"ok": False, "error": "Empty clause"}

        lang_pref = (req.get("lang") or "auto").lower()
        emotion = (req.get("emotion") or "neutral").lower()
        emo_str = float(req.get("emotion_strength", 0.85))
        speed = float(req.get("speed", 1.0))
        en_voice = (req.get("en_voice") or "af_bella").strip()
        en_blend_voice = (req.get("en_blend_voice") or "af_sarah").strip()
        en_blend_mix = float(req.get("en_blend_mix", 0.15))

        if lang_pref == "hi" or (lang_pref == "auto" and _DEVANAGARI_RE.search(text)):
            use_hi = True
        else:
            use_hi = False

        with self.lock:
            self.last_used_mono = time.monotonic()
            self._stop_requested = False

            if use_hi:
                pv = self._ensure_piper_hi()
                from piper.config import SynthesisConfig

                ls, ns, nw, vol = EMOTION_PIPER_STYLE.get(emotion, EMOTION_PIPER_STYLE["neutral"])
                e_blend = max(0.0, min(1.5, emo_str))
                ls_adj = 1.0 + (ls - 1.0) * e_blend
                ns_adj = 0.667 + (ns - 0.667) * e_blend
                nw_adj = 0.80 + (nw - 0.80) * e_blend
                vol_adj = 1.0 + (vol - 1.0) * min(1.0, e_blend)
                final_length = max(0.65, min(1.45, ls_adj / max(0.65, min(1.45, speed))))

                syn_cfg = SynthesisConfig(
                    length_scale=final_length,
                    noise_scale=max(0.35, min(0.98, ns_adj)),
                    noise_w_scale=max(0.50, min(1.00, nw_adj)),
                    normalize_audio=True,
                    volume=max(0.65, min(1.15, vol_adj)),
                )
                pcm_parts = [chunk.audio_int16_bytes for chunk in pv.synthesize(text, syn_cfg)]
                raw_bytes = b"".join(pcm_parts)
                sr = int(getattr(pv.config, "sample_rate", 22050))
                engine_used = "piper_hi"
            else:
                kk = self._ensure_kokoro()
                _, _, emo_spd = EMOTION_KOKORO_MOD.get(emotion, EMOTION_KOKORO_MOD["neutral"])
                spd_adj = 1.0 + (emo_spd - 1.0) * max(0.0, min(1.5, emo_str))
                final_speed = max(0.72, min(1.40, speed * spd_adj))
                voice_vec = self._build_kokoro_voice(en_voice, en_blend_voice, en_blend_mix, emotion, emo_str)
                lang_code = "en-gb" if en_voice.startswith("b") else "en-us"
                samples, sr = kk.create(text, voice=voice_vec, speed=final_speed, lang=lang_code)
                pcm = np.clip(np.asarray(samples, dtype=np.float32) * 32767.0, -32767.0, 32767.0).astype("<i2")
                raw_bytes = pcm.tobytes()
                engine_used = self.active_engine

            self.last_used_mono = time.monotonic()
            b64 = base64.b64encode(raw_bytes).decode("ascii")
            return {
                "ok": True,
                "sample_rate": int(sr),
                "pcm16_b64": b64,
                "samples": len(raw_bytes) // 2,
                "engine": engine_used,
                "rss_mb": self.rss_mb(),
            }

    def status(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "ok": True,
                "engine": self.active_engine,
                "rss_mb": self.rss_mb(),
                "models_dir": str(self.models_dir),
                "has_kokoro": any((self.models_dir / n).is_file() for n in ["kokoro-v1.0.int8.onnx", "kokoro-v0_19.int8.onnx", "kokoro-v0_19.onnx"]),
                "has_piper_hi": (self.models_dir / "piper-hi.onnx").is_file(),
                "idle_ttl_sec": self.idle_ttl_sec,
            }


def main() -> None:
    models_dir = find_models_dir(sys.argv[1] if len(sys.argv) > 1 else None)
    if not models_dir:
        sys.stdout.write(json.dumps({"ok": False, "error": "No tts_models folder found"}) + "\n")
        sys.stdout.flush()
        return

    ttl = float(os.environ.get("AURA_TTS_IDLE_TTL", "45"))
    worker = LowRamTTSWorker(models_dir, idle_ttl_sec=ttl)

    def _idle_watchdog() -> None:
        while True:
            time.sleep(2.0)
            if worker.idle_ttl_sec <= 0.0:
                continue
            if worker.active_engine != "unloaded" and (time.monotonic() - worker.last_used_mono) >= worker.idle_ttl_sec:
                worker.unload()

    threading.Thread(target=_idle_watchdog, daemon=True).start()

    while True:
        line = sys.stdin.readline()
        if not line:
            break
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except Exception as exc:
            resp = {"ok": False, "error": f"Bad JSON: {exc}"}
        else:
            cmd = req.get("cmd", "synth")
            if cmd == "status":
                resp = worker.status()
            elif cmd == "unload":
                resp = worker.unload()
            elif cmd == "set_ttl":
                worker.idle_ttl_sec = max(0.0, float(req.get("ttl_sec", 45.0)))
                resp = worker.status()
            elif cmd == "quit":
                resp = worker.unload()
                sys.stdout.write(json.dumps(resp) + "\n")
                sys.stdout.flush()
                break
            else:
                try:
                    resp = worker.synthesize_clause(req)
                except Exception as exc:
                    resp = {"ok": False, "error": str(exc), "rss_mb": worker.rss_mb()}

        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
