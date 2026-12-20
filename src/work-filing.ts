import { type DuplicateKeys, duplicateKeysFromJSON, fileExistingItem, findExistingItem } from "./duplicates";
import { userLibraryID } from "./library";
import {
  type AttachmentFailure,
  type ImportOutcome,
  type SaveTarget,
} from "./source-results";
import { type TranslatorItemJSON, type ZoteroItemSaverApi, type ZoteroTranslateApi } from "./zotero-api";

type AttachmentMode = "download" | "ignore" | "file";

function attachmentModeOf(mode: AttachmentMode): number {
  let { ItemSaver } = Zotero.Translate as ZoteroTranslateApi;
  if (mode === "file") return ItemSaver.ATTACHMENT_MODE_FILE;
  return mode === "download" ? ItemSaver.ATTACHMENT_MODE_DOWNLOAD : ItemSaver.ATTACHMENT_MODE_IGNORE;
}

// One ItemSaver configuration path. Explicit BibTeX uses file mode; URL/identifier
// imports use download/ignore and suppress link attachments when none are requested.
export function makeItemSaver(collectionIDs: number[], mode: AttachmentMode): ZoteroItemSaverApi {
  let { ItemSaver } = Zotero.Translate as ZoteroTranslateApi;
  return new ItemSaver({
    libraryID: userLibraryID(),
    collections: collectionIDs.length ? collectionIDs : false,
    attachmentMode: attachmentModeOf(mode),
  });
}

// Zotero saves a translator's link attachments in every attachment mode
// (translate_item.js `_saveAttachment`), so a target that stores no attachments
// gets the item without them.
function itemToSave(json: TranslatorItemJSON, storeAttachments: boolean): TranslatorItemJSON {
  return storeAttachments ? json : { ...json, attachments: [] };
}

function attachmentFailure(
  attachment: { title?: string; url?: string },
  error: Error | undefined,
): AttachmentFailure {
  return {
    title: attachment.title === undefined ? null : attachment.title,
    url: attachment.url === undefined ? null : attachment.url,
    error: String(error),
  };
}

type SavedWork = Pick<ImportOutcome, "item" | "attachmentFailures">;
export type FiledWork = SavedWork & Pick<ImportOutcome, "existing">;

// Saves one item with a Zotero ItemSaver, and records each attachment that Zotero could
// not store.
export async function saveWithItemSaver(
  saver: ZoteroItemSaverApi,
  json: TranslatorItemJSON,
): Promise<SavedWork> {
  let attachmentFailures: AttachmentFailure[] = [];
  let items = await saver.saveItems([json], (attachment, progress, error) => {
    if (progress === false) {
      attachmentFailures.push(attachmentFailure(attachment, error));
    }
  });
  if (items.length !== 1) {
    throw new Error("Zotero's ItemSaver saved " + items.length + " items instead of one");
  }
  return { item: items[0], attachmentFailures };
}

// Saves a work through the connector's ItemSaver, as the target asks.
export function saveForTarget(target: SaveTarget) {
  return (json: TranslatorItemJSON): Promise<SavedWork> =>
    saveWithItemSaver(
      makeItemSaver(target.collectionIDs, target.storeAttachments ? "download" : "ignore"),
      itemToSave(json, target.storeAttachments),
    );
}

// The library holds each work as one entry. A work it holds is answered with that entry,
// which gains the collections; `save` saves any other work as a new item.
export async function fileWork(
  keys: DuplicateKeys,
  collectionIDs: number[],
  save: () => Promise<SavedWork>,
): Promise<FiledWork> {
  let existing = await findExistingItem(keys);
  if (existing) {
    await fileExistingItem(existing, collectionIDs);
    return { item: existing, existing: true, attachmentFailures: [] };
  }
  return { ...(await save()), existing: false };
}

export async function fileTranslatorWork(
  json: TranslatorItemJSON,
  collectionIDs: number[],
  save: (json: TranslatorItemJSON) => Promise<SavedWork>,
): Promise<FiledWork> {
  return fileWork(duplicateKeysFromJSON(json), collectionIDs, () => save(json));
}
