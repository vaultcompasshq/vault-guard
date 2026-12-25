/**
 * Values that say, in words, that they are not a credential (issue 230):
 * `leave-blank-this-key-is-not-needed`, `stated-openly-not-a-credential`.
 *
 * This lowers the severity of a reported finding, it never drops one, and it is
 * asked for `api-key-generic` and `secret-generic` only (see
 * `applyContentDemotion` in secret-scanner.ts).
 *
 * WHY WHOLE PHRASES AND NOT WORDS
 * -------------------------------
 * A passphrase a person picks is also a row of ordinary words, and it holds
 * `not`, `no`, `never`, `blank` or `without` as readily as a placeholder does,
 * as well as `key` and `token` in their everyday sense. So neither "reads as
 * English" nor "holds a negating word" separates the two. What a passphrase
 * does not do is say of itself that it is not a credential. Each phrase below
 * names a credential in words that are not everyday English (`credential`,
 * `api key`, `access token`, `real key`) or points at itself (`this key`), and
 * denies it.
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
  'this key is not required',
  'this key is not used',
  'credential not needed',
  'credential not required',
  'credential is not needed',
  'credential is not required',
]);

/** A value longer than this is never read as a phrase. */
const MAX_VALUE = 120;

/** Lower-case letters with at most a leading capital, under 20 of them. */
const WORD = /^[A-Za-z][a-z]{0,18}$/;

/**
 * True when a word could be a written word: one of four or more letters has a
 * vowel and no run of five consonants. Random letters beside a listed phrase
 * mostly fail this. It is a second bound, not a dictionary: some random words
 * pass it.
 */
function isWordShaped(word: string): boolean {
  return word.length < 4 || (/[aeiouy]/.test(word) && !/[^aeiouy]{5}/.test(word));
}

/**
 * True when `value`, split into words on `-` and `_`, holds one of
 * {@link PLACEHOLDER_PHRASES} as consecutive whole words and nothing in it is
 * anything but a word. A digit, any other character, a capital inside a word, a
 * word of 20 letters or more, or a word that is not word-shaped makes it false
 * whatever phrase is there, so a phrase in front of a random value lowers
 * nothing.
 */
export function readsAsPlaceholderPhrase(value: string): boolean {
  if (value.length > MAX_VALUE) return false;
  const words = value.split(/[-_]+/).filter(w => w !== '');
  if (!words.every(w => WORD.test(w))) return false;
  const lower = words.map(w => w.toLowerCase());
  if (!lower.every(isWordShaped)) return false;
  const text = ` ${lower.join(' ')} `;
  return PLACEHOLDER_PHRASES.some(p => text.includes(` ${p} `));
}

/** What may follow a closing quote on the same line when the literal is the whole value. */
const AFTER_QUOTE = /^(?:[,;)}\]>]|\/>)/;
/** A comment, which needs a space before it: in a shell word a `#` or `//` right after the quote is more of the value. */
const COMMENT = /^(?:#|\/[/*])/;
/** What, on a later line, would still join on to a literal (`+ "..."`, an adjacent string, `.concat`). */
const JOINS_ON = /^["'`+.&|\\%?]/;

/**
 * True when the literal that ends at `end` is the whole value. The two rules
 * capture letters, digits, `-` and `_` only, so the match of
 * `"not-a-credential.9f3k..."` stops at the dot; the part that was read says
 * nothing about the part that was not. `quote` is the character directly
 * before the captured value.
 *
 * A quoted value has to close with the same quote and be followed by the end
 * of the file, a delimiter or a comment, or by a new line that does not
 * continue the expression. A bare value has to end its line, a ` #` comment
 * aside. Anything else is not judged, and the finding keeps its severity.
 */
export function literalEndsAt(content: string, end: number, quote: string): boolean {
  let i = end;
  const skip = (chars: string): void => {
    while (i < content.length && chars.includes(content[i])) i++;
  };
  if (quote !== '"' && quote !== "'") {
    skip(' \t\r');
    return i >= content.length || content[i] === '\n' || (i > end && content[i] === '#');
  }
  if (content[end] !== quote) return false;
  i = end + 1;
  skip(' \t\r');
  if (i >= content.length) return true;
  if (content[i] !== '\n') {
    const next = content.slice(i, i + 2);
    return AFTER_QUOTE.test(next) || (i > end + 1 && COMMENT.test(next));
  }
  skip(' \t\r\n');
  return !JOINS_ON.test(content.slice(i, i + 1));
}
