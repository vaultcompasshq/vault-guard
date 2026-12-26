import fs from 'fs';
import os from 'os';
import path from 'path';

import { GitError } from '../errors';
import { parseRawDiff, parseTreeListing } from '../trust-base';
import { getAllFiles, getAllFilesAsync } from '../utils/file-utils';
import {
  PathListingError,
  decodeDirEntryName,
  decodeListing,
  decodePathBytes,
  escapePathBytes,
  escapePathText,
} from '../utils/git-paths';
import { parseStagedRaw } from '../utils/git-utils';

/**
 * Paths are bytes in git and on some filesystems, and text everywhere in this
 * package. A path that does not survive the round trip through UTF-8, a path
 * listed twice, and a record a parser does not recognise each stop the run.
 *
 * The listings here are built as bytes, so they cover trees no checkout on
 * this machine could produce: a filesystem that stores names as bytes holds a
 * name that is not UTF-8, and one that stores names as Unicode refuses it, but
 * the tree object carries it either way.
 */

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);
const ROOT = path.resolve(os.tmpdir(), 'vg-git-paths-root');

const bytes = (...parts: Array<string | number[]>): Buffer =>
  Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p, 'utf-8') : Buffer.from(p))));

/** One `ls-tree -r -z` record. */
const treeRecord = (oid: string, name: Buffer | string, mode = '100644', type = 'blob'): Buffer =>
  bytes(`${mode} ${type} ${oid}\t`, [...(typeof name === 'string' ? Buffer.from(name, 'utf-8') : name)], [0]);

const NOT_UTF8 = bytes('a', [0xc0], '.txt');
const REPLACEMENT_TWIN = Buffer.from('a\uFFFD.txt', 'utf-8');

function thrown(fn: () => unknown): PathListingError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PathListingError);
    return e as PathListingError;
  }
  throw new Error('expected a PathListingError');
}

describe('path escaping', () => {
  it('writes every byte outside printable ASCII, the backslash and the quote as \\xNN', () => {
    expect(escapePathBytes(NOT_UTF8)).toBe('a\\xc0.txt');
    expect(escapePathText('a\uFFFD.txt')).toBe('a\\xef\\xbf\\xbd.txt');
    expect(escapePathText('a"b\\c\n\x1b[31m')).toBe('a\\x22b\\x5cc\\x0a\\x1b[31m');
    expect(escapePathText('plain/name.txt')).toBe('plain/name.txt');
  });

  it('is printable ASCII only, and bounded', () => {
    const long = escapePathBytes(Buffer.alloc(4000, 0xff));
    expect(long.length).toBeLessThan(260);
    expect(/^[\x20-\x7e]*$/.test(long)).toBe(true);
  });
});

describe('decoding one path', () => {
  it('returns valid UTF-8 unchanged, U+FFFD written on purpose included', () => {
    expect(decodePathBytes(Buffer.from('src/caf\u00e9.ts', 'utf-8'), 'the HEAD tree')).toBe('src/caf\u00e9.ts');
    expect(decodePathBytes(REPLACEMENT_TWIN, 'the HEAD tree')).toBe('a\uFFFD.txt');
  });

  it('refuses bytes that are not valid UTF-8, naming them escaped', () => {
    const e = thrown(() => decodePathBytes(NOT_UTF8, 'the HEAD tree'));
    expect(e.kind).toBe('not-utf8');
    expect(e.escaped).toBe('a\\xc0.txt');
    expect(e.message).toContain('the HEAD tree');
    expect(e.message).toContain('"a\\xc0.txt"');
    expect(/^[\x20-\x7e]*$/.test(e.message)).toBe(true);
    // Every caller that turns a git failure into exit 2 does the same here.
    expect(e).toBeInstanceOf(GitError);
  });

  it('refuses an overlong encoding and a lone surrogate, which decode to replacements too', () => {
    expect(() => decodePathBytes(bytes([0xc0, 0xaf]), 'x')).toThrow(PathListingError);
    expect(() => decodePathBytes(bytes([0xed, 0xa0, 0x80]), 'x')).toThrow(PathListingError);
  });

  it('a directory entry name is held to the same rule', () => {
    expect(decodeDirEntryName(Buffer.from('ok.txt'), '/some/dir')).toBe('ok.txt');
    const e = thrown(() => decodeDirEntryName(NOT_UTF8, '/some/dir'));
    expect(e.message).toContain('the directory /some/dir');
  });
});

describe('decoding a whole listing', () => {
  it('returns a valid listing as text', () => {
    expect(decodeListing(bytes('a.txt', [0], 'b.txt', [0]), 'the index')).toBe('a.txt\0b.txt\0');
  });

  it('names the first record that is not valid UTF-8, and only its path', () => {
    const out = Buffer.concat([treeRecord(OID_A, 'ok.txt'), treeRecord(OID_B, NOT_UTF8), treeRecord(OID_A, 'z.txt')]);
    const e = thrown(() => decodeListing(out, 'the index'));
    expect(e.kind).toBe('not-utf8');
    expect(e.escaped).toBe('a\\xc0.txt');
  });
});

describe('the HEAD tree listing', () => {
  it('reads regular files and skips links, submodules and directories', () => {
    const out = Buffer.concat([
      treeRecord(OID_A, 'README.md'),
      treeRecord(OID_B, 'bin/run', '100755'),
      treeRecord(OID_A, 'link', '120000'),
      treeRecord(OID_A, 'sub', '160000', 'commit'),
    ]);
    const files = parseTreeListing(out, ROOT);
    expect([...files.keys()].map(f => path.relative(ROOT, f)).sort()).toEqual(['README.md', path.join('bin', 'run')]);
    expect(files.get(path.join(ROOT, 'README.md'))).toBe(OID_A);
  });

  it('a path that is not valid UTF-8 stops the listing, with or without its replacement-character twin', () => {
    const alone = thrown(() => parseTreeListing(Buffer.concat([treeRecord(OID_A, NOT_UTF8)]), ROOT));
    expect(alone.kind).toBe('not-utf8');
    expect(alone.escaped).toBe('a\\xc0.txt');
    // Either order: whichever record came second used to be the one kept.
    for (const order of [
      [treeRecord(OID_A, NOT_UTF8), treeRecord(OID_B, REPLACEMENT_TWIN)],
      [treeRecord(OID_B, REPLACEMENT_TWIN), treeRecord(OID_A, NOT_UTF8)],
    ]) {
      expect(thrown(() => parseTreeListing(Buffer.concat(order), ROOT)).kind).toBe('not-utf8');
    }
  });

  it('a link, submodule or directory entry under such a name stops it as well', () => {
    expect(() => parseTreeListing(treeRecord(OID_A, NOT_UTF8, '120000'), ROOT)).toThrow(PathListingError);
    expect(() => parseTreeListing(treeRecord(OID_A, NOT_UTF8, '160000', 'commit'), ROOT)).toThrow(PathListingError);
  });

  it('two entries with one path stop the listing', () => {
    const twice = Buffer.concat([treeRecord(OID_A, 'src/a.txt'), treeRecord(OID_B, 'src/a.txt')]);
    const e = thrown(() => parseTreeListing(twice, ROOT));
    expect(e.kind).toBe('duplicate');
    expect(e.escaped).toBe('src/a.txt');
    // Two spellings that resolve to one path are one path.
    const spelled = Buffer.concat([treeRecord(OID_A, 'src/a.txt'), treeRecord(OID_B, 'src//a.txt')]);
    expect(thrown(() => parseTreeListing(spelled, ROOT)).kind).toBe('duplicate');
    // And a link under a regular file's path is a second entry for it.
    const mixed = Buffer.concat([treeRecord(OID_A, 'src/a.txt', '120000'), treeRecord(OID_B, 'src/a.txt')]);
    expect(thrown(() => parseTreeListing(mixed, ROOT)).kind).toBe('duplicate');
  });

  it.each([
    ['no tab', bytes(`100644 blob ${OID_A} name.txt`, [0])],
    ['no path after the tab', bytes(`100644 blob ${OID_A}\t`, [0])],
    ['a missing field', bytes(`100644 ${OID_A}\tname.txt`, [0])],
    ['a mode that is not six octal digits', bytes(`10064x blob ${OID_A}\tname.txt`, [0])],
    ['an object id of the wrong length', bytes('100644 blob abc123\tname.txt', [0])],
    ['a line of text', bytes('warning: something happened', [0])],
  ])('a record with %s stops the listing instead of being skipped', (_what, record) => {
    const out = Buffer.concat([treeRecord(OID_A, 'first.txt'), record, treeRecord(OID_B, 'last.txt')]);
    expect(thrown(() => parseTreeListing(out, ROOT)).kind).toBe('malformed');
  });
});

describe('the raw diff of control files against the base', () => {
  const rec = (status: string, name: string): string =>
    `:100644 100644 ${OID_A} ${OID_B} ${status}\0${name}\0`;

  it('reads every record, sorted by path', () => {
    const out = parseRawDiff(rec('M', 'b/.gitattributes') + rec('A', 'a/.gitattributes'), 'the comparison');
    expect(out).toEqual([
      { path: 'a/.gitattributes', newMode: '100644', status: 'A' },
      { path: 'b/.gitattributes', newMode: '100644', status: 'M' },
    ]);
    expect(parseRawDiff('', 'the comparison')).toEqual([]);
  });

  it('a record that is not a raw-diff header stops the parse: the records after it are not dropped', () => {
    const text = `${rec('M', 'a/.gitattributes')}warning: unexpected\0${rec('A', 'z/.gitattributes')}`;
    expect(thrown(() => parseRawDiff(text, 'the comparison')).kind).toBe('malformed');
  });

  it.each([
    ['a header without its path', `:100644 100644 ${OID_A} ${OID_B} M\0`],
    ['a header with a missing field', `:100644 ${OID_A} ${OID_B} M\0x\0`],
    ['an empty path', `:100644 100644 ${OID_A} ${OID_B} M\0\0`],
    ['output cut off before the last NUL', `:100644 100644 ${OID_A} ${OID_B} M\0a/.gitattributes`],
    ['a two-letter status', `:100644 100644 ${OID_A} ${OID_B} R100\0a\0`],
  ])('%s is refused', (_what, text) => {
    expect(thrown(() => parseRawDiff(text, 'the comparison')).kind).toBe('malformed');
  });

  it('one path listed twice is refused', () => {
    expect(thrown(() => parseRawDiff(rec('M', 'x') + rec('A', 'x'), 'the comparison')).kind).toBe('duplicate');
  });
});

describe('the staged listing', () => {
  const root = ROOT;
  const add = (name: string): string => `:000000 100644 ${'0'.repeat(40)} ${OID_A} A\0${name}\0`;

  it('reads additions, and a rename as its new path', () => {
    const text = `${add('a.txt')}:100644 100644 ${OID_A} ${OID_B} R100\0old.txt\0new.txt\0`;
    expect(parseStagedRaw(text, root).map(e => path.relative(root, e.path))).toEqual(['a.txt', 'new.txt']);
    expect(parseStagedRaw('', root)).toEqual([]);
  });

  it('a record that is not a raw-diff header stops the parse instead of being skipped', () => {
    expect(thrown(() => parseStagedRaw(`${add('a.txt')}stray\0${add('b.txt')}`, root)).kind).toBe('malformed');
  });

  it('a header without its path, a short header and cut-off output are refused', () => {
    expect(thrown(() => parseStagedRaw(`:000000 100644 ${'0'.repeat(40)} ${OID_A} A\0`, root)).kind).toBe('malformed');
    expect(thrown(() => parseStagedRaw(`:000000 100644 ${OID_A} A\0a.txt\0`, root)).kind).toBe('malformed');
    expect(thrown(() => parseStagedRaw(add('a.txt').slice(0, -1), root)).kind).toBe('malformed');
  });

  it('one path staged twice is refused', () => {
    expect(thrown(() => parseStagedRaw(add('a.txt') + add('a.txt'), root)).kind).toBe('duplicate');
  });
});

describe('a directory walk outside git', () => {
  let dir: string;
  let made = false;

  beforeAll(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'vg-walk-bytes-')));
    fs.writeFileSync(path.join(dir, 'ok.txt'), 'x\n');
    try {
      // A filesystem that stores names as bytes takes this; one that stores
      // them as Unicode refuses it, and there the case below has nothing to walk.
      fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}${path.sep}`), NOT_UTF8]), 'x\n');
      made = true;
    } catch {
      made = false;
    }
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a file name that is not valid UTF-8 stops the walk, sync and async (byte-name filesystems only)', async () => {
    if (!made) {
      // Stated, not silently green: this filesystem cannot hold the name.
      console.warn('git-paths.test: this filesystem refuses a non-UTF-8 file name; walk case not exercised here');
      expect(getAllFiles(dir).map(f => path.basename(f))).toEqual(['ok.txt']);
      return;
    }
    expect(() => getAllFiles(dir)).toThrow(PathListingError);
    await expect(getAllFilesAsync(dir)).rejects.toBeInstanceOf(PathListingError);
  });
});
