"""The import rule of DEVELOPING.md: packages import only inner packages, and nothing imports in a circle."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("import_graph", Path(__file__).resolve().parent.parent / "tools" / "import_graph.py")
import_graph = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_graph)


def test_packages_import_only_downward():
    assert import_graph.upward_imports(import_graph.edges()) == []


def test_no_import_cycles():
    assert import_graph.cycles(import_graph.edges()) == []


def test_check_finds_upward_import_and_cycle():
    graph = {"organella.model.core.a": {"organella.control.run.b"}, "organella.control.run.b": set(), "organella.control.run.c": {"organella.control.run.d"},
             "organella.control.run.d": {"organella.control.run.c"}}
    assert import_graph.upward_imports(graph) == ["organella.model.core.a imports organella.control.run.b: run is not inside core"]
    assert import_graph.cycles(graph) == [["organella.control.run.c", "organella.control.run.d"]]
