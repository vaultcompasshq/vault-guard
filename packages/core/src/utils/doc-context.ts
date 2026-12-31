import path from 'path';
import { isRedactedTemplateValue } from './placeholder';
import { splitPathParts } from './path-parts';
import { isInsideSortedRanges, type OffsetRange } from './offset-ranges';

/** Directory segments that indicate static documentation / marketing sites. */
const DOC_SITE_SEGMENTS = new Set(['docs', 'doc', 'website']);

/** Config files that routinely embed public search-only API keys. */
const DOC_CONFIG_BASENAMES = new Set(['algolia.js', 'docusaurus.config.js']);

/** Markdown extensions (any `.md` / `.mdx` file is treated as documentation). */
const DOC_MARKDOWN_NAME = /\.(md|mdx)$/i;

/**
 * Return `true` when `filePath` lives in a documentation or doc-site tree
 * (e.g. `docs/extra/algolia.js`, `website/docusaurus.config.js`, `README.md`,
 * `docs/tutorial/foo/index.md`, `CLAUDE.md`).
 */
export function isDocumentationPath(filePath: string): boolean {
  const parts = splitPathParts(filePath);
  if (parts.some(p => DOC_SITE_SEGMENTS.has(p.toLowerCase()))) return true;

  const base = path.basename(filePath);
  const baseLower = base.toLowerCase();
  if (DOC_CONFIG_BASENAMES.has(baseLower)) return true;

  if (DOC_MARKDOWN_NAME.test(base)) return true;

  return false;
}

/** Placeholder shapes like `your_example_api_key` in docs (no regex; bounded scan). */
function isYourUnderscoreKeyPlaceholder(value: string): boolean {
  const MAX = 256;
  if (value.length > MAX || value.length < 10) return false;
  const lower = value.toLowerCase();
  if (!lower.startsWith('your_') || !lower.endsWith('_key')) return false;
  const mid = lower.slice(5, -4);
  if (!mid.length) return false;
  for (let i = 0; i < mid.length; i++) {
    const c = mid.charCodeAt(i);
    const isDigit = c >= 48 && c <= 57;
    const isLower = c >= 97 && c <= 122;
    if (!isDigit && !isLower && c !== 95) return false;
  }
  return true;
}

/** Algolia search-only keys are 32-char hex strings shipped in public doc frontends. */
export function isAlgoliaSearchOnlyKey(value: string): boolean {
  return /^[a-f0-9]{32}$/i.test(value);
}

/**
 * Every Python triple-quoted string region (`"""..."""` or `'''...'''`, optional
 * `r` prefix) in `content`, without its quotes, in ascending order, from one
 * forward pass. The regions do not overlap. An opening quote that is never
 * closed opens no region and ends the pass.
 *
 * The scanner asks about every generic match in a `.py` file, so it takes the
 * regions once per file and looks each match up in them.
 */
export function pythonTripleQuotedRegions(content: string): OffsetRange[] {
  const regions: OffsetRange[] = [];
  const len = content.length;
  let i = 0;
  while (i < len - 2) {
    let quote = '';
    if (content.startsWith('"""', i) || content.startsWith("'''", i)) {
      quote = content.slice(i, i + 3);
    } else if (
      (content[i] === 'r' || content[i] === 'R') &&
      (content.startsWith('"""', i + 1) || content.startsWith("'''", i + 1))
    ) {
      quote = content.slice(i + 1, i + 4);
      i += 1;
    }
    if (quote) {
      const start = i + 3;
      const close = content.indexOf(quote, start);
      if (close === -1) return regions;
      regions.push({ start, end: close });
      i = close + 3;
      continue;
    }
    i++;
  }
  return regions;
}

/**
 * Return `true` when `byteOffset` falls inside a Python triple-quoted string
 * region. Used to skip generic assignment patterns inside module docstring
 * examples (e.g. Ansible `EXAMPLES`). Reads the whole of `content` on every
 * call: for more than one offset, see {@link pythonTripleQuotedRegions}.
 */
export function isInsidePythonTripleQuoted(content: string, byteOffset: number): boolean {
  return isInsideSortedRanges(pythonTripleQuotedRegions(content), byteOffset);
}

/** Whether a line names Algolia or an application id, as the config line of a public search key does. */
export function lineNamesSearchConfig(lineContent: string): boolean {
  const line = lineContent.toLowerCase();
  return line.includes('algolia') || line.includes('appid');
}

/**
 * Suppress low-precision generic pattern matches that are expected in public
 * documentation (Algolia search keys, tutorial placeholders, etc.).
 *
 * `namesSearchConfig` answers {@link lineNamesSearchConfig} for `lineContent`.
 * That reads the whole line, and one line can hold every match in a file, so
 * the scanner passes a version that remembers the answer for the line.
 */
export function shouldSuppressDocContextMatch(
  patternId: string,
  filePath: string,
  rawValue: string,
  fullMatch: string,
  lineContent: string,
  namesSearchConfig: (lineContent: string) => boolean = lineNamesSearchConfig,
): boolean {
  if (!isDocumentationPath(filePath)) return false;

  if (isRedactedTemplateValue(rawValue)) return true;

  if (patternId === 'api-key-generic') {
    if (isAlgoliaSearchOnlyKey(rawValue)) return true;
    if (namesSearchConfig(lineContent)) return true;
    if (/YOUR[_-]?API[_-]?KEY/i.test(fullMatch)) return true;
    if (/insert[_-]?your/i.test(rawValue)) return true;
    if (isYourUnderscoreKeyPlaceholder(rawValue)) return true;
  }

  if (patternId === 'password-in-code' && /MySekret/i.test(rawValue)) return true;

  return false;
}
