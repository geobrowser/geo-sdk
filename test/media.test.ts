import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MEDIA_CDN_ORIGIN,
  extractBlake3Digest,
  GEO,
  MEDIA_SPACE_ID,
  normalizeBlake3Digest,
  resolveMediaUrl,
} from '../src/relay/index.js';

const DIGEST = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('GRC-22 bare BLAKE3 media helpers', () => {
  test('extracts bare lowercase 64-hex BLAKE3 digests from supported forms', () => {
    expect(extractBlake3Digest(DIGEST)).toBe(DIGEST);
    expect(extractBlake3Digest(DIGEST.toUpperCase())).toBe(DIGEST);
    expect(extractBlake3Digest(`blake3:${DIGEST}`)).toBe(DIGEST);
    expect(extractBlake3Digest(`r2://${DIGEST}`)).toBe(DIGEST);
    expect(extractBlake3Digest(`https://f.geobrowser.io/${DIGEST}`)).toBe(DIGEST);
    expect(extractBlake3Digest(`https://f.geobrowser.io/cdn-cgi/image/width=800,fit=scale-down/${DIGEST}`)).toBe(
      DIGEST,
    );
    expect(extractBlake3Digest('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi')).toBeNull();
    expect(extractBlake3Digest('https://example.com/photo.jpg')).toBeNull();
    expect(extractBlake3Digest('')).toBeNull();
  });

  test('normalizeBlake3Digest returns bare hex and rejects non-BLAKE3 / IPFS', () => {
    expect(normalizeBlake3Digest(`https://f.geobrowser.io/${DIGEST}`)).toBe(DIGEST);
    expect(normalizeBlake3Digest(`blake3:${DIGEST.toUpperCase()}`)).toBe(DIGEST);
    expect(() => normalizeBlake3Digest('ipfs://bafybeigdyrzt')).toThrow();
    expect(() => normalizeBlake3Digest('https://example.com/not-r2.png')).toThrow();
  });

  test('resolveMediaUrl prepends https://f.geobrowser.io/ and refuses ipfs:// and data:', () => {
    expect(DEFAULT_MEDIA_CDN_ORIGIN).toBe('https://f.geobrowser.io');
    expect(MEDIA_SPACE_ID).toBe('35181ffd9c0f4283b5b1a120d5526eb2');
    expect(resolveMediaUrl(DIGEST)).toBe(`https://f.geobrowser.io/${DIGEST}`);
    expect(resolveMediaUrl(`blake3:${DIGEST}`)).toBe(`https://f.geobrowser.io/${DIGEST}`);
    expect(resolveMediaUrl(`r2://${DIGEST}`)).toBe(`https://f.geobrowser.io/${DIGEST}`);
    expect(resolveMediaUrl(DIGEST, 'https://media.example.org/')).toBe(`https://media.example.org/${DIGEST}`);
    expect(resolveMediaUrl('https://f.geobrowser.io/chicago')).toBe('https://f.geobrowser.io/chicago');
    expect(resolveMediaUrl('ipfs://bafybeigdyrzt')).toBeNull();
    expect(resolveMediaUrl('data:image/png;base64,AAAA')).toBeNull();
    expect(resolveMediaUrl(null)).toBeNull();
  });

  test('GEO exposes GRC-22 media pins', () => {
    expect(GEO.MediaContent).toBe('61d84aec9d274e35a3b6db3cef202580');
    expect(GEO.ImageUrl).toBe('8a743832c0944a62b6650c3cc2f9c7bc');
    expect(GEO.Cover).toBe('34f535072e6b42c5a84443981a77cfa2');
    expect(GEO.ImageWidth).toBe('f7b33e08b76d4190aadacadaa9f561e1');
    expect(GEO.ImageHeight).toBe('7f6ad0433e214257a6d48bdad36b1d84');
    expect(GEO.ImageFileType).toBe('515f346fe0fb40c78ea95339787eecc1');
    expect(GEO.ImageFocalX).toBe('1cbbd11a24e14667922761c61092cdf2');
    expect(GEO.ImageFocalY).toBe('636fc98442f64514a46ce36a1dba7897');
  });
});
