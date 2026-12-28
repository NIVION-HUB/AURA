"""Audio device enumeration, stdlib PCM resampling, and Mic Priority List manager with failover."""

from __future__ import annotations

import array
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import MIC_PRIORITY_FILE


_SKIP_GENERIC_PREFIXES = (
    "microsoft sound mapper",
    "primary sound capture",
    "primary sound driver",
)


def resample_pcm16(pcm_bytes: bytes, src_rate: int, dst_rate: int) -> bytes:
    """Pure-stdlib linear PCM int16 mono resampler."""
    if not pcm_bytes or src_rate <= 0 or dst_rate <= 0 or src_rate == dst_rate:
        return pcm_bytes
    src = array.array("h")
    src.frombytes(pcm_bytes[: len(pcm_bytes) - (len(pcm_bytes) % 2)])
    n_in = len(src)
    if n_in < 2:
        return pcm_bytes
    n_out = max(1, int(round(n_in * (dst_rate / float(src_rate)))))
    ratio = (n_in - 1) / float(max(1, n_out - 1)) if n_out > 1 else 0.0
    out = array.array("h", [0]) * n_out
    for i in range(n_out):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        s0 = src[idx]
        s1 = src[idx + 1] if (idx + 1) < n_in else s0
        val = int(round(s0 + (s1 - s0) * frac))
        out[i] = max(-32768, min(32767, val))
    return out.tobytes()


def _preferred_host_rank(host_name: str) -> int:
    low = host_name.lower()
    if "directsound" in low:
        return 0
    if "wasapi" in low:
        return 1
    if "mme" in low:
        return 2
    return 3


def list_audio_devices(refresh_portaudio: bool = False) -> Dict[str, List[Dict[str, Any]]]:
    """Return deduplicated microphone (inputs) and speaker (outputs) lists."""
    try:
        import sounddevice as sd
        if refresh_portaudio:
            try:
                sd._terminate()
                sd._initialize()
            except Exception:
                pass
        raw_devs = list(sd.query_devices())
        hostapis = list(sd.query_hostapis())
    except Exception:
        return {"inputs": [], "outputs": []}

    def _collect(is_input: bool) -> List[Dict[str, Any]]:
        best_by_norm: Dict[str, Dict[str, Any]] = {}
        for idx, dev in enumerate(raw_devs):
            ch = int(dev.get("max_input_channels" if is_input else "max_output_channels") or 0)
            if ch <= 0:
                continue
            name = str(dev.get("name") or "").strip()
            if not name or name.lower().startswith(_SKIP_GENERIC_PREFIXES):
                continue
            h_idx = int(dev.get("hostapi") or 0)
            h_name = str(hostapis[h_idx]["name"]) if 0 <= h_idx < len(hostapis) else ""
            rank = _preferred_host_rank(h_name)
            norm_key = name[:28].lower()
            entry = {
                "index": idx,
                "name": name,
                "hostapi": h_name,
                "channels": ch,
                "default_samplerate": int(float(dev.get("default_samplerate") or 44100)),
                "rank": rank,
                "label": f"{name} ({h_name})" if h_name else name,
            }
            existing = best_by_norm.get(norm_key)
            if existing is None or rank < existing["rank"]:
                best_by_norm[norm_key] = entry
        return sorted(best_by_norm.values(), key=lambda x: (x["rank"], x["name"].lower()))

    return {"inputs": _collect(is_input=True), "outputs": _collect(is_input=False)}


def match_device(name_or_label: str, catalog_items: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Find best active catalog match for a saved device name."""
    target = (name_or_label or "").strip().lower()
    if not target:
        return None
    for item in catalog_items:
        if item["name"].lower() == target or item["label"].lower() == target:
            return item
    for item in catalog_items:
        iname = item["name"].lower()
        if target in iname or iname in target:
            return item
    return None


class MicPriorityManager:
    """Ordered microphone priority list with persistent ranking, hot-reconnect, pin override, and failover."""

    def __init__(self, prefs_file: Path = MIC_PRIORITY_FILE) -> None:
        self.prefs_file = Path(prefs_file)
        self.mic_priority: List[Dict[str, Any]] = []  # [{"name": str, "enabled": bool}]
        self.pinned_input: str = ""                    # Session/optional override
        self.output_device: str = ""                   # "" = System Default
        self.tts_backend: str = ""                     # "" = use .env default
        self.tts_rate: Optional[int] = None
        self.load()

    def load(self) -> None:
        if not self.prefs_file.exists():
            return
        try:
            data = json.loads(self.prefs_file.read_text(encoding="utf-8"))
        except Exception:
            return
        raw_list = data.get("mic_priority") or []
        cleaned: List[Dict[str, Any]] = []
        seen = set()
        for item in raw_list:
            if isinstance(item, str):
                name, enabled = item.strip(), True
            elif isinstance(item, dict):
                name = str(item.get("name") or "").strip()
                enabled = bool(item.get("enabled", True))
            else:
                continue
            key = name.lower()
            if name and key not in seen:
                seen.add(key)
                cleaned.append({"name": name, "enabled": enabled})
        self.mic_priority = cleaned
        self.pinned_input = str(data.get("pinned_input") or "").strip()
        self.output_device = str(data.get("output_device") or "").strip()
        backend = str(data.get("tts_backend") or "").strip().lower()
        self.tts_backend = backend if backend in ("", "sapi", "edge", "piper") else ""
        rate = data.get("tts_rate")
        self.tts_rate = int(rate) if isinstance(rate, (int, float)) else None

    def save(self) -> None:
        payload = {
            "mic_priority": self.mic_priority,
            "pinned_input": self.pinned_input,
            "output_device": self.output_device,
            "tts_backend": self.tts_backend,
            "tts_rate": self.tts_rate,
        }
        self.prefs_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.prefs_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp.replace(self.prefs_file)

    def sync_with_catalog(self, inputs: Optional[List[Dict[str, Any]]] = None, save_if_changed: bool = True) -> List[Dict[str, Any]]:
        """Append newly discovered mics without dropping disconnected saved devices."""
        if inputs is None:
            inputs = list_audio_devices()["inputs"]
        changed = False
        existing_keys = {entry["name"].lower() for entry in self.mic_priority}
        for dev in inputs:
            nm = str(dev.get("name") or "").strip()
            if not nm:
                continue
            matched = any(
                nm.lower() == k or nm.lower() in k or k in nm.lower()
                for k in existing_keys
            )
            if not matched:
                self.mic_priority.append({"name": nm, "enabled": True})
                existing_keys.add(nm.lower())
                changed = True
        if changed and save_if_changed:
            self.save()
        return inputs

    def move_up(self, name: str) -> bool:
        target = name.strip().lower()
        for idx, entry in enumerate(self.mic_priority):
            if entry["name"].lower() == target and idx > 0:
                self.mic_priority[idx - 1], self.mic_priority[idx] = self.mic_priority[idx], self.mic_priority[idx - 1]
                self.save()
                return True
        return False

    def move_down(self, name: str) -> bool:
        target = name.strip().lower()
        for idx, entry in enumerate(self.mic_priority):
            if entry["name"].lower() == target and idx < len(self.mic_priority) - 1:
                self.mic_priority[idx + 1], self.mic_priority[idx] = self.mic_priority[idx], self.mic_priority[idx + 1]
                self.save()
                return True
        return False

    def reorder(self, ordered_names: List[str]) -> None:
        by_key = {entry["name"].lower(): entry for entry in self.mic_priority}
        new_list: List[Dict[str, Any]] = []
        used = set()
        for name in ordered_names:
            key = str(name).strip().lower()
            if key in by_key and key not in used:
                new_list.append(by_key[key])
                used.add(key)
        for entry in self.mic_priority:
            key = entry["name"].lower()
            if key not in used:
                new_list.append(entry)
        self.mic_priority = new_list
        self.save()

    def set_enabled(self, name: str, enabled: bool) -> bool:
        target = name.strip().lower()
        for entry in self.mic_priority:
            if entry["name"].lower() == target:
                entry["enabled"] = bool(enabled)
                self.save()
                return True
        return False

    def remove_disconnected(self, name: str, inputs: Optional[List[Dict[str, Any]]] = None) -> bool:
        if inputs is None:
            inputs = list_audio_devices()["inputs"]
        if match_device(name, inputs) is not None:
            return False
        before = len(self.mic_priority)
        self.mic_priority = [e for e in self.mic_priority if e["name"].lower() != name.strip().lower()]
        if self.pinned_input.lower() == name.strip().lower():
            self.pinned_input = ""
        if len(self.mic_priority) != before:
            self.save()
            return True
        return False

    def set_pinned(self, name: str) -> None:
        self.pinned_input = (name or "").strip()
        self.save()

    def set_output_device(self, name: str) -> None:
        self.output_device = (name or "").strip()
        self.save()

    def set_tts_preferences(self, backend: Optional[str] = None, rate: Optional[int] = None) -> None:
        if backend is not None:
            b = backend.strip().lower()
            self.tts_backend = b if b in ("", "sapi", "edge", "piper") else self.tts_backend
        if rate is not None:
            self.tts_rate = max(-4, min(6, int(rate)))
        self.save()

    def get_ordered_candidates(self, inputs: Optional[List[Dict[str, Any]]] = None) -> List[Optional[Dict[str, Any]]]:
        """Return ordered live input device dicts to try (pin first, then priority order, then None fallback)."""
        if inputs is None:
            inputs = list_audio_devices()["inputs"]
        self.sync_with_catalog(inputs=inputs, save_if_changed=False)

        ordered: List[Optional[Dict[str, Any]]] = []
        seen_indices = set()

        if self.pinned_input:
            pin_match = match_device(self.pinned_input, inputs)
            if pin_match is not None:
                ordered.append(pin_match)
                seen_indices.add(pin_match["index"])

        for entry in self.mic_priority:
            if not entry.get("enabled", True):
                continue
            dev = match_device(entry["name"], inputs)
            if dev is not None and dev["index"] not in seen_indices:
                ordered.append(dev)
                seen_indices.add(dev["index"])

        # Always keep System Default as last-resort fallback if nothing matched explicitly.
        if not ordered:
            ordered.append(None)
        return ordered

    def get_active_device(self, inputs: Optional[List[Dict[str, Any]]] = None) -> Optional[Dict[str, Any]]:
        cands = self.get_ordered_candidates(inputs=inputs)
        return cands[0] if cands else None

    def get_view_rows(self, inputs: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
        """Return UI-ready prioritized rows including disconnected saved devices."""
        if inputs is None:
            inputs = list_audio_devices()["inputs"]
        self.sync_with_catalog(inputs=inputs, save_if_changed=False)
        active = self.get_active_device(inputs=inputs)
        active_idx = active["index"] if active is not None else None
        rows: List[Dict[str, Any]] = []
        for rank, entry in enumerate(self.mic_priority, start=1):
            dev = match_device(entry["name"], inputs)
            connected = dev is not None
            is_pinned = bool(self.pinned_input) and self.pinned_input.lower() == entry["name"].lower()
            is_active = connected and active_idx is not None and dev["index"] == active_idx
            rows.append(
                {
                    "rank": rank,
                    "name": entry["name"],
                    "label": dev["label"] if dev else f"{entry['name']} (Disconnected)",
                    "hostapi": dev["hostapi"] if dev else "Offline",
                    "default_samplerate": dev["default_samplerate"] if dev else 0,
                    "index": dev["index"] if dev else None,
                    "enabled": bool(entry.get("enabled", True)),
                    "connected": connected,
                    "pinned": is_pinned,
                    "active": is_active,
                }
            )
        return rows
