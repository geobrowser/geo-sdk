# Geo Search Architecture & Optimization Notes

This document records deliberate architectural trade-offs and deferred work so future sessions do not re-litigate or rediscover them.

---

## 1. Deferred: Hosting a Local Quantized Dense Query Encoder

**Status:** Deferred (interesting future optimization, not planned for the current rollout).

### Rationale
For cold natural-language semantic queries (`mode: 'hybrid'` / `mode: 'vector'`), Relay's server-side query embedding call (`voyage-4-lite`, 512d Matryoshka L2-normalized via `api.voyageai.com`) is the largest remaining server-side latency component (~80–160ms when uncached in Relay's 8,192-entry LRU).

Hosting a local quantized INT8/FP16 dense encoder on `nyc` (24-thread AMD EPYC 4484PX, 93 GiB RAM) via ONNX Runtime — e.g. `bge-m3`, `e5-large`, or `snowflake-arctic-embed-m-v2` — would cut cold query embedding latency from `~80–160ms` down to `~8–15ms` on CPU with zero external API dependency.

### Why Deferred
- Switching the query encoder away from Voyage-4 changes the vector space, which requires **re-embedding the entire unified search corpus** (and updating `geodb-embedder` + `GEO_SEARCH_EMBEDDING_SPACE_ID` across all curated Spaces) so document and query vectors share the same embedding space.
- Until we want to commit to a full corpus re-embedding and own an open-weights embedding model lifecycle, Voyage-4-lite direct (`api.voyageai.com`) + Relay's 8,192-entry LRU + singleflight gives strong recall with minimal operational complexity.

### Revisit Criteria
Revisit when either:
1. Cold-query p90 latency needs to drop below ~50ms server-side across mostly-unique tail queries, or
2. Voyage API cost/availability becomes a bottleneck at scale.

---

## 2. Architecture Note: 1-Space Materialized Search View (`geodb-search`) vs. Native Global Search on `nyc`

**Status:** Current topology works well (`98/100` on `eval-nl-100`, `15/15` Rank@1 smoke); revisit when retiring `chi` from search or evolving GeoDB's storage engine.

### What Exists Today
- **Primary KG (`nyc` `geodb`):** All **2,354 curated public Spaces** are `.home` primary on `nyc` (and the 3 giant raw datasets — OpenStreetMap, Wikidata, `osm.space` — are `.home` on `sjc`). `nyc` is a fully functional GeoDB search node for BM25, typeahead, vector HNSW, hybrid, and cross-Space ISO GQL traversal.
- **Unified Search Index (`chi` `geodb-search`):** Runs the **exact same `geodb-serve` binary** plus `geodb-search-consumer` (`36 GB` total), materializing all curated public entities into **1 single index Space** (`8796f3681b7c4059a1d88d424c49a587`).

### Why `geodb-search` Exists Despite `nyc` Being a Full Search Node
Two empirical differences measured directly on live `nyc` vs `chi`:
1. **Per-Space index partitioning (`p90`: `347ms` → `3,502ms`):** GeoDB's lexical postings (`(space_ord, term_key)` in `geo-db/src/indexes/search/lexical/postings/index.zig`) and HNSW vector index are partitioned **per Space**. Searching 1 Space takes `~11–24ms`; searching even 8–16 large raw Spaces on `nyc` in one call does 8–16× separate lexical + vector scans and hit `3.5s` p90 timeouts; searching all 2,354 Spaces unscoped does 2,354× scans.
2. **Denormalized 2-hop facets + unified global prior (`98%` vs `94%`):** On raw `nyc` Spaces, relations like `(Restaurant)-[:Located in]->(Los Angeles)` or `(Film)-[:Director]->(Christopher Nolan)` live as graph edges, not entity text. `geodb-search-consumer` flattens 1–2 hop facets (`In: ... | By: ... | Tags: ... | Year: ...`) and writes a calibrated cross-Space `search_prior_prop` onto one deduplicated card per entity in the single index Space.

### Two Future Paths When Ready to Consolidate
- **Option A — Colocate `geodb-search` on `nyc`:** Move the existing 36 GB 1-Space search index + `geodb-search-consumer` from `chi` onto `nyc` (`127.0.0.1:7458`). Eliminates the `16.7ms` `nyc ↔ chi` WireGuard hop (~30–40ms saved per query) with zero GeoDB engine changes.
- **Option B — Retire `search_consumer` via native GeoDB global indexes:** Add a cross-Space global `(term_key, space_ord)` lexical index, global HNSW vector index, and native 2-hop facet + global centrality indexing inside primary `geodb` so `nyc` serves unscoped global search in 1 scan without a derived 1-Space copy.

---

## 3. Active Improvements Track

1. **Precomputed 512d Voyage-4 Space embeddings (`~330 KB` int8)** — true semantic threshold routing in `selectRelevantSpaces` (`<0.5ms` dot product) alongside ontology `typeRoutes` and lexical signals.
2. **Single-RTT `POST /v1/knowledge/smart-search` + local MiniLM cross-encoder reranker on `nyc`** — collapses multi-wave SDK orchestration to 1 client RTT, shares warm ontology/Space caches across all users, and reranks ambiguous/conceptual Top-16 candidates locally in `~12–25ms` CPU without generative LLMs.
3. **300-query adversarial NL eval** — expands beyond the saturated 100-query suite (`98/100`) to multi-hop, numeric/unit, prepositional ambiguity, non-Latin scripts, and out-of-distribution queries.
