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

export function errorText(error: unknown): string {
  if (typeof error === "string") {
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

function serializedText(error: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(error);
  } catch {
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

function printableText(error: unknown): unknown {
  if (typeof error === "object" && error !== null) {
    return (error as { toString: () => unknown }).toString();
  }
  return String(error);
}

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

function errorName(message: unknown, name: unknown, isError: boolean): string | null {
  if (typeof message === "string" && message.trim() !== "") {
    return message;
  }
  if (!isError) {
    return null;
  }
  return typeof name === "string" && name.trim() !== "" ? name : "Error";
}

export function assertNever(value: never): never {
  throw new Error("Unhandled variant: " + JSON.stringify(value));
}
