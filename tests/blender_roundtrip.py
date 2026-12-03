"""Run inside a Python that has Blender's ``bpy`` module: import a geometry file with geometry_to_blender.py, save the scene, open it again
and export every mesh object as OBJ (Blender's own axes, so nothing is turned on the way out) with a summary of the scene.

    python tests/blender_roundtrip.py GEOMETRY.parquet WORK_DIR [SCRIPT.py]

Used by tests/test_blender_script.py, which compares the exports with the geometry the file stores."""
import json
import runpy
import sys
from pathlib import Path

import bpy


def main(geometry: Path, work: Path, script: Path) -> None:
    work.mkdir(parents=True, exist_ok=True)
    blend = work / "scene.blend"
    sys.argv = ["blender", "--", str(geometry), str(blend)]
    runpy.run_path(str(script), run_name="__main__")
    bpy.ops.wm.read_factory_settings(use_empty=True)       # nothing of the import survives except the file
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    summary = []
    for obj in sorted((o for o in bpy.context.scene.objects if o.type == "MESH"), key=lambda o: o.name):
        for other in bpy.context.scene.objects:
            other.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        out = work / f"{obj.name}.obj"
        bpy.ops.wm.obj_export(filepath=str(out), export_selected_objects=True, forward_axis="Y", up_axis="Z",
                              export_normals=False, export_uv=False, export_materials=False, export_triangulated_mesh=True)
        summary.append({"name": obj.name, "collection": [c.name for c in obj.users_collection], "obj": out.name,
                        "material": obj.active_material.name if obj.active_material else None,
                        **{k: int(obj[k]) for k in obj.keys() if k.startswith("organella_n_")}})
    (work / "summary.json").write_text(json.dumps(summary))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]) if len(sys.argv) > 3 else Path(__file__).resolve().parent.parent / "geometry_to_blender.py")
