"""``organella process``: measure a batch and write the report (and, with ``--with-mesh``, the geometry beside it)."""
from __future__ import annotations

import json
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path

import pyarrow.parquet as pq

import click
import dask

from organella.core import Kind
from organella.run.process import default_memory, process
from organella.plugins.sources.survey import survey
from organella.cli.group import UserError, main
from organella.geometry import workers
from organella.cli.options import (
    check_structures, distance_options, geometry_options, measure_options, read_colours, contact_max_given, report_options, settings_from, source_from,
    source_options, statistics_options,
)
from organella.geometry.writer import FILENAME, GeometryWriter
from organella.plugins import registry
from organella.report.file import STATS_KEY, link_geometry
from organella.report.sink import ParquetSink
from organella.run.parts import ParquetParts


def parts_for(output: Path, resume: bool) -> ParquetParts:
    """Where each object's rows are saved as it finishes.

    Rows are saved on every run; ``--resume`` reads them back."""
    return ParquetParts(output.with_name(output.stem + "_parts"), reuse=resume)


threads_option = click.option("--threads", type=click.IntRange(min=1), help="How many threads work at once. Default: one per core.")
cells_option = click.option("--cells", type=click.IntRange(min=1), help="How many cells are measured at the same time, each in a process of its own (default: one per 4 cores, up to 8; "
                            "1 measures them one after another, each spread over all the threads). With --scheduler every cell is sent to the cluster at once and "
                            "the workers decide how many run. A cell is not started while those running are estimated to use more than 70% of this machine's memory.")
mesh_workers_option = click.option("--mesh-workers", type=click.IntRange(min=0), help="Processes that extract and simplify surfaces. "
                                   "Meshing cannot share threads, so it runs in separate processes. Default: one per thread; 0 meshes in the main process.")


scheduler_option = click.option("--scheduler", metavar="ADDRESS", help="Run on a dask.distributed cluster, e.g. tcp://host:8786, to use many machines: "
                                "every cell is sent to it as one task, or, when a cell in a Zarr or N5 store with a --reach is estimated too big for a worker's memory, as a graph spread over all the workers (measured faster as a task whenever it fits: spreading costs more than the cores save). The workers need the same file system as the run. Without it the cells run in processes of this machine. Needs the 'distributed' extra: "
                                "pip install 'organella[distributed]'.")


@contextmanager
def _scheduler(address: str | None):
    """The run's dask work goes to the scheduler at ``address``, if there is one, and the connection is closed after."""
    if not address:
        yield
        return
    try:
        from distributed import Client   # an optional extra: not imported unless --scheduler is used
    except ImportError:
        raise UserError("--scheduler needs the distributed extra: pip install 'organella[distributed]', or uv sync --extra distributed in a clone") from None
    try:
        client = Client(address)
    except (OSError, TimeoutError) as error:
        raise UserError(f"--scheduler: cannot reach a scheduler at {address} ({error}). Start one with `dask scheduler`, or leave the option out.") from None
    with client:
        click.echo(f"running on {len(client.scheduler_info()['workers'])} worker(s) of {address}")
        yield


@contextmanager
def _mesh_workers(count: int | None, threads: int | None):
    """Surfaces are simplified in ``count`` worker processes (by default as many as there are threads) for the run."""
    workers.configure(count if count is not None else (threads or workers.available_cores()))
    try:
        yield
    finally:
        workers.shutdown()


def _finish(failures: dict[str, str], written: str | None = None, log: Path | None = None) -> None:
    """One line for what was written, one line per failed object, and exit code 1 if any object failed."""
    if written:
        click.echo(written)
    for sample_id, reason in failures.items():
        click.echo(f"failed {sample_id}: {reason}", err=True)
    if failures and log:
        click.echo(f"tracebacks: {log}", err=True)
    raise SystemExit(1 if failures else 0)


def _summary(output: Path, started: float, geometry: Path | None) -> str | None:
    """``Report written to X: 4 objects, 12.7 s``; none if this run wrote no report."""
    if not output.is_file() or output.stat().st_mtime < started:
        return None
    raw = pq.read_metadata(output).metadata or {}
    objects = json.loads(raw.get(STATS_KEY.encode(), b"{}")).get("n_objects", 0)
    line = f"Report written to {output}: {objects} object{'' if objects == 1 else 's'}, {time.time() - started:.1f} s"
    return line + (f"\nGeometry in {geometry}/" if geometry else "")


@main.command("process")
@click.argument("input", type=click.Path(exists=True, path_type=Path))
@click.option("-o", "--output", required=True, type=click.Path(path_type=Path), help="The report file to write.")
@click.option("--with-mesh", is_flag=True, help="Also write the surfaces the viewer draws in 3D, into a folder beside the report.")
@click.option("--geometry-only", is_flag=True, help="Write only the geometry, for a report that exists: nothing else is measured and no report is written. -o names that report, so the geometry lands where --with-mesh put it.")
@click.option("--mesh-dir", type=click.Path(path_type=Path), help="Folder for the geometry. Default: the report name without .parquet, plus _meshes.")
@click.option("--resume", is_flag=True, help="Continue an interrupted run: objects already measured with the same settings are not measured again. Each object's rows are kept in <report name>_parts/ until the report is written.")
@threads_option
@cells_option
@mesh_workers_option
@scheduler_option
@source_options
@distance_options
@measure_options
@statistics_options
@geometry_options
@report_options
def process_command(input: Path, output: Path, with_mesh: bool, geometry_only: bool, mesh_dir: Path | None, resume: bool, threads: int | None, cells: int | None, mesh_workers: int | None, scheduler: str | None,
                    **options) -> None:
    """Measure a batch and write the report.

    INPUT is a folder of objects, or a folder with a source.json that names a Zarr or N5 store.
    """
    started = time.time()
    with_mesh = with_mesh or geometry_only
    if options["no_instances"] or (geometry_only and contact_max_given(options) is None):
        options = {**options, "no_contacts": True}   # contacts are pairs of instances; a geometry-only run has no gap to count unless it is given
    check_structures(input, options["groups"], skeletons=options["skeletons"], baseline_exclude=options["baseline_exclude"])
    samples = source_from(input, options)
    if contact_max_given(options) is None and not options["no_contacts"] and input.is_dir() and any(
            e.names(Kind.LABEL) for e in survey(input, options["groups"])):
        raise click.UsageError("--contact-max is required for labelled structures: the largest gap between two instances of one structure that still counts as touching, "
                               "in the unit of the report (the one --voxel-size is given in, or --unit). --no-contacts skips contacts.")
    meshes = mesh_dir or output.with_name(output.stem + "_meshes")
    geometry = GeometryWriter(meshes, options["reuse_geometry"]) if with_mesh else None
    sink = None if geometry_only else ParquetSink(output, options["object_noun"], options["description"], read_colours(options["colours"]), options["groups"])
    metrics = registry.metrics(without=("distances",) if options["no_instances"] or geometry_only else ())
    cores = workers.available_cores()
    cells = cells or max(1, min(8, cores // 4))
    with dask.config.set(num_workers=threads) if threads else nullcontext(), _mesh_workers(mesh_workers, threads), _scheduler(scheduler):
        failures = process(samples, metrics, sink,
                           settings_from(options, geometry=with_mesh), geometry, None if geometry_only else parts_for(output, resume),
                           output.with_name(output.stem + "_failures.log"), cells, default_memory(),
                           threads or max(1, cores // cells))
    if geometry_only and not failures and output.is_file():
        # The report of an earlier run without meshes names no geometry; it does now, for every object that has some.
        made = {folder.name: geometry.reference(folder.name) for folder in sorted(meshes.iterdir()) if (folder / FILENAME).is_file()} if geometry else {}
        click.echo(f"Linked the geometry of {link_geometry(output, made)} objects in {output}")
    _finish(failures, f"Geometry in {meshes}/" if geometry_only else _summary(output, started, meshes if with_mesh else None),
            output.with_name(output.stem + "_failures.log"))
