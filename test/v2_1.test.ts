import { describe, expect, test } from 'bun:test';
import { createGeoClient, createX402PaymentHandler } from '../src/index';

const SPACE_A = '10101010101041108110101010101010';
const SPACE_B = '20202020202042208220202020202020';
const ENTITY_1 = 'a19c345ab9866679b001d7d2138d88a1';
const PROP_EMB = 'b19c345ab9866679b001d7d2138d88b1';

describe('@geoprotocol/geo-sdk v2.1.0 APIs', () => {
  test('billing endpoints (balance, receipts, agent caps)', async () => {
    const seen: { method: string; url: string; body?: string }[] = [];
    const client = createGeoClient({
      relayUrl: 'https://relay.test',
      auth: 'geo_agt_deadbeef',
      fetch: (async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? init.body : undefined;
        seen.push({ method, url, body });

        if (url.endsWith('/v1/billing/balance')) {
          return Response.json({
            authenticated: true,
            freeLimit: 10000,
            freeUsed: 250,
            freeRemaining: 9750,
            resetAt: 0,
            creditsRemaining: 200000,
            lifetimeCredited: 200000,
            lifetimeTopUps: 1,
            unitsPerUsd: 10000,
            x402: {
              enabled: true,
              network: 'eip155:8453',
              asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
              payTo: '0x3Ed6F949129f60F921b4b41C6665D40AF6302526',
              priceAtomic: '20000000',
              creditsPerPayment: 200000,
            },
          });
        }
        if (url.endsWith('/v1/billing/receipts')) {
          return Response.json({
            receipts: [
              {
                txHash: '0xabc123',
                amountAtomic: '20000000',
                credits: 200000,
                network: 'eip155:8453',
                asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
                settledAt: 1765490000,
              },
            ],
          });
        }
        if (url.endsWith('/v1/billing/agent-caps')) {
          return Response.json({
            caps: [
              {
                tokenId: 'tok1',
                capUnits: 50000,
                usedUnits: 500,
                remainingUnits: 49500,
                windowMs: 0,
                resetAt: 0,
              },
            ],
          });
        }
        if (url.endsWith('/v1/billing/agent-caps/tok1') && method === 'PUT') {
          return Response.json({
            tokenId: 'tok1',
            capUnits: 50000,
            usedUnits: 0,
            remainingUnits: 50000,
            windowMs: 0,
            resetAt: 0,
            removed: false,
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });

    const bal = await client.billing.getBalance();
    expect(bal.freeRemaining).toBe(9750);
    expect(bal.creditsRemaining).toBe(200000);

    const rec = await client.billing.getReceipts();
    expect(rec.receipts[0]?.txHash).toBe('0xabc123');

    const cap = await client.billing.setAgentCap('tok1', { capUnits: 50000 });
    expect(cap.capUnits).toBe(50000);
    expect(cap.removed).toBe(false);

    const caps = await client.billing.getAgentCaps();
    expect(caps.caps).toHaveLength(1);
    expect(seen.map(s => s.method)).toEqual(['GET', 'GET', 'PUT', 'GET']);
  });

  test('cross-space batch, hybrid search, explain, and SSE subscribe', async () => {
    const calls: { url: string; method: string; headers: Headers; body?: string }[] = [];
    const client = createGeoClient({
      relayUrl: 'https://relay.test',
      fetch: (async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = typeof init?.body === 'string' ? init.body : undefined;
        calls.push({ url, method, headers, body });

        if (url.endsWith('/v1/knowledge/entities/batch')) {
          return Response.json({ spaceIds: [SPACE_A, SPACE_B], entities: [] });
        }
        if (url.endsWith('/v1/knowledge/search') && method === 'POST') {
          return Response.json({ query: 'rust', spaceId: SPACE_A, results: [] });
        }
        if (url.includes('/v1/knowledge/query?dryRun=true')) {
          return Response.json({ ok: true, explain: true, dryRun: true, kind: 'gql', spaceIds: [SPACE_A] });
        }
        if (url.endsWith('/v1/knowledge/subscribe')) {
          const sse =
            'retry: 3000\n\n' +
            'id: 1\nevent: snapshot\ndata: {"seq":1,"kind":"gql","etag":"\\"g-1\\"","result":{"rowCount":1}}\n\n' +
            'id: 2\nevent: delta\ndata: {"seq":2,"kind":"gql","etag":"\\"g-2\\"","result":{"rowCount":2}}\n\n';
          return new Response(sse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return Response.json({});
      }) as typeof fetch,
    });

    const batch = await client.entitiesCrossSpace({ spaceIds: [SPACE_A, SPACE_B], entityIds: [ENTITY_1] });
    expect(batch.spaceIds).toEqual([SPACE_A, SPACE_B]);

    await client.search({
      query: 'rust',
      spaceId: SPACE_A,
      mode: 'hybrid',
      propertyId: PROP_EMB,
      embedding: [0.1, 0.2, 0.3],
      metric: 'cosine',
      fusion: 'rrf',
    });
    expect(calls[1]?.method).toBe('POST');

    await client.queryGql({ spaceId: SPACE_A, query: 'MATCH (n) RETURN n.Name LIMIT 5', explain: true });
    expect(calls[2]?.url).toContain('dryRun=true');

    const events: { event: string; seq?: number }[] = [];
    for await (const ev of client.subscribe({ spaceId: SPACE_A, query: 'MATCH (n) RETURN n.Name LIMIT 5' })) {
      events.push({ event: ev.event, seq: ev.seq });
    }
    expect(events).toEqual([
      { event: 'snapshot', seq: 1 },
      { event: 'delta', seq: 2 },
    ]);
  });

  test('createX402PaymentHandler signs valid Base Mainnet proof and enforces maxUsdPerPayment cap', async () => {
    const handler = createX402PaymentHandler({
      address: '0x1111111111111111111111111111111111111111',
      maxUsdPerPayment: 20,
      signTypedData: async () => '0xsigned_agent_proof',
    });

    const okProof = await handler(
      {
        error: 'allotment_exceeded',
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            maxAmountRequired: '20000000',
            asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            payTo: '0x3Ed6F949129f60F921b4b41C6665D40AF6302526',
            resource: '/v1/knowledge/query',
            maxTimeoutSeconds: 60,
          },
        ],
      },
      { url: 'https://relay.geobrowser.io/v1/knowledge/query', path: '/v1/knowledge/query', method: 'POST' }
    );
    expect(typeof okProof).toBe('string');
    const decoded = JSON.parse(Buffer.from(okProof!, 'base64').toString('utf8'));
    expect(decoded.x402Version).toBe(2);
    expect(decoded.payload.signature).toBe('0xsigned_agent_proof');
    expect(decoded.payload.authorization.value).toBe('20000000');

    // Challenge above $20 cap is refused cleanly (returns null).
    const refused = await handler(
      {
        error: 'allotment_exceeded',
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            maxAmountRequired: '50000000',
            asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            payTo: '0x3Ed6F949129f60F921b4b41C6665D40AF6302526',
            resource: '/v1/knowledge/query',
          },
        ],
      },
      { url: 'https://relay.geobrowser.io/v1/knowledge/query', path: '/v1/knowledge/query', method: 'POST' }
    );
    expect(refused).toBeNull();
  });

  test('v2.2.0 billing.getUsage, media.upload (with 402 auto-retry), and media.presign', async () => {
    let uploadAttempts = 0;
    const seen: { method: string; url: string; contentType: string | null; payment: string | null }[] = [];
    const client = createGeoClient({
      relayUrl: 'https://relay.test',
      auth: 'geo_agt_deadbeef',
      onPaymentRequired: async () => 'signed_x402_proof_for_media',
      fetch: (async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        seen.push({
          method,
          url,
          contentType: headers.get('content-type'),
          payment: headers.get('payment-signature'),
        });

        if (url.endsWith('/v1/billing/usage')) {
          return Response.json({
            windowDays: 14,
            totalUnits: 125,
            totalRequests: 12,
            byCategory: {
              catalog: 5,
              schema: 5,
              rows: 10,
              entity: 10,
              search: 15,
              gql: 50,
              geoql: 0,
              batch: 5,
              subscribe: 5,
              mcp: 10,
              media: 10,
              other: 0,
            },
            daily: [{ day: '2026-12-11', units: 125, requests: 12 }],
          });
        }
        if (url.endsWith('/v1/media/upload')) {
          uploadAttempts += 1;
          if (!headers.get('payment-signature')) {
            return Response.json(
              {
                error: 'allotment_exceeded',
                x402Version: 2,
                accepts: [
                  {
                    scheme: 'exact',
                    network: 'eip155:8453',
                    maxAmountRequired: '20000000',
                    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
                    payTo: '0x3Ed6F949129f60F921b4b41C6665D40AF6302526',
                    resource: '/v1/media/upload',
                  },
                ],
              },
              { status: 402 }
            );
          }
          return Response.json({
            blake3: 'a'.repeat(64),
            ref: `blake3:${'a'.repeat(64)}`,
            url: `https://f.geobrowser.io/${'a'.repeat(64)}`,
            contentType: 'image/png',
            size: 16,
            costUnits: 10,
          });
        }
        if (url.endsWith('/v1/media/presign')) {
          return Response.json({
            blake3: 'b'.repeat(64),
            ref: `blake3:${'b'.repeat(64)}`,
            url: `https://f.geobrowser.io/${'b'.repeat(64)}`,
            uploadUrl: 'https://r2.example/geo-media/bbb?X-Amz-Signature=deadbeef',
            method: 'PUT',
            headers: {
              'Content-Type': 'image/webp',
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
            expiresAt: 1765490300,
            size: 2097152,
            costUnits: 20,
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });

    const usage = await client.billing.getUsage();
    expect(usage.windowDays).toBe(14);
    expect(usage.totalUnits).toBe(125);
    expect(usage.byCategory.media).toBe(10);
    expect(usage.daily[0]?.day).toBe('2026-12-11');

    const uploaded = await client.media.upload(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      { contentType: 'image/png' }
    );
    expect(uploadAttempts).toBe(2);
    expect(uploaded.ref).toBe(`blake3:${'a'.repeat(64)}`);
    expect(uploaded.costUnits).toBe(10);
    expect(seen[1]?.contentType).toBe('image/png');
    expect(seen[2]?.payment).toBe('signed_x402_proof_for_media');

    const presigned = await client.media.presign({
      blake3: 'b'.repeat(64),
      size: 2097152,
      contentType: 'image/webp',
    });
    expect(presigned.method).toBe('PUT');
    expect(presigned.costUnits).toBe(20);
    expect(presigned.uploadUrl).toContain('X-Amz-Signature=');
  });
});
