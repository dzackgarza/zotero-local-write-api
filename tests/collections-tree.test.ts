import { beforeEach, describe, expect, it } from "bun:test";
import { handleGetCollectionsTree } from "../src/collections";

type FakeCollection = {
  key: string;
  name: string;
  parentKey: string | false;
  deleted: boolean;
};

function setGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function fakeCollection(c: FakeCollection): FakeCollection {
  return c;
}

beforeEach(() => {
  setGlobal("PLUGIN_VERSION", "test");
  const all = [
    fakeCollection({ key: "CROOT", name: "Root", parentKey: false, deleted: false }),
    fakeCollection({ key: "CCHILD", name: "Child", parentKey: "CROOT", deleted: false }),
    fakeCollection({ key: "CGRAND", name: "Grandchild", parentKey: "CCHILD", deleted: false }),
    fakeCollection({ key: "CTRASH", name: "Trashed", parentKey: "CROOT", deleted: true }),
    fakeCollection({ key: "COTHER", name: "Other root", parentKey: false, deleted: false }),
  ];
  setGlobal("Zotero", {
    debug: () => {},
    Libraries: { userLibraryID: 1 },
    Collections: {
      getByLibrary: (_libraryID: number, _recursive: boolean, includeDeleted?: boolean) =>
        includeDeleted ? all : all.filter((c) => !c.deleted),
    },
  });
});

describe("get_collections_tree", () => {
  it("returns non-trashed collections as a deterministic nested tree", () => {
    const result = handleGetCollectionsTree({ operation: "get_collections_tree" }) as any;
    expect(result.success).toBe(true);
    expect(result.operation).toBe("get_collections_tree");
    expect(result.details.collection_count).toBe(4);
    expect(result.details.collections.map((c: any) => c.collection_key)).toEqual(["COTHER", "CROOT"]);
    expect(result.details.collections[1]).toEqual({
      collection_key: "CROOT",
      collection_name: "Root",
      parent_key: null,
      children: [
        {
          collection_key: "CCHILD",
          collection_name: "Child",
          parent_key: "CROOT",
          children: [
            {
              collection_key: "CGRAND",
              collection_name: "Grandchild",
              parent_key: "CCHILD",
              children: [],
            },
          ],
        },
      ],
    });
    expect(result.details.collections[0]).toEqual({
      collection_key: "COTHER",
      collection_name: "Other root",
      parent_key: null,
      children: [],
    });
  });

  it("includes trashed collections when include_trashed is true", () => {
    const result = handleGetCollectionsTree({ operation: "get_collections_tree", include_trashed: true }) as any;
    expect(result.details.collection_count).toBe(5);
    const root = result.details.collections.find((c: any) => c.collection_key === "CROOT");
    expect(root.children.map((c: any) => c.collection_key)).toEqual(["CCHILD", "CTRASH"]);
  });

  it("excludes trashed collections by default", () => {
    const result = handleGetCollectionsTree({ operation: "get_collections_tree", include_trashed: false }) as any;
    const keys = JSON.stringify(result.details.collections);
    expect(keys).not.toContain("CTRASH");
  });

  it("rejects a non-boolean include_trashed", () => {
    expect(() => handleGetCollectionsTree({ operation: "get_collections_tree", include_trashed: "yes" } as any)).toThrow(
      "include_trashed must be a boolean",
    );
  });
});

describe("get_collections_tree via write handler", () => {
  it("rejects non-boolean include_trashed with 400 envelope", async () => {
    setGlobal("LOCAL_WRITE_PATH", "/write");
    const { handleWriteRequest } = await import("../src/write");
    const [status, contentType, text] = await handleWriteRequest({
      operation: "get_collections_tree",
      include_trashed: "yes",
    });
    expect(status).toBe(400);
    expect(contentType).toBe("application/json");
    const payload = JSON.parse(text) as any;
    expect(payload.success).toBe(false);
    expect(payload.error).toBe("include_trashed must be a boolean");
  });
});
