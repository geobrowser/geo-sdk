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
export function foldDiacritics(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/ß/g, 'ss')
    .replace(/[øØ]/g, ch => (ch === 'Ø' ? 'O' : 'o'))
    .replace(/[łŁ]/g, ch => (ch === 'Ł' ? 'L' : 'l'))
    .replace(/[đĐ]/g, ch => (ch === 'Đ' ? 'D' : 'd'))
    .replace(/[æÆ]/g, ch => (ch === 'Æ' ? 'Ae' : 'ae'))
    .replace(/[œŒ]/g, ch => (ch === 'Œ' ? 'Oe' : 'oe'));
}

/**
 * Strips spaces, Unicode dashes, and punctuation so joined/compound forms match
 * canonical hyphenated or spaced names (`"wutang"` <-> `"Wu\u2010Tang Clan"`, `"starwars"` <-> `"Star Wars"`).
 */
export function compactAlphaNumKey(raw: string): string {
  return foldDiacritics(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function splitCamelCase(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
}

export function stemEnglishWord(raw: string): string {
  const w = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes'))) {
    return w.slice(0, -2);
  }
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1);
  }
  return w;
}

export function normalizePhrase(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(
      /\b([a-z])(\+\+|#)(?=\s|$|[^a-z0-9+#])/g,
      (_, ch: string, sym: string) => `${ch}${sym === '++' ? 'plusplus' : 'sharp'}`,
    )
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w.replace(/^(c|g)plusplus$/, '$1++').replace(/^(c|f)sharp$/, '$1#'))
    .map(w => (/[+#]$/.test(w) ? w : stemEnglishWord(w)))
    .join(' ');
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(
      /\b([a-z])(\+\+|#)(?=\s|$|[^a-z0-9+#])/g,
      (_, ch: string, sym: string) => `${ch}${sym === '++' ? 'plusplus' : 'sharp'}`,
    )
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^(c|g)plusplus$/, '$1++').replace(/^(c|f)sharp$/, '$1#'))
    .filter(t => t.length >= 2);
}

/**
 * Bounded Levenshtein distance <= 1 check on tokens >= 5 chars sharing the same leading character
 * (so `"restaurents" -> "restaurant"` while `"rappers"` never collides with `"wrappers"`).
 */
export function isEditDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b || a[0] !== b[0]) return false;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

export const TITLE_LOWER_CONNECTORS: ReadonlySet<string> = new Set([
  'of',
  'the',
  'and',
  'de',
  'da',
  'di',
  'du',
  'le',
  'la',
  'les',
  'el',
  'al',
]);

export function titleCaseName(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx > 0 && TITLE_LOWER_CONNECTORS.has(lower)) return lower;
      if (/[a-z]/.test(word) && /[A-Z]/.test(word.slice(1))) {
        return word[0]!.toUpperCase() + word.slice(1);
      }
      if (word.includes('-')) {
        return word
          .split('-')
          .map((part, pIdx) => {
            const pLow = part.toLowerCase();
            if (pIdx > 0 && TITLE_LOWER_CONNECTORS.has(pLow)) return pLow;
            return pLow ? pLow[0]!.toUpperCase() + pLow.slice(1) : '';
          })
          .join('-');
      }
      return lower[0]!.toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/** Standard geographic endonym -> English exonym normalization table. */
export const GEO_ENDONYM_TO_EXONYM: Readonly<Record<string, string>> = {
  munchen: 'Munich',
  muenchen: 'Munich',
  koln: 'Cologne',
  koeln: 'Cologne',
  nurnberg: 'Nuremberg',
  nuernberg: 'Nuremberg',
  wien: 'Vienna',
  zurich: 'Zurich',
  geneve: 'Geneva',
  basel: 'Basel',
  roma: 'Rome',
  firenze: 'Florence',
  venezia: 'Venice',
  milano: 'Milan',
  napoli: 'Naples',
  torino: 'Turin',
  genova: 'Genoa',
  praha: 'Prague',
  warszawa: 'Warsaw',
  krakow: 'Krakow',
  moskva: 'Moscow',
  lisboa: 'Lisbon',
  sevilla: 'Seville',
  athina: 'Athens',
  bruxelles: 'Brussels',
  antwerpen: 'Antwerp',
  kobenhavn: 'Copenhagen',
  goteborg: 'Gothenburg',
  beograd: 'Belgrade',
  bucuresti: 'Bucharest',
  kyiv: 'Kyiv',
  kiev: 'Kyiv',
  'sao paulo': 'Sao Paulo',
  'mexico df': 'Mexico City',
};

/** Unambiguous standard geographic abbreviations & nicknames. */
export const UNAMBIGUOUS_GEO_ABBR: Readonly<Record<string, string>> = {
  la: 'Los Angeles',
  sf: 'San Francisco',
  nyc: 'New York City',
  dc: 'Washington, D.C.',
  uk: 'United Kingdom',
  usa: 'United States',
  us: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  'u.k.': 'United Kingdom',
  vegas: 'Las Vegas',
  philly: 'Philadelphia',
  nola: 'New Orleans',
  hk: 'Hong Kong',
  cdmx: 'Mexico City',
  rio: 'Rio de Janeiro',
  uae: 'United Arab Emirates',
};

/** General English demonym -> country equivalence map. */
export const DEMONYM_TO_COUNTRY: Readonly<Record<string, string>> = {
  american: 'united states',
  argentinian: 'argentina',
  australian: 'australia',
  austrian: 'austria',
  belgian: 'belgium',
  brazilian: 'brazil',
  british: 'united kingdom',
  canadian: 'canada',
  chinese: 'china',
  danish: 'denmark',
  dutch: 'netherlands',
  egyptian: 'egypt',
  english: 'england',
  finnish: 'finland',
  french: 'france',
  german: 'germany',
  greek: 'greece',
  indian: 'india',
  irish: 'ireland',
  italian: 'italy',
  japanese: 'japan',
  korean: 'south korea',
  mexican: 'mexico',
  moroccan: 'morocco',
  norwegian: 'norway',
  polish: 'poland',
  portuguese: 'portugal',
  russian: 'russia',
  scottish: 'scotland',
  spanish: 'spain',
  swedish: 'sweden',
  swiss: 'switzerland',
  thai: 'thailand',
  turkish: 'turkey',
  vietnamese: 'vietnam',
};

export const COUNTRY_TO_DEMONYM: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(DEMONYM_TO_COUNTRY).map(([d, c]) => [c === 'south korea' ? 'korea' : c, d]),
);

const GEO_DEMONYM_TITLE_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(DEMONYM_TO_COUNTRY).map(([d, c]) => [d, titleCaseName(c)]),
);

export const KNOWN_COUNTRIES: ReadonlySet<string> = new Set([
  'afghanistan',
  'albania',
  'algeria',
  'andorra',
  'angola',
  'antigua and barbuda',
  'argentina',
  'armenia',
  'australia',
  'austria',
  'azerbaijan',
  'bahamas',
  'bahrain',
  'bangladesh',
  'barbados',
  'belarus',
  'belgium',
  'belize',
  'benin',
  'bhutan',
  'bolivia',
  'bosnia and herzegovina',
  'botswana',
  'brazil',
  'brunei',
  'bulgaria',
  'burkina faso',
  'burundi',
  'cambodia',
  'cameroon',
  'canada',
  'cape verde',
  'central african republic',
  'chad',
  'chile',
  'china',
  'colombia',
  'comoros',
  'congo',
  'costa rica',
  'croatia',
  'cuba',
  'cyprus',
  'czech republic',
  'czechia',
  'denmark',
  'djibouti',
  'dominica',
  'dominican republic',
  'ecuador',
  'egypt',
  'el salvador',
  'england',
  'equatorial guinea',
  'eritrea',
  'estonia',
  'eswatini',
  'ethiopia',
  'fiji',
  'finland',
  'france',
  'gabon',
  'gambia',
  'georgia',
  'germany',
  'ghana',
  'greece',
  'grenada',
  'guatemala',
  'guinea',
  'guinea-bissau',
  'guyana',
  'haiti',
  'honduras',
  'hungary',
  'iceland',
  'india',
  'indonesia',
  'iran',
  'iraq',
  'ireland',
  'israel',
  'italy',
  'ivory coast',
  'jamaica',
  'japan',
  'jordan',
  'kazakhstan',
  'kenya',
  'kiribati',
  'korea',
  'kosovo',
  'kuwait',
  'kyrgyzstan',
  'laos',
  'latvia',
  'lebanon',
  'lesotho',
  'liberia',
  'libya',
  'liechtenstein',
  'lithuania',
  'luxembourg',
  'madagascar',
  'malawi',
  'malaysia',
  'maldives',
  'mali',
  'malta',
  'marshall islands',
  'mauritania',
  'mauritius',
  'mexico',
  'micronesia',
  'moldova',
  'monaco',
  'mongolia',
  'montenegro',
  'morocco',
  'mozambique',
  'myanmar',
  'namibia',
  'nauru',
  'nepal',
  'netherlands',
  'new zealand',
  'nicaragua',
  'niger',
  'nigeria',
  'north korea',
  'north macedonia',
  'northern ireland',
  'norway',
  'oman',
  'pakistan',
  'palau',
  'palestine',
  'panama',
  'papua new guinea',
  'paraguay',
  'peru',
  'philippines',
  'poland',
  'portugal',
  'qatar',
  'romania',
  'russia',
  'rwanda',
  'saint kitts and nevis',
  'saint lucia',
  'saint vincent and the grenadines',
  'samoa',
  'san marino',
  'sao tome and principe',
  'saudi arabia',
  'scotland',
  'senegal',
  'serbia',
  'seychelles',
  'sierra leone',
  'singapore',
  'slovakia',
  'slovenia',
  'solomon islands',
  'somalia',
  'south africa',
  'south korea',
  'south sudan',
  'spain',
  'sri lanka',
  'sudan',
  'suriname',
  'sweden',
  'switzerland',
  'syria',
  'taiwan',
  'tajikistan',
  'tanzania',
  'thailand',
  'timor-leste',
  'togo',
  'tonga',
  'trinidad and tobago',
  'tunisia',
  'turkey',
  'turkmenistan',
  'tuvalu',
  'uganda',
  'ukraine',
  'united arab emirates',
  'united kingdom',
  'united states',
  'united states of america',
  'uruguay',
  'uzbekistan',
  'vanuatu',
  'vatican city',
  'venezuela',
  'vietnam',
  'wales',
  'yemen',
  'zambia',
  'zimbabwe',
]);

export const KNOWN_MAJOR_CITIES: ReadonlySet<string> = new Set([
  'tokyo',
  'kyoto',
  'osaka',
  'sapporo',
  'fukuoka',
  'hiroshima',
  'nara',
  'yokohama',
  'nagoya',
  'kobe',
  'shinjuku',
  'shibuya',
  'ginza',
  'seoul',
  'busan',
  'jeju',
  'paris',
  'lyon',
  'marseille',
  'nice',
  'bordeaux',
  'strasbourg',
  'toulouse',
  'london',
  'edinburgh',
  'manchester',
  'liverpool',
  'oxford',
  'cambridge',
  'glasgow',
  'bristol',
  'belfast',
  'dublin',
  'berlin',
  'munich',
  'hamburg',
  'frankfurt',
  'cologne',
  'stuttgart',
  'dresden',
  'heidelberg',
  'rome',
  'milan',
  'florence',
  'venice',
  'naples',
  'bologna',
  'turin',
  'palermo',
  'verona',
  'madrid',
  'barcelona',
  'seville',
  'valencia',
  'granada',
  'bilbao',
  'malaga',
  'lisbon',
  'porto',
  'amsterdam',
  'rotterdam',
  'utrecht',
  'brussels',
  'antwerp',
  'bruges',
  'ghent',
  'vienna',
  'salzburg',
  'prague',
  'budapest',
  'warsaw',
  'krakow',
  'zurich',
  'geneva',
  'basel',
  'bern',
  'copenhagen',
  'stockholm',
  'oslo',
  'helsinki',
  'reykjavik',
  'athens',
  'santorini',
  'mykonos',
  'istanbul',
  'dubrovnik',
  'split',
  'zagreb',
  'belgrade',
  'bucharest',
  'sofia',
  'kyiv',
  'moscow',
  'dubai',
  'abu dhabi',
  'doha',
  'tel aviv',
  'jerusalem',
  'cairo',
  'marrakech',
  'casablanca',
  'cape town',
  'johannesburg',
  'nairobi',
  'lagos',
  'mumbai',
  'delhi',
  'new delhi',
  'bangalore',
  'bengaluru',
  'kolkata',
  'chennai',
  'hyderabad',
  'jaipur',
  'singapore',
  'bangkok',
  'chiang mai',
  'phuket',
  'bali',
  'jakarta',
  'kuala lumpur',
  'hanoi',
  'ho chi minh city',
  'saigon',
  'manila',
  'taipei',
  'hong kong',
  'macau',
  'shanghai',
  'beijing',
  'shenzhen',
  'guangzhou',
  'chengdu',
  'sydney',
  'melbourne',
  'brisbane',
  'perth',
  'auckland',
  'wellington',
  'queenstown',
  'toronto',
  'vancouver',
  'montreal',
  'quebec city',
  'ottawa',
  'calgary',
  'new york',
  'new york city',
  'manhattan',
  'brooklyn',
  'queens',
  'los angeles',
  'san francisco',
  'chicago',
  'austin',
  'seattle',
  'boston',
  'miami',
  'denver',
  'portland',
  'atlanta',
  'nashville',
  'new orleans',
  'las vegas',
  'philadelphia',
  'washington',
  'san diego',
  'houston',
  'dallas',
  'phoenix',
  'minneapolis',
  'detroit',
  'honolulu',
  'savannah',
  'charleston',
  'santa fe',
  'santa monica',
  'beverly hills',
  'mexico city',
  'oaxaca',
  'guadalajara',
  'cancun',
  'tulum',
  'buenos aires',
  'sao paulo',
  'rio de janeiro',
  'lima',
  'bogota',
  'medellin',
  'santiago',
  'montevideo',
  'havana',
  'california',
  'texas',
  'florida',
  'hawaii',
  'alaska',
  'colorado',
  'oregon',
  'tuscany',
  'provence',
  'bavaria',
  'catalonia',
  'andalusia',
  'sicily',
  'sardinia',
  'okinawa',
  'hokkaido',
  'patagonia',
]);

/**
 * 0ms lookup for a known major city, region, country, or geographic endonym/abbreviation.
 * Returns the canonical English place name or `null` if not a known geographic entity.
 */
export function lookupKnownPlacePhrase(raw: string): string | null {
  const clean = foldDiacritics(raw).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (GEO_ENDONYM_TO_EXONYM[clean]) return GEO_ENDONYM_TO_EXONYM[clean]!;
  if (KNOWN_COUNTRIES.has(clean) || KNOWN_MAJOR_CITIES.has(clean)) {
    return titleCaseName(clean);
  }
  return null;
}

export const ACRONYM_EXPANSIONS: Readonly<Record<string, readonly string[]>> = {
  rpg: ['role-playing', 'role playing'],
  scifi: ['science fiction'],
  fps: ['first-person shooter', 'first person shooter'],
  mmo: ['massively multiplayer'],
  rts: ['real-time strategy'],
  ai: ['artificial intelligence'],
  ml: ['machine learning'],
  llm: ['language model', 'text-generation'],
  vr: ['virtual reality'],
  ev: ['electric vehicle', 'automotive'],
  car: ['vehicle', 'automotive', 'automaker'],
  cars: ['vehicles', 'automotive', 'automaker'],
  uk: ['united kingdom', 'british'],
  usa: ['united states', 'american'],
  nyc: ['new york'],
  bbq: ['barbecue', 'barbeque', 'smokehouse'],
  pizzeria: ['pizza'],
  pizzerias: ['pizza'],
  cathedral: ['cathedral', 'church', 'basilica'],
  temple: ['temple', 'shrine', 'pagoda'],
  shrine: ['shrine', 'temple'],
  language: ['text-generation', 'llm', 'language model', 'instruct', 'chat'],
  female: ['woman', 'women', 'first woman', 'née'],
  animated: ['animation', 'anime'],
  anime: ['animated', 'animation', 'japanese'],
  taco: ['tacos', 'taqueria', 'mexican'],
  tacos: ['taco', 'taqueria', 'mexican'],
  sushi: ['omakase', 'nigiri', 'sashimi', 'japanese'],
  ramen: ['noodle', 'noodles', 'izakaya'],
  families: ['family-friendly', 'family game', 'all ages', 'kids', 'children'],
  family: ['family-friendly', 'family game', 'all ages', 'kids', 'children'],
  nba: ['basketball', 'national basketball association'],
  wnba: ['basketball', 'women basketball'],
  nfl: ['football', 'american football', 'national football league'],
  mlb: ['baseball', 'major league baseball'],
  nhl: ['hockey', 'ice hockey', 'national hockey league'],
  mls: ['soccer', 'major league soccer'],
  crispr: ['gene editing', 'cas9', 'genome'],
};

export const HEAD_NOUN_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  film: ['movie', 'movies', 'cinema', 'flick', 'flicks', 'anime', 'documentary', 'documentaries'],
  filmmaker: [
    'director',
    'directors',
    'film director',
    'film directors',
    'movie director',
    'movie directors',
    'filmmaker',
    'filmmakers',
  ],
  tvseries: ['tv show', 'tv shows', 'television', 'series', 'show', 'shows'],
  recipe: ['dish', 'dishes', 'meal', 'meals', 'food', 'foods'],
  musicalgroup: ['band', 'bands', 'group', 'groups'],
  musician: [
    'singer',
    'singers',
    'artist',
    'artists',
    'composer',
    'composers',
    'rapper',
    'rappers',
    'mc',
    'dj',
    'djs',
    'vocalist',
    'vocalists',
    'songwriter',
    'songwriters',
    'guitarist',
    'guitarists',
    'drummer',
    'drummers',
    'pianist',
    'pianists',
    'saxophonist',
    'saxophonists',
    'trumpeter',
    'trumpeters',
    'violinist',
    'violinists',
    'cellist',
    'cellists',
    'bassist',
    'bassists',
    'producer',
    'producers',
  ],
  album: ['record', 'records', 'lp', 'lps', 'discography'],
  song: ['track', 'tracks', 'single', 'singles'],
  book: ['novel', 'novels', 'read', 'reads', 'literature'],
  writer: ['author', 'authors', 'novelist', 'novelists', 'poet', 'poets'],
  artwork: ['painting', 'paintings', 'sculpture', 'sculptures', 'masterpiece', 'masterpieces'],
  visualartist: ['painter', 'painters', 'sculptor', 'sculptors'],
  restaurant: [
    'eatery',
    'eateries',
    'bistro',
    'bistros',
    'diner',
    'diners',
    'dining',
    'places to eat',
    'spot to eat',
    'spots to eat',
    'ramen shop',
    'ramen shops',
    'noodle shop',
    'noodle shops',
    'pizzeria',
    'pizzerias',
    'steakhouse',
    'steakhouses',
    'bakery',
    'bakeries',
    'izakaya',
    'izakayas',
  ],
  cafe: ['coffee shop', 'coffee shops', 'coffee', 'espresso bar', 'tea house', 'tea houses', 'roastery', 'roasteries'],
  bar: [
    'cocktail bar',
    'cocktail bars',
    'wine bar',
    'wine bars',
    'pub',
    'pubs',
    'lounge',
    'lounges',
    'brewery',
    'breweries',
    'nightlife',
    'jazz club',
    'jazz clubs',
    'music club',
    'music clubs',
    'nightclub',
    'nightclubs',
    'comedy club',
    'comedy clubs',
    'music venue',
    'music venues',
  ],
  hotel: ['stay', 'stays', 'resort', 'resorts', 'inn', 'inns', 'lodging'],
  sacredsite: [
    'temple',
    'temples',
    'shrine',
    'shrines',
    'mosque',
    'mosques',
    'cathedral',
    'cathedrals',
    'church',
    'churches',
    'synagogue',
    'synagogues',
    'monastery',
    'monasteries',
    'pagoda',
    'pagodas',
  ],
  landmark: [
    'site',
    'sites',
    'monument',
    'monuments',
    'attraction',
    'attractions',
    'sight',
    'sights',
    'heritage site',
    'heritage sites',
    'temple',
    'temples',
    'shrine',
    'shrines',
    'castle',
    'castles',
    'palace',
    'palaces',
    'ruins',
  ],
  destination: [
    'place',
    'places',
    'island',
    'islands',
    'archipelago',
    'archipelagos',
    'isle',
    'isles',
    'getaway',
    'getaways',
    'trip',
    'trips',
    'vacation',
    'vacation destination',
    'vacation destinations',
  ],
  fashionbrand: [
    'fashion house',
    'fashion houses',
    'house',
    'houses',
    'label',
    'labels',
    'brand',
    'brands',
    'atelier',
    'ateliers',
  ],
  company: [
    'startup',
    'startups',
    'firm',
    'firms',
    'corporation',
    'corporations',
    'lab',
    'labs',
    'business',
    'businesses',
  ],
  university: ['college', 'colleges'],
  school: [
    'private school',
    'private schools',
    'public school',
    'public schools',
    'high school',
    'high schools',
    'elementary school',
    'elementary schools',
    'middle school',
    'middle schools',
    'boarding school',
    'boarding schools',
  ],
  medication: [
    'medications',
    'drug',
    'drugs',
    'medicine',
    'medicines',
    'pharmaceutical',
    'pharmaceuticals',
    'prescription drug',
    'prescription drugs',
  ],
  clinicaltrial: ['clinical trial', 'clinical trials', 'medical trial', 'medical trials'],
  symptom: ['symptoms', 'clinical sign', 'clinical signs'],
  tropicalcyclone: [
    'hurricane',
    'hurricanes',
    'typhoon',
    'typhoons',
    'cyclone',
    'cyclones',
    'tropical storm',
    'tropical storms',
  ],
  earthquake: ['earthquakes', 'quake', 'quakes', 'seismic event', 'seismic events'],
  courtcase: [
    'court case',
    'court cases',
    'supreme court case',
    'supreme court cases',
    'landmark case',
    'landmark cases',
    'legal case',
    'legal cases',
    'lawsuit',
    'lawsuits',
  ],
  periodical: [
    'journal',
    'journals',
    'scientific journal',
    'scientific journals',
    'academic journal',
    'academic journals',
    'magazine',
    'magazines',
  ],
  scientist: [
    'researcher',
    'researchers',
    'physicist',
    'physicists',
    'chemist',
    'chemists',
    'biologist',
    'biologists',
    'mathematician',
    'mathematicians',
  ],
  politician: [
    'politicians',
    'senator',
    'senators',
    'congressman',
    'congressmen',
    'congresswoman',
    'congresswomen',
    'governor',
    'governors',
    'mayor',
    'mayors',
    'prime minister',
    'prime ministers',
    'lawmaker',
    'lawmakers',
    'legislator',
    'legislators',
  ],
  funder: [
    'funders',
    'research funder',
    'research funders',
    'grantmaker',
    'grantmakers',
    'funding agency',
    'funding agencies',
  ],
  researchfacility: [
    'research laboratory',
    'research laboratories',
    'research lab',
    'research labs',
    'national laboratory',
    'national laboratories',
    'research institute',
    'research institutes',
    'laboratory',
    'laboratories',
    'observatory',
    'observatories',
    'astronomical observatory',
    'astronomical observatories',
  ],
  judge: [
    'judges',
    'justice',
    'justices',
    'federal judge',
    'federal judges',
    'magistrate',
    'magistrates',
  ],
  legalinstrument: [
    'code title',
    'code titles',
    'us code',
    'us code title',
    'us code titles',
    'united states code',
    'united states code title',
    'united states code titles',
  ],
  statute: [
    'statutes',
    'federal statute',
    'federal statutes',
    'enacted law',
    'enacted laws',
  ],
  defiprotocol: [
    'defi',
    'defi protocol',
    'defi protocols',
    'decentralized exchange',
    'decentralized exchanges',
    'dex',
    'dexs',
    'dexes',
  ],
  athlete: [
    'quarterback',
    'quarterbacks',
    'pitcher',
    'pitchers',
    'striker',
    'strikers',
    'goalkeeper',
    'goalkeepers',
    'midfielder',
    'midfielders',
    'running back',
    'running backs',
    'wide receiver',
    'wide receivers',
    'linebacker',
    'linebackers',
    'point guard',
    'point guards',
    'shortstop',
    'shortstops',
  ],
  bridge: ['suspension bridge', 'suspension bridges', 'arch bridge', 'arch bridges'],
  bankinstitution: ['bank', 'banks', 'commercial bank', 'commercial banks', 'retail bank', 'retail banks'],
  biomarker: ['biomarker', 'biomarkers'],
  worldheritagesite: ['world heritage site', 'world heritage sites', 'unesco site', 'unesco sites'],
  videogame: ['game', 'games'],
  boardgame: ['board game', 'board games', 'tabletop game', 'tabletop games'],
  aimodel: [
    'llm',
    'llms',
    'model',
    'models',
    'language model',
    'language models',
    'large language model',
    'large language models',
    'ai model',
    'ai models',
  ],
  building: [
    'skyscraper',
    'skyscrapers',
    'tower',
    'towers',
    'cathedral',
    'cathedrals',
    'architecture',
  ],
  nationalpark: ['park', 'parks'],
  mountainpeak: ['mountain', 'mountains', 'peak', 'peaks', 'summit', 'summits'],
  hikingtrail: ['trail', 'trails', 'hike', 'hikes'],
  sportsteam: [
    'team',
    'teams',
    'football club',
    'football clubs',
    'soccer club',
    'soccer clubs',
    'sports club',
    'sports clubs',
    'athletic club',
    'franchise',
    'franchises',
  ],
  museum: ['gallery', 'galleries'],
  person: ['people', 'winner', 'winners', 'laureate', 'laureates'],
  software: ['database', 'databases', 'framework', 'frameworks', 'operating system', 'operating systems'],
};

/**
 * Culinary/beverage nouns that, ONLY when paired with a geographic `locationPhrase`
 * (e.g. `"Austin tacos"`, `"Korean barbecue in Los Angeles"`, `"Tokyo ramen"`),
 * unambiguously denote dining/drinking venues rather than standalone Recipes or Ingredients.
 */
export const CULINARY_VENUE_BY_NOUN: Readonly<Record<string, 'restaurant' | 'cafe' | 'bar'>> = {
  ramen: 'restaurant',
  sushi: 'restaurant',
  taco: 'restaurant',
  tacos: 'restaurant',
  pizza: 'restaurant',
  bbq: 'restaurant',
  barbecue: 'restaurant',
  barbeque: 'restaurant',
  burger: 'restaurant',
  burgers: 'restaurant',
  pasta: 'restaurant',
  pho: 'restaurant',
  curry: 'restaurant',
  tapas: 'restaurant',
  omakase: 'restaurant',
  'dim sum': 'restaurant',
  brunch: 'restaurant',
  donut: 'restaurant',
  donuts: 'restaurant',
  doughnut: 'restaurant',
  doughnuts: 'restaurant',
  bagel: 'restaurant',
  bagels: 'restaurant',
  gelato: 'restaurant',
  steak: 'restaurant',
  seafood: 'restaurant',
  dumpling: 'restaurant',
  dumplings: 'restaurant',
  noodle: 'restaurant',
  noodles: 'restaurant',
  kebab: 'restaurant',
  falafel: 'restaurant',
  shawarma: 'restaurant',
  taqueria: 'restaurant',
  trattoria: 'restaurant',
  osteria: 'restaurant',
  coffee: 'cafe',
  espresso: 'cafe',
  matcha: 'cafe',
  boba: 'cafe',
  tea: 'cafe',
  cocktail: 'bar',
  cocktails: 'bar',
  'craft beer': 'bar',
};

export const CONCEPTUAL_NEGATION_EXPANSIONS: Readonly<Record<string, readonly string[]>> = {
  meat: [
    'beef',
    'pork',
    'chicken',
    'lamb',
    'veal',
    'bacon',
    'prosciutto',
    'pancetta',
    'guanciale',
    'sausage',
    'ham',
    'salami',
    'chorizo',
    'bolognese',
    'ragu',
    'steak',
    'duck',
    'turkey',
    'meatball',
    'meatballs',
    'brisket',
    'pepperoni',
    'venison',
    'mortadella',
    'amatriciana',
    'carbonara',
    'osso buco',
    'saltimbocca',
    'cacciatore',
    'piccata',
    'parmigiana di pollo',
  ],
  dairy: ['milk', 'cheese', 'butter', 'cream', 'yogurt', 'parmesan', 'mozzarella', 'ricotta', 'mascarpone', 'cheddar'],
  gluten: ['wheat', 'flour', 'pasta', 'bread', 'barley', 'rye', 'spaghetti', 'lasagna', 'pizza'],
  seafood: [
    'fish',
    'salmon',
    'tuna',
    'shrimp',
    'prawn',
    'crab',
    'lobster',
    'oyster',
    'clam',
    'mussel',
    'anchovy',
    'squid',
  ],
  nuts: ['peanut', 'almond', 'walnut', 'cashew', 'pistachio', 'hazelnut', 'pecan', 'pine nut'],
  alcohol: ['wine', 'beer', 'vodka', 'whiskey', 'rum', 'gin', 'tequila', 'bourbon', 'champagne', 'liqueur'],
  touristy: ['tourist trap', 'mass tourism', 'overcrowded', 'touristy'],
  superhero: [
    'marvel',
    'avengers',
    'batman',
    'superman',
    'spider-man',
    'spiderman',
    'x-men',
    'iron man',
    'thor',
    'dc comics',
    'justice league',
  ],
  superheroes: [
    'marvel',
    'avengers',
    'batman',
    'superman',
    'spider-man',
    'spiderman',
    'x-men',
    'iron man',
    'thor',
    'dc comics',
    'justice league',
  ],
  alien: ['aliens', 'extraterrestrial', 'ufo', 'martian', 'xenomorph', 'space invaders'],
  aliens: ['alien', 'extraterrestrial', 'ufo', 'martian', 'xenomorph', 'space invaders'],
  violence: ['violent', 'gore', 'slasher', 'brutal', 'bloody', 'massacre', 'splatter'],
  violent: ['violence', 'gore', 'slasher', 'brutal', 'bloody', 'massacre'],
  crowded: ['overcrowded', 'bustling', 'mass tourism', 'tourist trap'],
  spicy: ['chili', 'jalapeno', 'habanero', 'sriracha', 'cayenne', 'hot pepper'],
  france: ['french', 'paris', 'lyon', 'marseille', 'bordeaux', 'nice'],
  italy: ['italian', 'rome', 'milan', 'florence', 'venice', 'naples'],
  spain: ['spanish', 'madrid', 'barcelona', 'seville', 'valencia'],
  germany: ['german', 'berlin', 'munich', 'hamburg', 'frankfurt'],
  japan: ['japanese', 'tokyo', 'kyoto', 'osaka'],
};

const NEGATION_CLAUSE_RE =
  /\b(?:without|except(?:\s+for)?|excluding|avoid(?:ing)?|not\s+in|not\s+about|not\s+including|no\s+(?=[a-z]{3,}))\s+([a-z0-9][a-z0-9\s'-]{1,42}?)(?=(?:,|\.|;|\band\b|\bin\b|\bby\b|\bfrom\b|\bfor\b|\bwith\b|$))/gi;

const NEGATION_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'any',
  'too',
  'much',
  'many',
  'very',
  'heavy',
  'lots',
  'of',
  'being',
  'having',
  'getting',
  'really',
  'overly',
  'excessive',
  'more',
  'than',
  'less',
]);

export function expandPlaceSpellingVariants(raw: string): string[] {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return [];
  const out = new Set<string>([trimmed]);
  const folded = foldDiacritics(trimmed);
  if (folded) out.add(folded);
  const foldedLower = folded.toLowerCase();
  const exonym = GEO_ENDONYM_TO_EXONYM[foldedLower];
  if (exonym) {
    out.add(exonym);
    out.add(foldDiacritics(exonym));
  }
  return [...out];
}

export function normalizeLocationSync(raw: string): NormalizedLocationSync {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return { canonicalName: '', isCountry: false };
  const lower = trimmed.toLowerCase();
  const foldedLower = foldDiacritics(trimmed).toLowerCase();
  const aliased =
    UNAMBIGUOUS_GEO_ABBR[lower] ??
    UNAMBIGUOUS_GEO_ABBR[foldedLower] ??
    GEO_DEMONYM_TITLE_ALIASES[lower] ??
    GEO_DEMONYM_TITLE_ALIASES[foldedLower];
  const exonym = GEO_ENDONYM_TO_EXONYM[foldedLower];
  const isTrueExonym = Boolean(exonym && exonym.toLowerCase() !== foldedLower);
  const canonicalName = aliased ?? (isTrueExonym ? exonym! : titleCaseName(trimmed));
  const isCountry = KNOWN_COUNTRIES.has(foldDiacritics(canonicalName).toLowerCase());
  return { canonicalName, isCountry };
}

export function expandQualifierMorphology(token: string): string[] {
  const clean = token.toLowerCase().trim();
  const out = [clean];
  const country = DEMONYM_TO_COUNTRY[clean];
  if (country) out.push(country === 'south korea' ? 'korea' : country);
  if (COUNTRY_TO_DEMONYM[clean]) out.push(COUNTRY_TO_DEMONYM[clean]!);
  const acro = ACRONYM_EXPANSIONS[clean];
  if (acro) out.push(...acro);
  return [...new Set(out)];
}

export function extractNegatedTerms(query: string): string[] {
  const out = new Set<string>();
  const re = new RegExp(NEGATION_CLAUSE_RE.source, 'gi');
  for (let m = re.exec(query); m !== null; m = re.exec(query)) {
    const raw = (m[1] || '').trim().toLowerCase();
    if (!raw) continue;
    const words = raw
      .split(/\s+/)
      .map(w => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
      .filter(w => w.length >= 3 && !NEGATION_STOPWORDS.has(w));
    if (words.length === 0) continue;
    if (words.length >= 2) out.add(words.join(' '));
    for (const w of words) {
      out.add(w);
      if (w.endsWith('es') && w.length >= 5) out.add(w.slice(0, -2));
      else if (w.endsWith('s') && !w.endsWith('ss') && w.length >= 4) out.add(w.slice(0, -1));
    }
  }
  return [...out];
}

export function expandConceptualNegations(terms: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of terms) {
    const clean = t.trim().toLowerCase();
    if (!clean) continue;
    out.add(clean);
    const expanded = CONCEPTUAL_NEGATION_EXPANSIONS[clean];
    if (expanded) {
      for (const e of expanded) out.add(e);
    }
  }
  return [...out];
}

export const NON_PLACE_MODIFIER_WORDS: ReadonlySet<string> = new Set([
  'art',
  'bar',
  'pub',
  'tea',
  'spa',
  'gym',
  'pop',
  'rap',
  'indie',
  'rock',
  'jazz',
  'soul',
  'folk',
  'free',
  'best',
  'top',
  'new',
  'old',
  'red',
  'blue',
  'big',
  'hot',
  'raw',
  'fine',
  'fast',
  'slow',
  'open',
  'live',
  'real',
  'true',
  'good',
  'nice',
  'cool',
  'wild',
  'dark',
  'deep',
  'high',
  'low',
  'east',
  'west',
  'north',
  'south',
  'bay',
  'sea',
  'sun',
  'air',
  'ice',
  'pro',
  'all',
  'one',
  'two',
  'cheap',
  'budget',
  'affordable',
  'luxury',
  'upscale',
  'fancy',
  'casual',
  'cozy',
  'romantic',
  'modern',
  'historic',
  'historical',
  'traditional',
  'classic',
  'famous',
  'iconic',
  'popular',
  'tallest',
  'largest',
  'biggest',
  'highest',
  'oldest',
  'longest',
  'scenic',
  'quiet',
  'peaceful',
  'michelin',
  'starred',
  'vegan',
  'vegetarian',
  'organic',
  'healthy',
  'gluten',
  'halal',
  'kosher',
  'rooftop',
  'outdoor',
  'hidden',
  'secret',
  'local',
  'late',
  'night',
  'brunch',
  'breakfast',
  'lunch',
  'dinner',
  'dessert',
  'craft',
  'specialty',
  'natural',
  'contemporary',
  'ancient',
  'gothic',
  'baroque',
  'renaissance',
  'brutalist',
  'minimalist',
  'sustainable',
  'independent',
  'leading',
  'major',
  'female',
  'women',
  'black',
  'queer',
  'public',
  'private',
  'national',
  'world',
  'global',
  'international',
  'family',
  'friendly',
  'dog',
  'pet',
  'kid',
  'kids',
  'basketball',
  'football',
  'soccer',
  'baseball',
  'hockey',
  'tennis',
  'cricket',
  'rugby',
  'golf',
  'boxing',
  'racing',
  'swimming',
  'cycling',
  'skiing',
  'surfing',
  'climbing',
  'hiking',
  'running',
  'reading',
  'mobile',
  'bath',
  'orange',
  'king',
  'green',
  'brown',
  'young',
  'white',
  'short',
  'long',
  'spring',
  'winter',
  'summer',
  'falls',
  'stone',
  'park',
  'lake',
  'river',
  'port',
  'bridge',
  'beach',
  'hill',
  'valley',
  'mountain',
  'island',
  'forest',
  'garden',
  'field',
  'street',
  'road',
  'house',
  'hall',
  'church',
  'temple',
  'cross',
  'crown',
  'star',
  'moon',
  'gold',
  'silver',
  'pink',
  'gray',
  'grey',
  'cold',
  'warm',
  'sweet',
  'bitter',
  'sharp',
  'normal',
  'plain',
  'grand',
  'royal',
  'imperial',
  'central',
  'urban',
  'rural',
  'population',
  'runtime',
  'duration',
  'length',
  'height',
  'rating',
  'price',
  'quick',
  'weeknight',
  'meaning',
  'focus',
  'studying',
  'paradox',
  'paradoxes',
  'directed',
  'wrote',
  'located',
  'founded',
]);

/** Continent demonym -> canonical continent name for scope promotion ("European cities" -> "Europe"). */
export const CONTINENT_DEMONYM_MAP: Readonly<Record<string, string>> = {
  european: 'Europe',
  asian: 'Asia',
  african: 'Africa',
  'south american': 'South America',
  'north american': 'North America',
};

/** Continent name (lowercase) -> member country / demonym cues for verified continent-level matching. */
export const CONTINENT_MEMBER_COUNTRIES: Readonly<Record<string, readonly string[]>> = {
  europe: [
    'united kingdom',
    'england',
    'scotland',
    'ireland',
    'france',
    'germany',
    'italy',
    'spain',
    'portugal',
    'netherlands',
    'belgium',
    'switzerland',
    'austria',
    'sweden',
    'norway',
    'denmark',
    'finland',
    'poland',
    'czech',
    'hungary',
    'greece',
    'romania',
    'bulgaria',
    'croatia',
    'serbia',
    'ukraine',
    'russia',
    'iceland',
    'european',
  ],
  asia: [
    'japan',
    'china',
    'india',
    'south korea',
    'korea',
    'thailand',
    'vietnam',
    'indonesia',
    'malaysia',
    'singapore',
    'philippines',
    'taiwan',
    'hong kong',
    'turkey',
    'israel',
    'iran',
    'saudi arabia',
    'united arab emirates',
    'pakistan',
    'bangladesh',
    'nepal',
    'sri lanka',
    'asian',
  ],
  africa: [
    'egypt',
    'south africa',
    'morocco',
    'kenya',
    'nigeria',
    'ethiopia',
    'ghana',
    'tanzania',
    'algeria',
    'tunisia',
    'senegal',
    'uganda',
    'african',
  ],
  'south america': [
    'brazil',
    'argentina',
    'chile',
    'colombia',
    'peru',
    'uruguay',
    'ecuador',
    'bolivia',
    'venezuela',
    'paraguay',
  ],
  'north america': ['united states', 'canada', 'mexico', 'cuba', 'jamaica', 'costa rica', 'panama'],
};

/**
 * Lightweight cross-lingual structural cue normalization (ES/FR/DE/IT/JA) so non-English NL
 * queries route cleanly to ontology Types, Spaces, and GQL while Voyage-4 handles multilingual semantics.
 */
export function normalizeCrossLingualQuery(raw: string): string {
  const q = raw.trim();
  if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(q)) {
    return q
      .replace(/東京/g, 'Tokyo ')
      .replace(/京都/g, 'Kyoto ')
      .replace(/大阪/g, 'Osaka ')
      .replace(/新宿/g, 'Shinjuku ')
      .replace(/渋谷/g, 'Shibuya ')
      .replace(/日本/g, 'Japanese ')
      .replace(/の/g, ' ')
      .replace(/ラーメン/g, 'ramen')
      .replace(/寿司/g, 'sushi')
      .replace(/カフェ/g, 'cafes')
      .replace(/レストラン/g, 'restaurants')
      .replace(/ホテル/g, 'hotels')
      .replace(/美術館|博物館/g, 'museums')
      .replace(/寺院|お寺/g, 'temples')
      .replace(/神社/g, 'shrines')
      .replace(/公園/g, 'parks')
      .replace(/居酒屋/g, 'izakaya')
      .replace(/映画/g, 'films')
      .replace(/小説|書籍/g, 'books')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (/[\uac00-\ud7af]/.test(q)) {
    return q
      .replace(/서울/g, 'Seoul ')
      .replace(/부산/g, 'Busan ')
      .replace(/제주/g, 'Jeju ')
      .replace(/한국/g, 'Korean ')
      .replace(/카페/g, 'cafes')
      .replace(/식당|맛집|레스토랑/g, 'restaurants')
      .replace(/박물관|미술관/g, 'museums')
      .replace(/호텔/g, 'hotels')
      .replace(/영화/g, 'films')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return q
    .replace(/\bvan\s*gough\b/gi, 'van gogh')
    .replace(/\bvangogh\b/gi, 'van gogh')
    .replace(/\bdavinci\b/gi, 'da vinci')
    .replace(/\bdeniro\b/gi, 'de niro')
    .replace(/\blecorbusier\b/gi, 'le corbusier')
    .replace(/\bdeltoro\b/gi, 'del toro')
    .replace(/\bshushi\b/gi, 'sushi')
    .replace(/\bsan\s+fransis?co\b/gi, 'San Francisco')
    .replace(/\blos\s+angles\b/gi, 'Los Angeles')
    .replace(/\brestraunts?\b/gi, 'restaurants')
    .replace(/\bmusems?\b/gi, 'museums')
    .replace(/\bcofee\b/gi, 'coffee')
    .replace(/\brestaurantes\s+(?:en|em)\b/gi, 'restaurants in')
    .replace(/\brestaurants\s+[àa](?=\s|$)/gi, 'restaurants in')
    .replace(/\bristoranti\s+a\b/gi, 'restaurants in')
    .replace(/\bmus[eé]es?\s+[àa](?=\s|$)/gi, 'museums in')
    .replace(/\bmuseos?\s+en\b/gi, 'museums in')
    .replace(/\bmuseus?\s+em\b/gi, 'museums in')
    .replace(/\bmuseen\s+in\b/gi, 'museums in')
    .replace(/\bcaf[eé]s?\s+(?:en|em|[àa])(?=\s|$)/gi, 'cafes in')
    .replace(/\bhoteles?\s+en\b/gi, 'hotels in')
    .replace(/\bh[oô]tels?\s+[àa](?=\s|$)/gi, 'hotels in')
    .replace(/\blibros?\s+(?:de|sobre)\b/gi, 'books about')
    .replace(/\blivros?\s+(?:de|sobre)\b/gi, 'books about')
    .replace(/\blivres?\s+sur\b/gi, 'books about')
    .replace(/\bfic[cç][aã]o\s+cient[ií]fica\b/gi, 'sci-fi')
    .replace(/\bfilmes?\s+de\s+sci-fi\b/gi, 'sci-fi films')
    .replace(/\bfilmes?\s+(?:de|sobre)\b/gi, 'films about')
    .replace(/\bpel[ií]culas?\s+(?:de|sobre)\b/gi, 'films about')
    .replace(/\bfilms?\s+sur\b/gi, 'films about');
}

/** Nobiliary & compound surname particles (`"Van Gogh"`, `"Da Vinci"`, `"De Niro"`, `"Le Corbusier"`). */
export const SURNAME_PARTICLES: ReadonlySet<string> = new Set([
  'van',
  'von',
  'de',
  'da',
  'del',
  'della',
  'di',
  'du',
  'la',
  'le',
  'el',
  'al',
  'st',
  'saint',
]);

/** Creative-work Type names (lowercase) eligible for 0ms particle-surname creator extraction. */
export const CREATIVE_WORK_TYPE_NAMES: ReadonlySet<string> = new Set([
  'artwork',
  'painting',
  'sculpture',
  'film',
  'tvseries',
  'book',
  'album',
  'song',
  'videogame',
  'boardgame',
  'building',
  'landmark',
  'software',
  'aimodel',
]);

/** Tokyo special wards & administrative districts whose graph entities frequently carry `-ku` / ` Ward`. */
const JAPANESE_SPECIAL_WARDS: ReadonlySet<string> = new Set([
  'shinjuku',
  'shibuya',
  'minato',
  'chuo',
  'chiyoda',
  'taito',
  'sumida',
  'koto',
  'shinagawa',
  'meguro',
  'ota',
  'setagaya',
  'nakano',
  'suginami',
  'toshima',
  'kita',
  'arakawa',
  'itabashi',
  'nerima',
  'adachi',
  'katsushika',
  'edogawa',
  'bunkyo',
]);

/** Sub-city ward / neighborhood -> parent metropolitan / regional cues for non-conflicting local alignment. */
export const SUBCITY_PARENT_REGION: Readonly<Record<string, readonly string[]>> = {
  shinjuku: ['tokyo', 'shinjuku-ku', 'saitama', 'japan'],
  shibuya: ['tokyo', 'shibuya-ku', 'harajuku', 'japan'],
  ginza: ['tokyo', 'chuo-ku', 'japan'],
  roppongi: ['tokyo', 'minato-ku', 'japan'],
  harajuku: ['tokyo', 'shibuya', 'shibuya-ku', 'japan'],
  asakusa: ['tokyo', 'taito-ku', 'japan'],
  brooklyn: ['new york', 'nyc', 'williamsburg'],
  manhattan: ['new york', 'nyc'],
  queens: ['new york', 'nyc'],
  williamsburg: ['brooklyn', 'new york', 'nyc'],
  soho: ['new york', 'nyc', 'london'],
  tribeca: ['new york', 'nyc', 'manhattan'],
  montmartre: ['paris', 'france'],
  marais: ['paris', 'france'],
  kreuzberg: ['berlin', 'germany'],
  shoreditch: ['london', 'england', 'united kingdom'],
  mayfair: ['london', 'england', 'united kingdom'],
  gangnam: ['seoul', 'south korea', 'korea'],
  hollywood: ['los angeles', 'california'],
  'santa monica': ['los angeles', 'california'],
  'beverly hills': ['los angeles', 'california'],
  'silver lake': ['los angeles', 'california'],
  'echo park': ['los angeles', 'california'],
  'venice beach': ['los angeles', 'california'],
  dogpatch: ['san francisco', 'california'],
  'mission district': ['san francisco', 'california'],
  'north beach': ['san francisco', 'california'],
  'hayes valley': ['san francisco', 'california'],
  'potrero hill': ['san francisco', 'california'],
  'russian hill': ['san francisco', 'california'],
  'pacific heights': ['san francisco', 'california'],
  chinatown: ['san francisco', 'new york', 'london'],
  'le marais': ['paris', 'france'],
  'notting hill': ['london', 'england', 'united kingdom'],
  westminster: ['london', 'england', 'united kingdom'],
  camden: ['london', 'england', 'united kingdom'],
  harlem: ['new york', 'nyc', 'manhattan'],
  astoria: ['new york', 'nyc', 'queens'],
};

/**
 * Expands administrative ward/district variants (`"Shinjuku" -> ["Shinjuku", "Shinjuku-ku"]`)
 * while staying within `<= 22` UTF-8 bytes so GeoDB `.pv` exact B-tree seeks still apply.
 */
export function expandLocationAdminVariants(canonicalLoc: string): string[] {
  const clean = canonicalLoc.trim();
  if (!clean) return [];
  const low = clean.toLowerCase();
  const out = [clean];
  if (JAPANESE_SPECIAL_WARDS.has(low)) {
    out.push(`${clean}-ku`);
  } else if (low.endsWith('-ku') && clean.length > 4) {
    out.push(clean.slice(0, -3));
  }
  return [...new Set(out)];
}

/**
 * Returns true when a sports-team query specifies an explicit league/sport (e.g. `"NBA teams in Texas"`)
 * and the candidate text explicitly belongs to a conflicting league/sport (e.g. MLB `"Texas Rangers"`).
 */
export function hasSportLeagueConflict(query: string, candidateText: string): boolean {
  const ql = query.toLowerCase();
  const candLow = candidateText.toLowerCase();
  const isBasketballQ = /\b(?:nba|wnba|basketball)\b/.test(ql);
  const isFootballQ = /\b(?:nfl|american football)\b/.test(ql);
  const isBaseballQ = /\b(?:mlb|baseball)\b/.test(ql);
  const isHockeyQ = /\b(?:nhl|hockey)\b/.test(ql);
  const isSoccerQ =
    /\b(?:mls|soccer|premier league|la liga|bundesliga|serie a|champions league|football clubs?)\b/.test(ql) &&
    !/\b(?:cricket|ipl|indian premier league)\b/.test(ql);
  if (
    isBasketballQ &&
    /\b(?:baseball|mlb|nfl|american football|football|hockey|nhl|soccer|mls|cricket|ipl|super kings|tennis|golf|rugby|formula one|f1)\b/.test(
      candLow,
    ) &&
    !/\b(?:basketball|nba|wnba)\b/.test(candLow)
  ) {
    return true;
  }
  if (
    isFootballQ &&
    /\b(?:baseball|mlb|basketball|nba|wnba|hockey|nhl|soccer|mls|cricket|ipl|tennis|golf|formula one|f1)\b/.test(
      candLow,
    ) &&
    !/\b(?:football|nfl)\b/.test(candLow)
  ) {
    return true;
  }
  if (
    isBaseballQ &&
    /\b(?:basketball|nba|wnba|american football|football|nfl|hockey|nhl|soccer|mls|cricket|ipl|tennis|golf|formula one|f1)\b/.test(
      candLow,
    ) &&
    !/\b(?:baseball|mlb)\b/.test(candLow)
  ) {
    return true;
  }
  if (
    isHockeyQ &&
    /\b(?:baseball|mlb|basketball|nba|wnba|american football|football|nfl|soccer|mls|cricket|ipl|tennis|golf|formula one|f1)\b/.test(
      candLow,
    ) &&
    !/\b(?:hockey|nhl)\b/.test(candLow)
  ) {
    return true;
  }
  if (
    isSoccerQ &&
    /\b(?:baseball|mlb|basketball|nba|wnba|american football|nfl|hockey|nhl|cricket|ipl|tennis|golf|formula one|f1)\b/.test(
      candLow,
    ) &&
    !/\b(?:soccer|football club|mls)\b/.test(candLow)
  ) {
    return true;
  }
  return false;
}
