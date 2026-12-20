import { isApiError } from "./errors";
import {
  createImportTranslator,
  createTranslateSearch,
  type Identifier,
  type TranslatorItemJSON,
  type ZoteroTranslateSearchApi,
} from "./zotero-api";

export let BIBTEX_TRANSLATOR_ID = "9cb70025-a888-4a29-a210-93ec52da40d4";

// Translates BibTeX text into unsaved item JSON. Does not enforce cardinality or save.
export async function translateBibTeX(bibtex: string): Promise<TranslatorItemJSON[]> {
  let translator = createImportTranslator();
  translator.setTranslator(BIBTEX_TRANSLATOR_ID);
  translator.setString(bibtex);
  return translator.translate({ libraryID: false, saveAttachments: false });
}

export type IdentifierResolution =
  | { outcome: "no_translator" }
  | { outcome: "translated"; items: TranslatorItemJSON[] }
  | { outcome: "failed"; error: unknown; failures: unknown[] };

function recordTranslatorFailures(search: ZoteroTranslateSearchApi): unknown[] {
  let failures: unknown[] = [];
  let complete = search.complete;
  if (typeof complete !== "function") {
    return failures;
  }
  search.complete = function (returnValue: boolean, error?: unknown) {
    if (!returnValue && error !== undefined && error !== null) {
      failures.push(error);
    }
    return complete.call(search, returnValue, error);
  };
  return failures;
}

// Runs Zotero's search translators for one identifier without saving. Distinguishes
// no available translator from a translation that returned items (possibly none) and
// from an actual translation failure. The failure case preserves the thrown value and
// failures captured before Zotero replaced the error (issue #71).
export async function translateIdentifier(
  identifier: Identifier,
): Promise<IdentifierResolution> {
  let search = createTranslateSearch();
  search.setIdentifier(identifier);
  let translators = await search.getTranslators();
  if (translators.length === 0) {
    return { outcome: "no_translator" };
  }
  search.setTranslator(translators);
  let failures = recordTranslatorFailures(search);
  try {
    let items = await search.translate({ libraryID: false, saveAttachments: false });
    return { outcome: "translated", items };
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    return { outcome: "failed", error, failures };
  }
}
