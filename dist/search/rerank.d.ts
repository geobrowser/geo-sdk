/**
 * Gated Neural Cross-Encoder Reranking (`voyage-rerank-2.5-lite`), Speculative Structured-IR
 * Decomposition, and Optional Single-Shot LLM Semantic Fallback.
 *
 * Uses `BoundedTtlCache` and binds strictly to the outer `requestSignal` (never `waveSignal`).
 */
import type { DynamicOntologyIndex } from './ontology';
import { type SingleShotSemanticPlan, type StructuredQueryIr } from './plan-ir';
import { BoundedTtlCache } from './state-machines';
export interface RerankableCandidate {
    readonly id: string;
    readonly name: string;
    readonly primaryType: string;
    readonly description: string;
    readonly score: number;
    readonly authorityViews?: number;
}
export interface RerankTriggerInput {
    readonly query: string;
    readonly executionPlan: 'entity_lookup' | 'structured_graph' | 'semantic_discovery';
    readonly hasSoftQualifiers: boolean;
    readonly hasNegation: boolean;
    readonly topScores: readonly number[];
    readonly elapsedMs: number;
    readonly maxElapsedMs?: number;
}
export declare function hasSoftSubjectiveCue(query: string): boolean;
export declare function hasComplexCompositionalCue(query: string): boolean;
export declare function shouldTriggerCrossEncoderRerank(input: RerankTriggerInput): boolean;
export declare function isVoyageRerankConfigured(explicitKey?: string): boolean;
export declare function rerankCandidatesWithVoyage<T extends RerankableCandidate>(opts: {
    readonly query: string;
    readonly candidates: readonly T[];
    readonly apiKey?: string;
    readonly endpoint?: string;
    readonly model?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
}): Promise<Array<T & {
    readonly rerankScore: number;
    readonly crossEncoderRelevance: number;
}> | null>;
export declare function shouldTriggerStructuredIrDecomposer(opts: {
    readonly query: string;
    readonly matchedTypeCount: number;
    readonly hasLocation: boolean;
    readonly hasCreator: boolean;
    readonly unconsumedTokenCount: number;
}): boolean;
export declare function isStructuredIrLlmConfigured(explicitKey?: string): boolean;
export declare function decomposeComplexQueryToIr(opts: {
    readonly query: string;
    readonly candidateTypes: readonly string[];
    readonly apiKey?: string;
    readonly endpoint?: string;
    readonly model?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
}): Promise<StructuredQueryIr | null>;
export declare function isSemanticLlmConfigured(): boolean;
export declare function runSingleShotSemanticPlan(opts: {
    readonly query: string;
    readonly ontology: DynamicOntologyIndex;
    readonly validSpaceIds: ReadonlySet<string>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
    readonly planCache?: BoundedTtlCache<string, SingleShotSemanticPlan>;
}): Promise<SingleShotSemanticPlan | null>;
//# sourceMappingURL=rerank.d.ts.map