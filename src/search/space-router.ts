/**
 * Dynamic threshold-based Curated Space Router for initial candidate node retrieval on `nyc`.
 *
 * Narrowing initial node search (`mode: 'hybrid'` / `mode: 'vector'`) to relevant curated Spaces
 * eliminates cross-region WAN fan-out to bulk dataset shards (`sjc`/`fra`) and cuts `nyc` scan
 * work from 2,354 Spaces down to the relevant subset (typically 4–24 Spaces, capped only by
 * Relay's wire limit of 32). Graph traversal (`POST /v1/query`) then expands across the
 * full cross-Space join neighborhood so edges crossing Spaces are never missed.
 */

import { isValidHexId, normalizeHexId } from '../relay/identity.js';
import {
  expandLocationAdminVariants,
  foldDiacritics,
  hasSportLeagueConflict,
  normalizeLocationSync,
  SUBCITY_PARENT_REGION,
} from './lexicon.js';
import type {
  DynamicOntologyIndex,
  IndexedOntologyType,
  LiveOntologyGraph,
  LiveOntologySpaceRecord,
} from './ontology.js';
import type { ParsedNlIntent } from './plan-ir.js';

/** Relay's wire cap (`domain.max_gql_spaces = 32`). */
export const MAX_ROUTED_SPACES = 32;

/** Raw bulk dataset Spaces excluded from default curated search unless explicitly named. */
const RAW_BULK_DATASET_IDS = new Set<string>([
  '98a0af8f5080450bb91187bba8b52c89', // OpenStreetMap
  'a6a2dd0c88854c279b43b10f33cd37de', // Wikidata
  'ac75b4f3de5f44a285a2ea15bea0c12a', // osm.space
  '63cc298e9086414aaa7c6c67e71be06c', // Wikidata Film & TV (remote sjc dataset; curated Film/TV Spaces live on nyc)
  // Remote bulk museum-artwork collection datasets on chi (curated Museums & Visual Art live on nyc):
  '26ff37582c6140b98a9d7e8a2d3fb66d', // World Art
  'db2f6a0f22f044549532247d70b3b41e', // Metropolitan Museum of Art
  '843e9f99e6af46d9965f411b81b54e2f', // Rijksmuseum Collection
  '1bd9f6d0ca2040e0a574491a297183f4', // Museum of Modern Art (MoMA)
  '164e251397ae48608ab0f3ebc0f02183', // SMK — National Gallery of Denmark
  'f852b57b98454597b3348daf472a29d6', // National Gallery of Art (NGA)
  'e6be67227418494891607a6ba0fdf629', // Art Institute of Chicago
  'd623c0fe0a3841178d8c09229daaa768', // Cleveland Museum of Art
  '5aa0f95ae8404413be1e365e58435fd3', // Smithsonian Open Access Collection
  'e7f0c1ce3efb450690574825e9d6fe2b', // Met Costume Institute
]);

/**
 * Curated `nyc` Space routes for newly promoted domain types whose live Ontology `typeRoutes`
 * haven't been backfilled yet (plus multi-Space hubs like `US Law` and `US Politics`).
 */
const CURATED_TYPE_FALLBACK_SPACES: Readonly<Record<string, readonly string[]>> = {
  ae3e7984ca754eceb24def861dd5e498: [
    '19f11bc6f1a62ac434936af814d1f8b5', // Pharma
    '2b3c0fbd47b34620be1279933c12c748', // Medicine
    '52c7ae149838b6d47ce0f3b2a5974546', // Health
  ], // Medication -> Pharma, Medicine, Health
  '4bd7d40c7c64426ca5c45c1ee8063c02': ['2b3c0fbd47b34620be1279933c12c748', '52c7ae149838b6d47ce0f3b2a5974546'], // Clinical trial -> Medicine, Health
  '0462dc9c94aa4d29bb87a965e398d092': ['2b3c0fbd47b34620be1279933c12c748', '52c7ae149838b6d47ce0f3b2a5974546'], // Symptom -> Medicine, Health
  b22b87e0ec4941a98d81db9b57117ffd: ['6c11bdd4ce1148898286c3d3cef84054'], // Tropical cyclone -> Weather
  '6ba17485b45f44acb5992f259f5a37d2': ['83153ff519c246629c96b08b4435f3f7'], // Earthquake -> Earth Science
  c347c7ee2cd04eb1b0a655ec21e7598e: ['cb010bc0aaec4aaa90962a73906e37c7', 'ec349623f33236aee13c12dcd629ee81'], // School -> Schools, Education
  '29b322d0aa954f0b880d1a2dab4a3a54': ['6f76b05083a84af4adcd0a91b5b28278', 'b103705b831e4d56bc00352193134248'], // Funder -> Research Funding, Science
  c4ee9fa40486495791a8ea17dafc75f1: ['a178b82556fc4ffc952625294633d3b8', '656f94632d0a419e92be9752d962e49f'], // Court case -> Law, US Law
  '0b9c6107457c4bbfbdce842ca11023d0': ['184bb77757b149bea9c8104914c98bbd', '4582fbbee28a16589154f7e36f1ee3c5'], // Politician -> Politics, US Politics
  '4c81561d1f9541319cdddd20ab831ba2': ['b5a31f8182b042437ede0f84ee02f104'], // Podcast -> Podcasts
  '972d201ad78045689e01543f67b26bee': ['b5a31f8182b042437ede0f84ee02f104'], // Episode -> Podcasts
  '36d5a7ab07a44fa59021ea257187bc31': ['2448c0df9955470c9f519c894bb03ebb', '870e3b3068661e6280fad2ab456829bc'], // Software -> Software, Technology
  becff206104b4af0ab0480256ea7cb11: ['b103705b831e4d56bc00352193134248', '9cb814787197450b9dc00e3767e51658'], // Research facility -> Science, Astronomy & Space
  '2adf710d660b463da28bc5affe4fdde1': ['656f94632d0a419e92be9752d962e49f', 'a178b82556fc4ffc952625294633d3b8'], // Judge -> US Law, Law
  '69844c6ba91546fc86f195ccb1b35732': ['656f94632d0a419e92be9752d962e49f', 'a178b82556fc4ffc952625294633d3b8'], // Legal instrument -> US Law, Law
  '8ccf21c6bf444f739ee7186bffa45a2e': ['656f94632d0a419e92be9752d962e49f', 'a178b82556fc4ffc952625294633d3b8'], // Statute -> US Law, Law
  '2852715e43da4a71b3ad0a1819e521ec': ['05a733274a59413aaf918832fb65fad8'], // Government agency -> Government
  '2fda4600ec7749779f5d236cdb8ce101': ['f4545b17e0ee413a9ca9cf1fb01bfc1d', '84a679ce188f061ac9a92380bac2bab5'], // Language -> Languages, Places
  '1f49a37bfce04fe8928ee1f5878ebf55': ['c9f267dcb0d270718c2a3c45a64afd32'], // DeFi protocol -> Crypto
  '65543a6fb68248f08b2bbd78c56f61e4': ['47b6f7770fe045f5b4802c75ceb97597'], // Bridge -> Infrastructure
  '2ca914c77da74ebc81bd836d3a37091a': ['47b6f7770fe045f5b4802c75ceb97597'], // Dam -> Infrastructure
  '686741e487894607b8bec4901e27a287': ['2b7d5e6e6e86467d9e8350e31a561f48', 'c5729fc78c2de3a0ae948ca1df489e8d'], // Bank institution -> Banking & Payments, Finance
  '8dd3d8360eaa4902a02cb5bafd19d24b': ['2b3c0fbd47b34620be1279933c12c748'], // Biomarker -> Medicine
  aadb97dc92084945a446a3c7f309b52a: ['ec0a2ad1e805437f9e22ca5c2d9ea834', '84a679ce188f061ac9a92380bac2bab5'], // World heritage site -> UNESCO World Heritage, Places
};

const REMOTE_BULK_DATASET_NAME_RE =
  /(?:^|\()wikidata\b|\bopenstreetmap\b|\bwri\s+(?:global\s+)?power\s+plants?\b|\bmusicbrainz\b|\btvmaze\b|\bopen\s+library\b|\bproject\s+gutenberg\b|\bstandard\s+ebooks\b|\bopenalex\b|\bsec\s+edgar\b|\bresearch\s+organization\s+registry\b|\bnces\b|\bstatsbomb\b|\bcricsheet\b|\bfda\s+approved\s+drugs\b|\bhuman\s+(?:phenotype|disease)\s+ontology\b|\bclinical\s+trials\b|\bgeonames\b|\bnasa\s+exoplanets\b|\bnoaa\s+ibtracs\b|\busgs\s+earthquakes\b|\bourairports\b|\bopenflights\b|\bfec\s+candidates\b|\bmit\s+election\s+lab\b|\bcollege\s+scorecard\b|\bopenstates\b|\bcongress\s+legislators\b|\bnfl\s+nflverse\b|\bmlb\s+lahman\b/i;

const ROUTER_STOPWORDS = new Set<string>([
  'a',
  'an',
  'the',
  'in',
  'on',
  'at',
  'of',
  'for',
  'to',
  'by',
  'from',
  'with',
  'about',
  'into',
  'and',
  'or',
  'not',
  'no',
  'without',
  'near',
  'around',
  'best',
  'top',
  'good',
  'great',
  'new',
  'old',
  'popular',
  'famous',
  'most',
  'all',
  'some',
  'any',
  'who',
  'what',
  'where',
  'when',
  'which',
  'how',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'that',
  'this',
  'these',
  'those',
  'vs',
  'versus',
  'like',
  'similar',
  'directed',
  'written',
  'created',
  'designed',
  'founded',
  'built',
  'made',
  'structured',
  'knowledge',
  'space',
  'covering',
  'within',
  'curated',
  'geo',
  'related',
  'general',
]);

const ACADEMIC_QUERY_RE =
  /\b(paper|papers|journal|openalex|pubmed|citation|citations|doi|preprint|arxiv|study|studies)\b/i;

export interface ScoredSpaceRoute {
  readonly spaceId: string;
  readonly name: string;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface SpaceRouteSelection {
  /** Curated Space IDs above threshold, ordered highest-score first (up to `maxSpaces`). */
  readonly spaceIds: readonly string[];
  /** Highest score among selected Spaces (`0` when empty). */
  readonly topScore: number;
  /** True when the router has strong enough signal to scope initial `hybrid`/`vector` retrieval. */
  readonly confident: boolean;
  /** Detailed top scored entries for diagnostics/tests. */
  readonly scored: readonly ScoredSpaceRoute[];
}

interface TokenizedSpace {
  readonly rec: LiveOntologySpaceRecord;
  readonly nameLower: string;
  readonly nameTokens: readonly string[];
  readonly nameTokenSet: ReadonlySet<string>;
  readonly descTokenSet: ReadonlySet<string>;
  readonly isBulkAcademic: boolean;
}

interface SpaceCatalogIndex {
  readonly spaces: readonly TokenizedSpace[];
  readonly idfByToken: ReadonlyMap<string, number>;
}

const catalogCache = new WeakMap<LiveOntologyGraph, SpaceCatalogIndex>();

function tokenizeRouterText(text: string): string[] {
  const folded = foldDiacritics(text.toLowerCase());
  const raw = folded.match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  for (const tok of raw) {
    if (tok.length < 2 || ROUTER_STOPWORDS.has(tok)) continue;
    out.push(tok);
    // Light plural stem so "restaurants" matches "restaurant" and "films" matches "film"
    if (tok.length >= 4 && tok.endsWith('s') && !tok.endsWith('ss')) {
      out.push(tok.slice(0, -1));
    }
  }
  return out;
}

function getSpaceCatalogIndex(liveGraph: LiveOntologyGraph | null): SpaceCatalogIndex | null {
  if (!liveGraph || liveGraph.spaces.length === 0) return null;
  const cached = catalogCache.get(liveGraph);
  if (cached) return cached;

  const df = new Map<string, number>();
  const tokenized: TokenizedSpace[] = [];
  for (const rec of liveGraph.spaces) {
    if (RAW_BULK_DATASET_IDS.has(rec.id) || REMOTE_BULK_DATASET_NAME_RE.test(rec.name)) continue;
    const nameLower = foldDiacritics(rec.name.toLowerCase()).trim();
    const nameTokens = [...new Set(tokenizeRouterText(rec.name))];
    const descTokens = [...new Set(tokenizeRouterText(rec.description ?? ''))];
    const nameTokenSet = new Set(nameTokens);
    const descTokenSet = new Set(descTokens);
    const combined = new Set([...nameTokens, ...descTokens]);
    for (const tok of combined) df.set(tok, (df.get(tok) ?? 0) + 1);
    const isBulkAcademic = /^openalex works:/i.test(rec.name);
    tokenized.push({ rec, nameLower, nameTokens, nameTokenSet, descTokenSet, isBulkAcademic });
  }

  const n = Math.max(1, tokenized.length);
  const idfByToken = new Map<string, number>();
  for (const [tok, count] of df.entries()) {
    idfByToken.set(tok, Math.log(1 + n / (1 + count)));
  }

  const idx: SpaceCatalogIndex = { spaces: tokenized, idfByToken };
  catalogCache.set(liveGraph, idx);
  return idx;
}

function addScore(
  scores: Map<string, { score: number; reasons: string[] }>,
  rawId: string,
  delta: number,
  reason: string,
  liveGraph?: LiveOntologyGraph | null,
): void {
  if (!isValidHexId(rawId) || delta <= 0) return;
  const sid = normalizeHexId(rawId);
  if (RAW_BULK_DATASET_IDS.has(sid)) return;
  const name = liveGraph?.spaceById.get(sid)?.name ?? '';
  if (name && REMOTE_BULK_DATASET_NAME_RE.test(name)) return;
  const cur = scores.get(sid);
  if (cur) {
    cur.score += delta;
    cur.reasons.push(reason);
  } else {
    scores.set(sid, { score: delta, reasons: [reason] });
  }
}

/**
 * Selects all curated Spaces relevant to a query whose relevance score exceeds a dynamic threshold
 * (`score >= max(minAbsScore, relativeRatio * topScore)`), up to `maxSpaces` (default `32`).
 *
 * Used to narrow **initial candidate node search** on `nyc` without hardcoding a tiny fixed Space
 * count; graph traversal separately expands across cross-Space join targets.
 */
export function selectRelevantSpaces(opts: {
  readonly normalizedQuery: string;
  readonly intent: ParsedNlIntent;
  readonly reconciledTypes: readonly IndexedOntologyType[];
  readonly ontology: DynamicOntologyIndex;
  readonly liveGraph: LiveOntologyGraph | null;
  readonly minAbsScore?: number;
  readonly relativeRatio?: number;
  readonly maxSpaces?: number;
}): SpaceRouteSelection {
  const { normalizedQuery, intent, reconciledTypes, liveGraph } = opts;
  const minAbsScore = opts.minAbsScore ?? 1.6;
  const relativeRatio = opts.relativeRatio ?? 0.18;
  const maxSpaces = Math.max(1, Math.min(MAX_ROUTED_SPACES, opts.maxSpaces ?? MAX_ROUTED_SPACES));

  const scores = new Map<string, { score: number; reasons: string[] }>();

  // 1. Ontology typeRoutes + DAG expansion (deduplicated per type so one Space isn't triple-counted)
  let directTypeRouteCount = 0;
  for (const t of reconciledTypes) {
    const directBoosted = new Set<string>();
    for (const sid of CURATED_TYPE_FALLBACK_SPACES[t.id] ?? []) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 4.4, `curatedType:${t.name}`, liveGraph);
      directTypeRouteCount++;
    }
    for (const sid of t.primarySpaceIds) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 4.2, `primaryType:${t.name}`, liveGraph);
      directTypeRouteCount++;
    }
    for (const sid of liveGraph?.typeSpaceIdsById.get(t.id) ?? []) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 3.6, `typeRoute:${t.name}`, liveGraph);
      directTypeRouteCount++;
    }
    for (const sid of t.spaceIds) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 3.0, `typeSpace:${t.name}`, liveGraph);
      directTypeRouteCount++;
    }
    if (liveGraph) {
      const subClosure = liveGraph.subtypeClosureById.get(t.id) ?? [];
      for (const subId of subClosure.slice(1, 16)) {
        for (const sid of liveGraph.typeSpaceIdsById.get(subId) ?? []) {
          if (isValidHexId(sid) && directBoosted.has(normalizeHexId(sid))) continue;
          addScore(scores, sid, 1.8, `subtypeRoute:${t.name}`, liveGraph);
        }
      }
      if (directTypeRouteCount === 0) {
        const supClosure = liveGraph.supertypeClosureById.get(t.id) ?? [];
        for (const supId of supClosure.slice(1, 6)) {
          for (const sid of liveGraph.typeSpaceIdsById.get(supId) ?? []) {
            if (isValidHexId(sid) && directBoosted.has(normalizeHexId(sid))) continue;
            addScore(scores, sid, 2.4, `supertypeRoute:${t.name}`, liveGraph);
          }
        }
      }
    }
  }

  // 2. Dynamic Space catalog lexical + geographic affinity (`0ms` over cached public Spaces)
  const catalog = getSpaceCatalogIndex(liveGraph);
  if (catalog) {
    const allowBulkAcademic = ACADEMIC_QUERY_RE.test(normalizedQuery);
    const queryTokens = new Set<string>(tokenizeRouterText(normalizedQuery));
    for (const t of reconciledTypes) {
      for (const tok of tokenizeRouterText(t.name)) queryTokens.add(tok);
    }

    const locVariants = new Set<string>();
    const locTokens = new Set<string>();
    if (intent.locationPhrase) {
      const normLoc = normalizeLocationSync(intent.locationPhrase).canonicalName;
      const parentRegions =
        SUBCITY_PARENT_REGION[normLoc.toLowerCase()] ??
        SUBCITY_PARENT_REGION[intent.locationPhrase.toLowerCase()] ??
        [];
      for (const v of [intent.locationPhrase, normLoc, ...expandLocationAdminVariants(normLoc), ...parentRegions]) {
        const clean = foldDiacritics(v.toLowerCase()).trim();
        if (clean.length >= 2) {
          locVariants.add(clean);
          for (const tok of tokenizeRouterText(clean)) locTokens.add(tok);
        }
      }
    }

    const VENUE_HUB_TYPE_RE =
      /^(?:hotel|restaurant|bar|cafe|coffee shop|landmark|attraction|museum|park|beach|destination|neighborhood|temple|shrine|monument|sacred site)$/i;
    const wantsVenueHub = reconciledTypes.some(t => VENUE_HUB_TYPE_RE.test(t.name.trim()));
    const targetTypeNameForms = new Set<string>();
    for (const t of reconciledTypes) {
      const low = foldDiacritics(t.name.toLowerCase()).trim();
      if (!low) continue;
      targetTypeNameForms.add(low);
      targetTypeNameForms.add(`${low}s`);
      if (low.endsWith('y')) targetTypeNameForms.add(`${low.slice(0, -1)}ies`);
    }

    for (const sp of catalog.spaces) {
      if (sp.isBulkAcademic && !allowBulkAcademic) continue;

      if (targetTypeNameForms.has(sp.nameLower)) {
        addScore(scores, sp.rec.id, 4.8, `typeSpaceName:${sp.rec.name}`);
      }
      if (
        wantsVenueHub &&
        (sp.nameLower === 'destinations' || sp.nameLower === 'travel' || sp.nameLower === 'places')
      ) {
        addScore(scores, sp.rec.id, sp.nameLower === 'destinations' ? 4.4 : 3.2, `venueHub:${sp.rec.name}`);
      }

      // Exact/variant geographic Space match (e.g. "Brooklyn" -> "New York City", "Places", "Cities")
      if (locVariants.size > 0) {
        if (locVariants.has(sp.nameLower)) {
          addScore(scores, sp.rec.id, 4.5, `locExact:${sp.rec.name}`);
        } else {
          let locHits = 0;
          for (const tok of locTokens) {
            if (sp.nameTokenSet.has(tok)) locHits++;
          }
          if (locHits > 0) {
            addScore(scores, sp.rec.id, 3.2 + 0.8 * Math.min(2, locHits - 1), `locName:${sp.rec.name}`);
          } else {
            let descLocHits = 0;
            for (const tok of locTokens) {
              if (sp.descTokenSet.has(tok)) descLocHits++;
            }
            if (descLocHits > 0) {
              addScore(scores, sp.rec.id, 2.2 + 0.5 * Math.min(2, descLocHits - 1), `locDesc:${sp.rec.name}`);
            }
          }
        }
      }

      // IDF-weighted lexical overlap against Space name + description
      let lexScore = 0;
      let nameMatches = 0;
      for (const tok of queryTokens) {
        const idf = Math.min(4.0, Math.max(0.8, catalog.idfByToken.get(tok) ?? 1.5));
        if (sp.nameTokenSet.has(tok)) {
          lexScore += 1.45 * idf;
          nameMatches++;
        } else if (sp.descTokenSet.has(tok)) {
          lexScore += 0.55 * idf;
        }
      }
      if (nameMatches > 0 && nameMatches >= sp.nameTokens.length && sp.nameTokens.length > 0) {
        lexScore += 1.6;
      }
      if (lexScore >= 1.2) {
        addScore(scores, sp.rec.id, Math.min(7.0, lexScore), `lex:${sp.rec.name}`);
      }
    }
  }

  if (scores.size === 0) {
    return { spaceIds: [], topScore: 0, confident: false, scored: [] };
  }

  const ranked: ScoredSpaceRoute[] = [...scores.entries()]
    .map(([spaceId, v]) => ({
      spaceId,
      name: liveGraph?.spaceById.get(spaceId)?.name ?? spaceId.slice(0, 8),
      score: Math.round(v.score * 100) / 100,
      reasons: v.reasons,
    }))
    .filter(r => !hasSportLeagueConflict(normalizedQuery, r.name))
    .sort((a, b) => b.score - a.score);

  const topScore = ranked[0]?.score ?? 0;
  const cutoff = Math.max(minAbsScore, topScore * relativeRatio);
  const selected = ranked.filter(r => r.score >= cutoff).slice(0, maxSpaces);
  const hasDomainOrLocationAnchor = reconciledTypes.length > 0 || Boolean(intent.locationPhrase);
  const confident = selected.length >= 2 && topScore >= 3.2 && hasDomainOrLocationAnchor;

  return {
    spaceIds: selected.map(r => r.spaceId),
    topScore,
    confident,
    scored: selected,
  };
}

/** Canonical local `nyc` cross-Space join hubs for GQL traversal (never remote dataset shards). */
const CANONICAL_GEO_JOIN_HUBS = [
  '84a679ce188f061ac9a92380bac2bab5', // Places
  'c2d13cbc02194d658ed4814d33b7d0f9', // Destinations
  '89bd89bf28ff8a0963faf92a8c905e20', // World Affairs (Countries)
] as const;

const CANONICAL_CREATOR_JOIN_HUBS = [
  '3ce24d0671434d1a849b854502fe29dd', // People
  'ea8fbb174ae74ec5a4710db0143e2527', // Organizations
  '0008d0569b9346078749c325fbe8103b', // Companies
] as const;

/**
 * Builds a compact, local-`nyc` cross-Space set for ISO GQL graph traversal: starts from the
 * top initial relevant Spaces (capped so GQL never fans out across 16 unrelated giant Spaces and
 * trips `ResourceExhausted`) and adds only the canonical local join target hubs needed for
 * location or creator edges, plus any Spaces observed on initial seed entities.
 */
export function selectTraversalSpaces(opts: {
  readonly initialSpaces: readonly string[];
  readonly intent: ParsedNlIntent;
  readonly liveGraph: LiveOntologyGraph | null;
  readonly seedSpaceIds?: readonly string[];
  readonly maxSpaces?: number;
}): string[] {
  const maxSpaces = Math.max(1, Math.min(MAX_ROUTED_SPACES, opts.maxSpaces ?? 10));
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    if (!raw || !isValidHexId(raw)) return;
    const norm = normalizeHexId(raw);
    const spaceName = opts.liveGraph?.spaceById.get(norm)?.name ?? '';
    if (RAW_BULK_DATASET_IDS.has(norm) || REMOTE_BULK_DATASET_NAME_RE.test(spaceName) || seen.has(norm)) return;
    seen.add(norm);
    out.push(norm);
  };

  for (const sid of opts.initialSpaces.slice(0, 6)) push(sid);
  for (const sid of opts.seedSpaceIds ?? []) push(sid);

  if (opts.intent.locationPhrase) {
    for (const hub of CANONICAL_GEO_JOIN_HUBS) push(hub);
  }
  if (opts.intent.creatorPhrase) {
    for (const hub of CANONICAL_CREATOR_JOIN_HUBS) push(hub);
  }

  return out.slice(0, maxSpaces);
}
