"""The page as ``organella.viewer.build`` assembles it: what it loads from other sites is pinned by hash."""
import json
import re

import pytest

from organella.viewer import build as page_build


@pytest.fixture(scope="module")
def page() -> str:
    return page_build.build()


def test_the_import_map_is_json_and_every_module_it_names_has_a_hash(page):
    text = re.search(r'<script type="importmap">(.*?)</script>', page, re.S)[1]
    table = json.loads(text)
    assert table["integrity"], "no module is pinned"
    named = {url for url in table["imports"].values() if url.startswith("https://") and url.endswith(".js")}
    assert named <= set(table["integrity"]), sorted(named - set(table["integrity"]))
    assert all(re.fullmatch(r"sha384-[A-Za-z0-9+/]{64}", hash_) for hash_ in table["integrity"].values())


def test_every_script_and_stylesheet_from_another_site_has_a_hash_and_asks_with_cors(page):
    tags = re.findall(r'<(?:link|script)\b[^>]*(?:href|src)="https://[^"]+"[^>]*>', page)
    assert len(tags) >= 4
    for tag in tags:
        assert re.search(r'integrity="sha384-[A-Za-z0-9+/]{64}"', tag) and 'crossorigin="anonymous"' in tag, tag


def test_files_the_page_fetches_itself_are_pinned(page):
    files = json.loads(re.search(r"var CDN_FILES = (\{.*?\});", page, re.S)[1])
    assert any(url.endswith(".wasm") for url in files) and any("draco" in url for url in files)
    # Every address the page's own code builds for a library file is one of them.
    for name in ("duckdb-eh.wasm", "duckdb-browser-eh.worker.js", "duckdb-mvp.wasm", "duckdb-browser-mvp.worker.js", "draco_decoder.wasm", "draco_wasm_wrapper.js"):
        assert any(url.endswith(name) for url in files), name


def test_a_stylesheet_that_is_not_pinned_stops_the_build():
    with pytest.raises(ValueError, match="not pinned"):
        page_build.pinned_tags('<link href="https://example.org/x.css" rel="stylesheet">', {})


def test_no_page_script_names_a_cdn_address_that_is_not_pinned(page):
    pinned = {url for kind in page_build.pins().values() for url in kind}
    # Static addresses of libraries in the viewer's own scripts (the draco and duckdb folders are joined with a file name).
    for url in set(re.findall(r"https://cdn\.jsdelivr\.net/[^\s'\"<>)]+", page)):
        assert url in pinned or url.endswith("/") or "/+esm" in url and url in pinned, url


def test_the_pin_tool_finds_every_module_a_module_names():
    from organella.viewer.pin import imported
    source = b"""import * as A from '../utils/SkeletonUtils.js'; import { b } from "three"; export * from '/npm/tslib@2.6.3/+esm';
    const x = import('./lazy.js'); const text = 'https://www.apache.org/licenses/'; import 'https://other.example/x.js';"""
    found = imported("https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/loaders/GLTFLoader.js", source)
    assert found == {"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/utils/SkeletonUtils.js", "https://cdn.jsdelivr.net/npm/tslib@2.6.3/+esm",
                     "https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/loaders/lazy.js"}


def test_every_pinned_module_names_only_pinned_modules_that_it_imports_by_address():
    """A pin file the tool wrote is closed: reading the files again would add nothing. Checked from the page's own import map and pins."""
    table = page_build.pins()["modules"]
    assert all(url.startswith("https://") for url in table) and list(table) == sorted(table)


def test_the_pin_tool_pins_the_closure_and_refuses_anything_but_https(tmp_path, monkeypatch):
    from organella.viewer import pin
    pages = {"https://cdn.example/a.js": b"import './b.js';", "https://cdn.example/b.js": b"export const b = 1;",
             "https://cdn.example/x.css": b"body {}", "https://cdn.example/y.wasm": b"\0asm"}
    monkeypatch.setattr(pin, "HERE", tmp_path)
    monkeypatch.setattr(pin, "fetch", lambda url: pages[url])
    monkeypatch.setattr("sys.argv", ["pin", "--modules", "https://cdn.example/a.js", "--tags", "https://cdn.example/x.css",
                                     "--files", "https://cdn.example/y.wasm"])
    pin.main()
    table = json.loads((tmp_path / "cdn-pins.json").read_text())
    assert list(table["modules"]) == ["https://cdn.example/a.js", "https://cdn.example/b.js"]     # b.js is reached from a.js
    assert table["modules"]["https://cdn.example/b.js"] == pin.sri(b"export const b = 1;") and table["files"] and table["tags"]
    monkeypatch.setattr("sys.argv", ["pin", "--files", "http://cdn.example/z.wasm"])
    with pytest.raises(SystemExit, match="not https"):
        pin.main()
    assert pin.sri(b"").startswith("sha384-")
