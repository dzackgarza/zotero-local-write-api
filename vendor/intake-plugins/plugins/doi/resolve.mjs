import { configuredBase, fetchText, requireId, writeBibtex } from '../../lib/common.mjs';

// doi.org content negotiation is the DOI authority's own BibTeX export. The
// namespace stays a path separator; the opaque suffix is encoded so reserved
// characters in the suffix cannot start a query or fragment.
const id = requireId(/^10\.[0-9]{4,9}\/\S+$/i, 'DOI');
const slash = id.indexOf('/');
const path = `${id.slice(0, slash)}/${encodeURIComponent(id.slice(slash + 1))}`;
const base = configuredBase('ZOTERO_INTAKE_DOI_BASE_URL', 'https://doi.org/');
const url = new URL(path, base);
const headers = { Accept: 'application/x-bibtex', 'User-Agent': 'zotero-intake-plugins/1.0.0' };

let bibtex;
try {
  bibtex = await fetchText(url, { headers });
}
catch (error) {
  // doi.org rate-limits bursts. CrossRef's DOI service returns the same
  // content-negotiated BibTeX, so a rate-limited DOI still resolves rather than
  // becoming a hallucinated hand-built record. Every other failure surfaces.
  if (!/HTTP 429/.test(String(error))) throw error;
  const fallback = configuredBase(
    'ZOTERO_INTAKE_DOI_FALLBACK_BASE_URL',
    'https://api.crossref.org/',
  );
  const fallbackUrl = new URL(`works/${encodeURIComponent(id)}/transform/application/x-bibtex`, fallback);
  bibtex = await fetchText(fallbackUrl, { headers });
}

if (bibtex.trim() === '') {
  throw new Error(`DOI ${id} returned an empty BibTeX export`);
}
writeBibtex(bibtex);
