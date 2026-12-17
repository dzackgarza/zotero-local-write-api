# zotero-intake-plugins

Versioned **identifier → BibTeX** resolver scripts consumed by
`zotero-local-write-api` through `/intake/<plugin>/<id>` and `just intake <plugin> <id>`.

This directory is the vendored checkout of the independently versioned plugin
repository. It has no dependency on this add-on: every script is a standalone
program that speaks the same small protocol. `just intake-plugins-update` pulls
the upstream tree, and `just vendor-plugins` stages it into `dist/intake-plugins/`
for packaging.

## Layout

```
resolver-plugins.json      # plugin registry and bundled-file list
lib/common.mjs             # shared protocol helpers
plugins/<id>/resolve.mjs   # one executable resolver per source
plugins/<id>/package.json  # name and independent version
```

## Resolver protocol

Every resolver declared in `resolver-plugins.json` MUST:

1. receive the identifier as its **last CLI argument**;
2. write exactly one BibTeX entry to stdout on success;
3. exit `0` on success and non-zero on failure, with the diagnostic on stderr;
4. derive its network base URL from the documented `ZOTERO_INTAKE_*_BASE_URL`
   environment variable when present, so the same production script can be
   exercised against a local fixture server.

stdin is deliberately NOT used: the argv contract is unambiguous for a shell,
Python, compiled binary or Node script, and it is the one form the Zotero
endpoint executor and the CLI both implement. A plugin may accept additional
fixed arguments before the identifier (declared in `command`); the executor
always appends the identifier as the final argument.

## Adding a source

1. Add `plugins/<id>/resolve.mjs` and `plugins/<id>/package.json`.
2. Add an entry to `resolver-plugins.json` with a unique `id`, an explicit
   `command`, an `inputPattern`, a `sourceUrlTemplate` and the file paths the
   resolver imports. The add-on discovers routes from that manifest; no add-on
   source change is needed.
3. Run `bun test tests/intake-plugins.test.ts` for the generic protocol and the
   source fixtures, then `just vendor-plugins`.

The bundled sources are `zbmath`, `numdam`, `doi`, `isbn`, `arxiv` and
`crossref`. See `resolver-plugins.json` for their canonical URL templates.
