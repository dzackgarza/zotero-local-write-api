import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { spawn as nodeSpawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type IntakeManifest,
  type IntakeSpawner,
  intakeEnvelope,
  intakeSourcesPayload,
  loadIntakeManifest,
  parseIntakeManifest,
  registerIntakeEndpoints,
  runIntakePlugin,
  stageIntakePlugins,
  unregisterIntakeEndpoints,
} from "../src/intake";

const ROOT = join(import.meta.dir, "..");
const VENDOR = join(ROOT, "vendor", "intake-plugins");
const REQUIRED = ["zbmath", "numdam", "doi", "isbn", "arxiv", "crossref"];

function setGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

// The production spawner delegates to Gecko's Subprocess module; in Bun the
// same argv contract is executed through Node's process API instead. Everything
// above the process boundary (manifest parsing, argv order, output validation,
// envelope rendering, route registration) is the production code.
const spawn: IntakeSpawner = async (command, args, cwd) => {
  const child = nodeSpawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const reader = (stream: NodeJS.ReadableStream) => {
    const iterator = stream[Symbol.asyncIterator]();
    const decoder = new TextDecoder();
    return {
      async readString(): Promise<string> {
        const next = await iterator.next();
        if (next.done) return "";
        return decoder.decode(next.value as Uint8Array, { stream: true });
      },
    };
  };
  return {
    stdout: reader(child.stdout),
    stderr: reader(child.stderr),
    wait: () => new Promise((resolve) => child.on("close", (code) => resolve({ exitCode: code ?? -1 }))),
    kill: () => child.kill(),
  };
};

const fixtures: Record<string, string> = {
  "zbmath-json": JSON.stringify({
    status: { status_code: 200, nr_total_results: 1 },
    result: [{
      year: "1965",
      title: { title: "Fuzzy sets" },
      contributors: { authors: [{ name: "Zadeh, L. A." }] },
      source: { pages: "338-353", series: [{ title: "Information and Control", volume: "8" }] },
      links: [{ type: "doi", identifier: "10.1016/S0019-9958(65)90241-X" }],
    }],
  }),
  "numdam-page": `<html><pre id="bibtex-div">@article{AIF_1949__1__1_0,
  title = {Notice n&#39;ecrologique},
  year = {1949}
}</pre></html>`,
  "crossref-bibtex": "@article{fixture2024, title={Fixture}, author={A. Author}, year={2024}}\n",
  "isbn-json": JSON.stringify({
    "ISBN:9780387902449": {
      title: "Algebraic Geometry",
      authors: [{ name: "Robin Hartshorne" }],
      publishers: [{ name: "Springer" }],
      publish_date: "1997",
    },
  }),
};

let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/_search") {
        if (url.searchParams.get("search_string") === "an:1234.56789") {
          return new Response(JSON.stringify({
            status: { status_code: 200, nr_total_results: 0 },
            result: [],
          }));
        }
        return new Response(fixtures["zbmath-json"]);
      }
      if (url.pathname.startsWith("/item/")) return new Response(fixtures["numdam-page"]);
      if (url.pathname.startsWith("/works/")) return new Response(fixtures["crossref-bibtex"]);
      if (url.pathname.startsWith("/bibtex/")) return new Response(fixtures["crossref-bibtex"]);
      if (url.pathname.startsWith("/10.")) return new Response(fixtures["crossref-bibtex"]);
      if (url.pathname === "/api/books") return new Response(fixtures["isbn-json"]);
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}/`;
  process.env.ZOTERO_INTAKE_ZBMATH_BASE_URL = base;
  process.env.ZOTERO_INTAKE_NUMDAM_BASE_URL = base;
  process.env.ZOTERO_INTAKE_DOI_BASE_URL = base;
  process.env.ZOTERO_INTAKE_DOI_FALLBACK_BASE_URL = base;
  process.env.ZOTERO_INTAKE_CROSSREF_BASE_URL = base;
  process.env.ZOTERO_INTAKE_ARXIV_BASE_URL = base;
  process.env.ZOTERO_INTAKE_ISBN_BASE_URL = base;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  setGlobal("PLUGIN_VERSION", "test");
  setGlobal("INTAKE_PATH_PREFIX", "/intake");
  setGlobal("INTAKE_SOURCES_PATH", "/intake/sources");
  setGlobal("Zotero", { debug: () => {}, Server: { Endpoints: {} }, Prefs: { get: () => undefined } });
});

const examples: Record<string, string> = {
  zbmath: "0139.24606",
  numdam: "10.5802/aif.1",
  doi: "10.1007/BF01388432",
  isbn: "978-0-387-90244-9",
  arxiv: "2401.01234",
  crossref: "10.1007/BF01388432",
};

describe("vendored plugin repository", () => {
  it("declares the six required sources and a safe explicit invocation for each", async () => {
    const manifest = await loadIntakeManifest(`file://${VENDOR}/`);
    expect(manifest.plugins.map((plugin) => plugin.id)).toEqual(REQUIRED);
    for (const plugin of manifest.plugins) {
      expect(plugin.command.length).toBeGreaterThan(0);
      expect(manifest.files).toContain(plugin.command[1]);
      expect(plugin.sourceUrlTemplate).toContain("{");
    }
  });

  it("rejects duplicate ids, unsafe paths and invalid regular expressions", () => {
    const baseManifest = {
      schemaVersion: 1,
      name: "test",
      version: "1.0.0",
      files: ["resolve.mjs"],
      plugins: [{
        id: "example",
        name: "Example",
        description: "Test",
        version: "1.0.0",
        command: ["node", "resolve.mjs"],
        inputPattern: "^[a-z]+$",
        sourceUrlTemplate: "https://example.test/{id}",
      }],
    };
    expect(parseIntakeManifest(JSON.stringify(baseManifest)).plugins).toHaveLength(1);
    expect(() => parseIntakeManifest(JSON.stringify({ ...baseManifest, files: ["../secret"] }))).toThrow("manifest files must be safe relative paths");
    expect(() => parseIntakeManifest(JSON.stringify({ ...baseManifest, plugins: [baseManifest.plugins[0], baseManifest.plugins[0]] }))).toThrow("duplicate intake plugin id: example");
    expect(() => parseIntakeManifest(JSON.stringify({
      ...baseManifest,
      plugins: [{ ...baseManifest.plugins[0], inputPattern: "(" }],
    }))).toThrow(/plugin example has an invalid inputPattern/);
  });

  it("rejects invalid manifests with useful diagnostics (AC1)", () => {
    const base = {
      schemaVersion: 1,
      name: "test",
      version: "1.0.0",
      files: ["resolve.mjs"],
      plugins: [{
        id: "example",
        name: "Example",
        description: "Test",
        version: "1.0.0",
        command: ["node", "resolve.mjs"],
        inputPattern: "^[a-z]+$",
        sourceUrlTemplate: "https://example.test/{id}",
      }],
    };
    expect(() => parseIntakeManifest("{nope")).toThrow(/not JSON/);
    expect(() => parseIntakeManifest(JSON.stringify([]))).toThrow("intake plugin manifest must be an object");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, schemaVersion: 2 }))).toThrow("unsupported intake plugin manifest schemaVersion: 2");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, name: " " }))).toThrow("manifest name must be a non-empty string");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, version: "" }))).toThrow("manifest version must be a non-empty string");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, files: [] }))).toThrow("manifest files must be a non-empty array of non-empty strings");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, files: ["ok", ""] }))).toThrow("manifest files must be a non-empty array of non-empty strings");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [] }))).toThrow("manifest plugins must be a non-empty array");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: ["nope"] }))).toThrow("manifest plugin 0 must be an object");
    // missing/blank fields
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], id: "" }] }))).toThrow("plugin 0 id must be a non-empty string");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], name: "" }] }))).toThrow("plugin example name must be a non-empty string");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], command: [] }] }))).toThrow("plugin example command must be a non-empty array of non-empty strings");
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], command: ["node", ""] }] }))).toThrow("plugin example command must be a non-empty array of non-empty strings");
    // invalid command (unsafe path / not safe executable name)
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], command: ["../bad", "resolve.mjs"] }] }))).toThrow("plugin example command must be an interpreter name or a safe relative path");
    // invalid optional example
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], example: "" }] }))).toThrow("plugin example example must be a non-empty string");
    // absent placeholder
    expect(() => parseIntakeManifest(JSON.stringify({ ...base, plugins: [{ ...base.plugins[0], sourceUrlTemplate: "https://example.test/nope" }] }))).toThrow("plugin example sourceUrlTemplate needs an {id} placeholder");
  });

  it("preserves valid manifest fields, original string values, unknown-key projection and version rules (AC1)", () => {
    const manifest = {
      schemaVersion: 1,
      name: "test",
      version: "1.0.0",
      files: ["resolve.mjs"],
      extraTop: "ignored",
      plugins: [{
        id: "example",
        name: "Example",
        description: "Test",
        version: "1.0.0",
        command: ["node", "resolve.mjs"],
        inputPattern: "^[a-z]+$",
        sourceUrlTemplate: "https://example.test/{id}",
        example: "abc",
        unknownPluginField: "ignored",
      }],
    };
    const parsed = parseIntakeManifest(JSON.stringify(manifest));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.name).toBe("test");
    expect(parsed.version).toBe("1.0.0");
    expect(parsed.files).toEqual(["resolve.mjs"]);
    expect((parsed as unknown as Record<string, unknown>).extraTop).toBeUndefined();
    expect(parsed.plugins[0]).toEqual({
      id: "example",
      name: "Example",
      description: "Test",
      version: "1.0.0",
      command: ["node", "resolve.mjs"],
      inputPattern: "^[a-z]+$",
      sourceUrlTemplate: "https://example.test/{id}",
      example: "abc",
    });
    // original string values preserved (no trimming)
    const spaced = JSON.parse(JSON.stringify(manifest));
    spaced.plugins[0].name = "  spaced  ";
    // leading/trailing spaces mean it's non-blank but original value should be preserved
    const parsedSpaced = parseIntakeManifest(JSON.stringify(spaced));
    expect(parsedSpaced.plugins[0].name).toBe("  spaced  ");
  });

  it("keeps manifest parse outcomes stable on existing and combined-invalid cases (AC1 matrix)", () => {
    const baseManifest = {
      schemaVersion: 1,
      name: "test",
      version: "1.0.0",
      files: ["resolve.mjs"],
      plugins: [{
        id: "example",
        name: "Example",
        description: "Test",
        version: "1.0.0",
        command: ["node", "resolve.mjs"],
        inputPattern: "^[a-z]+$",
        sourceUrlTemplate: "https://example.test/{id}",
      }],
    };
    const cases: Array<[string, unknown, string | null]> = [
      ["valid", baseManifest, null],
      ["unsafe files", { ...baseManifest, files: ["../secret"] }, "manifest files must be safe relative paths"],
      ["duplicate ids", { ...baseManifest, plugins: [baseManifest.plugins[0], baseManifest.plugins[0]] }, "duplicate intake plugin id: example"],
      ["invalid regex", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], inputPattern: "(" }] }, "plugin example has an invalid inputPattern: SyntaxError: Invalid regular expression: missing )"],
      ["bad schemaVersion", { ...baseManifest, schemaVersion: 2 }, "unsupported intake plugin manifest schemaVersion: 2"],
      ["missing name", { ...baseManifest, name: "" }, "manifest name must be a non-empty string"],
      ["empty files", { ...baseManifest, files: [] }, "manifest files must be a non-empty array of non-empty strings"],
      ["non-string file", { ...baseManifest, files: ["ok", ""] }, "manifest files must be a non-empty array of non-empty strings"],
      ["empty plugins", { ...baseManifest, plugins: [] }, "manifest plugins must be a non-empty array"],
      ["plugin not object", { ...baseManifest, plugins: [null] }, "manifest plugin 0 must be an object"],
      ["missing id", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], id: "" }] }, "plugin 0 id must be a non-empty string"],
      ["empty command", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: [] }] }, "plugin example command must be a non-empty array of non-empty strings"],
      ["command non-string", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["node", ""] }] }, "plugin example command must be a non-empty array of non-empty strings"],
      ["unsafe command0", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["../bad", "resolve.mjs"] }] }, "plugin example command must be an interpreter name or a safe relative path"],
      ["command not array", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: "node" }] }, "plugin example command must be a non-empty array of non-empty strings"],
      ["inputPattern not string", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], inputPattern: 5 }] }, "plugin example inputPattern must be a non-empty string"],
      ["no placeholder", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], sourceUrlTemplate: "https://example.test/x" }] }, "plugin example sourceUrlTemplate needs an {id} placeholder"],
      ["sourceUrlTemplate empty", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], sourceUrlTemplate: "" }] }, "plugin example sourceUrlTemplate must be a non-empty string"],
      ["bad example", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], example: "" }] }, "plugin example example must be a non-empty string"],
      ["root not object", null, "intake plugin manifest must be an object"],
      ["root array", [1], "intake plugin manifest must be an object"],
      // combined-invalid matrix
      ["unsafe cmd0 + malformed subsequent", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["../bad", ""] }] }, "plugin example command must be an interpreter name or a safe relative path"],
      ["blank name + bad regex", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], name: "", inputPattern: "(" }] }, "plugin example name must be a non-empty string"],
      ["invalid file element + unsafe path", { ...baseManifest, files: ["", "../secret"] }, "manifest files must be a non-empty array of non-empty strings"],
      ["duplicate IDs with different data", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], id: "dup" }, { ...baseManifest.plugins[0], id: "dup", name: "Other" }] }, "duplicate intake plugin id: dup"],
      ["multiple bad plugins", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], inputPattern: "(" }, { ...baseManifest.plugins[0], id: "second", command: [] }] }, "plugin example has an invalid inputPattern: SyntaxError: Invalid regular expression: missing )"],
      ["unsafe cmd0 + second nonstring (issue case)", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["../bad", 5] }] }, "plugin example command must be an interpreter name or a safe relative path"],
      ["command [unsafe-only]", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["../bad"] }] }, "plugin example command must be an interpreter name or a safe relative path"],
      ["command [empty-string]", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: [""] }] }, "plugin example command must be an interpreter name or a safe relative path"],
      ["missing name field type", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], name: 5 }] }, "plugin example name must be a non-empty string"],
      ["bad example type", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], example: 5 }] }, "plugin example example must be a non-empty string"],
      ["plugin missing command", { ...baseManifest, plugins: [{ id: "x", name: "N", description: "D", version: "1", inputPattern: "a", sourceUrlTemplate: "https://x/{id}" }] }, "plugin x command must be a non-empty array of non-empty strings"],
      ["bad regex and bad template", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], inputPattern: "(", sourceUrlTemplate: "nope" }] }, "plugin example has an invalid inputPattern: SyntaxError: Invalid regular expression: missing )"],
      ["command first nonstring", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: [5, "x"] }] }, "plugin example command must be a non-empty array of non-empty strings"],
      ["files unsafe among valid", { ...baseManifest, files: ["ok.mjs", "../bad"] }, "manifest files must be safe relative paths"],
      ["files empty element", { ...baseManifest, files: [""] }, "manifest files must be a non-empty array of non-empty strings"],
      ["duplicate id second", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], id: "a" }, { ...baseManifest.plugins[0], id: "b" }, { ...baseManifest.plugins[0], id: "a" }] }, "duplicate intake plugin id: a"],
      ["schemaVersion wrong type", { ...baseManifest, schemaVersion: "1" }, "unsupported intake plugin manifest schemaVersion: 1"],
      ["root missing plugins", { schemaVersion: 1, name: "t", version: "1", files: ["f"] }, "manifest plugins must be a non-empty array"],
      ["plugin id non-string", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], id: 5 }] }, "plugin 0 id must be a non-empty string"],
      ["bad regex detail", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], id: "re", inputPattern: "[unterminated" }] }, "plugin re has an invalid inputPattern: SyntaxError: Invalid regular expression: missing terminating ] for character class"],
      ["cmd safe first bad second", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["node", 2] }] }, "plugin example command must be a non-empty array of non-empty strings"],
      ["bad files then bad plugins not reached", { ...baseManifest, files: ["../x"], plugins: [null] }, "manifest files must be safe relative paths"],
      ["missing name and bad regex", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], name: "", inputPattern: "(" }] }, "plugin example name must be a non-empty string"],
      ["blank cmd0", { ...baseManifest, plugins: [{ ...baseManifest.plugins[0], command: ["", "x"] }] }, "plugin example command must be an interpreter name or a safe relative path"],
    ];

    for (const [name, input, expectedError] of cases) {
      if (expectedError === null) {
        const parsed = parseIntakeManifest(JSON.stringify(input));
        expect(parsed.schemaVersion).toBe(1);
      } else {
        expect(() => parseIntakeManifest(JSON.stringify(input))).toThrow(expectedError);
      }
    }

    // invalid JSON case (not JSON.stringify-able as the same thing)
    expect(() => parseIntakeManifest("{nope")).toThrow(/not JSON/);
  });
});

describe("identifier-to-BibTeX protocol", () => {
  let manifest: IntakeManifest;

  beforeAll(async () => {
    manifest = await loadIntakeManifest(`file://${VENDOR}/`);
  });

  it("runs every required source through the real script and returns one BibTeX entry", async () => {
    for (const plugin of manifest.plugins) {
      const bibtex = await runIntakePlugin(plugin, examples[plugin.id], VENDOR, spawn);
      expect(bibtex.startsWith("@")).toBe(true);
      expect(bibtex.trim().endsWith("}")).toBe(true);
      expect(bibtex).not.toContain("undefined");
    }
  });

  it("accepts the issue's literal zbMath example and returns BibTeX", async () => {
    const plugin = manifest.plugins.find((entry) => entry.id === "zbmath")!;
    const bibtex = await runIntakePlugin(plugin, "1234567", VENDOR, spawn);
    expect(bibtex.startsWith("@")).toBe(true);
    expect(bibtex).toContain("Fuzzy sets");
  });

  it("passes the identifier as the final argv item", async () => {
    const directory = mkdtempSync(join(tmpdir(), "intake-generic-"));
    const script = join(directory, "resolve.py");
    writeFileSync(script, 'import sys\nprint("@misc{generic_" + sys.argv[1] + ", title={Generic}}")\n');
    const plugin = {
      id: "generic",
      name: "Generic",
      description: "A non-JavaScript resolver",
      version: "1.0.0",
      command: ["python3", "resolve.py"],
      inputPattern: "^[A-Z]{3}$",
      sourceUrlTemplate: "https://example.test/{id}",
    };
    expect((await runIntakePlugin(plugin, "ABC", directory, spawn)).trim()).toBe(
      "@misc{generic_ABC, title={Generic}}",
    );
  });

  it("rejects a nearby invalid identifier without starting the plugin", async () => {
    const never = (() => {
      throw new Error("spawner must not be called");
    }) as unknown as IntakeSpawner;
    const plugin = manifest.plugins.find((entry) => entry.id === "arxiv")!;
    let status = 0;
    try {
      await runIntakePlugin(plugin, "not-an-arxiv-id", VENDOR, never);
    } catch (error) {
      status = (error as { status: number }).status;
    }
    expect(status).toBe(400);
  });

  it("reports an upstream failure as a 502 with the script's stderr", async () => {
    const plugin = manifest.plugins.find((entry) => entry.id === "zbmath")!;
    let status = 0;
    let message = "";
    try {
      await runIntakePlugin(plugin, "1234.56789", VENDOR, spawn);
    } catch (error) {
      status = (error as { status: number }).status;
      message = (error as Error).message;
    }
    expect(status).toBe(502);
    expect(message).toContain("zbmath");
  });

  it("renders provenance and a canonical source URL", () => {
    const plugin = manifest.plugins.find((entry) => entry.id === "doi")!;
    const envelope = intakeEnvelope(plugin, "10.1007/BF01388432", "@article{x, title={X}}\n", "2026-01-15T10:30:00.000Z");
    expect(envelope.plugin).toBe("doi");
    expect(envelope.id).toBe("10.1007/BF01388432");
    expect(envelope.sourceUrl).toBe("https://doi.org/10.1007%2FBF01388432");
    expect(envelope.fetchedAt).toBe("2026-01-15T10:30:00.000Z");

    // Numdam's DOI-style identifiers keep their path separator in the URL.
    const numdam = manifest.plugins.find((entry) => entry.id === "numdam")!;
    const numdamEnvelope = intakeEnvelope(numdam, "10.5802/aif.1", "@article{x}\n", "");
    expect(numdamEnvelope.sourceUrl).toBe("https://www.numdam.org/item/10.5802/aif.1/");
  });
});

describe("registered intake endpoints", () => {
  let manifest: IntakeManifest;

  beforeAll(async () => {
    manifest = await loadIntakeManifest(`file://${VENDOR}/`);
  });

  it("registers one /intake/<plugin>/:id route per discovered plugin plus /intake/sources", () => {
    const paths = registerIntakeEndpoints(manifest, VENDOR, spawn);
    expect(paths).toContain("/intake/sources");
    for (const plugin of manifest.plugins) {
      expect(paths).toContain(`/intake/${plugin.id}/:id`);
    }
    expect(Object.keys((globalThis.Zotero as { Server: { Endpoints: object } }).Server.Endpoints)).toHaveLength(REQUIRED.length + 1);
    unregisterIntakeEndpoints();
  });

  it("preserves a foreign constructor on conflict and leaves no orphan routes", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    const foreign = function Foreign() {};
    endpoints["/intake/sources"] = foreign;
    expect(() => registerIntakeEndpoints(manifest, VENDOR, spawn)).toThrow(/already registered/);
    // foreign constructor preserved
    expect(endpoints["/intake/sources"]).toBe(foreign);
    // no plugin routes were registered
    for (const plugin of manifest.plugins) {
      expect(endpoints[`/intake/${plugin.id}/:id`]).toBeUndefined();
    }
    // only the foreign route exists
    expect(Object.keys(endpoints)).toEqual(["/intake/sources"]);
    delete endpoints["/intake/sources"];
  });

  it("preserves a foreign plugin route on conflict and leaves no orphan routes", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    const foreign = function Foreign() {};
    // conflict on a plugin route (not sources) - sources would be registered first in a naive impl
    endpoints["/intake/doi/:id"] = foreign;
    expect(() => registerIntakeEndpoints(manifest, VENDOR, spawn)).toThrow(/already registered/);
    expect(endpoints["/intake/doi/:id"]).toBe(foreign);
    // no routes added by the failed registration (including /intake/sources)
    expect(Object.keys(endpoints)).toEqual(["/intake/doi/:id"]);
    delete endpoints["/intake/doi/:id"];
  });

  it("unregister deletes only constructors still owned by this intake registration", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    const foreign = function Foreign() {};
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    const owned = endpoints["/intake/sources"];
    expect(typeof owned).toBe("function");
    // Simulate another component replacing a registered constructor before teardown.
    endpoints["/intake/zbmath/:id"] = foreign;
    unregisterIntakeEndpoints();
    // replaced constructor must survive
    expect(endpoints["/intake/zbmath/:id"]).toBe(foreign);
    // owned constructors removed
    expect(endpoints["/intake/sources"]).toBeUndefined();
    expect(endpoints["/intake/doi/:id"]).toBeUndefined();
    // no other intake routes remain except the foreign one
    const remaining = Object.keys(endpoints);
    expect(remaining).toEqual(["/intake/zbmath/:id"]);
    delete endpoints["/intake/zbmath/:id"];
  });

  it("repeated register/unregister leaves no orphan routes", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    unregisterIntakeEndpoints();
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    unregisterIntakeEndpoints();
    expect(Object.keys(endpoints)).toEqual([]);
  });

  it("re-registration replaces owned routes and keeps only the manifest routes plus sources", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    const first = registerIntakeEndpoints(manifest, VENDOR, spawn);
    const firstSources = endpoints["/intake/sources"];
    const second = registerIntakeEndpoints(manifest, VENDOR, spawn);
    expect(second).toEqual(first);
    // replaced with fresh constructors
    expect(endpoints["/intake/sources"]).not.toBe(firstSources);
    expect(Object.keys(endpoints).sort()).toEqual(second.slice().sort());
    unregisterIntakeEndpoints();
    expect(Object.keys(endpoints)).toEqual([]);
  });

  it("failed re-registration preserves foreign constructor and leaves no newly registered orphan routes", () => {
    const endpoints = (globalThis.Zotero as { Server: { Endpoints: Record<string, unknown> } }).Server.Endpoints;
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    unregisterIntakeEndpoints();
    // clean slate, then plant foreign at a plugin route
    const foreign = function Foreign() {};
    endpoints["/intake/numdam/:id"] = foreign;
    expect(() => registerIntakeEndpoints(manifest, VENDOR, spawn)).toThrow(/already registered/);
    expect(endpoints["/intake/numdam/:id"]).toBe(foreign);
    // no other routes added
    expect(Object.keys(endpoints)).toEqual(["/intake/numdam/:id"]);
    delete endpoints["/intake/numdam/:id"];
  });

  it("discovers all sources and resolves a plugin through the registered route", async () => {
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    const endpoints = (globalThis.Zotero as unknown as { Server: { Endpoints: Record<string, new () => {
      prototype: { init: (request: unknown) => unknown };
    }> } }).Server.Endpoints;

    const sourcesResult = await endpoints["/intake/sources"].prototype.init({
      pathname: "/intake/sources", headers: {}, data: null,
    }) as [number, string, string];
    expect(sourcesResult[0]).toBe(200);
    const sources = JSON.parse(sourcesResult[2]) as { sources: { id: string }[] };
    expect(sources.sources.map((source) => source.id)).toEqual(REQUIRED);

    const request = {
      pathname: "/intake/zbmath/0139.24606",
      pathParams: { plugin: "zbmath", id: "0139.24606" },
      headers: {},
      data: null,
    };
    const result = await endpoints["/intake/zbmath/:id"].prototype.init(request) as [number, string, string];
    expect(result[0]).toBe(200);
    expect(result[1]).toBe("application/json");
    const envelope = JSON.parse(result[2]) as { plugin: string; id: string; bibtex: string; sourceUrl: string; fetchedAt: string };
    expect(envelope.plugin).toBe("zbmath");
    expect(envelope.bibtex).toContain("Fuzzy sets");
    expect(envelope.sourceUrl).toContain("zbmath.org");
    expect(Number.isNaN(Date.parse(envelope.fetchedAt))).toBe(false);

    const raw = await endpoints["/intake/zbmath/:id"].prototype.init({
      ...request, headers: { accept: "text/x-bibtex" },
    }) as [number, string, string];
    expect(raw[0]).toBe(200);
    expect(raw[1]).toContain("text/x-bibtex");
    expect(raw[2].startsWith("@")).toBe(true);
    unregisterIntakeEndpoints();
  });

  it("answers 400 for an invalid nearby identifier and 401 when a token is required", async () => {
    registerIntakeEndpoints(manifest, VENDOR, spawn);
    const endpoints = (globalThis.Zotero as unknown as { Server: { Endpoints: Record<string, new () => {
      prototype: { init: (request: unknown) => unknown };
    }> } }).Server.Endpoints;
    const handler = endpoints["/intake/zbmath/:id"].prototype.init;
    const bad = await handler({
      pathname: "/intake/zbmath/nope",
      pathParams: { plugin: "zbmath", id: "nope" },
      headers: {}, data: null,
    }) as [number, string, string];
    expect(bad[0]).toBe(400);
    const badPayload = JSON.parse(bad[2]) as {
      error: string;
      details: { request: { plugin: string; id: string } };
    };
    expect(badPayload.error).toContain("not valid");
    expect(badPayload.details.request.plugin).toBe("zbmath");
    expect(badPayload.details.request.id).toBe("nope");

    (globalThis.Zotero as { Prefs: { get: (pref: string) => unknown } }).Prefs.get = (pref: string) =>
      pref === "extensions.zotero.localWriteAPI.token" ? "secret" : undefined;
    const denied = await handler({
      pathname: "/intake/zbmath/0139.24606",
      pathParams: { plugin: "zbmath", id: "0139.24606" },
      headers: {}, data: null,
    }) as [number, string, string];
    expect(denied[0]).toBe(401);
    unregisterIntakeEndpoints();
  });

  it("advertises the sources endpoint in the capability payload", () => {
    const payload = intakeSourcesPayload(manifest) as { sources: { endpoint: string }[] };
    expect(payload.sources[0].endpoint).toBe("/intake/zbmath/:id");
  });

  it("stages only declared safe files (AC1)", async () => {
    const writes: { path: string; content: string }[] = [];
    const dirs: string[] = [];
    setGlobal("Zotero", {
      ...(globalThis.Zotero as object),
      File: {
        createDirectoryIfMissingAsync: async (p: string) => { dirs.push(p); },
        putContentsAsync: async (p: string, c: string) => { writes.push({ path: p, content: c }); },
      },
    });
    const fetchOrig = globalThis.fetch;
    // @ts-ignore
    globalThis.fetch = async (url: string) => {
      if (url.endsWith("resolve.mjs")) return new Response("console.log('hi')");
      return new Response("not found", { status: 404 });
    };
    try {
      const manifest: IntakeManifest = {
        schemaVersion: 1,
        name: "test",
        version: "1.0.0",
        files: ["resolve.mjs"],
        plugins: [{
          id: "example",
          name: "Example",
          description: "Test",
          version: "1.0.0",
          command: ["node", "resolve.mjs"],
          inputPattern: "^[a-z]+$",
          sourceUrlTemplate: "https://example.test/{id}",
        }],
      };
      await stageIntakePlugins("file:///bundle/", manifest, "/profile/intake");
      expect(dirs).toContain("/profile/intake");
      expect(writes.map((w) => w.path)).toEqual([
        "/profile/intake/resolver-plugins.json",
        "/profile/intake/resolve.mjs",
      ]);
      expect(writes[1].content).toBe("console.log('hi')");

      // unsafe file path rejected when called directly
      const badManifest = { ...manifest, files: ["../secret"] };
      await expect(stageIntakePlugins("file:///bundle/", badManifest as IntakeManifest, "/profile/intake")).rejects.toThrow("unsafe intake plugin path in manifest: ../secret");
    } finally {
      globalThis.fetch = fetchOrig;
    }
  });
});
