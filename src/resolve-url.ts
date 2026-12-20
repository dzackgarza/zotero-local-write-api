import { type JsonPayload, successResult } from "./responses";
import type { components } from "./generated/openapi";
import { requireHttpUrl, withSourceDirectory } from "./source-fetch";
import { identifySource, type IdentifiedWork, type RecognizedPdfWork } from "./source-identification";
import {
  type Attempt,
  type DownloadedSource,
  type Identification,
  type SourceMethod,
  SourceNotIdentifiedError,
  translatorDetails,
} from "./source-results";
import { type TranslatorItemJSON, type WebTranslatorInfo } from "./zotero-api";

// ── resolve_url ─────────────────────────────────────────────────────
// import_from_url without the save: the same fetch and the same methods in the
// same order, answered with the identified work as CSL-JSON.

// Zotero.Utilities.Item.itemToCSLJSON accepts translator item JSON; zotero-types does not declare it.
// Models zotero/utilities utilities_item.js `itemToCSLJSON`.
type CslItem = JsonPayload & { type: string };
type ItemUtilitiesApi = { itemToCSLJSON(item: TranslatorItemJSON): CslItem };
type Resolution = {
  csl: CslItem;
  itemType: string;
  method: SourceMethod;
  translator: WebTranslatorInfo | null;
};

function itemToCsl(item: TranslatorItemJSON): CslItem {
  let utilities = Zotero.Utilities as typeof Zotero.Utilities & { Item: ItemUtilitiesApi };
  return utilities.Item.itemToCSLJSON(item);
}

function resolveIdentification(identification: IdentifiedWork): Resolution {
  return {
    csl: itemToCsl(identification.json),
    itemType: identification.json.itemType,
    method: identification.method,
    translator: identification.translator,
  };
}

function resolveRecognized(recognized: RecognizedPdfWork): Identification & { message: string } {
  return { ...recognized.identification, message: recognized.identification.message };
}

function isIdentifiedWork<T extends { message: string }>(
  identified: IdentifiedWork | { consumed: T; method: "pdf_recognition" } | null,
): identified is IdentifiedWork {
  return identified !== null && "json" in identified;
}

function noIdentificationError(url: string, source: DownloadedSource, attempts: Attempt[]): SourceNotIdentifiedError {
  if (source.kind === "unsupported") {
    return new SourceNotIdentifiedError(
      "Source is neither an HTML page nor a PDF (Content-Type: " + String(source.contentType) + ")",
      attempts,
      source.finalUrl,
    );
  }
  return new SourceNotIdentifiedError("No method identified the source: " + url, attempts, source.finalUrl);
}

export async function handleResolveUrl(data: components["schemas"]["ResolveUrlRequest"]) {
  let url = requireHttpUrl(data.url);
  let attempts: Attempt[] = [];
  let { source, resolution } = await withSourceDirectory(async (directory) => {
    let { source, identified } = await identifySource(url, directory, attempts, async (recognized) =>
      resolveRecognized(recognized),
    );
    if (identified === null) {
      throw noIdentificationError(url, source, attempts);
    }
    if (!isIdentifiedWork(identified)) {
      return { source, resolution: resolveIdentification({ ...identified.consumed, method: "pdf_recognition" }) };
    }
    return { source, resolution: resolveIdentification(identified) };
  });

  return successResult(
    "resolve_url",
    {
      url,
      final_url: source.finalUrl,
      translator: translatorDetails(resolution.translator),
      attempts,
    },
    { method: resolution.method, item_type: resolution.itemType, csl: resolution.csl },
  );
}
