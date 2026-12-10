"""The report page: built as one file, its script checked by node, and drawn in a real browser. If the node tools are
missing locally, the tests skip. Under CI that is a failure."""
import json
import re
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
import tifffile

from organella.core.settings import Settings
from organella.plugins.registry import metrics
from organella.plugins.sources import FolderSource
from organella.report.sink import ParquetSink
from organella.run.process import process
from organella.viewer.build import build

TOOLS = Path(__file__).resolve().parents[2] / "viewer" / "checks"
SKIPPED = 77   # the exit code browser-check.mjs uses when there is no Chrome to drive

if not (READY := shutil.which("node") is not None and (TOOLS / "node_modules").exists()) and os.environ.get("CI"):
    raise RuntimeError("the viewer tests need node and `npm ci` in viewer/checks")
needs_tools = pytest.mark.skipif(not READY, reason="needs node and `npm ci` in viewer/checks")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(params=["2d", "3d"])
def served(synthetic_reports, request):
    report, port = synthetic_reports[request.param], free_port()
    server = subprocess.Popen([sys.executable, "-c",
        f"from pathlib import Path; from organella.viewer.server import serve; serve(Path({str(report)!r}), {port}, False)"],
        stdout=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    yield request.param, f"http://127.0.0.1:{port}/?data=/{report.name}"
    server.terminate()


@pytest.fixture
def served_with_a_failed_object(tmp_path, object_folder):
    """A report of one measured object and one that could not be read, served."""
    batch = tmp_path / "batch"
    (batch / "a_broken").mkdir(parents=True)
    tifffile.imwrite(batch / "a_broken" / "x_cell_mask.tif", np.ones((4, 4, 4), np.uint8))
    (batch / "z_good").symlink_to(object_folder)
    report, port = tmp_path / "report.parquet", free_port()
    assert list(process(FolderSource(batch, object_mask="cell"), metrics(), ParquetSink(report), Settings(reach=0.4))) == ["a_broken"]
    server = subprocess.Popen([sys.executable, "-c",
        f"from pathlib import Path; from organella.viewer.server import serve; serve(Path({str(report)!r}), {port}, False)"], stdout=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    yield f"http://127.0.0.1:{port}/?data=/{report.name}"
    server.terminate()


@needs_tools
def test_an_object_that_failed_is_listed_and_not_drawn(served_with_a_failed_object):
    run = subprocess.run(["node", "browser-check.mjs", served_with_a_failed_object, "120"], cwd=TOOLS, capture_output=True, text=True, timeout=180)
    if run.returncode == SKIPPED:
        pytest.skip(run.stderr.strip())
    assert run.returncode == 0, run.stderr[-2000:]
    seen = json.loads(run.stdout)
    assert seen["loadError"] is None and seen["problems"] == [] and seen["drawn"], seen
    assert seen["objects"] == ["z_good"] and [f["object_id"] for f in seen["failed"]] == ["a_broken"], seen
    assert seen["failedShown"] and len(seen["failedRows"]) == 1 and seen["failedRows"][0].startswith("a_broken") and "voxel size" in seen["failedRows"][0], seen
    assert seen["nav"][-1].endswith("Not processed"), seen["nav"]


def test_page_is_one_complete_file():
    page = build()
    assert "/*@" not in page and "base64,@" not in page
    assert page.count("<script>") == 1 and "data:font/woff2;base64," in page


@needs_tools
def test_viewer_names_are_declared_once():
    run = subprocess.run(["node", "dependencies.mjs", "--check"], cwd=TOOLS, capture_output=True, text=True)
    assert run.returncode == 0, run.stdout[-3000:]


@needs_tools
def test_built_page_script_runs_without_dom(tmp_path):
    page = tmp_path / "page.html"
    page.write_text(build())
    run = subprocess.run(["node", "load-check.mjs", str(page)], cwd=TOOLS, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr[-2000:]
    assert {"boot", "renderScene", "adapt"} <= set(run.stdout.split())


@needs_tools
def test_model_statistics_match_scipy(tmp_path):
    page = tmp_path / "page.html"
    page.write_text(build())
    run = subprocess.run(["node", "model-check.mjs", str(page)], cwd=TOOLS, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr[-2000:]


@needs_tools
def test_report_draws_in_a_browser(served):
    dimension, url = served
    run = subprocess.run(["node", "browser-check.mjs", url, "120"], cwd=TOOLS, capture_output=True, text=True, timeout=180)
    if run.returncode == SKIPPED:
        pytest.skip(run.stderr.strip())
    assert run.returncode == 0, run.stderr[-2000:]
    seen = json.loads(run.stdout)
    assert seen["loadError"] is None, seen["loadError"]
    assert seen["problems"] == [] and seen["drawn"] and seen["charts"] > 0, seen
    assert (seen["planar"], seen["pin"]) == (dimension == "2d", dimension.upper()), seen   # a plane says 2D on its buttons


@needs_tools
def test_snapshot_describes_what_the_page_draws(served):
    dimension, url = served
    run = subprocess.run(["node", "snapshot.mjs", url, "--pins", "2", "120"], cwd=TOOLS, capture_output=True, text=True, timeout=240)
    if run.returncode == SKIPPED:
        pytest.skip(run.stderr.strip())
    assert run.returncode == 0, run.stderr[-2000:]
    seen = json.loads(run.stdout)
    assert seen["problems"] == [] and seen["charts"] and seen["sections"], seen.keys()
    assert len(seen["sceneSteps"]) == 2 and all(step["scene"] for step in seen["sceneSteps"]), seen["sceneSteps"]
    assert seen["gallery"] and all(entry["cards"] for entry in seen["gallery"]), seen["gallery"]


SERVE_AND_LOG = """
import functools, http.server, sys
from pathlib import Path
from organella.viewer import server
from organella.viewer.build import build
report, port, log = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
class Logged(server._Handler):
    def log_request(self, code="-", size="-"):
        with open(log, "a") as out:
            out.write(f"{self.command} {self.path} {self.headers.get('Range')} {code}\\n")
handler = functools.partial(Logged, page=build().encode(), directory=str(report.parent), allowed=(report.name, report.stem + "_meshes"))
http.server.ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
"""


@needs_tools
def test_meshes_refine_as_camera_closes_in(multires_report, tmp_path):
    port, log = free_port(), tmp_path / "requests.log"
    server = subprocess.Popen([sys.executable, "-c", SERVE_AND_LOG, str(multires_report), str(port), str(log)], stdout=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        run = subprocess.run(["node", "multires-check.mjs", f"http://127.0.0.1:{port}/?data=/{multires_report.name}", "150"],
                             cwd=TOOLS, capture_output=True, text=True, timeout=360)
    finally:
        server.terminate()
    if run.returncode == SKIPPED:
        pytest.skip(run.stderr.strip())
    assert run.returncode == 0, run.stderr[-2000:]
    seen = json.loads(run.stdout)
    assert seen["problems"] == [] and seen["records"] > 0, seen
    pinned = {url for kind in json.loads((TOOLS.parent / "cdn-pins.json").read_text()).values() for url in kind}
    # Nothing comes from another site without a hash, but the icon font a pinned stylesheet names (a font runs no code).
    loose = {url for url in seen["cdn"] if url not in pinned and not re.search(r"/font/fonts/bootstrap-icons\.woff2\?", url)}
    assert not loose, sorted(loose)
    assert seen["finest"] > 0 and seen["refined"] > 0, seen                  # an instance reached its finest level
    assert seen["shared"] > 0 and seen["records"] < seen["members"] and seen["stray"] == 0, seen    # a structure is one renderer for all its instances
    assert seen["statuses"] == [206] and seen["tileRequests"] > 0, seen     # a range of an archive at a time, a tile at a time
    assert seen["whole"]["read"] > 0, seen                                  # the pop-up's mesh is the finest level whole
    assert seen["pinned"]["explain"] and seen["pinned"]["records"] > 0 and seen["pinned"]["refined"] > 0, seen   # and with a chart pinned
    # DuckDB reads the geometry file by byte range too: a whole-file GET is the page downloading everything before it draws.
    geometry = [line.split() for line in log.read_text().splitlines() if "geometry.parquet" in line and line.startswith("GET")]
    assert geometry and all(line[-2] != "None" and line[-1] == "206" for line in geometry), geometry


@needs_tools
def test_a_picked_instance_lets_go_and_a_pinned_chart_follows_the_structure(served):
    dimension, url = served
    if dimension != "3d":
        pytest.skip("needs geometry")
    run = subprocess.run(["node", "pin-check.mjs", url], cwd=TOOLS, capture_output=True, text=True, timeout=240)
    if run.returncode == SKIPPED:
        pytest.skip(run.stderr.strip())
    assert run.returncode == 0, run.stderr[-2000:]
    seen = json.loads(run.stdout)
    assert seen["problems"] == [] and seen["pinned"]["explain"] and seen["pinned"]["marked"] == 1, seen
    assert seen["picked"]["focus"], seen
    for step in ("afterClick", "afterEscape", "afterOtherChart"):
        assert seen[step]["focus"] is None, (step, seen)
    assert seen["afterOtherChart"]["explain"]["metric"] != seen["first"]["metric"], seen
    if "afterStructure" in seen:
        assert seen["afterStructure"]["explain"]["entity"] != seen["first"]["entity"], seen
        assert seen["afterStructure"]["explain"]["metric"] == seen["first"]["metric"] and seen["afterStructure"]["marked"] == 1, seen
    else:
        pytest.fail(f"no second structure to switch to: {seen['structures']}")
