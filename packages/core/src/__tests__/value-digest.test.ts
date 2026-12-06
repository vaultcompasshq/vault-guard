import { createHash, scryptSync } from 'crypto';
import path from 'path';
import { inspect } from 'util';

import { applyBaseline, BASELINE_OUTDATED_DETAIL, type BaselineEntry } from '../baseline';
import { contentKeyCapDiagnostic, formatJson, formatSarif } from '../scan-output';
import {
  contentFingerprint,
  contentFingerprintForMatch,
  legacyContentFingerprintForMatch,
  primeContentFingerprints,
} from '../match-fingerprint';
import type { FileScanResult } from '../scan-output';
import { SecretScanner } from '../scanners/secret-scanner';
import type { SecretMatch } from '../types';
import {
  CONTENT_KEY_DERIVATION_CAP,
  ContentKeyRun,
  CONTENT_FINGERPRINT_SCRYPT,
  CONTENT_FINGERPRINT_TAG,
  MATCH_VALUE,
  MatchValue,
  legacyContentFingerprintV2,
  processValueDigest,
  valueFields,
} from '../value-digest';

/**
 * CodeQL js/insufficient-password-hash (alert 20): the published content
 * fingerprint is a memory-hard KDF of the value (vg-fp-v3), the in-process
 * digest is a per-process HMAC, and a v2 baseline entry still matches for
 * one minor release.
 */

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
// A low-entropy value of the kind the change protects.
const LOW_ENTROPY_VALUE = 'postgres://app:hunter2@db.internal:5432/app';

describe('published content fingerprint (vg-fp-v3)', () => {
  it('is the scrypt of the value under the fixed, versioned, public salt', () => {
    expect(CONTENT_FINGERPRINT_TAG).toBe('vg-fp-v3');
    const { N, r, p, keyLength } = CONTENT_FINGERPRINT_SCRYPT;
    const expected = scryptSync(LOW_ENTROPY_VALUE, 'vg-fp-v3\0config/db.env\0database-url', keyLength, {
      N,
      r,
      p,
      maxmem: 256 * 1024 * 1024,
    }).toString('hex');
    expect(contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE)).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is stable across calls', () => {
    const a = contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE);
    const b = contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE);
    expect(b).toBe(a);
  });

  it('differs by path, by rule and by value', () => {
    const base = contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE);
    expect(contentFingerprint('config/other.env', 'database-url', LOW_ENTROPY_VALUE)).not.toBe(base);
    expect(contentFingerprint('config/db.env', 'postgres-url', LOW_ENTROPY_VALUE)).not.toBe(base);
    expect(contentFingerprint('config/db.env', 'database-url', `${LOW_ENTROPY_VALUE}x`)).not.toBe(base);
  });

  it('is not the v2 form, and neither the v2 form nor the SHA-256 of the value', () => {
    const v3 = contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE);
    expect(v3).not.toBe(legacyContentFingerprintV2('config/db.env', 'database-url', LOW_ENTROPY_VALUE));
    expect(v3).not.toBe(sha(LOW_ENTROPY_VALUE));
  });

  it('the v2 form is the 1.x formula, unchanged', () => {
    expect(legacyContentFingerprintV2('config/db.env', 'database-url', LOW_ENTROPY_VALUE)).toBe(
      sha(`vg-fp-v2\0config/db.env\0database-url\0${sha(LOW_ENTROPY_VALUE)}`),
    );
  });

  it('a scanned match gets the v3 key from its carried value', () => {
    const token = ['ghp_', 'Zq8mW2xRb7nTd4vHs6yLc3pJf8gRu5eNa1vB'].join('');
    const [m] = new SecretScanner().scanContent(`const t = "${token}";\n`);
    const root = path.resolve('/repo');
    const file = path.join(root, 'src', 'a.ts');
    expect(contentFingerprintForMatch(root, file, m)).toBe(contentFingerprint('src/a.ts', 'github-token', token));
    expect(legacyContentFingerprintForMatch(root, file, m)).toBe(
      legacyContentFingerprintV2('src/a.ts', 'github-token', token),
    );
  });

  it('refuses a match that claims a value digest but carries no value', () => {
    const m: SecretMatch = {
      type: 'github-token',
      value: 'ghp_(40c)',
      line: 1,
      column: 0,
      offset: 0,
      matchLength: 40,
      severity: 'critical',
      valueDigest: 'a'.repeat(64),
    };
    expect(() => contentFingerprintForMatch('/repo', '/repo/a.ts', m)).toThrow(/structuredClone, postMessage \(worker threads\) and a JSON round-trip/);
  });
});

describe('in-process value digest (per-process HMAC)', () => {
  it('is stable within the process and is not the SHA-256 of the value', () => {
    expect(processValueDigest(LOW_ENTROPY_VALUE)).toBe(processValueDigest(LOW_ENTROPY_VALUE));
    expect(processValueDigest(LOW_ENTROPY_VALUE)).not.toBe(sha(LOW_ENTROPY_VALUE));
    expect(processValueDigest(LOW_ENTROPY_VALUE)).not.toBe(processValueDigest(`${LOW_ENTROPY_VALUE}x`));
    expect(processValueDigest(LOW_ENTROPY_VALUE)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the wrapped value never shows in JSON or inspect output', () => {
    const fields = valueFields(LOW_ENTROPY_VALUE);
    expect(fields[MATCH_VALUE]).toBeInstanceOf(MatchValue);
    expect(JSON.stringify(fields[MATCH_VALUE])).not.toContain('hunter2');
    expect(inspect(fields, { depth: 5, showHidden: true })).not.toContain('hunter2');
    // It survives the object spreads the pipeline copies matches with.
    expect({ ...fields }[MATCH_VALUE]?.reveal()).toBe(LOW_ENTROPY_VALUE);
  });
});

describe('a v2 baseline entry still matches, for one minor release', () => {
  const root = path.resolve('/repo');
  const file = path.join(root, 'config', 'db.env');
  const match: SecretMatch = {
    type: 'database-url',
    value: 'post(43c)',
    line: 3,
    column: 4,
    offset: 40,
    matchLength: LOW_ENTROPY_VALUE.length,
    severity: 'high',
    ...valueFields(LOW_ENTROPY_VALUE),
  };
  const results: FileScanResult[] = [{ file, matches: [match] }];
  const ctx = { anchor: root, contentRoot: root, isValueBearing: () => true };
  const entry = (fingerprint: string, over: Partial<BaselineEntry> = {}): BaselineEntry => ({
    fingerprint,
    severity: 'high',
    count: 1,
    rule: 'database-url',
    file: 'config/db.env',
    line: 3,
    ...over,
  });
  const v2 = sha(`vg-fp-v2\0config/db.env\0database-url\0${sha(LOW_ENTROPY_VALUE)}`);
  const v3 = contentFingerprint('config/db.env', 'database-url', LOW_ENTROPY_VALUE);

  it('a v2 entry suppresses the finding and is counted as legacy', () => {
    const out = applyBaseline(results, { fingerprints: new Set(), entries: [entry(v2)] }, ctx);
    expect(out.results).toEqual([]);
    expect(out.suppressed).toBe(1);
    expect(out.legacySuppressed).toBe(1);
  });

  it('a v3 entry suppresses it without a legacy count', () => {
    const out = applyBaseline(results, { fingerprints: new Set(), entries: [entry(v3)] }, ctx);
    expect(out.suppressed).toBe(1);
    expect(out.legacySuppressed).toBe(0);
  });

  it('the v2 path keeps the severity bound and the count', () => {
    const low = applyBaseline(results, { fingerprints: new Set(), entries: [entry(v2, { severity: 'low' })] }, ctx);
    expect(low.suppressed).toBe(0);
    expect(low.legacySuppressed).toBe(0);
    const twice: FileScanResult[] = [{ file, matches: [match, { ...match, line: 9, offset: 200 }] }];
    const one = applyBaseline(twice, { fingerprints: new Set(), entries: [entry(v2)] }, ctx);
    expect(one.suppressed).toBe(1);
    expect(one.results[0].matches).toHaveLength(1);
  });

  it('the notice names the command that regenerates the file', () => {
    expect(BASELINE_OUTDATED_DETAIL).toContain('vault-guard baseline --write');
  });
});

describe('a run bounds its scrypt work and owns its memo', () => {
  const root = path.resolve('/repo');
  const file = path.join(root, 'data', 'rows.csv');
  const match = (i: number): SecretMatch => ({
    type: 'jwt-token',
    value: 'eyJh(40c)',
    line: i + 1,
    column: 0,
    offset: i * 50,
    matchLength: 40,
    severity: 'high',
    ...valueFields(`row-value-${i}`),
  });
  const results = (n: number): FileScanResult[] => [{ file, matches: Array.from({ length: n }, (_, i) => match(i)) }];

  it('the default cap is 10,000 distinct derivations', () => {
    expect(CONTENT_KEY_DERIVATION_CAP).toBe(10_000);
    expect(new ContentKeyRun().cap).toBe(10_000);
  });

  it('derives each distinct key once per run, and a later read is a lookup', async () => {
    const run = new ContentKeyRun(10);
    const rs = results(6);
    // Every match twice: still six distinct keys.
    rs[0].matches.push(...rs[0].matches.map(m => ({ ...m, line: m.line + 100 })));
    await primeContentFingerprints(root, rs, run);
    expect(run.derivations).toBe(6);
    for (const m of rs[0].matches) contentFingerprintForMatch(root, file, m, run);
    expect(run.derivations).toBe(6);
    expect(run.overCap).toBe(0);
    expect(contentFingerprintForMatch(root, file, rs[0].matches[0], run)).toBe(
      contentFingerprint('data/rows.csv', 'jwt-token', 'row-value-0'),
    );
  });

  it('past the cap a finding gets no content key, is still reported, and the output says so', async () => {
    const rs = results(5);
    const run = await primeContentFingerprints(root, rs, new ContentKeyRun(3));
    expect(run.derivations).toBe(3);
    expect(run.overCap).toBe(2);
    // A synchronous reader cannot go past the cap either.
    expect(contentFingerprintForMatch(root, file, rs[0].matches[4], run)).toBeUndefined();
    expect(run.derivations).toBe(3);

    const diagnostics = [contentKeyCapDiagnostic(run)];
    const doc = JSON.parse(formatJson(rs, { cwd: root, contentRoot: root, contentKeys: run, diagnostics }));
    const ms = doc.results[0].matches as Array<{ fingerprint: string; content_fingerprint?: string }>;
    expect(ms).toHaveLength(5);
    // The first three in result order are keyed; the last two publish only the positional key.
    expect(ms.map(m => m.content_fingerprint !== undefined)).toEqual([true, true, true, false, false]);
    for (const m of ms) expect(m.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.diagnostics).toEqual([
      expect.objectContaining({ code: 'fingerprint.cap_exceeded', severity: 'warning', ctx: expect.objectContaining({ findings: 2, cap: 3 }) }),
    ]);
    const sarif = JSON.parse(formatSarif(rs, { cwd: root, contentRoot: root, contentKeys: run, diagnostics }));
    const pf = (sarif.runs[0].results as Array<{ partialFingerprints: Record<string, string> }>).map(r => r.partialFingerprints);
    expect(pf.map(p => 'vault-guard/v3' in p)).toEqual([true, true, true, false, false]);
    for (const p of pf) expect(p['vault-guard/v1']).toMatch(/^[0-9a-f]{64}$/);
    // Nothing fast-hashed stands in for the refused keys.
    const v2s = rs[0].matches.map((_, i) => legacyContentFingerprintV2('data/rows.csv', 'jwt-token', `row-value-${i}`));
    for (const text of [JSON.stringify(doc), JSON.stringify(sarif)]) for (const k of v2s) expect(text).not.toContain(k);
  });

  it('past the cap a v3 baseline entry cannot suppress the finding, so it still blocks', async () => {
    const rs = results(2);
    const run = await primeContentFingerprints(root, rs, new ContentKeyRun(1));
    const entries: BaselineEntry[] = [0, 1].map(i => ({
      fingerprint: contentFingerprint('data/rows.csv', 'jwt-token', `row-value-${i}`),
      severity: 'high',
      count: 1,
    }));
    const out = applyBaseline(rs, { fingerprints: new Set(), entries }, {
      anchor: root,
      contentRoot: root,
      isValueBearing: () => true,
      contentKeys: run,
    });
    expect(out.suppressed).toBe(1);
    expect(out.results[0].matches.map(m => m.line)).toEqual([2]);
  });
});
