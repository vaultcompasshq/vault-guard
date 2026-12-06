import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { MatchSource, SecretMatch } from './types';
import type { FileScanResult } from './scan-output';
import { listConfigSearchDirs } from './config';
import {
  ControlFileReadError,
  readRegularFileNoFollow,
  refusalWhat,
  type NoFollowRead,
} from './utils/read-no-follow';
import {
  fingerprintForMatch,
  contentFingerprintForMatch,
  legacyContentFingerprintForMatch,
  rootPositionalFingerprint,
} from './match-fingerprint';
import { ContentKeyRun } from './value-digest';

/** Default baseline filename (same discovery walk as `.vault-guard.json`). */
export const BASELINE_FILENAME = '.vault-guard.baseline.json';

/**
 * What a run says when a baseline entry matched only in the `vg-fp-v2`
 * format (see {@link applyBaseline}). Shared by the text line and the
 * `baseline.outdated` diagnostic.
 */
export const BASELINE_OUTDATED_DETAIL =
  'Entries in that format are accepted until the next minor release only. Regenerate the file with ' +
  '"vault-guard baseline --write" from the repository root and commit it through review.';

export interface BaselineFileV1 {
  version: 1;
  fingerprints: string[];
  entries?: BaselineEntry[];
}

export type BaselineSeverity = SecretMatch['severity'];

const SEVERITY_RANK: Record<BaselineSeverity, number> = { low: 1, medium: 2, high: 3, critical: 4 };

function isBaselineSeverity(v: unknown): v is BaselineSeverity {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SEVERITY_RANK, v);
}

/**
 * One accepted finding in the `entries` list.
 *
 * For a value-bearing rule `fingerprint` is the content fingerprint
 * (`vg-fp-v3`; an entry an older release wrote holds the `vg-fp-v2` form,
 * which the reader still accepts for one minor release, see
 * {@link applyBaseline}). For a header-only rule it is the positional fingerprint taken
 * relative to the content root, and `file_digest` (SHA-256 over the file's raw
 * bytes) must match too. Which of the two applies is decided by the CURRENT
 * rule table at read time, never by the entry's shape.
 */
export interface BaselineEntry {
  fingerprint: string;
  /** Null when the stored severity is missing or unknown: the entry then suppresses nothing. */
  severity: BaselineSeverity | null;
  /** How many matches with this key the entry may suppress. */
  count: number;
  rule?: string;
  file?: string;
  line?: number;
  file_digest?: string;
}

export interface LoadBaselineOutcome {
  /** Absolute path of the baseline file that was read, if any. */
  sourcePath?: string;
  /** The positional list. Used for matching only when `entries` is null. */
  fingerprints: Set<string>;
  /**
   * The `entries` list. Null when the file has none, which means positional
   * matching as before 1.10. An empty array (including a malformed list) means
   * entries mode with nothing to suppress: it never falls back to positional.
   */
  entries?: BaselineEntry[] | null;
  /** Present when a baseline file existed but JSON was invalid or wrong shape. */
  parseError?: string;
}

/**
 * The value of a baseline's top-level `content_fingerprint_format` field when
 * every content entry in it is `vg-fp-v3`. Written by `baseline --write` from
 * the release that introduced v3; a file without it may hold `vg-fp-v2` keys.
 */
export const BASELINE_CONTENT_FORMAT = 'vg-fp-v3';

/** The parsed form of one baseline document. */
export interface ParsedBaseline {
  fingerprints: Set<string>;
  entries: BaselineEntry[] | null;
  parseError?: string;
  /** The top-level `content_fingerprint_format` string, when present. */
  contentFormat?: string;
}

/**
 * Parse an `entries` value. Returns the entries, or an error for the whole
 * list (not an array, an entry that is not an object, a missing or non-string
 * fingerprint, a count that is not a positive integer). An individual entry
 * whose severity is missing or unknown is kept with severity null, so it
 * suppresses nothing, and is named in `warnings`.
 */
function parseEntries(value: unknown): { entries: BaselineEntry[]; error?: string; warnings: string[] } {
  if (!Array.isArray(value)) {
    return { entries: [], error: 'entries must be an array', warnings: [] };
  }
  const entries: BaselineEntry[] = [];
  const warnings: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const e = value[i] as unknown;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      return { entries: [], error: `entries[${i}] is not an object`, warnings: [] };
    }
    const o = e as Record<string, unknown>;
    if (typeof o.fingerprint !== 'string' || o.fingerprint.length === 0) {
      return { entries: [], error: `entries[${i}] has no string fingerprint`, warnings: [] };
    }
    if (typeof o.count !== 'number' || !Number.isInteger(o.count) || o.count < 1) {
      return { entries: [], error: `entries[${i}] count must be a positive integer`, warnings: [] };
    }
    const severity = isBaselineSeverity(o.severity) ? o.severity : null;
    if (severity === null) {
      const where = typeof o.file === 'string' ? ` (${o.file}${typeof o.line === 'number' ? `:${o.line}` : ''})` : '';
      warnings.push(
        `entries[${i}]${where} has severity ${JSON.stringify(o.severity ?? null)}, not one of ` +
          'critical, high, medium, low, so it suppresses nothing',
      );
    }
    entries.push({
      fingerprint: o.fingerprint,
      severity,
      count: o.count,
      ...(typeof o.rule === 'string' ? { rule: o.rule } : {}),
      ...(typeof o.file === 'string' ? { file: o.file } : {}),
      ...(typeof o.line === 'number' ? { line: o.line } : {}),
      ...(typeof o.file_digest === 'string' ? { file_digest: o.file_digest } : {}),
    });
  }
  return { entries, warnings };
}

/**
 * Parse one baseline document. Shared by the working-tree load below and by
 * the base-ref load in pull-request mode, so the two sides of a base-versus-
 * head comparison are read by the same code and cannot drift apart.
 *
 * Never throws: a malformed baseline yields an empty fingerprint set and a
 * `parseError`, which is the fail-closed direction (nothing is suppressed) and
 * is reported rather than swallowed. A malformed `entries` list likewise
 * suppresses nothing: it does NOT fall back to `fingerprints`, because a
 * fallback would let one broken key quietly restore the weaker positional
 * matching.
 */
export function parseBaselineText(raw: string): ParsedBaseline {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return { fingerprints: new Set(), entries: null, parseError: 'not an object' };
    }
    const v = (parsed as { version?: unknown }).version;
    const fps = (parsed as { fingerprints?: unknown }).fingerprints;
    if (v !== 1) {
      // The found value is not echoed: it is file content.
      return { fingerprints: new Set(), entries: null, parseError: 'unsupported version (expected 1)' };
    }
    if (!Array.isArray(fps)) {
      return { fingerprints: new Set(), entries: null, parseError: 'fingerprints must be an array' };
    }
    const out = new Set<string>();
    for (const x of fps) {
      if (typeof x === 'string' && x.length > 0) out.add(x);
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, 'entries')) {
      return { fingerprints: out, entries: null };
    }
    const { entries, error, warnings } = parseEntries((parsed as { entries?: unknown }).entries);
    if (error !== undefined) {
      return { fingerprints: out, entries: [], parseError: `${error}; nothing is suppressed` };
    }
    const format = (parsed as { content_fingerprint_format?: unknown }).content_fingerprint_format;
    return {
      fingerprints: out,
      entries,
      ...(typeof format === 'string' ? { contentFormat: format } : {}),
      ...(warnings.length > 0 ? { parseError: warnings.join('; ') } : {}),
    };
  } catch {
    // Never the engine's message: on Node 22 it quotes the start of the input,
    // and a baseline path can be made to hold anything (design 2026-10-12, 4.2).
    return { fingerprints: new Set(), entries: null, parseError: 'could not be parsed as JSON' };
  }
}

/**
 * The baseline path is a link, or not a regular file. A scan or a write that
 * meets one is could-not-run (exit 2): vault-guard never follows a link on a
 * control file.
 */
export class BaselineRefusedError extends Error {
  constructor(
    readonly filePath: string,
    readonly what: 'symlink' | 'not-a-file',
  ) {
    super(
      `Cannot read the baseline: ${BASELINE_FILENAME} at ${filePath} ${refusalWhat(what)}. ` +
        'vault-guard never follows a link on a control file, because a committed link can point ' +
        'anywhere on this machine. Replace it with the file itself (git rm the link, then run ' +
        'vault-guard baseline --write). Nothing was scanned.',
    );
    this.name = 'BaselineRefusedError';
  }
}

/**
 * Walk the same directories as {@link loadConfig} and load the nearest
 * `.vault-guard.baseline.json`, never through a link: a link (a dangling one
 * included) throws {@link BaselineRefusedError}. No existence check runs
 * first, so a refused link stops the walk.
 */
export function loadBaseline(startDir: string = process.cwd()): LoadBaselineOutcome {
  const dirs = listConfigSearchDirs(startDir);
  for (const dir of dirs) {
    const filePath = path.join(dir, BASELINE_FILENAME);
    let r: NoFollowRead;
    try {
      r = readRegularFileNoFollow(filePath);
    } catch (e) {
      const code = e instanceof ControlFileReadError ? e.code : 'EUNKNOWN';
      return { sourcePath: filePath, fingerprints: new Set(), parseError: `read failed (${code})` };
    }
    if (r.kind === 'absent') continue;
    if (r.kind === 'refused') throw new BaselineRefusedError(filePath, r.what);
    return { sourcePath: filePath, ...parseBaselineText(r.text) };
  }

  return { fingerprints: new Set() };
}

export function filterResultsByBaseline(
  cwd: string | null,
  results: FileScanResult[],
  baseline: Set<string>,
): { results: FileScanResult[]; suppressed: number } {
  if (baseline.size === 0) return { results, suppressed: 0 };

  let suppressed = 0;
  const out: FileScanResult[] = [];

  for (const r of results) {
    const kept: SecretMatch[] = [];
    for (const m of r.matches) {
      const fp = fingerprintForMatch(cwd, r.file, m);
      if (baseline.has(fp)) suppressed++;
      else kept.push(m);
    }
    if (kept.length > 0) out.push({ file: r.file, matches: kept });
  }

  return { results: out, suppressed };
}

/** What the baseline reader needs to know about the run it is filtering. */
export interface BaselineMatchContext {
  /** The run's anchor, which positional fingerprints are relative to. */
  anchor: string | null;
  /** The repository root inside git, the anchor outside it: what entry keys are relative to. */
  contentRoot: string;
  /**
   * The CURRENT rule table's answer for a rule id. The matching kind of an
   * entry is decided by this, never by whether the entry has a file_digest.
   */
  isValueBearing: (ruleId: string) => boolean;
  /**
   * The bytes that were SCANNED for one copy of a file, for a header-only
   * entry's `file_digest`: the blob for a blob match, the disk copy for a
   * `worktree` match. Defaults to the file on disk. The scan keeps these
   * bytes, so the digest is never over different bytes from the ones the
   * finding came from, and nothing is re-read after the scan.
   */
  readBytes?: (file: string, source?: MatchSource, stage?: 2 | 3) => Buffer;
  /**
   * The run's content keys (memo and derivation cap). Defaults to a fresh
   * one for this call. A value-bearing match the cap refused a key cannot be
   * matched by a `vg-fp-v3` entry in this run and stays reported.
   */
  contentKeys?: ContentKeyRun;
}

/**
 * SHA-256 hex over a file's raw bytes (no line-ending or encoding
 * normalisation), or null when they cannot be read.
 */
export function fileDigest(
  file: string,
  readBytes: (file: string) => Buffer = f => fs.readFileSync(f),
): string | null {
  try {
    return createHash('sha256').update(readBytes(file)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Apply a parsed baseline to the results.
 *
 * Without an `entries` list the positional list is applied exactly as before
 * 1.10. With one, ONLY entries are used:
 *
 *  - a value-bearing match is looked up by its content fingerprint;
 *  - a match from a rule that is not value-bearing (by the current table) is
 *    looked up by its root-relative positional fingerprint, and the entry must
 *    also carry a `file_digest` equal to the digest of the file's raw bytes
 *    now. An entry without one suppresses nothing;
 *  - an entry suppresses at most `count` matches;
 *  - an entry suppresses a match only if the match's current severity is no
 *    higher than the severity the entry recorded, and never when that severity
 *    was missing or unknown.
 *
 * Compatibility, for one minor release only: a value-bearing match that no
 * `vg-fp-v3` entry suppresses is looked up again by the `vg-fp-v2` key an
 * older release would have written for it, computed here in-process and
 * never written out, under the same count and severity rules. Each match
 * suppressed that way is counted in `legacySuppressed`, so the run can say
 * the baseline should be regenerated with `vault-guard baseline --write`.
 */
export function applyBaseline(
  results: FileScanResult[],
  baseline: { fingerprints: Set<string>; entries?: BaselineEntry[] | null },
  ctx: BaselineMatchContext,
): { results: FileScanResult[]; suppressed: number; legacySuppressed: number } {
  if (baseline.entries === null || baseline.entries === undefined) {
    return { ...filterResultsByBaseline(ctx.anchor, results, baseline.fingerprints), legacySuppressed: 0 };
  }
  if (baseline.entries.length === 0) return { results, suppressed: 0, legacySuppressed: 0 };

  const byKey = new Map<string, Array<{ entry: BaselineEntry; left: number }>>();
  for (const entry of baseline.entries) {
    const list = byKey.get(entry.fingerprint) ?? [];
    list.push({ entry, left: entry.count });
    byKey.set(entry.fingerprint, list);
  }
  // Keyed by path AND source, so a blob and its disk copy never share a digest.
  const digests = new Map<string, string | null>();
  const digestOf = (file: string, m: SecretMatch): string | null => {
    const k = `${file}\0${m.source ?? 'file'}\0${m.stage ?? ''}`;
    if (!digests.has(k)) {
      const read = ctx.readBytes;
      digests.set(k, fileDigest(file, read ? f => read(f, m.source, m.stage) : undefined));
    }
    return digests.get(k) ?? null;
  };

  const contentKeys = ctx.contentKeys ?? new ContentKeyRun();
  let suppressed = 0;
  let legacySuppressed = 0;
  const out: FileScanResult[] = [];
  for (const r of results) {
    const kept: SecretMatch[] = [];
    for (const m of r.matches) {
      const valueBearing = ctx.isValueBearing(m.type);
      const slotFor = (key: string | undefined) =>
        (key === undefined ? undefined : byKey.get(key))?.find(
          c =>
            c.left > 0 &&
            c.entry.severity !== null &&
            SEVERITY_RANK[m.severity] <= SEVERITY_RANK[c.entry.severity] &&
            (valueBearing ||
              (c.entry.file_digest !== undefined && c.entry.file_digest === digestOf(r.file, m))),
        );
      let slot = slotFor(
        valueBearing
          ? contentFingerprintForMatch(ctx.contentRoot, r.file, m, contentKeys)
          : rootPositionalFingerprint(ctx.contentRoot, r.file, m),
      );
      if (!slot && valueBearing) {
        // One-minor compatibility with a baseline written before vg-fp-v3.
        slot = slotFor(legacyContentFingerprintForMatch(ctx.contentRoot, r.file, m));
        if (slot) legacySuppressed++;
      }
      if (slot) {
        slot.left--;
        suppressed++;
      } else {
        kept.push(m);
      }
    }
    if (kept.length > 0) out.push({ file: r.file, matches: kept });
  }
  return { results: out, suppressed, legacySuppressed };
}
