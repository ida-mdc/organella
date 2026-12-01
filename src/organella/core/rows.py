"""The kinds of row a report holds, and how far down each sits."""
from enum import StrEnum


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
