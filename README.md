# Local Write API

[Architecture map](ARCHITECTURE.md) — implemented subsystems, source references, diagrams and machine-readable model.

Zotero add-on that registers local HTTP write endpoints on Zotero's existing server at `http://127.0.0.1:23119`. Zotero's built-in local API is read-only; this add-on adds item, note, attachment, collection, and tag mutations for the user library.

## Install

Install the release `.xpi` in Zotero from `Tools -> Add-ons -> Install Add-on From File`.

Zotero must be running while clients call these endpoints.
Zotero's local HTTP server must be enabled at `http://127.0.0.1:23119`. With the token preference unset (below), the endpoints require no credential on loopback.

## Endpoints

Full request/response schemas for all endpoints (`GET /version`, `GET /openapi.yaml`, `POST /attach`, `POST /write` and its `operation` variants, one per entry of the `writeHandlers` table in `src/write.ts`, plus the dynamic `/intake/*` routes) live in [`openapi.yaml`](./openapi.yaml), an OpenAPI 3.1 document.
Paste it into [Swagger Editor](https://editor.swagger.io/) or any OpenAPI viewer to browse it.
The running plugin also serves it at `GET /openapi.yaml`.

`GET /intake/sources` lists the identifier resolvers discovered from the vendored plugin repository at startup; each one is served as `GET /intake/<name>/<id>` and returns BibTeX with provenance.
See [`vendor/intake-plugins/README.md`](./vendor/intake-plugins/README.md) for the independent plugin repository's protocol, and run `just intake zbmath 0139.24606` to invoke the same resolver from the CLI.
Intake routes execute local scripts: they are not exposed by the tunnel template, and they obey the same bearer-token gate as the write endpoints.

`POST /write`, `POST /attach` and the `/intake/*` routes optionally require `Authorization: Bearer <token>` — set the `extensions.zotero.localWriteAPI.token` preference to enable this.
That is mandatory before exposing the API beyond loopback: [docs/gpt-action.md](./docs/gpt-action.md) walks through publishing it at a Cloudflare tunnel and importing it into a Custom GPT as an Action, with a systemd user service (`just tunnel-setup`, `just tunnel-install`) keeping the tunnel up.

## Examples

Create an item:

```bash
curl -X POST http://127.0.0.1:23119/write \
  -H 'Content-Type: application/json' \
  -d '{"operation":"create_item","item_type":"book","fields":{"title":"Example Book"},"tags":["to-read"]}'
```

Attach uploaded bytes:

```bash
curl -X POST http://127.0.0.1:23119/attach \
  -H 'Content-Type: application/json' \
  -d '{"item_key":"ABCD1234","title":"paper.pdf","file_name":"paper.pdf","file_bytes_base64":"JVBERi0xLjQK"}'
```

Store the same bytes as a standalone attachment (no parent item) in the collection selected in Zotero's pane, or in the library root when no collection is selected, by leaving out `item_key`:

```bash
curl -X POST http://127.0.0.1:23119/attach \
  -H 'Content-Type: application/json' \
  -d '{"title":"paper.pdf","file_name":"paper.pdf","file_bytes_base64":"JVBERi0xLjQK"}'
```

See [`examples/`](./examples/) for Python clients and the live smoke proof.

## TypeScript client

`openapi.yaml` is the source for a typed client.
The types in `src/generated/openapi.ts` are generated from it and committed, and `src/client.ts` wraps [`openapi-fetch`](https://openapi-ts.dev/openapi-fetch/) with the local server's base URL:

```ts
import { createZoteroLocalWriteClient } from "./src/client";

const client = createZoteroLocalWriteClient(); // defaults to http://127.0.0.1:23119
const { data, error } = await client.POST("/write", {
  body: { operation: "create_item", item_type: "book", fields: { title: "Example Book" } },
});

if (error) throw new Error(error.error); // typed ErrorResponse
if (data.operation === "create_item") console.log(data.item_key); // narrowed by `operation`
```

Responses are a discriminated union: narrow on `data.operation` to reach an operation's own fields.
Note that Zotero NFC-normalizes the text it stores, so a title or tag read back is `NFC(sent)` rather than the exact bytes sent.

Regenerate the types after any change to `openapi.yaml` (`openapi:check` fails on drift, so this is not optional):

```bash
bun run openapi:generate   # rewrite src/generated/openapi.ts from openapi.yaml
bun run openapi:check      # lint + generated-drift + dispatch conformance
```

## Configuration

The add-on ID, endpoint paths, compatibility range, file-path attachment allowlist, external-service candidate limit, and the repository from which `build.py` derives the update URL live in [`config.yml`](./config.yml).

## License

MIT; see [`LICENSE`](./LICENSE).
