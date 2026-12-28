"""Gemini API client (structured emotion/action director + voice audio) and failover mic recorder."""

from __future__ import annotations

import array
import base64
import io
import math
import time
from typing import Any, Callable, Dict, List, Optional
import wave

import requests

from audio_devices import MicPriorityManager, resample_pcm16
from config import build_generate_endpoint, get_api_key, get_mic_settings, get_model_id, get_use_vertex
from emotion_action_engine import DirectedReply, VALID_ACTIONS, VALID_EMOTIONS, parse_director_response


_SYSTEM_PROMPT = (
    "You are AKIRA, a calm, thoughtful, natural anime AI companion represented by a live avatar. "
    "Reply concisely in natural spoken phrasing (1 to 3 sentences, plain speech, no markdown, no bullets). "
    "Keep facial expressions subtle and NOT forced or exaggerated: default to 'neutral' with intensity 0.35-0.55 "
    "for ordinary conversation, and reserve stronger emotions (0.60-0.80) only for genuinely emotional moments. "
    "Return ONLY valid JSON with keys:\n"
    '  "reply": string (what you speak aloud),\n'
    f'  "emotion": one of {list(VALID_EMOTIONS)},\n'
    '  "intensity": number between 0.25 and 0.85,\n'
    f'  "action": one of {list(VALID_ACTIONS)},\n'
    '  "segments": array of 1 to 3 objects [{"text": "...", "emotion": "...", "action": "...", "intensity": 0.45}] '
    "splitting your reply only when the mood or gesture naturally changes."
)


def pcm16_rms(pcm_bytes: bytes) -> float:
    """Compute normalized 0..1 RMS energy on int16 mono PCM bytes."""
    if not pcm_bytes:
        return 0.0
    samples = array.array("h")
    samples.frombytes(pcm_bytes[: len(pcm_bytes) - (len(pcm_bytes) % 2)])
    n = len(samples)
    if n == 0:
        return 0.0
    acc = sum(s * s for s in samples)
    return min(1.0, math.sqrt(acc / float(n)) / 32768.0)


def encode_pcm16_wav_bytes(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    """Wrap int16 mono PCM bytes into an in-memory WAV container."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


class GeminiCompanionClient:
    """Gemini Developer REST client returning structured emotion/action replies."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        use_vertex: Optional[bool] = None,
        max_history_turns: int = 10,
        timeout_sec: float = 28.0,
    ) -> None:
        self.api_key = (api_key if api_key is not None else get_api_key()).strip()
        self.model = (model or get_model_id()).strip()
        self.use_vertex = get_use_vertex() if use_vertex is None else bool(use_vertex)
        self.max_history_turns = max(2, int(max_history_turns))
        self.timeout_sec = float(timeout_sec)
        self.history: List[Dict[str, Any]] = []
        self._session = requests.Session()

    def refresh_from_env(self) -> None:
        self.api_key = get_api_key().strip()
        self.model = get_model_id().strip()
        self.use_vertex = get_use_vertex()

    def has_key(self) -> bool:
        return bool(self.api_key)

    def clear_history(self) -> None:
        self.history.clear()

    def build_request_body(
        self,
        text: str = "",
        wav_bytes: Optional[bytes] = None,
        json_mode: bool = True,
    ) -> Dict[str, Any]:
        parts: List[Dict[str, Any]] = []
        if wav_bytes:
            parts.append(
                {
                    "text": (
                        text.strip()
                        if text and text.strip()
                        else "Listen carefully to the user's voice message and respond naturally in the required JSON format."
                    )
                }
            )
            parts.append(
                {
                    "inlineData": {
                        "mimeType": "audio/wav",
                        "data": base64.b64encode(wav_bytes).decode("ascii"),
                    }
                }
            )
        else:
            parts.append({"text": (text or "").strip()})

        contents = list(self.history[-(self.max_history_turns * 2) :])
        contents.append({"role": "user", "parts": parts})
        gen_cfg: Dict[str, Any] = {
            "temperature": 0.75,
            "maxOutputTokens": 420,
        }
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"

        return {
            "systemInstruction": {"parts": [{"text": _SYSTEM_PROMPT}]},
            "contents": contents,
            "generationConfig": gen_cfg,
        }

    def ask(self, text: str = "", wav_bytes: Optional[bytes] = None) -> Dict[str, Any]:
        """Send text or voice WAV to Gemini and return a DirectedReply dictionary."""
        if not self.api_key:
            return {"ok": False, "error": "Missing GEMINI_API_KEY in D:\\AI\\AURA\\.env"}
        if not (text or "").strip() and not wav_bytes:
            return {"ok": False, "error": "Empty message."}

        endpoint = build_generate_endpoint(self.model, use_vertex=self.use_vertex)
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": self.api_key,
        }

        resp = None
        for json_mode in (True, False):
            body = self.build_request_body(text=text, wav_bytes=wav_bytes, json_mode=json_mode)
            try:
                resp = self._session.post(endpoint, headers=headers, json=body, timeout=self.timeout_sec)
            except requests.RequestException as exc:
                return {"ok": False, "error": f"Network error: {exc}"}
            if resp.ok:
                break
            # Retry without responseMimeType only if model rejected JSON mode (HTTP 400).
            if json_mode and resp.status_code == 400 and "responsemimetype" in resp.text.lower():
                continue
            break

        if resp is None or not resp.ok:
            code = resp.status_code if resp is not None else 0
            detail = (resp.text[:320] if resp is not None else "No response").strip()
            return {"ok": False, "status_code": code, "error": f"Gemini HTTP {code}: {detail}"}

        try:
            data = resp.json()
            candidates = data.get("candidates") or []
            reply_parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
            raw_text = "\n".join(
                str(p.get("text") or "").strip()
                for p in reply_parts
                if p.get("text") and not p.get("thought")
            ).strip()
        except Exception as exc:
            return {"ok": False, "error": f"Malformed Gemini JSON response: {exc}"}

        if not raw_text:
            return {"ok": False, "error": "Empty response from Gemini."}

        directed: DirectedReply = parse_director_response(raw_text)
        if not directed.reply:
            return {"ok": False, "error": "Parsed reply text was empty."}

        user_mem = (text or "[Voice message]").strip()
        self.history.append({"role": "user", "parts": [{"text": user_mem}]})
        self.history.append({"role": "model", "parts": [{"text": directed.reply}]})
        if len(self.history) > self.max_history_turns * 2:
            self.history = self.history[-(self.max_history_turns * 2) :]

        return {
            "ok": True,
            "directed": directed,
            "reply": directed.reply,
            "emotion": directed.emotion,
            "action": directed.action,
            "intensity": directed.intensity,
            "segments": list(directed.segments),
            "source": directed.source,
            "model": self.model,
        }

    def close(self) -> None:
        self._session.close()


class EarsRecorder:
    """In-memory VAD/PTT recorder that automatically fails over across the Mic Priority List."""

    def __init__(self, priority_manager: MicPriorityManager) -> None:
        self.priority_manager = priority_manager
        cfg = get_mic_settings()
        self.sample_rate = int(cfg["sample_rate"])
        self.silence_rms = float(cfg["silence_rms"])
        self.silence_stop_sec = float(cfg["silence_stop_sec"])
        self.max_duration_sec = 14.0
        self._stop_requested = False

    def stop(self) -> None:
        self._stop_requested = True

    def record_utterance(
        self,
        on_level: Optional[Callable[[float], None]] = None,
        on_device_selected: Optional[Callable[[str, str], None]] = None,
    ) -> Dict[str, Any]:
        """Try prioritized mics in order until one opens cleanly and captures speech."""
        try:
            import sounddevice as sd
        except Exception as exc:
            return {"ok": False, "error": f"Audio input unavailable: {exc}"}

        candidates = self.priority_manager.get_ordered_candidates()
        if not candidates:
            return {"ok": False, "error": "No enabled microphones found."}

        self._stop_requested = False
        errors: List[str] = []

        for rank_idx, dev_info in enumerate(candidates):
            dev_idx = dev_info["index"] if dev_info else None
            dev_name = dev_info["name"] if dev_info else "System Default"
            capture_rate = self.sample_rate
            if dev_info and "wasapi" in str(dev_info.get("hostapi", "")).lower():
                capture_rate = int(dev_info.get("default_samplerate") or self.sample_rate)

            chunks: List[bytes] = []
            block_size = max(128, int(capture_rate * 0.05))
            speech_seen = False
            started_at = time.monotonic()
            last_voice_at = started_at

            def _callback(indata, _frames, _time_info, _status) -> None:
                nonlocal speech_seen, last_voice_at
                raw = bytes(indata)
                chunks.append(raw)
                rms = pcm16_rms(raw)
                now = time.monotonic()
                if rms >= self.silence_rms:
                    speech_seen = True
                    last_voice_at = now
                if on_level is not None:
                    try:
                        on_level(min(1.0, rms * 8.5))
                    except Exception:
                        pass

            try:
                stream = sd.RawInputStream(
                    samplerate=capture_rate,
                    device=dev_idx,
                    channels=1,
                    dtype="int16",
                    blocksize=block_size,
                    callback=_callback,
                )
            except Exception as exc:
                errors.append(f"{dev_name}: {exc}")
                continue

            if on_device_selected is not None:
                try:
                    note = "fallback" if rank_idx > 0 else "primary"
                    on_device_selected(dev_name, note)
                except Exception:
                    pass

            try:
                with stream:
                    while not self._stop_requested:
                        time.sleep(0.05)
                        now = time.monotonic()
                        if now - started_at >= self.max_duration_sec:
                            break
                        if speech_seen and (now - last_voice_at >= self.silence_stop_sec):
                            break
                        if not speech_seen and (now - started_at >= 6.5):
                            break
            except Exception as exc:
                errors.append(f"{dev_name} stream error: {exc}")
                continue

            if not chunks or not speech_seen:
                return {"ok": False, "error": "No speech detected.", "device": dev_name}

            pcm_bytes = b"".join(chunks)
            if capture_rate != self.sample_rate:
                pcm_bytes = resample_pcm16(pcm_bytes, capture_rate, self.sample_rate)
            wav_bytes = encode_pcm16_wav_bytes(pcm_bytes, sample_rate=self.sample_rate)
            duration_sec = round(len(pcm_bytes) / float(2 * self.sample_rate), 2)
            return {
                "ok": True,
                "wav_bytes": wav_bytes,
                "duration_sec": duration_sec,
                "sample_rate": self.sample_rate,
                "device": dev_name,
                "used_fallback": rank_idx > 0,
            }

        return {"ok": False, "error": "All microphones failed: " + " | ".join(errors)}
