import pytest

from organella.model.settings import Settings, parse_geometry_as
from organella.cli.options import settings_from


def test_geometry_choices_parse():
    chosen = parse_geometry_as("ER=tube, Mito-Mem=mesh+skeleton ,vesicle=ellipsoid")
    assert chosen == {"er": "tube", "mito_mem": "mesh+skeleton", "vesicle": "ellipsoid"}
    settings = Settings(geometry_as=chosen)
    assert settings.forced_surface("ER") == "tube" and settings.forced_surface("mito-mem") == "mesh"
    assert settings.forced_surface("nucleus") is None


def test_skeleton_choice_by_name_or_tube():
    settings = Settings(geometry_as=parse_geometry_as("er=tube,mito=mesh+skeleton,golgi=ellipsoid"), skeletons=frozenset({"ld"}))
    assert [settings.wants_skeleton(n) for n in ("er", "mito", "golgi", "ld", "lyso")] == [True, True, False, True, False]
    assert Settings(geometry_as=parse_geometry_as("mito=skeleton")).forced_surface("mito") is None   # draws nothing different
    wild = Settings(geometry_as=parse_geometry_as("*=mesh,vesicle=ellipsoid"))
    assert wild.forced_surface("vesicle") == "ellipsoid" and wild.forced_surface("anything") == "mesh"
    assert Settings(geometry_as=parse_geometry_as("*=tube")).wants_skeleton("whatever")


@pytest.mark.parametrize("raw,message", [("mito", "NAME=KIND"), ("mito=blob", "no kind called 'blob'"), ("mito=mesh+tube", "one")])
def test_malformed_choice_is_an_error(raw, message):
    with pytest.raises(ValueError, match=message):
        parse_geometry_as(raw)


def test_settings_from_options():
    options = {
        "chunk_edge": 128, "no_clip": True, "no_contacts": False, "min_voxels": 0, "contact_max": 0.5, "contact_max_old": None, "reach_old": None, "skeletons": frozenset({"er"}),
        "max_skeleton_voxels": 500_000, "skeleton_scale": 3.0, "skeleton_const_voxels": 6.0, "skeleton_prune": 2.0,
        "geometry_as": {}, "mesh_smooth_sigma": 0.7, "mesh_step_size": 1, "mesh_target_reduction": 0.8, "mesh_level": None,
        "unit": None, "mesh_max_vertices": 0, "multires_min_vertices": 6_000, "multires_fragment_vertices": 12_000, "reach": 2.5,
    }
    given = settings_from(options, geometry=True)
    assert (given.reach, given.skeletons, given.clip_to_object_mask, given.keep_skeletons) == (2.5, frozenset({"er"}), False, True)
    # What a command lacks (the distance and statistics options, for ``mesh``) keeps its default; the rest must be there.
    plain = settings_from({**options, "no_clip": False, "skeletons": frozenset()} | {"reach": Settings.reach}, geometry=False)
    assert plain == Settings()
    with pytest.raises(KeyError):
        settings_from({}, geometry=False)
