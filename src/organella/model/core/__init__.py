"""The data model every other package works on, and the words for it.

- sample: ``Sample``, one measured thing on one voxel grid. The command line and the report call it an *object*
  (``object_id``, row type "object", ``--object-noun``); with cell data it is a *cell*. ``SampleRef`` (in ``core.source``) names
  one before it is opened.
- structure: ``Structure``, one segmented thing in a sample (mitochondria, nucleus). Flags and report columns call it an
  *entity* (``--entities``, ``entity_name``, row type "entity"); both words mean the same thing.
- label structure (``Kind.LABEL``): a set of *instances*, one id each; the report has a row per instance.
- mask structure (``Kind.MASK``): one region. One mask may be the *object mask* (``--object-mask``) that bounds the
  object.
- cell: only a name for the object when the data is cells; ``organella cells`` cuts a volume into one object folder per
  cell.
"""
from organella.model.core.names import normalised
from organella.model.core.rows import RowType
from organella.model.core.sample import Sample
from organella.model.core.structure import Kind, Structure
from organella.model.core.voxel import VoxelSize

__all__ = ["Kind", "RowType", "Sample", "Structure", "VoxelSize", "normalised"]
