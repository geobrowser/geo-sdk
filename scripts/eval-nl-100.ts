/**
 * Permanent 100-query blind real-world Natural-Language Search Eval Suite
 * across 10 distinct query archetypes (10 queries each) against live Relay (`chi`).
 *
 * Usage:
 *   bun scripts/eval-nl-100.ts [--origin https://relay.geobrowser.io] [--category <name>]
 */
import { isSentenceLikeHeadline, smartSearch, warmLiveOntologyGraph } from '../src/search/index.js';
import type { SmartSearchHit } from '../src/search/orchestrator.js';

interface EvalCase {
  readonly id: string;
  readonly category: string;
  readonly query: string;
  readonly check: (hits: readonly SmartSearchHit[]) => { readonly pass: boolean; readonly reason: string };
}

function hitText(h: SmartSearchHit): string {
  return `${h.name} ${h.facets ?? ''} ${h.description ?? ''}`.toLowerCase();
}

function hitTypeNames(h: SmartSearchHit): string[] {
  return h.types.map(t => t.name.toLowerCase());
}

function countMatching(hits: readonly SmartSearchHit[], k: number, pred: (h: SmartSearchHit) => boolean): number {
  let n = 0;
  for (const h of hits.slice(0, k)) {
    if (pred(h)) n++;
  }
  return n;
}

function hasTypeRegex(h: SmartSearchHit, re: RegExp): boolean {
  return hitTypeNames(h).some(t => re.test(t));
}

function hasTextRegex(h: SmartSearchHit, re: RegExp): boolean {
  return re.test(hitText(h));
}

function checkTopK(
  hits: readonly SmartSearchHit[],
  opts: {
    readonly k?: number;
    readonly minMatch?: number;
    readonly typeRe?: RegExp;
    readonly textRe?: RegExp;
    readonly forbidRe?: RegExp;
    readonly forbidTop1Re?: RegExp;
    readonly top1NameRe?: RegExp;
    readonly topKNameRe?: RegExp;
    readonly noHeadlineTop3?: boolean;
    readonly minDistinctTypesTop5?: number;
    readonly pairNames?: readonly [RegExp, RegExp];
  },
): { readonly pass: boolean; readonly reason: string } {
  const k = opts.k ?? 5;
  const top = hits.slice(0, k);
  if (top.length === 0) return { pass: false, reason: '0 results' };

  if (opts.noHeadlineTop3) {
    const bad = top.slice(0, 3).find(h => isSentenceLikeHeadline(h.name, h.types));
    if (bad) return { pass: false, reason: `headline/claim in top-3: "${bad.name}"` };
  }
  if (opts.top1NameRe && !opts.top1NameRe.test(top[0]?.name ?? '')) {
    return { pass: false, reason: `top-1 "${top[0]?.name}" missed ${opts.top1NameRe}` };
  }
  if (opts.topKNameRe && !top.some(h => opts.topKNameRe?.test(h.name))) {
    return { pass: false, reason: `top-${k} missed name ${opts.topKNameRe}` };
  }
  if (opts.forbidTop1Re && opts.forbidTop1Re.test(hitText(top[0]!))) {
    return { pass: false, reason: `top-1 "${top[0]?.name}" violated ${opts.forbidTop1Re}` };
  }
  if (opts.forbidRe) {
    const bad = top.find(h => opts.forbidRe?.test(hitText(h)));
    if (bad) return { pass: false, reason: `forbidden match in top-${k}: "${bad.name}"` };
  }
  if (opts.pairNames) {
    const top2Names = top.slice(0, 2).map(h => h.name);
    const has0 = top2Names.some(n => opts.pairNames?.[0].test(n));
    const has1 = top2Names.some(n => opts.pairNames?.[1].test(n));
    if (!has0 || !has1) {
      return { pass: false, reason: `top-2 [${top2Names.join(', ')}] missing compare pair` };
    }
    return { pass: true, reason: `pair=[${top2Names.join(' vs ')}]` };
  }
  if (opts.minDistinctTypesTop5) {
    const types = new Set(top.map(h => h.types[0]?.name?.toLowerCase() || 'unknown'));
    if (types.size < opts.minDistinctTypesTop5) {
      return { pass: false, reason: `only ${types.size} distinct types (${[...types].join(', ')})` };
    }
  }
  if (opts.typeRe || opts.textRe) {
    const minMatch = opts.minMatch ?? 3;
    const matched = countMatching(top, k, h => {
      const okType = opts.typeRe ? hasTypeRegex(h, opts.typeRe) : true;
      const okText = opts.textRe ? hasTextRegex(h, opts.textRe) : true;
      return okType && okText;
    });
    if (matched < minMatch) {
      return {
        pass: false,
        reason: `only ${matched}/${k} matched (need >=${minMatch}): [${top.map(h => `${h.name}(${h.types[0]?.name ?? '?'})`).join('; ')}]`,
      };
    }
    return { pass: true, reason: `${matched}/${k} matched` };
  }
  return { pass: true, reason: `ok (${top[0]?.name})` };
}

const CASES: readonly EvalCase[] = [
  // 1. Exact & Ambiguous Lookups (10)
  {
    id: 'Q001',
    category: '1_exact_ambiguous',
    query: 'Tokyo',
    check: h =>
      checkTopK(h, {
        top1NameRe: /^tokyo$/i,
        typeRe: /city|place|metropolis/,
        minMatch: 1,
        k: 1,
        noHeadlineTop3: true,
      }),
  },
  {
    id: 'Q002',
    category: '1_exact_ambiguous',
    query: 'Apple',
    check: h => checkTopK(h, { top1NameRe: /^apple/i, minDistinctTypesTop5: 2, noHeadlineTop3: true }),
  },
  {
    id: 'Q003',
    category: '1_exact_ambiguous',
    query: 'Paris',
    check: h => checkTopK(h, { top1NameRe: /^paris$/i, typeRe: /city|place/, minMatch: 1, k: 1, noHeadlineTop3: true }),
  },
  {
    id: 'Q004',
    category: '1_exact_ambiguous',
    query: 'OpenAI',
    check: h => checkTopK(h, { top1NameRe: /^openai$/i, noHeadlineTop3: true }),
  },
  {
    id: 'Q005',
    category: '1_exact_ambiguous',
    query: 'Inception',
    check: h => checkTopK(h, { top1NameRe: /^inception$/i, typeRe: /film|movie/, minMatch: 1, k: 1 }),
  },
  {
    id: 'Q006',
    category: '1_exact_ambiguous',
    query: 'Mercury',
    check: h => checkTopK(h, { topKNameRe: /^mercury$/i, minDistinctTypesTop5: 2, noHeadlineTop3: true }),
  },
  {
    id: 'Q007',
    category: '1_exact_ambiguous',
    query: 'Chicago',
    check: h => checkTopK(h, { top1NameRe: /^chicago$/i, minDistinctTypesTop5: 2, noHeadlineTop3: true }),
  },
  {
    id: 'Q008',
    category: '1_exact_ambiguous',
    query: 'Python',
    check: h => checkTopK(h, { topKNameRe: /^python$/i, minDistinctTypesTop5: 2, noHeadlineTop3: true }),
  },
  {
    id: 'Q009',
    category: '1_exact_ambiguous',
    query: 'Jordan',
    check: h => checkTopK(h, { topKNameRe: /jordan/i, minDistinctTypesTop5: 2, noHeadlineTop3: true }),
  },
  {
    id: 'Q010',
    category: '1_exact_ambiguous',
    query: 'Saturn',
    check: h => checkTopK(h, { top1NameRe: /^saturn$/i, noHeadlineTop3: true }),
  },

  // 2. Abbreviations, Endonyms, Cross-Lingual & Typos (10)
  {
    id: 'Q011',
    category: '2_abbr_xlingual_typo',
    query: 'LA restaurants',
    check: h =>
      checkTopK(h, {
        typeRe: /restaurant|dining|bistro|bakery|cafe|bar/,
        textRe: /los angeles|california|hollywood|santa monica/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q012',
    category: '2_abbr_xlingual_typo',
    query: 'NYC sushi',
    check: h => checkTopK(h, { textRe: /new york|manhattan|brooklyn|nyc/, minMatch: 3 }),
  },
  {
    id: 'Q013',
    category: '2_abbr_xlingual_typo',
    query: 'SF coffee shops',
    check: h => checkTopK(h, { textRe: /san francisco|bay area|california/, minMatch: 3 }),
  },
  {
    id: 'Q014',
    category: '2_abbr_xlingual_typo',
    query: 'Vegas hotels',
    check: h => checkTopK(h, { typeRe: /hotel|resort|casino/, textRe: /las vegas|nevada/, minMatch: 3 }),
  },
  {
    id: 'Q015',
    category: '2_abbr_xlingual_typo',
    query: 'restaurants in München',
    check: h =>
      checkTopK(h, {
        typeRe: /restaurant|dining|cafe|bar|bakery/,
        textRe: /munich|münchen|munchen|bavaria|germany/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q016',
    category: '2_abbr_xlingual_typo',
    query: 'restaurantes en Madrid',
    check: h => checkTopK(h, { typeRe: /restaurant|dining|cafe|bar|bakery/, textRe: /madrid|spain/, minMatch: 3 }),
  },
  {
    id: 'Q017',
    category: '2_abbr_xlingual_typo',
    query: 'musées à Paris',
    check: h => checkTopK(h, { typeRe: /museum|gallery|landmark|palace/, textRe: /paris|france/, minMatch: 3 }),
  },
  {
    id: 'Q018',
    category: '2_abbr_xlingual_typo',
    query: '東京 ラーメン',
    check: h => checkTopK(h, { textRe: /tokyo|japan|ramen/, minMatch: 3 }),
  },
  {
    id: 'Q019',
    category: '2_abbr_xlingual_typo',
    query: 'restaurents in Chicago',
    check: h => checkTopK(h, { typeRe: /restaurant|dining|bakery|bar|cafe/, textRe: /chicago|illinois/, minMatch: 3 }),
  },
  {
    id: 'Q020',
    category: '2_abbr_xlingual_typo',
    query: 'Van Gough paintings',
    check: h => checkTopK(h, { typeRe: /artwork|painting/, textRe: /van gogh|vincent/, minMatch: 3 }),
  },

  // 3. 1-Hop & 2-Hop Geographic Containment (10)
  {
    id: 'Q021',
    category: '3_geo_containment',
    query: 'restaurants in Los Angeles',
    check: h =>
      checkTopK(h, {
        typeRe: /restaurant|dining|bakery|cafe|bar/,
        textRe: /los angeles|california|hollywood|santa monica/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q022',
    category: '3_geo_containment',
    query: 'boutique hotels in Paris',
    check: h => checkTopK(h, { typeRe: /hotel|resort|lodging/, textRe: /paris|france/, minMatch: 4 }),
  },
  {
    id: 'Q023',
    category: '3_geo_containment',
    query: 'museums in London',
    check: h =>
      checkTopK(h, { typeRe: /museum|gallery|landmark/, textRe: /london|england|united kingdom|uk/, minMatch: 4 }),
  },
  {
    id: 'Q024',
    category: '3_geo_containment',
    query: 'restaurants in Brooklyn',
    check: h =>
      checkTopK(h, {
        typeRe: /restaurant|dining|bakery|cafe|bar|pizzeria/,
        textRe: /brooklyn|williamsburg|new york/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q025',
    category: '3_geo_containment',
    query: 'bars in Shinjuku',
    check: h =>
      checkTopK(h, { typeRe: /bar|nightlife|restaurant|pub|club/, textRe: /shinjuku|tokyo|japan/, minMatch: 2 }),
  },
  {
    id: 'Q026',
    category: '3_geo_containment',
    query: 'temples in Kyoto',
    check: h => checkTopK(h, { textRe: /kyoto|japan/, minMatch: 3 }),
  },
  {
    id: 'Q027',
    category: '3_geo_containment',
    query: 'restaurants in Austin',
    check: h => checkTopK(h, { typeRe: /restaurant|dining|bakery|cafe|bar/, textRe: /austin|texas/, minMatch: 3 }),
  },
  {
    id: 'Q028',
    category: '3_geo_containment',
    query: 'universities in California',
    check: h =>
      checkTopK(h, {
        typeRe: /university|college|school|organization/,
        textRe: /california|stanford|berkeley|ucla|caltech|usc|san diego|davis|irvine/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q029',
    category: '3_geo_containment',
    query: 'national parks in Utah',
    check: h =>
      checkTopK(h, {
        typeRe: /park|landmark|place/,
        textRe: /utah|zion|bryce|arches|canyonlands|capitol reef/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q030',
    category: '3_geo_containment',
    query: 'cathedrals in Spain',
    check: h =>
      checkTopK(h, {
        textRe: /spain|spanish|barcelona|seville|toledo|burgos|santiago|madrid|granada|cordoba/,
        minMatch: 3,
      }),
  },

  // 4. Leading-Location & Origin-Demonym Shorthand (10)
  {
    id: 'Q031',
    category: '4_leading_loc_demonym',
    query: 'Tokyo ramen',
    check: h => checkTopK(h, { textRe: /tokyo|japan/, minMatch: 3 }),
  },
  {
    id: 'Q032',
    category: '4_leading_loc_demonym',
    query: 'Paris hotels',
    check: h => checkTopK(h, { typeRe: /hotel|resort|lodging/, textRe: /paris|france/, minMatch: 4 }),
  },
  {
    id: 'Q033',
    category: '4_leading_loc_demonym',
    query: 'London museums',
    check: h =>
      checkTopK(h, { typeRe: /museum|gallery|landmark/, textRe: /london|united kingdom|england/, minMatch: 4 }),
  },
  {
    id: 'Q034',
    category: '4_leading_loc_demonym',
    query: 'Austin tacos',
    check: h => checkTopK(h, { textRe: /austin|texas/, minMatch: 2 }),
  },
  {
    id: 'Q035',
    category: '4_leading_loc_demonym',
    query: 'Berlin museums',
    check: h => checkTopK(h, { typeRe: /museum|gallery|landmark/, textRe: /berlin|germany/, minMatch: 3 }),
  },
  {
    id: 'Q036',
    category: '4_leading_loc_demonym',
    query: 'Japanese horror films',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe: /japan|japanese|ring|ju-on|audition|kwaidan|onibaba|pulse|cure|dark water/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q037',
    category: '4_leading_loc_demonym',
    query: 'French new wave films',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /french|france|godard|truffaut|varda|rohmer|chabrol|rivette|new wave|nouvelle vague|breathless|400 blows|cléo/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q038',
    category: '4_leading_loc_demonym',
    query: 'European cities',
    check: h =>
      checkTopK(h, {
        typeRe: /city|place|metropolis/,
        textRe:
          /europe|france|germany|italy|spain|portugal|united kingdom|netherlands|austria|czech|poland|sweden|norway|denmark|greece|belgium|switzerland|hungary|ireland|croatia|finland|romania/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q039',
    category: '4_leading_loc_demonym',
    query: 'Italian restaurants in New York',
    check: h =>
      checkTopK(h, { typeRe: /restaurant|dining|pizzeria/, textRe: /new york|manhattan|brooklyn|nyc/, minMatch: 3 }),
  },
  {
    id: 'Q040',
    category: '4_leading_loc_demonym',
    query: 'Korean barbecue in Los Angeles',
    check: h => checkTopK(h, { typeRe: /restaurant|dining/, textRe: /los angeles|koreatown|california/, minMatch: 3 }),
  },

  // 5. Creator, Attribution & Organization Discovery (10)
  {
    id: 'Q041',
    category: '5_creator_attribution',
    query: 'films directed by Christopher Nolan',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe: /nolan|inception|interstellar|oppenheimer|dunkirk|tenet|memento|prestige|dark knight|batman/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q042',
    category: '5_creator_attribution',
    query: 'books written by Haruki Murakami',
    check: h =>
      checkTopK(h, {
        typeRe: /book|novel|work/,
        textRe:
          /murakami|norwegian wood|kafka|1q84|wind-up bird|sputnik|hard-boiled|after dark|colorless|wild sheep|dance dance/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q043',
    category: '5_creator_attribution',
    query: 'paintings by Vincent van Gogh',
    check: h =>
      checkTopK(h, {
        typeRe: /artwork|painting/,
        textRe: /van gogh|starry night|sunflowers|irises|potato eaters|bedroom|cafe terrace|wheatfield/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q044',
    category: '5_creator_attribution',
    query: 'films directed by Hayao Miyazaki',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /miyazaki|spirited away|totoro|mononoke|howl|kiki|nausicaa|nausicaä|ponyo|laputa|porco|wind rises|boy and the heron/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q045',
    category: '5_creator_attribution',
    query: 'novels by Jane Austen',
    check: h =>
      checkTopK(h, {
        typeRe: /book|novel/,
        textRe: /austen|pride and prejudice|sense and sensibility|emma|persuasion|mansfield park|northanger abbey/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q046',
    category: '5_creator_attribution',
    query: 'albums by Radiohead',
    check: h =>
      checkTopK(h, {
        typeRe: /album|record/,
        textRe:
          /radiohead|ok computer|kid a|in rainbows|the bends|amnesiac|hail to the thief|pablo honey|moon shaped pool|king of limbs/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q047',
    category: '5_creator_attribution',
    query: 'films directed by Quentin Tarantino',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /tarantino|pulp fiction|reservoir dogs|kill bill|inglourious|django|jackie brown|hateful eight|once upon a time|death proof/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q048',
    category: '5_creator_attribution',
    query: 'buildings designed by Frank Lloyd Wright',
    check: h =>
      checkTopK(h, {
        typeRe: /building|landmark|architecture|museum|house/,
        textRe: /frank lloyd wright|fallingwater|guggenheim|taliesin|robie|johnson wax|unity temple|ennis|hollyhock/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q049',
    category: '5_creator_attribution',
    query: 'books by Gabriel Garcia Marquez',
    check: h =>
      checkTopK(h, {
        typeRe: /book|novel/,
        textRe: /marquez|márquez|solitude|cholera|chronicle of a death|autumn of the patriarch|no one writes/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q050',
    category: '5_creator_attribution',
    query: 'films directed by Akira Kurosawa',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /kurosawa|seven samurai|rashomon|ikiru|ran|yojimbo|kagemusha|throne of blood|hidden fortress|high and low|sanjuro|dersu/,
        minMatch: 4,
      }),
  },

  // 6. Temporal, Decade & Year-Range Queries (10)
  {
    id: 'Q051',
    category: '6_temporal_year',
    query: '90s RPG games',
    check: h => checkTopK(h, { typeRe: /game|videogame/, minMatch: 3 }),
  },
  {
    id: 'Q052',
    category: '6_temporal_year',
    query: 'films from 1994',
    check: h => checkTopK(h, { typeRe: /film|movie/, textRe: /\b1994\b/, minMatch: 3 }),
  },
  {
    id: 'Q053',
    category: '6_temporal_year',
    query: 'sci-fi movies after 2015',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /\b201[6-9]\b|\b202\d\b|dune|arrival|blade runner 2049|ex machina|everything everywhere|annihilation|tenet/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q054',
    category: '6_temporal_year',
    query: 'classic books before 1900',
    check: h => checkTopK(h, { typeRe: /book|novel/, minMatch: 3 }),
  },
  {
    id: 'Q055',
    category: '6_temporal_year',
    query: '80s rock albums',
    check: h => checkTopK(h, { typeRe: /album|record/, minMatch: 3 }),
  },
  {
    id: 'Q056',
    category: '6_temporal_year',
    query: 'films between 2000 and 2010',
    check: h => checkTopK(h, { typeRe: /film|movie/, textRe: /\b200\d\b|\b2010\b/, minMatch: 3 }),
  },
  {
    id: 'Q057',
    category: '6_temporal_year',
    query: '1999 sci-fi films',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe: /\b1999\b|matrix|galaxy quest|existenz|iron giant|thirteenth floor|phantom menace/,
        minMatch: 2,
      }),
  },
  {
    id: 'Q058',
    category: '6_temporal_year',
    query: '2023 films',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        textRe:
          /\b2023\b|oppenheimer|barbie|poor things|killers of the flower moon|past lives|anatomy of a fall|holdovers|zone of interest/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q059',
    category: '6_temporal_year',
    query: 'video games from the 2000s',
    check: h => checkTopK(h, { typeRe: /game|videogame/, minMatch: 3 }),
  },
  {
    id: 'Q060',
    category: '6_temporal_year',
    query: 'architecture built before 1800',
    check: h =>
      checkTopK(h, { typeRe: /building|landmark|cathedral|palace|castle|temple|monument|architecture/, minMatch: 3 }),
  },

  // 7. Negation & Exclusion Queries (10)
  {
    id: 'Q061',
    category: '7_negation_exclusion',
    query: 'action movies without superheroes',
    check: h =>
      checkTopK(h, {
        typeRe: /film|movie/,
        forbidRe: /\b(?:superhero|marvel|avengers|batman|superman|spider-?man|x-men|iron man|justice league)\b/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q062',
    category: '7_negation_exclusion',
    query: 'European cities not in France',
    check: h =>
      checkTopK(h, {
        typeRe: /city|place/,
        forbidRe: /\b(?:france|french|paris|lyon|marseille|bordeaux|nice)\b/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q063',
    category: '7_negation_exclusion',
    query: 'sci-fi books without aliens',
    check: h =>
      checkTopK(h, {
        typeRe: /book|novel/,
        forbidRe: /\b(?:alien|aliens|extraterrestrial|martian|ufo)\b/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q064',
    category: '7_negation_exclusion',
    query: 'Italian pasta dishes without meat',
    check: h =>
      checkTopK(h, {
        typeRe: /recipe|dish|food/,
        forbidRe:
          /\b(?:beef|pork|chicken|lamb|bacon|pancetta|guanciale|prosciutto|sausage|bolognese|ragu|carbonara|amatriciana|meatball)\b/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q065',
    category: '7_negation_exclusion',
    query: 'films directed by Christopher Nolan except Inception',
    check: h => checkTopK(h, { typeRe: /film|movie/, forbidRe: /\binception\b/, minMatch: 3 }),
  },
  {
    id: 'Q066',
    category: '7_negation_exclusion',
    query: 'quiet beach towns not touristy',
    check: h =>
      checkTopK(h, {
        forbidRe: /\btourist trap|mass tourism|overcrowded\b/,
        minMatch: 3,
        textRe: /beach|coast|island|town|village|sea|bay|ocean|resort|destination/,
      }),
  },
  {
    id: 'Q067',
    category: '7_negation_exclusion',
    query: 'board games without dice',
    check: h => checkTopK(h, { typeRe: /game|board/, forbidRe: /\bdice\b/, minMatch: 3 }),
  },
  {
    id: 'Q068',
    category: '7_negation_exclusion',
    query: 'Asian cities not in Japan',
    check: h =>
      checkTopK(h, {
        typeRe: /city|place/,
        forbidRe: /\b(?:japan|japanese|tokyo|kyoto|osaka|yokohama|nagoya|sapporo)\b/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q069',
    category: '7_negation_exclusion',
    query: 'fantasy novels without dragons',
    check: h => checkTopK(h, { typeRe: /book|novel/, forbidRe: /\bdragons?\b/, minMatch: 3 }),
  },
  {
    id: 'Q070',
    category: '7_negation_exclusion',
    query: 'desserts without dairy',
    check: h =>
      checkTopK(h, {
        forbidRe: /\b(?:milk|cheese|butter|cream|yogurt|mascarpone|ricotta|dairy)\b/,
        textRe: /dessert|cake|sorbet|pie|tart|sweet|pastry|cookie|pudding|fruit|chocolate|recipe|dish/,
        minMatch: 2,
      }),
  },

  // 8. Subjective, Mood, Audience & Open Semantic Discovery (10)
  {
    id: 'Q071',
    category: '8_subjective_semantic',
    query: 'peaceful island vacation destinations',
    check: h =>
      checkTopK(h, {
        forbidTop1Re: /^singapore\b|^hong kong\b/,
        textRe:
          /island|beach|coast|sea|ocean|bay|tropical|resort|archipelago|lagoon|peaceful|tranquil|quiet|vacation|atoll/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q072',
    category: '8_subjective_semantic',
    query: 'best board games for families',
    check: h => checkTopK(h, { typeRe: /game|board/, forbidTop1Re: /^chess\b|^go\b/, minMatch: 4 }),
  },
  {
    id: 'Q073',
    category: '8_subjective_semantic',
    query: 'cozy rainy day sci-fi books',
    check: h => checkTopK(h, { typeRe: /book|novel/, minMatch: 3 }),
  },
  {
    id: 'Q074',
    category: '8_subjective_semantic',
    query: 'romantic restaurants in Paris',
    check: h => checkTopK(h, { typeRe: /restaurant|dining|bistro|cafe/, textRe: /paris|france/, minMatch: 3 }),
  },
  {
    id: 'Q075',
    category: '8_subjective_semantic',
    query: 'mind bending psychological thriller films',
    check: h => checkTopK(h, { typeRe: /film|movie/, minMatch: 4 }),
  },
  {
    id: 'Q076',
    category: '8_subjective_semantic',
    query: 'underrated hidden gem travel destinations in Europe',
    check: h => checkTopK(h, { typeRe: /city|place|destination|town|region|island|village/, minMatch: 3 }),
  },
  {
    id: 'Q077',
    category: '8_subjective_semantic',
    query: 'open source large language models',
    check: h =>
      checkTopK(h, {
        typeRe: /ai model|language model|model|software/,
        textRe:
          /llama|mistral|qwen|deepseek|gemma|falcon|phi|olmo|hunyuan|roberta|mt5|cpm|open[- ]?source|open[- ]?weight|language model|llm|transformer/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q078',
    category: '8_subjective_semantic',
    query: 'historic gothic cathedrals in Europe',
    check: h =>
      checkTopK(h, {
        textRe:
          /cathedral|gothic|notre-dame|chartres|cologne|milan|reims|amiens|canterbury|york|westminster|sagrada|burgos|seville|stephen|st\.? vitus|duomo|abbey/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q079',
    category: '8_subjective_semantic',
    query: 'relaxing ambient music albums',
    check: h => checkTopK(h, { typeRe: /album|record/, minMatch: 3 }),
  },
  {
    id: 'Q080',
    category: '8_subjective_semantic',
    query: 'family friendly national parks in the United States',
    check: h =>
      checkTopK(h, {
        typeRe: /park|landmark|place/,
        textRe:
          /national park|united states|yellowstone|yosemite|grand canyon|zion|acadia|glacier|smoky|rocky mountain|arches|olympic|joshua tree|shenandoah|sequoia/,
        minMatch: 3,
      }),
  },

  // 9. Entity + Location, Entity + Qualifier & Proper-Noun Guards (10)
  {
    id: 'Q081',
    category: '9_entity_loc_guards',
    query: 'Casa Vega Los Angeles',
    check: h =>
      checkTopK(h, {
        top1NameRe: /^casa vega\b/i,
        typeRe: /restaurant|dining/,
        textRe: /los angeles|california|mexican/,
        minMatch: 1,
        k: 1,
      }),
  },
  {
    id: 'Q082',
    category: '9_entity_loc_guards',
    query: 'Tartine San Francisco',
    check: h => checkTopK(h, { topKNameRe: /tartine/i, k: 3 }),
  },
  {
    id: 'Q083',
    category: '9_entity_loc_guards',
    query: 'Noma Copenhagen',
    check: h =>
      checkTopK(h, { top1NameRe: /^noma\b/i, textRe: /copenhagen|denmark|restaurant|nordic/, minMatch: 1, k: 1 }),
  },
  {
    id: 'Q084',
    category: '9_entity_loc_guards',
    query: 'Louvre Paris',
    check: h => checkTopK(h, { top1NameRe: /louvre/i, k: 1 }),
  },
  {
    id: 'Q085',
    category: '9_entity_loc_guards',
    query: 'OpenAI GPT',
    check: h => checkTopK(h, { topKNameRe: /gpt|openai/i, k: 3, noHeadlineTop3: true }),
  },
  {
    id: 'Q086',
    category: '9_entity_loc_guards',
    query: 'New York Times',
    check: h => checkTopK(h, { top1NameRe: /new york times/i, k: 1 }),
  },
  {
    id: 'Q087',
    category: '9_entity_loc_guards',
    query: 'La La Land',
    check: h => checkTopK(h, { top1NameRe: /^la la land$/i, k: 1 }),
  },
  {
    id: 'Q088',
    category: '9_entity_loc_guards',
    query: 'Paris, Texas',
    check: h => checkTopK(h, { top1NameRe: /^paris,?\s*texas$/i, k: 1 }),
  },
  {
    id: 'Q089',
    category: '9_entity_loc_guards',
    query: 'AC Milan',
    check: h => checkTopK(h, { top1NameRe: /^a\.?c\.?\s*milan$/i, k: 1 }),
  },
  {
    id: 'Q090',
    category: '9_entity_loc_guards',
    query: 'Chicago Bulls',
    check: h => checkTopK(h, { top1NameRe: /^chicago bulls$/i, k: 1 }),
  },

  // 10. Compositional, Compare, Colloquial, Multi-Location & Sports Constraints (10)
  {
    id: 'Q091',
    category: '10_compositional_misc',
    query: 'Inception vs Interstellar',
    check: h => checkTopK(h, { pairNames: [/^inception$/i, /^interstellar$/i] }),
  },
  {
    id: 'Q092',
    category: '10_compositional_misc',
    query: 'Tokyo vs Kyoto',
    check: h => checkTopK(h, { pairNames: [/^tokyo$/i, /^kyoto$/i] }),
  },
  {
    id: 'Q093',
    category: '10_compositional_misc',
    query: 'museums in London or Paris',
    check: h =>
      checkTopK(h, {
        typeRe: /museum|gallery|landmark/,
        textRe: /london|paris|united kingdom|england|france/,
        minMatch: 4,
      }),
  },
  {
    id: 'Q094',
    category: '10_compositional_misc',
    query: 'NBA teams in Texas',
    check: h =>
      checkTopK(h, {
        textRe: /spurs|mavericks|rockets|basketball|nba/,
        forbidRe: /\b(?:baseball|mlb|nfl|american football|cowboys|texans|rangers|astros)\b/,
        k: 3,
        minMatch: 2,
      }),
  },
  {
    id: 'Q095',
    category: '10_compositional_misc',
    query: '3 Michelin star restaurants in Tokyo',
    check: h => checkTopK(h, { typeRe: /restaurant|dining/, textRe: /tokyo|japan/, minMatch: 3 }),
  },
  {
    id: 'Q096',
    category: '10_compositional_misc',
    query: 'where to eat in Tokyo',
    check: h => checkTopK(h, { typeRe: /restaurant|dining|cafe|bar|bakery/, textRe: /tokyo|japan/, minMatch: 3 }),
  },
  {
    id: 'Q097',
    category: '10_compositional_misc',
    query: 'places to stay in Kyoto',
    check: h => checkTopK(h, { typeRe: /hotel|resort|ryokan|lodging/, textRe: /kyoto|japan/, minMatch: 3 }),
  },
  {
    id: 'Q098',
    category: '10_compositional_misc',
    query: 'things to do in Rome',
    check: h =>
      checkTopK(h, { textRe: /rome|italy|colosseum|vatican|pantheon|trevi|forum|borghese|sistine/, minMatch: 3 }),
  },
  {
    id: 'Q099',
    category: '10_compositional_misc',
    query: 'female science fiction authors',
    check: h =>
      checkTopK(h, {
        typeRe: /person|writer|author/,
        textRe:
          /science fiction|sci-fi|le guin|butler|shelley|atwood|jemisin|bujold|leckie|wells|becky chambers|connie willis|nora|octavia|ursula|mary shelley/,
        minMatch: 3,
      }),
  },
  {
    id: 'Q100',
    category: '10_compositional_misc',
    query: 'jazz clubs in New Orleans',
    check: h =>
      checkTopK(h, {
        textRe: /new orleans|louisiana|preservation hall|tipitina|snug harbor|frenchmen|spotted cat|jazz/,
        minMatch: 2,
      }),
  },
];

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

async function main() {
  const args = process.argv.slice(2);
  const originIdx = args.indexOf('--origin');
  const relayOrigin = originIdx >= 0 ? args[originIdx + 1] : 'https://relay.geobrowser.io';
  const catIdx = args.indexOf('--category');
  const catFilter = catIdx >= 0 ? args[catIdx + 1] : undefined;

  const relayToken = process.env.GEO_RELAY_TOKEN || undefined;

  const selected = catFilter ? CASES.filter(c => c.category.includes(catFilter)) : CASES;
  console.log(`Warming ontology from ${relayOrigin} ...`);
  const liveGraph = await warmLiveOntologyGraph({ relayOrigin, relayToken, timeoutMs: 5_000 });
  console.log(
    `Ontology ready (${liveGraph?.typeNameById.size ?? 0} types). Running ${selected.length} blind NL queries...\n`,
  );

  const byCat = new Map<string, { pass: number; total: number }>();
  const timings: number[] = [];
  const failures: Array<{ c: EvalCase; reason: string; ms: number; top: string }> = [];
  let totalPass = 0;

  // Run with bounded concurrency (2) + light pacing so 100 multi-wave queries never trigger
  // Relay's per-IP burst rate limit (429).
  const concurrency = 2;
  let cursor = 0;
  const results = new Array<{ c: EvalCase; pass: boolean; reason: string; ms: number; top: string }>(selected.length);

  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= selected.length) return;
      const c = selected[i]!;
      try {
        const res = await smartSearch({
          query: c.query,
          limit: 8,
          relayOrigin,
          relayToken,
          liveGraph,
          timeoutMs: 3_500,
        });
        const evalRes = c.check(res.results);
        const top = res.results
          .slice(0, 5)
          .map(h => `${h.name}[${h.types[0]?.name ?? '?'}]`)
          .join(' | ');
        results[i] = { c, pass: evalRes.pass, reason: evalRes.reason, ms: res.timingMs, top };
      } catch (err) {
        results[i] = { c, pass: false, reason: `error: ${String(err)}`, ms: 0, top: '' };
      }
      await new Promise<void>(r => setTimeout(r, 120));
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  for (const r of results) {
    if (!r) continue;
    timings.push(r.ms);
    const stat = byCat.get(r.c.category) ?? { pass: 0, total: 0 };
    stat.total++;
    if (r.pass) {
      stat.pass++;
      totalPass++;
    } else {
      failures.push({ c: r.c, reason: r.reason, ms: r.ms, top: r.top });
    }
    byCat.set(r.c.category, stat);
  }

  timings.sort((a, b) => a - b);
  console.log('=== 100-QUERY REAL-WORLD NL EVAL SCORECARD ===');
  for (const [cat, st] of [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const pct = ((st.pass / st.total) * 100).toFixed(0).padStart(3);
    console.log(`  ${cat.padEnd(24)} ${st.pass}/${st.total} (${pct}%)`);
  }
  const overallPct = ((totalPass / selected.length) * 100).toFixed(1);
  console.log(`\nOVERALL: ${totalPass}/${selected.length} (${overallPct}%)`);
  console.log(
    `LATENCY (remote): p50=${percentile(timings, 50)}ms  p90=${percentile(timings, 90)}ms  p99=${percentile(timings, 99)}ms`,
  );

  if (failures.length > 0) {
    console.log(`\n=== FAILURES (${failures.length}) ===`);
    for (const f of failures) {
      console.log(`  [FAIL] ${f.c.id} (${f.c.category}) "${f.c.query}" (${f.ms}ms)`);
      console.log(`         reason: ${f.reason}`);
      console.log(`         top-5:  ${f.top}`);
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
