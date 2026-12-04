import { type JsonPayload } from "./responses";

// Single source of truth for the places where zotero-types under-models fields that
// Zotero accepts at runtime. Each helper owns exactly one runtime-contract widening so
// the rest of the file reads cleanly typed instead of scattering casts.

// Zotero accepts `false` for Collection.parentKey to detach a collection from its
// parent, but zotero-types models the field as `string`. This is the single owned site
// that writes that runtime contract; callers go through it instead of casting.
export function setCollectionParentKey(
  collection: Zotero.Collection,
  parentKey: string | false,
): void {
  (collection as { parentKey: string | false }).parentKey = parentKey;
}

// Tags.js guards `if (onProgress)` and `if (types)`, so both are optional at runtime;
// zotero-types incorrectly marks them required. This is the single owned site that calls
// removeFromLibrary against its real two-argument contract.
export function removeTagsFromUserLibrary(libraryID: number, tagIDs: number[]): Promise<void> {
  let remove = Zotero.Tags.removeFromLibrary as (
    this: typeof Zotero.Tags,
    libraryID: number,
    tagIDs: number[],
  ) => Promise<void>;
  // Call through Zotero.Tags: removeFromLibrary uses `this` internally (it
  // reaches this.getColors), so invoking the extracted reference unbound throws
  // "this.getColors is not a function" at runtime.
  return remove.call(Zotero.Tags, libraryID, tagIDs);
}

// Zotero.Translate.Search and Zotero.Translate.Import are under-modeled.
export type ZoteroTranslateSearchApi = {
  setIdentifier(identifier: Identifier): void;
  getTranslators(): Promise<unknown[]>;
  setTranslator(translators: unknown): void;
  // Zotero.Translate.Search#complete is called with the translator's own failure before
  // it replaces that failure with ERROR_NO_RESULTS when no translator produced an item
  // (translate.js `Zotero.Translate.Search#complete`). Keeping the instance method
  // reachable is the translation-boundary hook that preserves the real cause.
  complete(returnValue: boolean, error?: unknown): void;
  translate(options: {
    libraryID: number;
    collections: number[] | false;
    saveAttachments: boolean;
  }): Promise<Zotero.Item[] | false>;
  // With `libraryID: false` a translation saves nothing and resolves the
  // translator's item JSON instead (translate.js `_prepareTranslation`).
  translate(options: { libraryID: false; saveAttachments: false }): Promise<TranslatorItemJSON[]>;
};
// Item JSON as a Zotero translator emits it (translate.js `_itemDone`). Only the
// fields this add-on reads are named; the rest pass through to the ItemSaver.
export type TranslatorItemJSON = JsonPayload & {
  itemType: string;
  title?: string;
  date?: string;
  url?: string;
  DOI?: string;
  ISBN?: string;
  creators?: CreatorJSON[];
};
// A creator of Zotero's item JSON: a two-field name, whose absent or null firstName is
// a surname only, or a single-field name. A translator writes a single-field name as
// its lastName with fieldMode 1 and firstName null, which `cleanData` reads as `name`
// (creators.js `cleanData`).
export type CreatorJSON =
  | { firstName?: string | null; lastName: string; fieldMode?: 0 | 1 }
  | { name: string };
// A detected web translator, as Zotero.Translate.Web#getTranslators resolves it.
// itemType is detectWeb's answer: an item type, or "multiple" for a choice of
// items (translate.js `complete`, detect state).
export type WebTranslatorInfo = { translatorID: string; label: string; itemType: string };
type ZoteroTranslateWebApi = {
  setDocument(doc: Document): void;
  getTranslators(): Promise<WebTranslatorInfo[]>;
  setTranslator(translator: WebTranslatorInfo): void;
  translate(options: { libraryID: false; saveAttachments: false }): Promise<TranslatorItemJSON[]>;
};
// Models translation/translate_item.js: the saver the translators themselves
// use to turn item JSON into saved items inside one transaction.
export type ZoteroItemSaverApi = {
  saveItems(
    jsonItems: TranslatorItemJSON[],
    // Called with progress `false` and the error when an attachment fails.
    attachmentCallback: (
      attachment: { title?: string; url?: string },
      progress: number | false,
      error?: Error,
    ) => void,
  ): Promise<Zotero.Item[]>;
};
type ZoteroItemSaverConstructor = new (options: {
  libraryID: number;
  collections: number[] | false;
  attachmentMode: number;
}) => ZoteroItemSaverApi;
// zotero-types declares Zotero.Translate as `any`, so it cannot be narrowed by
// declaration merging. This is the named shape every Zotero.Translate use asserts.
// Models zotero/zotero chrome/content/zotero/xpcom/translation/translate.js.
export type ZoteroTranslateApi = {
  Search: new () => ZoteroTranslateSearchApi;
  Import: new () => ImportTranslator;
  Web: new () => ZoteroTranslateWebApi;
  ItemSaver: ZoteroItemSaverConstructor & {
    ATTACHMENT_MODE_IGNORE: number;
    ATTACHMENT_MODE_DOWNLOAD: number;
    ATTACHMENT_MODE_FILE: number;
  };
};
export function createTranslateSearch(): ZoteroTranslateSearchApi {
  let TranslateSearch = (Zotero.Translate as ZoteroTranslateApi).Search;
  return new TranslateSearch();
}

// Zotero.Sync.Runner is under-modeled for the foreground sync call. sync() answers false
// when it cancels the sync before it runs, and undefined otherwise; it reports sync errors
// in Zotero's sync status, not to the caller (syncRunner.js `_sync`). delayIndefinite()
// makes every sync that starts wait before it reads or writes data, until the returned
// function is called; syncInProgress is true from the start of a sync to its end.
type ZoteroSyncRunnerApi = {
  sync(options: { background: boolean }): Promise<false | undefined>;
  readonly syncInProgress: boolean;
  delayIndefinite(): () => void;
  getAPIClient(): ZoteroAPIClient;
};
// zotero-types declares Zotero.Translators as `any`; same reason as ZoteroTranslateApi.
// Models zotero/zotero chrome/content/zotero/xpcom/translation/translators.js: init()
// without options waits for the schema update, then answers the running or finished
// initialization, as quickCopy.js uses it.
export type ZoteroTranslatorsApi = { init(): Promise<void> };

// zotero-types declares Zotero.Sync as `any`; same reason as ZoteroTranslateApi.
// Models zotero/zotero chrome/content/zotero/xpcom/sync/syncRunner.js.
type ZoteroSyncApi = { Runner?: ZoteroSyncRunnerApi } | undefined;
export function getSyncRunner(): ZoteroSyncRunnerApi | null {
  let sync = Zotero.Sync as ZoteroSyncApi;
  let runner = sync && sync.Runner;
  if (!runner || typeof runner.sync !== "function") {
    return null;
  }
  return runner;
}
export type Identifier = Record<string, string>;
type ImportTranslator = {
  setTranslator(translatorId: string): void;
  setString(input: string): void;
  translate(options: { libraryID: false; saveAttachments: false }): Promise<TranslatorItemJSON[]>;
};
export type ActiveZoteroPane = {
  // Undefined when the selected row is not a collection (observed at runtime).
  getSelectedCollection(): Zotero.Collection | undefined;
};

// Zotero.Utilities.extractIdentifiers finds every DOI, ISBN, arXiv ID and PMID in
// free text; zotero-types does not declare it.
export function findIdentifiers(text: string): Identifier[] {
  let utilities = Zotero.Utilities as typeof Zotero.Utilities & {
    extractIdentifiers(identifier: string): Identifier[];
  };
  return utilities.extractIdentifiers(text);
}

export function createImportTranslator(): ImportTranslator {
  let translateApi = Zotero.Translate as ZoteroTranslateApi;
  return new translateApi.Import();
}

// zotero-types declares Zotero.ItemFields as `any`.
// Models zotero/zotero chrome/content/zotero/xpcom/data/itemFields.js.
export type ItemFieldsApi = {
  getID(field: string): number | false;
  // False when no item type maps a field to the base field.
  getTypeFieldsFromBase(baseField: string): number[] | false;
};
// The text of a PDF as Zotero's PDF worker extracts it for the recognizer service
// (pdfWorker/manager.js `getRecognizerData`). Each page is its width, its height and its
// content, nested arrays of words and positions that only the service reads.
type RecognizerPageContent = readonly JsonPayload[keyof JsonPayload][];
export type RecognizerData = JsonPayload & {
  pages: [number, number, RecognizerPageContent][];
  fileName?: string;
};
// zotero-types declares Zotero.PDFWorker as `any`.
// Models zotero/zotero chrome/content/zotero/xpcom/pdfWorker/manager.js.
type PDFWorkerApi = {
  getRecognizerData(itemID: number, isPriority: boolean): Promise<RecognizerData>;
};
export function pdfWorker(): PDFWorkerApi {
  return Zotero.PDFWorker as PDFWorkerApi;
}

// The client of Zotero's own web services (sync/syncAPIClient.js `makeRequest`): it
// rejects with a Zotero.HTTP exception when the service answers with a status outside
// successCodes or cannot be reached.
type ZoteroAPIClient = {
  makeRequest(
    method: "POST",
    url: string,
    options: {
      successCodes: number[];
      headers: Record<string, string>;
      body: string;
      noAPIKey: boolean;
      responseType: "json";
    },
  ): Promise<XMLHttpRequest>;
};

// The base URL of Zotero's web services, from chrome/content/zotero/config.mjs.
// ChromeUtils.importESModule is typed `any`; this is its one use.
export function zoteroServicesUrl(): string {
  let config = ChromeUtils.importESModule("resource://zotero/config.mjs") as {
    ZOTERO_CONFIG: { SERVICES_URL: string };
  };
  return config.ZOTERO_CONFIG.SERVICES_URL;
}

// zotero-types models the attachment rename calls with the signatures of Zotero 6, and
// omits the rest. Models zotero/zotero chrome/content/zotero/xpcom/attachments.js and
// data/item.js as of Zotero 8.
type AttachmentRenameApi = {
  shouldAutoRenameAttachment(attachment: Zotero.Item): boolean;
  getFileBaseNameFromItem(item: Zotero.Item, options: { attachmentTitle: string }): string;
  getCorrectFileExtension(attachment: Zotero.Item): string;
};
type RenamableAttachment = {
  renameAttachmentFile(
    newName: string,
    options: { overwrite: boolean; unique: boolean },
  ): Promise<boolean | -1 | -2>;
  setAutoAttachmentTitle(): void;
};
export function attachmentRenaming(): AttachmentRenameApi {
  return Zotero.Attachments as typeof Zotero.Attachments & AttachmentRenameApi;
}
export function renamableAttachment(attachment: Zotero.Item): RenamableAttachment {
  return attachment as Zotero.Item & RenamableAttachment;
}

// Gecko writes preferences to prefs.js only at a clean quit or on request, so a pref set
// before a process stop is lost. savePrefFile(null) writes the profile's prefs.js
// (modules/libpref/nsIPrefService.idl); the generated Gecko types omit the null.
type PrefFileWriter = { savePrefFile(file: null): void };
export function savePrefFile(): void {
  (Services.prefs as typeof Services.prefs & PrefFileWriter).savePrefFile(null);
}

// zotero-types omits the Zotero.HTTP exception constructors. Models zotero/zotero
// chrome/content/zotero/xpcom/http.js: request() rejects with one of these when the source
// answers with a failure status, cannot be reached, times out, or fails a certificate check.
type ZoteroHttpFailureApi = {
  UnexpectedStatusException: new (...args: never[]) => Error;
  BrowserOfflineException: new (...args: never[]) => Error;
  TimeoutException: new (...args: never[]) => Error;
  SecurityException: new (...args: never[]) => Error;
};

export function isHttpFailure(error: unknown): error is Error {
  let http = Zotero.HTTP as typeof Zotero.HTTP & ZoteroHttpFailureApi;
  return (
    error instanceof http.UnexpectedStatusException ||
    error instanceof http.BrowserOfflineException ||
    error instanceof http.TimeoutException ||
    error instanceof http.SecurityException
  );
}

export function createTranslateWeb(page: Document): ZoteroTranslateWebApi {
  let translateApi = Zotero.Translate as ZoteroTranslateApi;
  let translate = new translateApi.Web();
  translate.setDocument(page);
  return translate;
}
