import { beforeEach, expect, mock, test } from "bun:test";
import { EXTERNAL_SERVICES, identifyByService } from "../src/metadata-services";
import { answered } from "../src/source-results";

const httpRequest = mock(async (_method: string, url: string, options: any) => {
  if (url.startsWith("https://api.crossref.org/works?")) {
    return { status: 200, response: { message: { items: [] } }, responseText: "" };
  }
  if (url.startsWith("https://openlibrary.org/search.json?")) {
    return { status: 200, response: { docs: [] }, responseText: "" };
  }
  if (url.startsWith("https://api.zbmath.org/v1/document/_search?")) {
    return { status: 404, response: null, responseText: "" };
  }
  if (url.startsWith("https://export.arxiv.org/api/query?")) {
    return {
      status: 200,
      responseXML: { getElementsByTagNameNS: () => [] },
      responseText: "",
    };
  }
  throw new Error("unexpected url: " + url);
});

function installZotero() {
  (globalThis as any).EXTERNAL_SERVICE_CANDIDATE_LIMIT = 5;
  Object.defineProperty(globalThis, "Zotero", {
    configurable: true,
    value: {
      Utilities: { removeDiacritics: (value: string) => value },
      Date: { strToDate: () => ({ year: undefined }) },
      HTTP: { request: httpRequest },
      Translate: {
        Search: class {
          async getTranslators() {
            return [];
          }
          setIdentifier() {}
          setTranslator() {}
          async translate() {
            return [];
          }
        },
      },
    },
  });
}

beforeEach(() => {
  httpRequest.mockClear();
  installZotero();
});

function serviceByName(name: string) {
  let service = EXTERNAL_SERVICES.find((entry) => entry.name === name);
  if (!service) throw new Error("missing service: " + name);
  return service;
}

test("external service URLs use URLSearchParams and preserve decoded parameter values", async () => {
  let seed = {
    title: 'A+B & C/Δ: "quote"?',
    surname: "O'Hara & Sons",
    year: "2024",
  };

  await serviceByName("Crossref").search(seed);
  await serviceByName("zbMATH Open").search(seed);
  await serviceByName("arXiv").search(seed);
  await serviceByName("Open Library").search(seed);

  let crossrefUrl = new URL(httpRequest.mock.calls[0][1] as string);
  expect(crossrefUrl.origin + crossrefUrl.pathname).toBe("https://api.crossref.org/works");
  expect(crossrefUrl.searchParams.get("rows")).toBe("5");
  expect(crossrefUrl.searchParams.get("select")).toBe("DOI,title,author,issued");
  expect(crossrefUrl.searchParams.get("query.bibliographic")).toBe(seed.title);
  expect(crossrefUrl.searchParams.get("query.author")).toBe(seed.surname);

  let zbmathUrl = new URL(httpRequest.mock.calls[1][1] as string);
  expect(zbmathUrl.origin + zbmathUrl.pathname).toBe(
    "https://api.zbmath.org/v1/document/_search",
  );
  expect(zbmathUrl.searchParams.get("page")).toBe("0");
  expect(zbmathUrl.searchParams.get("results_per_page")).toBe("5");
  expect(zbmathUrl.searchParams.get("search_string")).toBe(
    'ti:"' + seed.title + '" au:' + seed.surname,
  );

  let arxivUrl = new URL(httpRequest.mock.calls[2][1] as string);
  expect(arxivUrl.origin + arxivUrl.pathname).toBe("https://export.arxiv.org/api/query");
  expect(arxivUrl.searchParams.get("max_results")).toBe("5");
  expect(arxivUrl.searchParams.get("search_query")).toBe(
    'ti:"' + seed.title + '" AND au:' + seed.surname,
  );

  let openLibraryUrl = new URL(httpRequest.mock.calls[3][1] as string);
  expect(openLibraryUrl.origin + openLibraryUrl.pathname).toBe(
    "https://openlibrary.org/search.json",
  );
  expect(openLibraryUrl.searchParams.get("limit")).toBe("5");
  expect(openLibraryUrl.searchParams.get("fields")).toBe(
    "key,title,author_name,first_publish_year,editions,editions.isbn",
  );
  expect(openLibraryUrl.searchParams.get("title")).toBe(seed.title);
  expect(openLibraryUrl.searchParams.get("author")).toBe(seed.surname);

  // No double-encoding: decoded values round-trip exactly.
  expect(crossrefUrl.search).not.toContain("%2525");
  expect(crossrefUrl.search).not.toContain("%252B");
});

test("metadata fallback identifies a compound surname within one author", async () => {
  let title = "Smoothness, semi-stability and alterations";
  let seed = { title, surname: "de Jong", year: "1996" };
  let identifier = { DOI: "10.1007/BF02698644" };
  let previous = Object.getOwnPropertyDescriptor(globalThis, "Zotero");
  class Search {
    setIdentifier(value: typeof identifier) {
      expect(value).toEqual(identifier);
    }
    async getTranslators() {
      return ["test-translator"];
    }
    setTranslator() {}
    async translate() {
      return [{ itemType: "journalArticle", title, ...identifier }];
    }
  }
  Object.defineProperty(globalThis, "Zotero", {
    configurable: true,
    value: {
      Utilities: { removeDiacritics: (value: string) => value },
      Date: { strToDate: (date: string) => ({ year: date.slice(0, 4) }) },
      HTTP: { request: httpRequest },
      Translate: { Search },
    },
  });
  try {
    let identify = (authors: string[], year = "1996", surname = seed.surname) =>
      identifyByService(
        { name: "fixture", search: async () => answered([{ title, authors, year, identifier }]) },
        { ...seed, surname },
      );
    for (let name of ["De Jong", "A. J. de Jong"]) {
      expect(await identify([name])).toMatchObject({
        outcome: "identified",
        found: { json: identifier },
      });
    }
    expect((await identify(["W. Jong"])).outcome).toBe("no_match");
    expect((await identify(["A. De", "J. Jong"])).outcome).toBe("no_match");
    expect((await identify(["A. de Jong"], "1995")).outcome).toBe("no_match");
    expect((await identify(["John Tate"], "1996", "Tate")).outcome).toBe("identified");
  } finally {
    if (previous) Object.defineProperty(globalThis, "Zotero", previous);
    else Reflect.deleteProperty(globalThis, "Zotero");
  }
});
