import { checkPrimeSync, createECDH, createHash, createPrivateKey } from 'crypto';

/**
 * A deterministic body of base64 characters that behaves like key material: a
 * chain of SHA-256 digests, so it has no repeated phrase and no word-like runs
 * beyond what random bytes give. (The linear-congruential bodies these tests used
 * before repeat every few hundred characters, which a real key never does.)
 */
export function randomBody(n: number, seed = 1): string {
  let out = '';
  let h = createHash('sha256').update(`vault-guard-test-body-${seed}`).digest();
  while (out.length < n) {
    out += h.toString('base64').replace(/=/g, '');
    h = createHash('sha256').update(h).digest();
  }
  return out.slice(0, n);
}

/** `n` deterministic bytes: the SHA-256 chain that `randomBody` uses, under its own label. */
export function testBytes(n: number, label: string): Buffer {
  const parts: Buffer[] = [];
  let h = createHash('sha256').update(`vault-guard-test-key-${label}`).digest();
  let have = 0;
  while (have < n) {
    parts.push(h);
    have += h.length;
    h = createHash('sha256').update(h).digest();
  }
  return Buffer.concat(parts).subarray(0, n);
}

/** The 16 bytes every Ed25519 PKCS8 key opens with (RFC 8410): the 32-byte seed follows. */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * The base64 body of a fixed Ed25519 PKCS8 key. Every 32 bytes are a valid
 * Ed25519 private key, so this is a real key, made from its seed the same way
 * on every run.
 */
export function ed25519Body(seed: number): string {
  return Buffer.concat([ED25519_PKCS8_PREFIX, testBytes(32, `ed25519-${seed}`)]).toString('base64');
}

/** The base64 body of a fixed EC P-256 PKCS8 key, with its public key, as Node writes one. */
export function ecP256Body(seed: number): string {
  const d = testBytes(32, `ec-p256-${seed}`);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    d: d.toString('base64url'),
    x: pub.subarray(1, 33).toString('base64url'),
    y: pub.subarray(33, 65).toString('base64url'),
  };
  return createPrivateKey({ key: jwk, format: 'jwk' }).export({ type: 'pkcs8', format: 'der' }).toString('base64');
}

const toBig = (b: Buffer): bigint => BigInt(`0x${b.toString('hex')}`);
const fromBig = (x: bigint): Buffer => {
  const hex = x.toString(16);
  return Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, 'hex');
};

/** The first prime at or above an odd number made from the chain, with its top two bits set. */
function testPrime(bits: number, label: string, e: bigint): bigint {
  const b = testBytes(bits / 8, label);
  b[0] |= 0xc0;
  b[b.length - 1] |= 1;
  let p = toBig(b);
  while (!checkPrimeSync(p) || (p - 1n) % e === 0n) p += 2n;
  return p;
}

function modInverse(a: bigint, m: bigint): bigint {
  let [r0, r1] = [a % m, m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return ((s0 % m) + m) % m;
}

/**
 * The base64 body of a fixed RSA PKCS8 key: two primes found from the chain, so
 * the key is a working RSA key and is the same on every run.
 */
export function rsaBody(seed: number, bits = 2048): string {
  const e = 65537n;
  const p = testPrime(bits / 2, `rsa-${bits}-${seed}-p`, e);
  const q = testPrime(bits / 2, `rsa-${bits}-${seed}-q`, e);
  const d = modInverse(e, (p - 1n) * (q - 1n));
  const u = (x: bigint): string => fromBig(x).toString('base64url');
  const jwk = { kty: 'RSA', n: u(p * q), e: u(e), d: u(d), p: u(p), q: u(q), dp: u(d % (p - 1n)), dq: u(d % (q - 1n)), qi: u(modInverse(q, p)) };
  return createPrivateKey({ key: jwk, format: 'jwk' }).export({ type: 'pkcs8', format: 'der' }).toString('base64');
}

/** The 16 bytes every Ed448 PKCS8 key opens with (RFC 8410): the 57-byte seed follows. */
const ED448_PKCS8_PREFIX = Buffer.from('3047020100300506032b6571043b0439', 'hex');

/** The base64 body of a fixed Ed448 PKCS8 key: 100 characters, ending in `==`. */
export function ed448Body(seed: number): string {
  return Buffer.concat([ED448_PKCS8_PREFIX, testBytes(57, `ed448-${seed}`)]).toString('base64');
}

/** The base64 body of a fixed EC P-521 key, as PKCS8 or SEC1, with its public key, as Node writes one. */
export function ecP521Body(seed: number, type: 'pkcs8' | 'sec1' = 'pkcs8'): string {
  const d = testBytes(66, `ec-p521-${seed}`);
  d[0] &= 0x01;
  const ecdh = createECDH('secp521r1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const jwk = {
    kty: 'EC',
    crv: 'P-521',
    d: d.toString('base64url'),
    x: pub.subarray(1, 67).toString('base64url'),
    y: pub.subarray(67, 133).toString('base64url'),
  };
  return createPrivateKey({ key: jwk, format: 'jwk' }).export({ type, format: 'der' }).toString('base64');
}
