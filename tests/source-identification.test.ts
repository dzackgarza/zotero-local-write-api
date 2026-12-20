/**
 * The shared source-identification pipeline owns fetch, method order, attempt
 * recording and the recognition scope. These tests isolate that control flow
 * from Zotero: the adapters are replaced with recorders, while the real
 * `identifySource` and `recordAttempt` run. They prove the parity cases named
 * by issue #72 that a successful live import alone cannot distinguish:
 * recognition miss then identifier, all methods miss, and a consumer error
 * that must propagate instead of falling through to another method.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

type Attempt = { method: string; outcome: string; message: string };
type Source = Record<string, unknown>;
type MethodResult = { outcome: string; message?: string; found?: Record<string, unknown> };

const srcPath = (name: string) => new URL(`../src/${name}`, import.meta.url).pathname;

const calls = {
  fetch: [] as string[],
  page: [] as string[],
  recognition: [] as string[],
  identifier: [] as string[],
  consumer: 0,
  inRecognitionScope: false,
  consumerSawLiveScope: true,
};

let fetched: Source;
let pageResult: Record<string, unknown> | null;
let recognitionResult: MethodResult;
let identifierResult: MethodResult;

mock.module(srcPath("source-fetch.ts"), () => ({
  fetchSource: async (url: string) => {
    calls.fetch.push(url);
    return fetched;
  },
}));

mock.module(srcPath("identify-page.ts"), () => ({
  identifyPage: async (requested: string, finalUrl: string, _document: unknown, attempts: Attempt[]) => {
    calls.page.push(finalUrl);
    if (pageResult === null) {
      attempts.push({ method: "page_metadata", outcome: "no_match", message: "nothing on the page" });
      return null;
    }
    attempts.push({ method: "page_metadata", outcome: "identified", message: String(pageResult.message ?? "") });
    return pageResult;
  },
}));

mock.module(srcPath("source-methods.ts"), () => ({
  identifierText: (urls: string[]) => urls.join(" "),
  identifyByIdentifier: async (text: string) => {
    calls.identifier.push(text);
    return identifierResult;
  },
}));

mock.module(srcPath("pdf-recognition.ts"), () => ({
  withRecognizedPdf: async (pdf: { file: string }, use: (r: unknown) => Promise<unknown>) => {
    calls.recognition.push(pdf.file);
    if (recognitionResult.outcome !== "identified" || recognitionResult.found === undefined) {
      return recognitionResult;
    }
    calls.inRecognitionScope = true;
    try {
      return { outcome: "identified", found: await use({ identification: recognitionResult.found }) };
    } finally {
      calls.inRecognitionScope = false;
    }
  },
}));

const { identifySource } = (await import(srcPath("source-identification.ts"))) as {
  identifySource: (
    requestedUrl: string,
    directory: string,
    attempts: Attempt[],
    consume: (recognized: unknown) => Promise<{ message: string }>,
  ) => Promise<{ source: Source; identified: unknown }>;
};

const work = { json: { itemType: "journalArticle", title: "A work" }, translator: null, message: "A work" };

function reset() {
  calls.fetch.length = 0;
  calls.page.length = 0;
  calls.recognition.length = 0;
  calls.identifier.length = 0;
  calls.consumer = 0;
  calls.inRecognitionScope = false;
  calls.consumerSawLiveScope = true;
  pageResult = null;
  recognitionResult = { outcome: "no_match", message: "the PDF has no identifier" };
  identifierResult = { outcome: "no_match", message: "no identifier resolved" };
}

beforeEach(reset);

describe("one scoped source-identification pipeline", () => {
  it("fetches an HTML source once and records the shared page method with its work", async () => {
    fetched = { kind: "html", finalUrl: "https://example.org/final", document: {} };
    pageResult = work;
    const attempts: Attempt[] = [];
    const result = await identifySource("https://example.org/start", "/tmp/dir", attempts, async () => ({
      message: "consumed",
    }));

    expect(calls.fetch).toEqual(["https://example.org/start"]);
    expect(calls.page).toEqual(["https://example.org/final"]);
    expect(calls.recognition).toEqual([]);
    expect(attempts).toEqual([{ method: "page_metadata", outcome: "identified", message: "A work" }]);
    expect(result.source).toBe(fetched);
    expect(result.identified).toEqual(work);
  });

  it("recognition miss is followed by identifier from the requested and final PDF URLs", async () => {
    fetched = { kind: "pdf", finalUrl: "https://example.org/paper.pdf?arxiv=1512.03385", file: "/tmp/paper.pdf" };
    identifierResult = { outcome: "identified", found: work };
    const attempts: Attempt[] = [];
    const result = await identifySource("https://example.org/paper.pdf", "/tmp/dir", attempts, async () => {
      calls.consumer += 1;
      return { message: "should not run on an identifier" };
    });

    expect(calls.fetch).toEqual(["https://example.org/paper.pdf"]);
    expect(calls.recognition).toEqual(["/tmp/paper.pdf"]);
    expect(calls.identifier).toEqual([
      "https://example.org/paper.pdf https://example.org/paper.pdf?arxiv=1512.03385",
    ]);
    expect(calls.consumer).toBe(0);
    expect(attempts.map((attempt) => attempt.method)).toEqual(["pdf_recognition", "identifier"]);
    expect(attempts[0].outcome).toBe("no_match");
    expect(attempts[1].outcome).toBe("identified");
    expect(result.identified).toEqual({ ...work, method: "identifier" });
  });

  it("every method miss leaves no work, with the same attempts for HTML and PDF", async () => {
    fetched = { kind: "html", finalUrl: "https://example.org/plain", document: {} };
    const htmlAttempts: Attempt[] = [];
    const html = await identifySource("https://example.org/plain", "/tmp/dir", htmlAttempts, async () => ({
      message: "unused",
    }));
    expect(html.identified).toBeNull();
    expect(htmlAttempts.map((attempt) => attempt.method)).toEqual(["page_metadata"]);
    expect(htmlAttempts[0].outcome).toBe("no_match");

    fetched = { kind: "pdf", finalUrl: "https://example.org/plain.pdf", file: "/tmp/plain.pdf" };
    const pdfAttempts: Attempt[] = [];
    const pdf = await identifySource("https://example.org/plain.pdf", "/tmp/dir", pdfAttempts, async () => {
      calls.consumer += 1;
      return { message: "unused" };
    });
    expect(pdf.identified).toBeNull();
    expect(pdfAttempts.map((attempt) => attempt.method)).toEqual(["pdf_recognition", "identifier"]);
    expect(pdfAttempts.every((attempt) => attempt.outcome === "no_match")).toBe(true);
    expect(calls.consumer).toBe(0);
  });

  it("a consumer error propagates while the recognition scope is live and starts no second method", async () => {
    fetched = { kind: "pdf", finalUrl: "https://example.org/recognized.pdf", file: "/tmp/recognized.pdf" };
    recognitionResult = { outcome: "identified", found: work };
    const attempts: Attempt[] = [];
    await expect(
      identifySource("https://example.org/recognized.pdf", "/tmp/dir", attempts, async () => {
        calls.consumer += 1;
        calls.consumerSawLiveScope = calls.inRecognitionScope;
        throw new Error("persistence failed");
      }),
    ).rejects.toThrow("persistence failed");

    expect(calls.consumer).toBe(1);
    expect(calls.consumerSawLiveScope).toBe(true);
    expect(calls.identifier).toEqual([]);
    expect(attempts).toEqual([]);
  });

  it("a successful consumer result keeps the method message for the recognition attempt", async () => {
    fetched = { kind: "pdf", finalUrl: "https://example.org/recognized.pdf", file: "/tmp/recognized.pdf" };
    recognitionResult = { outcome: "identified", found: work };
    const attempts: Attempt[] = [];
    const result = await identifySource("https://example.org/recognized.pdf", "/tmp/dir", attempts, async () => {
      calls.consumer += 1;
      return { message: "filed the recognized work" };
    });

    expect(calls.consumer).toBe(1);
    expect(calls.identifier).toEqual([]);
    expect(attempts).toEqual([
      { method: "pdf_recognition", outcome: "identified", message: "filed the recognized work" },
    ]);
    expect(result.identified).toEqual({ consumed: { message: "filed the recognized work" }, method: "pdf_recognition" });
  });

  it("a downloaded unsupported body stays a source with its final URL and no method attempts", async () => {
    fetched = { kind: "unsupported", finalUrl: "https://example.org/text", contentType: "text/plain" };
    const attempts: Attempt[] = [];
    const result = await identifySource("https://example.org/start", "/tmp/dir", attempts, async () => ({
      message: "unused",
    }));

    expect(result.source).toBe(fetched);
    expect((result.source as { finalUrl: string }).finalUrl).toBe("https://example.org/text");
    expect(result.identified).toBeNull();
    expect(attempts).toEqual([]);
    expect(calls.page).toEqual([]);
    expect(calls.recognition).toEqual([]);
  });
});
