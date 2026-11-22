"""Walking the chunks of a lazy array, and merging what each chunk reports."""
from __future__ import annotations

from itertools import product
from typing import Callable

import dask
import dask.array as da
import numpy as np
from dask.delayed import Delayed

# How many chunk reports one merge task takes. Merging a few at a time in a tree means no task holds every chunk's report.
REPORTS_PER_MERGE = 8


def chunks_with_origin(labels: da.Array, *fields: da.Array):
    """Each chunk of ``labels`` with its origin in voxels and the matching chunks of ``fields``."""
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in labels.chunks]
    delayed = [labels.to_delayed()] + [f.to_delayed() for f in fields]
    for index in product(*(range(n) for n in labels.numblocks)):
        origin = np.array([starts[axis][i] for axis, i in enumerate(index)])
        yield origin, [d[index] for d in delayed]


def tree_merged(reports: list[Delayed], merge: Callable[[list], object]) -> Delayed:
    """One lazy result from many lazy chunk reports: ``merge`` takes a list of reports and returns one of the same kind,
    and is applied ``REPORTS_PER_MERGE`` at a time, level by level, until one is left."""
    while len(reports) > 1:
        reports = [dask.delayed(merge)(reports[i:i + REPORTS_PER_MERGE])
                   for i in range(0, len(reports), REPORTS_PER_MERGE)]
    return reports[0]
