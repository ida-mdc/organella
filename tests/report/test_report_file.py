import json
import shutil
from pathlib import Path

import polars as pl
import pyarrow.parquet as pq
import pytest

from organella.cli.colours import colours_from_file
from organella.core.settings import Settings
from organella.plugins.registry import metrics
from organella.plugins.sources import FolderSource
from organella.report.column_descriptions import description_of, metrics_markdown
from organella.report.file import merge_reports, read_report, recolour, set_description
from organella.report.sink import ParquetSink
from organella.run.process import process


@pytest.fixture(scope="module")
def written(object_folder, tmp_path_factory):
    path = tmp_path_factory.mktemp("rep") / "my_report.parquet"
    sink = ParquetSink(path, noun="cell", description="Made for the test. CC-BY.", colours={"mito": "#d62728"}, paths=["control"])
    assert process(FolderSource(object_folder.parent, object_mask="cell"), metrics(), sink, Settings(reach=0.4)) == {}
    return path


def footer(path):
    return {k.decode(): v.decode() for k, v in pq.read_metadata(path).metadata.items() if not k.startswith(b"ARROW:")}


def test_footer_describes_the_report(written):
    meta = footer(written)
    assert meta["organella_project_name"] == "my_report" and meta["organella_description"] == "Made for the test. CC-BY."
    assert meta["organella_object_noun"] == "cell" and json.loads(meta["organella_paths"]) == ["control"]
    stats = json.loads(meta["organella_processing_stats"])
    assert stats["n_objects"] == 1 and stats["n_failed"] == 0 and stats["wall_s"] > 0 and "cell_a" in stats["seconds_per_object"]
    assert {"organella_version", "organella_created_at", "organella_privacy_summary"} <= set(meta)
    cost = stats["resources"]
    assert cost["wall_s"] > 0 and cost["cpu_s"] > 0 and cost["cores"] >= 1 and cost["organella"] and cost["python"] and cost["platform"]
    assert cost["peak_memory_bytes"] is None or cost["peak_memory_bytes"] > 1_000_000
    assert {"sizes", "distances"} <= set(cost["phases_s"])
    assert "organella_base_dir" not in meta and "mesh_geometry_file" not in str(meta)    # no folder of the machine that made it


def test_column_meanings_in_footer_and_field(written):
    described = json.loads(footer(written)["organella_column_descriptions"])
    assert described["object_volume"] == "Volume in µm³ enclosed by the cell mask."
    assert "distance_beyond_reach" in described and "pixel_size_z" in described
    schema = pq.read_schema(written)
    assert schema.field("instance_volume").metadata[b"description"].decode() == described["instance_volume"]


def test_every_column_is_described(written):
    assert [c for c in pl.read_parquet(written).columns if not description_of(c)] == []
    assert (Path(__file__).resolve().parents[2] / "docs" / "metrics.md").read_text() == metrics_markdown(), \
        "regenerate it: python -m organella.report.column_descriptions docs/metrics.md"


def test_colour_file_colours_named_structures(written):
    entities = pl.read_parquet(written).filter(pl.col("row_type") == "entity")
    assert dict(zip(entities["entity_name"], entities["entity_colour"])) == {"cell": None, "mito": "#d62728", "wall": None}


def test_bad_colour_file_is_refused(tmp_path):

    bad = tmp_path / "c.json"
    bad.write_text('{"mito": "red"}')
    with pytest.raises(ValueError, match="'mito'.*not a colour"):
        colours_from_file(bad)
    bad.write_text('{"mito": "#d62728", "er": "#2ca"}')
    assert colours_from_file(bad) == {"mito": "#d62728", "er": "#2ca"}


def test_description_can_be_added_later(written, tmp_path):
    copy = tmp_path / "copy.parquet"
    copy.write_bytes(written.read_bytes())
    rows_before, footer_before = read_report(copy)
    set_description(copy, "Credits added later.")
    rows_after, footer_after = read_report(copy)
    assert footer_after["organella_description"] == "Credits added later."
    assert {k: v for k, v in footer_after.items() if k != "organella_description"} == {k: v for k, v in footer_before.items() if k != "organella_description"}
    assert rows_before.equals(rows_after)


def test_palette_applies_to_existing_report(written, tmp_path):
    copy = tmp_path / "copy2.parquet"
    copy.write_bytes(written.read_bytes())
    assert recolour(copy, {"wall": "#112233", "mito": "#445566", "not-here": "#000000"}) == 2
    rows, footer = read_report(copy)
    entities = rows.filter(pl.col("row_type") == "entity")
    assert dict(zip(entities["entity_name"], entities["entity_colour"])) == {"cell": None, "mito": "#445566", "wall": "#112233"}
    assert json.loads(footer["organella_column_descriptions"])["entity_colour"]          # still self-describing


def _report_of(parent, out):
    assert process(FolderSource(parent, object_mask="cell"), metrics(), ParquetSink(out), Settings(reach=0.4)) == {}
    return out


def test_merged_reports_equal_one_run(object_folder, tmp_path):
    first, second, together = tmp_path / "one", tmp_path / "two", tmp_path / "both"
    for parent, name in ((first, "cell_a"), (second, "cell_b"), (together, "cell_a"), (together, "cell_b")):
        shutil.copytree(object_folder, parent / name)
    parts = [_report_of(first, tmp_path / "a.parquet"), _report_of(second, tmp_path / "b.parquet")]
    whole, _ = read_report(_report_of(together, tmp_path / "whole.parquet"))
    merged_path = tmp_path / "merged.parquet"
    assert merge_reports(parts, merged_path) == 2
    merged, footer = read_report(merged_path)
    assert merged.equals(whole)
    assert float(footer["organella_reach"]) == 0.4          # the cap every distance in it was measured with
    stats = json.loads(footer["organella_processing_stats"])
    assert footer["organella_project_name"] == "merged" and stats["n_objects"] == 2 and set(stats["seconds_per_object"]) == {"cell_a", "cell_b"}
    assert json.loads(footer["organella_column_descriptions"])["object_volume"]
    alone = [json.loads(read_report(p)[1]["organella_processing_stats"])["resources"] for p in parts]
    cost = stats["resources"]
    assert cost["wall_s"] == max(r["wall_s"] for r in alone) and cost["runs"] == 2
    assert cost["cpu_s"] == pytest.approx(sum(r["cpu_s"] for r in alone), abs=0.002)
    assert cost["phases_s"]["sizes"] == pytest.approx(sum(r["phases_s"]["sizes"] for r in alone), abs=0.002)


def test_merge_refuses_duplicates_and_nothing(written, tmp_path):
    with pytest.raises(ValueError, match="cell_a is in both"):
        merge_reports([written, written], tmp_path / "x.parquet")
    with pytest.raises(ValueError, match="no reports"):
        merge_reports([], tmp_path / "y.parquet")


def test_descriptions_read_in_the_reports_unit():
    from organella.report.column_descriptions import descriptions_for
    assert "µm³" in descriptions_for(["volume"], unit="um")["volume"]
    said = descriptions_for(["volume", "distance"], unit="nm")
    assert "nm³" in said["volume"] and "µm" not in said["distance"] and "nm" in said["distance"]


def test_the_words_of_a_plugin_column_are_kept_when_the_report_is_rewritten(written, tmp_path):
    from organella.report.file import DESCRIPTIONS_KEY, merge_reports, read_report, recolour, write_report
    rows, footer = read_report(written)
    path = tmp_path / "plugin.parquet"
    write_report(rows.with_columns(my_count=pl.lit(1)), path, footer, extra={"my_count": "How many of something."})
    assert json.loads(read_report(path)[1][DESCRIPTIONS_KEY])["my_count"] == "How many of something."
    recolour(path, {"mito": "#d62728"})
    assert json.loads(read_report(path)[1][DESCRIPTIONS_KEY])["my_count"] == "How many of something."
    other = tmp_path / "other.parquet"
    write_report(rows.with_columns(object_id=pl.lit("other"), my_count=pl.lit(2)), other, footer, extra={"my_count": "How many of something."})
    merged = tmp_path / "merged.parquet"
    merge_reports([path, other], merged)
    assert json.loads(read_report(merged)[1][DESCRIPTIONS_KEY])["my_count"] == "How many of something."


def test_the_noun_leaves_the_quoted_row_type_value_alone():
    from organella.report.column_descriptions import descriptions_for
    text = descriptions_for(["row_type"], "cell")["row_type"]
    assert "'object'" in text and "'cell'" not in text

