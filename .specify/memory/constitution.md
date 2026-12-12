# zotero-local-write-api constitution

The existing repository governing sources are [AGENTS.md](../../AGENTS.md), [CONTRIBUTING.md](../../CONTRIBUTING.md), [README.md](../../README.md). Preserve their requirements and acceptance criteria.

Every authorized work unit follows the [shared native Spec Kit workflow](https://github.com/dzackgarza/ai/blob/main/spec-kit/workflows/README.md). The global policy supplies the common constitution defaults and required contribution alignment; the existing repository-specific rules govern the substantive work. The owning issue and its existing feature artifacts retain requirements, dependencies, proofs, tests and delivery evidence. No local copy of the global workflow or Frontier extension is required.

## Sources

| ID | Source | What it governs |
| --- | --- | --- |
| AG | [AGENTS.md](../../AGENTS.md) | OpenAPI contract rule, source layout, live runtime proof, launch procedure, update channel, traps, QC notes, review standard |
| RD | [README.md](../../README.md) | Product scope, endpoints, authentication, TypeScript client |
| OAS | [openapi.yaml](../../openapi.yaml), [tests/openapi-contract.test.ts](../../tests/openapi-contract.test.ts) | Request and response contract and its conformance test |
| CFG | [config.yml](../../config.yml) | Add-on identity, endpoint paths, compatibility range, file-path attachment allowlist, external-service candidate limit |
| GPT | [docs/gpt-action.md](../../docs/gpt-action.md), [src/auth.ts](../../src/auth.ts), [dev/cloudflared/](../../dev/cloudflared/) | Publishing beyond loopback; bearer token gate |
| JF | [justfile](../../justfile), [.github/workflows/](../../.github/workflows/) | Build, live proofs, release, tunnel, CI |
| ARCH | [ARCHITECTURE.md](../../ARCHITECTURE.md) | Source-derived subsystem map |
| CON | [CONTRIBUTING.md](../../CONTRIBUTING.md) | Contribution policy format |
| #12, #14-#16, #19, #20, #22, #30, #48, #68, #71-#73 | Open issues | Ledger, milestones and open defects and refactors |

## Core Principles

### Z1. Scope: write endpoints on Zotero's own local server

The add-on registers `GET /version`, `GET /openapi.yaml`, `POST /attach` and `POST /write` on Zotero's local HTTP server at `http://127.0.0.1:23119`, adding item, note, attachment, collection and tag mutations for the user library that Zotero's read-only local API lacks (RD, CFG). Zotero must be running; the add-on starts no server of its own.

### Z2. `openapi.yaml` is the single contract

Every request and response shape is defined in `openapi.yaml`; the README links to it and duplicates no schema (AG). A change to the `writeHandlers` table, to a field a handler reads, or to a response payload updates `openapi.yaml` in the same diff; `tests/openapi-contract.test.ts` checks the correspondence 1:1 and is the authority (AG). `src/generated/openapi.ts` is generated from it, committed, and checked for drift; on pushes to `main` CI validates the document, runs the breaking-change check against the base with `fail-on: WARN`, and accepts an intended breaking change only by a named line in `.github/oasdiff/{err,warn}-ignore.txt` (JF `openapi.yml`).

### Z3. Loopback is open; a published surface requires a token

With the token preference `extensions.zotero.localWriteAPI.token` unset, loopback requests need no credential; with it set, `/write` and `/attach` require `Authorization: Bearer <token>` (RD, GPT). A token is mandatory before the API is exposed beyond loopback: when `extensions.zotero.localWriteAPI.publicBaseURL` is set and no token is, every write is refused, and the tunnel recipes refuse to start (`_require-write-token`) (GPT). That refusal also blocks the in-band way to repair the preferences; recovery is the open defect #30.

### Z4. The bundle is a classic script

`bun run build` bundles `src/bootstrap.ts` into `src/bootstrap.js`, which Zotero loads as a classic script: it declares `install`, `startup`, `shutdown` and `uninstall` at top level and contains no `import` or `export` (AG). `tests/build-artifacts.test.ts` builds the XPI and proves this with `node:vm`. Build outputs (the XPI, `src/bootstrap.js`, `src/manifest.json`, `lcov.info`, `node_modules/`) are not committed (AG).

### Z5. Behavior is proved in a real Zotero

A behavior change to `src/`, an endpoint contract, packaging, manifest generation or update metadata is proved live: build the exact XPI, back up and replace the profile's installed XPI, compare SHA-256, restart Zotero with `-purgecaches` and the GUI session variables, confirm the expected version and capabilities at `/version`, then run `EXPECTED_VERSION=$(cat VERSION) just smoke-live` (AG). `smoke-live` is the canonical proof; mocks, synthetic files, helper-only tests or a bare `/version` probe never replace it (AG). A passing build or static QC is not runtime proof, and the two are reported separately (AG).

### Z6. Mutating fuzz and workflow proofs use a disposable profile

`schemathesis-fuzz-live`, `schemathesis-stateful-live`, `client-live`, `import-from-url-live` and `item-lookup-live` mutate the library they reach and run against a disposable profile (JF recipe docs). The `live.yml` workflow runs them on a self-hosted runner whose profile holds no user data, only on manual dispatch of a reviewed commit SHA, never from `pull_request_target` (JF).

### Z7. Releases are proved before they are tagged

A release bumps `VERSION` and `openapi.yaml` `info.version` together; the working-tree XPI is installed and `smoke-live` passes before tagging; the tag publishes through Actions (JF `_release`). `updates.json` is the release update channel and not a development reload mechanism (AG).

### Z8. Configuration lives in `config.yml`

The add-on ID, endpoint paths, compatibility range (`strict_min_version` 7.0, tested 8.0.1), the repository from which `build.py` derives the update URL, the directories from which a file path may be attached (`/tmp`, `/var/tmp`) and the external-service candidate limit live in `config.yml` (CFG, RD). The tunnel ingress paths must equal the configured endpoints, and `tunnel-setup` refuses otherwise (JF).

### Z9. Expose Zotero's own behavior; do not reimplement it

Where Zotero or a maintained library already performs an operation, the add-on delegates to it rather than keeping a second implementation: item merge goes to `Zotero.Items.merge` (#73), import and resolve share one source-identification pipeline (#72), request URLs are built with URL APIs rather than string concatenation (#48), and handwritten request validation and byte conversion are replaced (#12). These are open; new work does not extend the handwritten paths.

### Z10. Hooks are never bypassed

Commit and push hooks run normally; a commit is not presented as available until they pass (AG).

### Z11. Completion is judged against the original contract

Completion claims are judged against the owning issue's original requirement with its quantifiers intact; summaries, passing checks and merged PRs are not evidence (AG Review Guidelines).

### Z12. Contribution policies

A recorded class of mistake gets a policy with a category, a stable identifier, a bad contribution and its replacement (CON). None is recorded yet.

## Engineering defaults particular to this repository

### E1. Test tiers

- Offline: `bun test` over `tests/*.test.ts` (OpenAPI contract, metadata services, build artifacts; the build-artifacts test runs `build.py`), and `tests/test_live_smoke_cleanup.py` for the smoke runner's cleanup.
- Static contract: `bun run openapi:check` (lint, generated drift, dispatch conformance).
- Live: `smoke-live` against the active profile; the other `*-live` recipes against a disposable profile; `api-live` runs them all.

### E2. Feedback loop

The development feedback loop, its recipes and its timing are specified in [specs/000-feedback-loop/spec.md](../../specs/000-feedback-loop/spec.md).

## Governance

This constitution restates the repository's governing sources; where it and a cited source disagree, the source is corrected or this file is amended, and the disagreement is not left standing. The global Spec Kit workflow and its constitution defaults apply unchanged. Amendments follow semantic versioning: a principle removed or redefined is a major change, a principle added a minor change, a clarification a patch.

**Version**: 1.0.0 | **Ratified**: 2026-12-12 | **Last Amended**: 2026-12-12
