import * as v from "valibot";

import { bearerAuthFailure } from "./auth";
import { ApiError, badRequest, errorText } from "./errors";
import type {
  components,
} from "./generated/openapi";
import {
  type EndpointConstructor,
  type EndpointRequest,
  type EndpointResult,
  errorResult,
  jsonResult,
} from "./responses";

type IntakeSource = components["schemas"]["IntakeSource"];
type IntakeSourcesResponse = components["schemas"]["IntakeSourcesResponse"];
type IntakeSuccessResponse = components["schemas"]["IntakeSuccessResponse"];

const nonBlankString = v.pipe(
  v.string(),
  v.check((value) => value.trim().length > 0, "must be a non-empty string"),
);

function safeRelativePath(value: string): boolean {
  return (
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").includes("..") &&
    !value.split("/").includes("")
  );
}

function isSafeExecutableName(value: string): boolean {
  return safeRelativePath(value) || /^[A-Za-z0-9._-]+$/.test(value);
}

const INTAKE_DOMAIN = "intake-domain";

type DiagnosticFn = (ctx: { pluginLabel?: string }) => string;
type IntakeDomainIssue = v.BaseIssue<unknown> & {
  expected: typeof INTAKE_DOMAIN;
  received: string; // encodes the diagnostic key/payload
};

// Diagnostic is stored as `received` in the form "msg:<text>" or "fn:<json>"
// Actually simpler: store a global map keyed by a unique id per issue.
let diagnosticSeq = 0;
const diagnostics = new Map<string, DiagnosticFn>();

function registerDiagnostic(fn: DiagnosticFn): string {
  const id = `intake:${++diagnosticSeq}`;
  diagnostics.set(id, fn);
  return id;
}

function clearDiagnostics(): void {
  diagnostics.clear();
}

function withDiagnostic(
  message: string | DiagnosticFn,
): { message: string; expected: typeof INTAKE_DOMAIN; received: string } {
  const fn = typeof message === "function" ? message : () => message;
  return {
    message: typeof message === "string" ? message : "intake manifest validation failed",
    expected: INTAKE_DOMAIN,
    received: registerDiagnostic(fn),
  };
}

function executableDiagnostic(value: unknown): string | null {
  if (typeof value === "string" && !isSafeExecutableName(value)) {
    return "command must be an interpreter name or a safe relative path";
  }
  return null;
}

function regexDiagnostic(pattern: unknown): string | null {
  if (typeof pattern !== "string") return null;
  try {
    new RegExp(pattern, "i");
    return null;
  } catch (error) {
    return `has an invalid inputPattern: ${String(error)}`;
  }
}

const IntakePluginSchema = v.pipe(
  v.object({
    id: nonBlankString,
    name: nonBlankString,
    description: nonBlankString,
    version: nonBlankString,
    command: v.pipe(
      v.array(nonBlankString),
      v.nonEmpty("must be a non-empty array of non-empty strings"),
      v.rawCheck(({ dataset, addIssue }) => {
        if (!Array.isArray(dataset.value) || dataset.value.length === 0) return;
        const diagnostic = executableDiagnostic(dataset.value[0]);
        if (diagnostic) {
          addIssue(withDiagnostic(({ pluginLabel }) =>
            `${pluginLabel ?? "plugin"} ${diagnostic}`,
          ) as any);
        }
      }),
    ),
    inputPattern: nonBlankString,
    example: v.optional(nonBlankString),
    sourceUrlTemplate: nonBlankString,
  }),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const plugin = dataset.value;
    const diagnostic = regexDiagnostic(plugin.inputPattern);
    if (diagnostic) {
      addIssue(
        withDiagnostic(({ pluginLabel }) =>
          `${pluginLabel ?? "plugin"} ${diagnostic}`,
        ) as any,
      );
    }
  }),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    if (!/\{(?:id|encodedId|rawId)\}/.test(dataset.value.sourceUrlTemplate)) {
      addIssue(withDiagnostic("sourceUrlTemplate needs an {id} placeholder") as any);
    }
  }),
);

/** One resolver as declared by the independently versioned plugin repository. */
export type IntakePlugin = v.InferOutput<typeof IntakePluginSchema>;

const IntakeManifestSchema = v.pipe(
  v.object({
    schemaVersion: v.literal(1, "unsupported intake plugin manifest schemaVersion"),
    name: nonBlankString,
    version: nonBlankString,
    files: v.pipe(
      v.array(nonBlankString),
      v.nonEmpty("must be a non-empty array of non-empty strings"),
      v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        if (!dataset.value.every(safeRelativePath)) {
          addIssue(withDiagnostic("manifest files must be safe relative paths") as any);
        }
      }),
    ),
    plugins: v.pipe(
      v.array(IntakePluginSchema),
      v.nonEmpty("must be a non-empty array"),
      v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        const seen = new Set<string>();
        for (const plugin of dataset.value) {
          if (seen.has(plugin.id)) {
            addIssue(withDiagnostic(`duplicate intake plugin id: ${plugin.id}`) as any);
            return;
          }
          seen.add(plugin.id);
        }
      }),
    ),
  }),
);

export type IntakeManifest = v.InferOutput<typeof IntakeManifestSchema>;

type IntakeRequest = EndpointRequest & {
  pathname: string;
  pathParams?: Record<string, string | undefined>;
};

type IntakeProcess = {
  stdout: { readString(): Promise<string> };
  stderr: { readString(): Promise<string> };
  wait(): Promise<{ exitCode?: number }>;
  kill(): void;
};

export type IntakeSpawner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<IntakeProcess>;

const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;

/**
 * Dynamic intake routes owned by this module. The constructor is stored so
 * teardown removes only a route that still belongs to this registration.
 */
let registeredIntakeEndpoints: Array<{ path: string; endpoint: EndpointConstructor }> = [];

function pluginLabelFromPath(issue: v.BaseIssue<unknown>): string | undefined {
  const path = issue.path ?? [];
  if (path[0]?.key !== "plugins" || typeof path[1]?.key !== "number") return undefined;
  const index = path[1].key as number;
  const entry = (path[1] as { value?: unknown }).value;
  if (isRecord(entry) && typeof entry.id === "string" && entry.id.trim()) {
    return `plugin ${entry.id}`;
  }
  return `plugin ${index}`;
}


function structuralMessage(issue: v.BaseIssue<unknown>): string {
  const path = issue.path ?? [];
  if (path[0]?.key === "plugins" && typeof path[1]?.key === "number") {
    const index = path[1].key as number;
    const pluginLabel = pluginLabelFromPath(issue) ?? `plugin ${index}`;
    const entry = (path[1] as { value?: unknown }).value;
    if (!isRecord(entry)) return `manifest plugin ${index} must be an object`;
    const field = path[2]?.key;
    if (field === "id") return `${pluginLabel} id must be a non-empty string`;
    if (field === "name") return `${pluginLabel} name must be a non-empty string`;
    if (field === "description") return `${pluginLabel} description must be a non-empty string`;
    if (field === "version") return `${pluginLabel} version must be a non-empty string`;
    if (field === "command") {
      if (path.length === 2 || (path.length > 2 && typeof path[2]?.key === "number")) {
        return `${pluginLabel} command must be a non-empty array of non-empty strings`;
      }
      return `${pluginLabel} command must be a non-empty array of non-empty strings`;
    }
    if (field === "inputPattern") return `${pluginLabel} inputPattern must be a non-empty string`;
    if (field === "sourceUrlTemplate") return `${pluginLabel} sourceUrlTemplate must be a non-empty string`;
    if (field === "example") return `${pluginLabel} example must be a non-empty string`;
    return `${pluginLabel} ${String(field)} must be valid`;
  }
  if (path[0]?.key === "plugins") return "manifest plugins must be a non-empty array";
  if (path[0]?.key === "files") return "manifest files must be a non-empty array of non-empty strings";
  if (path[0]?.key === "schemaVersion") {
    const received = (path[0] as { value?: unknown }).value;
    return `unsupported intake plugin manifest schemaVersion: ${String(received)}`;
  }
  if (path[0]?.key === "name") return "manifest name must be a non-empty string";
  if (path[0]?.key === "version") return "manifest version must be a non-empty string";
  return `intake plugin manifest: ${issue.message}`;
}

function isDomainIssue(issue: v.BaseIssue<unknown>): issue is IntakeDomainIssue {
  return (issue as { expected?: unknown }).expected === INTAKE_DOMAIN &&
    typeof (issue as { received?: unknown }).received === "string" &&
    diagnostics.has((issue as { received: string }).received);
}

function formatManifestIssue(issue: v.BaseIssue<unknown>): string {
  // Compound-invalid manifests: a structural command-array issue may need to be
  // rendered as the unsafe-first-executable diagnostic when the first element is
  // an unsafe string (baseline precedence). Use the issue path's input rather
  // than rescanning the manifest.
  const path = issue.path ?? [];
  if (!isDomainIssue(issue) && path[0]?.key === "plugins" && typeof path[1]?.key === "number" && path[2]?.key === "command" && typeof path[3]?.key === "number") {
    const commandValue = (path[2] as { value?: unknown }).value;
    if (Array.isArray(commandValue)) {
      const diagnostic = executableDiagnostic(commandValue[0]);
      if (diagnostic) {
        return `${pluginLabelFromPath(issue) ?? `plugin ${String(path[1].key)}`} ${diagnostic}`;
      }
    }
  }

  if (isDomainIssue(issue)) {
    const diagnostic = diagnostics.get(issue.received)!;
    const pluginLabel = pluginLabelFromPath(issue);
    const message = diagnostic({ pluginLabel });
    // Plugin object-level checks (e.g. template placeholder) need plugin context.
    if (path[0]?.key === "plugins" && typeof path[1]?.key === "number" && path[2] === undefined && pluginLabel && !message.startsWith(pluginLabel)) {
      return `${pluginLabel} ${message}`;
    }
    return message;
  }

  return structuralMessage(issue);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse the plugin repository's manifest; this is the startup discovery step. */
export function parseIntakeManifest(source: string): IntakeManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`intake plugin manifest is not JSON: ${String(error)}`);
  }
  if (!isRecord(parsed)) {
    throw new Error("intake plugin manifest must be an object");
  }
  const result = v.safeParse(IntakeManifestSchema, parsed);
  if (!result.success) {
    try {
      throw new Error(formatManifestIssue(result.issues[0]!));
    } finally {
      clearDiagnostics();
    }
  }
  clearDiagnostics();
  return result.output;
}

/** Canonical provenance URL. `{rawId}` is for identifiers whose separators are part of the URL path. */
export function intakeSourceUrl(template: string, id: string): string {
  return template
    .replaceAll("{encodedId}", encodeURIComponent(id))
    .replaceAll("{rawId}", id)
    .replaceAll("{id}", encodeURIComponent(id));
}

export function intakeEnvelope(
  plugin: IntakePlugin,
  id: string,
  bibtex: string,
  fetchedAt: string,
): IntakeSuccessResponse {
  return {
    plugin: plugin.id,
    id,
    bibtex,
    sourceUrl: intakeSourceUrl(plugin.sourceUrlTemplate, id),
    fetchedAt,
  };
}

export function intakePluginPath(pluginId: string): string {
  return `${INTAKE_PATH_PREFIX}/${pluginId}/:id`;
}

export function intakeSourcesPayload(manifest: IntakeManifest): IntakeSourcesResponse {
  return {
    version: manifest.version,
    sources: manifest.plugins.map((plugin): IntakeSource => {
      const source: IntakeSource = {
        id: plugin.id,
        name: plugin.name,
        description: plugin.description,
        version: plugin.version,
        inputPattern: plugin.inputPattern,
        endpoint: intakePluginPath(plugin.id),
        sourceUrlTemplate: plugin.sourceUrlTemplate,
      };
      if (plugin.example) {
        source.example = plugin.example;
      }
      return source;
    }),
  };
}

async function readBundledFile(pluginsDirURI: string, relativePath: string): Promise<string> {
  const response = await fetch(pluginsDirURI + relativePath);
  if (!response.ok) {
    throw new Error(`bundled intake plugin file ${relativePath} could not be read: HTTP ${response.status}`);
  }
  return response.text();
}

/** Read and validate the plugin repository manifest bundled in the XPI. */
export async function loadIntakeManifest(pluginsDirURI: string): Promise<IntakeManifest> {
  return parseIntakeManifest(await readBundledFile(pluginsDirURI, "resolver-plugins.json"));
}

async function writeStagedFile(root: string, relativePath: string, content: string): Promise<void> {
  const fullPath = `${root}/${relativePath}`;
  const slash = fullPath.lastIndexOf("/");
  if (slash > root.length) {
    await Zotero.File.createDirectoryIfMissingAsync(fullPath.slice(0, slash));
  }
  await Zotero.File.putContentsAsync(fullPath, content);
}

/**
 * Materialize the bundled scripts into the profile so the OS can execute them.
 * `fetch` reads the XPI's jar: URI; a jar path is not an executable file.
 */
export async function stageIntakePlugins(
  pluginsDirURI: string,
  manifest: IntakeManifest,
  targetDir: string,
): Promise<void> {
  await Zotero.File.createDirectoryIfMissingAsync(targetDir);
  await writeStagedFile(targetDir, "resolver-plugins.json", JSON.stringify(manifest, null, 2));
  for (const file of manifest.files) {
    if (!safeRelativePath(file)) {
      throw new Error(`unsafe intake plugin path in manifest: ${file}`);
    }
    await writeStagedFile(targetDir, file, await readBundledFile(pluginsDirURI, file));
  }
}

function zoteroSpawner(command: string, args: string[], cwd: string): Promise<IntakeProcess> {
  const imported = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs") as {
    Subprocess: {
      pathSearch(command: string): Promise<string>;
      call(options: {
        command: string;
        arguments: string[];
        workdir: string;
        stdout: string;
        stderr: string;
      }): Promise<IntakeProcess>;
    };
  };
  const Subprocess = imported.Subprocess;
  const executable = command.includes("/") ? command : Subprocess.pathSearch(command);
  return Promise.resolve(executable).then((resolved) =>
    Subprocess.call({
      command: resolved,
      arguments: args,
      workdir: cwd,
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

async function collect(stream: IntakeProcess["stdout"], limit: number): Promise<string> {
  let result = "";
  let chunk: string;
  while ((chunk = await stream.readString())) {
    result += chunk;
    if (byteLength(result) > limit) {
      throw new ApiError(502, `intake plugin output exceeded ${limit} bytes`);
    }
  }
  return result;
}

/** Execute one resolver. The identifier is always the final argv item. */
export async function runIntakePlugin(
  plugin: IntakePlugin,
  id: string,
  targetDir: string,
  spawn: IntakeSpawner = zoteroSpawner,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<string> {
  if (!new RegExp(plugin.inputPattern, "i").test(id)) {
    throw badRequest(`identifier ${id} is not valid for intake plugin ${plugin.id}`);
  }
  const [command, ...fixedArgs] = plugin.command;
  let process: IntakeProcess;
  try {
    process = await spawn(command, [...fixedArgs, id], targetDir);
  } catch (error) {
    throw new ApiError(502, `intake plugin ${plugin.id} could not be started: ${errorText(error)}`);
  }
  const timer = setTimeout(() => {
    process.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr] = await Promise.all([
      collect(process.stdout, MAX_OUTPUT_BYTES),
      collect(process.stderr, MAX_OUTPUT_BYTES),
    ]);
    const { exitCode } = await process.wait();
    if (exitCode !== 0) {
      throw new ApiError(
        502,
        `intake plugin ${plugin.id} exited with ${String(exitCode)}: ${stderr.trim()}`,
      );
    }
    const bibtex = stdout.trim();
    if (!bibtex.startsWith("@") || !bibtex.includes("{")) {
      throw new ApiError(502, `intake plugin ${plugin.id} did not produce a BibTeX entry`);
    }
    return `${bibtex}\n`;
  } finally {
    clearTimeout(timer);
  }
}

function decodePathId(value: string | undefined): string {
  if (!value) {
    throw badRequest("intake identifier is missing");
  }
  try {
    return decodeURIComponent(value);
  } catch {
    throw badRequest(`intake identifier is not URL-encoded correctly: ${value}`);
  }
}

function failureResult(
  request: IntakeRequest,
  pluginId: string,
  error: unknown,
): EndpointResult {
  const status = error instanceof ApiError ? error.status : 500;
  return jsonResult(status, errorResult("intake", "resolve", errorText(error), {
    request: {
      // The plugin is fixed by the registered route; Zotero only supplies the
      // trailing :id as a path parameter.
      plugin: pluginId,
      id: request.pathParams?.id ?? "",
    },
  }));
}

function resolveConstructor(
  plugin: IntakePlugin,
  targetDir: string,
  spawn: IntakeSpawner,
): EndpointConstructor {
  const ResolveEndpoint = function () {};
  ResolveEndpoint.prototype = {
    supportedMethods: ["GET"],
    init: async function (request: IntakeRequest): Promise<EndpointResult> {
      const denied = bearerAuthFailure(request);
      if (denied !== null) {
        return denied;
      }
      try {
        const id = decodePathId(request.pathParams?.id);
        const bibtex = await runIntakePlugin(plugin, id, targetDir, spawn);
        if ((request.headers.accept ?? "").includes("text/x-bibtex")) {
          return [200, "text/x-bibtex; charset=utf-8", bibtex];
        }
        return jsonResult(
          200,
          intakeEnvelope(plugin, id, bibtex, new Date().toISOString()),
        );
      } catch (error) {
        return failureResult(request, plugin.id, error);
      }
    },
  };
  return ResolveEndpoint as EndpointConstructor;
}

function sourcesConstructor(manifest: IntakeManifest): EndpointConstructor {
  const SourcesEndpoint = function () {};
  SourcesEndpoint.prototype = {
    supportedMethods: ["GET"],
    init: function (request: IntakeRequest): EndpointResult {
      const denied = bearerAuthFailure(request);
      if (denied !== null) {
        return denied;
      }
      return jsonResult(200, intakeSourcesPayload(manifest));
    },
  };
  return SourcesEndpoint as EndpointConstructor;
}

/** Register one dynamic route per discovered plugin, plus the discovery route. */
export function registerIntakeEndpoints(
  manifest: IntakeManifest,
  targetDir: string,
  spawn: IntakeSpawner = zoteroSpawner,
): string[] {
  const planned: Array<{ path: string; endpoint: EndpointConstructor }> = [
    { path: INTAKE_SOURCES_PATH, endpoint: sourcesConstructor(manifest) },
  ];
  for (const plugin of manifest.plugins) {
    planned.push({
      path: intakePluginPath(plugin.id),
      endpoint: resolveConstructor(plugin, targetDir, spawn),
    });
  }

  const existing = Zotero.Server.Endpoints as Record<string, unknown>;
  const ownedByPath = new Map(registeredIntakeEndpoints.map((entry) => [entry.path, entry.endpoint]));
  const conflicts = planned
    .map((entry) => entry.path)
    .filter((path) => {
      if (!Object.prototype.hasOwnProperty.call(existing, path)) return false;
      const owned = ownedByPath.get(path);
      // Allow replacing only the constructor this module currently owns.
      return owned === undefined || existing[path] !== owned;
    });
  if (conflicts.length > 0) {
    throw new Error(`intake endpoint path already registered: ${conflicts[0]}`);
  }

  // Remove only routes still owned by the previous intake registration.
  unregisterIntakeEndpoints();
  for (const entry of planned) {
    Zotero.Server.Endpoints[entry.path] = entry.endpoint;
  }
  registeredIntakeEndpoints = planned;
  return planned.map((entry) => entry.path);
}

export function unregisterIntakeEndpoints(): void {
  for (const entry of registeredIntakeEndpoints) {
    if (Zotero.Server.Endpoints[entry.path] === entry.endpoint) {
      Reflect.deleteProperty(Zotero.Server.Endpoints, entry.path);
    }
  }
  registeredIntakeEndpoints = [];
}
