"""``Sample``, ``Structure`` and their parts, and the words for them.

- sample: ``Sample``, one measured thing on one voxel grid. The command line and the report call it an *object*
  (``object_id``, row type "object", ``--object-noun``); with cell data it is a *cell*. ``SampleRef`` (in ``core.source``) names one before it is opened.
- structure: ``Structure``, one segmented thing in a sample (mitochondria, nucleus). Flags and report columns call it an
  *entity* (``--entities``, ``entity_name``, row type "entity").
- label structure (``Kind.LABEL``): a set of *instances*, one id each; the report has a row per instance.
- mask structure (``Kind.MASK``): one region. One mask may be the *object mask* (``--object-mask``) that bounds the object.
- cell: the name for the object when the data is cells; ``organella cells`` cuts a volume into one object folder per cell.
``Settings`` is in ``core.settings``, the source types in ``core.source``.
"""
from organella.model.core.names import normalised
from organella.model.core.rows import RowType
from organella.model.core.sample import Sample
from organella.model.core.structure import Kind, Structure
from organella.model.core.voxel import VoxelSize

__all__ = ["Kind", "RowType", "Sample", "Structure", "VoxelSize", "normalised"]
