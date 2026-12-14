/**
 * Schema-driven Dynamic Ontology Index (`OntologySeed -> DynamicOntologyIndex`).
 *
 * Platform-neutral: takes a pure `OntologySeed` (derivable from Space schemas, Relay `/spaces`,
 * or Geo Browser's `DefinitionRegistry`) with zero UI/renderer coupling.
 */
import type { GeoOntologySchema } from '../types';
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
/**
 * Compiles a pure `OntologySeed` into an indexed `DynamicOntologyIndex` with domain-affinity
 * primary Space ranking and per-Type authority property inference.
 */
export declare function buildDynamicOntologyIndex(seed: OntologySeed): DynamicOntologyIndex;
/**
 * Schema-driven resolution of creator relation property IDs (`director`, `author`, `performer`,
 * `developer`, `creator`) from `(creatorVerb, targetType, ontology)`.
 * Single owner replacing scattered regex switches.
 */
export declare function resolveCreatorEdgeIds(opts: {
    readonly creatorVerb: CreatorVerb | null;
    readonly targetType?: IndexedOntologyType | null;
    readonly ontology: DynamicOntologyIndex;
}): string[];
export declare const LIVE_ONTOLOGY_SPACE_ID = "666b6cf365e248329359cb7393cca449";
export declare const ONTOLOGY_TYPE_ENTITY_ID = "e7d737c536764c609fa16aa64a8c90ad";
export declare const ONTOLOGY_PROPERTY_ENTITY_ID = "808a04ceb21c4d888ad12e240613e5ca";
/** Canonical live Ontology `"Subtype of"` property UUID (1,113+ edges in Ontology Space). */
export declare const SUBTYPE_OF_PROPERTY_ID = "6a4f07e509ea42e89b297bf421caea6f";
/** Canonical live Ontology `"Target types"` property UUID. */
export declare const TARGET_TYPES_PROPERTY_ID = "9eea393f17dd4971a62ea603e8bfec20";
/** Canonical live Ontology `"Should Index"` property UUID (`false` marks internal/non-indexed Types). */
export declare const SHOULD_INDEX_PROPERTY_ID = "7aec2d9bdf1e4c159e6b40aeea35da3b";
export interface LiveOntologyTypeRecord {
    readonly id: string;
    readonly name: string;
}
export interface LiveOntologySubtypeEdge {
    readonly subtypeId: string;
    readonly supertypeId: string;
}
export interface LiveOntologyPropertyRecord {
    readonly id: string;
    readonly name: string;
}
export interface LiveOntologyGraph {
    readonly loadedAt: number;
    readonly typeNameById: ReadonlyMap<string, string>;
    readonly typeIdsByPhrase: ReadonlyMap<string, readonly string[]>;
    readonly directSubtypesById: ReadonlyMap<string, readonly string[]>;
    readonly directSupertypesById: ReadonlyMap<string, readonly string[]>;
    readonly subtypeClosureById: ReadonlyMap<string, readonly string[]>;
    readonly supertypeClosureById: ReadonlyMap<string, readonly string[]>;
    readonly propIdByNameLower: ReadonlyMap<string, string>;
    readonly nonIndexedTypeIds: ReadonlySet<string>;
}
/** Pure constructor for `LiveOntologyGraph` (0 I/O, 100% deterministic & unit-testable). */
export declare function buildLiveOntologyGraph(opts: {
    readonly types: readonly LiveOntologyTypeRecord[];
    readonly subtypeEdges: readonly LiveOntologySubtypeEdge[];
    readonly properties?: readonly LiveOntologyPropertyRecord[];
    readonly nonIndexedTypeIds?: readonly string[];
    readonly loadedAt?: number;
}): LiveOntologyGraph;
/** Builds a `LiveOntologyGraph` directly from Relay's `GET /v1/knowledge/ontology` response. */
export declare function buildLiveOntologyGraphFromSchema(schema: GeoOntologySchema, loadedAt?: number): LiveOntologyGraph;
/** Returns `[typeId, ...transitiveSubtypes]` capped at `max` (default 32 = GeoDB `MAX_TYPE_FILTER`). */
export declare function getSubtypeClosure(graph: LiveOntologyGraph | null, typeId: string, max?: number): string[];
/** Returns transitive supertype ancestors of `typeId` (excluding `typeId` itself). */
export declare function getSupertypeAncestors(graph: LiveOntologyGraph | null, typeId: string): string[];
/** True iff `candidateTypeId` equals `targetTypeId` OR is a transitive subtype of `targetTypeId`. */
export declare function isSubtypeOrSame(graph: LiveOntologyGraph | null, candidateTypeId: string, targetTypeId: string): boolean;
/**
 * Expands a list of requested Type IDs with their transitive `Subtype of` closures
 * (deduplicated, capped at `max` <= 32, and sorted ascending for GeoDB's `wire/search.zig:typesAscending` invariant).
 */
export declare function expandTypeIdsWithSubtypes(graph: LiveOntologyGraph | null, baseTypeIds: readonly string[], max?: number): string[];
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
export declare function expandPushdownTypeIds(graph: LiveOntologyGraph | null, preferredTypes: readonly IndexedOntologyType[], max?: number, _ontology?: DynamicOntologyIndex): string[];
/** Resolves any of the 534+ live Ontology Types by normalized phrase (singular/plural/camelCase). */
export declare function resolveLiveOntologyTypesByPhrase(graph: LiveOntologyGraph | null, phrase: string): LiveOntologyTypeRecord[];
/** Looks up a live Ontology Property UUID by lowercase/normalized name (e.g. `"population"`, `"runtime"`). */
export declare function lookupOntologyPropertyId(graph: LiveOntologyGraph | null, ...candidateNames: string[]): string | null;
/**
 * Reconciles `preferredTypes` against `LiveOntologyGraph` (inheriting subtype spaces & closures for
 * abstract supertypes like `Organization`) or resolves unbundled Ontology Types from `qualifierTokens`.
 */
export declare function reconcileTypesWithLiveOntology(opts: {
    readonly preferredTypes: readonly IndexedOntologyType[];
    readonly qualifierTokens: readonly string[];
    readonly ontology: DynamicOntologyIndex;
    readonly liveGraph: LiveOntologyGraph | null;
}): IndexedOntologyType[];
/** Synchronous 0ms getter for the hot search path. */
export declare function getCachedLiveOntologyGraph(): LiveOntologyGraph | null;
/** Test helper to inject or clear a hermetic `LiveOntologyGraph` without network calls. */
export declare function setCachedLiveOntologyGraphForTests(graph: LiveOntologyGraph | null): void;
/**
 * Warms the live Ontology Taxonomy & Property DAG (`Ontology` Space `666b6cf3...`):
 *   1. Fast path (1 anonymous HTTP GET): `GET /v1/knowledge/ontology` (`~15ms` cached in Relay RAM,
 *      zero bearer token required when Relay emits `subtypeEdges` + full 534+ Types).
 *   2. Automatic fallback: 3 parallel paginated ISO GQL calls when connected to an older Relay node.
 */
export declare function warmLiveOntologyGraph(opts?: {
    readonly timeoutMs?: number;
    readonly fetchImpl?: typeof fetch;
    readonly relayOrigin?: string;
    readonly relayToken?: string;
    readonly force?: boolean;
}): Promise<LiveOntologyGraph | null>;
//# sourceMappingURL=ontology.d.ts.map