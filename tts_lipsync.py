"""Multi-backend TTS (SAPI / Edge-TTS / Piper) and 20 ms A/I/U/E/O viseme + emotion/action choreographer."""

from __future__ import annotations

import array
import asyncio
from dataclasses import dataclass
import io
import math
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from audio_devices import MicPriorityManager, match_device, list_audio_devices, resample_pcm16
from config import PIPER_MODELS_DIR, TTS_SAMPLE_RATE, get_edge_tts_voice, get_tts_backend, get_tts_rate
from emotion_action_engine import CueEvent, build_cue_timeline, sanitize_spoken_text


@dataclass(frozen=True)
class AvatarFrame:
    """Instantaneous synchronized lip visemes + emotion + action state."""

    speaking: bool
    amp: float
    a: float
    i: float
    u: float
    e: float
    o: float
    emotion: str
    action: str
    intensity: float
    word: str
    cue_text: str
    backend: str


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, float(v)))


def synthesize_sapi_pcm(text: str, rate: int = 1) -> Tuple[bytes, int]:
    """Synthesize offline via Windows SAPI SpMemoryStream (~0 MB persistent RAM)."""
    import comtypes
    import comtypes.client

    clean = sanitize_spoken_text(text)
    if not clean:
        return b"", TTS_SAMPLE_RATE

    comtypes.CoInitialize()
    try:
        voice = comtypes.client.CreateObject("SAPI.SpVoice")
        try:
            voices = voice.GetVoices()
            for i in range(voices.Count):
                desc = voices.Item(i).GetDescription()
                if any(tok in desc.lower() for tok in ("zira", "hazel", "aria", "eva", "jenny", "female")):
                    voice.Voice = voices.Item(i)
                    break
        except Exception:
            pass

        voice.Rate = max(-10, min(10, int(rate)))
        stream = comtypes.client.CreateObject("SAPI.SpMemoryStream")
        stream.Format.Type = 22  # SAFT22kHz16BitMono
        voice.AudioOutputStream = stream
        voice.Speak(clean)
        raw = bytes(stream.GetData())
        return raw[: len(raw) - (len(raw) % 2)], TTS_SAMPLE_RATE
    finally:
        try:
            comtypes.CoUninitialize()
        except Exception:
            pass


def _decode_mp3_to_pcm16(mp3_bytes: bytes, target_rate: int = TTS_SAMPLE_RATE) -> Tuple[bytes, int]:
    """Decode Edge-TTS MP3 bytes to mono int16 PCM via PyAV (bundled with faster-whisper)."""
    import av
    import numpy as np

    container = av.open(io.BytesIO(mp3_bytes), format="mp3")
    resampler = av.AudioResampler(format="s16", layout="mono", rate=target_rate)
    chunks: List[bytes] = []
    for frame in container.decode(audio=0):
        out_frames = resampler.resample(frame)
        if not isinstance(out_frames, list):
            out_frames = [out_frames]
        for of in out_frames:
            arr = of.to_ndarray()
            chunks.append(np.asarray(arr, dtype=np.int16).tobytes())
    container.close()
    raw = b"".join(chunks)
    return raw[: len(raw) - (len(raw) % 2)], target_rate


def synthesize_edge_pcm(text: str, rate: int = 1, voice: Optional[str] = None) -> Tuple[bytes, int]:
    """Synthesize neural speech with Edge-TTS and decode to PCM16."""
    import edge_tts

    clean = sanitize_spoken_text(text)
    if not clean:
        return b"", TTS_SAMPLE_RATE

    rate_pct = int(max(-30, min(40, (int(rate) - 1) * 8)))
    rate_str = f"{rate_pct:+d}%"
    voice_name = (voice or get_edge_tts_voice()).strip()

    async def _run() -> bytes:
        comm = edge_tts.Communicate(clean, voice=voice_name, rate=rate_str)
        mp3 = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                mp3.extend(chunk["data"])
        return bytes(mp3)

    mp3_bytes = asyncio.run(_run())
    if not mp3_bytes:
        raise RuntimeError("Edge-TTS returned empty audio stream.")
    return _decode_mp3_to_pcm16(mp3_bytes, target_rate=TTS_SAMPLE_RATE)


class _PiperHolder:
    """Lazy-loads local Piper ONNX voice only if user selects Piper backend."""

    def __init__(self) -> None:
        self._voice: Any = None
        self._sample_rate: int = TTS_SAMPLE_RATE
        self._lock = threading.Lock()

    def synthesize(self, text: str, rate: int = 1) -> Tuple[bytes, int]:
        from piper import PiperVoice

        clean = sanitize_spoken_text(text)
        if not clean:
            return b"", TTS_SAMPLE_RATE

        with self._lock:
            if self._voice is None:
                candidates = sorted(PIPER_MODELS_DIR.glob("*.onnx"))
                if not candidates:
                    raise FileNotFoundError(f"No Piper .onnx voice found in {PIPER_MODELS_DIR}")
                # Prefer English voice if present, otherwise first available model.
                chosen = next((c for c in candidates if "en" in c.name.lower()), candidates[0])
                self._voice = PiperVoice.load(str(chosen))
                self._sample_rate = int(getattr(self._voice.config, "sample_rate", TTS_SAMPLE_RATE))

            pcm_parts: List[bytes] = []
            for chunk in self._voice.synthesize(clean):
                pcm_parts.append(bytes(chunk.audio_int16_bytes))
            raw = b"".join(pcm_parts)
            return raw[: len(raw) - (len(raw) % 2)], self._sample_rate

    def unload(self) -> None:
        with self._lock:
            self._voice = None


_PIPER_HOLDER = _PiperHolder()


def synthesize_tts(
    text: str,
    backend: str = "sapi",
    rate: int = 1,
) -> Tuple[bytes, int, str]:
    """Synthesize PCM16 speech using selected backend with graceful SAPI fallback."""
    chosen = (backend or "sapi").strip().lower()
    if chosen == "edge":
        try:
            pcm, sr = synthesize_edge_pcm(text, rate=rate)
            if pcm:
                return pcm, sr, "edge"
        except Exception:
            pass
    elif chosen == "piper":
        try:
            pcm, sr = _PIPER_HOLDER.synthesize(text, rate=rate)
            if pcm:
                return pcm, sr, "piper"
        except Exception:
            pass
    else:
        _PIPER_HOLDER.unload()

    pcm, sr = synthesize_sapi_pcm(text, rate=rate)
    return pcm, sr, "sapi"


_VISEME_KEYS = ("aa", "ih", "ou", "ee", "oh")

# Ordered longest-match phonetic rules mapping English/Romaji graphemes -> VRM lip-sync visemes.
# 'closed' inserts a brief natural lip closure on bilabial consonants (m, b, p).
_PHONEME_RULES: Tuple[Tuple[str, str], ...] = (
    ("oo", "ou"), ("ou", "ou"), ("ew", "ou"), ("ui", "ou"),
    ("ee", "ih"), ("ea", "ih"), ("ie", "ih"),
    ("ai", "ee"), ("ay", "ee"), ("ei", "ee"), ("ey", "ee"),
    ("oa", "oh"), ("ow", "oh"), ("aw", "oh"), ("au", "oh"), ("oh", "oh"),
    ("aa", "aa"), ("ah", "aa"), ("ar", "aa"), ("er", "ee"), ("or", "oh"), ("ir", "ih"),
    ("a", "aa"), ("i", "ih"), ("u", "ou"), ("e", "ee"), ("o", "oh"), ("y", "ih"),
    ("m", "closed"), ("b", "closed"), ("p", "closed"),
    ("f", "ih"), ("v", "ih"), ("s", "ih"), ("z", "ih"), ("w", "ou"),
)


def word_to_visemes(word: str) -> List[str]:
    """Convert a spoken word into a crisp VRM lip-sync sequence (aa, ih, ou, ee, oh, closed)."""
    clean = re.sub(r"[^a-z]", "", (word or "").lower())
    if not clean:
        return []
    # Silent trailing 'e' heuristic (e.g. 'make', 'nice', 'home') keeps vowel ending natural.
    if len(clean) >= 3 and clean.endswith("e") and clean[-2] not in "aeiouy":
        clean = clean[:-1]

    seq: List[str] = []
    idx = 0
    while idx < len(clean):
        matched = None
        for token, vis in _PHONEME_RULES:
            if clean.startswith(token, idx):
                matched = (token, vis)
                break
        if matched:
            tok, vis = matched
            if not seq or seq[-1] != vis:
                seq.append(vis)
            idx += len(tok)
        else:
            idx += 1

    # Ensure every voiced word has at least one vowel target.
    if not any(v in _VISEME_KEYS for v in seq):
        seq.append("aa")
    return seq


def build_viseme_timeline(
    pcm_bytes: bytes,
    text: str,
    sample_rate: int = TTS_SAMPLE_RATE,
    hop_ms: int = 20,
    segments: Optional[List[Dict[str, Any]]] = None,
    backend: str = "sapi",
) -> Tuple[List[AvatarFrame], List[CueEvent]]:
    """Extract 20 ms dual-signal (phonetic + spectral F1/F2) A(aa)/I(ih)/U(ou)/E(ee)/O(oh) visemes."""
    if not pcm_bytes:
        return [], []

    samples_arr = array.array("h")
    samples_arr.frombytes(pcm_bytes[: len(pcm_bytes) - (len(pcm_bytes) % 2)])
    n_total = len(samples_arr)
    if n_total == 0:
        return [], []

    hop = max(1, int(sample_rate * hop_ms / 1000))
    n_frames = max(1, int(math.ceil(n_total / float(hop))))
    duration_sec = n_total / float(sample_rate)

    try:
        import numpy as np
        np_samples = np.frombuffer(pcm_bytes[: n_total * 2], dtype=np.int16).astype(np.float32) / 32768.0
        use_np = True
    except Exception:
        np_samples = None
        use_np = False

    raw_rms: List[float] = []
    band_low: List[float] = []    # 150-550 Hz   -> ou / oh
    band_mid: List[float] = []    # 550-1250 Hz  -> aa / oh
    band_hi: List[float] = []     # 1250-3400 Hz -> ih / ee
    win_len = max(hop, int(sample_rate * 0.032))

    if use_np and np_samples is not None:
        n_fft = 1024
        freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))
        m_low = (freqs >= 150.0) & (freqs < 550.0)
        m_mid = (freqs >= 550.0) & (freqs < 1250.0)
        m_hi = (freqs >= 1250.0) & (freqs < 3400.0)
        hann = np.hanning(win_len).astype(np.float32)

        for idx in range(n_frames):
            s0 = idx * hop
            seg = np_samples[s0 : s0 + win_len]
            rms_seg = np_samples[s0 : s0 + hop]
            if len(rms_seg) == 0:
                raw_rms.append(0.0)
                band_low.append(0.0)
                band_mid.append(0.0)
                band_hi.append(0.0)
                continue
            raw_rms.append(float(np.sqrt(np.mean(rms_seg * rms_seg))))
            if len(seg) < win_len:
                padded = np.zeros(win_len, dtype=np.float32)
                padded[: len(seg)] = seg
                seg = padded
            spec = np.abs(np.fft.rfft(seg * hann, n=n_fft))
            band_low.append(float(np.mean(spec[m_low])) if np.any(m_low) else 0.0)
            band_mid.append(float(np.mean(spec[m_mid])) if np.any(m_mid) else 0.0)
            band_hi.append(float(np.mean(spec[m_hi])) if np.any(m_hi) else 0.0)
    else:
        for idx in range(n_frames):
            seg = samples_arr[idx * hop : (idx + 1) * hop]
            m = len(seg)
            if m == 0:
                raw_rms.append(0.0)
                band_low.append(0.0)
                band_mid.append(0.0)
                band_hi.append(0.0)
                continue
            rms = math.sqrt(sum(s * s for s in seg) / float(m)) / 32768.0
            diff = (math.sqrt(sum((seg[k] - seg[k - 1]) ** 2 for k in range(1, m)) / float(max(1, m - 1))) / 32768.0) if m > 1 else 0.0
            raw_rms.append(rms)
            band_hi.append(diff)
            band_mid.append(rms * 0.7)
            band_low.append(max(0.0, rms - diff * 0.6))

    sorted_rms = sorted(raw_rms)
    peak = max(sorted_rms[min(len(sorted_rms) - 1, int(len(sorted_rms) * 0.96))], 0.035)
    cues = build_cue_timeline(
        reply=text,
        total_duration_sec=duration_sec,
        segments=segments,
        rms_peak_hint=min(1.0, peak * 3.5),
    )

    # Align words and their phonetic A(aa)/I(ih)/U(ou)/E(ee)/O(oh) sequences to voiced frames.
    words = [w for w in re.split(r"\s+", sanitize_spoken_text(text)) if w]
    voiced = [i for i, val in enumerate(raw_rms) if val > peak * 0.08] or list(range(n_frames))
    word_for_frame = [""] * n_frames
    phoneme_for_frame: List[Optional[str]] = [None] * n_frames
    if words:
        weights = [max(1, len(re.sub(r"[^a-zA-Z0-9]", "", w)) or 1) for w in words]
        total_w = float(sum(weights))
        cum = 0.0
        nv = len(voiced)
        bounds: List[Tuple[int, int, str, List[str]]] = []
        for w, wt in zip(words, weights):
            sv = int(round((cum / total_w) * nv))
            cum += wt
            ev = int(round((cum / total_w) * nv))
            sf = voiced[min(sv, nv - 1)]
            ef = voiced[min(max(sv, ev - 1), nv - 1)]
            bounds.append((sf, ef, w, word_to_visemes(w)))
        bi = 0
        for fi in range(n_frames):
            while bi + 1 < len(bounds) and fi > bounds[bi][1]:
                bi += 1
            sf, ef, cur_w, seq = bounds[bi]
            if fi >= sf:
                word_for_frame[fi] = cur_w
                if seq:
                    rel = (fi - sf) / float(max(1, ef - sf + 1))
                    pi = min(len(seq) - 1, int(rel * len(seq)))
                    phoneme_for_frame[fi] = seq[pi]

    frames: List[AvatarFrame] = []
    s_amp = s_a = s_i = s_u = s_e = s_o = 0.0
    cue_idx = 0

    for fi in range(n_frames):
        t_sec = (fi * hop_ms) / 1000.0
        while cue_idx + 1 < len(cues) and t_sec >= cues[cue_idx].end_sec:
            cue_idx += 1
        cue = cues[cue_idx] if cues else CueEvent(0.0, duration_sec, "neutral", "idle", 0.3, "")

        norm_amp = _clamp01(raw_rms[fi] / peak)
        if norm_amp < 0.045:
            norm_amp = 0.0

        lo, mi, hi = band_low[fi], band_mid[fi], band_hi[fi]
        bsum = lo + mi + hi + 1e-6
        r_lo, r_mi, r_hi = lo / bsum, mi / bsum, hi / bsum
        ph = phoneme_for_frame[fi]

        if norm_amp > 0.0 and ph != "closed":
            # Spectral F1/F2 formant scores.
            spec_scores = {
                "aa": _clamp01(r_mi * 1.45 + 0.15),
                "ih": _clamp01(r_hi * 1.85 - 0.12),
                "ee": _clamp01(r_hi * 1.15 + r_mi * 0.55 - 0.18),
                "oh": _clamp01(r_lo * 1.35 + r_mi * 0.45 - 0.10),
                "ou": _clamp01(r_lo * 1.70 - 0.18),
            }
            if ph in _VISEME_KEYS:
                # Dual-signal blend: 65% phonetic target + 35% live audio spectral shape.
                scores = {
                    k: (0.65 if k == ph else 0.05) + 0.35 * spec_scores[k]
                    for k in _VISEME_KEYS
                }
            else:
                scores = spec_scores

            # Natural single-winner coarticulation (crisp vowel without muddy 5-way blend).
            top_k = max(_VISEME_KEYS, key=lambda k: scores[k])
            top_v = max(scores[top_k], 1e-4)
            target_v = {
                k: _clamp01(norm_amp * (scores[k] / top_v) * (1.0 if k == top_k else 0.24))
                for k in _VISEME_KEYS
            }
            t_a, t_i, t_u, t_e, t_o = target_v["aa"], target_v["ih"], target_v["ou"], target_v["ee"], target_v["oh"]
        else:
            t_a = t_i = t_u = t_e = t_o = 0.0

        alpha_amp = 0.68 if norm_amp > s_amp else 0.48
        s_amp += alpha_amp * (norm_amp - s_amp)
        alpha_v = 0.64 if (norm_amp > 0.0 and ph != "closed") else 0.52
        s_a += alpha_v * (t_a - s_a)
        s_i += alpha_v * (t_i - s_i)
        s_u += alpha_v * (t_u - s_u)
        s_e += alpha_v * (t_e - s_e)
        s_o += alpha_v * (t_o - s_o)

        frames.append(
            AvatarFrame(
                speaking=True,
                amp=round(s_amp, 3),
                a=round(s_a, 3),
                i=round(s_i, 3),
                u=round(s_u, 3),
                e=round(s_e, 3),
                o=round(s_o, 3),
                emotion=cue.emotion,
                action=cue.action,
                intensity=cue.intensity,
                word=word_for_frame[fi],
                cue_text=cue.text,
                backend=backend,
            )
        )

    return frames, cues


class SpeechChoreographer:
    """Synthesizes, plays audio on preferred speaker, and exposes audio-clock avatar frames."""

    def __init__(self, priority_manager: MicPriorityManager, hop_ms: int = 20) -> None:
        self.priority_manager = priority_manager
        self.hop_ms = int(hop_ms)
        self._lock = threading.Lock()
        self._timeline: List[AvatarFrame] = []
        self._start_perf: float = 0.0
        self._speaking: bool = False
        self._stop_flag: bool = False
        self._last_emotion: str = "neutral"
        self._last_action: str = "idle"
        self._last_backend: str = get_tts_backend()

    def is_speaking(self) -> bool:
        with self._lock:
            return self._speaking

    def current_frame(self) -> AvatarFrame:
        with self._lock:
            if not self._speaking or not self._timeline:
                return AvatarFrame(
                    speaking=False,
                    amp=0.0, a=0.0, i=0.0, u=0.0, e=0.0, o=0.0,
                    emotion=self._last_emotion,
                    action="idle",
                    intensity=0.35,
                    word="",
                    cue_text="",
                    backend=self._last_backend,
                )
            elapsed = time.perf_counter() - self._start_perf
            idx = int(elapsed * 1000.0 / self.hop_ms)
            if idx >= len(self._timeline):
                return AvatarFrame(
                    speaking=False,
                    amp=0.0, a=0.0, i=0.0, u=0.0, e=0.0, o=0.0,
                    emotion=self._last_emotion,
                    action="idle",
                    intensity=0.35,
                    word="",
                    cue_text="",
                    backend=self._last_backend,
                )
            frame = self._timeline[max(0, idx)]
            self._last_emotion = frame.emotion
            self._last_action = frame.action
            return frame

    def stop(self) -> None:
        with self._lock:
            self._stop_flag = True
            self._speaking = False
            self._timeline = []
            self._last_action = "idle"
        try:
            import sounddevice as sd
            sd.stop()
        except Exception:
            pass

    def speak_async(
        self,
        text: str,
        segments: Optional[List[Dict[str, Any]]] = None,
        play_audio: bool = True,
        on_backend_used: Optional[Callable[[str], None]] = None,
        on_done: Optional[Callable[[], None]] = None,
    ) -> None:
        """Synthesize + play speech and drive live synchronized emotion/action/viseme frames."""
        self.stop()

        def _worker() -> None:
            try:
                backend_pref = self.priority_manager.tts_backend or get_tts_backend()
                rate_pref = self.priority_manager.tts_rate if self.priority_manager.tts_rate is not None else get_tts_rate()
                pcm_bytes, sr, used_backend = synthesize_tts(text, backend=backend_pref, rate=rate_pref)
                if not pcm_bytes:
                    return

                if on_backend_used is not None:
                    try:
                        on_backend_used(used_backend)
                    except Exception:
                        pass

                frames, _cues = build_viseme_timeline(
                    pcm_bytes=pcm_bytes,
                    text=text,
                    sample_rate=sr,
                    hop_ms=self.hop_ms,
                    segments=segments,
                    backend=used_backend,
                )
                dur = (len(pcm_bytes) // 2) / float(sr)

                with self._lock:
                    self._stop_flag = False
                    self._timeline = frames
                    self._last_backend = used_backend
                    self._start_perf = time.perf_counter()
                    self._speaking = True

                if play_audio:
                    try:
                        import sounddevice as sd
                        outputs = list_audio_devices()["outputs"]
                        dev_info = match_device(self.priority_manager.output_device, outputs)
                        dev_idx = dev_info["index"] if dev_info else None
                        out_sr = sr
                        play_pcm = pcm_bytes
                        if dev_info and "wasapi" in str(dev_info.get("hostapi", "")).lower():
                            out_sr = int(dev_info.get("default_samplerate") or sr)
                            if out_sr != sr:
                                play_pcm = resample_pcm16(pcm_bytes, sr, out_sr)
                        chunk_bytes = max(256, int(out_sr * 0.04) * 2)
                        with sd.RawOutputStream(samplerate=out_sr, device=dev_idx, channels=1, dtype="int16") as out:
                            for pos in range(0, len(play_pcm), chunk_bytes):
                                with self._lock:
                                    if self._stop_flag:
                                        return
                                out.write(play_pcm[pos : pos + chunk_bytes])
                        return
                    except Exception:
                        pass

                deadline = self._start_perf + dur + 0.05
                while time.perf_counter() < deadline:
                    with self._lock:
                        if self._stop_flag:
                            return
                    time.sleep(0.02)
            finally:
                with self._lock:
                    self._speaking = False
                    self._last_action = "idle"
                if on_done is not None:
                    try:
                        on_done()
                    except Exception:
                        pass

        threading.Thread(target=_worker, daemon=True).start()
