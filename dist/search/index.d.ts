/**
 * `@geoprotocol/geo-sdk/search` — Modular, Zero-Dependency Semantic + Graph Search Engine.
 *
 * Tree-shakeable subpath (`import { ... } from '@geoprotocol/geo-sdk/search'`):
 *   - State machines & bounded structures (`BoundedTtlCache`, `SingleflightGroup`, `CircuitBreaker`,
 *     `SearchCancellationTree`, `SearchPipelineTracker`)
 *   - Single-owner linguistic lexicon (`foldDiacritics`, `normalizeLocationSync`, `extractNegatedTerms`, ...)
 *   - Schema-driven `DynamicOntologyIndex` (`buildDynamicOntologyIndex`, `resolveCreatorEdgeIds`)
 *   - Bounded `GazetteerStore` & 0ms pre-nominal slot refinement (`refineIntentWithLiveDictionaries`)
 *   - Unified `ParsedNlIntent` + `QueryIr` + full 8-field `mergeStructuredIrIntoPlan`
 *   - Injection-safe, `NULL`-safe ISO GQL compiler & row decoder (`compileSearchIntentToGql`, ...)
 *   - Calibrated DBSF scorer, non-double-counted hybrid wave splitter, and Type-Aware MMR
 *   - Gated `voyage-rerank-2.5-lite` cross-encoder & speculative IR decomposer
 *   - Circuit-breaker-protected Relay `/v1/knowledge/search` semantic/hybrid transport
 */
import { CircuitBreaker } from './state-machines';
export * from './gazetteer';
export * from './gql-compiler';
export * from './lexicon';
export * from './ontology';
export * from './plan-ir';
export * from './rerank';
export * from './scorer';
export * from './state-machines';
export interface RelaySemanticHit {
    readonly id: string;
    readonly space: string;
    readonly spaceName?: string;
    readonly name: string;
    readonly description?: string;
    readonly imageUrl?: string;
    readonly types?: ReadonlyArray<{
        readonly id: string;
        readonly name?: string;
    }>;
    readonly score?: number;
    readonly ordinal?: number;
    readonly popularity?: number;
    readonly semanticSimilarity?: number;
    readonly lexicalScore?: number;
    readonly vectorScore?: number;
    readonly matchedLegs?: number;
    readonly semanticMode?: 'vector' | 'hybrid' | 'bm25';
}
export declare function resetRelaySearchCircuitBreaker(): void;
/**
 * Executes GeoDB Voyage-4 RaBitQ vector / hybrid / BM25 search via Relay (`POST /v1/knowledge/search`)
 * with circuit-breaker protection and sanitized `matchedLegs` (`1 | 2 | 3` only).
 */
export declare function queryRelaySemanticSearch(opts: {
    readonly query: string;
    readonly mode: 'vector' | 'hybrid' | 'bm25';
    readonly spaceIds: readonly string[];
    readonly limit?: number;
    readonly typeId?: string;
    /** Optional multi-type filter (e.g. live Ontology subtype closure, up to 32 IDs). */
    readonly typeIds?: readonly string[];
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
    readonly relayOrigin?: string;
    readonly relayToken?: string;
    readonly authBreaker?: CircuitBreaker;
    readonly embedBreaker?: CircuitBreaker;
}): Promise<RelaySemanticHit[]>;
//# sourceMappingURL=index.d.ts.map