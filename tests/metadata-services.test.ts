import { expect, test } from "bun:test";
import { identifyByService } from "../src/metadata-services";
import { answered } from "../src/source-results";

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
