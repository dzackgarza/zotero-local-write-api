// Shared implementation of the plugin protocol defined in README.md.
// Every resolver takes its identifier as the LAST argv item; stdin is unused.

export function fail(message) {
  throw new Error(message);
}

export function requireId(pattern, label) {
  const id = process.argv.at(-1)?.trim() ?? '';
  if (!pattern.test(id)) {
    fail(`${label} identifier is missing or does not match ${pattern}: ${id}`);
  }
  return id;
}

export function configuredBase(envName, fallback) {
  const value = process.env[envName] || fallback;
  let url;
  try {
    url = new URL(value);
  }
  catch (error) {
    fail(`${envName} is not a URL: ${value}`);
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export async function fetchText(url, init = {}) {
  const response = await fetch(url, init);
  if (!response.ok) {
    fail(`${url.hostname} request failed with HTTP ${response.status}`);
  }
  return response.text();
}

export async function fetchJSON(url, init = {}) {
  const text = await fetchText(url, init);
  try {
    return JSON.parse(text);
  }
  catch (error) {
    fail(`${url.hostname} returned invalid JSON: ${String(error)}`);
  }
}

export function requireObject(value, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(message);
  return value;
}

export function requireArray(value, message) {
  if (!Array.isArray(value) || value.length === 0) fail(message);
  return value;
}

export function requireText(value, message) {
  if (typeof value !== 'string' || value.trim() === '') fail(message);
  return value.replace(/\s+/g, ' ').trim();
}

export function requireYear(value, message) {
  const match = /\d{4}/.exec(requireText(String(value ?? ''), message));
  if (!match) fail(message);
  return match[0];
}

// Escape BibTeX field content. Braces, backslashes and the other TeX specials
// must not leak into the generated entry as delimiters or commands.
export function escapeBibtex(value) {
  return String(value).replace(/[\\{}&~^_$#%]/g, (character) => `\\${character}`);
}

export function bibtexEntry(type, key, fields) {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `  ${name} = {${escapeBibtex(value)}}`);
  return `@${type}{${key},\n${lines.join(',\n')}\n}\n`;
}

export function writeBibtex(text) {
  const value = String(text).trim();
  if (!value.startsWith('@') || !value.includes('{')) {
    fail('resolver did not produce a BibTeX entry');
  }
  process.stdout.write(`${value}\n`);
}

export function decodeEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity) => {
      if (entity[0] === '#') {
        const code = entity[1] === 'x' || entity[1] === 'X'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return named[entity] ?? match;
    });
}
