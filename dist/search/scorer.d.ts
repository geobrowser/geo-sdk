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
import { type LiveOntologyGraph } from './ontology';
import type { SearchExecutionPlan } from './plan-ir';
/** Root spaces whose entire subtrees carry `Should Index = false` (Datasets bulk dumps + Geo internal). */
export declare const DATASETS_ROOT_SPACE_ID = "35f4844f239341898c73a73037046c5d";
export declare const GEO_INTERNAL_ROOT_SPACE_ID = "a19c345a0c30414393474a150e415e46";
/**
 * Plan 11 canonical `Should index = false` auxiliary/filing/recall/observation Types
 * plus Geo UI Block & media attachment primitives excluded from general search hits.
 */
export declare const EXCLUDED_INTERNAL_TYPE_IDS: ReadonlySet<string>;
export declare const EXCLUDED_INTERNAL_TYPE_NAMES: ReadonlySet<string>;
/**
 * Distribution-Based Score Fusion (DBSF) normalization: maps raw retrieval scores into `[0, 1]`
 * using `mean +/- 3 * stddev`, preserving true confidence gaps while falling back smoothly to
 * rank decay (`12 / (12 + rank)`) on degenerate `< 2`-score waves.
 */
export declare function computeDbsfNormalizedScores(rawScores: readonly number[]): number[];
/**
 * Intent-adaptive convex combination weights across Graph, Dense Vector, and Lexical BM25 channels.
 */
export declare function getFusionWeightsForPlan(plan: SearchExecutionPlan, hasSpecificQualifier?: boolean): {
    readonly graph: number;
    readonly dense: number;
    readonly lexical: number;
};
/**
 * Partitions a single Relay search wave's normalized DBSF contribution across `(denseDelta, lexicalDelta)`
 * without double-counting when `mode === 'hybrid'` and `matchedLegs === 3`.
 */
export declare function splitHybridWaveContribution(opts: {
    readonly waveContrib: number;
    readonly mode: 'vector' | 'hybrid' | 'bm25';
    readonly matchedLegs?: number;
    readonly hasLexicalScore?: boolean;
    readonly hasVectorScore?: boolean;
    readonly weights: {
        readonly dense: number;
        readonly lexical: number;
    };
}): {
    readonly denseDelta: number;
    readonly lexicalDelta: number;
    readonly matchedDense: boolean;
    readonly matchedLexical: boolean;
};
/**
 * Type-aware Maximal Marginal Relevance (MMR) diversifier (`<0.2ms` CPU) for short, ambiguous
 * untyped lookups (`Apple`, `Chicago`, `Paris`, `Mercury`). Preserves #1 top match and balances
 * distinct entity types across top slots.
 */
export declare function applyTypeAwareMmr<T extends {
    readonly score: number;
    readonly primaryType: string;
    readonly title: string;
}>(items: readonly T[], limit: number, lambda?: number): T[];
export declare function canonicalTitleKey(raw: string): string;
export declare function extractParentheticalAliasKey(raw: string): string | null;
/**
 * Selects a co-type-coherent pair of compare anchors (`"Inception vs Interstellar"`) so two entities
 * sharing a Type or `Subtype of` lineage (`Film + Film`) beat accidental homonyms (`Company + Film`).
 */
export declare function selectCoherentComparePair<T extends {
    readonly name: string;
    readonly score: number;
    readonly typeIds: readonly string[];
}>(items: readonly T[], anchorNorms: readonly [string, string], liveGraph?: LiveOntologyGraph | null): [number, number] | null;
//# sourceMappingURL=scorer.d.ts.map