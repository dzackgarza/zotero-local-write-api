import { assertNever, badRequest, isApiError, notFound } from "./errors";
import { getUserItemOrThrow, selectedCollection, userLibraryID } from "./library";
import {
  optionalNonEmptyString,
  requireNonEmptyString,
  requirePresent,
  requireRequestObject,
} from "./request-fields";
import {
  type EndpointResult,
  errorResult,
  jsonResult,
  log,
  type RequestData,
  successResult,
} from "./responses";

function resolveAttachFilePath(filePath: string): string {
  let file = Zotero.File.pathToFile(filePath);
  if (!file.exists()) {
    throw notFound("File not found: " + filePath);
  }
  return file.path;
}

async function withAttachmentTemp<T>(use: (directory: nsIFile) => Promise<T>): Promise<T> {
  let directory = Zotero.getTempDirectory().clone();
  directory.append("local-write-api");
  let directoryType = Ci.nsIFile.DIRECTORY_TYPE;
  if (directoryType === undefined) {
    throw new Error("Zotero temporary directory type is unavailable");
  }
  directory.createUnique(directoryType, 0o700);
  try {
    return await use(directory);
  } finally {
    try {
      directory.remove(true);
    } catch (error) {
      Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

function base64Stream(fileBytesBase64: string): nsIArrayBufferInputStream {
  let binary = atob(fileBytesBase64);
  let bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  let stream = Cc["@mozilla.org/io/arraybuffer-input-stream;1"].createInstance(
    Ci.nsIArrayBufferInputStream,
  );
  stream.setData(bytes.buffer, 0, bytes.byteLength);
  return stream;
}

type AttachTarget =
  | { kind: "child"; parentItemKey: string }
  | { kind: "standalone"; collections: number[] };

async function loadParentItem(itemKey: string): Promise<Zotero.Item> {
  let itemID = await Zotero.DB.valueQueryAsync<number>(
    "SELECT itemID FROM items WHERE libraryID=? AND key=?",
    [userLibraryID(), itemKey],
  );
  if (typeof itemID !== "number") {
    throw notFound("Item not found: " + itemKey);
  }
  let item = await Zotero.Items.getAsync(itemID);
  if (item === false) {
    throw notFound("Item not found: " + itemKey);
  }
  return item;
}

async function importPlacement(
  target: AttachTarget,
): Promise<{ parentItemID: number } | { collections: number[] }> {
  switch (target.kind) {
    case "child":
      return { parentItemID: (await loadParentItem(target.parentItemKey)).id };
    case "standalone":
      return { collections: target.collections };
    default:
      return assertNever(target);
  }
}

async function importIntoTarget(
  target: AttachTarget,
  filePath: string,
  title: string,
): Promise<Zotero.Item> {
  let placement = await importPlacement(target);
  let attachment = await Zotero.Attachments.importFromFile({
    file: filePath,
    libraryID: userLibraryID(),
    title: title,
    ...placement,
  });
  await attachment.saveTx();
  return attachment;
}

async function importStoredAttachment(
  target: AttachTarget,
  filePath: string,
  title: string,
): Promise<Zotero.Item> {
  let source = Zotero.File.pathToFile(resolveAttachFilePath(filePath));
  return withAttachmentTemp(async (directory) => {
    source.copyTo(directory, source.leafName);
    let file = directory.clone();
    file.append(source.leafName);
    return importIntoTarget(target, file.path, title);
  });
}

type AttachSource =
  | { kind: "bytes"; fileName: string; bytes: string }
  | { kind: "path"; filePath: string };

async function importUploadedBytes(
  target: AttachTarget,
  title: string,
  fileName: string,
  bytes: string,
): Promise<Zotero.Item> {
  let name = Zotero.File.getValidFileName(fileName.trim());
  if (!name || name === "." || name === "..") {
    throw badRequest("File name has no valid characters: " + fileName);
  }
  return withAttachmentTemp(async (directory) => {
    let file = directory.clone();
    file.append(name);
    await Zotero.File.putContentsAsync(file.path, base64Stream(bytes));
    return importIntoTarget(target, file.path, title);
  });
}

function attachSource(
  filePath: string | null,
  fileName: string | null,
  bytes: string | null,
): AttachSource {
  if (bytes === null) {
    return {
      kind: "path",
      filePath: requirePresent(filePath, "Either file_path or file_bytes_base64 must be provided"),
    };
  }
  let name =
    fileName ??
    Zotero.File.pathToFile(requirePresent(filePath, "file_name must be a non-empty string"))
      .leafName;
  return { kind: "bytes", fileName: name, bytes };
}

function requireAllowedPath(filePath: string): string {
  if (!FULLTEXT_ALLOWED_DIRS.some((dir) => filePath.startsWith(dir))) {
    throw badRequest(
      "File path must be within allowed directories: " + FULLTEXT_ALLOWED_DIRS.join(", "),
    );
  }
  return filePath;
}

async function storeAttachmentFile(
  target: AttachTarget,
  title: string,
  source: AttachSource,
): Promise<Zotero.Item> {
  switch (source.kind) {
    case "bytes":
      return importUploadedBytes(target, title, source.fileName, source.bytes);
    case "path":
      return importStoredAttachment(target, requireAllowedPath(source.filePath), title);
    default:
      return assertNever(source);
  }
}

type AttachPlacement = { kind: "child"; itemKey: string } | { kind: "standalone" };

function attachPlacement(itemKey: unknown): AttachPlacement {
  if (itemKey === undefined) {
    return { kind: "standalone" };
  }
  return { kind: "child", itemKey: requireNonEmptyString(itemKey, "item_key") };
}

type PlacedAttachment = {
  target: AttachTarget;
  details: { parent_item_key: string | null; collection_key: string | null };
  message: string;
};

async function placeAttachment(placement: AttachPlacement): Promise<PlacedAttachment> {
  switch (placement.kind) {
    case "child":
      await getUserItemOrThrow(placement.itemKey);
      return {
        target: { kind: "child", parentItemKey: placement.itemKey },
        details: { parent_item_key: placement.itemKey, collection_key: null },
        message: "File attached successfully to item " + placement.itemKey,
      };
    case "standalone":
      return placeStandalone();
    default:
      return assertNever(placement);
  }
}

function placeStandalone(): PlacedAttachment {
  let collection = selectedCollection();
  return {
    target: { kind: "standalone", collections: collection === undefined ? [] : [collection.id] },
    details: {
      parent_item_key: null,
      collection_key: collection === undefined ? null : collection.key,
    },
    message: "File stored as a standalone attachment",
  };
}

async function handleFulltextAttach(data: RequestData) {
  let placement = attachPlacement(data.item_key);
  let title = requireNonEmptyString(data.title, "title");
  let filePath = optionalNonEmptyString(data.file_path);
  let fileName = optionalNonEmptyString(data.file_name);
  let fileBytesBase64 = optionalNonEmptyString(data.file_bytes_base64);

  let source = attachSource(filePath, fileName, fileBytesBase64);
  let placed = await placeAttachment(placement);
  let attachment = await storeAttachmentFile(placed.target, title, source);

  return successResult(
    "attach_file_to_item",
    { ...placed.details, file_path: filePath, source_mode: source.kind, title: title },
    attachedFileFields(attachment, placed),
  );
}

function attachedFileFields(attachment: Zotero.Item, placed: PlacedAttachment) {
  return {
    attachment_key: attachment.key,
    attachment_id: attachment.id,
    message: placed.message,
    handler: "fulltext-attach",
  };
}

export async function handleAttachRequest(data: unknown): Promise<EndpointResult> {
  try {
    log("Received POST request to " + FULLTEXT_ATTACH_PATH + " [v" + PLUGIN_VERSION + "]");
    return jsonResult(200, await handleFulltextAttach(requireRequestObject(data)));
  } catch (error) {
    let msg = (error as Error).message;
    let status = isApiError(error) ? error.status : 500;
    log("Error in " + FULLTEXT_ATTACH_PATH + " [v" + PLUGIN_VERSION + "]: " + msg);
    return jsonResult(
      status,
      errorResult("attach_file_to_item", "attach_endpoint", msg, {
        request: data,
      }),
    );
  }
}
