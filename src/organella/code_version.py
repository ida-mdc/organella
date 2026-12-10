"""A digest of the code that produces a result: kept rows and geometry are reused only when it is the same code that made them."""
from __future__ import annotations

import hashlib
from functools import cache
from pathlib import Path

# Code that does not change a measured or drawn value.
_NOT_MEASURING = ("cli", "viewer")


@cache
def code_digest() -> str:
    """A short digest of every source file of the package that measures or draws, so a fix to a metric or a surface is never read as the same result."""
    root = Path(__file__).parent
    files = sorted(p for p in root.rglob("*.py") if p.relative_to(root).parts[0] not in _NOT_MEASURING)
    digest = hashlib.sha256()
    for path in files:
        digest.update(path.relative_to(root).as_posix().encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()[:16]
