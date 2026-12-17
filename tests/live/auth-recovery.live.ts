/**
 * Live proof for issue #30: published-without-token lockout and recovery.
 *
 * The bearer gate denies /write and /attach when publicBaseURL is set but the
 * token pref is missing (#25 criterion c). That deny must hold. Recovery must
 * not rely on a denied /write operation; the add-on exposes an in-process
 * recovery API (Zotero.LocalWriteAPI.setBearerToken) that the Tools menu calls.
 *
 * This test uses a disposable profile (MUTATING prefs) and installs timed
 * in-process actions inside Zotero before entering the lockout state, so the
 * profile is not left locked even if the test process dies.
 */
import { expect, test } from "bun:test";
import assert from "node:assert/strict";

const TOKEN_PREF = "extensions.zotero.localWriteAPI.token";
const PUBLIC_BASE_URL_PREF = "extensions.zotero.localWriteAPI.publicBaseURL";

type GatePrefs = Record<string, string | null>;

function baseUrl(): string {
  return (process.env.ZOTERO_LOCAL_BASE_URL ?? "http://127.0.0.1:23119").replace(/\/+$/, "");
}

async function postWrite(body: unknown, auth?: string): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (auth) headers["Authorization"] = auth;
  return fetch(`${baseUrl()}/write`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function postAttach(auth?: string): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (auth) headers["Authorization"] = auth;
  return fetch(`${baseUrl()}/attach`, { method: "POST", headers, body: JSON.stringify({}) });
}

async function runJS<T>(code: string, auth?: string): Promise<T> {
  const response = await postWrite({ operation: "run_javascript", code }, auth);
  const text = await response.text();
  assert(response.status === 200, `run_javascript HTTP ${response.status}: ${text}`);
  const data = JSON.parse(text) as { operation?: string; details?: { result: T } };
  assert(data.operation === "run_javascript", `unexpected run_javascript result: ${text}`);
  return (data.details as { result: T }).result;
}

async function readPrefs(auth?: string): Promise<GatePrefs> {
  return runJS<GatePrefs>(
    `return Object.fromEntries(${JSON.stringify([TOKEN_PREF, PUBLIC_BASE_URL_PREF])}.map((name) => [name, Zotero.Prefs.get(name, true) ?? null]));`,
    auth,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("published-without-token denies /write and /attach; in-process recovery restores access without /write (issue #30)", async () => {
  const uid = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const probeToken = `lw-recovery-${uid}`;

  // Read original prefs (works when instance is in open/unpublished state as
  // the disposable-profile recipe leaves it).
  const original = await readPrefs();

  // Baseline: published + token => authenticated requests work, unauthenticated denied.
  await runJS<void>(`
    Zotero.Prefs.set(${JSON.stringify(PUBLIC_BASE_URL_PREF)}, "https://recovery-proof.invalid", true);
    Zotero.Prefs.set(${JSON.stringify(TOKEN_PREF)}, ${JSON.stringify(probeToken)}, true);
    return null;
  `, undefined).catch(async () => {
    // If we were already gated somehow, try with no auth is not possible; fail loudly.
    throw new Error("Could not set baseline prefs; is the instance in an unexpected auth state?");
  });

  expect((await postWrite({ operation: "run_javascript", code: "return 1;" }, `Bearer ${probeToken}`)).status).toBe(200);
  expect((await postAttach(`Bearer ${probeToken}`)).status).toBe(400); // bad body, not auth denial
  expect((await postWrite({ operation: "run_javascript", code: "return 1;" })).status).toBe(401);
  expect((await postAttach()).status).toBe(401);

  // Schedule in-process recovery before entering lockout. This uses the same
  // recovery mechanism as the Tools menu (Zotero.LocalWriteAPI.setBearerToken),
  // NOT /write. It also installs a final safety restore to original prefs.
  const recoveryDelayMs = 3000;
  const restoreDelayMs = 7000;
  await runJS<void>(`
    let original = ${JSON.stringify(original)};
    let probe = ${JSON.stringify(probeToken)};
    Zotero.Promise.delay(${recoveryDelayMs}).then(() => {
      Zotero.LocalWriteAPI.setBearerToken(probe);
    });
    Zotero.Promise.delay(${restoreDelayMs}).then(() => {
      for (let [name, value] of Object.entries(original)) {
        if (value === null) Zotero.Prefs.clear(name, true);
        else Zotero.Prefs.set(name, value, true);
      }
    });
    return null;
  `, `Bearer ${probeToken}`);

  // Enter lockout: published but token missing.
  await runJS<void>(`
    Zotero.Prefs.set(${JSON.stringify(PUBLIC_BASE_URL_PREF)}, "https://recovery-proof.invalid", true);
    Zotero.Prefs.clear(${JSON.stringify(TOKEN_PREF)}, true);
    return null;
  `, `Bearer ${probeToken}`);

  // While locked out, /write and /attach are denied (preserves #25c).
  const deniedWrite = await postWrite({ operation: "run_javascript", code: "return 1;" });
  expect(deniedWrite.status).toBe(401);
  const deniedWriteBody = (await deniedWrite.json()) as unknown as { success: boolean; error: string };
  expect(deniedWriteBody.success).toBe(false);
  expect(deniedWriteBody.error).toContain("published");

  const deniedAttach = await postAttach();
  expect(deniedAttach.status).toBe(401);
  const deniedAttachBody = (await deniedAttach.json()) as unknown as { success: boolean; error: string };
  expect(deniedAttachBody.success).toBe(false);
  expect(deniedAttachBody.error).toContain("published");

  // Wrong token also denied.
  expect((await postWrite({ operation: "run_javascript", code: "return 1;" }, "Bearer wrong-token")).status).toBe(401);
  expect((await postAttach("Bearer wrong-token")).status).toBe(401);

  // Wait for in-process recovery (no /write call possible during lockout).
  await sleep(recoveryDelayMs + 1500);

  // Recovery restored authenticated access.
  const recoveredWrite = await postWrite({ operation: "run_javascript", code: "return 1;" }, `Bearer ${probeToken}`);
  expect(recoveredWrite.status).toBe(200);
  const recoveredAttach = await postAttach(`Bearer ${probeToken}`);
  expect(recoveredAttach.status).toBe(400); // bad body, but auth passed

  // Confirm prefs show recovered state.
  const recoveredPrefs = await readPrefs(`Bearer ${probeToken}`);
  expect(recoveredPrefs[PUBLIC_BASE_URL_PREF]).toBe("https://recovery-proof.invalid");
  expect(recoveredPrefs[TOKEN_PREF]).toBe(probeToken);

  // Wait for final safety restore and confirm original state.
  await sleep(restoreDelayMs - recoveryDelayMs + 1500);
  const finalPrefs = await readPrefs();
  expect(finalPrefs).toEqual(original);
});
