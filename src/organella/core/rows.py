"""The kinds of row a report holds, how far down each sits, and what identifies a row of each kind."""
from enum import StrEnum

import polars as pl


class RowType(StrEnum):
    OBJECT = "object"
    ENTITY = "entity"
    INSTANCE = "instance"
    DISTANCE = "distance"
    BASELINE = "baseline"
    CONTACT = "contact"

    @property
    def level(self) -> int:
        """How far down the row sits, written to the report as ``obs_level``: 0 is the whole object, 1 a structure, 2
        anything finer (an instance, or a distance, baseline or contact of one)."""
        if self is RowType.OBJECT:
            return 0
        return 1 if self is RowType.ENTITY else 2

    @property
    def keys(self) -> tuple[str, ...] | None:
        """The columns that identify one row, for the row types several metrics add columns to: none for the one object row, the
        structure's name, or the structure and the instance's label. ``None`` for the row types a metric writes whole."""
        return {RowType.OBJECT: (), RowType.ENTITY: ("entity_name",), RowType.INSTANCE: ("instance_entity", "instance_label")}.get(self)


def instance_columns(structure: str, labels: pl.Series, **columns) -> pl.DataFrame:
    """Columns of the instance rows of one structure, beside the keys that place them."""
    return pl.DataFrame({"instance_entity": structure, "instance_label": labels, **columns})


def stacked(frames: list[pl.DataFrame]) -> pl.DataFrame:
    """The frames one under the other; a frame without rows or columns for none."""
    return pl.concat(frames, how="diagonal_relaxed") if frames else pl.DataFrame()
