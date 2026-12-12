# Feature Specification: Development feedback loop

**Feature Branch**: `000-feedback-loop`
**Created**: 2026-12-12
**Status**: Draft (records the measured current state; unmet requirements are marked)
**Input**: Global Spec Kit constitution defaults (feedback-loop spec, test tiers,
feedback cadence, timing history) applied to this repository's `justfile`,
`package.json` and workflows.

This is the one specification of how a change to zotero-local-write-api is
exercised while it is being made, and the only one that states timing.

## Current state (measured at 67d6589)

| Recipe | Visibility | What it runs |
| --- | --- | --- |
| `test-file file case=""` | public | `ai-test-focus --runner bun --file <file> [--case <case>]` |
| `typecheck` | private | `bun tsc --noEmit` |
| `check` | private | `typecheck`, then `test-commit` |
| `openapi-check` | private | `bun run openapi:check`: Redocly lint, generated-type drift, dispatch conformance |
| `build` | private | `uv run build.py` into a temporary `updates.json`: compiles TypeScript and builds the XPI |
| `test-commit` | private | central `bun.just test-commit`: syntax checks of staged files |
| `test-push` | private | central `bun.just test-push`: syntax checks of outgoing files |
| `test-ci` | private | central `bun.just test-ci`: Bun tests, Biome, ESLint (nonblocking diagnostics unless `QC_ENFORCEMENT=all`) |
| `install-live` | private | builds, installs the XPI into the active profile, restarts Zotero |
| `smoke-live` | private | `examples/live_smoke.py` against the running Zotero (mutating, cleans up) |
| `schemathesis-fuzz-live`, `schemathesis-stateful-live`, `client-live`, `import-from-url-live`, `item-lookup-live`, `api-live` | private | mutating live proofs for a disposable profile |

`bun test` collects `tests/build-artifacts.test.ts`,
`tests/metadata-services.test.ts` and `tests/openapi-contract.test.ts`; the
`tests/live/*.live.ts` files are not collected and run only through their
recipes.

Workflows: `openapi.yml` runs on pushes to `main` and on pull requests (smoke
runner cleanup test, OpenAPI lint, drift, contract, typecheck, `bun test`, and
the oasdiff validation and breaking-change check); `live.yml` runs the live
proofs on a self-hosted disposable profile on manual dispatch of a reviewed
SHA; `release.yml` builds and publishes tagged releases.

## User Scenarios & Testing

### User Story 1 - Exercise one behavior while editing (Priority: P1)

A contributor changing one handler or the contract runs the file that covers
it and gets a pass/fail answer with a log, without a running Zotero.

**Independent Test**: `just test-file tests/openapi-contract.test.ts` runs the
dispatch-conformance test alone.

**Acceptance Scenarios**:

1. **Given** installed dependencies, **When** the contributor runs
   `just test-file <file> [case]`, **Then** only that file or case runs and
   the result and log location are reported.
2. **Given** a focused run, **When** it exceeds the shared focused bound,
   **Then** it is stopped and reported as a timeout.

### User Story 2 - Hooks gate only what is leaving (Priority: P1)

**Independent Test**: stage a TypeScript file with a syntax error and run
`just test-commit`; the commit tier rejects it naming the file.

### User Story 3 - Runtime behavior is proved in Zotero (Priority: P1)

**Independent Test**: after `just install-live`,
`EXPECTED_VERSION=$(cat VERSION) just smoke-live` passes against the
installed XPI.

## Requirements

- **FR-001**: A public focused recipe MUST run one file or case through the
  shared focused runner. *Current state: met (`test-file`).*
- **FR-002**: Offline tests MUST NOT need a running Zotero or the network.
  *Current state: met for the collected `tests/*.test.ts`;
  `tests/build-artifacts.test.ts` runs `build.py` through `uv`, so its
  focused run includes a build.*
- **FR-003**: `test-commit` and `test-push` MUST check only staged and
  outgoing files and MUST NOT install, build or run the suite. *Current state:
  met.*
- **FR-004**: The static contract and offline suite MUST run in CI on every
  push to `main`. *Current state: met (`openapi.yml`).*
- **FR-005**: Live proofs MUST stay out of focused runs, hooks and push CI;
  mutating proofs other than `smoke-live` MUST target a disposable profile.
  *Current state: met (recipe docs; `live.yml` on a disposable self-hosted
  runner, manual dispatch only).*
- **FR-006**: Timing history of focused runs and hooks MUST be kept where the
  global default says it ships with the repository. *Current state: not met;
  the shared runner keeps logs and hook timing under the Git common directory,
  out of Git. The conflict between the global default and the central
  implementation is
  [dzackgarza/ai#84](https://github.com/dzackgarza/ai/issues/84).*

## Success Criteria

- **SC-001**: Any one offline test file or case runs with a single public
  command, without Zotero.
- **SC-002**: No hook runs the suite, a build or an install.
- **SC-003**: Every push to `main` runs the static contract and offline
  suite.

## Assumptions

- The live proofs need a running Zotero 7 or later with the add-on installed;
  their cost is not part of the focused loop.
