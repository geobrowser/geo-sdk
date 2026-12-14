/**
 * Pure, Injection-Safe ISO GQL Search Plan Compiler & Wire Row Decoder (`POST /v1/knowledge/query`).
 *
 * Architectural fixes over legacy `gql-search.ts`:
 *   1. Three-valued `NULL` safety: `(n.\`desc\` IS NULL OR NOT toLower(n.\`desc\`) CONTAINS $p)`
 *      so entities lacking a description statement are NEVER silently dropped.
 *   2. `WITH ONTOLOGY ALIGNMENT` emitted uniformly on `role_scan` and `authority_scan` as well as
 *      join plans, ensuring sub-types (`BoutiqueHotel` under `Hotel`) always match.
 *   3. Preserves per-row `spaceId` provenance instead of stamping `spaces[0]` on every row.
 *   4. Uses explicit `CircuitBreaker` state machine (never tripped by `AbortError`).
 */
import { ONTOLOGY_SPACE_ID } from '../identity';
import type { DynamicOntologyIndex, IndexedOntologyType } from './ontology';
import type { FactoidIrSpec, ParsedNlIntent } from './plan-ir';
import { CircuitBreaker } from './state-machines';
export { ONTOLOGY_SPACE_ID };
export declare const SHOULD_INDEX_PROP_ID = "7aec2d9bdf1e4c159e6b40aeea35da3b";
export interface CompiledGqlSearchPlan {
    readonly kind: 'location_join' | 'near_proximity' | 'creator_join' | 'typed_filter' | 'role_scan' | 'authority_scan' | 'factoid_hop' | 'landmark_parent';
    readonly query: string;
    readonly params: Record<string, unknown>;
    readonly projectedProps: readonly string[];
    readonly targetType: IndexedOntologyType;
    readonly matchedEdge: boolean;
}
export type CompiledSearchGql = CompiledGqlSearchPlan;
export type SearchWireRawCell = {
    readonly type: 'none';
} | {
    readonly type: 'scalar' | 'value';
    readonly value: string | number | boolean;
} | {
    readonly type: 'entity';
    readonly id: string;
    readonly name?: string;
    readonly imageUrl?: string;
} | {
    readonly type: 'list';
    readonly items: Array<{
        readonly type: 'scalar' | 'value';
        readonly value: string | number | boolean;
    } | {
        readonly type: 'entity';
        readonly id: string;
        readonly name?: string;
        readonly imageUrl?: string;
    }>;
};
export interface DecodedGqlSearchRow {
    readonly entityId: string;
    readonly sourceSpace: string;
    readonly cells: Record<string, SearchWireRawCell>;
}
/**
 * Compiles a structured `ParsedNlIntent` into 1..2 parameterized ISO GQL plans.
 */
export declare function compileSearchIntentToGql(opts: {
    readonly intent: ParsedNlIntent;
    readonly ontology: DynamicOntologyIndex;
    readonly targetType: IndexedOntologyType;
    readonly projectedProps: readonly string[];
    readonly locationName?: string | null;
    readonly locationIsCountry?: boolean;
    readonly orLocations?: readonly string[];
    readonly creatorProps?: readonly string[];
    readonly qualifierProps?: readonly string[];
    readonly includeTwoHop?: boolean;
    readonly useMultiPropEdge?: boolean;
    readonly limit?: number;
}): CompiledGqlSearchPlan[];
export declare const compileSearchIntentToGqlPlans: typeof compileSearchIntentToGql;
export declare function compileFactoidToGql(opts: {
    readonly factoid: FactoidIrSpec;
    readonly ontology: DynamicOntologyIndex;
    readonly answerType: IndexedOntologyType;
    readonly useMultiPropEdge?: boolean;
    readonly limit?: number;
}): CompiledGqlSearchPlan[];
export declare function compileLandmarkParentToGql(opts: {
    readonly landmarkName: string;
    readonly ontology: DynamicOntologyIndex;
    readonly placeType: IndexedOntologyType;
}): CompiledGqlSearchPlan | null;
export declare function compileRoleScanToGql(opts: {
    readonly stems: readonly string[];
    readonly roleType: IndexedOntologyType;
    readonly ontology: DynamicOntologyIndex;
    readonly limit?: number;
}): CompiledGqlSearchPlan | null;
export declare function compileAuthorityScanToGql(opts: {
    readonly targetType: IndexedOntologyType;
    readonly ontology: DynamicOntologyIndex;
    readonly projectedProps: readonly string[];
    readonly limit?: number;
}): CompiledGqlSearchPlan | null;
/**
 * Decodes Relay `POST /v1/knowledge/query` rows while preserving per-row `spaceId` provenance
 * whenever Relay supplies it on the entity cell or row envelope (falling back to `defaultSpaceId`).
 */
export declare function decodeRelayGqlRows(rawRows: ReadonlyArray<Record<string, unknown> | unknown[]>, projectedProps: readonly string[], defaultSpaceId: string): DecodedGqlSearchRow[];
export interface RelayGqlTransportConfig {
    readonly relayOrigin?: string;
    readonly relayToken?: string;
    readonly breaker?: CircuitBreaker;
    readonly fetchImpl?: typeof fetch;
}
export declare function resetGqlCircuitBreaker(): void;
export declare function isGqlCircuitOpen(): boolean;
export declare function isRelayGqlEnabled(explicitToken?: string, breaker?: CircuitBreaker): boolean;
/**
 * Executes a compiled ISO GQL search query against Relay (`POST /v1/knowledge/query`).
 */
export declare function executeRelaySearchGql(opts: {
    readonly compiled: CompiledGqlSearchPlan;
    readonly spaceIds: readonly string[];
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
    readonly relayOrigin?: string;
    readonly relayToken?: string;
    readonly breaker?: CircuitBreaker;
}): Promise<DecodedGqlSearchRow[] | null>;
export declare function fetchOntologyNonIndexedTypeIds(opts?: {
    readonly timeoutMs?: number;
    readonly fetchImpl?: typeof fetch;
    readonly relayOrigin?: string;
    readonly relayToken?: string;
    readonly breaker?: CircuitBreaker;
}): Promise<string[]>;
//# sourceMappingURL=gql-compiler.d.ts.map