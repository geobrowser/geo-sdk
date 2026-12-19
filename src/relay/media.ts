/**
 * Canonical Geo media / R2 BLAKE3 helpers (GRC-22).
 *
 * On-chain / graph statements store bare lowercase 64-hex BLAKE3 digests only (never full
 * CDN URLs and never IPFS URIs). SDK read paths prepend `DEFAULT_MEDIA_CDN_ORIGIN`
 * (`https://f.geobrowser.io`) to derive public fetch URLs.
 */

export const DEFAULT_MEDIA_CDN_ORIGIN = 'https://f.geobrowser.io';
export const MEDIA_SPACE_ID = '35181ffd9c0f4283b5b1a120d5526eb2';

const HEX64_RE = /^[0-9a-f]{64}$/i;
const CF_IMAGE_PATH_RE = /^\/cdn-cgi\/image\/[^/]+\/(.+)$/i;

/**
 * Extracts a bare lowercase 64-hex BLAKE3 digest from:
 * - bare `<64-hex>`
 * - `blake3:<64-hex>`
 * - `r2://<64-hex>`
 * - `https://f.geobrowser.io/<64-hex>` (or `/cdn-cgi/image/.../<64-hex>`)
 *
 * Returns `null` when the input is not a valid BLAKE3 R2 reference.
 */
export function extractBlake3Digest(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (HEX64_RE.test(trimmed)) return trimmed.toLowerCase();

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('blake3:')) {
    const body = trimmed.slice('blake3:'.length).trim().replace(/^\/+/, '');
    return HEX64_RE.test(body) ? body.toLowerCase() : null;
  }
  if (lower.startsWith('r2://')) {
    const body = trimmed.slice('r2://'.length).trim().replace(/^\/+/, '');
    return HEX64_RE.test(body) ? body.toLowerCase() : null;
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    try {
      const u = new URL(trimmed);
      if (u.hostname.toLowerCase() !== 'f.geobrowser.io') return null;
      const cfMatch = CF_IMAGE_PATH_RE.exec(u.pathname);
      const path = (cfMatch ? cfMatch[1]! : u.pathname).replace(/^\/+/, '');
      return HEX64_RE.test(path) ? path.toLowerCase() : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Normalizes a media reference to a bare lowercase 64-hex BLAKE3 digest for writing to
 * graph state. Throws on `ipfs://` or non-BLAKE3 input.
 */
export function normalizeBlake3Digest(raw: string): string {
  const digest = extractBlake3Digest(raw);
  if (!digest) {
    throw new Error(
      `Invalid R2 media digest: expected 64-hex BLAKE3 digest, blake3:<hex>, r2://<hex>, or f.geobrowser.io/<hex>, got "${raw}"`,
    );
  }
  return digest;
}

/**
 * Resolves a graph media value to a display URL, prepending `origin`
 * (default `https://f.geobrowser.io`) to bare 64-hex BLAKE3 digests, `blake3:<hex>`,
 * and `r2://<hex>`.
 *
 * Refuses `ipfs://` and `data:` URIs (returns `null`). Passes through existing `https://`
 * URLs unchanged so legacy non-IPFS external assets remain readable.
 */
export function resolveMediaUrl(
  raw: string | null | undefined,
  origin: string = DEFAULT_MEDIA_CDN_ORIGIN,
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('ipfs://') || lower.startsWith('data:')) {
    return null;
  }

  const base = origin.replace(/\/+$/, '');
  const digest = extractBlake3Digest(trimmed);
  if (digest) {
    return `${base}/${digest}`;
  }

  if (lower.startsWith('https://')) {
    return trimmed;
  }

  return null;
}
