# AURA — Audio-Visual Response Avatar

![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)
![Platform Windows](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)
![PySide6](https://img.shields.io/badge/UI-PySide6%20%2B%20QtWebEngine-41CD52)
![Three-VRM](https://img.shields.io/badge/Avatar-Three.js%20%2B%20three--vrm-111827)
![Gemini API](https://img.shields.io/badge/LLM-Gemini%20API-4285F4)

**AURA** (*Audio-Visual Response Avatar*) is a lightweight, minimalist desktop AI companion that pairs **Gemini** voice/text chat with a live **VRM** anime avatar. It runs locally in a PySide6 + QtWebEngine window with **zero runtime CDN dependencies**, combining dual-signal phonetic + audio lip sync, subtle non-forced expressions, a global `.vrma` talking pose, spring-bone physics, and an auto-failover microphone priority list.

---

## Features

- **Minimalist Glass Dashboard:** Dark obsidian UI with an emotion-reactive ambient halo, message bubbles with emotion pills and **Replay** buttons, offline **Demo** previews, **Compact** companion mode, and a live RMS-animated **Mic Button**.
- **Free 3D Orbit (Default):** Drag to rotate and scroll to zoom freely in 3D, or toggle **2D Locked** for a fixed front portrait view.
- **Global `.vrma` Talking Pose & Fixed 22-Bone Rig:**
  - Plays any `VRMC_vrm_animation` (`.vrma`) talking pose globally across every spoken response using exact quaternion `slerp` (with automatic VRM 0.x conversion and zero gimbal lock).
  - Restricts procedural poses strictly to the **22 standard humanoid bones** (`Body`, `Left arm`, `Right arm`, `Left leg`, `Right leg`) with anatomical rotation clamps and cubic ease-in-out keyframes.
  - Supports live `.vrma` and `VRMPose` JSON import/export right inside the app.
- **Dual-Signal Lip Sync & Subtle Expressions:**
  - Combines **65% phonetic grapheme-to-viseme alignment** (vowel digraphs + `m`/`b`/`p` bilabial lip closures) with **35% 20 ms FFT formant analysis**, strictly gated by audio RMS for crisp **`A (aa)`**, **`I (ih)`**, **`U (ou)`**, **`E (ee)`**, and **`O (oh)`** mouth shapes.
  - **Natural / Subtle Mode** softens expression caps, drifts calmly to neutral when idle, and damps facial expressions slightly during loud syllables to prevent forced or distorted mouths.
- **Spring-Bone Physics (Jiggle):** Substepped `vrm.update()` (`<= 16.7 ms` per step) drives hair, clothes, and secondary spring bones at `60 FPS` active / `30 FPS` idle, with a live **Jiggle / Spring Physics** slider (`0.00–2.00`).
- **Multi-Backend TTS:**
  - **`sapi`** *(default)* — Windows SAPI offline (`~0 MB` persistent RAM).
  - **`edge`** — Neural online voice via `edge-tts` + PyAV MP3 decoding, with automatic offline fallback to `sapi`.
  - **`piper`** — Optional local ONNX voice synthesis (when Piper `.onnx` models are provided).
- **Mic Priority List & Auto-Failover:** Reorder microphones (`▲`/`▼`), enable/disable per device, **Pin** a temporary override, test live input levels, and automatically switch to the next working mic if a headset disconnects—saved headsets automatically reclaim priority when reconnected.
- **Gemini Multimodal Brain & Ears:** Supports both text messages and direct in-memory `16 kHz` WAV voice input (`inlineData`), requesting structured JSON (`reply`, `emotion`, `intensity`, `action`, `segments`) with plain-text fallback.

---

## Architecture

```mermaid
flowchart LR
    U["User (Mic / Text)"] --> MP["Mic Priority Manager\n(Auto-Failover)"]
    MP --> G["Gemini REST Client\n(Text & Audio Input)"]
    G --> EA["Emotion & Cue Engine\n(JSON + Local Fallback)"]
    G --> TTS["TTS Engine\n(SAPI / Edge-TTS / Piper)"]
    TTS --> V["20 ms Viseme Timeline\n(65% Phonetic + 35% FFT)"]
    EA --> B["Token-Gated 127.0.0.1 Server\n& QWebChannel Bridge"]
    V --> B
    B --> W["QtWebEngine Stage\n(Three.js + three-vrm)"]
    TTS --> SPK["Selected Speaker"]
```

---

## Project Structure

```text
AURA/
├── .env.example                  # Environment variable template
├── .gitignore
├── requirements.txt              # Python dependencies
├── Start_AURA.bat                # Portable Windows launcher
├── config.py                     # .env loader & runtime settings
├── bone_schema.py                # Fixed 22-bone schema, limits, VRMPose & .vrma loader
├── audio_devices.py              # Mic/speaker discovery & priority failover manager
├── brain_gemini.py               # Gemini API client & failover VAD mic recorder
├── emotion_action_engine.py      # Structured reply parser & local cue classifier
├── tts_lipsync.py                # SAPI / Edge-TTS / Piper & dual-signal viseme engine
├── avatar_bridge.py              # Token-gated loopback asset server & QWebChannel bridge
├── main.py                       # PySide6 dashboard, Studio & Audio drawers
├── assets/
│   ├── models/                   # Place your .vrm avatar here (default: akira.vrm)
│   └── poses/                    # Place your global talking .vrma here (default: talking.vrma)
├── poses/                        # Saved or imported VRMPose JSON / .vrma files
├── web/
│   ├── index.html
│   ├── style.css
│   ├── actions.js                # Fixed 22-bone keyframe poses & joint clamps
│   ├── avatar.js                 # Three.js + three-vrm renderer, jiggle & expressions
│   └── vendor/                   # Vendored offline three@0.170.0 & @pixiv/three-vrm@3.3.3
└── tests/
    └── test_standalone.py        # Headless unit tests
```

---

## Quick Start

### Prerequisites
- **Windows 10/11** (for default offline SAPI TTS; `edge-tts` / `piper` also supported)
- **Python 3.11+**
- A **Gemini API key** (optional for offline Demo/Studio preview)

### 1. Clone & Install

```powershell
git clone <your-repo-url>
cd AURA
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\pip.exe install -r requirements.txt
```

### 2. Configure `.env`

```powershell
Copy-Item .env.example .env
```

Edit `.env` and add your Gemini API key:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
```

> If you leave `GEMINI_API_KEY` empty, AURA starts in **Offline Preview Mode** so you can still test the avatar, **Studio**, **LIP SYNC** sweep, and **Demo** lines. Paste your key anytime and click **Reload .env** inside **Audio & Mics** without restarting.

### 3. Add Your Avatar & Talking Pose *(Optional)*
- Drop a **`.vrm`** model into `assets/models/` and set `VRM_MODEL_PATH` in `.env` (default: `assets/models/akira.vrm`).
- Drop a **`.vrma`** talking pose into `assets/poses/` and set `TALKING_VRMA_PATH` in `.env` (default: `assets/poses/talking.vrma`), or import one live from **Studio → Bones (22) → Import Pose**.

### 4. Run

Double-click **`Start_AURA.bat`**, or run:

```powershell
.\.venv\Scripts\python.exe main.py
```

`Start_AURA.bat` launches directly using `D:\AI\akira\.venv\Scripts\python.exe` — update that line to `.venv\Scripts\python.exe` if you install into a local `.venv`.

---

## Controls & Shortcuts

| Control | Behavior |
| :--- | :--- |
| **Mic button** / `Space` *(when input unfocused)* | Toggle voice recording via the Mic Priority List |
| **Stop** / `Esc` | Immediately stop listening or speaking |
| **Free Orbit / 2D Locked** | Switch between free 3D orbit/zoom and locked portrait framing |
| **Compact** | Collapse/expand the chat drawer |
| **Studio → Bones (22)** | Inspect/adjust all 22 fixed bones, lock manual pose, import `.vrma`/JSON, export `VRMPose` |
| **Studio → Expressions** | Live **`LIP SYNC`** meters (`A (aa)`–`O (oh)`), vowel **Try** & **Test A-I-U-E-O** buttons, **Expression Strength**, **Lip-Sync Strength**, **Jiggle / Spring Physics**, and manual blendshape sliders |
| **Audio & Mics** | Reorder/enable/pin mics, **Test Mic**, select speaker, switch TTS engine/speed, **Reload .env** |

---

## Configuration (`.env`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(empty)* | Gemini Developer API key (`GOOGLE_API_KEY` also supported as fallback) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model used for chat, audio input, and structured emotion JSON |
| `USE_VERTEX_EXPRESS` | `false` | Set `true` only if using Vertex AI Express endpoints |
| `TTS_BACKEND` | `sapi` | `sapi`, `edge`, or `piper` |
| `TTS_RATE` | `1` | Speech rate (`-4` to `6`) |
| `EDGE_TTS_VOICE` | `en-US-AriaNeural` | Voice name when `TTS_BACKEND=edge` |
| `VRM_MODEL_PATH` | `assets/models/akira.vrm` | Path to `.vrm` avatar asset |
| `TALKING_VRMA_PATH` | `assets/poses/talking.vrma` | Path to global `.vrma` talking pose |
| `AVATAR_CAMERA_MODE` | `free_orbit` | Default camera mode: `free_orbit` or `2d_locked` |
| `AVATAR_TARGET_FPS` | `60` | Frame cap during speech/animation (`15–60`) |
| `AVATAR_IDLE_FPS` | `30` | Frame cap while idle (`15–60`) |
| `AVATAR_MAX_DPR` | `1.25` | Device pixel ratio cap (`0.75–2.0`) |
| `EXPRESSION_STRENGTH` | `0.55` | Global expression subtlety multiplier (`0.0–1.0`) |
| `LIPSYNC_STRENGTH` | `0.62` | Global lip-sync mouth opening multiplier (`0.0–1.0`) |
| `JIGGLE_STRENGTH` | `1.25` | Spring-bone physics multiplier (`0.0–2.0`) |
| `NATURAL_MODE` | `true` | Enables softer caps, calm idle drift, and mouth-conflict damping |
| `MIC_SAMPLE_RATE` | `16000` | Resampled microphone capture rate (Hz) |
| `MIC_SILENCE_RMS` | `0.012` | Voice activity detection RMS threshold |
| `MIC_SILENCE_STOP_SEC` | `1.15` | Trailing silence before auto-stopping capture |

---

## Testing

Run the headless unit suite (env parsing, VRM integrity, 22-bone schema & quaternion round-trip, `.vrma` loader, mic failover, emotion/action engine, and dual-signal viseme timeline):

```powershell
.\.venv\Scripts\python.exe tests\test_standalone.py
```

Run a live desktop WebGL smoke test and capture a screenshot:

```powershell
.\.venv\Scripts\python.exe main.py --smoke-test --screenshot aura_check.png
```

Optional flags: `--demo-emotion <joy|fun|neutral|sorrow|angry|surprised|shy>`, `--demo-action <action>`, `--open-studio`, and `--open-expressions`.

---

## Troubleshooting

- **Slow or choppy rendering:** Lower `AVATAR_TARGET_FPS`, `AVATAR_IDLE_FPS`, or `AVATAR_MAX_DPR` in `.env`. Software WebGL renderers (e.g., SwiftShader) are detected and throttled automatically.
- **No sound from `edge` TTS offline:** AURA automatically falls back to Windows `sapi` if `edge-tts` fails or there is no internet connection.
- **Headset not picking up after reconnect:** Open **Audio & Mics** and click **Refresh**; saved priority devices automatically reclaim top rank once detected.
- **Missing API key:** The UI stays usable in Offline Preview Mode until you add `GEMINI_API_KEY` to `.env` and click **Reload .env**.

---

## Security & Privacy

- `.env` and `mic_priority.json` are excluded via `.gitignore`—never commit API keys or personal device lists.
- Local web files, `qwebchannel.js`, `/model.vrm`, and `/talking_pose.json` are served solely on `127.0.0.1` behind a random per-session URL token (`avatar_bridge.py`).
- Voice audio is recorded in memory and sent only to the configured Gemini endpoint when you trigger a voice turn.

---

## Acknowledgements & License

- Built with [PySide6](https://doc.qt.io/qtforpython-6/), [Three.js](https://threejs.org/), and [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm) (vendored offline under `web/vendor/`).
- Check the redistribution license of any third-party `.vrm` models or `.vrma` animations before committing them to a public repository.
- Add your chosen repository `LICENSE` file before publishing.
