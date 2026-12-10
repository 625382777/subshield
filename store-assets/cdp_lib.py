import base64
import http.client
import http.server
import json
import os
import pathlib
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

EDGE_EXE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
DIST_DIR = pathlib.Path(__file__).resolve().parent.parent / "dist"


def get_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class QuietDistHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass


class ThreadingTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):  # silence browser connection resets
        pass


class MinimalCDPClient:
    def __init__(self, ws_url: str):
        parsed = urllib.parse.urlparse(ws_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        path = parsed.path + (f"?{parsed.query}" if parsed.query else "")
        self.sock = socket.create_connection((host, port), timeout=15)
        self.buf = bytearray()
        self.cmd_id = 0
        self.exceptions: list[str] = []
        self.console_errors: list[str] = []
        self.requests: list[str] = []
        self._handshake(host, port, path)

    def _handshake(self, host: str, port: int, path: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii")
        self.sock.sendall(req)
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("WebSocket handshake closed unexpectedly")
            self.buf.extend(chunk)
        idx = self.buf.index(b"\r\n\r\n") + 4
        hdr = bytes(self.buf[:idx]).decode("utf-8", errors="replace")
        del self.buf[:idx]
        if not hdr.startswith("HTTP/1.1 101"):
            raise RuntimeError(f"Unexpected WebSocket response: {hdr}")

    def _read_exact(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("WebSocket EOF while reading frame")
            self.buf.extend(chunk)
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        length = len(payload)
        header = bytearray([0x80 | opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def _recv_message(self) -> str:
        msg_chunks: list[bytes] = []
        while True:
            b1, b2 = self._read_exact(2)
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask_key = self._read_exact(4) if masked else b""
            payload = self._read_exact(length)
            if masked:
                payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
            if opcode == 0x09:  # Ping
                self._send_frame(0x0A, payload)
                continue
            if opcode == 0x08:  # Close
                raise RuntimeError("WebSocket closed by Edge")
            if opcode in (0x01, 0x02, 0x00):
                msg_chunks.append(payload)
                if fin:
                    return b"".join(msg_chunks).decode("utf-8")

    def call(self, method: str, params: dict | None = None) -> dict:
        self.cmd_id += 1
        cid = self.cmd_id
        self._send_frame(0x01, json.dumps({"id": cid, "method": method, "params": params or {}}).encode("utf-8"))
        while True:
            raw = json.loads(self._recv_message())
            if raw.get("id") == cid:
                if "error" in raw:
                    raise RuntimeError(f"CDP error on {method}: {raw['error']}")
                return raw.get("result", {})
            ev_method = raw.get("method")
            ev_params = raw.get("params", {})
            if ev_method == "Runtime.exceptionThrown":
                details = ev_params.get("exceptionDetails", {})
                self.exceptions.append(details.get("text") or json.dumps(details))
            elif ev_method == "Runtime.consoleAPICalled" and ev_params.get("type") == "error":
                args = [str(a.get("value", a.get("description", ""))) for a in ev_params.get("args", [])]
                self.console_errors.append(" ".join(args))
            elif ev_method == "Network.requestWillBeSent":
                self.requests.append(ev_params.get("request", {}).get("url", ""))

    def eval_js(self, expr: str):
        res = self.call("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS eval exception: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def close(self) -> None:
        try:
            self.sock.close()
        except Exception:
            pass


def wait_for(cdp: MinimalCDPClient, js_cond: str, timeout: float = 6.0, desc: str = "condition"):
    deadline = time.time() + timeout
    while time.time() < deadline:
        val = cdp.eval_js(js_cond)
        if val:
            return val
        time.sleep(0.12)
    raise AssertionError(f"Timed out waiting for {desc}")


