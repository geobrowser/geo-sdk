---
"@geoprotocol/geo-sdk": patch
---

Fix per-channel DBSF normalization and vector distance orientation, preserve server cross-encoder rerankScore ordering, harden vector embed CircuitBreaker against HTTP 429/aborts with exponential backoff, and align MAX_VECTOR_SPACES_PER_CALL with Relay (32).
