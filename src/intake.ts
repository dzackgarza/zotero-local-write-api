import { bearerAuthFailure } from "./auth";
import { ApiError, badRequest, errorText } from "./errors";
import {
  type EndpointConstructor,
  type EndpointRequest,
  type EndpointResult,
  type JsonPayload,
  errorResult,
  jsonResult,
} from "./responses";

/** One resolver as declared by the independently versioned plugin repository. */
export type IntakePlugin = {
  id: string;
  name: string;
  description: string;
  version: string;
  command: string[];
  inputPattern: string;
  example?: string;
  sourceUrlTemplate: string;
};

export type IntakeManifest = {
  schemaVersion: number;
  name: string;
  version: string;
  files: string[];
  plugins: IntakePlugin[];
};

export type IntakeEnvelope = {
  plugin: string;
  id: string;
  bibtex: string;
  sourceUrl: string;
  fetchedAt: string;
};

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

let registeredIntakePaths: string[] = [];

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new Error(`${label} must be a non-empty array of non-empty strings`);
  }
  return value as string[];
}

function safeRelativePath(value: string): boolean {
  return (
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").includes("..") &&
    !value.split("/").includes("")
  );
}

/** Parse the plugin repository's manifest; this is the startup discovery step. */
export function parseIntakeManifest(source: string): IntakeManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`intake plugin manifest is not JSON: ${String(error)}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("intake plugin manifest must be an object");
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.schemaVersion !== 1) {
    throw new Error(`unsupported intake plugin manifest schemaVersion: ${String(raw.schemaVersion)}`);
  }
  const files = stringArray(raw.files, "manifest files");
  if (!files.every(safeRelativePath)) {
    throw new Error("manifest files must be safe relative paths");
  }
  const rawPlugins = raw.plugins;
  if (!Array.isArray(rawPlugins) || rawPlugins.length === 0) {
    throw new Error("manifest plugins must be a non-empty array");
  }
  const seen = new Set<string>();
  const plugins: IntakePlugin[] = rawPlugins.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`manifest plugin ${index} must be an object`);
    }
    const plugin = entry as Record<string, unknown>;
    const id = text(plugin.id, `plugin ${index} id`);
    if (seen.has(id)) {
      throw new Error(`duplicate intake plugin id: ${id}`);
    }
    seen.add(id);
    const command = stringArray(plugin.command, `plugin ${id} command`);
    if (!safeRelativePath(command[0]) && !/^[A-Za-z0-9._-]+$/.test(command[0])) {
      throw new Error(`plugin ${id} command must be an interpreter name or a safe relative path`);
    }
    const pattern = text(plugin.inputPattern, `plugin ${id} inputPattern`);
    try {
      new RegExp(pattern, "i");
    } catch (error) {
      throw new Error(`plugin ${id} has an invalid inputPattern: ${String(error)}`);
    }
    const template = text(plugin.sourceUrlTemplate, `plugin ${id} sourceUrlTemplate`);
    if (!/\{(?:id|encodedId|rawId)\}/.test(template)) {
      throw new Error(`plugin ${id} sourceUrlTemplate needs an {id} placeholder`);
    }
    if (typeof plugin.example !== "undefined") {
      text(plugin.example, `plugin ${id} example`);
    }
    return {
      id,
      name: text(plugin.name, `plugin ${id} name`),
      description: text(plugin.description, `plugin ${id} description`),
      version: text(plugin.version, `plugin ${id} version`),
      command,
      inputPattern: pattern,
      sourceUrlTemplate: template,
      ...(typeof plugin.example === "string" ? { example: plugin.example } : {}),
    };
  });
  return {
    schemaVersion: 1,
    name: text(raw.name, "manifest name"),
    version: text(raw.version, "manifest version"),
    files,
    plugins,
  };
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
): IntakeEnvelope {
  return {
    plugin: plugin.id,
    id,
    bibtex,
    sourceUrl: intakeSourceUrl(plugin.sourceUrlTemplate, id),
    fetchedAt,
  };
}

export function intakeSourcesPayload(manifest: IntakeManifest): JsonPayload {
  return {
    version: manifest.version,
    sources: manifest.plugins.map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      description: plugin.description,
      version: plugin.version,
      inputPattern: plugin.inputPattern,
      ...(plugin.example ? { example: plugin.example } : {}),
      endpoint: `${INTAKE_PATH_PREFIX}/${plugin.id}/:id`,
      sourceUrlTemplate: plugin.sourceUrlTemplate,
    })),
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
          intakeEnvelope(plugin, id, bibtex, new Date().toISOString()) as unknown as JsonPayload,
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
  unregisterIntakeEndpoints();
  const paths: string[] = [];
  Zotero.Server.Endpoints[INTAKE_SOURCES_PATH] = sourcesConstructor(manifest);
  paths.push(INTAKE_SOURCES_PATH);
  for (const plugin of manifest.plugins) {
    const path = `${INTAKE_PATH_PREFIX}/${plugin.id}/:id`;
    Zotero.Server.Endpoints[path] = resolveConstructor(plugin, targetDir, spawn);
    paths.push(path);
  }
  registeredIntakePaths = paths;
  return paths.slice();
}

export function unregisterIntakeEndpoints(): void {
  for (const path of registeredIntakePaths) {
    Reflect.deleteProperty(Zotero.Server.Endpoints, path);
  }
  registeredIntakePaths = [];
}
