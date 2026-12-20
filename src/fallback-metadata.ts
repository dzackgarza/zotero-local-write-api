import { duplicateKeysFromJSON } from "./duplicates";
import { badRequest } from "./errors";
import { userLibraryID } from "./library";
import { storePdf } from "./pdf-recognition";
import { requireNonEmptyString, requireObject, requireString } from "./request-fields";
import {
  type DownloadedSource,
  type ImportOutcome,
  type SaveTarget,
  UNRESOLVED_TAG,
} from "./source-results";
import { type TranslatorItemJSON } from "./zotero-api";
import { fileWork } from "./work-filing";

// ── fallback_metadata ───────────────────────────────────────────────
// What the caller asserts about a source that no method identifies. The item
// made from it carries UNRESOLVED_TAG, so it is citable now and reviewed later.

export type FallbackMetadata = {
  title: string;
  creators: FallbackCreator[];
  year: string;
};
// Zotero's creator JSON: an absent firstName is a creator known by surname only.
type FallbackCreator = { firstName?: string; lastName: string };

function requireFallbackCreator(creator: unknown, index: number): FallbackCreator {
  let path = "fallback_metadata.creators[" + index + "]";
  let entry = requireObject(creator, path);
  let parsed: FallbackCreator = {
    lastName: requireNonEmptyString(entry.last_name, path + ".last_name"),
  };
  if (entry.first_name !== undefined) {
    parsed.firstName = requireString(entry.first_name, path + ".first_name");
  }
  return parsed;
}

export function requireFallbackMetadata(value: unknown): FallbackMetadata {
  let fallback = requireObject(value, "fallback_metadata");
  let title = requireNonEmptyString(fallback.title, "fallback_metadata.title");
  let year = requireNonEmptyString(fallback.year, "fallback_metadata.year");
  if (!/^\d{4}$/.test(year)) {
    throw badRequest("fallback_metadata.year must be a four-digit year: " + year);
  }
  if (!Array.isArray(fallback.creators) || fallback.creators.length === 0) {
    throw badRequest("fallback_metadata.creators must name at least one creator");
  }
  let creators = fallback.creators.map(requireFallbackCreator);
  return { title, creators, year };
}

// The one work the caller's metadata describes. Both the native Item save and
// the duplicate keys are derived from this value, so the keys are exactly those
// of the item that would be saved.
type FallbackWork = TranslatorItemJSON & {
  itemType: "document";
  title: string;
  date: string;
  url: string;
  creators: { firstName?: string; lastName: string; creatorType: "author" }[];
  tags: string[];
};

function fallbackWorkData(url: string, fallback: FallbackMetadata): FallbackWork {
  return {
    itemType: "document",
    title: fallback.title,
    date: fallback.year,
    url,
    creators: fallback.creators.map((creator) => ({ ...creator, creatorType: "author" as const })),
    tags: [UNRESOLVED_TAG],
  };
}

// A new document item with the caller's metadata and UNRESOLVED_TAG.
async function saveFallbackItem(work: FallbackWork, collectionIDs: number[]): Promise<Zotero.Item> {
  let item = new Zotero.Item(work.itemType);
  item.libraryID = userLibraryID();
  item.setField("title", work.title);
  item.setField("date", work.date);
  item.setField("url", work.url);
  item.setCreators(work.creators);
  item.setTags(work.tags);
  if (collectionIDs.length) {
    item.setCollections(collectionIDs);
  }
  await item.saveTx();
  return item;
}

// The outcome for an item saved from the caller's metadata; it has no attachment failures.
function fallbackOutcome(item: Zotero.Item, existing: boolean): ImportOutcome {
  return { item, existing, method: "caller_metadata", translator: null, attachmentFailures: [] };
}

// The source as the caller describes it. A work the library holds is returned as it is. A PDF source is stored under a new item
// when the target stores attachments.
export async function saveFallback(
  url: string,
  source: DownloadedSource | null,
  fallback: FallbackMetadata,
  target: SaveTarget,
): Promise<ImportOutcome> {
  let work = fallbackWorkData(url, fallback);
  let filed = await fileWork(duplicateKeysFromJSON(work), target.collectionIDs, async () => {
    let item = await saveFallbackItem(work, target.collectionIDs);
    if (target.storeAttachments && source !== null && source.kind === "pdf") {
      await storePdf(source, item.id);
    }
    return { item, attachmentFailures: [] };
  });
  return fallbackOutcome(filed.item, filed.existing);
}
