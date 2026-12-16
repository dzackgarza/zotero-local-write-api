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

const STUB_STATE = `
  return JSON.stringify({
    patched: Object.prototype.hasOwnProperty.call(globalThis, "__lwStub"),
    watchdog: Object.prototype.hasOwnProperty.call(globalThis, "__lwStubWatchdog")
  });
`;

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

afterAll(async () => {
  try {
    await runJavaScript(RESTORE);
  } catch (error) {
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
    expect(error?.error).toContain("No items returned from any translator");
  });
});

test("a 403 from another host is not attributed to arXiv", async () => {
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
