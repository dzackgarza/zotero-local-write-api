#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml"]
# ///
from __future__ import annotations

"""Build release artifacts for the Zotero Local Write API plugin."""

import argparse
import hashlib
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
BOOTSTRAP_PATH = SRC / "bootstrap.js"
ICONS_DIR = SRC / "icons"
UPDATES_PATH = ROOT / "updates.json"
VENDOR_PLUGINS_DIR = ROOT / "vendor" / "intake-plugins"
STAGED_PLUGINS_DIR = ROOT / "dist" / "intake-plugins"

cfg = yaml.safe_load((ROOT / "config.yml").read_text())
VERSION = (ROOT / "VERSION").read_text().strip()

ADDON_ID = cfg["addon"]["id"]
ADDON_SLUG = cfg["addon"]["slug"]
ADDON_NAME = cfg["addon"]["name"]
ADDON_AUTHOR = cfg["addon"]["author"]
ADDON_DESCRIPTION = cfg["addon"]["description"]

REPO_OWNER = cfg["repo"]["owner"]
REPO_NAME = cfg["repo"]["name"]
REPO_BRANCH = cfg["repo"]["branch"]
REPO_URL = f"https://github.com/{REPO_OWNER}/{REPO_NAME}"

STRICT_MIN_VERSION = cfg["zotero"]["strict_min_version"]
STRICT_MAX_VERSION = cfg["zotero"]["strict_max_version"]
TESTED_ZOTERO_VERSION = cfg["zotero"]["tested_version"]

ATTACH_PATH = cfg["endpoints"]["attach"]
WRITE_PATH = cfg["endpoints"]["write"]
VERSION_PATH = cfg["endpoints"]["version"]
OPENAPI_PATH = cfg["endpoints"]["openapi"]
INTAKE_PATH_PREFIX = cfg["endpoints"]["intake"]
INTAKE_SOURCES_PATH = cfg["endpoints"]["intake_sources"]
FULLTEXT_ALLOWED_DIRS = cfg["fulltext_attach"]["allowed_dirs"]
EXTERNAL_SERVICE_CANDIDATE_LIMIT = cfg["external_services"]["candidate_limit"]

UPDATE_MANIFEST_URL = (
    f"https://raw.githubusercontent.com/{REPO_OWNER}/{REPO_NAME}/{REPO_BRANCH}/updates.json"
)
XPI_FILENAME = f"{ADDON_SLUG}-{VERSION}.xpi"
XPI_URL = f"https://github.com/{REPO_OWNER}/{REPO_NAME}/releases/download/v{VERSION}/{XPI_FILENAME}"

ESBUILD_DEFINES = {
    "PLUGIN_VERSION": VERSION,
    "FULLTEXT_ATTACH_PATH": ATTACH_PATH,
    "LOCAL_WRITE_PATH": WRITE_PATH,
    "VERSION_PATH": VERSION_PATH,
    "OPENAPI_PATH": OPENAPI_PATH,
    "INTAKE_PATH_PREFIX": INTAKE_PATH_PREFIX,
    "INTAKE_SOURCES_PATH": INTAKE_SOURCES_PATH,
    "FULLTEXT_ALLOWED_DIRS": FULLTEXT_ALLOWED_DIRS,
    "EXTERNAL_SERVICE_CANDIDATE_LIMIT": EXTERNAL_SERVICE_CANDIDATE_LIMIT,
    "ADDON_ID": ADDON_ID,
    "HOMEPAGE_URL": REPO_URL,
    "UPDATE_URL": UPDATE_MANIFEST_URL,
    "STRICT_MIN_VERSION": STRICT_MIN_VERSION,
    "STRICT_MAX_VERSION": STRICT_MAX_VERSION,
    "TESTED_ZOTERO_VERSION": TESTED_ZOTERO_VERSION,
}


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.write_text(f"{json.dumps(payload, indent=2, sort_keys=True)}\n")


def build_manifest() -> dict[str, object]:
    return {
        "manifest_version": 2,
        "name": ADDON_NAME,
        "version": VERSION,
        "description": ADDON_DESCRIPTION,
        "author": ADDON_AUTHOR,
        "homepage_url": REPO_URL,
        "icons": {"48": "icons/favicon@0.5x.png", "96": "icons/favicon.png"},
        "applications": {
            "zotero": {
                "id": ADDON_ID,
                "strict_min_version": STRICT_MIN_VERSION,
                "strict_max_version": STRICT_MAX_VERSION,
                "update_url": UPDATE_MANIFEST_URL,
            }
        },
    }


_EPOCH = (2020, 1, 1, 0, 0, 0)  # fixed timestamp for deterministic builds


def _zip_entry(arcname: str) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(arcname, date_time=_EPOCH)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 0
    return info


def stage_plugins() -> None:
    """Copy the vendored plugin repo's declared files into dist/intake-plugins.

    The manifest's `files` list is the boundary between the independently
    versioned plugin repo and this XPI: an undeclared file is never bundled and
    a plugin cannot execute code that was not reviewed with it.
    """
    manifest = json.loads((VENDOR_PLUGINS_DIR / "resolver-plugins.json").read_text())
    if STAGED_PLUGINS_DIR.exists():
        shutil.rmtree(STAGED_PLUGINS_DIR)
    STAGED_PLUGINS_DIR.mkdir(parents=True)
    shutil.copy2(VENDOR_PLUGINS_DIR / "resolver-plugins.json", STAGED_PLUGINS_DIR / "resolver-plugins.json")
    for relative in manifest["files"]:
        source = VENDOR_PLUGINS_DIR / relative
        target = STAGED_PLUGINS_DIR / relative
        if not source.is_file():
            raise FileNotFoundError(f"vendored plugin file is missing: {source}")
        if not target.resolve().is_relative_to(STAGED_PLUGINS_DIR.resolve()):
            raise ValueError(f"vendored plugin file escapes dist/: {relative}")
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)


def build_xpi() -> Path:
    manifest_path = SRC / "manifest.json"
    xpi_path = ROOT / XPI_FILENAME
    with zipfile.ZipFile(xpi_path, "w", zipfile.ZIP_DEFLATED) as xpi:
        xpi.writestr(_zip_entry("manifest.json"), manifest_path.read_bytes())
        xpi.writestr(_zip_entry("bootstrap.js"), BOOTSTRAP_PATH.read_bytes())
        # Served back by the plugin at OPENAPI_PATH so a Custom GPT can import
        # the schema from the running instance.
        xpi.writestr(_zip_entry("openapi.yaml"), (ROOT / "openapi.yaml").read_bytes())
        if STAGED_PLUGINS_DIR.is_dir():
            for path in sorted(STAGED_PLUGINS_DIR.rglob("*")):
                if path.is_file():
                    relative = path.relative_to(STAGED_PLUGINS_DIR).as_posix()
                    xpi.writestr(_zip_entry(f"intake-plugins/{relative}"), path.read_bytes())
        if ICONS_DIR.is_dir():
            for icon in sorted(ICONS_DIR.iterdir()):
                if icon.is_file():
                    xpi.writestr(_zip_entry(f"icons/{icon.name}"), icon.read_bytes())
    return xpi_path


def sha256sum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_updates_manifest(xpi_hash: str) -> dict[str, object]:
    return {
        "addons": {
            ADDON_ID: {
                "updates": [
                    {
                        "version": VERSION,
                        "update_link": XPI_URL,
                        "update_hash": f"sha256:{xpi_hash}",
                        "applications": {
                            "zotero": {
                                "strict_min_version": STRICT_MIN_VERSION,
                                "strict_max_version": STRICT_MAX_VERSION,
                            }
                        },
                    }
                ]
            }
        }
    }


def remove_old_xpis() -> None:
    for old_xpi in ROOT.glob("*.xpi"):
        old_xpi.unlink()


def compile_typescript() -> None:
    defines = [
        f"--define:{name}={json.dumps(value, separators=(',', ':'))}"
        for name, value in ESBUILD_DEFINES.items()
    ]
    result = subprocess.run(
        [
            "bun",
            "run",
            "build",
            "--",
            *defines,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(f"TypeScript compilation failed:\n{result.stderr}")
    print("Compiled TypeScript")


def build(updates_path: Path = UPDATES_PATH) -> Path:
    print(f"Building {ADDON_NAME} v{VERSION}")
    print(f"Zotero compatibility: {STRICT_MIN_VERSION} – {STRICT_MAX_VERSION}")
    print(f"Tested target: Zotero {TESTED_ZOTERO_VERSION}")

    compile_typescript()
    stage_plugins()
    manifest = build_manifest()
    write_json(SRC / "manifest.json", manifest)
    remove_old_xpis()
    xpi_path = build_xpi()
    write_json(updates_path, build_updates_manifest(sha256sum(xpi_path)))

    print(f"Wrote updates.json")
    print(f"Built {xpi_path.name}")
    print(f"Update manifest URL: {UPDATE_MANIFEST_URL}")
    print(f"XPI URL: {XPI_URL}")
    return xpi_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--updates-out",
        type=Path,
        default=UPDATES_PATH,
        help="Where to write the update manifest (default: tracked updates.json). "
        "Test runs point this at a scratch path so the tracked release manifest, "
        "whose hash must match the XPI uploaded to the GitHub release, stays untouched.",
    )
    parser.add_argument(
        "--vendor-only",
        action="store_true",
        help="Only stage vendor/intake-plugins into dist/intake-plugins; build nothing.",
    )
    args = parser.parse_args()
    if args.vendor_only:
        stage_plugins()
        print(f"Staged vendored intake plugins into {STAGED_PLUGINS_DIR}")
        return
    build(args.updates_out)


if __name__ == "__main__":
    main()
