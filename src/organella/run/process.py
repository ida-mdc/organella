"""Measuring every sample of a source and writing one report."""
from __future__ import annotations

import logging
import multiprocessing
import sys
import time
import traceback
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, ThreadPoolExecutor, as_completed, wait
from dataclasses import replace
from pathlib import Path
from typing import Callable, Sequence

import dask
import numpy as np
import polars as pl

from organella.code_version import code_digest
from organella.core.contracts import Metric, SampleSource
from organella.core.rows import RowType
from organella.core.settings import Settings
from organella.core.source import SampleRef
from organella.geometry import workers
from organella.geometry.workers import WorkersFailed
from organella.geometry.writer import GeometryWriter
from organella.report.footer import RunInfo
from organella.report.sink import ParquetSink
from organella.run.measure import check_order, measure
from organella.run.parts import ParquetParts
from organella.progress import add_phase_seconds, phase_seconds
from organella.run.resources import Meter, add_remote_cpu, physical_memory
from organella.run.prepare import prepared

log = logging.getLogger(__name__)


# What a cell holds while it is measured, per voxel of its volume, measured on a 200-Mvoxel cell: 25 bytes for the statistics and
# distances, 70 with meshes. Whatever the volume it holds at least LEAST_BYTES (the interpreter, the libraries, the chunks in flight).
BYTES_PER_VOXEL = 25
BYTES_PER_VOXEL_MESHED = 70
LEAST_BYTES = 1 << 30
# The share of the machine's memory the cells in flight may be estimated to use.
MEMORY_SHARE = 0.7

# What measuring one cell gives back: its rows (None if it failed), the seconds it took, its failure, its traceback.
Outcome = tuple["list[pl.DataFrame] | None", float, str, str]
# What a cell measured elsewhere gives back: that, and the seconds it spent in each phase.
Remote = tuple["list[pl.DataFrame] | None", float, str, str, dict]


def default_memory() -> int | None:
    """The memory the cells in flight may use: a share of what the machine has, None where that is unknown."""
    total = physical_memory()
    return None if total is None else int(total * MEMORY_SHARE)


def process(
    source: SampleSource,
    metrics: Sequence[Metric],
    sink: ParquetSink | None,
    settings: Settings,
    geometry: GeometryWriter | None = None,
    parts: ParquetParts | None = None,
    failure_log: Path | None = None,
    cells: int = 1,
    memory: int | None = None,
    threads: int | None = None,
) -> dict[str, str]:
    """Measure every sample and write one report to ``sink``, and the geometry beside it if asked.

    Without a sink only the geometry is written. ``parts`` keeps each sample's rows as it finishes. A failed sample's traceback goes to ``failure_log``.
    Returns the failures by sample id.

    With ``cells`` above 1, that many cells are measured at once, each as one task in a process of its own with ``threads`` threads (the measuring
    is Python code, which threads of one process cannot run in parallel), and a cell is not started while the ones running are estimated to hold
    more than ``memory`` bytes. When a dask cluster is the default scheduler every cell is sent to it instead: as one task on a worker, or, where
    a cell is too big for one worker (``spread_over_cluster``), as a graph over all of them, up to ``cells`` of those at a time. A cluster that scales
    with its queue (dask-jobqueue on Slurm) grows to what that asks. The geometry is written by the process that measures the cell (this one, for a spread
    cell), so a cluster's workers must share a file system with the run."""
    check_order(metrics)   # a mistake in the metrics is one error now, not the same failure for every sample
    frames: list[pl.DataFrame] = []
    failures: dict[str, str] = {}
    tracebacks: list[str] = []
    seconds: dict[str, float] = {}
    started = time.time()
    meter = Meter()
    run_fingerprint = settings.fingerprint(geometry is not None, [m.NAME for m in metrics], code_digest())
    refs = list(source.samples())
    # Kept rows are reused only if the sample's own files and the way they are read are unchanged too.
    fingerprints = {r.id: settings.fingerprint(run_fingerprint, r.signature) if r.signature else run_fingerprint for r in refs}
    outcomes: dict[str, Outcome] = {}
    todo = []
    for ref in refs:
        kept = parts.load(ref.id, fingerprints[ref.id]) if parts else None
        if kept is None:
            todo.append(ref)
        else:
            log.info("%s: reusing the rows an earlier run measured", ref.id)
            outcomes[ref.id] = (kept, 0.0, "", "")

    def keep(sample_id: str, outcome: Sequence) -> None:
        """A cell's rows are written the moment it finishes, so a run that is killed keeps every cell done before."""
        rows, took = outcome[0], outcome[1]
        if parts and rows is not None and took:
            parts.save(sample_id, fingerprints[sample_id], rows)

    if (cells > 1 or _cluster() is not None) and len(todo) > 1:
        for sample_id, (*outcome, phases) in _measured_together(todo, metrics, settings, geometry, cells, memory, threads, keep).items():
            outcomes[sample_id] = tuple(outcome)   # type: ignore[assignment]
            add_phase_seconds(phases)
    else:
        for ref in todo:
            outcomes[ref.id] = cell_task(ref, metrics, settings, geometry)
            keep(ref.id, outcomes[ref.id])
    for ref in refs:
        rows, took, failure, trace = outcomes[ref.id]
        if rows is None:
            failures[ref.id] = failure
            tracebacks.append(trace)
            continue
        frames.extend(rows)
        seconds[ref.id] = took
    if tracebacks and failure_log is not None:
        failure_log.parent.mkdir(parents=True, exist_ok=True)
        failure_log.write_text("\n".join(tracebacks), encoding="utf-8")
    if not frames and not failures:
        failures["input"] = "no samples found"
    # An object that failed keeps its row, with nothing in it but the reason, so the report says which objects are missing and why.
    rows_of_failures = [failed_row(sample_id, reason) for sample_id, reason in failures.items() if sample_id in fingerprints]
    if (frames or rows_of_failures) and sink is not None:
        sink.write(pl.concat([*frames, *rows_of_failures], how="diagonal_relaxed"), RunInfo(time.time() - started, seconds, failures, settings.reach, settings.unit,
                                                    {c: d for m in metrics for c, d in getattr(m, "COLUMNS", {}).items()}, _resources(meter),
                                                    settings.mesh_smooth_sigma if settings.keep_skeletons else None))
        if parts and not failures:
            parts.discard()   # kept after a failure, for the next attempt
    return failures


def failed_row(sample_id: str, reason: str) -> pl.DataFrame:
    """The row of an object that could not be measured: its name and why, and no measurement."""
    return pl.DataFrame({"object_id": [sample_id], "row_type": [RowType.OBJECT.value], "obs_level": [RowType.OBJECT.level], "object_error": [reason]})


def remote_cell_task(ref: SampleRef, metrics: Sequence[Metric], settings: Settings, geometry: GeometryWriter | None) -> Remote:
    """``cell_task`` in another process, with the seconds it spent in each phase."""
    before = phase_seconds()
    # On a cluster's worker the default scheduler would be the cluster itself, handing the cell's chunks back to it one by one; the cell
    # is measured on the worker's own threads instead.
    with dask.config.set(scheduler="threads"):
        *outcome, = cell_task(ref, metrics, settings, geometry)
    after = phase_seconds()
    return (*outcome, {name: took - before.get(name, 0.0) for name, took in after.items()})   # type: ignore[return-value]


def cell_task(ref: SampleRef, metrics: Sequence[Metric], settings: Settings, geometry: GeometryWriter | None) -> Outcome:
    """Measure one cell where this is called: in the run's own process, in one of its cell processes, or on a cluster's worker."""
    began = time.time()
    try:
        return _rows_of(ref, metrics, settings, geometry), time.time() - began, "", ""
    except WorkersFailed:
        raise   # the machine, not the sample, is what failed: every later sample would fail the same way
    except Exception as error:  # a failed sample is listed; the others are kept
        log.debug("%s failed", ref.id, exc_info=True)   # `-v` shows this traceback
        return None, 0.0, f"{type(error).__name__}: {error}", f"== {ref.id}\n{traceback.format_exc()}"


def _rows_of(ref: SampleRef, metrics: Sequence[Metric], settings: Settings, geometry: GeometryWriter | None) -> list[pl.DataFrame]:
    sample = ref.open()
    if sample.voxel_size.unit != settings.unit:
        raise ValueError(f"its voxel size is in {sample.voxel_size.unit} but the run is in {settings.unit}: pass --unit {sample.voxel_size.unit}")
    return measure(prepared(sample, settings), metrics, settings, replace(geometry, signature=ref.signature) if geometry else None)


def _estimate(ref: SampleRef, geometry: GeometryWriter | None) -> int:
    """What measuring the cell is expected to hold, from the size of its volume; the least if it cannot be opened (the cell then fails by itself)."""
    try:
        voxels = int(np.prod(ref.open().shape))
    except Exception:
        return LEAST_BYTES
    return max(LEAST_BYTES, voxels * (BYTES_PER_VOXEL_MESHED if geometry else BYTES_PER_VOXEL))


def spread_over_cluster(ref: SampleRef, settings: Settings, geometry: GeometryWriter | None, worker_memory: int | None) -> bool:
    """Whether a cell is measured as a graph over the whole cluster (its chunks go to every worker) rather than as one task on one worker.

    Only when it is too big for a worker's memory. Measured on the MDC cluster (--reach 1, workers of 32 cores each): cells of 0.4 to 1.5 Gvoxel
    took 111 s on one node and 178 s spread over four, and a cell of 0.45 Gvoxel (in a box of 8.3) 152 s and 232 s: the graph, and the chunks
    travelling between nodes, cost more than the cores save. A cell is never spread without a reach (the distance field is then one block of the whole
    object, which has no chunks to send) or when it is read into the memory of this process (its data would travel in the graph)."""
    if settings.reach is None or not ref.workers_read:
        return False
    return worker_memory is not None and _estimate(ref, geometry) > worker_memory


def _cluster_size(client) -> tuple[int, int | None]:
    """The workers connected now, and the least memory (bytes) any of them is limited to."""
    found = client.scheduler_info().get("workers", {})
    limits = [w.get("memory_limit") or 0 for w in found.values()]
    return len(found), (min(limits) or None) if limits else None


def _worker_cpu(client) -> dict[str, float]:
    """The CPU seconds each connected worker's process has used so far, by worker."""
    return dict(client.run(time.process_time))


def _in_cell_process(threads: int | None) -> None:
    """A cell's process measures on ``threads`` threads and meshes in itself: its neighbours are the parallelism."""
    if threads:
        dask.config.set(num_workers=threads)


def _cluster():
    """The dask cluster the cells are sent to, if one is the default scheduler (``--scheduler``)."""
    if "distributed" not in sys.modules:
        return None
    try:
        return sys.modules["distributed"].get_client()
    except ValueError:
        return None


def _measured_together(refs: list[SampleRef], metrics: Sequence[Metric], settings: Settings, geometry: GeometryWriter | None,
                       cells: int, memory: int | None, threads: int | None, keep: Callable[[str, Sequence], None]) -> dict[str, Remote]:
    """Every cell as one task, ``cells`` at a time in processes here, or all at once on a cluster. Returns the outcomes by id.
    ``keep`` gets each cell's outcome as soon as it is in."""
    client = _cluster()
    if client is not None:
        _, worker_memory = _cluster_size(client)
        cpu_before = _worker_cpu(client)
        big = [ref for ref in refs if spread_over_cluster(ref, settings, geometry, worker_memory)]
        whole = {ref.id: client.submit(remote_cell_task, ref, metrics, settings, geometry, pure=False, key=f"cell-{ref.id}-{time.time_ns()}")
                 for ref in refs if ref not in big}
        outcomes: dict[str, Remote] = {}
        if big:
            log.info("spread over the cluster: %s; one task each: %s", ", ".join(r.id for r in big) or "none", ", ".join(whole) or "none")
            # Measured from threads here, each cell's graph goes to the cluster, which runs the graphs of all of them side by side.
            with ThreadPoolExecutor(max(1, min(cells, len(big))), thread_name_prefix="cell") as graphs:
                spread = {ref.id: graphs.submit(cell_task, ref, metrics, settings, geometry) for ref in big}
                for i, f in spread.items():
                    outcomes[i] = (*f.result(), {})   # type: ignore[assignment]   # its phases are counted here already
                    keep(i, outcomes[i])
        by_future = {future: i for i, future in whole.items()}
        from distributed import as_completed as cluster_completed   # dask futures, not concurrent.futures
        for future in cluster_completed(list(whole.values())):
            outcomes[by_future[future]] = future.result()
            keep(by_future[future], outcomes[by_future[future]])
        add_remote_cpu(_worker_cpu(client), cpu_before)
        return outcomes
    pool = ProcessPoolExecutor(cells, mp_context=multiprocessing.get_context("spawn"), initializer=_in_cell_process, initargs=(threads,))
    running: dict = {}      # future -> (id, estimated bytes)
    done: dict[str, Remote] = {}
    try:
        for ref in refs:
            wanted = _estimate(ref, geometry)
            while running and (len(running) >= cells or (memory is not None and sum(w for _, w in running.values()) + wanted > memory)):
                finished, _ = wait(running, return_when=FIRST_COMPLETED)
                for future in finished:
                    sample_id = running.pop(future)[0]
                    done[sample_id] = future.result()
                    keep(sample_id, done[sample_id])
            running[pool.submit(remote_cell_task, ref, metrics, settings, geometry)] = (ref.id, wanted)
        for future in as_completed(list(running)):
            sample_id = running[future][0]
            done[sample_id] = future.result()
            keep(sample_id, done[sample_id])
    finally:
        pool.shutdown(wait=True, cancel_futures=True)   # a run that stops does not start the cells still waiting
    return done


def _resources(meter: Meter) -> dict:
    """What the run cost. The meshing workers are finished with first, so their CPU time and memory are counted."""
    workers.shutdown()
    return meter.snapshot()
