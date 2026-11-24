"""Walking the chunks of a lazy array, and merging what each chunk reports."""
from __future__ import annotations

from itertools import product
from typing import Callable

import dask
import dask.array as da
import numpy as np
from dask.base import tokenize
from dask.delayed import Delayed
from dask.highlevelgraph import HighLevelGraph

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


def merged_chunk_reports(array: da.Array, per_chunk: Callable, merge: Callable[[list], object]) -> Delayed:
    """``per_chunk(chunk, origin)`` for every chunk of ``array``, merged in a tree like ``tree_merged``, as one lazy result.

    The tasks are written into the graph directly. Making a ``dask.delayed`` call per chunk and per merge costs a pass over
    the graph each time, which for a cell of many thousand chunks takes hours on the machine that builds it."""
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in array.chunks]
    name = "chunk-reports-" + tokenize(array.name, per_chunk, merge)
    layer, level = {}, []
    for index in product(*(range(n) for n in array.numblocks)):
        origin = np.array([starts[axis][i] for axis, i in enumerate(index)])
        layer[(name, 0, len(level))] = (per_chunk, (array.name, *index), origin)
        level.append((name, 0, len(level)))
    depth = 0
    while len(level) > 1:
        depth += 1
        layer.update({(name, depth, i // REPORTS_PER_MERGE): (merge, level[i:i + REPORTS_PER_MERGE])
                      for i in range(0, len(level), REPORTS_PER_MERGE)})
        level = [(name, depth, i) for i in range(-(-len(level) // REPORTS_PER_MERGE))]
    graph = HighLevelGraph.from_collections(name, layer, dependencies=[array])
    return Delayed(level[0], graph, layer=name)
