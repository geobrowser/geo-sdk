import { describe, expect, test } from 'bun:test';
import { createGeoClient, SYS } from '../src/relay/index.js';
import {
  applyTypeAwareMmr,
  BoundedTtlCache,
  buildDynamicOntologyIndex,
  buildLiveOntologyGraph,
  buildLiveOntologyGraphFromSchema,
  buildOntologyIndexFromLiveGraph,
  CircuitBreaker,
  compareTwoTierRank,
  compileAuthorityScanToGql,
  compileFactoidToGql,
  compileQueryToIr,
  compileRoleScanToGql,
  compileSearchIntentToGql,
  computeCalibratedStaticPrior,
  computeDbsfNormalizedScores,
  convertUnitToSi,
  decodeRelayGqlRows,
  executeRelaySearchGql,
  expandLocationAdminVariants,
  expandPlaceSpellingVariants,
  expandPushdownTypeIds,
  expandTypeIdsWithSubtypes,
  extractNegatedTerms,
  foldDiacritics,
  getInversePropertyId,
  getSubpropertyClosure,
  hasSportLeagueConflict,
  isSentenceLikeHeadline,
  isSubtypeOrSame,
  lookupOntologyPropertyId,
  matchesAnySpace,
  mergeStructuredIrIntoPlan,
  normalizeCrossLingualQuery,
  normalizeHomogeneousChannels,
  normalizeLocationSync,
  type OntologySeed,
  orientChannelScore,
  parseNaturalLanguageIntent,
  queryRelaySemanticSearch,
  reconcileTypesWithLiveOntology,
  refineIntentWithLiveDictionaries,
  rerankCandidatesWithVoyage,
  resetRelaySearchCircuitBreaker,
  resolveCreatorEdgeIds,
  resolveQualifierEdgeIds,
  resolveOntologySortalRoot,
  SearchCancellationTree,
  SearchPipelineTracker,
  SingleflightGroup,
  selectCoherentComparePair,
  selectRelevantSpaces,
  selectTopOntologyRoutedSpaces,
  selectTraversalSpaces,
  setCachedLiveOntologyGraphForTests,
  shouldTriggerCrossEncoderRerank,
  smartSearch,
  splitHybridWaveContribution,
  tokenize,
  warmLiveOntologyGraph,
} from '../src/search/index.js';

const SAMPLE_SEED: OntologySeed = {
  types: [
    { id: '11111111111141118111111111111111', name: 'Restaurant', label: 'Restaurant' },
    { id: '22222222222242228222222222222222', name: 'Film', label: 'Film' },
    { id: '33333333333343338333333333333333', name: 'Hotel', label: 'Hotel' },
    { id: '44444444444444448444444444444444', name: 'Person', label: 'Person' },
  ],
  apps: [
    {
      id: 'dining',
      label: 'Dining',
      spaces: ['188e877b939f4e0aa7b3575ff8e7235d', '298fc8f58a6c4929b2f0430f8c03adce'],
      typeRefs: [{ typeId: '11111111111141118111111111111111', weight: 50 }],
    },
    {
      id: 'film',
      label: 'Film',
      spaces: ['dd18e3f62b4e4ba19bd038b7ef80bf0a'],
      typeRefs: [{ typeId: '22222222222242228222222222222222', weight: 50 }],
    },
    {
      id: 'travel',
      label: 'Travel',
      spaces: ['df65f46b97974cc0a43390a65a4351d9', '84a679ce188f061ac9a92380bac2bab5'],
      typeRefs: [{ typeId: '33333333333343338333333333333333', weight: 50 }],
    },
  ],
  propIds: {
    locatedIn: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
    country: 'bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb',
    countryOfOrigin: 'cccccccccccc4ccc8ccccccccccccccc',
    director: 'dddddddddddd4ddd8ddddddddddddddd',
    creator: 'eeeeeeeeeeee4eee8eeeeeeeeeeeeeee',
    year: 'ffffffffffff4fff8fffffffffffffff',
    wikipediaViews: '99999999999949998999999999999999',
  },
};

describe('@geoprotocol/geo-sdk/search state machines & bounded structures', () => {
  test('BoundedTtlCache enforces LRU eviction and TTL expiration', () => {
    let clock = 1_000;
    const cache = new BoundedTtlCache<string, number>({
      maxEntries: 2,
      ttlMs: 500,
      now: () => clock,
    });
    cache.set('a', 1);
    cache.set('b', 2);
    // Touch 'a' so 'b' becomes LRU
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);

    clock = 1_600;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  test('SingleflightGroup deduplicates concurrent loads for the same key', async () => {
    const sf = new SingleflightGroup<string, number>();
    let calls = 0;
    const [r1, r2, r3] = await Promise.all([
      sf.run('places', async () => {
        calls += 1;
        await new Promise(r => setTimeout(r, 15));
        return 42;
      }),
      sf.run('places', async () => {
        calls += 1;
        return 99;
      }),
      sf.run('places', async () => {
        calls += 1;
        return 100;
      }),
    ]);
    expect(calls).toBe(1);
    expect([r1, r2, r3]).toEqual([42, 42, 42]);
    expect(sf.activeCount).toBe(0);
  });

  test('CircuitBreaker transitions closed -> open -> half_open -> closed and ignores AbortError', () => {
    let now = 10_000;
    const breaker = new CircuitBreaker({ cooldownMs: 1_000, failureThreshold: 2, now: () => now });
    expect(breaker.state).toBe('closed');

    // Caller AbortError MUST NOT trip the breaker
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    breaker.recordFailure({ error: abortErr });
    breaker.recordFailure({ error: abortErr });
    expect(breaker.state).toBe('closed');

    // Two real transport failures open the circuit
    breaker.recordFailure();
    expect(breaker.state).toBe('closed');
    breaker.recordFailure();
    expect(breaker.state).toBe('open');
    expect(breaker.canPass()).toBe(false);

    // Cooldown elapses -> half_open admits exactly 1 probe
    now = 11_001;
    expect(breaker.state).toBe('half_open');
    expect(breaker.canPass()).toBe(true);
    expect(breaker.canPass()).toBe(false);

    breaker.recordSuccess();
    expect(breaker.state).toBe('closed');
    expect(breaker.canPass()).toBe(true);
  });

  test('SearchCancellationTree keeps requestSignal alive for reranking after completeWaves()', async () => {
    const tree = new SearchCancellationTree({ requestTimeoutMs: 5_000 });
    expect(tree.phase).toBe('active');

    tree.cancelFallbacks();
    expect(tree.fallbackSignal.aborted).toBe(true);
    expect(tree.waveSignal.aborted).toBe(false);
    expect(tree.requestSignal.aborted).toBe(false);

    // Early wave completion cancels retrieval stragglers WITHOUT aborting requestSignal!
    tree.completeWaves();
    expect(tree.phase).toBe('waves_completed');
    expect(tree.waveSignal.aborted).toBe(true);
    expect(tree.requestSignal.aborted).toBe(false);

    // Reranker bound to requestSignal succeeds cleanly after completeWaves()
    const reranked = await rerankCandidatesWithVoyage({
      query: 'cozy family board games',
      apiKey: 'pa-test',
      signal: tree.requestSignal,
      candidates: [
        { id: '1', name: 'Chess', primaryType: 'Game', description: 'Abstract strategy', score: 100 },
        { id: '2', name: 'Ticket to Ride', primaryType: 'Game', description: 'Family board game', score: 90 },
      ],
      fetchImpl: (async (_url, init) => {
        expect(init?.signal?.aborted).toBe(false);
        return new Response(
          JSON.stringify({
            data: [
              { index: 1, relevance_score: 0.96 },
              { index: 0, relevance_score: 0.35 },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(reranked?.[0]?.id).toBe('2');
    tree.dispose();
  });

  test('SearchPipelineTracker enforces monotonic stage progression', () => {
    let t = 0;
    const tracker = new SearchPipelineTracker(() => {
      t += 10;
      return t;
    });
    tracker.transitionTo('resolve_slots');
    tracker.transitionTo('dispatch_waves');
    tracker.transitionTo('score_and_fuse');
    expect(() => tracker.transitionTo('parse_ir')).toThrow();
    const timings = tracker.finish();
    expect(timings.totalMs).toBeGreaterThan(0);
    expect(timings.byStageMs.dispatch_waves).toBe(10);
  });
});

describe('@geoprotocol/geo-sdk/search GQL compiler, IR merger & scorer fixes', () => {
  const ontology = buildDynamicOntologyIndex(SAMPLE_SEED);

  test('GQL compiler emits NULL-safe description predicate and WITH ONTOLOGY ALIGNMENT on all plans', () => {
    const restType = ontology.typesByPhrase.get('restaurant')![0]!;
    const intent = parseNaturalLanguageIntent('Best restaurants in München', ontology);
    const plans = compileSearchIntentToGql({
      intent,
      ontology,
      targetType: restType,
      projectedProps: [SYS.Name],
    });
    expect(plans.length).toBeGreaterThanOrEqual(1);
    // Must normalize München -> Munich AND guard NULL descriptions in 3-valued GQL WHERE
    expect(Object.values(plans[0]!.params)).toContain('Munich');
    expect(plans[0]!.query).toContain(
      `(n.\`${SYS.Description}\` IS NULL OR NOT toLower(n.\`${SYS.Description}\`) CONTAINS`,
    );

    const personType = ontology.typesByPhrase.get('person')![0]!;
    const roleScan = compileRoleScanToGql({
      stems: ['physicist'],
      roleType: personType,
      ontology,
    });
    expect(roleScan?.query.startsWith('WITH ONTOLOGY ALIGNMENT MATCH')).toBe(true);

    const authScan = compileAuthorityScanToGql({
      targetType: restType,
      ontology,
      projectedProps: [SYS.Name],
    });
    expect(authScan?.query.startsWith('WITH ONTOLOGY ALIGNMENT MATCH')).toBe(true);
  });

  test('multi-property creator edge (:p1|p2) and per-row spaceId decoding work end to end', () => {
    const filmType = ontology.typesByPhrase.get('film')![0]!;
    const intent = parseNaturalLanguageIntent('Movies directed by Christopher Nolan', ontology);
    const creatorEdges = resolveCreatorEdgeIds({
      creatorVerb: intent.creatorVerb,
      targetType: filmType,
      ontology,
    });
    expect(creatorEdges.length).toBe(2);
    const plans = compileSearchIntentToGql({
      intent,
      ontology,
      targetType: filmType,
      projectedProps: [SYS.Name],
      creatorProps: creatorEdges,
      useMultiPropEdge: true,
    });
    expect(plans.length).toBe(1);
    expect(plans[0]!.query).toContain(`-[:\`${creatorEdges[0]}\`|\`${creatorEdges[1]}\`]->(c)`);

    const decoded = decodeRelayGqlRows(
      [
        {
          entityId: { id: 'aaaaaaaaaaaaaaaa4aaa8aaaaaaaaaaa', spaceId: '298fc8f58a6c4929b2f0430f8c03adce' },
          p00: 'Oppenheimer',
        },
      ],
      [SYS.Name],
      '188e877b939f4e0aa7b3575ff8e7235d',
    );
    expect(decoded[0]?.sourceSpace).toBe('298fc8f58a6c4929b2f0430f8c03adce');
  });

  test('mergeStructuredIrIntoPlan preserves all 8 LLM StructuredQueryIr fields', () => {
    const raw = 'acclaimed films from the nineties without heavy violence';
    const baseIntent = parseNaturalLanguageIntent('underrated classics', ontology);
    const baseIr = compileQueryToIr(raw, baseIntent, ontology);
    const merged = mergeStructuredIrIntoPlan({
      intent: baseIntent,
      ir: baseIr,
      ontology,
      llm: {
        targetType: 'Film',
        location: 'France',
        creator: 'Luc Besson',
        includeTerms: ['neo-noir', 'thriller'],
        excludeTerms: ['superhero'],
        minYear: 1990,
        maxYear: 1999,
        semanticQuery: 'acclaimed 1990s French neo-noir thriller films',
      },
    });
    expect(merged.intent.matchedTypes[0]?.name).toBe('Film');
    expect(merged.intent.locationPhrase).toBe('France');
    expect(merged.intent.creatorPhrase).toBe('Luc Besson');
    expect(merged.intent.yearRange).toEqual({ min: 1990, max: 1999 });
    expect(merged.intent.qualifierTokens).toContain('thriller');
    expect(merged.ir.excludeTerms).toContain('marvel');
    expect(merged.ir.semanticQuery).toBe('acclaimed 1990s French neo-noir thriller films');
  });

  test('splitHybridWaveContribution & queryRelaySemanticSearch avoid matchedLegs ordinal double-counting', async () => {
    const split = splitHybridWaveContribution({
      waveContrib: 100,
      mode: 'hybrid',
      matchedLegs: 3,
      weights: { dense: 1.2, lexical: 0.8 },
    });
    // Partitioned energy with +18% agreement bonus = 118 total (never 200 double-counted!)
    expect(Math.round(split.denseDelta + split.lexicalDelta)).toBe(118);

    const hits = await queryRelaySemanticSearch({
      query: 'Best sushi in Tokyo',
      mode: 'hybrid',
      spaceIds: ['188e877b939f4e0aa7b3575ff8e7235d'],
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              // Rank 3 with single-leg RRF score 1/63 (~0.01587) where legacy Relay put ordinal=3 in matchedLegs!
              { id: '11111111111141118111111111111111', name: 'Single Leg Hit', score: 1 / 63, matchedLegs: 3 },
              // True dual-leg RRF score 1/61 + 1/62 (~0.03252 > 1/61)
              {
                id: '22222222222242228222222222222222',
                name: 'Dual Leg Hit',
                score: 1 / 61 + 1 / 62,
                ordinal: 1,
                matchedLegs: 3,
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    const singleLeg = hits.find(h => h.name === 'Single Leg Hit');
    const dualLeg = hits.find(h => h.name === 'Dual Leg Hit');
    expect(singleLeg?.matchedLegs).toBe(2);
    expect(dualLeg?.matchedLegs).toBe(3);
  });

  test('lexicon, gazetteer, DBSF, MMR, and root GeoClient.search multi-space POST work cleanly', async () => {
    expect(foldDiacritics('São Paulo & Zürich')).toBe('Sao Paulo & Zurich');
    expect(expandPlaceSpellingVariants('München')).toContain('Munich');
    expect(normalizeLocationSync('sf')).toEqual({ canonicalName: 'San Francisco', isCountry: false });
    expect(extractNegatedTerms('sci-fi movies without superheroes')).toContain('superhero');

    const refined = refineIntentWithLiveDictionaries({
      intent: parseNaturalLanguageIntent('Tokyo sushi', ontology),
      ontology,
      placeEntries: [{ id: 'aaaa1111aaaa41118111111111111111', name: 'Tokyo', views: 500_000, isDestination: true }],
      foodLexicon: new Set(['sushi']),
    });
    expect(refined.intent.matchedTypes[0]?.name).toBe('Restaurant');
    expect(refined.intent.locationPhrase).toBe('Tokyo');

    const dbsf = computeDbsfNormalizedScores([0.92, 0.75, 0.41]);
    expect(dbsf[0]!).toBeGreaterThan(dbsf[2]!);

    const mmr = applyTypeAwareMmr(
      [
        { id: '1', title: 'Paris', primaryType: 'city', score: 100 },
        { id: '2', title: 'Paris Metro', primaryType: 'city', score: 95 },
        { id: '3', title: 'Paris, Texas', primaryType: 'film', score: 92 },
      ],
      2,
    );
    expect(mmr.map(x => x.id)).toEqual(['1', '3']);

    let capturedBody: Record<string, unknown> | null = null;
    const geo = createGeoClient({
      relayUrl: 'https://relay.geobrowser.io',
      fetch: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ query: 'tokyo', spaceId: null, results: [] }), { status: 200 });
      }) as typeof fetch,
    });
    await geo.search({
      query: 'tokyo',
      mode: 'auto',
      spaceIds: ['188e877b939f4e0aa7b3575ff8e7235d', 'df65f46b97974cc0a43390a65a4351d9'],
      hydrate: 'card',
      rerank: 'auto',
    });
    expect(capturedBody).toMatchObject({
      query: 'tokyo',
      mode: 'hybrid',
      spaceIds: ['188e877b939f4e0aa7b3575ff8e7235d', 'df65f46b97974cc0a43390a65a4351d9'],
      hydrate: 'card',
      rerank: 'auto',
    });
  });

  test('unified LiveOntologyGraph (1-RTT GET /v1/ontology), ascending typeIds[], cross-lingual & coherent compare', async () => {
    const orgId = 'ffffffff111141118111111111111111';
    const companyId = '22222222111141118111111111111111';
    const nonprofitId = 'aaaaaaaa111141118111111111111111';
    const popPropId = 'cc4d224a675544f0b4981577167d48f1';
    const internalTypeId = '99999999111141118111111111111111';

    let ontologyGetCount = 0;
    const mockSchema = {
      spaceId: '666b6cf365e248329359cb7393cca449',
      types: [
        { id: orgId, name: 'Organization', properties: [] },
        { id: companyId, name: 'Company', subtypeOf: [orgId], properties: [] },
        { id: nonprofitId, name: 'Nonprofit', subtypeOf: [orgId], properties: [] },
        { id: internalTypeId, name: 'UI Block', shouldIndex: false, properties: [] },
      ],
      properties: [{ id: popPropId, name: 'Population', valueType: 'Number', targetTypes: [] }],
      subtypeEdges: [
        { subtypeId: companyId, supertypeId: orgId },
        { subtypeId: nonprofitId, supertypeId: orgId },
      ],
      nonIndexedTypeIds: [internalTypeId],
    };

    try {
      const graph = await warmLiveOntologyGraph({
        force: true,
        relayOrigin: 'https://relay.example.test',
        fetchImpl: (async url => {
          if (String(url).includes('/v1/spaces?')) {
            return new Response(JSON.stringify({ spaces: [] }), { status: 200 });
          }
          expect(String(url)).toBe('https://relay.example.test/v1/ontology');
          ontologyGetCount++;
          return new Response(JSON.stringify(mockSchema), { status: 200 });
        }) as typeof fetch,
      });
      expect(ontologyGetCount).toBe(1);
      expect(graph).not.toBeNull();
      expect(isSubtypeOrSame(graph, nonprofitId, orgId)).toBe(true);
      expect(lookupOntologyPropertyId(graph, 'population')).toBe(popPropId);
      expect(graph!.nonIndexedTypeIds.has(internalTypeId)).toBe(true);

      // Must be strictly ascending for GeoDB `wire/search.zig:typesAscending`
      const expanded = expandTypeIdsWithSubtypes(graph, [orgId], 16);
      expect(expanded).toEqual([companyId, nonprofitId, orgId]);

      const reconciled = reconcileTypesWithLiveOntology({
        preferredTypes: [],
        qualifierTokens: ['organizations', 'climate'],
        ontology,
        liveGraph: buildLiveOntologyGraphFromSchema(mockSchema),
      });
      expect(reconciled[0]?.id).toBe(orgId);
      // Umbrella supertype (`Organization`) expands on wire when complete (`<= max`), skips truncated pushdown when `> max`, and concrete app-backed leaf (`Film`) stays len=1!
      expect(expandPushdownTypeIds(graph, reconciled, 8)).toEqual([companyId, nonprofitId, orgId]);
      expect(expandPushdownTypeIds(graph, reconciled, 2)).toEqual([]);
      const filmType = ontology.typesByPhrase.get('film')![0]!;
      expect(expandPushdownTypeIds(graph, [filmType], 8)).toEqual([filmType.id]);

      // Q020 fix: "Van Gogh famous paintings" -> 0ms creatorPhrase + CONTAINS (not exact `= "Van Gogh"`)
      const artSeed: OntologySeed = {
        ...SAMPLE_SEED,
        types: [...SAMPLE_SEED.types, { id: '55555555555545558555555555555555', name: 'Artwork', label: 'Artwork' }],
        propIds: { ...SAMPLE_SEED.propIds, creator: 'e200041dba1a4ca7b28497fe22d8e234' },
      };
      const artOnt = buildDynamicOntologyIndex(artSeed);
      const vgIntent = parseNaturalLanguageIntent('Van Gogh famous paintings', artOnt);
      expect(vgIntent.creatorPhrase).toBe('Van Gogh');
      const vgPlans = compileSearchIntentToGql({
        intent: vgIntent,
        ontology: artOnt,
        targetType: vgIntent.matchedTypes[0]!,
        projectedProps: [SYS.Name],
        creatorProps: resolveCreatorEdgeIds({
          creatorVerb: vgIntent.creatorVerb,
          targetType: vgIntent.matchedTypes[0],
          ontology: artOnt,
        }),
      });
      expect(vgPlans[0]?.query).toContain('CONTAINS toLower($p0)');

      // Q104 fix: "Shinjuku" expands to exact `.pv`-seekable `("Shinjuku" OR "Shinjuku-ku")`
      expect(expandLocationAdminVariants('Shinjuku')).toEqual(['Shinjuku', 'Shinjuku-ku']);
      const shinjukuIntent = parseNaturalLanguageIntent('bars in Shinjuku', ontology);
      const shinjukuPlans = compileSearchIntentToGql({
        intent: { ...shinjukuIntent, locationPhrase: 'Shinjuku' },
        ontology,
        targetType: ontology.typesByPhrase.get('restaurant')![0]!,
        projectedProps: [SYS.Name],
      });
      expect(shinjukuPlans[0]?.query).toContain('OR p.`a126ca530c8e48d5b88882c734c38935` = $p1');

      expect(normalizeCrossLingualQuery('restaurantes en Madrid')).toBe('restaurants in Madrid');
      expect(normalizeCrossLingualQuery('東京のラーメン')).toBe('Tokyo ramen');
      expect(hasSportLeagueConflict('NBA teams in Texas', 'MLB baseball team in Texas')).toBe(true);
      expect(hasSportLeagueConflict('NBA teams in Texas', 'NBA basketball team in San Antonio')).toBe(false);

      const pair = selectCoherentComparePair(
        [
          { name: 'Inception', score: 320, typeIds: [companyId] },
          { name: 'Interstellar', score: 310, typeIds: ['22222222222242228222222222222222'] },
          { name: 'Inception', score: 295, typeIds: ['22222222222242228222222222222222'] },
        ],
        ['inception', 'interstellar'],
        graph,
      );
      expect(pair).toEqual([2, 1]);

      // Verify root `geo.ontology()` + `geo.search()` ascending typeIds[]
      let seenSearchTypes: string[] = [];
      const geo = createGeoClient({
        relayUrl: 'https://relay.example.test',
        fetch: (async (url, init) => {
          if (String(url).endsWith('/v1/ontology')) {
            return new Response(JSON.stringify(mockSchema), { status: 200 });
          }
          const body = JSON.parse(String(init?.body ?? '{}')) as { typeIds?: string[] };
          seenSearchTypes = body.typeIds ?? [];
          return new Response(JSON.stringify({ query: 'orgs', spaceId: null, results: [] }), { status: 200 });
        }) as typeof fetch,
      });
      const ontSchema = await geo.ontology();
      expect(ontSchema.subtypeEdges?.length).toBe(2);
      await geo.search({
        query: 'orgs',
        typeIds: [orgId, companyId, nonprofitId, companyId],
      });
      expect(seenSearchTypes).toEqual([companyId, nonprofitId, orgId]);

      // Verify 503 `ResourceExhausted` on typed multi-shard search self-heals to untyped retry
      // and NEVER trips `authBreaker` even across 5 consecutive typed 503s!
      const breaker = new CircuitBreaker({ failureThreshold: 4, cooldownMs: 60_000 });
      let searchCalls = 0;
      for (let i = 0; i < 5; i++) {
        const retriedHits = await queryRelaySemanticSearch({
          query: 'Leading AI research companies',
          mode: 'hybrid',
          spaceIds: ['188e877b939f4e0aa7b3575ff8e7235d'],
          typeId: companyId,
          relayToken: 'test-token',
          authBreaker: breaker,
          fetchImpl: (async (_url, init) => {
            searchCalls++;
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { typeId?: string };
            if (parsed.typeId) {
              return new Response(JSON.stringify({ error: { category: 'ResourceExhausted' } }), { status: 503 });
            }
            return new Response(
              JSON.stringify({
                results: [
                  {
                    id: 'aaaa1111222243338444555566667777',
                    spaceId: '188e877b939f4e0aa7b3575ff8e7235d',
                    name: 'Anthropic',
                    typeIds: [companyId],
                    typeNames: ['Company'],
                    score: 0.032,
                  },
                ],
              }),
              { status: 200 },
            );
          }) as typeof fetch,
        });
        expect(retriedHits[0]?.name).toBe('Anthropic');
      }
      expect(searchCalls).toBe(10);
      expect(breaker.state).toBe('closed');

      // Concatenated particle & phonetic normalization ("vangough" -> "van gogh") + C++ / C# token preservation
      expect(normalizeCrossLingualQuery('vangough')).toBe('van gogh');
      expect(normalizeCrossLingualQuery('vangough paintings')).toBe('van gogh paintings');
      expect(tokenize('c++')).toEqual(['c++']);
      expect(tokenize('C# vs F#')).toEqual(['c#', 'vs', 'f#']);

      // Direct api.voyageai.com rerank model normalization ("voyage-rerank-2.5-lite" -> "rerank-2.5-lite")
      let capturedRerankModel = '';
      await rerankCandidatesWithVoyage({
        query: 'cozy sci-fi books',
        candidates: [
          { id: '1', name: 'Dune', primaryType: 'Book', description: 'Desert epic', score: 10 },
          { id: '2', name: 'Wayfarers', primaryType: 'Book', description: 'Cozy crew', score: 9 },
        ],
        apiKey: 'pa-test',
        fetchImpl: (async (_url, init) => {
          capturedRerankModel = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '';
          return new Response(
            JSON.stringify({
              data: [
                { index: 1, relevance_score: 0.8 },
                { index: 0, relevance_score: 0.4 },
              ],
            }),
            { status: 200 },
          );
        }) as typeof fetch,
      });
      expect(capturedRerankModel).toBe('rerank-2.5-lite');

      // Gazetteer guards: never turn "Paris, Texas", "capital of Japan", or "st. john" into Restaurant queries
      const poisonedFood = new Set(['texas', 'japan', 'john', 'sushi']);
      const placeList = [
        { id: 'p1', name: 'Paris', views: 500_000, isDestination: true, isCountry: false },
        { id: 'p2', name: 'Capital', views: 10_000, isDestination: false, isCountry: false },
        { id: 'p3', name: 'St', views: 5_000, isDestination: false, isCountry: false },
      ];
      for (const safeQ of ['Paris, Texas', 'capital of Japan', 'st. john']) {
        const baseI = parseNaturalLanguageIntent(safeQ, ontology);
        const ref = refineIntentWithLiveDictionaries({
          intent: baseI,
          ontology,
          placeEntries: placeList,
          foodLexicon: poisonedFood,
        });
        expect(ref.intent.matchedTypes).toEqual([]);
      }
    } finally {
      setCachedLiveOntologyGraphForTests(null);
    }
  });

  test('DR-214 OntologySnapshot v2: aliases, subpropertyEdges, inverseEdges, units, typeRoutes & rigid-sortal MMR', () => {
    const ontology = buildDynamicOntologyIndex(SAMPLE_SEED);
    const gpuTypeId = '77777777777747778777777777777777';
    const hwSpaceId = 'f383499faaaa4bbb8cccddddeeeeffff';
    const locPropId = '8b41c244fa6a40df966e2ab08dc01b1b';
    const hqPropId = '367464b3a47d497682f1cc1e14571f63';
    const formedPropId = '7629dc152f8e4b49990e305d6a122dd9';
    const capPropId = '698a87061eb746baa36af1daa13c2fc1';
    const capOfPropId = '66503b2116034f26930150c26adc9786';

    const graph = buildLiveOntologyGraphFromSchema({
      spaceId: '666b6cf365e248329359cb7393cca449',
      versionId: 'a'.repeat(64),
      types: [
        {
          id: gpuTypeId,
          name: 'AIHardware',
          aliases: ['GPU', 'GPUs', 'ML accelerator'],
          properties: [],
        },
      ],
      properties: [
        { id: locPropId, name: 'Located in', aliases: ['based in'], valueType: 'Reference', targetTypes: [] },
        { id: hqPropId, name: 'Headquarters', valueType: 'Reference', targetTypes: [] },
        { id: formedPropId, name: 'Location of formation', valueType: 'Reference', targetTypes: [] },
      ],
      subtypeEdges: [],
      subpropertyEdges: [
        { subpropertyId: hqPropId, superpropertyId: locPropId },
        { subpropertyId: formedPropId, superpropertyId: locPropId },
      ],
      equivalentPropertyEdges: [],
      inverseEdges: [{ propertyId: capPropId, inverseId: capOfPropId }],
      units: [
        {
          id: '99999999999949998999999999999999',
          name: 'billion USD',
          dimensionId: '88888888888848888888888888888888',
          dimensionName: 'Currency',
          scale: 1_000_000_000,
          offset: 0,
        },
      ],
      typeRoutes: [{ typeId: gpuTypeId, spaceIds: [hwSpaceId] }],
    });

    expect(graph.versionId).toBe('a'.repeat(64));
    expect(getSubpropertyClosure(graph, locPropId)).toEqual([locPropId, hqPropId, formedPropId]);
    expect(getInversePropertyId(graph, capPropId)).toBe(capOfPropId);
    expect(getInversePropertyId(graph, capOfPropId)).toBe(capPropId);
    expect(lookupOntologyPropertyId(graph, 'based in')).toBe(locPropId);
    expect(convertUnitToSi(graph, 2.5, 'billion USD')?.value).toBe(2_500_000_000);

    // 3-char acronym `GPUs` resolves via `sys.Alias` and inherits `Geo` Root `typeRoutes`!
    const reconciled = reconcileTypesWithLiveOntology({
      preferredTypes: [],
      qualifierTokens: ['gpus', 'machine', 'learning'],
      ontology,
      liveGraph: graph,
    });
    expect(reconciled[0]?.id).toBe(gpuTypeId);
    expect(reconciled[0]?.primarySpaceIds[0]).toBe(hwSpaceId);

    // Rigid-sortal MMR promotes distinct rigid sortals (`Person` vs `Country`) over 5 `Person` homonyms!
    const mmr = applyTypeAwareMmr(
      [
        { score: 100, primaryType: 'Person', title: 'Michael I. Jordan' },
        { score: 94, primaryType: 'Athlete', title: 'Michael Jordan' },
        { score: 92, primaryType: 'Person', title: 'Jordan Noone' },
        { score: 88, primaryType: 'Country', title: 'Jordan' },
      ],
      3,
    );
    expect(mmr[0]?.title).toBe('Michael I. Jordan');
    expect(mmr.slice(0, 3).some(x => x.primaryType === 'Country')).toBe(true);
  });

  test('factoid painting verbs, subproperty multi-edge compilation, and NBA vs American football disambiguation', () => {
    // 1) "who painted The Starry Night" preserves "The Starry Night" and sets subjectTypeHint: "artwork"
    const ir = compileQueryToIr(
      'who painted The Starry Night',
      parseNaturalLanguageIntent('who painted The Starry Night', ontology),
      ontology,
    );
    expect(ir.intent).toBe('factoid');
    expect(ir.factoid).toEqual({
      anchor: 'The Starry Night',
      relation: 'creator',
      answerTypeHint: 'Person',
      subjectTypeHint: 'artwork',
    });

    const creatorProp = ontology.propIds.creator!;
    const artistProp = 'bbbb7777bbbb47778777777777777777';
    const liveGraph = buildLiveOntologyGraphFromSchema({
      spaceId: '666b6cf365e248329359cb7393cca449',
      types: [],
      properties: [
        { id: creatorProp, name: 'Creator', valueType: 'Reference', targetTypes: [] },
        { id: artistProp, name: 'Artist', valueType: 'Reference', targetTypes: [] },
      ],
      subpropertyEdges: [{ subpropertyId: artistProp, superpropertyId: creatorProp }],
    });
    const personType = ontology.typesByPhrase.get('person')?.[0] ?? [...ontology.typesById.values()][0]!;
    const plans = compileFactoidToGql({
      factoid: ir.factoid!,
      ontology,
      answerType: personType,
      liveOntology: liveGraph,
      useMultiPropEdge: true,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]!.query).toContain(`\`${creatorProp}\``);
    expect(plans[0]!.query).toContain(`\`${artistProp}\``);
    expect(Object.values(plans[0]!.params)).toContain('The Starry Night');
    expect(Object.values(plans[0]!.params)).toContain('Starry Night');

    // 2) "Dallas Cowboys" ("American football team...") conflicts with "NBA teams in Texas" even without acronym "NFL"
    expect(
      hasSportLeagueConflict(
        'NBA teams in Texas',
        'Dallas Cowboys American football team based in the Dallas–Fort Worth metroplex',
      ),
    ).toBe(true);
    expect(
      hasSportLeagueConflict(
        'NBA teams in Texas',
        'Dallas Mavericks American professional basketball team based in Dallas, Texas',
      ),
    ).toBe(false);
  });

  test('regression guards: curated primarySpaceIds beat live typeRoutes, multi-chunk BM25 normalizes & enriches cards, entity_lookup skips cross-encoder, and food MMR diversifies', async () => {
    // 1) Curated app-backed types must keep their primarySpaceIds[0], reject unrelated canonical hubs,
    //    and still append dedicated leaf subspaces from live typeRoutes after primarySpaceIds[0]
    const filmType = ontology.typesByPhrase.get('film')?.[0];
    const restType = ontology.typesByPhrase.get('restaurant')?.[0];
    expect(filmType).toBeDefined();
    expect(restType).toBeDefined();
    const unrelatedHub = restType!.primarySpaceIds[0]!;
    const leafSubspace = 'd68071c3085342eda21d5eaccf788acf';
    const noisyLiveGraph = buildLiveOntologyGraphFromSchema({
      spaceId: '666b6cf365e248329359cb7393cca449',
      types: [{ id: filmType!.id, name: 'Film' }],
      properties: [],
      typeRoutes: [{ typeId: filmType!.id, spaceIds: [unrelatedHub, leafSubspace] }],
    });
    const reconciled = reconcileTypesWithLiveOntology({
      preferredTypes: [filmType!],
      qualifierTokens: [],
      ontology,
      liveGraph: noisyLiveGraph,
    });
    expect(reconciled[0]?.primarySpaceIds[0]).toBe(filmType!.primarySpaceIds[0]);
    expect(reconciled[0]?.primarySpaceIds).not.toContain(unrelatedHub);
    expect(reconciled[0]?.primarySpaceIds).toContain(leafSubspace);

    // 2) Multi-chunk BM25 normalizes incomparable per-chunk IDF scales, keeps Chunk 2 hits, and merges richer card metadata
    const sharedId = 'aaaa1111aaaa41118111111111111111';
    const chunk0HitId = 'bbbb2222bbbb42228222222222222222';
    const chunk1HitId = 'cccc3333cccc43338333333333333333';
    const spaces24 = Array.from(
      { length: 34 },
      (_, i) => `${(i + 1).toString(16).padStart(8, '0')}111141118111111111111111`,
    );
    let callNum = 0;
    const bm25Merged = await queryRelaySemanticSearch({
      query: 'Chicago',
      mode: 'bm25',
      spaceIds: spaces24,
      limit: 3,
      relayToken: 'test-token',
      fetchImpl: (async () => {
        callNum++;
        if (callNum === 1) {
          return new Response(
            JSON.stringify({
              results: [
                // Empty stub in Chunk 0
                { id: sharedId, spaceId: spaces24[0], spaceName: 'Dining', name: 'Chicago', score: 174 },
                { id: chunk0HitId, spaceId: spaces24[2], spaceName: 'Places', name: 'Chicago Loop', score: 94 },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              // Rich card for the SAME entity in Chunk 1 + inflated-IDF small-corpus hit
              {
                id: sharedId,
                spaceId: spaces24[1],
                spaceName: 'Places',
                name: 'Chicago',
                description: 'Largest city in Illinois.',
                imageUrl: 'https://f.geobrowser.io/chicago',
                typeIds: ['11111111111141118111111111111111'],
                typeNames: ['City'],
                popularity: 21_906_400,
                score: 391,
              },
              {
                id: chunk1HitId,
                spaceId: spaces24[3],
                spaceName: 'Architecture',
                name: 'Chicago Building',
                description: 'Historic office building.',
                score: 200,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(bm25Merged[0]?.id).toBe(sharedId);
    expect(bm25Merged[0]?.popularity).toBe(21_906_400);
    expect(bm25Merged[0]?.description).toContain('Illinois');
    expect(bm25Merged.some(h => h.id === chunk1HitId)).toBe(true);
    expect(bm25Merged.some(h => h.id === chunk0HitId)).toBe(true);

    // 3) Typed hybrid 0-hit 200 OK self-heals via one untyped retry
    let hybridCalls = 0;
    const healed = await queryRelaySemanticSearch({
      query: 'Peaceful island vacation destinations',
      mode: 'hybrid',
      spaceIds: [spaces24[0]!],
      typeId: filmType!.id,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        hybridCalls++;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { typeId?: string };
        if (parsed.typeId) {
          return new Response(JSON.stringify({ results: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            results: [{ id: chunk0HitId, spaceId: spaces24[0], name: 'Gili Islands', score: 0.031 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(hybridCalls).toBe(2);
    expect(healed[0]?.name).toBe('Gili Islands');

    // 4) entity_lookup must never trigger cross-encoder reranking even with flat top-5 scores
    expect(
      shouldTriggerCrossEncoderRerank({
        query: 'Chicago',
        executionPlan: 'entity_lookup',
        hasSoftQualifiers: false,
        hasNegation: false,
        topScores: [210, 208, 206, 205, 204],
        elapsedMs: 180,
      }),
    ).toBe(false);

    // 5) Rigid-sortal MMR groups Ingredient + Recipe under `food` so Company/Work senses surface on "Apple"
    const appleMmr = applyTypeAwareMmr(
      [
        { score: 120, primaryType: 'Company', title: 'Apple' },
        { score: 112, primaryType: 'Ingredient', title: 'Cooking Apples' },
        { score: 110, primaryType: 'Recipe', title: 'Apple Pie' },
        { score: 108, primaryType: 'Recipe', title: 'Apple cake' },
        { score: 96, primaryType: 'Place', title: 'Apple Park' },
      ],
      3,
    );
    expect(appleMmr[0]?.title).toBe('Apple');
    expect(appleMmr.slice(0, 3).some(x => x.title === 'Apple Park')).toBe(true);
  });

  test('generalized ontology DAG sortals and schema-driven lookup space ranking (zero LLMs)', () => {
    const astroRoot = 'a5700000111141118111111111111111';
    const planetId = 'a5700001222242228222222222222222';
    const starId = 'a5700002333343338333333333333333';
    const elemId = 'c4e00003444444448444444444444444';
    const entityId = 'e0000000555545558555555555555555';
    const spA = '11111111111141118111111111111111';
    const spB = '22222222222242228222222222222222';
    const spC = '33333333333343338333333333333333';

    const dagGraph = buildLiveOntologyGraphFromSchema({
      spaceId: '666b6cf365e248329359cb7393cca449',
      types: [
        { id: entityId, name: 'Entity' },
        { id: astroRoot, name: 'Astronomical Object' },
        { id: planetId, name: 'Planet' },
        { id: starId, name: 'Star' },
        { id: elemId, name: 'Chemical Element' },
      ],
      properties: [],
      subtypeEdges: [
        { subtypeId: astroRoot, supertypeId: entityId },
        { subtypeId: planetId, supertypeId: astroRoot },
        { subtypeId: starId, supertypeId: astroRoot },
        { subtypeId: elemId, supertypeId: entityId },
      ],
      typeRoutes: [
        { typeId: planetId, spaceIds: [spB] },
        { typeId: starId, spaceIds: [spB] },
        { typeId: astroRoot, spaceIds: [spB] },
        { typeId: elemId, spaceIds: [spC] },
        { typeId: entityId, spaceIds: [spA] },
      ],
    });

    expect(resolveOntologySortalRoot(planetId, 'Planet', dagGraph)).toBe(astroRoot);
    expect(resolveOntologySortalRoot(starId, 'Star', dagGraph)).toBe(astroRoot);
    expect(resolveOntologySortalRoot(elemId, 'Chemical Element', dagGraph)).toBe(elemId);

    const mercuryMmr = applyTypeAwareMmr(
      [
        { score: 100, primaryType: 'Planet', primaryTypeId: planetId, title: 'Mercury' },
        { score: 95, primaryType: 'Star', primaryTypeId: starId, title: 'Mercury Star' },
        { score: 92, primaryType: 'Planet', primaryTypeId: planetId, title: 'Mercury Exoplanet' },
        { score: 86, primaryType: 'Chemical Element', primaryTypeId: elemId, title: 'Mercury (element)' },
      ],
      3,
      0.68,
      dagGraph,
    );
    expect(mercuryMmr[0]?.title).toBe('Mercury');
    expect(mercuryMmr.slice(0, 3).some(x => x.title === 'Mercury (element)')).toBe(true);
    expect(selectTopOntologyRoutedSpaces(dagGraph, [spA], 4)).toEqual([spB, spC]);
  });

  test('computeCalibratedStaticPrior damps thin view spikes, isSentenceLikeHeadline detects claims, and similarToEntityId posts seed id', async () => {
    const richEntity = computeCalibratedStaticPrior({
      authorityViews: 500_000,
      description: 'American multinational technology company headquartered in Cupertino, California.',
      imageUrl: 'https://f.geobrowser.io/apple',
      types: [{ id: '1', name: 'Company' }],
      isCurated: true,
    });
    const thinSpike = computeCalibratedStaticPrior({
      authorityViews: 8_700_000,
      description: '',
      imageUrl: '',
      types: [],
      isCurated: false,
    });
    expect(richEntity.authorityDampFactor).toBe(1.0);
    expect(thinSpike.authorityDampFactor).toBeLessThan(0.45);
    expect(richEntity.staticPrior).toBeGreaterThan(thinSpike.staticPrior);

    // Sentence-case headlines & Claims detected structurally without breaking Title-Case entities
    expect(isSentenceLikeHeadline('Chicago mayor demands data center moratorium after community backlash')).toBe(true);
    expect(isSentenceLikeHeadline('Some Claim', [{ name: 'Claim' }])).toBe(true);
    expect(isSentenceLikeHeadline('Toyota Technological Institute at Chicago')).toBe(false);
    expect(isSentenceLikeHeadline('The Lord of the Rings: The Fellowship of the Ring')).toBe(false);
    expect(isSentenceLikeHeadline('Star Wars: Episode V - The Empire Strikes Back')).toBe(false);

    // queryRelaySemanticSearch forwards similarToEntityId cleanly even with empty query
    let capturedBody: Record<string, unknown> = {};
    const seedId = '33333333333343338333333333333333';
    const spaceId = '11111111111141118111111111111111';
    const simHits = await queryRelaySemanticSearch({
      query: '',
      mode: 'vector',
      similarToEntityId: seedId,
      spaceIds: [spaceId],
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            results: [{ id: '44444444444444448444444444444444', spaceId, name: 'Arrival', score: 0.88 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(capturedBody.similarToEntityId).toBe(seedId);
    expect(simHits[0]?.name).toBe('Arrival');

    // queryRelaySemanticSearch supports unscoped global search (omitting spaceIds on the wire)
    let unscopedBody: Record<string, unknown> = {};
    const unscopedHits = await queryRelaySemanticSearch({
      query: 'Los Angeles restaurants',
      mode: 'bm25',
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        unscopedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '55555555555545558555555555555555',
                spaceId,
                spaceIds: [spaceId, '22222222222242228222222222222222'],
                spaceName: 'Dining',
                spaceNames: ['Dining', 'Los Angeles'],
                name: 'Bestia',
                imageUrl: 'https://f.geobrowser.io/abc',
                popularity: 120000,
                score: 42.5,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect('spaceIds' in unscopedBody).toBe(false);
    expect(unscopedHits[0]?.space).toBe(spaceId);
    expect(unscopedHits[0]?.spaceIds).toEqual([spaceId, '22222222222242228222222222222222']);
    expect(unscopedHits[0]?.spaceName).toBe('Dining');
    expect(unscopedHits[0]?.spaceNames).toEqual(['Dining', 'Los Angeles']);
    expect(unscopedHits[0]?.imageUrl).toBe('https://f.geobrowser.io/abc');
  });

  test('chi global index upgrades: spaceCount prior, matchesAnySpace, parallel unscoped hybrid, and smartSearch', async () => {
    resetRelaySearchCircuitBreaker();
    const drinksSpace = '00c29b6e000040008000000000000001';
    const placesSpace = '84a679ce000040008000000000000002';
    const diningSpace = 'f3dc11af000040008000000000000003';
    const cityTypeId = '01b05333941a4b00bc78fac5a15b467d';

    // 1. spaceCount boosts canonical cross-space entities even with 0 Wikipedia views
    const stubPrior = computeCalibratedStaticPrior({ authorityViews: 0, spaceCount: 1 });
    const multiSpacePrior = computeCalibratedStaticPrior({
      authorityViews: 0,
      spaceCount: 32,
      description: 'Capital of Japan and the most populous metropolitan area in the world.',
      imageUrl: 'https://f.geobrowser.io/tokyo',
      types: [{ id: cityTypeId, name: 'City' }],
    });
    expect(multiSpacePrior.staticPrior).toBeGreaterThan(stubPrior.staticPrior + 0.55);

    // 2. matchesAnySpace checks ALL touching spaceIds (not just the alphabetically smallest UUID)
    expect(matchesAnySpace({ space: drinksSpace, spaceIds: [drinksSpace, placesSpace] }, new Set([placesSpace]))).toBe(
      true,
    );
    expect(matchesAnySpace({ space: drinksSpace, spaceIds: [drinksSpace] }, new Set([placesSpace]))).toBe(false);

    // 3. queryRelaySemanticSearch parallel unscoped hybrid + suppressHeadlines
    const sentModes: Array<{ mode: unknown; hasSpaces: boolean }> = [];
    const hybridHits = await queryRelaySemanticSearch({
      query: 'Tokyo',
      mode: 'hybrid',
      spaceIds: [],
      vectorSpaceIds: [placesSpace, diningSpace],
      suppressHeadlines: true,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentModes.push({ mode: body.mode, hasSpaces: Array.isArray(body.spaceIds) });
        if (body.mode === 'bm25') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace],
                  name: 'Tokyo officials announced a new municipal policy affecting neighborhood transit fares across eastern districts',
                  typeIds: ['96f859efa1ca4b229372c86ad58b694b'],
                  typeNames: ['Claim'],
                  score: 80,
                },
                {
                  id: 'bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace, placesSpace],
                  spaceNames: ['Drinks', 'Places'],
                  name: 'Tokyo',
                  description: 'Capital city of Japan.',
                  imageUrl: 'https://f.geobrowser.io/tokyo',
                  typeIds: [cityTypeId],
                  typeNames: ['City'],
                  popularity: 26_000_000,
                  score: 75,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb',
                spaceId: placesSpace,
                spaceIds: [placesSpace],
                spaceName: 'Places',
                name: 'Tokyo',
                score: 0.12,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(sentModes).toContainEqual({ mode: 'bm25', hasSpaces: false });
    expect(sentModes).toContainEqual({ mode: 'vector', hasSpaces: true });
    expect(hybridHits[0]?.name).toBe('Tokyo');
    expect(hybridHits[0]?.matchedLegs).toBe(3);
    expect(hybridHits[0]?.spaceIds).toEqual([drinksSpace, placesSpace]);

    // 4. buildOntologyIndexFromLiveGraph + smartSearch (zero Tables, zero LLMs)
    const graph = buildLiveOntologyGraph({
      types: [{ id: cityTypeId, name: 'City', spaceIds: [placesSpace] }],
      subtypeEdges: [],
      properties: [],
    });
    const derived = buildOntologyIndexFromLiveGraph(graph);
    expect(derived.typesById.get(cityTypeId)?.name).toBe('City');

    const smart = await smartSearch({
      query: 'Tokyo',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body.mode === 'hybrid' || body.mode === 'bm25' || body.mode === 'typeahead') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 'cccccccccccc4ccc8ccccccccccccccc',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace],
                  name: 'Tokyo',
                  typeIds: [cityTypeId],
                  typeNames: ['City'],
                  popularity: 0,
                  score: 42,
                },
                {
                  id: 'bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace, placesSpace],
                  spaceNames: ['Drinks', 'Places'],
                  name: 'Tokyo',
                  description: 'Capital of Japan and major global metropolis.',
                  imageUrl: 'https://f.geobrowser.io/tokyo',
                  typeIds: [cityTypeId],
                  typeNames: ['City'],
                  popularity: 26_000_000,
                  score: 40,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    // Canonical 2-space rich Tokyo (pop=26M) MUST beat the undescribed 1-space stub (pop=0)!
    expect(smart.results[0]?.id).toBe('bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb');
    expect(smart.results[0]?.spaceIds).toEqual([drinksSpace, placesSpace]);

    // 5. Tightened declarative-verb headline detector ("OpenAI's GPT-5.5 is available through the API")
    expect(isSentenceLikeHeadline("OpenAI's GPT-5.5 is available through the API")).toBe(true);
    expect(isSentenceLikeHeadline('The Lord of the Rings: The Fellowship of the Ring')).toBe(false);

    // 6. Strict type separation, facet location verification, distinctive name match & server rerank
    const restTypeId = '11111111111141118111111111111111';
    const hotelTypeId = '22222222222242228222222222222222';
    const richGraph = buildLiveOntologyGraph({
      types: [
        { id: cityTypeId, name: 'City', spaceIds: [placesSpace] },
        { id: restTypeId, name: 'Restaurant', spaceIds: [drinksSpace] },
        { id: hotelTypeId, name: 'Hotel', spaceIds: [placesSpace] },
      ],
      subtypeEdges: [],
      properties: [],
    });

    const laSmart = await smartSearch({
      query: 'restaurants in Los Angeles',
      liveGraph: richGraph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body.mode === 'hybrid') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 'aaaa0000000040008000000000000001',
                  spaceId: placesSpace,
                  spaceIds: [placesSpace],
                  name: 'Los Angeles',
                  description: 'Major city in Southern California.',
                  typeIds: [cityTypeId],
                  typeNames: ['City'],
                  popularity: 50_000_000,
                  score: 0.032,
                },
                {
                  id: 'aaaa0000000040008000000000000002',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace],
                  name: 'Bestia',
                  description: 'Acclaimed Italian restaurant in the Arts District.',
                  facets: 'In: Los Angeles, California | Tags: Italian',
                  typeIds: [restTypeId],
                  typeNames: ['Restaurant'],
                  popularity: 120_000,
                  score: 0.025,
                },
                {
                  id: 'aaaa0000000040008000000000000003',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace],
                  name: 'Republique',
                  description: 'French bistro and bakery.',
                  facets: 'In: Los Angeles, California | Tags: French',
                  typeIds: [restTypeId],
                  typeNames: ['Restaurant'],
                  popularity: 95_000,
                  score: 0.024,
                },
                {
                  id: 'aaaa0000000040008000000000000004',
                  spaceId: drinksSpace,
                  spaceIds: [drinksSpace],
                  name: 'Bavel',
                  description: 'Middle Eastern restaurant.',
                  facets: 'In: Los Angeles, California | Tags: Middle Eastern',
                  typeIds: [restTypeId],
                  typeNames: ['Restaurant'],
                  popularity: 80_000,
                  score: 0.022,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    expect(laSmart.results.slice(0, 3).every(r => r.types[0]?.name === 'Restaurant')).toBe(true);

    let sentRerank = false;
    const parisSmart = await smartSearch({
      query: 'boutique hotels in Paris',
      liveGraph: richGraph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body.rerank === true) sentRerank = true;
        if (body.mode === 'hybrid') {
          return new Response(
            JSON.stringify({
              reranked: true,
              results: [
                {
                  id: 'bbbb0000000040008000000000000001',
                  spaceId: placesSpace,
                  spaceIds: [placesSpace],
                  name: 'Hotel Hassler',
                  description: 'Historic luxury hotel.',
                  facets: 'In: Rome, Italy',
                  typeIds: [hotelTypeId],
                  typeNames: ['Hotel'],
                  popularity: 500_000,
                  score: 0.03,
                  rerankScore: 0.25,
                },
                {
                  id: 'bbbb0000000040008000000000000002',
                  spaceId: placesSpace,
                  spaceIds: [placesSpace],
                  name: 'Hotel Costes',
                  description: 'Intimate boutique hotel on Rue Saint-Honore.',
                  facets: 'In: Paris, France',
                  typeIds: [hotelTypeId],
                  typeNames: ['Hotel'],
                  popularity: 180_000,
                  score: 0.024,
                  rerankScore: 0.91,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    expect(sentRerank).toBe(true);
    expect(parisSmart.waves.reranked).toBe(true);
    expect(parisSmart.results[0]?.name).toBe('Hotel Costes');
  });

  test('generalized NL coverage: leading/trailing places, demonyms, exact year, hard negation, year separation & entity+loc', async () => {
    const cityTypeId = '77777777777747778777777777777777';
    const restTypeId = '11111111111141118111111111111111';
    const filmTypeId = '22222222222242228222222222222222';
    const hotelTypeId = '33333333333343338333333333333333';
    const placesSpace = '84a679ce188f061ac9a92380bac2bab5';
    const diningSpace = '188e877b939f4e0aa7b3575ff8e7235d';
    const filmSpace = 'dd18e3f62b4e4ba19bd038b7ef80bf0a';

    const graph = buildLiveOntologyGraph({
      types: [
        { id: cityTypeId, name: 'City', spaceIds: [placesSpace] },
        { id: restTypeId, name: 'Restaurant', spaceIds: [diningSpace] },
        { id: filmTypeId, name: 'Film', spaceIds: [filmSpace] },
        { id: hotelTypeId, name: 'Hotel', spaceIds: [placesSpace] },
      ],
      subtypeEdges: [],
      properties: [],
    });
    const ont = buildOntologyIndexFromLiveGraph(graph);

    // 1. Leading/trailing known places, proper-noun guards, demonyms, continents, and exact year
    expect(parseNaturalLanguageIntent('Tokyo ramen', ont).locationPhrase).toBe('Tokyo');
    expect(parseNaturalLanguageIntent('Paris boutique hotels', ont).locationPhrase).toBe('Paris');
    expect(parseNaturalLanguageIntent('Bestia Los Angeles', ont).locationPhrase).toBe('Los Angeles');
    expect(parseNaturalLanguageIntent('New York Times', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('Chicago Bulls', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('Paris, Texas', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('AC Milan', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('La La Land', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('European cities', ont).locationPhrase).toBe('Europe');
    expect(parseNaturalLanguageIntent('Japanese horror films', ont)).toMatchObject({
      locationPhrase: 'Japan',
      isOriginLocation: true,
    });
    // Culinary demonyms stay cuisine modifiers rather than country locations!
    expect(parseNaturalLanguageIntent('French restaurants', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('films from 1994', ont).yearRange).toEqual({ min: 1994, max: 1994 });
    expect(parseNaturalLanguageIntent('1994 films', ont).yearRange).toEqual({ min: 1994, max: 1994 });

    // 2. Breaking news / emoji / Geo Claim type ID damping
    expect(isSentenceLikeHeadline('BREAKING 🔥: OpenAI is rolling out a new update')).toBe(true);
    expect(isSentenceLikeHeadline('Short Claim', [{ id: 'd6f0506def324d8e9de4976b986e78ec', name: 'Statement' }])).toBe(
      true,
    );

    // 3. Hard negation filtering ("action movies without superheroes")
    const noHeroRes = await smartSearch({
      query: 'action movies without superheroes',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '10000000000040008000000000000001',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'The Avengers',
                description: 'Marvel superhero action film.',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 90_000_000,
                score: 0.04,
              },
              {
                id: '10000000000040008000000000000002',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'Mad Max: Fury Road',
                description: 'Post-apocalyptic action film directed by George Miller.',
                facets: 'Year: 2015 | Tags: Action',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 12_000_000,
                score: 0.025,
              },
              {
                id: '10000000000040008000000000000003',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'Die Hard',
                description: 'Classic action thriller in a Los Angeles skyscraper.',
                facets: 'Year: 1988 | Tags: Action',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 10_000_000,
                score: 0.024,
              },
              {
                id: '10000000000040008000000000000004',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'John Wick',
                description: 'Neo-noir action thriller.',
                facets: 'Year: 2014 | Tags: Action',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 9_000_000,
                score: 0.023,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(noHeroRes.results.slice(0, 3).map(r => r.name)).not.toContain('The Avengers');

    // 4. Deterministic temporal / year-range separation using `Year: YYYY` facets
    const yearRes = await smartSearch({
      query: 'films from 1994',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '20000000000040008000000000000001',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'Oppenheimer',
                description: 'Biographical thriller film.',
                facets: 'By: Christopher Nolan | Year: 2023',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 80_000_000,
                score: 0.035,
              },
              {
                id: '20000000000040008000000000000002',
                spaceId: filmSpace,
                spaceIds: [filmSpace],
                name: 'Pulp Fiction',
                description: 'Crime film.',
                facets: 'By: Quentin Tarantino | Year: 1994',
                typeIds: [filmTypeId],
                typeNames: ['Film'],
                popularity: 20_000_000,
                score: 0.025,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(yearRes.results[0]?.name).toBe('Pulp Fiction');

    // 5. Untyped entity+location disambiguation ("Bestia Los Angeles")
    const seenQueries: string[] = [];
    const entityLocRes = await smartSearch({
      query: 'Bestia Los Angeles',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (typeof body.query === 'string') seenQueries.push(body.query);
        if (body.query === 'bestia') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: '30000000000040008000000000000001',
                  spaceId: filmSpace,
                  spaceIds: [filmSpace],
                  name: 'Bestia',
                  description: 'Chilean animated short film.',
                  facets: 'In: Chile | Year: 2021',
                  typeIds: [filmTypeId],
                  typeNames: ['Film'],
                  popularity: 500_000,
                  score: 0.035,
                },
                {
                  id: '30000000000040008000000000000002',
                  spaceId: diningSpace,
                  spaceIds: [diningSpace],
                  name: 'Bestia',
                  description: 'Italian restaurant in the Arts District.',
                  facets: 'In: Los Angeles, California | Tags: Italian',
                  typeIds: [restTypeId],
                  typeNames: ['Restaurant'],
                  popularity: 120_000,
                  score: 0.028,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '30000000000040008000000000000003',
                spaceId: placesSpace,
                spaceIds: [placesSpace],
                name: 'Los Angeles',
                description: 'Major city in California.',
                typeIds: [cityTypeId],
                typeNames: ['City'],
                popularity: 50_000_000,
                score: 0.04,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(seenQueries).toContain('bestia');
    expect(entityLocRes.results[0]?.id).toBe('30000000000040008000000000000002');

    // 6. Compare guard ("Tokyo vs Kyoto"), culinary-venue inference ("Austin tacos"),
    //    conflicting `In:` facet rejection ("Eat Tokyo" in London), and Space-entity demotion ("Paris")
    expect(parseNaturalLanguageIntent('Tokyo vs Kyoto', ont).locationPhrase).toBeNull();
    expect(parseNaturalLanguageIntent('Austin tacos', ont)).toMatchObject({
      locationPhrase: 'Austin',
      matchedTypes: [{ name: 'Restaurant' }],
    });
    expect(parseNaturalLanguageIntent('Korean barbecue in Los Angeles', ont)).toMatchObject({
      locationPhrase: 'Los Angeles',
      matchedTypes: [{ name: 'Restaurant' }],
    });
    // Standalone food/dish without location stays untyped (does NOT force Restaurant!)
    expect(parseNaturalLanguageIntent('Korean barbecue', ont).matchedTypes.length).toBe(0);

    const tokyoEat = await smartSearch({
      query: 'restaurants in Tokyo',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '40000000000040008000000000000001',
                spaceId: diningSpace,
                spaceIds: [diningSpace],
                name: 'Eat Tokyo',
                description: 'Japanese restaurant.',
                facets: 'In: Covent Garden, London, United Kingdom',
                typeIds: [restTypeId],
                typeNames: ['Restaurant'],
                popularity: 900_000,
                score: 0.04,
              },
              {
                id: '40000000000040008000000000000002',
                spaceId: diningSpace,
                spaceIds: [diningSpace],
                name: 'Ginza Bairin',
                description: 'Historic tonkatsu restaurant.',
                facets: 'In: Ginza, Tokyo, Japan',
                typeIds: [restTypeId],
                typeNames: ['Restaurant'],
                popularity: 200_000,
                score: 0.025,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(tokyoEat.results[0]?.name).toBe('Ginza Bairin');
  });

  test('Rank@1 proximity invariants: compound-prefix + Creator Hub ("wutang"), meta-list stub damping ("Radiohead"), date:YYYY-MM-DD recency ("new books"), and Space navigational policy ("AI" vs "Paris")', async () => {
    const booksSpace = '0477636ace64280fc43a9f440a502291';
    const familySpace = '018c14ee80f34e989060ee1adf757e98';
    const aiSpace = '41e851610e13a19441c4d980f2f2ce6b';
    const bookTypeId = '8864304115334498b8ea6c1ae833628e';
    const spaceTypeId = '362c1dbddc6444bba3c4652f38a642d7';
    const topicTypeId = '5ef5a5860f274d8e8f6c59ae5b3e89e2';
    const genreTypeId = '11112222333344448555666677778888';
    const groupTypeId = '22223333444445558666777788889999';
    const albumTypeId = '3333444455554666877788889999aaaa';
    const pubDateProp = '43e97d73ab0a4402b191b45c1544ff36';

    const graph = buildLiveOntologyGraphFromSchema({
      spaceId: '666b6cf365e248329359cb7393cca449',
      types: [
        { id: bookTypeId, name: 'Book' },
        { id: spaceTypeId, name: 'Space' },
        { id: topicTypeId, name: 'Topic' },
        { id: genreTypeId, name: 'Genre' },
        { id: groupTypeId, name: 'Musical group' },
        { id: albumTypeId, name: 'Album' },
      ],
      properties: [{ id: pubDateProp, name: 'Publication date', valueType: 'Date', targetTypes: [] }],
      typeRoutes: [{ typeId: bookTypeId, spaceIds: [booksSpace, familySpace] }],
    });

    // 1. "wutang" -> "Wu\u2010Tang Clan" #1 over "Wu\u2010Tang Forever" album & empty "Wutan" stub
    const wutang = await smartSearch({
      query: 'wutang',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '50000000000040008000000000000001',
                spaceId: aiSpace,
                name: 'Wu\u2010Tang Forever',
                description: 'Second studio album.',
                facets: 'By: Wu\u2010Tang Clan | Tags: Hip-Hop',
                typeIds: [albumTypeId],
                typeNames: ['Album'],
                popularity: 3_600_000,
                score: 0.032,
              },
              {
                id: '50000000000040008000000000000002',
                spaceId: aiSpace,
                name: 'Wu\u2010Tang Clan',
                description: 'American hip hop group.',
                facets: 'Tags: Hip-Hop',
                typeIds: [groupTypeId],
                typeNames: ['Musical group'],
                popularity: 1_300_000,
                score: 0.03,
              },
              {
                id: '50000000000040008000000000000003',
                spaceId: aiSpace,
                name: 'Wutan',
                typeIds: [topicTypeId],
                typeNames: ['Topic'],
                popularity: 0,
                score: 0.02,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(wutang.results[0]?.name).toBe('Wu\u2010Tang Clan');

    // 2. "Radiohead" -> demotes "Radiohead's albums in chronological order" out of top results
    const radiohead = await smartSearch({
      query: 'Radiohead',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '60000000000040008000000000000001',
                spaceId: aiSpace,
                name: "Radiohead's albums in chronological order",
                description: 'Wikimedia list article',
                typeIds: [],
                typeNames: [],
                popularity: 0,
                score: 0.034,
              },
              {
                id: '60000000000040008000000000000002',
                spaceId: aiSpace,
                name: 'Radiohead',
                description: 'English rock band.',
                typeIds: [groupTypeId],
                typeNames: ['Musical group'],
                popularity: 1_500_000,
                score: 0.033,
              },
              {
                id: '60000000000040008000000000000003',
                spaceId: aiSpace,
                name: 'OK Computer',
                description: '1997 studio album.',
                facets: 'By: Radiohead',
                typeIds: [albumTypeId],
                typeNames: ['Album'],
                popularity: 800_000,
                score: 0.028,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(radiohead.results[0]?.name).toBe('Radiohead');
    expect(radiohead.results[1]?.name).toBe('OK Computer');

    // 3. "new books" -> compiles date:YYYY-MM-DD GQL scoped strictly to primary Books space (not Family)
    let gqlSpacesSeen: string[] = [];
    let gqlParamsSeen: Record<string, unknown> = {};
    const newBooks = await smartSearch({
      query: 'new books',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          spaceIds?: string[];
          params?: Record<string, unknown>;
        };
        if (String(url).includes('/v1/query')) {
          gqlSpacesSeen = body.spaceIds ?? [];
          gqlParamsSeen = body.params ?? {};
          return new Response(
            JSON.stringify({
              ok: true,
              rows: [
                {
                  entityId: '70000000000040008000000000000001',
                  p00: 'Rising Thunder',
                  p01: '2026 sci-fi novel.',
                  p02: '2026-12-01',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '70000000000040008000000000000002',
                spaceId: booksSpace,
                name: 'The Great Gatsby',
                description: '1925 novel by F. Scott Fitzgerald.',
                facets: 'Year: 1925',
                typeIds: [bookTypeId],
                typeNames: ['Book'],
                popularity: 9_000_000,
                score: 0.04,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(newBooks.intent.sortIntent).toBe('newest');
    expect(gqlSpacesSeen).toEqual([booksSpace]);
    expect(String(gqlParamsSeen.p0 ?? '')).toMatch(/^date:\d{4}-01-01$/);
    expect(String(gqlParamsSeen.p1 ?? '')).toMatch(/^date:\d{4}-\d{2}-\d{2}$/);
    expect(newBooks.results[0]?.name).toBe('Rising Thunder');

    // 4. "AI" -> curated AI [Space, Topic] #1 over AI [Genre] & "System entity for space" stub
    const aiRes = await smartSearch({
      query: 'AI',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '80000000000040008000000000000001',
                spaceId: aiSpace,
                spaceIds: [aiSpace],
                name: 'AI',
                typeIds: [genreTypeId],
                typeNames: ['Genre'],
                popularity: 1_600_000,
                score: 0.032,
              },
              {
                id: '80000000000040008000000000000002',
                spaceId: aiSpace,
                spaceIds: [aiSpace, booksSpace, familySpace],
                name: 'AI',
                typeIds: [spaceTypeId, topicTypeId],
                typeNames: ['Space', 'Topic'],
                popularity: 300_000,
                score: 0.033,
              },
              {
                id: '80000000000040008000000000000003',
                spaceId: aiSpace,
                spaceIds: [aiSpace],
                name: 'AI',
                description: 'System entity for space AI',
                typeIds: [spaceTypeId],
                typeNames: ['Space'],
                popularity: 0,
                score: 0.031,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(aiRes.results[0]?.id).toBe('80000000000040008000000000000002');
    expect(aiRes.results[0]?.types.some(t => t.name === 'Space')).toBe(true);
  });

  test('selectRelevantSpaces routes above threshold, excludes raw bulk datasets, and selectTraversalSpaces expands cross-Space joins', async () => {
    const restTypeId = 'a47ac08772a546bc90fbe4711612b062';
    const placeTypeId = '11111111111141118111111111111101';
    const personTypeId = '11111111111141118111111111111102';
    const diningSpace = '188e877b939f4e0aa7b3575ff8e7235d';
    const nySpace = '6ef89175e8104e39ab3e1ff970547a12';
    const placesSpace = '22222222222242228222222222222201';
    const peopleSpace = '22222222222242228222222222222202';
    const osmBulkSpace = '98a0af8f5080450bb91187bba8b52c89';

    const graph = buildLiveOntologyGraph({
      types: [
        { id: restTypeId, name: 'Restaurant', spaceIds: [diningSpace] },
        { id: placeTypeId, name: 'Place', spaceIds: [placesSpace] },
        { id: personTypeId, name: 'Person', spaceIds: [peopleSpace] },
      ],
      subtypeEdges: [{ subtypeId: restTypeId, supertypeId: placeTypeId }],
      typeRoutes: [
        { typeId: restTypeId, spaceIds: [diningSpace] },
        { typeId: placeTypeId, spaceIds: [placesSpace] },
        { typeId: personTypeId, spaceIds: [peopleSpace] },
      ],
      spaces: [
        { id: diningSpace, name: 'Dining', description: 'Restaurants, bars, and food spots.' },
        { id: nySpace, name: 'New York', description: 'New York City, Brooklyn, and Manhattan.' },
        { id: placesSpace, name: 'Places', description: 'Cities and geographic places.' },
        { id: peopleSpace, name: 'People', description: 'Notable people and creators.' },
        { id: osmBulkSpace, name: 'OpenStreetMap', description: 'Raw bulk OSM dump.' },
      ],
    });
    const ontology = buildOntologyIndexFromLiveGraph(graph);
    const intent = parseNaturalLanguageIntent('restaurants in Brooklyn', ontology);
    const reconciled = reconcileTypesWithLiveOntology({
      preferredTypes: intent.matchedTypes,
      qualifierTokens: intent.qualifierTokens,
      ontology,
      liveGraph: graph,
    });

    const route = selectRelevantSpaces({
      normalizedQuery: 'restaurants in Brooklyn',
      intent,
      reconciledTypes: reconciled,
      ontology,
      liveGraph: graph,
    });
    expect(route.confident).toBe(true);
    expect(route.spaceIds).toContain(diningSpace);
    expect(route.spaceIds).toContain(nySpace);
    expect(route.spaceIds).not.toContain(osmBulkSpace);

    const traversal = selectTraversalSpaces({
      initialSpaces: route.spaceIds,
      intent,
      liveGraph: graph,
      seedSpaceIds: [peopleSpace],
    });
    expect(traversal).toContain(diningSpace);
    expect(traversal).toContain(nySpace);
    expect(traversal).toContain(placesSpace);
    expect(traversal).toContain(peopleSpace);
    expect(traversal).not.toContain(osmBulkSpace);

    // Exact-entity fast-path skips hybrid when bm25+typeahead already return a canonical exact hit
    const modesSeen: string[] = [];
    const fastRes = await smartSearch({
      query: 'Radiohead',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        modesSeen.push(body.mode ?? 'unknown');
        return new Response(
          JSON.stringify({
            results: [
              { id: '90000000000040008000000000000001', spaceId: peopleSpace, name: 'Radiohead', score: 100 },
              { id: '90000000000040008000000000000002', spaceId: peopleSpace, name: 'The Bends', score: 70 },
              { id: '90000000000040008000000000000003', spaceId: peopleSpace, name: 'OK Computer', score: 65 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(fastRes.results[0]?.name).toBe('Radiohead');
    expect(modesSeen).not.toContain('hybrid');
  });

  test('new rappers intent, routed nyc spaceIds, typeahead cap & 504/TimeoutError authBreaker guard', async () => {
    const musicianTypeId = '33333333333343338333333333333301';
    const bookTypeId = '33333333333343338333333333333302';
    const filmTypeId = '33333333333343338333333333333303';
    const musicSpace = '44444444444444448444444444444401';
    const peopleSpace = '44444444444444448444444444444402';
    const booksSpace = '44444444444444448444444444444403';
    const filmsSpace = '44444444444444448444444444444404';
    const wikidataFilmBulk = '63cc298e9086414aaa7c6c67e71be06c';

    const graph = buildLiveOntologyGraph({
      types: [
        { id: musicianTypeId, name: 'Musician', spaceIds: [musicSpace, peopleSpace] },
        { id: bookTypeId, name: 'Book', spaceIds: [booksSpace] },
        { id: filmTypeId, name: 'Film', spaceIds: [filmsSpace, wikidataFilmBulk] },
      ],
      subtypeEdges: [],
      typeRoutes: [
        { typeId: musicianTypeId, spaceIds: [musicSpace, peopleSpace] },
        { typeId: bookTypeId, spaceIds: [booksSpace] },
        { typeId: filmTypeId, spaceIds: [filmsSpace, wikidataFilmBulk] },
      ],
      spaces: [
        { id: musicSpace, name: 'Music', description: 'Musicians, rappers, albums, and songs.' },
        { id: peopleSpace, name: 'People', description: 'Notable musicians and public figures.' },
        { id: booksSpace, name: 'Books', description: 'Books and literature.' },
        { id: filmsSpace, name: 'Film', description: 'Curated films.' },
        { id: wikidataFilmBulk, name: 'Wikidata Film & TV', description: 'Remote dataset.' },
      ],
    });
    const ontology = buildOntologyIndexFromLiveGraph(graph);

    // 1. "new rappers" resolves Musician, preserves "rappers", strips "new", omits Person yearRange
    const rappersIntent = parseNaturalLanguageIntent('new rappers', ontology);
    expect(rappersIntent.matchedTypes.map(t => t.name)).toContain('Musician');
    expect(rappersIntent.sortIntent).toBe('newest');
    expect(rappersIntent.qualifierTokens).toEqual(['rappers']);
    expect(rappersIntent.yearRange).toBeNull();
    expect(rappersIntent.executionPlan).toBe('structured_graph');

    // 2. Unknown role "new ceramicists" still strips "new" and avoids exact_lookup; "New York" preserved
    const unknownIntent = parseNaturalLanguageIntent('new ceramicists', ontology);
    expect(unknownIntent.sortIntent).toBe('newest');
    expect(unknownIntent.qualifierTokens).toEqual(['ceramicists']);
    expect(unknownIntent.yearRange).toBeNull();
    expect(unknownIntent.executionPlan).toBe('semantic_discovery');
    const nyIntent = parseNaturalLanguageIntent('New York', ontology);
    expect(nyIntent.sortIntent).toBeNull();

    // 3. Creative work "new books" still receives recency yearRange
    const booksIntent = parseNaturalLanguageIntent('new books', ontology);
    expect(booksIntent.sortIntent).toBe('newest');
    expect(booksIntent.yearRange).toBeDefined();

    // 4. smartSearch routes unscoped "new rappers" to curated nyc spaceIds (never spaceId: null)
    const hybridPayloads: Array<Record<string, unknown>> = [];
    await smartSearch({
      query: 'new rappers',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body.mode === 'hybrid') hybridPayloads.push(body);
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '91000000000040008000000000000001',
                spaceId: musicSpace,
                name: 'Kendrick Lamar',
                typeIds: [musicianTypeId],
                typeNames: ['Musician'],
                score: 0.032,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(hybridPayloads.length).toBeGreaterThanOrEqual(1);
    const sentSpaces = hybridPayloads[0]?.spaceIds as string[] | undefined;
    expect(Array.isArray(sentSpaces) && sentSpaces.length > 0).toBe(true);
    expect(sentSpaces).toContain(musicSpace);
    expect(sentSpaces).not.toContain(wikidataFilmBulk);

    // 5. Typeahead flat score is capped <= 0.55 and 504/TimeoutError never trip authBreaker
    const breaker = new CircuitBreaker({ cooldownMs: 60_000, failureThreshold: 2 });
    const taHits = await queryRelaySemanticSearch({
      query: 'new rappers',
      mode: 'typeahead',
      nameOnly: true,
      relayToken: 'test-token',
      authBreaker: breaker,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [{ id: '92000000000040008000000000000001', spaceId: musicSpace, name: 'Test', score: 0.346 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(taHits[0]?.semanticSimilarity ?? 1).toBeLessThanOrEqual(0.55);

    for (let i = 0; i < 4; i++) {
      for (const status of [500, 502, 504]) {
        await queryRelaySemanticSearch({
          query: 'transient 5xx test',
          mode: 'hybrid',
          relayToken: 'test-token',
          authBreaker: breaker,
          fetchImpl: (async () => new Response('Upstream Error', { status })) as typeof fetch,
        });
      }
      await queryRelaySemanticSearch({
        query: 'timeout err',
        mode: 'hybrid',
        relayToken: 'test-token',
        authBreaker: breaker,
        fetchImpl: (async () => {
          throw new DOMException('The operation timed out.', 'TimeoutError');
        }) as typeof fetch,
      });
    }
    expect(breaker.isOpen()).toBe(false);

    // 6. "new books" strips "new" from hybridQuery so BM25 doesn't boost "New" in book titles
    const bookQueries: string[] = [];
    await smartSearch({
      query: 'new books',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string; query?: string };
        if (body.mode === 'hybrid' && body.query) bookQueries.push(body.query);
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    expect(bookQueries.length).toBeGreaterThanOrEqual(1);
    expect(bookQueries.every(q => !/\bnew\b/i.test(q))).toBe(true);

    // 7. untypedFallbackQuery restores full query on 0-row typed retry + snippet title fallback
    const retryQueries: string[] = [];
    let callIdx = 0;
    const retryHits = await queryRelaySemanticSearch({
      query: 'nba',
      untypedFallbackQuery: 'NBA teams',
      mode: 'hybrid',
      typeIds: ['d18524d00db9401f9a6ce78d06709c50'],
      relayToken: 'test-token',
      authBreaker: breaker,
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
        retryQueries.push(body.query ?? '');
        callIdx++;
        if (callIdx === 1) {
          return new Response(JSON.stringify({ results: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'f19212e9b41f43acbc6b4b50163a2878',
                spaceId: musicSpace,
                name: null,
                snippet: 'Los Angeles Lakers',
                score: 0.03,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(retryQueries).toEqual(['nba', 'NBA teams']);
    expect(retryHits[0]?.name).toBe('Los Angeles Lakers');
  });
  test('local nyc routing, newly piped domain synonyms, geo-Space location facets, dedup & GQL SYS.Name recovery', async () => {
    const museumsSpace = '3067e6dc3e64421c98b4574cbc867160';
    const londonSpace = '502ef985a6f7483ebf8475839b41ab7b';
    const destSpace = 'c2d13cbc02194d658ed4814d33b7d0f9';
    const metRemoteSpace = 'db2f6a0f22f044549532247d70b3b41e';
    const wikidataPeopleRemote = '5d78d204111141118111111111111111';
    const filmSpace = 'd68071c3085342eda21d5eaccf788acf';
    const medicineSpace = '2b3c0fbd47b34620be1279933c12c748';
    const schoolsSpace = 'cb010bc0aaec4aaa90962a73906e37c7';
    const weatherSpace = '6c11bdd4ce1148898286c3d3cef84054';
    const earthScienceSpace = '83153ff519c246629c96b08b4435f3f7';
    const usPoliticsSpace = '4582fbbee28a16589154f7e36f1ee3c5';
    const museumType = 'aa4dc73aaee541ecbe9f4dbdfb5cfb87';
    const filmType = '480ccfa96dc24de58bdac5f3bcfbd257';
    const schoolType = 'c347c7ee2cd04eb1b0a655ec21e7598e';
    const clinicalTrialType = '4bd7d40c7c64426ca5c45c1ee8063c02';
    const tropicalCycloneType = 'b22b87e0ec4941a98d81db9b57117ffd';
    const earthquakeType = '6ba17485b45f44acb5992f259f5a37d2';
    const politicianType = '0b9c6107457c4bbfbdce842ca11023d0';
    const directorProp = 'f0a7c7e7972c4854854e2efd9dc56e56';

    const graph = buildLiveOntologyGraph({
      types: [
        { id: museumType, name: 'Museum', spaceIds: [museumsSpace, metRemoteSpace] },
        { id: filmType, name: 'Film', spaceIds: [filmSpace] },
        { id: schoolType, name: 'School' },
        { id: clinicalTrialType, name: 'Clinical trial' },
        { id: tropicalCycloneType, name: 'Tropical cyclone' },
        { id: earthquakeType, name: 'Earthquake' },
        { id: politicianType, name: 'Politician' },
      ],
      subtypeEdges: [],
      properties: [
        { id: directorProp, name: 'Director', valueType: 'reference' },
        { id: 'b42138d068d74bd7ad166f3a0b728076', name: 'Wikipedia views', valueType: 'integer' },
      ],
      spaces: [
        { id: museumsSpace, name: 'Museums' },
        { id: londonSpace, name: 'London' },
        { id: destSpace, name: 'Destinations' },
        { id: metRemoteSpace, name: 'Metropolitan Museum of Art' },
        { id: wikidataPeopleRemote, name: 'Notable People (Wikidata)' },
        { id: filmSpace, name: 'Film' },
        { id: medicineSpace, name: 'Medicine' },
        { id: schoolsSpace, name: 'Schools' },
        { id: weatherSpace, name: 'Weather' },
        { id: earthScienceSpace, name: 'Earth Science' },
        { id: usPoliticsSpace, name: 'US Politics' },
      ],
    });
    const ontology = buildOntologyIndexFromLiveGraph(graph);

    // 1. selectRelevantSpaces excludes remote bulk museum datasets (`Met`) & keeps local curated Spaces
    const museumIntent = parseNaturalLanguageIntent('museums in London', ontology);
    const museumRoute = selectRelevantSpaces({
      normalizedQuery: 'museums in London',
      intent: museumIntent,
      reconciledTypes: museumIntent.matchedTypes,
      ontology,
      liveGraph: graph,
    });
    expect(museumRoute.spaceIds).toContain(museumsSpace);
    expect(museumRoute.spaceIds).toContain(londonSpace);
    expect(museumRoute.spaceIds).not.toContain(metRemoteSpace);

    // 2. selectTraversalSpaces stays compact and excludes `(Wikidata)` remote datasets
    const filmIntent = parseNaturalLanguageIntent('films directed by Christopher Nolan', ontology);
    const trav = selectTraversalSpaces({
      initialSpaces: [filmSpace, wikidataPeopleRemote],
      intent: filmIntent,
      liveGraph: graph,
    });
    expect(trav).toContain(filmSpace);
    expect(trav).toContain('3ce24d0671434d1a849b854502fe29dd'); // canonical local People hub
    expect(trav).not.toContain(wikidataPeopleRemote);

    // 3. Newly piped domain synonyms route cleanly to their curated nyc Spaces
    for (const [q, expectedSpace] of [
      ['private schools in California', schoolsSpace],
      ['phase 3 clinical trials for cancer', medicineSpace],
      ['Category 5 Atlantic hurricanes', weatherSpace],
      ['major earthquakes in Japan', earthScienceSpace],
      ['US senators from California', usPoliticsSpace],
    ] as const) {
      const it = parseNaturalLanguageIntent(q, ontology);
      const rt = selectRelevantSpaces({
        normalizedQuery: q,
        intent: it,
        reconciledTypes: it.matchedTypes,
        ontology,
        liveGraph: graph,
      });
      expect(rt.spaceIds).toContain(expectedSpace);
    }

    // 4. Geo-Space location matching + synthesized `In:` facet + same-type duplicate collapse
    const londonRes = await smartSearch({
      query: 'museums in London',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async (url, init) => {
        const u = String(url);
        if (u.endsWith('/v1/query')) {
          return new Response(JSON.stringify({ ok: true, rows: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        if (body.mode === 'hybrid') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: '11111111111141118111111111111111',
                  spaceId: londonSpace,
                  spaceName: 'London',
                  name: 'Natural History Museum, London',
                  description: 'Romanesque Revival museum.',
                  typeIds: [museumType],
                  typeNames: ['Museum'],
                  score: 0.9,
                },
                {
                  id: '22222222222242228222222222222222',
                  spaceId: destSpace,
                  spaceName: 'Destinations',
                  name: 'Natural History Museum, London',
                  typeIds: [museumType],
                  typeNames: ['Museum'],
                  score: 0.85,
                },
                {
                  id: '33333333333343338333333333333333',
                  spaceId: londonSpace,
                  spaceName: 'London',
                  name: 'Tate Modern',
                  description: 'Bankside power station contemporary art museum.',
                  typeIds: [museumType],
                  typeNames: ['Museum'],
                  score: 0.82,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    expect(londonRes.results.filter(r => r.name === 'Natural History Museum, London').length).toBe(1);
    const tate = londonRes.results.find(r => r.name === 'Tate Modern');
    expect(tate?.facets).toContain('In: London');

    // 5. GQL canonical SYS.Name & Wikipedia views override BM25 description-as-title snippet
    const nolanRes = await smartSearch({
      query: 'films directed by Christopher Nolan',
      liveGraph: graph,
      relayToken: 'test-token',
      fetchImpl: (async url => {
        const u = String(url);
        if (u.endsWith('/v1/query')) {
          return new Response(
            JSON.stringify({
              ok: true,
              rows: [
                {
                  entityId: '44444444444444448444444444444444',
                  sourceSpace: filmSpace,
                  p00: 'Inception',
                  p01: '2010 film directed by Christopher Nolan',
                  p02: 3500000,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '44444444444444448444444444444444',
                spaceId: filmSpace,
                spaceName: 'Film',
                name: '2010 film directed by Christopher Nolan',
                description: '2010 film directed by Christopher Nolan',
                typeIds: [filmType],
                typeNames: ['Film'],
                score: 0.9,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(nolanRes.results[0]?.name).toBe('Inception');
    expect(nolanRes.results[0]?.popularity).toBe(3500000);

    // 6. Typos, Portuguese cross-lingual, winners/software synonyms, untyped dedup & description factoids
    expect(normalizeCrossLingualQuery('shushi in san fransisco')).toBe('sushi in San Francisco');
    expect(normalizeCrossLingualQuery('filmes de ficção científica')).toBe('sci-fi films');
    const nobelIntent = parseNaturalLanguageIntent('female Nobel Prize winners', ontology);
    expect(nobelIntent.matchedTypes.some(t => t.name.toLowerCase() === 'person')).toBe(false); // graph has no Person type above; verify via full type graph below
    const fullGraph = buildLiveOntologyGraph({
      types: [
        { id: '7ed45f2bc48b419e8e4664d5ff680b0d', name: 'Person' },
        { id: '36d5a7ab07a44fa59021ea257187bc31', name: 'Software' },
        { id: '4c81561d1f9541319cdddd20ab831ba2', name: 'Podcast' },
      ],
      subtypeEdges: [],
      properties: [],
      spaces: [
        { id: '2448c0df9955470c9f519c894bb03ebb', name: 'Software' },
        { id: 'b5a31f8182b042437ede0f84ee02f104', name: 'Podcasts' },
      ],
    });
    const fullOnt = buildOntologyIndexFromLiveGraph(fullGraph);
    expect(parseNaturalLanguageIntent('female Nobel Prize winners', fullOnt).matchedTypes[0]?.name).toBe('Person');
    const dbIntent = parseNaturalLanguageIntent('open source databases', fullOnt);
    expect(dbIntent.matchedTypes[0]?.name).toBe('Software');
    expect(
      selectRelevantSpaces({
        normalizedQuery: 'open source databases',
        intent: dbIntent,
        reconciledTypes: dbIntent.matchedTypes,
        ontology: fullOnt,
        liveGraph: fullGraph,
      }).spaceIds,
    ).toContain('2448c0df9955470c9f519c894bb03ebb');
    const podIntent = parseNaturalLanguageIntent('podcasts about artificial intelligence', fullOnt);
    expect(
      selectRelevantSpaces({
        normalizedQuery: 'podcasts about artificial intelligence',
        intent: podIntent,
        reconciledTypes: podIntent.matchedTypes,
        ontology: fullOnt,
        liveGraph: fullGraph,
      }).spaceIds,
    ).toContain('b5a31f8182b042437ede0f84ee02f104');
  });

  test('factoid appositive/GQL resolution, English head-noun precedence, compare richness & new domain synonyms', async () => {
    const g = buildLiveOntologyGraph({
      types: [
        { id: '4bd7d40c7c64426ca5c45c1ee8063c02', name: 'Clinical trial' },
        { id: 'aaaaaaaa000040008000000000000001', name: 'Disease' },
        { id: 'aaaaaaaa000040008000000000000002', name: 'Nonprofit' },
        { id: 'aaaaaaaa000040008000000000000003', name: 'Hospital' },
        { id: 'aaaaaaaa000040008000000000000004', name: 'Periodical' },
        { id: 'aaaaaaaa000040008000000000000005', name: 'Scientist' },
        { id: 'aaaaaaaa000040008000000000000006', name: 'Musician' },
        { id: 'ae3e7984ca754eceb24def861dd5e498', name: 'Medication' },
      ],
      subtypeEdges: [],
      properties: [],
      spaces: [
        { id: '19f11bc6f1a62ac434936af814d1f8b5', name: 'Pharma' },
        { id: '2b3c0fbd47b34620be1279933c12c748', name: 'Medicine' },
      ],
    });
    const ont = buildOntologyIndexFromLiveGraph(g);

    // Pre-preposition head noun wins over post-preposition modifier type
    const ctIntent = parseNaturalLanguageIntent('clinical trials for Alzheimer disease', ont);
    expect(ctIntent.matchedTypes[0]?.name).toBe('Clinical trial');
    expect(ctIntent.qualifierTokens).toContain('disease');

    // Rightmost head noun wins in English modifier+head compound
    const hospIntent = parseNaturalLanguageIntent('nonprofit hospitals in Boston', ont);
    expect(hospIntent.matchedTypes[0]?.name).toBe('Hospital');
    expect(hospIntent.qualifierTokens).toContain('nonprofit');

    // Periodical, Scientist, and Musician instrument synonyms
    expect(parseNaturalLanguageIntent('scientific journals in biology', ont).matchedTypes[0]?.name).toBe('Periodical');
    expect(parseNaturalLanguageIntent('quantum computing researchers', ont).matchedTypes[0]?.name).toBe('Scientist');
    expect(parseNaturalLanguageIntent('jazz saxophonists', ont).matchedTypes[0]?.name).toBe('Musician');

    // Medication routes into Pharma Space
    const medIntent = parseNaturalLanguageIntent('FDA approved medications for diabetes', ont);
    expect(
      selectRelevantSpaces({
        normalizedQuery: 'FDA approved medications for diabetes',
        intent: medIntent,
        reconciledTypes: medIntent.matchedTypes,
        ontology: ont,
        liveGraph: g,
      }).spaceIds,
    ).toContain('19f11bc6f1a62ac434936af814d1f8b5');

    // Richness-aware compare pair prefers Programming language over Project/Skill stubs & exact city over transit
    const pair = selectCoherentComparePair(
      [
        {
          name: 'Python',
          score: 0.9,
          typeIds: ['11111111111141118111111111111111'],
          typeNames: ['Project'],
          hasDescription: false,
          popularity: 0,
        },
        {
          name: 'Rust',
          score: 0.9,
          typeIds: ['11111111111141118111111111111111'],
          typeNames: ['Project'],
          hasDescription: false,
          popularity: 0,
        },
        {
          name: 'Python',
          score: 0.85,
          typeIds: ['22222222222242228222222222222222'],
          typeNames: ['Programming language'],
          hasDescription: true,
          popularity: 1_400_000,
        },
        {
          name: 'Rust',
          score: 0.85,
          typeIds: ['22222222222242228222222222222222'],
          typeNames: ['Programming language'],
          hasDescription: true,
          popularity: 2_650_000,
        },
      ],
      ['python', 'rust'],
      g,
    );
    expect(pair).toEqual([2, 3]);

    // Japanese CJK temple translation + Research facility / Bridge / Athlete synonyms
    expect(normalizeCrossLingualQuery('京都の寺院')).toBe('Kyoto temples');
    const g2 = buildLiveOntologyGraph({
      types: [
        { id: 'becff206104b4af0ab0480256ea7cb11', name: 'Research facility' },
        { id: '65543a6fb68248f08b2bbd78c56f61e4', name: 'Bridge' },
        { id: '15a50b23a3564df6bbff5c6f1ef473a4', name: 'Athlete' },
      ],
      subtypeEdges: [],
      properties: [],
      spaces: [
        { id: 'b103705b831e4d56bc00352193134248', name: 'Science' },
        { id: '47b6f7770fe045f5b4802c75ceb97597', name: 'Infrastructure' },
      ],
    });
    const ont2 = buildOntologyIndexFromLiveGraph(g2);
    expect(parseNaturalLanguageIntent('NFL quarterbacks', ont2).matchedTypes[0]?.name).toBe('Athlete');
    expect(
      parseNaturalLanguageIntent('national research laboratories in the United States', ont2).matchedTypes[0]?.name,
    ).toBe('Research facility');
    expect(parseNaturalLanguageIntent('suspension bridges in California', ont2).matchedTypes[0]?.name).toBe('Bridge');

    // Conversational creator attribution rewrite + Bank/Biomarker/UNESCO routing
    const g3 = buildLiveOntologyGraph({
      types: [
        { id: '11111111111141118111111111111112', name: 'Film' },
        { id: '11111111111141118111111111111113', name: 'Book' },
        { id: '686741e487894607b8bec4901e27a287', name: 'Bank institution' },
        { id: '8dd3d8360eaa4902a02cb5bafd19d24b', name: 'Biomarker' },
        { id: 'aadb97dc92084945a446a3c7f309b52a', name: 'World heritage site' },
        { id: 'b5250b42506d4d168d8084d7e0d4a497', name: 'Destination' },
        { id: 'a47ac08772a546bc90fbe4711612b062', name: 'Restaurant' },
        { id: '7ed45f2b000040008000000000000001', name: 'Person' },
        { id: 'becff206104b4af0ab0480256ea7cb11', name: 'Research facility' },
        { id: '00000000000040008000000000000099', name: 'Particle' },
        { id: '2adf710d660b463da28bc5affe4fdde1', name: 'Judge' },
        { id: '3602d900000040008000000000000088', name: 'Court' },
        { id: '69844c6ba91546fc86f195ccb1b35732', name: 'Legal instrument' },
        { id: '65543a6fb68248f08b2bbd78c56f61e4', name: 'Bridge' },
        { id: '8ccf21c6bf444f739ee7186bffa45a2e', name: 'Statute' },
        { id: '36d5a7ab07a44fa59021ea257187bc31', name: 'Software' },
        { id: '00000000000040008000000000000077', name: 'Building' },
        { id: '00000000000040008000000000000066', name: 'Cafe' },
      ],
      subtypeEdges: [],
      properties: [],
      spaces: [
        { id: '2b7d5e6e6e86467d9e8350e31a561f48', name: 'Banking & Payments' },
        { id: '2b3c0fbd47b34620be1279933c12c748', name: 'Medicine' },
        { id: 'ec0a2ad1e805437f9e22ca5c2d9ea834', name: 'UNESCO World Heritage' },
        { id: 'd9e88adc000040008000000000000001', name: 'Paris' },
        { id: 'c2d13cbc000040008000000000000002', name: 'Destinations' },
      ],
    });
    const ont3 = buildOntologyIndexFromLiveGraph(g3);
    const dvIntent = parseNaturalLanguageIntent('what movies did Denis Villeneuve direct', ont3);
    expect(dvIntent.matchedTypes[0]?.name).toBe('Film');
    expect(dvIntent.creatorPhrase).toBe('Denis Villeneuve');
    expect(dvIntent.creatorVerb).toBe('directed');
    const fhIntent = parseNaturalLanguageIntent('what books did Frank Herbert write?', ont3);
    expect(fhIntent.matchedTypes[0]?.name).toBe('Book');
    expect(fhIntent.creatorPhrase).toBe('Frank Herbert');
    expect(parseNaturalLanguageIntent('largest US banks', ont3).matchedTypes[0]?.name).toBe('Bank institution');
    expect(parseNaturalLanguageIntent('biomarkers for cancer', ont3).matchedTypes[0]?.name).toBe('Biomarker');
    expect(parseNaturalLanguageIntent('UNESCO world heritage sites in Italy', ont3).matchedTypes[0]?.name).toBe(
      'World heritage site',
    );
    expect(parseNaturalLanguageIntent('islands in Greece', ont3).matchedTypes[0]?.name).toBe('Destination');
    expect(parseNaturalLanguageIntent('particle physics laboratories', ont3).matchedTypes[0]?.name).toBe(
      'Research facility',
    );
    expect(parseNaturalLanguageIntent('astronomical observatories in Chile', ont3).matchedTypes[0]?.name).toBe(
      'Research facility',
    );
    expect(parseNaturalLanguageIntent('Supreme Court justices', ont3).matchedTypes[0]?.name).toBe('Judge');
    expect(parseNaturalLanguageIntent('United States Code titles', ont3).matchedTypes[0]?.name).toBe(
      'Legal instrument',
    );
    expect(parseNaturalLanguageIntent('famous bridges in San Francisco', ont3).matchedTypes.map(t => t.name)).toEqual([
      'Bridge',
    ]);
    const dbIntent = parseNaturalLanguageIntent('open source databases', ont3);
    expect(dbIntent.matchedTypes[0]?.name).toBe('Software');
    expect(dbIntent.qualifierTokens).toContain('databases');
    expect(parseNaturalLanguageIntent(normalizeCrossLingualQuery('日本の映画'), ont3).matchedTypes[0]?.name).toBe(
      'Film',
    );
    const seoulCafe = parseNaturalLanguageIntent(normalizeCrossLingualQuery('서울 카페'), ont3);
    expect(seoulCafe.matchedTypes[0]?.name).toBe('Cafe');
    expect(seoulCafe.locationPhrase).toBe('Seoul');
    expect(parseNaturalLanguageIntent('Statue of Liberty', ont3).matchedTypes).toEqual([]);
    expect(parseNaturalLanguageIntent('statue of liberty', ont3).matchedTypes).toEqual([]);
    expect(parseNaturalLanguageIntent('Golden Gate Bridge', ont3).matchedTypes).toEqual([]);
    expect(parseNaturalLanguageIntent('Empire State Building', ont3).matchedTypes).toEqual([]);

    // Strong location verification (city Space / description) outranks empty-description name-only hits ("Paris Bistro")
    const parisRes = await smartSearch({
      query: 'Paris restaurants',
      liveGraph: g3,
      relayToken: 'tok',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
                spaceId: 'c2d13cbc000040008000000000000002',
                spaceName: 'Destinations',
                name: 'Paris Bistro',
                typeIds: ['a47ac08772a546bc90fbe4711612b062'],
                typeNames: ['Restaurant'],
                score: 0.99,
              },
              {
                id: 'bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb',
                spaceId: 'd9e88adc000040008000000000000001',
                spaceName: 'Paris',
                name: 'Le Dauphin',
                description: 'Restaurant Le Dauphin, 131 av. Parmentier Paris 75011.',
                typeIds: ['a47ac08772a546bc90fbe4711612b062'],
                typeNames: ['Restaurant'],
                score: 0.72,
              },
              {
                id: 'cccccccccccc4ccc8ccccccccccccccc',
                spaceId: 'd9e88adc000040008000000000000001',
                spaceName: 'Paris',
                name: 'BRUTOS',
                description: 'Neo-bistro in Paris 75011.',
                typeIds: ['a47ac08772a546bc90fbe4711612b062'],
                typeNames: ['Restaurant'],
                score: 0.7,
              },
              {
                id: 'dddddddddddd4ddd8ddddddddddddddd',
                spaceId: 'd9e88adc000040008000000000000001',
                spaceName: 'Paris',
                name: 'Parcelles',
                description: 'Marais bistro in Paris.',
                typeIds: ['a47ac08772a546bc90fbe4711612b062'],
                typeNames: ['Restaurant'],
                score: 0.68,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });
    expect(parisRes.results[0]?.name).toBe('Le Dauphin');
    expect(parisRes.results.slice(0, 3).map(r => r.spaceName)).toEqual(['Paris', 'Paris', 'Paris']);

    // Direct relation-anchor proximity in factoidPersonFallback ("Founded Amazon" beats "founded Zappos... acquired by Amazon")
    const founderRes = await smartSearch({
      query: 'who founded Amazon',
      liveGraph: g3,
      relayToken: 'tok',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: 'eeeeeeeeeeee4eee8eeeeeeeeeeeeeee',
                spaceId: 'd9e88adc000040008000000000000001',
                spaceName: 'Retail',
                name: 'Nick Swinmurn',
                description: 'Founded Zappos, the online footwear retailer later acquired by Amazon.',
                typeIds: ['7ed45f2b000040008000000000000001'],
                typeNames: ['Person'],
                score: 0.95,
              },
              {
                id: 'ffffffffffff4fff8fffffffffffffff',
                spaceId: 'd9e88adc000040008000000000000001',
                spaceName: 'Technology',
                name: 'Jeff Bezos',
                description: 'Founded Amazon in 1994 as an online bookstore.',
                typeIds: ['7ed45f2b000040008000000000000001'],
                typeNames: ['Person'],
                score: 0.9,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });
    expect(founderRes.results[0]?.name).toBe('Jeff Bezos');

    // GQL CircuitBreaker must never trip on per-query 422 or transient 503/504 backpressure
    const gqlBrk = new CircuitBreaker({ cooldownMs: 15_000, failureThreshold: 2 });
    const dummyPlan = {
      kind: 'creator_join' as const,
      query: 'MATCH (n) RETURN n LIMIT 1',
      params: {},
      projectedProps: [],
      targetType: {
        id: '11111111111141118111111111111112',
        name: 'Film',
        label: 'Film',
        phrases: ['film'],
        primarySpaceIds: [],
      },
      matchedEdge: true,
    };
    for (const status of [422, 503, 504, 503]) {
      await executeRelaySearchGql({
        compiled: dummyPlan,
        spaceIds: ['d68071c3085342eda21d5eaccf788acf'],
        relayToken: 'tok',
        breaker: gqlBrk,
        fetchImpl: (async () => new Response('{}', { status })) as unknown as typeof fetch,
      });
    }
    expect(gqlBrk.isOpen()).toBe(false);
  });

  test('geo-db#28: homogeneous DBSF normalizes channels independently and inverts vector distance', () => {
    expect(orientChannelScore(0.18, 'vector_distance')).toBeCloseTo(0.82, 6);
    expect(orientChannelScore(0.52, 'vector_distance')).toBeCloseTo(0.48, 6);

    const scores = normalizeHomogeneousChannels([
      { id: 'h-top', scoreKind: 'hybrid_dbsf', rawScore: 0.08 },
      { id: 'h-low', scoreKind: 'hybrid_dbsf', rawScore: 0.02 },
      { id: 'b-top', scoreKind: 'bm25_raw', rawScore: 28.0 },
      { id: 'b-low', scoreKind: 'bm25_raw', rawScore: 8.0 },
      { id: 'v-near', scoreKind: 'vector_distance', rawScore: 0.18 },
      { id: 'v-far', scoreKind: 'vector_distance', rawScore: 0.52 },
    ]);
    // Near vector hit (`d = 0.18`) strictly outranks far vector hit (`d = 0.52`).
    expect(scores.get('v-near')!).toBeGreaterThan(scores.get('v-far')!);
    // Hybrid top hit (`0.08`) is NOT crushed to ~0.18 by raw BM25 (`28.0`).
    expect(scores.get('h-top')!).toBeGreaterThan(0.6);
    expect(scores.get('h-top')!).toBeGreaterThan(scores.get('h-low')!);
    expect(scores.get('b-top')!).toBeGreaterThan(scores.get('b-low')!);
  });

  test('geo-db#28: two-tier rank and queryRelaySemanticSearch preserve server rerankScore order', async () => {
    const ordered = [
      { id: 'low-rerank', rerankScore: 0.61, fallbackScore: 0.99 },
      { id: 'high-rerank', rerankScore: 0.94, fallbackScore: 0.3 },
      { id: 'tail-unreranked', rerankScore: undefined, fallbackScore: 0.99 },
    ].sort(compareTwoTierRank);
    expect(ordered.map(x => x.id)).toEqual(['high-rerank', 'low-rerank', 'tail-unreranked']);

    const hits = await queryRelaySemanticSearch({
      query: 'presidential libraries',
      mode: 'hybrid',
      relayOrigin: 'https://relay.example.test',
      relayToken: 'tok',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: '11111111111141118111111111111111',
                spaceId: 'aaaaaaaaaaaaaaaa4aaaaaaaaaaaaaaa',
                name: 'Popular Distractor',
                description: 'Rich card with high popularity but lower semantic relevance',
                popularity: 1_000_000,
                score: 0.08,
                rerankScore: 0.61,
              },
              {
                id: '22222222222242228222222222222222',
                spaceId: 'aaaaaaaaaaaaaaaa4aaaaaaaaaaaaaaa',
                name: 'Exact Semantic Answer',
                popularity: 10,
                score: 0.03,
                rerankScore: 0.94,
              },
            ],
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    expect(hits[0]?.name).toBe('Exact Semantic Answer');
    expect(hits[1]?.name).toBe('Popular Distractor');
  });

  test('geo-db#28: CircuitBreaker ignores HTTP 429 and AbortError and uses bounded exponential backoff', () => {
    let now = 1_000;
    const brk = new CircuitBreaker({
      cooldownMs: 5_000,
      maxCooldownMs: 30_000,
      failureThreshold: 5,
      now: () => now,
    });

    // Repeated 429s and AbortErrors never open the circuit.
    for (let i = 0; i < 10; i++) {
      brk.recordFailure({ httpStatus: 429 });
      const abortErr = new Error('aborted');
      abortErr.name = 'AbortError';
      brk.recordFailure({ error: abortErr });
    }
    expect(brk.state).toBe('closed');
    expect(brk.canPass()).toBe(true);

    // 4 consecutive 5xx failures stay closed; 5th opens for 5s.
    for (let i = 0; i < 4; i++) brk.recordFailure({ httpStatus: 503 });
    expect(brk.state).toBe('closed');
    brk.recordFailure({ httpStatus: 503 });
    expect(brk.state).toBe('open');

    // Transitions to half_open after 5s, allowing exactly 1 probe.
    now += 5_000;
    expect(brk.state).toBe('half_open');
    expect(brk.canPass()).toBe(true);
    expect(brk.canPass()).toBe(false);

    // Failed probe backs off exponentially to 10s (capped at 30s).
    brk.recordFailure({ httpStatus: 502 });
    expect(brk.state).toBe('open');
    now += 9_999;
    expect(brk.state).toBe('open');
    now += 1;
    expect(brk.state).toBe('half_open');
    brk.recordSuccess();
    expect(brk.state).toBe('closed');
  });

  test('generalized qualifier-to-relation GQL resolver, exact .pv seek, normalizedScore prior, and smartSearch("jazz bands")', async () => {
    const musicSpace = '95899f442ca3487c8596416d9168964d';
    const diningSpace = '188e877b939f4e0aa7b3575ff8e7235d';
    const archSpace = '78670f3ca0b342aaa2fb635c5ebf109b';
    const bandTypeId = '11287908531d48c7a4d4658b2de79fe0';
    const restTypeId = 'a47ac08772a546bc90fbe4711612b062';
    const bldgTypeId = '6813264e3e3343a99a9e1a3030647842';
    const genreProp = 'ba68c1f21c2d485f9f0fa673b8e7ecaf';
    const cuisineProp = '50f5023e6d1c4287a4e42c3c835398c5';
    const styleProp = '7b62606704e94b83b647d1df14f66294';
    const scoreProp = '92a611162f9545d7992386ec68de356b';
    const imgProp = '3014f454aedc410aa116f29fa6da6eeb';

    const graph = buildLiveOntologyGraphFromSchema({
      types: [
        { id: bandTypeId, name: 'Musical group' },
        { id: restTypeId, name: 'Restaurant' },
        { id: bldgTypeId, name: 'Building' },
      ],
      properties: [
        { id: genreProp, name: 'Genre' },
        { id: cuisineProp, name: 'Cuisine' },
        { id: styleProp, name: 'Architectural style' },
        { id: scoreProp, name: 'Score' },
        { id: imgProp, name: 'Image' },
      ],
      typeRoutes: [
        { typeId: bandTypeId, spaceIds: [musicSpace] },
        { typeId: restTypeId, spaceIds: [diningSpace] },
        { typeId: bldgTypeId, spaceIds: [archSpace] },
      ],
    });
    const ontology = buildOntologyIndexFromLiveGraph(graph);

    // 1. Schema-driven qualifier edge resolution works across domains with zero hardcoded entity values.
    expect(resolveQualifierEdgeIds({ targetType: ontology.typesById.get(bandTypeId)!, ontology, liveGraph: graph })).toEqual([
      genreProp,
    ]);
    expect(resolveQualifierEdgeIds({ targetType: ontology.typesById.get(restTypeId)!, ontology, liveGraph: graph })).toContain(
      cuisineProp,
    );
    expect(resolveQualifierEdgeIds({ targetType: ontology.typesById.get(bldgTypeId)!, ontology, liveGraph: graph })).toContain(
      styleProp,
    );

    // 2. GQL compiler supports 1- and 2-word qualifiers and emits fast exact `.pv` seek leg FIRST.
    const hipHopIntent = parseNaturalLanguageIntent('art deco buildings', ontology);
    const artDecoPlans = compileSearchIntentToGql({
      intent: hipHopIntent,
      ontology,
      targetType: ontology.typesById.get(bldgTypeId)!,
      projectedProps: [SYS.Name, SYS.Description, imgProp],
      qualifierProps: [styleProp],
      liveGraph: graph,
    });
    expect(artDecoPlans.length).toBeGreaterThanOrEqual(2);
    expect(artDecoPlans[0]?.query).toContain(`q.\`${SYS.Name}\` = $p0`);
    expect(artDecoPlans[0]?.params.p0).toBe('Art Deco');
    expect(artDecoPlans[1]?.query).toContain('CONTAINS');

    // 3. Universal 0–100 `normalizedScore` is scaled linearly (not treated as 85 Wikipedia views!).
    const scorePrior = computeCalibratedStaticPrior({
      authorityViews: 84.8,
      normalizedScore: 84.8,
      description: 'American jazz fusion band formed in 1970.',
      imageUrl: 'https://f.geobrowser.io/d2d5f9ba444bd9bb30b93773ef0f91b549bd3a2ad9a67fa4c30f2a310c9f9c64',
      types: [{ id: bandTypeId, name: 'Musical group' }],
      matchedGraphEdge: true,
    });
    const viewsOnlyPrior = computeCalibratedStaticPrior({
      authorityViews: 84.8,
      description: 'American jazz fusion band formed in 1970.',
      imageUrl: 'https://f.geobrowser.io/d2d5f9ba444bd9bb30b93773ef0f91b549bd3a2ad9a67fa4c30f2a310c9f9c64',
      types: [{ id: bandTypeId, name: 'Musical group' }],
      matchedGraphEdge: true,
    });
    expect(scorePrior.staticPrior).toBeGreaterThan(viewsOnlyPrior.staticPrior + 0.3);

    // 4. End-to-end smartSearch("jazz bands"): awaits qualifier GQL even when BM25 returns 5+
    //    photo-less literal-title matches ("Original Dixieland Jazz Band", "Jazz Sabbath", etc.)
    //    and ranks photographed Genre=Jazz graph matches ("Weather Report", "The George Benson Quartet") first.
    let sawQualifierGql = false;
    const jazzRes = await smartSearch({
      query: 'jazz bands',
      liveGraph: graph,
      relayToken: 'test-token',
      limit: 6,
      fetchImpl: (async (url, init) => {
        const u = String(url);
        if (u.includes('/v1/query')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string; params?: Record<string, unknown> };
          if (body.query?.includes(genreProp) && body.params?.p0 === 'Jazz') {
            sawQualifierGql = true;
            return new Response(
              JSON.stringify({
                ok: true,
                rows: [
                  {
                    entityId: '10000000000040008000000000000001',
                    spaceId: musicSpace,
                    p00: 'Weather Report',
                    p01: 'American jazz fusion band formed in 1970 by Joe Zawinul and Wayne Shorter.',
                    p02: 'https://f.geobrowser.io/1111111111111111111111111111111111111111111111111111111111111111',
                    p03: '81.2',
                  },
                  {
                    entityId: '10000000000040008000000000000002',
                    spaceId: musicSpace,
                    p00: 'The George Benson Quartet',
                    p01: 'Jazz quartet led by guitarist and vocalist George Benson.',
                    p02: 'https://f.geobrowser.io/2222222222222222222222222222222222222222222222222222222222222222',
                    p03: '82.8',
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ ok: true, rows: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        // BM25/hybrid returns 5 photo-less literal-title hits (the exact failure mode from prod!)
        return new Response(
          JSON.stringify({
            results: [
              'Original Dixieland Jazz Band',
              'Preservation Hall Jazz Band',
              'Sant Andreu Jazz Band',
              'Jazz Sabbath',
              'Jazz Is Dead',
            ].map((nm, idx) => ({
              id: `2000000000004000800000000000000${idx + 1}`,
              spaceId: musicSpace,
              name: nm,
              description: 'jazz band',
              typeIds: [bandTypeId],
              typeNames: ['Musical group'],
              popularity: 0,
              score: 0.035 - idx * 0.001,
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(sawQualifierGql).toBe(true);
    expect(jazzRes.waves.gqlHits).toBeGreaterThanOrEqual(2);
    expect(jazzRes.results.slice(0, 2).map(r => r.name)).toContain('The George Benson Quartet');
    expect(jazzRes.results.slice(0, 2).map(r => r.name)).toContain('Weather Report');
    expect(jazzRes.results[0]?.imageUrl).toContain('https://f.geobrowser.io/');

    // 5. End-to-end smartSearch("fashion brands"): pure Type browse sets wantsAuthoritySort = true,
    //    runs ORDER BY score DESC across matching Spaces (skipping literal-name BM25 stuffing like
    //    "Lucky Brand", "Ally Fashion", "The Fashion"), and ranks scored icons ("Calvin Klein", "Gucci") first.
    const fashionSpace = '967dbb15beca4973b933973e31ba6a8c';
    const fashionHousesSpace = '1321275d405b47109c1d0460c7ec9063';
    const brandTypeId = 'ac345f2400934b8aa778e11d561d2a12';
    const fGraph = buildLiveOntologyGraphFromSchema({
      types: [{ id: brandTypeId, name: 'Fashion brand' }],
      properties: [
        { id: scoreProp, name: 'Score' },
        { id: imgProp, name: 'Image' },
      ],
      typeRoutes: [{ typeId: brandTypeId, spaceIds: [fashionHousesSpace, fashionSpace] }],
    });
    let sawBrandSpaces: string[] = [];
    const fashionRes = await smartSearch({
      query: 'fashion brands',
      liveGraph: fGraph,
      relayToken: 'test-token',
      limit: 6,
      fetchImpl: (async (url, init) => {
        if (String(url).includes('/v1/query')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { spaceIds?: string[]; query?: string };
          sawBrandSpaces = body.spaceIds ?? [];
          return new Response(
            JSON.stringify({
              ok: true,
              rows: [
                {
                  entityId: '30000000000040008000000000000001',
                  spaceId: fashionSpace,
                  p00: 'Calvin Klein',
                  p01: 'American fashion house founded in 1968.',
                  p02: 'https://f.geobrowser.io/3333333333333333333333333333333333333333333333333333333333333333',
                  p03: '89.8',
                },
                {
                  entityId: '30000000000040008000000000000002',
                  spaceId: fashionSpace,
                  p00: 'Gucci',
                  p01: 'Italian luxury fashion house founded in Florence in 1921.',
                  p02: 'https://f.geobrowser.io/4444444444444444444444444444444444444444444444444444444444444444',
                  p03: '89.6',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: ['Lucky Brand', 'Ally Fashion', 'The Fashion', 'I.C.U (Clothing Brand)'].map((nm, idx) => ({
              id: `4000000000004000800000000000000${idx + 1}`,
              spaceId: fashionHousesSpace,
              name: nm,
              description: `${nm} — international clothes & fashion brand.`,
              typeIds: [brandTypeId],
              typeNames: ['Fashion brand'],
              popularity: 0,
              score: 0.036 - idx * 0.001,
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    expect(sawBrandSpaces).toContain(fashionSpace);
    expect(sawBrandSpaces).toContain(fashionHousesSpace);
    expect(fashionRes.results.slice(0, 2).map(r => r.name)).toEqual(['Calvin Klein', 'Gucci']);
  });

  test('queryRelaySemanticSearch enables fuzzy by default on bm25 and hybrid and honors fuzzy: false', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    await queryRelaySemanticSearch({
      query: 'resturants in parsi',
      mode: 'bm25',
      relayOrigin: 'https://relay.example.test',
      fetchImpl: mockFetch,
    });
    await queryRelaySemanticSearch({
      query: 'resturants in parsi',
      mode: 'hybrid',
      relayOrigin: 'https://relay.example.test',
      fetchImpl: mockFetch,
    });
    await queryRelaySemanticSearch({
      query: 'Paris',
      mode: 'bm25',
      fuzzy: false,
      relayOrigin: 'https://relay.example.test',
      fetchImpl: mockFetch,
    });

    expect(sent.map(b => ({ mode: b.mode, fuzzy: b.fuzzy }))).toEqual([
      { mode: 'bm25', fuzzy: true },
      { mode: 'hybrid', fuzzy: true },
      { mode: 'bm25', fuzzy: false },
    ]);
  });

  test('generalized entity lookup ranks canonical people, companies, compounds, and exact matches by specificity + authority', async () => {
    const { scoreEntityTitleMatch } = await import('../src/search/scorer.js');

    // Domain-agnostic title geometry: strict exact > legal-suffix/article exact > word-boundary compound
    // > concise +1-word leading/trailing whole-word match > longer phrases > non-word-boundary prefix
    expect(scoreEntityTitleMatch('paris', 'Paris').isStrictExact).toBe(true);
    expect(scoreEntityTitleMatch('paris', 'Paris').score).toBe(1.0);
    expect(scoreEntityTitleMatch('trump', '$Trump').isStrictExact).toBe(false);
    expect(scoreEntityTitleMatch('trump', '$Trump').score).toBeLessThan(1.0);
    expect(scoreEntityTitleMatch('$trump', '$Trump').isStrictExact).toBe(true);
    expect(scoreEntityTitleMatch('nvidia', 'Nvidia Corp').score).toBeGreaterThanOrEqual(0.95);
    expect(scoreEntityTitleMatch('boeing', 'The Boeing Company').score).toBeGreaterThanOrEqual(0.95);
    expect(scoreEntityTitleMatch('wutang', 'Wu-Tang Clan').score).toBeGreaterThanOrEqual(0.85);
    expect(scoreEntityTitleMatch('trump', 'Donald Trump').score).toBe(
      scoreEntityTitleMatch('goldman', 'Goldman Sachs Group Inc.').score,
    );
    expect(scoreEntityTitleMatch('trump', 'Donald J. Trump').score).toBe(
      scoreEntityTitleMatch('trump', 'Donald Trump').score,
    );
    expect(scoreEntityTitleMatch('trump', 'Donald Trump').score).toBeGreaterThan(
      scoreEntityTitleMatch('trump', 'Trump Gold Card').score,
    );
    expect(scoreEntityTitleMatch('trump', 'Trump Gold Card').score).toBeGreaterThan(
      scoreEntityTitleMatch('trump', 'Trumpf').score,
    );

    // End-to-end smartSearch: "trump" must NOT short-circuit on low-authority exact matches, and must
    // surface Donald Trump #1 above $Trump, Trump (video game player), Trumpf, Trump Gold Card, and Books.
    const seenModes: string[] = [];
    const trumpRes = await smartSearch({
      query: 'trump',
      relayOrigin: 'https://relay.example.test',
      limit: 6,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/v1/ontology')) {
          return new Response(JSON.stringify({ types: [], properties: [] }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        seenModes.push(body.mode ?? '');
        if (body.mode === 'bm25') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: '10000000000040008000000000000001',
                  spaceId: 'cbe4d8e2000040008000000000000001',
                  spaceName: 'Open Library Notable Works',
                  name: 'Trump',
                  description: 'Book titled Trump.',
                  typeIds: ['11111111111141118111111111111111'],
                  typeNames: ['Book'],
                  popularity: 0,
                  score: 313.27,
                },
                {
                  id: '10000000000040008000000000000002',
                  spaceId: '7c57f98a000040008000000000000002',
                  spaceName: 'Wikidata Culture Slice',
                  name: '$Trump',
                  description: 'cryptocurrency token bearing the image of Donald Trump',
                  typeIds: ['11111111111141118111111111111111'],
                  typeNames: ['Book'],
                  popularity: 170560,
                  score: 313.27,
                },
                {
                  id: '10000000000040008000000000000003',
                  spaceId: '5d78d204000040008000000000000003',
                  spaceName: 'Notable People (Wikidata)',
                  name: 'Trump',
                  description: 'American professional video game player',
                  typeIds: ['22222222222242228222222222222222'],
                  typeNames: ['Person'],
                  popularity: 17773,
                  score: 313.27,
                },
                {
                  id: '10000000000040008000000000000004',
                  spaceId: '44444444000040008000000000000004',
                  spaceName: 'Manufacturing',
                  name: 'Trumpf',
                  description: 'German family-owned industrial laser manufacturer.',
                  imageUrl: 'https://f.geobrowser.io/5555555555555555555555555555555555555555555555555555555555555555',
                  typeIds: ['33333333333343338333333333333333'],
                  typeNames: ['Company'],
                  popularity: 120000,
                  score: 280.0,
                },
                {
                  id: '10000000000040008000000000000005',
                  spaceId: '7c57f98a000040008000000000000002',
                  spaceName: 'Wikidata Culture Slice',
                  name: 'Trump Gold Card',
                  description: 'type of US residency permit',
                  typeIds: ['11111111111141118111111111111111'],
                  typeNames: ['Book'],
                  popularity: 80000,
                  score: 260.0,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '10000000000040008000000000000099',
                spaceId: '3f263c98000040008000000000000099',
                spaceName: 'People',
                name: 'Donald Trump',
                description: '45th and 47th President of the United States and American businessman.',
                imageUrl: 'https://f.geobrowser.io/6666666666666666666666666666666666666666666666666666666666666666',
                typeIds: ['22222222222242228222222222222222'],
                typeNames: ['Person'],
                popularity: 17656197,
                score: 1.15,
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(seenModes).toContain('vector');
    expect(seenModes).not.toContain('hybrid');
    expect(trumpRes.results[0]?.name).toBe('Donald Trump');

    // End-to-end smartSearch for a company short-name lookup ("goldman" -> Goldman Sachs over Goldman [Shop, pop=0])
    const goldmanRes = await smartSearch({
      query: 'goldman',
      relayOrigin: 'https://relay.example.test',
      limit: 5,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/v1/ontology')) {
          return new Response(JSON.stringify({ types: [], properties: [] }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        if (body.mode === 'bm25') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: '20000000000040008000000000000001',
                  spaceId: 'ac75b4f3000040008000000000000001',
                  spaceName: 'Places',
                  name: 'Goldman',
                  description: '',
                  typeIds: ['44444444444444448444444444444444'],
                  typeNames: ['Shop'],
                  popularity: 0,
                  score: 200.0,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                id: '20000000000040008000000000000002',
                spaceId: '55555555000040008000000000000002',
                spaceName: 'Companies',
                name: 'Goldman Sachs Group Inc.',
                description: 'American multinational investment bank and financial services company.',
                imageUrl: 'https://f.geobrowser.io/7777777777777777777777777777777777777777777777777777777777777777',
                typeIds: ['33333333333343338333333333333333'],
                typeNames: ['Company'],
                popularity: 856689,
                score: 1.05,
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(goldmanRes.results[0]?.name).toBe('Goldman Sachs Group Inc.');
  });
});
