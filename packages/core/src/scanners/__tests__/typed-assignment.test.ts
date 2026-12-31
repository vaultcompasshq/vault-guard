import { SecretScanner, getBuiltinPatternDocEntries } from '../secret-scanner';

/**
 * A type annotation between a key name and its value.
 *
 * Each name-anchored rule has a second pattern for an assignment with a type in
 * it. These tests cover the forms that pattern accepts (Rust, TypeScript,
 * Python, Kotlin, Swift and Scala annotations, Go's `var apiKey string = "..."`
 * and `apiKey := "..."`), the lines it must not match, the values the rules'
 * filters decline, its bounds and its cost. That it leaves the findings of the
 * first pattern alone is typed-assignment-compat.test.ts.
 *
 * Every value below is made up for this file and assembled at runtime, so no
 * contiguous credential-shaped string is committed.
 */
describe('typed assignments in the name-anchored rules', () => {
  const scanner = new SecretScanner();

  // 40 mixed characters, made up.
  const V = ['Zq7mXr2v', 'Kb9nTd4w', 'Hs6yLc3p', 'Jf8gRu5e', 'Na1vWt0x'].join('');
  // A second, different made-up value.
  const W = ['Pd3kVm8s', 'Yh1cQe6z', 'Bw5tGn9r', 'Lx2jFu7a'].join('');

  // Base64 of a short made-up word, under the 20 characters a value needs.
  const PADDED = Buffer.from('short123456').toString('base64');

  const types = (src: string): string[] => scanner.scanContent(`${src}\n`).map(m => m.type);

  /** Ids of the rules whose typed pattern itself matches, before any filter. */
  const typedPatternHits = (src: string): string[] =>
    getBuiltinPatternDocEntries()
      .filter(e => e.typedRegexSource !== undefined && new RegExp(e.typedRegexSource, e.regexFlags).test(`${src}\n`))
      .map(e => e.id);

  // --- Accepted forms -----------------------------------------------------

  const typedForms: Array<[string, (name: { upper: string; snake: string; camel: string }) => string]> = [
    ['Rust const X: &str', n => `const ${n.upper}: &str = "${V}";`],
    ['Rust pub const X: &str', n => `pub const ${n.upper}: &str = "${V}";`],
    ["Rust static X: &'static str", n => `static ${n.upper}: &'static str = "${V}";`],
    ["Rust let x: &'a str", n => `let ${n.snake}: &'a str = "${V}";`],
    ["Rust let x: Token<'static>", n => `let ${n.snake}: Token<'static> = "${V}".into();`],
    ['Rust let x: String = "..".to_string()', n => `let ${n.snake}: String = "${V}".to_string();`],
    ['TypeScript const x: string', n => `const ${n.camel}: string = '${V}';`],
    ['TypeScript let x: string | undefined', n => `let ${n.camel}: string | undefined = "${V}";`],
    ['TypeScript private field', n => `  private ${n.camel}: string = "${V}";`],
    ['TypeScript static readonly field', n => `  static readonly ${n.upper}: string = "${V}";`],
    ['TypeScript optional field x?: string', n => `  ${n.camel}?: string = "${V}";`],
    ['TypeScript definite field x!: string', n => `  ${n.camel}!: string = "${V}";`],
    ['TypeScript parameter default', n => `function connect(${n.camel}: string = "${V}") {}`],
    ['Python X: str', n => `${n.upper}: str = "${V}"`],
    ['Python x: Final[str]', n => `${n.snake}: Final[str] = "${V}"`],
    ['Python x: Optional[str]', n => `${n.snake}: Optional[str] = "${V}"`],
    ['Python x: str | None', n => `${n.snake}: str | None = "${V}"`],
    ['Python x: typing.Final', n => `${n.snake}: typing.Final = "${V}"`],
    ['Kotlin val x: String', n => `val ${n.camel}: String = "${V}"`],
    ['Kotlin const val X: String', n => `const val ${n.upper}: String = "${V}"`],
    ['Kotlin private val x: String?', n => `private val ${n.camel}: String? = "${V}"`],
    ['Swift static let x: String', n => `static let ${n.camel}: String = "${V}"`],
    ['Scala val x : String (space before the colon)', n => `val ${n.camel} : String = "${V}"`],
    ['Go var x string', n => `var ${n.camel} string = "${V}"`],
    ['Go const x string', n => `const ${n.camel} string = "${V}"`],
    ['Go short declaration x :=', n => `${n.camel} := "${V}"`],
    ['a lifetime ended by a space before a slice', n => `static ${n.upper}: &'static [u8] = "${V}";`],
    ['a lifetime ended by the slice bracket', n => `static ${n.upper}: &'static[u8] = "${V}";`],
    ['a value on the line after the equals', n => `const ${n.upper}: &str =\n    "${V}";`],
    ['a value on the line after the equals, CRLF', n => `const ${n.upper}: &str = \r\n\t"${V}";`],
    ['a Go value on the line after the equals', n => `var ${n.camel} string =\n\t"${V}"`],
  ];

  const families: Array<[string, { upper: string; snake: string; camel: string }]> = [
    ['api-key-generic', { upper: 'API_KEY', snake: 'api_key', camel: 'apiKey' }],
    ['secret-generic', { upper: 'CLIENT_SECRET', snake: 'client_secret', camel: 'clientSecret' }],
    ['password-in-code', { upper: 'PASSWORD', snake: 'password', camel: 'password' }],
  ];

  for (const [rule, names] of families) {
    for (const [label, make] of typedForms) {
      it(`${rule} reports ${label}`, () => {
        expect(types(make(names))).toEqual([rule]);
      });
    }
  }

  it('reports a value on the next line at the line of the name', () => {
    const found = scanner.scanContent(`const API_KEY: &str =\n    "${V}";`);
    expect(found.map(m => [m.type, m.line, m.offset, m.matchLength])).toEqual([['api-key-generic', 1, 6, 61]]);
  });

  it('reports the value after a type name long enough to look like a value', () => {
    // The first pattern reads the type name as the value and a filter declines
    // it as an identifier or a variable name. That match stops at the type, so
    // it says nothing about the value.
    for (const type of ['SomeVeryLongCredentialType', 'LONG_UPPER_CASE_TYPE_NAMES']) {
      const found = scanner.scanContent(`apiKey: ${type} = "${V}"`);
      expect(found.map(m => [m.type, m.offset, m.matchLength])).toEqual([['api-key-generic', 0, 78]]);
    }
  });

  it('gives a value the first pattern matched and a filter declined no second try', () => {
    const declinedValue = 'placeholder-looking-value';
    const lines: Array<[string, string]> = [
      ['password-in-code', `if not password: password = "${declinedValue}"`],
      ['secret-generic', `secret: Secret = "${declinedValue}"`],
    ];
    for (const [rule, src] of lines) {
      const placeholderSkips = { count: 0, lines: [] as number[] };
      expect(typedPatternHits(src)).toEqual([rule]);
      expect(scanner.scanContent(src, { placeholderSkips })).toEqual([]);
      // Two would mean the typed match reached the filters as well.
      expect(placeholderSkips).toEqual({ count: 1, lines: [1] });
    }
  });

  it('treats a := assignment and an = assignment alike', () => {
    // Makefile and Go spell it `:=`; the value goes through the same filters.
    const pair = (value: string): string[][] => [types(`API_KEY := ${value}`), types(`API_KEY = ${value}`)];
    expect(pair(V)).toEqual([['api-key-generic'], ['api-key-generic']]);
    const reference = 'SIGNING_VALUE_FROM_THE_STORE';
    expect(typedPatternHits(`API_KEY := ${reference}`)).toEqual(['api-key-generic']);
    expect(pair(reference)).toEqual([[], []]);
  });

  // The context-anchored criticals take the same separator.
  const hex = (n: number): string =>
    Array.from({ length: n }, (_, i) => 'a3f09c1e7b5d2468'[(i * 7 + 3) % 16]).join('');
  const contextRules: Array<[string, string, string]> = [
    ['aws-secret-context', 'AWS_SECRET_ACCESS_KEY', V],
    ['mistral', 'MISTRAL_API_KEY', V.slice(0, 32)],
    ['together-ai', 'TOGETHER_API_KEY', hex(64)],
    ['deepseek', 'DEEPSEEK_API_KEY', ['sk', hex(32)].join('-')],
    ['cloudflare-token', 'CLOUDFLARE_API_TOKEN', V],
  ];
  for (const [rule, name, value] of contextRules) {
    it(`${rule} reports a typed Rust constant and a typed Python constant`, () => {
      expect(types(`const ${name}: &str = "${value}";`)).toContain(rule);
      expect(types(`${name}: str = "${value}"`)).toContain(rule);
    });
  }

  it('reports the default in a renaming destructure', () => {
    // `{ apiKey: key = "..." }` is a hard-coded fallback credential.
    expect(types(`const { apiKey: key = "${V}" } = options;`)).toEqual(['api-key-generic']);
  });

  // --- Must stay unmatched ------------------------------------------------

  // No typed pattern may match any of these. Asserted on the pattern as well as
  // on the scan: a line can also be silent because a later filter (entropy, an
  // identifier, a placeholder) declined it, and then a pattern widened too far
  // would leave the scan result alone and go unnoticed.
  const silent: Array<[string, string]> = [
    ['a typed declaration with no value', 'declare const API_KEY: string;'],
    ['a union-typed declaration with no value', 'let secret: string | undefined;'],
    ['interface members', 'interface Options { apiKey: string; secret: string; password: string }'],
    ['an empty parameter default', 'function connect(apiKey: string = "") {}'],
    ['a default on the NEXT parameter', `function connect(apiKey: string, region = "${V}") {}`],
    ['a value after the parameter list', `def header(apiKey: String) = "${V}"`],
    ['a generic type with a comma', `secret: Map<string, string> = load("${V}")`],
    ['a YAML key with the assignment on a later line', `api_key:\n  note = "${V}"`],
    ['a key that is not a credential name', `description: string = "${V}"`],
    ['a typed read from the environment', 'secret: string = process.env.SESSION_SIGNING_VALUE;'],
    ['a second key: value pair before the equals', `api_key: none, mode: fast, value = "${V}"`],
    ['a statement boundary before the equals', `the secret: it is kept elsewhere; the id = "${V}"`],
    ['a C++ scope operator', `secret::Holder holder = "${V}";`],
    ['Rust lifetimes in a signature', "fn key<'a>(secret: &'a str) -> &'a str { secret }"],
    ['a Rust struct field', 'pub struct Config { pub api_key: String, pub password: Option<String> }'],
    ['a named argument', `client.connect(apiKey: key, region: "${V}")`],
    ['a Go declaration of another type', 'var apiKey int = 12345678901234567890'],
    ['a word other than string before the equals', `secret word = "${V}"`],
    ['an object member followed by another member', `{ "api_key": key, "mode" = "${V}" }`],
    ['a quoted value standing where a type would', `password: "short" = "${V}"`],
    ['a single-quoted value standing where a type would', `secret: 'x' = "${V}"`],
    ['a single-quoted value inside a type', `secret: Array<'x'> = "${V}"`],
    ['prose that ends a line before a declaration', `the client secret\n  string = "${V}"`],
    ['prose that ends a line before a colon', `the client secret\n  : string = "${V}"`],
    ['a carriage return inside the annotation', `secret: a\r b = "${V}"`],
    ['a blank line between the equals and the value', `secret: string =\n\n  "${V}"`],
    ['a lone carriage return after the equals', `secret: string =\r"${V}"`],
    ['a line break on both sides of the equals', `secret: string\n  =\n  "${V}"`],
    ['a line break after the colon and after the equals', `secret:\n  string =\n  "${V}"`],
    ['an unquoted value on the line after the equals', `secret: string =\n  ${V}`],
    // A short base64 value ends in one `=`, and the next line is another key.
    ['a padded YAML value before a kebab-case key', `client-secret: ${PADDED}\ngithub-app-installation-key-id: x`],
    ['a padded YAML value before a snake-case key', `client_secret: ${PADDED}\ngithub_app_installation_key_id: x`],
    ['a padded YAML value before a key with digits', `  client-secret: ${PADDED}\r\n  tls-2024-bundle-sha256-v3: x`],
    ['a padded YAML value before a key with a quoted value', `client-secret: ${PADDED}\nnext-key: "${V}"`],
    ['a padded YAML value before a double-quoted key', `client-secret: ${PADDED}\n"github-app-installation-key-id": x`],
    ['a padded YAML value before a single-quoted key', `client-secret: ${PADDED}\n'github-app-installation-key-id': x`],
    ['a padded YAML value before a quoted key and a spaced colon', `client-secret: ${PADDED}\n  "github-app-installation-key-id" \t : x`],
    ['a padded YAML value before a quoted key with a dot in it', `client-secret: ${PADDED}\n"github-app-installation-key.pem": x`],
    ['a padded YAML value before a quoted list item',`client-secret: ${PADDED}\n- "${V}"`],
    ['an empty := before a long target name', 'API_KEY :=\ndeploy-staging-cluster-eu-west-1: build'],
    ['quoted prose on the line after the equals', 'secret: x =\n"quoted prose at line start with twenty plus characters"'],
    ['a lifetime ended by a closing bracket',`secret: [&'a] = "${V}"`],
    ['a lifetime ended by a comma', `secret: Pair<&'a, T> = "${V}"`],
    ['a lifetime ended by a semicolon', `secret: [&'a; 2] = "${V}"`],
    ['a single-quoted value with a bracket in it', `secret: Array<'x[0]'> = "${V}"`],
  ];
  for (const [label, src] of silent) {
    it(`stays silent on ${label}`, () => {
      expect(types(src)).toEqual([]);
      expect(typedPatternHits(src)).toEqual([]);
    });
  }

  // These do match the typed pattern: what follows the `=` has the shape of a
  // value. The filters the bare form relies on have to decline them.
  const declined: Array<[string, string, string]> = [
    ['a typed identifier reference', 'apiKey: string = defaultServiceCredentialValue;', 'api-key-generic'],
    ['a typed function call', 'secret: string = generateSessionSigningValue();', 'secret-generic'],
    ['a typed upper-case constant reference', 'api_key: str = OPENAI_CREDENTIAL_FROM_SETTINGS', 'api-key-generic'],
  ];
  for (const [label, src, rule] of declined) {
    it(`matches and then declines ${label}`, () => {
      expect(typedPatternHits(src)).toEqual([rule]);
      expect(types(src)).toEqual([]);
    });
  }

  // --- Existing findings do not move --------------------------------------

  it('keeps reporting the value after a bare colon when an equals follows it', () => {
    // Both readings are possible here. The old one has to win, or the match
    // text of an existing finding changes and its baseline entry stops
    // matching. The first value is the 32 character one so that, with its
    // spaces, it fits inside the 40 character annotation bound; a longer one
    // could never be read as an annotation and would prove nothing.
    const src = `api_key: ${W} = ${V}`;
    const found = scanner.scanContent(src);
    expect(found.map(m => m.type)).toEqual(['api-key-generic']);
    expect(found[0].matchLength).toBe(`api_key: ${W}`.length);
  });

  it('still reports the untyped forms', () => {
    expect(types(`let api_key = "${V}";`)).toEqual(['api-key-generic']);
    expect(types(`client_secret: ${V}`)).toEqual(['secret-generic']);
    expect(types(`"password": "${V}"`)).toEqual(['password-in-code']);
    expect(types(`private static final String API_KEY = "${V}";`)).toEqual(['api-key-generic']);
  });

  // --- The bound ----------------------------------------------------------

  it('accepts an annotation of 40 characters and not one of 41', () => {
    const annotated = (width: number): string => `secret:${' '.repeat(width - 1)}T= "${V}"`;
    expect(types(annotated(40))).toEqual(['secret-generic']);
    expect(types(annotated(41))).toEqual([]);
  });

  it('sees a quoted key of 253 characters on the next line and not one of 254', () => {
    // 253 is the longest key a Kubernetes Secret takes. A longer quoted token is
    // no longer recognised as a key, so it is read as the value and reported.
    const beforeKey = (width: number): string =>
      `client-secret: ${PADDED}\n"${V.repeat(7).slice(0, width)}": x`;
    expect([typedPatternHits(beforeKey(253)), types(beforeKey(253))]).toEqual([[], []]);
    expect([typedPatternHits(beforeKey(254)), types(beforeKey(254))]).toEqual([['secret-generic'], ['secret-generic']]);
  });

  it('takes an unquoted value on the line of the equals and only a quoted one on the next', () => {
    // The password rule wants a quote on either line, so it is not in this list.
    const samples: Array<[string, string, string]> = [
      ...contextRules,
      ['api-key-generic', 'API_KEY', V],
      ['secret-generic', 'CLIENT_SECRET', V],
    ];
    for (const [id, name, value] of samples) {
      const hit = (rest: string): boolean => typedPatternHits(`${name}${rest}`).includes(id);
      expect([id, hit(`: T = ${value}`), hit(`: T =\n  ${value}`)]).toEqual([id, true, false]);
      expect([id, hit(`: T =\n  "${value}"`), hit(`: T =\n  '${value}'`)]).toEqual([id, true, true]);
    }
  });

  it('reports a next-line value whatever ends its statement', () => {
    for (const end of [';', ',', '', ' ;', '\n', '\nregion: x']) {
      expect([end, types(`const API_KEY: &str =\n    "${V}"${end}`)]).toEqual([end, ['api-key-generic']]);
    }
  });

  it('reports a single quoted token on the line after the equals', () => {
    // Accepted: a word-like token here has the shape of a real next-line value,
    // and the filter for identifiers leaves quoted text alone. Only a colon
    // after the closing quote shows that it is a key.
    expect(types('secret: x =\n"quoted-single-token-with-hyphens-2024"')).toEqual(['secret-generic']);
  });

  it('holds the bound and the one line break in every rule that has a typed pattern', () => {
    const samples: Array<[string, string, string]> = [
      ...contextRules,
      ['api-key-generic', 'API_KEY', V],
      ['secret-generic', 'CLIENT_SECRET', V],
      ['password-in-code', 'PASSWORD', V],
    ];
    const withTyped = getBuiltinPatternDocEntries().filter(e => e.typedRegexSource !== undefined);
    expect(withTyped.map(e => e.id).sort()).toEqual(samples.map(([id]) => id).sort());

    for (const [id, name, value] of samples) {
      const hit = (between: string): boolean => typedPatternHits(`${name}${between}"${value}"`).includes(id);
      const wide = (width: number): string => `:${' '.repeat(width - 1)}T=`;
      expect([id, hit(wide(40)), hit(wide(41))]).toEqual([id, true, false]);
      expect([id, hit(' string = '), hit('\n string = ')]).toEqual([id, true, false]);
      expect([id, hit(': T ='), hit(': T =\n'), hit(': T = \r\n\t'), hit(' string =\n')]).toEqual([
        id,
        true,
        true,
        true,
        true,
      ]);
      expect([id, hit('\n: T ='), hit(':\nT ='), hit(': T\n='), hit(': T =\n\n'), hit(' string\n=')]).toEqual([
        id,
        false,
        false,
        false,
        false,
        false,
      ]);
    }
  });

  // --- Cost ---------------------------------------------------------------
  //
  // Measured as growth, not against a wall clock: the same shape at N and 4N,
  // best of three after a warm-up. Linear is a ratio of about 4 and quadratic
  // about 16. The floor keeps a run too short to time from inflating the ratio.

  const growth = (make: (size: number) => string, size: number): number => {
    const small = make(size);
    const large = make(size * 4);
    const best = (input: string): number => {
      let ms = Infinity;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        scanner.scanContent(input);
        ms = Math.min(ms, performance.now() - t0);
      }
      return ms;
    };
    scanner.scanContent(small);
    return best(large) / Math.max(best(small), 1);
  };

  it('grows linearly on annotation characters after each of many key names', () => {
    const unit = `secret: ${"a &'b ".repeat(10)} `;
    const make = (size: number): string => unit.repeat(Math.floor(size / unit.length));
    expect(growth(make, 200_000)).toBeLessThan(8);
  }, 30_000);

  it('grows linearly on a key name followed by a long run of spaces', () => {
    // Guards the lookbehind in the Go alternative: written as its own
    // whitespace repeat it sits next to the one before it and goes quadratic.
    // Many runs of a moderate length rather than one long run: the scan then
    // takes long enough to time, and a quadratic pattern still ends.
    expect(growth(size => `secret${' '.repeat(size)}x; `.repeat(5_000), 500)).toBeLessThan(8);
  }, 120_000);

  it('grows linearly on long runs of spaces around the line break and after a quoted token', () => {
    const make = (size: number): string => {
      const run = ' '.repeat(size);
      return `secret: T =${run}\n${run}x; secret: T =${run}\n${run}"${'k'.repeat(30)}"${run}x; `.repeat(1_000);
    };
    expect(growth(make, 500)).toBeLessThan(8);
  }, 120_000);
});
