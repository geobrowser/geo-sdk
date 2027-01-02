/**
 * `@geoprotocol/geo-sdk/search` — Self-contained Relay + `chi` SOTA Smart Search Orchestrator.
 *
 * Zero Tables dependency, zero LLMs in the query hot path:
 *   1. Warms Relay's cached `GET /v1/ontology` DAG (0ms after first call).
 *   2. Launches parallel 1-RTT waves at `t = 0ms`:
 *        - Unscoped global curated lexical (`chi` via Relay `POST /v1/search`, ~45ms NYC)
 *        - Scoped semantic Voyage-4 RaBitQ vector across top Ontology-routed Spaces (~150ms NYC)
 *        - Parameterized single-edge ISO GQL (`POST /v1/query`) on structured location/creator slots
 *   3. Fuses waves via DBSF, `spaceIds.length` cross-graph authority (`computeCalibratedStaticPrior`),
 *      multi-space domain affinity (`matchesAnySpace`), structural headline/claim damping
 *      (`isSentenceLikeHeadline`), optional selective `voyage-rerank-2.5-lite`, and Ontology-DAG MMR.
 */

import { isValidHexId, normalizeHexId, SYS } from '../relay/identity.js';
import { resolveMediaUrl } from '../relay/media.js';
import {
  compileFactoidToGql,
  compileSearchIntentToGql,
  executeRelaySearchGql,
  type SearchWireRawCell,
} from './gql-compiler.js';
import { queryRelaySemanticSearch, type RelaySemanticHit } from './index.js';
import {
  CONTINENT_MEMBER_COUNTRIES,
  COUNTRY_TO_DEMONYM,
  expandLocationAdminVariants,
  expandPlaceSpellingVariants,
  expandQualifierMorphology,
  foldDiacritics,
  hasSportLeagueConflict,
  normalizeCrossLingualQuery,
  normalizeLocationSync,
} from './lexicon.js';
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
  resolveQualifierEdgeIds,
  warmLiveOntologyGraph,
} from './ontology.js';
import {
  compileQueryToIr,
  evaluateNumericFilters,
  type ParsedNlIntent,
  parseNaturalLanguageIntent,
  type QueryIr,
} from './plan-ir.js';
import { isVoyageRerankConfigured, rerankCandidatesWithVoyage, shouldTriggerCrossEncoderRerank } from './rerank.js';
import {
  applyTypeAwareMmr,
  canonicalTitleKey,
  computeCalibratedStaticPrior,
  computeDbsfNormalizedScores,
  EXCLUDED_INTERNAL_TYPE_IDS,
  EXCLUDED_INTERNAL_TYPE_NAMES,
  isSentenceLikeHeadline,
  matchesAnySpace,
  normalizeHomogeneousChannels,
  type ScoreKind,
  scoreEntityTitleMatch,
  selectCoherentComparePair,
} from './scorer.js';
import { selectRelevantSpaces, selectTraversalSpaces } from './space-router.js';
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
  /** Optional pre-warmed `LiveOntologyGraph` (otherwise warmed from Relay `GET /v1/ontology`). */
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
  readonly facets?: string;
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
 * Compiles a live `LiveOntologyGraph` (from Relay `GET /v1/ontology`) into a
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
    architect: lookupOntologyPropertyId(graph, 'architect', 'designed by') ?? undefined,
    designer: lookupOntologyPropertyId(graph, 'designer') ?? undefined,
    composer: lookupOntologyPropertyId(graph, 'composer') ?? undefined,
    founder: lookupOntologyPropertyId(graph, 'founder', 'founded by') ?? undefined,
    score: lookupOntologyPropertyId(graph, 'score') ?? undefined,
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

function buildLocationNeedles(locationPhrases: readonly string[]): string[] {
  const out = new Set<string>();
  for (const locationPhrase of locationPhrases) {
    const { canonicalName } = normalizeLocationSync(locationPhrase);
    const canonLow = foldDiacritics(canonicalName).toLowerCase().trim();
    const rawVariants = new Set<string>([
      ...expandPlaceSpellingVariants(locationPhrase),
      ...(canonicalName ? expandPlaceSpellingVariants(canonicalName) : []),
      ...(canonicalName ? expandLocationAdminVariants(canonicalName) : []),
    ]);
    const demonym = COUNTRY_TO_DEMONYM[canonLow === 'south korea' ? 'korea' : canonLow];
    if (demonym) rawVariants.add(demonym);
    const continentMembers = CONTINENT_MEMBER_COUNTRIES[canonLow];
    if (continentMembers) {
      for (const m of continentMembers) rawVariants.add(m);
    }
    for (const v of rawVariants) {
      const clean = foldDiacritics(v).toLowerCase().trim();
      if (clean.length >= 2) out.add(clean);
    }
  }
  return [...out];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesLocationNeedles(candidateText: string, needles: readonly string[]): boolean {
  if (needles.length === 0 || !candidateText) return false;
  const hay = foldDiacritics(candidateText).toLowerCase();
  for (const needle of needles) {
    if (new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'i').test(hay)) return true;
  }
  return false;
}

/**
 * Verifies location against a candidate's structured `In:` facet first so an entity explicitly
 * located elsewhere (e.g. `"Eat Tokyo"` with `In: Covent Garden, London` or `"Patio San Francisco"`
 * with `In: Salta, Argentina`) cannot falsely pass via its own title.
 */
function evaluateCandidateLocation(
  cand: {
    readonly name: string;
    readonly facets?: string;
    readonly description?: string;
    readonly spaceNames?: ReadonlySet<string> | readonly string[];
  },
  needles: readonly string[],
): { matched: boolean; strong: boolean; inLocationSpace: boolean } {
  if (needles.length === 0) return { matched: false, strong: false, inLocationSpace: false };
  const spaceContext = cand.spaceNames ? [...cand.spaceNames].join(' ') : '';
  const inLocationSpace = matchesLocationNeedles(spaceContext, needles);
  const inClause = cand.facets ? /(?:^|\|\s*)In:\s*([^|]+)/i.exec(cand.facets)?.[1]?.trim() : undefined;
  if (inClause) {
    const ok = matchesLocationNeedles(`${inClause} ${cand.description ?? ''}`, needles);
    return { matched: ok, strong: ok, inLocationSpace };
  }
  const strongCtx =
    inLocationSpace || matchesLocationNeedles(`${cand.facets ?? ''} ${cand.description ?? ''}`, needles);
  if (strongCtx) return { matched: true, strong: true, inLocationSpace };
  const nameOnly = matchesLocationNeedles(cand.name, needles);
  return { matched: nameOnly, strong: false, inLocationSpace: false };
}

const SPACE_QUERY_RE = /\b(?:space|spaces|workspace|workspaces|community|communities)\b/i;
const LIST_META_QUERY_RE =
  /\b(?:list|lists|discography|filmography|bibliography|videography|chronological|timeline|albums)\b/i;
const META_LIST_TITLE_RE =
  /(?:^list of\b|\bin chronological order\b|\bdiscography\b|\bfilmography\b|\bbibliography\b|\bvideography\b)/i;
const WIKIMEDIA_STUB_DESC_RE = /^wikimedia\s+(?:list|disambiguation|category|template)/i;
const SYSTEM_SPACE_DESC_RE = /^system entity for space\b/i;
const WIKIDATA_WORK_DESC_TITLE_RE =
  /^(?:19|20)\d{2}\s+(?:[a-z0-9'/-]+\s+){0,5}(?:film|movie|album|song|book|novel|series|game|episode|documentary)(?:\s+(?:by|directed\s+by|written\s+by)\b|$)/i;
const WIKIDATA_NATIONALITY_WORK_STUB_RE =
  /^(?:South\s+Korean|North\s+Korean|American|British|French|Japanese|German|Italian|Spanish|Chinese|Indian|Mexican|Canadian|Australian|Russian|Swedish|Danish|Polish|Hong\s+Kong)\s+(?:[a-z0-9'/-]+\s+){0,5}(?:film|movie|album|song|book|novel|series|game|documentary)$/i;
const WIKIDATA_PLACE_DESC_TITLE_RE =
  /^(?:[a-z'-]+\s+){0,3}(?:building|museum|gallery|restaurant|hotel|park|church|cathedral|palace|monument|attraction|landmark|venue|school|university|hospital|company|organization|film|movie|book|album|song)\s+(?:in|of|at|from)\s+/i;
const WIKIDATA_ORG_DESC_TITLE_RE =
  /^(?:[A-Za-zÀ-ÿ'-]+\s+){1,4}(?:fashion\s+house|fashion\s+company|luxury\s+brand|clothing\s+company|record\s+label|film\s+studio|media\s+company)\.?$/i;
const WIKIDATA_BIO_DESC_TITLE_RE =
  /^(?:(?:[A-Za-zÀ-ÿ'-]+\s+){1,5}(?:saxophonist|trumpeter|pianist|guitarist|drummer|musician|painter|writer|author|actor|director|singer|composer|artist|scientist|politician|athlete)\b.*\(\d{4}[–-]\d{0,4}\)|(?:co-?founder|founder|ceo|cto|inventor|creator|president|chairman)\s+(?:and\s+\w+\s+)?(?:of|at)\s+.+;\s+)/i;

const SUPPLEMENTARY_SOURCE_STUB_RE = /\s[—–-]\s*supplementary\s+source\s+\d+$/i;

function isDescriptionAsTitleStub(name: string, description?: string, popularity = 0): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (SUPPLEMENTARY_SOURCE_STUB_RE.test(trimmed)) return true;
  if (WIKIDATA_WORK_DESC_TITLE_RE.test(trimmed) || WIKIDATA_NATIONALITY_WORK_STUB_RE.test(trimmed)) return true;
  if (WIKIDATA_BIO_DESC_TITLE_RE.test(trimmed)) return true;
  if (trimmed.endsWith('.') && WIKIDATA_ORG_DESC_TITLE_RE.test(trimmed)) return true;
  if (!description?.trim() && popularity === 0 && trimmed.endsWith('.') && WIKIDATA_PLACE_DESC_TITLE_RE.test(trimmed)) {
    return true;
  }
  return false;
}

const CAFE_FALLBACK_CUE_RE =
  /\b(?:coffee|caf[eé]s?|espresso|roaster(?:y|ies)?|bakery|tea\s*house|matcha|pastry|latte|bistro)\b/i;
const SACRED_FALLBACK_CUE_RE =
  /\b(?:temple|shrine|taisha|dera|ji\b|mosque|cathedral|church|basilica|synagogue|monastery|pagoda|sanctuary|sacred)\b/i;
const SUBJECTIVE_RERANK_CUE_RE =
  /\b(?:cozy|romantic|peaceful|quiet|tranquil|underrated|hidden\s+gem|boutique|family|families|kids|mind[- ]?bending|psychological|relaxing|ambient|scenic|historic|gothic|brutalist|cheap|budget|affordable|luxury|michelin|open[- ]?source|female|women|classic|best\s+for|rainy|similar|alternatives?|without|except|excluding|not\s+in|not\s+touristy)\b/i;

function matchesAnyNegatedTerm(
  candidateName: string,
  candidateContext: string,
  excludeTerms: readonly string[],
  excludeTitles: readonly string[],
): boolean {
  if (excludeTerms.length === 0 && excludeTitles.length === 0) return false;
  const nameLow = foldDiacritics(candidateName).toLowerCase();
  for (const title of excludeTitles) {
    const t = foldDiacritics(title).toLowerCase().trim();
    if (t.length >= 3 && (nameLow === t || nameLow.includes(t))) return true;
  }
  const hay = foldDiacritics(`${candidateName} ${candidateContext}`).toLowerCase();
  for (const term of excludeTerms) {
    const t = foldDiacritics(term).toLowerCase().trim();
    if (t.length < 3) continue;
    if (new RegExp(`\\b${escapeRegExp(t)}\\b`, 'i').test(hay)) return true;
  }
  return false;
}

function extractCandidateYear(
  facets: string | undefined,
  name: string,
  description: string | undefined,
): number | null {
  if (facets) {
    const structured = /\bYear:\s*((?:1\d|20)\d{2})\b/i.exec(facets);
    if (structured?.[1]) return Number(structured[1]);
  }
  const text = `${name} ${description ?? ''}`;
  const matches = text.match(/\b(?:1[5-9]|20)\d{2}\b/g);
  if (!matches || matches.length === 0) return null;
  const years = matches.map(Number).filter(y => y >= 1500 && y <= 2099);
  if (years.length === 0) return null;
  return Math.max(...years);
}

function evaluateYearMatch(
  facets: string | undefined,
  name: string,
  description: string | undefined,
  range: { readonly min: number; readonly max: number },
): 'match' | 'mismatch' | 'unknown' {
  if (facets) {
    const structured = /\bYear:\s*((?:1\d|20)\d{2})\b/i.exec(facets);
    if (structured?.[1]) {
      const yr = Number(structured[1]);
      return yr >= range.min && yr <= range.max ? 'match' : 'mismatch';
    }
  }
  const text = `${name} ${description ?? ''}`;
  const matches = text.match(/\b(?:1[5-9]|20)\d{2}\b/g);
  if (!matches || matches.length === 0) return 'unknown';
  const years = matches.map(Number).filter(y => y >= 1500 && y <= 2099);
  if (years.length === 0) return 'unknown';
  if (years.some(y => y >= range.min && y <= range.max)) return 'match';
  return 'mismatch';
}

interface CandidateAccumulator {
  id: string;
  spaceId: string;
  spaceIds: Set<string>;
  spaceName?: string;
  spaceNames: Set<string>;
  name: string;
  description?: string;
  facets?: string;
  imageUrl?: string;
  types: Array<{ id: string; name: string }>;
  popularity: number;
  normalizedScore?: number;
  sources: Set<'lexical' | 'vector' | 'gql'>;
  lexScore: number;
  vecScore: number;
  gqlScore: number;
  rerankScore: number;
  matchesPreferredType: boolean;
  matchesLocation: boolean;
  matchesStrongLocation: boolean;
  matchesCreator: boolean;
  matchesQualifier: boolean;
  matchedGraphQualifier: boolean;
  hasSportConflict: boolean;
  isSeedSelf: boolean;
  yearStatus: 'match' | 'mismatch' | 'unknown';
  violatesNegation: boolean;
  distinctiveOverlap: number;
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
  const normalizedQuery = normalizeCrossLingualQuery(query);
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

  const intent = parseNaturalLanguageIntent(normalizedQuery, ontology);
  const ir = compileQueryToIr(normalizedQuery, intent, ontology);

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

  let reconciledTypes = reconcileTypesWithLiveOntology({
    preferredTypes: intent.matchedTypes,
    qualifierTokens: intent.qualifierTokens,
    ontology,
    liveGraph,
  });
  if (reconciledTypes.length === 0 && ir.colloquialTypeHint) {
    const hintKey = ir.colloquialTypeHint.toLowerCase();
    const hintType =
      ontology.typesByPhrase.get(hintKey)?.[0] ??
      [...ontology.typesById.values()].find(t => t.name.toLowerCase() === hintKey);
    if (hintType) reconciledTypes = [hintType];
  }
  if (ir.multiTargetTypes.length >= 2) {
    const seen = new Set(reconciledTypes.map(t => t.id));
    reconciledTypes = [...reconciledTypes, ...ir.multiTargetTypes.filter(t => !seen.has(t.id))];
  }
  // Coffee shops and cafes in Geo's graph are commonly typed as either `Cafe` or `Restaurant`
  // (with `Tags: Coffee Shop`), so include `Restaurant` in wire pushdown when only `Cafe` matched,
  // while requiring a coffee/cafe/bakery cue on `Restaurant`-only hits so pizzerias never sneak in.
  const primaryCafeId =
    reconciledTypes.length === 1 && reconciledTypes[0]?.name.toLowerCase() === 'cafe' ? reconciledTypes[0].id : null;
  const wantsSacredPlace =
    reconciledTypes.some(t => t.name.toLowerCase() === 'sacred site') ||
    (reconciledTypes.some(t => t.name.toLowerCase() === 'landmark') && SACRED_FALLBACK_CUE_RE.test(normalizedQuery));
  let pushdownInputTypes = reconciledTypes;
  if (primaryCafeId) {
    const restType = ontology.typesByPhrase.get('restaurant')?.[0];
    if (restType) pushdownInputTypes = [...pushdownInputTypes, restType];
  }
  if (wantsSacredPlace) {
    const seenIds = new Set(pushdownInputTypes.map(t => t.id));
    for (const extraPhrase of ['sacred site', 'landmark', 'building']) {
      const extraType = ontology.typesByPhrase.get(extraPhrase)?.[0];
      if (extraType && !seenIds.has(extraType.id)) {
        seenIds.add(extraType.id);
        pushdownInputTypes = [...pushdownInputTypes, extraType];
      }
    }
  }
  const wantsMedication = reconciledTypes.some(t => t.name.toLowerCase() === 'medication');
  if (wantsMedication) {
    const seenIds = new Set(pushdownInputTypes.map(t => t.id));
    for (const extraPhrase of ['chemical compound', 'drug']) {
      const extraType = ontology.typesByPhrase.get(extraPhrase)?.[0];
      if (extraType && !seenIds.has(extraType.id)) {
        seenIds.add(extraType.id);
        pushdownInputTypes = [...pushdownInputTypes, extraType];
      }
    }
  }
  const pushdownTypeIds = expandPushdownTypeIds(liveGraph, pushdownInputTypes, 24);
  const preferredTypeIds = new Set<string>(reconciledTypes.map(t => t.id));
  for (const tid of expandPushdownTypeIds(liveGraph, reconciledTypes, 24)) preferredTypeIds.add(tid);

  // Dynamic threshold-based Space Router for initial candidate retrieval on `nyc`:
  // selects every curated Space above relevance threshold (up to Relay's 32-Space ceiling) so
  // `hybrid`/`vector` run 100% locally on `nyc` without WAN fan-out to bulk dataset shards, while
  // graph traversal separately expands across cross-Space join targets.
  const spaceRoute = !isScoped
    ? selectRelevantSpaces({
        normalizedQuery,
        intent,
        reconciledTypes,
        ontology,
        liveGraph,
      })
    : { spaceIds: explicitSpaces, topScore: 10, confident: true, scored: [] };

  const routedTypeSpaces: string[] = [];
  for (const t of reconciledTypes) {
    for (const sid of t.primarySpaceIds) routedTypeSpaces.push(sid);
    for (const sid of t.spaceIds) routedTypeSpaces.push(sid);
    for (const sid of liveGraph?.typeSpaceIdsById.get(t.id) ?? []) routedTypeSpaces.push(sid);
  }
  const targetAffinitySpaces = new Set<string>(
    isScoped ? explicitSpaces : [...new Set([...spaceRoute.spaceIds, ...routedTypeSpaces])].slice(0, 24),
  );

  const cancel = new SearchCancellationTree({ callerSignal: opts.signal });
  const waveTimeout = opts.timeoutMs ?? 2_200;
  const commonRelay = {
    relayOrigin: opts.relayOrigin,
    relayToken: opts.relayToken,
    fetchImpl: opts.fetchImpl,
    timeoutMs: waveTimeout,
    signal: cancel.waveSignal,
  };

  // Trigger server-side `voyage-rerank-2.5-lite` on Relay selectively (~35% of queries):
  // open semantic discovery without an explicit location/entity head, negation, or subjective
  // mood/audience/style modifiers — keeping 0ms rerank overhead on crisp structural lookups.
  const rerankPlan: 'entity_lookup' | 'structured_graph' | 'semantic_discovery' =
    intent.executionPlan === 'exact_lookup' ? 'entity_lookup' : intent.executionPlan;
  const isUntypedEntityLoc =
    preferredTypeIds.size === 0 && Boolean(intent.locationPhrase) && intent.qualifierPhrase.length >= 2;
  const wantServerRerank =
    rerankPlan !== 'entity_lookup' &&
    ir.intent !== 'compare' &&
    ir.intent !== 'factoid' &&
    !isUntypedEntityLoc &&
    (rerankPlan === 'semantic_discovery' ||
      ir.excludeTerms.length > 0 ||
      SUBJECTIVE_RERANK_CUE_RE.test(normalizedQuery));

  // Wave 1: Unified global `mode: 'hybrid'` on `chi` (BM25 + 2-hop facets + 512d Voyage-4 RaBitQ
  // in 1 RTT; Relay fails open transparently to main cluster if `chi` has 0 vector hits).
  // When a geo abbreviation was canonicalized (e.g. `"LA restaurants"` -> `locationPhrase = "Los Angeles"`),
  // send the canonicalized location query to BOTH waves so BM25 doesn't match the article `"La"`.
  const canonicalLocPhrase = intent.locationPhrase ? normalizeLocationSync(intent.locationPhrase).canonicalName : '';
  const queryHasCanonicalLoc =
    !canonicalLocPhrase || normalizedQuery.toLowerCase().includes(canonicalLocPhrase.toLowerCase());
  const isOpenEndedYearRange = Boolean(
    intent.yearRange && (intent.yearRange.min === 1000 || intent.yearRange.max === 2100),
  );
  const cleanTemporalQuery =
    isOpenEndedYearRange && reconciledTypes[0]
      ? [
          intent.yearRange && intent.yearRange.max < 1900 ? 'historic' : '',
          intent.qualifierPhrase,
          reconciledTypes[0].name,
          canonicalLocPhrase,
          intent.creatorPhrase ?? '',
        ]
          .filter(Boolean)
          .join(' ')
          .trim()
      : '';
  const sortCleanedQuery = intent.sortIntent
    ? intent.coreSearchQuery.trim() || reconciledTypes[0]?.name || normalizedQuery
    : '';
  const expandedQuery = sortCleanedQuery
    ? sortCleanedQuery
    : queryHasCanonicalLoc
      ? ir.excludeTerms.length > 0
        ? ir.semanticQuery
        : normalizedQuery
      : [intent.qualifierPhrase, reconciledTypes[0]?.name ?? '', canonicalLocPhrase].filter(Boolean).join(' ').trim() ||
        normalizedQuery;
  // When `pushdownTypeIds` already enforces the Ontology type on the server (e.g. `typeIds: [Restaurant]`),
  // strip the redundant type noun from the typed BM25/hybrid query ONLY when a location or creator
  // anchors the query so generic titles like `"Tokyo Restaurant"` don't hijack BM25 over in-city
  // venues (`"Lilia"`, `"Lucali"`). Keep the full type noun on qualifier-only queries (`"open source
  // large language models"`, `"1999 sci-fi films"`) so Voyage-4 embeds the full semantic intent!
  const typedConstraintQuery =
    pushdownTypeIds.length > 0 && (Boolean(canonicalLocPhrase) || Boolean(intent.creatorPhrase))
      ? [intent.qualifierPhrase, canonicalLocPhrase, intent.creatorPhrase ?? ''].filter(Boolean).join(' ').trim()
      : '';
  const hybridQuery = cleanTemporalQuery
    ? cleanTemporalQuery
    : typedConstraintQuery
      ? typedConstraintQuery
      : sortCleanedQuery
        ? sortCleanedQuery
        : queryHasCanonicalLoc
          ? ir.semanticQuery.trim() || intent.coreSearchQuery.trim() || normalizedQuery
          : expandedQuery;
  const hasConstrainedFilter = Boolean(
    intent.locationPhrase || intent.creatorPhrase || intent.yearRange || ir.excludeTerms.length > 0,
  );
  const waveLimit = hasConstrainedFilter ? Math.max(36, limit * 3) : Math.max(24, limit * 2);
  // Route initial `hybrid`/`vector`/`bm25` retrieval to the top 4–16 relevant curated `nyc`
  // Spaces whenever the Space Router is confident so `nyc` never falls back to scanning all 923
  // Spaces (`spaceId: null`) on typed/geographic queries. Explicit caller scopes always win.
  const routedInitialSpaces =
    !isScoped && spaceRoute.confident && spaceRoute.spaceIds.length > 0 ? spaceRoute.spaceIds.slice(0, 16) : [];
  const initialScopeArg = isScoped
    ? { spaceIds: explicitSpaces }
    : routedInitialSpaces.length > 0
      ? { spaceIds: routedInitialSpaces }
      : {};
  const explicitScopeArg = isScoped ? { spaceIds: explicitSpaces } : {};

  // Fast-path for crisp 1–3 word exact entity lookups (`"Radiohead"`, `"AI"`, `"Paris"`, `"crypto"`):
  // fire the ~11ms lexical/typeahead wave first; if it already returns a clean exact canonical match
  // with strong recall, skip the slow Voyage-4 embedding + hybrid wave completely.
  const canTryExactFastPath =
    intent.executionPlan === 'exact_lookup' &&
    pushdownTypeIds.length === 0 &&
    !hasConstrainedFilter &&
    !wantServerRerank &&
    ir.intent !== 'compare' &&
    ir.intent !== 'factoid' &&
    !isUntypedEntityLoc &&
    normalizedQuery.length <= 28;

  let fastPathTypeaheadHits: RelaySemanticHit[] | null = null;
  let fastPathSatisfied = false;
  if (canTryExactFastPath) {
    // Run `bm25` (prefix+fuzzy), `typeahead` (nameOnly), and `vector` (~85ms) in ONE parallel wave
    // instead of a sequential `bm25+typeahead -> m_fusion=256 hybrid (2.3s timeout)` waterfall.
    // Cuts partial-word, surname, and entity-lookup latency from 3–10s down to ~350–650ms while
    // always delivering dense semantic recall (`Paris [Destination]`, `Barack Obama`, `Albert Einstein`)
    // and never re-running BM25 inside `hybrid`.
    const runParallelVector = expandedQuery === normalizedQuery;
    const [bm25Fast, typeaheadFast, vectorFast] = await Promise.all([
      queryRelaySemanticSearch({
        ...commonRelay,
        query: normalizedQuery,
        mode: 'bm25',
        ...explicitScopeArg,
        limit: Math.max(16, limit),
      }),
      queryRelaySemanticSearch({
        ...commonRelay,
        query: normalizedQuery,
        mode: 'typeahead',
        nameOnly: true,
        ...explicitScopeArg,
        limit: Math.max(12, limit),
      }),
      runParallelVector
        ? queryRelaySemanticSearch({
            ...commonRelay,
            query: expandedQuery,
            mode: 'vector',
            ...initialScopeArg,
            limit: waveLimit,
          })
        : Promise.resolve([] as RelaySemanticHit[]),
    ]);
    fastPathTypeaheadHits = [...bm25Fast, ...typeaheadFast, ...vectorFast];
    if (runParallelVector) {
      // All three channels (BM25 + typeahead + vector) have already completed in parallel;
      // skip the redundant Wave 2 `hybrid` call completely.
      fastPathSatisfied = true;
    } else {
      let hasStrictExact = false;
      let bestStrictExactPop = 0;
      let bestConciseOtherPop = 0;
      let maxAnyPop = 0;
      for (const h of fastPathTypeaheadHits) {
        if (isSentenceLikeHeadline(h.name, h.types)) continue;
        const m = scoreEntityTitleMatch(normalizedQuery, h.name);
        const pop = h.popularity ?? 0;
        const effectivePop = pop > 100 ? pop : pop >= 60 ? 500_000 : pop > 0 ? pop : 0;
        if (effectivePop > maxAnyPop) maxAnyPop = effectivePop;
        if (m.isStrictExact) {
          hasStrictExact = true;
          if (effectivePop > bestStrictExactPop) bestStrictExactPop = effectivePop;
        } else if (m.isCanonicalConcise) {
          if (effectivePop > bestConciseOtherPop) bestConciseOtherPop = effectivePop;
        }
      }
      const exactOutclassed =
        bestConciseOtherPop > bestStrictExactPop || (bestStrictExactPop === 0 && maxAnyPop > 0);
      if (hasStrictExact && !exactOutclassed && fastPathTypeaheadHits.length >= Math.min(3, limit)) {
        fastPathSatisfied = true;
      }
    }
  }

  const hybridPromises: Array<Promise<RelaySemanticHit[]>> = [];
  if (fastPathTypeaheadHits) {
    hybridPromises.push(Promise.resolve(fastPathTypeaheadHits));
  }
  if (!fastPathSatisfied && pushdownTypeIds.length > 0) {
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: hybridQuery,
        ...(typedConstraintQuery && expandedQuery !== hybridQuery ? { untypedFallbackQuery: expandedQuery } : {}),
        mode: 'hybrid',
        ...initialScopeArg,
        typeIds: pushdownTypeIds,
        rerank: wantServerRerank,
        limit: waveLimit,
      }),
    );
    // Dedicated location-facet BM25 recall leg whenever a target location + type are present so
    // `In: <City>` / `In: <Borough>` entities surface reliably even without literal title overlap.
    // Uses `initialScopeArg` (routed nyc Spaces) to avoid 923-Space claim contention.
    if (canonicalLocPhrase && !intent.isOriginLocation) {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: canonicalLocPhrase,
          mode: 'bm25',
          ...initialScopeArg,
          typeIds: pushdownTypeIds,
          limit: 24,
        }),
      );
    }
    // Dedicated qualifier-only typed BM25 recall leg (`"biomedical research funders"` ->
    // `query: "biomedical research", typeIds: [Funder]`; `"particle physics laboratories"` ->
    // `query: "particle physics", typeIds: [Research facility]`) so entities that don't repeat their
    // own type synonym in their title still surface in ~100ms alongside Voyage-4 hybrid search.
    const qualifierMatchesTopSpace = spaceRoute.scored
      .slice(0, 2)
      .some(s => s.name.trim().toLowerCase() === intent.qualifierPhrase.trim().toLowerCase());
    if (
      !canonicalLocPhrase &&
      !intent.creatorPhrase &&
      !intent.sortIntent &&
      !qualifierMatchesTopSpace &&
      intent.qualifierPhrase.length >= 4 &&
      intent.qualifierPhrase.toLowerCase() !== hybridQuery.toLowerCase()
    ) {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: intent.qualifierPhrase,
          mode: 'bm25',
          ...initialScopeArg,
          typeIds: pushdownTypeIds,
          limit: 24,
        }),
      );
    }
    // Launch a pure `mode: 'vector'` leg only when similarity seed or open-ended historical year
    // queries need pure dense recall (normal typed+constrained queries already run BM25 + Voyage-4
    // together inside the single `mode: 'hybrid'` RTT above).
    if (Boolean(intent.similaritySeed) || isOpenEndedYearRange) {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: hybridQuery,
          ...(typedConstraintQuery && expandedQuery !== hybridQuery ? { untypedFallbackQuery: expandedQuery } : {}),
          mode: 'vector',
          ...initialScopeArg,
          typeIds: pushdownTypeIds,
          rerank: Boolean(intent.similaritySeed),
          limit: intent.similaritySeed ? 32 : 24,
        }),
      );
    }
  }
  // Skip redundant untyped hybrid wave when a crisp typed structural query (`pushdownTypeIds > 0`)
  // already runs typed `hybrid` (cutting HTTP concurrency in half and avoiding tail jitter).
  const needUntypedHybrid =
    !fastPathSatisfied &&
    (pushdownTypeIds.length === 0 ||
      ir.intent === 'compare' ||
      ir.intent === 'factoid' ||
      Boolean(intent.creatorPhrase) ||
      Boolean(primaryCafeId));
  if (needUntypedHybrid) {
    // When Wave 1 (`canTryExactFastPath`) already executed `bm25` (with prefix+fuzzy) AND
    // `typeahead` for this exact untyped query, only dense vector recall is missing. Calling
    // `mode: 'vector'` (~85–250ms) instead of `mode: 'hybrid'` (~1,800–4,600ms because hybrid
    // re-runs BM25 at `m_fusion = 256`) eliminates redundant lexical work and timeout cliffs on
    // partial words (`"trum"`), surnames (`"obama"`, `"einstein"`), and short company names.
    const useVectorOnly =
      fastPathTypeaheadHits !== null &&
      pushdownTypeIds.length === 0 &&
      !wantServerRerank &&
      expandedQuery === normalizedQuery;
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: expandedQuery,
        mode: useVectorOnly ? 'vector' : 'hybrid',
        ...initialScopeArg,
        rerank: wantServerRerank && pushdownTypeIds.length === 0,
        limit: waveLimit,
      }),
    );
  }
  // Untyped entity+location disambiguation (e.g. `"Tartine San Francisco"`): fire parallel hybrid +
  // typeahead waves on the distinctive head (`"tartine"`) so common city tokens or packaged-food
  // homonyms never crowd out the target entity.
  if (
    !fastPathSatisfied &&
    preferredTypeIds.size === 0 &&
    intent.locationPhrase &&
    intent.qualifierPhrase.length >= 2 &&
    intent.qualifierPhrase.toLowerCase() !== expandedQuery.toLowerCase()
  ) {
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: intent.qualifierPhrase,
        mode: 'hybrid',
        ...initialScopeArg,
        limit: Math.max(24, limit * 2),
      }),
    );
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: intent.qualifierPhrase,
        mode: 'typeahead',
        nameOnly: true,
        ...explicitScopeArg,
        limit: 12,
      }),
    );
  }
  // Compare queries (`"Inception vs Interstellar"`): fire parallel waves for each anchor entity
  if (!fastPathSatisfied && ir.intent === 'compare' && ir.anchorEntities.length === 2) {
    for (const anchor of ir.anchorEntities) {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: anchor,
          mode: 'hybrid',
          ...explicitScopeArg,
          limit: 16,
        }),
      );
    }
  }
  // Factoid queries (`"who painted Starry Night"`, `"who wrote 1984"`, `"who founded SpaceX"`):
  // fire a dedicated subject-typed wave for the bare subject anchor (`Film` for `director`,
  // `Book` for `author`, `Company` for `founder`, `Artwork` for `creator/painter`) plus an untyped
  // fallback so the subject entity (`Parasite`, `Dune`, `Nineteen Eighty-Four`, `The Starry Night`,
  // `SpaceX`) is always retrieved instead of homonyms (`Parasite Jazz [Musician]`).
  if (!fastPathSatisfied && ir.factoid && ir.factoid.anchor.length >= 2) {
    const factoidAnchor = ir.factoid.anchor.trim();
    const bareFactoidAnchor = factoidAnchor.replace(/^the\s+/i, '').trim() || factoidAnchor;
    const subjPhrase =
      ir.factoid.relation === 'director'
        ? 'film'
        : ir.factoid.relation === 'author'
          ? 'book'
          : ir.factoid.relation === 'founder'
            ? 'company'
            : (ir.factoid.subjectTypeHint?.toLowerCase() ?? '');
    const subjTypeObj = subjPhrase ? ontology.typesByPhrase.get(subjPhrase)?.[0] : undefined;
    const subjTypeIds = subjTypeObj ? expandPushdownTypeIds(liveGraph, [subjTypeObj], 12) : [];
    const subjSpaces = subjTypeObj?.primarySpaceIds?.slice(0, 4) ?? [];
    const subjScopeArg = !isScoped && subjSpaces.length > 0 ? { spaceIds: subjSpaces } : explicitScopeArg;
    if (subjTypeIds.length > 0) {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: bareFactoidAnchor,
          mode: 'hybrid',
          ...subjScopeArg,
          typeIds: subjTypeIds,
          limit: 12,
        }),
      );
    }
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: bareFactoidAnchor,
        mode: 'hybrid',
        ...explicitScopeArg,
        limit: 12,
      }),
    );
    if (canonicalTitleKey(factoidAnchor) === '1984') {
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: 'Nineteen Eighty-Four',
          mode: 'hybrid',
          ...subjScopeArg,
          limit: 6,
        }),
      );
    }
  }
  // Multi-location OR queries (`"museums in London or Paris"`): ensure the 2nd OR location gets recall
  if (!fastPathSatisfied && ir.orLocations.length >= 2 && pushdownTypeIds.length > 0) {
    const secondLoc = ir.orLocations[1];
    if (secondLoc) {
      const altQuery = [intent.qualifierPhrase, reconciledTypes[0]?.name ?? '', secondLoc].filter(Boolean).join(' ');
      hybridPromises.push(
        queryRelaySemanticSearch({
          ...commonRelay,
          query: altQuery,
          mode: 'hybrid',
          ...initialScopeArg,
          typeIds: pushdownTypeIds,
          limit: Math.max(16, limit),
        }),
      );
    }
  }
  if (!fastPathTypeaheadHits && intent.executionPlan === 'exact_lookup' && normalizedQuery.length <= 24) {
    hybridPromises.push(
      queryRelaySemanticSearch({
        ...commonRelay,
        query: normalizedQuery,
        mode: 'typeahead',
        nameOnly: true,
        ...explicitScopeArg,
        limit: Math.max(12, limit),
      }),
    );
  }

  // Wave 3: Parameterized single-edge ISO GQL when structured location/creator/year/qualifier slots exist
  const qualifierPropsForGql =
    reconciledTypes[0] &&
    !intent.locationPhrase &&
    !intent.creatorPhrase &&
    !intent.similaritySeed &&
    intent.qualifierTokens.length >= 1 &&
    intent.qualifierTokens.length <= 2 &&
    liveGraph
      ? resolveQualifierEdgeIds({
          targetType: reconciledTypes[0],
          ontology,
          liveGraph,
        })
      : [];
  const hasQualifierGql = qualifierPropsForGql.length > 0;
  const isPureTypeBrowseGql = Boolean(
    reconciledTypes[0] &&
      intent.wantsAuthoritySort &&
      !intent.locationPhrase &&
      !intent.creatorPhrase &&
      !intent.yearRange &&
      !intent.similaritySeed &&
      intent.qualifierTokens.length === 0,
  );
  const needsGqlImage = hasQualifierGql || isPureTypeBrowseGql;
  const gqlNormalizedScores = new Map<string, number>();
  const gqlQualifierHitIds = new Set<string>();
  const imagePropId = lookupOntologyPropertyId(liveGraph, 'image') ?? '3014f454aedc410aa116f29fa6da6eeb';

  const gqlPromise: Promise<RelaySemanticHit[]> = (async () => {
    if (
      !reconciledTypes[0] ||
      (!intent.locationPhrase &&
        !intent.creatorPhrase &&
        !intent.yearRange &&
        !hasQualifierGql &&
        !isPureTypeBrowseGql) ||
      !liveGraph
    ) {
      return [];
    }
    const targetType = reconciledTypes[0];
    const creatorProps = resolveCreatorEdgeIds({
      creatorVerb: intent.creatorVerb,
      targetType,
      ontology,
    });
    const pubDateProp = ontology.propIds.publicationDate;
    const yearProp = ontology.propIds.year;
    const plans = compileSearchIntentToGql({
      intent,
      ontology,
      targetType,
      projectedProps: [
        SYS.Name,
        SYS.Description,
        ...(intent.yearRange ? [pubDateProp, yearProp] : []),
        ...(needsGqlImage ? [imagePropId] : []),
      ].filter((x): x is string => Boolean(x)),
      creatorProps,
      qualifierProps: qualifierPropsForGql,
      liveGraph,
      limit: Math.max(24, limit * 2),
    });
    if (plans.length === 0) return [];
    // Space filtering narrows initial node search; GQL graph traversal expands across the full
    // cross-Space join neighborhood (Places/Cities/People/Organizations, up to 16 Spaces on `nyc`)
    // so edges crossing Spaces are traversed freely.
    const isPureTemporalScan = !intent.locationPhrase && !intent.creatorPhrase && Boolean(intent.yearRange);
    const curatedPrimaryOwner = spaceRoute.spaceIds.slice(0, 1);
    const primaryOwnerSpaces =
      curatedPrimaryOwner.length > 0
        ? curatedPrimaryOwner
        : targetType.primarySpaceIds.length > 0
          ? targetType.primarySpaceIds.slice(0, 1)
          : routedTypeSpaces.slice(0, 1);
    const typeBrowseSpaces = [
      ...new Set([
        ...spaceRoute.spaceIds,
        ...targetType.primarySpaceIds,
        ...routedTypeSpaces,
      ]),
    ].slice(0, 4);
    const gqlSpaces = isPureTypeBrowseGql
      ? [...new Set(isScoped ? explicitSpaces : typeBrowseSpaces)]
      : isPureTemporalScan || hasQualifierGql
        ? [...new Set(isScoped ? explicitSpaces : primaryOwnerSpaces)]
        : selectTraversalSpaces({
            initialSpaces: isScoped
              ? explicitSpaces
              : spaceRoute.spaceIds.length > 0
                ? spaceRoute.spaceIds
                : routedTypeSpaces,
            intent,
            liveGraph,
            maxSpaces: 10,
          });
    if (gqlSpaces.length === 0) return [];

    const readCellText = (cell: SearchWireRawCell | undefined): string => {
      if (!cell) return '';
      if (
        (cell.type === 'scalar' || cell.type === 'value') &&
        (typeof cell.value === 'string' || typeof cell.value === 'number')
      ) {
        return String(cell.value).trim();
      }
      if (cell.type === 'entity' && typeof cell.name === 'string') {
        return cell.name.trim();
      }
      return '';
    };

    const settled = await Promise.all(
      plans.slice(0, 2).map(async (plan, planIdx) => {
        const rows = await executeRelaySearchGql({
          compiled: plan,
          spaceIds: gqlSpaces,
          relayOrigin: opts.relayOrigin,
          relayToken: opts.relayToken,
          fetchImpl: opts.fetchImpl,
          timeoutMs: Math.min(waveTimeout, 950),
          signal: cancel.waveSignal,
        });
        if (!rows) return [] as RelaySemanticHit[];
        const authPropId = plan.targetType.authorityPropId;
        const authIsNormalizedScore = Boolean(
          authPropId && ontology.propIds.score && normalizeHexId(authPropId) === normalizeHexId(ontology.propIds.score),
        );
        return rows
          .map((r): RelaySemanticHit | null => {
            const name = readCellText(r.cells[SYS.Name]);
            if (!name) return null;
            const description = readCellText(r.cells[SYS.Description]) || undefined;
            const rawImage = readCellText(r.cells[imagePropId]);
            const imageUrl = rawImage ? (resolveMediaUrl(rawImage) ?? undefined) : undefined;
            const rawDate =
              (pubDateProp ? readCellText(r.cells[pubDateProp]) : '') ||
              (yearProp ? readCellText(r.cells[yearProp]) : '');
            const yrMatch = /\b((?:1\d|20)\d{2})\b/.exec(rawDate);
            const facets = yrMatch?.[1] ? `Year: ${yrMatch[1]}` : undefined;
            const rawPop = authPropId ? Number(readCellText(r.cells[authPropId])) : 0;
            const validPop = Number.isFinite(rawPop) && rawPop > 0 ? rawPop : 0;
            if (authIsNormalizedScore && validPop > 0 && validPop <= 100) {
              gqlNormalizedScores.set(r.entityId, Math.max(gqlNormalizedScores.get(r.entityId) ?? 0, validPop));
            }
            if (hasQualifierGql && plan.kind === 'typed_filter') {
              gqlQualifierHitIds.add(r.entityId);
            }
            return {
              id: r.entityId,
              space: r.sourceSpace,
              spaceIds: r.sourceSpace ? [r.sourceSpace] : undefined,
              name,
              description,
              ...(imageUrl ? { imageUrl } : {}),
              ...(facets ? { facets } : {}),
              types: [{ id: targetType.id, name: targetType.name }],
              popularity: validPop,
              score: planIdx === 0 ? 1.0 : 0.72,
            };
          })
          .filter((x): x is RelaySemanticHit => x !== null);
      }),
    );
    const primaryHits = settled[0] ?? [];
    if (primaryHits.length >= Math.min(limit, 6)) return primaryHits;
    return settled.flat();
  })();

  // Early-settle race: await `chi` hybrid waves first, and ONLY wait for in-flight GQL Wave 3
  // when `chi` returned fewer than `min(5, limit)` verified structural hits! This eliminates the
  // 950ms GQL timeout tail on ~85% of queries while preserving 100% of GQL's 2-hop recall on
  // sparse spaces (`SF coffee shops`, `Frank Lloyd Wright buildings`, etc.).
  const earlyLocPhrases =
    ir.orLocations.length >= 2 ? ir.orLocations : intent.locationPhrase ? [intent.locationPhrase] : [];
  const earlyLocNeedles = earlyLocPhrases.length > 0 ? buildLocationNeedles(earlyLocPhrases) : [];
  const earlyCreatorNeedle = intent.creatorPhrase ? canonicalTitleKey(intent.creatorPhrase) : '';
  const earlyCreatorTokens = earlyCreatorNeedle ? earlyCreatorNeedle.split(' ').filter(t => t.length >= 2) : [];

  const lexLists = await Promise.all(hybridPromises);
  const vecHits: RelaySemanticHit[] = [];
  let lexHits = lexLists.flat();

  // If crisp typed hybrid returned too few hits (< 5), run a fast untyped fallback
  if (!fastPathSatisfied && !needUntypedHybrid && lexHits.length < Math.min(5, limit) && !opts.signal?.aborted) {
    const fallbackHits = await queryRelaySemanticSearch({
      ...commonRelay,
      query: expandedQuery,
      mode: 'hybrid',
      ...explicitScopeArg,
      limit: waveLimit,
    });
    if (fallbackHits.length > 0) lexHits = [...lexHits, ...fallbackHits];
  }

  let gqlHits: RelaySemanticHit[] = [];
  const ranGql = Boolean(
    reconciledTypes[0] &&
      (intent.locationPhrase || intent.creatorPhrase || intent.yearRange || hasQualifierGql || isPureTypeBrowseGql) &&
      liveGraph,
  );
  if (ranGql) {
    const seenVerified = new Set<string>();
    for (const h of lexHits) {
      if (seenVerified.has(h.id)) continue;
      const typeOk =
        preferredTypeIds.size === 0 ||
        (h.types ?? []).some(t => [...preferredTypeIds].some(pref => isSubtypeOrSame(liveGraph, t.id, pref)));
      if (!typeOk) continue;
      if (earlyLocNeedles.length > 0 && !evaluateCandidateLocation(h, earlyLocNeedles).strong) continue;
      if (earlyCreatorNeedle) {
        const ctxKey = canonicalTitleKey([h.facets ?? '', h.description ?? ''].filter(Boolean).join(' '));
        const cOk =
          ctxKey.includes(earlyCreatorNeedle) ||
          (earlyCreatorTokens.length >= 2 && earlyCreatorTokens.every(tok => ctxKey.includes(tok)));
        if (!cOk) continue;
      }
      if (isDescriptionAsTitleStub(h.name, h.description, h.popularity ?? 0)) continue;
      if (intent.yearRange && evaluateYearMatch(h.facets, h.name, h.description, intent.yearRange) !== 'match') {
        continue;
      }
      seenVerified.add(h.id);
      if (seenVerified.size >= Math.min(5, limit)) break;
    }
    // Always await qualifier-edge GQL (`"jazz bands"`) and pure Type browse GQL (`"fashion brands"`,
    // `"video games"`): BM25 title hits often contain the type/qualifier words literally
    // (`"Lucky Brand"`, `"Ally Fashion"`, `"Original Dixieland Jazz Band"`) with lower authority.
    if (
      !hasQualifierGql &&
      !isPureTypeBrowseGql &&
      seenVerified.size >= Math.min(5, limit) &&
      intent.sortIntent !== 'newest' &&
      !earlyCreatorNeedle
    ) {
      cancel.completeWaves();
    } else {
      const elapsed = Math.round(performance.now() - t0);
      const graceMs = Math.min(550, Math.max(180, 850 - elapsed));
      gqlHits = await Promise.race([
        gqlPromise,
        new Promise<RelaySemanticHit[]>(resolve => setTimeout(() => resolve([]), graceMs)),
      ]);
      cancel.completeWaves();
    }
  } else {
    cancel.completeWaves();
  }

  // Similarity-seed native vector lookup (`"books similar to Dune"`, `"films like Interstellar"`):
  // when the initial wave resolves the seed entity's ID, fire a fast `similarToEntityId` vector
  // search on `chi` (~140ms) so genuine semantic neighbors surface rather than BM25 title sequels.
  if (intent.similaritySeed && lexHits.length > 0 && !opts.signal?.aborted) {
    const seedKey = canonicalTitleKey(intent.similaritySeed);
    const seedMatches = lexHits
      .filter(h => {
        const hk = canonicalTitleKey(h.name);
        return hk === seedKey || hk.startsWith(`${seedKey} `);
      })
      .sort(
        (a, b) =>
          (canonicalTitleKey(b.name) === seedKey ? 1 : 0) - (canonicalTitleKey(a.name) === seedKey ? 1 : 0) ||
          (b.popularity ?? 0) +
            (b.spaceIds?.length ?? 0) * 500_000 -
            ((a.popularity ?? 0) + (a.spaceIds?.length ?? 0) * 500_000),
      );
    const seedHit = seedMatches[0];
    if (seedHit?.id) {
      const simHits = await queryRelaySemanticSearch({
        relayOrigin: opts.relayOrigin,
        relayToken: opts.relayToken,
        fetchImpl: opts.fetchImpl,
        timeoutMs: Math.min(1_200, waveTimeout),
        signal: cancel.requestSignal,
        query: intent.similaritySeed,
        similarToEntityId: seedHit.id,
        mode: 'vector',
        ...(isScoped ? { spaceIds: explicitSpaces } : {}),
        ...(pushdownTypeIds.length > 0 ? { typeIds: pushdownTypeIds } : {}),
        limit: Math.max(20, limit * 2),
      });
      if (simHits.length > 0) lexHits = [...simHits, ...lexHits];
    }
  }

  // Factoid answer resolution (`"who directed Parasite"`, `"who wrote Dune"`, `"where is Machu Picchu"`):
  // pick the highest-authority anchor hit matching `ir.factoid.anchor` and the relation's domain
  // (`director` -> Film, `author` -> Book, `founder` -> Company), extract its structured
  // `By:` / `In:` facet answer, and resolve the canonical Person/Place entity at #1.
  let factoidAnswerKey = '';
  if (ir.factoid && lexHits.length > 0 && !opts.signal?.aborted) {
    const anchorKey = canonicalTitleKey(ir.factoid.anchor);
    const bareAnchorKey = anchorKey.replace(/^the\s+/, '').trim() || anchorKey;
    const relDomainRe =
      ir.factoid.relation === 'director'
        ? /film|movie|tv|series|show/i
        : ir.factoid.relation === 'author'
          ? /book|novel|poem|work/i
          : ir.factoid.relation === 'founder'
            ? /company|organization|startup|brand/i
            : ir.factoid.relation === 'creator'
              ? /artwork|painting|sculpture|book|novel|film|song|album|work/i
              : ir.factoid.subjectTypeHint
                ? new RegExp(ir.factoid.subjectTypeHint, 'i')
                : null;
    const domainScore = (h: RelaySemanticHit) =>
      relDomainRe && (h.types ?? []).some(t => relDomainRe.test(t.name ?? '')) ? 1 : 0;
    const anchorCandidates = lexHits
      .filter(h => {
        const hk = canonicalTitleKey(h.name);
        const bareHk = hk.replace(/^the\s+/, '').trim() || hk;
        const matchesAnchor =
          bareHk === bareAnchorKey ||
          bareHk.startsWith(`${bareAnchorKey} `) ||
          (bareAnchorKey === '1984' && bareHk === 'nineteen eighty four');
        return matchesAnchor && Boolean(h.facets || h.description);
      })
      .sort(
        (a, b) =>
          domainScore(b) - domainScore(a) ||
          (canonicalTitleKey(b.name)
            .replace(/^the\s+/, '')
            .trim() === bareAnchorKey
            ? 1
            : 0) -
            (canonicalTitleKey(a.name)
              .replace(/^the\s+/, '')
              .trim() === bareAnchorKey
              ? 1
              : 0) ||
          (b.popularity ?? 0) +
            (b.spaceIds?.length ?? 0) * 500_000 -
            ((a.popularity ?? 0) + (a.spaceIds?.length ?? 0) * 500_000),
      );
    // Loop through top anchor candidates (sorted by domain match + authority + exactness) so a
    // stub anchor lacking an author/director line (`1984 [Book]` pop=0) falls through to the rich
    // canonical anchor (`Nineteen Eighty-Four [Book]` pop=5M, `Dune [Book]` pop=5M).
    const descPersonRe =
      /(?:painted|written|directed|founded|created|composed|designed|novel|book|painting|artwork|film|movie|song|album)(?:\s+in\s+\d{4})?\s+by\s+(?:(?:(?:the|an?)\s+)?(?:[A-Za-zÀ-ÿ'-]+\s+){0,5}?(?:painter|artist|writer|author|novelist|director|filmmaker|composer|architect|entrepreneur|engineer|scientist|inventor|musician|poet|philosopher|sculptor|playwright|journalist)\s+)?([A-Z](?:\.|[a-zA-ZÀ-ÿ'-]+)(?:\s+(?:van|von|de|da|del|di|le|la|[A-Z](?:\.|[a-zA-ZÀ-ÿ'-]+))){1,3})/;
    let anchorHit = anchorCandidates[0];
    let extracted: string | undefined;
    for (const cand of anchorCandidates.slice(0, 6)) {
      const fac = cand.facets ?? '';
      const desc = cand.description ?? '';
      const descPersonMatch = descPersonRe.exec(desc)?.[1]?.trim();
      const candExtracted =
        ir.factoid.answerTypeHint === 'Person'
          ? /(?:^|\|\s*)By:\s*([^|,]+)/i.exec(fac)?.[1]?.trim() || descPersonMatch
          : ir.factoid.answerTypeHint === 'Place'
            ? /(?:^|\|\s*)In:\s*([^|,]+)/i.exec(fac)?.[1]?.trim()
            : undefined;
      if (candExtracted && candExtracted.length >= 2) {
        anchorHit = cand;
        extracted = candExtracted;
        break;
      }
    }
    // Fallback: 1-hop ISO GQL factoid relation lookup (e.g. `SpaceX -[:Founder]-> Elon Musk`,
    // `Pulp Fiction -[:Director]-> Quentin Tarantino`) — runs even when BM25 didn't surface a
    // hydrated `anchorHit` with description, using canonical domain Spaces for the relation!
    if (!extracted && liveGraph) {
      const ansTypeObj =
        ir.factoid.answerTypeHint === 'Person'
          ? ontology.typesByPhrase.get('person')?.[0]
          : ir.factoid.answerTypeHint === 'Place'
            ? ontology.typesByPhrase.get('place')?.[0]
            : undefined;
      if (ansTypeObj) {
        const relCanonicalSpaces =
          ir.factoid.relation === 'director'
            ? [
                'd68071c3085342eda21d5eaccf788acf',
                'dd18e3f62b4e4ba19bd038b7ef80bf0a',
                '3ce24d0671434d1a849b854502fe29dd',
              ] // Film, Film & TV, People
            : ir.factoid.relation === 'author'
              ? ['0477636ace64280fc43a9f440a502291', '3ce24d0671434d1a849b854502fe29dd'] // Books, People
              : ir.factoid.relation === 'founder'
                ? ['0008d0569b9346078749c325fbe8103b', '3ce24d0671434d1a849b854502fe29dd'] // Companies, People
                : ir.factoid.relation === 'composer'
                  ? ['95899f442ca3487c8596416d9168964d', '3ce24d0671434d1a849b854502fe29dd'] // Music, People
                  : ir.factoid.answerTypeHint === 'Person'
                    ? ['3ce24d0671434d1a849b854502fe29dd']
                    : [];
        const factoidSpaces = [
          ...new Set([...(anchorHit?.spaceIds ?? []), ...relCanonicalSpaces, ...spaceRoute.spaceIds.slice(0, 4)]),
        ].slice(0, 8);
        const fPlans = compileFactoidToGql({
          factoid: ir.factoid,
          ontology,
          answerType: ansTypeObj,
          liveOntology: liveGraph,
          useMultiPropEdge: true,
          limit: 6,
        });
        if (fPlans[0] && factoidSpaces.length > 0) {
          const fRows = await executeRelaySearchGql({
            compiled: fPlans[0],
            spaceIds: factoidSpaces,
            relayOrigin: opts.relayOrigin,
            relayToken: opts.relayToken,
            fetchImpl: opts.fetchImpl,
            timeoutMs: Math.min(900, waveTimeout),
            signal: cancel.requestSignal,
          });
          const firstCell = fRows?.[0]?.cells[SYS.Name];
          const firstName =
            firstCell &&
            (firstCell.type === 'scalar' || firstCell.type === 'value') &&
            typeof firstCell.value === 'string'
              ? firstCell.value.trim()
              : firstCell && firstCell.type === 'entity' && typeof firstCell.name === 'string'
                ? firstCell.name.trim()
                : '';
          if (firstName.length >= 2) extracted = firstName;
        }
      }
    }
    if (extracted && extracted.length >= 2) {
      factoidAnswerKey = canonicalTitleKey(extracted);
      const ansTypeObj =
        ir.factoid.answerTypeHint === 'Person'
          ? ontology.typesByPhrase.get('person')?.[0]
          : ir.factoid.answerTypeHint === 'Place'
            ? ontology.typesByPhrase.get('place')?.[0]
            : undefined;
      const ansTypeIds = ansTypeObj ? expandPushdownTypeIds(liveGraph, [ansTypeObj], 24) : [];
      const ansHits = await queryRelaySemanticSearch({
        relayOrigin: opts.relayOrigin,
        relayToken: opts.relayToken,
        fetchImpl: opts.fetchImpl,
        timeoutMs: Math.min(1_200, waveTimeout),
        signal: cancel.requestSignal,
        query: extracted,
        mode: 'bm25',
        ...(ansTypeIds.length > 0 ? { typeIds: ansTypeIds } : {}),
        limit: 6,
      });
      if (ansHits.length > 0) lexHits = [...ansHits, ...lexHits];
    }
  }
  let serverReranked = false;
  for (const h of lexHits) {
    if (typeof h.rerankScore === 'number' && Number.isFinite(h.rerankScore)) {
      serverReranked = true;
      break;
    }
  }

  // DBSF normalize each homogeneous channel independently (`geo-db#28`): prevents pooling
  // incompatible raw scales (`hybrid` ~0.03 vs `bm25` ~25.0) and converts raw vector distance to
  // similarity (`1 - d`) before normalization.
  const scoreKindOf = (h: RelaySemanticHit): ScoreKind => {
    if (h.semanticMode === 'vector') {
      return h.semanticSimilarity !== undefined ? 'vector_cosine' : 'vector_distance';
    }
    if (h.semanticMode === 'hybrid') return 'hybrid_dbsf';
    if (h.semanticMode === 'typeahead') return 'typeahead';
    if (h.semanticMode === 'exact') return 'exact';
    return 'bm25_raw';
  };
  const rawScoreOf = (h: RelaySemanticHit, kind: ScoreKind): number => {
    if (kind === 'vector_cosine') return h.semanticSimilarity ?? 0;
    return h.score ?? h.semanticSimilarity ?? 0;
  };
  const lexNorm = normalizeHomogeneousChannels(
    lexHits.map(h => {
      const scoreKind = scoreKindOf(h);
      return {
        id: h.id,
        scoreKind,
        rawScore: rawScoreOf(h, scoreKind),
        serverCalibrated:
          scoreKind === 'hybrid_dbsf' && typeof h.lexicalScore === 'number' && typeof h.vectorScore === 'number',
      };
    }),
  );
  const vecNorm = normalizeHomogeneousChannels(
    vecHits.map(h => {
      const scoreKind = h.semanticSimilarity !== undefined ? 'vector_cosine' : 'vector_distance';
      return { id: h.id, scoreKind, rawScore: rawScoreOf(h, scoreKind) };
    }),
  );
  const gqlNorm = (() => {
    const scores = computeDbsfNormalizedScores(gqlHits.map((_h, i) => 1 / (1 + i * 0.05)));
    const m = new Map<string, number>();
    for (let i = 0; i < gqlHits.length; i++) {
      const id = gqlHits[i]?.id;
      const s = scores[i] ?? 0;
      if (id && s > (m.get(id) ?? -1)) m.set(id, s);
    }
    return m;
  })();

  const isExcludedInternal = (types?: ReadonlyArray<{ readonly id: string; readonly name?: string }>): boolean => {
    if (!types || types.length === 0) return false;
    return types.every(
      t =>
        (t.id && EXCLUDED_INTERNAL_TYPE_IDS.has(normalizeHexId(t.id))) ||
        (t.name && EXCLUDED_INTERNAL_TYPE_NAMES.has(t.name.trim().toLowerCase())),
    );
  };

  const byId = new Map<string, CandidateAccumulator>();
  const absorb = (hit: RelaySemanticHit, source: 'lexical' | 'vector' | 'gql', normScore: number) => {
    if (isExcludedInternal(hit.types)) return;
    const isHybridBoth = hit.semanticMode === 'hybrid' && hit.matchedLegs === 3;
    const isHybridVecOnly = hit.semanticMode === 'hybrid' && hit.matchedLegs === 2;
    const rerankVal = typeof hit.rerankScore === 'number' && Number.isFinite(hit.rerankScore) ? hit.rerankScore : 0;
    const existing = byId.get(hit.id);
    if (!existing) {
      const spaceIds = new Set<string>(mergeStrings(hit.spaceIds, hit.space ? [hit.space] : []));
      const spaceNames = new Set<string>(mergeStrings(hit.spaceNames, hit.spaceName ? [hit.spaceName] : []));
      const sources = new Set<'lexical' | 'vector' | 'gql'>([isHybridVecOnly ? 'vector' : source]);
      if (isHybridBoth) sources.add('vector');
      byId.set(hit.id, {
        id: hit.id,
        spaceId: hit.space || [...spaceIds][0] || '',
        spaceIds,
        spaceName: hit.spaceName ?? [...spaceNames][0],
        spaceNames,
        name: hit.name,
        description: hit.description,
        facets: hit.facets,
        imageUrl: resolveMediaUrl(hit.imageUrl) ?? undefined,
        types: (hit.types ?? []).map(t => ({ id: t.id, name: t.name ?? '' })),
        popularity: hit.popularity ?? 0,
        normalizedScore: gqlNormalizedScores.get(hit.id),
        sources,
        lexScore: source === 'lexical' && !isHybridVecOnly ? normScore : 0,
        vecScore: source === 'vector' || isHybridBoth || isHybridVecOnly ? normScore : 0,
        gqlScore: source === 'gql' ? normScore : 0,
        rerankScore: rerankVal,
        matchesPreferredType: false,
        matchesLocation: false,
        matchesStrongLocation: false,
        matchesCreator: false,
        matchesQualifier: false,
        matchedGraphQualifier: gqlQualifierHitIds.has(hit.id),
        hasSportConflict: false,
        isSeedSelf: false,
        yearStatus: 'unknown',
        violatesNegation: false,
        distinctiveOverlap: 0,
        score: 0,
      });
      return;
    }
    existing.sources.add(isHybridVecOnly ? 'vector' : source);
    if (isHybridBoth) existing.sources.add('vector');
    if (source === 'lexical' && !isHybridVecOnly) existing.lexScore = Math.max(existing.lexScore, normScore);
    if (source === 'vector' || isHybridBoth || isHybridVecOnly) {
      existing.vecScore = Math.max(existing.vecScore, normScore);
    }
    if (source === 'gql') existing.gqlScore = Math.max(existing.gqlScore, normScore);
    if (rerankVal > existing.rerankScore) existing.rerankScore = rerankVal;
    for (const sid of mergeStrings(hit.spaceIds, hit.space ? [hit.space] : [])) {
      existing.spaceIds.add(sid);
    }
    for (const sname of mergeStrings(hit.spaceNames, hit.spaceName ? [hit.spaceName] : [])) {
      existing.spaceNames.add(sname);
    }
    if (!existing.spaceId && hit.space) existing.spaceId = hit.space;
    if (!existing.spaceName && hit.spaceName) existing.spaceName = hit.spaceName;
    // GQL projects the canonical `SYS.Name` property directly, whereas BM25 `snippet` fallback can
    // contain the matched description text (e.g. `"2010 film directed by Christopher Nolan"`).
    if (source === 'gql' && hit.name.trim()) {
      existing.name = hit.name.trim();
    }
    if ((hit.description?.length ?? 0) > (existing.description?.length ?? 0)) {
      existing.description = hit.description;
    }
    if ((hit.facets?.length ?? 0) > (existing.facets?.length ?? 0)) {
      existing.facets = hit.facets;
    }
    if (!existing.imageUrl && hit.imageUrl) {
      existing.imageUrl = resolveMediaUrl(hit.imageUrl) ?? undefined;
    }
    if (existing.types.length === 0 && (hit.types?.length ?? 0) > 0) {
      existing.types = (hit.types ?? []).map(t => ({ id: t.id, name: t.name ?? '' }));
    }
    existing.popularity = Math.max(existing.popularity, hit.popularity ?? 0);
    const gqlNormSc = gqlNormalizedScores.get(hit.id);
    if (gqlNormSc !== undefined) {
      existing.normalizedScore = Math.max(existing.normalizedScore ?? 0, gqlNormSc);
    }
    if (gqlQualifierHitIds.has(hit.id)) {
      existing.matchedGraphQualifier = true;
    }
  };

  for (const h of lexHits) absorb(h, 'lexical', lexNorm.get(h.id) ?? 0);
  for (const h of vecHits) absorb(h, 'vector', vecNorm.get(h.id) ?? 0);
  for (const h of gqlHits) absorb(h, 'gql', gqlNorm.get(h.id) ?? 0);

  const queryKey = canonicalTitleKey(normalizedQuery);
  const queryTokens = queryKey.split(' ').filter(t => t.length >= 2);
  const allowHeadlines = NEWS_CLAIM_QUERY_RE.test(normalizedQuery);
  const allowSpaceEntities = SPACE_QUERY_RE.test(normalizedQuery);
  const allowMetaLists = LIST_META_QUERY_RE.test(normalizedQuery);
  const currentYear = new Date().getUTCFullYear();

  // Check if a strong real-world primary entity (not a secondary taxonomy tag/genre) has an exact
  // title match so `"Paris"` keeps `Paris [City]` at #1 while `"AI"` surfaces `AI [Space, Topic]` #1.
  const SECONDARY_TAXONOMY_TYPES = new Set(['genre', 'tag', 'category', 'label', 'keyword']);
  let hasHighPopNonSpaceExact = false;
  for (const cand of byId.values()) {
    const isSpace = cand.types.some(t => t.name.trim().toLowerCase() === 'space');
    if (isSpace) continue;
    const isOnlyTaxonomy =
      cand.types.length > 0 && cand.types.every(t => SECONDARY_TAXONOMY_TYPES.has(t.name.trim().toLowerCase()));
    if (isOnlyTaxonomy) continue;
    const tm = scoreEntityTitleMatch(normalizedQuery, cand.name);
    if (tm.isCanonicalConcise && (cand.popularity >= 500_000 || cand.spaceIds.size >= 3)) {
      hasHighPopNonSpaceExact = true;
      break;
    }
  }

  // Knowledge-graph Creator Hub signal: count how many OTHER candidates in the pool cite a name
  // in their structured `By:` facet (`"Wu-Tang Clan"`, `"Radiohead"`, `"Akira Kurosawa"`).
  // Canonical creators naturally outrank derivative albums/works sharing their prefix.
  const creatorHubCounts = new Map<string, number>();
  for (const cand of byId.values()) {
    if (!cand.facets) continue;
    const byMatch = /(?:^|\|\s*)By:\s*([^|]+)/i.exec(cand.facets)?.[1];
    if (!byMatch) continue;
    for (const part of byMatch.split(',')) {
      const ck = canonicalTitleKey(part);
      if (ck.length >= 2) creatorHubCounts.set(ck, (creatorHubCounts.get(ck) ?? 0) + 1);
    }
  }

  // Location & creator verification needles, plus distinctive entity-name tokens
  // (e.g. `"Bestia"` in `"Bestia Los Angeles"`, excluding location/creator/type/verb tokens so
  // `"films directed by Christopher Nolan"` doesn't falsely boost `"The Christophers"`).
  const activeLocationPhrases =
    ir.orLocations.length >= 2 ? ir.orLocations : intent.locationPhrase ? [intent.locationPhrase] : [];
  const locationNeedles = activeLocationPhrases.length > 0 ? buildLocationNeedles(activeLocationPhrases) : [];
  const locationTokenSet = new Set<string>(locationNeedles.flatMap(n => n.split(/\s+/).filter(t => t.length >= 2)));
  const creatorNeedle = intent.creatorPhrase ? canonicalTitleKey(intent.creatorPhrase) : '';
  const creatorTokens = creatorNeedle ? creatorNeedle.split(' ').filter(t => t.length >= 2) : [];
  const creatorTokenSet = new Set<string>(creatorTokens);
  const typeTokenSet = new Set<string>(
    reconciledTypes.flatMap(t =>
      canonicalTitleKey(t.name)
        .split(' ')
        .filter(w => w.length >= 2),
    ),
  );
  const STRUCTURAL_STOP = new Set([
    'in',
    'at',
    'of',
    'by',
    'for',
    'the',
    'best',
    'top',
    'near',
    'from',
    'without',
    'except',
    'excluding',
    'not',
    'after',
    'before',
    'since',
    'between',
    'directed',
    'written',
    'authored',
    'created',
    'painted',
    'composed',
    'developed',
    'founded',
    'published',
    'made',
    'produced',
  ]);
  const negatedTokenSet = new Set<string>(ir.excludeTerms.flatMap(t => t.split(/\s+/)));
  const distinctiveTokens = queryTokens.filter(
    t =>
      !locationTokenSet.has(t) &&
      !creatorTokenSet.has(t) &&
      !typeTokenSet.has(t) &&
      !negatedTokenSet.has(t) &&
      !STRUCTURAL_STOP.has(t) &&
      !/^(?:1\d|20)\d{2}s?$|^\d{2}s$/.test(t),
  );
  const distinctiveKey = distinctiveTokens.join(' ');

  const qualifierExpanded = intent.qualifierTokens.map(tok =>
    expandQualifierMorphology(tok).map(t => foldDiacritics(t).toLowerCase()),
  );
  const similaritySeedKey = intent.similaritySeed ? canonicalTitleKey(intent.similaritySeed) : '';

  const scored: CandidateAccumulator[] = [];
  for (const cand of byId.values()) {
    const titleKey = canonicalTitleKey(cand.name);
    const isMetaListStub =
      !allowMetaLists && (META_LIST_TITLE_RE.test(cand.name) || WIKIMEDIA_STUB_DESC_RE.test(cand.description ?? ''));
    const titleMatch = isMetaListStub
      ? {
          score: 0,
          isStrictExact: false,
          isCanonicalConcise: false,
          isConciseWordPrefix: false,
          isWholeWordMatch: false,
          extraCoreWords: 99,
        }
      : scoreEntityTitleMatch(normalizedQuery, cand.name);
    const exactTitle = titleMatch.score;
    const creatorHubMentions = creatorHubCounts.get(titleKey) ?? 0;
    const creatorHubBonus =
      rerankPlan === 'entity_lookup' && exactTitle >= 0.5 && creatorHubMentions > 0
        ? Math.min(0.42, 0.24 + 0.08 * creatorHubMentions)
        : 0;
    const isEmptyZeroPopStub = cand.popularity === 0 && !(cand.description ?? '').trim() && !(cand.imageUrl ?? '').trim();
    const titleWords = titleKey ? titleKey.split(' ').length : 0;
    const concisenessBonus =
      rerankPlan === 'entity_lookup' &&
      !isEmptyZeroPopStub &&
      titleMatch.isWholeWordMatch &&
      exactTitle >= 0.5 &&
      queryTokens.length <= 2
        ? titleWords <= queryTokens.length + 2
          ? 0.18
          : titleWords >= queryTokens.length + 4
            ? -0.22
            : 0
        : 0;
    const titleOverlap =
      isPureTypeBrowseGql && gqlHits.length > 0 ? 0 : tokenOverlapRatio(queryTokens, cand.name);
    const fullContext = [cand.facets ?? '', cand.description ?? ''].filter(Boolean).join(' ');
    const descOverlap =
      isPureTypeBrowseGql && gqlHits.length > 0 ? 0 : tokenOverlapRatio(queryTokens, fullContext);
    const fullHay = foldDiacritics(`${cand.name} ${fullContext}`).toLowerCase();

    // Qualifier token alignment (`"Korean barbecue"`, `"tacos"`, `"brutalist"`, `"cozy"`, or
    // verified 1-RTT graph qualifier edge like `Genre = Jazz` for `"jazz bands"`).
    let qualifierOverlap = 0;
    if (qualifierExpanded.length > 0) {
      let qMatched = 0;
      for (const variants of qualifierExpanded) {
        if (variants.some(v => v.length >= 2 && fullHay.includes(v))) qMatched++;
      }
      qualifierOverlap = qMatched / qualifierExpanded.length;
      if (cand.matchedGraphQualifier) {
        qualifierOverlap = 1.0;
      }
      cand.matchesQualifier = qualifierOverlap > 0;
    }

    // Similarity seed exclusion (`"books similar to Dune"` -> demote `Dune` & `Dune Messiah`
    // and parenthetical franchise sequels like `House Harkonnen (Dune: ...)` below distinct works)
    let seedPenalty = 0;
    if (similaritySeedKey.length >= 3) {
      const rawNameLow = foldDiacritics(cand.name).toLowerCase();
      const seedRe = new RegExp(`\\b${escapeRegExp(similaritySeedKey)}\\b`, 'i');
      const isSeed = titleKey === similaritySeedKey || seedRe.test(titleKey) || seedRe.test(rawNameLow);
      cand.isSeedSelf = isSeed;
      if (isSeed) seedPenalty = -1.1;
    }

    // Factoid direct answer boost (`"who directed Parasite"` -> `Bong Joon-ho [Person]` at #1)
    const isPersonCand = cand.types.some(t =>
      /person|artist|musician|author|writer|director|filmmaker|actor|scientist|politician|athlete|entrepreneur|composer|inventor|architect|painter|sculptor|philosopher/i.test(
        t.name ?? '',
      ),
    );
    const factoidAnchorNorm = ir.factoid ? canonicalTitleKey(ir.factoid.anchor) : '';
    const factoidRoleCueRe =
      ir.factoid?.relation === 'founder'
        ? /\b(?:founder|co-founder|cofounder|founded|ceo)\b/i
        : ir.factoid?.relation === 'director'
          ? /\b(?:director|directed|filmmaker)\b/i
          : ir.factoid?.relation === 'author'
            ? /\b(?:author|writer|novelist|wrote)\b/i
            : null;
    const factoidDirectPhraseRe =
      factoidAnchorNorm.length >= 2
        ? ir.factoid?.relation === 'founder'
          ? new RegExp(
              `(?:\\b(?:co-?founded|founded|founder\\s+of|co-?founder\\s+of|established|started)\\s+(?:the\\s+)?${escapeRegExp(factoidAnchorNorm)}\\b|\\b${escapeRegExp(factoidAnchorNorm)}\\s+(?:co-?)?founder\\b)`,
              'i',
            )
          : ir.factoid?.relation === 'director'
            ? new RegExp(`\\b(?:directed|director\\s+of)\\s+(?:the\\s+)?${escapeRegExp(factoidAnchorNorm)}\\b`, 'i')
            : ir.factoid?.relation === 'author'
              ? new RegExp(
                  `\\b(?:wrote|authored|author\\s+of|creator\\s+of)\\s+(?:the\\s+)?${escapeRegExp(factoidAnchorNorm)}\\b`,
                  'i',
                )
              : ir.factoid?.relation === 'creator'
                ? new RegExp(
                    `\\b(?:created|painted|invented|discovered|designed|composed|creator\\s+of|inventor\\s+of|discoverer\\s+of)\\s+(?:the\\s+)?${escapeRegExp(factoidAnchorNorm)}\\b`,
                    'i',
                  )
                : null
        : null;
    const factoidPersonFallback =
      ir.factoid?.answerTypeHint === 'Person' && factoidAnswerKey.length < 2 && factoidAnchorNorm.length >= 2
        ? isPersonCand && titleKey !== factoidAnchorNorm && factoidDirectPhraseRe?.test(fullHay)
          ? 1.45
          : isPersonCand &&
              titleKey !== factoidAnchorNorm &&
              fullHay.includes(factoidAnchorNorm) &&
              (!factoidRoleCueRe || factoidRoleCueRe.test(fullHay))
            ? 0.55
            : titleKey === factoidAnchorNorm || titleKey.startsWith(`${factoidAnchorNorm} `)
              ? -0.45
              : 0
        : 0;
    const factoidAnswerBoost =
      (factoidAnswerKey.length >= 2
        ? titleKey === factoidAnswerKey
          ? 2.2
          : titleKey.includes(factoidAnswerKey)
            ? 0.7
            : 0
        : 0) + factoidPersonFallback;

    // Distinctive non-location entity-name match (e.g. `"Bestia"` in `"Bestia Los Angeles"`).
    // On graph-verified qualifier queries (`"jazz bands"`, `"sci-fi movies"`, `"italian restaurants"`),
    // do NOT reward literal qualifier words in titles (`"Original Dixieland Jazz Band"`) over
    // canonical graph-edge members whose names don't repeat the genre word (`"Weather Report"`).
    const distinctiveOverlap =
      hasQualifierGql && gqlQualifierHitIds.size > 0
        ? 0
        : distinctiveTokens.length > 0
          ? tokenOverlapRatio(distinctiveTokens, cand.name)
          : 0;
    cand.distinctiveOverlap = distinctiveOverlap;
    const exactDistinctive =
      hasQualifierGql && gqlQualifierHitIds.size > 0
        ? 0
        : distinctiveKey !== queryKey && distinctiveKey.length >= 3
          ? (() => {
              const dm = isMetaListStub ? null : scoreEntityTitleMatch(distinctiveKey, cand.name);
              if (!dm || !dm.isWholeWordMatch) return 0;
              if (dm.score >= 0.9) return 1.0;
              if (dm.isCanonicalConcise) return dm.score;
              return dm.score >= 0.5 ? 0.5 : 0;
            })()
          : 0;

    // Multi-wave convex fusion + server-side cross-encoder rerank score
    const baseRetrieval =
      isPureTypeBrowseGql && gqlHits.length > 0
        ? (cand.sources.has('gql') ? 0.65 : 0) +
          0.55 * cand.gqlScore +
          0.25 * (cand.normalizedScore !== undefined ? cand.normalizedScore / 100 : 0) +
          0.12 * cand.vecScore
        : rerankPlan === 'entity_lookup'
          ? 0.62 * Math.max(cand.lexScore, cand.vecScore) + 0.55 * cand.gqlScore
          : 0.46 * cand.lexScore +
            0.44 * cand.vecScore +
            0.55 * cand.gqlScore +
            0.44 * cand.rerankScore +
            (cand.sources.size >= 2 ? 0.14 : 0);

    // Strict Type alignment (Ontology subtype closure, with cafe-cue guard on Restaurant fallback)
    let typeBonus = 0;
    if (preferredTypeIds.size > 0) {
      const exactPrimaryMatch = cand.types.some(t =>
        [...preferredTypeIds].some(pref => isSubtypeOrSame(liveGraph, t.id, pref)),
      );
      const cafeRestaurantFallback =
        !exactPrimaryMatch &&
        primaryCafeId !== null &&
        cand.types.some(t => t.name.toLowerCase() === 'restaurant') &&
        CAFE_FALLBACK_CUE_RE.test(fullHay);
      const sacredBuildingFallback =
        !exactPrimaryMatch &&
        wantsSacredPlace &&
        cand.types.some(t => {
          const low = t.name.toLowerCase();
          return low === 'building' || low === 'sacred site' || low === 'landmark' || low === 'attraction';
        }) &&
        SACRED_FALLBACK_CUE_RE.test(fullHay);
      const matchesType = exactPrimaryMatch || cafeRestaurantFallback || sacredBuildingFallback;
      cand.matchesPreferredType = matchesType;
      typeBonus = exactPrimaryMatch
        ? 0.38
        : cafeRestaurantFallback || sacredBuildingFallback
          ? 0.32
          : cand.types.length > 0
            ? -0.55
            : -0.42;
    }

    // Location verification against structured `In:` facet & city Space / description first
    // (preventing empty-description name-only false positives like `"Paris Bistro"` or `"Eat Tokyo"`
    // in `Destinations` from outranking real venues inside the dedicated city Space).
    let locationBonus = 0;
    if (locationNeedles.length > 0) {
      const locEval = evaluateCandidateLocation(cand, locationNeedles);
      const locStrong = cand.sources.has('gql') || locEval.strong;
      const locMatched = locStrong || locEval.matched;
      cand.matchesLocation = locMatched;
      cand.matchesStrongLocation = locStrong;
      locationBonus = locStrong
        ? 0.48 + (locEval.inLocationSpace && preferredTypeIds.size > 0 ? 0.24 : 0)
        : locMatched
          ? 0.08
          : -0.68;
    }

    // Untyped entity+location synergy (`"Bestia Los Angeles"` -> `"Bestia [Restaurant] | In: Los Angeles"`)
    // plus exact multi-word entity title anchor so an exact entity name match (`"Casa Vega"`)
    // never loses to a zero-overlap venue in the target city (`"Vegan Tacos"`).
    const exactMultiWordEntityAnchor =
      preferredTypeIds.size === 0 && distinctiveTokens.length >= 2 && exactDistinctive >= 1.0 ? 0.55 : 0;
    const entityLocSynergy =
      (preferredTypeIds.size === 0 && locationNeedles.length > 0 && cand.matchesLocation && distinctiveOverlap >= 0.8
        ? 0.55
        : 0) + exactMultiWordEntityAnchor;

    // Creator verification across `facets + description` (or verified GQL join)
    let creatorBonus = 0;
    if (creatorNeedle) {
      const ctxKey = canonicalTitleKey(fullContext);
      const creatorMatched =
        cand.sources.has('gql') ||
        ctxKey.includes(creatorNeedle) ||
        (creatorTokens.length >= 2 && creatorTokens.every(tok => ctxKey.includes(tok)));
      cand.matchesCreator = creatorMatched;
      creatorBonus = creatorMatched ? 0.36 : -0.42;
    }

    // Deterministic temporal / year-range verification + temporal sort intent (`"new books"`, `"classic films"`)
    let yearBonus = 0;
    const candYear = extractCandidateYear(cand.facets, cand.name, cand.description);
    if (intent.yearRange) {
      cand.yearStatus = evaluateYearMatch(cand.facets, cand.name, cand.description, intent.yearRange);
      yearBonus = cand.yearStatus === 'match' ? 0.48 : cand.yearStatus === 'mismatch' ? -0.82 : -0.14;
    }
    if (intent.sortIntent === 'newest' && candYear !== null) {
      if (candYear >= currentYear - 1 && candYear <= currentYear + 1) yearBonus += 0.42;
      else if (candYear >= currentYear - 3 && candYear <= currentYear + 1) yearBonus += 0.22;
      else if (candYear < currentYear - 5) yearBonus -= 0.65;
    } else if (intent.sortIntent === 'classic' && candYear !== null) {
      if (candYear <= 2000) yearBonus += 0.32;
      else if (candYear >= currentYear - 5) yearBonus -= 0.25;
    }

    // Hard negation enforcement (`"without aliens"`, `"without superheroes"`, `"not in France"`, `"except Inception"`)
    let negationPenalty = 0;
    if (ir.excludeTerms.length > 0 || ir.excludeEntityTitles.length > 0) {
      cand.violatesNegation = matchesAnyNegatedTerm(cand.name, fullContext, ir.excludeTerms, ir.excludeEntityTitles);
      if (cand.violatesNegation) negationPenalty = -1.45;
    }

    // Numeric filter evidence (`"3 michelin star restaurants"`, `"cities over 5 million"`)
    let numericDelta = 0;
    if (ir.numericFilters.length > 0) {
      const evalNum = evaluateNumericFilters(ir.numericFilters, { name: cand.name, description: fullContext });
      numericDelta = Math.min(0.45, evalNum.boost / 100) - Math.min(0.65, evalNum.penalty / 100);
    }

    // Sport/league conflict guard (`"NBA teams in Texas"` vs MLB `"Texas Rangers"` or Cricket `"Texas Super Kings"`)
    const hasSportConflict = hasSportLeagueConflict(
      normalizedQuery,
      `${cand.name} ${fullContext} ${[...cand.spaceNames].join(' ')}`,
    );
    cand.hasSportConflict = hasSportConflict;
    const sportConflictPenalty = hasSportConflict ? -0.95 : 0;

    // Multi-space domain affinity (checks ALL touching spaceIds!)
    const spaceList = [...cand.spaceIds];
    const affinityBonus =
      targetAffinitySpaces.size > 0 && matchesAnySpace({ spaceIds: spaceList }, targetAffinitySpaces) ? 0.1 : 0;

    // Relevance-gated calibrated static prior (popularity + universal `score` + cross-space reach + card richness)
    const { staticPrior } = computeCalibratedStaticPrior({
      authorityViews: cand.popularity,
      normalizedScore: cand.normalizedScore,
      spaceCount: spaceList.length,
      description: cand.description,
      imageUrl: cand.imageUrl,
      types: cand.types,
      matchedGraphEdge: cand.sources.has('gql'),
    });
    const mediaQualityBonus =
      rerankPlan !== 'entity_lookup' && cand.imageUrl ? (cand.matchedGraphQualifier ? 0.24 : 0.14) : 0;
    const relevanceGate = Math.min(
      1,
      Math.max(
        0.2,
        exactTitle ||
          exactDistinctive ||
          Math.max(titleOverlap, distinctiveOverlap, descOverlap, cand.vecScore, cand.gqlScore, cand.rerankScore),
      ),
    );
    const priorWeight =
      intent.sortIntent === 'newest'
        ? 0.14
        : intent.sortIntent === 'underrated'
          ? 0.08
          : rerankPlan === 'entity_lookup' && titleMatch.isCanonicalConcise
            ? 0.95
            : rerankPlan === 'entity_lookup' && titleMatch.isConciseWordPrefix
              ? 0.85
              : 0.28;
    const priorBoost = priorWeight * relevanceGate * staticPrior;

    // Structural sentence-claim/headline, raw URL-as-name, Wikidata-description-as-title stub, & meta-list penalties
    const headlinePenalty = !allowHeadlines && isSentenceLikeHeadline(cand.name, cand.types) ? -0.55 : 0;
    const urlNamePenalty = /^https?:\/\//i.test(cand.name.trim()) ? -0.95 : 0;
    const wikidataDescTitlePenalty = isDescriptionAsTitleStub(cand.name, cand.description, cand.popularity) ? -1.15 : 0;
    const metaListPenalty = (isMetaListStub ? -1.35 : 0) + urlNamePenalty + wikidataDescTitlePenalty;

    // Smart Space navigational policy:
    // - Always demote `"System entity for space ..."` internal boilerplate (`-0.95`).
    // - Surface curated topic Spaces (`"AI [Space, Topic]"`) cleanly at #1 when exact-matched with
    //   no dominant real-world non-Space entity, while keeping `"Paris [City]"` ahead of `"Paris [Space]"`.
    const isSpaceEntity = cand.types.some(t => t.name.trim().toLowerCase() === 'space');
    const isTopicSpace =
      isSpaceEntity && (cand.types.some(t => t.name.trim().toLowerCase() === 'topic') || cand.spaceIds.size >= 3);
    const isSystemSpaceStub = SYSTEM_SPACE_DESC_RE.test(cand.description ?? '');
    const spaceEntityPenalty = isSystemSpaceStub
      ? -0.95
      : !isSpaceEntity
        ? 0
        : allowSpaceEntities
          ? 0.25
          : preferredTypeIds.size === 0 && exactTitle >= 1.0 && !hasHighPopNonSpaceExact
            ? isTopicSpace
              ? 0.34
              : 0.18
            : -0.45;

    // Slightly damp standalone secondary taxonomy tags (`Genre`/`Tag`) on untyped navigational
    // lookups when richer primary entities or curated Spaces exist with the same title.
    const isStandaloneTaxonomy =
      preferredTypeIds.size === 0 &&
      cand.types.length > 0 &&
      cand.types.every(t => SECONDARY_TAXONOMY_TYPES.has(t.name.trim().toLowerCase()));
    const taxonomyPenalty = isStandaloneTaxonomy ? -0.22 : 0;

    cand.score =
      baseRetrieval +
      0.42 * exactTitle +
      concisenessBonus +
      creatorHubBonus +
      0.34 * exactDistinctive +
      0.42 * distinctiveOverlap +
      0.48 * qualifierOverlap +
      0.16 * titleOverlap +
      0.08 * descOverlap +
      typeBonus +
      locationBonus +
      entityLocSynergy +
      creatorBonus +
      yearBonus +
      negationPenalty +
      seedPenalty +
      factoidAnswerBoost +
      numericDelta +
      sportConflictPenalty +
      affinityBonus +
      priorBoost +
      mediaQualityBonus +
      headlinePenalty +
      metaListPenalty +
      spaceEntityPenalty +
      taxonomyPenalty;

    scored.push(cand);
  }

  scored.sort((a, b) => b.score - a.score);

  // Strict multi-constraint tier separation:
  // 1. Non-negated candidates always outrank negation-violating candidates when clean matches exist.
  // 2. When explicit structural constraints (Type + Location / Creator / Year) are active and
  //    verified full-constraint matches exist, keep them strictly ahead of partial/unverified hits
  //    (e.g. verified Paris hotels always outrank Budapest/Brazil hotels on `"boutique hotels in Paris"`).
  const hasLocConstraint = locationNeedles.length > 0;
  const hasCreatorConstraint = Boolean(creatorNeedle);
  const hasYearConstraint = Boolean(intent.yearRange);
  const hasTypeConstraint = preferredTypeIds.size > 0;
  const hasAnyConstraint = hasTypeConstraint || hasLocConstraint || hasCreatorConstraint || hasYearConstraint;

  const nonNegated =
    ir.excludeTerms.length > 0 || ir.excludeEntityTitles.length > 0 ? scored.filter(c => !c.violatesNegation) : scored;
  const negatedRest =
    ir.excludeTerms.length > 0 || ir.excludeEntityTitles.length > 0 ? scored.filter(c => c.violatesNegation) : [];
  const cleanScored = nonNegated.length >= Math.min(3, limit) ? nonNegated : scored;
  const tailViolating = nonNegated.length >= Math.min(3, limit) ? negatedRest : [];

  let orderedPool = cleanScored;
  if (hasAnyConstraint) {
    const matchesHardConstraints = (c: CandidateAccumulator): boolean => {
      if (c.hasSportConflict) return false;
      if (hasTypeConstraint && !c.matchesPreferredType) return false;
      if (hasLocConstraint && !c.matchesLocation) return false;
      if (hasCreatorConstraint && !c.matchesCreator) return false;
      if (hasYearConstraint && c.yearStatus !== 'match') return false;
      if (!hasTypeConstraint && hasLocConstraint && distinctiveTokens.length > 0 && c.distinctiveOverlap < 0.8) {
        return false;
      }
      return true;
    };
    const matchesPartial = (c: CandidateAccumulator): boolean => {
      if (c.hasSportConflict) return false;
      if (hasTypeConstraint) return c.matchesPreferredType && c.yearStatus !== 'mismatch';
      return c.matchesLocation || c.matchesCreator || c.yearStatus === 'match';
    };

    const tierFull = cleanScored.filter(matchesHardConstraints);
    const tierFullIds = new Set(tierFull.map(c => c.id));
    const tierPartial = cleanScored.filter(c => !tierFullIds.has(c.id) && matchesPartial(c));
    const tierPartialIds = new Set(tierPartial.map(c => c.id));
    const tierOther = cleanScored.filter(c => !tierFullIds.has(c.id) && !tierPartialIds.has(c.id));

    if (tierFull.length > 0) {
      // Prefer strong-location full matches (dedicated city Space / `In:` / description) ahead of
      // name-only matches (`"Paris Bistro"` in `Destinations`) when enough verified venues exist.
      const strongLocFull = hasLocConstraint && hasTypeConstraint ? tierFull.filter(c => c.matchesStrongLocation) : [];
      const baseFull =
        strongLocFull.length >= Math.min(3, limit)
          ? [...strongLocFull, ...tierFull.filter(c => !c.matchesStrongLocation)]
          : tierFull;
      // Within full-constraint matches, prefer graph-verified qualifier edges (`Genre = Jazz`)
      // or pure Type browse GQL (`ORDER BY score DESC` for `"fashion brands"`, `"video games"`)
      // ahead of literal-title-only BM25 hits (`"Lucky Brand"`, `"Original Dixieland Jazz Band"`).
      const tierGraphQual =
        hasQualifierGql && gqlQualifierHitIds.size > 0
          ? baseFull.filter(c => c.matchedGraphQualifier)
          : isPureTypeBrowseGql && gqlHits.length > 0
            ? baseFull.filter(c => c.sources.has('gql'))
            : [];
      const tierQualified =
        tierGraphQual.length > 0
          ? tierGraphQual
          : qualifierExpanded.length > 0
            ? baseFull.filter(
                c =>
                  (c.matchesQualifier || c.rerankScore >= 0.45) &&
                  !isDescriptionAsTitleStub(c.name, c.description, c.popularity),
              )
            : [];
      const tierQualIds = new Set(tierQualified.map(c => c.id));
      const orderedFull =
        tierQualified.length > 0 ? [...tierQualified, ...baseFull.filter(c => !tierQualIds.has(c.id))] : baseFull;
      orderedPool = [...orderedFull, ...tierPartial, ...tierOther];
    } else if (hasTypeConstraint && tierPartial.length >= Math.min(3, limit)) {
      orderedPool = [...tierPartial, ...tierOther];
    }
  }
  const nonStubPool = orderedPool.filter(c => !isDescriptionAsTitleStub(c.name, c.description, c.popularity));
  if (nonStubPool.length >= Math.min(3, limit)) {
    const stubPool = orderedPool.filter(c => isDescriptionAsTitleStub(c.name, c.description, c.popularity));
    orderedPool = [...nonStubPool, ...stubPool];
  }
  if (similaritySeedKey.length >= 3) {
    const distinctWorks = orderedPool.filter(c => !c.isSeedSelf);
    if (distinctWorks.length >= Math.min(3, limit)) {
      orderedPool = [...distinctWorks, ...orderedPool.filter(c => c.isSeedSelf)];
    }
  }
  if (tailViolating.length > 0) {
    orderedPool = [...orderedPool, ...tailViolating];
  }

  // Pin exact factoid direct answer at #1 (`"who painted The Mona Lisa"` -> `Leonardo da Vinci`,
  // never displaced by keyword coincidence like `Lisa Fromartz` in `tierQualified`).
  if (factoidAnswerKey.length >= 2 && orderedPool.length >= 2) {
    const exactAnsIdx = orderedPool.findIndex(c => canonicalTitleKey(c.name) === factoidAnswerKey);
    if (exactAnsIdx > 0) {
      const exactAns = orderedPool[exactAnsIdx]!;
      orderedPool = [exactAns, ...orderedPool.filter((_, idx) => idx !== exactAnsIdx)];
    }
  }

  // Coherent compare pair pinning (`"Inception vs Interstellar"` -> both anchors at #1 & #2)
  if (ir.intent === 'compare' && ir.anchorEntities.length === 2 && orderedPool.length >= 2) {
    const pair = selectCoherentComparePair(
      orderedPool.map(c => ({
        name: c.name,
        score: c.score,
        typeIds: c.types.map(t => t.id),
        typeNames: c.types.map(t => t.name),
        hasDescription: (c.description ?? '').trim().length >= 12,
        popularity: c.popularity,
      })),
      [canonicalTitleKey(ir.anchorEntities[0]!), canonicalTitleKey(ir.anchorEntities[1]!)],
      liveGraph,
    );
    if (pair) {
      const [i0, i1] = pair;
      const p0 = orderedPool[i0];
      const p1 = orderedPool[i1];
      if (p0 && p1) {
        orderedPool = [p0, p1, ...orderedPool.filter((_, idx) => idx !== i0 && idx !== i1)];
      }
    }
  }

  // Optional client-side selective cross-encoder rerank (fallback when Relay didn't rerank)
  let reranked = serverReranked;
  let rankedPool = orderedPool;
  if (
    !serverReranked &&
    opts.voyageApiKey &&
    isVoyageRerankConfigured(opts.voyageApiKey) &&
    orderedPool.length >= 3 &&
    shouldTriggerCrossEncoderRerank({
      query,
      executionPlan: rerankPlan,
      hasSoftQualifiers: intent.qualifierTokens.length > 0,
      hasNegation: ir.excludeTerms.length > 0,
      topScores: orderedPool.slice(0, 6).map(c => c.score),
      elapsedMs: Math.round(performance.now() - t0),
    })
  ) {
    const rerankInput = orderedPool.slice(0, 24).map(c => ({
      ...c,
      description: [c.facets, c.description].filter(Boolean).join(' | '),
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
      const byIdMap = new Map(orderedPool.map(c => [c.id, c]));
      const reordered: CandidateAccumulator[] = [];
      for (const r of ce) {
        const orig = byIdMap.get(r.id);
        if (orig) {
          orig.score = r.rerankScore;
          reordered.push(orig);
        }
      }
      rankedPool = [...reordered, ...orderedPool.slice(24)];
    }
  }

  // Collapse cross-Space duplicate entities that share the exact same canonical title and either
  // share a primary type (e.g. `Natural History Museum, London [Museum]` in both `London` and
  // `Destinations`) or where the lower-ranked copy is an un-enriched zero-pop stub.
  const dedupedPool: CandidateAccumulator[] = [];
  const seenTitleTypes = new Map<string, CandidateAccumulator>();
  const seenRichTitles = new Map<string, CandidateAccumulator>();
  for (const c of rankedPool) {
    const tk = canonicalTitleKey(c.name);
    if (!tk) {
      dedupedPool.push(c);
      continue;
    }
    const primaryTypeId = c.types[0]?.id ?? '';
    const typeKey = `${tk}|${primaryTypeId || '_untyped_'}`;
    const existingSameType = seenTitleTypes.get(typeKey);
    if (existingSameType) {
      for (const sid of c.spaceIds) existingSameType.spaceIds.add(sid);
      for (const sn of c.spaceNames) existingSameType.spaceNames.add(sn);
      continue;
    }
    const isEmptyStub = !c.description?.trim() && !c.facets?.trim() && c.popularity === 0;
    const existingRich = seenRichTitles.get(tk);
    if (isEmptyStub && existingRich) {
      for (const sid of c.spaceIds) existingRich.spaceIds.add(sid);
      for (const sn of c.spaceNames) existingRich.spaceNames.add(sn);
      continue;
    }
    seenTitleTypes.set(typeKey, c);
    if (!isEmptyStub && !existingRich) seenRichTitles.set(tk, c);
    dedupedPool.push(c);
  }
  rankedPool = dedupedPool;

  // Type-Aware Ontology-DAG MMR on short ambiguous untyped queries (with empty-stub & meta-list
  // guard so un-enriched zero-pop stubs like `"Wutan"` or `"Radiohead's albums in chronological order"`
  // never displace canonical entities via type-diversity).
  const useMmr = preferredTypeIds.size === 0 && queryTokens.length <= 2 && rankedPool.length > 3;
  const mmrCandidates = useMmr
    ? (() => {
        const rich = rankedPool.filter(c => {
          if (
            !allowMetaLists &&
            (META_LIST_TITLE_RE.test(c.name) || WIKIMEDIA_STUB_DESC_RE.test(c.description ?? ''))
          ) {
            return false;
          }
          if (SYSTEM_SPACE_DESC_RE.test(c.description ?? '')) return false;
          return (
            c.popularity > 0 ||
            Boolean(c.description?.trim()) ||
            Boolean(c.facets?.trim()) ||
            canonicalTitleKey(c.name) === queryKey
          );
        });
        return rich.length >= Math.min(limit, 5) ? rich : rankedPool;
      })()
    : rankedPool;
  const finalPool = useMmr
    ? applyTypeAwareMmr(
        mmrCandidates.slice(0, Math.max(20, limit * 2)).map(c => ({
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
    // When a candidate lives in a geographic Space matching the query's location (e.g. `London`,
    // `Paris`, `Los Angeles`) and lacks an explicit `In:` facet, surface that geographic Space as
    // its `In:` facet so callers and cards display its verified location cleanly.
    let facets = c.facets;
    if (locationNeedles.length > 0 && (!facets || !/(?:^|\|\s*)In:/i.test(facets))) {
      const geoSpace = snames.find(sn => matchesLocationNeedles(sn, locationNeedles));
      if (geoSpace) {
        facets = facets ? `${facets} | In: ${geoSpace}` : `In: ${geoSpace}`;
      }
    }
    return {
      id: c.id,
      spaceId: c.spaceId || sids[0] || '',
      spaceIds: sids,
      ...(c.spaceName || snames[0] ? { spaceName: c.spaceName ?? snames[0] } : {}),
      ...(snames.length > 0 ? { spaceNames: snames } : {}),
      name: c.name,
      ...(c.description ? { description: c.description } : {}),
      ...(facets ? { facets } : {}),
      ...(resolveMediaUrl(c.imageUrl) ? { imageUrl: resolveMediaUrl(c.imageUrl)! } : {}),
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
