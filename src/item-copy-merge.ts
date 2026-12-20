import { conflict } from "./errors";
import {
  cloneChildAttachmentToParent,
  copyStoredAttachmentFiles,
  getUserItemOrThrow,
} from "./library";
import { successResult } from "./responses";
import type { components } from "./generated/openapi";
import { type TagEntry } from "./tags";

export async function handleCopyItem(data: components["schemas"]["CopyItemRequest"]) {
  let itemKey = data.item_key;
  let original = await getUserItemOrThrow(itemKey);
  let newItem = original.clone(original.libraryID, {
    includeCollections: true,
  });
  if (newItem.isRegularItem()) {
    let currentTitle = newItem.getField("title");
    if (currentTitle) {
      newItem.setField("title", currentTitle + " (copy)");
    }
  }
  // saveTx() returns number | boolean in zotero-types; for a new item it is always the numeric ID
  let newItemID = (await newItem.saveTx()) as number;
  let newItemKey = newItem.key;
  let copiedNotes = 0;
  let copiedAttachments = 0;

  if (original.isAttachment()) {
    await copyStoredAttachmentFiles(original, newItem);
  }

  if (original.isRegularItem()) {
    let noteIDs = original.getNotes(true);
    for (let note of Zotero.Items.get(noteIDs)) {
      let newNote = note.clone(original.libraryID);
      newNote.parentID = newItemID;
      await newNote.saveTx();
      copiedNotes++;
    }

    let attachmentIDs = original.getAttachments(true);
    for (let attachment of Zotero.Items.get(attachmentIDs)) {
      await cloneChildAttachmentToParent(attachment, newItemID);
      copiedAttachments++;
    }
  }

  return successResult(
    "copy_item",
    {
      item_key: itemKey,
      copied_note_count: copiedNotes,
      copied_attachment_count: copiedAttachments,
    },
    {
      new_key: newItemKey,
      new_item_key: newItemKey,
    },
  );
}

type RelationMap = Record<string, string[] | undefined>;

function countAddedTagNames(sourceItem: Zotero.Item, targetItem: Zotero.Item): number {
  let targetNames = new Set((targetItem.getTags() as TagEntry[]).map((tag) => tag.tag));
  let added = 0;
  for (let tag of sourceItem.getTags() as TagEntry[]) {
    if (!targetNames.has(tag.tag)) {
      targetNames.add(tag.tag);
      added++;
    }
  }
  return added;
}

function countTransferredRelations(sourceItem: Zotero.Item, targetItem: Zotero.Item): number {
  let targetRelations = targetItem.getRelations() as RelationMap;
  let targetUri = Zotero.URI.getItemURI(targetItem);
  let added = 0;
  for (let [predicate, sourceValues] of Object.entries(sourceItem.getRelations() as RelationMap)) {
    if (sourceValues === undefined) {
      continue;
    }
    let existingValues = targetRelations[predicate];
    if (existingValues === undefined) {
      existingValues = [];
    }
    let seen = new Set(existingValues);
    for (let value of sourceValues) {
      if (value === targetUri || seen.has(value)) {
        continue;
      }
      seen.add(value);
      added++;
    }
  }
  return added;
}

function countSourceChildren(item: Zotero.Item): { attachments: number; notes: number } {
  return {
    attachments: item.getAttachments(true).length,
    notes: item.getNotes(true).length,
  };
}

export async function handleMergeItems(data: components["schemas"]["MergeItemsRequest"]) {
  let sourceKey = data.source_key;
  let targetKey = data.target_key;
  if (sourceKey === targetKey) {
    throw conflict("Source and target items must be different");
  }

  let sourceItem = await getUserItemOrThrow(sourceKey);
  let targetItem = await getUserItemOrThrow(targetKey);
  if (!sourceItem.isRegularItem() || !targetItem.isRegularItem()) {
    throw conflict("merge_items requires two regular Zotero items");
  }

  let transferred = {
    ...countSourceChildren(sourceItem),
    tags: countAddedTagNames(sourceItem, targetItem),
    relations: countTransferredRelations(sourceItem, targetItem),
  };

  await Zotero.Items.merge(targetItem, [sourceItem]);

  return successResult("merge_items", {
    source_key: sourceKey,
    target_key: targetKey,
    transferred,
  });
}
