from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import mimetypes
import os
from pathlib import Path
import socket
import tempfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Thread
from urllib.parse import unquote, urlsplit
import webbrowser


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
DEFAULT_PORT = 8769
MAX_BYTES = 12 * 1024 * 1024
PUBLIC_FILES = {"index.html", "app.js", "styles.css", "seed.js"}
VENDOR_SUFFIXES = {".js", ".css", ".woff2", ".woff", ".ttf", ".svg", ".txt"}


def invalid_constant(name):
    raise ValueError(f"不支持的 JSON 值 {name}")


def read_json(raw):
    return json.loads(raw, parse_constant=invalid_constant)


def valid_document(data):
    if not isinstance(data, dict) or not isinstance(data.get("chapters"), list):
        return False
    for chapter in data["chapters"]:
        if not valid_titled_item(chapter) or not isinstance(chapter.get("sections"), list):
            return False
        for section in chapter["sections"]:
            if not valid_titled_item(section) or not isinstance(section.get("blocks"), list):
                return False
            for block in section["blocks"]:
                if not isinstance(block, dict) or not isinstance(block.get("id"), str):
                    return False
                if not isinstance(block.get("type"), str):
                    return False
    return True


def valid_titled_item(item):
    return isinstance(item, dict) and isinstance(item.get("id"), str) and isinstance(
        item.get("title"), str
    )


class Store:
    def __init__(self, directory):
        self.directory = directory
        self.path = directory / "workspace.json"
        self.seed = directory / "seed.json"
        self.lock = Lock()

    def _load(self):
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            raw = self.seed.read_bytes()
        data = read_json(raw)
        if not valid_document(data):
            raise ValueError("资料文件格式无效")
        return {"data": data, "revision": hashlib.sha256(raw).hexdigest()}

    def load(self):
        with self.lock:
            return self._load()

    def save(self, data, expected_revision):
        raw = (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
        if len(raw) > MAX_BYTES:
            raise OverflowError
        with self.lock:
            current = self._load()
            if current["revision"] != expected_revision:
                return None, current
            temporary_path = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="wb", prefix=".workspace-", suffix=".tmp", dir=self.directory, delete=False
                ) as temporary:
                    temporary_path = Path(temporary.name)
                    temporary.write(raw)
                    temporary.flush()
                    os.fsync(temporary.fileno())
                os.replace(temporary_path, self.path)
            finally:
                if temporary_path is not None:
                    temporary_path.unlink(missing_ok=True)
            return {"data": data, "revision": hashlib.sha256(raw).hexdigest()}, None


class WorkbenchServer(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self, port, directory):
        self.store = Store(directory)
        identity = os.path.normcase(str(directory.resolve()))
        self.project = hashlib.sha256(identity.encode("utf-8")).hexdigest()
        super().__init__((HOST, port), Handler)

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        return super().server_bind()

    @property
    def authority(self):
        return f"{HOST}:{self.server_port}"

    @property
    def url(self):
        return "http://" + self.authority


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_body(self, status, body, content_type, *, head=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "font-src 'self' data:; img-src 'self' data: blob: http: https:; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        )
        self.end_headers()
        if not head:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def send_json(self, status, obj, *, head=False):
        body = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_body(status, body, "application/json; charset=utf-8", head=head)

    def error(self, status, message, *, head=False):
        self.send_json(status, {"error": message}, head=head)

    def allowed_host(self):
        return self.headers.get_all("Host") == [self.server.authority]

    def request_path(self):
        try:
            return unquote(urlsplit(self.path).path, errors="strict")
        except (ValueError, UnicodeError):
            return ""

    def do_GET(self):
        self.get(head=False)

    def do_HEAD(self):
        self.get(head=True)

    def get(self, *, head):
        if not self.allowed_host():
            return self.error(HTTPStatus.FORBIDDEN, "请使用本机工作台地址。", head=head)
        path = self.request_path()
        if path == "/api/health":
            return self.send_json(
                HTTPStatus.OK,
                {"service": "thesis-workbench", "project": self.server.project},
                head=head,
            )
        if path == "/api/workspace":
            try:
                result = self.server.store.load()
            except (OSError, ValueError, RecursionError):
                return self.error(HTTPStatus.INTERNAL_SERVER_ERROR, "无法读取论文资料文件。", head=head)
            return self.send_json(HTTPStatus.OK, result, head=head)
        path = "/index.html" if path == "/" else path
        raw_name = path.removeprefix("/")
        if raw_name in PUBLIC_FILES:
            candidate = ROOT / raw_name
        elif path.startswith("/vendor/"):
            vendor = ROOT / "vendor"
            try:
                candidate = (ROOT / raw_name).resolve()
            except (OSError, ValueError):
                return self.error(HTTPStatus.NOT_FOUND, "资源不存在。", head=head)
            if vendor not in candidate.parents or candidate.suffix.lower() not in VENDOR_SUFFIXES:
                return self.error(HTTPStatus.NOT_FOUND, "资源不存在。", head=head)
        else:
            return self.error(HTTPStatus.NOT_FOUND, "资源不存在。", head=head)
        try:
            body = candidate.read_bytes()
        except (OSError, ValueError):
            return self.error(HTTPStatus.NOT_FOUND, "资源不存在。", head=head)
        mime = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        if candidate.suffix in {".js", ".css", ".html"}:
            mime = {".js": "text/javascript", ".css": "text/css", ".html": "text/html"}[
                candidate.suffix
            ] + "; charset=utf-8"
        return self.send_body(HTTPStatus.OK, body, mime, head=head)

    def do_PUT(self):
        if not self.allowed_host() or self.headers.get_all("Origin") != [self.server.url]:
            return self.error(HTTPStatus.FORBIDDEN, "保存请求必须来自本机工作台页面。")
        if self.request_path() != "/api/workspace":
            return self.error(HTTPStatus.NOT_FOUND, "接口不存在。")
        if self.headers.get_content_type() != "application/json":
            return self.error(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "保存格式须为 JSON。")
        lengths = self.headers.get_all("Content-Length") or []
        if len(lengths) != 1 or self.headers.get("Transfer-Encoding"):
            return self.error(HTTPStatus.LENGTH_REQUIRED, "缺少有效的数据长度。")
        try:
            size = int(lengths[0])
            if size < 1:
                raise ValueError
        except ValueError:
            return self.error(HTTPStatus.BAD_REQUEST, "数据长度无效。")
        if size > MAX_BYTES:
            return self.error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "资料超过 12 MB。")
        try:
            self.connection.settimeout(15)
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError
            request = read_json(raw)
            if not isinstance(request, dict):
                raise ValueError
            data, revision = request.get("data"), request.get("revision")
            if not valid_document(data) or not isinstance(revision, str):
                raise ValueError
        except (OSError, ValueError, RecursionError):
            return self.error(HTTPStatus.BAD_REQUEST, "资料格式或保存版本无效。")
        try:
            saved, conflict = self.server.store.save(data, revision)
        except OverflowError:
            return self.error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "资料超过 12 MB。")
        except (OSError, ValueError, RecursionError):
            return self.error(HTTPStatus.INTERNAL_SERVER_ERROR, "无法写入论文资料文件。")
        if conflict is not None:
            return self.send_json(
                HTTPStatus.CONFLICT,
                {"error": "已有其他页面保存了较新的内容。", **conflict},
            )
        return self.send_json(HTTPStatus.OK, saved)


def is_same_workbench(port, directory):
    identity = os.path.normcase(str(directory.resolve()))
    project = hashlib.sha256(identity.encode("utf-8")).hexdigest()
    conn = http.client.HTTPConnection(HOST, port, timeout=0.35)
    try:
        conn.request("GET", "/api/health")
        response = conn.getresponse()
        return response.status == HTTPStatus.OK and read_json(response.read(4096)) == {
            "service": "thesis-workbench",
            "project": project,
        }
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        return False
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description="论文工作台本地存储")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--data-dir", type=Path, default=ROOT)
    parser.add_argument("--no-open", action="store_true")
    options = parser.parse_args()
    if not 1 <= options.port <= 65535:
        parser.error("端口须在 1 至 65535 之间。")
    directory = options.data_dir.resolve()
    if not directory.is_dir():
        parser.error("资料目录不存在。")

    for port in range(options.port, min(options.port + 10, 65536)):
        try:
            server = WorkbenchServer(port, directory)
        except OSError:
            if is_same_workbench(port, directory):
                url = f"http://{HOST}:{port}/"
                print(f"论文工作台已运行。{url}", flush=True)
                if not options.no_open:
                    webbrowser.open(url)
                return 0
            continue

        with server:
            url = server.url + "/"
            print(f"论文工作台已启动。{url}", flush=True)
            print("编辑内容保存到同目录 workspace.json。关闭此窗口可停止服务。", flush=True)
            if not options.no_open:
                Thread(target=webbrowser.open, args=(url,), daemon=True).start()
            try:
                server.serve_forever(poll_interval=0.25)
            except KeyboardInterrupt:
                pass
        return 0

    print("无法启动论文工作台。连续十个本机端口不可用。", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
