/**
 * Whether a PEM body decodes to a complete, consistent private-key structure for
 * its label (issue 293).
 *
 * The second PEM path declines a body that holds a placeholder marker such as
 * `fake`; a random key body holds one by chance. This check lets a body through
 * that marker decline when its bytes are the structure the label promises, read
 * to the last byte. It is used only to waive that decline, never to add one.
 *
 * It runs on file content an attacker writes, inside a scanner with a time
 * budget, so it is a small structural reader, not a key parser: one pass over at
 * most `STRUCTURE_MAX_CHARS` characters to decode, a fixed handful of elements
 * read after that, one allocation of at most 12 KiB, and no exceptions.
 * `crypto.createPrivateKey` is not used: it parses far more than this needs
 * and throws on what it rejects.
 *
 * The rules, per label (the words between `BEGIN` and `PRIVATE KEY`):
 *  - every label: the whole body is base64 (a `=` or `==` only at the very end)
 *    and decodes; for a DER label the outer element is a SEQUENCE of definite
 *    length whose end is the last decoded byte (no trailing bytes), and every
 *    element read inside it has a definite length that fits in its parent;
 *  - none (PKCS8 `PrivateKeyInfo`, RFC 5208 and 5958): INTEGER version 0 or 1, an
 *    AlgorithmIdentifier SEQUENCE that holds an OBJECT IDENTIFIER and at most one
 *    parameter element, an OCTET STRING that holds exactly one element (the
 *    inner key), then only `[0]` attributes and a `[1]` public key, in order;
 *  - `RSA` (PKCS1 `RSAPrivateKey`, RFC 8017): version 0 and exactly nine INTEGERs,
 *    or version 1 and nine INTEGERs then one SEQUENCE;
 *  - `EC` (SEC1 `ECPrivateKey`, RFC 5915): INTEGER 1, a non-empty OCTET STRING,
 *    then only `[0]` parameters and a `[1]` public key, in order;
 *  - `DSA` (the OpenSSL form): exactly six INTEGERs, the first 0;
 *  - `ENCRYPTED` (PKCS8 `EncryptedPrivateKeyInfo`): exactly an AlgorithmIdentifier
 *    SEQUENCE (as above) and a non-empty OCTET STRING;
 *  - `OPENSSH` (`openssh-key-v1`, not DER): the magic, then cipher name, KDF name
 *    and KDF options as length-prefixed strings, a key count of 1 to 16, that
 *    many public-key strings, and the private-section string, which ends the
 *    blob (or is followed by exactly the 16-byte tag of an `@openssh.com` AEAD
 *    cipher). The private section is a non-empty multiple of 8 bytes; when the
 *    cipher is `none` the KDF must be `none` too and the two check numbers that
 *    open the section must be equal.
 * Any other label (`PGP ... BLOCK`, `ANY`, a label this code does not know), and
 * an offset the label cannot be read before, waive nothing.
 */

export type PemKind = 'pkcs8' | 'pkcs1' | 'sec1' | 'dsa' | 'pkcs8-encrypted' | 'openssh';

const KIND_BY_LABEL: Readonly<Record<string, PemKind>> = {
  '': 'pkcs8',
  RSA: 'pkcs1',
  EC: 'sec1',
  DSA: 'dsa',
  ENCRYPTED: 'pkcs8-encrypted',
  OPENSSH: 'openssh',
};

/** The header that ends at `headerEndOffset`, read from the 48 characters before it. */
const HEADER_AT_END = /-----BEGIN ((?:[A-Z0-9]+ ){0,2})PRIVATE KEY(-----| BLOCK-----)$/;

/** The kind of structure the PEM header ending at `headerEndOffset` promises, or null. */
export function pemKindBefore(content: string, headerEndOffset: number): PemKind | null {
  if (headerEndOffset <= 0 || headerEndOffset > content.length) return null;
  const m = HEADER_AT_END.exec(content.slice(Math.max(0, headerEndOffset - 48), headerEndOffset));
  if (m === null || m[2] !== '-----') return null;
  return KIND_BY_LABEL[m[1].trim()] ?? null;
}

/** The second path never joins more than its 8192-character region; anything longer is not read. */
const STRUCTURE_MAX_CHARS = 16384;

const B64_VALUE = ((): Uint8Array => {
  const t = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 64; i++) t[chars.charCodeAt(i)] = i;
  return t;
})();

/**
 * The bytes of a base64 body, or null when it is not base64 throughout. Up to two
 * `=` are padding at the very end only, and the padding may be short or missing: a
 * pad line folded onto a line of its own (a lone `=`) is not part of the joined
 * body, so a body that ended in `==` arrives with one. A `=` anywhere else, or a
 * count of data characters that is 1 more than a multiple of 4 (no byte count
 * gives that), is not base64.
 */
function decodeBase64(b64: string): Uint8Array | null {
  if (b64.length > STRUCTURE_MAX_CHARS) return null;
  let end = b64.length;
  if (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  if (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  if (end % 4 === 1) return null;
  const out = new Uint8Array(Math.floor(end / 4) * 3 + (end % 4 === 0 ? 0 : (end % 4) - 1));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < end; i++) {
    const c = b64.charCodeAt(i);
    const v = c < 128 ? B64_VALUE[c] : 255;
    if (v === 255) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

/** One DER element: its tag and where its content starts and ends. */
interface Tlv {
  tag: number;
  start: number;
  end: number;
}

/** The element at `pos`, which must end by `limit`: a one-byte tag and a definite length of at most three length bytes. */
function readTlv(b: Uint8Array, pos: number, limit: number): Tlv | null {
  if (pos + 2 > limit) return null;
  const tag = b[pos];
  if ((tag & 0x1f) === 0x1f) return null;
  let len = b[pos + 1];
  let p = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    // 0 is the indefinite form, which DER forbids; four or more length bytes would be 16 MB.
    if (n === 0 || n > 3 || p + n > limit) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[p++];
  }
  if (len > limit - p) return null;
  return { tag, start: p, end: p + len };
}

/** The elements that exactly fill `parent`, at most `max` of them, or null. */
function childrenOf(b: Uint8Array, parent: Tlv, max: number): Tlv[] | null {
  const out: Tlv[] = [];
  for (let p = parent.start; p < parent.end; ) {
    if (out.length === max) return null;
    const t = readTlv(b, p, parent.end);
    if (t === null) return null;
    out.push(t);
    p = t.end;
  }
  return out;
}

const SEQUENCE = 0x30;
const INTEGER = 0x02;
const OCTET_STRING = 0x04;
const OID = 0x06;

const isInteger = (t: Tlv): boolean => t.tag === INTEGER && t.end > t.start;
const isSmallInt = (b: Uint8Array, t: Tlv, ...values: number[]): boolean => t.tag === INTEGER && t.end - t.start === 1 && values.includes(b[t.start]);

/** An AlgorithmIdentifier: a SEQUENCE of an OBJECT IDENTIFIER and at most one parameter element. */
function isAlgorithmIdentifier(b: Uint8Array, t: Tlv): boolean {
  if (t.tag !== SEQUENCE) return false;
  const kids = childrenOf(b, t, 2);
  return kids !== null && kids.length >= 1 && kids[0].tag === OID && kids[0].end > kids[0].start;
}

/** Optional trailing elements with the given tags, each at most once and in this order. */
function onlyInOrder(rest: Tlv[], allowed: ReadonlyArray<readonly number[]>): boolean {
  let slot = 0;
  for (const t of rest) {
    while (slot < allowed.length && !allowed[slot].includes(t.tag)) slot++;
    if (slot === allowed.length) return false;
    slot++;
  }
  return true;
}

function isDerKey(kind: Exclude<PemKind, 'openssh'>, b: Uint8Array): boolean {
  const outer = readTlv(b, 0, b.length);
  if (outer === null || outer.tag !== SEQUENCE || outer.end !== b.length) return false;
  const kids = childrenOf(b, outer, 10);
  if (kids === null) return false;
  switch (kind) {
    case 'pkcs8': {
      if (kids.length < 3 || kids.length > 5) return false;
      if (!isSmallInt(b, kids[0], 0, 1) || !isAlgorithmIdentifier(b, kids[1]) || kids[2].tag !== OCTET_STRING) return false;
      const inner = readTlv(b, kids[2].start, kids[2].end);
      if (inner === null || inner.end !== kids[2].end) return false;
      // [0] attributes, then [1] the public key (IMPLICIT BIT STRING, or constructed).
      return onlyInOrder(kids.slice(3), [[0xa0], [0x81, 0xa1]]);
    }
    case 'pkcs1': {
      if (kids.length < 9 || !kids.slice(0, 9).every(isInteger)) return false;
      if (isSmallInt(b, kids[0], 0)) return kids.length === 9;
      return isSmallInt(b, kids[0], 1) && kids.length === 10 && kids[9].tag === SEQUENCE;
    }
    case 'sec1': {
      if (kids.length < 2 || kids.length > 4) return false;
      if (!isSmallInt(b, kids[0], 1) || kids[1].tag !== OCTET_STRING || kids[1].end === kids[1].start) return false;
      return onlyInOrder(kids.slice(2), [[0xa0], [0xa1]]);
    }
    case 'dsa':
      return kids.length === 6 && kids.every(isInteger) && isSmallInt(b, kids[0], 0);
    case 'pkcs8-encrypted':
      return kids.length === 2 && isAlgorithmIdentifier(b, kids[0]) && kids[1].tag === OCTET_STRING && kids[1].end > kids[1].start;
  }
}

const OPENSSH_MAGIC_BYTES = 'openssh-key-v1\0';

/** Whether bytes `start` to `end` of `b` are the ASCII string `s`. */
function bytesAre(b: Uint8Array, start: number, end: number, s: string): boolean {
  if (end - start !== s.length) return false;
  for (let i = 0; i < s.length; i++) if (b[start + i] !== s.charCodeAt(i)) return false;
  return true;
}

function isOpenSshKey(b: Uint8Array): boolean {
  if (!bytesAre(b, 0, OPENSSH_MAGIC_BYTES.length, OPENSSH_MAGIC_BYTES)) return false;
  let p = OPENSSH_MAGIC_BYTES.length;
  const u32 = (): number => {
    if (p + 4 > b.length) return -1;
    const v = ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
    p += 4;
    return v;
  };
  const str = (): Tlv | null => {
    const len = u32();
    if (len < 0 || len > b.length - p) return null;
    const t = { tag: 0, start: p, end: p + len };
    p += len;
    return t;
  };
  const cipher = str();
  const kdf = str();
  if (cipher === null || kdf === null || str() === null) return false;
  const count = u32();
  if (count < 1 || count > 16) return false;
  for (let i = 0; i < count; i++) if (str() === null) return false;
  const priv = str();
  if (priv === null) return false;
  const size = priv.end - priv.start;
  if (size === 0 || size % 8 !== 0) return false;
  const trailing = b.length - priv.end;
  if (bytesAre(b, cipher.start, cipher.end, 'none')) {
    if (trailing !== 0 || !bytesAre(b, kdf.start, kdf.end, 'none')) return false;
    for (let i = 0; i < 4; i++) if (b[priv.start + i] !== b[priv.start + 4 + i]) return false;
    return true;
  }
  if (trailing === 0) return true;
  // An AEAD cipher (aes128-gcm@openssh.com, aes256-gcm@openssh.com,
  // chacha20-poly1305@openssh.com) writes its 16-byte tag after the private section.
  if (trailing !== 16) return false;
  const name = String.fromCharCode(...b.subarray(cipher.start, Math.min(cipher.end, cipher.start + 64)));
  return /^(?:aes(?:128|256)-gcm|chacha20-poly1305)@openssh\.com$/.test(name);
}

/** True when `b64` decodes to the complete private-key structure that `kind` names (see the rules above). Never throws. */
export function isCompleteKeyStructure(kind: PemKind, b64: string): boolean {
  const b = decodeBase64(b64);
  if (b === null || b.length < 8) return false;
  return kind === 'openssh' ? isOpenSshKey(b) : isDerKey(kind, b);
}
