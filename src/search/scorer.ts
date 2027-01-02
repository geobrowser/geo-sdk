/**
 * Principled Score Calibration, Multi-Modal Convex Fusion, Type-Aware MMR, and Plan 11 Filtering.
 *
 * Fixes the `matchedLegs` double-counting bug:
 *   When a Relay `hybrid` hit matched both lexical and vector legs (`matchedLegs === 3`) without
 *   per-leg `lexicalScore` / `vectorScore`, `splitHybridWaveContribution` partitions the fused
 *   DBSF energy cleanly across `(denseShare, lexicalShare)` and awards a bounded multi-modal
 *   agreement bonus (`+0.18 * waveContrib`) rather than adding `100%` of `waveContrib` into both
 *   channels.
 */

import { isValidHexId, normalizeHexId } from '../relay/identity.js';
import { compactAlphaNumKey, foldDiacritics, normalizePhrase, tokenize } from './lexicon.js';
import { isSubtypeOrSame, type LiveOntologyGraph } from './ontology.js';
import type { SearchExecutionPlan } from './plan-ir.js';

/** Root spaces whose entire subtrees carry `Should Index = false` (Datasets bulk dumps + Geo internal). */
export const DATASETS_ROOT_SPACE_ID = '35f4844f239341898c73a73037046c5d';
export const GEO_INTERNAL_ROOT_SPACE_ID = 'a19c345a0c30414393474a150e415e46';

/**
 * Plan 11 canonical `Should index = false` auxiliary/filing/recall/observation Types
 * plus Geo UI Block & media attachment primitives excluded from general search hits.
 */
export const EXCLUDED_INTERNAL_TYPE_IDS: ReadonlySet<string> = new Set([
  '9a202f0125b54498b97e9bc13bdd02ad', // BenchmarkResult
  'ee83f9310a094f4daf7c7444f7bda7b7', // Campground
  'f3a5da06eb8244378b968c957d674456', // CountryYear
  '9d282e0d2b7e4897b5b69464ba99c595', // DeviceRecall
  '17b467235f8449a6a3743b3f5ae9281d', // EducationRecord
  '5b922cac86964656acbc5c0af305332e', // Employment
  'add0a0831d4b4835853c73a16b5917db', // FederalAward
  'c424acff660b47e7924e52ce845fb099', // FinancialFiling
  '84a9bba17eee496e9b658fc5c4f63d03', // GeneticVariant
  'ff0e6d6745494fcdb5d9d66048a46559', // HousingMarketIndex
  'a14e9a1a618a4be9af093f28b6ab1eb5', // InstitutionalHolding
  'ccb15c1f393e49ca88c7363f9f79379b', // JudicialDisclosure
  'ee3236cf62c84944b727ae3d8507f352', // LobbyingReport
  '21e583d0841b4fd8aa1ff253f0201c73', // Navaid
  'e4bfaacfaa0c42d6b8588e740fbe2555', // Observation
  '0814b98eec2f4056810b2963092e608f', // OralArgument
  'b6aaf05186ff4703ae8ef7a0a5508cca', // PlaceYear
  'cae484c51ac84800b096063509612c5a', // PowerliftingMeet
  '64a9cf8050cd4f6c9a908ac26d5763a8', // PrivateOffering
  '8f84d19e534b404c8c2ef9efe97708b0', // RollCallVote
  '7f03a304fc3241509d9eef786fdc1943', // Runway
  '3532daed56f2431e954e9995562a9b00', // SecurityAdvisory
  '0a4af4d491184aa8b90218d270318e38', // StateBill
  '66b1dec179f4047538c38fe939d3d69d71', // VehicleRecall
  '78e4d615e5aa4c0fa02b960e92462be5', // WorkTask
  '9e98a29249b744f39533357990b82703', // Dataset
  '517a30502f8b415ba77e3d4c49661b70', // BuildingPermitMetric
  'de41545d12a64e2e9a45f97e8c92b07d', // FashionLabel (deprecated)
  '85c04dff3f7349468949fb85e7f76733', // GardenPlant (deprecated)
  '2357b017609e4d1da056c2a034572110', // TherapeuticModality (deprecated)
  'ad2dd9790a25408da2c6e1805c5c750b', // SportLeague (deprecated)
  '9fabb3f9d60f44d0aa6a7d39b785f336', // EmbeddingSpace
  'e9d7f90ae08543d096c1f1085e733b0a', // EmbeddingRecipe
  'ba4e41460010499da0a3caaa7f579d0e', // Image
  'd7a4817c9795405b93e212df759c43f8', // Video
  'b80d8ed434b540eb984a0fe5960fdc4b', // Audio
  '6d7f45238d3942fb8da834e1a8384fbd', // File
  '76474f2f00894e77a0410b39fb17d0bf', // TextBlock
  '76474d615c0949c1a158c3b8e8583847', // TextBlock (legacy)
  '9cf7ed054cb34a55aefbf41d6aab3bf5', // DocumentBlock
  'bb3ffbbfb537401da5e5463879872ec1', // ColumnsBlock
  'ce7dda11971e4f12b57ef08dcb510094', // EntityEmbedBlock
  'ae685f247b0740a8b5ddafec4f1f6143', // BookmarkBlock
  '44baaa507d95455b89d35ffd6f547d5d', // BlockRef
  '306a88ec196043288cdb77c23de2785a', // Tab
  '480e3fc267f3499385fbacdf4ddeaa6b', // Page
  '813ca865db9b486490dec6764febaab3', // Selector
  'b8803a8665de412bbb357e0c84adf473', // Data block
  'e822a2a8f6f24903a45b25b5169d4a65', // DataBlock (legacy)
  'd6f9e3a87f24485c9f15a9573893b89a', // ImageBlock
  'e7d737c536764c609fa16aa64a8c90ad', // Type
  '808a04ceb21c4d888ad12e240613e5ca', // Property
]);

export const EXCLUDED_INTERNAL_TYPE_NAMES: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'file',
  'textblock',
  'datablock',
  'data block',
  'imageblock',
  'documentblock',
  'columnsblock',
  'entityembedblock',
  'bookmarkblock',
  'blockref',
  'block',
  'contribution',
  'bounty',
  'bounty submission',
  'claim relation',
  'data source',
  'embedding recipe',
  'embedding space',
  'task',
  'space',
  'tab',
  'page',
  'observation',
  'countryyear',
  'placeyear',
  'financialfiling',
  'lobbyingreport',
  'rollcallvote',
  'type',
  'property',
  'dataset',
  'embedding space',
  'embedding recipe',
]);

/** Explicit score orientation & scale tag preventing cross-channel DBSF pooling (`geo-db#28`). */
export type ScoreKind = 'hybrid_dbsf' | 'bm25_raw' | 'vector_cosine' | 'vector_distance' | 'typeahead' | 'exact';

/** Converts a raw channel score to higher-is-better orientation before normalization (`geo-db#28`). */
export function orientChannelScore(raw: number, kind: ScoreKind): number {
  if (!Number.isFinite(raw)) return 0;
  if (kind === 'vector_distance') {
    // Cosine distance `d = 1 - cos` is lower-is-better; invert to similarity `1 - d` in `[-1, 1]`.
    return Math.max(0, Math.min(1, 1 - raw));
  }
  return raw;
}

export interface HomogeneousChannelHit {
  readonly id: string;
  readonly scoreKind: ScoreKind;
  readonly rawScore: number;
  /** True when the server already returned calibrated `[0, 1]` DBSF scores (`Mode.dbsf`). */
  readonly serverCalibrated?: boolean;
}

/**
 * Normalizes heterogeneous search hits strictly per homogeneous `scoreKind` channel (`geo-db#28`),
 * converting `vector_distance` to similarity before DBSF and preserving server-calibrated DBSF scores
 * directly without re-pooling incompatible score scales (`0.03` hybrid vs `25.0` BM25).
 */
export function normalizeHomogeneousChannels(hits: readonly HomogeneousChannelHit[]): Map<string, number> {
  const buckets = new Map<ScoreKind, HomogeneousChannelHit[]>();
  for (const h of hits) {
    if (!h.id) continue;
    const list = buckets.get(h.scoreKind);
    if (list) list.push(h);
    else buckets.set(h.scoreKind, [h]);
  }
  const bestById = new Map<string, number>();
  for (const [kind, items] of buckets) {
    const oriented = items.map(h => orientChannelScore(h.rawScore, kind));
    const allCalibrated = kind === 'hybrid_dbsf' && items.every(h => h.serverCalibrated === true);
    const normalized = allCalibrated
      ? oriented.map(s => Math.max(0, Math.min(1, s)))
      : computeDbsfNormalizedScores(oriented);
    for (let i = 0; i < items.length; i++) {
      const id = items[i]!.id;
      const s = normalized[i] ?? 0;
      if (s > (bestById.get(id) ?? -1)) bestById.set(id, s);
    }
  }
  return bestById;
}

/** Minimum cross-encoder `rerankScore` that places a hit into Tier 1 ahead of unreranked tail hits. */
export const RERANK_TIER_FLOOR = 0.35;

/**
 * Two-tier final ranking comparator preserving server cross-encoder `rerankScore` monotonicity
 * (`geo-db#28`): Tier-1 reranked hits (`rerankScore >= 0.35`) stay strictly above unreranked tail
 * hits and sort by `0.85 * rerankScore + 0.15 * fallbackScore`, never inverted by client priors.
 */
export function compareTwoTierRank(
  a: { readonly rerankScore?: number; readonly fallbackScore: number },
  b: { readonly rerankScore?: number; readonly fallbackScore: number },
): number {
  const ra = typeof a.rerankScore === 'number' && Number.isFinite(a.rerankScore) ? a.rerankScore : undefined;
  const rb = typeof b.rerankScore === 'number' && Number.isFinite(b.rerankScore) ? b.rerankScore : undefined;
  const aTier1 = ra !== undefined && ra >= RERANK_TIER_FLOOR;
  const bTier1 = rb !== undefined && rb >= RERANK_TIER_FLOOR;
  if (aTier1 !== bTier1) return aTier1 ? -1 : 1;
  if (aTier1 && bTier1) {
    const ka = 0.85 * ra! + 0.15 * Math.max(0, Math.min(1, a.fallbackScore));
    const kb = 0.85 * rb! + 0.15 * Math.max(0, Math.min(1, b.fallbackScore));
    if (kb !== ka) return kb - ka;
  }
  return b.fallbackScore - a.fallbackScore;
}

/**
 * Distribution-Based Score Fusion (DBSF) normalization: maps raw retrieval scores into `[0, 1]`
 * using `mean +/- 3 * stddev`, preserving true confidence gaps while falling back smoothly to
 * rank decay (`12 / (12 + rank)`) on degenerate `< 2`-score waves.
 */
export function computeDbsfNormalizedScores(rawScores: readonly number[]): number[] {
  const n = rawScores.length;
  if (n === 0) return [];
  const valid: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = rawScores[i];
    if (typeof s === 'number' && Number.isFinite(s) && s > 0) valid.push(s);
  }
  if (valid.length < 2) {
    return rawScores.map((_, rank) => 12 / (12 + rank));
  }
  let sum = 0;
  for (const v of valid) sum += v;
  const mean = sum / valid.length;
  let sqDiff = 0;
  for (const v of valid) {
    const d = v - mean;
    sqDiff += d * d;
  }
  const std = Math.sqrt(sqDiff / valid.length);
  if (std <= 1e-6) {
    return rawScores.map((_, rank) => 12 / (12 + rank));
  }
  const lo = mean - 3 * std;
  const span = 6 * std;
  return rawScores.map((s, rank) => {
    if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0) {
      return 0.5 * (12 / (12 + rank));
    }
    return Math.max(0, Math.min(1, (s - lo) / span));
  });
}

/**
 * Intent-adaptive convex combination weights across Graph, Dense Vector, and Lexical BM25 channels.
 */
export function getFusionWeightsForPlan(
  plan: SearchExecutionPlan,
  hasSpecificQualifier = false,
): { readonly graph: number; readonly dense: number; readonly lexical: number } {
  if (plan === 'exact_lookup') {
    return { graph: 0.95, dense: 0.65, lexical: 1.35 };
  }
  if (plan === 'structured_graph') {
    return hasSpecificQualifier ? { graph: 1.4, dense: 1.3, lexical: 0.95 } : { graph: 1.5, dense: 1.1, lexical: 0.95 };
  }
  return { graph: 1.15, dense: 1.45, lexical: 0.9 };
}

/**
 * Partitions a single Relay search wave's normalized DBSF contribution across `(denseDelta, lexicalDelta)`
 * without double-counting when `mode === 'hybrid'` and `matchedLegs === 3`.
 */
export function splitHybridWaveContribution(opts: {
  readonly waveContrib: number;
  readonly mode: 'vector' | 'hybrid' | 'bm25' | 'typeahead' | 'exact';
  readonly matchedLegs?: number;
  readonly hasLexicalScore?: boolean;
  readonly hasVectorScore?: boolean;
  readonly weights: { readonly dense: number; readonly lexical: number };
}): {
  readonly denseDelta: number;
  readonly lexicalDelta: number;
  readonly matchedDense: boolean;
  readonly matchedLexical: boolean;
} {
  const { waveContrib, mode, matchedLegs, hasLexicalScore, hasVectorScore, weights } = opts;
  if (mode === 'vector') {
    return { denseDelta: waveContrib, lexicalDelta: 0, matchedDense: true, matchedLexical: false };
  }
  if (mode === 'bm25' || mode === 'typeahead' || mode === 'exact') {
    return { denseDelta: 0, lexicalDelta: waveContrib, matchedDense: false, matchedLexical: true };
  }

  const legs = matchedLegs === 1 || matchedLegs === 2 || matchedLegs === 3 ? matchedLegs : undefined;
  const hitLex = Boolean(hasLexicalScore || (legs !== undefined && (legs & 1) !== 0));
  const hitVec = Boolean(hasVectorScore || legs === undefined || (legs & 2) !== 0);

  if (hitLex && hitVec) {
    const denom = Math.max(1e-6, weights.dense + weights.lexical);
    // Partition energy cleanly across channels + bounded 18% multi-modal agreement lift (never 200%!).
    const totalWithAgreement = waveContrib * 1.18;
    return {
      denseDelta: totalWithAgreement * (weights.dense / denom),
      lexicalDelta: totalWithAgreement * (weights.lexical / denom),
      matchedDense: true,
      matchedLexical: true,
    };
  }
  if (hitLex && !hitVec) {
    return { denseDelta: 0, lexicalDelta: waveContrib, matchedDense: false, matchedLexical: true };
  }
  return { denseDelta: waveContrib, lexicalDelta: 0, matchedDense: true, matchedLexical: false };
}

const ABSTRACT_ROOT_TYPES = new Set([
  'entity',
  'thing',
  'item',
  'topic',
  'record',
  'entry',
  'object',
  'abstract',
  'concept',
  'resource',
]);

function inferRigidSortalRootFallback(rawType: string): string {
  const t = rawType.trim().toLowerCase();
  if (!t) return '';
  if (
    /\b(?:person|people|human|musician|actor|author|director|artist|athlete|politician|scientist|founder)\b/.test(t)
  ) {
    return 'person';
  }
  if (
    /\b(?:country|city|place|region|continent|state|neighborhood|landmark|restaurant|hotel|bar|cafe|museum|park|building|venue)\b/.test(
      t,
    )
  ) {
    return 'place';
  }
  if (
    /\b(?:company|organization|band|musical\s*group|musicalgroup|team|sportsteam|university|school|agency|firm|brand|studio)\b/.test(
      t,
    )
  ) {
    return 'organization';
  }
  if (
    /\b(?:film|movie|book|album|song|artwork|painting|game|videogame|boardgame|software|language|work|series)\b/.test(t)
  ) {
    return 'work';
  }
  if (
    /\b(?:ingredient|recipe|food|dish|cuisine|beverage|drink|fruit|vegetable|dessert|pastry|meal|cooking)\b/.test(t)
  ) {
    return 'food';
  }
  return t;
}

/**
 * Resolves the OntoClean rigid sortal root of a candidate's primary Type by walking
 * `LiveOntologyGraph.supertypeClosureById` upward to the highest non-abstract ancestor
 * (zero hardcoded type lists for all 534+ live Ontology types), falling back to lexical
 * heuristics only when no `LiveOntologyGraph` is loaded.
 */
export function resolveOntologySortalRoot(
  primaryTypeId: string | undefined,
  rawType: string,
  liveGraph?: LiveOntologyGraph | null,
): string {
  if (liveGraph) {
    const cleanId = primaryTypeId?.trim().toLowerCase().replace(/-/g, '') ?? '';
    const normLabel = normalizePhrase(rawType);
    const tid =
      (cleanId && liveGraph.supertypeClosureById.has(cleanId) ? cleanId : undefined) ??
      (normLabel ? liveGraph.typeIdsByPhrase.get(normLabel)?.[0] : undefined);
    if (tid) {
      const closure = liveGraph.supertypeClosureById.get(tid);
      if (closure && closure.length > 0) {
        for (let i = closure.length - 1; i >= 0; i--) {
          const ancId = closure[i]!;
          const ancName = (liveGraph.typeNameById.get(ancId) ?? '').trim().toLowerCase();
          if (ancName && !ABSTRACT_ROOT_TYPES.has(ancName)) {
            return ancId;
          }
        }
        return tid;
      }
    }
  }
  return inferRigidSortalRootFallback(rawType);
}

/**
 * OntoClean rigid-sortal Type-Aware Maximal Marginal Relevance (MMR) diversifier (`<0.2ms` CPU)
 * for short, ambiguous untyped lookups (`Apple`, `Chicago`, `Paris`, `Mercury`, `Jordan`, `The Smiths`).
 * Preserves `#1` top match and surfaces distinct rigid sortals across the top slots (`DR-214` §3.3),
 * walking `LiveOntologyGraph` supertype ancestry when provided.
 */
export function applyTypeAwareMmr<
  T extends {
    readonly score: number;
    readonly primaryType: string;
    readonly primaryTypeId?: string;
    readonly title: string;
  },
>(items: readonly T[], limit: number, lambda = 0.68, liveGraph?: LiveOntologyGraph | null): T[] {
  if (items.length <= 2) return items.slice(0, limit);
  const pool = items.slice(0, Math.min(items.length, Math.max(limit * 3, 24)));
  const maxS = Math.max(...pool.map(x => x.score));
  const minS = Math.min(...pool.map(x => x.score));
  const span = Math.max(1e-6, maxS - minS);
  const normScore = (s: number) => (maxS > 0 ? Math.max(0, s) / maxS : (s - minS) / span);
  const tokCache = pool.map(x => new Set(tokenize(x.title)));
  const rootCache = pool.map(x => resolveOntologySortalRoot(x.primaryTypeId, x.primaryType, liveGraph));

  const selectedIdx: number[] = [0];
  const remaining = new Set<number>();
  for (let i = 1; i < pool.length; i++) remaining.add(i);

  while (selectedIdx.length < Math.min(limit, pool.length) && remaining.size > 0) {
    let bestIdx = -1;
    let bestMmr = -Infinity;
    for (const idx of remaining) {
      const cand = pool[idx]!;
      const candRoot = rootCache[idx]!;
      const rel = normScore(cand.score);
      let maxSim = 0;
      for (const sIdx of selectedIdx) {
        const chosen = pool[sIdx]!;
        const chosenRoot = rootCache[sIdx]!;
        const sameExact = cand.primaryType && chosen.primaryType && cand.primaryType === chosen.primaryType ? 0.65 : 0;
        const sameRoot = candRoot && chosenRoot && candRoot === chosenRoot ? 0.58 : 0;
        const typeSim = Math.max(sameExact, sameRoot);
        const a = tokCache[idx]!;
        const b = tokCache[sIdx]!;
        let inter = 0;
        for (const t of a) if (b.has(t)) inter++;
        const union = a.size + b.size - inter;
        const jaccard = union > 0 ? inter / union : 0;
        const sim = Math.min(1, typeSim + 0.42 * jaccard);
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = lambda * rel - (1 - lambda) * maxSim;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = idx;
      }
    }
    if (bestIdx < 0) break;
    selectedIdx.push(bestIdx);
    remaining.delete(bestIdx);
  }
  return selectedIdx.map(i => pool[i]!);
}

export function canonicalTitleKey(raw: string): string {
  return foldDiacritics(raw)
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function extractParentheticalAliasKey(raw: string): string | null {
  const m = /\(([^)]{3,60})\)\s*$/.exec(raw.trim());
  if (!m?.[1]) return null;
  const inner = m[1].trim();
  if (/^(?:film|movie|book|novel|band|song|album|city|restaurant|company|tv series|\d{4})$/i.test(inner)) {
    return null;
  }
  const key = canonicalTitleKey(inner);
  return key.length >= 3 ? key : null;
}

/**
 * Returns true when any Space holding/touching `hit` (`spaceIds`, `space`, or `spaceId`)
 * is in `targetSpaces`. Works cleanly with `chi` multi-space hits where `spaceIds` are
 * sorted by raw UUID rather than domain relevance.
 */
export function matchesAnySpace(
  hit: {
    readonly space?: string;
    readonly spaceId?: string | null;
    readonly spaceIds?: readonly string[];
  },
  targetSpaces: ReadonlySet<string>,
): boolean {
  if (targetSpaces.size === 0) return false;
  if (hit.spaceIds && hit.spaceIds.length > 0) {
    for (const sid of hit.spaceIds) {
      if (targetSpaces.has(sid)) return true;
    }
  }
  if (hit.space && targetSpaces.has(hit.space)) return true;
  if (hit.spaceId && targetSpaces.has(hit.spaceId)) return true;
  return false;
}

export function computeCalibratedStaticPrior(opts: {
  readonly authorityViews: number;
  /** Optional universal normalized `score` (0–100) from canonical property `92a61116…`. */
  readonly normalizedScore?: number;
  /** Number of curated Spaces that hold/touch this entity (cross-graph reach signal). */
  readonly spaceCount?: number;
  readonly description?: string;
  readonly imageUrl?: string;
  readonly types?: ReadonlyArray<{ readonly id?: string; readonly name?: string }>;
  readonly isCurated?: boolean;
  readonly matchedGraphEdge?: boolean;
  readonly isThinImportStub?: boolean;
}): {
  readonly staticPrior: number;
  readonly completeness: number;
  readonly authorityDampFactor: number;
} {
  const descLen = (opts.description ?? '').trim().length;
  const hasRichDesc = descLen >= 24;
  const hasAnyDesc = descLen > 0;
  const hasImage = Boolean((opts.imageUrl ?? '').trim());
  const hasTypes = (opts.types?.length ?? 0) > 0;
  const spaceCount =
    typeof opts.spaceCount === 'number' && Number.isFinite(opts.spaceCount) && opts.spaceCount > 0
      ? Math.trunc(opts.spaceCount)
      : 0;
  // Universal domain-agnostic cross-space reach: 1 space -> 0, 2 -> 0.20, 5 -> 0.47, 10 -> 0.67, 32+ -> 1.0.
  const spaceReach = spaceCount > 1 ? Math.min(1, Math.log10(spaceCount) / 1.5) : 0;

  let completeness = 0;
  if (hasRichDesc) completeness += 0.35;
  else if (hasAnyDesc) completeness += 0.15;
  if (hasImage) completeness += 0.25;
  if (hasTypes) completeness += 0.2;
  if (opts.isCurated || opts.matchedGraphEdge) completeness += 0.2;
  completeness = Math.min(1, completeness);

  let authorityDampFactor = 1.0;
  if (opts.isThinImportStub) authorityDampFactor = 0.3;
  else if (!hasAnyDesc && !hasImage) authorityDampFactor = 0.38;
  else if (!hasRichDesc && !hasImage) authorityDampFactor = 0.64;
  else if (!hasRichDesc) authorityDampFactor = 0.9;

  const views = Number.isFinite(opts.authorityViews) && opts.authorityViews > 0 ? opts.authorityViews : 0;
  const logSat = Math.min(1, Math.log10(views + 1) / 8.0);
  const normScore =
    typeof opts.normalizedScore === 'number' && Number.isFinite(opts.normalizedScore) && opts.normalizedScore > 0
      ? Math.min(1, opts.normalizedScore / 100)
      : 0;
  const calibratedViews = authorityDampFactor * Math.max(logSat, normScore);
  const baseAuthority = spaceReach > 0 ? Math.max(calibratedViews, 0.72 * spaceReach) : calibratedViews;
  const combinedAuthority =
    spaceReach > 0 ? Math.min(1, baseAuthority + 0.16 * spaceReach * (1 - baseAuthority)) : calibratedViews;
  const staticPrior = Math.max(0, Math.min(1, 0.8 * combinedAuthority + 0.2 * completeness));
  return { staticPrior, completeness, authorityDampFactor };
}

const HEADLINE_TYPE_RE = /^(?:claim|news|news\s*article|news\s*story|article|blog\s*post|post|tweet)$/i;
const CLAIM_TYPE_ID = 'd6f0506def324d8e9de4976b986e78ec';
const BREAKING_OR_PROMO_RE = /^(?:breaking\b|just\s+in\b|update\s*:|watch\s*:|try\s+.+\s+on\s+)/i;
const SOCIAL_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const TITLE_MINOR_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'nor',
  'for',
  'of',
  'in',
  'on',
  'at',
  'to',
  'by',
  'as',
  'vs',
  'via',
  'per',
  'with',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'near',
  'del',
  'de',
  'la',
  'le',
  'du',
  'et',
  'von',
  'van',
  'der',
]);

const HEADLINE_FINITE_VERB_RE =
  /^(?:is|are|was|were|has|have|had|will|would|can|could|should|may|might|becomes?|became|announces?|announced|launches?|launched|releases?|released|introduces?|introduced|reports?|reported|reveals?|revealed|demands?|demanded|plans?|planned|wins?|won|faces?|faced|says?|said|claims?|claimed|shows?|showed|approves?|approved|rejects?|rejected|blocks?|blocked|signs?|signed|warns?|warned|seeks?|sought|eyes?|raises?|raised|cuts?|drops?|hits?|reaches?|reached)$/;

/**
 * General structural detector for sentence-case news headlines & Claim entities
 * (e.g. `"Chicago mayor demands data center moratorium after community backlash"`,
 * `"OpenAI's GPT-5.5 is available through the API"`) that otherwise hijack exact/prefix entity
 * lookups. Title-Case proper nouns (films, books, universities) have minor stopwords lowercase
 * rather than lowercase declarative verb clauses or `>= 4` lowercase content words.
 */
export function isSentenceLikeHeadline(
  name: string,
  types?: ReadonlyArray<{ readonly id?: string; readonly name?: string }>,
): boolean {
  if (
    types?.some(
      t =>
        HEADLINE_TYPE_RE.test((t.name ?? '').trim()) ||
        (t.id !== undefined && isValidHexId(t.id) && normalizeHexId(t.id) === CLAIM_TYPE_ID),
    )
  ) {
    return true;
  }
  const trimmed = name.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 4 && (BREAKING_OR_PROMO_RE.test(trimmed) || SOCIAL_EMOJI_RE.test(trimmed))) {
    return true;
  }
  if (words.length >= 5 && /!/.test(trimmed)) return true;
  if (words.length < 6) return false;
  let lowercaseContentWords = 0;
  let hasLowercaseFiniteVerb = false;
  for (let i = 1; i < words.length; i++) {
    const clean = words[i]!.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (!clean) continue;
    if (/^[a-z]/.test(clean)) {
      if (HEADLINE_FINITE_VERB_RE.test(clean)) {
        hasLowercaseFiniteVerb = true;
      }
      if (clean.length >= 4 && !TITLE_MINOR_WORDS.has(clean)) {
        lowercaseContentWords++;
      }
    }
  }
  if (words.length >= 7 && lowercaseContentWords >= 4) return true;
  if (hasLowercaseFiniteVerb && lowercaseContentWords >= 2) return true;
  return false;
}

/**
 * Selects a co-type-coherent pair of compare anchors (`"Inception vs Interstellar"`) so two entities
 * sharing a Type or `Subtype of` lineage (`Film + Film`) beat accidental homonyms (`Company + Film`).
 */
const COMPARE_STUB_TYPE_RE = /^(?:project|skill|topic|tag|license|claim|bounty|template)$/i;

export function selectCoherentComparePair<
  T extends {
    readonly name: string;
    readonly score: number;
    readonly typeIds: readonly string[];
    readonly typeNames?: readonly string[];
    readonly hasDescription?: boolean;
    readonly popularity?: number;
  },
>(
  items: readonly T[],
  anchorNorms: readonly [string, string],
  liveGraph: LiveOntologyGraph | null = null,
): [number, number] | null {
  if (items.length < 2) return null;
  const [a0, a1] = anchorNorms;
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matchAnchor = (name: string, a: string) => {
    const n = normalizePhrase(name);
    return n === a || n.startsWith(`${a} `) || new RegExp(`\\b${escapeRe(a)}\\b`, 'i').test(n);
  };
  const richnessScore = (e: T): number => {
    const descBonus = e.hasDescription ? 150 : 0;
    const pop = e.popularity ?? 0;
    const popBonus = pop > 0 ? Math.min(140, Math.log10(pop + 1) * 22) : 0;
    const names = e.typeNames ?? [];
    const isStubOnly = names.length > 0 && names.every(tn => COMPARE_STUB_TYPE_RE.test(tn.trim()));
    const stubPenalty = isStubOnly ? -180 : 0;
    return descBonus + popBonus + stubPenalty;
  };
  const cands0 = items
    .map((e, i) => ({ e, i, r: richnessScore(e) }))
    .filter(({ e }) => matchAnchor(e.name, a0))
    .sort((x, y) => y.e.score + y.r - (x.e.score + x.r));
  const cands1 = items
    .map((e, i) => ({ e, i, r: richnessScore(e) }))
    .filter(({ e }) => matchAnchor(e.name, a1))
    .sort((x, y) => y.e.score + y.r - (x.e.score + x.r));
  if (cands0.length === 0 || cands1.length === 0) return null;

  let bestPair: [number, number] | null = null;
  let bestPairScore = -Infinity;
  for (const p0 of cands0.slice(0, 8)) {
    for (const p1 of cands1.slice(0, 8)) {
      if (p0.i === p1.i) continue;
      const t0 = p0.e.typeIds.filter(isValidHexId).map(id => normalizeHexId(id));
      const t1 = p1.e.typeIds.filter(isValidHexId).map(id => normalizeHexId(id));
      const sharesType =
        t0.length > 0 &&
        t1.length > 0 &&
        t0.some(x => t1.some(y => x === y || isSubtypeOrSame(liveGraph, x, y) || isSubtypeOrSame(liveGraph, y, x)));
      const bothStub =
        (p0.e.typeNames ?? []).length > 0 &&
        (p0.e.typeNames ?? []).every(tn => COMPARE_STUB_TYPE_RE.test(tn.trim())) &&
        (p1.e.typeNames ?? []).length > 0 &&
        (p1.e.typeNames ?? []).every(tn => COMPARE_STUB_TYPE_RE.test(tn.trim()));
      const exact0 = normalizePhrase(p0.e.name) === a0 ? 280 : 0;
      const exact1 = normalizePhrase(p1.e.name) === a1 ? 280 : 0;
      const pairScore =
        p0.e.score + p1.e.score + p0.r + p1.r + exact0 + exact1 + (sharesType ? (bothStub ? 30 : 210) : 0);
      if (pairScore > bestPairScore) {
        bestPairScore = pairScore;
        bestPair = [p0.i, p1.i];
      }
    }
  }
  return bestPair;
}

const CORPORATE_LEGAL_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'co',
  'company',
  'ltd',
  'limited',
  'llc',
  'llp',
  'lp',
  'plc',
  'ag',
  'sa',
  'nv',
  'se',
  'gmbh',
  'group',
  'holdings',
  'holding',
]);

const LEADING_SYMBOL_RE = /^[$#@+]+/;

export interface EntityTitleMatch {
  /** Generalized lexical specificity score in `[0, 1]`, symmetric across leading/trailing tokens. */
  readonly score: number;
  /** True only for strict verbatim exact title equality (no stripped leading `$`/`#`/`@` symbol). */
  readonly isStrictExact: boolean;
  /** True for canonical concise entity matches (exact, legal-suffix exact, compound, or +1-word whole-token match). */
  readonly isCanonicalConcise: boolean;
  /** True when a single-token partial-word query (`>= 3` chars, e.g. `"trum"`) prefixes a core word of a concise 1–2 word title. */
  readonly isConciseWordPrefix: boolean;
  /** True when every query token appears as a complete whole word in the candidate title. */
  readonly isWholeWordMatch: boolean;
  /** Substantive extra words in the core title beyond the query tokens. */
  readonly extraCoreWords: number;
}

/**
 * Generalized, domain-agnostic entity title matcher for people, companies, places, works, and orgs:
 *   - Strict verbatim exact (`"Paris"`, `"Bitcoin"`, `"NVIDIA"`): `1.0`
 *   - Core-canonical exact after stripping leading `"the"` / corporate legal suffixes (`"Nvidia Corp"`,
 *     `"The Boeing Company"`, `"The Beatles"`) or exact compound (`"jpmorgan"` -> `"J.P. Morgan"`): `0.95`
 *   - Word-boundary compound prefix (`"wutang"` -> `"Wu-Tang Clan"`): `0.88`
 *   - Symbol-prefixed exact (`"$Trump"` for `"trump"`) or concise `+1`-word whole-token core match
 *     whether leading (`"Goldman Sachs"`, `"Berkshire Hathaway"`) or trailing (`"Donald Trump"`,
 *     `"Barack Obama"`, `"Albert Einstein"`, `"Elon Musk"`, `"Jeff Bezos"`): `0.78`
 *   - 3-word (`+2`) whole-token match (`"Trump Gold Card"`, `"Trump World Tower"`): `0.54` / `0.46`
 *   - Longer whole-word phrase (`>= +3` words): `0.32` / `0.22`
 *   - Non-word-boundary prefix (`"trump"` -> `"Trumpf"`): `0.18` (never beats a whole-word match)
 */
export function scoreEntityTitleMatch(query: string, candidateName: string): EntityTitleMatch {
  const queryKey = canonicalTitleKey(query);
  const titleKey = canonicalTitleKey(candidateName);
  if (!queryKey || !titleKey) {
    return {
      score: 0,
      isStrictExact: false,
      isCanonicalConcise: false,
      isConciseWordPrefix: false,
      isWholeWordMatch: false,
      extraCoreWords: 99,
    };
  }
  const queryTokens = queryKey.split(' ').filter(Boolean);
  const titleTokens = titleKey.split(' ').filter(Boolean);
  const queryTokenSet = new Set(queryTokens);

  const rawQ = foldDiacritics(query).trim().toLowerCase();
  const rawC = foldDiacritics(candidateName).trim().toLowerCase();
  const leadingSymbolMismatch = LEADING_SYMBOL_RE.test(rawC) && !LEADING_SYMBOL_RE.test(rawQ);

  // Build core title tokens by stripping optional leading "the" and trailing corporate designators
  // only when the query itself does not ask for them and at least one core token remains.
  let start = 0;
  let end = titleTokens.length;
  if (end - start > 1 && titleTokens[start] === 'the' && !queryTokenSet.has('the')) {
    start++;
  }
  while (end - start > 1) {
    const tail = titleTokens[end - 1]!;
    if (CORPORATE_LEGAL_SUFFIXES.has(tail) && !queryTokenSet.has(tail)) {
      end--;
    } else {
      break;
    }
  }
  const coreTokens = titleTokens.slice(start, end);
  const coreKey = coreTokens.join(' ');

  if (titleKey === queryKey) {
    if (!leadingSymbolMismatch) {
      return {
        score: 1.0,
        isStrictExact: true,
        isCanonicalConcise: true,
        isConciseWordPrefix: false,
        isWholeWordMatch: true,
        extraCoreWords: 0,
      };
    }
    return {
      score: 0.78,
      isStrictExact: false,
      isCanonicalConcise: true,
      isConciseWordPrefix: false,
      isWholeWordMatch: true,
      extraCoreWords: 0,
    };
  }

  const queryCompact = compactAlphaNumKey(query);
  const candCompact = compactAlphaNumKey(candidateName);
  const coreCompact = coreTokens.join('');

  if (coreKey === queryKey || (queryCompact.length >= 4 && (candCompact === queryCompact || coreCompact === queryCompact))) {
    return {
      score: 0.95,
      isStrictExact: false,
      isCanonicalConcise: true,
      isConciseWordPrefix: false,
      isWholeWordMatch: true,
      extraCoreWords: 0,
    };
  }

  // Word-boundary compound prefix (`"wutang"` == `"wu" + "tang"` in `"Wu-Tang Clan"`),
  // explicitly NOT non-word-boundary prefixes like `"trump"` inside `"Trumpf"`.
  if (queryCompact.length >= 4 && queryTokens.length === 1 && titleTokens.length >= 2) {
    let acc = titleTokens[0]!;
    for (let i = 1; i < titleTokens.length; i++) {
      acc += titleTokens[i]!;
      if (acc === queryCompact) {
        const remaining = titleTokens.length - (i + 1);
        return {
          score: remaining <= 2 ? 0.88 : 0.72,
          isStrictExact: false,
          isCanonicalConcise: remaining <= 2,
          isConciseWordPrefix: false,
          isWholeWordMatch: true,
          extraCoreWords: remaining,
        };
      }
      if (acc.length >= queryCompact.length) break;
    }
  }

  // Check whole-word contiguous span in coreTokens (symmetric for leading AND trailing tokens:
  // `"Goldman Sachs"`, `"Berkshire Hathaway"`, `"Donald Trump"`, `"Barack Obama"`, `"Albert Einstein"`).
  const qLen = queryTokens.length;
  let spanIdx = -1;
  if (qLen <= coreTokens.length) {
    for (let i = 0; i <= coreTokens.length - qLen; i++) {
      let ok = true;
      for (let j = 0; j < qLen; j++) {
        if (coreTokens[i + j] !== queryTokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        spanIdx = i;
        break;
      }
    }
  }

  if (spanIdx >= 0) {
    // Count substantive extra words (ignore single-letter middle initials like "J" in "Donald J. Trump").
    let extraCore = 0;
    for (let i = 0; i < coreTokens.length; i++) {
      if (i >= spanIdx && i < spanIdx + qLen) continue;
      if (coreTokens[i]!.length >= 2) extraCore++;
    }
    const atEdge = spanIdx === 0 || spanIdx + qLen === coreTokens.length;
    if (extraCore === 0) {
      return {
        score: 0.92,
        isStrictExact: false,
        isCanonicalConcise: true,
        isConciseWordPrefix: false,
        isWholeWordMatch: true,
        extraCoreWords: 0,
      };
    }
    if (extraCore === 1) {
      return {
        score: atEdge ? 0.86 : 0.74,
        isStrictExact: false,
        isCanonicalConcise: atEdge,
        isConciseWordPrefix: false,
        isWholeWordMatch: true,
        extraCoreWords: 1,
      };
    }
    if (extraCore === 2) {
      return {
        score: atEdge ? 0.54 : 0.46,
        isStrictExact: false,
        isCanonicalConcise: false,
        isConciseWordPrefix: false,
        isWholeWordMatch: true,
        extraCoreWords: 2,
      };
    }
    return {
      score: spanIdx === 0 ? 0.32 : 0.22,
      isStrictExact: false,
      isCanonicalConcise: false,
      isConciseWordPrefix: false,
      isWholeWordMatch: true,
      extraCoreWords: extraCore,
    };
  }

  // All query tokens present as whole words in any order (e.g. "Trump, Donald").
  const coreSet = new Set(coreTokens);
  if (queryTokens.every(t => coreSet.has(t))) {
    const extraCore = Math.max(0, coreTokens.length - qLen);
    return {
      score: extraCore <= 1 ? 0.74 : extraCore === 2 ? 0.48 : 0.24,
      isStrictExact: false,
      isCanonicalConcise: extraCore <= 1,
      isConciseWordPrefix: false,
      isWholeWordMatch: true,
      extraCoreWords: extraCore,
    };
  }

  // Partial-word prefix of a core word inside a concise 1–2 word entity (`"trum"` -> `"Donald Trump"`,
  // `"Truman Capote"`; `"goldm"` -> `"Goldman Sachs"`). Strictly below whole-word matches (`0.78–1.0`)
  // so `"trump"` never lets `"Trumpf"` outrank `"Donald Trump"`, while allowing high-authority
  // completions to outrank `pop = 0` stubs during as-you-type partial-word search.
  if (qLen === 1 && queryKey.length >= 3) {
    const substantiveCore = coreTokens.filter(t => t.length >= 2);
    const matchesWordPrefix = substantiveCore.some(t => t.startsWith(queryKey));
    if (matchesWordPrefix && substantiveCore.length <= 2) {
      return {
        score: 0.36,
        isStrictExact: false,
        isCanonicalConcise: false,
        isConciseWordPrefix: true,
        isWholeWordMatch: false,
        extraCoreWords: Math.max(0, substantiveCore.length - 1),
      };
    }
    if (matchesWordPrefix) {
      return {
        score: 0.22,
        isStrictExact: false,
        isCanonicalConcise: false,
        isConciseWordPrefix: false,
        isWholeWordMatch: false,
        extraCoreWords: Math.max(1, substantiveCore.length - 1),
      };
    }
  }

  // Fallback: non-word-boundary compact prefix. Strictly below whole-word matches.
  if (titleKey.startsWith(queryKey) || (queryCompact.length >= 4 && candCompact.startsWith(queryCompact))) {
    return {
      score: 0.18,
      isStrictExact: false,
      isCanonicalConcise: false,
      isConciseWordPrefix: false,
      isWholeWordMatch: false,
      extraCoreWords: Math.max(1, coreTokens.length),
    };
  }

  return {
    score: 0,
    isStrictExact: false,
    isCanonicalConcise: false,
    isConciseWordPrefix: false,
    isWholeWordMatch: false,
    extraCoreWords: coreTokens.length,
  };
}
