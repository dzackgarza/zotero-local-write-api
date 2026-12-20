import { identifyPage, type PageIdentification } from "./identify-page";
import { withRecognizedPdf } from "./pdf-recognition";
import { fetchSource } from "./source-fetch";
import { identifierText, identifyByIdentifier } from "./source-methods";
import {
  type Attempt,
  type DownloadedPdf,
  type DownloadedSource,
  type Identification,
  recordAttempt,
  type SourceMethod,
} from "./source-results";

export type { PageIdentification } from "./identify-page";

export type IdentifiedWork = Identification & { method: SourceMethod };

// A recognized PDF: the work, and the stored attachment recognition read from.
// The attachment is live only inside the consume callback.
export type RecognizedPdfWork = { identification: Identification; attachment: Zotero.Item };

// Result of identifying a downloaded source. `consumed` is set only when PDF
// recognition identified the work and the consumer ran inside the recognition scope.
export type SourceIdentification<T> = {
  source: DownloadedSource;
  identified: PageIdentification | IdentifiedWork | { consumed: T; method: "pdf_recognition" } | null;
};

async function identifyPdfByIdentifier(
  requestedUrl: string,
  pdf: DownloadedPdf,
  attempts: Attempt[],
): Promise<IdentifiedWork | null> {
  let found = recordAttempt(
    attempts,
    "identifier",
    await identifyByIdentifier(identifierText([requestedUrl, pdf.finalUrl], null)),
  );
  return found === null ? null : { ...found, method: "identifier" };
}

// Identifies a PDF: recognition first (consumer runs inside the recognition scope),
// then identifier. The recognition attempt is recorded with the consumer's message.
async function identifyPdfSource<T extends { message: string }>(
  requestedUrl: string,
  pdf: DownloadedPdf,
  attempts: Attempt[],
  consumeRecognition: (recognized: RecognizedPdfWork) => Promise<T>,
): Promise<IdentifiedWork | { consumed: T; method: "pdf_recognition" } | null> {
  let recognized = recordAttempt(
    attempts,
    "pdf_recognition",
    await withRecognizedPdf(pdf, consumeRecognition),
  );
  if (recognized) {
    return { consumed: recognized, method: "pdf_recognition" };
  }
  return identifyPdfByIdentifier(requestedUrl, pdf, attempts);
}

// Fetches the source and identifies it by the one method order for every endpoint.
// HTML: site translator, embedded metadata, identifier, published BibTeX, external service.
// PDF: recognition, then identifier. Unsupported bodies are returned as a source with no
// identification; callers decide whether that is an error or a fallback case.
export async function identifySource<T extends { message: string }>(
  requestedUrl: string,
  directory: string,
  attempts: Attempt[],
  consumePdfRecognition: (recognized: RecognizedPdfWork) => Promise<T>,
): Promise<SourceIdentification<T>> {
  let source = await fetchSource(requestedUrl, directory);
  if (source.kind === "unsupported") {
    return { source, identified: null };
  }
  if (source.kind === "pdf") {
    return { source, identified: await identifyPdfSource(requestedUrl, source, attempts, consumePdfRecognition) };
  }
  return { source, identified: await identifyPage(requestedUrl, source.finalUrl, source.document, attempts) };
}

