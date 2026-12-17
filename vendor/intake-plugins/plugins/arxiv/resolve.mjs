import { configuredBase, fetchText, requireId, writeBibtex } from '../../lib/common.mjs';

const id = requireId(
  /^(?:arxiv:)?(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v[0-9]+)?$/i,
  'arXiv',
).replace(/^arxiv:/i, '');
// encodeURIComponent also escapes the slash in old-style IDs such as
// math.AG/0601001, which arxiv.org accepts as one encoded path segment.
const base = configuredBase('ZOTERO_INTAKE_ARXIV_BASE_URL', 'https://arxiv.org/');
const url = new URL(`bibtex/${encodeURIComponent(id)}`, base);
writeBibtex(await fetchText(url));
