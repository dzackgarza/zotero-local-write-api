# Feature Specification: Write failure envelope and identifier-import failure cause

**Feature Branch**: `071-write-failure-envelope`
**Created**: 2026-12-16
**Status**: Implemented on `main`; installed-XPI proof pending (issue #71)
**Input**: Issue #71, "import_by_identifier failure returns HTTP 500 with no error
message", requirements ZLWA-071-ENVELOPE-01 and ZLWA-071-CAUSE-01.

## Requirements

### ZLWA-071-ENVELOPE-01: every failed write answers a diagnostic

- Every failure response from `/write` is parseable JSON with `success: false` and a
  non-blank string `error` that carries the value the handler threw.
- This holds for an ordinary `Error`, an `Error` with an empty message, a string,
  `null`, `undefined`, an arbitrary object, a cyclic object, and a value whose getters,
  `toJSON()`, `toString()` or prototype lookup throw. Rendering the failure never throws.
- `ApiError` statuses are kept; any other thrown value answers 500.
- `SourceNotIdentifiedError` keeps its `attempts` detail.
- `ErrorResponse.error` in `openapi.yaml` is declared non-blank.

### ZLWA-071-CAUSE-01: an arXiv refusal is named only when the arXiv API refused

- A failure is reported as an arXiv API refusal only when the captured HTTP error has
  status 403 and a request URL whose host is `arxiv.org`, `export.arxiv.org`, or another
  subdomain of `arxiv.org` matched on a label boundary.
- A 403 from another host is not an arXiv refusal, even when its URL contains an arXiv
  DOI (for example a Crossref or DOI-resolver URL). A lookalike host that merely contains
  the arXiv domain is not one either.
- A no-result failure keeps the generic wording and its own cause.
- The 2026-12-02 failure in the issue stays unattributed.

## Design

### Error rendering (`src/errors.ts`, `src/write.ts`)

- Expected request, lookup and precondition failures are `ApiError`s with an HTTP status,
  so the endpoint's catch boundary answers that status instead of 500.
- `errorText` derives the diagnostic from an unknown thrown value. Zotero's translation
  framework calls `complete(false, error)` with whatever the translator threw, and
  `Zotero.Translate.Search#complete` can replace it with a string, so reading
  `error.message` alone loses the value. The order is:
  1. a non-empty `message` of an `Error` or `Error`-like object;
  2. for an `Error` with no message, its class name;
  3. the value's JSON form (the most informative rendering of an arbitrary object; an
     empty string renders as `""`);
  4. the value's own `toString()`, called directly, because `String()` rejects objects
     that would fall back to `Object`'s default conversion.
  Each step is guarded: a cyclic value or throwing `toJSON()` has no JSON form, and a
  throwing getter, `toString()` or prototype lookup moves on to the next step.
- The status of a thrown value is read under a guard. `instanceof` reads the prototype,
  which a hostile object or proxy can make throw; such a value is not an `ApiError` and
  answers 500.
- `runWrite` reads `data.operation` inside the `try`. On a `null` body that read throws;
  outside the `try` it left the error unrendered and the request hung instead of
  answering 400. An absent operation is labelled explicitly in the failure envelope.
- The failure envelope of an unidentified source also carries its attempts.
- One handler per `/write` operation; `openapi.yaml`'s `WriteRequest` names the same
  operations, and `tests/openapi-contract.test.ts` checks that each schema's operation
  const has a handler and that every `data.<field>` a handler reads is a schema property.
- Exhaustive switches over a union end in the TypeScript handbook's `never` check
  (Narrowing, "Exhaustiveness checking").

### Capturing the translator's own failure (`src/identifier-import.ts`)

- `Zotero.Translate.Search#complete` receives the translator's failure and, when the last
  translator produced no item, replaces it with `ERROR_NO_RESULTS` before `translate()`
  rejects (`translate.js` `Zotero.Translate.Search#complete`). The add-on wraps
  `complete` on its own search instance and records the first failure value, so the
  genuine cause (such as an HTTP 403 from `export.arxiv.org`) reaches the response. The
  wrapper always delegates, so an alternate translator is still tried exactly as before.
- The arXiv.org search translator requests `https://export.arxiv.org/api/query`
  (zotero/translators `arXiv.org.js` `doSearch`). Because another service can answer 403
  for a URL that merely contains an arXiv DOI, the request origin, not the diagnostic
  text, decides whether the arXiv API refused.
- `Zotero.HTTP.UnexpectedStatusException` exposes `status` and `url` as own properties
  (`zotero/zotero` `chrome/content/zotero/xpcom/http.js`); its prototype is
  `Object.create(Error.prototype)`, so it is `Error`-like, not an `Error` subclass. The
  status and host are read through own property descriptors, so a hostile getter or a
  proxy that rejects the descriptor read cannot stop the response from rendering. A
  malformed URL names no host and cannot attribute an arXiv refusal.
- The caught value is carried as-is in every case; a captured refusal is named only under
  ZLWA-071-CAUSE-01.
- Each identified work is filed as `import_from_url` files it: a work the library already
  holds answers with its entry; any other work is saved with the attachments Zotero gets
  for it. The response's item fields name the imported items, the first being primary.
- BibTeX import translates with `libraryID: false`, which saves nothing and resolves the
  translator's item JSON (`translate.js` `_prepareTranslation`); file attachments named by
  the entry are then stored from their paths, as Zotero's own import saver does.

### Typed Zotero boundaries (`src/zotero-api.ts`)

`zotero-types` declares `Zotero.Translate`, `Zotero.Translators`, `Zotero.Sync`,
`Zotero.ItemFields` and `Zotero.PDFWorker` as `any`, and under-models other fields that
Zotero accepts at runtime. Each widening lives in one named helper or interface so the
rest of the code is typed without scattered casts:

- `Collection.parentKey` accepts `false` to detach a collection from its parent.
- `Zotero.Tags.removeFromLibrary` takes optional `onProgress` and `types` (`Tags.js`
  guards both) and is called through `Zotero.Tags`, because it uses `this.getColors`.
- `Zotero.Translate.Search`/`Import`, item JSON as a translator emits it (`_itemDone`),
  creators (two-field names, or single-field names written as `lastName` with
  `fieldMode: 1`, which `cleanData` reads as `name`), detected web translators
  (`itemType` is `detectWeb`'s answer or `"multiple"`), and the translators' `ItemSaver`
  (`translation/translate_item.js`), whose attachment callback receives progress `false`
  and the error when an attachment fails.
- `Zotero.Translators.init()` without options waits for the schema update and answers
  the running or finished initialization, as `quickCopy.js` uses it.
- `Zotero.Sync.Runner`: `sync()` answers `false` when it cancels before running and
  `undefined` otherwise, reporting errors in Zotero's sync status
  (`syncRunner.js` `_sync`); `delayIndefinite()` holds every starting sync until its
  returned function is called; `syncInProgress` spans a sync. The foreground sync call
  resolves once the sync engine has run.
- `Zotero.Utilities.extractIdentifiers` finds DOIs, ISBNs, arXiv IDs and PMIDs in text.
- `Zotero.ItemFields` answers `false` when no item type maps a field to the base field.
- `Zotero.PDFWorker` recognizer data: per page, width, height and nested word arrays that
  only the recognizer service reads (`pdfWorker/manager.js` `getRecognizerData`).
- Zotero's web-service client (`sync/syncAPIClient.js` `makeRequest`) rejects with a
  `Zotero.HTTP` exception outside `successCodes` or when unreachable; the base URL comes
  from `chrome/content/zotero/config.mjs`; `ChromeUtils.importESModule` has one use.
- Attachment rename calls are modelled as of Zotero 8 (`attachments.js`, `data/item.js`).
- `savePrefFile(null)` writes the profile's `prefs.js`, because Gecko otherwise writes
  preferences only at a clean quit (`modules/libpref/nsIPrefService.idl`).
- The `Zotero.HTTP` exception constructors (`http.js`) for failure status, unreachable
  host, timeout and certificate failure.
- The selected collection is `undefined` when the selected row is not a collection.
- `run_javascript` is a single-user debug endpoint that evaluates code in the add-on's
  privileged scope with `Zotero` in scope and `await` supported.

## Verification

### Unit (`bun test`, no Zotero)

- `tests/write-error-response.test.ts`: runs bodies through the real write dispatch with
  the build-time constants and Zotero's debug logger defined explicitly, and asserts the
  failure envelope for each thrown value class in ZLWA-071-ENVELOPE-01, thrown from a
  `run_javascript` handler so it crosses the production catch boundary as a translator's
  rejection does.
- `tests/identifier-import-failures.test.ts`: runs the real `import_by_identifier`
  handler against a Zotero stand-in whose Search follows the order of
  `Zotero.Translate.Search#complete`. Cases: an arXiv API 403 is named and still carries
  the replacement value; a DOI resolver's or `api.crossref.org` 403 whose URL contains the
  arXiv DOI is not; a lookalike host is not; a no-result failure keeps the generic
  wording; only the alternate-translator path translates a second time.
- `tests/openapi-contract.test.ts`: dispatch conformance as above, plus the non-blank
  `ErrorResponse.error`.

### Live (installed XPI, disposable profile; `just api-live`)

- `just identifier-failures-live` (`tests/live/identifier-failures.live.ts`): installs a
  test wrapper over the arXiv HTTP response with a self-restoring watchdog, then checks
  that an arXiv API refusal is reported with the rejected value carried, that a 403 from
  another host is not attributed to arXiv, and that an unknown arXiv ID (an empty atom
  feed, not an HTTP error) is a no-result failure. Items a regression creates are
  recorded for cleanup; items already in the library are never recorded. A final case
  leaves the wrapper installed and checks that the watchdog alone restores Zotero's
  client.
- `just write-error-live` (`tests/live/write-error-envelope.live.ts`): throws each value
  class from the production write handler and asserts the failure envelope.

## Status

- Unit tier, typecheck, OpenAPI contract and generated-type drift pass on the landed
  revision (2026-12-16).
- The installed-XPI proof and the live recipes above have not run on the landed revision;
  they need a machine with Zotero and a disposable profile (`live.yml`, environment
  `zotero-live`).
