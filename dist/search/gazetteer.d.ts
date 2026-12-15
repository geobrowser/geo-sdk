/**
 * Instance-scoped Place, Food/Cuisine, Creator & Space-Hierarchy Gazetteer (`GazetteerStore`)
 * plus pure 0ms pre-nominal slot refinement (`LA restaurants`, `Tokyo sushi`, `NYC cocktail bars`).
 *
 * Uses `BoundedTtlCache` + `SingleflightGroup` (zero unbounded module-level Maps).
 */
import type { DynamicOntologyIndex } from './ontology';
import type { ParsedNlIntent } from './plan-ir';
import { BoundedTtlCache, SingleflightGroup } from './state-machines';
export interface PlaceAuthorityEntry {
    readonly id: string;
    readonly name: string;
    readonly views: number;
    readonly isDestination: boolean;
    readonly isCountry?: boolean;
    readonly spaceId?: string;
}
export interface CachedSpaceTreeSnapshot {
    readonly spaceNameById: ReadonlyMap<string, string>;
    readonly childrenByParent: ReadonlyMap<string, readonly string[]>;
    readonly validSpaceIds: ReadonlySet<string>;
    readonly nonIndexedSpaceIds: ReadonlySet<string>;
}
/**
 * Bounded, instance-owned gazetteer cache store (replaces module-global Maps).
 */
export declare class GazetteerStore {
    readonly places: BoundedTtlCache<string, readonly PlaceAuthorityEntry[]>;
    readonly placesInflight: SingleflightGroup<string, readonly PlaceAuthorityEntry[]>;
    readonly foodLexicons: BoundedTtlCache<string, ReadonlySet<string>>;
    readonly foodInflight: SingleflightGroup<string, ReadonlySet<string>>;
    readonly creators: BoundedTtlCache<string, {
        readonly ids: string[];
        readonly canonicalName: string | null;
    }>;
    readonly foodProbes: BoundedTtlCache<string, boolean>;
    readonly spaceTrees: BoundedTtlCache<string, CachedSpaceTreeSnapshot>;
    readonly spaceTreesInflight: SingleflightGroup<string, CachedSpaceTreeSnapshot>;
    clear(): void;
}
export declare const PRE_NOMINAL_DEMONYMS: ReadonlySet<string>;
export declare const GEO_VENUE_TYPE_NAMES: ReadonlySet<string>;
export declare const FOOD_TITLE_STOPWORDS: ReadonlySet<string>;
/**
 * Pure algorithmic matcher for place abbreviations, initialisms, and nicknames against GeoDB's
 * Place authority index (`sf -> San Francisco`, `nyc -> New York City`, `vegas -> Las Vegas`).
 */
export declare function matchPlaceAbbreviation(phrase: string, entries: readonly PlaceAuthorityEntry[], limit?: number): Array<PlaceAuthorityEntry & {
    matchScore: number;
}>;
/**
 * 0ms synchronous lookup against the warmed `PlaceAuthorityEntry[]` list.
 */
export declare function resolvePlaceFromCacheSync(phrase: string, entries: readonly PlaceAuthorityEntry[], limit?: number): {
    ids: string[];
    canonicalName: string;
    isCountry: boolean;
    spaceIds?: string[];
} | null;
/**
 * Pure 0ms pre-nominal entity/location/food slot-filling backed by warmed Place & Food lexicons.
 */
export declare function refineIntentWithLiveDictionaries(opts: {
    readonly intent: ParsedNlIntent;
    readonly ontology: DynamicOntologyIndex;
    readonly placeEntries: readonly PlaceAuthorityEntry[];
    readonly foodLexicon: ReadonlySet<string>;
}): {
    intent: ParsedNlIntent;
    preResolvedLocation: {
        ids: string[];
        canonicalName: string;
        isCountry: boolean;
        spaceIds?: string[];
    } | null;
};
//# sourceMappingURL=gazetteer.d.ts.map