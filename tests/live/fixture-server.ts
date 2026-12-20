/**
 * The fixture server stands in for a publisher in the live import suites. Its
 * routes are set per test, so one URL can serve different pages over time.
 */
/**
 * `chunks` and `secondsBetweenChunks`: the body is sent in that many parts, one part per
 * interval after the headers, as a server that streams a large file slowly does.
 */
type Pacing = { chunks: number; secondsBetweenChunks: number };
type Fixture =
  | { kind?: "body"; body: string; type: string; pacing?: Pacing }
  | { kind: "redirect"; location: string; status?: 301 | 302 | 303 | 307 | 308 };
/** A fixture the server serves, and the number of requests it has answered with it. */
type Served = { fixture: Fixture; requests: number };

export class FixtureServer {
  private readonly served = new Map<string, Served>();
  private readonly server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => this.answer(request),
  });

  /** Serve `fixture` at `path` and return its absolute URL. */
  serve(path: string, fixture: Fixture): string {
    this.served.set(path, { fixture, requests: 0 });
    return `http://127.0.0.1:${this.server.port}${path}`;
  }

  servePage(path: string, head: string, body = "<p>fixture</p>"): string {
    return this.serve(path, {
      body: `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`,
      type: "text/html; charset=utf-8",
    });
  }

  /**
   * Serve a one-page PDF whose only text is `text`: no DOI, ISBN or arXiv ID,
   * so neither Zotero's recognizer nor identifier discovery can name the work.
   */
  servePdf(path: string, text: string, pacing?: Pacing): string {
    return this.serve(path, {
      body: pdfDocument(pdfObjects(text)),
      type: "application/pdf",
      ...(pacing === undefined ? {} : { pacing }),
    });
  }

  /** The number of requests the server has answered with the fixture served at `path`. */
  requestCount(path: string): number {
    const served = this.served.get(path);
    if (served === undefined) {
      throw new Error(`the fixture server serves nothing at ${path}`);
    }
    return served.requests;
  }

  stop(): void {
    this.server.stop(true);
  }

  /** Serve a redirect at `path` to `location` and return its absolute URL. */
  redirect(path: string, location: string, status: 301 | 302 | 303 | 307 | 308 = 302): string {
    return this.serve(path, { kind: "redirect", location, status } as Fixture);
  }

  private answer(request: Request): Response {
    const path = new URL(request.url).pathname;
    const served = this.served.get(path);
    if (served === undefined) {
      return new Response("not found", { status: 404 });
    }
    served.requests += 1;
    const { fixture } = served;
    if ("kind" in fixture && fixture.kind === "redirect") {
      return new Response(null, { status: fixture.status ?? 302, headers: { Location: fixture.location } });
    }
    const body = fixture as { body: string; type: string; pacing?: Pacing };
    const headers = { "Content-Type": body.type };
    if (body.pacing === undefined) {
      return new Response(body.body, { headers });
    }
    return new Response(pacedBody(body.body, body.pacing), { headers });
  }
}

function pacedBody(body: string, { chunks, secondsBetweenChunks }: Pacing): ReadableStream {
  const bytes = new TextEncoder().encode(body);
  const size = Math.ceil(bytes.length / chunks);
  let sent = 0;
  return new ReadableStream({
    async pull(controller: ReadableStreamDefaultController) {
      await Bun.sleep(secondsBetweenChunks * 1000);
      controller.enqueue(bytes.subarray(sent, sent + size));
      sent += size;
      if (sent >= bytes.length) {
        controller.close();
      }
    },
  });
}

/** The head of a page that carries only Highwire `citation_*` tags. */
export function citationHead(title: string): string {
  return [
    `<title>${title}</title>`,
    `<meta name="citation_title" content="${title}">`,
    `<meta name="citation_author" content="Fixture, Ada">`,
    `<meta name="citation_publication_date" content="2021/03/04">`,
    `<meta name="citation_journal_title" content="Journal of Fixtures">`,
  ].join("");
}

/** The objects of a one-page PDF that shows `text` in Helvetica. */
function pdfObjects(text: string): string[] {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  return [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
}

/** Layout per ISO 32000-1 section 7.5: header, objects, xref table, trailer. */
function pdfDocument(objects: string[]): string {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}
