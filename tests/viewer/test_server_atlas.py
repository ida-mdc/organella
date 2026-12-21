import functools
import http.client
import http.server
import threading

import pytest

from organella.viewer.server import ATLAS, _Handler


@pytest.fixture()
def served(tmp_path):
    (tmp_path / "report.parquet").write_bytes(b"PAR1")
    (tmp_path / "secret.txt").write_text("not for the page")
    handler = functools.partial(_Handler, page=b"", directory=str(tmp_path), allowed=("report.parquet", "report_meshes"),
                                atlas_start="/atlas/report.html?report=/report.parquet")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


def get(port, path):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    connection.request("GET", path)
    response = connection.getresponse()
    body = response.read()
    connection.close()
    return response, body


def test_the_root_goes_to_the_atlas_page_for_the_report(served):
    response, _ = get(served, "/")
    assert response.status == 302
    assert response.getheader("Location") == "/atlas/report.html?report=/report.parquet"


def test_the_atlas_files_come_from_the_atlas_folder(served):
    response, body = get(served, "/atlas/report.html")
    assert response.status == 200
    assert body == (ATLAS / "report.html").read_bytes()


def test_the_report_is_served_and_other_files_beside_it_are_not(served):
    assert get(served, "/report.parquet")[0].status == 200
    assert get(served, "/secret.txt")[0].status == 404


def test_the_atlas_route_does_not_reach_outside_its_folder(served):
    assert get(served, "/atlas/../pyproject.toml")[0].status == 404
    assert get(served, "/atlas/%2e%2e/pyproject.toml")[0].status == 404
