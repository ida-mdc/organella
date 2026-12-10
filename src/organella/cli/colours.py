"""Reading structure colours from a JSON file, for ``process`` and ``edit``."""
from __future__ import annotations

import json
import re
from pathlib import Path

import click

_HEX = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")


def colours_from_file(path: Path) -> dict[str, str]:
    """Structure colours from a JSON file ``{"mito": "#d62728"}``. Names the batch does not have are ignored.

    Structures the file does not name keep the page's palette. Raises ``ValueError`` for a bad file or a value that is not a hex colour."""
    try:
        chosen = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ValueError(f"{path} is not JSON: {error}") from error
    if not isinstance(chosen, dict):
        raise ValueError(f'{path} should hold an object like {{"mito": "#d62728"}}')
    wrong = {name: value for name, value in chosen.items() if not (isinstance(value, str) and _HEX.match(value))}
    if wrong:
        name, value = next(iter(wrong.items()))
        raise ValueError(f"{path}: {name!r} is {value!r}, which is not a colour like #d62728")
    return dict(chosen)


def read_colours(path: Path | None) -> dict[str, str]:
    """The colours of a ``--colours`` file; none without one. A bad file is a usage error."""
    try:
        return colours_from_file(path) if path else {}
    except ValueError as error:
        raise click.ClickException(str(error)) from error
