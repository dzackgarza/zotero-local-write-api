import { type FallbackMetadata, requireFallbackMetadata, saveFallback } from "./fallback-metadata";
import { citationKey, userCollectionIDs } from "./library";
import { adoptPdf, hasStoredPdf, storePdf } from "./pdf-recognition";
import { successResult } from "./responses";
import type { components } from "./generated/openapi";
import { requireHttpUrl, withSourceDirectory } from "./source-fetch";
import { identifySource, type IdentifiedWork, type RecognizedPdfWork } from "./source-identification";
import {
  type Attempt,
  type DownloadedSource,
  type Identification,
  type ImportOutcome,
  type SaveTarget,
  type SourceMethod,
  SourceNotIdentifiedError,
  translatorDetails,
} from "./source-results";
import { fileTranslatorWork, saveForTarget } from "./work-filing";

async function saveIdentification(
  identification: Identification & { method: SourceMethod },
  target: SaveTarget,
): Promise<ImportOutcome> {
  let filed = await fileTranslatorWork(identification.json, target.collectionIDs, saveForTarget(target));
  return { ...filed, method: identification.method, translator: identification.translator };
}

function isIdentifiedWork<T extends { message: string }>(
  identified: IdentifiedWork | { consumed: T; method: "pdf_recognition" } | null,
): identified is IdentifiedWork {
  return identified !== null && "json" in identified;
}

async function consumeRecognizedPdf(
  recognized: RecognizedPdfWork,
  target: SaveTarget,
): Promise<ImportOutcome & { message: string }> {
  let outcome = await saveIdentification(
    { ...recognized.identification, method: "pdf_recognition" },
    { ...target, storeAttachments: false },
  );
  if (target.storeAttachments && !outcome.existing) {
    await adoptPdf(recognized.attachment, outcome.item);
  }
  return { ...outcome, message: recognized.identification.message };
}

async function consumeIdentifiedWork(
  source: DownloadedSource,
  identified: IdentifiedWork,
  target: SaveTarget,
): Promise<ImportOutcome> {
  let outcome = await saveIdentification(identified, target);
  if (
    identified.method === "identifier" &&
    source.kind === "pdf" &&
    target.storeAttachments &&
    !outcome.existing &&
    !hasStoredPdf(outcome.item)
  ) {
    await storePdf(source, outcome.item.id);
  }
  return outcome;
}

// The fetched source and the item a method saved from it; both are null when the source
// is not identified and the request gives fallback metadata. A source that is neither
// HTML nor PDF is unidentified, like one that no method names; every other failure stands.
// The source (and its final URL) is retained even when its body is unsupported, so a
// caller-metadata fallback reports the URL the download answered at.
async function fetchAndIdentify(
  url: string,
  directory: string,
  fallback: FallbackMetadata | null,
  target: SaveTarget,
  attempts: Attempt[],
): Promise<{ source: DownloadedSource; outcome: ImportOutcome | null }> {
  let { source, identified } = await identifySource(url, directory, attempts, (recognized) =>
    consumeRecognizedPdf(recognized, target),
  );
  if (identified === null) {
    if (fallback === null) {
      throw source.kind === "unsupported"
        ? new SourceNotIdentifiedError(
            "Source is neither an HTML page nor a PDF (Content-Type: " + String(source.contentType) + ")",
            attempts,
            source.finalUrl,
          )
        : new SourceNotIdentifiedError("No method identified the source: " + url, attempts, source.finalUrl);
    }
    return { source, outcome: null };
  }
  if (!isIdentifiedWork(identified)) {
    return { source, outcome: identified.consumed };
  }
  return { source, outcome: await consumeIdentifiedWork(source, identified, target) };
}

// Saves the item the source identifies; a source that no method identifies is saved from
// the fallback metadata when the request gives it.
async function importSource(
  url: string,
  directory: string,
  fallback: FallbackMetadata | null,
  target: SaveTarget,
  attempts: Attempt[],
): Promise<{ source: DownloadedSource; outcome: ImportOutcome }> {
  let { source, outcome } = await fetchAndIdentify(url, directory, fallback, target, attempts);
  if (outcome !== null) {
    return { source, outcome };
  }
  if (fallback === null) {
    // fetchAndIdentify throws before returning a null outcome when there is no fallback.
    throw new SourceNotIdentifiedError("No method identified the source: " + url, attempts, source.finalUrl);
  }
  return { source, outcome: await saveFallback(url, source, fallback, target) };
}


export async function handleImportFromUrl(data: components["schemas"]["ImportFromUrlRequest"]) {
  let url = requireHttpUrl(data.url);
  let fallback =
    data.fallback_metadata === undefined ? null : requireFallbackMetadata(data.fallback_metadata);
  let collectionKeys = data.collection_keys ?? [];
  let target = { collectionIDs: await userCollectionIDs(collectionKeys), storeAttachments: data.store_attachments ?? true };

  let attempts: Attempt[] = [];
  let { source, outcome } = await withSourceDirectory((directory) =>
    importSource(url, directory, fallback, target, attempts),
  );

  return successResult(
    "import_from_url",
    importDetails(url, collectionKeys, source, outcome, attempts),
    await importedItemFields(outcome),
  );
}

// The import_from_url response details: what was asked, what was fetched, and each attempt.
function importDetails(
  url: string,
  collectionKeys: string[],
  source: DownloadedSource | null,
  outcome: ImportOutcome,
  attempts: Attempt[],
) {
  return {
    url,
    final_url: source === null ? url : source.finalUrl,
    collection_keys: collectionKeys,
    translator: translatorDetails(outcome.translator),
    attempts,
    attachment_failures: outcome.attachmentFailures,
  };
}

// The import_from_url response fields that name the saved item and how it was found.
async function importedItemFields(outcome: ImportOutcome) {
  return {
    item_key: outcome.item.key,
    item_id: outcome.item.id,
    citation_key: await citationKey(outcome.item),
    method: outcome.method,
    existing: outcome.existing,
  };
}
