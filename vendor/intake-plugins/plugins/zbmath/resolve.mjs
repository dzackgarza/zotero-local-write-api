import {
  bibtexEntry,
  configuredBase,
  fetchJSON,
  requireArray,
  requireId,
  requireObject,
  requireText,
  requireYear,
  writeBibtex,
} from '../../lib/common.mjs';

// The manifest accepts an optional case-insensitive `an:` prefix. The public
// zbMATH search API always receives the bare AN number.
const id = requireId(/^(?:an:)?(?:[0-9]{4}\.[0-9]{5}|[0-9]{1,9})$/i, 'zbMATH').replace(/^an:/i, '');
const base = configuredBase('ZOTERO_INTAKE_ZBMATH_BASE_URL', 'https://api.zbmath.org/v1/document/');
const url = new URL('_search', base);
url.searchParams.set('search_string', `an:${id}`);
url.searchParams.set('results_per_page', '1');

const payload = requireObject(await fetchJSON(url), 'zbMATH returned no payload');
const status = requireObject(payload.status, 'zbMATH returned no status object');
if (status.status_code !== 200 || status.nr_total_results !== 1) {
  throw new Error(`zbMATH search for ${id} did not return exactly one document`);
}
const results = requireArray(payload.result, 'zbMATH returned no results');
const document = requireObject(results[0], 'zbMATH result is not an object');
const title = requireObject(document.title, 'zbMATH document has no title object');
const source = requireObject(document.source, 'zbMATH document has no source object');
const authors = requireArray(document.contributors?.authors, 'zbMATH document has no authors');
const serial = requireArray(source.serial ?? source.series, 'zbMATH article has no serial source')[0];

const link = Array.isArray(document.links)
  ? document.links.find((entry) => entry?.type === 'doi')
  : undefined;

writeBibtex(bibtexEntry('article', `zbl_${id.replace('.', '_')}`, {
  title: requireText(title.title, 'zbMATH document has no main title'),
  author: authors.map((author) => requireText(author?.name, 'zbMATH author has no name')).join(' and '),
  journal: requireText(requireObject(serial, 'zbMATH serial source is not an object').title, 'zbMATH serial source has no title'),
  year: requireYear(document.year, 'zbMATH document has no four-digit year'),
  volume: source.volume,
  number: source.issue,
  pages: source.pages,
  doi: link?.identifier,
}));
