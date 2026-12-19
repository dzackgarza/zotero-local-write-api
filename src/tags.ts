import { notFound } from "./errors";
import type { components } from "./generated/openapi";
import { getUserItemOrThrow, userLibraryID } from "./library";
import { successResult } from "./responses";
import { removeTagsFromUserLibrary } from "./zotero-api";

export type TagEntry = { tag: string; type: number };
type SetItemTagsRequest = components["schemas"]["SetItemTagsRequest"];
type AddItemTagsRequest = components["schemas"]["AddItemTagsRequest"];
type RemoveItemTagsRequest = components["schemas"]["RemoveItemTagsRequest"];
type RenameTagRequest = components["schemas"]["RenameTagRequest"];
type MergeTagsRequest = components["schemas"]["MergeTagsRequest"];
type DeleteTagRequest = components["schemas"]["DeleteTagRequest"];

export async function handleSetItemTags(data: SetItemTagsRequest) {
  let item = await getUserItemOrThrow(data.item_key);
  item.setTags(data.tags);
  await item.saveTx();
  return successResult("set_item_tags", {
    item_key: data.item_key,
    tags: data.tags,
    tag_count: data.tags.length,
  });
}

export async function handleRenameTag(data: RenameTagRequest) {
  await Zotero.Tags.rename(userLibraryID(), data.old_name, data.new_name);
  return successResult("rename_tag", {
    old_name: data.old_name,
    new_name: data.new_name,
  });
}

export async function handleMergeTags(data: MergeTagsRequest) {
  for (let sourceTag of data.source_tags) {
    if (sourceTag === data.target_tag) {
      continue;
    }
    await Zotero.Tags.rename(userLibraryID(), sourceTag, data.target_tag);
  }
  return successResult("merge_tags", {
    source_tags: data.source_tags,
    target_tag: data.target_tag,
  });
}

function requireTagID(tagName: string): number {
  let tagID = Zotero.Tags.getID(tagName);
  if (tagID === false || tagID === 0) {
    throw notFound("Tag not found: " + tagName);
  }
  return tagID;
}

// The number of items in the user library that carry the tag.
async function taggedItemCount(tagName: string): Promise<number> {
  let search = new Zotero.Search({ libraryID: userLibraryID() });
  search.addCondition("tag", "is", tagName);
  return (await search.search()).length;
}

// NFC for the same reason as request boundary normalization: Zotero stores the
// normalized form, so a non-NFC tag_name would miss getID and 404 on a tag
// that does exist.
export async function handleDeleteTag(data: DeleteTagRequest) {
  let tagName = data.tag_name.normalize("NFC");
  let tagID = requireTagID(tagName);
  let modifiedCount = await taggedItemCount(tagName);
  await removeTagsFromUserLibrary(userLibraryID(), [tagID]);

  return successResult("delete_tag", {
    tag_name: tagName,
    modified_item_count: modifiedCount,
  });
}

export async function handleDeleteUnusedTags(
  _data: components["schemas"]["DeleteUnusedTagsRequest"],
) {
  Zotero.Prefs.set("purge.tags", true);
  await Zotero.DB.executeTransaction(async function () {
    await Zotero.Tags.purge();
  });
  return successResult("delete_unused_tags", {});
}

// A tag is added when the item lacks it or carries it as an automatic tag,
// which Zotero.Item.addTag makes manual. addTag's own return value is no
// guide: a manual tag loaded from the database has no `type`, so addTag
// does not recognize it and returns true.
function addManualTag(item: Zotero.Item, tag: string): boolean {
  let added = item.getTagType(tag) !== 0;
  item.addTag(tag);
  return added;
}

export async function handleAddItemTags(data: AddItemTagsRequest) {
  let item = await getUserItemOrThrow(data.item_key);
  let added = data.tags.filter((tag) => addManualTag(item, tag));
  await item.saveTx();
  return successResult("add_item_tags", {
    item_key: data.item_key,
    added_tags: added,
    total_tag_count: item.getTags().length,
  });
}

export async function handleRemoveItemTags(data: RemoveItemTagsRequest) {
  let item = await getUserItemOrThrow(data.item_key);
  let removedCount = data.tags.filter((tag) => item.removeTag(tag)).length;
  await item.saveTx();
  return successResult("remove_item_tags", {
    item_key: data.item_key,
    removed_count: removedCount,
    remaining_tag_count: item.getTags().length,
  });
}
