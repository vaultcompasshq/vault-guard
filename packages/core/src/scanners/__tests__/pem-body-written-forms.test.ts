import { createPrivateKey, createPublicKey } from 'crypto';
import { isPemHeaderWithoutBody } from '../../utils/placeholder';
import { pemWrittenFormWork } from '../../utils/pem-written-forms';
import { contentFingerprintForMatch, fingerprintForMatch } from '../../match-fingerprint';
import { SecretScanner } from '../secret-scanner';
import { derTlv, ecExplicitBody, ecP256Body, ed25519Body, ed448Body, randomBody, rsaBody, testBytes } from './pem-test-bodies';

/**
 * Issue 313: keys written out line by line in the shapes 1.15.4 listed as still
 * missed. Every key is built from the SHA-256 chain in `pem-test-bodies.ts`.
 */

const scanner = new SecretScanner({});
const severity = (text: string): string | undefined => scanner.scanContent(text, { filePath: '/r/x.txt' }).find(m => m.type === 'ssh-private-key')?.severity;
const reported = (text: string): boolean => severity(text) !== undefined;
const fold = (s: string, n: number): string[] => s.match(new RegExp(`.{1,${n}}`, 'g')) ?? [];

const HDR = (label: string): string => `-----BEGIN ${label}PRIVATE KEY-----`;
const FTR = (label: string): string => `-----END ${label}PRIVATE KEY-----`;
const armor = (label: string, lines: string[], footer: boolean): string[] => [HDR(label), ...lines, ...(footer ? [FTR(label)] : [])];
type Form = (label: string, lines: string[], footer: boolean) => string;

const plain: Form = (label, lines, footer) => armor(label, lines, footer).join('\n') + '\n';
const comment = (leader: string): Form => (label, lines, footer) => [...armor(label, lines, footer).map(l => `${leader}${l}`), 'const next = 1;'].join('\n') + '\n';
const echo = (quote: string, target: string, flag = ''): Form => (label, lines, footer) =>
  ['#!/bin/sh', ...armor(label, lines, footer).map((l, i) => `echo ${flag}${quote}${l}${quote} ${i === 0 ? '>' : '>>'} ${target}`), 'chmod 600 key'].join('\n') + '\n';
const block: Form = (label, lines, footer) => ['/**', ...armor(label, lines, footer).map(l => ` * ${l}`), ' */', 'const next = 1;'].join('\n') + '\n';
const entity = (reference: string, open: string, close: string): Form => (label, lines, footer) => `${open}${armor(label, lines, footer).join(reference)}${close}\n`;
const jsonArray: Form = (label, lines, footer) => [`["${HDR(label)}",`, ...lines.map(l => `  "${l}",`), footer ? `  "${FTR(label)}"]` : '  ""]'].join('\n') + '\n';
const concatenation: Form = (label, lines, footer) => [`const k = "${HDR(label)}\\n" +`, ...lines.map(l => `  "${l}\\n" +`), footer ? `  "${FTR(label)}\\n";` : '  "";'].join('\n') + '\n';
const bareConcatenation: Form = (label, lines, footer) => [`const k = '${HDR(label)}' +`, ...lines.map(l => `  '${l}' +`), footer ? `  '${FTR(label)}';` : "  '';"].join('\n') + '\n';

const sshString = (b: Buffer): Buffer => Buffer.concat([Buffer.from([0, 0, b.length >> 8, b.length & 0xff]), b]);
function opensshBody(encrypted: boolean): string {
  const pub = testBytes(32, 'issue-313-ssh-public');
  const publicBlob = Buffer.concat([sshString(Buffer.from('ssh-ed25519')), sshString(pub)]);
  const check = testBytes(4, 'issue-313-ssh-check');
  const inner = Buffer.concat([check, check, publicBlob, sshString(Buffer.concat([testBytes(32, 'issue-313-ssh-secret'), pub])), sshString(Buffer.from('user@host'))]);
  const padded = Buffer.concat([inner, Buffer.from(Array.from({ length: (8 - (inner.length % 8)) % 8 }, (_, i) => i + 1))]);
  const name = (s: string): Buffer => sshString(Buffer.from(s));
  return Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    ...(encrypted ? [name('aes256-ctr'), name('bcrypt'), sshString(Buffer.concat([sshString(testBytes(16, 'issue-313-ssh-salt')), Buffer.from([0, 0, 0, 24])]))] : [name('none'), name('none'), name('')]),
    Buffer.from([0, 0, 0, 1]),
    sshString(publicBlob),
    sshString(encrypted ? testBytes(144, 'issue-313-ssh-sealed') : padded),
  ]).toString('base64');
}
/** An `EncryptedPrivateKeyInfo`: a PBES2 algorithm with made-up parameters and `n` bytes of ciphertext. */
const encryptedBody = (n: number): string =>
  derTlv(0x30, Buffer.concat([derTlv(0x30, Buffer.concat([Buffer.from('06092a864886f70d01050d', 'hex'), derTlv(0x30, testBytes(60, 'issue-313-pbes2'))])), derTlv(0x04, testBytes(n, 'issue-313-sealed'))])).toString('base64');
const pkcs8Key = (b64: string): ReturnType<typeof createPrivateKey> => createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' });
const RSA = rsaBody(1);

const KEYS: Array<[string, string, string]> = [
  ['RSA 2048 PKCS8', '', RSA],
  ['RSA 2048 PKCS1', 'RSA ', pkcs8Key(RSA).export({ type: 'pkcs1', format: 'der' }).toString('base64')],
  ['EC P-256 PKCS8', '', ecP256Body(1)],
  ['EC P-256 SEC1', 'EC ', pkcs8Key(ecP256Body(1)).export({ type: 'sec1', format: 'der' }).toString('base64')],
  ['EC P-256 explicit SEC1', 'EC ', ecExplicitBody(1, 'prime256v1', 'sec1')],
  ['EC P-256 explicit PKCS8', '', ecExplicitBody(1, 'prime256v1', 'pkcs8')],
  ['EC secp256k1 explicit SEC1', 'EC ', ecExplicitBody(1, 'secp256k1', 'sec1')],
  ['EC P-521 explicit PKCS8', '', ecExplicitBody(1, 'secp521r1', 'pkcs8')],
  ['Ed25519', '', ed25519Body(1)],
  ['Ed448', '', ed448Body(1)],
  ['encrypted PKCS8', 'ENCRYPTED ', encryptedBody(64)],
  ['OpenSSH', 'OPENSSH ', opensshBody(false)],
  ['encrypted OpenSSH', 'OPENSSH ', opensshBody(true)],
];

const FORMS: Array<[string, Form]> = [
  ['a // leader with no space', comment('//')],
  ['a // leader with no space, indented', comment('    //')],
  ['a // leader with a space', comment('// ')],
  ['a # leader', comment('# ')],
  ['echo "..." >> file', echo('"', 'key.pem')],
  ["echo '...' >> /path/file", echo("'", '/etc/ssl/app.key')],
  ['echo ... >> file, unquoted', echo('', 'key.pem')],
  ['echo -e "..." >> "$FILE"', echo('"', '"$KEY_FILE"', '-e ')],
  ['a /* * */ block', block],
  ['&#10; in an attribute', entity('&#10;', '<add key="k" value="', '" />')],
  ['&#xD;&#xA; in an element', entity('&#xD;&#xA;', '<key>', '</key>')],
  ['a JSON array of lines', jsonArray],
  ['a concatenation with \\n escapes', concatenation],
  ['a concatenation without escapes', bareConcatenation],
];

describe('issue 313: a key written out line by line is reported as the same key is in its plain form', () => {
  it.each(FORMS)('%s: every key type, widths 8 to 40, 64 and 76, with a footer; 14 and up without one', (_form, make) => {
    const wrong: string[] = [];
    for (const [name, label, b64] of KEYS) {
      for (const w of [...Array.from({ length: 33 }, (_, i) => i + 8), 64, 76]) {
        for (const footer of w >= 14 ? [true, false] : [true]) {
          const want = severity(plain(label, fold(b64, w), footer));
          const got = severity(make(label, fold(b64, w), footer));
          if (want !== 'critical' || got !== want) wrong.push(`${name} at ${w}${footer ? '' : ' without a footer'}: plain ${want}, written ${got}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('CRLF line ends change nothing', () => {
    for (const [, make] of FORMS) expect(reported(make('EC ', fold(ecExplicitBody(1, 'prime256v1', 'sec1'), 16), true).replace(/\n/g, '\r\n'))).toBe(true);
  });

  it('a legacy encrypted key written out by echo lines, its RFC 1421 lines included', () => {
    const body = testBytes(608, 'issue-313-legacy').toString('base64');
    const head = ['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF', ''];
    for (const w of [16, 32, 64]) for (const quote of ['"', '']) expect(reported(echo(quote, 'key.pem')('RSA ', [...head, ...fold(body, w)], true))).toBe(true);
    // Without those lines nothing says what the bytes are.
    expect(reported(echo('"', 'key.pem')('RSA ', fold(body, 64), true))).toBe(false);
  });
});

describe('issue 313: a last line of one character is part of the body', () => {
  /** An Ed25519 key whose base64 ends in `last`: the last six bits of the seed are free. */
  const ed25519Ending = (last: string): string => ed25519Body(7).slice(0, -1) + last;
  it.each(['b', 'r', 'u', 'f', 'B', 'F', '+', '/', 'x'])('an Ed25519 key folded at 9 and 21 columns that ends in %s', last => {
    const missed: string[] = [];
    for (const w of [9, 21]) {
      const lines = fold(ed25519Ending(last), w);
      expect(lines[lines.length - 1]).toBe(last);
      for (const [form, make] of FORMS) for (const footer of w === 21 ? [true, false] : [true]) if (!reported(make('', lines, footer))) missed.push(`${form} at ${w}, footer ${footer}`);
    }
    expect(missed).toEqual([]);
  });

  /** An explicit P-256 SEC1 key whose base64 ends in a line of only `/` and then `last`, at 9 columns: its public key is sized and ended to fit (the check reads its shape, not the point). */
  function explicitEnding(last: string): string {
    const whole = Buffer.from(ecExplicitBody(1, 'prime256v1', 'sec1'), 'base64');
    // Version, scalar and [0] parameters: everything between the outer header and the 70 bytes of [1].
    const head = whole.subarray(4, whole.length - 70);
    for (let n = 40; n < 80; n++) {
      const point = Buffer.concat([Buffer.from([0]), testBytes(n, 'issue-313-point'), Buffer.from('/////////' + '/'.repeat(2) + last, 'base64')]);
      const b64 = derTlv(0x30, Buffer.concat([head, derTlv(0xa1, derTlv(0x03, point))])).toString('base64');
      if (!b64.endsWith('=') && b64.length % 9 === 1) return b64;
    }
    throw new Error('no size fits');
  }
  it.each(['+', '/', 'b'])('an explicit EC key whose last line is %s after a line of only /', last => {
    const lines = fold(explicitEnding(last), 9);
    expect(lines.slice(-2)).toEqual(['/////////', last]);
    expect(reported(plain('EC ', lines, true))).toBe(true);
    expect(FORMS.filter(([, make]) => !reported(make('EC ', lines, true))).map(([form]) => form)).toEqual([]);
  });
});

describe('issue 313: the same syntax around something that is not a private key stays silent', () => {
  const spki = (b64: string): string => createPublicKey(pkcs8Key(b64)).export({ type: 'spki', format: 'der' }).toString('base64');
  /** The shape of an X.509 certificate: a signed SEQUENCE around a public key. */
  const certificate = derTlv(0x30, Buffer.concat([derTlv(0x30, Buffer.concat([derTlv(0x02, testBytes(16, 'issue-313-serial')), Buffer.from(spki(RSA), 'base64')])), derTlv(0x30, Buffer.from('06092a864886f70d01010b0500', 'hex')), derTlv(0x03, testBytes(257, 'issue-313-signature'))])).toString('base64');
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), testBytes(500, 'issue-313-png')]).toString('base64');
  const key = ed25519Body(3);
  const H = HDR('');
  const F = FTR('');
  const sha256 = (i: number): string => testBytes(32, `issue-313-hash-${i}`).toString('hex');

  const NOT_KEYS: Array<[string, string]> = [
    ['a public key', spki(RSA)],
    ['a certificate', certificate],
    ['an image', png],
    ['random bytes', randomBody(400, 313)],
    ['a key cut short by four characters', key.slice(0, -4)],
    ['a key with four characters added', `${RSA}AAAA`],
  ];
  it.each(NOT_KEYS)('%s under a private key label, in echo lines at 16, 32, 64 and 76 columns', (_name, b64) => {
    for (const w of [16, 32, 64, 76]) for (const footer of [true, false]) expect(reported(echo('"', 'key.pem')('', fold(b64, w), footer))).toBe(false);
  });

  it.each([
    ['a data URI in a // comment', `//${H}\n//data:image/png;base64,${png}\n`],
    ['a source map in a // comment', `//${H}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from('{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}').toString('base64')}\n`],
    ['a source map file in a //# comment', `// ${H}\n//# sourceMappingURL=index.min.js.map\n`],
    ['a minified bundle line after a label', `var a="${H}",b=function(t){return t.split("//").map(function(e){return e.trim()})};//${'a'.repeat(30)}\n`],
    ['hex digests in // comments', `//${H}\n${Array.from({ length: 6 }, (_, i) => `//${sha256(i)}`).join('\n')}\n`],
    ['hex digests in # comments', `# ${H}\n${Array.from({ length: 6 }, (_, i) => `# ${sha256(i)}  file${i}.tgz`).join('\n')}\n`],
    ['integrity values in // comments', `//${H}\n${Array.from({ length: 4 }, (_, i) => `//sha512-${testBytes(64, `issue-313-sri-${i}`).toString('base64')}`).join('\n')}\n`],
    ['prose in // comments', `//${H}\n//paste your private key here, one line at a time\n//${F}\n`],
    ['words in // comments', `//${H}\n//PasteYourPrivateKeyHere\n//OnTheseLines\n//${F}\n`],
    ['an excerpt in // comments', `//${H}\n${fold(RSA, 32).slice(0, 2).map(l => `//${l}`).join('\n')}\n//...\n//${F}\n`],
    ['a certificate in // comments after a mention of the label', `// ${H} is what a key file opens with\n//-----BEGIN CERTIFICATE-----\n${fold(certificate, 32).map(l => `//${l}`).join('\n')}\n//-----END CERTIFICATE-----\n`],
    ['echo of a shell variable', `echo "${H}" > key.pem\necho "$PRIVATE_KEY" >> key.pem\necho "${F}" >> key.pem\n`],
    ['echo of instructions', `echo "${H}" > key.pem\necho "paste the key here" >> key.pem\necho "${F}" >> key.pem\n`],
    ['echo of other settings after the label', `echo "${H}" >> notes.txt\necho "export PATH=/usr/local/bin" >> ~/.profile\necho "alias ll=ls" >> ~/.profile\n`],
    ['echo of digests after the label', `echo "${H}" > sums.txt\n${Array.from({ length: 5 }, (_, i) => `echo "${sha256(i)}" >> sums.txt`).join('\n')}\n`],
    ['echo of a certificate after a check for the label', `grep -q "${H}" key.pem\n${['-----BEGIN CERTIFICATE-----', ...fold(certificate, 64), '-----END CERTIFICATE-----'].map(l => `echo "${l}" >> cert.pem`).join('\n')}\n`],
    ['echo of an excerpt', echo('"', 'key.pem')('RSA ', [...fold(RSA, 64).slice(0, 2), '...'], true)],
    ['a license in a block comment', `/**\n * ${H}\n * Permission is hereby granted, free of charge, to any person\n * obtaining a copy of this software and associated files\n */\n`],
    ['one word a line in a block comment', `/**\n * ${H}\n * Permission\n * Granted\n * Hereby\n * Software\n * WithoutRestriction\n */\nmodule.exports = 1;\n`],
    ['a block comment excerpt', `/**\n * ${H}\n${fold(key, 32).map(l => ` * ${l}`).join('\n').slice(0, -8)}...\n */\n`],
    ['HTML text with &#10;', `<textarea placeholder="${H}&#10;Paste your key here&#10;on several lines"></textarea>\n`],
    ['a public key joined by &#10;', `<textarea title="${H}&#10;${fold(spki(ecP256Body(1)), 32).slice(0, 2).join('&#10;')}"></textarea>\n`],
    ['an excerpt joined by &#10;', `<textarea placeholder="${H}&#10;MIIEvQIBADANBgkqhkiG9w0BAQEFAASC&#10;..."></textarea>\n`],
    ['a label before a list of names', `const LABEL = "${H}";\nconst names = [\n  "Ed25519PrivateKey",\n  "RsaPrivateKey2048",\n  "EcPrivateKeyP256",\n];\n`],
    ['a list of names that starts with the label', `[\n  "${H}",\n  "Ed25519PrivateKey",\n  "RsaPrivateKey2048",\n  "EcPrivateKeyP256",\n  "EcPrivateKeyP384"\n]\n`],
  ])('%s', (_name, text) => {
    expect(reported(text)).toBe(false);
  });

  it('a body that would be silent in its plain form is silent written out', () => {
    // Bodies of the right structure that the plain form declines as filler, and random bodies: no form reports one the plain form does not.
    const bodies: Array<[string, string]> = [
      ['', Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x41)]).toString('base64')],
      ['', Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32)]).toString('base64')],
      ['ENCRYPTED ', derTlv(0x30, Buffer.concat([derTlv(0x30, Buffer.from('06092a864886f70d01050d', 'hex')), derTlv(0x04, Buffer.alloc(200, 0x5a))])).toString('base64')],
      ['', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC' + 'x'.repeat(200)],
    ];
    const extra: string[] = [];
    let silent = 0;
    for (const [label, b64] of bodies) {
      for (const w of [14, 16, 24, 32, 39]) {
        for (const footer of [true, false]) {
          if (reported(plain(label, fold(b64, w), footer))) continue;
          silent++;
          for (const [form, make] of FORMS) if (reported(make(label, fold(b64, w), footer))) extra.push(`${form} at ${w}`);
        }
      }
    }
    expect(silent).toBe(40);
    expect(extra).toEqual([]);
  });
});

describe('issue 313: a guard of the written-out reading, each pinned alone', () => {
  const echoed = echo('"', 'key.pem');

  it('the structure has to be the one the label names', () => {
    // One complete key of each kind, under each label that names a structure.
    const kinds: Array<[string, string]> = [
      ['', RSA],
      ['RSA ', KEYS[1][2]],
      ['EC ', KEYS[3][2]],
      ['ENCRYPTED ', encryptedBody(64)],
      ['OPENSSH ', opensshBody(false)],
    ];
    const got: string[] = [];
    for (const [label] of kinds) for (const [own, b64] of kinds) if (reported(echoed(label, fold(b64, 16), true))) got.push(`${label}holds ${own}`);
    expect(got).toEqual(kinds.map(([label]) => `${label}holds ${label}`));
  });

  it('cipher blocks need both the Proc-Type and the DEK-Info line', () => {
    const lines = fold(testBytes(608, 'issue-313-legacy').toString('base64'), 32);
    const procType = 'Proc-Type: 4,ENCRYPTED';
    const dekInfo = 'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF';
    expect(reported(echoed('RSA ', [procType, dekInfo, ...lines], true))).toBe(true);
    expect(reported(echoed('RSA ', [procType, ...lines], true))).toBe(false);
    expect(reported(echoed('RSA ', [dekInfo, ...lines], true))).toBe(false);
  });

  it('a body with no footer that a line of dots follows is an excerpt, as in its plain form', () => {
    const lines = fold(ed25519Body(3), 32);
    for (const make of [plain, echoed, comment('//'), comment('# '), block]) {
      expect(reported(make('', lines, false))).toBe(true);
      for (const dots of ['...', '. . .', '\u2026']) expect(reported(make('', [...lines, dots], false))).toBe(false);
    }
  });

  it('a body that would be silent in its plain form is silent written out, at 40 columns and wider too: letters-only text behind the two RFC 1421 lines', () => {
    const letters = (n: number, seed: string): string => Array.from(testBytes(n, seed), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[b % 52]).join('');
    const head = ['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF', ''];
    // 88 bytes and 184 bytes, each a whole number of cipher blocks, that end in padding.
    const bodies = [`${letters(118, 'issue-313-letters-a')}==`, `${letters(246, 'issue-313-letters-b')}==`];
    // The peeling paths count a `//` leader as two base64 characters, so there the text is not letters only.
    const forms = FORMS.filter(([form]) => !form.startsWith('a // leader'));
    const wrong: string[] = [];
    for (const b64 of bodies) {
      for (const w of [16, 32, 40, 64, 76]) {
        const lines = [...head, ...fold(b64, w)];
        expect(reported(plain('RSA ', lines, true))).toBe(false);
        for (const [form, make] of forms) if (reported(make('RSA ', lines, true))) wrong.push(`${form} at ${w}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('issue 313: the written-out reading only adds a finding, whatever else the scan reports there', () => {
  const T = 'q7Zp2LxV9cRt4WmK8sYb';
  const EC = fold(ecExplicitBody(1, 'prime256v1', 'sec1'), 16);
  const ED = fold(ed25519Body(3), 64);
  const echoLines = (first: string, lines: string[]): string => [first, ...lines.map(l => `echo "${l}" >> key.pem`)].join('\n') + '\n';
  const rule = (regex: string, sev: string): Record<string, unknown> => ({ extra_patterns: [{ id: 'corp-echoed-key', regex, severity: sev }] });
  const edEcho = echoLines(`echo "${HDR('')}" > k`, ED);

  /** Name, scanner config, text, the first body line, the other rule that matches over the header. */
  const CASES: Array<[string, Record<string, unknown>, string, string, string]> = [
    ['a custom rule at high that starts inside the header', rule('BEGIN [A-Z ]{0,20}PRIVATE KEY', 'high'), edEcho, ED[0], 'corp-echoed-key'],
    ['a custom rule at critical that starts inside the header', rule('BEGIN [A-Z ]{0,20}PRIVATE KEY', 'critical'), edEcho, ED[0], 'corp-echoed-key'],
    ['a custom rule at low that starts inside the header', rule('BEGIN [A-Z ]{0,20}PRIVATE KEY', 'low'), edEcho, ED[0], 'corp-echoed-key'],
    ['a custom rule at high that starts before the header', rule('echo .{0,40}PRIVATE KEY', 'high'), edEcho, ED[0], 'corp-echoed-key'],
    ['a custom rule at critical that starts before the header', rule('echo .{0,40}PRIVATE KEY', 'critical'), edEcho, ED[0], 'corp-echoed-key'],
    ['a custom rule at critical over the same span', rule('-----BEGIN PRIVATE KEY-----', 'critical'), edEcho, ED[0], 'corp-echoed-key'],
    ['a generic secret glued to the header, echo lines', {}, echoLines(`echo "secret=${T}${HDR('EC ')}" > k`, EC), EC[0], 'secret-generic'],
    ['a generic key glued to the header, // comments', {}, [`//api_key=${T}${HDR('EC ')}`, ...EC.map(l => `//${l}`)].join('\n') + '\n', EC[0], 'api-key-generic'],
  ];
  /** The same text with one body character that is not base64: no key, every offset unchanged. */
  const withoutKey = (text: string, first: string): string => text.replace(first, `?${first.slice(1)}`);

  it.each(CASES)('%s: the other finding stays as it is and the key is added', (_name, config, text, first, other) => {
    const s = new SecretScanner(config);
    const opts = { filePath: '/r/x.sh' };
    const before = s.scanContent(withoutKey(text, first), opts);
    const after = s.scanContent(text, opts);
    expect(before.map(m => m.type)).toEqual([other]);
    // Rule, severity, span, value and digest, in the same order.
    expect(after.filter(m => m.type !== 'ssh-private-key')).toEqual(before);
    expect(after.filter(m => m.type === 'ssh-private-key').map(m => m.severity)).toEqual(['critical']);
    expect(after.map(m => m.offset)).toEqual(after.map(m => m.offset).sort((a, b) => a - b));
    // Both fingerprints.
    const kept = after.find(m => m.type === other)!;
    expect(fingerprintForMatch('/r', '/r/x.sh', kept)).toBe(fingerprintForMatch('/r', '/r/x.sh', before[0]));
    expect(contentFingerprintForMatch('/r', '/r/x.sh', kept)).toBe(contentFingerprintForMatch('/r', '/r/x.sh', before[0]));
    // Merging the matches once more changes nothing, and nothing of the marker is in the output.
    expect(s.mergeChunkedMatches(after)).toEqual(after);
    expect(JSON.parse(JSON.stringify(after.find(m => m.type === 'ssh-private-key')))).toEqual({
      type: 'ssh-private-key', value: expect.any(String), line: 1, column: expect.any(Number), offset: expect.any(Number), matchLength: expect.any(Number), severity: 'critical',
    });
  });

  it.each(CASES)('%s: under an ignore directive both are counted as hidden', (_name, config, text, first) => {
    const s = new SecretScanner(config);
    const hidden = (t: string): number => {
      const ignoreHits = { count: 0, lines: [] as number[] };
      expect(s.scanContent(`# vault-guard: ignore-next-line\n${t}`, { filePath: '/r/x.sh', ignoreHits })).toEqual([]);
      return ignoreHits.count;
    };
    expect(hidden(withoutKey(text, first))).toBe(1);
    expect(hidden(text)).toBe(2);
  });

  it('eight such keys in one column change nothing about how the other findings are grouped', () => {
    // In a delimited copy, group slots are given once one rule has five matches; the added ones do not count.
    const reference = (i: number): string => `${HDR('')}${`&#10;${fold(ed25519Body(i + 1), 32).join('&#10;')}`}`;
    const text = ['id,key,note', ...Array.from({ length: 30 }, (_, i) => `${i},"${i < 8 ? reference(i) : 'none'}",api_key=${i < 3 ? `${T}${i}` : 'none'}`)].join('\n') + '\n';
    const broken = text.replace(/&#10;M/g, '&#10;?');
    const before = scanner.scanContent(broken, { filePath: '/r/x.csv' });
    const after = scanner.scanContent(text, { filePath: '/r/x.csv' });
    expect(before).toHaveLength(3);
    expect(after.filter(m => m.type === 'ssh-private-key')).toHaveLength(8);
    expect(after.filter(m => m.type !== 'ssh-private-key')).toEqual(before);
  });
});

describe('issue 313: reading the written-out forms costs time linear in the input', () => {
  const HEADER = HDR('EC ');
  const filled = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length));
  const run = (unit: string): string => filled(unit, 30000);
  // Repeats itself, so the two older paths decline it and the forms are read to their end.
  const body = Array.from({ length: 300 }, () => 'Ab0+Cd1/Ef2+Gh3/');
  // Each about 1 MB, aimed at one form: a long run where the form scans, or lines
  // that have the form and hold no key.
  const INPUTS: Array<[string, string]> = [
    ['// comments: a line of 30 kB of slashes', filled(`//${HEADER}\n//${run('/')}x\n`, 1e6)],
    ['// comments: leaders with nothing after them, 1 MB after one header', `//${HEADER}\n${filled('//\n', 1e6)}`],
    ['// comments: leaders with nothing after them, 30 kB after each header', filled(`//${HEADER}\n${run('//\n')}`, 1e6)],
    ['// comments: bodies that decode to no key', filled(`//${HEADER}\n${body.map(l => `//${l}\n`).join('')}//x y\n`, 1e6)],
    ['// comments: alternating body lines and near misses', filled(`//${HEADER}\n//AbCdEfGhIjKlMn0+\n/AbCdEfGhIjKlMn0+\n`, 1e6)],
    ['echo: a line of 30 kB with no closing quote', filled(`echo "${HEADER}" > k\necho "${run('Ab, 0+ ')}\n`, 1e6)],
    ['echo: 30 kB of spaces before the redirection', filled(`echo "${HEADER}" > k\necho "AbCd"${run(' ')}x\n`, 1e6)],
    ['echo: 30 kB of spaces after the redirection', filled(`echo "${HEADER}" > k\necho "AbCd" >>${run(' ')};x\n`, 1e6)],
    ['echo: 30 kB of flags', filled(`echo "${HEADER}" > k\necho ${run('-e ')}\n`, 1e6)],
    ['echo: a target of 30 kB', filled(`echo "${HEADER}" > k\necho "AbCdEfGhIjKlMn0+" >> ${run('k')}\n`, 1e6)],
    ['echo: bodies that decode to no key', filled(`echo "${HEADER}" > k\n${body.map(l => `echo "${l}" >> k\n`).join('')}`, 1e6)],
    ['literals: a line of 30 kB of quotes', filled(`k = "${HEADER}" +\n"${run('"')}x\n`, 1e6)],
    ['literals: 30 kB of closing syntax', filled(`k = "${HEADER}" +\n"AbCd"${run(',;) ')}x\n`, 1e6)],
    ['literals: bodies whose last line is one character', filled(`["${HEADER}",\n${body.map(l => `"${l}",\n`).join('')}"b",\n`, 1e6)],
    ['blocks: leaders with nothing after them', filled(`/*\n * ${HEADER}\n${run(' *\n')}`, 1e6)],
    ['blocks: a line of 30 kB of stars', filled(`/*\n * ${HEADER}\n ${run('*')}/\n`, 1e6)],
    ['blocks: bodies closed and followed by a base64 line', filled(`/*\n * ${HEADER}\n${body.map(l => ` * ${l}\n`).join('')} */\nAbCdEfGhIjKlMn0+\n`, 1e6)],
    ['references: nothing but &#10;', filled(`<k v="${HEADER}${run('&#10;')}`, 1e6)],
    ['references: a run of zeros in each', filled(`<k v="${HEADER}&#10;${filled(`&#${'0'.repeat(2000)}x`, 30000)}">\n`, 1e6)],
    ['references: bodies that decode to no key', filled(`<k v="${HEADER}&#10;${body.join('&#10;')}" />\n`, 1e6)],
  ];
  // The bound is the one of the other 1 MB cases (`pem-url-fp-corpus.test.ts`). The
  // runs are 30 kB because a body is read for 32 kB after its header at most: a
  // run of 1 MB after one header is read once, the same run after each header
  // shows a cost that grows with its square.
  it.each(INPUTS)('%s', (_name, text) => {
    expect(text.length).toBeGreaterThan(999_999);
    pemWrittenFormWork.lines = 0;
    const t0 = Date.now();
    expect(reported(text)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(8000);
    // The input got past the older paths: the forms were read.
    expect(pemWrittenFormWork.lines).toBeGreaterThan(0);
  }, 60_000);

  // The same inputs by count, which no slow or fast machine changes: a region is
  // searched once for its end, each of its lines read once, and what closes a
  // literal looked at once.
  it.each(INPUTS)('%s: no more than three characters walked for each one of the input', (_name, text) => {
    pemWrittenFormWork.chars = 0;
    expect(reported(text)).toBe(false);
    expect(pemWrittenFormWork.chars).toBeGreaterThan(0);
    expect(pemWrittenFormWork.chars).toBeLessThanOrEqual(3 * text.length);
  }, 60_000);

  // The work is counted, as in the cost test of the second path: a header that is a
  // label costs a look at the first line after it, not a walk of the region.
  it.each([
    ['a label before code', `x = '${HEADER}';\n${filled('const value = compute(first, second);\n', 3000)}`],
    ['a bare label before code', `${HEADER}\n${filled('const value = compute(first, second);\n', 3000)}`],
    ['a label in the middle of a line', `the line ${HEADER} opens it\n${filled('// AbCdEfGhIjKlMn0+\n', 3000)}`],
    ['a label echoed before other commands', `echo "${HEADER}" > notes\n${filled('make install\n', 3000)}`],
  ])('%s: at most one line read', (_name, text) => {
    pemWrittenFormWork.lines = 0;
    expect(isPemHeaderWithoutBody(text, text.indexOf(HEADER) + HEADER.length)).toBe(true);
    expect(pemWrittenFormWork.lines).toBeLessThanOrEqual(1);
  });
});
