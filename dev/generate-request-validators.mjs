import fs from "node:fs";
import path from "node:path";
import { load } from "js-yaml";
import Ajv2020 from "ajv/dist/2020.js";
import standaloneCode from "ajv/dist/standalone/index.js";

const root = process.cwd();
const spec = load(fs.readFileSync(path.join(root, "openapi.yaml"), "utf8"));
const schemas = spec.components.schemas;

function rewriteRefs(node) {
  if (Array.isArray(node)) return node.map(rewriteRefs);
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string" && v.startsWith("#/components/schemas/")) {
        const name = v.split("/").pop();
        out[k] = `https://lwa.local/schemas/${name}.json`;
      } else {
        out[k] = rewriteRefs(v);
      }
    }
    return out;
  }
  return node;
}

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  code: { source: true, esm: true, lines: false },
  discriminator: false,
  unicodeRegExp: false,
  validateFormats: false,
});

for (const [name, schema] of Object.entries(schemas)) {
  ajv.addSchema({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://lwa.local/schemas/${name}.json`,
    ...rewriteRefs(structuredClone(schema)),
  });
}

const mapping = schemas.WriteRequest.discriminator.mapping;
const operations = Object.keys(mapping);
const refs = {};
for (const op of operations) {
  const ref = mapping[op];
  const name = ref.split("/").pop();
  refs[`validate_${op}`] = `https://lwa.local/schemas/${name}.json`;
}
refs["validate_attach"] = "https://lwa.local/schemas/AttachRequest.json";

let code = standaloneCode(ajv, refs);
code += `\nexport const writeOperations = ${JSON.stringify(operations)};\n`;
code += `export const operationValidators = {${operations.map((op) => `${JSON.stringify(op)}:validate_${op}`).join(",")}};\n`;

const target = path.join(root, "src/generated/request-validators.js");
const dtsTarget = path.join(root, "src/generated/request-validators.d.ts");
const mode = process.argv[2] || "write";
const dts = `export declare const writeOperations: string[];
export declare const operationValidators: Record<string, (data: unknown) => boolean>;
export declare const validate_attach: (data: unknown) => boolean;
`;
if (mode === "check") {
  const existing = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
  const existingDts = fs.existsSync(dtsTarget) ? fs.readFileSync(dtsTarget, "utf8") : "";
  if (existing !== code || existingDts !== dts) {
    console.error("src/generated/request-validators.* differs from generated output; run 'bun run openapi:generate-validators'");
    process.exit(1);
  }
} else if (mode === "write") {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, code);
  fs.writeFileSync(dtsTarget, dts);
} else {
  console.error("usage: node dev/generate-request-validators.mjs write|check");
  process.exit(2);
}
