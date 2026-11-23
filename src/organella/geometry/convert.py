"""Give geometry that is already written levels of detail as 3D Tiles, from the meshes it holds and nothing else.

No voxels are read and nothing is measured. Each big mesh is decoded, decimated into levels and cut into fragments.
Its tileset goes to a ``tiles`` folder beside the new ``geometry.parquet``, and its ``surface`` becomes the coarsest level.
The first level is the mesh as it was stored, already decimated and quantised.
Nothing finer comes back, and only meshing again can restore it.
"""
from __future__ import annotations

import json
import zlib
from pathlib import Path

import numpy as np
import polars as pl

from organella.geometry import archive, multires
from organella.geometry.payloads import decode_quantised
from organella.geometry.writer import FILENAME, SETTINGS_FILENAME, write_parquet


def convert_file(source: Path, destination: Path, min_vertices: int = multires.MIN_VERTICES,
                 fragment_vertices: int = multires.FRAGMENT_VERTICES, coarsest_vertices: int = multires.COARSEST_VERTICES) -> int:
    """Rewrite one object's geometry.parquet with levels of detail for its big meshes. Returns how many meshes got them."""
    rows = pl.read_parquet(source).to_dicts()
    done = multires.give_levels(rows, destination.parent, min_vertices, fragment_vertices, coarsest_vertices)
    write_parquet(destination, rows)
    return done


def upgrade_file(source: Path, destination: Path, fragment_vertices: int = multires.FRAGMENT_VERTICES) -> int:
    """Rewrite one object's geometry.parquet whose levels are fragments in a ``meshes.bin`` beside it.

    That layout predates tilesets. The levels become tilesets, one per structure.
    They are the same meshes, cut again and re-encoded. Nothing is meshed again."""
    rows = pl.read_parquet(source).to_dicts()
    groups: dict[tuple[str, bool], list[tuple[dict, list]]] = {}
    with (source.parent / "meshes.bin").open("rb") as old:
        for row in rows:
            if not row.get("multires"):
                continue
            manifest = json.loads(row["multires"])
            ladder = []
            for level in manifest["levels"]:      # the level whole: a vertex on a fragment's edge is in each fragment that has it
                pieces = []
                for entry in level["fragments"]:
                    old.seek(entry["off"])
                    pieces.append(decode_quantised(zlib.decompress(old.read(entry["size"]), -zlib.MAX_WBITS)))
                starts = np.cumsum([0] + [len(p[0]) for p in pieces[:-1]])
                ladder.append((np.concatenate([p[0] for p in pieces]),
                               np.concatenate([p[1].astype(np.int64) + start for p, start in zip(pieces, starts)])))
            groups.setdefault((row["entity_name"], multires.is_mask(row)), []).append((row, ladder))
    done = 0
    for members in groups.values():
        levels = multires.cut_levels([ladder for _, ladder in members], fragment_vertices)
        multires.store_levels([row for row, _ in members], [multires.sphere(ladder[0][0]) for _, ladder in members], destination.parent, levels)
        done += len(members)
    write_parquet(destination, rows)
    return done


def convert_folder(source: Path, destination: Path, **options) -> dict[str, int]:
    """Rewrite every ``<object>/geometry.parquet`` under ``source`` into ``destination``, giving each object's big meshes levels.

    The source is never touched, because it is the only copy of geometry that took hours to make.
    """
    if source.resolve() == destination.resolve():
        raise ValueError("the converted geometry has to go somewhere else than the geometry it is made from")
    made = {}
    for file in sorted(source.glob(f"*/{FILENAME}")):
        target = destination / file.parent.name / FILENAME
        # A meshes.bin beside the file means its levels exist already: they are re-encoded as tilesets and nothing is built again.
        made[file.parent.name] = upgrade_file(file, target) if (file.parent / "meshes.bin").exists() else convert_file(file, target, **options)
        settings = file.parent / SETTINGS_FILENAME
        if settings.exists():
            (target.parent / SETTINGS_FILENAME).write_bytes(settings.read_bytes())
    return made


def pack_file(source: Path, destination: Path) -> int:
    """Rewrite one object's geometry.parquet whose tilesets are folders (``tiles/<name>/tileset.json`` and its glbs).

    Each tileset becomes a ``tiles/<name>.3tz`` archive beside the new file. The tiles are copied byte for byte.
    Returns how many tilesets were packed."""
    rows = pl.read_parquet(source).to_dicts()
    packed: set[str] = set()
    for row in rows:
        if not row.get("multires"):
            continue
        manifest = json.loads(row["multires"])
        reference = manifest.get("tileset", "")
        if reference.endswith(archive.EXTENSION) or not reference.endswith("/tileset.json"):
            continue
        folder = reference[: -len("/tileset.json")]
        if folder not in packed:
            files = {path.name: path.read_bytes() for path in (source.parent / folder).iterdir() if path.is_file()}
            archive.write_3tz(destination.parent / (folder + archive.EXTENSION), files)
            packed.add(folder)
        manifest["tileset"] = folder + archive.EXTENSION
        row["multires"] = json.dumps(manifest, separators=(",", ":")).encode()
    write_parquet(destination, rows)
    return len(packed)


def pack_folder(source: Path, destination: Path) -> dict[str, int]:
    """Every ``<object>/geometry.parquet`` under ``source`` rewritten under ``destination`` with its tilesets as 3D Tiles archives.

    The source is never touched. Objects whose levels are not tilesets (a meshes.bin, or none) are copied as they are.
    """
    if source.resolve() == destination.resolve():
        raise ValueError("the packed geometry has to go somewhere else than the geometry it is made from")
    made = {}
    for file in sorted(source.glob(f"*/{FILENAME}")):
        target = destination / file.parent.name / FILENAME
        target.parent.mkdir(parents=True, exist_ok=True)
        made[file.parent.name] = pack_file(file, target)
        for extra in (SETTINGS_FILENAME, "meshes.bin"):
            if (file.parent / extra).exists():
                (target.parent / extra).write_bytes((file.parent / extra).read_bytes())
        for packed in sorted((file.parent / "tiles").glob(f"*{archive.EXTENSION}")):    # archives already there are kept as they are
            (target.parent / "tiles").mkdir(exist_ok=True)
            (target.parent / "tiles" / packed.name).write_bytes(packed.read_bytes())
    return made
