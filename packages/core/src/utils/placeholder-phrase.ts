/**
 * Values that say, in words, that they are not a credential (issue 230):
 * `leave-blank-this-key-is-not-needed`, `stated-openly-not-a-credential`.
 *
 * This lowers the severity of a reported finding, it never drops one, and it is
 * asked for `api-key-generic` and `secret-generic` only (see
 * `applyContentDemotion` in secret-scanner.ts). Two questions, and both have to
 * be answered yes: {@link readsAsPlaceholderPhrase} about the value, and
 * {@link standsAloneOnItsLine} about what is around it.
 *
 * WHY WHOLE PHRASES AND NOT WORDS
 * -------------------------------
 * A passphrase a person picks is also a row of ordinary words, and it holds
 * `not`, `no`, `never`, `blank` or `without` as readily as a placeholder does,
 * as well as `key` and `token` in their everyday sense. So neither "reads as
 * English" nor "holds a negating word" separates the two. What a passphrase
 * does not usually do is say of itself that it is not a credential. Each phrase
 * below names a credential in words that are not everyday English
 * (`credential`, `api key`, `access token`, `real key`) or points at itself
 * (`this key`), and denies it.
 *
 * The list is closed: nothing in a scanned tree, no config key, flag or
 * environment variable adds to it. Lower-case ASCII, words separated by one
 * space. A test holds the whole list, so a change here has to change the test.
 */
export const PLACEHOLDER_PHRASES: readonly string[] = Object.freeze([
  'not a credential',
  'not a real credential',
  'not a real key',
  'not a real token',
  'not an api key',
  'not a real api key',
  'not an access key',
  'not an access token',
  'no api key needed',
  'no api key required',
  'api key not needed',
  'api key not required',
  'api key not used',
  'api key is not needed',
  'api key is not required',
  'api key is not used',
  'this key is not needed',
  'credential not needed',
  'credential not required',
  'credential is not needed',
  'credential is not required',
]);

/** A value longer than this is never read as a phrase. */
const MAX_VALUE = 120;

/** How much may stand in the value beside the phrase: this many words, and this many letters in all of them. */
const MAX_OTHER_WORDS = 3;
const MAX_OTHER_LETTERS = 24;

/** Lower-case letters with at most a leading capital, under 20 of them. */
const WORD = /^[A-Za-z][a-z]{0,18}$/;

/**
 * True when a lower-case word has a vowel (`y` counts) and no run of five
 * consonants, and, if it is a single letter, is `a` or `i`. It is a shape, not
 * a dictionary: a made-up or random word that has the shape passes.
 */
function isWordShaped(word: string): boolean {
  if (word.length === 1) return word === 'a' || word === 'i';
  return /[aeiouy]/.test(word) && !/[^aeiouy]{5}/.test(word);
}

/**
 * True when `value`, split into words on `-` and `_`, is one of
 * {@link PLACEHOLDER_PHRASES} as consecutive whole words with at most three
 * other words beside it, of at most 24 letters together, and every word is
 * word-shaped. A digit, any other character, a capital inside a word or a word
 * of 20 letters or more makes it false whatever phrase is there. A value that
 * meets all of this reads as a placeholder whatever its other words are.
 */
export function readsAsPlaceholderPhrase(value: string): boolean {
  if (value.length > MAX_VALUE) return false;
  const words = value.split(/[-_]+/).filter(w => w !== '');
  if (!words.every(w => WORD.test(w))) return false;
  const lower = words.map(w => w.toLowerCase());
  if (!lower.every(isWordShaped)) return false;
  const text = ` ${lower.join(' ')} `;
  const letters = lower.join('').length;
  return PLACEHOLDER_PHRASES.some(p => {
    if (!text.includes(` ${p} `)) return false;
    const own = p.split(' ');
    return lower.length - own.length <= MAX_OTHER_WORDS && letters - own.join('').length <= MAX_OTHER_LETTERS;
  });
}

/** What may follow the value on its line: whitespace and closing punctuation. One character. */
const CLOSING = /[\s,;)\]}]/;
/** The start of a line that goes on with the value before it: a string, a prefixed string, or an operator. */
const CONTINUES = /^(?:["'`+.&|\\%?<^,;]|(?:[frbul]{1,2}|u8r?|\$@?|@\$?)["'`])/i;
/** The end of a line that the next line goes on with. */
const CONTINUED = /[\\+\-*/%&|^<>=?.~!]$/;
/** A line that is only a line comment. A block comment is not skipped: what follows it on its line is not read. */
const COMMENT_LINE = /^(?:#|\/\/|--)/;
const BLOCK_COMMENT = '/*';
/** Blank and comment lines passed over on either side before giving up. */
const MAX_SKIPPED_LINES = 20;

const indentOf = (line: string): string => line.slice(0, line.length - line.trimStart().length);

/** The line that holds `at` or starts there, without its line break, and where the next one starts. */
function lineFrom(content: string, at: number): { line: string; next: number } {
  const nl = content.indexOf('\n', at);
  return nl === -1 ? { line: content.slice(at), next: content.length } : { line: content.slice(at, nl), next: nl + 1 };
}

/**
 * Where the next line starts when the line is over at `at`, holding only
 * {@link CLOSING} characters from there on; undefined when it goes on. The walk
 * stops at the first other character: a line can hold very many matches, and
 * reading to its end for each of them is quadratic.
 */
function nextLineIfOver(content: string, at: number): number | undefined {
  for (let i = at; i < content.length; i++) {
    if (content[i] === '\n') return i + 1;
    if (!CLOSING.test(content[i])) return undefined;
  }
  return content.length;
}

/**
 * True when the match is a whole assignment that ends its line. The two rules
 * capture letters, digits, `-` and `_` only, so the capture can be the first
 * part of a longer value; the part that was read says nothing about the rest.
 * `matchStart` is where the rule's match (the key) begins, `start` and `end`
 * bound the captured value. All of these have to hold, or the finding keeps its
 * severity; the operators are the characters in {@link CONTINUES} and
 * {@link CONTINUED} and no others:
 *
 * - key and value are on one line;
 * - a quoted value closes with the same quote, and after the value the line
 *   holds only whitespace and `,` `;` `)` `]` `}`. A comment is not allowed;
 * - the next line that is not blank or a line comment does not start with a
 *   string or an operator, is not indented deeper than the key's line, and is
 *   not a list item at the key's indentation;
 * - the line before, blank and comment lines aside, does not end in a backslash
 *   or an operator. A comment line does not end in a backslash either;
 * - there are at most 20 blank or comment lines between it and each of those.
 *
 * Cost: everything after the check that the line is over runs for at most one
 * value a line, the last one, so the walk back to the line start and the looks
 * at the lines around it read a line a bounded number of times however long it is.
 */
export function standsAloneOnItsLine(content: string, matchStart: number, start: number, end: number): boolean {
  if (content.slice(matchStart, start).includes('\n')) return false;
  const quote = content[start - 1];
  const quoted = quote === '"' || quote === "'";
  if (quoted && content[end] !== quote) return false;
  const next = nextLineIfOver(content, quoted ? end + 1 : end);
  if (next === undefined) return false;
  const lineStart = content.lastIndexOf('\n', matchStart) + 1;
  return !goesOnBelow(content, next, indentOf(content.slice(lineStart, matchStart))) && !goesOnFromAbove(content, lineStart);
}

function goesOnBelow(content: string, from: number, keyIndent: string): boolean {
  let at = from;
  for (let skipped = 0; at < content.length; skipped++) {
    if (skipped > MAX_SKIPPED_LINES) return true;
    const { line, next } = lineFrom(content, at);
    at = next;
    const text = line.trim();
    if (text === '' || COMMENT_LINE.test(text)) continue;
    if (text.startsWith(BLOCK_COMMENT) || CONTINUES.test(text)) return true;
    const indent = indentOf(line);
    // Deeper, or indented with other characters so that depth cannot be compared.
    if (!keyIndent.startsWith(indent)) return true;
    return indent === keyIndent && text.startsWith('-');
  }
  return false;
}

function goesOnFromAbove(content: string, lineStart: number): boolean {
  let lineEnd = lineStart - 1;
  for (let skipped = 0; lineEnd > 0; skipped++) {
    if (skipped > MAX_SKIPPED_LINES) return true;
    const from = content.lastIndexOf('\n', lineEnd - 1) + 1;
    const text = content.slice(from, lineEnd).trim();
    if (text.endsWith('\\')) return true;
    if (text !== '' && !COMMENT_LINE.test(text)) return CONTINUED.test(text);
    lineEnd = from - 1;
  }
  return false;
}
