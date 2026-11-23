from __future__ import annotations

import logging

import click


@click.group()
def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
