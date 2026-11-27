import re


def normalised(name: str) -> str:
    """A name as two of them can be compared: one typed on the command line, one read off a file name."""
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
