/**
 * Unified Natural-Language Intent Parser & Intermediate Representation (`ParsedNlIntent` + `QueryIr`).
 *
 * Fixes the dead-IR bug where 6 of 8 fields from `StructuredQueryIr` (`targetType`, `location`,
 * `creator`, `includeTerms`, `minYear`, `maxYear`) were previously discarded:
 * `mergeStructuredIrIntoPlan` folds all 8 fields into both `ParsedNlIntent` and `QueryIr`
 * *before* GQL compilation and candidate scoring.
 */
import type { CreatorVerb, DynamicOntologyIndex, IndexedOntologyType } from './ontology';
export type SearchExecutionPlan = 'exact_lookup' | 'structured_graph' | 'semantic_discovery';
export type QueryIntentKind = 'lookup' | 'compare' | 'factoid' | 'filter' | 'discover' | 'similar';
export type FactoidRelationKind = 'director' | 'author' | 'founder' | 'creator' | 'producer' | 'composer' | 'location' | 'year';
export interface FactoidIrSpec {
    readonly anchor: string;
    readonly relation: FactoidRelationKind;
    readonly answerTypeHint: 'Person' | 'Place' | 'Year';
}
export interface NumericFilterIr {
    readonly kind: 'michelin' | 'runtime_minutes' | 'population' | 'price' | 'rating' | 'generic';
    readonly op: '>' | '>=' | '<' | '<=' | '=';
    readonly value: number;
    readonly rawClause: string;
    readonly evidenceKeywords: readonly string[];
}
export interface SortOrderIr {
    readonly kind: 'age' | 'population' | 'runtime' | 'rating' | 'authority';
    readonly direction: 'asc' | 'desc';
    readonly rawCue: string;
}
export interface CreatorConstraintIr {
    readonly role: 'director' | 'author' | 'producer' | 'founder' | 'creator' | 'artist';
    readonly gender?: 'female' | 'male';
    readonly nationality?: string;
}
export interface ParsedNlIntent {
    readonly rawQuery: string;
    readonly matchedTypes: readonly IndexedOntologyType[];
    readonly locationPhrase: string | null;
    readonly isNearLocation: boolean;
    readonly isOriginLocation: boolean;
    readonly creatorPhrase: string | null;
    readonly creatorVerb: CreatorVerb | null;
    readonly similaritySeed: string | null;
    readonly yearRange: {
        readonly min: number;
        readonly max: number;
    } | null;
    readonly qualifierTokens: readonly string[];
    readonly qualifierPhrase: string;
    readonly wantsAuthoritySort: boolean;
    readonly isNaturalLanguage: boolean;
    readonly executionPlan: SearchExecutionPlan;
    readonly coreSearchQuery: string;
}
export interface QueryIr {
    readonly rawQuery: string;
    readonly cleanedQuery: string;
    readonly semanticQuery: string;
    readonly intent: QueryIntentKind;
    readonly anchorEntities: readonly string[];
    readonly factoid: FactoidIrSpec | null;
    readonly orLocations: readonly string[];
    readonly orQualifierGroups: readonly (readonly string[])[];
    readonly multiTargetTypes: readonly IndexedOntologyType[];
    readonly numericFilters: readonly NumericFilterIr[];
    readonly sortOrder: SortOrderIr | null;
    readonly nearLandmark: string | null;
    readonly creatorConstraint: CreatorConstraintIr | null;
    readonly excludeTerms: readonly string[];
    readonly excludeEntityTitles: readonly string[];
    readonly isConversational: boolean;
    readonly colloquialTypeHint: string | null;
}
export interface StructuredQueryIr {
    readonly targetType?: string;
    readonly location?: string;
    readonly creator?: string;
    readonly includeTerms: readonly string[];
    readonly excludeTerms: readonly string[];
    readonly minYear?: number;
    readonly maxYear?: number;
    readonly semanticQuery?: string;
}
export interface SingleShotSemanticPlan {
    readonly normalizedQuery: string | null;
    readonly spaceIds: readonly string[];
    readonly preferredTypes: readonly string[];
    readonly location: string | null;
    readonly searchTerms: readonly string[];
    readonly globalTerms: readonly string[];
    readonly summary: string | null;
}
export declare const SUPERLATIVE_AND_FILLER_WORDS: ReadonlySet<string>;
/**
 * General English NL intent & constraint parser backed strictly by `DynamicOntologyIndex`.
 */
export declare function parseNaturalLanguageIntent(rawQuery: string, ontology: DynamicOntologyIndex): ParsedNlIntent;
export declare function compileQueryToIr(rawQuery: string, intent: ParsedNlIntent, ontology: DynamicOntologyIndex): QueryIr;
/**
 * Full 8-field speculative `StructuredQueryIr` merger:
 * Backfills missing `targetType`, `locationPhrase`, `creatorPhrase`, `yearRange` (`minYear`/`maxYear`),
 * `qualifierTokens` (`includeTerms`), `excludeTerms`, and `semanticQuery` into BOTH `ParsedNlIntent`
 * and `QueryIr` without overwriting verified deterministic slots.
 */
export declare function mergeStructuredIrIntoPlan(opts: {
    readonly intent: ParsedNlIntent;
    readonly ir: QueryIr;
    readonly llm: StructuredQueryIr;
    readonly ontology: DynamicOntologyIndex;
}): {
    readonly intent: ParsedNlIntent;
    readonly ir: QueryIr;
};
/** Backwards-compatible helper merging `excludeTerms` + `semanticQuery` directly on `QueryIr`. */
export declare function mergeLlmIrIntoQueryIr(base: QueryIr, llm: StructuredQueryIr): QueryIr;
export declare function evaluateNumericFilters(filters: readonly NumericFilterIr[], candidate: {
    readonly name: string;
    readonly description: string;
    readonly props?: Readonly<Record<string, unknown>>;
}): {
    readonly boost: number;
    readonly penalty: number;
    readonly matchedCount: number;
};
export declare function evaluateSortOrderBonus(sort: SortOrderIr | null, candidate: {
    readonly description: string;
    readonly year?: number | null;
}): number;
export declare function stripScopedCategoryNouns(query: string, ontology?: DynamicOntologyIndex): string;
export declare function parseSemanticPlanJson(rawText: string, validSpaceIds: ReadonlySet<string>): SingleShotSemanticPlan | null;
//# sourceMappingURL=plan-ir.d.ts.map