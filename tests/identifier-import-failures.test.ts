import { beforeEach, describe, expect, it } from "bun:test";
import { handleWriteRequest } from "../src/write";

// The real write dispatch and import_by_identifier handler run against a Zotero stand-in.
// The Search stand-in follows the order of Zotero.Translate.Search#complete
// (zotero/translate src/translation/translate.js): the translator's own failure reaches
// complete(false, error), and when the last translator produced no item the error is
// replaced with ERROR_NO_RESULTS before translate() rejects. The production wrapper must
// capture the first value and the response must still carry the replacement.
// Define the ambient add-on globals directly on globalThis; no double cast is needed.
function setGlobal(name: "PLUGIN_VERSION" | "LOCAL_WRITE_PATH" | "Zotero", value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

type Scenario =
  | "success"
  | "http-403"
  | "http-403-other-host"
  | "http-403-lookalike-host"
  | "no-result"
  | "alternate"
  | "no-translator";
let scenario: Scenario = "success";
let translateCalls = 0;

type ItemJSON = Record<string, unknown>;
const savedItem = {
  key: "ITEMKEY1",
  id: 101,
  getField(field: string) {
    if (field === "title") {
      return "Fake title";
    }
    if (field === "citationKey") {
      return "fake2024";
    }
    return "";
  },
};
const resultItem: ItemJSON = {
  itemType: "preprint",
  title: "Fake title",
  arXiv: "1111.3209",
};

function http403(url = "https://export.arxiv.org/api/query?id_list=1111.3209&max_results=1"): {
  message: string;
  status: number;
  url: string;
} {
  // Zotero.HTTP.UnexpectedStatusException is an Error-like object, not an Error subclass:
  // its prototype is Object.create(Error.prototype) and it carries the response status and
  // URL alongside the message (zotero/zotero chrome/content/zotero/xpcom/http.js).
  const error = Object.create(Error.prototype) as {
    message: string;
    status: number;
    url: string;
  };
  error.message = `HTTP GET ${url} failed with status code 403`;
  error.status = 403;
  error.url = url;
  return error;
}

// A DOI resolver's 403 whose URL happens to contain the arXiv DOI. Its diagnostic text
// contains "arxiv", but its origin does not, so it is not an arXiv API refusal.
const CROSSREF_403_URL = "https://api.crossref.org/works/10.48550/arXiv.1111.3209";

// A lookalike host: the suffix must match on a label boundary, not merely contain the
// arXiv domain.
const LOOKALIKE_403_URL = "https://evil-arxiv.org/api/query?id_list=1111.3209";

function deferred<T>() {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

class FakeSearch {
  translator: { label: string }[] = [];
  newItems: ItemJSON[] = [];
  private pending = deferred<ItemJSON[]>();
  private calls = 0;

  setIdentifier(_identifier: unknown) {}

  async getTranslators() {
    return scenario === "no-translator"
      ? []
      : scenario === "alternate"
        ? [{ label: "arXiv.org" }, { label: "DOI.org" }]
        : [{ label: "arXiv.org" }];
  }

  setTranslator(translators: unknown) {
    this.translator = translators as { label: string }[];
  }

  translate(): Promise<ItemJSON[]> {
    translateCalls++;
    if (this.calls++ === 0 && scenario === "success") {
      return Promise.resolve([resultItem]);
    }
    if (this.calls > 1) {
      // Only the alternate-translator path translates a second time.
      this.pending.resolve([resultItem]);
      return this.pending.promise;
    }
    queueMicrotask(() => {
      if (scenario === "http-403") {
        this.complete(false, http403());
      } else if (scenario === "http-403-other-host") {
        this.complete(false, http403(CROSSREF_403_URL));
      } else if (scenario === "http-403-lookalike-host") {
        this.complete(false, http403(LOOKALIKE_403_URL));
      } else if (scenario === "alternate") {
        this.complete(false, http403());
      } else if (scenario === "no-result") {
        this.complete(false, undefined);
      }
    });
    return this.pending.promise;
  }

  // Models Zotero.Translate.Search#complete: an item-less failure tries the next
  // translator, and the last one is replaced with ERROR_NO_RESULTS.
  complete(returnValue: boolean, error?: unknown) {
    if (!returnValue && this.newItems.length === 0 && this.translator.length > 0) {
      if (this.translator.length > 1) {
        this.translator.shift();
        this.translate();
        return;
      }
      error = "No items returned from any translator";
    }
    if (returnValue) {
      this.pending.resolve(this.newItems);
    } else {
      this.pending.reject(error);
    }
  }
}

class FakeItemSaver {
  static ATTACHMENT_MODE_DOWNLOAD = 2;
  static ATTACHMENT_MODE_IGNORE = 0;
  static ATTACHMENT_MODE_FILE = 1;
  async saveItems() {
    return [savedItem];
  }
}

function installZotero() {
  setGlobal("Zotero", {
    debug: () => {},
    Libraries: { userLibraryID: 1 },
    Utilities: {
      extractIdentifiers: () => [{ arXiv: "1111.3209" }],
      removeDiacritics: (value: string) => value,
      cleanDOI: (value: string) => value,
      cleanISBN: (value: string) => value,
      toISBN13: (value: string) => value,
    },
    ItemFields: { getID: () => 1, getTypeFieldsFromBase: () => [1] },
    ItemTypes: { getID: () => 1 },
    DB: { queryAsync: async () => [] },
    Items: { getAsync: async () => false },
    Translate: { Search: FakeSearch, ItemSaver: FakeItemSaver },
  });
  setGlobal("PLUGIN_VERSION", "test");
  setGlobal("LOCAL_WRITE_PATH", "/write");
}

async function writeArxiv(): Promise<{
  status: number;
  payload: Record<string, unknown> & { error?: string; success?: boolean };
}> {
  const [status, contentType, text] = await handleWriteRequest({
    operation: "import_by_identifier",
    identifier: "arXiv:1111.3209",
  });
  expect(contentType).toBe("application/json");
  return { status, payload: JSON.parse(text) };
}

beforeEach(() => {
  scenario = "success";
  translateCalls = 0;
  installZotero();
});

describe("import_by_identifier failure causes", () => {
  it("names an arXiv HTTP 403 refusal instead of only the generic search error", async () => {
    scenario = "http-403";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(500);
    expect(payload.success).toBe(false);
    expect(typeof payload.error).toBe("string");
    expect(payload.error).toContain("arXiv API refused");
    expect(payload.error).toContain("HTTP 403");
    expect(payload.error).toContain("export.arxiv.org");
    // The thrown value is still carried, as the universal failure contract requires.
    expect(payload.error).toContain("No items returned from any translator");
  });

  it("does not attribute a different host's 403 to the arXiv API", async () => {
    // The URL names the arXiv DOI, so its diagnostic text contains "arxiv"; only the
    // structured origin can show that api.crossref.org answered, not the arXiv API.
    scenario = "http-403-other-host";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(500);
    expect(payload.success).toBe(false);
    expect(payload.error).not.toContain("arXiv API refused");
    expect(payload.error).toContain("No item imported");
    expect(payload.error).toContain("api.crossref.org");
    expect(payload.error).toContain("status code 403");
  });

  it("does not treat a lookalike host as the arXiv API", async () => {
    scenario = "http-403-lookalike-host";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(500);
    expect(payload.success).toBe(false);
    expect(payload.error).not.toContain("arXiv API refused");
    expect(payload.error).toContain("evil-arxiv.org");
    expect(payload.error).toContain("status code 403");
  });

  it("does not fabricate a refusal for a genuine no-result failure", async () => {
    scenario = "no-result";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(500);
    expect(payload.success).toBe(false);
    expect(payload.error).toContain("No items returned from any translator");
    expect(payload.error).not.toContain("refused");
    expect(payload.error).not.toContain("403");
  });

  it("imports an identifier successfully through the same path", async () => {
    scenario = "success";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(200);
    expect(payload.success).toBe(true);
    expect(payload.operation).toBe("import_by_identifier");
    expect(payload.item_keys).toEqual(["ITEMKEY1"]);
    expect(payload.citation_keys).toEqual(["fake2024"]);
    expect(payload.existing).toEqual([false]);
  });

  it("keeps trying an alternate translator after a captured failure", async () => {
    scenario = "alternate";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(200);
    expect(payload.success).toBe(true);
    expect(payload.item_keys).toEqual(["ITEMKEY1"]);
    expect(translateCalls).toBe(2);
  });

  it("keeps the 404 when no translator resolves the identifier", async () => {
    scenario = "no-translator";
    const { status, payload } = await writeArxiv();
    expect(status).toBe(404);
    expect(payload.success).toBe(false);
    expect(payload.error).toBe('No translator available for identifier: {"arXiv":"1111.3209"}');
  });
});
