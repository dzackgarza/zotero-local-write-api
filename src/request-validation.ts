import { badRequest } from "./errors";
import type { components } from "./generated/openapi";
import { operationValidators, validate_attach } from "./generated/request-validators.js";

export type WriteRequest = components["schemas"]["WriteRequest"];
export type AttachRequest = components["schemas"]["AttachRequest"];
export type WriteOperation = WriteRequest["operation"];

type Validator = ((data: unknown) => boolean) & { errors?: null | Array<{ instancePath?: string; schemaPath?: string; keyword?: string; message?: string; params?: Record<string, unknown> }> };

type OperationHandler<K extends WriteOperation> = (data: Extract<WriteRequest, { operation: K }>) => unknown | Promise<unknown>;

export type WriteHandlerTable = { [K in WriteOperation]: OperationHandler<K> };

const writeValidators = operationValidators as Record<string, Validator>;
const attachValidator = validate_attach as Validator;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireRequestObject(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) {
    throw badRequest("Request body must be a JSON object");
  }
  return data;
}

function normalizeStringListValue(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  // Preserve NFC normalization before dedupe (issue #12 F01). Reject blank/non-string
  // entries (F02 disposition) rather than silently dropping them.
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") return value; // let schema report type error
    const cleaned = entry.normalize("NFC").trim();
    if (!cleaned) return value; // let schema report pattern/blank error
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

const STRING_LIST_FIELDS = new Set(["tags", "collection_keys", "source_tags", "source_keys"]);

function normalizeWriteRequest(data: Record<string, unknown>): Record<string, unknown> {
  let changed = false;
  let out: Record<string, unknown> = { ...data };
  for (const key of STRING_LIST_FIELDS) {
    if (key in out) {
      const normalized = normalizeStringListValue(out[key]);
      if (normalized !== out[key]) {
        out[key] = normalized;
        changed = true;
      }
    }
  }
  const withOptionals = normalizeWriteOptionalStrings(out);
  if (withOptionals !== out) {
    out = withOptionals;
    changed = true;
  }
  return changed ? out : data;
}

function blankToAbsent(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return value.trim() ? value : undefined;
}

const BLANK_AS_ABSENT_FIELDS = new Set([
  "file_path",
  "file_name",
  "file_bytes_base64",
  // Existing behavior: blank meant "no parent" / absent.
  "parent_key",
  "new_parent_key",
]);

function normalizeAttachRequest(data: Record<string, unknown>): Record<string, unknown> {
  // Preserve existing behavior: blank optional file source strings are treated as absent.
  // item_key is not blank-normalized here: a present blank item_key is invalid.
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (BLANK_AS_ABSENT_FIELDS.has(k)) {
      const normalized = blankToAbsent(v);
      if (normalized !== undefined) out[k] = normalized;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function normalizeWriteOptionalStrings(data: Record<string, unknown>): Record<string, unknown> {
  let changed = false;
  const out: Record<string, unknown> = { ...data };
  for (const key of BLANK_AS_ABSENT_FIELDS) {
    if (key in out) {
      const normalized = blankToAbsent(out[key]);
      if (normalized === undefined) {
        delete out[key];
        changed = true;
      } else if (normalized !== out[key]) {
        out[key] = normalized;
        changed = true;
      }
    }
  }
  return changed ? out : data;
}

const ARRAY_FIELDS = new Set(["tags", "collection_keys", "source_tags", "source_keys", "creators"]);
const OBJECT_FIELDS = new Set(["fields", "item_json", "fallback_metadata"]);
const BOOLEAN_FIELDS = new Set(["store_attachments", "include_trashed"]);

function formatErrors(errors: Validator["errors"], fallback: string): string {
  if (!errors || errors.length === 0) return fallback;
  const first = errors[0];
  const path = first.instancePath && first.instancePath.length > 0 ? first.instancePath.slice(1).replace(/\//g, ".") : "";
  const name = path || "request";
  if (first.keyword === "required") {
    const missing = (first.params?.missingProperty as string | undefined) ?? "field";
    if (ARRAY_FIELDS.has(missing)) return missing + " must be an array of strings";
    if (OBJECT_FIELDS.has(missing)) return missing + " must be an object";
    if (BOOLEAN_FIELDS.has(missing)) return missing + " must be a boolean";
    return missing + " must be a string";
  }
  if (first.keyword === "type") {
    const expected = first.params?.type as string | undefined;
    if (expected === "string") return name + " must be a string";
    if (expected === "boolean") return name + " must be a boolean";
    if (expected === "object") return name + " must be an object";
    if (expected === "array") return name + " must be an array of strings";
    return name + " must be a " + (expected ?? "valid value");
  }
  if (first.keyword === "pattern" || first.keyword === "minLength") {
    return name + " must be a non-empty string";
  }
  if (first.keyword === "enum" || first.keyword === "const") {
    return name + " must be a valid value";
  }
  if (first.keyword === "anyOf") {
    // AttachRequest: preserve the established message.
    if (fallback === "Invalid attach request") {
      return "Either file_path or file_bytes_base64 must be provided";
    }
    return fallback;
  }
  if (first.keyword === "oneOf") {
    return fallback;
  }
  const message = first.message || "is invalid";
  return path ? `${path} ${message}` : message;
}

function assertValid(validator: Validator, data: unknown, fallback: string): void {
  if (validator(data)) return;
  throw badRequest(formatErrors(validator.errors, fallback));
}

export function validateWriteRequest(data: unknown): WriteRequest {
  const obj = requireRequestObject(data);
  const operation = obj.operation;
  if (typeof operation !== "string") {
    throw badRequest("operation must be a string");
  }
  const op = operation.trim();
  if (!op) {
    throw badRequest("operation must be a non-empty string");
  }
  if (!Object.hasOwn(writeValidators, op)) {
    throw badRequest("Unsupported operation: " + op);
  }
  const normalized = normalizeWriteRequest(op === operation ? obj : { ...obj, operation: op });
  const validator = writeValidators[op];
  assertValid(validator, normalized, "Invalid request");
  return normalized as WriteRequest;
}

export function validateAttachRequest(data: unknown): AttachRequest {
  const obj = requireRequestObject(data);
  const normalized = normalizeAttachRequest(obj);
  if (attachValidator(normalized)) return normalized as AttachRequest;

  // Preserve established attach error messages for the two source-selection cases.
  const hasBytes = typeof normalized.file_bytes_base64 === "string" && normalized.file_bytes_base64.trim().length > 0;
  const hasPath = typeof normalized.file_path === "string" && normalized.file_path.trim().length > 0;
  const hasName = typeof normalized.file_name === "string" && normalized.file_name.trim().length > 0;
  if (!hasBytes && !hasPath) {
    // Distinguish invalid supplied types from missing.
    if ("file_path" in normalized && typeof normalized.file_path !== "string") {
      throw badRequest("file_path must be a string");
    }
    if ("file_bytes_base64" in normalized && typeof normalized.file_bytes_base64 !== "string") {
      throw badRequest("file_bytes_base64 must be a string");
    }
    throw badRequest("Either file_path or file_bytes_base64 must be provided");
  }
  if (hasBytes && !hasName && !hasPath) {
    if ("file_name" in normalized && typeof normalized.file_name !== "string") {
      throw badRequest("file_name must be a string");
    }
    throw badRequest("file_name must be a non-empty string");
  }

  assertValid(attachValidator, normalized, "Invalid attach request");
  return normalized as AttachRequest;
}

export function dispatchWrite<K extends WriteOperation>(
  handlers: WriteHandlerTable,
  request: Extract<WriteRequest, { operation: K }>,
): ReturnType<WriteHandlerTable[K]> {
  const handler = handlers[request.operation as K] as WriteHandlerTable[K];
  return handler(request as never) as ReturnType<WriteHandlerTable[K]>;
}
