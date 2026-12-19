# Zotero Web API pain points: local write API decisions

This document records the decisions requested by [issue #20](https://github.com/dzackgarza/zotero-local-write-api/issues/20). It is a research artifact: it does not implement any endpoint and it changes no add-on behavior. No live Zotero proof is claimed for this document.

## Scope and baseline

The research question is which local API capabilities that do **not** already exist are useful for sync, backup and agent-assisted curation. The prior-art audit in [issuecomment-7064287607](https://github.com/dzackgarza/zotero-local-write-api/issues/20#issuecomment-7064287607) (ZLA20-01 to -10) establishes what already exists in the Web API, in Zotero 8.0.1's built-in local API, and in this add-on. Struck checklist items and the three #19 items are excluded from the decision set below:

| Excluded item | Why excluded |
| --- | --- |
| Hard 100-item limit per request | Cloud-only; native local reads are unpaginated (ZLA20-08). |
| No batch write endpoints | Struck as a false premise: Web API writes/deletes up to 50 objects per request (ZLA20-01). Its **residual** question about >50 batches and cross-object atomicity is decided as `ZLA20-D09`. |
| No bulk tag/collection assignment | Tags and collections are item fields and batch up to 50 in one request (ZLA20-03). Its **residual** server-side "all matching items" operation is `ZLA20-D10`. |
| Saved search results require separate execution | Native 8.0.1 executes saved searches (ZLA20-08); any further request belongs to #19. |
| No incremental sync / change log endpoint | Version-based `since`, `format=versions` and `/deleted?since=` exist (ZLA20-02). No residual question is left in the issue body. |
| Tag rename requires fetch-all-update-each; no `/tags/rename` | Both are covered by `POST /write` `rename_tag` over `Zotero.Tags.rename` (ZLA20-09). |
| No long-lived personal access tokens | Personal keys exist and OAuth keys last until revoked (ZLA20-04). |
| `bibtexKey` filter; collection plus subcollections; saved-search results; `/items/by-bibtex-keys` | These are the three #19 items. #20 comment 4 assigns their decisions to #19, not here. #19 is closed with its accepted implementation in main commit `f86659f10a1437cb1a2602515582260886e46ed6`; its body records the evidence. The later #19 comment asking #20 to decide them again does not change that ownership. |
| Push notifications (original claim) | Web API streaming already pushes library-version notifications (ZLA20-05). Its **residual** local unsynced-edit question is `ZLA20-D11`. |
| Attach PDF by path (original claim) | `/attach` already imports a host path or uploaded bytes (ZLA20-10). Its **residual** linked-file question is `ZLA20-D12`. |
| Storage quota opaque (original claim) | Upload authorization returns 413 over quota (ZLA20-06). Its **residual** preflight query is `ZLA20-D04`. |
| Limited search syntax (original "no OR" claim) | Web API supports OR/negation for types and tags (ZLA20-07). Its **residual** field-predicate question is `ZLA20-D01`. |

Version baseline: [`config.yml`](../config.yml) identifies Zotero **8.0.1** as tested (`strict_min_version: 7.0`, no maximum), and the built-in local API there is read-only. The [official Local API documentation](https://www.zotero.org/support/dev/web_api/v3/local_api) states that Zotero **10+** adds authenticated local `POST/PUT/PATCH/DELETE` for items, collections and searches, a runtime-granted local API key, `Zotero-Server-ID` preconditions and instance-local versions that are unrelated to Web API versions. Every decision below names the version it assumes; no decision assumes Zotero 10 native write semantics is interchangeable with Zotero 8's.

## Decision summary

Each in-scope item has exactly one decision. `build` means a separately filed work unit with a concrete endpoint contract; `reject` means the add-on should not gain this capability; `defer` means the research found no current consumer or unresolved safety/design questions, so the item stays open for a future request.

| ID | Item (issue bullet or residual question) | Decision | Consumer | Zotero version |
| --- | --- | --- | --- | --- |
| `ZLA20-D01` | Limited search syntax — arbitrary field predicates | defer | curation | 8.0.1 baseline; 10+ reads |
| `ZLA20-D02` | Library-wide version only — per-collection cursor | reject | sync | 8.0.1 and 10+ local versioning |
| `ZLA20-D03` | File upload separate multipart flow — inline with item create | reject | backup | 8.0.1; 10+ native upload noted |
| `ZLA20-D04` | Storage quota handling opaque — preflight quota/usage query | defer | backup | 8.0.1; 10+ native upload noted |
| `ZLA20-D05` | Optimistic locking only — conflict resolution helper | defer | sync | 8.0.1 and 10+ version semantics |
| `ZLA20-D06` | No transaction/atomic multi-item operations | defer | sync | 8.0.1; 10+ native writes noted |
| `ZLA20-D07` | OAuth flow awkward for local/desktop tools | reject | curation | 8.0.1; 10+ native auth noted |
| `ZLA20-D08` | No `/collections/tree` — full hierarchy in one call | **build** → [#74](https://github.com/dzackgarza/zotero-local-write-api/issues/74) | backup, sync | 8.0.1; 10+ native flat reads noted |
| `ZLA20-D09` | Batch writes — >50 objects and atomicity across objects | defer | sync | 8.0.1; 10+ native writes noted |
| `ZLA20-D10` | Bulk tag/collection assignment over every matching item | reject | curation | 8.0.1 |
| `ZLA20-D11` | Push notifications — local, unsynced edits | defer | sync | 8.0.1; 10+ local writes noted |
| `ZLA20-D12` | Attach by path — linked-file attachments | reject | backup | 8.0.1 |

## Decisions

### ZLA20-D01 — Arbitrary field predicates in search

- **Decision:** defer.
- **Consumer:** agent-assisted curation.
- **Zotero version assumed:** Zotero 8.0.1 (tested baseline); Zotero 10+ native reads use the same filter grammar.
- **Feasibility:** feasible with `Zotero.Search` conditions. [`src/items.ts`](../src/items.ts) `handleFindItemsByTitle` already adds one `title`/`contains` condition, and the [Zotero JavaScript API advanced searches](https://www.zotero.org/support/dev/client_coding/javascript_api#advanced_searches) documents arbitrary conditions.
- **Safety:** a generic predicate language is read-only but can be made arbitrarily expensive; `run_javascript` already offers unlimited internal access and is deliberately not a safe public query contract. A future design must allowlist fields/operators, cap conditions and nesting, and stay on the bearer-gated `/write` surface.
- **Workflow fit:** useful for curation ("find items where field X is Y") but no concrete consumer has been established beyond the single-field title lookup already shipped.
- **Priority:** medium-low; lower than the open correctness and security work.
- **Reason/evidence:** the issue's original "no OR" claim is false — the [Web API search syntax](https://www.zotero.org/support/dev/web_api/v3/basics#search_syntax) supports Boolean alternatives and negation (ZLA20-07). The genuine residual is field predicates, for which native `Zotero.Search` is the baseline; a constrained read-only request shape must be specified before building. No endpoint is commissioned by this research.

### ZLA20-D02 — Per-collection version cursor

- **Decision:** reject.
- **Consumer:** sync.
- **Zotero version assumed:** Zotero 8.0.1 Web API version model and Zotero 10+ instance-local versions.
- **Feasibility:** technically possible to compute a high-water mark over an object set, but not as a Zotero version.
- **Safety:** a second, collection-scoped cursor would have different change semantics from Zotero's version protocol (membership edits need not bump item versions), creating silent sync misses.
- **Workflow fit:** sync clients already have `?since=<version>`, `format=versions`, `/deleted?since=` (ZLA20-02) and `get_collection_items`; a per-collection cursor duplicates that protocol rather than filling a gap.
- **Priority:** low.
- **Reason/evidence:** the [syncing documentation](https://www.zotero.org/support/dev/web_api/v3/syncing#version_numbers) defines versions per library and per object, with `If-Modified-Since-Version` returning `304` for an unchanged library. The [Local API documentation](https://www.zotero.org/support/dev/web_api/v3/local_api#object_versions) adds that Zotero 10+ local versions are per instance and must be partitioned by `Zotero-Server-ID`. A new cursor would be a new protocol with an ambiguous version source; reject rather than fork sync semantics.

### ZLA20-D03 — Inline file upload with item create

- **Decision:** reject.
- **Consumer:** backup.
- **Zotero version assumed:** Zotero 8.0.1 add-on contract; Zotero 10+ native upload flow noted for compatibility only.
- **Feasibility:** possible in principle, but the add-on already has two working attachment paths.
- **Safety:** mixing binary bytes into an item metadata write would bypass the explicit host-path allowlist and `file_bytes_base64` boundary of `/attach`, and would make authorization and path policy harder to audit.
- **Workflow fit:** a backup client can create the item and call `/attach` with a host path or base64 bytes; no current consumer requires a combined request.
- **Priority:** low.
- **Reason/evidence:** ZLA20-10 and [`src/attach.ts`](../src/attach.ts) show `/attach` already imports a file by host path (within the configured directories) or uploaded bytes, with or without a parent item. The [Local API documentation](https://www.zotero.org/support/dev/web_api/v3/local_api#file_uploads) shows Zotero 10+ natively supports the three-phase upload flow locally. This residual is a convenience, not a missing capability; reject.

### ZLA20-D04 — Preflight quota or usage query

- **Decision:** defer.
- **Consumer:** backup.
- **Zotero version assumed:** Zotero 8.0.1 tested add-on; Zotero 10+ local upload noted.
- **Feasibility:** feasible only for local disk usage; remote sync quota is held by the zotero.org account, to which this add-on has no authenticated query path.
- **Safety:** reporting a local measurement as "remaining quota" would mislead clients; adding Web API credentials to a loopback add-on would expand its auth surface.
- **Workflow fit:** backup clients need failure information, which already exists as HTTP 413 on upload authorization (ZLA20-06); no concrete preflight consumer was established.
- **Priority:** low.
- **Reason/evidence:** the [file upload documentation](https://www.zotero.org/support/dev/web_api/v3/file_upload#2_get_upload_authorization) surfaces quota failure at authorization time but documents no remaining-quota endpoint. Defer until a caller with Web API authority states the required query; do not infer a quota lookup from a local file write.

### ZLA20-D05 — Conflict resolution helper for optimistic locking

- **Decision:** defer.
- **Consumer:** sync.
- **Zotero version assumed:** Zotero 8.0.1 add-on writes; Zotero 10+ local object versions are explicitly different from Web API versions.
- **Feasibility:** feasible to add a precondition or retry helper around `replace_item_json`, but conflict *resolution* requires a policy (field-level merge, last write wins, or abort).
- **Safety:** automatic resolution can overwrite agent-reviewed metadata; Zotero's 412 response is a deliberate guard, not a bug.
- **Workflow fit:** sync clients can already re-read and retry; no requested resolution policy was established in the issue.
- **Priority:** low.
- **Reason/evidence:** the [write requests](https://www.zotero.org/support/dev/web_api/v3/write_requests) and [syncing](https://www.zotero.org/support/dev/web_api/v3/syncing#if-unmodified-since-version) pages define `If-Unmodified-Since-Version` with `412/428`. The add-on's `replace_item_json` simply calls `item.fromJSON()` and `saveTx()`; a helper must specify how the caller supplies a version and how Zotero 10 local versions are partitioned before it can be built. Defer.

### ZLA20-D06 — Transactional multi-item operations

- **Decision:** defer.
- **Consumer:** sync.
- **Zotero version assumed:** Zotero 8.0.1 add-on; Zotero 10+ native writes noted.
- **Feasibility:** `Zotero.DB.executeTransaction` is available and already used by this add-on (for example `handleDeleteUnusedTags` in [`src/tags.ts`](../src/tags.ts)).
- **Safety:** an agent-invoked all-or-nothing batch can apply a bad transformation to many items at once; per-item validation and notifier effects need explicit semantics. A `dry-run` or `confirm` mode would be required before exposing it as a general write operation.
- **Workflow fit:** no current sync or backup caller requires cross-item atomicity; the per-operation write handlers already report success/failure per request.
- **Priority:** low; complex and safety-sensitive.
- **Reason/evidence:** Web API multi-object requests return individual `successful`/`unchanged`/`failed` results, not a guarantee that all objects commit together ([write requests](https://www.zotero.org/support/dev/web_api/v3/write_requests#multi-object_requests)). Defer pending a concrete atomicity contract and consumer.

### ZLA20-D07 — OAuth for local/desktop tools

- **Decision:** reject.
- **Consumer:** agent-assisted curation.
- **Zotero version assumed:** Zotero 8.0.1 token model; Zotero 10+ native local key noted.
- **Feasibility:** an OAuth-like exchange could be implemented, but it would duplicate an existing local credential.
- **Safety:** adding an OAuth flow to a loopback add-on increases the published-surface attack area and conflicts with the rule that a public endpoint requires the existing bearer token.
- **Workflow fit:** local and desktop agents set the `extensions.zotero.localWriteAPI.token` preference; the tunnel recipes require it before publishing. No caller needs a web-app redirect flow.
- **Priority:** low.
- **Reason/evidence:** ZLA20-04 and the [OAuth documentation](https://www.zotero.org/support/dev/web_api/v3/oauth) show that the historical "no long-lived keys" premise is false; personal keys and non-revoked OAuth keys are durable. The [Local API documentation](https://www.zotero.org/support/dev/web_api/v3/local_api#authorizing_writes) shows Zotero 10+ uses a separate runtime-granted local API key, not OAuth. Reject an add-on OAuth flow.

### ZLA20-D08 — Full collection hierarchy in one call

- **Decision:** **build**. Filed as [#74](https://github.com/dzackgarza/zotero-local-write-api/issues/74), with a complete endpoint contract (operation, request fields, success shape, errors, contract wiring, safety notes and acceptance criteria).
- **Consumer:** backup and sync.
- **Zotero version assumed:** Zotero 8.0.1 (tested baseline); Zotero 10+ native collection reads remain flat and are not re-exposed.
- **Feasibility:** `Zotero.Collections.getByLibrary(libraryID, true)` returns all collections, and `parentKey` supplies the hierarchy; both are already used in this repository ([`src/collections.ts`](../src/collections.ts), [`src/library.ts`](../src/library.ts)).
- **Safety:** read-only; it stays on the bearer-gated `POST /write` surface, adds no new tunnel path, and does not reuse Zotero 10 version preconditions.
- **Workflow fit:** a single nested tree serves full-library backup/export without client-side reconstruction; it is distinct from #19's `get_collection_items`, which returns items for one collection and its descendants.
- **Priority:** medium as a low-effort read-only quick win, below open correctness/security work.
- **Reason/evidence:** the native 8.0.1 `GET /collections` route serves a flat list with parent links ([`server_localAPI.js` L715–732](https://github.com/zotero/zotero/blob/8.0.1/chrome/content/zotero/xpcom/server/server_localAPI.js#L715-L732)); no native or add-on operation returns the nested hierarchy. This is the one remaining item with a concrete, safely buildable contract and a clear sync/backup consumer.

### ZLA20-D09 — Batches above 50 and atomicity across objects

- **Decision:** defer.
- **Consumer:** sync.
- **Zotero version assumed:** Zotero 8.0.1 add-on writes; Zotero 10+ native writes noted.
- **Feasibility:** add-on handlers could accept arrays and loop over them; all-or-nothing commit would need `Zotero.DB.executeTransaction` and defined notifier behavior.
- **Safety:** large agent-driven batches amplify mistakes; partial results and version preconditions must remain visible per object rather than hidden behind a single status.
- **Workflow fit:** Web API clients already send 50 objects per request and local clients call one operation at a time; no caller established a >50 requirement.
- **Priority:** low.
- **Reason/evidence:** ZLA20-01 shows the original "one request per object" premise is false; the [multi-object documentation](https://www.zotero.org/support/dev/web_api/v3/write_requests#multi-object_requests) limits requests to 50 objects and reports per-object outcomes. This residual is unresolved design work, not an endpoint to commission here. See also `ZLA20-D06`.

### ZLA20-D10 — Server-side bulk tag/collection assignment over every matching item

- **Decision:** reject.
- **Consumer:** agent-assisted curation.
- **Zotero version assumed:** Zotero 8.0.1 add-on and native API.
- **Feasibility:** feasible by combining a `Zotero.Search` with item tag/collection mutations, but the search result itself is not a stable selector across later writes.
- **Safety:** "every item matching a condition" can silently retag or re-file an unbounded set, including items added after the request; this bypasses the review granularity agents rely on.
- **Workflow fit:** existing `set_item_tags`, `add_item_tags`, `remove_item_tags`, `set_item_collections`, `add_item_to_collection` and `remove_item_from_collection` operations already serve curation per item or batch.
- **Priority:** low.
- **Reason/evidence:** ZLA20-03 establishes that tags and collections are item fields and one request updates up to 50 items. A server-side transformation over a predicate is a new, high-blast-radius mutation; no consumer was established. Reject.

### ZLA20-D11 — Notification of local, unsynced edits

- **Decision:** defer.
- **Consumer:** sync.
- **Zotero version assumed:** Zotero 8.0.1 add-on; Zotero 10+ local writes noted.
- **Feasibility:** Zotero's notifier exposes local item/collection changes internally, but exposing them requires a new event-stream or webhook surface with authorization, fan-out and reconnect semantics.
- **Safety:** a publishable push channel would reveal edit activity and must obey the existing token rule; event payloads must avoid leaking item contents.
- **Workflow fit:** cloud library-version push already exists via the [Streaming API](https://www.zotero.org/support/dev/web_api/v3/streaming_api) (ZLA20-05), and version-based sync covers recovery. No local, unsynced-edit consumer was established.
- **Priority:** low; complex.
- **Reason/evidence:** the audit explicitly distinguishes cloud notifications from local unsynced edits and leaves the local implementation open (ZLA20-05). Defer until a consumer defines event granularity and the published-surface boundary.

### ZLA20-D12 — Linked-file attachments

- **Decision:** reject.
- **Consumer:** backup.
- **Zotero version assumed:** Zotero 8.0.1 add-on.
- **Feasibility:** already available; `POST /write` `relink_attachment_file` calls `Zotero.Item.relinkAttachmentFile` with a host path.
- **Safety:** the host-path policy of `/attach` and the explicit `file_path` field keep the operation auditable; no new path source is needed.
- **Workflow fit:** `get_item_children` reports each attachment's `link_mode` and file state, so agents can distinguish stored copies from linked files without a new operation.
- **Priority:** low.
- **Reason/evidence:** ZLA20-10 covers stored-copy import; current main adds linked-file support through `relink_attachment_file` in [`src/items.ts`](../src/items.ts) and its `openapi.yaml` schema. The residual is therefore already satisfied; reject a duplicate endpoint.

## Acceptance criteria and closure evidence

The acceptance obligations of [#20](https://github.com/dzackgarza/zotero-local-write-api/issues/20) are restored here at their original scope. No struck item or #19-owned item is reclassified, and no additional endpoint is commissioned by this checklist.

- [x] **Each item that is not struck and not decided on #19 has exactly one recorded decision (build, reject or defer).** Evidence: the decision summary above has twelve rows, `ZLA20-D01` through `ZLA20-D12`, one for each remaining checklist item or residual "Remaining question". The excluded-item table separately accounts for every struck item and every #19-owned item.
- [x] **Every decision records its reason, the consumer it serves (sync, backup or curation), and the Zotero version it assumes.** Evidence: each detailed `ZLA20-D` section above carries `Decision`, `Consumer`, `Zotero version assumed`, `Feasibility`, `Safety`, `Workflow fit`, `Priority` and `Reason/evidence` fields; the summary repeats consumer and version for all twelve IDs.
- [x] **Each item is researched for feasibility, safety, workflow fit and priority (the issue's four help-wanted questions).** Evidence: the same twelve sections answer all four questions using the ZLA20-01 to -10 prior-art audit, Zotero's Web API, Local API and JavaScript API documentation, Zotero 8.0.1 source, and this repository's handlers.
- [x] **A build decision becomes its own issue with an endpoint contract.** Evidence: the only `build` decision is `ZLA20-D08` (`/collections/tree`), filed as [#74](https://github.com/dzackgarza/zotero-local-write-api/issues/74). Its body defines the bearer-gated `POST /write` `get_collections_tree` operation, its request and nested-tree success schemas, error envelope, contract wiring, safety boundary and acceptance criteria; its implementation landed at `ec60feb3c0d684f2f488fadaa1d5473fb7a821c4` with the follow-up at `053c7c6`.
- [x] **The old checklist commissions no additional endpoint; the three #19 items stay decided on #19.** Evidence: the excluded-item table above lists the `bibtexKey` filter, collection plus subcollections, saved-search results and `/items/by-bibtex-keys` as #19-owned and points to #19's closed acceptance evidence at `f86659f10a1437cb1a2602515582260886e46ed6`. Only #74 was filed from a build decision.
- [x] **The Next Steps research obligations are discharged: feasibility via Zotero source/internal API docs, concrete endpoint designs for viable items, and safety rationale for rejected/deferred items.** Evidence: the `ZLA20-D` sections cite Zotero's own documentation and Zotero 8.0.1 `server_localAPI.js`/`tags.js` source, #74 carries the only viable endpoint contract, and every reject/defer section states its safety rationale.
- [x] **Every such item now has a decision, so the issue is done.** Evidence: the twelve decision rows plus the excluded inventory cover the complete corrected checklist. Verification on the landing commit: `bun test` (72 pass, 0 fail), `bun run openapi:check` (valid document, 14 dispatch-contract tests pass, no generated-type drift), `just check` (TypeScript typecheck and commit-tier syntax check pass), and `just test-push` (no outgoing syntax errors). This is documentation-only research, so no add-on behavior changed and no live XPI/Zotero proof is required or claimed here.
