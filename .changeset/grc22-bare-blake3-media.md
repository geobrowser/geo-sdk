---
"@geoprotocol/geo-sdk": minor
---

Add GRC-22 bare 64-hex BLAKE3 media helpers (`DEFAULT_MEDIA_CDN_ORIGIN`, `MEDIA_SPACE_ID`, `extractBlake3Digest`, `normalizeBlake3Digest`, `resolveMediaUrl`), `createR2ImageOps`, and missing `GEO` media pins. Store bare BLAKE3 digests on image entities and prepend `https://f.geobrowser.io/` on read while refusing `ipfs://` and `data:` URIs.
