"""The registry of metrics and kinds of source, and the order a run takes the metrics in."""
import pytest

from organella.core import RowType
from organella.core.contracts import Result

BUILT_IN = ["sizes", "surface", "elongation", "position", "skeletons", "polarity", "contacts", "depth", "distances"]


def test_registry_lists_the_metrics_and_kinds_of_source(tmp_path):
    from organella.plugins.registry import metrics, open_source, source_kinds
    from organella.plugins.sources import FolderSource, StoreSource
    assert [m.NAME for m in metrics()] == BUILT_IN and [m.NAME for m in metrics(without=("distances",))] == BUILT_IN[:-1]
    with pytest.raises(ValueError, match="no metric called nothing"):
        metrics(without=("nothing",))
    assert source_kinds()[-2:] == [StoreSource, FolderSource]
    assert isinstance(open_source(tmp_path), FolderSource)


class Mine:
    NAME = "mine"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY,)
    COLUMNS = {"mine": "A number, one for every structure."}

    def measure(self, sample, settings, found):
        import polars as pl
        return {cell: Result({RowType.ENTITY: pl.DataFrame({"entity_name": list(of["stats"]), "mine": 1.0})}) for cell, of in found.items()}


def test_a_registered_metric_comes_after_the_built_in_ones_and_adds_its_columns(monkeypatch, object_folder):
    from organella.core.settings import Settings
    from organella.plugins import registry
    from organella.plugins.sources import FolderSource
    from organella.run.measure import measure
    from organella.run.prepare import prepared
    monkeypatch.setattr(registry, "registered", lambda group: [Mine] if group == registry.METRICS_GROUP else [])
    chosen = registry.metrics(without=("distances",))
    assert [m.NAME for m in chosen] == [*BUILT_IN[:-1], "mine"]
    sample = next(iter(FolderSource(object_folder.parent, object_mask="cell").samples())).open()
    settings = Settings(reach=0.4)
    entities = next(f for f in measure(prepared(sample, settings), chosen, settings) if f["row_type"][0] == "entity")
    assert entities["mine"].to_list() == [1.0] * entities.height and entities.columns.index("mine") > entities.columns.index("polar_depth")


def test_a_metric_before_what_it_needs_is_refused():
    from organella.plugins.metrics import Sizes
    from organella.run.measure import check_order
    with pytest.raises(ValueError, match="mine needs stats, which no metric before it provides"):
        check_order([Mine(), Sizes()])
    check_order([Sizes(), Mine()])


def test_a_registered_metrics_words_reach_the_report_footer(monkeypatch, object_folder, tmp_path):
    import json
    from organella.core.settings import Settings
    from organella.plugins import registry
    from organella.plugins.sources import FolderSource
    from organella.report.file import DESCRIPTIONS_KEY, read_report
    from organella.report.sink import ParquetSink
    from organella.run.process import process
    monkeypatch.setattr(registry, "registered", lambda group: [Mine] if group == registry.METRICS_GROUP else [])
    report = tmp_path / "r.parquet"
    assert process(FolderSource(object_folder.parent, object_mask="cell"), registry.metrics(without=("distances",)), ParquetSink(report),
                   Settings(reach=0.4)) == {}
    assert json.loads(read_report(report)[1][DESCRIPTIONS_KEY])["mine"] == "A number, one for every structure."
