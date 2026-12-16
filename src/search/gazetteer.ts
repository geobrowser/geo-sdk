/**
 * Instance-scoped Place, Food/Cuisine, Creator & Space-Hierarchy Gazetteer (`GazetteerStore`)
 * plus pure 0ms pre-nominal slot refinement (`LA restaurants`, `Tokyo sushi`, `NYC cocktail bars`).
 *
 * Uses `BoundedTtlCache` + `SingleflightGroup` (zero unbounded module-level Maps).
 */

import {
  expandQualifierMorphology,
  isEditDistanceAtMostOne,
  NON_PLACE_MODIFIER_WORDS,
  normalizeLocationSync,
  normalizePhrase,
  SUBCITY_PARENT_REGION,
  stemEnglishWord,
  UNAMBIGUOUS_GEO_ABBR,
} from './lexicon.js';
import type { DynamicOntologyIndex } from './ontology.js';
import type { ParsedNlIntent } from './plan-ir.js';
import { BoundedTtlCache, SingleflightGroup } from './state-machines.js';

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
export class GazetteerStore {
  readonly places = new BoundedTtlCache<string, readonly PlaceAuthorityEntry[]>({
    maxEntries: 16,
    ttlMs: 10 * 60_000,
  });
  readonly placesInflight = new SingleflightGroup<string, readonly PlaceAuthorityEntry[]>();

  readonly foodLexicons = new BoundedTtlCache<string, ReadonlySet<string>>({
    maxEntries: 16,
    ttlMs: 15 * 60_000,
  });
  readonly foodInflight = new SingleflightGroup<string, ReadonlySet<string>>();

  readonly creators = new BoundedTtlCache<string, { readonly ids: string[]; readonly canonicalName: string | null }>({
    maxEntries: 512,
    ttlMs: 15 * 60_000,
  });

  readonly foodProbes = new BoundedTtlCache<string, boolean>({
    maxEntries: 512,
    ttlMs: 15 * 60_000,
  });

  readonly spaceTrees = new BoundedTtlCache<string, CachedSpaceTreeSnapshot>({
    maxEntries: 16,
    ttlMs: 10 * 60_000,
  });
  readonly spaceTreesInflight = new SingleflightGroup<string, CachedSpaceTreeSnapshot>();

  clear(): void {
    this.places.clear();
    this.foodLexicons.clear();
    this.creators.clear();
    this.foodProbes.clear();
    this.spaceTrees.clear();
  }
}

const SMALL_CONNECTORS = new Set(['of', 'the', 'and', 'de', 'da', 'di', 'du', 'le', 'la', 'les', 'el']);

export const PRE_NOMINAL_DEMONYMS: ReadonlySet<string> = new Set([
  'african',
  'american',
  'argentinian',
  'asian',
  'australian',
  'austrian',
  'belgian',
  'brazilian',
  'british',
  'canadian',
  'caribbean',
  'chinese',
  'danish',
  'dutch',
  'eastern',
  'egyptian',
  'english',
  'ethiopian',
  'european',
  'finnish',
  'french',
  'german',
  'greek',
  'indian',
  'irish',
  'italian',
  'japanese',
  'korean',
  'latin',
  'lebanese',
  'mediterranean',
  'mexican',
  'moroccan',
  'nordic',
  'northern',
  'norwegian',
  'peruvian',
  'polish',
  'portuguese',
  'russian',
  'scandinavian',
  'scottish',
  'southern',
  'spanish',
  'swedish',
  'swiss',
  'thai',
  'turkish',
  'vietnamese',
  'western',
]);

export const GEO_VENUE_TYPE_NAMES: ReadonlySet<string> = new Set([
  'restaurant',
  'cafe',
  'bar',
  'hotel',
  'museum',
  'landmark',
  'building',
  'nationalpark',
  'hikingtrail',
  'university',
  'sportsteam',
  'company',
  'destination',
  'neighborhood',
  'city',
]);

export const FOOD_TITLE_STOPWORDS: ReadonlySet<string> = new Set([
  'classic',
  'authentic',
  'traditional',
  'crispy',
  'homemade',
  'simple',
  'easy',
  'quick',
  'best',
  'basic',
  'fresh',
  'hot',
  'cold',
  'sweet',
  'sour',
  'spicy',
  'roasted',
  'baked',
  'fried',
  'grilled',
  'braised',
  'steamed',
  'smoked',
  'slow',
  'cooked',
  'sauce',
  'soup',
  'broth',
  'stock',
  'dough',
  'crust',
  'oil',
  'butter',
  'cream',
  'milk',
  'water',
  'salt',
  'sugar',
  'spice',
  'herb',
  'style',
  'hour',
  'mother',
  'artisan',
  'country',
  'savory',
  'aromatic',
  'soft',
  'hard',
  'green',
  'red',
  'white',
  'black',
  'brown',
  'golden',
  'pork',
  'beef',
  'chicken',
  'shrimp',
  'egg',
  'meat',
  'dish',
  'dishes',
  'recipe',
  'recipes',
  'food',
  'meal',
  'bowl',
  'plate',
  'pot',
  'pan',
  'new',
  'york',
]);

/**
 * Pure algorithmic matcher for place abbreviations, initialisms, and nicknames against GeoDB's
 * Place authority index (`sf -> San Francisco`, `nyc -> New York City`, `vegas -> Las Vegas`).
 */
export function matchPlaceAbbreviation(
  phrase: string,
  entries: readonly PlaceAuthorityEntry[],
  limit = 6,
): Array<PlaceAuthorityEntry & { matchScore: number }> {
  const clean = phrase
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (clean.length < 2 || clean.length > 8) return [];

  const dimStem = clean.replace(/(?:ie|y)$/i, '').replace(/([a-z])\1+$/, '$1');
  const scored: Array<PlaceAuthorityEntry & { matchScore: number }> = [];

  for (const entry of entries) {
    const baseName = entry.name.replace(/\s*\([^)]+\)\s*$/, '').trim();
    const words = baseName
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) continue;

    let tier = 0;
    if (words.length >= 2) {
      const fullInitials = words.map(w => w[0]).join('');
      const contentWords = words.filter(w => !SMALL_CONNECTORS.has(w));
      const contentInitials = contentWords.map(w => w[0]).join('');
      const noCityWords = words[words.length - 1] === 'city' ? words.slice(0, -1) : words;
      const noCityInitials = noCityWords.length >= 2 ? noCityWords.map(w => w[0]).join('') : '';
      let trailingSingles = '';
      for (let i = words.length - 1; i >= 0 && words[i]!.length === 1; i--) {
        trailingSingles = words[i]! + trailingSingles;
      }

      if (
        clean === fullInitials ||
        (contentInitials.length >= 2 && clean === contentInitials) ||
        (noCityInitials.length >= 2 && clean === noCityInitials) ||
        (trailingSingles.length >= 2 && clean === trailingSingles)
      ) {
        tier = 120;
      } else if (
        clean.length >= 4 &&
        (words[words.length - 1] === clean ||
          (noCityWords.length >= 2 && noCityWords[noCityWords.length - 1] === clean))
      ) {
        tier = 105;
      }
    }

    if (tier === 0 && clean.length >= 4) {
      const first = words[0]!;
      if (
        first.length > clean.length &&
        (first.startsWith(clean) || (dimStem.length >= 4 && first.startsWith(dimStem)))
      ) {
        tier = 88;
      } else if (words.length === 1 && first.length >= 4 && isEditDistanceAtMostOne(clean, first)) {
        tier = 84;
      }
    }

    if (tier === 0) continue;
    const authBonus =
      (entry.isDestination ? 48 : 0) + (entry.views > 0 ? Math.min(60, Math.log10(entry.views + 1) * 9) : 0);
    const brevity = Math.max(0, 14 - words.length * 3);
    scored.push({ ...entry, matchScore: tier + authBonus + brevity });
  }

  scored.sort((a, b) => b.matchScore - a.matchScore);
  return scored.slice(0, limit);
}

/**
 * 0ms synchronous lookup against the warmed `PlaceAuthorityEntry[]` list.
 */
export function resolvePlaceFromCacheSync(
  phrase: string,
  entries: readonly PlaceAuthorityEntry[],
  limit = 8,
): { ids: string[]; canonicalName: string; isCountry: boolean; spaceIds?: string[] } | null {
  if (entries.length === 0) return null;
  const clean = phrase.trim();
  const normTarget = normalizePhrase(clean);
  if (!normTarget) return null;

  const exactMatches: PlaceAuthorityEntry[] = [];
  for (const e of entries) {
    const base = e.name
      .replace(/,.*$/, '')
      .replace(/\s*\([^)]+\)\s*$/, '')
      .trim();
    const normBase = normalizePhrase(base);
    if (normBase === normTarget || normBase === `${normTarget} city`) {
      exactMatches.push(e);
    }
  }
  if (exactMatches.length > 0) {
    exactMatches.sort((a, b) => {
      const sa = (a.isDestination ? 50 : 0) + (a.isCountry ? 40 : 0) + Math.log10(a.views + 1) * 8;
      const sb = (b.isDestination ? 50 : 0) + (b.isCountry ? 40 : 0) + Math.log10(b.views + 1) * 8;
      return sb - sa;
    });
    const best = exactMatches[0]!;
    const canonicalName = best.name
      .replace(/,.*$/, '')
      .replace(/\s*\([^)]+\)\s*$/, '')
      .trim();
    const isCountry = exactMatches.some(m => m.isCountry);
    const spaceIds = [...new Set(exactMatches.map(m => m.spaceId).filter((s): s is string => Boolean(s)))];
    return {
      ids: [...new Set(exactMatches.map(m => m.id))].slice(0, limit),
      canonicalName,
      isCountry,
      ...(spaceIds.length > 0 ? { spaceIds } : {}),
    };
  }

  if (!/\s/.test(clean) && clean.length >= 2 && clean.length <= 8) {
    const abbr = matchPlaceAbbreviation(clean, entries, 6);
    if (abbr.length > 0 && abbr[0]!.matchScore >= 130) {
      const canonicalName = abbr[0]!.name
        .replace(/,.*$/, '')
        .replace(/\s*\([^)]+\)\s*$/, '')
        .trim();
      const normCanon = normalizePhrase(canonicalName);
      const sameCanon = entries.filter(
        e =>
          normalizePhrase(
            e.name
              .replace(/,.*$/, '')
              .replace(/\s*\([^)]+\)\s*$/, '')
              .trim(),
          ) === normCanon,
      );
      const allIds = [
        ...new Set([
          ...abbr.filter(a => normalizePhrase(a.name.replace(/,.*$/, '').trim()) === normCanon).map(a => a.id),
          ...sameCanon.map(e => e.id),
        ]),
      ];
      const spaceIds = [
        ...new Set([
          ...abbr.map(a => a.spaceId).filter((s): s is string => Boolean(s)),
          ...sameCanon.map(e => e.spaceId).filter((s): s is string => Boolean(s)),
        ]),
      ];
      return {
        ids: allIds.slice(0, limit),
        canonicalName,
        isCountry: sameCanon.some(e => e.isCountry) || Boolean(abbr[0]!.isCountry),
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
      };
    }
    const expandedAbbr = UNAMBIGUOUS_GEO_ABBR[clean.toLowerCase()];
    if (expandedAbbr) {
      const normExp = normalizePhrase(expandedAbbr);
      const matched = entries.filter(e => {
        const base = e.name
          .replace(/,.*$/, '')
          .replace(/\s*\([^)]+\)\s*$/, '')
          .trim();
        return normalizePhrase(base) === normExp || normalizePhrase(e.name) === normExp;
      });
      if (matched.length > 0) {
        const spaceIds = [...new Set(matched.map(m => m.spaceId).filter((s): s is string => Boolean(s)))];
        return {
          ids: [...new Set(matched.map(m => m.id))].slice(0, limit),
          canonicalName: expandedAbbr,
          isCountry: matched.some(m => m.isCountry),
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
        };
      }
    }
  }
  return null;
}

/**
 * Pure 0ms pre-nominal entity/location/food slot-filling backed by warmed Place & Food lexicons.
 */
export function refineIntentWithLiveDictionaries(opts: {
  readonly intent: ParsedNlIntent;
  readonly ontology: DynamicOntologyIndex;
  readonly placeEntries: readonly PlaceAuthorityEntry[];
  readonly foodLexicon: ReadonlySet<string>;
}): {
  intent: ParsedNlIntent;
  preResolvedLocation: { ids: string[]; canonicalName: string; isCountry: boolean; spaceIds?: string[] } | null;
} {
  const { intent, ontology, placeEntries, foodLexicon } = opts;
  const rawLower = intent.rawQuery.toLowerCase();

  const isPlaceCandidateTokenAllowed = (span: string, atStart: boolean): boolean => {
    const clean = span.trim().toLowerCase();
    if (!clean) return false;
    if (PRE_NOMINAL_DEMONYMS.has(clean)) return false;
    if (!clean.includes(' ') && NON_PLACE_MODIFIER_WORDS.has(clean)) return false;
    if (
      clean === 'la' &&
      (!atStart || /\b(?:a|de|en|el|chateau|château)\s+la\b/i.test(rawLower) || /\bla\s+la\b/i.test(rawLower))
    ) {
      return false;
    }
    return true;
  };

  const lookupPlaceSync = (
    span: string,
    atStart: boolean,
  ): { ids: string[]; canonicalName: string; isCountry: boolean; spaceIds?: string[] } | null => {
    if (!isPlaceCandidateTokenAllowed(span, atStart)) return null;
    if (placeEntries.length > 0) {
      const hit = resolvePlaceFromCacheSync(span, placeEntries, 8);
      if (hit && hit.canonicalName) return hit;
    }
    const lowSpan = span.trim().toLowerCase();
    const abbr = UNAMBIGUOUS_GEO_ABBR[lowSpan];
    if (abbr) {
      const norm = normalizeLocationSync(abbr);
      return { ids: [], canonicalName: norm.canonicalName, isCountry: norm.isCountry };
    }
    if (SUBCITY_PARENT_REGION[lowSpan]) {
      const titled = lowSpan.replace(/\b[a-z]/g, ch => ch.toUpperCase());
      return { ids: [], canonicalName: titled, isCountry: false };
    }
    return null;
  };

  const matchesFood = (tokens: readonly string[]): boolean => {
    if (tokens.length === 0) return false;
    const joined = normalizePhrase(tokens.join(' '));
    if (foodLexicon.has(joined)) return true;
    if (tokens.length === 1) {
      const t = tokens[0]!.toLowerCase();
      const stem = stemEnglishWord(t);
      if (foodLexicon.has(t) || foodLexicon.has(stem)) return true;
      for (const variant of expandQualifierMorphology(t)) {
        if (foodLexicon.has(variant) || foodLexicon.has(stemEnglishWord(variant))) return true;
      }
    }
    const last = tokens[tokens.length - 1]?.toLowerCase() ?? '';
    if (tokens.length === 2 && last && (foodLexicon.has(last) || foodLexicon.has(stemEnglishWord(last)))) {
      return true;
    }
    return false;
  };

  let matchedTypes = [...intent.matchedTypes];
  let locationPhrase = intent.locationPhrase;
  let qualifierTokens = [...intent.qualifierTokens];
  let preResolvedLocation: { ids: string[]; canonicalName: string; isCountry: boolean; spaceIds?: string[] } | null =
    null;
  let changed = false;

  if (locationPhrase && placeEntries.length > 0) {
    const hit = resolvePlaceFromCacheSync(locationPhrase, placeEntries, 8);
    if (hit && hit.canonicalName) preResolvedLocation = hit;
  }

  const hasGeoVenueType = matchedTypes.some(t => GEO_VENUE_TYPE_NAMES.has(t.name.toLowerCase()));

  if (!locationPhrase && hasGeoVenueType && qualifierTokens.length > 0) {
    let matchedSpan: {
      start: number;
      len: number;
      hit: { ids: string[]; canonicalName: string; isCountry: boolean; spaceIds?: string[] };
    } | null = null;
    for (let len = Math.min(3, qualifierTokens.length); len >= 1 && !matchedSpan; len--) {
      const span = qualifierTokens.slice(0, len).join(' ');
      const hit = lookupPlaceSync(span, true);
      if (hit) matchedSpan = { start: 0, len, hit };
    }
    if (!matchedSpan && qualifierTokens.length >= 2) {
      for (let len = Math.min(2, qualifierTokens.length - 1); len >= 1 && !matchedSpan; len--) {
        const start = qualifierTokens.length - len;
        const span = qualifierTokens.slice(start).join(' ');
        const hit = lookupPlaceSync(span, false);
        if (hit) matchedSpan = { start, len, hit };
      }
    }
    if (matchedSpan) {
      locationPhrase = matchedSpan.hit.canonicalName;
      preResolvedLocation = matchedSpan.hit;
      qualifierTokens = qualifierTokens.filter(
        (_, idx) => idx < matchedSpan!.start || idx >= matchedSpan!.start + matchedSpan!.len,
      );
      changed = true;
    }
  }

  const DISALLOWED_FOOD_LOC_PREFIXES = new Set([
    'st',
    'saint',
    'san',
    'santa',
    'mount',
    'mt',
    'fort',
    'ft',
    'port',
    'new',
    'capital',
    'prince',
    'king',
    'queen',
  ]);
  const hasCommaOrOfGuard = /,/.test(intent.rawQuery) || /\bof\b/i.test(intent.rawQuery);

  if (
    !hasCommaOrOfGuard &&
    matchedTypes.length === 0 &&
    locationPhrase &&
    qualifierTokens.length > 0 &&
    matchesFood(qualifierTokens)
  ) {
    const restType = ontology.typesByPhrase.get('restaurant')?.[0];
    if (restType) {
      matchedTypes = [restType];
      changed = true;
    }
  }

  if (
    !hasCommaOrOfGuard &&
    matchedTypes.length === 0 &&
    !locationPhrase &&
    qualifierTokens.length >= 2 &&
    qualifierTokens.length <= 4
  ) {
    const restType = ontology.typesByPhrase.get('restaurant')?.[0];
    if (restType) {
      for (let locLen = Math.min(2, qualifierTokens.length - 1); locLen >= 1; locLen--) {
        const locSpan = qualifierTokens.slice(0, locLen).join(' ');
        if (DISALLOWED_FOOD_LOC_PREFIXES.has(locSpan.toLowerCase())) continue;
        const foodSpan = qualifierTokens.slice(locLen);
        if (!matchesFood(foodSpan)) continue;
        const hit = lookupPlaceSync(locSpan, true);
        if (hit) {
          matchedTypes = [restType];
          locationPhrase = hit.canonicalName;
          preResolvedLocation = hit;
          qualifierTokens = foodSpan;
          changed = true;
          break;
        }
      }
    }
  }

  if (!changed) {
    return { intent, preResolvedLocation: null };
  }

  const qualifierPhrase = qualifierTokens.join(' ');
  const decadeCore =
    intent.yearRange && intent.yearRange.max - intent.yearRange.min === 9 ? `${intent.yearRange.min}s` : '';
  const coreSearchQuery =
    [qualifierPhrase, intent.similaritySeed ?? '', decadeCore, locationPhrase ?? '', intent.creatorPhrase ?? '']
      .filter(Boolean)
      .join(' ')
      .trim() || intent.rawQuery;

  return {
    intent: {
      ...intent,
      matchedTypes,
      locationPhrase,
      qualifierTokens,
      qualifierPhrase,
      wantsAuthoritySort:
        intent.wantsAuthoritySort || Boolean(matchedTypes.length > 0 && (locationPhrase || intent.creatorPhrase)),
      isNaturalLanguage: true,
      executionPlan: matchedTypes.length > 0 ? 'structured_graph' : intent.executionPlan,
      coreSearchQuery,
    },
    preResolvedLocation,
  };
}
