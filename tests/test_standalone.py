"""Headless verification suite for D:\AI\AURA."""

from __future__ import annotations

import json
import math
import struct
import sys
import tempfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP_DIR))

from audio_devices import MicPriorityManager
from bone_schema import FIXED_BONE_IDS, clamp_bone_deg, euler_xyz_deg_to_quat, export_vrm_pose_json, import_vrm_pose_json, load_vrma_pose_quats, quat_to_euler_xyz_deg
from config import DEFAULT_VRM_PATH, get_api_key, get_model_id, get_talking_vrma_path, load_dotenv, mask_api_key
from emotion_action_engine import build_cue_timeline, classify_text_cue, parse_director_response
from tts_lipsync import build_viseme_timeline, word_to_visemes


def _make_sine_pcm(freq: float, dur_sec: float = 0.6, sr: int = 22050, amp: float = 0.5) -> bytes:
    n = int(sr * dur_sec)
    out = bytearray()
    for k in range(n):
        v = int(max(-32767, min(32767, round(math.sin(2.0 * math.pi * freq * k / sr) * amp * 32767))))
        out += struct.pack("<h", v)
    return bytes(out)


def test_env_and_vrm() -> None:
    env = load_dotenv()
    assert "GEMINI_API_KEY" in env, ".env missing GEMINI_API_KEY"
    key = get_api_key()
    assert key.startswith("AIza") and len(key) > 20, "GEMINI_API_KEY not configured properly"
    assert mask_api_key(key).startswith("AIza") and "..." in mask_api_key(key)
    assert get_model_id()

    assert DEFAULT_VRM_PATH.exists(), f"Missing copied VRM at {DEFAULT_VRM_PATH}"
    with open(DEFAULT_VRM_PATH, "rb") as fh:
        magic, ver, _length = struct.unpack("<4sII", fh.read(12))
        cl, _ct = struct.unpack("<I4s", fh.read(8))
        gltf = json.loads(fh.read(cl).decode("utf-8"))
    assert magic == b"glTF" and ver == 2
    vrm = gltf["extensions"]["VRM"]
    names = [g.get("name") for g in vrm["blendShapeMaster"]["blendShapeGroups"]]
    assert "Joy" in names and "Surprised" in names and "A" in names and "O" in names
    assert len(vrm["humanoid"]["humanBones"]) >= 50
    print("ENV_AND_VRM_OK | blendshapes=", len(names))


def test_mic_priority_failover() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        prefs = Path(tmp) / "mic_priority.json"
        mgr = MicPriorityManager(prefs_file=prefs)

        catalog_full = [
            {"index": 1, "name": "Headset Mic", "hostapi": "DirectSound", "default_samplerate": 16000, "label": "Headset Mic (DirectSound)"},
            {"index": 2, "name": "Built-in Mic", "hostapi": "DirectSound", "default_samplerate": 48000, "label": "Built-in Mic (DirectSound)"},
            {"index": 3, "name": "USB Mic", "hostapi": "WASAPI", "default_samplerate": 48000, "label": "USB Mic (WASAPI)"},
        ]
        mgr.sync_with_catalog(inputs=catalog_full)
        mgr.move_up("USB Mic")
        mgr.move_up("USB Mic")
        assert [c["name"] for c in mgr.get_ordered_candidates(catalog_full)] == ["USB Mic", "Headset Mic", "Built-in Mic"]

        # Disable top mic -> should automatically pick #2.
        mgr.set_enabled("USB Mic", False)
        assert [c["name"] for c in mgr.get_ordered_candidates(catalog_full)] == ["Headset Mic", "Built-in Mic"]

        # Re-enable USB Mic, simulate unplug -> stays saved in view rows, Headset becomes active.
        mgr.set_enabled("USB Mic", True)
        catalog_unplugged = [d for d in catalog_full if d["name"] != "USB Mic"]
        assert mgr.get_active_device(catalog_unplugged)["name"] == "Headset Mic"
        rows = mgr.get_view_rows(catalog_unplugged)
        assert rows[0]["name"] == "USB Mic" and not rows[0]["connected"]

        # Reconnect USB Mic -> automatically reclaims #1 priority!
        assert mgr.get_active_device(catalog_full)["name"] == "USB Mic"

        # Pin override doesn't destroy saved priority order.
        mgr.set_pinned("Built-in Mic")
        assert mgr.get_active_device(catalog_full)["name"] == "Built-in Mic"
        reloaded = MicPriorityManager(prefs_file=prefs)
        assert reloaded.mic_priority[0]["name"] == "USB Mic"
        assert reloaded.pinned_input == "Built-in Mic"
        reloaded.set_pinned("")
        assert reloaded.get_active_device(catalog_full)["name"] == "USB Mic"
        assert reloaded.remove_disconnected("USB Mic", inputs=catalog_unplugged) is True
        print("MIC_PRIORITY_FAILOVER_OK")


def test_emotion_and_action_engine() -> None:
    raw_json = json.dumps({
        "reply": "Hey! That is awesome news. Let me think about our next step.",
        "emotion": "joy",
        "intensity": 0.9,
        "action": "wave",
        "segments": [
            {"text": "Hey! That is awesome news.", "emotion": "joy", "action": "celebrate", "intensity": 0.92},
            {"text": "Let me think about our next step.", "emotion": "neutral", "action": "think", "intensity": 0.65},
        ],
    })
    dr = parse_director_response(raw_json)
    assert dr.source == "gemini_json" and dr.emotion == "joy" and dr.action == "wave"
    assert len(dr.segments) == 2

    fb = parse_director_response("Sorry about that! Hmm, maybe we should check again?")
    assert fb.source == "fallback_text" and len(fb.segments) == 2
    em_sad, act_sad, _ = classify_text_cue("Sorry about that!")
    assert em_sad == "sorrow" and act_sad == "sigh"
    em_hi, act_hi, _ = classify_text_cue("Hello friend!")
    assert em_hi == "joy" and act_hi == "wave"

    cues = build_cue_timeline(dr.reply, total_duration_sec=4.0, segments=list(dr.segments))
    assert len(cues) == 2 and abs(cues[-1].end_sec - 4.0) < 0.01
    print("EMOTION_ACTION_ENGINE_OK")


def test_viseme_timeline() -> None:
    assert "aa" in word_to_visemes("father")
    assert "ih" in word_to_visemes("see")
    assert "ou" in word_to_visemes("you")
    assert "ee" in word_to_visemes("hey")
    assert "oh" in word_to_visemes("go")
    assert "closed" in word_to_visemes("mama")

    # Low tone (~300 Hz) + "Oh!" emphasizes oh/ou; silence closes; high tone (~2200 Hz) + "Hi!" emphasizes ih.
    pcm_lo = _make_sine_pcm(300.0, dur_sec=0.3)
    pcm_sil = bytes(int(22050 * 0.2) * 2)
    pcm_hi = _make_sine_pcm(2200.0, dur_sec=0.3)
    frames, cues = build_viseme_timeline(
        pcm_lo + pcm_sil + pcm_hi,
        text="Oh! Hi!",
        sample_rate=22050,
        hop_ms=20,
    )
    assert len(frames) >= 38 and len(cues) == 2
    lo_mid = frames[6]
    sil_mid = frames[19]
    hi_mid = frames[33]
    assert lo_mid.amp > 0.4 and lo_mid.o > lo_mid.i and lo_mid.o > lo_mid.u, lo_mid
    assert sil_mid.amp < 0.1, sil_mid
    assert hi_mid.amp > 0.4 and hi_mid.i > hi_mid.o, hi_mid
    print("VISEME_TIMELINE_OK | frames=", len(frames))


def test_fixed_22_bone_schema() -> None:
    assert len(FIXED_BONE_IDS) == 22, len(FIXED_BONE_IDS)
    assert "hips" in FIXED_BONE_IDS and "upperChest" in FIXED_BONE_IDS and "rightUpperArm" in FIXED_BONE_IDS and "rightToes" in FIXED_BONE_IDS
    # Clamp check
    assert clamp_bone_deg("head", [90.0, -90.0, 90.0]) == [35.0, -55.0, 28.0]
    # Quaternion round-trip check
    deg_in = [-12.0, 6.0, -10.0]
    q = euler_xyz_deg_to_quat(deg_in)
    deg_out = quat_to_euler_xyz_deg(q)
    for a, b in zip(deg_in, deg_out):
        assert abs(a - b) < 0.15, (deg_in, deg_out)
    # VRMPose JSON export/import round-trip
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "test_pose.json"
        export_vrm_pose_json({"rightUpperArm": deg_in, "leftUpperArm": [2.5, 0.0, 71.0]}, p)
        loaded = import_vrm_pose_json(json.loads(p.read_text(encoding="utf-8")))
        assert abs(loaded["rightUpperArm"][2] - (-10.0)) < 0.2
        assert abs(loaded["leftUpperArm"][2] - 71.0) < 0.2
    print("FIXED_22_BONE_SCHEMA_OK | bones=", len(FIXED_BONE_IDS))


def test_talking_vrma_loader() -> None:
    p = get_talking_vrma_path()
    assert p.exists(), f"Missing talking VRMA at {p}"
    quats = load_vrma_pose_quats(p, for_vrm0=True)
    assert len(quats) == 22, len(quats)
    for bid in FIXED_BONE_IDS:
        q = quats[bid]
        norm = math.sqrt(sum(v * v for v in q))
        assert abs(norm - 1.0) < 0.02, (bid, q, norm)
    print("TALKING_VRMA_LOADER_OK | bones=", len(quats))


def main() -> None:
    test_env_and_vrm()
    test_fixed_22_bone_schema()
    test_talking_vrma_loader()
    test_mic_priority_failover()
    test_emotion_and_action_engine()
    test_viseme_timeline()
    print("ALL_STANDALONE_UNIT_TESTS_PASSED")


if __name__ == "__main__":
    main()
