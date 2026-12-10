"""Pin what the page loads from a CDN: ``python -m organella.viewer.pin [--tags|--modules|--files URL ...]``.

``cdn-pins.json`` maps each URL to its SHA-384 (SRI form). Every URL in it is downloaded again and hashed; the URLs given on the
command line are added first. A hash taken here is only as good as that download, so look at what changed (``git diff``) when a
version is raised, and change a version by editing its URL, never the hash."""
import argparse
import base64
import hashlib
import json
import re
import urllib.parse
import urllib.request

from organella.viewer.build import HERE

KINDS = ("tags", "modules", "files")


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=60) as reply:  # noqa: S310  https only, checked by the caller
        return reply.read()


def sri(data: bytes) -> str:
    return "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode()


IMPORT = re.compile(r"""(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']""")


def imported(url: str, source: bytes) -> set[str]:
    """The modules a module names by address (relative, absolute-path or https); a bare name such as ``three`` goes through the page's
    import map and is pinned on its own."""
    found = set()
    for name in IMPORT.findall(source.decode("utf-8", "replace")):
        if name.startswith(("./", "../", "/", "https://")):
            joined = urllib.parse.urljoin(url, name)
            if urllib.parse.urlsplit(joined).netloc == urllib.parse.urlsplit(url).netloc:    # a string that merely looks like an import
                found.add(joined)
    return found


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    for kind in KINDS:
        ap.add_argument(f"--{kind}", nargs="*", default=[], metavar="URL")
    args = ap.parse_args()
    path = HERE / "cdn-pins.json"
    table = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {kind: {} for kind in KINDS}
    for kind in KINDS:
        for url in getattr(args, kind):
            table[kind].setdefault(url, "")
    # Every module reached from a pinned module is pinned too: an import map covers only the addresses it lists.
    queue, seen = list(table["modules"]), set()
    while queue:
        url = queue.pop()
        if url in seen:
            continue
        seen.add(url)
        if not url.startswith("https://"):
            raise SystemExit(f"not https: {url}")
        data = fetch(url)
        table["modules"][url] = sri(data)
        queue.extend(imported(url, data) - seen)
    for kind in ("tags", "files"):
        for url in table[kind]:
            if not url.startswith("https://"):
                raise SystemExit(f"not https: {url}")
            table[kind][url] = sri(fetch(url))
    for kind in KINDS:
        table[kind] = dict(sorted(table[kind].items()))
    path.write_text(json.dumps(table, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
