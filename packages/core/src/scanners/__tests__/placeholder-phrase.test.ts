import { SecretScanner } from '../secret-scanner';
import { PLACEHOLDER_PHRASES, readsAsPlaceholderPhrase } from '../../utils/placeholder-phrase';
import { contentFingerprint } from '../../match-fingerprint';
import { MATCH_VALUE } from '../../value-digest';
import { demotionText, formatJson, formatSarif, type FileScanResult } from '../../scan-output';
import type { SecretMatch } from '../../types';

/**
 * Issue 230: a value of api-key-generic or secret-generic that says of itself,
 * in one of a closed list of phrases, that it is not a credential is reported
 * at low with a demotion record. Everything else keeps its severity. Every
 * value here is invented.
 */

const scanner = new SecretScanner();

/** The one finding a snippet gives; fails when there is not exactly one. */
function only(text: string, filePath = 'src/config.ts', s = scanner): SecretMatch {
  const ms = s.scanContent(text, { filePath });
  expect(ms).toHaveLength(1);
  return ms[0];
}

const RECORD = { from: 'high', reason: 'placeholder-phrase' };

/** Values that say they are not a credential: reported at low, with the reason. */
const LOWERED = [
  // the first two shapes of the issue
  'leave-blank-this-key-is-not-needed',
  'stated-openly-not-a-credential',
  'not_a_real_key_for_local_dev',
  'not-an-api-key-just-filler-text',
  'this-is-not-an-access-token-value',
  'Not-A-Credential-Only-A-Label',
  'no-api-key-needed-for-local-use',
  'no_api_key_required_for_localhost',
  'api-key-not-needed-for-ollama',
  'api_key_is_not_used_by_this_provider',
  'credential-not-required-in-dev',
  'published-on-purpose-not-a-credential',
];

/** Real-shaped and human-chosen values: high, as before, with no record. */
const STILL_HIGH = [
  // random letters and digits, hex, letters only, base64url
  'uk1t3qY9WebvKijZSTTt',
  'jTwpu2a3u1coxiG7Szm3s1Ii',
  'dVM91x7BhcZF25rLdUApYDDhH8dbJsXc',
  'wxLehLWtOzckoU7GOhklmAFMXavTmWPfcSBIEfLj',
  'PM9PaNZbsCt0XBsMr4VgbOhv7Gu4CbW0tvGd939DqVbgbXwV',
  'VmBVR9zX3a0m3WEVgJz7azU1C2MkcBQ8JGkYMaWe7YR38SrdAZMqMpzww68y5kd8',
  '96d89825e0816fe23f4e23ac0d3b26dd',
  'be7f36f3b5875c7cbcf47790ebea753747422736',
  '63bf8b97d16ab947ea5cd177760df2340705d88b6b62ce145b9030de456251d4',
  '614i2y8y4ybl76ax058dob0p',
  'epcrxi41m4ab6fu8hyh41j6347muc34g',
  'kkNxrzDqRmXUBMxNkGSTpSob',
  'tLdLLKfTkEfbsdjyVyzPRQTSeYTLTJuH',
  'fyassrpvmaumyipugzznwmin',
  'toebexhaifnlhktvzgljtukyrbfpnnoq',
  'nVlhI7EWoS9t3E41ZMlCdfGIaTXkbCsNvAjKogZG_pd',
  'B0i0Us9NlYMUoTRdi2NA2ZW8Bm4b8d6DBE0cNF4T7aJ5wiQxYmkMH7xbJ_C_BlIcUKKiZF-bohQYkjqn9_Fhki',
  'Z4GRUzwOfBjttTlG9VvV0V-XJB9NbmsjTCiAqix8k',
  'c5cgkfUXQF_AEpR0bGqFi88OJHsg85nmOhDuXwS0A',
  // grouped random values
  '3f8a1c52-7b9d-4e06-a1f4-9c2d7e5b8a30',
  'd94b7e10-2c6f-4a83-b5d1-60f3e8a7c219',
  'k7Qm-2nXp-9vLw-4sR8-tYc3',
  '12gh-4t48-wLn7-2Ah0-xC2f-FFDI',
  'rahkh-oj8qi-cffg1-vez5p-89hb4',
  'jvgc-yxof-dris-zmcn-vxzl-dznj',
  'fzwupu-guuswk-wcetnb-rdreaa-rxrezj',
  'JZLAF-VYQWS-PIMZP-VZLYH-QCQVI',
  // passphrases a person picks
  'Correct-Horse-Battery-Staple',
  'Correct_Horse_Battery_Staple',
  'correct-horse-battery-staple-giraffe',
  'purple-monkey-dishwasher-lamp',
  'tiger-lily-autumn-evening-tea',
  'grandma-loves-blueberry-pie',
  'maple-river-stone-ladder-moon',
  'unicycle-pretzel-harbor-violin',
  'my-dog-ate-the-blue-couch',
  'summer-nights-in-barcelona',
  'we-moved-to-denver-last-may',
  'coffee-before-anything-else',
  'open-sesame-forty-thieves',
  'weekend-lookout-salty-pretzel',
  // passphrases that hold a negation, or the word key or token
  'never-gonna-give-you-up-rick',
  'no-place-like-home-dorothy',
  'love-is-not-required-here',
  'blank-maple-empty-river-stone',
  'without-coffee-never-monday',
  'replace-the-moon-with-cheese',
  'none-shall-pass-black-knight',
  'the-key-is-not-under-the-mat',
  'music-is-not-a-key-to-sadness',
  'not-a-token-of-my-deep-affection',
  'no-key-will-fit-the-old-red-door',
  'no-key-needed-for-open-hearts-club',
  'sleep-is-not-required-on-fridays',
  'winter-is-not-coming-back-to-york',
  'not-everybody-who-wanders-is-lost',
  // digits and leetspeak
  'my-d0g-ate-the-blue-c0uch',
  'Summer2026-in-Barcelona-Trip',
  'n0t-a-cred3ntial-k9x2-w4v7',
  'Winter-Holiday-Skiing-1987',
  'blue42-couch77-lamp13-river',
  // a listed phrase with something else beside it
  'not-a-credential-9f3kQ2mZ8xT1vB7n',
  'not-a-credential-kQmZxTvBnWpLrYsD',
  'not-an-api-key-xkqvzjwmtrpbdn',
  'this-key-is-not-needed-4821',
  'not-a-credential-fjwqkzxvbnmtrplkgh',
  'not-an-api-key-txlmhhabmuhqmsvamjdycurk',
  'not_a_credential_a04937b61e64f66eb6f42f5e9e0b7261',
  // other languages
  'no-me-gusta-la-lechuga-verde',
  'todo-cambia-nada-permanece',
  'no-hay-mal-que-por-bien-no-venga',
];

describe('a value that says it is not a credential is lowered to low, with the reason', () => {
  it.each(LOWERED)('%s', value => {
    const json = only(`{ "apiKey": "${value}", "port": 1 }\n`, 'settings.json');
    expect(json).toMatchObject({ type: 'api-key-generic', severity: 'low', demotion: RECORD });
    const ts = only(`export const LOOKUP_SECRET = '${value}';\n`);
    expect(ts).toMatchObject({ type: 'secret-generic', severity: 'low', demotion: RECORD });
  });

  it('the third shape of the issue has no listed phrase and keeps high', () => {
    const m = only('export const PUBLIC_LOOKUP_SECRET = "weekday-lookup-salt-phrase";\n');
    expect(m.severity).toBe('high');
    expect(m.demotion).toBeUndefined();
  });

  it('the control values of the issue keep high', () => {
    expect(only('  REPORT_API_KEY: k7Qm2nXp9vLw4sR8tYc3bH6jF1aD5eZ0\n', 'ci.yml').severity).toBe('high');
    expect(only('  apiKey: "p4Nc8wB2hJ6mQ1rT9yV5sK3dL7fG0aEu",\n').severity).toBe('high');
    expect(only('const PUBLIC_LOOKUP_SECRET = "w8R3tY6uI1oP9aS2dF5gH7jK4lZ0xCqN";\n').severity).toBe('high');
  });
});

describe('real-shaped and human-chosen values keep high and carry no record', () => {
  it.each(STILL_HIGH)('%s', value => {
    const json = only(`{ "apiKey": "${value}", "port": 1 }\n`, 'settings.json');
    expect([json.type, json.severity, json.demotion]).toEqual(['api-key-generic', 'high', undefined]);
    const ts = only(`export const LOOKUP_SECRET = '${value}';\n`);
    expect([ts.type, ts.severity, ts.demotion]).toEqual(['secret-generic', 'high', undefined]);
  });
});

describe('the phrase list is closed', () => {
  it('holds exactly these phrases, so a change to it has to change this test', () => {
    expect([...PLACEHOLDER_PHRASES]).toEqual([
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
    expect(Object.isFrozen(PLACEHOLDER_PHRASES)).toBe(true);
    for (const p of PLACEHOLDER_PHRASES) expect(p).toMatch(/^[a-z]+(?: [a-z]+){2,}$/);
  });
});

describe('readsAsPlaceholderPhrase', () => {
  it.each(PLACEHOLDER_PHRASES.map(p => [p]))('"%s" matches with hyphens, underscores and leading capitals', phrase => {
    expect(readsAsPlaceholderPhrase(phrase.replace(/ /g, '-'))).toBe(true);
    expect(readsAsPlaceholderPhrase(`value_${phrase.replace(/ /g, '_')}_here`)).toBe(true);
    expect(readsAsPlaceholderPhrase(phrase.replace(/(^| )[a-z]/g, c => c.toUpperCase()).replace(/ /g, '-'))).toBe(true);
  });

  it.each([
    ['a phrase word inside a longer word at its start', 'knot-a-credential-in-sight'],
    ['a phrase word inside a longer word at its end', 'not-a-credentialed-visitor'],
    ['notary', 'notary-a-credential-stamp'],
    ['a plural', 'these-are-not-a-credentials-list'],
    ['the words in another order', 'a-credential-not-this-one'],
    ['the words with one between them', 'not-a-lost-credential-today'],
    ['the words run together', 'notacredential-only-a-label'],
    ['camel case', 'notACredentialOnlyALabel'],
  ])('no match: %s', (_name, value) => {
    expect(readsAsPlaceholderPhrase(value)).toBe(false);
  });

  it.each([
    ['one digit', 'not-a-credential-label-v2'],
    ['a digit run', 'not-a-credential-label-123'],
    ['a digit inside a word', 'not-a-credential-lab3l'],
    ['a dot', 'not-a-credential.label'],
    ['a space', 'not a credential'],
    ['a letter outside ASCII', 'not-a-credential-\u00e9tiquette'],
    ['a capital inside a word', 'not-a-credential-laBel'],
    ['a word in capitals', 'not-a-credential-LABEL'],
    ['the whole value in capitals', 'NOT-A-CREDENTIAL-LABEL'],
    ['a word of 20 letters', 'not-a-credential-' + 'banana'.repeat(3) + 'ba'],
    ['a word with no vowel', 'not-a-credential-kqvz'],
    ['a run of five consonants', 'not-a-credential-akqvzta'],
    ['more than 120 characters', 'not-a-credential' + '-label'.repeat(18)],
    ['nothing at all', ''],
    ['separators only', '--__--'],
  ])('never, whatever phrase it holds: %s', (_name, value) => {
    expect(readsAsPlaceholderPhrase(value)).toBe(false);
  });

  it('a word of 19 letters and a value of 120 characters are inside the bounds', () => {
    expect(readsAsPlaceholderPhrase('not-a-credential-' + 'banana'.repeat(3) + 'b')).toBe(true);
    const longest = 'not-a-credential' + '-label'.repeat(17) + '-a';
    expect(longest).toHaveLength(120);
    expect(readsAsPlaceholderPhrase(longest)).toBe(true);
  });
});

describe('the literal has to end where the match ends', () => {
  const V = 'stated-openly-not-a-credential';

  it.each([
    ['a JSON field', `{"apiKey": "${V}"}`],
    ['a JSON field before another', `{\n  "apiKey": "${V}",\n  "other": "x"\n}`],
    ['an object property', `f({ apiKey: "${V}" })`],
    ['a call argument', `f(apiKey="${V}")`],
    ['a statement', `const apiKey = "${V}";`],
    ['a statement with no semicolon', `apiKey = "${V}"\nnext = 1\n`],
    ['a line comment after it', `apiKey = "${V}" // local`],
    ['a hash comment after it', `apiKey = "${V}" # local`],
    ['a markup attribute', `<Client apiKey="${V}" />`],
    ['a bare YAML or env value', `API_KEY=${V}\nOTHER=1\n`],
    ['a bare value at the end of the file', `API_KEY: ${V}`],
    ['a bare value with CRLF', `API_KEY: ${V}\r\nother: 1\r\n`],
    ['a bare value with a comment', `API_KEY: ${V}  # local\n`],
  ])('lowered: %s', (_name, text) => {
    expect(only(text).demotion).toEqual(RECORD);
  });

  it.each([
    ['a dot and more characters', `apiKey = "${V}.9f3kQ2mZ8xT1vB7n"`],
    ['a space and more characters', `apiKey = "${V} 9f3kQ2mZ8xT1vB7n"`],
    ['a slash and more characters', `apiKey = "${V}/9f3kQ2mZ8xT1vB7n"`],
    ['an equals sign', `apiKey = "${V}=="`],
    ['the other quote character', `apiKey = "${V}'9f3kQ2mZ8xT1vB7n"`],
    ['a concatenation', `apiKey = "${V}" + "9f3kQ2mZ8xT1vB7n"`],
    ['a concatenation on the next line', `apiKey = "${V}"\n  + "9f3kQ2mZ8xT1vB7n"`],
    ['an adjacent literal', `api_key = "${V}" "9f3kQ2mZ8xT1vB7n"`],
    ['an adjacent literal on the next line', `f(api_key="${V}"\n  "9f3kQ2mZ8xT1vB7n")`],
    ['a shell word that goes on after the quote', `API_KEY="${V}"9f3kQ2mZ8xT1vB7n`],
    ['a shell word that goes on with a hash', `API_KEY="${V}"#9f3kQ2mZ8xT1vB7n`],
    ['a shell word that goes on with slashes', `API_KEY="${V}"//9f3kQ2mZ8xT1vB7n`],
    ['a fallback',`apiKey = "${V}" || "9f3kQ2mZ8xT1vB7n"`],
    ['a method call', `apiKey = "${V}".concat(rest)`],
    ['a string that is never closed', `apiKey = "${V}\n`],
    ['a bare value with a symbol after it', `API_KEY=${V}$9f3kQ2mZ8xT1vB7n\n`],
    ['a bare value with more words', `API_KEY: ${V} 9f3kQ2mZ8xT1vB7n\n`],
    ['a bare value with a line continuation', `API_KEY=${V}\\\n9f3kQ2mZ8xT1vB7n\n`],
    ['a bare value inside a URL', `url = "https://api.acme.dev/?api_key=${V}&x=1"`],
  ])('keeps high: %s', (_name, text) => {
    const m = only(text);
    expect(m.severity).toBe('high');
    expect(m.demotion).toBeUndefined();
  });
});

describe('only api-key-generic and secret-generic', () => {
  it('password-in-code and bearer-token keep high on the same value', () => {
    const p = only('const password = "stated-openly-not-a-credential";\n');
    expect([p.type, p.severity, p.demotion]).toEqual(['password-in-code', 'high', undefined]);
    const b = only('Authorization: Bearer stated-openly-not-a-credential\n');
    expect([b.type, b.severity, b.demotion]).toEqual(['bearer-token', 'high', undefined]);
  });

  it('a provider-format key on the same line keeps critical', () => {
    const key = ['AI', 'za'].join('') + 'Zk7Qm2nXp9vLw4sR8tYc3bH6jF1aD5eZ0Wq';
    const ms = scanner.scanContent(`cfg({ apiKey: "stated-openly-not-a-credential", map: "${key}" })\n`);
    expect(ms.map(m => [m.type, m.severity])).toEqual([
      ['api-key-generic', 'low'],
      ['gcp-api-key', 'critical'],
    ]);
  });

  it("a rule the project's config defines under one of the two ids keeps its severity", () => {
    const s = new SecretScanner({
      extra_patterns: [{ id: 'api-key-generic', regex: 'apiKey = "[a-z-]{20,}', severity: 'high' }],
    });
    const m = only('apiKey = "stated-openly-not-a-credential"\n', 'src/config.ts', s);
    expect([m.type, m.severity, m.demotion]).toEqual(['api-key-generic', 'high', undefined]);
  });

  it('a severity override is what the record says it was lowered from, and low is a no-op', () => {
    const text = 'apiKey = "stated-openly-not-a-credential"\n';
    const crit = only(text, 'src/config.ts', new SecretScanner({ severity_overrides: { 'api-key-generic': 'critical' } }));
    expect(crit).toMatchObject({ severity: 'low', demotion: { from: 'critical', reason: 'placeholder-phrase' } });
    const low = only(text, 'src/config.ts', new SecretScanner({ severity_overrides: { 'api-key-generic': 'low' } }));
    expect(low.severity).toBe('low');
    expect(low.demotion).toBeUndefined();
  });
});

describe('nothing leaves the report', () => {
  const text = '{ "apiKey": "stated-openly-not-a-credential" }\n';
  const m = scanner.scanContent(text, { filePath: 'settings.json' })[0];
  const results: FileScanResult[] = [{ file: '/repo/settings.json', matches: [m] }];
  const run = { duration_ms: 1, files_scanned: 1, bytes_scanned: 1, patterns_active: 1 };

  it('the rule id, position and value fingerprint are what they were', () => {
    expect(m).toMatchObject({ type: 'api-key-generic', line: 1, column: 3, offset: 3, matchLength: 40 });
    const raw = 'apiKey": "stated-openly-not-a-credential';
    expect(m[MATCH_VALUE]!.reveal()).toBe(raw);
    const doc = JSON.parse(formatJson(results, { cwd: '/repo', contentRoot: '/repo', run }));
    expect(doc.results[0].matches[0].content_fingerprint).toBe(contentFingerprint('settings.json', 'api-key-generic', raw));
  });

  it('JSON carries the finding with its record, and counts it by reason', () => {
    const doc = JSON.parse(formatJson(results, { cwd: '/repo', contentRoot: '/repo', run }));
    expect(doc.summary.secrets).toBe(1);
    expect(doc.results[0].matches[0]).toMatchObject({ type: 'api-key-generic', severity: 'low', demotion: RECORD });
    expect(doc.run.demoted_matches).toBe(1);
    expect(doc.run.demoted_by_reason).toEqual({ 'data-uri-binary-payload': 0, 'base64-binary-run': 0, 'placeholder-phrase': 1 });
    expect(JSON.stringify(doc)).not.toContain('stated-openly');
  });

  it('SARIF carries the result as a note with the severity it had and why', () => {
    const sarif = JSON.parse(formatSarif(results, { cwd: '/repo', contentRoot: '/repo', run }));
    expect(sarif.runs[0].results).toHaveLength(1);
    expect(sarif.runs[0].results[0]).toMatchObject({
      ruleId: 'api-key-generic',
      level: 'note',
      properties: { 'vault-guard/demoted_from': 'high', 'vault-guard/demotion_reason': 'placeholder-phrase' },
    });
  });

  it('the text says why, and does not quote the value', () => {
    expect(demotionText(m.demotion!)).toBe('demoted from high: the value reads as a placeholder phrase');
  });
});
