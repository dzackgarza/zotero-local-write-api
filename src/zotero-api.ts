import { type JsonPayload } from "./responses";

export function setCollectionParentKey(
  collection: Zotero.Collection,
  parentKey: string | false,
): void {
  (collection as { parentKey: string | false }).parentKey = parentKey;
}

export function removeTagsFromUserLibrary(libraryID: number, tagIDs: number[]): Promise<void> {
  let remove = Zotero.Tags.removeFromLibrary as (
    this: typeof Zotero.Tags,
    libraryID: number,
    tagIDs: number[],
  ) => Promise<void>;
  return remove.call(Zotero.Tags, libraryID, tagIDs);
}

export type ZoteroTranslateSearchApi = {
  setIdentifier(identifier: Identifier): void;
  getTranslators(): Promise<unknown[]>;
  setTranslator(translators: unknown): void;
  complete(returnValue: boolean, error?: unknown): void;
  translate(options: {
    libraryID: number;
    collections: number[] | false;
    saveAttachments: boolean;
  }): Promise<Zotero.Item[] | false>;
  translate(options: { libraryID: false; saveAttachments: false }): Promise<TranslatorItemJSON[]>;
};
export type TranslatorItemJSON = JsonPayload & {
  itemType: string;
  title?: string;
  date?: string;
  url?: string;
  DOI?: string;
  ISBN?: string;
  creators?: CreatorJSON[];
};
export type CreatorJSON =
  | { firstName?: string | null; lastName: string; fieldMode?: 0 | 1 }
  | { name: string };
export type WebTranslatorInfo = { translatorID: string; label: string; itemType: string };
type ZoteroTranslateWebApi = {
  setDocument(doc: Document): void;
  getTranslators(): Promise<WebTranslatorInfo[]>;
  setTranslator(translator: WebTranslatorInfo): void;
  translate(options: { libraryID: false; saveAttachments: false }): Promise<TranslatorItemJSON[]>;
};
export type ZoteroItemSaverApi = {
  saveItems(
    jsonItems: TranslatorItemJSON[],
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

type ZoteroSyncRunnerApi = {
  sync(options: { background: boolean }): Promise<false | undefined>;
  readonly syncInProgress: boolean;
  delayIndefinite(): () => void;
  getAPIClient(): ZoteroAPIClient;
};
export type ZoteroTranslatorsApi = { init(): Promise<void> };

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
  getSelectedCollection(): Zotero.Collection | undefined;
};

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

export type ItemFieldsApi = {
  getID(field: string): number | false;
  getTypeFieldsFromBase(baseField: string): number[] | false;
};
type RecognizerPageContent = readonly JsonPayload[keyof JsonPayload][];
export type RecognizerData = JsonPayload & {
  pages: [number, number, RecognizerPageContent][];
  fileName?: string;
};
type PDFWorkerApi = {
  getRecognizerData(itemID: number, isPriority: boolean): Promise<RecognizerData>;
};
export function pdfWorker(): PDFWorkerApi {
  return Zotero.PDFWorker as PDFWorkerApi;
}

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

export function zoteroServicesUrl(): string {
  let config = ChromeUtils.importESModule("resource://zotero/config.mjs") as {
    ZOTERO_CONFIG: { SERVICES_URL: string };
  };
  return config.ZOTERO_CONFIG.SERVICES_URL;
}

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

type PrefFileWriter = { savePrefFile(file: null): void };
export function savePrefFile(): void {
  (Services.prefs as typeof Services.prefs & PrefFileWriter).savePrefFile(null);
}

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
