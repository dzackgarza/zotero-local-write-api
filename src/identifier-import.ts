import { badRequest, errorText, isApiError, notFound } from "./errors";
import { type FiledWork, fileWork, saveForTarget, saveWithItemSaver } from "./import-from-url";
import { citationKeys, userCollectionIDs, userLibraryID } from "./library";
import { normalizeStringList, requireNonEmptyString } from "./request-fields";
import { type RequestData, successResult } from "./responses";
import {
  createImportTranslator,
  createTranslateSearch,
  findIdentifiers,
  type Identifier,
  type TranslatorItemJSON,
  type ZoteroTranslateApi,
  type ZoteroTranslateSearchApi,
} from "./zotero-api";

export let BIBTEX_TRANSLATOR_ID = "9cb70025-a888-4a29-a210-93ec52da40d4";

function extractIdentifiers(raw: string): Identifier[] {
  let identifiers = findIdentifiers(raw);
  if (!identifiers.length) {
    throw badRequest("Could not parse identifier");
  }
  return identifiers;
}

// The response fields that name the imported items; the first item is the primary one.
async function importedItemsFields(items: Zotero.Item[]) {
  return {
    item_key: items[0].key,
    item_id: items[0].id,
    item_keys: items.map((item) => item.key),
    item_ids: items.map((item) => item.id),
    titles: items.map((item) => item.getField("title")),
    citation_keys: await citationKeys(items),
  };
}

// The work one BibTeX entry names, as item JSON; the translation saves nothing.
async function translateBibTeX(bibtex: string): Promise<TranslatorItemJSON> {
  let translator = createImportTranslator();
  translator.setTranslator(BIBTEX_TRANSLATOR_ID);
  translator.setString(bibtex);
  let works = await translator.translate({ libraryID: false, saveAttachments: false });
  if (works.length !== 1) {
    throw badRequest("import_bibtex takes exactly one BibTeX entry, found " + works.length);
  }
  return works[0];
}

// Zotero's own import saver (translate.js `Zotero.Translate.Import#_prepareTranslation`):
// the entry's file attachments are stored from their paths.
function saveImportedWork(collectionIDs: number[]) {
  let { ItemSaver } = Zotero.Translate as ZoteroTranslateApi;
  return (json: TranslatorItemJSON) =>
    saveWithItemSaver(
      new ItemSaver({
        libraryID: userLibraryID(),
        collections: collectionIDs.length ? collectionIDs : false,
        attachmentMode: ItemSaver.ATTACHMENT_MODE_FILE,
      }),
      json,
    );
}

export async function handleImportBibTeX(data: RequestData) {
  let bibtex = requireNonEmptyString(data.bibtex, "bibtex");
  let collectionKeys =
    data.collection_keys === undefined
      ? []
      : normalizeStringList(data.collection_keys, "collection_keys");
  let collectionIDs = await userCollectionIDs(collectionKeys);
  let filed = await fileWork(
    await translateBibTeX(bibtex),
    collectionIDs,
    saveImportedWork(collectionIDs),
  );

  return successResult(
    "import_bibtex",
    {
      item_count: 1,
      collection_keys: collectionKeys,
      translator_id: BIBTEX_TRANSLATOR_ID,
      attachment_failures: filed.attachmentFailures,
    },
    { ...(await importedItemsFields([filed.item])), existing: [filed.existing] },
  );
}

async function identifierSearch(identifier: Identifier): Promise<ZoteroTranslateSearchApi> {
  let search = createTranslateSearch();
  search.setIdentifier(identifier);
  let translators = await search.getTranslators();
  if (translators.length === 0) {
    throw notFound("No translator available for identifier: " + JSON.stringify(identifier));
  }
  search.setTranslator(translators);
  return search;
}

// The works an identifier names, as item JSON; the translation saves nothing.
async function translateIdentifier(identifier: Identifier): Promise<TranslatorItemJSON[]> {
  let search = await identifierSearch(identifier);
  let failures = recordTranslatorFailures(search);
  let works: TranslatorItemJSON[];
  try {
    works = await search.translate({ libraryID: false, saveAttachments: false });
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw identifierFailure(identifier, error, failures);
  }
  if (works.length === 0) {
    throw notFound("No item found for identifier: " + JSON.stringify(identifier));
  }
  return works;
}

// Zotero.Translate.Search#complete receives the translator's own failure and, when the
// last translator produced no item, replaces it with ERROR_NO_RESULTS before the
// translate() promise rejects (translate.js `Zotero.Translate.Search#complete`). Recording
// the failure on our own search instance keeps the genuine cause, such as an HTTP 403
// from export.arxiv.org, for the failure response. The wrapper always delegates, so an
// alternate translator is still tried exactly as before.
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

// The hosts of the arXiv API. The arXiv.org search translator requests
// https://export.arxiv.org/api/query (zotero/translators arXiv.org.js `doSearch`), and
// arxiv.org is the API's own domain. A different service can answer 403 for a URL that
// merely contains an arXiv DOI, so the origin, not the diagnostic text, decides whether
// the arXiv API refused the request.
const ARXIV_API_HOSTS = ["arxiv.org", "export.arxiv.org"];

function isArxivApiHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  return ARXIV_API_HOSTS.some((allowed) => host === allowed || host.endsWith("." + allowed));
}

// The HTTP status and request host an error carries. Zotero.HTTP's
// UnexpectedStatusException exposes its own `status` and `url` properties
// (`zotero/zotero` chrome/content/zotero/xpcom/http.js), and a translator's
// requestText() rejection passes that exception to complete(false, error).
type HttpFailure = { status: number; hostname: string | null };

function httpFailureOf(error: unknown): HttpFailure | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  // Read own property descriptors, not values: a hostile getter must not stop the failure
  // response from being rendered.
  let status = ownProperty(error, "status");
  if (typeof status !== "number") {
    return null;
  }
  return { status, hostname: hostnameOf(ownProperty(error, "url")) };
}

function ownProperty(error: object, key: string): unknown {
  let value: unknown;
  try {
    value = Object.getOwnPropertyDescriptor(error, key)?.value;
  } catch {
    // A proxy can reject the descriptor read; the failure response still renders.
    value = undefined;
  }
  return value;
}

function hostnameOf(url: unknown): string | null {
  if (typeof url !== "string" || url === "") {
    return null;
  }
  let hostname: string | null = null;
  try {
    hostname = new URL(url).hostname;
  } catch {
    // A malformed URL names no host, so it cannot attribute an arXiv refusal.
    hostname = null;
  }
  return hostname;
}

// The failure a caller sees for an identifier whose translation failed. The caught value
// is carried as-is; a captured refusal is named as such only when a genuine HTTP 403 came
// from an arXiv API host. A no-result failure, or a failure from another host, keeps the
// generic wording and its own cause.
function identifierFailure(identifier: Identifier, thrown: unknown, failures: unknown[]): Error {
  let texts: string[] = [];
  for (let value of [thrown, ...failures]) {
    let text = errorText(value);
    if (!texts.includes(text)) {
      texts.push(text);
    }
  }
  let refused = [thrown, ...failures].some((failure) => {
    let http = httpFailureOf(failure);
    return http?.status === 403 && http.hostname !== null && isArxivApiHost(http.hostname);
  });
  let target = "identifier " + JSON.stringify(identifier);
  let summary = refused
    ? "arXiv API refused " + target + " with HTTP 403"
    : "No item imported for " + target;
  return new Error(summary + ": " + texts.join("; "));
}

// Each work is filed as import_from_url files it: a work the library holds is answered
// with its entry, and any other work is saved with the attachments Zotero gets for it.
async function fileIdentifiers(
  identifiers: Identifier[],
  collectionIDs: number[],
): Promise<FiledWork[]> {
  let saveFromSearch = saveForTarget({ collectionIDs, storeAttachments: true });
  let filed: FiledWork[] = [];
  for (let identifier of identifiers) {
    for (let work of await translateIdentifier(identifier)) {
      filed.push(await fileWork(work, collectionIDs, saveFromSearch));
    }
  }
  return filed;
}

export async function handleImportByIdentifier(data: RequestData) {
  let raw = requireNonEmptyString(data.identifier, "identifier");
  let collectionKeys =
    data.collection_keys === undefined
      ? []
      : normalizeStringList(data.collection_keys, "collection_keys");
  let collections = await userCollectionIDs(collectionKeys);

  let filed = await fileIdentifiers(extractIdentifiers(raw), collections);
  let items = filed.map((work) => work.item);

  return successResult(
    "import_by_identifier",
    {
      identifier: raw,
      item_count: items.length,
      collection_keys: collectionKeys,
      attachment_failures: filed.flatMap((work) => work.attachmentFailures),
    },
    { ...(await importedItemsFields(items)), existing: filed.map((work) => work.existing) },
  );
}
