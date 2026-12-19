import { badRequest } from "./errors";
import { type JsonPayload } from "./responses";

export function requireObject(value: unknown, fieldName: string): JsonPayload {
  // `typeof value !== "object"` already rejects every other falsy value; null is
  // the one that reports as "object" and so needs its own comparison.
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw badRequest(fieldName + " must be an object");
  }
  return value as JsonPayload;
}

export function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    throw badRequest(fieldName + " must be a string");
  }
  let cleaned = value.trim();
  if (!cleaned) {
    throw badRequest(fieldName + " must be a non-empty string");
  }
  return cleaned;
}

export function requireString(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    throw badRequest(fieldName + " must be a string");
  }
  return value;
}
