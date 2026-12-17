#!/usr/bin/env python3
"""Run one vendored identifier-to-BibTeX resolver and print its BibTeX.

This is the CLI half of the same protocol the add-on endpoint executes: the
manifest supplies an explicit command and the identifier is always the final
argv item. No shell is involved, so an identifier cannot become a second
command.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_DIR = ROOT / "vendor" / "intake-plugins"
MANIFEST_PATH = PLUGIN_DIR / "resolver-plugins.json"


def fail(message: str) -> int:
    print(f"intake: {message}", file=sys.stderr)
    return 2


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        return fail("usage: just intake <plugin> <id>")
    source, identifier = argv

    manifest = json.loads(MANIFEST_PATH.read_text())
    plugins = {plugin["id"]: plugin for plugin in manifest["plugins"]}
    plugin = plugins.get(source)
    if plugin is None:
        return fail(f"unknown plugin {source!r}; known: {', '.join(sorted(plugins))}")
    if not re.fullmatch(plugin["inputPattern"], identifier, re.IGNORECASE):
        return fail(f"{source} does not accept identifier {identifier!r}")

    command = [*plugin["command"], identifier]
    result = subprocess.run(command, cwd=PLUGIN_DIR, check=False)
    if result.returncode != 0:
        return result.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
