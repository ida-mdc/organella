"""Meshes of labelled volumes as a pyramid of levels, each cut into the chunks the viewer loads.

One level is one volume at one resolution, meshed by memory chunks; each memory chunk's surface is cut into viewer chunks (tiles) as it is made,
so nothing is merged across chunks afterwards. The levels are the same volume pooled 2 x 2 x 2 each time (``pyramid``), so a coarser level is
meshed as a volume of its own, in memory chunks of the same size, which cover twice as much space.

    pyramid.py   the pooled volumes
    surface.py   the surface of one label in a chunk
    chunk.py     every label of a memory chunk, cut into the viewer chunks
    levels.py    the levels of a volume, drawn by a tree of memory chunks
"""
