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

const arxivApiHosts = ["arxiv.org", "export.arxiv.org"];

function isArxivApiHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  return arxivApiHosts.some((allowed) => host === allowed || host.endsWith("." + allowed));
}

type HttpFailure = { status: number; hostname: string | null };

function httpFailureOf(error: unknown): HttpFailure | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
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
    hostname = null;
  }
  return hostname;
}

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
