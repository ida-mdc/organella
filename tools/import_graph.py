"""The import graph of src/organella as an ast scan: which package imports which, upward imports, and cycles.

    python tools/import_graph.py          prints the problems and exits 1 if there are any
    python tools/import_graph.py --graph  prints every package-to-package edge as well

Only imports that run when the module loads count: imports under ``if TYPE_CHECKING`` and inside functions are skipped (the package has
one such import, ``distributed``, an optional extra).
"""
from __future__ import annotations

import ast
import sys
from collections import defaultdict
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "src"

# Packages from the innermost out. A package may import itself and any package listed before its own group, never a
# package of its own group or a later one. This is the rule DEVELOPING.md states.
LAYERS = [
    ["core"],
    ["measure", "sources", "report"],
    ["cells", "geometry"],
    ["run"],
    ["viewer"],
    ["cli"],
]
RANK = {package: rank for rank, group in enumerate(LAYERS) for package in group}


def modules(source: Path = SOURCE) -> dict[str, Path]:
    """Every module under ``source/organella`` by dotted name; a package is its ``__init__``."""
    found = {}
    for path in sorted((source / "organella").rglob("*.py")):
        parts = list(path.relative_to(source).with_suffix("").parts)
        if parts[-1] == "__init__":
            parts.pop()
        found[".".join(parts)] = path
    return found


def _top_level_imports(tree: ast.Module) -> list[ast.stmt]:
    """The import statements that run on load: not in a function, not under ``if TYPE_CHECKING``."""
    found: list[ast.stmt] = []

    def walk(body: list[ast.stmt]) -> None:
        for node in body:
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                found.append(node)
            elif isinstance(node, ast.If):
                if not (isinstance(node.test, ast.Name) and node.test.id == "TYPE_CHECKING"):
                    walk(node.body)
                walk(node.orelse)
            elif isinstance(node, (ast.Try, ast.With)):
                walk(node.body)
                for handler in getattr(node, "handlers", []):
                    walk(handler.body)

    walk(tree.body)
    return found


def edges(source: Path = SOURCE) -> dict[str, set[str]]:
    """For each module, the organella modules it imports when it loads."""
    known = modules(source)
    graph: dict[str, set[str]] = {name: set() for name in known}
    for name, path in known.items():
        for node in _top_level_imports(ast.parse(path.read_text())):
            targets = [alias.name for alias in node.names] if isinstance(node, ast.Import) else []
            if isinstance(node, ast.ImportFrom) and node.module:
                targets = [node.module] + [f"{node.module}.{alias.name}" for alias in node.names]
            for target in targets:
                if target in known and target != name:
                    graph[name].add(target)
    return graph


# Folders that group packages by role (model, control) and are not packages themselves.
ROLE_FOLDERS = {"model", "control"}


def package_of(module: str) -> str:
    """``organella.model.core.settings`` is in the package ``core``; ``organella.cli.group`` in ``cli``."""
    parts = module.split(".")[1:]
    if parts and parts[0] in ROLE_FOLDERS:
        parts = parts[1:]
    return parts[0] if parts else ""


def upward_imports(graph: dict[str, set[str]]) -> list[str]:
    """Imports of a package that is not an inner one: a later layer, or a sibling in the same layer."""
    wrong = []
    for module, targets in sorted(graph.items()):
        here = package_of(module)
        for target in sorted(targets):
            there = package_of(target)
            if here == there or not here or not there:
                continue
            if here not in RANK or there not in RANK:
                wrong.append(f"{module} imports {target}: a package that is in no layer")
            elif RANK[there] >= RANK[here]:
                wrong.append(f"{module} imports {target}: {there} is not inside {here}")
    return wrong


def cycles(graph: dict[str, set[str]]) -> list[list[str]]:
    """Every strongly connected set of modules with more than one member (Tarjan)."""
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    found: list[list[str]] = []
    sys.setrecursionlimit(10_000)

    def visit(node: str) -> None:
        index[node] = low[node] = len(index)
        stack.append(node)
        on_stack.add(node)
        for target in graph[node]:
            if target not in index:
                visit(target)
                low[node] = min(low[node], low[target])
            elif target in on_stack:
                low[node] = min(low[node], index[target])
        if low[node] == index[node]:
            members = []
            while True:
                member = stack.pop()
                on_stack.discard(member)
                members.append(member)
                if member == node:
                    break
            if len(members) > 1:
                found.append(sorted(members))

    for node in graph:
        if node not in index:
            visit(node)
    return found


def package_edges(graph: dict[str, set[str]]) -> dict[str, set[str]]:
    packages: dict[str, set[str]] = defaultdict(set)
    for module, targets in graph.items():
        for target in targets:
            if package_of(module) != package_of(target):
                packages[package_of(module)].add(package_of(target))
    return packages


def main() -> int:
    graph = edges()
    wrong, loops = upward_imports(graph), cycles(graph)
    if "--graph" in sys.argv:
        for package, targets in sorted(package_edges(graph).items()):
            print(f"{package or 'organella'} -> {', '.join(sorted(targets))}")
    for line in wrong:
        print("upward import:", line)
    for members in loops:
        print("import cycle:", ", ".join(members))
    if not wrong and not loops:
        print("no upward imports, no import cycles")
    return 1 if wrong or loops else 0


if __name__ == "__main__":
    sys.exit(main())
