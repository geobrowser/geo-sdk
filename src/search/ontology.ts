/**
 * Schema-driven Dynamic Ontology Index (`OntologySeed -> DynamicOntologyIndex`).
 *
 * Platform-neutral: takes a pure `OntologySeed` (derivable from Space schemas, Relay `/spaces`,
 * or Geo Browser's `DefinitionRegistry`) with zero UI/renderer coupling.
 */

import { isValidHexId, normalizeHexId, ONTOLOGY_SPACE_ID, SYS } from '../relay/identity.js';
import type { GeoOntologySchema } from '../relay/types.js';
import {
  HEAD_NOUN_SYNONYMS,
  NON_PLACE_MODIFIER_WORDS,
  normalizePhrase,
  splitCamelCase,
  stemEnglishWord,
} from './lexicon.js';
import { SingleflightGroup } from './state-machines.js';

export type CreatorVerb = 'directed' | 'written' | 'composed' | 'painted' | 'designed' | 'created';

export interface IndexedOntologyType {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly phrases: readonly string[];
  readonly spaceIds: readonly string[];
  readonly appIds: readonly string[];
  readonly primarySpaceIds: readonly string[];
  readonly primaryAppIds: readonly string[];
  readonly authorityPropId: string | null;
}

export interface OntologyPropertyMap {
  readonly locatedIn: string | null;
  readonly location: string | null;
  readonly country: string | null;
  readonly city: string | null;
  readonly headquarters: string | null;
  readonly countryOfOrigin: string | null;
  readonly streetAddress: string | null;
  readonly genre: string | null;
  readonly genres: string | null;
  readonly cuisine: string | null;
  readonly artMovement: string | null;
  readonly author: string | null;
  readonly authors: string | null;
  readonly director: string | null;
  readonly performer: string | null;
  readonly creator: string | null;
  readonly architect: string | null;
  readonly designer: string | null;
  readonly composer: string | null;
  readonly founder: string | null;
  readonly score: string | null;
  readonly wikipediaViews: string | null;
  readonly averageRating: string | null;
  readonly michelinStars: string | null;
  readonly bestFor: string | null;
  readonly bestSeason: string | null;
  readonly year: string | null;
  readonly publicationDate: string | null;
  readonly sport: string | null;
  readonly architecturalStyle: string | null;
  readonly priceTier: string | null;
  readonly developer: string | null;
}

export interface DynamicOntologyIndex {
  readonly typesById: ReadonlyMap<string, IndexedOntologyType>;
  readonly typesByPhrase: ReadonlyMap<string, readonly IndexedOntologyType[]>;
  readonly propIds: OntologyPropertyMap;
  readonly canonicalHubSpaces: readonly string[];
  readonly spaceCatalogPrompt: string;
}

export interface OntologySeedType {
  readonly id: string;
  readonly name: string;
  readonly label?: string;
}

export interface OntologySeedApp {
  readonly id: string;
  readonly label: string;
  readonly spaces: readonly string[];
  readonly typeRefs: ReadonlyArray<{
    readonly typeId: string;
    readonly name?: string;
    readonly label?: string;
    readonly weight: number;
    readonly authorityOrderPropIds?: readonly string[];
  }>;
}

export interface OntologySeed {
  readonly types: readonly OntologySeedType[];
  readonly apps: readonly OntologySeedApp[];
  readonly propIds: Partial<OntologyPropertyMap>;
  readonly priorityAppOrder?: readonly string[];
}

const DEFAULT_PRIORITY_APPS = [
  'travel',
  'places',
  'dining',
  'cooking',
  'people',
  'music',
  'film',
  'books',
  'art',
  'fashion',
  'ai',
  'science',
  'architecture',
  'sports',
  'history',
  'video-games',
  'companies',
] as const;

function safeNormHex(raw: string | null | undefined): string | null {
  if (!raw || !isValidHexId(raw)) return null;
  return normalizeHexId(raw);
}

/**
 * Compiles a pure `OntologySeed` into an indexed `DynamicOntologyIndex` with domain-affinity
 * primary Space ranking and per-Type authority property inference.
 */
export function buildDynamicOntologyIndex(seed: OntologySeed): DynamicOntologyIndex {
  const typeMeta = new Map<
    string,
    {
      id: string;
      name: string;
      label: string;
      phrases: Set<string>;
      appScores: Map<string, number>;
      appSpaces: Map<string, string[]>;
      orderPropCounts: Map<string, number>;
    }
  >();

  const ensureType = (rawId: string, name: string, label?: string) => {
    const id = safeNormHex(rawId);
    if (!id) return null;
    let entry = typeMeta.get(id);
    const human = label || splitCamelCase(name);
    if (!entry) {
      entry = {
        id,
        name,
        label: human,
        phrases: new Set<string>(),
        appScores: new Map<string, number>(),
        appSpaces: new Map<string, string[]>(),
        orderPropCounts: new Map<string, number>(),
      };
      typeMeta.set(id, entry);
    }
    const normName = normalizePhrase(splitCamelCase(name));
    if (normName) entry.phrases.add(normName);
    const normLabel = normalizePhrase(human);
    if (normLabel) entry.phrases.add(normLabel);
    const compact = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const syns = HEAD_NOUN_SYNONYMS[compact];
    if (syns) {
      for (const s of syns) {
        const ns = normalizePhrase(s);
        if (ns) entry.phrases.add(ns);
      }
    }
    return entry;
  };

  for (const t of seed.types) {
    ensureType(t.id, t.name, t.label);
  }

  const catalogEntries: string[] = [];
  const appMap = new Map<string, OntologySeedApp>();

  for (const app of seed.apps) {
    appMap.set(app.id, app);
    const spaces = [...new Set(app.spaces.map(safeNormHex).filter((x): x is string => x !== null))];
    if (spaces[0]) {
      catalogEntries.push(`${app.label}:${spaces[0]}`);
    }
    const appLabelNorm = normalizePhrase(app.label);
    const appIdNorm = normalizePhrase(app.id);
    const appLabelWords = new Set([...appLabelNorm.split(/\s+/), ...appIdNorm.split(/\s+/)].filter(Boolean));

    for (const ref of app.typeRefs) {
      const entry = ref.name
        ? ensureType(ref.typeId, ref.name, ref.label)
        : (typeMeta.get(safeNormHex(ref.typeId) ?? '') ?? null);
      if (!entry) continue;
      let bonus = 0;
      if (!entry.appScores.has(app.id)) {
        for (const p of entry.phrases) {
          if (
            p === appLabelNorm ||
            p === appIdNorm ||
            (p.length >= 3 && appLabelWords.has(p)) ||
            (p.length >= 5 && [...appLabelWords].some(aw => aw.length >= 5 && aw.slice(0, 5) === p.slice(0, 5)))
          ) {
            bonus = 80;
            break;
          }
        }
      }
      entry.appScores.set(app.id, (entry.appScores.get(app.id) ?? 0) + ref.weight + bonus);
      if (spaces.length > 0 && !entry.appSpaces.has(app.id)) {
        entry.appSpaces.set(app.id, spaces);
      }
      for (const op of ref.authorityOrderPropIds ?? []) {
        const pid = safeNormHex(op);
        if (pid) {
          entry.orderPropCounts.set(pid, (entry.orderPropCounts.get(pid) ?? 0) + 1);
        }
      }
    }
  }

  const scoreProp = safeNormHex(seed.propIds.score);
  const wikiViewsProp = safeNormHex(seed.propIds.wikipediaViews);
  const typesById = new Map<string, IndexedOntologyType>();
  const typesByPhrase = new Map<string, IndexedOntologyType[]>();

  for (const raw of typeMeta.values()) {
    const rankedApps = [...raw.appScores.entries()].sort((a, b) => b[1] - a[1]);
    const bestAppScore = rankedApps[0]?.[1] ?? 0;
    const appIds = rankedApps.map(([aid]) => aid);
    const primaryAppIds =
      rankedApps.length <= 4
        ? appIds
        : rankedApps
            .filter(([, sc], idx) => idx === 0 || (sc >= Math.max(20, bestAppScore * 0.3) && idx < 4))
            .map(([aid]) => aid);

    const collectBreadthFirstSpaces = (aids: readonly string[]): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const aid of aids) {
        const home0 = raw.appSpaces.get(aid)?.[0];
        if (home0 && !seen.has(home0)) {
          seen.add(home0);
          out.push(home0);
        }
      }
      for (const aid of aids) {
        for (const sid of (raw.appSpaces.get(aid) ?? []).slice(1)) {
          if (!seen.has(sid)) {
            seen.add(sid);
            out.push(sid);
          }
        }
      }
      return out;
    };

    const spaceIds = collectBreadthFirstSpaces(appIds);
    const primarySpaceIds = collectBreadthFirstSpaces(primaryAppIds);
    let authorityPropId: string | null = scoreProp ?? wikiViewsProp;
    if (raw.orderPropCounts.size > 0) {
      const sortedOrders = [...raw.orderPropCounts.entries()].sort((a, b) => b[1] - a[1]);
      authorityPropId = sortedOrders[0]![0];
    }

    const item: IndexedOntologyType = {
      id: raw.id,
      name: raw.name,
      label: raw.label,
      phrases: [...raw.phrases],
      spaceIds,
      appIds,
      primarySpaceIds: primarySpaceIds.length > 0 ? primarySpaceIds : spaceIds.slice(0, 3),
      primaryAppIds: primaryAppIds.length > 0 ? primaryAppIds : appIds.slice(0, 3),
      authorityPropId,
    };
    typesById.set(item.id, item);
    for (const phrase of item.phrases) {
      const list = typesByPhrase.get(phrase);
      if (list) list.push(item);
      else typesByPhrase.set(phrase, [item]);
    }
  }

  const hubSpaces: string[] = [];
  const seenHub = new Set<string>();
  const priorityOrder = seed.priorityAppOrder ?? DEFAULT_PRIORITY_APPS;
  for (const slug of priorityOrder) {
    const app = appMap.get(slug);
    if (!app) continue;
    const sids = app.spaces.map(safeNormHex).filter((x): x is string => x !== null);
    for (const sid of sids.slice(0, 2)) {
      if (!seenHub.has(sid) && hubSpaces.length < 30) {
        seenHub.add(sid);
        hubSpaces.push(sid);
      }
    }
  }

  const p = seed.propIds;
  return {
    typesById,
    typesByPhrase,
    propIds: {
      locatedIn: safeNormHex(p.locatedIn),
      location: safeNormHex(p.location),
      country: safeNormHex(p.country),
      city: safeNormHex(p.city),
      headquarters: safeNormHex(p.headquarters),
      countryOfOrigin: safeNormHex(p.countryOfOrigin),
      streetAddress: safeNormHex(p.streetAddress),
      genre: safeNormHex(p.genre),
      genres: safeNormHex(p.genres),
      cuisine: safeNormHex(p.cuisine),
      artMovement: safeNormHex(p.artMovement),
      author: safeNormHex(p.author),
      authors: safeNormHex(p.authors),
      director: safeNormHex(p.director),
      performer: safeNormHex(p.performer),
      creator: safeNormHex(p.creator),
      architect: safeNormHex(p.architect),
      designer: safeNormHex(p.designer),
      composer: safeNormHex(p.composer),
      founder: safeNormHex(p.founder),
      score: scoreProp,
      wikipediaViews: wikiViewsProp,
      averageRating: safeNormHex(p.averageRating),
      michelinStars: safeNormHex(p.michelinStars),
      bestFor: safeNormHex(p.bestFor),
      bestSeason: safeNormHex(p.bestSeason),
      year: safeNormHex(p.year),
      publicationDate: safeNormHex(p.publicationDate),
      sport: safeNormHex(p.sport),
      architecturalStyle: safeNormHex(p.architecturalStyle),
      priceTier: safeNormHex(p.priceTier),
      developer: safeNormHex(p.developer),
    },
    canonicalHubSpaces: hubSpaces,
    spaceCatalogPrompt: catalogEntries.slice(0, 48).join(', '),
  };
}

/**
 * Schema-driven resolution of creator relation property IDs (`director`, `author`, `performer`,
 * `developer`, `creator`) from `(creatorVerb, targetType, ontology)`.
 * Single owner replacing scattered regex switches.
 */
export function resolveCreatorEdgeIds(opts: {
  readonly creatorVerb: CreatorVerb | null;
  readonly targetType?: IndexedOntologyType | null;
  readonly ontology: DynamicOntologyIndex;
}): string[] {
  const P = opts.ontology.propIds;
  const typeName = (opts.targetType?.name || '').toLowerCase();
  const candidates: Array<string | null> = (() => {
    if (opts.creatorVerb === 'painted' || /artwork|painting|sculpture/.test(typeName)) {
      return [P.creator, P.author];
    }
    if (opts.creatorVerb === 'directed' || /film|movie|tvseries|show/.test(typeName)) {
      return [P.director, P.creator];
    }
    if (opts.creatorVerb === 'written' || /book|novel|article|poem/.test(typeName)) {
      return [P.author, P.authors, P.creator];
    }
    if (opts.creatorVerb === 'designed' || /building|landmark|architecture/.test(typeName)) {
      return [P.architect, P.designer, P.creator];
    }
    if (opts.creatorVerb === 'composed' || /album|song|music/.test(typeName)) {
      return [P.performer, P.composer, P.creator];
    }
    if (/company|organization|startup/.test(typeName)) {
      return [P.founder, P.creator];
    }
    if (/videogame|boardgame|software|aimodel/.test(typeName)) {
      return [P.developer, P.creator];
    }
    return [P.creator, P.architect, P.designer, P.founder, P.author, P.authors, P.director, P.performer, P.developer];
  })();
  return [...new Set(candidates.filter((x): x is string => Boolean(x)))];
}

const GENERIC_QUALIFIER_PROP_NAMES = [
  'genre',
  'genres',
  'cuisine',
  'cuisines',
  'art movement',
  'movement',
  'architectural style',
  'style',
  'sport',
  'discipline',
  'category',
  'medium',
  'material',
  'era',
  'period',
  'fashion era',
  'best for',
  'best season',
  'price tier',
] as const;

/**
 * Purely schema-driven resolver for classification/qualifier entity-relation properties
 * (`Genre`, `Cuisine`, `Architectural style`, `Art movement`, `Sport`, `Fashion era`, etc.)
 * applicable to `targetType` when turning `<qualifier> <type>` queries (`"jazz bands"`,
 * `"sci-fi movies"`, `"italian restaurants"`, `"gothic cathedrals"`) into 1-RTT GQL joins.
 * Zero hardcoded entity values, genres, cuisines, or Space IDs.
 */
export function resolveQualifierEdgeIds(opts: {
  readonly targetType?: IndexedOntologyType | null;
  readonly ontology: DynamicOntologyIndex;
  readonly liveGraph?: LiveOntologyGraph | null;
}): string[] {
  const P = opts.ontology.propIds;
  const typeName = (opts.targetType?.name || '').toLowerCase();
  const candidates: Array<string | null> = [];

  if (/music|band|group|musician|singer|artist|album|song|record/.test(typeName)) {
    candidates.push(P.genre, P.genres);
  } else if (/film|movie|tv|series|show|book|novel|game|work|podcast|comic|anime/.test(typeName)) {
    candidates.push(P.genre, P.genres);
  } else if (/restaurant|cafe|bar|bakery|dining|dish|recipe|food|eatery|bistro/.test(typeName)) {
    candidates.push(P.cuisine, P.bestFor, P.priceTier);
  } else if (/building|landmark|church|cathedral|architecture|monument|bridge|museum/.test(typeName)) {
    candidates.push(P.architecturalStyle, P.artMovement);
  } else if (/artwork|painting|sculpture|visual|fashion|garment|design/.test(typeName)) {
    candidates.push(P.artMovement, P.architecturalStyle);
  } else if (/sport|team|athlete|league|match|tournament/.test(typeName)) {
    candidates.push(P.sport);
  } else {
    candidates.push(
      P.genre,
      P.genres,
      P.cuisine,
      P.artMovement,
      P.architecturalStyle,
      P.sport,
      P.bestFor,
      P.bestSeason,
    );
  }

  // Also pull any matching classification properties discovered dynamically in the live Ontology DAG.
  if (opts.liveGraph) {
    const dynamic = lookupOntologyPropertyId(opts.liveGraph, ...GENERIC_QUALIFIER_PROP_NAMES);
    if (dynamic && candidates.length === 0) candidates.push(dynamic);
    for (const nm of GENERIC_QUALIFIER_PROP_NAMES) {
      const pid = opts.liveGraph.propIdByNameLower.get(nm);
      if (!pid) continue;
      if (
        (/music|band|group|musician|album|song|film|movie|book|novel|game/.test(typeName) &&
          (nm === 'genre' || nm === 'genres')) ||
        (/restaurant|cafe|bar|dining|recipe|food/.test(typeName) && nm.startsWith('cuisine')) ||
        (/building|architecture|church|cathedral/.test(typeName) && nm.includes('style')) ||
        (/artwork|painting|sculpture/.test(typeName) && nm.includes('movement')) ||
        (/fashion|garment/.test(typeName) && (nm.includes('era') || nm.includes('style'))) ||
        (/sport|team|athlete/.test(typeName) && nm === 'sport')
      ) {
        candidates.push(pid);
      }
    }
  }

  return [...new Set(candidates.filter((x): x is string => Boolean(x)))].slice(0, 3);
}

// ─── Unified Live Ontology Taxonomy & Property DAG (`Ontology` Space `666b6cf3...`) ───

export const LIVE_ONTOLOGY_SPACE_ID = ONTOLOGY_SPACE_ID;
export const ONTOLOGY_TYPE_ENTITY_ID = 'e7d737c536764c609fa16aa64a8c90ad';
export const ONTOLOGY_PROPERTY_ENTITY_ID = '808a04ceb21c4d888ad12e240613e5ca';
/** Canonical live Ontology `"Subtype of"` property UUID (1,113+ edges in Ontology Space). */
export const SUBTYPE_OF_PROPERTY_ID = '6a4f07e509ea42e89b297bf421caea6f';
/** Canonical live Ontology `"Target types"` property UUID. */
export const TARGET_TYPES_PROPERTY_ID = '9eea393f17dd4971a62ea603e8bfec20';
/** Canonical live Ontology `"Should Index"` property UUID (`false` marks internal/non-indexed Types). */
export const SHOULD_INDEX_PROPERTY_ID = '7aec2d9bdf1e4c159e6b40aeea35da3b';

export interface LiveOntologyTypeRecord {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly spaceIds?: readonly string[];
}

export interface LiveOntologySubtypeEdge {
  readonly subtypeId: string;
  readonly supertypeId: string;
}

export interface LiveOntologySubpropertyEdge {
  readonly subpropertyId: string;
  readonly superpropertyId: string;
}

export interface LiveOntologyEquivalentPropertyEdge {
  readonly propertyId: string;
  readonly equivalentId: string;
}

export interface LiveOntologyInverseEdge {
  readonly propertyId: string;
  readonly inverseId: string;
}

export interface LiveOntologyUnit {
  readonly id: string;
  readonly name: string;
  readonly dimensionId: string | null;
  readonly dimensionName: string | null;
  readonly scale: number;
  readonly offset: number;
}

export interface LiveOntologyPropertyRecord {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly valueType?: string | null;
  readonly inverseLabel?: string | null;
  readonly unitId?: string | null;
  readonly maxCount?: number;
}

export interface LiveOntologySpaceRecord {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface LiveOntologyGraph {
  readonly loadedAt: number;
  readonly versionId: string | null;
  readonly typeNameById: ReadonlyMap<string, string>;
  readonly typeIdsByPhrase: ReadonlyMap<string, readonly string[]>;
  readonly typeSpaceIdsById: ReadonlyMap<string, readonly string[]>;
  readonly directSubtypesById: ReadonlyMap<string, readonly string[]>;
  readonly directSupertypesById: ReadonlyMap<string, readonly string[]>;
  readonly subtypeClosureById: ReadonlyMap<string, readonly string[]>;
  readonly supertypeClosureById: ReadonlyMap<string, readonly string[]>;
  readonly propIdByNameLower: ReadonlyMap<string, string>;
  readonly subpropertyClosureById: ReadonlyMap<string, readonly string[]>;
  readonly inversePropertyById: ReadonlyMap<string, string>;
  readonly unitsById: ReadonlyMap<string, LiveOntologyUnit>;
  readonly unitsByNameLower: ReadonlyMap<string, LiveOntologyUnit>;
  readonly nonIndexedTypeIds: ReadonlySet<string>;
  readonly spaces: readonly LiveOntologySpaceRecord[];
  readonly spaceById: ReadonlyMap<string, LiveOntologySpaceRecord>;
}

const ONTOLOGY_GRAPH_TTL_MS = 30 * 60_000;
let cachedOntologyGraph: LiveOntologyGraph | null = null;
const ontologyWarmSingleflight = new SingleflightGroup<string, LiveOntologyGraph | null>();

/** Pure constructor for `LiveOntologyGraph` (0 I/O, 100% deterministic & unit-testable). */
export function buildLiveOntologyGraph(opts: {
  readonly types: readonly LiveOntologyTypeRecord[];
  readonly subtypeEdges: readonly LiveOntologySubtypeEdge[];
  readonly subpropertyEdges?: readonly LiveOntologySubpropertyEdge[];
  readonly equivalentPropertyEdges?: readonly LiveOntologyEquivalentPropertyEdge[];
  readonly inverseEdges?: readonly LiveOntologyInverseEdge[];
  readonly units?: readonly LiveOntologyUnit[];
  readonly typeRoutes?: ReadonlyArray<{ readonly typeId: string; readonly spaceIds: readonly string[] }>;
  readonly properties?: readonly LiveOntologyPropertyRecord[];
  readonly nonIndexedTypeIds?: readonly string[];
  readonly spaces?: readonly LiveOntologySpaceRecord[];
  readonly versionId?: string | null;
  readonly loadedAt?: number;
}): LiveOntologyGraph {
  const typeNameById = new Map<string, string>();
  const phraseMap = new Map<string, Set<string>>();
  const directTypeSpaces = new Map<string, string[]>();

  const registerPhrase = (phrase: string, tid: string) => {
    const clean = normalizePhrase(phrase);
    if (!clean) return;
    let set = phraseMap.get(clean);
    if (!set) {
      set = new Set();
      phraseMap.set(clean, set);
    }
    set.add(tid);
    const stemmed = clean.split(/\s+/).map(stemEnglishWord).join(' ');
    if (stemmed && stemmed !== clean) {
      let sset = phraseMap.get(stemmed);
      if (!sset) {
        sset = new Set();
        phraseMap.set(stemmed, sset);
      }
      sset.add(tid);
    }
  };

  const appendTypeSpaces = (tid: string, rawSpaces: readonly string[]) => {
    let list = directTypeSpaces.get(tid);
    if (!list) {
      list = [];
      directTypeSpaces.set(tid, list);
    }
    for (const rs of rawSpaces) {
      const sid = safeNormHex(rs);
      if (sid && !list.includes(sid) && list.length < 8) list.push(sid);
    }
  };

  for (const t of opts.types) {
    const id = safeNormHex(t.id);
    const name = t.name.trim();
    if (!id || !name) continue;
    typeNameById.set(id, name);
    registerPhrase(name, id);
    const split = splitCamelCase(name);
    if (split && split.toLowerCase() !== name.toLowerCase()) {
      registerPhrase(split, id);
    }
    for (const alias of t.aliases ?? []) {
      if (alias.trim()) registerPhrase(alias.trim(), id);
    }
    if (t.spaceIds && t.spaceIds.length > 0) appendTypeSpaces(id, t.spaceIds);
  }

  for (const route of opts.typeRoutes ?? []) {
    const tid = safeNormHex(route.typeId);
    if (tid && route.spaceIds.length > 0) appendTypeSpaces(tid, route.spaceIds);
  }

  const directSub = new Map<string, Set<string>>();
  const directSup = new Map<string, Set<string>>();
  for (const edge of opts.subtypeEdges) {
    const sub = safeNormHex(edge.subtypeId);
    const sup = safeNormHex(edge.supertypeId);
    if (!sub || !sup || sub === sup) continue;
    let subs = directSub.get(sup);
    if (!subs) {
      subs = new Set();
      directSub.set(sup, subs);
    }
    subs.add(sub);
    let sups = directSup.get(sub);
    if (!sups) {
      sups = new Set();
      directSup.set(sub, sups);
    }
    sups.add(sup);
  }

  const allNodeIds = new Set<string>([
    ...typeNameById.keys(),
    ...directSub.keys(),
    ...directSup.keys(),
    ...directTypeSpaces.keys(),
  ]);
  const bfsClosure = (start: string, adj: ReadonlyMap<string, ReadonlySet<string>>, cap: number): string[] => {
    const visited = new Set<string>([start]);
    const queue: string[] = [start];
    while (queue.length > 0 && visited.size < cap) {
      const cur = queue.shift()!;
      const nexts = adj.get(cur);
      if (!nexts) continue;
      for (const nx of nexts) {
        if (!visited.has(nx)) {
          visited.add(nx);
          queue.push(nx);
          if (visited.size >= cap) break;
        }
      }
    }
    return [...visited];
  };

  const subtypeClosureById = new Map<string, readonly string[]>();
  const supertypeClosureById = new Map<string, readonly string[]>();
  for (const id of allNodeIds) {
    subtypeClosureById.set(id, bfsClosure(id, directSub, 64));
    supertypeClosureById.set(id, bfsClosure(id, directSup, 32));
  }

  const typeSpaceIdsById = new Map<string, readonly string[]>();
  for (const id of allNodeIds) {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const subId of subtypeClosureById.get(id) ?? [id]) {
      for (const sid of directTypeSpaces.get(subId) ?? []) {
        if (!seen.has(sid) && merged.length < 8) {
          seen.add(sid);
          merged.push(sid);
        }
      }
      if (merged.length >= 8) break;
    }
    if (merged.length > 0) typeSpaceIdsById.set(id, merged);
  }

  const propIdByNameLower = new Map<string, string>();
  const registerPropKey = (rawKey: string, pid: string) => {
    const k = rawKey.trim().toLowerCase();
    if (!k) return;
    if (!propIdByNameLower.has(k)) propIdByNameLower.set(k, pid);
    const norm = normalizePhrase(k);
    if (norm && !propIdByNameLower.has(norm)) propIdByNameLower.set(norm, pid);
  };
  for (const p of opts.properties ?? []) {
    const id = safeNormHex(p.id);
    if (!id || !p.name.trim()) continue;
    registerPropKey(p.name, id);
    for (const al of p.aliases ?? []) registerPropKey(al, id);
    if (p.inverseLabel) registerPropKey(p.inverseLabel, id);
  }

  // Downward `SubpropertyOf ∪ symmetric(EquivalentProperty)` closure (bounded <= 24 per DR-214 §3.4).
  const propAdj = new Map<string, Set<string>>();
  const addPropEdge = (from: string, to: string) => {
    if (!from || !to || from === to) return;
    let s = propAdj.get(from);
    if (!s) {
      s = new Set();
      propAdj.set(from, s);
    }
    s.add(to);
  };
  for (const e of opts.subpropertyEdges ?? []) {
    const sub = safeNormHex(e.subpropertyId);
    const sup = safeNormHex(e.superpropertyId);
    if (sub && sup) addPropEdge(sup, sub);
  }
  for (const e of opts.equivalentPropertyEdges ?? []) {
    const a = safeNormHex(e.propertyId);
    const b = safeNormHex(e.equivalentId);
    if (a && b) {
      addPropEdge(a, b);
      addPropEdge(b, a);
    }
  }
  const subpropertyClosureById = new Map<string, readonly string[]>();
  for (const pid of propAdj.keys()) {
    subpropertyClosureById.set(pid, bfsClosure(pid, propAdj, 24));
  }

  const inversePropertyById = new Map<string, string>();
  for (const e of opts.inverseEdges ?? []) {
    const a = safeNormHex(e.propertyId);
    const b = safeNormHex(e.inverseId);
    if (a && b && a !== b) {
      if (!inversePropertyById.has(a)) inversePropertyById.set(a, b);
      if (!inversePropertyById.has(b)) inversePropertyById.set(b, a);
    }
  }

  const unitsById = new Map<string, LiveOntologyUnit>();
  const unitsByNameLower = new Map<string, LiveOntologyUnit>();
  for (const u of opts.units ?? []) {
    const uid = safeNormHex(u.id);
    const nm = u.name.trim();
    if (!uid || !nm || !Number.isFinite(u.scale) || u.scale === 0) continue;
    const rec: LiveOntologyUnit = {
      id: uid,
      name: nm,
      dimensionId: safeNormHex(u.dimensionId),
      dimensionName: u.dimensionName?.trim() || null,
      scale: u.scale,
      offset: Number.isFinite(u.offset) ? u.offset : 0,
    };
    unitsById.set(uid, rec);
    unitsByNameLower.set(nm.toLowerCase(), rec);
  }

  const nonIndexedTypeIds = new Set<string>();
  for (const rawId of opts.nonIndexedTypeIds ?? []) {
    const id = safeNormHex(rawId);
    if (id) nonIndexedTypeIds.add(id);
  }

  const spaces: LiveOntologySpaceRecord[] = [];
  const spaceById = new Map<string, LiveOntologySpaceRecord>();
  for (const s of opts.spaces ?? []) {
    const sid = safeNormHex(s.id);
    const name = s.name.trim();
    if (!sid || !name || spaceById.has(sid)) continue;
    const rec: LiveOntologySpaceRecord = {
      id: sid,
      name,
      ...(s.description?.trim() ? { description: s.description.trim() } : {}),
    };
    spaces.push(rec);
    spaceById.set(sid, rec);
  }

  return {
    loadedAt: opts.loadedAt ?? Date.now(),
    versionId: opts.versionId ?? null,
    typeNameById,
    typeIdsByPhrase: new Map([...phraseMap.entries()].map(([k, v]) => [k, [...v]])),
    typeSpaceIdsById,
    directSubtypesById: new Map([...directSub.entries()].map(([k, v]) => [k, [...v]])),
    directSupertypesById: new Map([...directSup.entries()].map(([k, v]) => [k, [...v]])),
    subtypeClosureById,
    supertypeClosureById,
    propIdByNameLower,
    subpropertyClosureById,
    inversePropertyById,
    unitsById,
    unitsByNameLower,
    nonIndexedTypeIds,
    spaces,
    spaceById,
  };
}

/** Builds a `LiveOntologyGraph` directly from Relay's `GET /v1/ontology` response. */
export function buildLiveOntologyGraphFromSchema(
  schema: GeoOntologySchema,
  loadedAt?: number,
  spaces?: readonly LiveOntologySpaceRecord[],
): LiveOntologyGraph {
  const types: LiveOntologyTypeRecord[] = [];
  const subtypeEdges: LiveOntologySubtypeEdge[] = [...(schema.subtypeEdges ?? [])];
  const nonIndexed = new Set<string>(schema.nonIndexedTypeIds ?? []);
  for (const t of schema.types ?? []) {
    if (t.name) {
      types.push({
        id: t.id,
        name: t.name,
        aliases: t.aliases,
        spaceIds: t.spaceIds,
      });
    }
    if (t.shouldIndex === false) nonIndexed.add(t.id);
    for (const sup of t.subtypeOf ?? []) {
      subtypeEdges.push({ subtypeId: t.id, supertypeId: sup });
    }
  }
  const properties: LiveOntologyPropertyRecord[] = [];
  for (const p of schema.properties ?? []) {
    if (p.name) {
      properties.push({
        id: p.id,
        name: p.name,
        aliases: p.aliases,
        valueType: p.valueType,
        inverseLabel: p.inverseLabel,
        unitId: p.unitId,
        maxCount: p.maxCount,
      });
    }
  }
  const units: LiveOntologyUnit[] = (schema.units ?? []).map(u => ({
    id: u.id,
    name: u.name,
    dimensionId: u.dimensionId ?? null,
    dimensionName: u.dimensionName ?? null,
    scale: u.scale,
    offset: u.offset,
  }));
  return buildLiveOntologyGraph({
    types,
    subtypeEdges,
    subpropertyEdges: schema.subpropertyEdges,
    equivalentPropertyEdges: schema.equivalentPropertyEdges,
    inverseEdges: schema.inverseEdges,
    units,
    typeRoutes: schema.typeRoutes,
    properties,
    nonIndexedTypeIds: [...nonIndexed],
    spaces,
    versionId: schema.versionId ?? null,
    loadedAt,
  });
}

/** Returns `[propId, ...subpropertiesAndEquivalents]` capped at `max` (`DR-214` §3.4). */
export function getSubpropertyClosure(graph: LiveOntologyGraph | null, propId: string, max = 8): string[] {
  const norm = safeNormHex(propId);
  if (!norm) return [];
  if (!graph) return [norm];
  const closure = graph.subpropertyClosureById.get(norm);
  if (!closure || closure.length === 0) return [norm];
  return closure.slice(0, max);
}

/** Returns the symmetric `sys.InverseOf` property UUID of `propId`, or `null` if none exists. */
export function getInversePropertyId(graph: LiveOntologyGraph | null, propId: string): string | null {
  const norm = safeNormHex(propId);
  if (!graph || !norm) return null;
  return graph.inversePropertyById.get(norm) ?? null;
}

/** Converts a numeric value in `unitName` to SI base value `(value + offset) * scale` (`DR-214` §3.5). */
export function convertUnitToSi(
  graph: LiveOntologyGraph | null,
  value: number,
  unitName: string,
): { readonly value: number; readonly dimensionId: string | null } | null {
  if (!graph || !Number.isFinite(value)) return null;
  const u = graph.unitsByNameLower.get(unitName.trim().toLowerCase());
  if (!u) return null;
  return { value: (value + u.offset) * u.scale, dimensionId: u.dimensionId };
}

/** Returns `[typeId, ...transitiveSubtypes]` capped at `max` (default 32 = GeoDB `MAX_TYPE_FILTER`). */
export function getSubtypeClosure(graph: LiveOntologyGraph | null, typeId: string, max = 32): string[] {
  const norm = safeNormHex(typeId);
  if (!norm) return [];
  if (!graph) return [norm];
  const closure = graph.subtypeClosureById.get(norm);
  if (!closure || closure.length === 0) return [norm];
  return closure.slice(0, max);
}

/** Returns transitive supertype ancestors of `typeId` (excluding `typeId` itself). */
export function getSupertypeAncestors(graph: LiveOntologyGraph | null, typeId: string): string[] {
  const norm = safeNormHex(typeId);
  if (!graph || !norm) return [];
  const closure = graph.supertypeClosureById.get(norm);
  if (!closure || closure.length <= 1) return [];
  return closure.slice(1);
}

/** True iff `candidateTypeId` equals `targetTypeId` OR is a transitive subtype of `targetTypeId`. */
export function isSubtypeOrSame(
  graph: LiveOntologyGraph | null,
  candidateTypeId: string,
  targetTypeId: string,
): boolean {
  const cand = safeNormHex(candidateTypeId);
  const target = safeNormHex(targetTypeId);
  if (!cand || !target) return false;
  if (cand === target) return true;
  if (!graph) return false;
  const ancestors = graph.supertypeClosureById.get(cand);
  return Boolean(ancestors && ancestors.includes(target));
}

/**
 * Expands a list of requested Type IDs with their transitive `Subtype of` closures
 * (deduplicated, capped at `max` <= 32, and sorted ascending for GeoDB's `wire/search.zig:typesAscending` invariant).
 */
export function expandTypeIdsWithSubtypes(
  graph: LiveOntologyGraph | null,
  baseTypeIds: readonly string[],
  max = 32,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of baseTypeIds) {
    const id = safeNormHex(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) return out.sort();
  }
  if (!graph) return out.sort();
  for (const raw of baseTypeIds) {
    const norm = safeNormHex(raw);
    if (!norm) continue;
    const closure = graph.subtypeClosureById.get(norm);
    if (!closure) continue;
    for (const subId of closure) {
      if (seen.has(subId)) continue;
      seen.add(subId);
      out.push(subId);
      if (out.length >= max) return out.sort();
    }
  }
  return out.sort();
}

/**
 * Purely schema-driven wire pushdown selector (`0` hardcoded type names!):
 *   - Concrete domain types hosted by Space App shelves (`t.appIds.length > 0`, e.g. `Album`,
 *     `BoardGame`, `HikingTrail`, `Building`, `Film`, `Book`, `Artwork`, `Company`, `Bar`, `Person`)
 *     push down ONLY `[t.id]` (`len === 1`), avoiding multi-shard `types.len * group_n` fan-out.
 *   - Abstract / umbrella Ontology supertypes with `0` direct app shelves (`t.appIds.length === 0`,
 *     e.g. `Organization`, `Place`, `Creative Work`, `Scholarly Work`) expand into their transitive
 *     `Subtype of` closure (sorted ascending & deduped, capped at `max`).
 *   - Client-side `isSubtypeOrSame` always evaluates the full 534-Type `Subtype of` DAG in 0ms.
 */
export function expandPushdownTypeIds(
  graph: LiveOntologyGraph | null,
  preferredTypes: readonly IndexedOntologyType[],
  max = 8,
  _ontology?: DynamicOntologyIndex,
): string[] {
  if (preferredTypes.length === 0) return [];
  const out = new Set<string>();
  for (const t of preferredTypes) {
    const norm = safeNormHex(t.id);
    if (!norm) continue;
    if (graph && t.appIds.length === 0) {
      const closure = expandTypeIdsWithSubtypes(graph, [norm], max + 1);
      // If an umbrella supertype has more than `max` subtypes (e.g. `Organization` -> 52 subtypes),
      // pushing down a truncated slice both silently drops valid subtypes and exceeds GeoDB's
      // multi-space search Claim budget (`8 spaces * 16 types -> 503 ResourceExhausted`).
      // Returning `[]` runs unfiltered hybrid search in ~115ms while client-side `isSubtypeOrSame`
      // evaluates all 52 subtypes in 0ms.
      if (closure.length > max) return [];
      for (const subId of closure) {
        out.add(subId);
        if (out.size > max) return [];
      }
      continue;
    }
    out.add(norm);
    if (out.size > max) return [];
  }
  return [...out].sort();
}

/** Resolves any of the 534+ live Ontology Types by normalized phrase (singular/plural/camelCase). */
export function resolveLiveOntologyTypesByPhrase(
  graph: LiveOntologyGraph | null,
  phrase: string,
): LiveOntologyTypeRecord[] {
  if (!graph) return [];
  const norm = normalizePhrase(phrase);
  if (!norm) return [];
  const stemmed = norm.split(/\s+/).map(stemEnglishWord).join(' ');
  const ids = graph.typeIdsByPhrase.get(norm) ?? graph.typeIdsByPhrase.get(stemmed);
  if (!ids || ids.length === 0) return [];
  return ids.map(id => ({ id, name: graph.typeNameById.get(id) ?? '' })).filter(t => Boolean(t.name));
}

/** Looks up a live Ontology Property UUID by lowercase/normalized name (e.g. `"population"`, `"runtime"`). */
export function lookupOntologyPropertyId(graph: LiveOntologyGraph | null, ...candidateNames: string[]): string | null {
  if (!graph) return null;
  for (const raw of candidateNames) {
    const low = raw.trim().toLowerCase();
    const hit = graph.propIdByNameLower.get(low) ?? graph.propIdByNameLower.get(normalizePhrase(low));
    if (hit) return hit;
  }
  return null;
}

/**
 * Reconciles `preferredTypes` against `LiveOntologyGraph` (inheriting subtype spaces & closures for
 * abstract supertypes like `Organization`) or resolves unbundled Ontology Types from `qualifierTokens`.
 */
export function reconcileTypesWithLiveOntology(opts: {
  readonly preferredTypes: readonly IndexedOntologyType[];
  readonly qualifierTokens: readonly string[];
  readonly ontology: DynamicOntologyIndex;
  readonly liveGraph: LiveOntologyGraph | null;
}): IndexedOntologyType[] {
  const { preferredTypes, qualifierTokens, ontology, liveGraph } = opts;
  if (!liveGraph) return [...preferredTypes];

  const canonicalHubSet = new Set(ontology.canonicalHubSpaces);
  const buildLiveIndexedType = (first: LiveOntologyTypeRecord, base?: IndexedOntologyType): IndexedOntologyType => {
    const subs = expandTypeIdsWithSubtypes(liveGraph, [first.id], 16);
    const liveRoutedSpaces = liveGraph.typeSpaceIdsById.get(first.id) ?? [];
    const basePrimary = base?.primarySpaceIds ?? [];
    const baseSpaces = base?.spaceIds ?? [];
    const baseSpaceSet = new Set([...basePrimary, ...baseSpaces]);
    // Curated Space App primary spaces ALWAYS take precedence over live `typeRoutes`.
    // For concrete curated types (`basePrimary.length > 0`), inherit dedicated leaf subspaces
    // from `liveRoutedSpaces` (e.g. Musicians `3f263c`, Museums `26ff37`, Film `d68071`) AFTER
    // `basePrimary`, while rejecting unrelated root hub spaces (`canonicalHubSpaces`, e.g. `AI`
    // or `Cooking`) that live `typeRoutes` can attach due to incidental mentions.
    const safeLiveSpaces =
      basePrimary.length > 0
        ? liveRoutedSpaces.filter(sid => baseSpaceSet.has(sid) || !canonicalHubSet.has(sid))
        : liveRoutedSpaces;
    const inheritedSpaces = [
      ...new Set([
        ...basePrimary,
        ...safeLiveSpaces,
        ...baseSpaces,
        ...subs.flatMap(sid => ontology.typesById.get(sid)?.primarySpaceIds ?? []),
        ...subs.flatMap(sid =>
          (liveGraph.typeSpaceIdsById.get(sid) ?? []).filter(
            s => basePrimary.length === 0 || baseSpaceSet.has(s) || !canonicalHubSet.has(s),
          ),
        ),
        ...ontology.canonicalHubSpaces,
      ]),
    ].slice(0, 8);
    const primarySpaces =
      base && base.appIds.length > 0 && basePrimary.length > 0
        ? [...new Set([...basePrimary, ...safeLiveSpaces])].slice(0, 4)
        : inheritedSpaces.slice(0, 4);
    return {
      id: first.id,
      name: first.name,
      label: base?.label || splitCamelCase(first.name) || first.name,
      phrases: base?.phrases ?? [normalizePhrase(first.name)],
      spaceIds: inheritedSpaces,
      primarySpaceIds: primarySpaces,
      appIds: base?.appIds ?? [],
      primaryAppIds: base?.primaryAppIds ?? [],
      authorityPropId: base?.authorityPropId ?? ontology.propIds.score ?? ontology.propIds.wikipediaViews,
    };
  };

  if (preferredTypes.length > 0) {
    return preferredTypes.map(t => {
      const liveRouted = liveGraph.typeSpaceIdsById.get(t.id);
      if (liveGraph.typeNameById.has(t.id)) {
        const hasNewSubspaceRoute = Boolean(liveRouted?.some(s => !t.spaceIds.includes(s) && !canonicalHubSet.has(s)));
        if (t.appIds.length > 0 && t.primarySpaceIds.length > 0 && !hasNewSubspaceRoute) {
          return t;
        }
        return buildLiveIndexedType({ id: t.id, name: liveGraph.typeNameById.get(t.id)! }, t);
      }
      const liveHit = resolveLiveOntologyTypesByPhrase(liveGraph, t.name)[0];
      if (!liveHit) return t;
      return buildLiveIndexedType(liveHit, t);
    });
  }

  for (let n = Math.min(3, qualifierTokens.length); n >= 1; n--) {
    for (let i = 0; i <= qualifierTokens.length - n; i++) {
      const phrase = qualifierTokens.slice(i, i + n).join(' ');
      if (phrase.length < 3 || NON_PLACE_MODIFIER_WORDS.has(phrase.toLowerCase())) continue;
      const liveHit = resolveLiveOntologyTypesByPhrase(liveGraph, phrase)[0];
      if (liveHit) {
        const existing = ontology.typesById.get(liveHit.id);
        return [buildLiveIndexedType(liveHit, existing)];
      }
    }
  }
  return [];
}

/**
 * Schema-driven space selector for untyped global lookups (0 hardcoded type names!):
 * ranks spaces from `LiveOntologyGraph.typeSpaceIdsById` by how many distinct Ontology types
 * declare them as their primary route (`[0]`), excluding already-scheduled spaces.
 */
export function selectTopOntologyRoutedSpaces(
  graph: LiveOntologyGraph | null,
  excludeSpaceIds: Iterable<string> = [],
  max = 8,
): string[] {
  if (!graph || max <= 0) return [];
  const excluded = new Set<string>();
  for (const raw of excludeSpaceIds) {
    const norm = safeNormHex(raw);
    if (norm) excluded.add(norm);
  }
  const counts = new Map<string, number>();
  for (const spaceIds of graph.typeSpaceIdsById.values()) {
    const primary = spaceIds[0];
    if (!primary || excluded.has(primary)) continue;
    counts.set(primary, (counts.get(primary) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, max)
    .map(([sid]) => sid);
}

/** Synchronous 0ms getter for the hot search path. */
export function getCachedLiveOntologyGraph(): LiveOntologyGraph | null {
  if (cachedOntologyGraph && Date.now() - cachedOntologyGraph.loadedAt < ONTOLOGY_GRAPH_TTL_MS) {
    return cachedOntologyGraph;
  }
  return null;
}

/** Test helper to inject or clear a hermetic `LiveOntologyGraph` without network calls. */
export function setCachedLiveOntologyGraphForTests(graph: LiveOntologyGraph | null): void {
  cachedOntologyGraph = graph;
}

async function runPaginatedOntologyGql(opts: {
  relayOrigin: string;
  relayToken: string;
  query: string;
  maxPages: number;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<Array<Record<string, unknown>>> {
  const allRows: Array<Record<string, unknown>> = [];
  let cursor: string | null = null;
  for (let page = 0; page < opts.maxPages; page++) {
    const body: Record<string, unknown> = {
      query: opts.query,
      spaceIds: [LIVE_ONTOLOGY_SPACE_ID],
      limit: 250,
    };
    if (cursor) body.cursor = cursor;
    const res = await opts.fetchImpl(`${opts.relayOrigin}/v1/query`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${opts.relayToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!res.ok) break;
    const data = (await res.json()) as {
      ok?: boolean;
      rows?: Array<Record<string, unknown>>;
      hasMore?: boolean;
      nextCursor?: string | null;
    };
    if (!data.ok || !Array.isArray(data.rows) || data.rows.length === 0) break;
    allRows.push(...data.rows);
    if (!data.hasMore || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return allRows;
}

function extractHexField(val: unknown): string {
  if (typeof val === 'string') return safeNormHex(val) ?? '';
  if (val && typeof val === 'object' && 'id' in val) {
    return safeNormHex(String((val as { id: unknown }).id)) ?? '';
  }
  return '';
}

/**
 * Warms the live Ontology Taxonomy & Property DAG (`Ontology` Space `666b6cf3...`):
 *   1. Fast path (1 anonymous HTTP GET): `GET /v1/ontology` (`~15ms` cached in Relay RAM,
 *      zero bearer token required when Relay emits `subtypeEdges` + full 534+ Types).
 *   2. Automatic fallback: 3 parallel paginated ISO GQL calls when connected to an older Relay node.
 */
export async function warmLiveOntologyGraph(opts?: {
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly force?: boolean;
}): Promise<LiveOntologyGraph | null> {
  if (!opts?.force) {
    const existing = getCachedLiveOntologyGraph();
    if (existing) return existing;
  }

  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  if (env.GEO_LIVE_TEST === '0' && !opts?.fetchImpl) return null;
  const relayOrigin = (opts?.relayOrigin ?? env.GEO_RELAY_ORIGIN ?? 'https://relay.geobrowser.io').replace(/\/+$/, '');
  const relayToken = (opts?.relayToken ?? env.GEO_RELAY_TOKEN ?? '').trim();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? 2_000;

  return ontologyWarmSingleflight.run(relayOrigin, async () => {
    // 1. Try 1-RTT anonymous `GET /v1/ontology` + public Space catalog in parallel
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (relayToken) headers.authorization = `Bearer ${relayToken}`;
      const [res, spacesRes] = await Promise.all([
        fetchImpl(`${relayOrigin}/v1/ontology`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        }),
        fetchImpl(`${relayOrigin}/v1/spaces?kind=onchain&limit=3000`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        }).catch(() => null),
      ]);
      if (res.ok) {
        const schema = (await res.json()) as GeoOntologySchema;
        let spaces: LiveOntologySpaceRecord[] = [];
        if (spacesRes?.ok) {
          try {
            const payload = (await spacesRes.json()) as {
              readonly spaces?: ReadonlyArray<{
                readonly id?: string;
                readonly name?: string;
                readonly description?: string;
              }>;
            };
            spaces = (payload.spaces ?? [])
              .filter((s): s is { id: string; name: string; description?: string } =>
                Boolean(s.id && s.name && s.name.trim().length > 0),
              )
              .map(s => ({ id: s.id, name: s.name, ...(s.description ? { description: s.description } : {}) }));
          } catch {
            spaces = [];
          }
        }
        const hasSubtypeDag =
          (schema.subtypeEdges?.length ?? 0) > 0 || Boolean(schema.types?.some(t => (t.subtypeOf?.length ?? 0) > 0));
        if (hasSubtypeDag && (schema.types?.length ?? 0) > 0) {
          const graph = buildLiveOntologyGraphFromSchema(schema, undefined, spaces);
          cachedOntologyGraph = graph;
          return graph;
        }
      }
    } catch {
      // Fall through to GQL fallback
    }

    // 2. Fallback to paginated ISO GQL against pre-upgrade Relay servers
    if (!relayToken) return null;
    try {
      const nameProp = SYS.Name;
      const [typeRows, edgeRows, propRows, nonIndexedRows] = await Promise.all([
        runPaginatedOntologyGql({
          relayOrigin,
          relayToken,
          query: `MATCH (t:\`${ONTOLOGY_TYPE_ENTITY_ID}\`) RETURN t AS id, t.\`${nameProp}\` AS name LIMIT 250`,
          maxPages: 4,
          timeoutMs,
          fetchImpl,
        }),
        runPaginatedOntologyGql({
          relayOrigin,
          relayToken,
          query: `MATCH (a)-[:\`${SUBTYPE_OF_PROPERTY_ID}\`]->(b) RETURN a AS sub, a.\`${nameProp}\` AS subName, b AS sup, b.\`${nameProp}\` AS supName LIMIT 250`,
          maxPages: 6,
          timeoutMs,
          fetchImpl,
        }),
        runPaginatedOntologyGql({
          relayOrigin,
          relayToken,
          query: `MATCH (p:\`${ONTOLOGY_PROPERTY_ENTITY_ID}\`) RETURN p AS id, p.\`${nameProp}\` AS name LIMIT 250`,
          maxPages: 8,
          timeoutMs,
          fetchImpl,
        }),
        runPaginatedOntologyGql({
          relayOrigin,
          relayToken,
          query: `MATCH (t:\`${ONTOLOGY_TYPE_ENTITY_ID}\`) WHERE t.\`${SHOULD_INDEX_PROPERTY_ID}\` = false RETURN t AS id LIMIT 250`,
          maxPages: 1,
          timeoutMs,
          fetchImpl,
        }),
      ]);

      const types: LiveOntologyTypeRecord[] = [];
      for (const r of typeRows) {
        const id = extractHexField(r.id);
        const name = typeof r.name === 'string' ? r.name.trim() : '';
        if (id && name) types.push({ id, name });
      }
      const subtypeEdges: LiveOntologySubtypeEdge[] = [];
      const seenTypeIds = new Set(types.map(t => t.id));
      for (const r of edgeRows) {
        const subtypeId = extractHexField(r.sub);
        const supertypeId = extractHexField(r.sup);
        if (subtypeId && supertypeId) {
          subtypeEdges.push({ subtypeId, supertypeId });
          const subName = typeof r.subName === 'string' ? r.subName.trim() : '';
          if (subName && !seenTypeIds.has(subtypeId)) {
            seenTypeIds.add(subtypeId);
            types.push({ id: subtypeId, name: subName });
          }
          const supName = typeof r.supName === 'string' ? r.supName.trim() : '';
          if (supName && !seenTypeIds.has(supertypeId)) {
            seenTypeIds.add(supertypeId);
            types.push({ id: supertypeId, name: supName });
          }
        }
      }
      const properties: LiveOntologyPropertyRecord[] = [];
      for (const r of propRows) {
        const id = extractHexField(r.id);
        const name = typeof r.name === 'string' ? r.name.trim() : '';
        if (id && name) properties.push({ id, name });
      }
      const nonIndexedTypeIds = nonIndexedRows.map(r => extractHexField(r.id)).filter(Boolean);

      if (types.length === 0 && subtypeEdges.length === 0) return null;
      const graph = buildLiveOntologyGraph({ types, subtypeEdges, properties, nonIndexedTypeIds });
      cachedOntologyGraph = graph;
      return graph;
    } catch {
      return null;
    }
  });
}
