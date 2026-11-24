from __future__ import annotations

import json
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path

import pyarrow.parquet as pq

import click
import dask

from organella.control.run.process import process
from organella.cli.group import UserError, main
from organella.view.geometry import workers
from organella.cli.options import (
    check_structures, distance_options, geometry_options, measure_options, read_colours, report_options, settings_from, source_from,
    source_options, statistics_options,
)
from organella.view.geometry.writer import GeometryWriter
from organella.model.measure import DEFAULT, Statistics
from organella.view.report.file import STATS_KEY
from organella.view.report.sink import ParquetSink
from organella.control.run.parts import ParquetParts


def parts_for(output: Path, resume: bool) -> ParquetParts:
    """Where each object's rows are saved as it finishes.

    Rows are saved on every run, because a run that dies cannot know it will be resumed.
    ``--resume`` makes the next run read them back."""
    return ParquetParts(output.with_name(output.stem + "_parts"), reuse=resume)


threads_option = click.option("--threads", type=click.IntRange(min=1), help="Most threads the run uses. Default: one per core.")
mesh_workers_option = click.option("--mesh-workers", type=click.IntRange(min=0), help="Worker processes that mesh and simplify surfaces, which threads "
                                   "cannot do in parallel. Default: one per thread; 0 does it all in this process.")


scheduler_option = click.option("--scheduler", metavar="ADDRESS", help="Run the work on a dask.distributed cluster whose scheduler is at "
                                "ADDRESS (tcp://host:8786) instead of on this machine's threads. Needs the 'distributed' extra: "
                                "pip install 'organella[distributed]', or uv sync --extra distributed in a clone.")


@contextmanager
def _scheduler(address: str | None):
    """The run's dask work goes to the scheduler at ``address``, if there is one, and the connection is closed after."""
    if not address:
        yield
        return
    try:
        from distributed import Client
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


def _finish(failures: dict[str, str], written: str | None = None) -> None:
    """One line for what was written, one line per failed object, and exit code 1 if any object failed."""
    if written:
        click.echo(written)
    for sample_id, reason in failures.items():
        click.echo(f"failed {sample_id}: {reason}", err=True)
    raise SystemExit(1 if failures else 0)


def _summary(output: Path, started: float, geometry: Path | None) -> str | None:
    """``Report written to X: 4 objects, 12.7 s``; none if this run wrote no report (every object failed)."""
    if not output.is_file() or output.stat().st_mtime < started:
        return None
    raw = pq.read_metadata(output).metadata or {}
    objects = json.loads(raw.get(STATS_KEY.encode(), b"{}")).get("n_objects", 0)
    line = f"Report written to {output}: {objects} object{'' if objects == 1 else 's'}, {time.time() - started:.1f} s"
    return line + (f"\nGeometry in {geometry}/" if geometry else "")


@main.command("process")
@click.argument("input", type=click.Path(exists=True, path_type=Path))
@click.option("-o", "--output", required=True, type=click.Path(path_type=Path), help="Where the report goes.")
@click.option("--with-mesh", is_flag=True, help="Write the 3D geometry the viewer draws, beside the report.")
@click.option("--mesh-dir", type=click.Path(path_type=Path), help="Where the geometry goes. Default: <output without .parquet>_meshes.")
@click.option("--resume", is_flag=True, help="Skip objects an interrupted run already measured under the same settings; each object's rows are kept in <output without .parquet>_parts/ as it finishes.")
@threads_option
@mesh_workers_option
@scheduler_option
@source_options
@distance_options
@measure_options
@statistics_options
@geometry_options
@report_options
def process_command(input: Path, output: Path, with_mesh: bool, mesh_dir: Path | None, resume: bool, threads: int | None, mesh_workers: int | None, scheduler: str | None,
                    **options) -> None:
    """Measure a batch and write the report.

    INPUT is a folder of objects, or a folder with a source.json that names a Zarr or N5 store.
    """
    started = time.time()
    check_structures(input, options["groups"], skeletons=options["skeletons"], baseline_exclude=options["baseline_exclude"])
    samples = source_from(input, options)
    meshes = mesh_dir or output.with_name(output.stem + "_meshes")
    geometry = GeometryWriter(meshes, options["reuse_geometry"]) if with_mesh else None
    sink = ParquetSink(output, options["object_noun"], options["description"], read_colours(options["colours"]), options["groups"], input)
    measurements = (Statistics(),) if options["no_instances"] else DEFAULT
    with dask.config.set(num_workers=threads) if threads else nullcontext(), _mesh_workers(mesh_workers, threads), _scheduler(scheduler):
        failures = process(samples, measurements, sink,
                           settings_from(options, geometry=with_mesh), geometry, parts_for(output, resume))
    _finish(failures, _summary(output, started, meshes if with_mesh else None))


@main.command("mesh")
@click.argument("input", type=click.Path(exists=True, path_type=Path))
@click.option("-o", "--out-dir", required=True, type=click.Path(path_type=Path), help="Where <object>/geometry.parquet goes.")
@threads_option
@mesh_workers_option
@scheduler_option
@source_options
@measure_options
@geometry_options
def mesh_command(input: Path, out_dir: Path, threads: int | None, mesh_workers: int | None, scheduler: str | None, **options) -> None:
    """Write only the geometry of a batch.

    For a report you already have. It measures only what the geometry carries and writes no report.
    """
    check_structures(input, options["groups"], skeletons=options["skeletons"])
    with dask.config.set(num_workers=threads) if threads else nullcontext(), _mesh_workers(mesh_workers, threads), _scheduler(scheduler):
        failures = process(source_from(input, options), (Statistics(),), None, settings_from(options, geometry=True),
                           GeometryWriter(out_dir, options["reuse_geometry"]))
    _finish(failures)
