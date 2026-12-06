import { createHash, createHmac, randomBytes, scrypt, scryptSync } from 'crypto';
import { inspect } from 'util';

/**
 * How the matched text of a value-bearing rule is turned into keys.
 *
 * Two forms, for two audiences:
 *
 *  - In-process: {@link processValueDigest}, an HMAC-SHA256 under a random key
 *    drawn once per process. It is what `SecretMatch.valueDigest` holds and is
 *    used only to compare and deduplicate matches inside one run. It is never
 *    written out, and since the key never leaves the process it gives a
 *    reader nothing to test a guess against.
 *  - Published: {@link contentFingerprintV3}, a scrypt digest keyed on the
 *    path, the rule and the value, with a fixed, public, versioned salt. It is
 *    what JSON, SARIF and baseline files carry. It must be the same on every
 *    machine, so no secret key can be used; scrypt instead makes each guess
 *    expensive (memory-hard), where the old `vg-fp-v2` form cost one SHA-256.
 *
 * The raw matched text travels with the match in a {@link MatchValue} under
 * the {@link MATCH_VALUE} symbol, so the slow form can be computed lazily,
 * only where a fingerprint is published, once per distinct finding.
 */

/** Tag of the published content fingerprint format. */
export const CONTENT_FINGERPRINT_TAG = 'vg-fp-v3';

/**
 * scrypt cost for the published content fingerprint: N = 2^12, r = 8, p = 1,
 * so 4 MiB of memory per derivation (128 * N * r bytes). An offline guesser
 * pays one such derivation per guess per finding (the salt carries the path
 * and the rule, so no work is shared between findings or repositories),
 * against two SHA-256 compressions for the `vg-fp-v2` form: several orders of
 * magnitude per guess, and memory-hard, which blunts GPU and ASIC rigs.
 *
 * Chosen below the classic interactive-login N = 2^14 on purpose: a scan pays
 * one derivation per distinct published finding, and a data file can carry
 * hundreds of distinct tokens. Measured on a loaded 8-core laptop, 2^12 is
 * about 25 to 50 ms per derivation on one core, and a 500-row file of
 * distinct tokens added about 5 s to a JSON scan with four derivations at a
 * time; 2^14 would make that roughly four times longer.
 *
 * Changing any of these values changes every published fingerprint: it needs
 * a new tag, never an edit in place.
 */
export const CONTENT_FINGERPRINT_SCRYPT = Object.freeze({
  N: 1 << 12,
  r: 8,
  p: 1,
  keyLength: 32,
});

/** Under the symbol, the raw matched text of a value-bearing match. */
export const MATCH_VALUE: unique symbol = Symbol('vault-guard.match-value');

/**
 * Holder for the raw matched text. The text is kept in a private field, so it
 * is absent from `JSON.stringify`, from `util.inspect` (and so from
 * `console.log` of a match) and from object spreads of the holder itself.
 */
export class MatchValue {
  readonly #raw: string;

  constructor(raw: string) {
    this.#raw = raw;
  }

  /** The raw matched text. For key derivation inside this package only. */
  reveal(): string {
    return this.#raw;
  }

  toJSON(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return 'MatchValue [redacted]';
  }
}

let processKey: Buffer | undefined;

/**
 * HMAC-SHA256 of the raw matched text under a 32-byte key drawn from
 * `crypto.randomBytes` the first time it is needed in this process. Equal
 * texts give equal digests within a process and unrelated digests across
 * processes. For in-process comparison only: it must never be written out,
 * and nothing published may be derived from it.
 */
export function processValueDigest(raw: string): string {
  processKey ??= randomBytes(32);
  return createHmac('sha256', processKey).update(raw, 'utf8').digest('hex');
}

/**
 * The two fields a value-bearing match carries for its raw matched text: the
 * in-process digest and the wrapped value. The scanner's one way of attaching
 * them, so the two cannot disagree.
 */
export function valueFields(raw: string): { valueDigest: string; [MATCH_VALUE]: MatchValue } {
  return { valueDigest: processValueDigest(raw), [MATCH_VALUE]: new MatchValue(raw) };
}

/** Bound on the memo below, so a long-lived process (the MCP server) does not grow without limit. */
const MEMO_LIMIT = 50_000;
/** Keyed on the in-process HMAC of the value, never on the value. */
const memo = new Map<string, string>();
/** Twice the 128 * N * r * p bytes scrypt needs, so Node's own limit never refuses it. */
const MAXMEM = 2 * 128 * CONTENT_FINGERPRINT_SCRYPT.N * CONTENT_FINGERPRINT_SCRYPT.r * CONTENT_FINGERPRINT_SCRYPT.p;

const memoKey = (relPath: string, rule: string, raw: string): string =>
  `${relPath}\0${rule}\0${processValueDigest(raw)}`;
const saltFor = (relPath: string, rule: string): string => `${CONTENT_FINGERPRINT_TAG}\0${relPath}\0${rule}`;
function remember(k: string, v: string): void {
  if (memo.size >= MEMO_LIMIT) memo.clear();
  memo.set(k, v);
}

/**
 * The published content fingerprint (`vg-fp-v3`):
 * `scrypt(raw match, salt = "vg-fp-v3" NUL relpath NUL rule)`, 32 bytes, hex.
 *
 * The salt is fixed and public by design: CI and a laptop must agree, and a
 * baseline is committed. It carries the path and the rule so an attacker's
 * work on one finding is useless for any other. Memoized per distinct
 * (path, rule, value) within the process, keyed on the in-process HMAC, so
 * the cost scales with distinct findings, not matches or output formats.
 */
export function contentFingerprintV3(relPath: string, rule: string, raw: string): string {
  const k = memoKey(relPath, rule, raw);
  const hit = memo.get(k);
  if (hit !== undefined) return hit;
  const { N, r, p, keyLength } = CONTENT_FINGERPRINT_SCRYPT;
  const out = scryptSync(raw, saltFor(relPath, rule), keyLength, { N, r, p, maxmem: MAXMEM }).toString('hex');
  remember(k, out);
  return out;
}

/**
 * Compute the content fingerprints of many findings ahead of the synchronous
 * readers (the baseline reader and the formatters), concurrently on libuv's
 * thread pool rather than one after another on the main thread. Same values,
 * same memo: a later {@link contentFingerprintV3} call is a lookup. Purely an
 * optimisation; a caller that skips it gets the same output, later.
 */
export async function primeContentFingerprintsV3(
  items: Iterable<{ relPath: string; rule: string; raw: string }>,
  concurrency = 4,
): Promise<void> {
  const todo = new Map<string, { relPath: string; rule: string; raw: string }>();
  for (const it of items) {
    const k = memoKey(it.relPath, it.rule, it.raw);
    if (!memo.has(k)) todo.set(k, it);
  }
  const queue = [...todo.entries()];
  const { N, r, p, keyLength } = CONTENT_FINGERPRINT_SCRYPT;
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [k, { relPath, rule, raw }] = next;
      const out = await new Promise<Buffer>((resolve, reject) =>
        scrypt(raw, saltFor(relPath, rule), keyLength, { N, r, p, maxmem: MAXMEM }, (err, key) =>
          err ? reject(err) : resolve(key),
        ),
      );
      remember(k, out.toString('hex'));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
}

/**
 * The 1.x content fingerprint, `sha256("vg-fp-v2" NUL relpath NUL rule NUL
 * sha256(raw match))`. Read-side compatibility only: the baseline reader
 * computes it in-process to keep matching an entry an older release wrote,
 * for one minor release. Nothing writes it out, and no new output may: it is
 * the form that lets a low-entropy value be guessed at hash speed.
 * Remove it, with its callers, in the minor after the one that introduced v3.
 */
export function legacyContentFingerprintV2(relPath: string, rule: string, raw: string): string {
  const valueSha = createHash('sha256').update(raw, 'utf8').digest('hex');
  return createHash('sha256').update(`vg-fp-v2\0${relPath}\0${rule}\0${valueSha}`, 'utf8').digest('hex');
}
