import { badRequest } from "./errors";
import type { components } from "./generated/openapi";
import { operationValidators, validate_attach } from "./generated/request-validators.js";
import type { WriteOperation, WriteSuccess } from "./responses";

export type WriteRequest = components["schemas"]["WriteRequest"];
export type AttachRequest = components["schemas"]["AttachRequest"];
export { type WriteOperation } from "./responses";

type ValidatorError = {
  instancePath?: string;
  schemaPath?: string;
  keyword?: string;
  message?: string;
  params?: Record<string, unknown>;
};
type Validator = ((data: unknown) => boolean) & { errors?: null | ValidatorError[] };

type OperationHandler<K extends WriteOperation> = (
  data: Extract<WriteRequest, { operation: K }>,
) => WriteSuccess<K> | Promise<WriteSuccess<K>>;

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

// Write operations that accept a blank optional parent key keep the historical
// "no parent" meaning. File fields belong to /attach, whose own boundary applies
// the blank-as-absent rule; a blank relink_attachment_file.file_path stays an
// invalid non-blank string and is reported as such.
const BLANK_AS_ABSENT_FIELDS = new Set(["parent_key", "new_parent_key"]);
const ATTACH_BLANK_AS_ABSENT_FIELDS = new Set(["file_path", "file_name", "file_bytes_base64"]);

function normalizeAttachRequest(data: Record<string, unknown>): Record<string, unknown> {
  // Preserve existing behavior: blank optional file source strings are treated as absent.
  // item_key is not blank-normalized here: a present blank item_key is invalid.
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (ATTACH_BLANK_AS_ABSENT_FIELDS.has(k)) {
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

function requiredMessage(missing: string): string {
  if (ARRAY_FIELDS.has(missing)) return missing + " must be an array of strings";
  if (OBJECT_FIELDS.has(missing)) return missing + " must be an object";
  if (BOOLEAN_FIELDS.has(missing)) return missing + " must be a boolean";
  return missing + " must be a string";
}

function typeMessage(name: string, expected: string | undefined): string {
  if (expected === undefined || expected === "string") return name + " must be a string";
  if (expected === "boolean") return name + " must be a boolean";
  if (expected === "object") return name + " must be an object";
  if (expected === "array") return name + " must be an array of strings";
  return name + " must be a " + expected;
}

type ErrorMessage = (error: ValidatorError, name: string, fallback: string) => string;

const ERROR_MESSAGES: Record<string, ErrorMessage> = {
  required: (error) =>
    requiredMessage((error.params?.missingProperty as string | undefined) ?? "field"),
  type: (error, name) => typeMessage(name, error.params?.type as string | undefined),
  pattern: (_error, name) => name + " must be a non-empty string",
  minLength: (_error, name) => name + " must be a non-empty string",
  enum: (_error, name) => name + " must be a valid value",
  const: (_error, name) => name + " must be a valid value",
  // AttachRequest: preserve the established source-selection message.
  anyOf: (_error, _name, fallback) =>
    fallback === "Invalid attach request"
      ? "Either file_path or file_bytes_base64 must be provided"
      : fallback,
  oneOf: (_error, _name, fallback) => fallback,
};

function errorPath(error: ValidatorError): string {
  const raw = error.instancePath;
  if (!raw) return "";
  return raw.slice(1).replace(/\//g, ".");
}

function formatErrors(errors: Validator["errors"], fallback: string): string {
  if (!errors) return fallback;
  if (errors.length === 0) return fallback;
  const first = errors[0];
  const path = errorPath(first);
  const name = path === "" ? "request" : path;
  const message = first.keyword ? ERROR_MESSAGES[first.keyword] : undefined;
  if (message) return message(first, name, fallback);
  const detail = first.message ?? "is invalid";
  if (path === "") return detail;
  return `${path} ${detail}`;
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

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function wrongTypeMessage(data: Record<string, unknown>, key: string): string | null {
  return key in data && typeof data[key] !== "string" ? key + " must be a string" : null;
}

function sourceErrorMessage(data: Record<string, unknown>): string {
  const wrongType =
    wrongTypeMessage(data, "file_path") ?? wrongTypeMessage(data, "file_bytes_base64");
  return wrongType ?? "Either file_path or file_bytes_base64 must be provided";
}

function throwAttachError(data: Record<string, unknown>): never {
  // Preserve established messages for source selection and invalid optional types.
  const hasBytes = isNonBlankString(data.file_bytes_base64);
  const hasPath = isNonBlankString(data.file_path);
  const hasName = isNonBlankString(data.file_name);
  if (!hasBytes && !hasPath) throw badRequest(sourceErrorMessage(data));
  if (hasBytes && !hasName && !hasPath) {
    throw badRequest(wrongTypeMessage(data, "file_name") ?? "file_name must be a non-empty string");
  }
  throw badRequest(formatErrors(attachValidator.errors, "Invalid attach request"));
}

export function validateAttachRequest(data: unknown): AttachRequest {
  const obj = requireRequestObject(data);
  const normalized = normalizeAttachRequest(obj);
  if (!attachValidator(normalized)) {
    throwAttachError(normalized);
  }
  return normalized as AttachRequest;
}

export function dispatchWrite(
  handlers: WriteHandlerTable,
  request: WriteRequest,
): WriteSuccess<WriteOperation> | Promise<WriteSuccess<WriteOperation>> {
  // TypeScript cannot correlate a runtime discriminant with a table lookup's
  // generic parameter. This is the one boundary cast; validation has already
  // narrowed `request` to a member of the generated union.
  const handler = handlers[request.operation] as (
    data: WriteRequest,
  ) => WriteSuccess<WriteOperation> | Promise<WriteSuccess<WriteOperation>>;
  return handler(request);
}
