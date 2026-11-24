"""A tileset as one ``.3tz`` file: the OGC 3D Tiles archive (Cesium's "3TZ", a community extension of 3D Tiles).

A 3tz is an uncompressed ZIP. Its root holds ``tileset.json`` and the tiles it names.
Its last entry, ``@3dtilesIndex1@``, is an index of the archive. The index has one record per file: the MD5 of the file's
path (16 bytes), then the offset of its local file header (an unsigned 64-bit little-endian integer).
Records are sorted by hash, read as two little-endian 64-bit halves, low half first.
A reader asks a host for the end of the file, finds the index, then finds a file.
That takes a few range requests, whatever the number of tiles.
Cesium's 3d-tiles-tools and CesiumJS read it, and any ZIP tool opens it.

Nothing is compressed, because the tiles are Draco already. Every timestamp is the same, so the same tiles give the same bytes.
"""
from __future__ import annotations

import hashlib
import os
import struct
import zipfile
from pathlib import Path

INDEX_NAME = "@3dtilesIndex1@"
EXTENSION = ".3tz"
_TIMESTAMP = (1980, 1, 1, 0, 0, 0)


def _hash_order(digest: bytes) -> tuple[int, int]:
    """The order of the index: the low 64 bits of the MD5 first, then the high ones, each read little-endian."""
    return int.from_bytes(digest[:8], "little"), int.from_bytes(digest[8:], "little")


def write_3tz(path: Path, files: dict[str, bytes]) -> None:
    """Write ``files`` as the 3tz at ``path``.

    ``files`` maps each path inside the archive to its bytes, and includes ``tileset.json``.

    The archive is written beside ``path`` first, then moved into place."""
    if "tileset.json" not in files:
        raise ValueError("a 3tz holds a tileset: it needs a tileset.json at its root")
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(path.name + ".partial")
    names = ["tileset.json"] + sorted(name for name in files if name != "tileset.json")
    offsets: dict[str, int] = {}
    with zipfile.ZipFile(partial, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
        for name in names:
            entry = zipfile.ZipInfo(name, _TIMESTAMP)
            entry.compress_type = zipfile.ZIP_STORED
            archive.writestr(entry, files[name])
            offsets[name] = entry.header_offset
        records = sorted(((hashlib.md5(name.encode()).digest(), offset) for name, offset in offsets.items()), key=lambda r: _hash_order(r[0]))
        index = zipfile.ZipInfo(INDEX_NAME, _TIMESTAMP)
        index.compress_type = zipfile.ZIP_STORED
        archive.writestr(index, b"".join(digest + struct.pack("<Q", offset) for digest, offset in records))
    os.replace(partial, path)


def read_3tz(path: Path) -> dict[str, bytes]:
    """Every file of a 3tz by its path, except the index.

    Also checks the index against the archive: each file must be where the index says."""
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name != INDEX_NAME]
        found = {hashlib.md5(name.encode()).digest(): archive.getinfo(name).header_offset for name in names}
        data = archive.read(INDEX_NAME)
        indexed = {data[i:i + 16]: struct.unpack("<Q", data[i + 16:i + 24])[0] for i in range(0, len(data), 24)}
        if indexed != found:
            raise ValueError(f"{path}: the index of the archive does not match the files in it")
        return {name: archive.read(name) for name in names}
