import { isUtf8 } from 'buffer';

import { GitError } from '../errors';

/**
 * Paths as bytes.
 *
 * git stores a path as bytes and a filesystem may too, while everything in
 * this package compares paths as strings. Decoding bytes that are not valid
 * UTF-8 replaces each bad sequence with U+FFFD, so two different paths can
 * become one string, and a map keyed by that string then holds one entry
 * where the listing had two. The rule here is to refuse rather than to carry
 * bytes end to end: a listing whose path does not survive the round trip
 * through UTF-8 stops the scan (exit 2) with the path named, escaped.
 */

/** Longest escaped path a message carries. */
const MAX_ESCAPED = 240;

/**
 * A path for a message, in printable ASCII only: every byte outside 0x20 to
 * 0x7e, the backslash and the double quote are written as `\xNN`. The path is
 * content chosen by whoever wrote the tree, so nothing of it reaches a
 * terminal or a log raw.
 */
export function escapePathBytes(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b >= 0x20 && b <= 0x7e && b !== 0x5c && b !== 0x22) out += String.fromCharCode(b);
    else out += `\\x${b.toString(16).padStart(2, '0')}`;
    if (out.length >= MAX_ESCAPED) return `${out}...`;
  }
  return out;
}

/** {@link escapePathBytes} for a path that is already a string. */
export function escapePathText(text: string): string {
  return escapePathBytes(Buffer.from(text, 'utf-8'));
}

/**
 * A listed path that cannot be used as a key: it is not valid UTF-8, it is
 * listed twice, or the record that carries it is not in the listing's format.
 * Always could-not-run. `escaped` is safe to print.
 *
 * A {@link GitError}, so every caller that already turns a git failure into
 * exit 2 does the same here without knowing this class: a listing that cannot
 * be used is a file set that was not established.
 */
export class PathListingError extends GitError {
  constructor(
    readonly kind: 'not-utf8' | 'duplicate' | 'malformed',
    readonly escaped: string,
    /** What was being listed, as a noun phrase: "the HEAD tree", "the staged files". */
    readonly listing: string,
  ) {
    super(pathListingMessage(kind, escaped, listing), listing);
    this.name = 'PathListingError';
  }
}

function pathListingMessage(kind: PathListingError['kind'], escaped: string, listing: string): string {
  switch (kind) {
    case 'not-utf8':
      return (
        `vault-guard: a path in ${listing} is not valid UTF-8: "${escaped}". vault-guard compares paths ` +
        'as text, and this name does not survive that, so the file behind it cannot be told apart from ' +
        'another one. Rename the file to a UTF-8 name, or remove it. Nothing was scanned.'
      );
    case 'duplicate':
      return (
        `vault-guard: ${listing} lists the path "${escaped}" more than once. Only one of the entries ` +
        'could be read under that name, so the scan stops instead of choosing. Nothing was scanned.'
      );
    case 'malformed':
      return (
        `vault-guard: ${listing} returned a record vault-guard does not recognise: "${escaped}". A listing ` +
        'that cannot be read to its end is not a list of what to scan. Nothing was scanned.'
      );
  }
}

/** One path's bytes as text, or a {@link PathListingError} when they are not valid UTF-8. */
export function decodePathBytes(bytes: Uint8Array, listing: string): string {
  if (!isUtf8(bytes)) throw new PathListingError('not-utf8', escapePathBytes(bytes), listing);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf-8');
}

/**
 * The whole output of a git listing command as text. Throws a
 * {@link PathListingError} naming the first record (NUL or line terminated)
 * that is not valid UTF-8. Used for every listing whose records carry paths,
 * so no parser downstream ever sees a replaced character.
 */
export function decodeListing(out: Buffer, listing: string): string {
  if (isUtf8(out)) return out.toString('utf-8');
  for (let start = 0; start < out.length; ) {
    let end = start;
    while (end < out.length && out[end] !== 0 && out[end] !== 0x0a) end++;
    const record = out.subarray(start, end);
    if (!isUtf8(record)) {
      // A raw-diff record holds metadata then a tab then the path; name the path.
      const tab = record.indexOf(0x09);
      throw new PathListingError('not-utf8', escapePathBytes(tab === -1 ? record : record.subarray(tab + 1)), listing);
    }
    start = end + 1;
  }
  // Unreachable: the whole was not valid, so some record is not. Refuse all the same.
  throw new PathListingError('not-utf8', '', listing);
}

/**
 * The name of one directory entry, read as bytes, as text. A walk outside git
 * asks the filesystem for names, and a name that is not valid UTF-8 stops the
 * scan the same way a git listing does.
 */
export function decodeDirEntryName(name: Uint8Array, dir: string): string {
  return decodePathBytes(name, `the directory ${escapePathText(dir)}`);
}
