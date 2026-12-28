"""AKIRA Standalone — Minimalist Gemini + Fixed-Bone VRM Chatbot Dashboard."""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

os.environ.setdefault("QTWEBENGINE_CHROMIUM_FLAGS", "--ignore-gpu-blocklist --enable-webgl --disable-dev-shm-usage")

from PySide6.QtCore import QObject, QPointF, QRectF, Qt, QTimer, QUrl, Signal
from PySide6.QtGui import QColor, QFont, QIcon, QKeySequence, QPainter, QPen, QShortcut
from PySide6.QtWebChannel import QWebChannel
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMainWindow,
    QMenu,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSlider,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from audio_devices import MicPriorityManager, list_audio_devices
from avatar_bridge import AvatarChannelBridge, LocalAssetServer
from bone_schema import (
    BONE_BY_ID,
    BONE_GROUPS,
    EXPRESSION_GROUPS,
    EXPRESSION_SLIDERS,
    FIXED_BONE_IDS,
    LIP_SYNC_VISEMES,
    REST_POSE_DEG,
    clamp_bone_deg,
    export_vrm_pose_json,
    import_vrm_pose_json,
    load_vrma_pose_quats,
)
from brain_gemini import EarsRecorder, GeminiCompanionClient, pcm16_rms
from config import (
    APP_DIR,
    ENV_FILE,
    POSES_DIR,
    STUDIO_PREFS_FILE,
    WEB_DIR,
    get_api_key,
    get_avatar_settings,
    get_model_id,
    get_talking_vrma_path,
    get_tts_backend,
    get_tts_rate,
    get_vrm_model_path,
    mask_api_key,
    reload_env,
)
from emotion_action_engine import classify_text_cue, split_sentences
from tts_lipsync import SpeechChoreographer


DEMO_LINES = [
    ("Wave & Greet", "Hey there! I am so happy to see you today!"),
    ("Think Deeply", "Hmm, let me think carefully about the cleanest design for this."),
    ("Celebrate", "Awesome! We did it, everything looks fantastic!"),
    ("Act Surprised", "Whoa, really? No way, that is completely unexpected!"),
    ("Apologize & Bow", "Thank you so much for your patience, and sorry about the delay."),
    ("Shrug", "Not sure yet, it really depends on which style you prefer!"),
]

DARK_QSS = """
QMainWindow, QWidget#root {
    background-color: #0E1117;
    color: #E6EDF3;
    font-family: "Segoe UI Variable", "Segoe UI", sans-serif;
}
QFrame#stageFrame {
    background-color: #0E1117;
    border: none;
}
QFrame#chatPanel, QFrame#audioDrawer, QFrame#studioDrawer {
    background-color: #131823;
    border-left: 1px solid #20283A;
}
QTabWidget::pane {
    border: none;
    background: transparent;
}
QTabBar::tab {
    background: #182030;
    color: #9FB0C7;
    padding: 6px 14px;
    border: 1px solid #253047;
    border-bottom: none;
    border-top-left-radius: 8px;
    border-top-right-radius: 8px;
    margin-right: 4px;
    font-size: 11.5px;
    font-weight: 600;
}
QTabBar::tab:selected {
    background: #21324B;
    color: #E0F2FE;
    border-color: #38BDF8;
}
QListWidget#boneList {
    background: #101622;
    border: 1px solid #253047;
    border-radius: 8px;
    color: #DCE6F5;
    font-size: 11.5px;
    padding: 3px;
}
QListWidget#boneList::item {
    padding: 3px 6px;
    border-radius: 4px;
}
QListWidget#boneList::item:selected {
    background: #2563EB;
    color: #FFFFFF;
}
QFrame#glassPill {
    background-color: #151C29;
    border: 1px solid #2A354D;
    border-radius: 13px;
}
QFrame#dockBar {
    background-color: rgba(18, 24, 36, 218);
    border: 1px solid rgba(148, 163, 184, 48);
    border-radius: 26px;
}
QFrame#userBubble {
    background-color: #1F2D47;
    border: 1px solid #2E4268;
    border-radius: 14px;
}
QFrame#aiBubble {
    background-color: #192030;
    border: 1px solid #263148;
    border-radius: 14px;
}
QFrame#micRow {
    background-color: #182030;
    border: 1px solid #253047;
    border-radius: 10px;
}
QFrame#micRowActive {
    background-color: #162632;
    border: 1px solid #2DD4BF;
    border-radius: 10px;
}
QPushButton {
    background-color: #1B2333;
    color: #DDE6F2;
    border: 1px solid #2A354C;
    border-radius: 10px;
    padding: 5px 10px;
    font-size: 12px;
}
QPushButton:hover {
    background-color: #243047;
    border-color: #3E5173;
}
QPushButton:checked {
    background-color: #1D3B53;
    border-color: #38BDF8;
    color: #E0F2FE;
}
QPushButton#sendBtn {
    background-color: #38BDF8;
    color: #08121E;
    border: none;
    border-radius: 18px;
    font-weight: 600;
    padding: 0px;
}
QPushButton#sendBtn:hover {
    background-color: #7DD3FC;
}
QPushButton#ghostBtn {
    background-color: transparent;
    border: 1px solid transparent;
    color: #9FB0C7;
    padding: 4px 8px;
}
QPushButton#ghostBtn:hover {
    background-color: rgba(255, 255, 255, 16);
    color: #F1F5F9;
}
QPushButton#chipBtn {
    background-color: #182030;
    border: 1px solid #2A354D;
    border-radius: 12px;
    color: #B8C8DF;
    padding: 5px 10px;
    font-size: 11.5px;
}
QPushButton#chipBtn:hover {
    background-color: #222F46;
    border-color: #38BDF8;
    color: #E0F2FE;
}
QLineEdit#composerInput {
    background-color: #192030;
    border: 1px solid #2A364F;
    border-radius: 18px;
    color: #F1F5F9;
    padding: 9px 14px;
    font-size: 13px;
}
QLineEdit#composerInput:focus {
    border-color: #38BDF8;
}
QComboBox {
    background-color: #182030;
    border: 1px solid #2A354C;
    border-radius: 8px;
    padding: 5px 8px;
    color: #E6EDF3;
    font-size: 12px;
}
QComboBox QAbstractItemView {
    background-color: #161D2B;
    color: #E6EDF3;
    selection-background-color: #264060;
    border: 1px solid #2D3B55;
}
QScrollArea {
    background: transparent;
    border: none;
}
QScrollBar:vertical {
    background: transparent;
    width: 6px;
    margin: 2px;
}
QScrollBar::handle:vertical {
    background: #2C374F;
    border-radius: 3px;
    min-height: 24px;
}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {
    height: 0px;
}
QProgressBar#micMeter {
    background-color: #101622;
    border: 1px solid #253047;
    border-radius: 4px;
    height: 8px;
}
QProgressBar#micMeter::chunk {
    background-color: #2DD4BF;
    border-radius: 3px;
}
QCheckBox {
    color: #D8E2F0;
    spacing: 6px;
}
"""


class QuietWebPage(QWebEnginePage):
    """Captures JS console errors cleanly for smoke-test diagnostics."""

    def __init__(self, parent: Optional[QObject] = None, on_error: Optional[Any] = None) -> None:
        super().__init__(parent)
        self._on_error = on_error
        self.console_messages: List[str] = []

    def javaScriptConsoleMessage(self, level, message, lineNumber, sourceID) -> None:
        entry = f"[{level.name}] {message} ({sourceID}:{lineNumber})"
        self.console_messages.append(entry)
        if level == QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel and self._on_error:
            self._on_error(entry)


class MicPulseButton(QPushButton):
    """Circular hero microphone button with animated RMS glow ring and crisp vector mic icon."""

    def __init__(self, parent: Optional[QWidget] = None) -> None:
        super().__init__(parent)
        self.setFixedSize(58, 58)
        self.setCursor(Qt.PointingHandCursor)
        self._state = "idle"  # idle | listening | thinking | speaking
        self._level = 0.0

    def set_visual(self, state: str, level: float = 0.0) -> None:
        self._state = state
        self._level = max(0.0, min(1.0, float(level)))
        self.update()

    def paintEvent(self, _ev) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        cx, cy = self.width() / 2.0, self.height() / 2.0

        if self._state == "listening":
            core = QColor("#14B8A6")
            glow = QColor(45, 212, 191, int(85 + self._level * 115))
            ring_r = 25.0 + self._level * 4.5
        elif self._state == "thinking":
            core = QColor("#D97706")
            glow = QColor(251, 191, 36, 95)
            ring_r = 26.5
        elif self._state == "speaking":
            core = QColor("#6366F1")
            glow = QColor(244, 114, 182, int(65 + self._level * 90))
            ring_r = 25.0 + self._level * 3.5
        else:
            core = QColor("#2563EB") if self.underMouse() else QColor("#1E293B")
            glow = QColor(56, 189, 248, 70 if self.underMouse() else 36)
            ring_r = 26.0

        # Soft halo
        p.setPen(Qt.NoPen)
        p.setBrush(glow)
        p.drawEllipse(QPointF(cx, cy), ring_r, ring_r)

        # Core button disc
        p.setBrush(core)
        p.setPen(QPen(QColor(255, 255, 255, 65), 1.2))
        p.drawEllipse(QPointF(cx, cy), 22.0, 22.0)

        # Vector microphone glyph
        fg = QColor("#F8FAFC")
        p.setPen(QPen(fg, 2.0, Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin))
        p.setBrush(fg)
        p.drawRoundedRect(QRectF(cx - 4.2, cy - 10.5, 8.4, 13.0), 4.2, 4.2)
        p.setBrush(Qt.NoBrush)
        p.drawArc(QRectF(cx - 8.2, cy - 6.0, 16.4, 13.5), 180 * 16, 180 * 16)
        p.drawLine(QPointF(cx, cy + 7.5), QPointF(cx, cy + 11.2))
        p.drawLine(QPointF(cx - 4.5, cy + 11.2), QPointF(cx + 4.5, cy + 11.2))
        p.end()


class WorkerSignals(QObject):
    """Thread-safe signal bridge back to the Qt main thread."""

    mic_level = Signal(float)
    mic_selected = Signal(str, str)
    mic_done = Signal(dict)
    meter_level = Signal(float)
    gemini_done = Signal(dict, str)
    tts_backend = Signal(str)
    tts_done = Signal()


class MicLevelTester:
    """Lightweight live RMS tester for the Mic Priority List drawer."""

    def __init__(self, priority_manager: MicPriorityManager, on_level: Any) -> None:
        self.priority_manager = priority_manager
        self.on_level = on_level
        self._stop = False
        self._thread: Optional[threading.Thread] = None

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def stop(self) -> None:
        self._stop = True

    def start(self) -> None:
        self.stop()
        self._stop = False

        def _worker() -> None:
            try:
                import sounddevice as sd
                cands = self.priority_manager.get_ordered_candidates()
                dev = cands[0] if cands else None
                dev_idx = dev["index"] if dev else None
                sr = int(dev.get("default_samplerate") or 16000) if dev and "wasapi" in str(dev.get("hostapi", "")).lower() else 16000

                def _cb(indata, _f, _t, _s) -> None:
                    self.on_level(min(1.0, pcm16_rms(bytes(indata)) * 8.5))

                with sd.RawInputStream(samplerate=sr, device=dev_idx, channels=1, dtype="int16", blocksize=int(sr * 0.05), callback=_cb):
                    while not self._stop:
                        time.sleep(0.05)
            except Exception:
                pass
            finally:
                self.on_level(0.0)

        self._thread = threading.Thread(target=_worker, daemon=True)
        self._thread.start()


class StandaloneWindow(QMainWindow):
    def __init__(
        self,
        smoke_test: bool = False,
        screenshot_path: str = "",
        demo_emotion: str = "",
        demo_action: str = "",
        open_studio: bool = False,
        open_expressions: bool = False,
    ) -> None:
        super().__init__()
        self.smoke_test = bool(smoke_test)
        self.screenshot_path = str(screenshot_path or "")
        self.demo_emotion = str(demo_emotion or "")
        self.demo_action = str(demo_action or "")
        self.open_studio = bool(open_studio)
        self.open_expressions = bool(open_expressions)
        self.setWindowTitle("AKIRA")
        self.resize(1080, 700)
        self.setMinimumSize(420, 600)

        self.priority_mgr = MicPriorityManager()
        self.gemini = GeminiCompanionClient()
        self.recorder = EarsRecorder(self.priority_mgr)
        self.tts = SpeechChoreographer(self.priority_mgr)
        self.avatar_cfg = get_avatar_settings()
        self.camera_mode = str(self.avatar_cfg["camera_mode"])
        self.compact_mode = False
        self.drawer_open = False
        self.studio_open = False
        self.studio_prefs = self._load_studio_prefs()
        self.manual_pose_deg: Dict[str, List[float]] = {
            bid: list(REST_POSE_DEG.get(bid, [0.0, 0.0, 0.0])) for bid in FIXED_BONE_IDS
        }
        self.manual_expr_vals: Dict[str, float] = {k: 0.0 for k, _lbl in EXPRESSION_SLIDERS}
        self.selected_bone_id: str = "rightUpperArm"
        self.manual_pose_enabled = False
        self.manual_expr_enabled = False
        self.app_state = "idle"
        self.mic_level_now = 0.0
        self.listening = False
        self.avatar_meta: Dict[str, Any] = {}
        self.js_errors: List[str] = []

        self.signals = WorkerSignals()
        self.signals.mic_level.connect(self._on_mic_level)
        self.signals.mic_selected.connect(self._on_mic_selected)
        self.signals.mic_done.connect(self._on_mic_done)
        self.signals.meter_level.connect(self._on_meter_level)
        self.signals.gemini_done.connect(self._on_gemini_done)
        self.signals.tts_backend.connect(self._on_tts_backend)
        self.signals.tts_done.connect(self._on_tts_done)

        self.meter_tester = MicLevelTester(self.priority_mgr, self.signals.meter_level.emit)

        # Start loopback asset server & QWebChannel bridge.
        vrm_path = get_vrm_model_path()
        self.talking_vrma_path = get_talking_vrma_path()
        talk_quats: Dict[str, Any] = {}
        if self.talking_vrma_path.exists():
            try:
                talk_quats = load_vrma_pose_quats(self.talking_vrma_path, for_vrm0=True)
            except Exception:
                talk_quats = {}
        self.asset_server = LocalAssetServer(
            WEB_DIR,
            vrm_path,
            talking_pose_json=json.dumps(talk_quats, separators=(",", ":")).encode("utf-8"),
        )
        self.stage_url = self.asset_server.start()
        self.bridge = AvatarChannelBridge(self)
        self.bridge.avatarReady.connect(self._on_avatar_ready)
        self.bridge.avatarError.connect(self._on_avatar_error)

        self._build_ui()
        self.setStyleSheet(DARK_QSS)
        self._refresh_api_badge()
        self._refresh_audio_ui(force_portaudio=False)
        self._load_stage()

        # 30 Hz live push to VRM WebEngine stage.
        self._sync_timer = QTimer(self)
        self._sync_timer.setInterval(33)
        self._sync_timer.timeout.connect(self._push_avatar_tick)
        self._sync_timer.start()

        # Lightweight hot-refresh while Audio drawer is open.
        self._dev_timer = QTimer(self)
        self._dev_timer.setInterval(3500)
        self._dev_timer.timeout.connect(self._auto_refresh_devices)

        if self.open_studio or self.open_expressions:
            self._toggle_studio_drawer(True)
            if self.open_expressions and hasattr(self, "studio_tabs"):
                self.studio_tabs.setCurrentIndex(1)

        # Shortcuts
        QShortcut(QKeySequence("Escape"), self, activated=self._stop_all)

        if self.smoke_test:
            QTimer.singleShot(14000, self._smoke_timeout)

    def _load_studio_prefs(self) -> Dict[str, Any]:
        defaults = {
            "expression_strength": float(self.avatar_cfg.get("expression_strength", 0.55)),
            "lipsync_strength": float(self.avatar_cfg.get("lipsync_strength", 0.62)),
            "natural_mode": bool(self.avatar_cfg.get("natural_mode", True)),
            "jiggle_strength": float(self.avatar_cfg.get("jiggle_strength", 1.25)),
        }
        if STUDIO_PREFS_FILE.exists():
            try:
                raw = json.loads(STUDIO_PREFS_FILE.read_text(encoding="utf-8"))
                defaults["expression_strength"] = max(0.0, min(1.0, float(raw.get("expression_strength", defaults["expression_strength"]))))
                defaults["lipsync_strength"] = max(0.0, min(1.0, float(raw.get("lipsync_strength", defaults["lipsync_strength"]))))
                defaults["natural_mode"] = bool(raw.get("natural_mode", defaults["natural_mode"]))
                defaults["jiggle_strength"] = max(0.0, min(2.0, float(raw.get("jiggle_strength", defaults["jiggle_strength"]))))
            except Exception:
                pass
        return defaults

    def _save_studio_prefs(self) -> None:
        try:
            STUDIO_PREFS_FILE.write_text(json.dumps(self.studio_prefs, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _build_ui(self) -> None:
        root = QWidget(objectName="root")
        self.setCentralWidget(root)
        outer = QHBoxLayout(root)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        # Left/Center Avatar Stage
        stage_frame = QFrame(objectName="stageFrame")
        stage_layout = QVBoxLayout(stage_frame)
        stage_layout.setContentsMargins(0, 0, 0, 0)
        stage_layout.setSpacing(0)

        self.web_view = QWebEngineView(stage_frame)
        self.web_page = QuietWebPage(self.web_view, on_error=self._on_js_error)
        self.web_view.setPage(self.web_page)
        self.web_view.page().setBackgroundColor(QColor("#0E1117"))

        settings = self.web_view.settings()
        settings.setAttribute(QWebEngineSettings.JavascriptEnabled, True)
        settings.setAttribute(QWebEngineSettings.WebGLEnabled, True)
        settings.setAttribute(QWebEngineSettings.LocalContentCanAccessFileUrls, True)
        settings.setAttribute(QWebEngineSettings.Accelerated2dCanvasEnabled, True)

        self.channel = QWebChannel(self.web_view.page())
        self.channel.registerObject("akiraHost", self.bridge)
        self.web_view.page().setWebChannel(self.channel)

        # Overlay controls container positioned cleanly over top & bottom of stage.
        top_bar = QFrame(stage_frame)
        top_bar.setStyleSheet("background: #0E1117; border-bottom: 1px solid #1B2333;")
        tb_lay = QHBoxLayout(top_bar)
        tb_lay.setContentsMargins(14, 10, 14, 10)
        tb_lay.setSpacing(8)

        status_pill = QFrame(objectName="glassPill")
        sp_lay = QHBoxLayout(status_pill)
        sp_lay.setContentsMargins(11, 5, 11, 5)
        sp_lay.setSpacing(7)
        self.status_dot = QLabel("●")
        self.status_dot.setStyleSheet("color: #818CF8; font-size: 10px;")
        self.status_lbl = QLabel("Loading avatar...")
        self.status_lbl.setStyleSheet("font-size: 12px; font-weight: 500; color: #E2E8F0;")
        sp_lay.addWidget(self.status_dot)
        sp_lay.addWidget(self.status_lbl)
        tb_lay.addWidget(status_pill)
        tb_lay.addStretch(1)

        self.btn_cam = QPushButton("2D Locked" if self.camera_mode == "2d_locked" else "Free Orbit")
        self.btn_cam.setCheckable(True)
        self.btn_cam.setChecked(self.camera_mode == "free_orbit")
        self.btn_cam.setToolTip("Toggle between 2D portrait lock and free 3D orbit/zoom")
        self.btn_cam.clicked.connect(self._toggle_camera_mode)
        tb_lay.addWidget(self.btn_cam)

        self.btn_compact = QPushButton("Compact")
        self.btn_compact.setCheckable(True)
        self.btn_compact.setToolTip("Hide or show the chat panel")
        self.btn_compact.clicked.connect(self._toggle_compact)
        tb_lay.addWidget(self.btn_compact)

        self.btn_studio = QPushButton("Studio")
        self.btn_studio.setCheckable(True)
        self.btn_studio.setToolTip("Open fixed 22-bone VRM Poser and Blendshape Expression Editor")
        self.btn_studio.clicked.connect(self._toggle_studio_drawer)
        tb_lay.addWidget(self.btn_studio)

        self.btn_audio = QPushButton("Audio && Mics")
        self.btn_audio.setCheckable(True)
        self.btn_audio.setToolTip("Open Mic Priority List, Speaker, TTS & .env controls")
        self.btn_audio.clicked.connect(self._toggle_audio_drawer)
        tb_lay.addWidget(self.btn_audio)

        stage_layout.addWidget(top_bar)
        stage_layout.addWidget(self.web_view, 1)

        # Bottom minimalist voice dock
        dock_wrap = QFrame(stage_frame)
        dock_wrap.setStyleSheet("background: #0E1117; border-top: 1px solid #1B2333;")
        dw_lay = QHBoxLayout(dock_wrap)
        dw_lay.setContentsMargins(16, 10, 16, 6)
        dw_lay.addStretch(1)

        dock = QFrame(objectName="dockBar")
        d_lay = QHBoxLayout(dock)
        d_lay.setContentsMargins(14, 7, 14, 7)
        d_lay.setSpacing(14)

        self.btn_demo = QPushButton("Demo")
        self.btn_demo.setToolTip("Preview automatic emotion + action + lip-sync offline")
        self.btn_demo.clicked.connect(self._show_demo_menu)
        d_lay.addWidget(self.btn_demo)

        self.mic_btn = MicPulseButton()
        self.mic_btn.clicked.connect(self._toggle_mic)
        d_lay.addWidget(self.mic_btn)

        self.btn_stop = QPushButton("Stop")
        self.btn_stop.setToolTip("Stop listening or speaking (Esc)")
        self.btn_stop.clicked.connect(self._stop_all)
        d_lay.addWidget(self.btn_stop)

        dw_lay.addWidget(dock)
        dw_lay.addStretch(1)

        self.active_mic_lbl = QLabel("Mic: Detecting...")
        self.active_mic_lbl.setStyleSheet("color: #7D8DA6; font-size: 11px; padding: 2px 12px 10px 12px;")
        self.active_mic_lbl.setAlignment(Qt.AlignCenter)
        stage_layout.addWidget(dock_wrap)
        stage_layout.addWidget(self.active_mic_lbl)

        outer.addWidget(stage_frame, 6)

        # Right Chat Panel
        self.chat_panel = QFrame(objectName="chatPanel")
        self.chat_panel.setMinimumWidth(330)
        self.chat_panel.setMaximumWidth(460)
        cp_lay = QVBoxLayout(self.chat_panel)
        cp_lay.setContentsMargins(0, 0, 0, 0)
        cp_lay.setSpacing(0)

        # Chat header
        hdr = QFrame()
        hdr.setStyleSheet("border-bottom: 1px solid #20283A;")
        h_lay = QHBoxLayout(hdr)
        h_lay.setContentsMargins(16, 13, 12, 13)

        title_col = QVBoxLayout()
        title_col.setSpacing(1)
        t_lbl = QLabel("AKIRA")
        t_lbl.setStyleSheet("font-size: 16px; font-weight: 700; letter-spacing: 0.06em; color: #F8FAFC;")
        self.api_badge = QLabel("Checking .env...")
        self.api_badge.setStyleSheet("font-size: 11px; color: #94A3B8;")
        title_col.addWidget(t_lbl)
        title_col.addWidget(self.api_badge)
        h_lay.addLayout(title_col)
        h_lay.addStretch(1)

        btn_clear = QPushButton("Clear", objectName="ghostBtn")
        btn_clear.clicked.connect(self._clear_chat)
        h_lay.addWidget(btn_clear)
        cp_lay.addWidget(hdr)

        # Scrollable chat messages
        self.chat_scroll = QScrollArea()
        self.chat_scroll.setWidgetResizable(True)
        self.chat_container = QWidget()
        self.chat_container.setStyleSheet("background: transparent;")
        self.chat_list = QVBoxLayout(self.chat_container)
        self.chat_list.setContentsMargins(14, 14, 14, 14)
        self.chat_list.setSpacing(10)
        self.chat_list.addStretch(1)
        self.chat_scroll.setWidget(self.chat_container)
        cp_lay.addWidget(self.chat_scroll, 1)

        # Composer bar
        comp = QFrame()
        comp.setStyleSheet("border-top: 1px solid #20283A;")
        c_lay = QHBoxLayout(comp)
        c_lay.setContentsMargins(12, 10, 12, 12)
        c_lay.setSpacing(8)
        self.input_box = QLineEdit(objectName="composerInput")
        self.input_box.setPlaceholderText("Message AKIRA...")
        self.input_box.returnPressed.connect(self._send_text)
        c_lay.addWidget(self.input_box, 1)
        self.send_btn = QPushButton("➤", objectName="sendBtn")
        self.send_btn.setFixedSize(36, 36)
        self.send_btn.setCursor(Qt.PointingHandCursor)
        self.send_btn.clicked.connect(self._send_text)
        c_lay.addWidget(self.send_btn)
        cp_lay.addWidget(comp)

        outer.addWidget(self.chat_panel, 4)

        # Collapsible Audio & Mic Priority Drawer (replaces right panel cleanly when toggled)
        self.audio_drawer = self._build_audio_drawer()
        self.audio_drawer.hide()
        outer.addWidget(self.audio_drawer, 4)

        # Collapsible Studio Drawer (fixed 22-bone VRM Poser + Blendshape Expression Editor)
        self.studio_drawer = self._build_studio_drawer()
        self.studio_drawer.hide()
        outer.addWidget(self.studio_drawer, 4)

        self._show_welcome_card()

    def _build_audio_drawer(self) -> QFrame:
        drawer = QFrame(objectName="audioDrawer")
        drawer.setMinimumWidth(340)
        drawer.setMaximumWidth(460)
        lay = QVBoxLayout(drawer)
        lay.setContentsMargins(16, 14, 16, 14)
        lay.setSpacing(12)

        hdr = QHBoxLayout()
        lbl = QLabel("Audio & Mic Priority")
        lbl.setStyleSheet("font-size: 15px; font-weight: 700; color: #F8FAFC;")
        hdr.addWidget(lbl)
        hdr.addStretch(1)
        btn_close = QPushButton("Back to Chat", objectName="ghostBtn")
        btn_close.clicked.connect(lambda: self._toggle_audio_drawer(False))
        hdr.addWidget(btn_close)
        lay.addLayout(hdr)

        sub = QLabel("Auto-selects the highest enabled connected microphone. Disconnected headsets stay saved and reclaim priority when reconnected.")
        sub.setWordWrap(True)
        sub.setStyleSheet("font-size: 11px; color: #8B9BB5;")
        lay.addWidget(sub)

        # Scrollable Mic Priority rows
        self.mic_scroll = QScrollArea()
        self.mic_scroll.setWidgetResizable(True)
        self.mic_list_host = QWidget()
        self.mic_list_host.setStyleSheet("background: transparent;")
        self.mic_rows_lay = QVBoxLayout(self.mic_list_host)
        self.mic_rows_lay.setContentsMargins(0, 0, 2, 0)
        self.mic_rows_lay.setSpacing(7)
        self.mic_rows_lay.addStretch(1)
        self.mic_scroll.setWidget(self.mic_list_host)
        lay.addWidget(self.mic_scroll, 1)

        # Live mic meter row
        meter_row = QHBoxLayout()
        self.mic_meter = QProgressBar(objectName="micMeter")
        self.mic_meter.setRange(0, 100)
        self.mic_meter.setTextVisible(False)
        meter_row.addWidget(self.mic_meter, 1)
        self.btn_test_mic = QPushButton("Test Mic")
        self.btn_test_mic.setCheckable(True)
        self.btn_test_mic.clicked.connect(self._toggle_mic_meter)
        meter_row.addWidget(self.btn_test_mic)
        btn_refresh = QPushButton("Refresh")
        btn_refresh.clicked.connect(lambda: self._refresh_audio_ui(force_portaudio=True))
        meter_row.addWidget(btn_refresh)
        lay.addLayout(meter_row)

        # Separator
        sep = QFrame()
        sep.setFrameShape(QFrame.HLine)
        sep.setStyleSheet("color: #20283A;")
        lay.addWidget(sep)

        # Speaker output selector
        lay.addWidget(QLabel("Speaker Output"))
        self.speaker_combo = QComboBox()
        self.speaker_combo.currentIndexChanged.connect(self._on_speaker_changed)
        lay.addWidget(self.speaker_combo)

        # TTS settings
        tts_row = QHBoxLayout()
        tts_col = QVBoxLayout()
        tts_col.addWidget(QLabel("TTS Voice Engine"))
        self.tts_combo = QComboBox()
        self.tts_combo.addItem("SAPI Offline (~0 MB RAM)", "sapi")
        self.tts_combo.addItem("Edge-TTS Neural (Online + fallback)", "edge")
        self.tts_combo.addItem("Piper Local Offline", "piper")
        self.tts_combo.currentIndexChanged.connect(self._on_tts_changed)
        tts_col.addWidget(self.tts_combo)
        tts_row.addLayout(tts_col, 1)

        rate_col = QVBoxLayout()
        self.rate_lbl = QLabel("Speed: +1")
        rate_col.addWidget(self.rate_lbl)
        self.rate_slider = QSlider(Qt.Horizontal)
        self.rate_slider.setRange(-3, 4)
        cur_rate = self.priority_mgr.tts_rate if self.priority_mgr.tts_rate is not None else get_tts_rate()
        self.rate_slider.setValue(cur_rate)
        self.rate_lbl.setText(f"Speed: {cur_rate:+d}")
        self.rate_slider.valueChanged.connect(self._on_rate_changed)
        rate_col.addWidget(self.rate_slider)
        tts_row.addLayout(rate_col, 1)
        lay.addLayout(tts_row)

        btn_test_voice = QPushButton("Test Voice & Auto-Emotion")
        btn_test_voice.clicked.connect(
            lambda: self._speak_preview("Hello! My voice, emotions, and actions are synced cleanly!")
        )
        lay.addWidget(btn_test_voice)

        # .env Gemini status
        env_row = QHBoxLayout()
        self.env_status_lbl = QLabel("")
        self.env_status_lbl.setStyleSheet("font-size: 11px; color: #8B9BB5;")
        env_row.addWidget(self.env_status_lbl, 1)
        btn_reload_env = QPushButton("Reload .env")
        btn_reload_env.clicked.connect(self._reload_env_clicked)
        env_row.addWidget(btn_reload_env)
        lay.addLayout(env_row)

        return drawer

    def _build_studio_drawer(self) -> QFrame:
        drawer = QFrame(objectName="studioDrawer")
        drawer.setMinimumWidth(340)
        drawer.setMaximumWidth(460)
        lay = QVBoxLayout(drawer)
        lay.setContentsMargins(14, 12, 14, 12)
        lay.setSpacing(10)

        hdr = QHBoxLayout()
        lbl = QLabel("AKIRA Rig & Expression Studio")
        lbl.setStyleSheet("font-size: 14.5px; font-weight: 700; color: #F8FAFC;")
        hdr.addWidget(lbl)
        hdr.addStretch(1)
        btn_back = QPushButton("Back to Chat", objectName="ghostBtn")
        btn_back.clicked.connect(lambda: self._toggle_studio_drawer(False))
        hdr.addWidget(btn_back)
        lay.addLayout(hdr)

        tabs = QTabWidget()
        self.studio_tabs = tabs

        # Tab 1: Fixed 22-Bone Poser (exact Shapeweld VRM Poser hierarchy)
        bone_tab = QWidget()
        bt_lay = QVBoxLayout(bone_tab)
        bt_lay.setContentsMargins(4, 8, 4, 4)
        bt_lay.setSpacing(8)

        self.chk_manual_pose = QCheckBox("Lock Manual Pose (edit 22 fixed bones live)")
        self.chk_manual_pose.toggled.connect(self._on_manual_pose_toggled)
        bt_lay.addWidget(self.chk_manual_pose)

        self.bone_list = QListWidget(objectName="boneList")
        self.bone_list.setMinimumHeight(250)
        self.bone_list.setMaximumHeight(320)
        default_row = 0
        row_idx = 0
        for group_name, items in BONE_GROUPS:
            g_item = QListWidgetItem(group_name)
            g_item.setFlags(Qt.NoItemFlags)
            f = QFont(g_item.font())
            f.setBold(True)
            g_item.setFont(f)
            g_item.setForeground(QColor("#7DD3FC"))
            self.bone_list.addItem(g_item)
            row_idx += 1
            for spec in items:
                it = QListWidgetItem(f"   {spec['label']}")
                it.setData(Qt.UserRole, spec["id"])
                self.bone_list.addItem(it)
                if spec["id"] == self.selected_bone_id:
                    default_row = row_idx
                row_idx += 1
        self.bone_list.setCurrentRow(default_row)
        self.bone_list.currentItemChanged.connect(self._on_bone_selected)
        bt_lay.addWidget(self.bone_list)

        self.bone_sliders: List[QSlider] = []
        self.bone_val_labels: List[QLabel] = []
        for axis_idx, axis_name in enumerate(("X (Pitch)", "Y (Yaw)", "Z (Roll)")):
            r = QHBoxLayout()
            al = QLabel(axis_name)
            al.setFixedWidth(64)
            al.setStyleSheet("font-size: 11px; color: #A8B8D0;")
            sl = QSlider(Qt.Horizontal)
            sl.setRange(-95, 95)
            sl.valueChanged.connect(lambda val, ax=axis_idx: self._on_bone_slider_changed(ax, val))
            vl = QLabel("0°")
            vl.setFixedWidth(40)
            vl.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
            vl.setStyleSheet("font-size: 11px; color: #E2E8F0;")
            r.addWidget(al)
            r.addWidget(sl, 1)
            r.addWidget(vl)
            bt_lay.addLayout(r)
            self.bone_sliders.append(sl)
            self.bone_val_labels.append(vl)

        preset_row = QHBoxLayout()
        btn_rb = QPushButton("Reset Bone")
        btn_rb.clicked.connect(self._reset_selected_bone)
        btn_rp = QPushButton("Reset Pose")
        btn_rp.clicked.connect(self._reset_all_bones)
        preset_row.addWidget(btn_rb)
        preset_row.addWidget(btn_rp)
        bt_lay.addLayout(preset_row)

        io_row = QHBoxLayout()
        btn_imp = QPushButton("Import Pose JSON")
        btn_imp.clicked.connect(self._import_pose_dialog)
        btn_exp = QPushButton("Export VRMPose")
        btn_exp.clicked.connect(self._export_pose_dialog)
        io_row.addWidget(btn_imp)
        io_row.addWidget(btn_exp)
        bt_lay.addLayout(io_row)

        self.pose_status_lbl = QLabel("22 fixed humanoid bones • Anatomical clamps ON")
        self.pose_status_lbl.setStyleSheet("font-size: 10.5px; color: #7D8DA6;")
        bt_lay.addWidget(self.pose_status_lbl)
        bt_lay.addStretch(1)

        # Tab 2: Expressions & Subtlety (Blendshape Editor)
        expr_tab = QWidget()
        et_lay = QVBoxLayout(expr_tab)
        et_lay.setContentsMargins(4, 8, 4, 4)
        et_lay.setSpacing(8)

        self.chk_natural_mode = QCheckBox("Natural / Subtle Mode (prevents forced faces)")
        self.chk_natural_mode.setChecked(bool(self.studio_prefs["natural_mode"]))
        self.chk_natural_mode.toggled.connect(self._on_tuning_changed)
        et_lay.addWidget(self.chk_natural_mode)

        es_row = QHBoxLayout()
        es_row.addWidget(QLabel("Expression Strength"))
        self.expr_str_val = QLabel(f"{self.studio_prefs['expression_strength']:.2f}")
        es_row.addStretch(1)
        es_row.addWidget(self.expr_str_val)
        et_lay.addLayout(es_row)
        self.sl_expr_str = QSlider(Qt.Horizontal)
        self.sl_expr_str.setRange(0, 100)
        self.sl_expr_str.setValue(int(round(self.studio_prefs["expression_strength"] * 100)))
        self.sl_expr_str.valueChanged.connect(self._on_tuning_changed)
        et_lay.addWidget(self.sl_expr_str)

        ls_row = QHBoxLayout()
        ls_row.addWidget(QLabel("Lip-Sync Strength"))
        self.lip_str_val = QLabel(f"{self.studio_prefs['lipsync_strength']:.2f}")
        ls_row.addStretch(1)
        ls_row.addWidget(self.lip_str_val)
        et_lay.addLayout(ls_row)
        self.sl_lip_str = QSlider(Qt.Horizontal)
        self.sl_lip_str.setRange(0, 100)
        self.sl_lip_str.setValue(int(round(self.studio_prefs["lipsync_strength"] * 100)))
        self.sl_lip_str.valueChanged.connect(self._on_tuning_changed)
        et_lay.addWidget(self.sl_lip_str)

        jg_row = QHBoxLayout()
        jg_row.addWidget(QLabel("Jiggle / Spring Physics"))
        self.jiggle_val = QLabel(f"{self.studio_prefs['jiggle_strength']:.2f}")
        jg_row.addStretch(1)
        jg_row.addWidget(self.jiggle_val)
        et_lay.addLayout(jg_row)
        self.sl_jiggle = QSlider(Qt.Horizontal)
        self.sl_jiggle.setRange(0, 200)
        self.sl_jiggle.setValue(int(round(self.studio_prefs["jiggle_strength"] * 100)))
        self.sl_jiggle.valueChanged.connect(self._on_tuning_changed)
        et_lay.addWidget(self.sl_jiggle)

        # Live LIP SYNC monitor (exact Shapeweld Blendshape Editor layout: A(aa), I(ih), U(ou), E(ee), O(oh))
        ls_box = QFrame(objectName="micRow")
        lb_lay = QVBoxLayout(ls_box)
        lb_lay.setContentsMargins(10, 8, 10, 8)
        lb_lay.setSpacing(5)
        ls_hdr = QHBoxLayout()
        ls_title = QLabel("LIP SYNC")
        ls_title.setStyleSheet("font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #7DD3FC;")
        ls_hdr.addWidget(ls_title)
        ls_hdr.addStretch(1)
        btn_sweep = QPushButton("Test A-I-U-E-O")
        btn_sweep.setStyleSheet("padding: 2px 8px; font-size: 10.5px;")
        btn_sweep.clicked.connect(lambda: self._speak_preview("Ah, ee, oo, eh, oh! Hi, how are you doing today?"))
        ls_hdr.addWidget(btn_sweep)
        lb_lay.addLayout(ls_hdr)

        self.lip_bars: Dict[str, QProgressBar] = {}
        self.lip_live_vals: Dict[str, QLabel] = {}
        for key, label in LIP_SYNC_VISEMES:
            vr = QHBoxLayout()
            vr.setSpacing(6)
            lbl_v = QLabel(label)
            lbl_v.setFixedWidth(56)
            lbl_v.setStyleSheet("font-family: Consolas, 'Segoe UI', monospace; font-size: 11px; color: #E2E8F0;")
            bar = QProgressBar(objectName="micMeter")
            bar.setRange(0, 100)
            bar.setFixedHeight(8)
            bar.setTextVisible(False)
            bar.setStyleSheet("QProgressBar#micMeter::chunk { background-color: #38BDF8; border-radius: 3px; }")
            lv = QLabel("0.00")
            lv.setFixedWidth(30)
            lv.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
            lv.setStyleSheet("font-size: 10px; color: #94A3B8;")
            bt = QPushButton("Try")
            bt.setFixedWidth(36)
            bt.setStyleSheet("padding: 1px 3px; font-size: 10px;")
            bt.clicked.connect(lambda _c=False, k=key: self._pulse_viseme_preview(k))
            vr.addWidget(lbl_v)
            vr.addWidget(bar, 1)
            vr.addWidget(lv)
            vr.addWidget(bt)
            lb_lay.addLayout(vr)
            self.lip_bars[key] = bar
            self.lip_live_vals[key] = lv
        et_lay.addWidget(ls_box)

        self.chk_manual_expr = QCheckBox("Manual Blendshape Override")
        self.chk_manual_expr.toggled.connect(self._on_manual_expr_toggled)
        et_lay.addWidget(self.chk_manual_expr)

        ex_scroll = QScrollArea()
        ex_scroll.setWidgetResizable(True)
        ex_host = QWidget()
        ex_host.setStyleSheet("background: transparent;")
        ex_lay = QVBoxLayout(ex_host)
        ex_lay.setContentsMargins(0, 0, 4, 0)
        ex_lay.setSpacing(5)
        self.expr_sliders: Dict[str, QSlider] = {}
        self.expr_val_labels: Dict[str, QLabel] = {}
        for grp_title, grp_items in EXPRESSION_GROUPS:
            gt = QLabel(grp_title)
            gt.setStyleSheet("font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; color: #7DD3FC; padding-top: 4px;")
            ex_lay.addWidget(gt)
            for key, disp in grp_items:
                r = QHBoxLayout()
                l_name = QLabel(disp)
                l_name.setFixedWidth(92)
                l_name.setStyleSheet("font-size: 11px; color: #B8C8DF;")
                sl = QSlider(Qt.Horizontal)
                sl.setRange(0, 100)
                sl.valueChanged.connect(lambda val, k=key: self._on_expr_slider_changed(k, val))
                l_val = QLabel("0.00")
                l_val.setFixedWidth(34)
                l_val.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
                l_val.setStyleSheet("font-size: 10.5px; color: #E2E8F0;")
                r.addWidget(l_name)
                r.addWidget(sl, 1)
                r.addWidget(l_val)
                ex_lay.addLayout(r)
                self.expr_sliders[key] = sl
                self.expr_val_labels[key] = l_val
        ex_lay.addStretch(1)
        ex_scroll.setWidget(ex_host)
        et_lay.addWidget(ex_scroll, 1)

        btn_reset_ex = QPushButton("Reset Blendshapes")
        btn_reset_ex.clicked.connect(self._reset_manual_expressions)
        et_lay.addWidget(btn_reset_ex)

        tabs.addTab(bone_tab, "Bones (22)")
        tabs.addTab(expr_tab, "Expressions")
        lay.addWidget(tabs, 1)

        self._sync_bone_sliders()
        return drawer

    def _load_stage(self) -> None:
        dpr = self.avatar_cfg["max_dpr"]
        fps = self.avatar_cfg["target_fps"]
        idle_fps = self.avatar_cfg["idle_fps"]
        ex_str = self.studio_prefs["expression_strength"]
        lip_str = self.studio_prefs["lipsync_strength"]
        jiggle = self.studio_prefs["jiggle_strength"]
        nat = "1" if self.studio_prefs["natural_mode"] else "0"
        url = (
            f"{self.stage_url}?model={self.asset_server.model_url()}"
            f"&talk_pose={self.asset_server.talking_pose_url()}"
            f"&fps={fps}&idle_fps={idle_fps}&dpr={dpr}&cam={self.camera_mode}"
            f"&expr_strength={ex_str:.2f}&lip_strength={lip_str:.2f}&jiggle={jiggle:.2f}&natural={nat}"
        )
        self.web_view.load(QUrl(url))

    def _show_welcome_card(self) -> None:
        card = QFrame(objectName="aiBubble")
        lay = QVBoxLayout(card)
        lay.setContentsMargins(14, 12, 14, 12)
        lay.setSpacing(8)
        title = QLabel("Hi! I'm AKIRA.")
        title.setStyleSheet("font-weight: 600; font-size: 13.5px; color: #F1F5F9;")
        desc = QLabel(
            "Speak with the mic button or type below. Emotions and gestures follow every reply automatically."
        )
        desc.setWordWrap(True)
        desc.setStyleSheet("font-size: 12px; color: #9FB0C7;")
        lay.addWidget(title)
        lay.addWidget(desc)

        chips = QHBoxLayout()
        chips.setSpacing(6)
        for label, prompt in (
            ("Say hi", "Say hello warmly and wave!"),
            ("Think", "Let's brainstorm one cool weekend project."),
            ("Surprise me", "React like I just surprised you with awesome news!"),
        ):
            b = QPushButton(label, objectName="chipBtn")
            b.clicked.connect(lambda _c=False, p=prompt: self._submit_prompt(p))
            chips.addWidget(b)
        lay.addLayout(chips)
        self._insert_chat_widget(card)

    def _insert_chat_widget(self, widget: QWidget) -> None:
        idx = max(0, self.chat_list.count() - 1)
        self.chat_list.insertWidget(idx, widget)
        QTimer.singleShot(30, lambda: self.chat_scroll.verticalScrollBar().setValue(self.chat_scroll.verticalScrollBar().maximum()))

    def _add_bubble(
        self,
        role: str,
        text: str,
        emotion: str = "",
        action: str = "",
        segments: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        row = QHBoxLayout()
        row.setContentsMargins(0, 0, 0, 0)
        bubble = QFrame(objectName="userBubble" if role == "user" else "aiBubble")
        bubble.setSizePolicy(QSizePolicy.Preferred, QSizePolicy.Minimum)
        bubble.setMaximumWidth(330)
        b_lay = QVBoxLayout(bubble)
        b_lay.setContentsMargins(12, 9, 12, 9)
        b_lay.setSpacing(5)

        if role != "user" and (emotion or action):
            top = QHBoxLayout()
            pill = QLabel(f"{emotion or 'neutral'} · {action or 'talk_active'}")
            pill.setStyleSheet(
                "background: rgba(56,189,248,26); color: #7DD3FC; border-radius: 7px;"
                "padding: 2px 7px; font-size: 10.5px; font-weight: 600;"
            )
            top.addWidget(pill)
            top.addStretch(1)
            btn_rep = QPushButton("Replay", objectName="ghostBtn")
            btn_rep.setStyleSheet("font-size: 10.5px; color: #94A3B8; padding: 1px 6px;")
            segs_copy = list(segments) if segments else None
            btn_rep.clicked.connect(lambda _c=False, t=text, s=segs_copy: self._speak_reply(t, s))
            top.addWidget(btn_rep)
            b_lay.addLayout(top)

        msg = QLabel(text)
        msg.setWordWrap(True)
        msg.setTextInteractionFlags(Qt.TextSelectableByMouse)
        msg.setStyleSheet("font-size: 12.5px; color: #EEF2F7;")
        b_lay.addWidget(msg)

        if role == "user":
            row.addStretch(1)
            row.addWidget(bubble)
        else:
            row.addWidget(bubble)
            row.addStretch(1)

        wrap = QWidget()
        wrap.setStyleSheet("background: transparent;")
        wrap.setLayout(row)
        self._insert_chat_widget(wrap)

    def _clear_chat(self) -> None:
        self.gemini.clear_history()
        while self.chat_list.count() > 1:
            item = self.chat_list.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()
        self._show_welcome_card()

    def _refresh_api_badge(self) -> None:
        key = get_api_key()
        model = get_model_id()
        if key:
            self.api_badge.setText(f"● {model} connected")
            self.api_badge.setStyleSheet("font-size: 11px; color: #34D399;")
            if hasattr(self, "env_status_lbl"):
                self.env_status_lbl.setText(f"Key: {mask_api_key(key)} ({model})")
        else:
            self.api_badge.setText("● Offline preview (add key in .env)")
            self.api_badge.setStyleSheet("font-size: 11px; color: #FBBF24;")
            if hasattr(self, "env_status_lbl"):
                self.env_status_lbl.setText(f"Key missing in {ENV_FILE.name}")

    def _reload_env_clicked(self) -> None:
        reload_env()
        self.gemini.refresh_from_env()
        self._refresh_api_badge()

    def _toggle_camera_mode(self, checked: bool) -> None:
        self.camera_mode = "free_orbit" if checked else "2d_locked"
        self.btn_cam.setText("Free Orbit" if checked else "2D Locked")
        self.bridge.set_camera_mode(self.camera_mode)

    def _toggle_compact(self, checked: bool) -> None:
        self.compact_mode = bool(checked)
        if self.compact_mode:
            self.chat_panel.hide()
            self.audio_drawer.hide()
            self.studio_drawer.hide()
            self.btn_audio.setChecked(False)
            self.btn_studio.setChecked(False)
            self.drawer_open = False
            self.studio_open = False
            self.resize(440, 680)
        else:
            self.audio_drawer.hide()
            self.studio_drawer.hide()
            self.btn_audio.setChecked(False)
            self.btn_studio.setChecked(False)
            self.drawer_open = False
            self.studio_open = False
            self.chat_panel.show()
            self.resize(max(980, self.width()), max(680, self.height()))

    def _toggle_audio_drawer(self, checked: bool) -> None:
        self.drawer_open = bool(checked)
        self.btn_audio.setChecked(self.drawer_open)
        if self.drawer_open:
            self.compact_mode = False
            self.studio_open = False
            self.btn_compact.setChecked(False)
            self.btn_studio.setChecked(False)
            self.chat_panel.hide()
            self.studio_drawer.hide()
            self.audio_drawer.show()
            self._refresh_audio_ui(force_portaudio=True)
            self._dev_timer.start()
        else:
            self.meter_tester.stop()
            self.btn_test_mic.setChecked(False)
            self._dev_timer.stop()
            self.audio_drawer.hide()
            self.chat_panel.show()

    def _toggle_studio_drawer(self, checked: bool) -> None:
        self.studio_open = bool(checked)
        self.btn_studio.setChecked(self.studio_open)
        if self.studio_open:
            self.compact_mode = False
            self.drawer_open = False
            self.btn_compact.setChecked(False)
            self.btn_audio.setChecked(False)
            self.meter_tester.stop()
            self.btn_test_mic.setChecked(False)
            self._dev_timer.stop()
            self.chat_panel.hide()
            self.audio_drawer.hide()
            self.studio_drawer.show()
        else:
            self.studio_drawer.hide()
            self.chat_panel.show()

    def _on_bone_selected(self, item: Optional[QListWidgetItem], _prev: Any = None) -> None:
        if item is None:
            return
        bid = item.data(Qt.UserRole)
        if not bid or bid not in BONE_BY_ID:
            return
        self.selected_bone_id = str(bid)
        self._sync_bone_sliders()

    def _sync_bone_sliders(self) -> None:
        spec = BONE_BY_ID.get(self.selected_bone_id)
        if not spec or not hasattr(self, "bone_sliders"):
            return
        vals = self.manual_pose_deg.get(self.selected_bone_id, [0.0, 0.0, 0.0])
        for i in range(3):
            sl = self.bone_sliders[i]
            lo, hi = spec["lim"][i]
            sl.blockSignals(True)
            sl.setRange(int(lo), int(hi))
            sl.setValue(int(round(vals[i])))
            sl.blockSignals(False)
            self.bone_val_labels[i].setText(f"{vals[i]:+.0f}°")

    def _on_bone_slider_changed(self, axis_idx: int, val: int) -> None:
        vals = list(self.manual_pose_deg.get(self.selected_bone_id, [0.0, 0.0, 0.0]))
        vals[axis_idx] = float(val)
        clamped = clamp_bone_deg(self.selected_bone_id, vals)
        self.manual_pose_deg[self.selected_bone_id] = clamped
        self.bone_val_labels[axis_idx].setText(f"{clamped[axis_idx]:+.0f}°")
        if self.manual_pose_enabled:
            self.bridge.send_command("set_manual_pose", self.manual_pose_deg)

    def _on_manual_pose_toggled(self, checked: bool) -> None:
        self.manual_pose_enabled = bool(checked)
        if self.manual_pose_enabled:
            self.bridge.send_command("set_manual_pose", self.manual_pose_deg)
            self.pose_status_lbl.setText("Manual 22-bone pose LOCKED")
        else:
            self.bridge.send_command("clear_manual_pose", "")
            self.pose_status_lbl.setText("22 fixed humanoid bones • Anatomical clamps ON")

    def _reset_selected_bone(self) -> None:
        self.manual_pose_deg[self.selected_bone_id] = list(REST_POSE_DEG.get(self.selected_bone_id, [0.0, 0.0, 0.0]))
        self._sync_bone_sliders()
        if self.manual_pose_enabled:
            self.bridge.send_command("set_manual_pose", self.manual_pose_deg)

    def _reset_all_bones(self) -> None:
        self.manual_pose_deg = {bid: list(REST_POSE_DEG.get(bid, [0.0, 0.0, 0.0])) for bid in FIXED_BONE_IDS}
        self._sync_bone_sliders()
        if self.manual_pose_enabled:
            self.bridge.send_command("set_manual_pose", self.manual_pose_deg)

    def _import_pose_dialog(self) -> None:
        POSES_DIR.mkdir(parents=True, exist_ok=True)
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Import VRMA or VRMPose JSON",
            str(POSES_DIR),
            "Pose Files (*.vrma *.json);;All Files (*)",
        )
        if not path:
            return
        try:
            fp = Path(path)
            if fp.suffix.lower() == ".vrma":
                quats = load_vrma_pose_quats(fp, for_vrm0=True)
                self.asset_server.set_talking_pose_json(quats)
                self.bridge.send_command("set_talking_pose", quats)
                self.pose_status_lbl.setText(f"Loaded talking VRMA: {fp.name} ({len(quats)} bones)")
                return
            raw = json.loads(fp.read_text(encoding="utf-8"))
            self.manual_pose_deg = import_vrm_pose_json(raw)
            self.chk_manual_pose.setChecked(True)
            self._sync_bone_sliders()
            self.bridge.send_command("set_manual_pose", self.manual_pose_deg)
            self.pose_status_lbl.setText(f"Loaded pose: {fp.name}")
        except Exception as exc:
            self.pose_status_lbl.setText(f"Import failed: {exc}")

    def _export_pose_dialog(self) -> None:
        POSES_DIR.mkdir(parents=True, exist_ok=True)
        path, _ = QFileDialog.getSaveFileName(self, "Export VRMPose JSON", str(POSES_DIR / "akira_pose.json"), "JSON Files (*.json)")
        if not path:
            return
        try:
            export_vrm_pose_json(self.manual_pose_deg, Path(path))
            self.pose_status_lbl.setText(f"Saved VRMPose: {Path(path).name}")
        except Exception as exc:
            self.pose_status_lbl.setText(f"Export failed: {exc}")

    def _on_tuning_changed(self) -> None:
        self.studio_prefs["expression_strength"] = round(self.sl_expr_str.value() / 100.0, 2)
        self.studio_prefs["lipsync_strength"] = round(self.sl_lip_str.value() / 100.0, 2)
        self.studio_prefs["jiggle_strength"] = round(self.sl_jiggle.value() / 100.0, 2)
        self.studio_prefs["natural_mode"] = bool(self.chk_natural_mode.isChecked())
        self.expr_str_val.setText(f"{self.studio_prefs['expression_strength']:.2f}")
        self.lip_str_val.setText(f"{self.studio_prefs['lipsync_strength']:.2f}")
        self.jiggle_val.setText(f"{self.studio_prefs['jiggle_strength']:.2f}")
        self._save_studio_prefs()
        self.bridge.send_command("set_studio_tuning", self.studio_prefs)

    def _on_manual_expr_toggled(self, checked: bool) -> None:
        self.manual_expr_enabled = bool(checked)
        if self.manual_expr_enabled:
            self.bridge.send_command("set_manual_expressions", self.manual_expr_vals)
        else:
            self.bridge.send_command("clear_manual_expressions", "")

    def _on_expr_slider_changed(self, key: str, val: int) -> None:
        fv = round(val / 100.0, 2)
        self.manual_expr_vals[key] = fv
        self.expr_val_labels[key].setText(f"{fv:.2f}")
        if self.manual_expr_enabled:
            self.bridge.send_command("set_manual_expressions", self.manual_expr_vals)

    def _pulse_viseme_preview(self, key: str) -> None:
        """Preview a single LIP SYNC viseme (aa, ih, ou, ee, oh) cleanly for 0.8s."""
        self.chk_manual_expr.setChecked(True)
        for k, _disp in EXPRESSION_SLIDERS:
            val = 65 if k == key else 0
            sl = self.expr_sliders[k]
            sl.blockSignals(True)
            sl.setValue(val)
            sl.blockSignals(False)
            fv = val / 100.0
            self.manual_expr_vals[k] = fv
            self.expr_val_labels[k].setText(f"{fv:.2f}")
        self.bridge.send_command("set_manual_expressions", self.manual_expr_vals)
        QTimer.singleShot(900, self._reset_manual_expressions)

    def _reset_manual_expressions(self) -> None:
        for key, _disp in EXPRESSION_SLIDERS:
            self.manual_expr_vals[key] = 0.0
            sl = self.expr_sliders[key]
            sl.blockSignals(True)
            sl.setValue(0)
            sl.blockSignals(False)
            self.expr_val_labels[key].setText("0.00")
        if self.manual_expr_enabled:
            self.bridge.send_command("set_manual_expressions", self.manual_expr_vals)

    def _auto_refresh_devices(self) -> None:
        if self.drawer_open and not self.listening:
            self._refresh_audio_ui(force_portaudio=False)

    def _refresh_audio_ui(self, force_portaudio: bool = False) -> None:
        catalog = list_audio_devices(refresh_portaudio=force_portaudio)
        inputs = catalog["inputs"]
        outputs = catalog["outputs"]
        self.priority_mgr.sync_with_catalog(inputs=inputs, save_if_changed=True)
        rows = self.priority_mgr.get_view_rows(inputs=inputs)

        active = next((r for r in rows if r["active"]), None)
        if active:
            pin_txt = " (pinned)" if active["pinned"] else ""
            self.active_mic_lbl.setText(f"Active Mic #{active['rank']}: {active['name']}{pin_txt}")
            self.mic_btn.setToolTip(f"Click to speak • Active mic: {active['label']}{pin_txt}")
        else:
            self.active_mic_lbl.setText("Active Mic: System Default")
            self.mic_btn.setToolTip("Click to speak • System Default")

        # Rebuild Mic Priority rows cleanly
        while self.mic_rows_lay.count() > 1:
            item = self.mic_rows_lay.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()

        for row in rows:
            card = QFrame(objectName="micRowActive" if row["active"] else "micRow")
            c_lay = QHBoxLayout(card)
            c_lay.setContentsMargins(8, 7, 8, 7)
            c_lay.setSpacing(6)

            rank_lbl = QLabel(f"#{row['rank']}")
            rank_lbl.setFixedWidth(22)
            rank_lbl.setStyleSheet("font-weight: 700; font-size: 11px; color: #7DD3FC;")
            c_lay.addWidget(rank_lbl)

            cb = QCheckBox()
            cb.setChecked(row["enabled"])
            cb.setToolTip("Include in automatic priority failover")
            cb.toggled.connect(lambda val, nm=row["name"]: self._set_mic_enabled(nm, val))
            c_lay.addWidget(cb)

            dot_color = "#2DD4BF" if row["active"] else ("#38BDF8" if row["connected"] else "#64748B")
            dot = QLabel("●")
            dot.setStyleSheet(f"color: {dot_color}; font-size: 10px;")
            c_lay.addWidget(dot)

            info_col = QVBoxLayout()
            info_col.setSpacing(0)
            nm_lbl = QLabel(row["name"])
            nm_lbl.setStyleSheet("font-size: 11.5px; font-weight: 600; color: #E6EDF3;" if row["connected"] else "font-size: 11.5px; color: #7D8DA6;")
            nm_lbl.setToolTip(row["label"])
            sub_txt = ("ACTIVE • " if row["active"] else "") + row["hostapi"] + (" • PINNED" if row["pinned"] else "")
            sub_lbl = QLabel(sub_txt)
            sub_lbl.setStyleSheet("font-size: 9.5px; color: #7D8DA6;")
            info_col.addWidget(nm_lbl)
            info_col.addWidget(sub_lbl)
            c_lay.addLayout(info_col, 1)

            btn_pin = QPushButton("Pin" if not row["pinned"] else "Unpin")
            btn_pin.setFixedWidth(44)
            btn_pin.setStyleSheet("padding: 2px 4px; font-size: 10px;")
            btn_pin.clicked.connect(lambda _c=False, nm=row["name"], pin=row["pinned"]: self._toggle_pin(nm, pin))
            c_lay.addWidget(btn_pin)

            btn_up = QPushButton("▲")
            btn_up.setFixedSize(22, 22)
            btn_up.setStyleSheet("padding: 0; font-size: 9px;")
            btn_up.setEnabled(row["rank"] > 1)
            btn_up.clicked.connect(lambda _c=False, nm=row["name"]: self._move_mic(nm, -1))
            c_lay.addWidget(btn_up)

            btn_dn = QPushButton("▼")
            btn_dn.setFixedSize(22, 22)
            btn_dn.setStyleSheet("padding: 0; font-size: 9px;")
            btn_dn.setEnabled(row["rank"] < len(rows))
            btn_dn.clicked.connect(lambda _c=False, nm=row["name"]: self._move_mic(nm, 1))
            c_lay.addWidget(btn_dn)

            if not row["connected"]:
                btn_rm = QPushButton("×")
                btn_rm.setFixedSize(22, 22)
                btn_rm.setToolTip("Remove saved disconnected microphone")
                btn_rm.setStyleSheet("padding: 0; color: #F87171;")
                btn_rm.clicked.connect(lambda _c=False, nm=row["name"]: self._remove_offline_mic(nm))
                c_lay.addWidget(btn_rm)

            self.mic_rows_lay.insertWidget(self.mic_rows_lay.count() - 1, card)

        # Speaker output combo
        self.speaker_combo.blockSignals(True)
        self.speaker_combo.clear()
        self.speaker_combo.addItem("System Default Speaker", "")
        sel_idx = 0
        for idx, dev in enumerate(outputs, start=1):
            self.speaker_combo.addItem(dev["label"], dev["name"])
            if self.priority_mgr.output_device and self.priority_mgr.output_device.lower() == dev["name"].lower():
                sel_idx = idx
        self.speaker_combo.setCurrentIndex(sel_idx)
        self.speaker_combo.blockSignals(False)

        # TTS backend combo
        backend_cur = self.priority_mgr.tts_backend or get_tts_backend()
        self.tts_combo.blockSignals(True)
        b_idx = max(0, self.tts_combo.findData(backend_cur))
        self.tts_combo.setCurrentIndex(b_idx)
        self.tts_combo.blockSignals(False)

    def _set_mic_enabled(self, name: str, enabled: bool) -> None:
        self.priority_mgr.set_enabled(name, enabled)
        self._refresh_audio_ui(force_portaudio=False)

    def _move_mic(self, name: str, delta: int) -> None:
        if delta < 0:
            self.priority_mgr.move_up(name)
        else:
            self.priority_mgr.move_down(name)
        self._refresh_audio_ui(force_portaudio=False)

    def _toggle_pin(self, name: str, currently_pinned: bool) -> None:
        self.priority_mgr.set_pinned("" if currently_pinned else name)
        self._refresh_audio_ui(force_portaudio=False)

    def _remove_offline_mic(self, name: str) -> None:
        self.priority_mgr.remove_disconnected(name)
        self._refresh_audio_ui(force_portaudio=False)

    def _on_speaker_changed(self, _idx: int) -> None:
        self.priority_mgr.set_output_device(str(self.speaker_combo.currentData() or ""))

    def _on_tts_changed(self, _idx: int) -> None:
        self.priority_mgr.set_tts_preferences(backend=str(self.tts_combo.currentData() or "sapi"))

    def _on_rate_changed(self, val: int) -> None:
        self.rate_lbl.setText(f"Speed: {val:+d}")
        self.priority_mgr.set_tts_preferences(rate=val)

    def _toggle_mic_meter(self, checked: bool) -> None:
        if checked:
            self.meter_tester.start()
        else:
            self.meter_tester.stop()

    def _on_meter_level(self, level: float) -> None:
        self.mic_meter.setValue(int(max(0, min(100, round(level * 100)))))

    def _show_demo_menu(self) -> None:
        menu = QMenu(self)
        menu.setStyleSheet(
            "QMenu { background: #161C28; color: #E6EDF3; border: 1px solid #2A354C; padding: 4px; }"
            "QMenu::item:selected { background: #264060; }"
        )
        for label, line in DEMO_LINES:
            menu.addAction(label, lambda t=line: self._speak_preview(t))
        menu.exec(self.btn_demo.mapToGlobal(self.btn_demo.rect().topLeft()))

    def _speak_preview(self, text: str) -> None:
        segs = []
        for s in split_sentences(text):
            em, act, inten = classify_text_cue(s)
            segs.append({"text": s, "emotion": em, "action": act, "intensity": inten})
        top = segs[0] if segs else {"emotion": "neutral", "action": "talk_active"}
        self._add_bubble("ai", text, emotion=top["emotion"], action=top["action"], segments=segs)
        self._speak_reply(text, segs)

    def _send_text(self) -> None:
        text = self.input_box.text().strip()
        if not text:
            return
        self.input_box.clear()
        self._submit_prompt(text)

    def _submit_prompt(self, text: str) -> None:
        self._stop_all()
        self._add_bubble("user", text)
        self.app_state = "thinking"
        self.status_lbl.setText("Thinking...")
        self.status_dot.setStyleSheet("color: #FBBF24; font-size: 10px;")

        if not self.gemini.has_key():
            self._speak_preview("Please paste your Gemini API key into D:\\AI\\AURA\\.env and click Reload .env.")
            return

        def _worker() -> None:
            res = self.gemini.ask(text=text)
            self.signals.gemini_done.emit(res, text)

        threading.Thread(target=_worker, daemon=True).start()

    def _toggle_mic(self) -> None:
        if self.listening:
            self.recorder.stop()
            return
        self.meter_tester.stop()
        self.btn_test_mic.setChecked(False)
        self.tts.stop()
        self.listening = True
        self.app_state = "listening"
        self.status_lbl.setText("Listening...")
        self.status_dot.setStyleSheet("color: #2DD4BF; font-size: 10px;")

        def _worker() -> None:
            res = self.recorder.record_utterance(
                on_level=self.signals.mic_level.emit,
                on_device_selected=self.signals.mic_selected.emit,
            )
            self.signals.mic_done.emit(res)

        threading.Thread(target=_worker, daemon=True).start()

    def _on_mic_level(self, level: float) -> None:
        self.mic_level_now = level
        if self.listening:
            self.mic_btn.set_visual("listening", level)

    def _on_mic_selected(self, dev_name: str, note: str) -> None:
        suffix = " (failover)" if note == "fallback" else ""
        self.active_mic_lbl.setText(f"Listening on: {dev_name}{suffix}")

    def _on_mic_done(self, res: Dict[str, Any]) -> None:
        self.listening = False
        self.mic_level_now = 0.0
        self._refresh_audio_ui(force_portaudio=False)
        if not res.get("ok"):
            self.app_state = "idle"
            self.status_lbl.setText(res.get("error", "Mic idle"))
            self.status_dot.setStyleSheet("color: #818CF8; font-size: 10px;")
            return

        wav_bytes = res["wav_bytes"]
        dur = res.get("duration_sec", 0)
        dev = res.get("device", "Mic")
        self._add_bubble("user", f"[Voice {dur:.1f}s via {dev}]")

        if not self.gemini.has_key():
            self._speak_preview("I heard you! Add your Gemini API key in dot env so I can reply smartly.")
            return

        self.app_state = "thinking"
        self.status_lbl.setText("Thinking...")
        self.status_dot.setStyleSheet("color: #FBBF24; font-size: 10px;")

        def _worker() -> None:
            ans = self.gemini.ask(wav_bytes=wav_bytes)
            self.signals.gemini_done.emit(ans, "[Voice]")

        threading.Thread(target=_worker, daemon=True).start()

    def _on_gemini_done(self, res: Dict[str, Any], _origin: str) -> None:
        if not res.get("ok"):
            self.app_state = "idle"
            err = str(res.get("error") or "Gemini error")
            self.status_lbl.setText("API error")
            self.status_dot.setStyleSheet("color: #F87171; font-size: 10px;")
            self._add_bubble("ai", f"Error: {err}", emotion="sorrow", action="sigh")
            return

        reply = res["reply"]
        emotion = res["emotion"]
        action = res["action"]
        segments = res.get("segments") or []
        self._add_bubble("ai", reply, emotion=emotion, action=action, segments=segments)
        self._speak_reply(reply, segments)

    def _speak_reply(self, text: str, segments: Optional[List[Dict[str, Any]]] = None) -> None:
        self.app_state = "speaking"
        self.tts.speak_async(
            text=text,
            segments=segments,
            play_audio=True,
            on_backend_used=self.signals.tts_backend.emit,
            on_done=self.signals.tts_done.emit,
        )

    def _on_tts_backend(self, backend: str) -> None:
        if backend:
            self.status_dot.setStyleSheet("color: #F472B6; font-size: 10px;")

    def _on_tts_done(self) -> None:
        if not self.listening:
            self.app_state = "idle"
            self.status_lbl.setText("Ready")
            self.status_dot.setStyleSheet("color: #818CF8; font-size: 10px;")

    def _stop_all(self) -> None:
        self.recorder.stop()
        self.tts.stop()
        self.listening = False
        self.mic_level_now = 0.0
        self.app_state = "idle"
        self.status_lbl.setText("Ready")
        self.status_dot.setStyleSheet("color: #818CF8; font-size: 10px;")

    def _push_avatar_tick(self) -> None:
        frame = self.tts.current_frame()
        if frame.speaking:
            self.app_state = "speaking"
            self.status_lbl.setText(f"Speaking · {frame.emotion} · talking ({frame.backend})")
            self.mic_btn.set_visual("speaking", frame.amp)
        elif self.listening:
            self.mic_btn.set_visual("listening", self.mic_level_now)
        elif self.app_state == "thinking":
            self.mic_btn.set_visual("thinking", 0.35)
        else:
            self.mic_btn.set_visual("idle", 0.0)

        payload = {
            "appState": self.app_state,
            "speaking": frame.speaking,
            "amp": frame.amp,
            "a": frame.a,
            "i": frame.i,
            "u": frame.u,
            "e": frame.e,
            "o": frame.o,
            "emotion": frame.emotion,
            "action": frame.action,
            "intensity": frame.intensity,
            "word": frame.word,
            "cueText": frame.cue_text,
            "micLevel": round(self.mic_level_now, 3),
        }
        if self.demo_emotion or self.demo_action:
            preview_lines = {
                "wave": "Hey there! Nice to see you.",
                "think": "Hmm, let me think through this carefully.",
                "celebrate": "Awesome! That worked cleanly.",
                "bow": "Thank you for your patience.",
                "shrug": "It really depends on your preference.",
            }
            payload.update(
                {
                    "appState": "speaking",
                    "speaking": True,
                    "amp": 0.48,
                    "a": 0.42,
                    "i": 0.10,
                    "u": 0.0,
                    "e": 0.18,
                    "o": 0.0,
                    "emotion": self.demo_emotion or "joy",
                    "action": self.demo_action or "wave",
                    "intensity": 0.56,
                    "cueText": preview_lines.get(self.demo_action or "wave", "Natural preview active."),
                }
            )
            self.status_lbl.setText(f"Preview · {payload['emotion']} · talking")
        if hasattr(self, "lip_bars"):
            live_v = {
                "aa": payload["a"],
                "ih": payload["i"],
                "ou": payload["u"],
                "ee": payload["e"],
                "oh": payload["o"],
            }
            for k, val in live_v.items():
                if self.manual_expr_enabled:
                    val = self.manual_expr_vals.get(k, 0.0)
                self.lip_bars[k].setValue(int(round(max(0.0, min(1.0, val)) * 100)))
                self.lip_live_vals[k].setText(f"{val:.2f}")
        self.bridge.push_state(payload)

    def _on_avatar_ready(self, meta: Dict[str, Any]) -> None:
        self.avatar_meta = meta
        self.status_lbl.setText("Ready")
        self.status_dot.setStyleSheet("color: #34D399; font-size: 10px;")
        if self.smoke_test:
            # Allow ANGLE D3D11 MToon shader compilation and pose settle before capture.
            QTimer.singleShot(3200, self._finish_smoke_test)

    def _on_avatar_error(self, msg: str) -> None:
        self.status_lbl.setText(f"Avatar error: {msg}")
        self.status_dot.setStyleSheet("color: #F87171; font-size: 10px;")
        if self.smoke_test:
            print(json.dumps({"ok": False, "error": msg, "js_errors": self.js_errors}), flush=True)
            QApplication.exit(1)

    def _on_js_error(self, entry: str) -> None:
        self.js_errors.append(entry)

    def _finish_smoke_test(self) -> None:
        import psutil
        if self.screenshot_path:
            out = Path(self.screenshot_path)
            out.parent.mkdir(parents=True, exist_ok=True)
            self.grab().save(str(out))
        proc = psutil.Process(os.getpid())
        total_mb = proc.memory_info().rss / (1024 * 1024)
        for child in proc.children(recursive=True):
            try:
                total_mb += child.memory_info().rss / (1024 * 1024)
            except Exception:
                pass
        print(
            json.dumps(
                {
                    "ok": True,
                    "gpu": self.avatar_meta.get("gpu"),
                    "software": self.avatar_meta.get("software"),
                    "expressions": self.avatar_meta.get("expressions"),
                    "camera_mode": self.avatar_meta.get("camera_mode"),
                    "spring_joints": self.avatar_meta.get("spring_joints"),
                    "talking_bones": self.avatar_meta.get("talking_bones"),
                    "framing": self.avatar_meta.get("framing"),
                    "ram_mb_total": round(total_mb, 1),
                    "js_errors": self.js_errors,
                    "console": self.web_page.console_messages[-10:],
                }
            ),
            flush=True,
        )
        self.close()
        QApplication.exit(0)

    def _smoke_timeout(self) -> None:
        if not self.avatar_meta:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "error": "Timed out waiting for VRM avatarReady",
                        "js_errors": self.js_errors,
                        "console": self.web_page.console_messages[-15:],
                    }
                ),
                flush=True,
            )
            self.close()
            QApplication.exit(2)

    def keyPressEvent(self, ev) -> None:  # noqa: N802
        if ev.key() == Qt.Key_Space and not self.input_box.hasFocus():
            self._toggle_mic()
            ev.accept()
            return
        super().keyPressEvent(ev)

    def closeEvent(self, ev) -> None:  # noqa: N802
        self._sync_timer.stop()
        self._dev_timer.stop()
        self.meter_tester.stop()
        self.recorder.stop()
        self.tts.stop()
        self.gemini.close()
        self.asset_server.stop()
        super().closeEvent(ev)


def main() -> int:
    parser = argparse.ArgumentParser(description="AKIRA Standalone VRM Chatbot")
    parser.add_argument("--smoke-test", action="store_true")
    parser.add_argument("--screenshot", default="")
    parser.add_argument("--demo-emotion", default="")
    parser.add_argument("--demo-action", default="")
    parser.add_argument("--open-studio", action="store_true")
    parser.add_argument("--open-expressions", action="store_true")
    args = parser.parse_args()

    app = QApplication(sys.argv)
    app.setApplicationName("AKIRA")
    win = StandaloneWindow(
        smoke_test=args.smoke_test,
        screenshot_path=args.screenshot,
        demo_emotion=args.demo_emotion,
        demo_action=args.demo_action,
        open_studio=args.open_studio,
        open_expressions=args.open_expressions,
    )
    win.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
