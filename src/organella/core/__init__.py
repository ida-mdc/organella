"""The vocabulary of a run: what a sample is made of, what a run is configured with, and the contracts a source and a measurement keep.
No file is read here and no array is computed. ``contracts``, ``source``, ``settings``, ``findings`` and ``columns`` are imported from their own modules;
this package exports the nouns below.

- sample: ``Sample``, one measured thing on one voxel grid. The command line and the report call it an *object*
  (``object_id``, row type "object", ``--object-noun``); with cell data it is a *cell*. ``SampleRef`` (in ``core.source``) names one before it is opened.
- structure: ``Structure``, one segmented thing in a sample (mitochondria, nucleus). Flags and report columns call it an
  *entity* (``--entities``, ``entity_name``, row type "entity").
- label structure (``Kind.LABEL``): a set of *instances*, one id each; the report has a row per instance.
- mask structure (``Kind.MASK``): one region. One mask may be the *object mask* (``--object-mask``) that bounds the object.
- cell: the name for the object when the data is cells; ``organella cells`` cuts a volume into one object folder per cell.
"""
from organella.core.rows import RowType
from organella.core.sample import Sample
from organella.core.structure import Kind, Structure, normalised
from organella.core.voxel import VoxelSize

__all__ = ["Kind", "RowType", "Sample", "Structure", "VoxelSize", "normalised"]
