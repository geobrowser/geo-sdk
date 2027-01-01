/**
 * `@geoprotocol/geo-sdk/search` — Modular, Zero-Dependency Semantic + Graph Search Engine.
 *
 * Tree-shakeable subpath (`import { ... } from '@geoprotocol/geo-sdk/search'`):
 *   - State machines & bounded structures (`BoundedTtlCache`, `SingleflightGroup`, `CircuitBreaker`,
 *     `SearchCancellationTree`, `SearchPipelineTracker`)
 *   - Single-owner linguistic lexicon (`foldDiacritics`, `normalizeLocationSync`, `extractNegatedTerms`, ...)
 *   - Schema-driven `DynamicOntologyIndex` (`buildDynamicOntologyIndex`, `resolveCreatorEdgeIds`)
 *   - Bounded `GazetteerStore` & 0ms pre-nominal slot refinement (`refineIntentWithLiveDictionaries`)
 *   - Unified `ParsedNlIntent` + `QueryIr` + full 8-field `mergeStructuredIrIntoPlan`
 *   - Injection-safe, `NULL`-safe ISO GQL compiler & row decoder (`compileSearchIntentToGql`, ...)
 *   - Calibrated DBSF scorer, non-double-counted hybrid wave splitter, and Type-Aware MMR
 *   - Gated `voyage-rerank-2.5-lite` cross-encoder & speculative IR decomposer
 *   - Circuit-breaker-protected Relay `/v1/search` semantic/hybrid transport
 */

import { isValidHexId, normalizeHexId } from '../relay/identity.js';
import { resolveMediaUrl } from '../relay/media.js';
import { getCachedLiveOntologyGraph } from './ontology.js';
import { compareTwoTierRank, computeCalibratedStaticPrior, isSentenceLikeHeadline } from './scorer.js';
import { CircuitBreaker, isAbortError } from './state-machines.js';

export * from './ask.js';
export * from './gazetteer.js';
export * from './gql-compiler.js';
export * from './lexicon.js';
export * from './ontology.js';
export * from './orchestrator.js';
export * from './plan-ir.js';
export * from './rerank.js';
export * from './scorer.js';
export * from './space-router.js';
export * from './state-machines.js';

export interface RelaySemanticHit {
  readonly id: string;
  readonly space: string;
  readonly spaceIds?: readonly string[];
  readonly spaceName?: string;
  readonly spaceNames?: readonly string[];
  readonly name: string;
  readonly description?: string;
  readonly facets?: string;
  readonly imageUrl?: string;
  readonly types?: ReadonlyArray<{ readonly id: string; readonly name?: string }>;
  readonly score?: number;
  readonly rerankScore?: number;
  readonly ordinal?: number;
  readonly popularity?: number;
  readonly semanticSimilarity?: number;
  readonly lexicalScore?: number;
  readonly vectorScore?: number;
  readonly matchedLegs?: number;
  readonly semanticMode?: 'vector' | 'hybrid' | 'bm25' | 'typeahead' | 'exact';
}

interface RelaySearchWireHit {
  id?: string;
  spaceId?: string | null;
  spaceIds?: string[];
  spaceName?: string | null;
  spaceNames?: string[];
  score?: number;
  rerankScore?: number;
  ordinal?: number | null;
  lexicalScore?: number;
  vectorScore?: number;
  matchedLegs?: number | null;
  snippet?: string | null;
  name?: string | null;
  description?: string | null;
  facets?: string | null;
  imageUrl?: string | null;
  typeIds?: string[];
  typeNames?: string[];
  popularity?: number;
}

const MAX_VECTOR_SPACES_PER_CALL = 32;
const MAX_VECTOR_CHUNKS = 2;

const defaultSearchAuthBreaker = new CircuitBreaker({ cooldownMs: 5 * 60_000, failureThreshold: 4 });
const defaultVectorEmbedBreaker = new CircuitBreaker({
  cooldownMs: 5_000,
  maxCooldownMs: 30_000,
  failureThreshold: 5,
});

export function resetRelaySearchCircuitBreaker(): void {
  defaultSearchAuthBreaker.reset();
  defaultVectorEmbedBreaker.reset();
}

function readServerEnv(key: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return (proc?.env?.[key] ?? '').trim();
}

/**
 * Executes GeoDB Voyage-4 RaBitQ vector / hybrid / BM25 search via Relay (`POST /v1/search`)
 * with circuit-breaker protection and sanitized `matchedLegs` (`1 | 2 | 3` only).
 */
export async function queryRelaySemanticSearch(opts: {
  readonly query: string;
  readonly mode: 'vector' | 'hybrid' | 'bm25' | 'typeahead' | 'exact';
  /** Optional space IDs. Omit or pass `[]` for global unscoped search (routed to the unified search node on Relay). */
  readonly spaceIds?: readonly string[];
  /**
   * Optional hub Space IDs for the dense vector leg when `mode === 'hybrid'` and `spaceIds` is
   * omitted/empty: runs unscoped `chi` BM25 (~45ms) in parallel with scoped vector (~150ms)
   * instead of hitting NYC's multi-shard `every_space` hybrid cliff.
   */
  readonly vectorSpaceIds?: readonly string[];
  /** Demote long sentence-like news/claim headlines in lexical/typeahead results. */
  readonly suppressHeadlines?: boolean;
  /** Request server-side top-24 `voyage-rerank-2.5-lite` cross-encoder reranking on Relay. */
  readonly rerank?: boolean;
  /** Enable OSA Damerau-Levenshtein lexical fuzzy expansion on `bm25` and `hybrid` (default: `true`). */
  readonly fuzzy?: boolean;
  readonly limit?: number;
  readonly typeId?: string;
  /** Optional multi-type filter (e.g. live Ontology subtype closure, up to 32 IDs). */
  readonly typeIds?: readonly string[];
  /** Full query (with type noun restored) used if a typed search falls back to untyped retry. */
  readonly untypedFallbackQuery?: string;
  readonly alignOntology?: boolean;
  readonly nameOnly?: boolean;
  /** Optional seed entity UUID for 0ms stored-vector similarity (`POST /v1/search`). */
  readonly similarToEntityId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly authBreaker?: CircuitBreaker;
  readonly embedBreaker?: CircuitBreaker;
}): Promise<RelaySemanticHit[]> {
  if (opts.signal?.aborted) return [];
  const authBreaker = opts.authBreaker ?? defaultSearchAuthBreaker;
  const embedBreaker = opts.embedBreaker ?? defaultVectorEmbedBreaker;
  if (!authBreaker.canPass()) return [];
  if (opts.mode === 'vector' && !embedBreaker.canPass()) return [];
  if (readServerEnv('GEO_LIVE_TEST') === '0' && opts.relayToken === undefined) return [];

  const query = opts.query.trim();
  const similarTo =
    opts.similarToEntityId && isValidHexId(opts.similarToEntityId) ? normalizeHexId(opts.similarToEntityId) : undefined;
  const spaces = [...new Set((opts.spaceIds ?? []).filter(isValidHexId).map(s => normalizeHexId(s)))].slice(
    0,
    MAX_VECTOR_SPACES_PER_CALL * MAX_VECTOR_CHUNKS,
  );
  if (!query && !similarTo) return [];

  // Fast global hybrid: when unscoped (`spaces.length === 0`) and `vectorSpaceIds` are supplied,
  // run global curated `chi` BM25 in parallel with scoped NYC vector and fuse cleanly (0 503 cliff!).
  const vectorSpaces = [...new Set((opts.vectorSpaceIds ?? []).filter(isValidHexId).map(s => normalizeHexId(s)))].slice(
    0,
    MAX_VECTOR_SPACES_PER_CALL,
  );
  if (opts.mode === 'hybrid' && spaces.length === 0 && vectorSpaces.length > 0 && query) {
    const [lexHits, vecHits] = await Promise.all([
      queryRelaySemanticSearch({
        ...opts,
        mode: 'bm25',
        spaceIds: [],
        vectorSpaceIds: undefined,
      }),
      queryRelaySemanticSearch({
        ...opts,
        mode: 'vector',
        spaceIds: vectorSpaces,
        vectorSpaceIds: undefined,
      }),
    ]);
    const fused = new Map<string, RelaySemanticHit>();
    for (const h of lexHits) {
      fused.set(h.id, { ...h, matchedLegs: 1, semanticMode: 'hybrid' });
    }
    for (const h of vecHits) {
      const prev = fused.get(h.id);
      if (!prev) {
        fused.set(h.id, { ...h, matchedLegs: 2, semanticMode: 'hybrid' });
        continue;
      }
      const mergedSpaceIds = [
        ...new Set([
          ...(prev.spaceIds ?? (prev.space ? [prev.space] : [])),
          ...(h.spaceIds ?? (h.space ? [h.space] : [])),
        ]),
      ];
      const mergedSpaceNames = [
        ...new Set([
          ...(prev.spaceNames ?? (prev.spaceName ? [prev.spaceName] : [])),
          ...(h.spaceNames ?? (h.spaceName ? [h.spaceName] : [])),
        ]),
      ];
      const lexSim = prev.semanticSimilarity ?? 0.5;
      const vecSim = h.semanticSimilarity ?? 0.5;
      fused.set(h.id, {
        ...prev,
        ...(mergedSpaceIds.length > 0 ? { spaceIds: mergedSpaceIds } : {}),
        ...(mergedSpaceNames.length > 0 ? { spaceNames: mergedSpaceNames } : {}),
        description: (prev.description?.length ?? 0) >= (h.description?.length ?? 0) ? prev.description : h.description,
        imageUrl: resolveMediaUrl(prev.imageUrl || h.imageUrl) ?? undefined,
        types: (prev.types?.length ?? 0) > 0 ? prev.types : h.types,
        popularity: Math.max(prev.popularity ?? 0, h.popularity ?? 0),
        vectorScore: h.vectorScore,
        lexicalScore: prev.lexicalScore,
        matchedLegs: 3,
        semanticSimilarity: Math.min(0.99, 0.55 * Math.max(lexSim, vecSim) + 0.45 * Math.min(lexSim, vecSim) + 0.08),
        semanticMode: 'hybrid',
      });
    }
    const hybridRank = (h: RelaySemanticHit): number => {
      const { staticPrior } = computeCalibratedStaticPrior({
        authorityViews: h.popularity ?? 0,
        spaceCount: h.spaceIds?.length,
        description: h.description,
        imageUrl: h.imageUrl,
        types: h.types,
      });
      const headlinePenalty = opts.suppressHeadlines && isSentenceLikeHeadline(h.name, h.types) ? -0.35 : 0;
      return (h.semanticSimilarity ?? 0) + 0.14 * staticPrior + (h.matchedLegs === 3 ? 0.06 : 0) + headlinePenalty;
    };
    return [...fused.values()].sort((a, b) => hybridRank(b) - hybridRank(a)).slice(0, opts.limit ?? 36);
  }

  const relayOrigin = (
    opts.relayOrigin ??
    (readServerEnv('GEO_RELAY_ORIGIN') || 'https://relay.geobrowser.io')
  ).replace(/\/+$/, '');
  const relayToken = (opts.relayToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim();
  const f = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'GeoSDK-Search/2.3',
  };
  if (relayToken) headers.authorization = `Bearer ${relayToken}`;

  const chunks: string[][] =
    spaces.length === 0
      ? [[]]
      : (() => {
          const numChunks = Math.ceil(spaces.length / MAX_VECTOR_SPACES_PER_CALL);
          const out: string[][] = Array.from({ length: numChunks }, () => []);
          for (let i = 0; i < spaces.length; i++) {
            out[i % numChunks]!.push(spaces[i]!);
          }
          return out;
        })();
  const perChunkLimit = Math.min(40, Math.max(10, opts.limit ?? 18));

  const runChunk = async (chunkSpaces: string[]): Promise<RelaySemanticHit[]> => {
    if (opts.signal?.aborted) return [];
    const body: Record<string, unknown> = {
      query,
      mode: opts.mode,
      ...(chunkSpaces.length > 0 ? { spaceIds: chunkSpaces } : {}),
      limit: perChunkLimit,
      hydrate: 'card',
      alignOntology: opts.alignOntology ?? true,
      ...(similarTo ? { similarToEntityId: similarTo } : {}),
      ...(opts.nameOnly ? { nameOnly: true } : {}),
      ...(opts.rerank ? { rerank: true } : {}),
      ...(opts.mode === 'hybrid'
        ? {
            prefix: !/\s/.test(query),
            fuzzy: opts.fuzzy ?? true,
            tiePrior: true,
          }
        : opts.mode === 'bm25'
          ? { prefix: !/\s/.test(query), fuzzy: opts.fuzzy ?? true, tiePrior: true }
          : opts.mode === 'typeahead'
            ? { tiePrior: true }
            : {}),
    };
    const cleanTypeIds = [...new Set((opts.typeIds ?? []).filter(isValidHexId).map(t => normalizeHexId(t)))]
      .slice(0, 32)
      .sort();
    if (cleanTypeIds.length > 1) {
      body.typeIds = cleanTypeIds;
    } else if (cleanTypeIds.length === 1) {
      body.typeId = cleanTypeIds[0];
    } else if (opts.typeId && isValidHexId(opts.typeId)) {
      body.typeId = normalizeHexId(opts.typeId);
    }

    const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 2_200);
    const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

    try {
      let res = await f(`${relayOrigin}/v1/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: requestSignal,
      });
      // Self-heal GeoDB `ResourceExhausted` (`503`) on multi-shard large-type filters (`>8,192`
      // entities such as `Artwork`, `Company`, `Musician`): retry once untyped (`hydrate: 'card'`
      // still returns `typeIds` for 0ms client-side `isSubtypeOrSame` verification) and NEVER trip `authBreaker`!
      if (res.status === 503 && (body.typeId !== undefined || body.typeIds !== undefined)) {
        const untypedBody: Record<string, unknown> = {
          ...body,
          ...(opts.untypedFallbackQuery ? { query: opts.untypedFallbackQuery } : {}),
          limit: Math.min(32, perChunkLimit + 8),
        };
        delete untypedBody.typeId;
        delete untypedBody.typeIds;
        res = await f(`${relayOrigin}/v1/search`, {
          method: 'POST',
          headers,
          body: JSON.stringify(untypedBody),
          signal: requestSignal,
        });
        if (res.status === 503) return [];
      } else if (res.status === 503) {
        return [];
      }
      if (res.status === 429) {
        if (!requestSignal.aborted) {
          await new Promise<void>(resolve => setTimeout(resolve, 250));
          if (!requestSignal.aborted) {
            res = await f(`${relayOrigin}/v1/search`, {
              method: 'POST',
              headers,
              body: JSON.stringify(body),
              signal: requestSignal,
            });
          }
        }
        if (res.status === 429) return [];
      }
      if (res.status === 401 || res.status === 402 || res.status === 403) {
        authBreaker.tripAuthOrQuota();
        return [];
      }
      if (res.status === 400 && opts.mode === 'vector' && !similarTo) {
        const errBody = await res.text().catch(() => '');
        if (errBody.includes('"embedding"')) {
          embedBreaker.tripAuthOrQuota();
        }
        return [];
      }
      if (!res.ok) {
        // Never trip the global `authBreaker` on transient 5xx / 408 / 429 load errors;
        // `authBreaker` is reserved for definitive 401/402/403 auth/quota refusals above.
        if (opts.mode === 'vector' && res.status >= 500) {
          embedBreaker.recordFailure({ callerSignal: opts.signal, httpStatus: res.status });
        } else if (res.status < 500 && res.status !== 408 && res.status !== 429) {
          authBreaker.recordFailure({ callerSignal: opts.signal, httpStatus: res.status });
        }
        return [];
      }
      authBreaker.recordSuccess();
      if (opts.mode === 'vector') embedBreaker.recordSuccess();

      let data = (await res.json()) as { results?: RelaySearchWireHit[] };
      // Self-heal sparse/un-colocated typed hybrid/vector searches that return 0 rows (`200 OK`):
      // retry once untyped (`hydrate: 'card'` still carries `typeIds` for 0ms client-side filtering).
      if (
        (!data.results || data.results.length === 0) &&
        (opts.mode === 'hybrid' || opts.mode === 'vector') &&
        (body.typeId !== undefined || body.typeIds !== undefined) &&
        !requestSignal.aborted
      ) {
        const untypedBody: Record<string, unknown> = {
          ...body,
          ...(opts.untypedFallbackQuery ? { query: opts.untypedFallbackQuery } : {}),
          limit: Math.min(32, perChunkLimit + 8),
        };
        delete untypedBody.typeId;
        delete untypedBody.typeIds;
        const retryRes = await f(`${relayOrigin}/v1/search`, {
          method: 'POST',
          headers,
          body: JSON.stringify(untypedBody),
          signal: requestSignal,
        }).catch(() => null);
        if (retryRes?.ok) {
          data = (await retryRes.json()) as { results?: RelaySearchWireHit[] };
        }
      }

      const liveGraph = getCachedLiveOntologyGraph();
      const rawResults = data.results ?? [];
      const isLexicalMode = opts.mode === 'bm25' || opts.mode === 'typeahead' || opts.mode === 'exact';
      let maxChunkScore = 0;
      if (isLexicalMode) {
        for (const h of rawResults) {
          if (typeof h.score === 'number' && Number.isFinite(h.score) && h.score > maxChunkScore) {
            maxChunkScore = h.score;
          }
        }
      }

      const out: RelaySemanticHit[] = [];
      for (let rankInChunk = 0; rankInChunk < rawResults.length; rankInChunk++) {
        const h = rawResults[rankInChunk]!;
        const id = h.id && isValidHexId(h.id) ? normalizeHexId(h.id) : '';
        const space = h.spaceId && isValidHexId(h.spaceId) ? normalizeHexId(h.spaceId) : '';
        const rawSnippet = (h.snippet || '').trim();
        const snippetTitle =
          rawSnippet.length > 0 && rawSnippet.length <= 80 && !/[\r\n]/.test(rawSnippet) ? rawSnippet : '';
        const name = (h.name || '').trim() || snippetTitle;
        if (!id || !name) continue;
        const typeIds = h.typeIds ?? [];
        const typeNames = h.typeNames ?? [];
        const types: Array<{ id: string; name: string }> = [];
        const n = Math.max(typeIds.length, typeNames.length);
        for (let i = 0; i < n; i++) {
          const tid = typeIds[i] && isValidHexId(typeIds[i]!) ? normalizeHexId(typeIds[i]!) : '';
          const tname = (typeNames[i] || '').trim() || (tid ? (liveGraph?.typeNameById.get(tid) ?? '') : '');
          if (tid || tname) types.push({ id: tid, name: tname });
        }
        const rawScore = typeof h.score === 'number' && Number.isFinite(h.score) ? h.score : 0;
        const vecRaw = typeof h.vectorScore === 'number' && Number.isFinite(h.vectorScore) ? h.vectorScore : undefined;
        const lexRaw =
          typeof h.lexicalScore === 'number' && Number.isFinite(h.lexicalScore) ? h.lexicalScore : undefined;

        // Guard against legacy Relay builds where `matchedLegs` held the 1-based rank ordinal (`1..K`).
        // Under RRF (`k0 = 60`), any single-leg hit has `score <= 1 / 61` (`~0.016393`).
        let matchedLegs: number | undefined;
        if (opts.mode === 'hybrid' && rawScore > 0 && rawScore <= 0.04) {
          matchedLegs = rawScore > 1 / 61 + 1e-9 ? 3 : 2;
        } else if (
          typeof h.matchedLegs === 'number' &&
          Number.isFinite(h.matchedLegs) &&
          h.matchedLegs >= 1 &&
          h.matchedLegs <= 3 &&
          h.ordinal !== undefined
        ) {
          matchedLegs = Math.trunc(h.matchedLegs);
        }

        // For multi-chunk lexical searches (`bm25` / `typeahead` / `exact`), raw BM25 scores are on
        // incomparable per-chunk IDF scales (small spaces like `Cooking` emit 2-3x higher raw scores
        // than large hubs like `Places` / `AI` / `Finance`). Normalize per chunk so every chunk
        // contributes fairly and never saturates to a flat `0.95`!
        const chunkRankNorm = 12 / (12 + rankInChunk);
        const normLexScore = isLexicalMode
          ? 0.65 * (maxChunkScore > 0 ? Math.max(0, rawScore) / maxChunkScore : chunkRankNorm) + 0.35 * chunkRankNorm
          : rawScore;
        // Typeahead emits flat distance-bucket scores (e.g. `0.346`); keep it strictly below
        // genuine hybrid/vector/bm25 semantic similarities so prefix fallbacks never hijack rank #1.
        const semanticSimilarity =
          opts.mode === 'typeahead'
            ? Math.min(0.55, 0.25 + 0.3 * normLexScore)
            : isLexicalMode
              ? Math.min(0.95, 0.45 + 0.5 * normLexScore)
              : vecRaw !== undefined
                ? Math.max(0, Math.min(1, 1 - vecRaw))
                : opts.mode === 'vector'
                  ? Math.max(0, Math.min(1, 1 - rawScore))
                  : Math.min(0.95, 0.52 + Math.min(0.43, rawScore * 12));

        const primarySpace = space || chunkSpaces[0] || '';
        const allSpaceIds = [
          ...new Set(
            [
              ...(h.spaceIds ?? []).filter(isValidHexId).map(s => normalizeHexId(s)),
              ...(primarySpace ? [primarySpace] : []),
            ].filter(Boolean),
          ),
        ];
        const allSpaceNames = [
          ...new Set(
            [...(h.spaceNames ?? []), ...(h.spaceName ? [h.spaceName] : [])].map(s => s.trim()).filter(Boolean),
          ),
        ];
        out.push({
          id,
          space: primarySpace,
          ...(allSpaceIds.length > 0 ? { spaceIds: allSpaceIds } : {}),
          spaceName: (h.spaceName || '').trim() || allSpaceNames[0] || undefined,
          ...(allSpaceNames.length > 0 ? { spaceNames: allSpaceNames } : {}),
          name,
          description: (h.description || '').trim() || undefined,
          facets: (h.facets || '').trim() || undefined,
          imageUrl: resolveMediaUrl(h.imageUrl) ?? undefined,
          types,
          score: isLexicalMode && chunks.length > 1 ? normLexScore : rawScore,
          ...(typeof h.rerankScore === 'number' && Number.isFinite(h.rerankScore)
            ? { rerankScore: h.rerankScore }
            : {}),
          ordinal: typeof h.ordinal === 'number' ? h.ordinal : undefined,
          lexicalScore: lexRaw,
          vectorScore: vecRaw,
          matchedLegs,
          popularity: typeof h.popularity === 'number' && Number.isFinite(h.popularity) ? h.popularity : 0,
          semanticSimilarity,
          semanticMode: opts.mode,
        });
      }
      return out;
    } catch {
      // Transient transport / timeout failures must not open the 5-minute global `authBreaker`.
      return [];
    }
  };

  const cardRichness = (h: RelaySemanticHit): number =>
    (h.description ? 2 : 0) +
    (h.imageUrl ? 2 : 0) +
    ((h.types?.length ?? 0) > 0 ? 2 : 0) +
    ((h.popularity ?? 0) > 0 ? 2 : 0);

  const chunkResults = await Promise.all(chunks.map(runChunk));
  const merged = new Map<string, RelaySemanticHit>();
  for (const list of chunkResults) {
    for (const hit of list) {
      const prev = merged.get(hit.id);
      if (!prev) {
        merged.set(hit.id, hit);
        continue;
      }
      const prevRich = cardRichness(prev);
      const hitRich = cardRichness(hit);
      const useHitPrimary =
        hitRich > prevRich || (hitRich === prevRich && (hit.semanticSimilarity ?? 0) > (prev.semanticSimilarity ?? 0));
      const base = useHitPrimary ? hit : prev;
      const other = useHitPrimary ? prev : hit;
      const mergedSpaceIds = [
        ...new Set([
          ...(base.spaceIds ?? (base.space ? [base.space] : [])),
          ...(other.spaceIds ?? (other.space ? [other.space] : [])),
        ]),
      ];
      const mergedSpaceNames = [
        ...new Set([
          ...(base.spaceNames ?? (base.spaceName ? [base.spaceName] : [])),
          ...(other.spaceNames ?? (other.spaceName ? [other.spaceName] : [])),
        ]),
      ];
      merged.set(hit.id, {
        ...base,
        ...(mergedSpaceIds.length > 0 ? { spaceIds: mergedSpaceIds } : {}),
        ...(mergedSpaceNames.length > 0 ? { spaceNames: mergedSpaceNames } : {}),
        description:
          (base.description?.length ?? 0) >= (other.description?.length ?? 0) ? base.description : other.description,
        imageUrl: resolveMediaUrl(base.imageUrl || other.imageUrl) ?? undefined,
        types: (base.types?.length ?? 0) > 0 ? base.types : other.types,
        popularity: Math.max(base.popularity ?? 0, other.popularity ?? 0),
        score: Math.max(base.score ?? 0, other.score ?? 0),
        semanticSimilarity: Math.max(base.semanticSimilarity ?? 0, other.semanticSimilarity ?? 0),
        ...(base.rerankScore !== undefined || other.rerankScore !== undefined
          ? { rerankScore: Math.max(base.rerankScore ?? -Infinity, other.rerankScore ?? -Infinity) }
          : {}),
      });
    }
  }
  const mergeRankKey = (h: RelaySemanticHit): number => {
    const sim = h.semanticSimilarity ?? 0;
    const { staticPrior } = computeCalibratedStaticPrior({
      authorityViews: h.popularity ?? 0,
      spaceCount: h.spaceIds?.length,
      description: h.description,
      imageUrl: h.imageUrl,
      types: h.types,
    });
    const headlinePenalty = opts.suppressHeadlines && isSentenceLikeHeadline(h.name, h.types) ? -0.35 : 0;
    const richTiebreak = cardRichness(h) * 0.003 + 0.09 * staticPrior + headlinePenalty;
    return sim + richTiebreak;
  };
  return [...merged.values()]
    .sort((a, b) =>
      compareTwoTierRank(
        { rerankScore: a.rerankScore, fallbackScore: mergeRankKey(a) },
        { rerankScore: b.rerankScore, fallbackScore: mergeRankKey(b) },
      ),
    )
    .slice(0, opts.limit ?? 36);
}
