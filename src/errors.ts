// ── API Error boundary ──────────────────────────────────────────────
// Expected request/lookup/precondition failures are classified into HTTP status
// codes so the endpoint catch boundary can return the correct status instead of
// converting everything to 500. Genuinely unexpected failures remain 500.

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function badRequest(message: string): ApiError {
  return new ApiError(400, message);
}

export function notFound(message: string): ApiError {
  return new ApiError(404, message);
}

export function conflict(message: string): ApiError {
  return new ApiError(409, message);
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

// The diagnostic a failure response carries. A handler may reject with a string or any
// other non-Error value: Zotero's translation framework calls complete(false, error)
// with whatever the translator threw, and Search#complete can replace it with a string.
// Reading `error.message` alone therefore loses the value. This reads the message of an
// Error-like value, then its JSON form, then its string conversion, and never throws
// itself: a cyclic object cannot be serialized and a value's own getter or toString may throw.
export function errorText(error: unknown): string {
  if (typeof error === "string") {
    // An empty string is still the thrown value, and "" is its non-empty JSON form.
    return error.trim() === "" ? JSON.stringify(error) : error;
  }
  if (error === null || error === undefined) {
    return String(error);
  }
  let message = errorMessage(error);
  if (message !== null) {
    return message;
  }
  return serializedText(error);
}

// JSON is the most informative rendering of an arbitrary object, but a cyclic or
// otherwise unserializable value needs a second pass through its own string conversion.
function serializedText(error: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(error);
  } catch {
    // A cyclic value or a throwing toJSON() has no JSON rendering.
    json = undefined;
  }
  if (typeof json === "string" && json !== "") {
    return json;
  }
  let text: unknown;
  try {
    text = printableText(error);
  } catch {
    return "Unknown error";
  }
  return typeof text === "string" && text.trim() !== "" ? text : "Unknown error";
}

// An object's toString() is called directly instead of through String(): the latter is
// rejected for objects that would use Object's default conversion. A missing, throwing,
// or non-String-returning toString() is handled by the caller.
function printableText(error: unknown): unknown {
  if (typeof error === "object" && error !== null) {
    return (error as { toString: () => unknown }).toString();
  }
  return String(error);
}

// A non-empty `message` of an Error or an Error-like thrown object. A value whose message
// getter or prototype lookup throws has no usable message.
function errorMessage(error: unknown): string | null {
  if (typeof error !== "object") {
    return null;
  }
  let message: unknown = null;
  let name: unknown = null;
  let isError = false;
  let readable = true;
  try {
    message = (error as { message?: unknown }).message;
    isError = error instanceof Error;
    if (isError) {
      name = (error as { name?: unknown }).name;
    }
  } catch {
    readable = false;
  }
  if (!readable) {
    return null;
  }
  return errorName(message, name, isError);
}

// An Error with no message still has a useful class name; an arbitrary object has only
// its message, so it falls through to the JSON/String rendering in serializedText.
function errorName(message: unknown, name: unknown, isError: boolean): string | null {
  if (typeof message === "string" && message.trim() !== "") {
    return message;
  }
  if (!isError) {
    return null;
  }
  return typeof name === "string" && name.trim() !== "" ? name : "Error";
}

// The TypeScript handbook's exhaustiveness check (Narrowing, "Exhaustiveness checking"):
// a switch arm reaches this only when a union variant has no case.
export function assertNever(value: never): never {
  throw new Error("Unhandled variant: " + JSON.stringify(value));
}
