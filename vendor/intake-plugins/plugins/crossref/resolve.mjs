import { configuredBase, fetchText, requireId, writeBibtex } from '../../lib/common.mjs';

const id = requireId(/^10\.[0-9]{4,9}\/\S+$/i, 'CrossRef');
const base = configuredBase('ZOTERO_INTAKE_CROSSREF_BASE_URL', 'https://api.crossref.org/');
const url = new URL(`works/${encodeURIComponent(id)}/transform/application/x-bibtex`, base);
writeBibtex(await fetchText(url, { headers: { Accept: 'application/x-bibtex' } }));
