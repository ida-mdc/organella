"""Give geometry that is already written levels of detail as 3D Tiles, from the meshes it holds and nothing else.

No voxels and no measuring: each big mesh is decoded, decimated into levels and fragmented, its tileset goes to a
``tiles`` folder beside the new ``geometry.parquet``, and its ``surface`` becomes the coarsest level. The first level is the
mesh as it was stored, already decimated and quantised, so nothing finer than that comes back: only meshing again does.
"""
from __future__ import annotations

import json
import zlib
from pathlib import Path

import numpy as np
import polars as pl

from organella.geometry import multires
from organella.geometry.payloads import decode_quantised
from organella.geometry.writer import COLUMNS, FILENAME, SETTINGS_FILENAME, _BLOBS, _INTS, _TEXT, write_parquet


def convert_file(source: Path, destination: Path, min_vertices: int = multires.MIN_VERTICES,
                 fragment_vertices: int = multires.FRAGMENT_VERTICES, coarsest_vertices: int = multires.COARSEST_VERTICES) -> int:
    """One object's geometry.parquet rewritten with levels of detail for its big meshes; how many it gave them to."""
    rows = pl.read_parquet(source).to_dicts()
    done = multires.give_levels(rows, destination.parent, min_vertices, fragment_vertices, coarsest_vertices)
    write_parquet(destination, rows)
    return done


def upgrade_file(source: Path, destination: Path, fragment_vertices: int = multires.FRAGMENT_VERTICES) -> int:
    """One object's geometry.parquet whose levels are in a ``meshes.bin`` (the format before 3D Tiles), rewritten with them as
    tilesets, one per structure. The levels are the same meshes, cut again and re-encoded: nothing is meshed again."""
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
            groups.setdefault((row["entity_name"], multires._is_mask(row)), []).append((row, ladder))
    done = 0
    for members in groups.values():
        levels = multires.cut_levels([ladder for _, ladder in members], fragment_vertices)
        multires.store_levels([row for row, _ in members], [multires._sphere(ladder[0][0]) for _, ladder in members], destination.parent, levels)
        done += len(members)
    write_parquet(destination, rows)
    return done


def convert_folder(source: Path, destination: Path, **options) -> dict[str, int]:
    """Every ``<object>/geometry.parquet`` under ``source``, rewritten under ``destination``; meshes given levels per object.

    The source is never touched: it is the only copy of geometry that took hours to make.
    """
    if source.resolve() == destination.resolve():
        raise ValueError("the converted geometry has to go somewhere else than the geometry it is made from")
    made = {}
    for file in sorted(source.glob(f"*/{FILENAME}")):
        target = destination / file.parent.name / FILENAME
        # Geometry from before 3D Tiles already has its levels, in a meshes.bin: those are re-encoded, nothing is built again.
        made[file.parent.name] = upgrade_file(file, target) if (file.parent / "meshes.bin").exists() else convert_file(file, target, **options)
        settings = file.parent / SETTINGS_FILENAME
        if settings.exists():
            (target.parent / SETTINGS_FILENAME).write_bytes(settings.read_bytes())
    return made
