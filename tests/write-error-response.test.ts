import { beforeEach, describe, expect, it } from "bun:test";
import { SourceNotIdentifiedError } from "../src/source-results";
import { handleWriteRequest } from "../src/write";

function setGlobal(name: "PLUGIN_VERSION" | "LOCAL_WRITE_PATH" | "Zotero", value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  setGlobal("PLUGIN_VERSION", "test");
  setGlobal("LOCAL_WRITE_PATH", "/write");
  setGlobal("Zotero", { debug: () => {} });
});

type FailureReply = {
  status: number;
  payload: Record<string, unknown> & { error: string; success: false };
};

async function writeFailure(body: Record<string, unknown> | null): Promise<FailureReply> {
  const [status, contentType, text] = await handleWriteRequest(body);
  expect(contentType).toBe("application/json");
  const payload = JSON.parse(text) as FailureReply["payload"];
  expect(payload.success).toBe(false);
  expect(typeof payload.error).toBe("string");
  expect(payload.error.trim().length).toBeGreaterThan(0);
  return { status, payload };
}

async function thrownValue(value: string): Promise<FailureReply> {
  return writeFailure({ operation: "run_javascript", code: `throw ${value};` });
}

describe("write failure envelope", () => {
  it("carries an ordinary Error message", async () => {
    const { status, payload } = await thrownValue('new Error("ordinary failure")');
    expect(status).toBe(500);
    expect(payload.operation).toBe("run_javascript");
    expect(payload.stage).toBe("write_endpoint");
    expect(payload.error).toBe("ordinary failure");
  });

  it("carries a non-empty string rejection", async () => {
    const { status, payload } = await thrownValue('"translator exploded"');
    expect(status).toBe(500);
    expect(payload.error).toBe("translator exploded");
  });

  it("carries null and undefined without dropping the error field", async () => {
    const nullReply = await thrownValue("null");
    expect(nullReply.status).toBe(500);
    expect(nullReply.payload.error).toBe("null");

    const undefinedReply = await thrownValue("undefined");
    expect(undefinedReply.status).toBe(500);
    expect(undefinedReply.payload.error).toBe("undefined");
  });

  it("carries a non-empty error for an Error with no message", async () => {
    const { status, payload } = await thrownValue('new Error("")');
    expect(status).toBe(500);
    expect(payload.error).toBe("Error");
  });

  it("carries a non-Error object as its JSON form", async () => {
    const { status, payload } = await thrownValue('({ code: 7, message: "" })');
    expect(status).toBe(500);
    expect(payload.error).toBe('{"code":7,"message":""}');
  });

  it("carries a cyclic object without failing serialization", async () => {
    const { status, payload } = await thrownValue(
      "(() => { const o = {}; o.self = o; return o; })()",
    );
    expect(status).toBe(500);
    expect(payload.error).toBe("[object Object]");
  });

  it("renders a hostile thrown object without throwing", async () => {
    const { status, payload } = await thrownValue(
      "(() => { const o = {}; Object.defineProperty(o, 'message', { enumerable: true, get() { throw new Error('no'); } }); Object.defineProperty(o, 'toString', { value() { throw new Error('no'); } }); return o; })()",
    );
    expect(status).toBe(500);
    expect(payload.error).toBe("Unknown error");
  });

  it("renders an object whose toString does not return a string", async () => {
    const { status, payload } = await thrownValue(
      "(() => { const o = {}; o.self = o; o.toString = () => 42; return o; })()",
    );
    expect(status).toBe(500);
    expect(payload.error).toBe("Unknown error");
  });

  it("renders a thrown Proxy whose prototype lookup throws", async () => {
    const { status, payload } = await thrownValue(
      "new Proxy({}, { getPrototypeOf() { throw new Error('no'); } })",
    );
    expect(status).toBe(500);
    expect(payload.error).toBe("{}");
  });

  it("keeps the 400 status and message of an ApiError", async () => {
    setGlobal("Zotero", {
      debug: () => {},
      Utilities: { extractIdentifiers: () => [] },
    });
    const { status, payload } = await writeFailure({
      operation: "import_by_identifier",
      identifier: "not an identifier",
    });
    expect(status).toBe(400);
    expect(payload.operation).toBe("import_by_identifier");
    expect(payload.error).toBe("Could not parse identifier");
  });

  it("keeps the 422 status, attempts and remediation of SourceNotIdentifiedError", async () => {
    setGlobal("Zotero", { debug: () => {}, SourceNotIdentifiedError });
    const attempts = [
      { method: "identifier", outcome: "no_match", message: "no identifier named the work" },
    ];
    const code =
      'throw new Zotero.SourceNotIdentifiedError("No method identified the source", ' +
      JSON.stringify(attempts) +
      ");";
    const { status, payload } = await writeFailure({ operation: "run_javascript", code });
    expect(status).toBe(422);
    expect(payload.operation).toBe("run_javascript");
    expect(payload.stage).toBe("identify_source");
    expect(payload.error).toBe("No method identified the source");
    const details = payload.details as {
      attempts?: unknown;
      remediation?: unknown;
      request?: unknown;
    };
    expect(details.attempts).toEqual(attempts);
    expect(details.remediation).toBeDefined();
    expect(details.request).toEqual({ operation: "run_javascript", code });
  });

  it("echoes the request and labels a malformed body", async () => {
    const { status, payload } = await writeFailure(null);
    expect(status).toBe(400);
    expect(payload.operation).toBe("unknown_operation");
    expect(payload.error).toBe("Request body must be a JSON object");
    expect(payload.details).toEqual({ request: null });
  });

  it("labels structural validation failures with the raw operation and request", async () => {
    const body = { operation: "set_item_tags", item_key: "ITEM01", tags: ["ok", ""] };
    const { status, payload } = await writeFailure(body);
    expect(status).toBe(400);
    expect(payload.operation).toBe("set_item_tags");
    expect(payload.error).toBe("tags.1 must be a non-empty string");
    expect(payload.details).toEqual({ request: body });
  });

  it("labels an unknown operation carried by the raw body", async () => {
    const body = { operation: "not_an_operation" };
    const { status, payload } = await writeFailure(body);
    expect(status).toBe(400);
    expect(payload.operation).toBe("not_an_operation");
    expect(payload.error).toBe("Unsupported operation: not_an_operation");
    expect(payload.details).toEqual({ request: body });
  });
});
