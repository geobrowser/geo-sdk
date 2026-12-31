/**
 * Unified Natural-Language Intent Parser & Intermediate Representation (`ParsedNlIntent` + `QueryIr`).
 *
 * Fixes the dead-IR bug where 6 of 8 fields from `StructuredQueryIr` (`targetType`, `location`,
 * `creator`, `includeTerms`, `minYear`, `maxYear`) were previously discarded:
 * `mergeStructuredIrIntoPlan` folds all 8 fields into both `ParsedNlIntent` and `QueryIr`
 * *before* GQL compilation and candidate scoring.
 */

import { isValidHexId, normalizeHexId } from '../relay/identity.js';
import {
  CONCEPTUAL_NEGATION_EXPANSIONS,
  CONTINENT_DEMONYM_MAP,
  CREATIVE_WORK_TYPE_NAMES,
  CULINARY_VENUE_BY_NOUN,
  DEMONYM_TO_COUNTRY,
  expandConceptualNegations,
  extractNegatedTerms,
  isEditDistanceAtMostOne,
  lookupKnownPlacePhrase,
  normalizePhrase,
  SURNAME_PARTICLES,
  stemEnglishWord,
  titleCaseName,
  UNAMBIGUOUS_GEO_ABBR,
} from './lexicon.js';
import type { CreatorVerb, DynamicOntologyIndex, IndexedOntologyType } from './ontology.js';

export type SearchExecutionPlan = 'exact_lookup' | 'structured_graph' | 'semantic_discovery';
export type QueryIntentKind = 'lookup' | 'compare' | 'factoid' | 'filter' | 'discover' | 'similar';

export type FactoidRelationKind =
  | 'director'
  | 'author'
  | 'founder'
  | 'creator'
  | 'producer'
  | 'composer'
  | 'location'
  | 'year';

export interface FactoidIrSpec {
  readonly anchor: string;
  readonly relation: FactoidRelationKind;
  readonly answerTypeHint: 'Person' | 'Place' | 'Year';
  readonly subjectTypeHint?: string;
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

export type SearchSortIntent = 'newest' | 'classic' | 'underrated';

export interface ParsedNlIntent {
  readonly rawQuery: string;
  readonly matchedTypes: readonly IndexedOntologyType[];
  readonly locationPhrase: string | null;
  readonly isNearLocation: boolean;
  readonly isOriginLocation: boolean;
  readonly creatorPhrase: string | null;
  readonly creatorVerb: CreatorVerb | null;
  readonly similaritySeed: string | null;
  readonly yearRange: { readonly min: number; readonly max: number } | null;
  readonly sortIntent?: SearchSortIntent | null;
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

export const SUPERLATIVE_AND_FILLER_WORDS: ReadonlySet<string> = new Set([
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'for',
  'to',
  'and',
  'or',
  'with',
  'by',
  'from',
  'about',
  'at',
  'near',
  'around',
  'across',
  'throughout',
  'best',
  'top',
  'great',
  'greatest',
  'famous',
  'iconic',
  'popular',
  'notable',
  'classic',
  'essential',
  'good',
  'amazing',
  'must',
  'visit',
  'recommended',
  'award',
  'winning',
  'acclaimed',
  'legendary',
  'most',
  'what',
  'which',
  'where',
  'who',
  'are',
  'is',
  'some',
  'find',
  'show',
  'me',
  'list',
]);

const AUTHORITY_TRIGGER_RE =
  /\b(best|top|great|greatest|famous|iconic|popular|notable|classic|essential|acclaimed|legendary|michelin|award[- ]winning|landmark|most|recommended|tallest|largest|biggest|highest|oldest|longest|richest|fastest|leading|major|premier|prominent|open[- ]source)\b/i;

const NATURAL_LANGUAGE_TRIGGER_RE =
  /\b(best|top|greatest|famous|iconic|classic|essential|recommended|where|which|what|who|like|similar to|under|over|before|after|in the|for a|dishes|meals|recipes|restaurants|hotels|museums|albums|movies|films|books|novels|sites|houses|brands|bars|cafes|parks|trails|universities|buildings|paintings|games)\b/i;

const GENERIC_VENUE_HEADS = new Set([
  'shop',
  'shops',
  'bar',
  'bars',
  'place',
  'places',
  'spot',
  'spots',
  'house',
  'houses',
  'model',
  'models',
]);

const SPECIFIC_SUBTYPE_SYNONYMS = new Set([
  'temple',
  'shrine',
  'castle',
  'palace',
  'ruin',
  'cathedral',
  'skyscraper',
  'tower',
  'bridge',
  'database',
  'framework',
  'island',
  'observatory',
  'pizzeria',
  'steakhouse',
  'bakery',
  'izakaya',
  'roastery',
  'brewery',
  'rapper',
  'mc',
  'dj',
  'vocalist',
  'songwriter',
  'guitarist',
  'drummer',
  'pianist',
  'producer',
  'chef',
  'novelist',
  'poet',
  'anime',
  'documentary',
  'sculpture',
]);

const NON_GEOGRAPHIC_LOC_RE =
  /^(?:1\d{3}s?|20\d{2}s?|\d{2}s|history|general|world|earth|globe|universe|existence|all time|human history|modern history|nature|science|tech|technology|art|music|film|cinema|literature|sports|life|mind|english|french|spanish|german|japanese|chinese|italian|scratch|population|runtime|duration|price|rating)$/i;

/**
 * General English NL intent & constraint parser backed strictly by `DynamicOntologyIndex`.
 */
export function parseNaturalLanguageIntent(rawQuery: string, ontology: DynamicOntologyIndex): ParsedNlIntent {
  const trimmed = rawQuery.trim();
  const lower = trimmed.toLowerCase();
  const rawWords = trimmed.split(/\s+/).filter(Boolean);
  const wantsAuthoritySort = AUTHORITY_TRIGGER_RE.test(trimmed);

  let locationPhrase: string | null = null;
  let isNearLocation = false;
  let isOriginLocation = false;
  let creatorPhrase: string | null = null;
  let creatorVerb: CreatorVerb | null = null;
  let similaritySeed: string | null = null;
  let yearRange: { min: number; max: number } | null = null;
  let headSegment = trimmed;

  // Conversational creator-attribution rewrite:
  //   "what movies did Denis Villeneuve direct?" -> "movies directed by Denis Villeneuve"
  //   "what books did Frank Herbert write?"      -> "books written by Frank Herbert"
  const convoCreatorMatch =
    /^(?:what|which)\s+(?:(?:good|great|best|famous|notable)\s+)?(films?|movies?|books?|novels?|albums?|songs?|games?|shows?|tv\s+shows?|series|buildings?|paintings?|artworks?|companies?)\s+did\s+(.{2,50}?)\s+(direct|write|make|create|compose|design|paint|found|produce)\??$/i.exec(
      headSegment,
    );
  if (convoCreatorMatch?.[1] && convoCreatorMatch[2] && convoCreatorMatch[3]) {
    const pastMap: Record<string, string> = {
      direct: 'directed',
      write: 'written',
      make: 'made',
      create: 'created',
      compose: 'composed',
      design: 'designed',
      paint: 'painted',
      found: 'founded',
      produce: 'produced',
    };
    const past = pastMap[convoCreatorMatch[3].toLowerCase()] ?? 'by';
    headSegment = `${convoCreatorMatch[1]} ${past} by ${convoCreatorMatch[2].trim()}`;
  }

  headSegment =
    headSegment
      .replace(
        /^(?:(?:hey|hi|please)\s+)?(?:what(?:'s|s|\s+is|\s+are)|where(?:'s|s|\s+is|\s+are)|who\s+are|can\s+you\s+(?:recommend|suggest|find|show\s+me)|show\s+me|find\s+(?:me\s+)?|recommend\s+(?:me\s+)?|give\s+me)\s+(?:the\s+|some\s+|a\s+|an\s+)?(?:(?:really|super|very)\s+)?(?:(?:good|great|best|nice|awesome|cool|decent)\s+)?(?:place(?:s)?\s+to\s+(?:get|eat|try|grab|find)\s+|spot(?:s)?\s+(?:for|to\s+get)\s+)?/i,
        '',
      )
      .replace(/\b(?:where\s+to\s+eat|(?:best|good|top)\s+places?\s+to\s+eat|places?\s+to\s+eat)\b/gi, 'restaurants')
      .replace(/\b(?:where\s+to\s+drink|(?:best|good|top)\s+places?\s+to\s+drink|places?\s+to\s+drink)\b/gi, 'bars')
      .replace(/\b(?:where\s+to\s+stay|(?:best|good|top)\s+places?\s+to\s+stay|places?\s+to\s+stay)\b/gi, 'hotels')
      .replace(
        /\b(?:things?\s+to\s+do|what\s+to\s+do|places?\s+to\s+visit|what\s+to\s+see|must[\s-]+see(?:\s+places?|\s+sights?)?)\b/gi,
        'landmarks',
      )
      .replace(/\s+/g, ' ')
      .trim() || trimmed;

  const simMatch = /\b(?:similar to|alternatives? to|like)\s+([\p{L}\p{N}][\p{L}\p{N}\s.'&:+-]{1,48})$/iu.exec(
    headSegment,
  );
  if (simMatch?.[1] && simMatch.index > 0) {
    similaritySeed = simMatch[1].trim().replace(/[?!.,]+$/, '');
    headSegment = headSegment.slice(0, simMatch.index).trim();
  }

  headSegment = headSegment
    .replace(
      /\b(?:without|except(?:\s+for)?|excluding|avoid(?:ing)?|not\s+in|not\s+from|not\s+by|not\s+about|not\s+including|not\s+(?=[\p{L}]{3,})|no\s+(?=[\p{L}]{3,}))\s*[\p{L}\p{N}][\p{L}\p{N}\s'-]{1,48}$/iu,
      '',
    )
    .trim();

  const betweenRe =
    /\b(?:(?:written|released|published|made|built|created)\s+)?between\s+((?:1\d|20)\d{2})\s+(?:and|to|-)\s+((?:1\d|20)\d{2})\b/i;
  const betweenMatch = betweenRe.exec(headSegment);
  if (betweenMatch?.[1] && betweenMatch[2]) {
    const y1 = Number(betweenMatch[1]);
    const y2 = Number(betweenMatch[2]);
    if (Number.isFinite(y1) && Number.isFinite(y2)) {
      yearRange = { min: Math.min(y1, y2), max: Math.max(y1, y2) };
      headSegment =
        `${headSegment.slice(0, betweenMatch.index)} ${headSegment.slice(betweenMatch.index + betweenMatch[0].length)}`
          .replace(/\s+/g, ' ')
          .trim();
    }
  } else {
    const decadeClauseRe =
      /\b(?:(?:written|released|published|made|built|created)\s+)?(?:from|in|of|during)\s+(?:the\s+)?((?:1\d|20)\d0s|\d0s)\b/i;
    const decadeMatch = decadeClauseRe.exec(headSegment);
    if (decadeMatch?.[1]) {
      const rawDec = decadeMatch[1].toLowerCase().replace(/s$/, '');
      const startYear =
        rawDec.length === 2 ? (Number(rawDec) >= 30 ? 1900 + Number(rawDec) : 2000 + Number(rawDec)) : Number(rawDec);
      if (Number.isFinite(startYear) && startYear >= 1000 && startYear <= 2090) {
        yearRange = { min: startYear, max: startYear + 9 };
        headSegment =
          `${headSegment.slice(0, decadeMatch.index)} ${headSegment.slice(decadeMatch.index + decadeMatch[0].length)}`
            .replace(/\s+/g, ' ')
            .trim();
      }
    } else {
      const bareDecade = /(?:^|\s)['’]?((?:1[5-9]|20)\d0|[01256789]0)s\b/i.exec(headSegment);
      if (bareDecade?.[1]) {
        const rawDec = bareDecade[1];
        const startYear =
          rawDec.length === 2 ? (Number(rawDec) >= 30 ? 1900 + Number(rawDec) : 2000 + Number(rawDec)) : Number(rawDec);
        if (Number.isFinite(startYear) && startYear >= 1000 && startYear <= 2090) {
          yearRange = { min: startYear, max: startYear + 9 };
          headSegment =
            `${headSegment.slice(0, bareDecade.index)} ${headSegment.slice(bareDecade.index + bareDecade[0].length)}`
              .replace(/\s+/g, ' ')
              .trim();
        }
      } else {
        const rangeMatch =
          /\b(?:(?:written|released|published|made|built|created)\s+)?(before|after|since)\s+((?:1\d|20)\d{2})\b/i.exec(
            headSegment,
          );
        if (rangeMatch?.[2]) {
          const y = Number(rangeMatch[2]);
          const dir = rangeMatch[1]!.toLowerCase();
          yearRange = dir === 'before' ? { min: 1000, max: y - 1 } : { min: y, max: 2100 };
          headSegment =
            `${headSegment.slice(0, rangeMatch.index)} ${headSegment.slice(rangeMatch.index + rangeMatch[0].length)}`
              .replace(/\s+/g, ' ')
              .trim();
        } else {
          const exactYearClause =
            /\b(?:(?:written|released|published|made|built|created)\s+)?(?:from|in|of|released|published)\s+((?:1[5-9]|20)\d{2})\b/i.exec(
              headSegment,
            );
          if (exactYearClause?.[1]) {
            const y = Number(exactYearClause[1]);
            yearRange = { min: y, max: y };
            headSegment =
              `${headSegment.slice(0, exactYearClause.index)} ${headSegment.slice(exactYearClause.index + exactYearClause[0].length)}`
                .replace(/\s+/g, ' ')
                .trim();
          } else if (
            /\b(?:films|movies|books|novels|albums|songs|games|shows|series|buildings|restaurants|hotels)\b/i.test(
              headSegment,
            )
          ) {
            const bareYear = /(?:^|\s)((?:19|20)\d{2})(?=\s|$)/i.exec(headSegment);
            if (bareYear?.[1]) {
              const y = Number(bareYear[1]);
              yearRange = { min: y, max: y };
              headSegment =
                `${headSegment.slice(0, bareYear.index)} ${headSegment.slice(bareYear.index + bareYear[0].length)}`
                  .replace(/\s+/g, ' ')
                  .trim();
            }
          }
        }
      }
    }
  }

  const creatorMatch =
    /\b(?:(directed|written|designed|composed|painted|created|produced|founded)\s+by|by)\s+([\p{L}\p{N}][\p{L}\p{N}\s.'-]{1,48})$/iu.exec(
      headSegment,
    );
  if (creatorMatch?.[2]) {
    const rawVerb = creatorMatch[1]?.toLowerCase();
    creatorVerb =
      ((rawVerb === 'produced' ? 'composed' : rawVerb === 'founded' ? 'created' : rawVerb) as
        | CreatorVerb
        | undefined) ?? null;
    creatorPhrase = creatorMatch[2].trim().replace(/[?!.,]+$/, '');
    headSegment = headSegment.slice(0, creatorMatch.index).trim();
  }

  const locMatch =
    /\b(in|near|around|across|throughout|from)\s+(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N}\s.'-]{1,48})$/iu.exec(headSegment);
  if (locMatch?.[2]) {
    const prep = locMatch[1]!.toLowerCase();
    const candidate = locMatch[2].trim().replace(/[?!.,]+$/, '');
    if (!NON_GEOGRAPHIC_LOC_RE.test(candidate)) {
      const orParts = /\s+or\s+/i.test(candidate)
        ? candidate
            .split(/\s+or\s+/i)
            .map(p => p.trim())
            .filter(p => p.length >= 2)
        : [];
      locationPhrase = orParts.length >= 2 ? orParts[0]! : candidate;
      isNearLocation = prep === 'near' || prep === 'around';
      isOriginLocation = prep === 'from';
    }
    headSegment = headSegment.slice(0, locMatch.index).trim();
  }

  const headNormWords = headSegment
    .replace(/['’]s\b/gi, '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const matchedTypes: IndexedOntologyType[] = [];
  const seenTypeIds = new Set<string>();
  const consumedIndices = new Set<number>();

  const allowTypeExtraction =
    rawWords.length >= 2 ||
    Boolean(locationPhrase) ||
    Boolean(creatorPhrase) ||
    Boolean(similaritySeed) ||
    Boolean(yearRange) ||
    wantsAuthoritySort;

  const FUZZY_ENGLISH_COLLISIONS = new Set([
    'statue',
    'statues',
    'plant',
    'plants',
    'planet',
    'planets',
    'horse',
    'horses',
    'house',
    'houses',
    'world',
    'worlds',
    'heart',
    'hearts',
    'count',
    'beach',
    'bench',
    'light',
    'night',
    'right',
    'fight',
    'sight',
    'metal',
    'medal',
    'model',
  ]);
  const lookupOntologyTypePhrase = (key: string, n: number): readonly IndexedOntologyType[] | undefined => {
    const exact = ontology.typesByPhrase.get(key);
    if (exact && exact.length > 0) return exact;
    if (n === 1 && key.length >= 5 && !FUZZY_ENGLISH_COLLISIONS.has(key)) {
      for (const [phrase, types] of ontology.typesByPhrase) {
        if (phrase.includes(' ') || phrase.length < 5) continue;
        if (isEditDistanceAtMostOne(key, phrase)) return types;
      }
    }
    return undefined;
  };

  const PREP_WORDS = new Set(['for', 'of', 'about', 'on', 'with', 'against', 'regarding']);
  const firstPrepIdx = headNormWords.findIndex((w, idx) => idx >= 1 && PREP_WORDS.has(w));
  const rawTypeMatches: Array<{
    readonly types: readonly IndexedOntologyType[];
    readonly start: number;
    readonly len: number;
    readonly afterPrep: boolean;
    readonly preserveLeadingModifier: boolean;
    readonly preserveSpecificSubtype: boolean;
  }> = [];

  if (allowTypeExtraction && headNormWords.length > 0) {
    for (let n = Math.min(3, headNormWords.length); n >= 1; n--) {
      for (let i = 0; i <= headNormWords.length - n; i++) {
        let overlap = false;
        for (let k = i; k < i + n; k++) {
          if (consumedIndices.has(k)) overlap = true;
        }
        if (overlap) continue;
        const slice = headNormWords.slice(i, i + n);
        if (n === 1 && SUPERLATIVE_AND_FILLER_WORDS.has(slice[0]!)) continue;
        const rawKey = slice.join(' ');
        const key = slice.map(stemEnglishWord).join(' ');
        const hits = lookupOntologyTypePhrase(rawKey, n) ?? lookupOntologyTypePhrase(key, n);
        if (!hits || hits.length === 0) continue;

        const rawHeadTokens = headSegment.split(/\s+/);
        const rawSliceWord = rawHeadTokens[i] ?? '';
        const isTitleCaseProperName =
          rawHeadTokens.length >= 2 &&
          rawHeadTokens.length <= 5 &&
          rawHeadTokens.every(w => /^(?:of|the|and|de|la|du|in|at|on|for|&)$/i.test(w) || /^[A-Z]/.test(w));
        const isSingularProperNoun =
          n === 1 &&
          isTitleCaseProperName &&
          !wantsAuthoritySort &&
          !locationPhrase &&
          !creatorPhrase &&
          !yearRange &&
          !similaritySeed &&
          /^[A-Z]/.test(rawSliceWord) &&
          !/s$/i.test(rawSliceWord);
        const isSingleGenericPlaceWord =
          n === 1 &&
          (key === 'city' || key === 'country' || key === 'place' || key === 'person') &&
          !wantsAuthoritySort &&
          !locationPhrase &&
          !rawSliceWord.toLowerCase().endsWith('s');
        if (isSingleGenericPlaceWord || isSingularProperNoun) continue;

        const firstTypeWords = new Set(hits[0]!.label.toLowerCase().split(/\s+/).map(stemEnglishWord));
        const preserveLeadingModifier =
          n === 2 &&
          GENERIC_VENUE_HEADS.has(slice[1]!) &&
          !firstTypeWords.has(stemEnglishWord(slice[0]!)) &&
          !SUPERLATIVE_AND_FILLER_WORDS.has(slice[0]!);
        const preserveSpecificSubtype = n === 1 && SPECIFIC_SUBTYPE_SYNONYMS.has(key) && !firstTypeWords.has(key);
        rawTypeMatches.push({
          types: hits,
          start: i,
          len: n,
          afterPrep: firstPrepIdx >= 0 && i > firstPrepIdx,
          preserveLeadingModifier,
          preserveSpecificSubtype,
        });
        if (!preserveSpecificSubtype) {
          for (let k = preserveLeadingModifier ? i + 1 : i; k < i + n; k++) consumedIndices.add(k);
        }
      }
    }

    // English head-noun resolution:
    //   1. If a type matched BEFORE a preposition (`"clinical trials for Alzheimer disease"`),
    //      ignore types inside the post-prepositional modifier (`"disease"`) and restore their
    //      words to qualifier tokens so the disease name stays in the search query.
    //   2. If two adjacent `n=1` types appear before any preposition (`"nonprofit hospitals"`),
    //      the rightmost noun (`"hospitals"`) is the English head noun and the left noun
    //      (`"nonprofit"`) is an attributive modifier; prefer the head noun and keep the left
    //      modifier in qualifier tokens.
    const prePrepMatches = rawTypeMatches.filter(m => !m.afterPrep);
    let activeMatches = prePrepMatches.length > 0 ? prePrepMatches : rawTypeMatches;
    if (prePrepMatches.length > 0) {
      for (const dropped of rawTypeMatches) {
        if (dropped.afterPrep) {
          for (let k = dropped.start; k < dropped.start + dropped.len; k++) consumedIndices.delete(k);
        }
      }
    }
    if (activeMatches.length >= 2) {
      const sorted = [...activeMatches].sort((a, b) => a.start - b.start);
      const last = sorted[sorted.length - 1]!;
      const prev = sorted[sorted.length - 2]!;
      const gap = last.start - (prev.start + prev.len);
      if (prev.len === 1 && gap >= 0 && gap <= 2 && !/\b(and|or|vs\.?|versus)\b/i.test(headSegment)) {
        activeMatches = [last];
        for (let k = prev.start; k < prev.start + prev.len; k++) consumedIndices.delete(k);
      }
    }
    for (const m of activeMatches) {
      for (const t of m.types) {
        if (seenTypeIds.has(t.id)) continue;
        seenTypeIds.add(t.id);
        matchedTypes.push(t);
        if (matchedTypes.length >= 3) break;
      }
      if (matchedTypes.length >= 3) break;
    }
  }

  const qualifierTokens: string[] = [];
  for (let i = 0; i < headNormWords.length; i++) {
    if (consumedIndices.has(i)) continue;
    const w = headNormWords[i]!;
    if (w.length < 2 || SUPERLATIVE_AND_FILLER_WORDS.has(w)) continue;
    qualifierTokens.push(w);
  }
  // 0ms leading/trailing unambiguous geo-abbreviation, known city/country, continent, and
  // origin-demonym extraction ("LA restaurants", "Tokyo ramen", "Paris boutique hotels",
  // "Bestia Los Angeles", "European cities", "Japanese horror films").
  // Skip bare place extraction on compare queries ("Tokyo vs Kyoto", "Paris vs London")!
  const isCompareQuery = /\b(?:vs\.?|versus|compared\s+(?:to|with))\b/i.test(headSegment);
  if (!locationPhrase && !isCompareQuery && qualifierTokens.length >= 1) {
    const rawHeadWords = headSegment.split(/\s+/).filter(Boolean);
    const firstQ = qualifierTokens[0] ?? '';
    const lastQ = qualifierTokens[qualifierTokens.length - 1] ?? '';
    const canMatchAbbr = (tok: string, isEdgeUpper: boolean): string | undefined => {
      const expanded = UNAMBIGUOUS_GEO_ABBR[tok];
      if (!expanded) return undefined;
      if (tok === 'la') {
        if (/\b(?:a|de|en|el|chateau|château)\s+la\b/i.test(headSegment) || /\bla\s+la\b/i.test(headSegment)) {
          return undefined;
        }
        if (matchedTypes.length === 0 && !isEdgeUpper) return undefined;
        if (qualifierTokens.length >= 2 && qualifierTokens.every(q => q === 'la')) return undefined;
      }
      if (tok === 'us' && matchedTypes.length === 0 && !isEdgeUpper) return undefined;
      return expanded;
    };
    const firstUpper = rawHeadWords[0] === firstQ.toUpperCase();
    const lastUpper = rawHeadWords[rawHeadWords.length - 1] === lastQ.toUpperCase();
    const leadLoc = canMatchAbbr(firstQ, firstUpper);
    const trailLoc = !leadLoc ? canMatchAbbr(lastQ, lastUpper) : undefined;
    if (leadLoc) {
      locationPhrase = leadLoc;
      qualifierTokens.shift();
    } else if (trailLoc) {
      locationPhrase = trailLoc;
      qualifierTokens.pop();
    }
  }

  // Continent demonym ("European cities") & non-cuisine origin demonym ("Japanese horror films")
  if (!locationPhrase && matchedTypes.length > 0 && qualifierTokens.length >= 1) {
    const first2 = qualifierTokens.length >= 2 ? `${qualifierTokens[0]} ${qualifierTokens[1]}` : '';
    const cont2 = first2 ? CONTINENT_DEMONYM_MAP[first2] : undefined;
    const cont1 = CONTINENT_DEMONYM_MAP[qualifierTokens[0] ?? ''];
    if (cont2) {
      locationPhrase = cont2;
      qualifierTokens.splice(0, 2);
    } else if (cont1) {
      locationPhrase = cont1;
      qualifierTokens.shift();
    } else {
      const firstTypeLow = matchedTypes[0]?.name.toLowerCase() ?? '';
      const isCulinaryType =
        /^(?:restaurant|cafe|bar|recipe|dish|food|beverage|drink|bakery|pizzeria|steakhouse|winery|brewery)$/.test(
          firstTypeLow,
        );
      const originCountry = !isCulinaryType ? DEMONYM_TO_COUNTRY[qualifierTokens[0] ?? ''] : undefined;
      if (originCountry) {
        locationPhrase = titleCaseName(originCountry);
        isOriginLocation = true;
      }
    }
  }

  // Leading/trailing known city or country ("Tokyo ramen", "Paris boutique hotels", "Bestia Los Angeles")
  if (!locationPhrase && !isCompareQuery && qualifierTokens.length >= 1) {
    const rawHeadWords = headSegment.split(/\s+/).filter(Boolean);
    const hasComma = headSegment.includes(',');
    const NON_TRAIL_HEAD_PREFIXES = new Set([
      'fc',
      'ac',
      'sc',
      'real',
      'inter',
      'atletico',
      'dinamo',
      'dynamo',
      'sporting',
      'olympique',
      'saint',
      'st',
      'air',
      'miss',
      'prince',
      'king',
      'queen',
      'duke',
      'radio',
      'tv',
      'new',
      'north',
      'south',
      'east',
      'west',
      'of',
      'in',
      'de',
      'la',
      'le',
      'da',
      'del',
      'the',
      'and',
    ]);
    // 1. Try leading known place (3 -> 2 -> 1 words)
    let matchedPlace = false;
    for (let span = Math.min(3, qualifierTokens.length); span >= 1; span--) {
      if (matchedTypes.length === 0 && qualifierTokens.length <= span) continue;
      const cand = qualifierTokens.slice(0, span).join(' ');
      const resolved = lookupKnownPlacePhrase(cand);
      if (!resolved) continue;
      if (matchedTypes.length === 0) {
        // Untyped leading city: only extract when the following token is lowercase ("Tokyo ramen",
        // "Austin tacos"), NEVER breaking proper-noun titles ("New York Times", "Chicago Bulls")!
        const nextRawWord = rawHeadWords[span] ?? '';
        if (hasComma || !nextRawWord || /^[A-Z]/.test(nextRawWord)) continue;
      }
      locationPhrase = resolved;
      qualifierTokens.splice(0, span);
      matchedPlace = true;
      break;
    }
    // 2. Try trailing known place (3 -> 2 -> 1 words)
    if (!matchedPlace && (!hasComma || matchedTypes.length > 0)) {
      for (let span = Math.min(3, qualifierTokens.length); span >= 1; span--) {
        if (matchedTypes.length === 0 && qualifierTokens.length <= span) continue;
        const start = qualifierTokens.length - span;
        const cand = qualifierTokens.slice(start).join(' ');
        const resolved = lookupKnownPlacePhrase(cand);
        if (!resolved) continue;
        if (matchedTypes.length === 0) {
          const prevRawWord = rawHeadWords[rawHeadWords.length - span - 1]?.toLowerCase() ?? '';
          const firstRawWord = rawHeadWords[0]?.toLowerCase() ?? '';
          if (NON_TRAIL_HEAD_PREFIXES.has(prevRawWord) || NON_TRAIL_HEAD_PREFIXES.has(firstRawWord)) {
            continue;
          }
        }
        locationPhrase = resolved;
        qualifierTokens.splice(start, span);
        break;
      }
    }
  }
  // Culinary-venue inference: ONLY when a geographic `locationPhrase` is present and no explicit
  // type matched (`"Austin tacos"`, `"Korean barbecue in Los Angeles"`, `"Tokyo ramen"`),
  // promote recognized dish/drink nouns to `Restaurant` / `Cafe` / `Bar` while keeping the food
  // token in `qualifierTokens` for relevance scoring.
  if (matchedTypes.length === 0 && locationPhrase && qualifierTokens.length >= 1) {
    let venueKey: 'restaurant' | 'cafe' | 'bar' | undefined;
    for (let i = 0; i < qualifierTokens.length && !venueKey; i++) {
      const two = i + 1 < qualifierTokens.length ? `${qualifierTokens[i]} ${qualifierTokens[i + 1]}` : '';
      venueKey = (two ? CULINARY_VENUE_BY_NOUN[two] : undefined) ?? CULINARY_VENUE_BY_NOUN[qualifierTokens[i] ?? ''];
    }
    if (venueKey) {
      const inferred = ontology.typesByPhrase.get(venueKey)?.[0];
      if (inferred) matchedTypes.push(inferred);
    }
  }

  // 0ms particle-surname pre-nominal creator extraction ("Van Gogh famous paintings", "Da Vinci paintings",
  // "De Niro movies", "Le Corbusier buildings") — skips Hop-0 RPC stall completely!
  if (
    !creatorPhrase &&
    !locationPhrase &&
    matchedTypes.length > 0 &&
    qualifierTokens.length === 2 &&
    SURNAME_PARTICLES.has(qualifierTokens[0]!) &&
    CREATIVE_WORK_TYPE_NAMES.has(matchedTypes[0]!.name.toLowerCase())
  ) {
    creatorPhrase = titleCaseName(qualifierTokens.join(' '));
    qualifierTokens.length = 0;
  }
  // Implicit temporal / sort-objective intent ("new books", "recent sci-fi movies",
  // "latest AI models", "new rappers", "classic books", "underrated films") — strip recency/sort
  // words from literal title qualifiers so "new books" or "new rappers" never searches for "New"
  // in titles! Only creative works / events / products get a hard `[nowYear - 3, nowYear + 1]`
  // publication-year filter; People/Musicians/Venues keep `sortIntent: 'newest'` without a
  // bogus birth/publication-year cutoff.
  const RECENCY_TOKENS = new Set(['new', 'newest', 'recent', 'latest', 'current', 'upcoming', 'emerging']);
  const CLASSIC_TOKENS = new Set(['classic', 'vintage', 'retro', 'seminal']);
  const UNDERRATED_TOKENS = new Set(['underrated', 'obscure']);
  const RECENCY_YEAR_ELIGIBLE_TYPES = new Set([
    ...CREATIVE_WORK_TYPE_NAMES,
    'event',
    'festival',
    'conference',
    'product',
    'hardware',
    'podcast',
    'episode',
  ]);
  const NEW_PROPER_SECOND = new Set([
    'york',
    'orleans',
    'zealand',
    'jersey',
    'mexico',
    'delhi',
    'haven',
    'england',
    'wave',
    'age',
    'testament',
    'brunswick',
    'hampshire',
    'caledonia',
    'guinea',
  ]);
  let sortIntent: SearchSortIntent | null = null;
  if ((matchedTypes.length > 0 && qualifierTokens.length > 0) || qualifierTokens.length >= 2) {
    const keepQuals: string[] = [];
    for (let i = 0; i < qualifierTokens.length; i++) {
      const tok = qualifierTokens[i]!;
      const next = qualifierTokens[i + 1] ?? '';
      if (RECENCY_TOKENS.has(tok) && !(tok === 'new' && NEW_PROPER_SECOND.has(next))) {
        sortIntent = 'newest';
        continue;
      }
      if (CLASSIC_TOKENS.has(tok)) {
        if (!sortIntent) sortIntent = 'classic';
        continue;
      }
      if (UNDERRATED_TOKENS.has(tok)) {
        if (!sortIntent) sortIntent = 'underrated';
        continue;
      }
      keepQuals.push(tok);
    }
    if (sortIntent) {
      qualifierTokens.length = 0;
      qualifierTokens.push(...keepQuals);
      const isRecencyYearEligible =
        matchedTypes.length > 0 && matchedTypes.some(t => RECENCY_YEAR_ELIGIBLE_TYPES.has(t.name.toLowerCase()));
      if (sortIntent === 'newest' && !yearRange && isRecencyYearEligible) {
        const nowYear = new Date().getUTCFullYear();
        yearRange = { min: nowYear - 3, max: nowYear + 1 };
      }
    }
  }

  const qualifierPhrase = qualifierTokens.join(' ');
  const yearCore =
    yearRange && sortIntent !== 'newest'
      ? yearRange.max - yearRange.min === 9
        ? `${yearRange.min}s`
        : yearRange.min === yearRange.max
          ? `${yearRange.min}`
          : ''
      : '';
  const coreSearchQuery =
    [qualifierPhrase, similaritySeed ?? '', yearCore, locationPhrase ?? '', creatorPhrase ?? '']
      .filter(Boolean)
      .join(' ')
      .trim() || (sortIntent && matchedTypes[0] ? matchedTypes[0].name : trimmed);

  const isNaturalLanguage = Boolean(
    matchedTypes.length > 0 ||
      locationPhrase ||
      creatorPhrase ||
      similaritySeed ||
      yearRange ||
      sortIntent ||
      (rawWords.length >= 2 && NATURAL_LANGUAGE_TRIGGER_RE.test(lower)),
  );

  const executionPlan: SearchExecutionPlan =
    !isNaturalLanguage && rawWords.length <= 2
      ? 'exact_lookup'
      : matchedTypes.length > 0
        ? 'structured_graph'
        : 'semantic_discovery';

  const isPureTypeBrowse =
    matchedTypes.length > 0 &&
    qualifierTokens.length === 0 &&
    !locationPhrase &&
    !creatorPhrase &&
    !yearRange &&
    !similaritySeed &&
    (rawWords.length >= 2 || /\bs$/i.test(trimmed));

  return {
    rawQuery: trimmed,
    matchedTypes,
    locationPhrase,
    isNearLocation,
    isOriginLocation,
    creatorPhrase,
    creatorVerb,
    similaritySeed,
    yearRange,
    sortIntent,
    qualifierTokens,
    qualifierPhrase,
    wantsAuthoritySort:
      wantsAuthoritySort || isPureTypeBrowse || Boolean(matchedTypes.length > 0 && (locationPhrase || creatorPhrase)),
    isNaturalLanguage,
    executionPlan: isPureTypeBrowse ? 'structured_graph' : executionPlan,
    coreSearchQuery,
  };
}

// ---------------------------------------------------------------------------
// Unified QueryIR Compiler & Speculative LLM IR Merger
// ---------------------------------------------------------------------------

const CONVERSATIONAL_PREFIX_RE =
  /^(?:hey\s+|hi\s+|please\s+)?(?:what(?:'s|\s+is|\s+are)|where(?:'s|\s+is|\s+are)|whats|wheres|can\s+you\s+(?:recommend|suggest|find|show\s+me|tell\s+me)|could\s+you\s+(?:recommend|suggest|find)|i(?:'m|\s+am)\s+looking\s+for|looking\s+for|show\s+me|find\s+me|give\s+me|recommend(?:\s+me)?|suggest(?:\s+me)?|any\s+recommendations?\s+for)\s+(?:a\s+|an\s+|some\s+)?(?:really\s+|super\s+|very\s+)?(?:good|great|best|nice|awesome|cool|decent)?\s*(?:place(?:s)?\s+to\s+(?:get|eat|find|try|grab|visit|see|go\s+for)\s+|spot(?:s)?\s+(?:for|to\s+get)\s+)?/i;

const COLLOQUIAL_VENUE_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly typeHint: string }> = [
  {
    re: /\b(?:cheap\s+eats|street\s+food|places?\s+to\s+eat|where\s+to\s+eat|food\s+spots?|good\s+eats|pizza\s+spots?|neapolitan\s+pizza|ramen\s+spots?|sushi\s+spots?|taco\s+spots?|dining\s+spots?)\b/i,
    typeHint: 'Restaurant',
  },
  { re: /\b(?:places?\s+to\s+stay|where\s+to\s+stay|lodging)\b/i, typeHint: 'Hotel' },
  { re: /\b(?:coffee\s+spots?|places?\s+for\s+coffee)\b/i, typeHint: 'Cafe' },
  { re: /\b(?:drinking\s+spots?|places?\s+to\s+drink|cocktail\s+spots?)\b/i, typeHint: 'Bar' },
  {
    re: /\b(?:jazz\s+and\s+blues\s+clubs?|jazz\s+clubs?|blues\s+clubs?|music\s+venues?|live\s+music\s+clubs?)\b/i,
    typeHint: 'MusicVenue',
  },
];

const COMPARE_PATTERNS: readonly RegExp[] = [
  /^(.{2,60}?)\s+(?:vs\.?|versus|compared\s+(?:to|with))\s+(.{2,60})$/i,
  /^(?:compare|comparison\s+of|difference(?:s)?\s+between)\s+(.{2,60}?)\s+(?:and|vs\.?|versus)\s+(.{2,60})$/i,
];

const FACTOID_PATTERNS: ReadonlyArray<{
  readonly re: RegExp;
  readonly relation: FactoidRelationKind;
  readonly answerTypeHint: FactoidIrSpec['answerTypeHint'];
  readonly subjectTypeHint?: string;
}> = [
  { re: /^who\s+(?:directed|was\s+the\s+director\s+of)\s+(.+?)\??$/i, relation: 'director', answerTypeHint: 'Person' },
  {
    re: /^who\s+(?:wrote|authored|was\s+the\s+author\s+of)\s+(.+?)\??$/i,
    relation: 'author',
    answerTypeHint: 'Person',
  },
  {
    re: /^who\s+(?:founded|co-?founded|was\s+the\s+founder\s+of|started)\s+(.+?)\??$/i,
    relation: 'founder',
    answerTypeHint: 'Person',
  },
  {
    re: /^who\s+(?:painted|sculpted|was\s+the\s+(?:painter|sculptor|artist)\s+of)\s+(.+?)\??$/i,
    relation: 'creator',
    answerTypeHint: 'Person',
    subjectTypeHint: 'artwork',
  },
  {
    re: /^who\s+(?:architected|was\s+the\s+architect\s+of)\s+(.+?)\??$/i,
    relation: 'creator',
    answerTypeHint: 'Person',
    subjectTypeHint: 'building',
  },
  {
    re: /^who\s+(?:developed|programmed)\s+(.+?)\??$/i,
    relation: 'creator',
    answerTypeHint: 'Person',
    subjectTypeHint: 'software',
  },
  {
    re: /^who\s+(?:created|invented|discovered|designed|built|made|was\s+the\s+(?:creator|inventor|discoverer|designer)\s+of)\s+(.+?)\??$/i,
    relation: 'creator',
    answerTypeHint: 'Person',
  },
  { re: /^who\s+(?:produced)\s+(.+?)\??$/i, relation: 'producer', answerTypeHint: 'Person' },
  { re: /^who\s+(?:composed|scored)\s+(.+?)\??$/i, relation: 'composer', answerTypeHint: 'Person' },
  {
    re: /^(?:where\s+(?:is|are|was)|what\s+(?:country|city|region|place)\s+is)\s+(.+?)(?:\s+(?:located|in|situated|found))?\??$/i,
    relation: 'location',
    answerTypeHint: 'Place',
  },
];

const EXCEPT_TITLE_RE =
  /\b(?:except(?:\s+for)?|excluding|other\s+than|besides|not\s+including)\s+([A-Za-z0-9][A-Za-z0-9\s':&-]{1,48}?)(?=(?:,|\.|;|$))/gi;

const WORD_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseSmallNumber(raw: string): number | null {
  const clean = raw.trim().toLowerCase().replace(/,/g, '');
  if (WORD_NUMBERS[clean] !== undefined) return WORD_NUMBERS[clean]!;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

const LANDMARK_CUE_RE =
  /\b(?:tower|park|square|station|bridge|cathedral|basilica|palace|castle|museum|airport|harbor|harbour|pier|beach|market|garden|gardens|monument|memorial|stadium|arena|plaza|center|centre|university|campus|opera|theater|theatre|abbey|temple|shrine|gate|arch|wall|colosseum|acropolis|louvre|eiffel|times\s+square|central\s+park|golden\s+gate|big\s+ben|sagrada|notre\s+dame|buckingham|empire\s+state)\b/i;

const CREATOR_GENDER_PATTERNS: ReadonlyArray<{
  readonly re: RegExp;
  readonly role: CreatorConstraintIr['role'];
  readonly gender: 'female' | 'male';
}> = [
  {
    re: /\b(?:directed\s+by\s+(?:women|woman|female\s+directors?)|female[- ]directed|women\s+directors?)\b/i,
    role: 'director',
    gender: 'female',
  },
  {
    re: /\b(?:written\s+by\s+(?:women|woman|female\s+authors?)|female\s+(?:authors?|writers?)|women\s+(?:authors?|writers?))\b/i,
    role: 'author',
    gender: 'female',
  },
  {
    re: /\b(?:founded\s+by\s+(?:women|woman|female\s+founders?)|female[- ]founded|women[- ]founded)\b/i,
    role: 'founder',
    gender: 'female',
  },
  { re: /\b(?:directed\s+by\s+(?:men|male\s+directors?))\b/i, role: 'director', gender: 'male' },
];

const CREATOR_NATIONALITY_RE =
  /\b(?:written|authored|directed|created|composed|painted|founded|produced)\s+by\s+([a-z]+)\s+(authors?|writers?|novelists?|directors?|filmmakers?|artists?|painters?|composers?|musicians?|founders?|producers?|chefs?)\b/i;

const NATIONALITY_DEMONYM_SET = new Set([
  'american',
  'british',
  'english',
  'french',
  'german',
  'italian',
  'japanese',
  'spanish',
  'chinese',
  'korean',
  'indian',
  'russian',
  'brazilian',
  'mexican',
  'canadian',
  'australian',
  'austrian',
  'dutch',
  'swedish',
  'norwegian',
  'danish',
  'finnish',
  'polish',
  'portuguese',
  'greek',
  'irish',
  'scottish',
  'swiss',
  'belgian',
  'turkish',
  'egyptian',
  'moroccan',
  'argentinian',
  'argentine',
  'thai',
  'vietnamese',
  'colombian',
  'chilean',
  'peruvian',
  'nigerian',
  'south african',
  'iranian',
  'israeli',
  'lebanese',
  'czech',
  'hungarian',
  'ukrainian',
]);

function extractNumericFilters(query: string): NumericFilterIr[] {
  const out: NumericFilterIr[] = [];

  const michelin = query.match(/\b(\d|one|two|three)\s*[-]?\s*michelin\s*[-]?\s*stars?\b/i);
  if (michelin?.[1]) {
    const n = parseSmallNumber(michelin[1]);
    if (n !== null && n >= 1 && n <= 3) {
      const word = n === 3 ? 'three' : n === 2 ? 'two' : 'one';
      out.push({
        kind: 'michelin',
        op: '>=',
        value: n,
        rawClause: michelin[0],
        evidenceKeywords: [
          'michelin',
          `${n} michelin`,
          `${n}-star`,
          `${n} star`,
          `${word} michelin`,
          `${word}-star`,
          `${word} star`,
        ],
      });
    }
  }

  const runtime = query.match(
    /\b(longer\s+than|over|more\s+than|at\s+least|shorter\s+than|under|less\s+than)\s+(\d+(?:\.\d+)?|one|two|three|four|five)\s+(hours?|hrs?|minutes?|mins?)\b/i,
  );
  if (runtime?.[1] && runtime[2] && runtime[3]) {
    const n = parseSmallNumber(runtime[2]);
    if (n !== null && n > 0) {
      const unit = runtime[3].toLowerCase();
      const minutes = unit.startsWith('h') ? Math.round(n * 60) : Math.round(n);
      const cmp = runtime[1].toLowerCase();
      const op: NumericFilterIr['op'] =
        cmp.startsWith('shorter') || cmp.startsWith('under') || cmp.startsWith('less')
          ? '<'
          : cmp.startsWith('at least')
            ? '>='
            : '>';
      out.push({
        kind: 'runtime_minutes',
        op,
        value: minutes,
        rawClause: runtime[0],
        evidenceKeywords: unit.startsWith('h') ? [`${n} hour`, `${minutes} min`, 'epic'] : [`${minutes} min`],
      });
    }
  }

  const pop = query.match(
    /\b(?:population\s+)?(over|above|more\s+than|greater\s+than|at\s+least|under|below|less\s+than)\s+(\d+(?:\.\d+)?)\s*(million|m|billion|b|thousand|k)(?:\s+(?:people|inhabitants|residents|population))?\b/i,
  );
  if (
    pop?.[1] &&
    pop[2] &&
    pop[3] &&
    /\b(?:population|cit(?:y|ies)|towns?|metros?|countries|people|inhabitants|residents)\b/i.test(query)
  ) {
    const base = Number(pop[2]);
    const scaleStr = pop[3].toLowerCase();
    const mult = scaleStr.startsWith('b') ? 1_000_000_000 : scaleStr.startsWith('m') ? 1_000_000 : 1_000;
    if (Number.isFinite(base) && base > 0) {
      const cmp = pop[1].toLowerCase();
      const op: NumericFilterIr['op'] =
        cmp.startsWith('under') || cmp.startsWith('below') || cmp.startsWith('less')
          ? '<'
          : cmp.startsWith('at least')
            ? '>='
            : '>';
      out.push({
        kind: 'population',
        op,
        value: Math.round(base * mult),
        rawClause: pop[0],
        evidenceKeywords: ['megacity', 'metropolitan', 'million', 'largest'],
      });
    }
  }

  const price = query.match(/\b(under|below|less\s+than|over|above)\s+\$(\d+(?:\.\d+)?)\b/i);
  if (price?.[1] && price[2]) {
    const val = Number(price[2]);
    if (Number.isFinite(val) && val > 0) {
      const cmp = price[1].toLowerCase();
      out.push({
        kind: 'price',
        op: cmp.startsWith('over') || cmp.startsWith('above') ? '>' : '<',
        value: val,
        rawClause: price[0],
        evidenceKeywords:
          cmp.startsWith('over') || cmp.startsWith('above') ? ['luxury', 'upscale'] : ['budget', 'affordable'],
      });
    }
  }

  return out;
}

function extractSortOrder(query: string): SortOrderIr | null {
  if (/\b(?:oldest|earliest|most\s+ancient|historic)\b/i.test(query)) {
    const m = query.match(/\b(?:oldest|earliest|most\s+ancient)\b/i);
    if (m) return { kind: 'age', direction: 'asc', rawCue: m[0].toLowerCase() };
  }
  if (/\b(?:newest|most\s+recent|latest)\b/i.test(query)) {
    const m = query.match(/\b(?:newest|most\s+recent|latest)\b/i);
    if (m) return { kind: 'age', direction: 'desc', rawCue: m[0].toLowerCase() };
  }
  if (/\b(?:most\s+populous|largest\s+population|biggest\s+cities)\b/i.test(query)) {
    return { kind: 'population', direction: 'desc', rawCue: 'most populous' };
  }
  if (/\b(?:longest)\b/i.test(query) && /\b(?:movies?|films?|books?|novels?)\b/i.test(query)) {
    return { kind: 'runtime', direction: 'desc', rawCue: 'longest' };
  }
  return null;
}

function extractOrLocations(query: string, locationPhrase: string | null): string[] {
  const m = query.match(
    /\b(?:in|near|around|from)\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*){0,2})\s+or\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*){0,2})\b/i,
  );
  if (m?.[1] && m[2]) {
    const a = m[1].trim();
    const b = m[2].trim();
    if (a.length >= 2 && b.length >= 2 && a.toLowerCase() !== b.toLowerCase()) {
      return [a, b];
    }
  }
  if (locationPhrase && /\s+or\s+/i.test(locationPhrase)) {
    const parts = locationPhrase
      .split(/\s+or\s+/i)
      .map(p => p.trim())
      .filter(p => p.length >= 2);
    if (parts.length >= 2) return parts.slice(0, 3);
  }
  return [];
}

function extractOrQualifierGroups(query: string, orLocations: readonly string[]): string[][] {
  const locLower = new Set(orLocations.map(l => l.toLowerCase()));
  const orMatch = query.match(
    /\b([A-Za-z][A-Za-z-]{2,20})\s+or\s+([A-Za-z][A-Za-z-]{2,20})\s+(?:restaurants?|cafes?|bars?|hotels?|museums?|movies?|films?|books?|novels?|albums?|songs?|games?|recipes?|dishes?|clubs?|venues?|parks?|beaches?)\b/i,
  );
  if (orMatch?.[1] && orMatch[2]) {
    const a = orMatch[1].toLowerCase();
    const b = orMatch[2].toLowerCase();
    if (!locLower.has(a) && !locLower.has(b) && a !== b) {
      return [[a], [b]];
    }
  }
  const dualGenre = query.match(
    /\b(jazz|blues|rock|indie|folk|classical|electronic|hip[- ]hop|metal|punk|soul|funk|reggae|country|pop|sci[- ]fi|fantasy|horror|thriller|comedy|drama|mystery|romance|italian|japanese|french|mexican|thai|indian|chinese|korean|greek|spanish|mediterranean)\s+and\s+(jazz|blues|rock|indie|folk|classical|electronic|hip[- ]hop|metal|punk|soul|funk|reggae|country|pop|sci[- ]fi|fantasy|horror|thriller|comedy|drama|mystery|romance|italian|japanese|french|mexican|thai|indian|chinese|korean|greek|spanish|mediterranean)\b/i,
  );
  if (dualGenre?.[1] && dualGenre[2]) {
    const a = dualGenre[1].toLowerCase();
    const b = dualGenre[2].toLowerCase();
    if (a !== b) return [[a], [b]];
  }
  return [];
}

function lookupTypeByNameOrPhrase(raw: string, ontology: DynamicOntologyIndex): IndexedOntologyType | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  const norm = normalizePhrase(lower);
  const direct = ontology.typesByPhrase.get(norm)?.[0];
  if (direct) return direct;
  const singular = lower.endsWith('ies')
    ? `${lower.slice(0, -3)}y`
    : lower.endsWith('es') && /(?:ch|sh|x|s|z)es$/.test(lower)
      ? lower.slice(0, -2)
      : lower.endsWith('s') && !lower.endsWith('ss')
        ? lower.slice(0, -1)
        : lower;
  const candidates = new Set([lower, singular, norm]);
  if (singular === 'movie') candidates.add('film');
  if (singular === 'novel') candidates.add('book');
  if (singular === 'tv' || singular === 'show') candidates.add('tvshow');
  for (const t of ontology.typesById.values()) {
    if (candidates.has(t.name.toLowerCase()) || candidates.has(t.label.toLowerCase())) return t;
    for (const alias of t.phrases) {
      if (candidates.has(alias)) return t;
    }
  }
  return null;
}

function extractMultiTargetTypes(query: string, ontology: DynamicOntologyIndex): IndexedOntologyType[] {
  const m = query.match(
    /\b([a-z]{3,18})\s+(?:and|or|&)\s+([a-z]{3,18})\s+(?:about|in|from|by|of|for|on|with|near|set\s+in)\b/i,
  );
  if (!m?.[1] || !m[2]) return [];
  const t1 = lookupTypeByNameOrPhrase(m[1], ontology);
  const t2 = lookupTypeByNameOrPhrase(m[2], ontology);
  if (t1 && t2 && t1.id !== t2.id) return [t1, t2];
  return [];
}

function extractCreatorConstraint(query: string): CreatorConstraintIr | null {
  for (const pat of CREATOR_GENDER_PATTERNS) {
    if (pat.re.test(query)) return { role: pat.role, gender: pat.gender };
  }
  const nat = query.match(CREATOR_NATIONALITY_RE);
  if (nat?.[1] && nat[2]) {
    const adj = nat[1].toLowerCase();
    if (NATIONALITY_DEMONYM_SET.has(adj)) {
      const noun = nat[2].toLowerCase();
      const role: CreatorConstraintIr['role'] =
        noun.startsWith('dir') || noun.startsWith('film')
          ? 'director'
          : noun.startsWith('auth') || noun.startsWith('writ') || noun.startsWith('nov')
            ? 'author'
            : noun.startsWith('prod')
              ? 'producer'
              : noun.startsWith('found')
                ? 'founder'
                : noun.startsWith('art') || noun.startsWith('paint')
                  ? 'artist'
                  : 'creator';
      return { role, nationality: adj };
    }
  }
  return null;
}

function stripConversationalNoise(rawQuery: string): {
  cleaned: string;
  isConversational: boolean;
  colloquialTypeHint: string | null;
} {
  const trimmed = rawQuery.trim().replace(/\s+/g, ' ');
  let cleaned = trimmed.replace(CONVERSATIONAL_PREFIX_RE, '').trim();
  cleaned = cleaned.replace(/[?!]+$/g, '').trim();
  const isConversational = cleaned.length >= 3 && cleaned.toLowerCase() !== trimmed.toLowerCase();
  if (cleaned.length < 3) cleaned = trimmed;

  let colloquialTypeHint: string | null = null;
  for (const pat of COLLOQUIAL_VENUE_PATTERNS) {
    if (pat.re.test(trimmed)) {
      colloquialTypeHint = pat.typeHint;
      break;
    }
  }
  return { cleaned, isConversational, colloquialTypeHint };
}

function stripNegationClausesForEmbedding(query: string): string {
  return query
    .replace(
      /\b(?:without|except(?:\s+for)?|excluding|avoid(?:ing)?|not\s+in|not\s+about|not\s+including|not\s+touristy|no\s+[a-z]{3,})\s*[a-z0-9\s'-]{0,42}(?=(?:,|\.|;|$))/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function compileQueryToIr(rawQuery: string, intent: ParsedNlIntent, ontology: DynamicOntologyIndex): QueryIr {
  const { cleaned, isConversational, colloquialTypeHint } = stripConversationalNoise(rawQuery);

  for (const pat of COMPARE_PATTERNS) {
    const m = rawQuery.trim().match(pat);
    if (m?.[1] && m[2]) {
      const a = m[1]
        .trim()
        .replace(/[?!]+$/g, '')
        .trim();
      const b = m[2]
        .trim()
        .replace(/[?!]+$/g, '')
        .trim();
      if (a.length >= 2 && b.length >= 2 && a.toLowerCase() !== b.toLowerCase()) {
        return {
          rawQuery,
          cleanedQuery: `${a} ${b}`,
          semanticQuery: `${a} ${b}`,
          intent: 'compare',
          anchorEntities: [a, b],
          factoid: null,
          orLocations: [],
          orQualifierGroups: [],
          multiTargetTypes: [],
          numericFilters: [],
          sortOrder: null,
          nearLandmark: null,
          creatorConstraint: null,
          excludeTerms: [],
          excludeEntityTitles: [],
          isConversational: false,
          colloquialTypeHint: null,
        };
      }
    }
  }

  for (const spec of FACTOID_PATTERNS) {
    const m = rawQuery.trim().match(spec.re);
    if (m?.[1]) {
      const anchor = m[1]
        .trim()
        .replace(
          /^(?:the\s+(?:movie|film|book|novel|company|city|monument|landmark|album|song|painting|artwork|building|game)\s+)/i,
          '',
        )
        .replace(/\s+(?:movie|film|book|novel|painting)$/i, '')
        .trim();
      if (anchor.length >= 2) {
        return {
          rawQuery,
          cleanedQuery: anchor,
          semanticQuery: rawQuery.trim(),
          intent: 'factoid',
          anchorEntities: [anchor],
          factoid: {
            anchor,
            relation: spec.relation,
            answerTypeHint: spec.answerTypeHint,
            ...(spec.subjectTypeHint ? { subjectTypeHint: spec.subjectTypeHint } : {}),
          },
          orLocations: [],
          orQualifierGroups: [],
          multiTargetTypes: [],
          numericFilters: [],
          sortOrder: null,
          nearLandmark: null,
          creatorConstraint: null,
          excludeTerms: [],
          excludeEntityTitles: [],
          isConversational: false,
          colloquialTypeHint: null,
        };
      }
    }
  }

  const excludeSet = new Set<string>(expandConceptualNegations(extractNegatedTerms(rawQuery)));
  const softNot = rawQuery.match(/\bnot\s+(touristy|crowded|expensive|violent|spicy|sweet|loud)\b/i);
  if (softNot?.[1]) {
    const adj = softNot[1].toLowerCase();
    excludeSet.add(adj);
    const expanded = CONCEPTUAL_NEGATION_EXPANSIONS[adj];
    if (expanded) for (const e of expanded) excludeSet.add(e);
  }

  const excludeEntityTitles: string[] = [];
  const exRe = new RegExp(EXCEPT_TITLE_RE.source, 'gi');
  for (let exM = exRe.exec(rawQuery); exM !== null; exM = exRe.exec(rawQuery)) {
    const phrase = (exM[1] || '').trim();
    if (phrase.length >= 3) {
      excludeEntityTitles.push(phrase.toLowerCase());
      excludeSet.add(phrase.toLowerCase());
    }
  }

  const orLocations = extractOrLocations(cleaned, intent.locationPhrase);
  const orQualifierGroups = extractOrQualifierGroups(cleaned, orLocations);
  const multiTargetTypes = extractMultiTargetTypes(cleaned, ontology);
  const numericFilters = extractNumericFilters(cleaned);
  const sortOrder = extractSortOrder(cleaned);
  const creatorConstraint = extractCreatorConstraint(cleaned);

  let nearLandmark: string | null = null;
  const nearMatch = cleaned.match(
    /\b(?:near|next\s+to|by|around|close\s+to)\s+(?:the\s+)?([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*){0,3})$/i,
  );
  if (nearMatch?.[1]) {
    const candidate = nearMatch[1].trim();
    const hasExplicitThe = /\b(?:near|next\s+to|around|close\s+to)\s+the\s+/i.test(cleaned);
    if (hasExplicitThe || LANDMARK_CUE_RE.test(candidate)) {
      nearLandmark = candidate;
    }
  }

  const positiveBase = stripNegationClausesForEmbedding(cleaned);
  const semanticQuery = positiveBase.length >= 3 ? positiveBase : cleaned;

  const hasStructuredConstraint =
    Boolean(intent.locationPhrase) ||
    Boolean(intent.creatorPhrase) ||
    Boolean(intent.yearRange) ||
    orLocations.length > 0 ||
    numericFilters.length > 0 ||
    sortOrder !== null ||
    nearLandmark !== null ||
    creatorConstraint !== null ||
    multiTargetTypes.length > 0;

  const intentKind: QueryIntentKind = intent.similaritySeed
    ? 'similar'
    : intent.executionPlan === 'exact_lookup' && !hasStructuredConstraint
      ? 'lookup'
      : hasStructuredConstraint
        ? 'filter'
        : 'discover';

  return {
    rawQuery,
    cleanedQuery: cleaned,
    semanticQuery,
    intent: intentKind,
    anchorEntities: intent.similaritySeed ? [intent.similaritySeed] : [],
    factoid: null,
    orLocations,
    orQualifierGroups,
    multiTargetTypes,
    numericFilters,
    sortOrder,
    nearLandmark,
    creatorConstraint,
    excludeTerms: [...excludeSet],
    excludeEntityTitles,
    isConversational,
    colloquialTypeHint,
  };
}

/**
 * Full 8-field speculative `StructuredQueryIr` merger:
 * Backfills missing `targetType`, `locationPhrase`, `creatorPhrase`, `yearRange` (`minYear`/`maxYear`),
 * `qualifierTokens` (`includeTerms`), `excludeTerms`, and `semanticQuery` into BOTH `ParsedNlIntent`
 * and `QueryIr` without overwriting verified deterministic slots.
 */
export function mergeStructuredIrIntoPlan(opts: {
  readonly intent: ParsedNlIntent;
  readonly ir: QueryIr;
  readonly llm: StructuredQueryIr;
  readonly ontology: DynamicOntologyIndex;
}): { readonly intent: ParsedNlIntent; readonly ir: QueryIr } {
  const { llm, ontology } = opts;
  let intent = opts.intent;

  const resolvedType =
    intent.matchedTypes.length === 0 && llm.targetType ? lookupTypeByNameOrPhrase(llm.targetType, ontology) : null;

  const mergedTypes = resolvedType ? [resolvedType] : intent.matchedTypes;
  const mergedLocation = intent.locationPhrase ?? (llm.location?.trim() || null);
  const mergedCreator = intent.creatorPhrase ?? (llm.creator?.trim() || null);

  let mergedYearRange = intent.yearRange;
  if (!mergedYearRange && (llm.minYear !== undefined || llm.maxYear !== undefined)) {
    mergedYearRange = {
      min: llm.minYear ?? 1000,
      max: llm.maxYear ?? 2100,
    };
  }

  const qualSet = new Set<string>(intent.qualifierTokens);
  for (const term of llm.includeTerms) {
    for (const tok of term.toLowerCase().split(/\s+/)) {
      const clean = tok.replace(/[^a-z0-9-]/g, '');
      if (clean.length >= 2 && !SUPERLATIVE_AND_FILLER_WORDS.has(clean)) {
        qualSet.add(clean);
      }
    }
  }
  const mergedQualifiers = [...qualSet];
  const mergedQualifierPhrase = mergedQualifiers.join(' ');

  intent = {
    ...intent,
    matchedTypes: mergedTypes,
    locationPhrase: mergedLocation,
    creatorPhrase: mergedCreator,
    yearRange: mergedYearRange,
    qualifierTokens: mergedQualifiers,
    qualifierPhrase: mergedQualifierPhrase,
    wantsAuthoritySort:
      intent.wantsAuthoritySort || Boolean(mergedTypes.length > 0 && (mergedLocation || mergedCreator)),
    isNaturalLanguage: true,
    executionPlan: mergedTypes.length > 0 ? 'structured_graph' : intent.executionPlan,
  };

  const mergedExcludes = expandConceptualNegations([...opts.ir.excludeTerms, ...llm.excludeTerms]);
  const ir: QueryIr = {
    ...opts.ir,
    semanticQuery:
      llm.semanticQuery && llm.semanticQuery.trim().length >= 3 ? llm.semanticQuery.trim() : opts.ir.semanticQuery,
    excludeTerms: mergedExcludes,
    intent:
      opts.ir.intent === 'discover' && (mergedLocation || mergedCreator || mergedYearRange || resolvedType)
        ? 'filter'
        : opts.ir.intent,
  };

  return { intent, ir };
}

/** Backwards-compatible helper merging `excludeTerms` + `semanticQuery` directly on `QueryIr`. */
export function mergeLlmIrIntoQueryIr(base: QueryIr, llm: StructuredQueryIr): QueryIr {
  return {
    ...base,
    semanticQuery: llm.semanticQuery && llm.semanticQuery.length >= 3 ? llm.semanticQuery : base.semanticQuery,
    excludeTerms: expandConceptualNegations([...base.excludeTerms, ...llm.excludeTerms]),
  };
}

export function evaluateNumericFilters(
  filters: readonly NumericFilterIr[],
  candidate: {
    readonly name: string;
    readonly description: string;
    readonly props?: Readonly<Record<string, unknown>>;
  },
): { readonly boost: number; readonly penalty: number; readonly matchedCount: number } {
  if (filters.length === 0) return { boost: 0, penalty: 0, matchedCount: 0 };
  const hay = `${candidate.name} ${candidate.description}`.toLowerCase();
  let boost = 0;
  let penalty = 0;
  let matchedCount = 0;

  const compare = (actual: number, op: NumericFilterIr['op'], target: number): boolean => {
    switch (op) {
      case '>':
        return actual > target;
      case '>=':
        return actual >= target;
      case '<':
        return actual < target;
      case '<=':
        return actual <= target;
      case '=':
        return actual === target;
    }
  };

  for (const f of filters) {
    let resolvedActual: number | null = null;
    if (candidate.props) {
      for (const [k, v] of Object.entries(candidate.props)) {
        const num =
          typeof v === 'number' ? v : typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null;
        if (num === null || !Number.isFinite(num)) continue;
        const kl = k.toLowerCase();
        if (f.kind === 'population' && kl.includes('pop')) resolvedActual = num;
        else if (f.kind === 'runtime_minutes' && (kl.includes('runtime') || kl.includes('duration')))
          resolvedActual = num;
        else if (f.kind === 'michelin' && kl.includes('michelin')) resolvedActual = num;
      }
    }

    if (resolvedActual === null && f.kind === 'runtime_minutes') {
      const hm = hay.match(/\b(\d{2,3})\s*(?:minutes?|mins?)\b/i);
      if (hm?.[1]) resolvedActual = Number(hm[1]);
      else {
        const hr = hay.match(/\b(\d(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
        if (hr?.[1]) resolvedActual = Math.round(Number(hr[1]) * 60);
      }
    } else if (resolvedActual === null && f.kind === 'population') {
      const pm = hay.match(
        /\bpopulation\s+(?:of\s+)?(?:over\s+|about\s+|approximately\s+)?(\d+(?:\.\d+)?)\s*(million|billion)\b/i,
      );
      if (pm?.[1] && pm[2]) {
        resolvedActual = Math.round(Number(pm[1]) * (pm[2].toLowerCase().startsWith('b') ? 1_000_000_000 : 1_000_000));
      }
    } else if (resolvedActual === null && f.kind === 'michelin') {
      const mm = hay.match(
        /\b(one|two|three|[123])\s*[-]?\s*(?:michelin\s*[-]?\s*stars?|stars?\s+(?:from|in)\s+(?:the\s+)?michelin)\b/i,
      );
      if (mm?.[1]) resolvedActual = parseSmallNumber(mm[1]);
    }

    if (resolvedActual !== null) {
      if (compare(resolvedActual, f.op, f.value)) {
        matchedCount += 1;
        boost += 26;
      } else {
        penalty += 22;
      }
    } else {
      const hits = f.evidenceKeywords.filter(kw => hay.includes(kw)).length;
      if (hits >= 2) {
        matchedCount += 1;
        boost += 18;
      } else if (hits === 1) {
        boost += 8;
      }
    }
  }

  return { boost, penalty, matchedCount };
}

export function evaluateSortOrderBonus(
  sort: SortOrderIr | null,
  candidate: { readonly description: string; readonly year?: number | null },
): number {
  if (!sort) return 0;
  if (sort.kind === 'age') {
    let year = candidate.year ?? null;
    if (year === null) {
      const m = candidate.description.match(
        /\b(?:founded|established|chartered|opened|built|created)\s+(?:in\s+)?(\d{4})\b/i,
      );
      if (m?.[1]) year = Number(m[1]);
    }
    if (year !== null && year >= 800 && year <= 2030) {
      if (sort.direction === 'asc') {
        return Math.max(0, Math.min(26, ((2025 - year) / 1000) * 26));
      }
      return Math.max(0, Math.min(20, ((year - 1900) / 125) * 20));
    }
  }
  return 0;
}

export function stripScopedCategoryNouns(query: string, ontology?: DynamicOntologyIndex): string {
  if (ontology) {
    return parseNaturalLanguageIntent(query, ontology).coreSearchQuery;
  }
  const rawTokens = query.trim().split(/\s+/).filter(Boolean);
  if (rawTokens.length <= 1) return query.trim();
  const categoryNouns = new Set([
    'dish',
    'dishes',
    'meal',
    'meals',
    'recipe',
    'recipes',
    'food',
    'foods',
    'album',
    'albums',
    'song',
    'songs',
    'track',
    'tracks',
    'record',
    'records',
    'movie',
    'movies',
    'film',
    'films',
    'show',
    'shows',
    'series',
    'book',
    'books',
    'novel',
    'novels',
    'site',
    'sites',
    'place',
    'places',
    'destination',
    'destinations',
    'city',
    'cities',
    'house',
    'houses',
    'brand',
    'brands',
    'company',
    'companies',
    'lab',
    'labs',
    'restaurant',
    'restaurants',
    'hotel',
    'hotels',
    'museum',
    'museums',
  ]);
  const kept = rawTokens.filter(w => {
    const clean = w.toLowerCase().replace(/[^a-z0-9-]/g, '');
    return clean.length >= 2 && !SUPERLATIVE_AND_FILLER_WORDS.has(clean) && !categoryNouns.has(clean);
  });
  return kept.length > 0 ? kept.join(' ') : query.trim();
}

export function parseSemanticPlanJson(
  rawText: string,
  validSpaceIds: ReadonlySet<string>,
): SingleShotSemanticPlan | null {
  const match = /\{[\s\S]*\}/.exec(rawText.trim());
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>;
    const extractStrings = (val: unknown, max: number): string[] => {
      if (!Array.isArray(val)) return [];
      const out: string[] = [];
      const seen = new Set<string>();
      for (const item of val) {
        if (typeof item !== 'string') continue;
        const clean = item.replace(/\s+/g, ' ').trim();
        if (!clean || clean.length > 64) continue;
        const k = clean.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(clean);
        if (out.length >= max) break;
      }
      return out;
    };

    const spaceIds: string[] = [];
    const seenSpaces = new Set<string>();
    if (Array.isArray(parsed.spaceIds)) {
      for (const raw of parsed.spaceIds) {
        if (typeof raw !== 'string' || !isValidHexId(raw)) continue;
        const hex = normalizeHexId(raw);
        if (seenSpaces.has(hex)) continue;
        if (validSpaceIds.size > 0 && !validSpaceIds.has(hex)) continue;
        seenSpaces.add(hex);
        spaceIds.push(hex);
        if (spaceIds.length >= 3) break;
      }
    }

    const normalizedQuery =
      typeof parsed.normalizedQuery === 'string' && parsed.normalizedQuery.trim()
        ? parsed.normalizedQuery.trim()
        : null;
    const location = typeof parsed.location === 'string' && parsed.location.trim() ? parsed.location.trim() : null;
    const rawSummary = typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : null;
    const summary =
      rawSummary && !/\b(knowledge graph|indexed|coverage|lexical|dedicated)\b/i.test(rawSummary) ? rawSummary : null;

    return {
      normalizedQuery,
      spaceIds,
      preferredTypes: extractStrings(parsed.preferredTypes, 3),
      location,
      searchTerms: extractStrings(parsed.searchTerms, 8),
      globalTerms: extractStrings(parsed.globalTerms, 3),
      summary,
    };
  } catch {
    return null;
  }
}
