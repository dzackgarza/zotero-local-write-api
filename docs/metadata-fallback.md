# Metadata fallback

A page that describes one work supplies its title, first creator's surname, and year when known. Zotero omits the parsed year when the date has none. A two-field creator supplies the complete last name; for a single-field creator, the seed uses the last word.

Candidates must have title and author metadata. Matching follows Zotero's duplicate detection normalization (`duplicates.js`): remove diacritics, turn ASCII punctuation into spaces, and lowercase. Titles must agree, the whole surname must occur as complete words within one candidate author name, and the years must agree if both are known. Title alone would confuse Tate's 1974 paper and Silverman's 1986 book, both titled *The Arithmetic of Elliptic Curves*. The matcher deduplicates agreed identifiers and refuses to pick between distinct matches.

- [Crossref /works](https://api.crossref.org/swagger-ui/index.html) supplies the family name where available.
- [zbMATH /document/_search](https://api.zbmath.org/docs) uses HTTP 404 for an empty search.
- [Open Library search](https://openlibrary.org/dev/docs/api/search) supplies ISBNs from its first-ranked edition; the matcher uses that edition's first valid ISBN.
