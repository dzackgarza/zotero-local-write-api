import { badRequest, conflict } from "./errors";
import type { components } from "./generated/openapi";
import {
  citationKey,
  citationKeyReadOnly,
  getUserCollectionOrThrow,
  getUserItemOrThrow,
  getUserSearchOrThrow,
  userLibraryID,
} from "./library";
import {
  normalizeStringList,
  optionalNonEmptyString,
  requireNonEmptyString,
  requireObject,
  requireString,
} from "./request-fields";
import { type JsonPayload, type RequestData, successResult } from "./responses";

export async function handleUpdateItemFields(data: RequestData) {
  let itemKey = requireNonEmptyString(data.item_key, "item_key");
  let fields = requireObject(data.fields, "fields");
  let item = await getUserItemOrThrow(itemKey);
  let json = item.toJSON();
  let merged = { ...json, ...fields };
  item.fromJSON(merged);
  await item.saveTx();
  return successResult("update_item_fields", {
    item_key: itemKey,
    field_names: Object.keys(fields).sort(),
  });
}

export async function handleReplaceItemJSON(data: RequestData) {
  let itemKey = requireNonEmptyString(data.item_key, "item_key");
  let itemJSON = requireObject(data.item_json, "item_json");
  let item = await getUserItemOrThrow(itemKey);
  item.fromJSON(itemJSON);
  await item.saveTx();
  return successResult("replace_item_json", {
    item_key: itemKey,
    item_type: item.itemType,
  });
}

async function saveChildNote(parentItem: Zotero.Item, noteText: string): Promise<Zotero.Item> {
  let noteItem = new Zotero.Item("note");
  noteItem.libraryID = parentItem.libraryID;
  noteItem.parentID = parentItem.id;
  noteItem.setNote(noteText);
  await noteItem.saveTx();
  return noteItem;
}

export async function handleAttachNote(data: RequestData) {
  let parentItemKey = requireNonEmptyString(data.parent_item_key, "parent_item_key");
  let noteText = requireString(data.note_text, "note_text");
  let parentItem = await getUserItemOrThrow(parentItemKey);
  let noteItem = await saveChildNote(parentItem, noteText);

  return successResult(
    "attach_note",
    {
      parent_item_key: parentItemKey,
      note_length: noteText.length,
      title: typeof data.title === "string" ? data.title : null,
    },
    { note_key: noteItem.key, note_id: noteItem.id },
  );
}

export async function handleUpdateNote(data: RequestData) {
  let noteKey = requireNonEmptyString(data.note_key, "note_key");
  let newContent = requireString(data.new_content, "new_content");
  let noteItem = await getUserItemOrThrow(noteKey);
  if (!noteItem.isNote()) {
    throw conflict("Item is not a note: " + noteKey);
  }
  noteItem.setNote(newContent);
  await noteItem.saveTx();

  return successResult("update_note", {
    note_key: noteKey,
    // parentKey is `false`/undefined for a top-level note with no parent item;
    // optionalNonEmptyString maps every non-key value to null.
    parent_item_key: optionalNonEmptyString(noteItem.parentKey),
    content_length: newContent.length,
  });
}

function linkURLAttachment(
  parentItem: Zotero.Item,
  url: string,
  title: string | null,
): Promise<Zotero.Item> {
  return Zotero.Attachments.linkFromURL({
    url: url,
    parentItemID: parentItem.id,
    title: title,
  });
}

export async function handleAttachURL(data: RequestData) {
  let parentItemKey = requireNonEmptyString(data.parent_item_key, "parent_item_key");
  let url = requireNonEmptyString(data.url, "url");
  let parentItem = await getUserItemOrThrow(parentItemKey);
  let title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : null;
  let attachment = await linkURLAttachment(parentItem, url, title);

  return successResult(
    "attach_url",
    {
      parent_item_key: parentItemKey,
      url: url,
      // Report the requested title, or the title Zotero auto-assigned when none was given.
      title: title === null ? attachment.getField("title") : title,
    },
    { attachment_key: attachment.key, attachment_id: attachment.id },
  );
}

export async function handleTrashItem(data: RequestData) {
  let itemKey = requireNonEmptyString(data.item_key, "item_key");
  let item = await getUserItemOrThrow(itemKey);
  item.deleted = true;
  await item.saveTx();
  return successResult("trash_item", {
    item_key: itemKey,
    item_type: item.itemType,
  });
}

export async function handleRelinkAttachmentFile(data: RequestData) {
  let attachmentKey = requireNonEmptyString(data.attachment_key, "attachment_key");
  let filePath = requireNonEmptyString(data.file_path, "file_path");
  let attachment = await getUserItemOrThrow(attachmentKey);
  if (!attachment.isAttachment()) {
    throw conflict("Item is not an attachment: " + attachmentKey);
  }
  await attachment.relinkAttachmentFile(filePath);
  return successResult("relink_attachment_file", {
    attachment_key: attachmentKey,
    file_path: filePath,
  });
}

// A syntactically fine string is not necessarily a Zotero item type. Without
// this, an unknown type reaches Zotero and surfaces as an unclassified 500
// ("Invalid item type id 'false'") rather than a 400 naming the bad input.
function requireItemType(itemType: string): string {
  let itemTypeID = Zotero.ItemTypes.getID(itemType);
  if (itemTypeID === false || itemTypeID === 0) {
    throw badRequest("Invalid item_type: " + itemType);
  }
  return itemType;
}

// The item a create_item request describes: its type, field values, tags and collections.
type NewItem = {
  itemType: string;
  fields: JsonPayload;
  tags: string[];
  collectionKeys: string[];
};

// Saves the new item in the user library; every named collection must exist first.
// itemType is a user-supplied item-type name; Zotero validates it at runtime and
// throws on an unknown type. The constructor types the name as a literal union, so
// narrow the runtime string to that union (a no-op at runtime).
async function saveNewItem(newItem: NewItem): Promise<Zotero.Item> {
  for (let collectionKey of newItem.collectionKeys) {
    await getUserCollectionOrThrow(collectionKey);
  }
  let item = new Zotero.Item(
    newItem.itemType as _ZoteroTypes.Item.ItemTypeMapping[keyof _ZoteroTypes.Item.ItemTypeMapping],
  );
  item.libraryID = userLibraryID();
  item.fromJSON({ ...item.toJSON(), ...newItem.fields });
  if (newItem.tags.length) {
    item.setTags(newItem.tags);
  }
  if (newItem.collectionKeys.length) {
    item.setCollections(newItem.collectionKeys);
  }
  await item.saveTx();
  return item;
}

// The create_item response details: what the request asked the new item to carry.
function newItemDetails(newItem: NewItem): JsonPayload {
  return {
    item_type: newItem.itemType,
    field_names: Object.keys(newItem.fields).sort(),
    tag_count: newItem.tags.length,
    collection_count: newItem.collectionKeys.length,
  };
}

export async function handleCreateItem(data: RequestData) {
  let newItem: NewItem = {
    itemType: requireItemType(requireNonEmptyString(data.item_type, "item_type")),
    fields: data.fields === undefined ? {} : requireObject(data.fields, "fields"),
    tags: data.tags === undefined ? [] : normalizeStringList(data.tags, "tags"),
    collectionKeys:
      data.collection_keys === undefined
        ? []
        : normalizeStringList(data.collection_keys, "collection_keys"),
  };
  let item = await saveNewItem(newItem);
  return successResult("create_item", newItemDetails(newItem), {
    item_key: item.key,
    item_id: item.id,
    citation_key: await citationKey(item),
  });
}

export async function handleRestoreItem(data: RequestData) {
  let itemKey = requireNonEmptyString(data.item_key, "item_key");
  let item = await getUserItemOrThrow(itemKey);
  item.deleted = false;
  await item.saveTx();
  return successResult("restore_item", {
    item_key: itemKey,
    item_type: item.itemType,
  });
}

export async function handleUpdateAttachmentTitle(data: RequestData) {
  let attachmentKey = requireNonEmptyString(data.attachment_key, "attachment_key");
  let newTitle = requireNonEmptyString(data.new_title, "new_title");
  let attachment = await getUserItemOrThrow(attachmentKey);
  if (!attachment.isAttachment()) {
    throw conflict("Item is not an attachment: " + attachmentKey);
  }
  attachment.setField("title", newTitle);
  await attachment.saveTx();
  return successResult("update_attachment_title", {
    attachment_key: attachmentKey,
    new_title: newTitle,
  });
}

type TitleMatch = components["schemas"]["TitleMatch"];
type FullItem = components["schemas"]["FullItem"];
type AttachmentChild = components["schemas"]["AttachmentChild"];
type AttachmentFile = components["schemas"]["AttachmentFile"];
type NoteChild = components["schemas"]["NoteChild"];

function titleMatch(item: Zotero.Item): TitleMatch {
  return {
    item_key: item.key,
    item_id: item.id,
    item_type: item.itemType,
    title: item.getField("title"),
    date: item.getField("date"),
  };
}

export async function fullItem(item: Zotero.Item): Promise<FullItem> {
  let raw = item.toJSON() as unknown as Record<string, unknown>;
  return {
    ...(raw as unknown as FullItem),
    citation_key: await citationKeyReadOnly(item),
  };
}

async function fullItems(items: Zotero.Item[]): Promise<FullItem[]> {
  return Promise.all(items.map(fullItem));
}

function compareItemKeys(a: Zotero.Item, b: Zotero.Item): number {
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

// Zotero's "title" condition also matches attachments and notes, whose title
// fields carry the same text; only the works themselves are answers.
export async function handleFindItemsByTitle(data: RequestData) {
  let title = requireNonEmptyString(data.title, "title");
  let search = new Zotero.Search({ libraryID: userLibraryID() });
  search.addCondition("title", "contains", title);
  let items = Zotero.Items.get(await search.search()).filter(
    (item) => item.isRegularItem() && item.isTopLevelItem() && !item.deleted,
  );
  return successResult("find_items_by_title", {
    query: title,
    match_count: items.length,
    items: items.map(titleMatch),
  });
}

// A linked URL has no file by design. Every other link mode names a file, and
// getFilePathAsync answers its path only when the file exists on disk.
async function attachmentFile(attachment: Zotero.Item): Promise<AttachmentFile> {
  if (attachment.attachmentLinkMode === Zotero.Attachments.LINK_MODE_LINKED_URL) {
    return { state: "linked_url" };
  }
  let path = await attachment.getFilePathAsync();
  if (path === false) {
    return { state: "missing" };
  }
  return { state: "on_disk", path };
}

async function attachmentChild(attachment: Zotero.Item): Promise<AttachmentChild> {
  return {
    item_key: attachment.key,
    item_id: attachment.id,
    title: attachment.getField("title"),
    child_type: "attachment",
    content_type: attachment.attachmentContentType,
    link_mode: attachment.attachmentLinkMode,
    file: await attachmentFile(attachment),
  };
}

function noteChild(note: Zotero.Item): NoteChild {
  return {
    item_key: note.key,
    item_id: note.id,
    title: note.getField("title"),
    child_type: "note",
  };
}

export async function handleGetItemChildren(data: RequestData) {
  let itemKey = requireNonEmptyString(data.item_key, "item_key");
  let parent = await getUserItemOrThrow(itemKey);
  if (!parent.isRegularItem()) {
    throw conflict("Item cannot own attachments or notes: " + itemKey);
  }
  let attachments = await Promise.all(
    Zotero.Items.get(parent.getAttachments()).map(attachmentChild),
  );
  let notes = Zotero.Items.get(parent.getNotes()).map(noteChild);
  let children: (AttachmentChild | NoteChild)[] = [...attachments, ...notes];
  return successResult("get_item_children", {
    parent_item_key: itemKey,
    child_count: children.length,
    children: children,
  });
}

function asBoolean(value: unknown, fieldName: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === undefined) {
    return true;
  }
  throw badRequest(fieldName + " must be a boolean");
}

async function itemsInCollection(collection: Zotero.Collection, recursive: boolean): Promise<Zotero.Item[]> {
  let seen = new Set<number>();
  let items: Zotero.Item[] = [];
  function addItems(collectionItems: Zotero.Item[]) {
    for (let item of collectionItems) {
      if (item.deleted || seen.has(item.id)) {
        continue;
      }
      seen.add(item.id);
      items.push(item);
    }
  }
  addItems(collection.getChildItems(false, false));
  if (recursive) {
    for (let descendant of collection.getDescendents(false, "collection", false)) {
      let descendantCollection = Zotero.Collections.getByLibraryAndKey(userLibraryID(), descendant.key);
      if (descendantCollection !== false) {
        addItems(descendantCollection.getChildItems(false, false));
      }
    }
  }
  items.sort(compareItemKeys);
  return items;
}

export async function handleGetCollectionItems(data: RequestData) {
  let collectionKey = requireNonEmptyString(data.collection_key, "collection_key");
  let includeSubcollections = asBoolean(data.include_subcollections, "include_subcollections");
  let collection = await getUserCollectionOrThrow(collectionKey);
  let items = await itemsInCollection(collection, includeSubcollections);
  return successResult("get_collection_items", {
    collection_key: collectionKey,
    collection_name: collection.name,
    include_subcollections: includeSubcollections,
    item_count: items.length,
    items: await fullItems(items),
  });
}

export async function handleGetSavedSearchItems(data: RequestData) {
  let searchKey = requireNonEmptyString(data.search_key, "search_key");
  let search = await getUserSearchOrThrow(searchKey);
  let ids = await search.search();
  let items = Zotero.Items.get(ids)
    .filter((item) => !item.deleted)
    .sort(compareItemKeys);
  return successResult("get_saved_search_items", {
    search_key: searchKey,
    search_name: search.name,
    item_count: items.length,
    items: await fullItems(items),
  });
}

export async function handleFindItemsByCitationKey(data: RequestData) {
  let citationKeyValue = requireNonEmptyString(data.citation_key, "citation_key");
  let all = await Zotero.Items.getAll(userLibraryID(), false, false, false);
  let matches: Zotero.Item[] = [];
  for (let item of all) {
    if (item.deleted) {
      continue;
    }
    let key = await citationKeyReadOnly(item);
    if (key === citationKeyValue) {
      matches.push(item);
    }
  }
  matches.sort(compareItemKeys);
  return successResult("find_items_by_citation_key", {
    citation_key: citationKeyValue,
    match_count: matches.length,
    items: await fullItems(matches),
  });
}
