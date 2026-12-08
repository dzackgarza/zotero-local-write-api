/**
 * Live proof of the `import_by_identifier` failure contract against the installed
 * add-on:
 *
 *  - an arXiv API HTTP refusal reports that refusal and still carries the value the
 *    translation framework rejected with;
 *  - a 403 whose structured origin is another host is not attributed to arXiv, even
 *    when its diagnostic text contains an arXiv DOI or a lookalike host name;
 *  - a genuine no-result answer reports no item without inventing a refusal;
 *  - a successful import of the same identifier family still succeeds.
 *
 * The failure cases supply a real `Zotero.HTTP.UnexpectedStatusException` (or an
 * empty arXiv feed) at the HTTP boundary through the add-on's `run_javascript`
 * endpoint. That is the boundary the arXiv translator itself crosses
 * (`Zotero.Utilities.requestText` -> `Zotero.HTTP.request`), so the installed
 * translator, the production identifier path and the write error boundary all run
 * unchanged; only the response the network would give is supplied. The success case
 * uses the real arXiv API.
 *
 * MUTATING: the success case writes into the library and trashes what it created. A
 * failure case that unexpectedly succeeds also records the items it created, so the
 * session's `afterAll` trashes them too. Pre-existing items are never touched.
 * `just identifier-failures-live` runs this file by path; `bun test` does not collect
 * it. It must run in its own process because it temporarily wraps Zotero's HTTP client.
 *
 * The wrapper is scoped to `export.arxiv.org` and has two teardowns. The fast one is the
 * explicit restore in `finally`, repeated in `afterAll` for a case that failed early. The
 * guarantee is the watchdog installed with the wrapper: Zotero restores its own client
 * after a bounded delay even if this client process dies before it can ask. The suite
 * exercises the watchdog on purpose, then makes a real arXiv request to prove the shared
 * client is intact. Run these suites against a disposable Zotero profile so a regression
 * cannot touch a real library.
 */
import { afterAll, expect, test } from "bun:test";

import { createZoteroLocalWriteClient } from "../../src/client";
import { openImportSession } from "./import-session";
import { liveSetting } from "./settings";

const client = createZoteroLocalWriteClient(liveSetting("ZOTERO_LOCAL_BASE_URL"));
const session = openImportSession();

type Stub =
  | { mode: "throw"; status: number; errorUrl: string | null }
  | { mode: "respond"; body: string };

const EMPTY_ARXIV_FEED =
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';

const PATCH = `
  const original = globalThis.__lwOriginalHttpRequest || Zotero.HTTP.request;
  if (globalThis.__lwStubWatchdog) {
    clearTimeout(globalThis.__lwStubWatchdog);
    delete globalThis.__lwStubWatchdog;
  }
  globalThis.__lwOriginalHttpRequest = original;
  globalThis.__lwStub = { mode: "throw", status: 403, errorUrl: null, body: null };
  const restore = function () {
    if (globalThis.__lwOriginalHttpRequest === original) {
      Zotero.HTTP.request = original;
      delete globalThis.__lwOriginalHttpRequest;
    }
    delete globalThis.__lwStub;
    delete globalThis.__lwStubRestore;
    if (globalThis.__lwStubWatchdog) {
      clearTimeout(globalThis.__lwStubWatchdog);
      delete globalThis.__lwStubWatchdog;
    }
  };
  globalThis.__lwStubRestore = restore;
  Zotero.HTTP.request = async function (method, url, options) {
    const stub = globalThis.__lwStub;
    const requested = String(url);
    let stubHost = "";
    try {
      stubHost = new URL(requested).hostname;
    } catch (error) {
      stubHost = "";
    }
    if (stub && stubHost === "export.arxiv.org") {
      if (stub.mode === "respond") {
        return {
          status: 200,
          responseText: stub.body,
          responseURL: requested,
          getAllResponseHeaders: function () {
            return "content-type: application/atom+xml; charset=UTF-8\\r\\n";
          },
          getResponseHeader: function (name) {
            return /^content-type$/i.test(name) ? "application/atom+xml; charset=UTF-8" : null;
          }
        };
      }
      const reported = stub.errorUrl || requested;
      const xhr = { status: stub.status, channel: null };
      throw new Zotero.HTTP.UnexpectedStatusException(
        xhr,
        reported,
        "HTTP " + method + " " + reported + " failed with status code " + stub.status
      );
    }
    return globalThis.__lwOriginalHttpRequest.apply(this, arguments);
  };
  globalThis.__lwStubWatchdog = setTimeout(function () {
    const pending = globalThis.__lwStubRestore;
    if (pending) {
      pending();
    }
  }, 60000);
  return "patched";
`;

const RESTORE = `
  const original = globalThis.__lwOriginalHttpRequest;
  if (globalThis.__lwStubWatchdog) {
    clearTimeout(globalThis.__lwStubWatchdog);
    delete globalThis.__lwStubWatchdog;
  }
  if (original) {
    Zotero.HTTP.request = original;
  }
  delete globalThis.__lwOriginalHttpRequest;
  delete globalThis.__lwStub;
  delete globalThis.__lwStubRestore;
  if (original && Zotero.HTTP.request !== original) {
    throw new Error("Zotero.HTTP.request was not restored");
  }
  return original ? "restored" : "not-patched";
`;

/** Whether the running Zotero still has the test wrapper and its watchdog installed. */
const STUB_STATE = `
  return JSON.stringify({
    patched: Object.prototype.hasOwnProperty.call(globalThis, "__lwStub"),
    watchdog: Object.prototype.hasOwnProperty.call(globalThis, "__lwStubWatchdog")
  });
`;

/** The result of a `run_javascript` call as the value its code returned. */
async function runJavaScriptResult(code: string): Promise<unknown> {
  const { data, error } = await client.POST("/write", {
    body: { operation: "run_javascript", code },
  });
  if (error !== undefined) {
    throw new Error(`run_javascript failed: ${error.stage}: ${error.error}`);
  }
  if (data === undefined || data.operation !== "run_javascript") {
    throw new Error("run_javascript returned no run_javascript success");
  }
  return data.details.result;
}

/** The same wrapper with a shorter watchdog, so a test can observe the self-restore. */
function patchWithWatchdog(milliseconds: number): string {
  return PATCH.replace("}, 60000);", `}, ${milliseconds});`);
}

async function runJavaScript(code: string): Promise<void> {
  const { data, error } = await client.POST("/write", {
    body: { operation: "run_javascript", code },
  });
  if (error !== undefined) {
    throw new Error(`run_javascript failed: ${error.stage}: ${error.error}`);
  }
  if (data === undefined || data.operation !== "run_javascript") {
    throw new Error("run_javascript returned no run_javascript success");
  }
}

/** Supply the arXiv HTTP response for the duration of `body`, then restore it. */
async function withStubbedArxiv(stub: Stub, body: () => Promise<void>): Promise<void> {
  await runJavaScript(PATCH);
  try {
    await runJavaScript(
      `Object.assign(globalThis.__lwStub, ${JSON.stringify(stub)}); return "configured";`,
    );
    await body();
  } finally {
    await runJavaScript(RESTORE);
  }
}

/**
 * Import an identifier whose translation the test expects to fail. If a regression makes
 * the import succeed, the items it created are still recorded for the session's cleanup
 * before the assertion fails; items already in the library are never recorded.
 */
async function importExpectingFailure(identifier: string) {
  const reply = await client.POST("/write", {
    body: { operation: "import_by_identifier", identifier },
  });
  const data = reply.data;
  if (data !== undefined && data.operation === "import_by_identifier") {
    session.track(data.item_keys.filter((_, index) => !data.existing[index]));
  }
  return reply;
}

// Best effort: restore the client if a case failed before its own `finally` ran. This is
// idempotent, so a normal run reaches it already unpatched.
afterAll(async () => {
  try {
    await runJavaScript(RESTORE);
  } catch (error) {
    // Zotero is unreachable; there is no running process left to restore.
    process.stderr.write(`Could not restore the Zotero HTTP client: ${String(error)}\n`);
  }
});

test("a forced arXiv API 403 reports the refusal and carries the thrown value", async () => {
  await withStubbedArxiv({ mode: "throw", status: 403, errorUrl: null }, async () => {
    const { data, error } = await importExpectingFailure("arXiv:2401.00001");
    expect(data).toBeUndefined();
    expect(error).toBeDefined();
    expect(error?.success).toBe(false);
    expect(error?.error).toContain("arXiv API refused");
    expect(error?.error).toContain("HTTP 403");
    expect(error?.error).toContain("export.arxiv.org");
    // The value Zotero's search rejected with is still part of the diagnostic.
    expect(error?.error).toContain("No items returned from any translator");
  });
});

test("a 403 from another host is not attributed to arXiv", async () => {
  // api.crossref.org's URL contains the arXiv DOI, so a text match on "arxiv" would
  // wrongly call this an arXiv refusal. Only the structured origin can distinguish it.
  const crossref = "https://api.crossref.org/works/10.48550/arXiv.2401.00002";
  await withStubbedArxiv({ mode: "throw", status: 403, errorUrl: crossref }, async () => {
    const { error } = await importExpectingFailure("arXiv:2401.00002");
    expect(error?.success).toBe(false);
    expect(error?.error).not.toContain("arXiv API refused");
    expect(error?.error).toContain("No item imported");
    expect(error?.error).toContain("api.crossref.org");
    expect(error?.error).toContain("status code 403");
  });
});

test("a lookalike host is not attributed to the arXiv API", async () => {
  const lookalike = "https://evil-arxiv.org/api/query?id_list=2401.00003";
  await withStubbedArxiv({ mode: "throw", status: 403, errorUrl: lookalike }, async () => {
    const { error } = await importExpectingFailure("arXiv:2401.00003");
    expect(error?.success).toBe(false);
    expect(error?.error).not.toContain("arXiv API refused");
    expect(error?.error).toContain("evil-arxiv.org");
    expect(error?.error).toContain("status code 403");
  });
});

test("a genuine no-result answer does not fabricate a refusal", async () => {
  // arXiv answers an unknown ID with an empty atom feed, not an HTTP error.
  await withStubbedArxiv({ mode: "respond", body: EMPTY_ARXIV_FEED }, async () => {
    const { data, error } = await importExpectingFailure("arXiv:2401.00004");
    expect(data).toBeUndefined();
    expect(error?.success).toBe(false);
    expect(error?.error).toContain("No item imported");
    expect(error?.error).toContain("No items returned from any translator");
    expect(error?.error).not.toContain("refused");
    expect(error?.error).not.toContain("403");
  });
});

test("an abandoned stub restores Zotero's own HTTP client by itself", async () => {
  await runJavaScript(patchWithWatchdog(1000));
  const installed = JSON.parse((await runJavaScriptResult(STUB_STATE)) as string);
  expect(installed).toEqual({ patched: true, watchdog: true });
  // Deliberately skip RESTORE: this is a client that died after installing the wrapper.
  // The watchdog is the only thing left to put Zotero's real client back.
  await Bun.sleep(2500);
  const abandoned = JSON.parse((await runJavaScriptResult(STUB_STATE)) as string);
  expect(abandoned).toEqual({ patched: false, watchdog: false });
});

test("a successful import of an arXiv identifier still succeeds", async () => {
  const data = await session.importByIdentifier("arXiv:1111.3209");
  expect(data.success).toBe(true);
  expect(data.item_keys).toHaveLength(1);
  expect(data.titles[0]).toBe("Shifted Symplectic Structures");
});
