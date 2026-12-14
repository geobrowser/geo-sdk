/**
 * Single establishing owner of linguistic normalization, diacritic folding, morphology,
 * geographic endonym/exonym & abbreviation tables, demonym equivalences, and negation parsing.
 *
 * Pure, deterministic, zero I/O, zero runtime dependencies.
 */
export interface NormalizedLocationSync {
    readonly canonicalName: string;
    readonly isCountry: boolean;
}
/**
 * Strips combining diacritical marks (NFD folding) and maps Latin ligatures/letters so
 * `Zürich <-> Zurich`, `São Paulo <-> Sao Paulo`, `München <-> Munchen` match deterministically.
 */
export declare function foldDiacritics(raw: string): string;
export declare function splitCamelCase(raw: string): string;
export declare function stemEnglishWord(raw: string): string;
export declare function normalizePhrase(raw: string): string;
export declare function tokenize(text: string): string[];
/**
 * Bounded Levenshtein distance <= 1 check on tokens >= 5 chars sharing the same leading character
 * (so `"restaurents" -> "restaurant"` while `"rappers"` never collides with `"wrappers"`).
 */
export declare function isEditDistanceAtMostOne(a: string, b: string): boolean;
export declare const TITLE_LOWER_CONNECTORS: ReadonlySet<string>;
export declare function titleCaseName(raw: string): string;
/** Standard geographic endonym -> English exonym normalization table. */
export declare const GEO_ENDONYM_TO_EXONYM: Readonly<Record<string, string>>;
/** Unambiguous standard geographic abbreviations & nicknames. */
export declare const UNAMBIGUOUS_GEO_ABBR: Readonly<Record<string, string>>;
/** General English demonym -> country equivalence map. */
export declare const DEMONYM_TO_COUNTRY: Readonly<Record<string, string>>;
export declare const COUNTRY_TO_DEMONYM: Readonly<Record<string, string>>;
export declare const KNOWN_COUNTRIES: ReadonlySet<string>;
export declare const ACRONYM_EXPANSIONS: Readonly<Record<string, readonly string[]>>;
export declare const HEAD_NOUN_SYNONYMS: Readonly<Record<string, readonly string[]>>;
export declare const CONCEPTUAL_NEGATION_EXPANSIONS: Readonly<Record<string, readonly string[]>>;
export declare function expandPlaceSpellingVariants(raw: string): string[];
export declare function normalizeLocationSync(raw: string): NormalizedLocationSync;
export declare function expandQualifierMorphology(token: string): string[];
export declare function extractNegatedTerms(query: string): string[];
export declare function expandConceptualNegations(terms: readonly string[]): string[];
export declare const NON_PLACE_MODIFIER_WORDS: ReadonlySet<string>;
/** Continent demonym -> canonical continent name for scope promotion ("European cities" -> "Europe"). */
export declare const CONTINENT_DEMONYM_MAP: Readonly<Record<string, string>>;
/** Continent name (lowercase) -> member country / demonym cues for verified continent-level matching. */
export declare const CONTINENT_MEMBER_COUNTRIES: Readonly<Record<string, readonly string[]>>;
/**
 * Lightweight cross-lingual structural cue normalization (ES/FR/DE/IT/JA) so non-English NL
 * queries route cleanly to ontology Types, Spaces, and GQL while Voyage-4 handles multilingual semantics.
 */
export declare function normalizeCrossLingualQuery(raw: string): string;
/** Nobiliary & compound surname particles (`"Van Gogh"`, `"Da Vinci"`, `"De Niro"`, `"Le Corbusier"`). */
export declare const SURNAME_PARTICLES: ReadonlySet<string>;
/** Creative-work Type names (lowercase) eligible for 0ms particle-surname creator extraction. */
export declare const CREATIVE_WORK_TYPE_NAMES: ReadonlySet<string>;
/** Sub-city ward / neighborhood -> parent metropolitan / regional cues for non-conflicting local alignment. */
export declare const SUBCITY_PARENT_REGION: Readonly<Record<string, readonly string[]>>;
/**
 * Expands administrative ward/district variants (`"Shinjuku" -> ["Shinjuku", "Shinjuku-ku"]`)
 * while staying within `<= 22` UTF-8 bytes so GeoDB `.pv` exact B-tree seeks still apply.
 */
export declare function expandLocationAdminVariants(canonicalLoc: string): string[];
/**
 * Returns true when a sports-team query specifies an explicit league/sport (e.g. `"NBA teams in Texas"`)
 * and the candidate text explicitly belongs to a conflicting league/sport (e.g. MLB `"Texas Rangers"`).
 */
export declare function hasSportLeagueConflict(query: string, candidateText: string): boolean;
//# sourceMappingURL=lexicon.d.ts.map