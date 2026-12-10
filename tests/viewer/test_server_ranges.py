import functools
import http.client
import http.server
import threading

import pytest

from organella.viewer.server import _Handler


@pytest.fixture()
def served(tmp_path):
    (tmp_path / "meshes.bin").write_bytes(bytes(range(256)) * 4)       # 1024 bytes, each position telling its own value
    handler = functools.partial(_Handler, page=b"<html></html>", directory=str(tmp_path), allowed=("meshes.bin", "report_meshes"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


def get(port, path, range_header=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    connection.request("GET", path, headers={"Range": range_header} if range_header else {})
    response = connection.getresponse()
    body = response.read()
    connection.close()
    return response, body


def test_byte_range_returns_206(served):
    response, body = get(served, "/meshes.bin", "bytes=10-19")
    assert response.status == 206 and response.getheader("Content-Range") == "bytes 10-19/1024"
    assert body == bytes(range(10, 20)) and response.getheader("Content-Length") == "10"


def test_open_suffix_and_past_end_ranges(served):
    response, body = get(served, "/meshes.bin", "bytes=1020-")
    assert response.status == 206 and body == bytes([252, 253, 254, 255])
    response, body = get(served, "/meshes.bin", "bytes=-3")
    assert response.status == 206 and body == bytes([253, 254, 255]) and response.getheader("Content-Range") == "bytes 1021-1023/1024"
    response, body = get(served, "/meshes.bin", "bytes=1000-5000")
    assert response.status == 206 and len(body) == 24
    response, _ = get(served, "/meshes.bin", "bytes=2000-2100")
    assert response.status == 416 and response.getheader("Content-Range") == "bytes */1024"


def test_no_range_returns_whole_file(served):
    response, body = get(served, "/meshes.bin")
    assert response.status == 200 and len(body) == 1024 and response.getheader("Accept-Ranges") == "bytes"
    response, body = get(served, "/")
    assert response.status == 200 and body == b"<html></html>"
    response, _ = get(served, "/missing.bin", "bytes=0-3")
    assert response.status == 404


def test_head_with_range_says_206_like_s3(served):
    connection = http.client.HTTPConnection("127.0.0.1", served, timeout=5)
    connection.request("HEAD", "/meshes.bin", headers={"Range": "bytes=0-"})
    response = connection.getresponse()
    assert response.status == 206 and response.getheader("Content-Length") == "1024" and response.read() == b""
    connection.request("HEAD", "/meshes.bin")
    plain = connection.getresponse()
    assert plain.status == 200 and plain.getheader("Accept-Ranges") == "bytes"
    connection.close()


def test_only_the_named_files_are_served(served, tmp_path):
    (tmp_path / "secret.txt").write_text("not for the page")
    (tmp_path / "report_meshes").mkdir()
    (tmp_path / "report_meshes" / "geometry.parquet").write_bytes(b"ok")
    assert get(served, "/secret.txt")[0].status == 404
    assert get(served, "/report_meshes/geometry.parquet")[1] == b"ok"
    assert get(served, "/../" + tmp_path.name + "/secret.txt")[0].status == 404


def test_a_symlink_out_of_the_folder_is_not_followed(served, tmp_path):
    outside = tmp_path.parent / (tmp_path.name + "-outside.txt")
    outside.write_text("elsewhere")
    (tmp_path / "report_meshes").mkdir(exist_ok=True)
    (tmp_path / "report_meshes" / "link.txt").symlink_to(outside)
    assert get(served, "/report_meshes/link.txt")[0].status == 404


def test_a_request_for_another_host_is_refused(served):
    connection = http.client.HTTPConnection("127.0.0.1", served, timeout=5)
    connection.request("GET", "/", headers={"Host": "attacker.example:8052"})
    assert connection.getresponse().status == 403
    connection.close()


def test_serve_prints_the_address_opens_the_browser_and_stops_on_ctrl_c(tmp_path, monkeypatch, capsys):
    import http.server
    from organella.viewer import server
    opened = []
    monkeypatch.setattr(server.webbrowser, "open", opened.append)
    monkeypatch.setattr(http.server.ThreadingHTTPServer, "serve_forever", lambda self: (_ for _ in ()).throw(KeyboardInterrupt()))
    server.serve(tmp_path / "report.parquet", 0, True)
    assert opened and opened[0].endswith("/?data=/report.parquet") and "serving http://127.0.0.1:0/" in capsys.readouterr().out
