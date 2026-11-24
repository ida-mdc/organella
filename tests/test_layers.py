"""The import rule of DEVELOPING.md: packages import only inner packages, and nothing imports in a circle."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("import_graph", Path(__file__).resolve().parent.parent / "tools" / "import_graph.py")
import_graph = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_graph)


def test_no_package_imports_one_that_is_not_inside_it():
    assert import_graph.upward_imports(import_graph.edges()) == []


def test_no_modules_import_each_other_in_a_circle():
    assert import_graph.cycles(import_graph.edges()) == []


def test_the_check_finds_an_upward_import_and_a_cycle():
    graph = {"organella.model.core.a": {"organella.control.run.b"}, "organella.control.run.b": set(), "organella.control.run.c": {"organella.control.run.d"},
             "organella.control.run.d": {"organella.control.run.c"}}
    assert import_graph.upward_imports(graph) == ["organella.model.core.a imports organella.control.run.b: run is not inside core"]
    assert import_graph.cycles(graph) == [["organella.control.run.c", "organella.control.run.d"]]
