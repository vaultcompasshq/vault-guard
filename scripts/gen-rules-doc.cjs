'use strict';

/**
 * Regenerates docs/RULES.md from the built core package (single source of truth).
 * Run after `pnpm build` (or at least `pnpm --filter @vaultcompass/vault-guard-core build`).
 */

const fs = require('fs');
const path = require('path');

const coreIndex = path.join(__dirname, '..', 'packages', 'core', 'dist', 'index.js');

function escapeMdCell(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function main() {
  if (!fs.existsSync(coreIndex)) {
    console.error(
      `Missing ${coreIndex}. Run \`pnpm build\` (or core build) before generating RULES.md.`,
    );
    process.exit(1);
  }

  const { getBuiltinPatternDocEntries } = require(coreIndex);
  const entries = getBuiltinPatternDocEntries();

  const lines = [];
  lines.push('# Built-in secret patterns');
  lines.push('');
  lines.push(
    'Generated from `BUILTIN_PATTERNS` in `packages/core/src/scanners/secret-scanner.ts`.',
  );
  lines.push('Run `pnpm build && node scripts/gen-rules-doc.cjs` after touching that map.',
  );
  lines.push('Do not hand-edit this file; CI rejects drift (see `.github/workflows/ci.yml`).');
  lines.push('');
  lines.push('## Pattern selection');
  lines.push('');
  lines.push(
    'The built-in set is deliberately narrow. Each entry either matches a structured token shape ' +
      '(`sk-`, `AKIA…`, `xox[baprs]-…`, `gh[pousor]_…`) or anchors a generic shape to a keyword ' +
      'context (`api_key=`, `password=`, `Bearer …`).',
  );
  lines.push('');
  lines.push(
    'Unanchored generic patterns (raw 32-char hex, MD5/SHA1 shapes, base64 blobs) are intentionally ' +
      'absent; they generate too many false positives on legitimate hashes, hex colors, and asset ' +
      'fingerprints to be useful as a default.',
  );
  lines.push('');
  lines.push('## Entropy gate');
  lines.push('');
  lines.push(
    'Patterns with a `Min entropy` value drop matches whose Shannon entropy falls below the threshold. ' +
      'This is what stops `password = "password123"` from being flagged as a `password-in-code` hit, ' +
      'and what keeps `api_key = "REPLACE_ME_BEFORE_PROD"` from setting off `api-key-generic`. ' +
      'Patterns without an entropy threshold are structured enough that the regex itself is the gate.',
  );
  lines.push('');
  lines.push('## Sequential-run gate');
  lines.push('');
  // The example values are assembled from fragments for the same reason
  // bench/generate-fixtures.cjs does it: a contiguous alphabet run under a real
  // vendor prefix matches this scanner's own rules, and a committed copy would
  // be flagged by the pre-commit hook. Joined, they read normally in RULES.md.
  //
  // The two vendor examples are additionally cut short with an ellipsis. The
  // fragments keep the literal out of THIS file, but RULES.md is generated and
  // committed, so a complete provider-key shape would simply land in git
  // history there instead and trip push protection on the way up. Ending the
  // example early keeps the point without ever writing a whole key shape.
  const RUN_EXAMPLE = ['abcdefghijklm', 'nopqrstuvwxyz', '0123456789'].join('');
  const GH_RUN_EXAMPLE = ['gh', 'p_', 'abcdefghij'].join('') + '…';
  const AWS_RUN_EXAMPLE = ['AK', 'IA', 'ABCDEFGH'].join('') + '…';
  lines.push(
    'Shannon entropy counts how often each character occurs and throws the order away. A strict ' +
      'alphabet run uses every character exactly once, which is the flattest frequency distribution ' +
      `there is, so \`api_key = "${RUN_EXAMPLE}"\` scores at the top of the range ` +
      'and walks straight through the entropy gate. No threshold fixes that: order is the signal, and ' +
      'entropy does not look at order.',
  );
  lines.push('');
  lines.push(
    'A separate check runs ahead of the entropy gate and drops any value where at least 75% of the ' +
      'characters sit inside runs of three or more consecutive code points, ascending or descending. ' +
      'That covers `abcdef…`, `zyxwvu…`, and the same short run repeated. A value that is half run and ' +
      'half random scores 50% and survives, because a real credential can contain an incidental run. ' +
      'Values shorter than 12 characters are never checked: at that length coverage says nothing, ' +
      'since a four-character value is trivially "all run".',
  );
  lines.push('');
  lines.push(
    'Unlike the entropy gate this one applies to vendor-anchored patterns too, which have no entropy ' +
      `threshold of their own, and that is where it earns its keep, since \`${GH_RUN_EXAMPLE}\` and ` +
      `\`${AWS_RUN_EXAMPLE}\` are how a fake key gets typed by hand. It is safe there for the same ` +
      'reason it is useful: a real provider key comes from a random source and cannot be the alphabet. ' +
      'The fixed vendor prefix counts toward the length but is not itself a run, which is why the ' +
      'threshold sits at 75% rather than higher: `AKIA` plus a 16-character run is only 80% covered.',
  );
  lines.push('');
  lines.push(
    'That safety argument holds only for machine-issued credentials. For anything a person types, a ' +
      'run is a WEAK secret rather than a fake one, and suppressing it destroys the finding instead of ' +
      'demoting it. Rules whose value is human-chosen are therefore exempt from this check and are ' +
      'gated by entropy alone: `password-in-code`, and the four connection-string rules ' +
      '(`postgresql-url`, `mysql-url`, `mongodb-url`, `redis-url`), whose secret is the password ' +
      'component of the DSN. `password-in-code` matters most here, because its minimum capture is 12 ' +
      'characters, the same as this check\'s minimum value length, so an ordinary weak password sat ' +
      'exactly on the boundary.',
  );
  lines.push('');
  // Written by hand from packages/core/src/utils/placeholder-phrase.ts; update it when that changes.
  lines.push('## Values that say they are not a credential');
  lines.push('');
  lines.push(
    'A finding of `api-key-generic` or `secret-generic` is reported at `low` instead of its own severity when ' +
      'its value says in words that it is not a credential and the conditions below hold, for example `leave-blank-this-key-is-not-needed` or ' +
      '`stated-openly-not-a-credential`. A finding lowered this way stays in every report, with a `demotion` record whose reason is ' +
      '`placeholder-phrase`. The phrases are a closed list, `PLACEHOLDER_PHRASES` in ' +
      '`packages/core/src/utils/placeholder-phrase.ts` (`not a credential`, `not an api key`, `api key not needed`, ' +
      '`this key is not needed` and the like), and nothing in a repository changes it. A severity of `critical` or ' +
      '`medium` set for one of the two rules in `severity_overrides` is lowered to `low` as well, so `--fail-on low` ' +
      '(or `"fail_on": "low"`) is the way to block on these values.',
  );
  lines.push('');
  lines.push(
    'This applies only to a match the rule would otherwise report. A value that an earlier check drops is still ' +
      'dropped, with no finding at any severity:',
  );
  lines.push('');
  lines.push(
    '- `not-a-real`, joined by hyphens and in any case, is a placeholder marker (`STANDARD_MARKERS` in ' +
      '`packages/core/src/utils/placeholder.ts`). So the four phrases that begin with `not a real` (credential, key, ' +
      'token, api key) are not reported in hyphen form: `not-a-real-key-published-by-me` only adds one to ' +
      '`run.placeholder_skips`. Joined by underscores, in quotes or not, `not_a_real_key_published_by_me` is reported at ' +
      '`low`. The other 17 phrases are not markers in either form.',
  );
  lines.push(
    '- A value that holds a marker in its other words (`demo`, `test`, `sample` and the rest of `AGGRESSIVE_MARKERS` ' +
      'and `STANDARD_MARKERS`) is a placeholder skip too.',
  );
  lines.push(
    '- A value that is not in quotes and is joined by underscores only can read as the name of a variable: ' +
      '`API_KEY=no_api_key_needed_published_by_me` is not reported and not counted. A single letter in it, as in ' +
      '`not_a_credential_published_by_me`, prevents that reading.',
  );
  lines.push('- A value below the entropy threshold is not reported and not counted.');
  lines.push('');
  lines.push(
    'Beside the phrase the value may hold at most three other words, of at most 24 letters together. Every word, ' +
      'split on `-` and `_`, is ASCII letters with at most a leading capital, under 20 of them, with a vowel (`y` ' +
      'counts) and no run of five consonants; a single letter has to be `a` or `i`. A digit, a capital inside a word ' +
      'or any other character keeps the severity. These are checks of shape, not of meaning: a value that meets all ' +
      'of them is lowered whatever its other words are. A value with no listed phrase keeps its severity even when ' +
      'it is only ordinary words, because a passphrase a person picks looks the same.',
  );
  lines.push('');
  lines.push(
    'The assignment also has to stand alone, or the severity is kept. Key and value are on one line; after the value ' +
      '(and its closing quote) the line holds only whitespace and the characters `,` `;` `)` `]` `}`, so no comment ' +
      'and no second field; the next line that is not blank or a line comment does not start with a string (a ' +
      'prefixed one included), `/*` or one ' +
      'of `+ . & | \\ % ? < ^ , ;`, is not indented deeper than the line of the key or with other whitespace, and does not start with `-` at its ' +
      'indentation; and the line before, blank and comment lines aside, does not end in one of ' +
      '`\\ + - * / % & | ^ < > = ? . ~ !`. At most 20 blank and comment lines are passed over on either side, and a ' +
      'comment line passed over above may not end in a backslash. A field of a JSON object with another field on the ' +
      'next line is therefore not lowered, because that line starts with a string.',
  );
  lines.push('');
  lines.push(
    'These are the only checks on the lines around the value. A next line that goes on with the expression in another ' +
      'way is not seen: when it starts with a closing bracket (`) + "..."`), or with a word (`or "..."`), and is not ' +
      'indented deeper than the key, the value is lowered.',
  );
  lines.push('');
  // Written by hand from isNonSecretConnectionString and isPlaceholderSecret in
  // packages/core/src/utils/placeholder.ts; update it when those change.
  lines.push('## Connection strings that are not reported');
  lines.push('');
  lines.push(
    'The four connection-string rules skip a URL that looks like a sample rather than a deployment. ' +
      '`packages/core/src/utils/placeholder.ts` holds two marker lists, and they apply to different ' +
      'parts of the URL:',
  );
  lines.push('');
  lines.push(
    '- the STANDARD list (`example`, `dummy`, `placeholder`, `changeme`, `redacted`, `your_token`, ' +
      '`replace_me` and the rest of `STANDARD_MARKERS`) is checked against the WHOLE URL match, so a ' +
      'marker in the user, password, host, database name, query or fragment skips it. The match is the ' +
      'URL alone: it ends at the first quote, comma, semicolon or other delimiter after the path, and ' +
      'it cannot begin before the credential\'s own scheme (its user part cannot hold a slash or a ' +
      'quote, and its password part cannot begin with `//` or hold a double quote, a backtick or `://`), so neither the ' +
      'next JSON key or env entry nor a credential-less URL earlier on the line is part of it;',
  );
  lines.push(
    '- the AGGRESSIVE list (`test`, `secret`, `password`, `demo`, `sample`, `fake`, `mock`, `qwerty`, ' +
      '`your_` and the rest of `AGGRESSIVE_MARKERS`) is checked against the PASSWORD only, as a ' +
      'substring, case-insensitive. A marker in the user, host or database name does not skip the URL.',
  );
  lines.push('');
  lines.push('A URL is also skipped when:');
  lines.push('');
  lines.push(
    '- its host is local or reserved: `localhost`, `127.0.0.1`, `0.0.0.0`, `::1`, ' +
      '`host.docker.internal`, a host ending in `.local`, `.localhost`, `.test`, `.example` or ' +
      '`.invalid`, or a bare host with no dot (a docker-compose service name such as `db`);',
  );
  lines.push(
    '- its password is a known default (`postgres`, `admin`, `root` and the rest of ' +
      '`PLACEHOLDER_PASSWORDS`), the same as the user name, an all-caps name such as `DBPASS`, one ' +
      'starting with `$`, `<` or `{`, or eight or more characters drawn from at most two distinct ' +
      'characters.',
  );
  lines.push('');
  lines.push(
    'Examples, each on a host that is not local (`db.internal.acme-corp.net`) and with a password ' +
      'that has none of the above, unless the example says otherwise:',
  );
  lines.push('');
  lines.push(
    '- `postgres://admin:<password>@db.internal.example.net:5432/prod`: skipped, `example` (standard) ' +
      'in the host. The same holds for a database named `example_db` on the acme-corp host, a user ' +
      'named `dummy`, or a database named `prod_your_tokens`.',
  );
  lines.push(
    '- A password such as `Xk9vSecretLmR7wTp4N` or `Xk9vQz2Lm7Test4N` on the acme-corp host: skipped, ' +
      'because the password contains `secret` or `test` (aggressive).',
  );
  lines.push(
    '- User `testuser` and database `demo` on the acme-corp host, with a password that has no marker: ' +
      'reported. The aggressive list does not look outside the password.',
  );
  lines.push('');
  lines.push(
    'This is a known gap, not a design goal: a real URL whose user, host, database name, query or fragment ' +
      'contains a standard marker, or whose password contains any marker from either list, is not ' +
      'reported. To see the rules fire while testing, use a non-local host with no marker in it and a ' +
      'random password with no marker in it.',
  );
  lines.push('');
  // Written by hand from the four connection-string regexes in
  // packages/core/src/scanners/secret-scanner.ts; update it when they change.
  lines.push('## Connection strings the rules do not match');
  lines.push('');
  lines.push(
    'These shapes hold a real credential but are not reported by the four connection-string rules. Each is a ' +
      'false negative the rules accept, not a sample-value skip:',
  );
  lines.push('');
  lines.push(
    '- a raw double quote or backtick in the password (neither is legal unencoded in a URL; percent-encoded, ' +
      '`%22` or `%60`, is reported). A single quote in the password is reported;',
  );
  lines.push('- a single quote, double quote, backtick or slash in the user part;');
  lines.push(
    '- an empty user part (`redis://:password@host:6379`, `postgres://:password@host/db`), the usual shape of a ' +
      'redis AUTH password with no ACL user;',
  );
  lines.push('- a userinfo with no colon, the password alone (`redis://password@host:6379`);');
  lines.push('- a password that begins with `//`;');
  lines.push('- an IPv6 host in brackets, such as `@[2001:db8::1]:5432`;');
  lines.push(
    '- a JDBC URL whose credential is in the query string (`jdbc:postgresql://host/db?user=app&password=...`); a JDBC ' +
      'URL with `user:password@` in it is reported;',
  );
  lines.push('- a scheme-relative URL with no scheme (`//user:password@host`).');
  lines.push('');
  lines.push(
    'The scheme is matched in any case (`POSTGRES://` and `Postgres://` are reported), and a redis URL is reported ' +
      'with or without a port.',
  );
  lines.push('');
  lines.push(
    'A false positive the rules accept: because a password may hold a single quote, a credential-less URL inside a ' +
      'single-quoted value can be joined to an at sign in a later single-quoted value on the same line and reported ' +
      "(for example `{'url':'redis://cache:6379','owner':'ops@host'}`).",
  );
  lines.push('');
  lines.push('## Patterns');
  lines.push('');
  lines.push('| ID | Severity | Min entropy | Regex flags | Regex source |');
  lines.push('| --- | --- | --- | --- | --- |');

  for (const e of entries) {
    const entropy = e.minEntropy !== undefined ? String(e.minEntropy) : '-';
    // A regex source that itself contains a backtick needs a double-backtick
    // code span, padded with spaces, or the table cell renders broken.
    const source = escapeMdCell(e.regexSource);
    const sourceCell = source.includes('`') ? `\`\` ${source} \`\`` : `\`${source}\``;
    lines.push(
      `| \`${escapeMdCell(e.id)}\` | ${escapeMdCell(e.severity)} | ${escapeMdCell(entropy)} | \`${escapeMdCell(e.regexFlags || '')}\` | ${sourceCell} |`,
    );
  }
  lines.push('');
  lines.push('## Typed assignments');
  lines.push('');
  lines.push(
    'The rules below also read an assignment with a type written between the name and the value, such as ' +
      '`const API_KEY: &str = "..."` or `var apiKey string = "..."`. Each has a second pattern for it, with the same ' +
      'flags, severity, entropy gate and value filters as its row above. The name, the type and the equals sign have to be ' +
      'on one line; the value is on that line, or on the next one if that line starts with its quote and no colon ' +
      'follows the closing one. The type may be at most 40 characters with no comma, colon, semicolon, parenthesis, brace, equals sign or double quote in it; a single quote counts only as the start of a Rust ' +
      'lifetime (`&\'static str`).',
  );
  lines.push('');
  lines.push(
    'A match of a second pattern is reported only where it overlaps no finding of any first pattern, so it adds findings ' +
      'and never moves, replaces or groups one. It is also dropped where the same rule\'s first pattern matched its value, ' +
      'so a value that a filter declined there is not judged a second time. A finding from a second pattern is listed on ' +
      'its own and never joins a display group. A baseline entry for it is bound to its source line like an entry for any ' +
      'other rule that matches a value, and to both lines when the value starts on the next one. An `api-key-generic` or ' +
      '`secret-generic` finding from a second pattern is lowered to `low` under the conditions in "Values that say they are ' +
      'not a credential" above.',
  );
  lines.push('');
  lines.push('| ID | Regex source |');
  lines.push('| --- | --- |');
  for (const e of entries) {
    if (e.typedRegexSource === undefined) continue;
    lines.push(`| \`${escapeMdCell(e.id)}\` | \`${escapeMdCell(e.typedRegexSource)}\` |`);
  }
  lines.push('');

  const outPath = path.join(__dirname, '..', 'docs', 'RULES.md');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
}

main();
