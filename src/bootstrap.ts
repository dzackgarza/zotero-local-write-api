import { handleAttachRequest } from "./attach";
import { bearerAuthFailure, PUBLIC_BASE_URL_PREF, TOKEN_PREF } from "./auth";
import {
  loadIntakeManifest,
  registerIntakeEndpoints,
  stageIntakePlugins,
  unregisterIntakeEndpoints,
} from "./intake";
import { eraseAbandonedPdf } from "./pdf-recognition";
import {
  type EndpointConstructor,
  type EndpointRequest,
  type EndpointResult,
  type JsonPayload,
  log,
  type SendResponse,
  sendJSON,
} from "./responses";
import { handleWriteRequest } from "./write";
import { type ZoteroTranslatorsApi } from "./zotero-api";

let AttachEndpoint: EndpointConstructor | undefined;
let WriteEndpoint: EndpointConstructor | undefined;
let VersionEndpoint: EndpointConstructor | undefined;
let OpenApiEndpoint: EndpointConstructor | undefined;
let PLUGIN_CAPABILITIES = [
  "attach",
  "attach_bytes",
  "write",
  "version_probe",
  "health_probe",
  "import_bibtex",
  "import_by_identifier",
  "selected_collection",
  "sync",
  "run_javascript",
  "openapi_spec",
  "import_from_url",
  "resolve_url",
  "attach_standalone",
  "import_store_attachments",
  "recognition_held_from_sync",
  "import_by_identifier_existing",
  "import_bibtex_existing",
  "title_search",
  "local_attachment_paths",
  "citation_key_lookup",
  "collection_items",
  "saved_search_items",
  "collections_tree",
  "intake_sources",
  "intake_resolve",
];

// The static request paths owned by this bootstrap module.
function staticEndpointPaths(): string[] {
  return [FULLTEXT_ATTACH_PATH, LOCAL_WRITE_PATH, VERSION_PATH, OPENAPI_PATH];
}

function pluginVersionPayload(): JsonPayload {
  return {
    success: true,
    healthy: true,
    status: "ok",
    message: "Local Write API is running.",
    version: PLUGIN_VERSION,
    addon_id: ADDON_ID,
    homepage_url: HOMEPAGE_URL,
    update_url: UPDATE_URL,
    endpoints: endpointsPayload(),
    compatibility: compatibilityPayload(),
    capabilities: PLUGIN_CAPABILITIES.slice(),
    translators_ready: translatorsReady,
  };
}

function endpointsPayload(): JsonPayload {
  return {
    attach: FULLTEXT_ATTACH_PATH,
    write: LOCAL_WRITE_PATH,
    version: VERSION_PATH,
    openapi: OPENAPI_PATH,
    intake: INTAKE_PATH_PREFIX,
    intake_sources: INTAKE_SOURCES_PATH,
  };
}

function compatibilityPayload(): JsonPayload {
  return {
    strict_min_version: STRICT_MIN_VERSION,
    strict_max_version: STRICT_MAX_VERSION,
    tested_zotero_version: TESTED_ZOTERO_VERSION,
  };
}

// rootURI of the installed XPI, captured at startup; the bundled openapi.yaml
// is read back from it.
let pluginRootURI = "";
// Whether Zotero has loaded its translators; translator-backed operations fail before then.
let translatorsReady = false;

// The spec's single server entry is the loopback URL; a set publicBaseURL pref rewrites
// it so a schema imported by URL points at the tunnel hostname. Fail loud
// if that exact server line is absent rather than silently serving a spec
// that still points at loopback — the whole point of the pref is to not do
// that.
// A presence check plus a first-match replace cannot tell the servers entry from
// any other line that happens to contain the same URL — it would rewrite the wrong
// one and serve a spec still pointing at loopback while claiming to be published.
// Requiring exactly one occurrence makes that ambiguity impossible to reach.
function publishedSpecText(text: string, publicBaseUrl: string): string {
  let loopbackServer = "url: http://127.0.0.1:23119";
  let occurrences = text.split(loopbackServer).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      "openapi.yaml must contain exactly one '" +
        loopbackServer +
        "' entry to rewrite for publicBaseURL, found " +
        String(occurrences),
    );
  }
  return text.replace(loopbackServer, "url: " + publicBaseUrl.replace(/\/+$/, ""));
}

// Bundled into the XPI by build.py next to bootstrap.js. rootURI is a
// jar:file://…!/ URI for a packaged install, and Zotero.File.getContentsFromURLAsync
// cannot read those: it routes through Zotero.HTTP._parseURI, which reads
// nsIURI.username and throws NS_ERROR_FAILURE on a jar: URI. fetch() reads it
// directly in the add-on's privileged scope.
async function openApiSpecText(): Promise<string> {
  let response = await fetch(pluginRootURI + "openapi.yaml");
  if (!response.ok) {
    throw new Error("bundled openapi.yaml could not be read: HTTP " + String(response.status));
  }
  let text = await response.text();
  let publicBaseUrl = Zotero.Prefs.get(PUBLIC_BASE_URL_PREF, true);
  if (typeof publicBaseUrl === "string" && publicBaseUrl !== "") {
    return publishedSpecText(text, publicBaseUrl);
  }
  return text;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function install(): void {
  log("Installed " + PLUGIN_VERSION);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function startup({
  id,
  version,
  rootURI,
}: {
  id: string;
  version: string;
  rootURI: string;
}): Promise<void> {
  void id;
  void version;
  pluginRootURI = rootURI;
  log("Starting " + PLUGIN_VERSION);
  void (Zotero.Translators as ZoteroTranslatorsApi).init().then(
    () => {
      translatorsReady = true;
    },
    (error: unknown) => {
      log("Translator initialization failed: " + String(error));
    },
  );
  void Zotero.initializationPromise.then(eraseAbandonedPdf).catch((error: unknown) => {
    log("Erasing the PDF of an interrupted recognition failed: " + String(error));
  });

  // Make the auth state visible in the log, so an operator can confirm the
  // write surface is gated before exposing it (or see that it is open).
  let tokenPref = Zotero.Prefs.get(TOKEN_PREF, true);
  let publicPref = Zotero.Prefs.get(PUBLIC_BASE_URL_PREF, true);
  let authEnabled = typeof tokenPref === "string" && tokenPref !== "";
  let published = typeof publicPref === "string" && publicPref !== "";
  log(
    authEnabled
      ? "Bearer auth ENABLED for /write, /attach and /intake/* (token pref set)"
      : published
        ? "Bearer auth REQUIRED but no token pref set: /write, /attach and /intake/* are " +
          "refused because publicBaseURL publishes them beyond loopback. " +
          "Use Tools > Local Write API: Set Bearer Token… in Zotero to recover."
        : "Bearer auth DISABLED: /write, /attach and /intake/* are unauthenticated " +
          "(loopback-only default). Do not expose beyond loopback in this state.",
  );

  installRecoveryApi();
  for (let win of Zotero.getMainWindows()) {
    try {
      addAuthRecoveryMenu(win as unknown as Window);
    } catch (error) {
      log("Failed to add recovery menu to existing window: " + String(error));
    }
  }

  AttachEndpoint = function () {};
  AttachEndpoint.prototype = {
    supportedMethods: ["POST"],
    supportedDataTypes: ["application/json"],
    init: function (request: EndpointRequest) {
      let denied = bearerAuthFailure(request);
      if (denied !== null) {
        return denied;
      }
      return handleAttachRequest(request.data);
    },
  };

  WriteEndpoint = function () {};
  WriteEndpoint.prototype = {
    supportedMethods: ["POST"],
    supportedDataTypes: ["application/json"],
    init: function (request: EndpointRequest) {
      let denied = bearerAuthFailure(request);
      if (denied !== null) {
        return denied;
      }
      return handleWriteRequest(request.data);
    },
  };

  VersionEndpoint = function () {};
  VersionEndpoint.prototype = {
    supportedMethods: ["GET"],
    init: function (_data: unknown, sendResponse: SendResponse) {
      log("Received GET request to " + VERSION_PATH + " [v" + PLUGIN_VERSION + "]");
      sendJSON(sendResponse, 200, pluginVersionPayload());
    },
  };

  OpenApiEndpoint = function () {};
  OpenApiEndpoint.prototype = {
    supportedMethods: ["GET"],
    // The schema is a public static document: the GPT builder imports it by
    // URL and humans open it in a browser, so Zotero's browser-request block
    // is opted out for this path only.
    allowRequestsFromUnsafeWebContent: true,
    init: async function (_request: EndpointRequest): Promise<EndpointResult> {
      log("Received GET request to " + OPENAPI_PATH + " [v" + PLUGIN_VERSION + "]");
      return [200, "text/yaml; charset=utf-8", await openApiSpecText()];
    },
  };

  Zotero.Server.Endpoints[FULLTEXT_ATTACH_PATH] = AttachEndpoint;
  Zotero.Server.Endpoints[LOCAL_WRITE_PATH] = WriteEndpoint;
  Zotero.Server.Endpoints[VERSION_PATH] = VersionEndpoint;
  Zotero.Server.Endpoints[OPENAPI_PATH] = OpenApiEndpoint;
  log("Registered " + FULLTEXT_ATTACH_PATH + " endpoint");
  log("Registered " + LOCAL_WRITE_PATH + " endpoint");
  log("Registered " + VERSION_PATH + " endpoint");
  log("Registered " + OPENAPI_PATH + " endpoint");

  // Plugin discovery is a startup step: the manifest bundled in the XPI is
  // validated here, its declared files are materialized into the profile, and
  // one /intake/<id>/:id route is registered for every discovered resolver.
  // Intake owns its own route registry and teardown.
  try {
    let pluginsDirURI = pluginRootURI + "intake-plugins/";
    let manifest = await loadIntakeManifest(pluginsDirURI);
    let targetDir = Zotero.getProfileDirectory().path + "/local-write-api/intake-plugins";
    await stageIntakePlugins(pluginsDirURI, manifest, targetDir);
    let intakePaths = registerIntakeEndpoints(manifest, targetDir);
    log(
      "Registered " +
        String(intakePaths.length - 1) +
        " intake endpoints and " +
        INTAKE_SOURCES_PATH,
    );
  } catch (error) {
    log("Intake endpoints could not be registered: " + String(error));
  }
}

const MENU_ID = "local-write-api-set-token";
const MENU_SEPARATOR_ID = "local-write-api-separator";

// Recovery mechanism for issue #30: when publicBaseURL is set but the token pref
// is missing, bearerAuthFailure denies every /write, /attach and /intake/* request (including
// run_javascript, the only in-band way to change prefs). This function restores a
// valid configuration by setting a token WITHOUT going through the denied HTTP
// surface. It is exposed on Zotero.LocalWriteAPI so the Tools-menu action and
// automated disposable-profile proofs can invoke the same mechanism.
function setBearerToken(token: string): void {
  let next = token.trim();
  if (next === "") {
    Zotero.Prefs.clear(TOKEN_PREF, true);
    log("Bearer token cleared via recovery mechanism");
    return;
  }
  Zotero.Prefs.set(TOKEN_PREF, next, true);
  log("Bearer token set via recovery mechanism");
}

function clearPublicBaseUrl(): void {
  Zotero.Prefs.clear(PUBLIC_BASE_URL_PREF, true);
  log("publicBaseURL cleared via recovery mechanism");
}

function getAuthStatus(): { tokenSet: boolean; published: boolean } {
  let token = Zotero.Prefs.get(TOKEN_PREF, true);
  let publicBaseUrl = Zotero.Prefs.get(PUBLIC_BASE_URL_PREF, true);
  return {
    tokenSet: typeof token === "string" && token !== "",
    published: typeof publicBaseUrl === "string" && publicBaseUrl !== "",
  };
}

function installRecoveryApi(): void {
  (Zotero as unknown as Record<string, unknown>).LocalWriteAPI = {
    setBearerToken,
    clearPublicBaseUrl,
    getAuthStatus,
    TOKEN_PREF,
    PUBLIC_BASE_URL_PREF,
  };
}

function uninstallRecoveryApi(): void {
  delete (Zotero as unknown as Record<string, unknown>).LocalWriteAPI;
}

function addAuthRecoveryMenu(window: Window): void {
  let doc = window.document;
  let toolsMenu = doc.getElementById("menu_ToolsPopup");
  if (!toolsMenu) {
    return;
  }
  if (doc.getElementById(MENU_ID)) {
    return;
  }

  let separator = doc.createXULElement("menuseparator");
  separator.id = MENU_SEPARATOR_ID;
  toolsMenu.appendChild(separator);

  let item = doc.createXULElement("menuitem");
  item.id = MENU_ID;
  item.setAttribute("label", "Local Write API: Set Bearer Token…");
  item.addEventListener("command", () => {
    openTokenPrompt(window);
  });
  toolsMenu.appendChild(item);
}

function removeAuthRecoveryMenu(window: Window): void {
  let doc = window.document;
  for (let id of [MENU_ID, MENU_SEPARATOR_ID]) {
    let node = doc.getElementById(id);
    if (node && node.parentNode) {
      node.parentNode.removeChild(node);
    }
  }
}

function openTokenPrompt(window: Window): void {
  let status = getAuthStatus();
  let currentToken = Zotero.Prefs.get(TOKEN_PREF, true);
  let hasToken = status.tokenSet;

  let statusText = status.published
    ? hasToken
      ? "Published and token-protected."
      : "Published with NO token: /write, /attach and /intake/* are refusing requests (lockout)."
    : hasToken
      ? "Not published (loopback). Token is set."
      : "Not published (loopback). No token set.";

  let promptService = (Services as any).prompt;
  let input: { value: string } = { value: hasToken ? (currentToken as string) : "" };
  let check: { value: boolean } = { value: false };
  let ok = promptService.prompt(
    window as unknown as mozIDOMWindowProxy,
    "Local Write API Bearer Token",
    statusText + "\n\nEnter a bearer token (leave empty to clear the token):",
    input,
    "",
    check,
  );
  if (!ok) {
    return;
  }

  let next = input.value.trim();
  if (next === "") {
    if (status.published) {
      let confirmClear = promptService.confirm(
        window as unknown as mozIDOMWindowProxy,
        "Clear token while published?",
        "publicBaseURL is set. Clearing the token will make /write, /attach and /intake/* refuse all requests until a token is set again. This preserves the security guard but locks out API writes.\n\nClear the token anyway?",
      );
      if (!confirmClear) {
        return;
      }
    }
    setBearerToken("");
  } else {
    setBearerToken(next);
  }

  let after = getAuthStatus();
  if (after.published && !after.tokenSet) {
    promptService.alert(
      window as unknown as mozIDOMWindowProxy,
      "Local Write API still locked",
      "publicBaseURL is set but no token is configured. /write, /attach and /intake/* will refuse requests. Use this menu again to set a token and restore access.",
    );
  } else if (after.published && after.tokenSet) {
    promptService.alert(
      window as unknown as mozIDOMWindowProxy,
      "Local Write API access restored",
      "Token is set. Authenticated /write, /attach and /intake/* requests can now proceed.",
    );
  } else {
    promptService.alert(
      window as unknown as mozIDOMWindowProxy,
      "Local Write API token updated",
      after.tokenSet ? "Token is set." : "Token cleared. Loopback-only mode applies when publicBaseURL is not set.",
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function onMainWindowLoad({ window }: { window: Window }): void {
  try {
    addAuthRecoveryMenu(window);
  } catch (error) {
    log("Failed to add recovery menu: " + String(error));
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function onMainWindowUnload({ window }: { window: Window }): void {
  try {
    removeAuthRecoveryMenu(window);
  } catch (error) {
    log("Failed to remove recovery menu: " + String(error));
  }
}

// Reflect.deleteProperty is the non-syntactic form of `delete obj[key]`; the
// endpoint registry is keyed by request path, so the key is always computed.
function unregisterEndpoints(): void {
  for (let path of staticEndpointPaths()) {
    Reflect.deleteProperty(Zotero.Server.Endpoints, path);
  }
  unregisterIntakeEndpoints();
  AttachEndpoint = undefined;
  WriteEndpoint = undefined;
  VersionEndpoint = undefined;
  OpenApiEndpoint = undefined;
  for (let path of staticEndpointPaths()) {
    log("Unregistered " + path + " endpoint");
  }
  log("Unregistered " + INTAKE_PATH_PREFIX + "/* intake endpoints");
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function shutdown(
  { id, version, rootURI }: { id: string; version: string; rootURI: string },
  reason: number,
): void {
  void id;
  void version;
  void rootURI;
  if (reason === APP_SHUTDOWN) {
    return;
  }
  log("Shutting down " + PLUGIN_VERSION);
  uninstallRecoveryApi();
  unregisterEndpoints();
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function uninstall(): void {
  log("Uninstalled " + PLUGIN_VERSION);
}
