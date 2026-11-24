"""The footer a report carries: how it was made, how the run went, and what the page needs to read it."""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Sequence

import organella
from organella.view.report.file import DESCRIPTION_KEY, FOOTER, NOUN_KEY, REACH_KEY

PRIVACY_SUMMARY = [
    "- object folder paths and the names of the volumes read",
    "- voxel size, extent and per-structure measurements",
    "- no pixel data: geometry is written beside the report, never into it",
]


@dataclass(frozen=True)
class RunInfo:
    """How the run went: what the report's footer records."""

    seconds: float
    per_object_seconds: dict[str, float]
    failures: dict[str, str]
    reach_um: float | None = None   # how far a distance to another structure is exact; past it, it reads as this

    @property
    def n_objects(self) -> int:
        return len(self.per_object_seconds)


def run_footer(run: RunInfo, project: str, description: str = "", paths: Sequence[str] = (), root: Path | None = None,
               noun: str | None = None) -> dict[str, str]:
    """The footer fields of a report of ``project`` that ``run`` measured."""
    footer = {
        FOOTER + "project_name": project, DESCRIPTION_KEY: description, FOOTER + "version": organella.__version__,
        FOOTER + "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), FOOTER + "loader": "organella",
        FOOTER + "paths": json.dumps(list(paths)),
        FOOTER + "processing_stats": json.dumps({
            "wall_s": round(run.seconds, 3), "n_objects": run.n_objects, "n_failed": len(run.failures),
            "seconds_per_object": {k: round(v, 1) for k, v in run.per_object_seconds.items()}}),
        FOOTER + "privacy_summary": json.dumps(PRIVACY_SUMMARY),
    }
    if root is not None:
        footer[FOOTER + "base_dir"] = str(root.resolve())
    if run.reach_um is not None:
        footer[REACH_KEY] = repr(float(run.reach_um))
    if noun:
        footer[NOUN_KEY] = noun
    return footer
