/**
 * Reads the base64 lines of a PEM body out of the syntax they are written in
 * (issue 313), for the shapes where peeling syntax off each token has to guess
 * and loses or adds a character, or does not know the syntax at all:
 *  - `comment`: every line behind the same leader, `//`, `#` or `*`, with or
 *    without a space after it. A `//` with no space reads as two base64
 *    characters to the peeling, and the line that closes a block comment as one;
 *  - `literal`: every line a string literal of its own (a concatenation, a list,
 *    a Python literal). A last line of one character, `"b"` or `"+"`, reads as a
 *    literal's prefix or an operator to the peeling;
 *  - `echo`: every line written out by its own `echo "..." >> file`;
 *  - `entity`: lines joined by `&#10;` or another newline character reference,
 *    up to the END marker, or the quote or tag that ends the value.
 *
 * The form is settled by what follows the header on its line and by the first
 * line after it, and a line that does not have the form ends the reading, so a
 * header that is a label costs a look at a line or two. A line's content is
 * exact: what is between the syntax and nothing else, and base64 throughout.
 * The caller reports a body read here only when it decodes to a complete private
 * key for its label (see `isWrittenKey` in `placeholder.ts`), so a reading that
 * is wrong about the syntax reports nothing.
 *
 * It runs on file content an attacker writes. Every expression below is anchored
 * and has no two adjacent repeats that can match the same character; the rest is
 * a scan from one end. A reading walks its region once.
 */

export interface WrittenBody {
  /** The base64 of each body line, in order, without a line of only `=`. */
  lines: string[];
  /** Whether an END marker closes the region. */
  footer: boolean;
  /** Whether the RFC 1421 lines of a legacy encrypted key (`Proc-Type`, `DEK-Info`) stand before the body. */
  legacy: boolean;
}

/**
 * @internal The work done here since the counters were last zeroed: lines read,
 * and characters walked (a region searched for its end, each line read, and what
 * closes a literal). Read by the cost tests; not part of the package API.
 */
export const pemWrittenFormWork = { lines: 0, chars: 0 };

/**
 * Set on a match that is there only because of this reading (issue 313), in the
 * process only: symbol-keyed, so no output format writes it, and carried through
 * object spreads. The overlap step sets such a match beside the others and never
 * lets it take the place of one (`deduplicateTracked` in `secret-scanner.ts`).
 */
export const WRITTEN_FORM: unique symbol = Symbol('vault-guard.writtenForm');

/** The content of one line: base64 (or nothing), an RFC 1421 header line, or null when the line does not have the form. */
type LineReader = (line: string, last: boolean) => string | null;

const BASE64_LINE = /^[A-Za-z0-9+/]*={0,2}$/;
const PROC_TYPE = /^Proc-Type: ?4,ENCRYPTED$/;
const DEK_INFO = /^DEK-Info: ?[A-Z0-9-]{1,40},[0-9A-Fa-f]{1,64}$/;
/** A line that says something was left out; a body cut short there is an excerpt. */
const OMISSION = /\.\.|\u2026|\. \. \./;

const NEWLINE_REFERENCE = /&#(?:x0*[aAdD]|0*1[03]);/;

/** A redirection to one file, and nothing after it. */
const REDIRECT = /^>{1,2}[ \t]*(?:"[^"]{1,256}"|'[^']{1,256}'|[^\s<>|;&]{1,256})$/;

/** What may follow the closing quote of a literal on its line. */
const AFTER_LITERAL = new Set([' ', '\t', '+', ',', ';', ')', ']', '}', '\\']);

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t';

function onlyAfterLiteral(s: string): boolean {
  pemWrittenFormWork.chars += s.length;
  for (const c of s) if (!AFTER_LITERAL.has(c)) return false;
  return true;
}

/** `s` without one written-out line end (`\n`, `\r\n`) at its end. */
function dropEscapedNewline(s: string): string {
  if (!s.endsWith('\\n')) return s;
  return s.endsWith('\\r\\n') ? s.slice(0, -4) : s.slice(0, -2);
}

function commentReader(leader: string): LineReader {
  return line => {
    if (!line.startsWith(leader)) return null;
    // The end of a block comment, not a leader and a base64 `/`.
    if (leader === '*' && line[1] === '/') return null;
    return line.slice(leader.length).trim();
  };
}

function literalReader(quote: string): LineReader {
  return (line, last) => {
    const open = line.indexOf(quote);
    if (open < 0 || open > 2 || !/^[bBrRuUfF]{0,2}$/.test(line.slice(0, open))) return null;
    const close = line.lastIndexOf(quote);
    // The literal that holds the END marker is cut where the region stops.
    if (close === open) return last && close === line.length - 1 ? '' : null;
    return onlyAfterLiteral(line.slice(close + 1)) ? dropEscapedNewline(line.slice(open + 1, close)) : null;
  };
}

const echoReader: LineReader = (line, last) => {
  if (!line.startsWith('echo') || (line.length > 4 && !isSpace(line[4]))) return null;
  let rest = line.slice(4).trim();
  for (let i = 0; i < 3; i++) {
    const flag = /^-[neE]{1,3}(?=[ \t]|$)/.exec(rest);
    if (flag === null) break;
    rest = rest.slice(flag[0].length).trim();
  }
  const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : '';
  // The command that writes the END marker is cut where the region stops.
  if (last && rest === quote) return '';
  const end = quote === '' ? rest.indexOf('>') : rest.indexOf(quote, 1);
  if (end < 0 || !REDIRECT.test(rest.slice(end + quote.length).trim())) return null;
  return dropEscapedNewline(rest.slice(quote.length, end).trim());
};

/** The form the header's own line and the first line after it are written in, or null. `rest` is what follows the header on its line. */
function readerFor(rest: string, firstLine: string): LineReader | null {
  if (rest === '') {
    const leader = /^(?:\/\/|#|\*)/.exec(firstLine);
    return leader === null ? null : commentReader(leader[0]);
  }
  const afterEscape = rest.replace(/^(?:\\r)?\\n/, '');
  const quote = /^["'`]/.exec(afterEscape)?.[0] ?? '';
  const tail = afterEscape.slice(quote.length).trim();
  if (tail[0] === '>') return REDIRECT.test(tail) ? echoReader : null;
  return quote !== '' && onlyAfterLiteral(tail) ? literalReader(quote) : null;
}

/**
 * How far past a header a written-out body is read. The syntax around each line
 * can be longer than the line, so this is more than the 8192 characters the
 * peeling reads. It does not make a file of many headers cost more: a region
 * stops at the next armor marker, so no two regions overlap.
 */
const WRITTEN_REGION_CAP = 32768;

/** The body written out after the header that ends at `headerEndOffset`, read exactly, or null when it is in none of the forms. */
export function readWrittenBody(content: string, headerEndOffset: number): WrittenBody | null {
  let region = content.slice(headerEndOffset, headerEndOffset + WRITTEN_REGION_CAP);
  const stop = /-----(END|BEGIN) /.exec(region);
  const footer = stop !== null && stop[1] === 'END';
  if (stop !== null) region = region.slice(0, stop.index);
  pemWrittenFormWork.chars += region.length;
  if (region.startsWith('&#')) return readEntityJoined(region, footer);
  let at = region.indexOf('\n');
  if (at < 0) return null;
  const rest = region.slice(0, at).trim();
  // Anything else on the header's line is not one of the forms.
  if (rest !== '' && !/^[\\"'`>]/.test(rest)) return null;

  let read: LineReader | null = null;
  let procType = false;
  let dekInfo = false;
  let padded = false;
  const lines: string[] = [];
  while (at < region.length) {
    const next = region.indexOf('\n', at + 1);
    const end = next < 0 ? region.length : next;
    const line = region.slice(at + 1, end).trim();
    pemWrittenFormWork.chars += end - at;
    at = end;
    pemWrittenFormWork.lines++;
    if (line === '') {
      if (lines.length > 0 && !footer) break;
      continue;
    }
    if (read === null && (read = readerFor(rest, line)) === null) return null;
    const content = read(line, footer && next < 0);
    if (content === null || !BASE64_LINE.test(content)) {
      if (lines.length === 0 && content !== null) {
        if (PROC_TYPE.test(content)) {
          procType = true;
          continue;
        }
        if (DEK_INFO.test(content)) {
          dekInfo = true;
          continue;
        }
      }
      // With an END marker everything before it is the body. Without one the body
      // ends here, unless the line says that the rest was left out.
      if (footer || OMISSION.test(line)) return null;
      break;
    }
    if (content === '') {
      if (lines.length > 0 && !footer) break;
      continue;
    }
    // Only more padding may follow padding.
    if (padded && content[0] !== '=') return null;
    if (content.endsWith('=')) padded = true;
    if (content[0] !== '=') lines.push(content);
  }
  return lines.length === 0 ? null : { lines, footer, legacy: procType && dekInfo };
}

function readEntityJoined(region: string, footer: boolean): WrittenBody | null {
  const end = region.search(/["'<\n]/);
  if (footer && end >= 0) return null;
  const lines: string[] = [];
  let padded = false;
  for (const piece of (end < 0 ? region : region.slice(0, end)).split(NEWLINE_REFERENCE)) {
    pemWrittenFormWork.lines++;
    pemWrittenFormWork.chars += piece.length;
    const content = piece.trim();
    if (content === '') continue;
    if (!BASE64_LINE.test(content) || (padded && content[0] !== '=')) return null;
    if (content.endsWith('=')) padded = true;
    if (content[0] !== '=') lines.push(content);
  }
  return lines.length === 0 ? null : { lines, footer, legacy: false };
}
