import {
  configuredBase,
  decodeEntities,
  fetchText,
  requireId,
  writeBibtex,
} from '../../lib/common.mjs';

// Numdam embeds the authoritative BibTeX for each item in its item page. The
// plugin therefore returns that record verbatim instead of reconstructing it
// from citation metadata.
const id = requireId(/^(?:[0-9]{2}\.[0-9]{4}\/[^\s]+|[A-Za-z0-9_.-]+)$/, 'Numdam');
const base = configuredBase('ZOTERO_INTAKE_NUMDAM_BASE_URL', 'https://www.numdam.org/');
const url = new URL(`item/${id}/`, base);
const page = await fetchText(url);
const match = /<pre\b[^>]*\bid=["']bibtex-div["'][^>]*>([\s\S]*?)<\/pre>/i.exec(page);
if (!match) throw new Error(`Numdam item ${id} has no BibTeX record`);
writeBibtex(decodeEntities(match[1]).trim());
