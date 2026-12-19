import { badRequest, conflict, notFound } from "./errors";
import type { components } from "./generated/openapi";
import {
  collectionDetails,
  collectionKeyForID,
  getUserCollectionOrThrow,
  getUserItemOrThrow,
  selectedCollection,
  userLibraryID,
} from "./library";
import { type JsonPayload, successResult } from "./responses";
import { setCollectionParentKey } from "./zotero-api";

type SetItemCollectionsRequest = components["schemas"]["SetItemCollectionsRequest"];
type TrashCollectionRequest = components["schemas"]["TrashCollectionRequest"];
type CreateCollectionRequest = components["schemas"]["CreateCollectionRequest"];
type RenameCollectionRequest = components["schemas"]["RenameCollectionRequest"];
type MoveCollectionRequest = components["schemas"]["MoveCollectionRequest"];
type MergeCollectionsRequest = components["schemas"]["MergeCollectionsRequest"];
type AddItemToCollectionRequest = components["schemas"]["AddItemToCollectionRequest"];
type RemoveItemFromCollectionRequest = components["schemas"]["RemoveItemFromCollectionRequest"];

export async function handleSetItemCollections(data: SetItemCollectionsRequest) {
  let itemKey = data.item_key;
  let collectionKeys = [...data.collection_keys];
  for (let collectionKey of collectionKeys) {
    await getUserCollectionOrThrow(collectionKey);
  }
  let item = await getUserItemOrThrow(itemKey);
  item.setCollections(collectionKeys);
  await item.saveTx();
  return successResult("set_item_collections", {
    item_key: itemKey,
    collection_keys: collectionKeys,
  });
}

export async function handleTrashCollection(data: TrashCollectionRequest) {
  let collectionKey = data.collection_key;
  let collection = await getUserCollectionOrThrow(collectionKey);
  collection.deleted = true;
  await collection.saveTx();
  return successResult("trash_collection", collectionDetails(collection));
}

export async function handleCreateCollection(data: CreateCollectionRequest) {
  let name = data.name;
  let parentKey = data.parent_key ?? null;
  if (parentKey !== null) {
    await getUserCollectionOrThrow(parentKey);
  }

  let collection = new Zotero.Collection({ libraryID: userLibraryID(), name });
  if (parentKey !== null) {
    collection.parentKey = parentKey;
  }
  await collection.saveTx();

  return successResult("create_collection", collectionDetails(collection));
}

export async function handleRenameCollection(data: RenameCollectionRequest) {
  let collectionKey = data.collection_key;
  let newName = data.new_name;
  let collection = await getUserCollectionOrThrow(collectionKey);
  collection.name = newName;
  await collection.saveTx();

  return successResult("rename_collection", collectionDetails(collection));
}

export async function handleMoveCollection(data: MoveCollectionRequest) {
  let collectionKey = data.collection_key;
  let collection = await getUserCollectionOrThrow(collectionKey);
  let newParentKey = data.new_parent_key ?? null;
  if (newParentKey !== null) {
    await getUserCollectionOrThrow(newParentKey);
  }
  // `false` is Zotero's documented "no parent" sentinel when no new parent was given.
  setCollectionParentKey(collection, newParentKey === null ? false : newParentKey);
  await collection.saveTx();

  return successResult("move_collection", collectionDetails(collection));
}

type MergeCounts = { movedItems: number; movedChildren: number; trashedSources: number };

export async function handleMergeCollections(data: MergeCollectionsRequest) {
  let sourceKeys = [...data.source_keys];
  let targetKey = data.target_key;
  if (sourceKeys.includes(targetKey)) {
    throw conflict("Target collection cannot also be a source collection");
  }
  let targetCollection = await getUserCollectionOrThrow(targetKey);
  let counts: MergeCounts = { movedItems: 0, movedChildren: 0, trashedSources: 0 };
  for (let sourceKey of sourceKeys) {
    await mergeSourceInto(sourceKey, targetCollection, counts);
  }
  return successResult("merge_collections", {
    source_keys: sourceKeys,
    target_key: targetKey,
    moved_item_count: counts.movedItems,
    moved_child_collection_count: counts.movedChildren,
    trashed_source_count: counts.trashedSources,
  });
}

async function mergeSourceInto(
  sourceKey: string,
  targetCollection: Zotero.Collection,
  counts: MergeCounts,
) {
  let sourceCollection = await getUserCollectionOrThrow(sourceKey);
  // Trashed descendants count too: getChildCollections below also returns trashed
  // children, so the target can never be among the children that are re-parented.
  let descendents = sourceCollection.getDescendents(false, "collection", true);
  if (descendents.some((d) => d.key === targetCollection.key)) {
    throw conflict("Cannot merge a collection into one of its descendants");
  }
  await moveChildren(sourceCollection, targetCollection, counts);
  sourceCollection.deleted = true;
  await sourceCollection.saveTx();
  counts.trashedSources++;
}

async function moveChildren(
  sourceCollection: Zotero.Collection,
  targetCollection: Zotero.Collection,
  counts: MergeCounts,
) {
  let childItems = sourceCollection.getChildItems(true, true);
  if (childItems.length) {
    await targetCollection.addItems(childItems);
    counts.movedItems += childItems.length;
  }
  for (let childCollection of sourceCollection.getChildCollections(false, true)) {
    childCollection.parentKey = targetCollection.key;
    await childCollection.saveTx();
    counts.movedChildren++;
  }
}

export async function handleAddItemToCollection(data: AddItemToCollectionRequest) {
  let itemKey = data.item_key;
  let collectionKey = data.collection_key;
  let item = await getUserItemOrThrow(itemKey);
  let collection = await getUserCollectionOrThrow(collectionKey);
  let currentKeys = item.getCollections().map(collectionKeyForID);
  if (!currentKeys.includes(collectionKey)) {
    item.setCollections([...currentKeys, collectionKey]);
    await item.saveTx();
  }
  return successResult("add_item_to_collection", {
    item_key: itemKey,
    collection_key: collectionKey,
    collection_name: collection.name,
  });
}

export async function handleRemoveItemFromCollection(data: RemoveItemFromCollectionRequest) {
  let itemKey = data.item_key;
  let collectionKey = data.collection_key;
  let item = await getUserItemOrThrow(itemKey);
  let collection = await getUserCollectionOrThrow(collectionKey);
  let currentKeys = item
    .getCollections()
    .map(collectionKeyForID)
    .filter((k) => k !== collectionKey);
  item.setCollections(currentKeys);
  await item.saveTx();
  return successResult("remove_item_from_collection", {
    item_key: itemKey,
    collection_key: collectionKey,
    collection_name: collection.name,
  });
}

export function handleGetSelectedCollection(_data: components["schemas"]["GetSelectedCollectionRequest"]): JsonPayload {
  let collection = selectedCollection();
  if (!collection) {
    throw notFound("No Collection selected.");
  }
  return successResult("get_selected_collection", {
    collection_key: collection.key,
    collection_name: collection.name,
  });
}

type CollectionTreeNode = {
  collection_key: string;
  collection_name: string;
  parent_key: string | null;
  children: CollectionTreeNode[];
};

function asIncludeTrashed(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value === "boolean") {
    return value;
  }
  throw badRequest("include_trashed must be a boolean");
}

function compareCollectionKeys(a: CollectionTreeNode, b: CollectionTreeNode): number {
  if (a.collection_key < b.collection_key) return -1;
  if (a.collection_key > b.collection_key) return 1;
  return 0;
}

function sortTree(nodes: CollectionTreeNode[]): void {
  nodes.sort(compareCollectionKeys);
  for (let node of nodes) {
    sortTree(node.children);
  }
}

export function handleGetCollectionsTree(data: components["schemas"]["GetCollectionsTreeRequest"]): JsonPayload {
  let includeTrashed = asIncludeTrashed(data.include_trashed);
  let collections = (
    (
      Zotero.Collections as unknown as {
        getByLibrary(libraryID: number, recursive: boolean, includeDeleted?: boolean): Zotero.Collection[];
      }
    ).getByLibrary(userLibraryID(), true, includeTrashed) as Zotero.Collection[]
  ).filter((collection) => includeTrashed || !collection.deleted);

  let nodesByKey = new Map<string, CollectionTreeNode>();
  for (let collection of collections) {
    nodesByKey.set(collection.key, {
      collection_key: collection.key,
      collection_name: collection.name,
      parent_key: null,
      children: [],
    });
  }

  let roots: CollectionTreeNode[] = [];
  for (let collection of collections) {
    let node = nodesByKey.get(collection.key);
    if (!node) {
      continue;
    }
    let parentKey = (collection as { parentKey: string | false }).parentKey;
    let resolvedParentKey = parentKey !== false && nodesByKey.has(parentKey) ? parentKey : null;
    node.parent_key = resolvedParentKey;
    if (resolvedParentKey === null) {
      roots.push(node);
    } else {
      nodesByKey.get(resolvedParentKey)?.children.push(node);
    }
  }

  sortTree(roots);

  return successResult("get_collections_tree", {
    collection_count: nodesByKey.size,
    collections: roots,
  });
}
