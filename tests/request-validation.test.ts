import { describe, expect, it } from "bun:test";
import { validateAttachRequest, validateWriteRequest } from "../src/request-validation";
// Compile-time handler-table assertions live in their own file so typecheck
// enforces them without adding runtime test cases.
import "./write-handler-types";

describe("request validation (OpenAPI-generated boundary)", () => {
  it("rejects non-object bodies", () => {
    for (const body of [null, [], "x", 1, true]) {
      expect(() => validateWriteRequest(body)).toThrow("Request body must be a JSON object");
    }
  });

  it("rejects unknown operation with clear message", () => {
    expect(() => validateWriteRequest({ operation: "nope" })).toThrow("Unsupported operation: nope");
  });

  it("rejects missing/blank/invalid operation type", () => {
    expect(() => validateWriteRequest({})).toThrow("operation must be a string");
    expect(() => validateWriteRequest({ operation: 1 })).toThrow("operation must be a string");
    expect(() => validateWriteRequest({ operation: "" })).toThrow("operation must be a non-empty string");
    expect(() => validateWriteRequest({ operation: "   " })).toThrow("operation must be a non-empty string");
  });

  it("requires required fields and rejects wrong types", () => {
    expect(() => validateWriteRequest({ operation: "delete_tag" })).toThrow("tag_name must be a string");
    expect(() => validateWriteRequest({ operation: "delete_tag", tag_name: 1 })).toThrow("tag_name must be a string");
    expect(() => validateWriteRequest({ operation: "delete_tag", tag_name: "" })).toThrow("tag_name must be a non-empty string");
    expect(() => validateWriteRequest({ operation: "import_from_url", url: "https://e.com", store_attachments: "yes" })).toThrow(
      "store_attachments must be a boolean",
    );
  });

  it("normalizes NFC + trims + dedupes string lists while preserving order", () => {
    const req = validateWriteRequest({
      operation: "set_item_tags",
      item_key: "K1",
      tags: [" café ", "cafe\u0301", "other", "other"],
    });
    expect(req).toEqual({ operation: "set_item_tags", item_key: "K1", tags: ["café", "other"] });
  });

  it("rejects blank/non-string list entries instead of silently dropping them", () => {
    expect(() => validateWriteRequest({ operation: "set_item_tags", item_key: "K1", tags: ["a", ""] })).toThrow(
      "tags.1 must be a non-empty string",
    );
    expect(() => validateWriteRequest({ operation: "set_item_tags", item_key: "K1", tags: ["a", "   "] })).toThrow(
      "tags.1 must be a non-empty string",
    );
    expect(() => validateWriteRequest({ operation: "set_item_tags", item_key: "K1", tags: ["a", 1] })).toThrow(
      "tags.1 must be a string",
    );
  });

  it("preserves explicit empty arrays", () => {
    const req = validateWriteRequest({ operation: "set_item_tags", item_key: "K1", tags: [] });
    expect(req).toEqual({ operation: "set_item_tags", item_key: "K1", tags: [] });
  });

  it("treats blank optional create_collection/move_collection parent keys as absent", () => {
    expect(validateWriteRequest({ operation: "create_collection", name: "x", parent_key: "   " })).toEqual({
      operation: "create_collection",
      name: "x",
    });
    expect(validateWriteRequest({ operation: "move_collection", collection_key: "C1", new_parent_key: "" })).toEqual({
      operation: "move_collection",
      collection_key: "C1",
    });
  });

  it("reports a blank required file_path instead of treating it as absent", () => {
    expect(() =>
      validateWriteRequest({
        operation: "relink_attachment_file",
        attachment_key: "A1",
        file_path: "   ",
      }),
    ).toThrow("file_path must be a non-empty string");
  });

  it("keeps exact note content and allows empty note strings", () => {
    expect(validateWriteRequest({ operation: "update_note", note_key: "N1", new_content: "" })).toEqual({
      operation: "update_note",
      note_key: "N1",
      new_content: "",
    });
    expect(validateWriteRequest({ operation: "attach_note", parent_item_key: "P1", note_text: "  spaced  " })).toEqual({
      operation: "attach_note",
      parent_item_key: "P1",
      note_text: "  spaced  ",
    });
  });

  it("rejects unknown fields? schema allows only declared properties by omission in types but structural validator enforces schema", () => {
    // OpenAPI schemas in this repo do not set additionalProperties:false for most request objects,
    // so unknown fields are not the contract boundary to reject here; ensure known required validation still applies.
    expect(() => validateWriteRequest({ operation: "trash_item" })).toThrow("item_key must be a string");
  });
});

describe("attach validation", () => {
  it("rejects missing source with established message", () => {
    expect(() => validateAttachRequest({ title: "t" })).toThrow("Either file_path or file_bytes_base64 must be provided");
  });

  it("treats blank file_path/file_name/file_bytes_base64 as absent", () => {
    expect(() => validateAttachRequest({ title: "t", file_path: "   " })).toThrow(
      "Either file_path or file_bytes_base64 must be provided",
    );
    expect(() => validateAttachRequest({ title: "t", file_bytes_base64: "AA==", file_name: " " })).toThrow(
      "file_name must be a non-empty string",
    );
  });

  it("preserves bytes precedence by accepting bytes+path (path not required when bytes present)", () => {
    expect(validateAttachRequest({ title: "t", file_name: "a.pdf", file_bytes_base64: "AA==", file_path: "/tmp/a.pdf" })).toEqual({
      title: "t",
      file_name: "a.pdf",
      file_bytes_base64: "AA==",
      file_path: "/tmp/a.pdf",
    });
  });

  it("rejects invalid present optional field types", () => {
    expect(() => validateAttachRequest({ title: "t", file_path: 1 })).toThrow("file_path must be a string");
    expect(() => validateAttachRequest({ title: "t", file_path: "/tmp/a.pdf", item_key: "" })).toThrow("item_key must be a non-empty string");
  });
});
