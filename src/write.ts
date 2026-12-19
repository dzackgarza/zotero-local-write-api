import {
  handleAddItemToCollection,
  handleCreateCollection,
  handleGetCollectionsTree,
  handleGetSelectedCollection,
  handleMergeCollections,
  handleMoveCollection,
  handleRemoveItemFromCollection,
  handleRenameCollection,
  handleSetItemCollections,
  handleTrashCollection,
} from "./collections";
import { badRequest, errorText, isApiError } from "./errors";
import type { components } from "./generated/openapi";
import { handleImportBibTeX, handleImportByIdentifier } from "./identifier-import";
import { handleImportFromUrl } from "./import-from-url";
import { handleCopyItem, handleMergeItems } from "./item-copy-merge";
import {
  handleAttachNote,
  handleAttachURL,
  handleCreateItem,
  handleFindItemsByCitationKey,
  handleFindItemsByTitle,
  handleGetCollectionItems,
  handleGetItemChildren,
  handleGetSavedSearchItems,
  handleRelinkAttachmentFile,
  handleReplaceItemJSON,
  handleRestoreItem,
  handleTrashItem,
  handleUpdateAttachmentTitle,
  handleUpdateItemFields,
  handleUpdateNote,
} from "./items";
import { dispatchWrite, validateWriteRequest, type WriteHandlerTable } from "./request-validation";
import { handleResolveUrl } from "./resolve-url";
import { type EndpointResult, errorResult, jsonResult, log, successResult } from "./responses";
import { SOURCE_REMEDIATION, SourceNotIdentifiedError } from "./source-results";
import {
  handleAddItemTags,
  handleDeleteTag,
  handleDeleteUnusedTags,
  handleMergeTags,
  handleRemoveItemTags,
  handleRenameTag,
  handleSetItemTags,
} from "./tags";
import { getSyncRunner } from "./zotero-api";

async function handleSync(_data: components["schemas"]["SyncRequest"]) {
  let runner = getSyncRunner();
  if (!runner) {
    throw new Error("Zotero.Sync.Runner.sync is unavailable");
  }
  let result = await runner.sync({ background: false });
  return successResult("sync", { triggered: true, completed: result !== false });
}

async function handleRunJavascript(data: { code: string }) {
  let code = data.code;
  type AsyncFunctionConstructor = new (
    ...args: string[]
  ) => (zotero: typeof Zotero) => Promise<unknown>;
  let AsyncFunction = (
    Object.getPrototypeOf(async function () {}) as {
      constructor: AsyncFunctionConstructor;
    }
  ).constructor;
  let fn = new AsyncFunction("Zotero", code);
  let result: unknown = await fn(Zotero);
  let serialized: unknown = JSON.parse(JSON.stringify(result));
  return successResult("run_javascript", { result: serialized });
}

const writeHandlers = {
  sync: handleSync,
  run_javascript: handleRunJavascript,
  update_item_fields: handleUpdateItemFields,
  replace_item_json: handleReplaceItemJSON,
  set_item_tags: handleSetItemTags,
  add_item_tags: handleAddItemTags,
  remove_item_tags: handleRemoveItemTags,
  set_item_collections: handleSetItemCollections,
  add_item_to_collection: handleAddItemToCollection,
  remove_item_from_collection: handleRemoveItemFromCollection,
  attach_note: handleAttachNote,
  update_note: handleUpdateNote,
  attach_url: handleAttachURL,
  trash_item: handleTrashItem,
  trash_collection: handleTrashCollection,
  relink_attachment_file: handleRelinkAttachmentFile,
  create_collection: handleCreateCollection,
  rename_collection: handleRenameCollection,
  move_collection: handleMoveCollection,
  merge_collections: handleMergeCollections,
  rename_tag: handleRenameTag,
  merge_tags: handleMergeTags,
  delete_tag: handleDeleteTag,
  delete_unused_tags: handleDeleteUnusedTags,
  copy_item: handleCopyItem,
  merge_items: handleMergeItems,
  create_item: handleCreateItem,
  import_bibtex: handleImportBibTeX,
  import_by_identifier: handleImportByIdentifier,
  get_selected_collection: handleGetSelectedCollection,
  get_collections_tree: handleGetCollectionsTree,
  restore_item: handleRestoreItem,
  update_attachment_title: handleUpdateAttachmentTitle,
  import_from_url: handleImportFromUrl,
  resolve_url: handleResolveUrl,
  find_items_by_title: handleFindItemsByTitle,
  get_item_children: handleGetItemChildren,
  find_items_by_citation_key: handleFindItemsByCitationKey,
  get_collection_items: handleGetCollectionItems,
  get_saved_search_items: handleGetSavedSearchItems,
} satisfies WriteHandlerTable;

export async function handleWriteRequest(data: unknown): Promise<EndpointResult> {
  let operationLabel = "unknown_operation";
  try {
    // Label from the raw body so a structurally invalid request still carries
    // its operation in the error envelope; validation itself stays generated.
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      let raw = (data as Record<string, unknown>).operation;
      if (typeof raw === "string" && raw.trim()) {
        operationLabel = raw.trim();
      }
    }
    let body = validateWriteRequest(data);
    log("Received POST request to " + LOCAL_WRITE_PATH + " [operation=" + operationLabel + "]");
    return jsonResult(200, await dispatchWrite(writeHandlers, body));
  } catch (error) {
    return writeError(error, operationLabel, data);
  }
}

function writeError(error: unknown, operationLabel: string, data: unknown): EndpointResult {
  let msg = errorText(error);
  let status = apiStatus(error);
  log("Error in " + LOCAL_WRITE_PATH + " [operation=" + operationLabel + "]: " + msg);
  if (isSourceNotIdentified(error)) {
    return jsonResult(
      status,
      errorResult(operationLabel, "identify_source", msg, {
        request: data,
        attempts: error.attempts,
        remediation: SOURCE_REMEDIATION,
      }),
    );
  }
  return jsonResult(status, errorResult(operationLabel, "write_endpoint", msg, { request: data }));
}

function apiStatus(error: unknown): number {
  let status = 500;
  try {
    if (isApiError(error)) {
      status = error.status;
    }
  } catch {
    status = 500;
  }
  return status;
}

function isSourceNotIdentified(error: unknown): error is SourceNotIdentifiedError {
  let matches = false;
  try {
    matches = error instanceof SourceNotIdentifiedError;
  } catch {
    matches = false;
  }
  return matches;
}
