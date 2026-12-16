import { expect, test } from "bun:test";

import { createZoteroLocalWriteClient } from "../../src/client";
import { liveSetting } from "./settings";

const client = createZoteroLocalWriteClient(liveSetting("ZOTERO_LOCAL_BASE_URL"));

type FailureReply = {
  success: false;
  operation: string;
  stage: string;
  error: string;
};

async function thrownFailure(expression: string): Promise<FailureReply> {
  const { data, error, response } = await client.POST("/write", {
    body: { operation: "run_javascript", code: `throw ${expression};` },
  });
  expect(response.status).toBe(500);
  expect(data).toBeUndefined();
  expect(error).toBeDefined();
  const payload = error as FailureReply;
  expect(payload.success).toBe(false);
  expect(payload.operation).toBe("run_javascript");
  expect(typeof payload.error).toBe("string");
  expect(payload.error.trim().length).toBeGreaterThan(0);
  return payload;
}

test("carries an ordinary Error message", async () => {
  const payload = await thrownFailure('new Error("live ordinary failure")');
  expect(payload.stage).toBe("write_endpoint");
  expect(payload.error).toBe("live ordinary failure");
});

test("carries a non-empty string rejection", async () => {
  const payload = await thrownFailure('"live translator exploded"');
  expect(payload.error).toBe("live translator exploded");
});

test("carries null and undefined without dropping the error field", async () => {
  expect((await thrownFailure("null")).error).toBe("null");
  expect((await thrownFailure("undefined")).error).toBe("undefined");
});

test("carries a non-empty error for an Error with no message", async () => {
  expect((await thrownFailure('new Error("")')).error).toBe("Error");
});

test("carries a non-Error object as its JSON form", async () => {
  expect((await thrownFailure('{ code: 7, message: "" }')).error).toBe('{"code":7,"message":""}');
});

test("keeps the 400 status and message of an ApiError", async () => {
  const { data, error, response } = await client.POST("/write", {
    body: { operation: "import_by_identifier", identifier: "not an identifier" },
  });
  expect(response.status).toBe(400);
  expect(data).toBeUndefined();
  expect(error).toBeDefined();
  expect(error?.success).toBe(false);
  expect(error?.operation).toBe("import_by_identifier");
  expect(error?.error).toBe("Could not parse identifier");
});
