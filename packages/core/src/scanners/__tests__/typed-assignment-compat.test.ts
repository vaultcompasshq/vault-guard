import { SecretScanner, getBuiltinPatternDocEntries } from '../secret-scanner';
import type { SecretMatch } from '../../types';
import { MATCH_LINE } from '../../value-digest';

/**
 * Reading a type annotation must only ever ADD findings.
 *
 * A baseline entry is keyed on the rule, the line, the offset, the match length
 * and the match text, so a finding that starts earlier or runs longer after an
 * upgrade comes back as a new one. These tests compare the scanner with one
 * that has the bare patterns alone and require every finding of the second to be
 * in the first, unchanged and in the same order. The tallies of ignored findings
 * and declined placeholders may grow with it and may not shrink.
 *
 * Every value is made up and assembled at runtime.
 */

/**
 * The bare patterns, frozen. This copy is deliberate: it is the record that
 * existing baselines were written against, and the first test fails if a rule
 * in the table stops being equal to it.
 */
const FROZEN: Record<string, RegExp> = {
  mistral: /(?:mistral_api_key|MISTRAL_API_KEY)\s*[=:]\s*["']?([a-zA-Z0-9]{32})/g,
  'together-ai': /(?:together_api_key|TOGETHER_API_KEY)\s*[=:]\s*["']?([a-f0-9]{64})/g,
  deepseek: /(?:deepseek_api_key|DEEPSEEK_API_KEY)\s*[=:]\s*["']?(sk-[a-f0-9]{32})/g,
  'aws-secret-context': /(?:aws_secret_access_key|AWS_SECRET_ACCESS_KEY)\s*[=:]\s*["']?([a-zA-Z0-9/+]{40})/gi,
  'cloudflare-token': /(?:cloudflare_api_token|CLOUDFLARE_API_TOKEN)\s*[=:]\s*["']?([a-zA-Z0-9_-]{40})/g,
  'api-key-generic': /api[_-]?key["']?\s*[:=]\s*["']?([a-zA-Z0-9_-]{20,})/gi,
  'secret-generic': /secret["']?\s*[:=]\s*["']?([a-zA-Z0-9_-]{20,})/gi,
  'password-in-code': /(?<![a-zA-Z0-9_-])password["']?\s*[:=]\s*["']([a-zA-Z0-9_\-!@#$%^&*]{12,})/gi,
};

/** A scanner whose eight name-anchored rules have the bare pattern and nothing else. */
function bareScanner(): SecretScanner {
  const scanner = new SecretScanner();
  const patterns = (scanner as unknown as { patterns: Map<string, Record<string, unknown>> }).patterns;
  for (const [id, regex] of Object.entries(FROZEN)) {
    const entry = patterns.get(id);
    if (!entry) throw new Error(`no rule ${id}`);
    patterns.set(id, { ...entry, regex, typedRegex: undefined });
  }
  return scanner;
}

const bare = bareScanner();
const current = new SecretScanner();

/**
 * Everything a finding is identified or displayed by. The digest covers the
 * match text, and the line hash is what a baseline entry is bound to.
 */
const identity = (m: SecretMatch): string =>
  JSON.stringify([
    m.type,
    m.line,
    m.column,
    m.offset,
    m.matchLength,
    m.severity,
    m.value,
    m.valueDigest,
    m.demotion,
    m.groupSlot,
    m[MATCH_LINE]?.reveal(),
    m[MATCH_LINE]?.wholeToken,
  ]);

/** One scan with fresh tallies of what an ignore directive hid and what was declined as a placeholder. */
function scanWithTallies(scanner: SecretScanner, content: string, filePath?: string) {
  const ignored = { count: 0, lines: [] as number[], criticalVendorAnchored: 0 };
  const placeholders = { count: 0, lines: [] as number[] };
  const found = scanner.scanContent(content, { filePath, ignoreHits: ignored, placeholderSkips: placeholders });
  return { found, ignored, placeholders };
}

/**
 * The findings of the bare scanner that the current one lost, moved, changed or
 * reordered, any finding it reports a second time under another span, and any
 * tally that no longer holds everything the bare scanner counted.
 */
function lostFindings(content: string, filePath?: string): string[] {
  const typedScan = scanWithTallies(current, content, filePath);
  const bareScan = scanWithTallies(bare, content, filePath);
  const after = typedScan.found;
  const before = bareScan.found;
  const now = after.map(identity);
  const lost: string[] = [];
  for (const tally of ['ignored', 'placeholders'] as const) {
    const was = bareScan[tally];
    const is = typedScan[tally];
    if (is.count < was.count || was.lines.some((line, i) => is.lines[i] !== line)) {
      lost.push(`${tally} ${was.count} at ${was.lines} became ${is.count} at ${is.lines}`);
    }
  }
  if (typedScan.ignored.criticalVendorAnchored < bareScan.ignored.criticalVendorAnchored) {
    lost.push('fewer ignored criticals');
  }
  const kept = new Set<number>();
  let from = 0;
  for (const m of before) {
    const at = now.indexOf(identity(m), from);
    if (at < 0) {
      lost.push(`lost ${m.type} ${m.offset}+${m.matchLength}`);
      continue;
    }
    kept.add(at);
    from = at + 1;
  }
  after.forEach((m, i) => {
    if (kept.has(i)) return;
    const over = before.find(b => m.offset < b.offset + b.matchLength && b.offset < m.offset + m.matchLength);
    if (over) lost.push(`added ${m.type} ${m.offset}+${m.matchLength} over ${over.type} ${over.offset}+${over.matchLength}`);
  });
  return lost;
}

const V = ['Zq7mXr2v', 'Kb9nTd4w', 'Hs6yLc3p', 'Jf8gRu5e', 'Na1vWt0x'].join('');
const P = ['Zq7mXr2v', 'Kb9nTd4w'].join('');
const hex = (n: number): string =>
  Array.from({ length: n }, (_, i) => 'a3f09c1e7b5d2468'[(i * 7 + 3) % 16]).join('');
const JWT = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  'eyJzdWIiOiJ2Zy1yZWRvcyIsImlhdCI6MTcwMDAwMDAwMH0',
  'Kq7mZr2xVb9nTd4wHs6yLc3pJf8gRu5eNa1v',
].join('.');

/** Key names for all eight rules, with a value each one's own rule accepts. */
const NAMES: Array<[string, string]> = [
  ['apiKey', V],
  ['API_KEY', V],
  ['api-key', V],
  ['secret', V],
  ['clientSecret', V],
  ['password', P],
  ['PASSWORD', V],
  ['MISTRAL_API_KEY', V.slice(0, 32)],
  ['mistral_api_key', V.slice(0, 32)],
  ['TOGETHER_API_KEY', hex(64)],
  ['DEEPSEEK_API_KEY', ['sk', hex(32)].join('-')],
  ['AWS_SECRET_ACCESS_KEY', V],
  ['aws_secret_access_key', V],
  ['CLOUDFLARE_API_TOKEN', V],
];

const SINGLE: Array<(n: string, v: string) => string> = [
  (n, v) => `${n} = "${v}"`,
  (n, v) => `${n}: ${v}`,
  (n, v) => `"${n}": "${v}"`,
  (n, v) => `${n}=\n  '${v}'`,
  (n, v) => `const ${n}: &str = "${v}";`,
  (n, v) => `static ${n}: &'static str = "${v}";`,
  (n, v) => `${n}?: string | undefined = '${v}';`,
  (n, v) => `${n}: Final[str] = "${v}"`,
  (n, v) => `var ${n} string = "${v}"`,
  (n, v) => `${n} := "${v}"`,
  (n, v) => `${n}: ${v} = ${v}`,
  (n, v) => `${n}: string\n = "${v}"`,
  (n, v) => `const ${n}: &str =\n    "${v}";`,
  (n, v) => `${n}: SomeVeryLongCredentialType = "${v}"`,
];

const DOUBLE: Array<(a: string, b: string, v: string) => string> = [
  (a, b, v) => `const ${a}: ${b} = "${v}";`,
  (a, b, v) => `if not ${a}: ${b} = "${v}"`,
  (a, b, v) => `${a}: x ${b}=${v}`,
  (a, b, v) => `${a}: Box<${b}> = "${v}"`,
  (a, b, v) => `${a} := ${b} = "${v}"`,
  (a, b, v) => `${a}:\n  ${b}: str = "${v}"`,
  (a, b, v) => `const ${a}: string = "${v}", ${b}: string = "${v}"`,
  (a, b, v) => `${a} = "${v}", ${b}: str = "${v}"`,
  (a, b, v) => `var ${a} string = "${v}"; ${b} = "${v}"`,
  (a, b, v) => `${a}: ${b} =\n  "${v}"`,
  (a, b, v) => `${a}: some_long_type_name_${b} = "${v}"`,
];

function generate(): string[] {
  const lines = new Set<string>();
  // Values another rule recognises too, so rules compete for one span.
  const shared = [JWT, ['AKIA', 'Q7ZX2WVU9RT4SPN6'].join(''), ['ghp', V.slice(0, 36)].join('_')];
  for (const [name, own] of NAMES) {
    for (const value of [own, ...shared]) for (const make of SINGLE) lines.add(make(name, value));
  }
  for (const [a, va] of NAMES) {
    for (const [b, vb] of NAMES) {
      for (const make of DOUBLE) {
        lines.add(make(a, b, vb));
        lines.add(make(a, b, va));
      }
    }
  }
  return [...lines];
}

describe('typed assignments only add findings', () => {
  it('keeps the bare pattern of each rule byte for byte', () => {
    const entries = getBuiltinPatternDocEntries();
    for (const [id, regex] of Object.entries(FROZEN)) {
      const entry = entries.find(e => e.id === id);
      expect([id, entry?.regexSource, entry?.regexFlags]).toEqual([id, regex.source, regex.flags]);
    }
  });

  // The key word stands before the colon and again before the equals sign, so
  // both readings match and they start in different places.
  const twice: Array<[string, string, string, number, number]> = [
    ['a type named like the constant', `const secret: Secret = "${V}";`, 'secret-generic', 14, 50],
    ['a camel-case type named like it', `const apiKey: ApiKey = "${V}";`, 'api-key-generic', 14, 50],
    ['a one-line conditional', `if not password: password = "${P}"`, 'password-in-code', 17, 28],
    ['a label before the assignment', `secret: client_secret = "${V}"`, 'secret-generic', 15, 50],
    ['a label before an unquoted assignment', `api_key: MY_API_KEY=${V}`, 'api-key-generic', 12, 48],
    ['a doubled Mistral name', `MISTRAL_API_KEY: MISTRAL_API_KEY = "${V.slice(0, 32)}"`, 'mistral', 17, 51],
    ['a doubled Together name', `TOGETHER_API_KEY: TOGETHER_API_KEY = "${hex(64)}"`, 'together-ai', 18, 84],
    ['a doubled DeepSeek name', `DEEPSEEK_API_KEY: DEEPSEEK_API_KEY = "${['sk', hex(32)].join('-')}"`, 'deepseek', 18, 55],
    ['a doubled AWS name', `AWS_SECRET_ACCESS_KEY: AWS_SECRET_ACCESS_KEY = "${V}"`, 'aws-secret-context', 23, 65],
    ['a doubled Cloudflare name', `CLOUDFLARE_API_TOKEN: CLOUDFLARE_API_TOKEN = "${V}"`, 'cloudflare-token', 22, 64],
  ];
  for (const [label, src, type, offset, matchLength] of twice) {
    it(`does not move the finding on ${label}`, () => {
      const found = current.scanContent(src);
      expect(found.map(m => [m.type, m.offset, m.matchLength])).toEqual([[type, offset, matchLength]]);
      expect(lostFindings(src)).toEqual([]);
    });
  }

  it('keeps every bare finding, unchanged and in order, over a generated set of lines', () => {
    const lines = generate();
    expect(lines.length).toBeLessThan(5000);

    const broken: string[] = [];
    let before = 0;
    let after = 0;
    for (const line of lines) {
      before += bare.scanContent(line).length;
      after += current.scanContent(line).length;
      const lost = lostFindings(line);
      if (lost.length > 0) broken.push(`${line} :: ${lost.join(', ')}`);
    }
    expect({ broken: broken.length, first: broken.slice(0, 5) }).toEqual({ broken: 0, first: [] });

    // Not vacuous: there were findings to keep, and the typed forms added some.
    expect(before).toBeGreaterThan(1000);
    expect(after).toBeGreaterThan(before + 500);
  }, 60_000);

  it('keeps every bare finding when all the lines are one file', () => {
    const lost = lostFindings(generate().join('\n'));
    expect({ lost: lost.length, first: lost.slice(0, 5) }).toEqual({ lost: 0, first: [] });
  }, 60_000);

  it('keeps every bare finding and tally under each kind of file path', () => {
    // Some filters and demotions depend on the path or on the text around a
    // match, so a sample of the lines runs in several settings and paths.
    const paths = ['src/app.py', 'docs/guide.md', 'tests/app.test.ts', 'src/lib.rs', 'Makefile', 'data/rows.csv'];
    // 40 characters that every rule but the two hexadecimal ones accepts.
    const placeholder = 'placeholderLookingValueWithFortyCharsXyz';
    // A prime stride, so the sample does not keep landing on the same few forms.
    const sample = generate().filter((_, i) => i % 97 === 0);
    const contents = [
      ...sample,
      ...sample.map(line => `// vault-guard: ignore-next-line\n${line}`),
      ...sample.map(line => `"""\n${line}\n"""`),
      ...sample.map(line => `#[cfg(test)]\nmod tests {\n${line}\n}`),
      ...NAMES.flatMap(([a], i) => [
        SINGLE[i % SINGLE.length](a, placeholder),
        DOUBLE[i % DOUBLE.length](a, NAMES[(i * 5 + 3) % NAMES.length][0], placeholder),
      ]),
    ];
    expect(contents.length * paths.length * 2).toBeLessThan(3500);

    const broken: string[] = [];
    for (const filePath of paths) {
      for (const content of contents) {
        const lost = lostFindings(content, filePath);
        if (lost.length > 0) broken.push(`${filePath} :: ${content} :: ${lost.join(', ')}`);
      }
      // Not vacuous: under each path the bare scanner has findings and tallies to keep.
      const all = scanWithTallies(bare, contents.join('\n\n'), filePath);
      const counts = [all.found.length, all.ignored.count, all.placeholders.count];
      expect([filePath, ...counts.map(n => n > 10)]).toEqual([filePath, true, true, true]);
    }
    expect({ broken: broken.length, first: broken.slice(0, 5) }).toEqual({ broken: 0, first: [] });
  }, 60_000);

  it('does not take a span another rule already reports', () => {
    // The generic rule would start earlier at the same severity and win.
    const src = `const apiKey: string = "${JWT}";`;
    expect(current.scanContent(src).map(m => m.type)).toEqual(['jwt-token']);
    expect(lostFindings(src)).toEqual([]);
  });

  it('does not take a span held by a match that lost to a more severe one', () => {
    // The AWS id wins over the longer match around it, which starts earlier and
    // runs into the typed name. That longer match is not reported, and the typed
    // one, clear of the id itself, still gives way to it.
    const id = ['AKIA', 'Q7ZX2WVU9RT4SPN6'].join('');
    const wide = `secret = "${id}-api_key`;
    const src = `${wide}: string = "${V}"`;
    const noIdRule = new SecretScanner({ severity_overrides: { 'aws-access': 'off' } });
    expect(noIdRule.scanContent(src).map(m => [m.type, m.offset, m.matchLength])).toEqual([
      ['secret-generic', 0, wide.length],
    ]);
    expect(current.scanContent(src).map(m => m.type)).toEqual(['aws-access']);
    expect(lostFindings(src)).toEqual([]);

    // Without the longer match the same typed assignment is reported.
    const apart = `x = "${id}", api_key: string = "${V}"`;
    expect(current.scanContent(apart).map(m => m.type)).toEqual(['aws-access', 'api-key-generic']);
  });

  it('adds the value after a type name the bare pattern matched and a filter declined', () => {
    // The bare pattern reads the long upper-case name as the value, and that is
    // declined as a variable name. Its match ends before the value of the typed
    // one, so the value has not been judged yet.
    const src = `api_key: LONG_UPPER_CASE_TYPE_NAME = "${V}"`;
    expect(bare.scanContent(src)).toEqual([]);
    expect(current.scanContent(src).map(m => [m.type, m.offset, m.matchLength])).toEqual([['api-key-generic', 0, 78]]);
  });

  it('leaves the finding where the bare pattern reported the text before the equals', () => {
    // Nothing declined the first value here, so the typed match gives way to it.
    const src = `api_key: ${P}abcd = "${V}"`;
    expect(current.scanContent(src).map(m => [m.type, m.offset, m.matchLength])).toEqual([['api-key-generic', 0, 29]]);
    expect(lostFindings(src)).toEqual([]);
  });

  it('does not push existing findings over the grouping threshold', () => {
    // Four on one long line is below the threshold; the typed ones must not count.
    const src = [
      ...Array.from({ length: 4 }, () => `secret = "${V}"`),
      ...Array.from({ length: 4 }, () => `secret: string = "${V}"`),
      '. '.repeat(33_000),
    ].join('; ');
    expect(current.scanContent(src)).toHaveLength(8);
    expect(lostFindings(src)).toEqual([]);
  });

  it('does not count one suppressed finding twice', () => {
    const src = `secret: client_secret = "${V}" // vault-guard: ignore-line`;
    const hits = { count: 0, lines: [] as number[] };
    expect(current.scanContent(src, { ignoreHits: hits })).toEqual([]);
    expect(hits.count).toBe(1);
  });

  it('does not count a typed match over a suppressed finding of another rule', () => {
    // The generic rule's bare pattern matches nothing here, so its typed match
    // gets as far as the tally, where the ignored token already stands.
    const src = `const apiKey: string = "${JWT}"; // vault-guard: ignore-line`;
    const { found, ignored } = scanWithTallies(current, src);
    expect(found).toEqual([]);
    expect(ignored).toEqual({ count: 1, lines: [1], criticalVendorAnchored: 0 });
  });

  it('counts each ignored typed finding and each typed placeholder exactly once', () => {
    // lostFindings lets a tally grow, so the exact numbers are pinned here.
    const placeholder = 'placeholderLookingValueWithFortyCharsXyz';
    const src = [
      `const secret: &str = "${V}"; // vault-guard: ignore-line`,
      `const AWS_SECRET_ACCESS_KEY: &str = "${V}"; // vault-guard: ignore-line`,
      // Placeholder lines are tallied rule by rule, the api-key rule first.
      `const apiKey: string = "${placeholder}";`,
      `const secret: &str = "${placeholder}";`,
    ].join('\n');
    expect(scanWithTallies(bare, src)).toEqual({
      found: [],
      ignored: { count: 0, lines: [], criticalVendorAnchored: 0 },
      placeholders: { count: 0, lines: [] },
    });
    expect(scanWithTallies(current, src)).toEqual({
      found: [],
      ignored: { count: 2, lines: [1, 2], criticalVendorAnchored: 1 },
      placeholders: { count: 2, lines: [3, 4] },
    });
  });

  it('counts a suppressed typed finding', () => {
    const src = `const secret: &str = "${V}"; // vault-guard: ignore-line`;
    const hits = { count: 0, lines: [] as number[] };
    expect(current.scanContent(src, { ignoreHits: hits })).toEqual([]);
    expect(hits).toMatchObject({ count: 1, lines: [1] });
  });
});
