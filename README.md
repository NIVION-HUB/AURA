# AURA — Audio-Visual Response Avatar

![Rust + Tauri v2](https://img.shields.io/badge/Runtime-Rust%20%2B%20Tauri%20v2-F74C00?logo=rust&logoColor=white)
![Platform Windows](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)
![Three-VRM](https://img.shields.io/badge/Avatar-Three.js%20%2B%20three--vrm-111827)
![Gemini API](https://img.shields.io/badge/LLM-Gemini%20API-4285F4)
![PyTorch ONNX](https://img.shields.io/badge/Motion%20ML-PyTorch%20%2B%20ONNX-EE4C2C)

**AURA** (*Audio-Visual Response Avatar*) is an ultra-lightweight **Rust + Tauri v2 (WebView2)** desktop AI companion and AKIRA Secondary OS avatar plugin (`12.3 MB` release executable, `~1 MB` Rust backend / `~442 MB` total unique WebGL VRM memory). It combines dual-signal phonetic + `rustfft` audio-formant lip sync, subtle non-forced expressions, a global `.vrma` talking pose, 79-joint spring-bone physics, an auto-failover microphone priority list, replaceable `VRM` / `GLB` / `Live2D` / `PNG` avatars, and Colab GPU co-speech motion training (`training/`).

---

## Features

- **Native Rust + Tauri v2 Desktop Stage:** Compiles into a standalone `aura-desktop.exe` (`target\release\aura-desktop.exe`) using the system WebView2 D3D11 hardware renderer—no Python runtime required for end users.
- **Minimalist Glass Dashboard:** Dark obsidian UI with an emotion-reactive ambient halo, message bubbles with emotion pills and **Replay** buttons, offline **Demo** previews, **Compact** mode, drag-and-drop avatar/pose loading, and a live RMS-animated **Mic Button**.
- **Replaceable Multi-Format Avatar Stage (`renderer/`):**
  - **`VRM 0.x / 1.0`** (`VrmAvatarAdapter`): MToon shading, `79`-joint spring physics (`0.00–2.00` Jiggle slider), fixed **22 standard humanoid bones** with anatomical clamps, and non-forced subtle expressions.
  - **`GLB / glTF`** (`GlbAvatarAdapter`), **`Live2D`** (`Live2DAdapter`), and **`2D PNG`** (`PngSpriteAdapter`) auto-selected via `AdapterRegistry`.
- **Global `.vrma` Talking Pose:** Plays any `VRMC_vrm_animation` (`.vrma`) talking pose globally across every spoken response using exact quaternion `slerp` (auto-converting VRM 1.0 specs cleanly onto VRM 0.x rigs).
- **Dual-Signal Lip Sync & Micro-Prosody:**
  - Combines phonetic grapheme-to-viseme alignment (`+30 ms` lookahead) with `20 ms` `rustfft` spectral band formants, gated by audio RMS for crisp **`A (aa)`**, **`I (ih)`**, **`U (ou)`**, **`E (ee)`**, and **`O (oh)`** mouth shapes.
- **Multi-Backend TTS & Offline Failover:**
  - **`sapi`** *(default offline)* — Direct Win32 COM `ISpVoice` / `ISpStream` synthesis into memory (`0` temp files).
  - **`edge`** *(online neural)* — Direct WebSocket client (`Sec-MS-GEC` + `WordBoundary` + `symphonia` MP3 decoding) with automatic offline fallback to **`sapi`**.
- **Mic Priority List & Auto-Failover:** Reorder microphones (`▲`/`▼`), enable/disable per device, **Pin** a temporary override, test live input levels, and seamlessly fall back using `cpal` when headsets disconnect.
- **Colab GPU Co-Speech Motion Training (`training/`):** Strictly causal (`0` future-frame leakage) dilated TCN mapping `27-dim` speech acoustics + style IDs (`BEAT2`, `ZeroEGGS`, `MediaPipe` MP4 extraction) -> clamped `22`-bone VRM angles exported cleanly to ONNX opset 17 (`models_ml/`).
- **AKIRA Secondary OS Bridge (`akira_bridge.rs`):** Token-authenticated localhost WebSocket IPC (`127.0.0.1:18791`) syncing both **Offline** (`Ollama + RAG + Piper/Kokoro`) and **Online** modes plus emergency Stop controls.

---

## Project Structure

```text
AURA/
├── .env.example                       # Environment variable template
├── .gitignore
├── Start_AURA.bat                     # Launches release/debug aura-desktop.exe (Python fallback)
├── pyproject.toml                     # Python package & ML extras metadata
├── requirements.txt                   # Legacy Python fallback requirements
├── requirements-ml.txt                # Colab GPU training & ONNX export deps
├── desktop_tauri/src-tauri/           # Rust + Tauri v2 desktop backend
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── lib.rs                     # Token-gated tiny_http asset server, Tauri commands & 30 Hz emitter
│       ├── audio_priority.rs          # cpal mic/speaker priority & failover VAD recorder
│       ├── bone_schema.rs             # Fixed 22-bone clamps, VRMPose & .vrma binary parser
│       ├── emotion_director.rs        # Structured JSON & local rule cue timeline
│       ├── gemini_client.rs           # Multimodal Gemini REST client (text + WAV audio)
│       ├── motion_onnx.rs             # Acoustic prosody & ONNX motion compositor
│       ├── tts_engine.rs              # COM SAPI offline + Edge-TTS WordBoundary + rustfft formants
│       └── akira_bridge.rs            # Localhost token-auth WS bridge for AKIRA OS
├── renderer/                          # Shared Three.js + three-vrm ES module stage
│   ├── index.html & app.js
│   ├── core/                          # actions.js, bridge_client.js (Tauri / Qt / Web)
│   ├── adapters/                      # vrm_adapter, glb_adapter, live2d_adapter, png_adapter
│   └── vendor/                        # Offline three@0.170.0 & @pixiv/three-vrm@3.3.3
├── training/                          # Colab GPU dataset prep, causal TCN training & ONNX export
├── assets/                            # Default akira.vrm, talking.vrma, personas/
├── aura/                              # Shared Python MotionFrameV2 schema helpers
└── tests/                             # Rust + Python unit & causal ML verification tests
```

---

## Quick Start

### Option A: Native Rust + Tauri v2 Binary *(Recommended)*

Requires [Rustup](https://rustup.rs/), MSVC Build Tools, and Windows WebView2 Runtime:

```powershell
Set-Location desktop_tauri\src-tauri
cargo test
cargo build --release
```

Double-click **`Start_AURA.bat`** (auto-launches `desktop_tauri\src-tauri\target\release\aura-desktop.exe`), or run:

```powershell
.\desktop_tauri\src-tauri\target\release\aura-desktop.exe --smoke-test
```

### Option B: Configure `.env`

```powershell
Copy-Item .env.example .env
```

Edit `.env`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
TTS_BACKEND=sapi
```

> If `GEMINI_API_KEY` is omitted, AURA stays usable in **Offline Preview Mode** (SAPI voice, **Demo** lines, **Studio** 22-bone poser & `LIP SYNC` test, and drag-and-drop models). Add your key anytime and click **Reload .env** inside **Audio & Mics**.

---

## Testing

```powershell
# 1. Rust unit tests (22-bone clamp + prosody + phonetic/spectral visemes)
Set-Location desktop_tauri\src-tauri; cargo test

# 2. AURA Python & causal neural motion tests
python tests\test_standalone.py
python tests\test_training_shapes.py
```

---

## Security & Privacy

- `.env`, `profiles/mic_priority.json`, `profiles/.aura_runtime.json`, and `profiles/studio_prefs.json` are excluded via `.gitignore`.
- Local models and picked avatars are served strictly over `127.0.0.1` behind a per-session random UUID path token (`tiny_http`).
- Local AKIRA WebSocket IPC binds only to `127.0.0.1` and requires token authentication (`profiles/.aura_runtime.json`).
