"""The built-in metrics, one per file. Each file starts with the metric's class: its name, what it needs from the metrics before it,
what it leaves for those after, the columns it writes, and ``measure``. How it is computed follows below the class.

``BUILT_IN`` is the order a run takes them in. A metric comes after every metric whose products it needs, and the order of the
columns in the report follows it.
"""
from organella.plugins.metrics.contacts import Contacts
from organella.plugins.metrics.depth import Depth
from organella.plugins.metrics.distances import Distances
from organella.plugins.metrics.elongation import Elongation
from organella.plugins.metrics.polarity import Polarity
from organella.plugins.metrics.position import Position
from organella.plugins.metrics.sizes import Sizes
from organella.plugins.metrics.skeletons import Skeletons
from organella.plugins.metrics.surface import Surface

BUILT_IN = (Sizes, Surface, Elongation, Position, Skeletons, Polarity, Contacts, Depth, Distances)

__all__ = ["BUILT_IN", "Contacts", "Depth", "Distances", "Elongation", "Polarity", "Position", "Sizes", "Skeletons", "Surface"]
