# Local API Examples

This directory contains standalone examples demonstrating how combining Zotero's read-only local API (via `pyzotero`) with the `zotero-local-write-api` add-on enables powerful automated workflows entirely on your local machine.

## Prerequisites

Each script is a self-contained [PEP 723](https://peps.python.org/pep-0723/) `uv` script: its dependencies are declared in the script header and provisioned automatically.
Run any example directly with `uv`:

```bash
uv run find_item_by_bibtex.py
```

No separate install step is needed.
Ensure your Zotero is running with the `zotero-local-write-api` extension installed.

## Scripts

### 1. `live_smoke.py`

Real runtime smoke proof for the add-on itself.
It uses Zotero's built-in local API plus the add-on endpoints to:

- verify `/version`

- prove each state of the `/write` bearer gate (open, gated, published without a token) by holding the prefs that select it; Zotero restores the prior prefs after each hold

- create a real item

- attach a PDF via byte upload

- delete one tag while preserving another

- trash the temporary item

This is the required pre-release proof for `/attach` and `/write` behavior.
Run it against a real Zotero with the current working-tree XPI installed before tagging any release.

**Usage:**
```bash
uv run live_smoke.py --expected-version "$(cat ../VERSION)"
uv run live_smoke.py --expected-version "$(cat ../VERSION)" --token "$ZOTERO_WRITE_API_TOKEN"
```

`--expected-version` is required: the run fails unless `/version` reports exactly that version.
From the repo root, `EXPECTED_VERSION=$(cat VERSION) just smoke-live` runs the same proof.
Pass `--token` when the instance's token pref is set.
The script refuses to run while `publicBaseURL` is set: the open gate state accepts unauthenticated writes, and on a published instance the tunnel would expose them.

### 2. `find_item_by_bibtex.py`

A simple demonstration of searching a local Zotero library for a specific Better BibTeX citation key using the standard `pyzotero` interface.
It falls back to searching the entire library if not found in recent items.

**Usage:**
```bash
uv run find_item_by_bibtex.py [citation_key]
uv run find_item_by_bibtex.py Ale22
```

### 3. `offline_pipeline.py`

A complete offline document processing pipeline that:

1. Discovers parent items in your library missing extracted fulltext notes.

2. Identifies and reads local PDF paths directly using the native Zotero data storage (avoiding HTTP overhead for blobs).

3. Uses **`PyMuPDF`** to extract text content rapidly.

4. Generates dense vector embeddings representing the document using **`sentence-transformers`** (e.g. `all-MiniLM-L6-v2`).

5. Transmits the rich extracted text and the generated tracking tags ("embedded") back to Zotero using the `/write` API endpoints provided by this add-on.

**Usage:**
```bash
uv run offline_pipeline.py
```
*(Note: Downloading the sentence-transformers model takes a moment on the first run.)*

### Live smoke implementation notes

- The HTTP response validators are projections of the OpenAPI contract: they require every field the smoke reads and `success: true`. The attachment validators distinguish child, collection, and library-root placements. The read-back validators cover the fields used from Zotero's local API: automatic tags have type `1`; manual tags omit that field. Deleted status, parent item, and content type apply only to the corresponding item kinds.
- The smoke assigns a unique suffix to its book and BibTeX fixtures. The BibTeX fixture substitutes that suffix into the key and title to avoid import deduplication. Tag assertions compare this run's suffixed tags because installed extensions can tag new items asynchronously.
- The gate probe temporarily changes the token and public-base-URL preferences for three seconds per state. Control requests use plain `httpx.Auth()` so they do not inherit the operator's credential. If Zotero exits during the probe, restore the two preferences in the Config Editor or authenticate with the probe bearer printed by the runner.
- The request timeout accommodates uploading PDF bytes inline to the attachment endpoint.
