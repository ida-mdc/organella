"""Assemble the public site: the report pages of this checkout, and a frozen copy of every released version.

    python tools/build_site.py OUT [--ref NAME=GITREF ...]

OUT/                      the classic report page of this checkout (index.html and organella_report.html), so ?data= links keep working
OUT/atlas/                the atlas of this checkout: report.html, also served as the folder's index.html
OUT/v<version>/           the classic page as released in that version (every git tag v*), and its atlas under atlas/ where it had one
OUT/versions.html         a list of every version with links, newest first; versions.json for scripts

A version is built from its own sources, read out of git, never from this checkout: a page that once read a report keeps reading it the
same way. --ref adds a version that is not tagged (e.g. --ref 0.3.1=main), named as given.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# The files of the atlas that are served; its tools and notes stay behind.
ATLAS_FILES = ["report.html", "report.js", "kit", "figures"]


def classic_page(src: Path) -> str | None:
    """The classic page of a source tree: the single file of the early versions, else built from the viewer folder."""
    single = src / "src" / "organella" / "report" / "organella_report.html"
    if single.is_file():
        return single.read_text(encoding="utf-8")
    if (src / "src" / "organella" / "viewer" / "build.py").is_file():
        code = "import sys; from organella.viewer.build import build; sys.stdout.write(build())"
        return subprocess.run([sys.executable, "-c", code], cwd=src, env={"PYTHONPATH": str(src / "src")},
                              check=True, capture_output=True, text=True, encoding="utf-8").stdout
    return None


def copy_atlas(src: Path, out: Path) -> bool:
    atlas = src / "atlas"
    if not (atlas / "report.html").is_file():
        return False
    out.mkdir(parents=True, exist_ok=True)
    for name in ATLAS_FILES:
        p = atlas / name
        if p.is_dir():
            shutil.copytree(p, out / name, dirs_exist_ok=True)
        elif p.is_file():
            shutil.copy2(p, out / name)
    # The folder itself opens the report page.
    if (out / "report.html").is_file():
        shutil.copy2(out / "report.html", out / "index.html")
    return True


def build_tree(src: Path, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    page = classic_page(src)
    if page is not None:
        (out / "index.html").write_text(page, encoding="utf-8")
        (out / "organella_report.html").write_text(page, encoding="utf-8")
    return {"classic": page is not None, "atlas": copy_atlas(src, out / "atlas")}


def exported(ref: str, into: Path) -> Path:
    """The tree of a git ref, unpacked into a folder of its own."""
    into.mkdir(parents=True)
    archive = subprocess.run(["git", "archive", "--format=tar", ref], cwd=ROOT, check=True, capture_output=True).stdout
    subprocess.run(["tar", "-x", "-C", str(into)], input=archive, check=True)
    return into


def version_key(v: str) -> tuple:
    return tuple(int(x) if x.isdigit() else x for x in re.split(r"[.\-]", v))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("out", type=Path)
    ap.add_argument("--ref", action="append", default=[], help="NAME=GITREF: a version that has no tag yet")
    args = ap.parse_args()
    out: Path = args.out
    versions = {}
    current = build_tree(ROOT, out)
    tags = subprocess.run(["git", "tag", "--list", "v*"], cwd=ROOT, check=True, capture_output=True, text=True).stdout.split()
    refs = {t[1:]: t for t in tags} | dict(r.split("=", 1) for r in args.ref)
    with tempfile.TemporaryDirectory() as tmp:
        for name, ref in refs.items():
            src = exported(ref, Path(tmp) / name)
            got = build_tree(src, out / f"v{name}")
            if got["classic"] or got["atlas"]:
                versions[name] = got
    order = sorted(versions, key=version_key, reverse=True)
    (out / "versions.json").write_text(json.dumps({"current": current, "versions": {v: versions[v] for v in order}}, indent=1), encoding="utf-8")
    rows = "".join(f'<li><b>{v}</b>: <a href="v{v}/">report page</a>' + (f' · <a href="v{v}/atlas/">atlas</a>' if versions[v]["atlas"] else "") + "</li>"
                   for v in order)
    (out / "versions.html").write_text(f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Organella: every version</title>
<style>body{{font:15px/1.6 Helvetica,Arial,sans-serif;max-width:640px;margin:48px auto;padding:0 24px;color:#1d232b}}a{{color:inherit}}</style></head>
<body><h1>Organella viewers, every version</h1>
<p>A report opens in the page of the version that wrote it, or any later one. The latest: <a href="./">report page</a>{' · <a href="atlas/">atlas</a>' if current["atlas"] else ''}.
Each version below is kept as it was released, so a link to it keeps working. Add <code>?data=&lt;report URL&gt;</code> to a report page, or
<code>report.html?report=&lt;report URL&gt;</code> to an atlas.</p><ul>{rows}</ul></body></html>""", encoding="utf-8")
    print(f"{out}: current {current}; versions {', '.join(order) or 'none'}")


if __name__ == "__main__":
    main()
