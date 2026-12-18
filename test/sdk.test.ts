import { describe, expect, test } from 'bun:test';

import {
  buildEntityCardGeoql,
  buildEntityGql,
  buildRowsGql,
  createEdit,
  createGeoClient,
  DEFAULT_RELAY_URL,
  decodeEntityCardGeoqlPages,
  entityId,
  GEO,
  GeoPaymentRequiredError,
  GeoQueryRefusalError,
  GeoRelayError,
  geoRef,
  isGeoQueryRefusal,
  isValidHexId,
  isValidUuidV4,
  normalizeHexId,
  parseWhereRules,
  SYS,
} from '../src/relay/index.js';

const SPACE_ID = '10101010101041108110101010101010';
const TYPE_ID = '33333333333343338333333333333333';
const ENTITY_ID = '44444444444444448444444444444444';
const PROP_ID = '55555555555545558555555555555555';
const BRANCH_ID = '66666666666646668666666666666666';

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(typeof input === 'string' ? input : input.toString(), init))) as typeof fetch;
}

describe('canonical EntityId derivation (bit-for-bit parity with entity_id.py)', () => {
  test('matches Python BLAKE2b-128 UUIDv4 vectors', () => {
    expect(entityId('wikidata', 'Q42')).toBe('cbfab1a0515548228ee3e08d5713c025');
    expect(entityId('wikidata', 'q42')).toBe('cbfab1a0515548228ee3e08d5713c025');
    expect(entityId('wikidata', 'http://www.wikidata.org/entity/Q42')).toBe('cbfab1a0515548228ee3e08d5713c025');
    expect(entityId('doi', '10.1038/nature12373')).toBe('2d3d9a38cd3b46a79b9fa4d183325d5c');
    expect(entityId('ror', 'https://ror.org/042nb2s44')).toBe('a0289101f05547e4acd50bc82a3917d2');
    expect(entityId('isbn', '978-0-14-044913-6')).toBe('2d720fb58fd54ac1a9ef4123eddfe2a8');
  });

  test('normalizes dashed UUIDs, formats geoRef, and rejects GRC-20 reserved sentinels', () => {
    expect(normalizeHexId('10101010-1010-4110-8110-101010101010')).toBe(SPACE_ID);
    expect(geoRef('44444444-4444-4444-8444-444444444444')).toBe(`id:${ENTITY_ID}`);
    expect(isValidHexId('00000000000000000000000000000000')).toBe(false);
    expect(isValidHexId('ffffffffffffffffffffffffffffffff')).toBe(false);
    expect(isValidHexId('12345678ffffffffffffffffffffffff')).toBe(false);
    expect(isValidHexId('12345678fffffffffffffffffffffffe')).toBe(true);
    expect(() => normalizeHexId('00000000000000000000000000000000')).toThrow('reserved sentinel');
    expect(() => normalizeHexId('12345678-ffff-ffff-ffff-ffffffffffff')).toThrow('reserved sentinel');
    expect(isValidUuidV4(SPACE_ID)).toBe(true);
    expect(isValidUuidV4('10101010101011108110101010101010')).toBe(false);
    expect(isValidUuidV4('10101010101041100110101010101010')).toBe(false);
    expect(SYS.SubpropertyOf).toBe('1d38a0e6447641b09863feebd4d9c0dd');
    expect(SYS.SpaceSubspace).toBe('2a9be1e40ceb4eccb637604c8125831d');
  });
});

describe('createEdit declarative geo-edit/v1 builder', () => {
  test('builds valid geo-edit/v1 JSON with handles, values, references, qualifiers, and expectedHead', () => {
    const stmtId = '77777777777747778777777777777777';
    const edit = createEdit()
      .entity('$station', e =>
        e
          .type(TYPE_ID)
          .name('Mauna Loa Observatory')
          .description('Atmospheric baseline station.')
          .setValue(PROP_ID, 3397, 'integer', [{ property: 'sys.ValidFrom', value: '1957-01-01', valueType: 'date' }])
          .putValue('geo.Cover', { lon: -155.5763, lat: 19.5362, alt: 3397 }, 'point')
          .setValue(PROP_ID, '2026-12-18T00:00:00Z', 'instant')
          .setExtension(PROP_ID, { extType: 'geo.ext.dense_vector.v1', bytes: '0xdeadbeef' })
          .setReference(SYS.Type, ENTITY_ID),
      )
      .entity(ENTITY_ID, e =>
        e
          .unset(PROP_ID)
          .deactivateStatement(PROP_ID, stmtId)
          .activateStatement(PROP_ID, stmtId)
          .repositionStatement(PROP_ID, stmtId, 'a0')
          .deleteEntity(),
      )
      .statementClaim(stmtId, 'sys.ValidFrom', { value: '2026-01-01', valueType: 'date' })
      .options({ seal: true, label: 'baseline-v1' })
      .whenExpectedHead(12)
      .build();

    expect(edit.format).toBe('geo-edit/v1');
    expect(edit.when).toEqual({ expectedHead: 12 });
    expect(edit.options).toEqual({ seal: true, label: 'baseline-v1' });
    expect(edit.statementClaims).toEqual([
      { statementId: stmtId, property: 'sys.ValidFrom', value: '2026-01-01', valueType: 'date' },
    ]);
    expect(edit.entities.$station?.name).toBe('Mauna Loa Observatory');
    expect(edit.entities.$station?.statements?.length).toBe(5);
    expect(edit.entities.$station?.statements?.[1]).toEqual({
      property: GEO.Cover,
      op: 'put',
      value: { lon: -155.5763, lat: 19.5362, alt: 3397 },
      valueType: 'point',
    });
    expect(edit.entities.$station?.statements?.[3]).toEqual({
      property: PROP_ID,
      value: { extType: 'geo.ext.dense_vector.v1', bytes: '0xdeadbeef' },
      valueType: 'extension',
    });
    expect(edit.entities[ENTITY_ID]?.deleteEntity).toBe(true);
    expect(edit.entities[ENTITY_ID]?.statements).toEqual([
      { property: PROP_ID, remove: true },
      { property: PROP_ID, op: 'deactivate', statementId: stmtId },
      { property: PROP_ID, op: 'activate', statementId: stmtId },
      { property: PROP_ID, op: 'reposition', statementId: stmtId, position: 'a0' },
    ]);
    expect(() =>
      createEdit().entity(ENTITY_ID, e => {
        e.setValue('geo.UnknownAlias', 'x', 'text');
      }),
    ).toThrow('Unknown geo.* property alias');
    expect(() =>
      createEdit().entity(ENTITY_ID, e => {
        (e.remove as unknown as (p: string, t: string) => unknown)(PROP_ID, ENTITY_ID);
      }),
    ).toThrow('deactivateStatement');
  });
});

describe('createGeoClient Relay transport & endpoints', () => {
  test('defaults to production Relay and allows overriding relayUrl & internal apiOrigin', () => {
    const def = createGeoClient();
    expect(def.relayUrl).toBe(DEFAULT_RELAY_URL);
    expect(def.mcpUrl).toBe('https://relay.geobrowser.io/v1/mcp');
    expect(def.openApiUrl).toBe('https://relay.geobrowser.io/v1/agent/openapi.json');

    const custom = createGeoClient({
      relayUrl: 'https://relay.custom.example/',
      apiOrigin: 'http://127.0.0.1:8081/',
    });
    expect(custom.relayUrl).toBe('https://relay.custom.example');
    expect(custom.apiOrigin).toBe('http://127.0.0.1:8081');

    const proxied = createGeoClient({ relayUrl: '/api/geo/' });
    expect(proxied.relayUrl).toBe('/api/geo');
  });

  test('routes all public & private reads through configured Relay with optional bearer auth', async () => {
    const seen: { url: string; method: string; auth?: string; host?: string; body?: string }[] = [];
    const client = createGeoClient({
      relayUrl: 'https://relay.my-community.test',
      apiOrigin: 'http://127.0.0.1:8081',
      auth: async () => 'geo_agt_test_token',
      fetch: mockFetch((url, init) => {
        const h = new Headers(init?.headers);
        seen.push({
          url,
          method: init?.method ?? 'GET',
          auth: h.get('authorization') ?? undefined,
          host: h.get('host') ?? undefined,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        if (url.includes('/v1/spaces?kind=onchain')) {
          return Response.json({ scope: 'public', spaces: [{ id: SPACE_ID, name: 'Travel' }], totalCached: 1 });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/schema`)) {
          return Response.json({ spaceId: SPACE_ID, types: [], properties: [] });
        }
        if (url.includes('/v1/query')) {
          return Response.json({
            spaceIds: [SPACE_ID],
            columns: ['name'],
            rows: [{ name: 'Kyoto' }],
            rowCount: 1,
            hasMore: false,
            nextCursor: null,
          });
        }
        if (url.includes('/v1/geoql')) {
          return Response.json({
            spaceIds: [SPACE_ID],
            pages: [{ columns: ['c0'], rows: [['Kyoto']], rowCount: 1, hasMore: false, nextCursor: null }],
          });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/entities/batch`)) {
          return Response.json({
            spaceId: SPACE_ID,
            entities: [
              { spaceId: SPACE_ID, id: ENTITY_ID, name: 'Kyoto', description: null, statements: [], backlinks: [] },
            ],
          });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/entities/${ENTITY_ID}`)) {
          return Response.json({
            spaceId: SPACE_ID,
            id: ENTITY_ID,
            name: 'Kyoto',
            description: null,
            statements: [],
            backlinks: [],
          });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/entities`)) {
          return Response.json({
            spaceId: SPACE_ID,
            typeId: TYPE_ID,
            rows: [{ id: ENTITY_ID, name: 'Kyoto' }],
            hasMore: false,
            nextCursor: null,
          });
        }
        if (url.includes('/v1/search')) {
          return Response.json({
            query: 'Kyoto',
            spaceId: SPACE_ID,
            results: [{ id: ENTITY_ID, spaceId: SPACE_ID, spaceName: 'Travel', score: 2.5, snippet: 'Kyoto' }],
          });
        }
        return Response.json({ ok: true });
      }),
    });

    const pub = await client.spaces.find('Travel', { includeSchema: true });
    expect(pub.spaces[0]?.id).toBe(SPACE_ID);

    const schema = await client.spaces.schema(SPACE_ID);
    expect(schema.spaceId).toBe(SPACE_ID);

    const gql = await client.query('MATCH (n) RETURN n.Name AS name LIMIT 5', {
      spaceId: SPACE_ID,
      params: { target: geoRef(ENTITY_ID) },
    });
    expect('rows' in gql && gql.rowCount).toBe(1);

    const geoql = await client.query('.{ .version = 1, .select = .{ .types = .{ .field = "types" } } }', {
      spaceId: SPACE_ID,
      lang: 'geoql',
    });
    expect('pages' in geoql && geoql.pages[0]?.rowCount).toBe(1);

    const rowsGet = await client.rows(SPACE_ID, { typeId: TYPE_ID, properties: [PROP_ID], limit: 10 });
    expect(rowsGet.rows.length).toBe(1);

    const rowsPost = await client.rows(SPACE_ID, { typeId: TYPE_ID, cursor: 'abc123' });
    expect(rowsPost.rows.length).toBe(1);

    const entity = await client.entity(SPACE_ID, ENTITY_ID);
    expect(entity.name).toBe('Kyoto');

    const batch = await client.entities(SPACE_ID, [ENTITY_ID]);
    expect(batch.entities.length).toBe(1);

    const search = await client.search({ query: 'Kyoto', spaceId: SPACE_ID, limit: 5 });
    expect(search.results[0]?.spaceName).toBe('Travel');

    expect(seen.every(r => r.url.startsWith('http://127.0.0.1:8081/v1/'))).toBe(true);
    expect(seen.every(r => !r.url.includes('/v1/knowledge/'))).toBe(true);
    expect(seen.every(r => r.host === 'relay.my-community.test')).toBe(true);
    expect(seen.every(r => r.auth === 'Bearer geo_agt_test_token')).toBe(true);
    expect(seen[4]?.method).toBe('GET');
    expect(seen[5]?.method).toBe('POST');
  });

  test('routes branch edits & edit proposals and maps structured Relay errors', async () => {
    const client = createGeoClient({
      relayUrl: 'https://relay.example.org',
      auth: 'geo_agt_123',
      fetch: mockFetch(url => {
        if (url.endsWith(`/v1/branches/${BRANCH_ID}/edits`)) {
          return Response.json({ headSeq: 2, statementCount: 1 });
        }
        if (url.endsWith(`/v1/branches/${BRANCH_ID}/proposals`)) {
          return Response.json({ id: ENTITY_ID, status: 'open', title: 'Add Kyoto' });
        }
        return new Response(JSON.stringify({ error: 'forbidden_resource', field: 'workspace' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '5' },
        });
      }),
    });

    const edit = createEdit()
      .entity('$x', e => e.name('Test'))
      .build();
    const applied = await client.branches.applyEdit(BRANCH_ID, edit);
    expect(applied.headSeq).toBe(2);

    const proposed = await client.edits.propose(BRANCH_ID, { sourceVersionSeq: 2, title: 'Add Kyoto' });
    expect(proposed.id).toBe(ENTITY_ID);

    let caught: unknown;
    try {
      await client.spaces.schema(SPACE_ID);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(GeoRelayError);
    expect((caught as GeoRelayError).status).toBe(403);
    expect((caught as GeoRelayError).code).toBe('forbidden_resource');
    expect((caught as GeoRelayError).field).toBe('workspace');
    expect((caught as GeoRelayError).retryAfterMs).toBe(5000);
  });

  test('intercepts 402 Payment Required, invokes onPaymentRequired, retries with PAYMENT-SIGNATURE, and tracks rate limits', async () => {
    let calls = 0;
    const rateLimits: unknown[] = [];
    const client = createGeoClient({
      relayUrl: 'https://relay.example.org',
      onRateLimit: info => rateLimits.push(info),
      onPaymentRequired: async challenge => {
        expect(challenge.x402Version).toBe(2);
        expect(challenge.accepts[0]?.payTo).toBe('0x1111111111111111111111111111111111111111');
        return 'valid-x402:sig-1';
      },
      fetch: mockFetch((url, init) => {
        calls += 1;
        const h = new Headers(init?.headers);
        if (url.endsWith('/v1/billing/x402/topup')) {
          expect(h.get('payment-signature')).toBe('valid-x402:topup');
          return Response.json({
            credited: 1000,
            creditsRemaining: 1000,
            freeRemaining: 0,
            freeLimit: 500,
            resetAt: 9999,
          });
        }
        if (!h.get('payment-signature')) {
          return new Response(
            JSON.stringify({
              error: 'allotment_exceeded',
              x402Version: 2,
              accepts: [
                {
                  scheme: 'exact',
                  network: 'eip155:8453',
                  maxAmountRequired: '100000',
                  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
                  payTo: '0x1111111111111111111111111111111111111111',
                  resource: '/v1/query',
                },
              ],
            }),
            { status: 402, headers: { 'Content-Type': 'application/json', 'PAYMENT-REQUIRED': 'b64==' } },
          );
        }
        expect(h.get('payment-signature')).toBe('valid-x402:sig-1');
        return new Response(
          JSON.stringify({
            spaceIds: [SPACE_ID],
            columns: ['name'],
            rows: [{ name: 'Kyoto' }],
            rowCount: 1,
            hasMore: false,
            nextCursor: null,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Limit': '500',
              'X-RateLimit-Remaining': '0',
              'X-Geo-Credits-Remaining': '995',
              'PAYMENT-RESPONSE': 'settled-tx',
            },
          },
        );
      }),
    });

    const res = await client.query('MATCH (n) RETURN n.Name AS name LIMIT 5', { spaceId: SPACE_ID });
    expect(calls).toBe(2);
    expect('rows' in res && res.rowCount).toBe(1);
    expect(rateLimits[0]).toEqual({
      limit: 500,
      remaining: 0,
      resetAt: undefined,
      creditsRemaining: 995,
      paymentResponse: 'settled-tx',
    });

    const topup = await client.billing.topUp('valid-x402:topup');
    expect(topup.credited).toBe(1000);

    // Without onPaymentRequired, 402 throws GeoPaymentRequiredError with parsed challenge.
    const unpaid = createGeoClient({
      relayUrl: 'https://relay.example.org',
      fetch: mockFetch(
        () =>
          new Response(JSON.stringify({ error: 'allotment_exceeded', x402Version: 2, accepts: [] }), {
            status: 402,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    });
    let err402: unknown;
    try {
      await unpaid.query('MATCH (n) RETURN n LIMIT 1', { spaceId: SPACE_ID });
    } catch (e) {
      err402 = e;
    }
    expect(err402).toBeInstanceOf(GeoPaymentRequiredError);
    expect((err402 as GeoPaymentRequiredError).status).toBe(402);
  });
});

describe('ISO GQL Space App query builder', () => {
  test('compiles parameterized rows GQL with scalar filters, reference EXISTS, and ORDER BY', () => {
    const built = buildRowsGql({
      typeId: TYPE_ID,
      properties: [SYS.Name, PROP_ID],
      where: [
        { property: PROP_ID, op: 'contains', value: 'Tokyo' },
        { property: SYS.Type, op: 'eq', value: ENTITY_ID, isReference: true },
      ],
      order: `${PROP_ID}:desc`,
      limit: 25,
    });

    expect(built.query).toContain(`MATCH (n:\`${TYPE_ID}\`)`);
    expect(built.query).toContain(`toLower(n.\`${PROP_ID}\`) CONTAINS toLower($p0)`);
    expect(built.query).toContain(`EXISTS { MATCH (n)-[:\`${SYS.Type}\`]->(t) WHERE t = $p1 }`);
    expect(built.query).toContain(`ORDER BY n.\`${PROP_ID}\` DESC`);
    expect(built.query).toContain('LIMIT 25');
    expect(built.params).toEqual({ p0: 'Tokyo', p1: `id:${ENTITY_ID}` });
    expect(built.propertyColumns).toEqual([{ alias: 'p00', propertyId: PROP_ID }]);

    const ent = buildEntityGql({ entityId: ENTITY_ID, properties: [PROP_ID] });
    expect(ent.query).toContain('WHERE n = $target');
    expect(ent.params).toEqual({ target: `id:${ENTITY_ID}` });
  });

  test('only treats filter rules as Reference when explicitly marked, id:-prefixed, or schema-typed', () => {
    const rawHex = 'abcdef0123456789abcdef0123456789';
    const textRules = parseWhereRules(JSON.stringify([{ property: PROP_ID, op: 'eq', value: rawHex }]));
    expect(textRules[0]?.isReference).toBe(false);

    const schemaRules = parseWhereRules(JSON.stringify([{ property: PROP_ID, op: 'eq', value: rawHex }]), {
      [PROP_ID]: 'Reference',
    });
    expect(schemaRules[0]?.isReference).toBe(true);

    const prefixed = parseWhereRules(JSON.stringify([{ property: PROP_ID, op: 'eq', value: `id:${rawHex}` }]));
    expect(prefixed[0]?.isReference).toBe(true);

    const built = buildRowsGql({
      typeId: TYPE_ID,
      properties: [PROP_ID],
      propertyValueTypes: { [PROP_ID]: 'Reference' },
    });
    expect(built.propertyColumns).toEqual([{ alias: 'p00', propertyId: PROP_ID, valueType: 'Reference' }]);
  });
});

describe('GeoQL entity dossier builder/decoder & async paginators', () => {
  test('builds canonical entity-card GeoQL and decodes statements + backlinks', () => {
    const doc = buildEntityCardGeoql(ENTITY_ID, { perProperty: 15, backlinks: 25 });
    expect(doc).toContain('.field = "entity"');
    expect(doc).toContain(`.id = "${ENTITY_ID}"`);
    expect(doc).toContain('.per_property = 15');
    expect(doc).toContain('.backlinks = 25');

    const card = decodeEntityCardGeoqlPages(
      [
        {
          columns: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
          rows: [
            [SYS.Name, 'Kyoto', 'stmt1', ENTITY_ID, 'Name', null, 1],
            [SYS.Description, 'Ancient capital.', 'stmt2', ENTITY_ID, 'Description', null, 1],
            [PROP_ID, TYPE_ID, 'stmt3', ENTITY_ID, 'Country', 'Japan', 1],
            [PROP_ID, ENTITY_ID, 'stmt4', BRANCH_ID, 'Capital of', 'Kansai', 1],
          ],
          rowCount: 4,
          hasMore: false,
          nextCursor: null,
        },
      ],
      { spaceId: SPACE_ID, entityId: ENTITY_ID },
    );

    expect(card.name).toBe('Kyoto');
    expect(card.description).toBe('Ancient capital.');
    expect(card.statements.length).toBe(3);
    expect(card.statements[2]).toMatchObject({
      propertyId: PROP_ID,
      propertyName: 'Country',
      valueType: 'Reference',
      value: TYPE_ID,
      targetName: 'Japan',
    });
    expect(card.backlinks).toEqual([
      {
        statementId: 'stmt4',
        spaceId: null,
        subjectId: BRANCH_ID,
        propertyId: PROP_ID,
        propertyName: 'Capital of',
        targetName: 'Kansai',
      },
    ]);
  });

  test('iterate paginates across cursors and throws GeoQueryRefusalError on refusal', async () => {
    let pageCalls = 0;
    const client = createGeoClient({
      relayUrl: 'https://relay.example.org',
      fetch: mockFetch((_url, init) => {
        pageCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { cursor?: string; query?: string };
        if (body.query === 'BAD') {
          return Response.json({
            ok: false,
            error: 'query_refused',
            category: 'DefiniteRefusal',
            code: 42,
            hint: 'Check GQL syntax.',
          });
        }
        if (!body.cursor) {
          return Response.json({
            ok: true,
            spaceIds: [SPACE_ID],
            columns: ['name'],
            rows: [{ name: 'Kyoto' }],
            rowCount: 1,
            hasMore: true,
            nextCursor: 'page-2',
          });
        }
        return Response.json({
          ok: true,
          spaceIds: [SPACE_ID],
          columns: ['name'],
          rows: [{ name: 'Osaka' }],
          rowCount: 1,
          hasMore: false,
          nextCursor: null,
        });
      }),
    });

    const names: string[] = [];
    for await (const row of client.iterate('MATCH (n) RETURN n.Name AS name LIMIT 1', { spaceId: SPACE_ID })) {
      names.push(String(row.name));
    }
    expect(names).toEqual(['Kyoto', 'Osaka']);
    expect(pageCalls).toBe(2);

    const refusal = await client.query('BAD', { spaceId: SPACE_ID });
    expect(isGeoQueryRefusal(refusal)).toBe(true);

    let thrown: unknown;
    try {
      for await (const _row of client.iterate('BAD', { spaceId: SPACE_ID })) {
        // should throw
      }
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(GeoQueryRefusalError);
    expect((thrown as GeoQueryRefusalError).category).toBe('DefiniteRefusal');
    expect((thrown as GeoQueryRefusalError).queryCode).toBe(42);
  });
});

describe('unified @geoprotocol/geo-sdk root (on-chain + off-chain)', () => {
  test('createGeoClient dispatches cleanly between on-chain { network } and off-chain Relay options', async () => {
    const root = await import('../index.js');
    const onchain = root.createGeoClient({ network: root.GeoTestnetConfig });
    expect(onchain.network.id).toBe(root.GeoTestnetConfig.id);
    expect(typeof onchain.personalSpaces.publishEdit).toBe('function');
    expect(typeof onchain.daoSpaces.proposeEdit).toBe('function');
    expect(typeof onchain.responses.upvote).toBe('function');

    const relay = root.createGeoClient({ relayUrl: 'https://relay.example.test' });
    expect(relay.relayUrl).toBe('https://relay.example.test');
    expect(typeof relay.search).toBe('function');
    expect(typeof relay.query).toBe('function');
    expect(typeof relay.iterate).toBe('function');
    expect(typeof relay.ontology).toBe('function');
    expect(typeof relay.branches.create).toBe('function');
    expect(typeof relay.edits.publish).toBe('function');
    expect(typeof relay.edits.propose).toBe('function');
    expect(typeof relay.files.upload).toBe('function');
    expect(typeof relay.billing.balance).toBe('function');

    // Combined single-instance client (`{ network, relayUrl }`) exposes BOTH on-chain and off-chain APIs
    const unified = root.createGeoClient({
      network: root.GeoTestnetConfig,
      relayUrl: 'https://relay.example.test',
    });
    expect(unified.relayUrl).toBe('https://relay.example.test');
    expect(unified.network.id).toBe(root.GeoTestnetConfig.id);
    expect(typeof unified.query).toBe('function');
    expect(typeof unified.search).toBe('function');
    expect(typeof unified.personalSpaces.publishEdit).toBe('function');
    expect(typeof unified.daoSpaces.proposeEdit).toBe('function');
    expect(typeof unified.onchain.entities.delete).toBe('function');

    // Both on-chain Ops/personalSpace/daoSpace AND off-chain createEdit/buildRowsGql/entityId coexist on root
    expect(typeof root.Ops.entities.create).toBe('function');
    expect(typeof root.personalSpace.createSpace).toBe('function');
    expect(typeof root.daoSpace.createSpace).toBe('function');
    expect(typeof root.createEdit).toBe('function');
    expect(typeof root.buildRowsGql).toBe('function');
    expect(typeof root.entityId).toBe('function');
  });

  test('304 Not Modified, files.upload header x402, subscribe 402 retry, search multi-type & edits.list normalization', async () => {
    const root = await import('../index.js');
    const seenBodies: Record<string, unknown>[] = [];
    let subAttempts = 0;
    let fileAttempts = 0;
    const headerChallenge = Buffer.from(
      JSON.stringify({
        error: 'payment_required',
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            maxAmountRequired: '10000',
            asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            payTo: '0x3Ed6F949129f60F921b4b41C6665D40AF6302526',
          },
        ],
      }),
    ).toString('base64');

    const client = root.createGeoClient({
      relayUrl: 'https://relay.example.test',
      onPaymentRequired: async challenge => {
        expect(challenge.accepts.length).toBeGreaterThan(0);
        return 'paid-sig';
      },
      fetch: mockFetch((url, init) => {
        const h = new Headers(init?.headers);
        if (typeof init?.body === 'string') {
          try {
            seenBodies.push(JSON.parse(init.body) as Record<string, unknown>);
          } catch {
            // ignore non-JSON
          }
        }
        if (url.endsWith('/schema')) {
          return new Response(null, { status: 304, headers: { ETag: '"s-42"' } });
        }
        if (url.endsWith('/v1/files')) {
          fileAttempts += 1;
          if (!h.get('payment-signature')) {
            return new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': headerChallenge } });
          }
          return Response.json({
            blake3: 'c'.repeat(64),
            ref: `blake3:${'c'.repeat(64)}`,
            url: `https://f.geobrowser.io/${'c'.repeat(64)}`,
            contentType: 'application/pdf',
            size: 4,
            costUnits: 10,
            deduplicated: false,
          });
        }
        if (url.endsWith('/v1/subscribe')) {
          subAttempts += 1;
          if (!h.get('payment-signature')) {
            return new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': headerChallenge } });
          }
          return new Response('id: 1\nevent: snapshot\ndata: {"seq":1,"kind":"gql","result":{"rowCount":1}}\n\n', {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        if (url.endsWith('/v1/search')) {
          return Response.json({ query: 'orgs', results: [] });
        }
        if (url.endsWith('/proposals')) {
          return Response.json({ changeRequests: [{ id: ENTITY_ID, status: 'open', title: 'Edit 1' }] });
        }
        return Response.json({});
      }),
    });

    // 1. 304 throws typed GeoNotModifiedError with etag
    let err304: unknown;
    try {
      await client.spaces.schema(SPACE_ID, { ifNoneMatch: '"s-42"' });
    } catch (e) {
      err304 = e;
    }
    expect(root.isGeoNotModified(err304)).toBe(true);
    expect((err304 as InstanceType<typeof root.GeoNotModifiedError>).etag).toBe('"s-42"');

    // 2. files.upload parses header-only PAYMENT-REQUIRED x402 challenge & retries once
    const uploaded = await client.files.upload(new Uint8Array([1, 2, 3, 4]), { contentType: 'application/pdf' });
    expect(fileAttempts).toBe(2);
    expect(uploaded.contentType).toBe('application/pdf');

    // 3. subscribe retries on 402 using header-only PAYMENT-REQUIRED challenge
    const evs: string[] = [];
    for await (const ev of client.subscribe('MATCH (n) RETURN n LIMIT 1', { spaceId: SPACE_ID })) {
      evs.push(ev.event);
    }
    expect(subAttempts).toBe(2);
    expect(evs).toEqual(['snapshot']);

    // 4. search sends ONLY typeIds (not redundant typeId) when > 1 type ID is passed
    await client.search({ query: 'orgs', spaceId: SPACE_ID, typeIds: [PROP_ID, TYPE_ID] });
    const searchBody = seenBodies.find(b => b.query === 'orgs');
    expect(searchBody?.typeId).toBeUndefined();
    expect(searchBody?.typeIds).toEqual([TYPE_ID, PROP_ID].sort());

    // 5. edits.list normalizes `{ changeRequests }` -> `{ edits }`
    const listed = await client.edits.list(SPACE_ID);
    expect(listed.edits).toHaveLength(1);
    expect(listed.edits[0]?.title).toBe('Edit 1');
  });

  test('supports cellFormat=typed, reading snapshot pinning in iterate, strictErrors, and detached blob reads', async () => {
    const seenBodies: Record<string, unknown>[] = [];
    const seenHeaders: (string | null)[] = [];
    let queryCalls = 0;
    const digest = 'ab'.repeat(32);

    const client = createGeoClient({
      relayUrl: 'https://relay.strict.test',
      fetch: mockFetch((url, init) => {
        const h = new Headers(init?.headers);
        seenHeaders.push(h.get('x-geo-error-status'));
        if (url.endsWith('/v1/query')) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          seenBodies.push(body);
          queryCalls += 1;
          if (body.query === 'NOT VALID GQL SYNTAX') {
            return Response.json(
              {
                error: 'query_refused',
                category: 'DefiniteRefusal',
                code: 'MalformedRequest',
                codeNumber: 80,
                field: 'query',
                hint: 'Invalid GQL syntax',
              },
              { status: 422 },
            );
          }
          if (body.query === 'MATCH (bad) RETURN bad') {
            return Response.json(
              {
                ok: false,
                error: 'query_refused',
                category: 'NotFoundOrRestricted',
                code: 404,
                codeName: 'SpaceNotFound',
                hint: 'Space not found',
              },
              { status: 404 },
            );
          }
          if (queryCalls === 1) {
            return Response.json({
              ok: true,
              spaceIds: [SPACE_ID],
              reading: 'deadbeef0102',
              columns: ['n'],
              rows: [{ n: { type: 'entity', refKind: 'entity', id: ENTITY_ID } }],
              rowCount: 1,
              hasMore: true,
              nextCursor: 'cur_2',
            });
          }
          return Response.json({
            ok: true,
            spaceIds: [SPACE_ID],
            reading: 'deadbeef0102',
            columns: ['n'],
            rows: [{ n: { type: 'entity', refKind: 'entity', id: PROP_ID } }],
            rowCount: 1,
            hasMore: false,
            nextCursor: null,
          });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/blobs/${digest}`)) {
          expect(url).toContain('byteLength=4096');
          expect(url).toContain('codec=2');
          return new Response(new Uint8Array([10, 20, 30, 40]), {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' },
          });
        }
        return Response.json({});
      }),
    });

    const rows: unknown[] = [];
    for await (const row of client.iterate('MATCH (n) RETURN n LIMIT 1', {
      spaceId: SPACE_ID,
      cellFormat: 'typed',
      strictErrors: true,
    })) {
      rows.push(row);
    }
    expect(rows).toHaveLength(2);
    expect(seenBodies[0]?.cellFormat).toBe('typed');
    expect(seenBodies[0]?.reading).toBeUndefined();
    expect(seenBodies[1]?.reading).toBe('deadbeef0102');
    expect(seenHeaders[0]).toBe('strict');

    let strictErr: unknown;
    try {
      await client.query('MATCH (bad) RETURN bad', { spaceId: SPACE_ID, strictErrors: true });
    } catch (e) {
      strictErr = e;
    }
    expect(strictErr).toBeInstanceOf(GeoQueryRefusalError);
    expect((strictErr as GeoQueryRefusalError).status).toBe(404);
    expect((strictErr as GeoQueryRefusalError).codeName).toBe('SpaceNotFound');

    let syntaxErr: unknown;
    try {
      await client.query('NOT VALID GQL SYNTAX', { spaceId: SPACE_ID });
    } catch (e) {
      syntaxErr = e;
    }
    expect(syntaxErr).toBeInstanceOf(GeoQueryRefusalError);
    expect((syntaxErr as GeoQueryRefusalError).status).toBe(422);
    expect((syntaxErr as GeoQueryRefusalError).queryCode).toBe(80);
    expect((syntaxErr as GeoQueryRefusalError).codeName).toBe('MalformedRequest');

    const bytes = await client.blob(SPACE_ID, { digest, byteLength: 4096, codec: 2 });
    expect([...bytes]).toEqual([10, 20, 30, 40]);
  });

  test('v1 freeze: 4-kind GeoReadScope, perspectives, topics, proposals, branches.query, and Geo-* headers', async () => {
    const TOPIC_ID = '88888888888848888888888888888888';
    const PROPOSAL_ID = '99999999999949998999999999999999';
    const seen: Array<{ method: string; url: string; body?: unknown }> = [];
    let observedCredits: number | undefined;
    let observedReading: string | undefined;

    const client = createGeoClient({
      relayUrl: 'https://relay.test',
      onRateLimit: info => {
        observedCredits = info.creditsRemaining;
        observedReading = info.reading;
      },
      fetch: mockFetch((url, init) => {
        const parsedBody = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
        seen.push({ method: init?.method ?? 'GET', url, body: parsedBody });
        if (url.endsWith('/v1/perspectives')) {
          return Response.json({
            perspectives: [{ id: SPACE_ID, name: 'Geo Public', isDefault: true }],
          });
        }
        if (url.includes(`/v1/topics/${TOPIC_ID}/candidates`)) {
          return Response.json({
            topicId: TOPIC_ID,
            perspectiveId: SPACE_ID,
            primarySpaceId: SPACE_ID,
            candidates: [{ spaceId: SPACE_ID, rank: 0 }],
          });
        }
        if (url.includes('/v1/query')) {
          return Response.json(
            {
              ok: true,
              spaceIds: [SPACE_ID],
              reading: 'cafebabe01',
              columns: ['n'],
              rows: [{ n: ENTITY_ID }],
              rowCount: 1,
              hasMore: false,
              nextCursor: null,
            },
            {
              headers: {
                'Geo-Credits-Remaining': '9995',
                'Geo-Reading': 'cafebabe01',
                'Geo-Query-Cost': '5',
              },
            },
          );
        }
        if (url.includes(`/v1/proposals/${PROPOSAL_ID}/reviews`)) {
          return Response.json({ id: PROPOSAL_ID, title: 'Fix', status: 'approved' });
        }
        if (url.includes(`/v1/spaces/${SPACE_ID}/entities`)) {
          const isPage2 = Boolean(parsedBody?.cursor);
          return Response.json({
            spaceId: SPACE_ID,
            typeId: TYPE_ID,
            reading: 'feedface02',
            rows: [{ id: isPage2 ? PROP_ID : ENTITY_ID, name: isPage2 ? 'Two' : 'One' }],
            hasMore: !isPage2,
            nextCursor: isPage2 ? null : 'ent_cur_2',
          });
        }
        return Response.json({});
      }),
    });

    const persp = await client.perspectives.list();
    expect(persp.perspectives[0]?.isDefault).toBe(true);

    const cands = await client.topics.candidates(TOPIC_ID);
    expect(cands.primarySpaceId).toBe(SPACE_ID);

    const topicQ = await client.query('MATCH (n) RETURN n LIMIT 1', {
      scope: { kind: 'topic', topicId: TOPIC_ID, downDepth: 16, candidates: true },
    });
    expect(isGeoQueryRefusal(topicQ)).toBe(false);
    expect(observedCredits).toBe(9995);
    expect(observedReading).toBe('cafebabe01');
    expect(seen.find(r => r.url.endsWith('/v1/query'))?.body).toMatchObject({
      scope: { kind: 'topic', topicId: TOPIC_ID, downDepth: 16, candidates: true },
    });

    await client.branches.query(BRANCH_ID, 'MATCH (n) RETURN n LIMIT 1', { includeDraft: false });
    const branchReq = seen.filter(r => r.url.endsWith('/v1/query'))[1];
    expect(branchReq?.body).toMatchObject({
      scope: { kind: 'branch', branchId: BRANCH_ID, includeDraft: false },
    });

    const reviewed = await client.proposals.review(PROPOSAL_ID, { decision: 'approve', note: 'LGTM' });
    expect(reviewed.status).toBe('approved');
    expect(seen.find(r => r.url.includes('/reviews'))?.body).toEqual({ decision: 'approve', note: 'LGTM' });

    const iterated: string[] = [];
    for await (const row of client.spaces.iterateEntities(SPACE_ID, { typeId: TYPE_ID, cellFormat: 'typed' })) {
      iterated.push(row.id);
    }
    expect(iterated).toEqual([ENTITY_ID, PROP_ID]);
    const page2Body = seen.find(r => r.url.includes(`/v1/spaces/${SPACE_ID}/entities`) && r.method === 'POST')
      ?.body as Record<string, unknown>;
    expect(page2Body?.reading).toBe('feedface02');
    expect(page2Body?.cursor).toBe('ent_cur_2');
  });
});
