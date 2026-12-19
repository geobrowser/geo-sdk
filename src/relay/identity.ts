/**
 * Canonical Geo EntityId derivation, UUID helpers, and GRC-20 root pins.
 *
 * Pure TypeScript (zero native/external dependencies): matches `spaces/common/entity_id.py`
 * bit-for-bit using RFC 7693 BLAKE2b-128 with UUIDv4 version/variant bits:
 *
 *   EntityId = v4(BLAKE2b-128("geo.<system>.entity.v1:" + canonical(system, value)))
 */

export const DEFAULT_RELAY_URL = 'https://relay.geobrowser.io';
export const ONTOLOGY_SPACE_ID = '666b6cf365e248329359cb7393cca449';

/** Canonical GRC-20 root pins shared across all Geo spaces. */
export const SYS = {
  Type: '8f151ba4de204e3c9cb499ddf96f48f1',
  Name: 'a126ca530c8e48d5b88882c734c38935',
  Description: '9b1f76ff9711404c861e59dc3fa7d037',
  Property: '01412f8381894ab1836565c7fd358cc1',
  TargetTypes: '9eea393f17dd4971a62ea603e8bfec20',
  SubpropertyOf: '1d38a0e6447641b09863feebd4d9c0dd',
  /** Alias for `SubpropertyOf`. */
  SubPropertyOf: '1d38a0e6447641b09863feebd4d9c0dd',
  ValueType: '6d29d57849bb4959baf72cc696b1671a',
  SpaceSubspace: '2a9be1e40ceb4eccb637604c8125831d',
} as const;

export const GEO = {
  Type: 'e7d737c536764c609fa16aa64a8c90ad',
  Property: '808a04ceb21c4d888ad12e240613e5ca',
  Person: '7ed45f2bc48b419e8e4664d5ff680b0d',
  Cover: '34f535072e6b42c5a84443981a77cfa2',
  Avatar: '1155befffad549b7a2e0da4777b8792c',
  Blocks: 'beaba5cba67741a8b35377030613fc70',
  Image: 'ba4e41460010499da0a3caaa7f579d0e',
  ImageUrl: '8a743832c0944a62b6650c3cc2f9c7bc',
  MediaContent: '61d84aec9d274e35a3b6db3cef202580',
  ImageWidth: 'f7b33e08b76d4190aadacadaa9f561e1',
  ImageHeight: '7f6ad0433e214257a6d48bdad36b1d84',
  ImageFileType: '515f346fe0fb40c78ea95339787eecc1',
  ImageFocalX: '1cbbd11a24e14667922761c61092cdf2',
  ImageFocalY: '636fc98442f64514a46ce36a1dba7897',
  MediaMime: 'bd88561808db47b7a28853181f018db2',
  MediaByteSize: 'e1451913b4484ab796ce8806e27a2ef9',
  MediaPoster: 'ff80d592be5d46148450859fee517c7d',
} as const;

const HEX32_RE = /^[0-9a-f]{32}$/;
const ALL_ZERO_HEX = '00000000000000000000000000000000';
const WILDCARD_SUFFIX_HEX = 'ffffffffffffffffffffffff';

function isReservedSentinelHex(cleaned: string): boolean {
  return cleaned === ALL_ZERO_HEX || cleaned.endsWith(WILDCARD_SUFFIX_HEX);
}

/** Normalizes a 32-hex or dashed RFC 4122 UUID to 32 lowercase hex digits. Throws on invalid or reserved sentinel input. */
export function normalizeHexId(raw: string, field = 'id'): string {
  const cleaned = raw.trim().replaceAll('-', '').toLowerCase();
  if (!HEX32_RE.test(cleaned)) {
    throw new Error(`Invalid Geo ${field}: expected 32 hex digits, got "${raw}"`);
  }
  if (isReservedSentinelHex(cleaned)) {
    throw new Error(`Invalid Geo ${field}: reserved sentinel ID "${raw}" is prohibited by GRC-20`);
  }
  return cleaned;
}

/** Returns true when `raw` is a valid non-sentinel 32-hex or dashed UUID string (GRC-20 Core §3.1). */
export function isValidHexId(raw: string): boolean {
  const cleaned = raw.trim().replaceAll('-', '').toLowerCase();
  return HEX32_RE.test(cleaned) && !isReservedSentinelHex(cleaned);
}

/** Returns true when `raw` is a valid non-sentinel RFC 9562 UUIDv4 (version 4, variant 10xx). */
export function isValidUuidV4(raw: string): boolean {
  const cleaned = raw.trim().replaceAll('-', '').toLowerCase();
  if (!HEX32_RE.test(cleaned) || isReservedSentinelHex(cleaned)) return false;
  if (cleaned[12] !== '4') return false;
  const variant = cleaned[16];
  return variant === '8' || variant === '9' || variant === 'a' || variant === 'b';
}

/** Formats a 32-hex ID as a standard dashed UUID string. */
export function formatUuid(hex32: string): string {
  const h = normalizeHexId(hex32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Formats an entity ID for ISO GQL `$param` bindings (`"id:<32-hex>"`). */
export function geoRef(id: string): string {
  return `id:${normalizeHexId(id, 'entityId')}`;
}

/** Generates a fresh 32-lowercase-hex UUIDv4 idempotency key or local entity ID. */
export function randomUuidHex(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replaceAll('-', '').toLowerCase();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytesToHex(bytes);
}

// ---------------------------------------------------------------------------
// Pure TypeScript RFC 7693 BLAKE2b (unkeyed, digestLength 1..64)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n,
  0x9b05688c2b3e6c1fn,
  0x1f83d9abfb41bd6bn,
  0x5be0cd19137e2179n,
] as const;

const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
] as const;

function rotr64(x: bigint, n: bigint): bigint {
  return ((x >> n) | ((x << (64n - n)) & MASK64)) & MASK64;
}

function blake2bCompress(h: bigint[], block: Uint8Array, t: bigint, isLast: boolean): void {
  const m = new Array<bigint>(16);
  for (let i = 0; i < 16; i++) {
    const o = i * 8;
    m[i] =
      BigInt(block[o]!) |
      (BigInt(block[o + 1]!) << 8n) |
      (BigInt(block[o + 2]!) << 16n) |
      (BigInt(block[o + 3]!) << 24n) |
      (BigInt(block[o + 4]!) << 32n) |
      (BigInt(block[o + 5]!) << 40n) |
      (BigInt(block[o + 6]!) << 48n) |
      (BigInt(block[o + 7]!) << 56n);
  }

  const v = new Array<bigint>(16);
  for (let i = 0; i < 8; i++) {
    v[i] = h[i]!;
    v[i + 8] = BLAKE2B_IV[i]!;
  }
  v[12] = v[12]! ^ (t & MASK64);
  v[13] = v[13]! ^ ((t >> 64n) & MASK64);
  if (isLast) v[14] = v[14]! ^ MASK64;

  const mix = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
    v[a] = (v[a]! + v[b]! + x) & MASK64;
    v[d] = rotr64(v[d]! ^ v[a]!, 32n);
    v[c] = (v[c]! + v[d]!) & MASK64;
    v[b] = rotr64(v[b]! ^ v[c]!, 24n);
    v[a] = (v[a]! + v[b]! + y) & MASK64;
    v[d] = rotr64(v[d]! ^ v[a]!, 16n);
    v[c] = (v[c]! + v[d]!) & MASK64;
    v[b] = rotr64(v[b]! ^ v[c]!, 63n);
  };

  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r % 10]!;
    mix(0, 4, 8, 12, m[s[0]!]!, m[s[1]!]!);
    mix(1, 5, 9, 13, m[s[2]!]!, m[s[3]!]!);
    mix(2, 6, 10, 14, m[s[4]!]!, m[s[5]!]!);
    mix(3, 7, 11, 15, m[s[6]!]!, m[s[7]!]!);
    mix(0, 5, 10, 15, m[s[8]!]!, m[s[9]!]!);
    mix(1, 6, 11, 12, m[s[10]!]!, m[s[11]!]!);
    mix(2, 7, 8, 13, m[s[12]!]!, m[s[13]!]!);
    mix(3, 4, 9, 14, m[s[14]!]!, m[s[15]!]!);
  }

  for (let i = 0; i < 8; i++) {
    h[i] = (h[i]! ^ v[i]! ^ v[i + 8]!) & MASK64;
  }
}

export function blake2b(input: Uint8Array, digestLength = 16): Uint8Array {
  if (digestLength < 1 || digestLength > 64) {
    throw new Error(`Invalid BLAKE2b digestLength: ${digestLength}`);
  }
  const h: bigint[] = [...BLAKE2B_IV];
  h[0] = (h[0]! ^ (0x01010000n | BigInt(digestLength))) & MASK64;

  const block = new Uint8Array(128);
  let offset = 0;
  let bytesCompressed = 0n;

  if (input.length === 0) {
    blake2bCompress(h, block, 0n, true);
  } else {
    while (offset < input.length) {
      const remaining = input.length - offset;
      const take = Math.min(128, remaining);
      block.fill(0);
      block.set(input.subarray(offset, offset + take));
      offset += take;
      bytesCompressed += BigInt(take);
      blake2bCompress(h, block, bytesCompressed, offset >= input.length);
    }
  }

  const out = new Uint8Array(digestLength);
  for (let i = 0; i < digestLength; i++) {
    out[i] = Number((h[i >> 3]! >> BigInt((i & 7) * 8)) & 0xffn);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function stripPrefixes(value: string, prefixes: readonly string[]): string {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  for (const p of prefixes) {
    if (lower.startsWith(p.toLowerCase())) {
      return trimmed.slice(p.length);
    }
  }
  return trimmed;
}

function digitsOnly(value: string, width = 0): string {
  const digits = value.replace(/\D+/g, '');
  if (!digits) throw new Error(`No digits in "${value}"`);
  return width > 0 ? digits.padStart(width, '0') : String(BigInt(digits));
}

function canonicalIsbn13(value: string): string {
  const cleaned = value.replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(cleaned)) {
    const core = `978${cleaned.slice(0, 9)}`;
    let sum = 0;
    for (let i = 0; i < core.length; i++) {
      sum += (i % 2 === 0 ? 1 : 3) * Number(core[i]!);
    }
    const check = (10 - (sum % 10)) % 10;
    return `${core}${check}`;
  }
  if (/^\d{13}$/.test(cleaned)) return cleaned;
  throw new Error(`Not a valid ISBN: "${value}"`);
}

/** Canonicalizes an external identifier for `system` matching `spaces/common/entity_id.py`. */
export function canonicalExternalId(system: string, value: string): string {
  const sys = system.trim().toLowerCase();
  switch (sys) {
    case 'wikidata':
      return `Q${digitsOnly(
        stripPrefixes(value, [
          'http://www.wikidata.org/entity/',
          'https://www.wikidata.org/entity/',
          'https://www.wikidata.org/wiki/',
          'http://www.wikidata.org/wiki/',
          'wd:',
        ]),
      )}`;
    case 'ror':
      return stripPrefixes(value, ['https://ror.org/', 'http://ror.org/', 'ror.org/']).toLowerCase();
    case 'doi':
      return stripPrefixes(value, ['https://doi.org/', 'http://doi.org/', 'https://dx.doi.org/', 'doi:'])
        .trim()
        .toLowerCase();
    case 'orcid':
      return stripPrefixes(value, ['https://orcid.org/', 'http://orcid.org/']).toUpperCase();
    case 'openalex':
      return stripPrefixes(value, ['https://openalex.org/', 'http://openalex.org/']).toUpperCase();
    case 'arxiv':
      return stripPrefixes(value, ['https://arxiv.org/abs/', 'arxiv:']).toLowerCase();
    case 'isbn':
      return canonicalIsbn13(value);
    case 'geonames':
    case 'pmid':
    case 'ipeds_unitid':
    case 'ipeds_system':
      return digitsOnly(value);
    case 'ukprn':
    case 'opeid':
      return digitsOnly(value, 8);
    case 'lei':
    case 'bioguide':
    case 'fec_candidate':
    case 'fec_committee':
    case 'eter':
    case 'eric':
      return value.trim().toUpperCase();
    default:
      return value.trim().toLowerCase();
  }
}

/**
 * Derives the deterministic canonical 32-lowercase-hex Geo `EntityId` for an external authority ID.
 *
 * Example: `entityId('wikidata', 'Q42')` -> `'cbfab1a0515548228ee3e08d5713c025'`.
 */
export function entityId(system: string, value: string): string {
  const sys = system.trim().toLowerCase();
  if (!sys) throw new Error('Entity ID system must be non-empty');
  const key = canonicalExternalId(sys, value);
  const preimage = new TextEncoder().encode(`geo.${sys}.entity.v1:${key}`);
  const digest = blake2b(preimage, 16);
  digest[6] = (digest[6]! & 0x0f) | 0x40;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  return bytesToHex(digest);
}
