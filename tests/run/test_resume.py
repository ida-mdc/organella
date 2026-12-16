import dask.array as da
import pytest
import numpy as np
import polars as pl

from organella.core import Kind, RowType, Sample, Structure, VoxelSize
from organella.core.contracts import Result
from organella.core.settings import Settings
from organella.core.source import SampleRef
from organella.report.sink import ParquetSink
from organella.run.parts import ParquetParts
from organella.run.process import process


class Counting:
    """A metric that counts the samples it was asked about, and can be told to fail on one."""

    NAME, NEEDS, PROVIDES, ROWS = "counting", (), (), (RowType.OBJECT,)

    def __init__(self, fail_on=()):
        self.seen, self.fail_on = [], set(fail_on)

    def measure(self, sample, settings, found):
        if sample.id in self.fail_on:
            raise RuntimeError("broken on purpose")
        self.seen.append(sample.id)
        return {cell: Result({RowType.OBJECT: pl.DataFrame({"size_x": [sample.shape[-1]]})}) for cell in sample.objects.ids}


class Source:
    def __init__(self, *ids):
        self.ids = ids

    def samples(self):
        for i in self.ids:
            data = da.from_array(np.zeros((4, 4, 4), np.uint8), chunks=4)
            sample = Sample(i, None, VoxelSize((0.1,) * 3), {"m": Structure("m", Kind.MASK, data)})
            yield SampleRef(i, lambda sample=sample: sample)


def run(tmp_path, source, metric, *, resume, settings=Settings(), name="r"):
    return process(source, [metric], ParquetSink(tmp_path / f"{name}.parquet"), settings, None,
                   ParquetParts(tmp_path / f"{name}_parts", reuse=resume))


def test_resume_measures_only_the_rest(tmp_path):
    first = Counting(fail_on={"b"})
    assert list(run(tmp_path, Source("a", "b", "c"), first, resume=False)) == ["b"]
    assert first.seen == ["a", "c"] and (tmp_path / "r_parts" / "a.parquet").is_file() and not (tmp_path / "r_parts" / "b.parquet").exists()
    second = Counting()
    assert run(tmp_path, Source("a", "b", "c"), second, resume=True) == {}
    assert second.seen == ["b"]                                                 # a and c were not measured again
    assert sorted(pl.read_parquet(tmp_path / "r.parquet")["object_id"]) == ["a", "b", "c"]
    assert not (tmp_path / "r_parts").exists()                                   # the report exists, so the insurance is gone


def test_parts_unused_without_resume(tmp_path):
    run(tmp_path, Source("a", "b"), Counting(fail_on={"b"}), resume=False)        # leaves a's part behind
    again = Counting()
    run(tmp_path, Source("a", "b"), again, resume=False)
    assert again.seen == ["a", "b"]


def test_part_needs_same_settings(tmp_path):
    run(tmp_path, Source("a", "b"), Counting(fail_on={"b"}), resume=False, settings=Settings(reach=1.0))
    changed = Counting()
    run(tmp_path, Source("a", "b"), changed, resume=True, settings=Settings(reach=2.0))
    assert changed.seen == ["a", "b"]
    parts = ParquetParts(tmp_path / "p", reuse=True)
    parts.folder.mkdir()
    (parts.folder / "a.parquet").write_bytes(b"not parquet")
    pl.DataFrame(schema={"x": pl.Int64, "_organella_settings": pl.String}).write_parquet(parts.folder / "b.parquet")
    assert parts.load("a", "f") is None and parts.load("b", "f") is None and parts.load("missing", "f") is None


def test_part_not_reused_if_sample_changed(tmp_path):
    class Signed(Source):
        def __init__(self, signature):
            super().__init__("a", "b")
            self.signature = signature

        def samples(self):
            for ref in super().samples():
                yield SampleRef(ref.id, ref.open, self.signature)

    run(tmp_path, Signed("voxel 0.1"), Counting(fail_on={"b"}), resume=False)
    same = Counting()
    run(tmp_path, Signed("voxel 0.1"), same, resume=True, name="r")
    assert same.seen == ["b"]                                                    # a kept: nothing about it changed
    run(tmp_path, Signed("voxel 0.1"), Counting(fail_on={"b"}), resume=False, name="s")
    other = Counting()
    run(tmp_path, Signed("voxel 0.2"), other, resume=True, name="s")
    assert other.seen == ["a", "b"]                                              # read another way: measured again


def test_parts_made_by_other_code_are_not_reused(tmp_path, monkeypatch):
    from organella.run import process as run_process
    run(tmp_path, Source("a", "b"), Counting(fail_on={"b"}), resume=False)      # leaves a's part behind
    monkeypatch.setattr(run_process, "code_digest", lambda: "another code")
    again = Counting()
    run(tmp_path, Source("a", "b"), again, resume=True)
    assert again.seen == ["a", "b"]


def test_an_interrupted_run_keeps_the_cells_it_finished(tmp_path):
    class Interrupted(Counting):
        def measure(self, sample, settings, found):
            if sample.id == "c":
                raise KeyboardInterrupt      # Ctrl-C, not a failure of the sample: the run stops here
            return super().measure(sample, settings, found)

    with pytest.raises(KeyboardInterrupt):
        run(tmp_path, Source("a", "b", "c"), Interrupted(), resume=False)
    assert sorted(p.name for p in (tmp_path / "r_parts").glob("*.parquet")) == ["a.parquet", "b.parquet"]
    again = Counting()
    run(tmp_path, Source("a", "b", "c"), again, resume=True)
    assert again.seen == ["c"]                                                  # only the cell the stop interrupted
