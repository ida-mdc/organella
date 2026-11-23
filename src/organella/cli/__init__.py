from organella.cli.group import main
from organella.cli import cells, dry_run, process, tools  # noqa: F401  (each registers its commands on ``main``)

__all__ = ["main"]
