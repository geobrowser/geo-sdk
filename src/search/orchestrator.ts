/**
 * `@geoprotocol/geo-sdk/search` — Self-contained Relay + `chi` SOTA Smart Search Orchestrator.
 *
 * Zero Tables dependency, zero LLMs in the query hot path:
 *   1. Warms Relay's cached `GET /v1/knowledge/ontology` DAG (0ms after first call).
 *   2. Launches parallel 1-RTT waves at `t = 0ms`:
 *        - Unscoped global curated lexical (`chi` via Relay `POST /v1/knowledge/search`, ~45ms NYC)
 *        - Scoped semantic Voyage-4 RaBitQ vector across top Ontology-routed Spaces (~150ms NYC)
 *        - Parameterized single-edge ISO GQL (`POST /v1/knowledge/query`) on structured location/creator slots
 *   3. Fuses waves via DBSF, `spaceIds.length` cross-graph authority (`computeCalibratedStaticPrior`),
 *      multi-space domain affinity (`matchesAnySpace`), structural headline/claim damping
 *      (`isSentenceLikeHeadline`), optional selective `voyage-rerank-2.5-lite`, and Ontology-DAG MMR.
 */

import { isValidHexId, normalizeHexId, SYS } from '../relay/identity.js';
import { compileSearchIntentToGql, executeRelaySearchGql, type SearchWireRawCell } from './gql-compiler.js';
import { queryRelaySemanticSearch, type RelaySemanticHit } from './index.js';
import {
  buildDynamicOntologyIndex,
  type DynamicOntologyIndex,
  expandPushdownTypeIds,
  isSubtypeOrSame,
  type LiveOntologyGraph,
  lookupOntologyPropertyId,
  type OntologyPropertyMap,
  type OntologySeedApp,
  type OntologySeedType,
  reconcileTypesWithLiveOntology,
  resolveCreatorEdgeIds,
  selectTopOntologyRoutedSpaces,
  warmLiveOntologyGraph,
} from './ontology.js';
import { compileQueryToIr, type ParsedNlIntent, parseNaturalLanguageIntent, type QueryIr } from './plan-ir.js';
import { isVoyageRerankConfigured, rerankCandidatesWithVoyage, shouldTriggerCrossEncoderRerank } from './rerank.js';
import {
  applyTypeAwareMmr,
  canonicalTitleKey,
  computeCalibratedStaticPrior,
  computeDbsfNormalizedScores,
  isSentenceLikeHeadline,
  matchesAnySpace,
} from './scorer.js';
import { SearchCancellationTree } from './state-machines.js';

export interface SmartSearchOptions {
  readonly query: string;
  /** Optional Space filter. Omit or pass `[]` for global search across all curated Spaces via `chi`. */
  readonly spaceIds?: readonly string[];
  /** Maximum results to return (default `12`, clamped `1..48`). */
  readonly limit?: number;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  /** Per-wave request timeout in ms (default `2200`). */
  readonly timeoutMs?: number;
  /** Optional explicit Voyage API key to enable selective top-24 cross-encoder reranking. */
  readonly voyageApiKey?: string;
  /** Optional pre-built ontology index (otherwise derived lazily from `LiveOntologyGraph`). */
  readonly ontology?: DynamicOntologyIndex;
  /** Optional pre-warmed `LiveOntologyGraph` (otherwise warmed from Relay `GET /v1/knowledge/ontology`). */
  readonly liveGraph?: LiveOntologyGraph | null;
}

export interface SmartSearchHit {
  readonly id: string;
  readonly spaceId: string;
  readonly spaceIds: readonly string[];
  readonly spaceName?: string;
  readonly spaceNames?: readonly string[];
  readonly name: string;
  readonly description?: string;
  readonly imageUrl?: string;
  readonly types: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly popularity: number;
  readonly score: number;
  readonly sources: readonly ('lexical' | 'vector' | 'gql')[];
}

export interface SmartSearchResult {
  readonly query: string;
  readonly intent: ParsedNlIntent;
  readonly ir: QueryIr;
  readonly results: readonly SmartSearchHit[];
  readonly timingMs: number;
  readonly waves: {
    readonly lexicalHits: number;
    readonly vectorHits: number;
    readonly gqlHits: number;
    readonly reranked: boolean;
  };
}

let cachedDerivedOntology: { graph: LiveOntologyGraph; index: DynamicOntologyIndex } | null = null;

/**
 * Compiles a live `LiveOntologyGraph` (from Relay `GET /v1/knowledge/ontology`) into a
 * zero-hardcoding `DynamicOntologyIndex` for intent parsing, type routing, and GQL compilation.
 */
export function buildOntologyIndexFromLiveGraph(graph: LiveOntologyGraph): DynamicOntologyIndex {
  if (cachedDerivedOntology?.graph === graph) return cachedDerivedOntology.index;

  const types: OntologySeedType[] = [];
  const spaceTypeRefs = new Map<string, Array<{ typeId: string; name: string; weight: number }>>();

  for (const [id, name] of graph.typeNameById) {
    if (graph.nonIndexedTypeIds.has(id)) continue;
    types.push({ id, name });
    const sids = graph.typeSpaceIdsById.get(id) ?? [];
    for (let i = 0; i < sids.length; i++) {
      const sid = sids[i];
      if (!sid) continue;
      let list = spaceTypeRefs.get(sid);
      if (!list) {
        list = [];
        spaceTypeRefs.set(sid, list);
      }
      list.push({ typeId: id, name, weight: Math.max(1, 10 - i) });
    }
  }

  const apps: OntologySeedApp[] = [];
  for (const [sid, refs] of spaceTypeRefs) {
    apps.push({
      id: sid,
      label: sid.slice(0, 8),
      spaces: [sid],
      typeRefs: refs,
    });
  }

  const propIds: Partial<OntologyPropertyMap> = {
    locatedIn: lookupOntologyPropertyId(graph, 'located in', 'locatedin') ?? undefined,
    location: lookupOntologyPropertyId(graph, 'location') ?? undefined,
    country: lookupOntologyPropertyId(graph, 'country') ?? undefined,
    city: lookupOntologyPropertyId(graph, 'city') ?? undefined,
    headquarters: lookupOntologyPropertyId(graph, 'headquarters', 'headquartered in') ?? undefined,
    countryOfOrigin: lookupOntologyPropertyId(graph, 'country of origin', 'origin country') ?? undefined,
    streetAddress: lookupOntologyPropertyId(graph, 'street address', 'address') ?? undefined,
    genre: lookupOntologyPropertyId(graph, 'genre') ?? undefined,
    genres: lookupOntologyPropertyId(graph, 'genres') ?? undefined,
    cuisine: lookupOntologyPropertyId(graph, 'cuisine', 'cuisines') ?? undefined,
    artMovement: lookupOntologyPropertyId(graph, 'art movement', 'movement') ?? undefined,
    author: lookupOntologyPropertyId(graph, 'author') ?? undefined,
    authors: lookupOntologyPropertyId(graph, 'authors') ?? undefined,
    director: lookupOntologyPropertyId(graph, 'director', 'directed by') ?? undefined,
    performer: lookupOntologyPropertyId(graph, 'performer', 'artist', 'band') ?? undefined,
    creator: lookupOntologyPropertyId(graph, 'creator', 'created by') ?? undefined,
    wikipediaViews: lookupOntologyPropertyId(graph, 'wikipedia views', 'page views', 'views') ?? undefined,
    averageRating: lookupOntologyPropertyId(graph, 'average rating', 'rating') ?? undefined,
    michelinStars: lookupOntologyPropertyId(graph, 'michelin stars') ?? undefined,
    bestFor: lookupOntologyPropertyId(graph, 'best for') ?? undefined,
    bestSeason: lookupOntologyPropertyId(graph, 'best season') ?? undefined,
    year: lookupOntologyPropertyId(graph, 'year', 'release year') ?? undefined,
    publicationDate: lookupOntologyPropertyId(graph, 'publication date', 'release date') ?? undefined,
    sport: lookupOntologyPropertyId(graph, 'sport') ?? undefined,
    architecturalStyle: lookupOntologyPropertyId(graph, 'architectural style') ?? undefined,
    priceTier: lookupOntologyPropertyId(graph, 'price tier', 'price range') ?? undefined,
    developer: lookupOntologyPropertyId(graph, 'developer', 'developed by') ?? undefined,
  };

  const index = buildDynamicOntologyIndex({ types, apps, propIds });
  cachedDerivedOntology = { graph, index };
  return index;
}

const EMPTY_ONTOLOGY: DynamicOntologyIndex = buildDynamicOntologyIndex({
  types: [],
  apps: [],
  propIds: {},
});

const NEWS_CLAIM_QUERY_RE =
  /\b(?:news|claim|claims|article|articles|headline|headlines|quote|quotes|politics|policy|bill|law|ruling)\b/i;

function tokenOverlapRatio(queryTokens: readonly string[], text: string): number {
  if (queryTokens.length === 0 || !text) return 0;
  const lower = text.toLowerCase();
  let matched = 0;
  for (const tok of queryTokens) {
    if (lower.includes(tok)) matched++;
  }
  return matched / queryTokens.length;
}

function mergeStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  const out = new Set<string>();
  if (a) for (const s of a) if (s) out.add(s);
  if (b) for (const s of b) if (s) out.add(s);
  return [...out];
}

interface CandidateAccumulator {
  id: string;
  spaceId: string;
  spaceIds: Set<string>;
  spaceName?: string;
  spaceNames: Set<string>;
  name: string;
  description?: string;
  imageUrl?: string;
  types: Array<{ id: string; name: string }>;
  popularity: number;
  sources: Set<'lexical' | 'vector' | 'gql'>;
  lexScore: number;
  vecScore: number;
  gqlScore: number;
  score: number;
}

/**
 * Self-contained Relay + `chi` SOTA natural-language search orchestrator.
 *
 * Uses zero Tables endpoints and zero LLMs: runs global unscoped lexical search on `chi`,
 * Ontology-routed dense vector search on Relay, and parameterized ISO GQL when structured
 * location/creator constraints are detected, then fuses with DBSF, cross-space reach prior,
 * multi-space affinity, headline damping, optional Voyage reranking, and Ontology-DAG MMR.
 */
export async function smartSearch(opts: SmartSearchOptions): Promise<SmartSearchResult> {
  const t0 = performance.now();
  const query = opts.query.trim();
  const limit = Math.max(1, Math.min(48, Math.trunc(opts.limit ?? 12)));
  const explicitSpaces = [...new Set((opts.spaceIds ?? []).filter(isValidHexId).map(s => normalizeHexId(s)))];
  const isScoped = explicitSpaces.length > 0;

  const liveGraph =
    opts.liveGraph !== undefined
      ? opts.liveGraph
      : await warmLiveOntologyGraph({
          relayOrigin: opts.relayOrigin,
          relayToken: opts.relayToken,
          fetchImpl: opts.fetchImpl,
          timeoutMs: Math.min(1_500, opts.timeoutMs ?? 2_200),
        });

  const ontology = opts.ontology ?? (liveGraph ? buildOntologyIndexFromLiveGraph(liveGraph) : EMPTY_ONTOLOGY);

  const intent = parseNaturalLanguageIntent(query, ontology);
  const ir = compileQueryToIr(query, intent, ontology);

  if (!query) {
    return {
      query,
      intent,
      ir,
      results: [],
      timingMs: Math.round(performance.now() - t0),
      waves: { lexicalHits: 0, vectorHits: 0, gqlHits: 0, reranked: false },
    };
  }

  const reconciledTypes = reconcileTypesWithLiveOntology({
    preferredTypes: intent.matchedTypes,
    qualifierTokens: intent.qualifierTokens,
    ontology,
    liveGraph,
  });
  const pushdownTypeIds = expandPushdownTypeIds(liveGraph, reconciledTypes, 24);
  const preferredTypeIds = new Set<string>(reconciledTypes.map(t => t.id));
  for (const tid of pushdownTypeIds) preferredTypeIds.add(tid);

  // Domain-routed Spaces for vector search and multi-space affinity scoring
  const routedTypeSpaces: string[] = [];
  for (const t of reconciledTypes) {
    for (const sid of t.primarySpaceIds) routedTypeSpaces.push(sid);
    for (const sid of t.spaceIds) routedTypeSpaces.push(sid);
    for (const sid of liveGraph?.typeSpaceIdsById.get(t.id) ?? []) routedTypeSpaces.push(sid);
  }
  const vectorSpaces = isScoped
    ? explicitSpaces.slice(0, 12)
    : selectTopOntologyRoutedSpaces(liveGraph, routedTypeSpaces, 12);
  const targetAffinitySpaces = new Set<string>(isScoped ? explicitSpaces : [...new Set(routedTypeSpaces)].slice(0, 16));

  const cancel = new SearchCancellationTree({ callerSignal: opts.signal });
  const waveTimeout = opts.timeoutMs ?? 2_200;
  const commonRelay = {
    relayOrigin: opts.relayOrigin,
    relayToken: opts.relayToken,
    fetchImpl: opts.fetchImpl,
    timeoutMs: waveTimeout,
    signal: cancel.waveSignal,
  };

  // Wave 1: Global curated lexical on `chi` (1 unscoped call covers all 2,174 curated Spaces!)
  const lexQuery = ir.semanticQuery.trim() || intent.coreSearchQuery.trim() || query;
  const lexPromises: Array<Promise<RelaySemanticHit[]>> = [];
  if (pushdownTypeIds.length > 0) {
    lexPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: lexQuery,
        mode: 'bm25',
        ...(isScoped ? { spaceIds: explicitSpaces } : {}),
        typeIds: pushdownTypeIds,
        limit: Math.max(20, limit * 2),
      }),
    );
  }
  // Always include untyped global BM25 so exact entity names or subtyped entities never miss
  lexPromises.push(
    queryRelaySemanticSearch({
      ...commonRelay,
      query,
      mode: 'bm25',
      ...(isScoped ? { spaceIds: explicitSpaces } : {}),
      limit: Math.max(20, limit * 2),
    }),
  );
  if (intent.executionPlan === 'exact_lookup' && query.length <= 24) {
    lexPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query,
        mode: 'typeahead',
        ...(isScoped ? { spaceIds: explicitSpaces } : {}),
        limit: Math.max(12, limit),
      }),
    );
  }

  // Wave 2: Dense semantic vector across Ontology-routed Spaces (never multi-shard unscoped 503!)
  const vectorPromise: Promise<RelaySemanticHit[]> =
    vectorSpaces.length > 0
      ? queryRelaySemanticSearch({
          ...commonRelay,
          query: ir.semanticQuery.trim() || query,
          mode: isScoped ? 'hybrid' : 'vector',
          spaceIds: vectorSpaces,
          ...(pushdownTypeIds.length > 0 ? { typeIds: pushdownTypeIds } : {}),
          limit: Math.max(20, limit * 2),
        })
      : Promise.resolve([]);

  // Wave 3: Parameterized single-edge ISO GQL when structured location/creator slots exist
  const gqlPromise: Promise<RelaySemanticHit[]> = (async () => {
    if (!reconciledTypes[0] || (!intent.locationPhrase && !intent.creatorPhrase) || !liveGraph) {
      return [];
    }
    const targetType = reconciledTypes[0];
    const creatorProps = resolveCreatorEdgeIds({
      creatorVerb: intent.creatorVerb,
      targetType,
      ontology,
    });
    const plans = compileSearchIntentToGql({
      intent,
      ontology,
      targetType,
      projectedProps: [SYS.Name, SYS.Description].filter(Boolean),
      creatorProps,
      liveGraph,
      limit: Math.max(20, limit * 2),
    });
    if (plans.length === 0) return [];
    // Include target domain Spaces (top 4) plus Places (for location joins) and People (for creator joins)
    // so cross-space `p.Name = $p0` / `c.Name = $p0` .pv seeks resolve cleanly in ~150-300ms!
    const joinTargetSpaces: string[] = [];
    if (intent.locationPhrase) {
      for (const phrase of ['city', 'place', 'country']) {
        for (const tid of liveGraph.typeIdsByPhrase.get(phrase) ?? []) {
          const sid = liveGraph.typeSpaceIdsById.get(tid)?.[0];
          if (sid) joinTargetSpaces.push(sid);
        }
      }
    }
    if (intent.creatorPhrase) {
      for (const tid of liveGraph.typeIdsByPhrase.get('person') ?? []) {
        const sid = liveGraph.typeSpaceIdsById.get(tid)?.[0];
        if (sid) joinTargetSpaces.push(sid);
      }
    }
    const gqlSpaces = [
      ...new Set([...(isScoped ? explicitSpaces : routedTypeSpaces).slice(0, 4), ...joinTargetSpaces]),
    ].slice(0, 6);
    if (gqlSpaces.length === 0) return [];

    const readCellText = (cell: SearchWireRawCell | undefined): string => {
      if (!cell) return '';
      if ((cell.type === 'scalar' || cell.type === 'value') && typeof cell.value === 'string') {
        return cell.value.trim();
      }
      if (cell.type === 'entity' && typeof cell.name === 'string') {
        return cell.name.trim();
      }
      return '';
    };

    const settled = await Promise.all(
      plans.slice(0, 2).map(async plan => {
        const rows = await executeRelaySearchGql({
          compiled: plan,
          spaceIds: gqlSpaces,
          relayOrigin: opts.relayOrigin,
          relayToken: opts.relayToken,
          fetchImpl: opts.fetchImpl,
          timeoutMs: waveTimeout,
          signal: cancel.waveSignal,
        });
        if (!rows) return [] as RelaySemanticHit[];
        return rows
          .map((r): RelaySemanticHit | null => {
            const name = readCellText(r.cells[SYS.Name]);
            if (!name) return null;
            const description = readCellText(r.cells[SYS.Description]) || undefined;
            return {
              id: r.entityId,
              space: r.sourceSpace,
              spaceIds: r.sourceSpace ? [r.sourceSpace] : undefined,
              name,
              description,
              types: [{ id: targetType.id, name: targetType.name }],
              popularity: 0,
              score: 1.0,
            };
          })
          .filter((x): x is RelaySemanticHit => x !== null);
      }),
    );
    return settled.flat();
  })();

  const [lexLists, vecHits, gqlHits] = await Promise.all([Promise.all(lexPromises), vectorPromise, gqlPromise]);
  cancel.completeWaves();

  const lexHits = lexLists.flat();

  // DBSF normalize each wave independently
  const toNormMap = (items: readonly RelaySemanticHit[], rawFn: (h: RelaySemanticHit, i: number) => number) => {
    const scores = computeDbsfNormalizedScores(items.map(rawFn));
    const m = new Map<string, number>();
    for (let i = 0; i < items.length; i++) {
      const id = items[i]?.id;
      const s = scores[i] ?? 0;
      if (id && s > (m.get(id) ?? -1)) m.set(id, s);
    }
    return m;
  };
  const lexNorm = toNormMap(lexHits, h => h.score ?? h.semanticSimilarity ?? 0);
  const vecNorm = toNormMap(vecHits, h => h.semanticSimilarity ?? h.score ?? 0);
  const gqlNorm = toNormMap(gqlHits, (_h, i) => 1 / (1 + i * 0.05));

  const byId = new Map<string, CandidateAccumulator>();
  const absorb = (hit: RelaySemanticHit, source: 'lexical' | 'vector' | 'gql', normScore: number) => {
    const existing = byId.get(hit.id);
    if (!existing) {
      const spaceIds = new Set<string>(mergeStrings(hit.spaceIds, hit.space ? [hit.space] : []));
      const spaceNames = new Set<string>(mergeStrings(hit.spaceNames, hit.spaceName ? [hit.spaceName] : []));
      byId.set(hit.id, {
        id: hit.id,
        spaceId: hit.space || [...spaceIds][0] || '',
        spaceIds,
        spaceName: hit.spaceName ?? [...spaceNames][0],
        spaceNames,
        name: hit.name,
        description: hit.description,
        imageUrl: hit.imageUrl,
        types: (hit.types ?? []).map(t => ({ id: t.id, name: t.name ?? '' })),
        popularity: hit.popularity ?? 0,
        sources: new Set([source]),
        lexScore: source === 'lexical' ? normScore : 0,
        vecScore: source === 'vector' ? normScore : 0,
        gqlScore: source === 'gql' ? normScore : 0,
        score: 0,
      });
      return;
    }
    existing.sources.add(source);
    if (source === 'lexical') existing.lexScore = Math.max(existing.lexScore, normScore);
    if (source === 'vector') existing.vecScore = Math.max(existing.vecScore, normScore);
    if (source === 'gql') existing.gqlScore = Math.max(existing.gqlScore, normScore);
    for (const sid of mergeStrings(hit.spaceIds, hit.space ? [hit.space] : [])) {
      existing.spaceIds.add(sid);
    }
    for (const sname of mergeStrings(hit.spaceNames, hit.spaceName ? [hit.spaceName] : [])) {
      existing.spaceNames.add(sname);
    }
    if (!existing.spaceId && hit.space) existing.spaceId = hit.space;
    if (!existing.spaceName && hit.spaceName) existing.spaceName = hit.spaceName;
    if ((hit.description?.length ?? 0) > (existing.description?.length ?? 0)) {
      existing.description = hit.description;
    }
    if (!existing.imageUrl && hit.imageUrl) existing.imageUrl = hit.imageUrl;
    if (existing.types.length === 0 && (hit.types?.length ?? 0) > 0) {
      existing.types = (hit.types ?? []).map(t => ({ id: t.id, name: t.name ?? '' }));
    }
    existing.popularity = Math.max(existing.popularity, hit.popularity ?? 0);
  };

  for (const h of lexHits) absorb(h, 'lexical', lexNorm.get(h.id) ?? 0);
  for (const h of vecHits) absorb(h, 'vector', vecNorm.get(h.id) ?? 0);
  for (const h of gqlHits) absorb(h, 'gql', gqlNorm.get(h.id) ?? 0);

  const queryKey = canonicalTitleKey(query);
  const queryTokens = queryKey.split(' ').filter(t => t.length >= 2);
  const allowHeadlines = NEWS_CLAIM_QUERY_RE.test(query);

  const scored: CandidateAccumulator[] = [];
  for (const cand of byId.values()) {
    const titleKey = canonicalTitleKey(cand.name);
    const exactTitle = titleKey === queryKey ? 1.0 : titleKey.startsWith(queryKey) ? 0.55 : 0;
    const titleOverlap = tokenOverlapRatio(queryTokens, cand.name);
    const descOverlap = tokenOverlapRatio(queryTokens, cand.description ?? '');

    // Multi-wave convex fusion
    const baseRetrieval =
      0.46 * cand.lexScore + 0.44 * cand.vecScore + 0.55 * cand.gqlScore + (cand.sources.size >= 2 ? 0.14 : 0);

    // Type alignment (Ontology subtype closure)
    let typeBonus = 0;
    if (preferredTypeIds.size > 0) {
      const matchesType = cand.types.some(t =>
        [...preferredTypeIds].some(pref => isSubtypeOrSame(liveGraph, t.id, pref)),
      );
      typeBonus = matchesType ? 0.24 : -0.18;
    }

    // Multi-space domain affinity (checks ALL touching spaceIds!)
    const spaceList = [...cand.spaceIds];
    const affinityBonus =
      targetAffinitySpaces.size > 0 && matchesAnySpace({ spaceIds: spaceList }, targetAffinitySpaces) ? 0.1 : 0;

    // Relevance-gated calibrated static prior (popularity + cross-space reach + card richness)
    const { staticPrior } = computeCalibratedStaticPrior({
      authorityViews: cand.popularity,
      spaceCount: spaceList.length,
      description: cand.description,
      imageUrl: cand.imageUrl,
      types: cand.types,
      matchedGraphEdge: cand.sources.has('gql'),
    });
    const relevanceGate = Math.min(
      1,
      Math.max(0.2, exactTitle || Math.max(titleOverlap, descOverlap, cand.vecScore, cand.gqlScore)),
    );
    const priorBoost = 0.28 * relevanceGate * staticPrior;

    // Structural sentence-claim/headline penalty unless query explicitly asks for news/claims
    const headlinePenalty = !allowHeadlines && isSentenceLikeHeadline(cand.name, cand.types) ? -0.45 : 0;

    cand.score =
      baseRetrieval +
      0.38 * exactTitle +
      0.16 * titleOverlap +
      0.06 * descOverlap +
      typeBonus +
      affinityBonus +
      priorBoost +
      headlinePenalty;

    scored.push(cand);
  }

  scored.sort((a, b) => b.score - a.score);

  // Optional selective cross-encoder rerank (only if caller provides Voyage API key)
  let reranked = false;
  let rankedPool = scored;
  const rerankPlan: 'entity_lookup' | 'structured_graph' | 'semantic_discovery' =
    intent.executionPlan === 'exact_lookup' ? 'entity_lookup' : intent.executionPlan;
  if (
    opts.voyageApiKey &&
    isVoyageRerankConfigured(opts.voyageApiKey) &&
    scored.length >= 3 &&
    shouldTriggerCrossEncoderRerank({
      query,
      executionPlan: rerankPlan,
      hasSoftQualifiers: intent.qualifierTokens.length > 0,
      hasNegation: ir.excludeTerms.length > 0,
      topScores: scored.slice(0, 6).map(c => c.score),
      elapsedMs: Math.round(performance.now() - t0),
    })
  ) {
    const rerankInput = scored.slice(0, 24).map(c => ({
      ...c,
      description: c.description ?? '',
      primaryType: c.types[0]?.name || c.types[0]?.id || '',
      authorityViews: c.popularity,
    }));
    const ce = await rerankCandidatesWithVoyage({
      query,
      candidates: rerankInput,
      apiKey: opts.voyageApiKey,
      fetchImpl: opts.fetchImpl,
      signal: cancel.requestSignal,
    });
    if (ce && ce.length > 0) {
      reranked = true;
      const byIdMap = new Map(scored.map(c => [c.id, c]));
      const reordered: CandidateAccumulator[] = [];
      for (const r of ce) {
        const orig = byIdMap.get(r.id);
        if (orig) {
          orig.score = r.rerankScore;
          reordered.push(orig);
        }
      }
      rankedPool = [...reordered, ...scored.slice(24)];
    }
  }

  // Type-Aware Ontology-DAG MMR on short ambiguous untyped queries
  const useMmr = preferredTypeIds.size === 0 && queryTokens.length <= 2 && rankedPool.length > 3;
  const finalPool = useMmr
    ? applyTypeAwareMmr(
        rankedPool.slice(0, Math.max(20, limit * 2)).map(c => ({
          ...c,
          title: c.name,
          primaryType: c.types[0]?.name || c.types[0]?.id || '',
          primaryTypeId: c.types[0]?.id,
        })),
        limit,
        0.68,
        liveGraph,
      )
    : rankedPool.slice(0, limit);

  const results: SmartSearchHit[] = finalPool.map(c => {
    const sids = [...c.spaceIds];
    const snames = [...c.spaceNames];
    return {
      id: c.id,
      spaceId: c.spaceId || sids[0] || '',
      spaceIds: sids,
      ...(c.spaceName || snames[0] ? { spaceName: c.spaceName ?? snames[0] } : {}),
      ...(snames.length > 0 ? { spaceNames: snames } : {}),
      name: c.name,
      ...(c.description ? { description: c.description } : {}),
      ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}),
      types: c.types,
      popularity: c.popularity,
      score: c.score,
      sources: [...c.sources],
    };
  });

  return {
    query,
    intent,
    ir,
    results,
    timingMs: Math.round(performance.now() - t0),
    waves: {
      lexicalHits: lexHits.length,
      vectorHits: vecHits.length,
      gqlHits: gqlHits.length,
      reranked,
    },
  };
}
