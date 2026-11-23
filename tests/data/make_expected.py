"""Write the stored reports of tests/test_real_data.py from an older version of the code.

    uv run python tests/data/make_expected.py c2fc720          # a commit of this repository (a temporary worktree)
    uv run python tests/data/make_expected.py PATH             # a checkout of this repository you made yourself
    uv run python tests/data/make_expected.py installed        # whatever `organella` is installed in this environment
    uv run python tests/data/make_expected.py 0.4.1            # a released version from PyPI, run with uvx

Outputs tests/data/expected_{3d,2d}.parquet (the report) and expected_{3d,2d}_geometry.parquet (every geometry row without its
vertex arrays, only their byte lengths), both without the columns tests/real_compare.py ignores,
and cli_options.json (the option names of `process --help` and `cells --help`)."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(REPO / "tests"))
import real_compare  # noqa: E402


def command(version: str, scratch: Path) -> list[str]:
    if version == "installed":
        return ["organella"]
    if Path(version).is_dir():
        return ["uv", "run", "--project", version, "organella"]
    if (REPO / ".git").exists() and subprocess.run(["git", "-C", str(REPO), "cat-file", "-e", version + "^{commit}"]).returncode == 0:
        tree = scratch / "worktree"
        subprocess.run(["git", "-C", str(REPO), "worktree", "add", "--detach", str(tree), version], check=True)
        return ["uv", "run", "--project", str(tree), "organella"]
    return ["uvx", "--from", f"organella=={version}", "organella"]


def main(version: str) -> None:
    with tempfile.TemporaryDirectory() as scratch:
        scratch = Path(scratch)
        try:
            run = command(version, scratch)
            help_of = lambda sub: subprocess.run([*run, sub, "--help"], check=True, capture_output=True, text=True).stdout
            (HERE / "cli_options.json").write_text(json.dumps({c: real_compare.option_names(help_of(c)) for c in ("process", "cells")}, indent=1) + "\n")
            for name in real_compare.RUNS:
                report = scratch / f"{name}.parquet"
                subprocess.run([*run, *real_compare.arguments(name, report, threads=2)], check=True)
                rows, geometry = real_compare.canonical(report, name)
                rows.write_parquet(HERE / f"expected_{name}.parquet", compression="zstd")
                geometry.write_parquet(HERE / f"expected_{name}_geometry.parquet", compression="zstd")
        finally:
            if (scratch / "worktree").exists():
                subprocess.run(["git", "-C", str(REPO), "worktree", "remove", "--force", str(scratch / "worktree")])


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "installed")
