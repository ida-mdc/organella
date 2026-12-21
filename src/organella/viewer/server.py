"""Serve one report and the viewer page on localhost."""
from __future__ import annotations

import functools
import http.server
import os
import re
import urllib.parse
import webbrowser
from pathlib import Path

from organella.viewer.build import build

PACKAGE = Path(__file__).parent
# Installed, the atlas page sits beside this file; in a checkout it is the atlas folder at the repository root.
ATLAS = PACKAGE / "atlas" if (PACKAGE / "atlas").is_dir() else PACKAGE.parents[2] / "atlas"


LOCAL_HOSTS = ("127.0.0.1", "localhost", "[::1]")


class _Handler(http.server.SimpleHTTPRequestHandler):
    """Serves the page, and from ``directory`` only what is named in ``allowed`` (file names and folder names at its top level).

    A request whose Host is not this machine is refused, so a web page cannot reach the server by pointing a name of its own at 127.0.0.1;
    a path that leaves the allowed names, by ``..`` or a symlink, is not found."""

    def __init__(self, *args, page: bytes, allowed: tuple[str, ...], atlas_start: str | None = None, **kwargs):
        self._page, self._allowed, self._atlas_start = page, frozenset(allowed), atlas_start
        super().__init__(*args, **kwargs)

    def _in_atlas(self) -> bool:
        return self._atlas_start is not None and self.path.split("?")[0].startswith("/atlas/")

    def translate_path(self, path: str) -> str:
        if self._atlas_start is not None and path.split("?")[0].startswith("/atlas/"):
            return str(ATLAS / urllib.parse.unquote(path.split("?")[0][len("/atlas/"):]))
        return super().translate_path(path)

    def _refused(self) -> bool:
        """Answers 403 or 404 and returns True when this request may not be served."""
        if (self.headers.get("Host") or "").rsplit(":", 1)[0] not in LOCAL_HOSTS:
            self.send_error(403, "Only requests for this machine are answered")
            return True
        if self.path.split("?")[0] == "/":
            return False
        if self._in_atlas():
            inside = Path(os.path.realpath(self.translate_path(self.path)))
            if not inside.is_relative_to(os.path.realpath(ATLAS)) or not inside.is_file():
                self.send_error(404, "Not found")
                return True
            return False
        root = os.path.realpath(self.directory)
        inside = Path(os.path.realpath(self.translate_path(self.path)))
        if not inside.is_relative_to(root) or inside == Path(root) or inside.relative_to(root).parts[0] not in self._allowed:
            self.send_error(404, "Not found")
            return True
        return False

    def do_GET(self) -> None:
        if self._refused():
            return
        if self.path.split("?")[0] == "/" and self._atlas_start is not None:
            self.send_response(302)
            self.send_header("Location", self._atlas_start)
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path.split("?")[0] == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(self._page)))
            self.end_headers()
            self.wfile.write(self._page)
        elif self.headers.get("Range") and self._send_range():
            return
        else:
            super().do_GET()

    def do_HEAD(self) -> None:
        if self._refused():
            return
        # S3 and GitHub Pages answer a HEAD that carries a Range with 206 and the length of that range; DuckDB's reader
        # asks for `bytes=0-` and takes 206 to mean "this host does range reads".
        if not (self.headers.get("Range") and self._send_range(body=False)):
            super().do_HEAD()

    def end_headers(self) -> None:
        self.send_header("Accept-Ranges", "bytes")     # what lets the viewer read one fragment of a mesh file, not all of it
        super().end_headers()

    def _send_range(self, body: bool = True) -> bool:
        """Answer a single ``bytes=a-b`` / ``bytes=a-`` / ``bytes=-n`` request for a file with 206 or 416; False if this is not one."""
        path = self.translate_path(self.path)
        found = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers["Range"].strip())
        if not found or not os.path.isfile(path) or found.group(1) == found.group(2) == "":
            return False            # several ranges, another unit or a directory: the whole file is a correct answer
        size = os.path.getsize(path)
        first, last = found.groups()
        start, stop = (max(0, size - int(last)), size - 1) if first == "" else (int(first), min(int(last or size - 1), size - 1))
        if start >= size or start > stop:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return True
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{stop}/{size}")
        self.send_header("Content-Length", str(stop - start + 1))
        self.end_headers()
        if not body:
            return True
        with open(path, "rb") as handle:
            handle.seek(start)
            remaining = stop - start + 1
            while remaining > 0:
                chunk = handle.read(min(1 << 20, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)
        return True

    def log_message(self, *args) -> None:
        pass


def serve(report: Path, port: int, open_browser: bool, atlas: bool = False) -> None:
    """Serve ``report`` and its geometry with the report page, or with the atlas page when ``atlas``."""
    start = "/atlas/report.html?report=" + urllib.parse.quote("/" + report.name) if atlas else None
    handler = functools.partial(_Handler, page=b"" if atlas else build().encode(), directory=str(report.parent),
                                allowed=(report.name, report.stem + "_meshes"), atlas_start=start)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        url = f"http://127.0.0.1:{port}{start}" if atlas else f"http://127.0.0.1:{port}/?data=/{report.name}"
        print(f"serving {url}  (Ctrl-C to stop)")
        if open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
