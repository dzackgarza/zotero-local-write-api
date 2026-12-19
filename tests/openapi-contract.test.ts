import { describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as path from "path";

const yaml = require("js-yaml");

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const OPENAPI_PATH = path.join(REPO_ROOT, "openapi.yaml");
const CONFIG_PATH = path.join(REPO_ROOT, "config.yml");
const VERSION_PATH = path.join(REPO_ROOT, "VERSION");
const GENERATED_TYPES = path.join(REPO_ROOT, "src/generated/openapi.ts");
const GENERATED_VALIDATORS = path.join(REPO_ROOT, "src/generated/request-validators.js");

interface SchemaNode {
  $ref?: string;
  const?: string;
  type?: string | string[];
  description?: string;
  items?: SchemaNode;
  required?: string[];
  oneOf?: SchemaNode[];
  allOf?: SchemaNode[];
  properties?: Record<string, SchemaNode>;
  discriminator?: { mapping: Record<string, string> };
  pattern?: string;
}

interface OpenAPIDoc {
  info: { version: string };
  servers: { url: string }[];
  paths: Record<string, unknown>;
  components: { schemas: Record<string, SchemaNode> };
}

interface ConfigDoc {
  endpoints: Record<string, string>;
}

function parseOpenAPI(): OpenAPIDoc {
  return yaml.load(fs.readFileSync(OPENAPI_PATH, "utf8")) as OpenAPIDoc;
}

function parseConfig(): ConfigDoc {
  return yaml.load(fs.readFileSync(CONFIG_PATH, "utf8")) as ConfigDoc;
}

describe("OpenAPI contract conformance", () => {
  const spec = parseOpenAPI();
  const config = parseConfig();
  const version = fs.readFileSync(VERSION_PATH, "utf8").trim();
  const writeReq = spec.components.schemas.WriteRequest;
  const writeSuccess = spec.components.schemas.WriteSuccessResponse;
  const mappingKeys = Object.keys(writeReq.discriminator!.mapping);

  it("dispatch table matches WriteRequest discriminator mapping keys (source of truth)", async () => {
    const validators = await import(GENERATED_VALIDATORS);
    expect(new Set(validators.writeOperations)).toEqual(new Set(mappingKeys));
  });

  it("generated request validators cover every mapped operation and attach", async () => {
    const validators = await import(GENERATED_VALIDATORS);
    for (const op of mappingKeys) {
      expect(typeof validators.operationValidators[op]).toBe("function");
    }
    expect(typeof validators.validate_attach).toBe("function");
  });

  it("WriteRequest oneOf refs match mapping exactly", () => {
    const oneOfRefs = (writeReq.oneOf ?? []).map((s) => s.$ref!.split("/").pop()!);
    const mappingRefs = Object.values(writeReq.discriminator!.mapping).map((r) => r.split("/").pop()!);
    expect(new Set(oneOfRefs)).toEqual(new Set(mappingRefs));
    for (const ref of oneOfRefs) {
      const schema = spec.components.schemas[ref];
      expect(schema).toBeDefined();
      expect(mappingKeys).toContain(schema.properties!.operation.const as string);
    }
  });

  it("WriteSuccessResponse mapping/oneOf match write operations", () => {
    const successKeys = Object.keys(writeSuccess.discriminator!.mapping);
    expect(new Set(successKeys)).toEqual(new Set(mappingKeys));
    const oneOfRefs = (writeSuccess.oneOf ?? []).map((s) => s.$ref!.split("/").pop()!);
    expect(oneOfRefs.length).toBe(mappingKeys.length);
    for (const ref of oneOfRefs) {
      const schema = spec.components.schemas[ref];
      expect(schema).toBeDefined();
    }
  });

  it("request and success operation const values match mapping", () => {
    for (const op of mappingKeys) {
      const reqRef = writeReq.discriminator!.mapping[op].split("/").pop()!;
      const reqSchema = spec.components.schemas[reqRef];
      expect(reqSchema.properties!.operation.const).toBe(op);

      const successRef = writeSuccess.discriminator!.mapping[op].split("/").pop()!;
      const successSchema = spec.components.schemas[successRef];
      const composition = (successSchema.allOf ?? []).find((s) => s.properties?.operation?.const !== undefined);
      expect(composition?.properties?.operation?.const).toBe(op);
    }
  });

  it("info.version equals VERSION file", () => {
    expect(spec.info.version).toBe(version);
  });

  it("server URL is the local Zotero URL", () => {
    expect(spec.servers[0].url).toBe("http://127.0.0.1:23119");
  });

  it("paths agree with config.yml", () => {
    expect(spec.paths["/attach"]).toBeDefined();
    expect(spec.paths["/write"]).toBeDefined();
    expect(spec.paths["/version"]).toBeDefined();
    expect(config.endpoints.attach).toBe("/attach");
    expect(config.endpoints.write).toBe("/write");
    expect(config.endpoints.version).toBe("/version");
  });

  it("success envelope requires details", () => {
    const successEnv = spec.components.schemas.SuccessEnvelope;
    expect(successEnv.required).toContain("details");
  });

  it("error response error is a non-blank string", () => {
    const errorSchema = spec.components.schemas.ErrorResponse.properties!.error;
    expect(errorSchema.$ref).toBe("#/components/schemas/NonBlankString");
    expect(spec.components.schemas.NonBlankString.pattern).toBe("\\S");
  });

  it("NormalizedStringArray contract is explicit (NFC trim, reject blank/non-string, dedupe, preserve order)", () => {
    const schema = spec.components.schemas.NormalizedStringArray;
    expect(schema.type).toBe("array");
    expect((schema.items as SchemaNode).pattern).toBe("\\S");
    expect(String(schema.description)).toContain("NFC");
    expect(String(schema.description)).toContain("reject");
    expect(String(schema.description)).toContain("de-duplicates");
  });

  it("version response has all required nested fields", () => {
    const versionResp = spec.components.schemas.VersionResponse;
    expect(versionResp.required).toContain("endpoints");
    expect(versionResp.required).toContain("compatibility");
    expect(versionResp.required).toContain("capabilities");
    expect(versionResp.properties!.endpoints.required).toContain("attach");
    expect(versionResp.properties!.endpoints.required).toContain("write");
    expect(versionResp.properties!.endpoints.required).toContain("version");
    expect(versionResp.properties!.compatibility.required).toContain("strict_min_version");
    expect(versionResp.properties!.compatibility.required).toContain("strict_max_version");
    expect(versionResp.properties!.compatibility.required).toContain("tested_zotero_version");
  });

  it("attach success response has required top-level fields", () => {
    const attachSuccess = spec.components.schemas.AttachSuccessResponse;
    const topProps = attachSuccess.allOf![1].required ?? [];
    expect(topProps).toContain("attachment_key");
    expect(topProps).toContain("attachment_id");
    expect(topProps).toContain("message");
    expect(topProps).toContain("handler");
  });

  it("generated openapi types exist", () => {
    const text = fs.readFileSync(GENERATED_TYPES, "utf8");
    expect(text).toContain("export interface components");
    expect(text).toContain("WriteRequest");
  });
});
