"""The footer of a report: how it was made, how the run went, and what the page needs to read it."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Mapping, Sequence

import organella
from organella.report.file import DESCRIPTION_KEY, FOOTER, MESH_BLUR_KEY, NOUN_KEY, REACH_KEY, UNIT_KEY

PRIVACY_SUMMARY = [
    "- the names of the groups, objects and structures read (no folder paths)",
    "- voxel size, extent and per-structure measurements",
]


@dataclass(frozen=True)
class RunInfo:
    """How the run went: what the report's footer records."""

    seconds: float
    per_object_seconds: dict[str, float]
    failures: dict[str, str]
    reach: float | None = None   # how far a distance to another structure is exact; past it, it reads as this

    unit: str = "um"                # what the report's lengths are in
    descriptions: Mapping[str, str] = field(default_factory=dict)   # what the columns of metrics from other packages mean
    resources: Mapping[str, object] = field(default_factory=dict)   # what the run cost: ``run.resources.Meter.snapshot``
    mesh_blur: float | tuple[float, ...] | None = None   # the Gaussian blur of the voxels before surfaces were drawn; None when none were

    @property
    def n_objects(self) -> int:
        return len(self.per_object_seconds)


def run_footer(run: RunInfo, project: str, description: str = "", paths: Sequence[str] = (),
               noun: str | None = None) -> dict[str, str]:
    """The footer fields of a report of ``project`` that ``run`` measured."""
    footer = {
        FOOTER + "project_name": project, DESCRIPTION_KEY: description, FOOTER + "version": organella.__version__,
        FOOTER + "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), FOOTER + "loader": "organella",
        FOOTER + "paths": json.dumps(list(paths)),
        FOOTER + "processing_stats": json.dumps({
            "wall_s": round(run.seconds, 3), "n_objects": run.n_objects, "n_failed": len(run.failures),
            "seconds_per_object": {k: round(v, 1) for k, v in run.per_object_seconds.items()},
            "resources": dict(run.resources)}),
        FOOTER + "privacy_summary": json.dumps(PRIVACY_SUMMARY),
    }
    footer[UNIT_KEY] = run.unit
    if run.reach is not None:
        footer[REACH_KEY] = repr(float(run.reach))
    if run.mesh_blur is not None:
        footer[MESH_BLUR_KEY] = json.dumps(run.mesh_blur)
    if noun:
        footer[NOUN_KEY] = noun
    return footer
