/**
 * Pure, Injection-Safe ISO GQL Search Plan Compiler & Wire Row Decoder (`POST /v1/query`).
 *
 * Architectural fixes over legacy `gql-search.ts`:
 *   1. Three-valued `NULL` safety: `(n.\`desc\` IS NULL OR NOT toLower(n.\`desc\`) CONTAINS $p)`
 *      so entities lacking a description statement are NEVER silently dropped.
 *   2. `WITH ONTOLOGY ALIGNMENT` emitted uniformly on `role_scan` and `authority_scan` as well as
 *      join plans, ensuring sub-types (`BoutiqueHotel` under `Hotel`) always match.
 *   3. Preserves per-row `spaceId` provenance instead of stamping `spaces[0]` on every row.
 *   4. Uses explicit `CircuitBreaker` state machine (never tripped by `AbortError`).
 */

import { GEO, isValidHexId, normalizeHexId, ONTOLOGY_SPACE_ID, SYS } from '../relay/identity.js';
import { resolveMediaUrl } from '../relay/media.js';
import {
  expandLocationAdminVariants,
  foldDiacritics,
  normalizeLocationSync,
  SURNAME_PARTICLES,
  titleCaseName,
} from './lexicon.js';
import {
  type DynamicOntologyIndex,
  getSubpropertyClosure,
  type IndexedOntologyType,
  type LiveOntologyGraph,
  lookupOntologyPropertyId,
} from './ontology.js';
import type { FactoidIrSpec, ParsedNlIntent } from './plan-ir.js';
import { CircuitBreaker, isAbortError } from './state-machines.js';

export { ONTOLOGY_SPACE_ID };
export const SHOULD_INDEX_PROP_ID = '7aec2d9bdf1e4c159e6b40aeea35da3b';

/** Canonical Secondary Cover Property ID (`55162417122542c8b042d47858958a02` / `GEO.Cover`). */
const SECONDARY_COVER_ID = GEO.Cover;

export interface CompiledGqlSearchPlan {
  readonly kind:
    | 'location_join'
    | 'near_proximity'
    | 'creator_join'
    | 'typed_filter'
    | 'role_scan'
    | 'authority_scan'
    | 'factoid_hop'
    | 'landmark_parent';
  readonly query: string;
  readonly params: Record<string, unknown>;
  readonly projectedProps: readonly string[];
  readonly targetType: IndexedOntologyType;
  readonly matchedEdge: boolean;
  readonly global?: boolean;
}

/** Canonical Ontology & index properties written onto `chi` by `geodb-search-consumer`. */
export const CHI_GRAPH_PROPS = {
  locatedIn: '424a695b97af4f65a603080efab4be90',
  creator: 'e200041dba1a4ca7b28497fe22d8e234',
  tag: 'ba68c1f21c2d485f9f0fa673b8e7ecaf',
  year: 'd3aad9f6c54f43e0a5d357d47914cc7a',
  score: '5e5e5e5e5e5e4e5e9e5e5e5e5e5e5e5e',
  facets: '57575757575747579757575757575757',
  image: '59595959595949599959595959595959',
} as const;

/**
 * Compiles 1-RTT Ontology-aware global ISO GQL plans targeting `chi`'s single-node graph
 * (`Located in` with 2-hop parent edges, `Creator`, `Genre`, typed `Year` integer, `score`).
 */
export function compileChiGraphGqlPlans(opts: {
  readonly intent: ParsedNlIntent;
  readonly targetType: IndexedOntologyType;
  readonly locationName?: string | null;
  readonly limit?: number;
}): CompiledGqlSearchPlan[] {
  const { intent, targetType } = opts;
  const typeHex = escapeIdent(targetType.id);
  if (!typeHex) return [];

  const props = [
    SYS.Name,
    SYS.Description,
    CHI_GRAPH_PROPS.score,
    CHI_GRAPH_PROPS.facets,
    CHI_GRAPH_PROPS.year,
    CHI_GRAPH_PROPS.image,
  ];
  const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
  const limit = Math.max(8, Math.min(36, opts.limit ?? 24));
  const nameProp = SYS.Name;

  const rawLoc = (opts.locationName || intent.locationPhrase || '').trim();
  const normLoc = rawLoc ? normalizeLocationSync(rawLoc) : null;
  const canonicalLoc = normLoc?.canonicalName ?? '';
  const creatorPhrase = (intent.creatorPhrase || '').trim();

  const buildChiPlan = (spec: {
    kind: CompiledGqlSearchPlan['kind'];
    matchClause: string;
    useDistinct: boolean;
    matchedEdge: boolean;
    orderBy: string;
    addPredicates: (bind: (val: unknown) => string, preds: string[]) => void;
  }): CompiledGqlSearchPlan => {
    const params: Record<string, unknown> = {};
    let idx = 0;
    const bind = (val: unknown): string => {
      const key = `p${idx++}`;
      params[key] = val;
      return `$${key}`;
    };
    const preds: string[] = [];
    spec.addPredicates(bind, preds);
    if (intent.yearRange) {
      preds.push(`n.\`${CHI_GRAPH_PROPS.year}\` >= ${bind(intent.yearRange.min)}`);
      preds.push(`n.\`${CHI_GRAPH_PROPS.year}\` <= ${bind(intent.yearRange.max)}`);
    }
    const whereClause = preds.length > 0 ? ` WHERE ${preds.join(' AND ')}` : '';
    const distinctKw = spec.useDistinct ? 'DISTINCT ' : '';
    const query = `WITH ONTOLOGY ALIGNMENT ${spec.matchClause}${whereClause} RETURN ${distinctKw}${returnCols.join(', ')} ORDER BY ${spec.orderBy} LIMIT ${limit}`;
    return {
      kind: spec.kind,
      query,
      params,
      projectedProps: props,
      targetType,
      matchedEdge: spec.matchedEdge,
      global: true,
    };
  };

  const scoreOrder = `n.\`${CHI_GRAPH_PROPS.score}\` DESC`;
  const yearDescOrder = `n.\`${CHI_GRAPH_PROPS.year}\` DESC, ${scoreOrder}`;

  if (creatorPhrase && canonicalLoc) {
    return [
      buildChiPlan({
        kind: 'creator_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${CHI_GRAPH_PROPS.creator}\`]->(c), (n)-[:\`${CHI_GRAPH_PROPS.locatedIn}\`]->(p)`,
        useDistinct: true,
        matchedEdge: true,
        orderBy: intent.sortIntent === 'newest' ? yearDescOrder : scoreOrder,
        addPredicates: (bind, preds) => {
          preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
          preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
        },
      }),
    ];
  }

  if (creatorPhrase) {
    return [
      buildChiPlan({
        kind: 'creator_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${CHI_GRAPH_PROPS.creator}\`]->(c)`,
        useDistinct: true,
        matchedEdge: true,
        orderBy: intent.sortIntent === 'newest' ? yearDescOrder : scoreOrder,
        addPredicates: (bind, preds) => {
          preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
        },
      }),
    ];
  }

  if (canonicalLoc) {
    return [
      buildChiPlan({
        kind: 'location_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${CHI_GRAPH_PROPS.locatedIn}\`]->(p)`,
        useDistinct: true,
        matchedEdge: true,
        orderBy: intent.sortIntent === 'newest' ? yearDescOrder : scoreOrder,
        addPredicates: (bind, preds) => {
          preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
        },
      }),
    ];
  }

  if (intent.yearRange) {
    return [
      buildChiPlan({
        kind: 'typed_filter',
        matchClause: `MATCH (n:\`${typeHex}\`)`,
        useDistinct: false,
        matchedEdge: true,
        orderBy: intent.sortIntent === 'newest' ? yearDescOrder : scoreOrder,
        addPredicates: () => {},
      }),
    ];
  }

  return [];
}

export type CompiledSearchGql = CompiledGqlSearchPlan;

export type SearchWireRawCell =
  | { readonly type: 'none' }
  | { readonly type: 'scalar' | 'value'; readonly value: string | number | boolean }
  | { readonly type: 'entity'; readonly id: string; readonly name?: string; readonly imageUrl?: string }
  | {
      readonly type: 'list';
      readonly items: Array<
        | { readonly type: 'scalar' | 'value'; readonly value: string | number | boolean }
        | { readonly type: 'entity'; readonly id: string; readonly name?: string; readonly imageUrl?: string }
      >;
    };

export interface DecodedGqlSearchRow {
  readonly entityId: string;
  readonly sourceSpace: string;
  readonly cells: Record<string, SearchWireRawCell>;
}

/** Inline `ValueKey24` payload cap in GeoDB (`<= 22` UTF-8 bytes enables exact `.pv` B-tree seek). */
const PV_EXACT_MAX_UTF8_BYTES = 22;
const utf8Encoder = new TextEncoder();

function escapeIdent(raw: string): string {
  const cleaned = raw.trim().replaceAll('-', '').replaceAll('`', '').toLowerCase();
  return isValidHexId(cleaned) ? normalizeHexId(cleaned) : '';
}

function canUseExactPvSeek(value: string): boolean {
  if (!value || utf8Encoder.encode(value).length > PV_EXACT_MAX_UTF8_BYTES) return false;
  return /^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(value);
}

function buildLocationPredicate(
  varName: string,
  nameProp: string,
  canonicalLoc: string,
  bind: (val: unknown) => string,
): string {
  const variants = expandLocationAdminVariants(canonicalLoc);
  if (variants.length > 1 && variants.every(canUseExactPvSeek)) {
    return `(${variants.map(v => `${varName}.\`${nameProp}\` = ${bind(v)}`).join(' OR ')})`;
  }
  const param = bind(canonicalLoc);
  if (canUseExactPvSeek(canonicalLoc)) {
    return `${varName}.\`${nameProp}\` = ${param}`;
  }
  return `toLower(${varName}.\`${nameProp}\`) = toLower(${param})`;
}

function buildCreatorPredicate(
  varName: string,
  nameProp: string,
  rawCreator: string,
  bind: (val: unknown) => string,
): string {
  const cleaned = rawCreator.trim().replace(/\s+/g, ' ');
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const isParticleSurnameOnly = tokens.length === 2 && SURNAME_PARTICLES.has(tokens[0]!.toLowerCase());
  if (tokens.length >= 2 && !isParticleSurnameOnly) {
    const titleCreator = titleCaseName(cleaned);
    if (canUseExactPvSeek(titleCreator)) {
      return `${varName}.\`${nameProp}\` = ${bind(titleCreator)}`;
    }
  }
  return `toLower(${varName}.\`${nameProp}\`) CONTAINS toLower(${bind(cleaned)})`;
}

/**
 * Compiles a structured `ParsedNlIntent` into 1..2 parameterized ISO GQL plans.
 */
export function compileSearchIntentToGql(opts: {
  readonly intent: ParsedNlIntent;
  readonly ontology: DynamicOntologyIndex;
  readonly targetType: IndexedOntologyType;
  readonly projectedProps: readonly string[];
  readonly liveGraph?: LiveOntologyGraph | null;
  readonly locationName?: string | null;
  readonly locationIsCountry?: boolean;
  readonly orLocations?: readonly string[];
  readonly creatorProps?: readonly string[];
  readonly qualifierProps?: readonly string[];
  readonly includeTwoHop?: boolean;
  readonly useMultiPropEdge?: boolean;
  readonly limit?: number;
}): CompiledGqlSearchPlan[] {
  const { intent, ontology, targetType } = opts;
  const P = ontology.propIds;
  const typeHex = escapeIdent(targetType.id);
  if (!typeHex) return [];

  const authProp = targetType.authorityPropId ?? P.score ?? P.wikipediaViews;
  const rawProps = [...opts.projectedProps];
  if (authProp && isValidHexId(authProp)) {
    const normAuth = normalizeHexId(authProp);
    if (!rawProps.some(p => isValidHexId(p) && normalizeHexId(p) === normAuth)) {
      rawProps.push(normAuth);
    }
  }

  // Keep `1 + props.length <= 13 <= MAX_KEY_COLS (16)` so `RETURN DISTINCT` always fits GeoDB's key cap.
  const props = [...new Set(rawProps.map(escapeIdent).filter(Boolean))].slice(0, 12);
  const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
  const orderClause = authProp && isValidHexId(authProp) ? ` ORDER BY n.\`${escapeIdent(authProp)}\` DESC` : '';
  const limit = Math.max(5, Math.min(40, opts.limit ?? 25));
  const nameProp = SYS.Name;

  const rawLoc = (opts.locationName || intent.locationPhrase || '').trim();
  const normLoc = rawLoc ? normalizeLocationSync(rawLoc) : null;
  const canonicalLoc = normLoc?.canonicalName ?? '';
  const isCountry = opts.locationIsCountry ?? normLoc?.isCountry ?? false;

  const locProp = P.locatedIn ? escapeIdent(P.locatedIn) : null;
  const countryProp = P.country ? escapeIdent(P.country) : null;
  const originProp = P.countryOfOrigin ? escapeIdent(P.countryOfOrigin) : null;
  const hasAnyLocProp = Boolean(locProp || countryProp || originProp);

  const creatorPhrase = (intent.creatorPhrase || '').trim();
  const creatorEdges = creatorPhrase
    ? [...new Set((opts.creatorProps ?? []).map(escapeIdent).filter(Boolean))].slice(0, 2)
    : [];

  const buildPlan = (spec: {
    kind: CompiledGqlSearchPlan['kind'];
    matchClause: string;
    useDistinct: boolean;
    matchedEdge: boolean;
    addEdgePredicates: (bind: (val: unknown) => string, preds: string[]) => void;
  }): CompiledGqlSearchPlan => {
    const params: Record<string, unknown> = {};
    let paramIdx = 0;
    const bind = (val: unknown): string => {
      const key = `p${paramIdx++}`;
      params[key] = val;
      return `$${key}`;
    };

    const predicates: string[] = [];
    spec.addEdgePredicates(bind, predicates);

    if (intent.yearRange && P.year) {
      const yearProp = escapeIdent(P.year);
      if (yearProp) {
        predicates.push(`n.\`${yearProp}\` >= ${bind(intent.yearRange.min)}`);
        predicates.push(`n.\`${yearProp}\` <= ${bind(intent.yearRange.max)}`);
      }
    }

    // NULL-safe OpenStreetMap stub exclusion (three-valued logic: `n.desc IS NULL` MUST pass!).
    if (intent.wantsAuthoritySort && canonicalLoc) {
      const descProp = SYS.Description;
      const stubParam = bind('linked to openstreetmap');
      predicates.push(`(n.\`${descProp}\` IS NULL OR NOT toLower(n.\`${descProp}\`) CONTAINS ${stubParam})`);
    }

    const whereClause = predicates.length > 0 ? ` WHERE ${predicates.join(' AND ')}` : '';
    const distinctKw = spec.useDistinct ? 'DISTINCT ' : '';
    const query = `WITH ONTOLOGY ALIGNMENT ${spec.matchClause}${whereClause} RETURN ${distinctKw}${returnCols.join(', ')}${orderClause} LIMIT ${limit}`;

    return {
      kind: spec.kind,
      query,
      params,
      projectedProps: props,
      targetType,
      matchedEdge: spec.matchedEdge,
    };
  };

  if (creatorEdges.length > 0 && canonicalLoc && hasAnyLocProp) {
    const primaryLocEdge =
      intent.isOriginLocation && originProp
        ? originProp
        : isCountry && !locProp && countryProp
          ? countryProp
          : (locProp ?? countryProp ?? originProp)!;
    return creatorEdges.map(cp =>
      buildPlan({
        kind: 'creator_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${cp}\`]->(c), (n)-[:\`${primaryLocEdge}\`]->(p)`,
        useDistinct: true,
        matchedEdge: true,
        addEdgePredicates: (bind, preds) => {
          preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
          preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
        },
      }),
    );
  }

  if (creatorEdges.length > 0) {
    if (opts.useMultiPropEdge && creatorEdges.length >= 2) {
      const edgeUnion = creatorEdges.map(cp => `\`${cp}\``).join('|');
      return [
        buildPlan({
          kind: 'creator_join',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeUnion}]->(c)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
          },
        }),
      ];
    }
    return creatorEdges.map(cp =>
      buildPlan({
        kind: 'creator_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${cp}\`]->(c)`,
        useDistinct: true,
        matchedEdge: true,
        addEdgePredicates: (bind, preds) => {
          preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
        },
      }),
    );
  }

  if (opts.orLocations && opts.orLocations.length >= 2 && hasAnyLocProp) {
    const singleEdge = (locProp ?? countryProp ?? originProp)!;
    return opts.orLocations
      .slice(0, 2)
      .map(locRaw => normalizeLocationSync(locRaw).canonicalName)
      .filter(Boolean)
      .map(locCanonical =>
        buildPlan({
          kind: 'location_join',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${singleEdge}\`]->(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildLocationPredicate('p', nameProp, locCanonical, bind));
          },
        }),
      );
  }

  if (canonicalLoc && hasAnyLocProp) {
    if (intent.isNearLocation && locProp) {
      return [
        buildPlan({
          kind: 'near_proximity',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
          },
        }),
        buildPlan({
          kind: 'near_proximity',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(reg)<-[:\`${locProp}\`]-(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push('reg <> p');
            preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
          },
        }),
      ];
    }

    if (intent.isOriginLocation || isCountry) {
      const leg1 = intent.isOriginLocation && originProp ? originProp : (locProp ?? originProp ?? countryProp)!;
      const edges: string[] = [leg1];
      if (countryProp && countryProp !== leg1) edges.push(countryProp);
      else if (originProp && originProp !== leg1) edges.push(originProp);
      else if (locProp && locProp !== leg1) edges.push(locProp);

      if (opts.useMultiPropEdge && edges.length >= 2) {
        const edgeUnion = edges
          .slice(0, 2)
          .map(e => `\`${e}\``)
          .join('|');
        return [
          buildPlan({
            kind: 'location_join',
            matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeUnion}]->(p)`,
            useDistinct: true,
            matchedEdge: true,
            addEdgePredicates: (bind, preds) => {
              preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
            },
          }),
        ];
      }
      return edges.slice(0, 2).map(edge =>
        buildPlan({
          kind: 'location_join',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${edge}\`]->(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
          },
        }),
      );
    }

    const singleEdge = (locProp ?? countryProp ?? originProp)!;
    const hqProp = P.headquarters ? escapeIdent(P.headquarters) : null;
    const isOrgOrFounded =
      /\b(?:founded|headquartered|based|formed|incorporated)\b/i.test(intent.rawQuery) ||
      /company|organization|startup|firm|institution|agency|studio|lab|band|group/i.test(targetType.name);
    const locEdgeUnion = (() => {
      if (!opts.useMultiPropEdge) return `\`${singleEdge}\``;
      const expanded = new Set<string>(getSubpropertyClosure(opts.liveGraph ?? null, singleEdge, 4));
      if (isOrgOrFounded) {
        if (hqProp) expanded.add(hqProp);
        expanded.add('7629dc152f8e4b49990e305d6a122dd9'); // location_of_formation
        expanded.add('98412ab636de4bbb95a49fca895b4616'); // headquarters_location
      }
      const list = [...expanded].map(escapeIdent).filter(Boolean).slice(0, 4);
      return list.length >= 2 ? list.map(e => `\`${e}\``).join('|') : `\`${singleEdge}\``;
    })();
    const legs: CompiledGqlSearchPlan[] = [
      buildPlan({
        kind: 'location_join',
        matchClause: `MATCH (n:\`${typeHex}\`)-[:${locEdgeUnion}]->(p)`,
        useDistinct: true,
        matchedEdge: true,
        addEdgePredicates: (bind, preds) => {
          preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
        },
      }),
    ];
    const foldedLoc = foldDiacritics(canonicalLoc);
    if (foldedLoc && foldedLoc !== canonicalLoc) {
      legs.push(
        buildPlan({
          kind: 'location_join',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${singleEdge}\`]->(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildLocationPredicate('p', nameProp, foldedLoc, bind));
          },
        }),
      );
    } else if (locProp && (opts.includeTwoHop ?? true)) {
      legs.push(
        buildPlan({
          kind: 'location_join',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(sub)-[:\`${locProp}\`]->(p)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
          },
        }),
      );
    }
    return legs;
  }

  const qualEdges = [...new Set((opts.qualifierProps ?? []).map(escapeIdent).filter(Boolean))].slice(0, 2);
  if (qualEdges.length > 0 && intent.qualifierTokens.length >= 1 && intent.qualifierTokens.length <= 2) {
    const qualPhrase = intent.qualifierTokens
      .map(t => t.trim())
      .filter(Boolean)
      .join(' ');
    if (qualPhrase.length >= 3) {
      const edgeSpec =
        opts.useMultiPropEdge && qualEdges.length >= 2
          ? qualEdges.map(qp => `\`${qp}\``).join('|')
          : `\`${qualEdges[0]!}\``;
      const titleQual = titleCaseName(qualPhrase);
      const qualPlans: CompiledGqlSearchPlan[] = [];
      if (canUseExactPvSeek(titleQual)) {
        qualPlans.push(
          buildPlan({
            kind: 'typed_filter',
            matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeSpec}]->(q)`,
            useDistinct: true,
            matchedEdge: true,
            addEdgePredicates: (bind, preds) => {
              preds.push(`q.\`${nameProp}\` = ${bind(titleQual)}`);
            },
          }),
        );
      }
      qualPlans.push(
        buildPlan({
          kind: 'typed_filter',
          matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeSpec}]->(q)`,
          useDistinct: true,
          matchedEdge: true,
          addEdgePredicates: (bind, preds) => {
            preds.push(`toLower(q.\`${nameProp}\`) CONTAINS toLower(${bind(qualPhrase)})`);
          },
        }),
      );
      return qualPlans;
    }
  }

  const hasYearProp = Boolean(P.year && escapeIdent(P.year));
  const pubDateProp = P.publicationDate ? escapeIdent(P.publicationDate) : '';
  const hasYearFilter = Boolean(intent.yearRange && (hasYearProp || pubDateProp));
  if (!hasYearFilter && !intent.wantsAuthoritySort) return [];

  const plans: CompiledGqlSearchPlan[] = [];
  if (intent.yearRange && pubDateProp) {
    const pubProps = [...new Set([...props, pubDateProp])].slice(0, 12);
    const pubReturnCols = ['n AS entityId', ...pubProps.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
    const params: Record<string, unknown> = {};
    const minYr = Math.max(1000, Math.min(2100, intent.yearRange.min));
    const maxYr = Math.max(minYr, Math.min(2100, intent.yearRange.max));
    const todayIso = new Date().toISOString().slice(0, 10);
    const maxIso =
      intent.sortIntent === 'newest' && maxYr >= Number(todayIso.slice(0, 4))
        ? todayIso
        : `${String(maxYr).padStart(4, '0')}-12-31`;
    params.p0 = `date:${String(minYr).padStart(4, '0')}-01-01`;
    params.p1 = `date:${maxIso}`;
    const pubOrder =
      intent.sortIntent === 'newest'
        ? ` ORDER BY n.\`${pubDateProp}\` DESC`
        : orderClause || ` ORDER BY n.\`${pubDateProp}\` DESC`;
    plans.push({
      kind: 'typed_filter',
      query: `WITH ONTOLOGY ALIGNMENT MATCH (n:\`${typeHex}\`) WHERE n.\`${pubDateProp}\` >= $p0 AND n.\`${pubDateProp}\` <= $p1 RETURN ${pubReturnCols.join(', ')}${pubOrder} LIMIT ${limit}`,
      params,
      projectedProps: pubProps,
      targetType,
      matchedEdge: true,
    });
  }
  if (hasYearProp || intent.wantsAuthoritySort) {
    plans.push(
      buildPlan({
        kind: 'typed_filter',
        matchClause: `MATCH (n:\`${typeHex}\`)`,
        useDistinct: false,
        matchedEdge: hasYearProp && Boolean(intent.yearRange),
        addEdgePredicates: () => {},
      }),
    );
  }
  return plans;
}

export const compileSearchIntentToGqlPlans = compileSearchIntentToGql;

export function compileFactoidToGql(opts: {
  readonly factoid: FactoidIrSpec;
  readonly ontology: DynamicOntologyIndex;
  readonly answerType: IndexedOntologyType;
  readonly liveOntology?: LiveOntologyGraph | null;
  readonly useMultiPropEdge?: boolean;
  readonly limit?: number;
}): CompiledGqlSearchPlan[] {
  const P = opts.ontology.propIds;
  const nameProp = SYS.Name;
  const seedEdges: Array<string | null | undefined> = (() => {
    switch (opts.factoid.relation) {
      case 'director':
        return [P.director, P.creator];
      case 'author':
        return [P.author, P.authors, P.creator];
      case 'founder':
        return [
          lookupOntologyPropertyId(opts.liveOntology ?? null, 'founder'),
          lookupOntologyPropertyId(opts.liveOntology ?? null, 'founded by'),
          P.creator,
          P.developer,
          P.author,
        ];
      case 'producer':
        return [P.creator, P.performer];
      case 'composer':
        return [P.performer, P.creator];
      case 'location':
        return [P.locatedIn, P.location, P.country, P.headquarters];
      default:
        return [
          P.creator,
          lookupOntologyPropertyId(opts.liveOntology ?? null, 'artist'),
          P.director,
          P.author,
          P.developer,
        ];
    }
  })();
  const expandedEdges: string[] = [];
  for (const raw of seedEdges) {
    if (!raw) continue;
    expandedEdges.push(raw);
    if (opts.liveOntology) {
      for (const sub of getSubpropertyClosure(opts.liveOntology, raw, 6)) {
        expandedEdges.push(sub);
      }
    }
  }
  const maxEdges = opts.useMultiPropEdge ? 6 : 2;
  const edges = [...new Set(expandedEdges.map(escapeIdent).filter(Boolean))].slice(0, maxEdges);
  if (edges.length === 0) return [];

  const props = [SYS.Name, SYS.Description, GEO.Image, SECONDARY_COVER_ID, P.score, P.wikipediaViews]
    .filter((x): x is string => Boolean(x))
    .map(escapeIdent)
    .filter(Boolean);
  const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
  const anchorTitle = titleCaseName(opts.factoid.anchor);
  const altAnchor = /^the\s+/i.test(anchorTitle) ? anchorTitle.replace(/^the\s+/i, '').trim() : `The ${anchorTitle}`;
  const limit = Math.max(4, Math.min(16, opts.limit ?? 10));

  const mk = (edgeExpr: string): CompiledGqlSearchPlan => {
    const params: Record<string, unknown> = {};
    const bind = (val: unknown): string => {
      const k = `p${Object.keys(params).length}`;
      params[k] = val;
      return `$${k}`;
    };
    const basePred = buildLocationPredicate('e', nameProp, anchorTitle, bind);
    const pred =
      altAnchor.length >= 3 && altAnchor.toLowerCase() !== anchorTitle.toLowerCase()
        ? `(${basePred} OR e.\`${nameProp}\` = ${bind(altAnchor)})`
        : basePred;
    return {
      kind: 'factoid_hop',
      query: `WITH ONTOLOGY ALIGNMENT MATCH (e)-[:${edgeExpr}]->(n) WHERE ${pred} RETURN DISTINCT ${returnCols.join(', ')} LIMIT ${limit}`,
      params,
      projectedProps: props,
      targetType: opts.answerType,
      matchedEdge: true,
    };
  };

  if (opts.useMultiPropEdge && edges.length >= 2) {
    return [mk(edges.map(e => `\`${e}\``).join('|'))];
  }
  return edges.map(e => mk(`\`${e}\``));
}

export function compileLandmarkParentToGql(opts: {
  readonly landmarkName: string;
  readonly ontology: DynamicOntologyIndex;
  readonly placeType: IndexedOntologyType;
}): CompiledGqlSearchPlan | null {
  const locProp = opts.ontology.propIds.locatedIn ? escapeIdent(opts.ontology.propIds.locatedIn) : '';
  if (!locProp) return null;
  const nameProp = SYS.Name;
  const params: Record<string, unknown> = {};
  const bind = (val: unknown): string => {
    const k = `p${Object.keys(params).length}`;
    params[k] = val;
    return `$${k}`;
  };
  const pred = buildLocationPredicate('lm', nameProp, titleCaseName(opts.landmarkName), bind);
  return {
    kind: 'landmark_parent',
    query: `WITH ONTOLOGY ALIGNMENT MATCH (lm)-[:\`${locProp}\`]->(n) WHERE ${pred} RETURN DISTINCT n AS entityId, n.\`${nameProp}\` AS p00 LIMIT 4`,
    params,
    projectedProps: [nameProp],
    targetType: opts.placeType,
    matchedEdge: true,
  };
}

export function compileRoleScanToGql(opts: {
  readonly stems: readonly string[];
  readonly roleType: IndexedOntologyType;
  readonly ontology: DynamicOntologyIndex;
  readonly limit?: number;
}): CompiledGqlSearchPlan | null {
  const P = opts.ontology.propIds;
  const typeHex = escapeIdent(opts.roleType.id);
  if (!typeHex || opts.stems.length === 0) return null;

  const props = [SYS.Name, SYS.Description, GEO.Image, SECONDARY_COVER_ID, P.score, P.wikipediaViews]
    .filter((x): x is string => Boolean(x))
    .map(escapeIdent)
    .filter(Boolean);

  const params: Record<string, unknown> = {};
  const descProp = SYS.Description;
  const predicates = opts.stems.slice(0, 3).map((stem, idx) => {
    const key = `s${idx}`;
    params[key] = stem.toLowerCase();
    return `toLower(n.\`${descProp}\`) CONTAINS $${key}`;
  });

  const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
  const orderAuth = P.score ?? P.wikipediaViews;
  const orderClause = orderAuth ? ` ORDER BY n.\`${escapeIdent(orderAuth)}\` DESC` : '';
  const limit = Math.max(5, Math.min(40, opts.limit ?? 24));

  return {
    kind: 'role_scan',
    query: `WITH ONTOLOGY ALIGNMENT MATCH (n:\`${typeHex}\`) WHERE ${predicates.join(' AND ')} RETURN ${returnCols.join(', ')}${orderClause} LIMIT ${limit}`,
    params,
    projectedProps: props,
    targetType: opts.roleType,
    matchedEdge: true,
  };
}

export function compileAuthorityScanToGql(opts: {
  readonly targetType: IndexedOntologyType;
  readonly ontology: DynamicOntologyIndex;
  readonly projectedProps: readonly string[];
  readonly limit?: number;
}): CompiledGqlSearchPlan | null {
  const { targetType, ontology } = opts;
  const typeHex = escapeIdent(targetType.id);
  const authProp = targetType.authorityPropId ?? ontology.propIds.score ?? ontology.propIds.wikipediaViews;
  const authHex = authProp ? escapeIdent(authProp) : '';
  if (!typeHex || !authHex) return null;

  const rawProps = [...opts.projectedProps];
  if (!rawProps.some(p => escapeIdent(p) === authHex)) {
    rawProps.push(authHex);
  }
  const props = [...new Set(rawProps.map(escapeIdent).filter(Boolean))].slice(0, 12);
  const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
  const limit = Math.max(8, Math.min(36, opts.limit ?? 28));
  return {
    kind: 'authority_scan',
    query: `WITH ONTOLOGY ALIGNMENT MATCH (n:\`${typeHex}\`) RETURN ${returnCols.join(', ')} ORDER BY n.\`${authHex}\` DESC LIMIT ${limit}`,
    params: {},
    projectedProps: props,
    targetType,
    matchedEdge: false,
  };
}

function gqlValueToRawCell(val: unknown): SearchWireRawCell {
  if (val === null || val === undefined) return { type: 'none' };
  if (Array.isArray(val)) {
    return {
      type: 'list',
      items: val
        .filter(v => v !== null && v !== undefined)
        .map(v => {
          if (typeof v === 'object' && v !== null && 'id' in v) {
            const raw = String((v as { id: unknown }).id);
            const id = isValidHexId(raw) ? normalizeHexId(raw) : raw.trim().toLowerCase();
            return {
              type: 'entity' as const,
              id,
              name: typeof (v as { name?: unknown }).name === 'string' ? (v as { name: string }).name : undefined,
              imageUrl:
                typeof (v as { imageUrl?: unknown }).imageUrl === 'string'
                  ? (resolveMediaUrl((v as { imageUrl: string }).imageUrl) ?? undefined)
                  : undefined,
            };
          }
          return typeof v === 'number'
            ? { type: 'scalar' as const, value: v }
            : { type: 'scalar' as const, value: String(v) };
        }),
    };
  }
  if (typeof val === 'object' && 'id' in val) {
    const obj = val as { id: unknown; name?: unknown; imageUrl?: unknown };
    const raw = String(obj.id);
    const id = isValidHexId(raw) ? normalizeHexId(raw) : raw.trim().toLowerCase();
    return {
      type: 'entity',
      id,
      name: typeof obj.name === 'string' ? obj.name : undefined,
      imageUrl: typeof obj.imageUrl === 'string' ? (resolveMediaUrl(obj.imageUrl) ?? undefined) : undefined,
    };
  }
  if (typeof val === 'number' || typeof val === 'boolean') return { type: 'scalar', value: val };
  return { type: 'scalar', value: String(val) };
}

/**
 * Decodes Relay `POST /v1/query` rows while preserving per-row `spaceId` provenance
 * whenever Relay supplies it on the entity cell or row envelope (falling back to `defaultSpaceId`).
 */
export function decodeRelayGqlRows(
  rawRows: ReadonlyArray<Record<string, unknown> | unknown[]>,
  projectedProps: readonly string[],
  defaultSpaceId: string,
): DecodedGqlSearchRow[] {
  const out: DecodedGqlSearchRow[] = [];
  for (const rawRow of rawRows) {
    let entityId = '';
    let rowSpace = defaultSpaceId;
    const cells: Record<string, SearchWireRawCell> = {};

    if (Array.isArray(rawRow)) {
      const rawId = rawRow[0];
      if (typeof rawId === 'object' && rawId !== null) {
        const obj = rawId as { id?: unknown; spaceId?: unknown; space?: unknown };
        const idStr = String(obj.id ?? '');
        entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
        const sp = String(obj.spaceId ?? obj.space ?? '');
        if (isValidHexId(sp)) rowSpace = normalizeHexId(sp);
      } else {
        const idStr = String(rawId ?? '');
        entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
      }
      for (let i = 0; i < projectedProps.length; i++) {
        const val = rawRow[i + 1];
        const prop = projectedProps[i];
        if (prop && val !== undefined && val !== null) {
          cells[prop] = gqlValueToRawCell(val);
        }
      }
    } else if (rawRow && typeof rawRow === 'object') {
      const obj = rawRow as Record<string, unknown>;
      const spRaw = String(obj.spaceId ?? obj.sourceSpace ?? '');
      if (isValidHexId(spRaw)) rowSpace = normalizeHexId(spRaw);
      const rawId = obj.entityId ?? obj.n ?? obj.id;
      if (typeof rawId === 'object' && rawId !== null) {
        const entObj = rawId as { id?: unknown; spaceId?: unknown; space?: unknown };
        const idStr = String(entObj.id ?? '');
        entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
        const entSp = String(entObj.spaceId ?? entObj.space ?? '');
        if (isValidHexId(entSp)) rowSpace = normalizeHexId(entSp);
      } else {
        const idStr = String(rawId ?? '');
        entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
      }
      for (let i = 0; i < projectedProps.length; i++) {
        const prop = projectedProps[i]!;
        const alias = `p${String(i).padStart(2, '0')}`;
        const val = obj[alias] ?? obj[prop];
        if (val !== undefined && val !== null) {
          cells[prop] = gqlValueToRawCell(val);
        }
      }
    }

    if (!entityId) continue;
    out.push({ entityId, sourceSpace: rowSpace, cells });
  }
  return out;
}

export interface RelayGqlTransportConfig {
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly breaker?: CircuitBreaker;
  readonly fetchImpl?: typeof fetch;
}

const defaultGqlBreaker = new CircuitBreaker({ cooldownMs: 15_000, failureThreshold: 6 });

export function resetGqlCircuitBreaker(): void {
  defaultGqlBreaker.reset();
}

export function isGqlCircuitOpen(): boolean {
  return defaultGqlBreaker.isOpen();
}

function readServerEnv(key: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return (proc?.env?.[key] ?? '').trim();
}

export function isRelayGqlEnabled(explicitToken?: string, breaker: CircuitBreaker = defaultGqlBreaker): boolean {
  if (breaker.isOpen()) return false;
  if (readServerEnv('GEO_LIVE_TEST') === '0' && explicitToken === undefined) return false;
  return Boolean((explicitToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim());
}

/**
 * Executes a compiled ISO GQL search query against Relay (`POST /v1/query`).
 */
export async function executeRelaySearchGql(opts: {
  readonly compiled: CompiledGqlSearchPlan;
  readonly spaceIds: readonly string[];
  readonly global?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly breaker?: CircuitBreaker;
}): Promise<DecodedGqlSearchRow[] | null> {
  if (opts.signal?.aborted) return null;
  const breaker = opts.breaker ?? defaultGqlBreaker;
  if (!breaker.canPass()) return null;
  if (readServerEnv('GEO_LIVE_TEST') === '0' && opts.relayToken === undefined) return null;
  const relayToken = (opts.relayToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim();
  if (!relayToken) return null;

  const isGlobal = Boolean(opts.global ?? opts.compiled.global);
  const spaces = isGlobal ? [] : [...new Set(opts.spaceIds.map(escapeIdent).filter(Boolean))].slice(0, 32);
  if (!isGlobal && spaces.length === 0) return null;

  const relayOrigin = (
    opts.relayOrigin ??
    (readServerEnv('GEO_RELAY_ORIGIN') || 'https://relay.geobrowser.io')
  ).replace(/\/+$/, '');
  const f = opts.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 1_500);
  const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await f(`${relayOrigin}/v1/query`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'GeoSDK-Search/2.3',
        authorization: `Bearer ${relayToken}`,
      },
      body: JSON.stringify({
        ...(isGlobal ? { global: true } : { spaceIds: spaces }),
        query: opts.compiled.query,
        params: opts.compiled.params,
        limit: 30,
      }),
      signal: requestSignal,
    });

    if (res.status === 401 || res.status === 402 || res.status === 403) {
      breaker.tripAuthOrQuota();
      return null;
    }
    if (!res.ok) {
      // Never trip the global GQL circuit breaker on per-query 4xx (`400`/`404`/`422`) or
      // transient backpressure (`429`/`503`/`504`) — otherwise a brief pipeline flush or a single
      // slow query would disable GQL creator/geo joins across all queries.
      if (res.status >= 500 && res.status !== 503 && res.status !== 504) {
        breaker.recordFailure({ callerSignal: opts.signal });
      }
      return null;
    }

    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      rows?: Array<Record<string, unknown> | unknown[]>;
    };
    if (data.ok === false || data.error || !Array.isArray(data.rows)) {
      return null;
    }
    breaker.recordSuccess();
    return decodeRelayGqlRows(data.rows, opts.compiled.projectedProps, spaces[0] ?? '');
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    if (!opts.signal?.aborted && !isAbortError(err) && !isTimeout) {
      breaker.recordFailure({ callerSignal: opts.signal, error: err });
    }
    return null;
  }
}

export async function fetchOntologyNonIndexedTypeIds(opts?: {
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly breaker?: CircuitBreaker;
}): Promise<string[]> {
  const breaker = opts?.breaker ?? defaultGqlBreaker;
  if (!isRelayGqlEnabled(opts?.relayToken, breaker)) return [];
  const relayToken = (opts?.relayToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim();
  if (!relayToken) return [];
  const relayOrigin = (
    opts?.relayOrigin ??
    (readServerEnv('GEO_RELAY_ORIGIN') || 'https://relay.geobrowser.io')
  ).replace(/\/+$/, '');
  const f = opts?.fetchImpl ?? fetch;
  try {
    const res = await f(`${relayOrigin}/v1/query`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'GeoSDK-Search/2.3',
        authorization: `Bearer ${relayToken}`,
      },
      body: JSON.stringify({
        spaceIds: [ONTOLOGY_SPACE_ID],
        query: `MATCH (n) WHERE n.\`${SHOULD_INDEX_PROP_ID}\` = false RETURN n AS id LIMIT 200`,
      }),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 1_500),
    });
    if (res.status === 401 || res.status === 402 || res.status === 403) {
      breaker.tripAuthOrQuota();
      return [];
    }
    if (!res.ok) return [];
    const data = (await res.json()) as {
      ok?: boolean;
      rows?: Array<Record<string, unknown> | unknown[]>;
    };
    if (data.ok === false || !Array.isArray(data.rows)) return [];
    const ids: string[] = [];
    for (const row of data.rows) {
      const raw = Array.isArray(row) ? row[0] : (row.id ?? row.n ?? row.entityId);
      const str =
        typeof raw === 'object' && raw !== null && 'id' in raw
          ? String((raw as { id: unknown }).id)
          : String(raw ?? '');
      if (isValidHexId(str)) ids.push(normalizeHexId(str));
    }
    return [...new Set(ids)];
  } catch {
    return [];
  }
}
