"""Loopback static asset server (token-gated) and QWebChannel bridge for the VRM WebEngine stage."""

from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import threading
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import unquote, urlparse

from PySide6.QtCore import QFile, QIODevice, QObject, Signal, Slot


_MIME_MAP = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".vrm": "application/octet-stream",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
}


def _read_qwebchannel_js() -> bytes:
    """Read Qt's bundled qwebchannel.js so HTTP pages avoid qrc:// scheme restrictions."""
    qf = QFile(":/qtwebchannel/qwebchannel.js")
    if qf.open(QIODevice.ReadOnly):
        data = bytes(qf.readAll())
        qf.close()
        return data
    return b"// qwebchannel.js unavailable\n"


class LocalAssetServer:
    """Serves web stage files and the VRM model exclusively on 127.0.0.1 with a random session token."""

    def __init__(self, web_dir: Path, vrm_path: Path, talking_pose_json: Optional[bytes] = None) -> None:
        self.web_dir = Path(web_dir).resolve()
        self.vrm_path = Path(vrm_path).resolve()
        self.token = secrets.token_urlsafe(12)
        self._qwc_bytes = _read_qwebchannel_js()
        self._talk_pose_bytes = talking_pose_json or b"{}"
        self._server: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self.port: int = 0

    def set_talking_pose_json(self, data: Dict[str, Any]) -> None:
        self._talk_pose_bytes = json.dumps(data, separators=(",", ":")).encode("utf-8")

    def start(self) -> str:
        prefix = f"/{self.token}/"
        web_dir = self.web_dir
        vrm_path = self.vrm_path
        qwc_bytes = self._qwc_bytes
        server_ref = self

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, _fmt: str, *_args: Any) -> None:
                return

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                rel = unquote(parsed.path)
                if not rel.startswith(prefix):
                    self.send_response(HTTPStatus.FORBIDDEN)
                    self.end_headers()
                    return

                sub = rel[len(prefix) :].lstrip("/")
                if not sub:
                    sub = "index.html"

                if sub == "qwebchannel.js":
                    self._send_bytes(qwc_bytes, "application/javascript; charset=utf-8")
                    return

                if sub == "talking_pose.json":
                    self._send_bytes(server_ref._talk_pose_bytes, "application/json; charset=utf-8")
                    return

                if sub == "model.vrm":
                    if not vrm_path.exists():
                        self.send_response(HTTPStatus.NOT_FOUND)
                        self.end_headers()
                        return
                    self._send_file(vrm_path, "application/octet-stream")
                    return

                target = (web_dir / sub).resolve()
                try:
                    target.relative_to(web_dir)
                except ValueError:
                    self.send_response(HTTPStatus.FORBIDDEN)
                    self.end_headers()
                    return

                if not target.is_file():
                    self.send_response(HTTPStatus.NOT_FOUND)
                    self.end_headers()
                    return

                ctype = _MIME_MAP.get(target.suffix.lower(), "application/octet-stream")
                self._send_file(target, ctype)

            def _send_bytes(self, data: bytes, ctype: str) -> None:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)

            def _send_file(self, path: Path, ctype: str) -> None:
                try:
                    size = path.stat().st_size
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(size))
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    with open(path, "rb") as fh:
                        while True:
                            chunk = fh.read(256 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return f"http://127.0.0.1:{self.port}{prefix}index.html"

    def model_url(self) -> str:
        return f"/{self.token}/model.vrm"

    def talking_pose_url(self) -> str:
        return f"/{self.token}/talking_pose.json"

    def stop(self) -> None:
        if self._server is not None:
            try:
                self._server.shutdown()
                self._server.server_close()
            except Exception:
                pass
            self._server = None


class AvatarChannelBridge(QObject):
    """Bidirectional Qt WebChannel object exposed to JS as `akiraHost`."""

    stateUpdated = Signal(str)
    commandIssued = Signal(str, str)
    avatarReady = Signal(dict)
    avatarError = Signal(str)

    @Slot(str)
    def on_avatar_ready(self, json_str: str) -> None:
        try:
            meta = json.loads(json_str) if json_str else {}
        except Exception:
            meta = {}
        self.avatarReady.emit(meta if isinstance(meta, dict) else {})

    @Slot(str)
    def on_avatar_error(self, json_str: str) -> None:
        try:
            data = json.loads(json_str) if json_str else {}
            msg = str(data.get("error") or json_str)
        except Exception:
            msg = str(json_str)
        self.avatarError.emit(msg)

    def push_state(self, payload: Dict[str, Any]) -> None:
        self.stateUpdated.emit(json.dumps(payload, separators=(",", ":")))

    def set_camera_mode(self, mode: str) -> None:
        self.commandIssued.emit("camera_mode", mode)

    def reset_view(self) -> None:
        self.commandIssued.emit("reset_view", "")

    def send_command(self, cmd: str, payload: Any = "") -> None:
        if isinstance(payload, (dict, list)):
            self.commandIssued.emit(cmd, json.dumps(payload, separators=(",", ":")))
        else:
            self.commandIssued.emit(cmd, str(payload))
