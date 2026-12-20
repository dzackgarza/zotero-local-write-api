import { beforeEach, describe, expect, it } from "bun:test";

import { handleMergeItems } from "../src/item-copy-merge";

type MockTag = { tag: string; type: number };
type MockRelations = Record<string, string[]>;

type MockItemOptions = {
  key: string;
  regular?: boolean;
  tags?: MockTag[];
  relations?: MockRelations;
  noteIDs?: number[];
  attachmentIDs?: number[];
};

type MockItem = ReturnType<typeof makeItem>;

function setGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function itemURI(item: MockItem): string {
  return `http://zotero.org/users/0/items/${item.key}`;
}

async function expectRejects(promise: Promise<unknown>, message: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(message);
}

function makeItem(options: MockItemOptions) {
  let writes: string[] = [];
  let item = {
    key: options.key,
    deleted: false,
    writes,
    isRegularItem: () => options.regular === undefined || options.regular,
    getTags: () => options.tags === undefined ? [] : options.tags,
    getRelations: () => options.relations === undefined ? {} : options.relations,
    getNotes: () => options.noteIDs === undefined ? [] : options.noteIDs,
    getAttachments: () => options.attachmentIDs === undefined ? [] : options.attachmentIDs,
    setTags: () => {
      writes.push("setTags");
    },
    setRelations: () => {
      writes.push("setRelations");
    },
    saveTx: () => {
      writes.push("saveTx");
      return 1;
    },
  };
  return item;
}

type MergeCall = { master: MockItem; others: MockItem[] };

function installZotero(
  items: MockItem[],
  merge: (call: MergeCall) => Promise<void> = async () => {},
): MergeCall[] {
  let calls: MergeCall[] = [];
  let byKey = new Map(items.map((item) => [item.key, item]));
  setGlobal("PLUGIN_VERSION", "test");
  setGlobal("LOCAL_WRITE_PATH", "/write");
  setGlobal("Zotero", {
    debug: () => {},
    Libraries: { userLibraryID: 1 },
    URI: { getItemURI: itemURI },
    Items: {
      getByLibraryAndKey: (_libraryID: number, key: string) => {
        let found = byKey.get(key);
        return found === undefined ? false : found;
      },
      merge: async (master: MockItem, others: MockItem[]) => {
        let call = { master, others };
        calls.push(call);
        await merge(call);
      },
    },
  });
  return calls;
}

beforeEach(() => {
  setGlobal("Zotero", undefined);
});

describe("merge_items native delegation", () => {
  it("calls Zotero.Items.merge with the selected target as master and the source as merged item", async () => {
    let source = makeItem({ key: "SOURCE01" });
    let target = makeItem({ key: "TARGET01" });
    let calls = installZotero([source, target]);

    let result = await handleMergeItems({ operation: "merge_items", source_key: source.key, target_key: target.key });

    expect(calls).toEqual([{ master: target, others: [source] }]);
    expect(result.operation).toBe("merge_items");
    expect(result.details).toEqual({
      source_key: "SOURCE01",
      target_key: "TARGET01",
      transferred: { attachments: 0, notes: 0, tags: 0, relations: 0 },
    });
    expect(source.writes).toEqual([]);
    expect(target.writes).toEqual([]);
    expect(source.deleted).toBe(false);
  });

  it("reports source-derived counts without counting native replacement relations or promotions", async () => {
    let source = makeItem({
      key: "SOURCE01",
      tags: [
        { tag: "shared", type: 0 },
        { tag: "source-only", type: 0 },
        { tag: "duplicate", type: 0 },
        { tag: "duplicate", type: 0 },
      ],
      noteIDs: [1, 2, 3],
      attachmentIDs: [11, 12],
      relations: {
        "dc:relation": [itemURI(makeItem({ key: "THIRD01" })), itemURI(makeItem({ key: "TARGET01" })), itemURI(makeItem({ key: "THIRD01" }))],
        "owl:sameAs": ["http://example.org/a", "http://example.org/b"],
      },
    });
    let target = makeItem({
      key: "TARGET01",
      tags: [{ tag: "shared", type: 1 }],
      relations: { "dc:relation": [itemURI(makeItem({ key: "THIRD01" }))] },
    });
    let calls = installZotero([source, target]);

    let result = await handleMergeItems({ operation: "merge_items", source_key: source.key, target_key: target.key });

    expect(calls).toEqual([{ master: target, others: [source] }]);
    expect(result.details.transferred).toEqual({
      attachments: 2,
      notes: 3,
      tags: 2,
      relations: 2,
    });
    expect(source.writes).toEqual([]);
    expect(target.writes).toEqual([]);
  });

  it("propagates a native transaction failure without performing adapter mutations or recovery", async () => {
    let source = makeItem({ key: "SOURCE01" });
    let target = makeItem({ key: "TARGET01" });
    installZotero([source, target], async () => {
      throw new Error("native transaction rolled back");
    });

    await expectRejects(
      handleMergeItems({ operation: "merge_items", source_key: source.key, target_key: target.key }),
      "native transaction rolled back",
    );
    expect(source.writes).toEqual([]);
    expect(target.writes).toEqual([]);
    expect(source.deleted).toBe(false);
    expect(target.deleted).toBe(false);
  });

  it("keeps identity and regular-item validation before the native call", async () => {
    let source = makeItem({ key: "SOURCE01" });
    let target = makeItem({ key: "TARGET01" });
    let calls = installZotero([source, target]);

    await expectRejects(
      handleMergeItems({ operation: "merge_items", source_key: "SOURCE01", target_key: "SOURCE01" }),
      "Source and target items must be different",
    );

    let attachment = makeItem({ key: "ATTACH01", regular: false });
    installZotero([attachment, target]);
    await expectRejects(
      handleMergeItems({ operation: "merge_items", source_key: attachment.key, target_key: target.key }),
      "merge_items requires two regular Zotero items",
    );

    expect(calls).toEqual([]);
  });
});
