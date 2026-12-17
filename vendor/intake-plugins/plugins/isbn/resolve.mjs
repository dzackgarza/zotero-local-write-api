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

const input = requireId(/^(?:isbn:?\s*)?(?:97[89][-\s]?)?[0-9][-0-9\s]{8,}[0-9Xx]$/i, 'ISBN');
const isbn = input.replace(/^isbn:?\s*/i, '').replace(/[-\s]/g, '');
const base = configuredBase('ZOTERO_INTAKE_ISBN_BASE_URL', 'https://openlibrary.org/');
const url = new URL('api/books', base);
url.searchParams.set('bibkeys', `ISBN:${isbn}`);
url.searchParams.set('jscmd', 'data');
url.searchParams.set('format', 'json');

const payload = requireObject(await fetchJSON(url), 'Open Library returned no payload');
const record = requireObject(payload[`ISBN:${isbn}`], `Open Library has no record for ISBN ${isbn}`);
const authors = requireArray(record.authors, 'Open Library record has no authors');
const publishers = requireArray(record.publishers, 'Open Library record has no publisher');

writeBibtex(bibtexEntry('book', `isbn_${isbn}`, {
  title: record.title && record.subtitle
    ? `${requireText(record.title, 'Open Library record has no title')}: ${requireText(record.subtitle, 'Open Library subtitle is not text')}`
    : requireText(record.title, 'Open Library record has no title'),
  author: authors.map((author) => requireText(author?.name, 'Open Library author has no name')).join(' and '),
  publisher: requireText(publishers[0]?.name, 'Open Library publisher has no name'),
  year: requireYear(record.publish_date, 'Open Library record has no four-digit publish year'),
  isbn,
}));
