import { SecretScanner } from '../secret-scanner';
import { PLACEHOLDER_PHRASES, readsAsPlaceholderPhrase, standsAloneOnItsLine } from '../../utils/placeholder-phrase';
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
  // a listed phrase with more, or other, words beside it than the rule allows
  'not-a-credential-xkq-vzj-wmt-rpb-dnq-hfg-ztk-bqp',
  'not-a-credential-x-k-q-v-z-j-w-m-t-r-p-b',
  'not-a-credential-abwk-eojq-uzpi-ihxo',
  'not-a-credential-zopuki-ravone-mibute-dogasi-kelufo-nivape',
  'not-a-credential-qwzkrtpl-vbnmxkdj-hgfrtsqw',
  'this-key-is-not-used-cobalt-ferret-muslin-orbit-tundra-walnut',
  'this-key-is-not-used-by-local-models',
  'this-key-is-not-required-in-dev',
  // other languages
  'no-me-gusta-la-lechuga-verde',
  'todo-cambia-nada-permanece',
  'no-hay-mal-que-por-bien-no-venga',
];

describe('a value that says it is not a credential is lowered to low, with the reason', () => {
  it.each(LOWERED)('%s', value => {
    const json = only(`{ "apiKey": "${value}" }\n`, 'settings.json');
    expect(json).toMatchObject({ type: 'api-key-generic', severity: 'low', demotion: RECORD });
    const ts = only(`export const LOOKUP_SECRET = '${value}';\n`);
    expect(ts).toMatchObject({ type: 'secret-generic', severity: 'low', demotion: RECORD });
  });

  it('the first two examples of the issue, in the form the issue gives them', () => {
    const yml = '    steps:\n      - name: ping upstream\n        env:\n          REPORT_API_KEY: leave-blank-this-key-is-not-needed\n        run: echo "upstream call skipped"\n';
    expect(only(yml, 'ci.yml')).toMatchObject({ severity: 'low', demotion: RECORD });
    const ts = '  return {\n    apiKey: "stated-openly-not-a-credential",\n  };\n}\n';
    expect(only(ts)).toMatchObject({ severity: 'low', demotion: RECORD });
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
    const json = only(`{ "apiKey": "${value}" }\n`, 'settings.json');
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
    ['a word of three letters with no vowel', 'not-a-credential-xkq'],
    ['a word of two letters with no vowel', 'not-a-credential-db'],
    ['a single letter other than a or i', 'not-a-credential-e'],
    ['four words outside the phrase, after it', 'not-a-credential-in-any-of-these'],
    ['four words outside the phrase, on both sides', 'so-it-is-not-a-credential-here'],
    ['25 letters outside the phrase', 'not-a-credential-banana-banana-bananabananab'],
    ['more than 120 characters', 'not-a-credential' + '-'.repeat(105)],
    ['nothing at all', ''],
    ['separators only', '--__--'],
  ])('never, whatever phrase it holds: %s', (_name, value) => {
    expect(readsAsPlaceholderPhrase(value)).toBe(false);
  });

  it.each([
    ['a word of 19 letters', 'not-a-credential-' + 'banana'.repeat(3) + 'b'],
    ['three words outside the phrase', 'this-is-not-a-credential-here'],
    ['24 letters outside the phrase', 'not-a-credential-banana-banana-bananabanana'],
    ['the single letters a and i', 'i-not-a-credential-a'],
    ['120 characters', 'not-a-credential' + '-'.repeat(104)],
    ['a second listed phrase inside the three words', 'not-a-credential-credential-not-needed'],
  ])('inside the bounds: %s', (_name, value) => {
    expect(readsAsPlaceholderPhrase(value)).toBe(true);
  });
});

describe('the value has to stand alone on its line', () => {
  const V = 'stated-openly-not-a-credential';
  const R = '9f3kQ2mZ8xT1vB7nW4cY6d';

  /** The finding on the phrase, which comes first in every snippet here. */
  function first(text: string, filePath = 'src/config.ts'): SecretMatch {
    const [m] = scanner.scanContent(text, { filePath });
    expect(m).toBeDefined();
    return m;
  }

  const high = (m: SecretMatch): void => {
    expect([m.severity, m.demotion]).toEqual(['high', undefined]);
  };

  it.each([
    ['a JSON field', `{"apiKey": "${V}"}`],
    ['the last field of a JSON object', `{\n  "other": "x",\n  "apiKey": "${V}"\n}`],
    ['a property before another', `{\n  apiKey: "${V}",\n  other: "x",\n}`],
    ['an object property', `f({ apiKey: "${V}" })`],
    ['every closing character', `f([{ apiKey: "${V}" } ] ) ;,\nnext()\n`],
    ['a call argument', `f(apiKey="${V}")`],
    ['a statement', `const apiKey = "${V}";`],
    ['a statement with no semicolon', `apiKey = "${V}"\nnext = 1\n`],
    ['a bare YAML or env value', `API_KEY=${V}\nOTHER=1\n`],
    ['a bare value at the end of the file', `API_KEY: ${V}`],
    ['a bare value with CRLF', `API_KEY: ${V}\r\nother: 1\r\n`],
    ['a bare value before blank lines and a shallower line', `  API_KEY: ${V}\n\n   \nother: 1\n`],
    ['a bare value before a shallower list item', `  - name: a\n    API_KEY: ${V}\n  - name: b\n`],
    ['a comment line before it that ends in a full stop', `# Local only.\nAPI_KEY=${V}\n`],
    ['a comment line after it', `API_KEY=${V}\n# next\nOTHER=1\n`],
  ])('lowered: %s', (_name, text) => {
    expect(only(text).demotion).toEqual(RECORD);
  });

  it.each([
    ['a URL that ends its line at the phrase', `https://x.dev/?api_key=${V}\n`],
    ['CRLF and a separate next line', `API_KEY=${V}\r\n${R}\r\n`],
    ['a line of a heredoc and an unrelated next line', `cat <<E\napi_key=${V}\n${R}\nE\n`],
  ])('lowered, with an unrelated next line: %s', (_name, text) => {
    expect(first(text).demotion).toEqual(RECORD);
  });

  it.each([
    ['an identifier on the next line', `char* api_key = "${V}"\n  REAL_PART;`],
    ['a prefixed literal on the next line', `api_key = "${V}"\n  L"${R}";`],
    ['a line comment, then a concatenation', `apiKey = "${V}" // c\n  + "${R}"`],
    ['a block comment, then a concatenation', `apiKey = "${V}" /* c */ + "${R}"`],
    ['a closing bracket, then a concatenation', `f(apiKey = "${V}") + "${R}"`],
    ['a comma, then a literal', `apiKey = "${V}", "${R}"`],
    ['<> on the next line', `api_key = "${V}"\n  <> "${R}"`],
    ['^ on the next line', `api_key = "${V}"\n  ^ "${R}"`],
    ['+ after a comment line', `apiKey = "${V}"\n  // c\n  + "${R}"`],
    ['+ after a comment line, none of them indented', `apiKey = "${V}"\n// c\n+ "${R}"`],
    ['a shell word going on with a comma', `API_KEY="${V}",${R}\n`],
    ['a shell word going on with a semicolon', `API_KEY="${V}";${R}\n`],
    ['a shell word going on with ]', `API_KEY="${V}"]${R}\n`],
    ['a shell word going on with }', `API_KEY="${V}"}${R}\n`],
    ['a shell word going on with )', `API_KEY="${V}")${R}\n`],
    ['a shell word going on with >', `API_KEY="${V}">${R}\n`],
    ['a second assignment on the line', `API_KEY="${V}"; TOK=${R}\n`],
    ['a comment after a bare value', `API_KEY=${V} # ${R}\n`],
    ['a comment after a quoted value', `API_KEY="${V}" # real: ${R}\n`],
    ['a comment that holds an assignment', `API_KEY="${V}" # api_key=${R}\n`],
    ['a second generic key on the line', `{"api_key":"${V}","secret":"${R}"}`],
    ['a second key of any name on the line', `{"api_key":"${V}","tok":"${R}"}`],
    ['a YAML plain value folded on to the next line', `api_key: ${V}\n  ${R}\nother: 1\n`],
    ['a YAML value on the line after its key', `api_key:\n  ${V}\n  ${R}\n`],
    ['a list item at the indentation of the key', `api_key: ${V}\n- ${R}\n`],
    ['an INI value continued by indentation', `api_key = ${V}\n    ${R}\n`],
    ['a folded value after a blank line', `api_key: ${V}\n\n  ${R}\n`],
    ['a next line indented with other whitespace', `  api_key: ${V}\n\t${R}\n`],
    ['a quoted value on the line after its key', `apiKey =\n"${V}"\n`],
    ['a block comment on the next line', `apiKey = "${V}"\n/* c */ + "${R}"`],
    ['more than 20 comment lines after it', `API_KEY=${V}\n${'# c\n'.repeat(21)}OTHER=1\n`],
    ['a comment after it', `API_KEY: ${V}  # local\n`],
    ['a markup attribute', `<Client apiKey="${V}" />`],
    ['a JSON field with another on the next line', `{\n  "apiKey": "${V}",\n  "other": "x"\n}`],
  ])('keeps high: %s', (_name, text) => {
    high(first(text));
  });

  it.each(['"', "'", '`', '+', '.', '&', '|', '\\', '%', '?', '<', '^', ',', ';'])('keeps high: the next line starts with %s', c => {
    high(first(`apiKey = "${V}"\n${c} rest\n`));
    high(first(`API_KEY=${V}\n${c} rest\n`));
  });

  it.each(['f', 'r', 'b', 'u', 'l', 'F', 'R', 'B', 'U', 'L', 'fr', 'Rb', 'bR', 'LR', 'uR', 'u8', '$', '@', '$@'])(
    'keeps high: the next line starts with a string prefixed %s',
    p => {
      high(first(`apiKey = "${V}"\n${p}"rest"\n`));
      high(first(`apiKey = "${V}"\n${p}'rest'\n`));
    },
  );

  it.each(['\\', '+', '-', '*', '/', '%', '&', '|', '^', '<', '>', '=', '?', '.', '~', '!'])(
    'keeps high: the line before ends in %s',
    c => {
      high(first(`value ${c}\napiKey = "${V}"\n`));
      high(first(`value ${c} \r\nAPI_KEY=${V}\n`));
    },
  );

  it('a comment line that ends in a backslash still counts as the line before', () => {
    high(first(`// value \\\napiKey = "${V}"\n`));
  });

  it('keeps high: the next line starts with a block comment, whatever follows it', () => {
    high(first(`apiKey = "${V}"\n/* c */\nnext = 1\n`));
  });

  it.each([
    ['blank', '\n'],
    ['comment', '# c\n'],
  ])('at most 20 %s lines are passed over on either side', (_name, line) => {
    for (const n of [20, 21]) {
      const below = first(`API_KEY=${V}\n${line.repeat(n)}OTHER=1\n`);
      const above = first(`OTHER=1\n${line.repeat(n)}API_KEY=${V}\n`);
      expect([below.severity, above.severity]).toEqual(n === 20 ? ['low', 'low'] : ['high', 'high']);
    }
  });

  // Not wanted, but what the check does today: it has no list of brackets or
  // word operators for the next line, so the value counts as whole although the
  // expression goes on. RULES.md and INVARIANTS.md say so.
  it.each([
    ['a closing bracket, then a concatenation', `f(apiKey = "${V}"\n) + "${R}"\n`],
    ['a closing square bracket, then a concatenation', `f([apiKey = "${V}"\n] + "${R}")\n`],
    ['a word operator at the same indentation', `apiKey = "${V}"\nor "${R}"\n`],
  ])('known gap, lowered: the next line starts with %s', (_name, text) => {
    expect(first(text).demotion).toEqual(RECORD);
  });

  it('keeps high: a word operator on a deeper next line', () => {
    high(first(`apiKey = "${V}"\n  or "${R}"\n`));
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

describe('a value that an earlier check drops stays dropped', () => {
  /** What a scan of one line gives: the severities reported and the placeholder skips counted. */
  function scan(line: string): { severities: string[]; skips: number } {
    const placeholderSkips = { count: 0, lines: [] };
    const ms = scanner.scanContent(`${line}\n`, { filePath: 'src/config.ts', placeholderSkips });
    return { severities: ms.map(m => m.severity), skips: placeholderSkips.count };
  }
  const LOW = { severities: ['low'], skips: 0 };
  const SKIPPED = { severities: [], skips: 1 };
  const DROPPED = { severities: [], skips: 0 };
  const hyphens = (p: string): string => `${p.replace(/ /g, '-')}-published-by-me`;
  const underscores = (p: string): string => `${p.replace(/ /g, '_')}_published_by_me`;
  const NOT_A_REAL = ['not a real credential', 'not a real key', 'not a real token', 'not a real api key'];

  it('joined by hyphens, exactly the four phrases with "not a real" are placeholder skips; the others are lowered', () => {
    for (const p of PLACEHOLDER_PHRASES) {
      const want = NOT_A_REAL.includes(p) ? SKIPPED : LOW;
      for (const line of [`apiKey: "${hyphens(p)}"`, `API_KEY=${hyphens(p)}`, `LOOKUP_SECRET = '${hyphens(p)}'`]) {
        expect([line, scan(line)]).toEqual([line, want]);
      }
    }
    expect(scan('apiKey: "Not-A-Real-Key-Published-By-Me"')).toEqual(SKIPPED);
  });

  it('joined by underscores and in quotes, every phrase is lowered', () => {
    for (const p of PLACEHOLDER_PHRASES) expect([p, scan(`apiKey: "${underscores(p)}"`)]).toEqual([p, LOW]);
  });

  it('one underscore inside "not a real" is enough for the finding to be lowered, one after it is not', () => {
    expect(scan('apiKey: "not-a_real-key-published-by-me"')).toEqual(LOW);
    expect(scan('apiKey: "not_a-real-key-published-by-me"')).toEqual(LOW);
    expect(scan('apiKey: "not-a-real_key_published_by_me"')).toEqual(SKIPPED);
  });

  it('joined by underscores only and not in quotes, a phrase with no single letter reads as a code identifier: no finding, no count', () => {
    for (const p of PLACEHOLDER_PHRASES) {
      const want = p.split(' ').includes('a') ? LOW : DROPPED;
      expect([p, scan(`API_KEY=${underscores(p)}`)]).toEqual([p, want]);
    }
  });

  it('a generic placeholder marker in the other words is a placeholder skip', () => {
    expect(scan('apiKey: "not-a-credential-published-by-demo"')).toEqual(SKIPPED);
  });

  it('a value under the entropy threshold is dropped with no count', () => {
    expect(scan('apiKey: "not-a-real-token-for-local-dev"')).toEqual(DROPPED);
    expect(scan('apiKey: "credential-not-needed-for-local-dev"')).toEqual(DROPPED);
  });
});

/**
 * Growth between two sizes, not a limit in milliseconds: machines differ in
 * speed by more than the linear and the quadratic cost do at a testable size.
 * Each text starts with one character outside Latin-1, which makes the engine
 * store it with two bytes a character, the slower case.
 */
describe('the look around the value costs linear time', () => {
  const V = 'stated-openly-not-a-credential';
  const SMALL = 240_000;
  const LARGE = 4 * SMALL;
  const FLOOR_MS = 5;
  const MAX_GROWTH = 8;
  const MEASUREMENTS = 3;

  /** The fastest of three runs, after one to warm up. */
  function best(run: () => void): number {
    run();
    let ms = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      run();
      ms = Math.min(ms, performance.now() - t0);
    }
    return ms;
  }

  /**
   * How many times longer the large input takes than the small one. Four times
   * the input is 4 when the cost is linear and 16 when it is quadratic, on a
   * slow machine as on a fast one. A small time under the floor counts as the
   * floor, so that timer noise is not divided by next to nothing.
   *
   * A busy machine can slow all the runs of one side, so a growth at or over
   * the bound is measured again, both sides anew, up to MEASUREMENTS times. The
   * result is the first growth under the bound, or the lowest when none is: a
   * quadratic cost is over it every time, a burst of other work is not.
   */
  function growth(small: () => void, large: () => void): number {
    let lowest = Infinity;
    for (let i = 0; i < MEASUREMENTS && lowest >= MAX_GROWTH; i++) {
      lowest = Math.min(lowest, best(large) / Math.max(best(small), FLOOR_MS));
    }
    return lowest;
  }

  it('one line of assignments: the walk after each value stops at the first character that is not closing punctuation', () => {
    const head = 'api_key="';
    const unit = `${head}${V}",`;
    const lineOf = (chars: number): string => `\u4e2d${unit.repeat(Math.floor(chars / unit.length))}`;

    // What the scan makes of the line: only the last value ends it.
    const found = scanner.scanContent(lineOf(SMALL));
    expect(found).toHaveLength(Math.floor(SMALL / unit.length));
    expect(found.filter(m => m.demotion !== undefined)).toEqual([found[found.length - 1]]);

    // The check is timed by itself, once for each value of the line. In a whole
    // scan the rules take most of the time: reading to the end of the line for
    // each value then grew 8 times, too near the 4 of a linear cost to tell.
    const askEach = (line: string) => (): void => {
      for (let at = 1; at < line.length; at += unit.length) {
        const start = at + head.length;
        standsAloneOnItsLine(line, at, start, start + V.length);
      }
    };
    expect(growth(askEach(lineOf(SMALL)), askEach(lineOf(LARGE)))).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  // These lines are read whole, but only for the last value of a line and only
  // from at most 21 lines away, so they were linear already.
  const block = `# api_key=${V}\n`.repeat(20);
  it.each<[string, (chars: number) => string]>([
    ['before', n => `${'x'.repeat(n)}\n${block}`],
    ['after', n => `${block}${'x'.repeat(n)}\n`],
    ['before, all operators', n => `${'+'.repeat(n)}x\n${block}`],
    ['holding the value at its end', n => `${'x '.repeat(n / 2)}${block.slice(2)}`],
    ['of spaces before', n => `x\n${' '.repeat(n)}\n${block}`],
    ['of spaces after', n => `${block}${' '.repeat(n)}\nx\n`],
  ])('a long line %s', (_name, shape) => {
    const small = `\u4e2d${shape(SMALL)}`;
    const large = `\u4e2d${shape(LARGE)}`;
    const found = scanner.scanContent(large);
    expect(found).toHaveLength(20);
    for (const m of found) expect(m.demotion).toEqual(RECORD);
    expect(growth(() => scanner.scanContent(small), () => scanner.scanContent(large))).toBeLessThan(MAX_GROWTH);
  }, 60_000);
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
    const ms = scanner.scanContent(`cfg({ map: "${key}", apiKey: "stated-openly-not-a-credential" })\n`);
    expect(ms.map(m => [m.type, m.severity])).toEqual([
      ['gcp-api-key', 'critical'],
      ['api-key-generic', 'low'],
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
    const secret = only('secret = "stated-openly-not-a-credential"\n', 'src/config.ts', new SecretScanner({ severity_overrides: { 'secret-generic': 'critical' } }));
    expect(secret).toMatchObject({ severity: 'low', demotion: { from: 'critical', reason: 'placeholder-phrase' } });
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
