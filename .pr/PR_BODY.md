## Summary

Closes #71.

A failed `/write` request could serialize without an `error` field, and an `import_by_identifier` failure that came from an arXiv API refusal did not say so. This branch fixes both requirements.

### Non-empty failure envelope

- `src/write.ts` treats the caught value as `unknown` and renders it with `errorText`, so the `error` field is always present and non-empty.
- `src/errors.ts` renders `Error` messages, non-empty strings, `null`/`undefined`, empty-message `Error`s, arbitrary objects (JSON, then `toString`), cyclic values, and hostile objects whose getters/prototype/`toString` throw, without making the error renderer itself throw.
- `ApiError` status and `SourceNotIdentifiedError` details/attempts/remediation are preserved.
- `openapi.yaml` now constrains `ErrorResponse.error` to `NonBlankString` through a direct `$ref`, so the published contract carries the `\S` pattern without an `allOf` wrapper that oasdiff would misread as a type change.

### arXiv refusal cause

- `src/identifier-import.ts` captures the translator's genuine failure before `Zotero.Translate.Search#complete` replaces it with `No items returned from any translator`, then still delegates so alternate translators are tried exactly as before.
- A refusal is attributed to arXiv only when the captured failure carries numeric status `403` **and** its structured request URL host matches `arxiv.org`/`export.arxiv.org` on a label boundary. A 403 from another host (for example `api.crossref.org` with an arXiv DOI in the URL) or a lookalike host (`evil-arxiv.org`) is reported with its own cause, not attributed to arXiv.
- A genuine no-result answer is not turned into a fabricated refusal.

## Runtime proof

The behavior change was proven against a real local Zotero 8.0.1 instance, not only a package build.

- Built `local-write-api-3.11.2.xpi` with `just build`.
- Installed that exact file into the profile extension path and verified the hashes match:
  - built: `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`
  - installed: `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`
- Restarted Zotero with `-purgecaches`; `GET /version` reported `version: 3.11.2` and the expected capabilities (`write`, `import_by_identifier`, `run_javascript`, `translators_ready: true`, …).
- `EXPECTED_VERSION=3.11.2 just smoke-live` passed (`success: true`).
- `just write-error-live` passed 6/6 against the installed add-on: ordinary `Error`, string, `null`, `undefined`, empty-message `Error`, non-`Error` object, plus a 400 `ApiError`; each asserted HTTP 500/400, `success: false`, and a non-empty string `error`.
- `just identifier-failures-live` passed 5/5 against the installed add-on:
  - forced arXiv-host HTTP 403 → `arXiv API refused … HTTP 403`, and the original `No items returned from any translator` value is still carried;
  - `api.crossref.org` 403 whose URL contains an arXiv DOI → not attributed to arXiv;
  - `evil-arxiv.org` 403 → not attributed to arXiv;
  - empty arXiv feed → `No item imported` with no refusal/403 claim;
  - real `arXiv:1111.3209` import succeeded.
- The installed arXiv translator was the real `arXiv.org` translator (`translatorID ecddda2e-4fc6-4aea-9f17-ef3b56d7377a`, version 2026-05-19, `doSearch` requests `https://export.arxiv.org/api/query`), so the failure cases crossed the production translator/`Zotero.HTTP` boundary; only the network response was supplied.
- The live failure cases run against an isolated disposable Zotero profile. Any item a failure case unexpectedly creates is recorded for cleanup before the assertion, pre-existing items are never touched, and a post-run library query confirmed no leftover item or scratch collection. The shared HTTP client is restored in `finally` and by an idempotent `afterAll`; a post-run check found no stub globals and a real `Zotero.HTTP.request` to `export.arxiv.org` returned 200.

Static verification: `bun test` (38 pass), `bun run typecheck`, `bun run openapi:check` (exit 0), and `just check` all pass.

### Re-verified at the current branch HEAD

- `just build` reproduced the XPI with sha256 `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`; the installed profile XPI is byte-identical.
- Zotero was restarted with `-purgecaches`; `GET /version` returned `3.11.2` with `translators_ready: true` and the expected capabilities. The served `/openapi.yaml` carries `ErrorResponse.error` as `NonBlankString`.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`.
- `just write-error-live` passed 6/6 and `just identifier-failures-live` passed 5/5 against the installed add-on.
- Direct public `/write` probes produced:
  - forced arXiv host 403 → `arXiv API refused … HTTP 403`, carrying the original `No items returned from any translator`;
  - `api.crossref.org` 403 whose URL contains an arXiv DOI → `No item imported … status code 403`, not attributed to arXiv;
  - empty arXiv feed → `No item imported`, no refusal claim;
  - a thrown string → `error: "plain string failure"`, a thrown `null` → `error: "null"`, both HTTP 500 with `success: false`.
- Post-run `run_javascript` found no stub globals; a real `Zotero.HTTP.request` to `export.arxiv.org` returned 200, and `find_items_by_title` for the imported title returned 0 matches.

### Final re-run on a disposable Zotero 10.0.10 profile (2026-12-07)

- `just build` again produced `local-write-api-3.11.2.xpi` with sha256 `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`.
- That exact XPI was installed into a fresh disposable profile and Zotero 10.0.10 started with `-purgecaches`; `GET /version` reported `3.11.2`, `translators_ready: true`, and the expected capabilities.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`.
- `just write-error-live` passed 6/6 (55 assertions) and `just identifier-failures-live` passed 5/5 (25 assertions) against the installed add-on.
- After the run, `run_javascript` reported no `__lwStub`/`__lwOriginalHttpRequest` globals and an unpatched `Zotero.HTTP.request`; `find_items_by_title` found no leftover imported or smoke item.
- Re-executed independently at HEAD `580b6df` on a fresh Zotero 10.0.10 profile: the built and installed XPI hashes both equal `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`; `GET /version` returned `3.11.2` with `translators_ready: true`; `smoke-live` returned `success: true`; `write-error-live` passed 6/6 (55 assertions); `identifier-failures-live` passed 5/5 (25 assertions); the post-run stub check, real arXiv request (HTTP 200), and `find_items_by_title` cleanup check all passed.
- Re-executed again at HEAD `57ded8e` on a fresh disposable Zotero 10.0.10 profile: the build and installed XPI hashes are both `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`; `GET /version` returned `3.11.2` with `translators_ready: true`; `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`; `just write-error-live` passed 6/6 (55 assertions); `just identifier-failures-live` passed 5/5 (25 assertions). Direct public `/write` probes returned arXiv-host 403 → `arXiv API refused … HTTP 403`, `api.crossref.org` 403 → `No item imported … status code 403`, lookalike `evil-arxiv.org` 403 → `No item imported … status code 403`, empty arXiv feed → `No item imported … No items returned from any translator`, thrown string → `error: "plain string failure"`, and thrown `null` → `error: "null"`. The installed translator was `arXiv.org` (`ecddda2e-4fc6-4aea-9f17-ef3b56d7377a`, last updated `2026-05-19`) whose `doSearch` requests `https://export.arxiv.org/api/query`. After the probes, no `__lwStub`/`__lwOriginalHttpRequest` globals remained, `Zotero.HTTP.request` was the original function, and a real request to `export.arxiv.org` returned HTTP 200.
- Re-verified on a clean checkout at the current branch head: `just build` wrote `local-write-api-3.11.2.xpi` with sha256 `335ce05311f621b720fd93135157eb8535892828b5c935e91a78e6bf7ed7e014`, the same bytes as the installed artifact above; `bun run typecheck` exited 0; `bun test` passed 38/38; `just check` exited 0; `bun run openapi:check` exited 0 (`openapi:lint`, generated-type check, and 16/16 contract tests). `oasdiff validate --fail-on WARN` and `oasdiff breaking --fail-on WARN` (with the repo's `.github/oasdiff` ignore files) both exited 0; the only diff is a response `pattern` addition on `error`, and no new ignore entry is needed. The branch is clean and up to date with `origin/main`.
- Re-ran the complete runtime proof at HEAD `1f208eb` on a fresh disposable Zotero 10.0.10 profile (Xvfb, `-purgecaches`) with the XPI built from that head: `just build` wrote sha256 `66c4652ef4f8d0c22a9ff24d347282666abfe353f30847bfcb738451a6a4af31`, and the profile extension XPI matched that hash exactly. (`bootstrap.js` embeds the build machine's `node_modules` path in bundler comments, so the artifact hash is environment-specific; in this run the built and installed files are byte-identical.) `GET /version` returned `3.11.2` with `translators_ready: true` and the expected capabilities (`write`, `import_by_identifier`, `run_javascript`, …); `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`; `just write-error-live` passed 6/6 (55 assertions); `just identifier-failures-live` passed 5/5 (25 assertions); the served `/openapi.yaml` declares `ErrorResponse.error` as the direct `$ref` `NonBlankString` with `pattern: \S`; a post-run check found no `__lwStub`/`__lwOriginalHttpRequest` globals and no leftover item from either suite.

### Self-restoring HTTP stub (current HEAD, 2026-12-08)

- `tests/live/identifier-failures.live.ts` scopes its HTTP wrapper to the exact `export.arxiv.org` hostname and installs a watchdog that restores `Zotero.HTTP.request` after a bounded delay even if the test client dies before its `finally`. The explicit restore remains the fast path; the watchdog guarantees shared Zotero state cannot stay replaced.
- `just identifier-failures-live` passed 6/6 (27 assertions) against the installed add-on, including a new case that installs the wrapper, deliberately abandons it without an explicit restore, waits for the watchdog, and observes Zotero's own client back in place.
- A post-run `run_javascript` probe found no `__lwStub`, `__lwStubWatchdog` or `__lwOriginalHttpRequest` globals, and a real `Zotero.HTTP.request` to `export.arxiv.org` returned HTTP 200.
- `just write-error-live` passed 6/6 (55 assertions) and `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true` on the same instance. The built and installed XPI both equal `66c4652ef4f8d0c22a9ff24d347282666abfe353f30847bfcb738451a6a4af31`; this change is test-only, so the add-on bundle is unchanged from the proven `1f208eb` build.

### Re-verified at current HEAD `8087150` (2026-12-08)

- `git diff --stat 1d782b0..8087150` shows only `.pr/PR_BODY.md`, so the add-on source is identical to the proven `1d782b0` build.
- The running Zotero instance has the XPI installed at `/tmp/opencode/ztprofile/extensions/local-write-api@dzackgarza.com.xpi` with sha256 `66c4652ef4f8d0c22a9ff24d347282666abfe353f30847bfcb738451a6a4af31`.
- `GET /version` returned `version: 3.11.2`, `healthy: true`, `translators_ready: true`, and capabilities including `write`, `import_by_identifier`, `run_javascript`, `import_bibtex`, and `openapi_spec`.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`.
- `just write-error-live` passed 6/6 (55 assertions); `just identifier-failures-live` passed 6/6 (27 assertions) against the installed add-on.
- Static: `bun run typecheck` exit 0; `bun test` 38 pass / 0 fail; `bun run openapi:check` exit 0 with 16/16 contract tests.
- The served `/openapi.yaml` declares `ErrorResponse.error` as the direct `$ref` `NonBlankString` with `pattern: \S`.

### Independent live reproduction from the release tarball (2026-12-08, HEAD `1d782b0`)

- Downloaded the official Zotero 10.0.10 Linux release tarball and started it under Xvfb with a fresh `-profile` and `-datadir`; installed the XPI built from this HEAD at `extensions/local-write-api@dzackgarza.com.xpi` in that profile.
- `just build` wrote `local-write-api-3.11.2.xpi` with sha256 `66c4652ef4f8d0c22a9ff24d347282666abfe353f30847bfcb738451a6a4af31`; the installed profile copy has the same sha256.
- `GET /version` returned `3.11.2`, `healthy: true`, `translators_ready: true`, and the expected capabilities including `write`, `import_by_identifier` and `run_javascript`.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`.
- `just write-error-live` passed 6/6 (55 assertions): ordinary `Error`, non-empty string, `null`/`undefined`, empty-message `Error`, non-`Error` object, and a 400 `ApiError`.
- `just identifier-failures-live` passed 6/6 (27 assertions): forced arXiv 403 reports `arXiv API refused … HTTP 403` and keeps `No items returned from any translator`; a crossref-host 403 and an `evil-arxiv.org` 403 are not attributed to arXiv; an empty feed is not turned into a refusal; an abandoned stub self-restores; a real `arXiv:1111.3209` import succeeds.
- Direct public `/write` probes on the same instance: invalid operation → HTTP 400 `error: "Unsupported operation: nope"`; unknown `arXiv:2401.99999` → HTTP 500 `error: "No item imported for identifier {\"arXiv\":\"2401.99999\"}: No items returned from any translator"`; `run_javascript` throwing a string → HTTP 500 `error: "plain string failure"`.
- Post-run `run_javascript` reported no `__lwStub`, `__lwStubWatchdog` or `__lwOriginalHttpRequest` globals and an unpatched `Zotero.HTTP.request`; `find_items_by_title` for the imported title returned 0 matches.
- The served `/openapi.yaml` declares `ErrorResponse.error` as the direct `$ref` `NonBlankString` with `pattern: \S`.
- This entry is a docs-only change to this body; the add-on bundle hash above is unchanged by it.

### Re-verified at current HEAD `d427757` (2026-12-08)

- `git diff --stat 1d782b0..d427757` shows only `.pr/PR_BODY.md`, so the add-on source is identical to the proven `1d782b0` build.
- `just build` wrote `local-write-api-3.11.2.xpi` with sha256 `66c4652ef4f8d0c22a9ff24d347282666abfe353f30847bfcb738451a6a4af31`.
- That exact XPI is installed in a disposable Zotero 10.0.10 profile at `/tmp/opencode/zotero/lw-proof-disposable/extensions/local-write-api@dzackgarza.com.xpi`; the built and installed files have the same sha256.
- `GET /version` returned `version: 3.11.2`, `healthy: true`, `translators_ready: true`, and the expected capabilities including `write`, `import_by_identifier`, `run_javascript`, `import_bibtex`, and `openapi_spec`.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`.
- `just write-error-live` passed 6/6 (55 assertions).
- `just identifier-failures-live` passed 6/6 (27 assertions), including the self-restoring stub case.
- A post-run `run_javascript` probe found no `__lwStub`, `__lwStubWatchdog` or `__lwOriginalHttpRequest` globals and an unpatched `Zotero.HTTP.request`.
- Static: `bun run typecheck` exit 0; `bun test` 38 pass / 0 fail; `bun run openapi:contract` 16 pass / 0 fail; `bun run openapi:lint` valid with one pre-existing warning.

### Re-verified after rebasing onto `origin/main` (2026-12-16)

- Rebased `itree/71` onto `origin/main` at `e321a16`. The duplicated source and test commits were detected as already upstream; the only tree differences were this proof body and `src/generated/openapi.ts`. The generated file was restored byte-for-byte from `origin/main`, which carries the formatted generator output; no source or test behavior differs from `main`.
- Static checks on the rebased revision: `just check` exited 0 (`bun tsc --noEmit` plus commit-tier syntax), `bun test tests/` passed 39/39, `bun run openapi:contract` passed 16/16, and `bun run openapi:lint` reported a valid document with one pre-existing `SourceNotIdentifiedResponse` warning. `bun run openapi:check-generated` could not run here because the shared Biome config pins schema 2.6.4 while the installed CLI is 2.6.11; restoring main's generated file avoids introducing any generated drift.
- `just build` produced `local-write-api-3.11.2.xpi` with sha256 `7f0418148c3c0cb75f3e63c072b6f9c3248395f7e78c85ae72449dcb5a20dffe`. That exact XPI was installed at `/tmp/opencode/zotero/zotero/lw-71-rebased-disposable/extensions/local-write-api@dzackgarza.com.xpi`; built and installed hashes matched byte-for-byte.
- Zotero 10.0.10 (official Linux tarball, disposable profile, Xvfb, `-new-instance -purgecaches`) reported `version: 3.11.2`, `healthy: true`, `translators_ready: true`, and capabilities including `write`, `import_by_identifier`, `run_javascript`, `import_bibtex` and `openapi_spec`.
- `EXPECTED_VERSION=3.11.2 just smoke-live` returned `success: true`. `just write-error-live` passed 6/6 (55 assertions) and `just identifier-failures-live` passed 6/6 (27 assertions) against the installed add-on.
- Direct public probes after the suites threw a string → HTTP 500 with `error: "plain string failure"`; threw `null` → HTTP 500 with `error: "null"`; an unknown `arXiv:2401.99999` → HTTP 500 with `error: "No item imported for identifier ...: No items returned from any translator"`. The served `/openapi.yaml` declares `ErrorResponse.error` as `$ref: '#/components/schemas/NonBlankString'` with `pattern: \S`.
- Post-run checks found no `__lwStub`, `__lwStubWatchdog` or `__lwOriginalHttpRequest` globals, a real `Zotero.HTTP.request` to `export.arxiv.org` returned HTTP 200, and `find_items_by_title` for "Shifted Symplectic Structures" returned 0 matches.

## Honest scope note

The original December 2 request is not reproduced, and this branch does not claim the installed translator received a 403 on that date. The proof establishes current behavior: a genuine arXiv-host HTTP 403 is reported accurately, a no-result response is not misreported as a refusal, and a different-origin failure is never attributed to arXiv.

Closes #71
