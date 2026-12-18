/**
 * Dynamic threshold-based Curated Space Router for initial candidate node retrieval on `nyc`.
 *
 * Narrowing initial node search (`mode: 'hybrid'` / `mode: 'vector'`) to relevant curated Spaces
 * eliminates cross-region WAN fan-out to bulk dataset shards (`sjc`/`fra`) and cuts `nyc` scan
 * work from 2,354 Spaces down to the relevant subset (typically 4–24 Spaces, capped only by
 * Relay's wire limit of 32). Graph traversal (`POST /v1/knowledge/query`) then expands across the
 * full cross-Space join neighborhood so edges crossing Spaces are never missed.
 */

import { normalizeHexId, isValidHexId } from '../relay/identity.js';
import {
  expandLocationAdminVariants,
  foldDiacritics,
  hasSportLeagueConflict,
  normalizeLocationSync,
  SUBCITY_PARENT_REGION,
} from './lexicon.js';
import type { DynamicOntologyIndex, IndexedOntologyType, LiveOntologyGraph, LiveOntologySpaceRecord } from './ontology.js';
import type { ParsedNlIntent } from './plan-ir.js';

/** Relay's wire cap (`domain.max_gql_spaces = 32`). */
export const MAX_ROUTED_SPACES = 32;

/** Raw bulk dataset Spaces excluded from default curated search unless explicitly named. */
const RAW_BULK_DATASET_IDS = new Set<string>([
  '98a0af8f5080450bb91187bba8b52c89', // OpenStreetMap
  'a6a2dd0c88854c279b43b10f33cd37de', // Wikidata
  'ac75b4f3de5f44a285a2ea15bea0c12a', // osm.space
  '63cc298e9086414aaa7c6c67e71be06c', // Wikidata Film & TV (remote sjc dataset; curated Film/TV Spaces live on nyc)
]);

const REMOTE_BULK_DATASET_NAME_RE = /^(?:wikidata\b|openstreetmap\b|wri\s+power\s+plants\b)/i;

const ROUTER_STOPWORDS = new Set<string>([
  'a', 'an', 'the', 'in', 'on', 'at', 'of', 'for', 'to', 'by', 'from', 'with', 'about', 'into',
  'and', 'or', 'not', 'no', 'without', 'near', 'around', 'best', 'top', 'good', 'great', 'new',
  'old', 'popular', 'famous', 'most', 'all', 'some', 'any', 'who', 'what', 'where', 'when', 'which',
  'how', 'is', 'are', 'was', 'were', 'be', 'been', 'that', 'this', 'these', 'those', 'vs', 'versus',
  'like', 'similar', 'directed', 'written', 'created', 'designed', 'founded', 'built', 'made',
  'structured', 'knowledge', 'space', 'covering', 'within', 'curated', 'geo', 'related', 'general',
]);

const ACADEMIC_QUERY_RE = /\b(paper|papers|journal|openalex|pubmed|citation|citations|doi|preprint|arxiv|study|studies)\b/i;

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
): void {
  if (!isValidHexId(rawId) || delta <= 0) return;
  const sid = normalizeHexId(rawId);
  if (RAW_BULK_DATASET_IDS.has(sid)) return;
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
    for (const sid of t.primarySpaceIds) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 4.2, `primaryType:${t.name}`);
      directTypeRouteCount++;
    }
    for (const sid of liveGraph?.typeSpaceIdsById.get(t.id) ?? []) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 3.6, `typeRoute:${t.name}`);
      directTypeRouteCount++;
    }
    for (const sid of t.spaceIds) {
      if (!isValidHexId(sid)) continue;
      const norm = normalizeHexId(sid);
      if (directBoosted.has(norm)) continue;
      directBoosted.add(norm);
      addScore(scores, norm, 3.0, `typeSpace:${t.name}`);
      directTypeRouteCount++;
    }
    if (liveGraph) {
      const subClosure = liveGraph.subtypeClosureById.get(t.id) ?? [];
      for (const subId of subClosure.slice(1, 16)) {
        for (const sid of liveGraph.typeSpaceIdsById.get(subId) ?? []) {
          if (isValidHexId(sid) && directBoosted.has(normalizeHexId(sid))) continue;
          addScore(scores, sid, 1.8, `subtypeRoute:${t.name}`);
        }
      }
      if (directTypeRouteCount === 0) {
        const supClosure = liveGraph.supertypeClosureById.get(t.id) ?? [];
        for (const supId of supClosure.slice(1, 6)) {
          for (const sid of liveGraph.typeSpaceIdsById.get(supId) ?? []) {
            if (isValidHexId(sid) && directBoosted.has(normalizeHexId(sid))) continue;
            addScore(scores, sid, 2.4, `supertypeRoute:${t.name}`);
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
        SUBCITY_PARENT_REGION[normLoc.toLowerCase()] ?? SUBCITY_PARENT_REGION[intent.locationPhrase.toLowerCase()] ?? [];
      for (const v of [
        intent.locationPhrase,
        normLoc,
        ...expandLocationAdminVariants(normLoc),
        ...parentRegions,
      ]) {
        const clean = foldDiacritics(v.toLowerCase()).trim();
        if (clean.length >= 2) {
          locVariants.add(clean);
          for (const tok of tokenizeRouterText(clean)) locTokens.add(tok);
        }
      }
    }

    const VENUE_HUB_TYPE_RE = /^(?:hotel|restaurant|bar|cafe|coffee shop|landmark|attraction|museum|park|beach|destination|neighborhood|temple|shrine|monument)$/i;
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
      if (wantsVenueHub && (sp.nameLower === 'destinations' || sp.nameLower === 'travel' || sp.nameLower === 'places')) {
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

/**
 * Builds the expanded cross-Space set for ISO GQL graph traversal: starts from the initial
 * relevant Spaces and adds cross-Space join target Spaces (Places/Cities/People/Organizations +
 * any Spaces observed on initial seed entities), up to Relay's 32-Space ceiling.
 */
export function selectTraversalSpaces(opts: {
  readonly initialSpaces: readonly string[];
  readonly intent: ParsedNlIntent;
  readonly liveGraph: LiveOntologyGraph | null;
  readonly seedSpaceIds?: readonly string[];
  readonly maxSpaces?: number;
}): string[] {
  const maxSpaces = Math.max(1, Math.min(MAX_ROUTED_SPACES, opts.maxSpaces ?? MAX_ROUTED_SPACES));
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

  for (const sid of opts.initialSpaces) push(sid);
  for (const sid of opts.seedSpaceIds ?? []) push(sid);

  if (opts.liveGraph) {
    const joinPhrases: string[] = [];
    if (opts.intent.locationPhrase) joinPhrases.push('city', 'place', 'country', 'region');
    if (opts.intent.creatorPhrase) joinPhrases.push('person', 'artist', 'author', 'organization');
    for (const phrase of joinPhrases) {
      for (const tid of opts.liveGraph.typeIdsByPhrase.get(phrase) ?? []) {
        for (const sid of opts.liveGraph.typeSpaceIdsById.get(tid) ?? []) push(sid);
      }
    }
  }

  return out.slice(0, maxSpaces);
}
