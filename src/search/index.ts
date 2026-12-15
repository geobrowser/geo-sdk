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
 *   - Circuit-breaker-protected Relay `/v1/knowledge/search` semantic/hybrid transport
 */

import { isValidHexId, normalizeHexId } from '../relay/identity.js';
import { getCachedLiveOntologyGraph } from './ontology.js';
import { CircuitBreaker, isAbortError } from './state-machines.js';

export * from './gazetteer.js';
export * from './gql-compiler.js';
export * from './lexicon.js';
export * from './ontology.js';
export * from './plan-ir.js';
export * from './rerank.js';
export * from './scorer.js';
export * from './state-machines.js';

export interface RelaySemanticHit {
  readonly id: string;
  readonly space: string;
  readonly spaceName?: string;
  readonly name: string;
  readonly description?: string;
  readonly imageUrl?: string;
  readonly types?: ReadonlyArray<{ readonly id: string; readonly name?: string }>;
  readonly score?: number;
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
  spaceName?: string | null;
  score?: number;
  ordinal?: number | null;
  lexicalScore?: number;
  vectorScore?: number;
  matchedLegs?: number | null;
  snippet?: string | null;
  name?: string | null;
  description?: string | null;
  imageUrl?: string | null;
  typeIds?: string[];
  typeNames?: string[];
  popularity?: number;
}

const MAX_VECTOR_SPACES_PER_CALL = 12;
const MAX_VECTOR_CHUNKS = 2;

const defaultSearchAuthBreaker = new CircuitBreaker({ cooldownMs: 5 * 60_000, failureThreshold: 4 });
const defaultVectorEmbedBreaker = new CircuitBreaker({ cooldownMs: 5 * 60_000, failureThreshold: 2 });

export function resetRelaySearchCircuitBreaker(): void {
  defaultSearchAuthBreaker.reset();
  defaultVectorEmbedBreaker.reset();
}

function readServerEnv(key: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return (proc?.env?.[key] ?? '').trim();
}

/**
 * Executes GeoDB Voyage-4 RaBitQ vector / hybrid / BM25 search via Relay (`POST /v1/knowledge/search`)
 * with circuit-breaker protection and sanitized `matchedLegs` (`1 | 2 | 3` only).
 */
export async function queryRelaySemanticSearch(opts: {
  readonly query: string;
  readonly mode: 'vector' | 'hybrid' | 'bm25' | 'typeahead' | 'exact';
  readonly spaceIds: readonly string[];
  readonly limit?: number;
  readonly typeId?: string;
  /** Optional multi-type filter (e.g. live Ontology subtype closure, up to 32 IDs). */
  readonly typeIds?: readonly string[];
  readonly alignOntology?: boolean;
  readonly nameOnly?: boolean;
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
  const spaces = [...new Set(opts.spaceIds.filter(isValidHexId).map(s => normalizeHexId(s)))].slice(
    0,
    MAX_VECTOR_SPACES_PER_CALL * MAX_VECTOR_CHUNKS,
  );
  if (!query || spaces.length === 0) return [];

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

  const numChunks = Math.ceil(spaces.length / MAX_VECTOR_SPACES_PER_CALL);
  const chunks: string[][] = Array.from({ length: numChunks }, () => []);
  for (let i = 0; i < spaces.length; i++) {
    chunks[i % numChunks]!.push(spaces[i]!);
  }
  const perChunkLimit = Math.min(32, Math.max(10, opts.limit ?? 18));

  const runChunk = async (chunkSpaces: string[]): Promise<RelaySemanticHit[]> => {
    if (opts.signal?.aborted) return [];
    const body: Record<string, unknown> = {
      query,
      mode: opts.mode,
      spaceIds: chunkSpaces,
      limit: perChunkLimit,
      hydrate: 'card',
      alignOntology: opts.alignOntology ?? true,
      ...(opts.nameOnly ? { nameOnly: true } : {}),
      ...(opts.mode === 'hybrid'
        ? { prefix: true, fuzzy: true, tiePrior: true }
        : opts.mode === 'bm25'
          ? { prefix: true, fuzzy: false, tiePrior: true }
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
      let res = await f(`${relayOrigin}/v1/knowledge/search`, {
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
          limit: Math.min(32, perChunkLimit + 8),
        };
        delete untypedBody.typeId;
        delete untypedBody.typeIds;
        res = await f(`${relayOrigin}/v1/knowledge/search`, {
          method: 'POST',
          headers,
          body: JSON.stringify(untypedBody),
          signal: requestSignal,
        });
        if (res.status === 503) return [];
      } else if (res.status === 503) {
        return [];
      }
      if (res.status === 401 || res.status === 402 || res.status === 403) {
        authBreaker.tripAuthOrQuota();
        return [];
      }
      if (res.status === 400 && opts.mode === 'vector') {
        const errBody = await res.text().catch(() => '');
        if (errBody.includes('"embedding"')) {
          embedBreaker.tripAuthOrQuota();
        }
        return [];
      }
      if (!res.ok) {
        authBreaker.recordFailure({ callerSignal: opts.signal });
        return [];
      }
      authBreaker.recordSuccess();
      if (opts.mode === 'vector') embedBreaker.recordSuccess();

      const data = (await res.json()) as { results?: RelaySearchWireHit[] };
      const liveGraph = getCachedLiveOntologyGraph();
      const out: RelaySemanticHit[] = [];
      for (const h of data.results ?? []) {
        const id = h.id && isValidHexId(h.id) ? normalizeHexId(h.id) : '';
        const space = h.spaceId && isValidHexId(h.spaceId) ? normalizeHexId(h.spaceId) : '';
        const name = (h.name || '').trim();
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

        const semanticSimilarity =
          vecRaw !== undefined
            ? Math.max(0, Math.min(1, 1 - vecRaw))
            : opts.mode === 'vector'
              ? Math.max(0, Math.min(1, 1 - rawScore))
              : Math.min(0.95, 0.52 + Math.min(0.43, rawScore * 12));

        out.push({
          id,
          space: space || chunkSpaces[0]!,
          spaceName: (h.spaceName || '').trim() || undefined,
          name,
          description: (h.description || '').trim() || undefined,
          imageUrl: (h.imageUrl || '').trim() || undefined,
          types,
          score: rawScore,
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
    } catch (err) {
      if (!opts.signal?.aborted && !isAbortError(err)) {
        authBreaker.recordFailure({ callerSignal: opts.signal, error: err });
      }
      return [];
    }
  };

  const chunkResults = await Promise.all(chunks.map(runChunk));
  const merged = new Map<string, RelaySemanticHit>();
  for (const list of chunkResults) {
    for (const hit of list) {
      const prev = merged.get(hit.id);
      if (!prev || (hit.semanticSimilarity ?? 0) > (prev.semanticSimilarity ?? 0)) {
        merged.set(hit.id, hit);
      }
    }
  }
  return [...merged.values()]
    .sort((a, b) => (b.semanticSimilarity ?? 0) - (a.semanticSimilarity ?? 0))
    .slice(0, opts.limit ?? 36);
}
