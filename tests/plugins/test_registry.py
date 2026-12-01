"""The registry of measurements and kinds of source."""
import pytest


def test_registry_lists_the_measurements_and_kinds_of_source(tmp_path):
    from organella.plugins.registry import measurements, open_source, source_kinds
    from organella.plugins.sources import FolderSource, StoreSource
    assert [m.NAME for m in measurements()] == ["statistics", "distances"] and [m.NAME for m in measurements(("statistics",))] == ["statistics"]
    with pytest.raises(ValueError, match="no measurement called nothing"):
        measurements(("nothing",))
    assert source_kinds()[-2:] == [StoreSource, FolderSource]
    assert isinstance(open_source(tmp_path), FolderSource)


def test_a_registered_measurement_is_taken_by_name(monkeypatch):
    from organella.plugins import registry

    class Mine:
        NAME = "mine"

        def measure(self, sample, settings, shared):
            return {}
    monkeypatch.setattr(registry, "registered", lambda group: [Mine] if group == registry.MEASUREMENTS_GROUP else [])
    assert [m.NAME for m in registry.measurements()] == ["statistics", "distances", "mine"]
