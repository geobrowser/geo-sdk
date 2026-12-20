import { describe, expect, it } from 'bun:test';
import { askKnowledgeGraph, buildHierarchyScope, resetAskClientState } from '../src/search/ask.js';

describe('askKnowledgeGraph single-RTT POST /v1/ask client (geo-db#31, #48)', () => {
  it('issues 1 HTTP RTT, passes hierarchy scope, and preserves directValues + degradedLegs', async () => {
    resetAskClientState();
    let calls = 0;
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          answerKind: 'property_factoid',
          directValues: [{ kind: 'scalar', value: 14094034, unit: 'people' }],
          entities: [
            {
              id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              spaceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              name: 'Tokyo',
              score: 0.95,
              lexicalScore: 0.88,
              vectorScore: 0.92,
              rerankScore: 0.97,
              matchedLegs: 3,
            },
          ],
          compiledPlan: { ir: { answerKind: 'property_factoid' }, gql: 'MATCH (n) RETURN n' },
          reading: 'deadbeef',
          degradedLegs: ['rerank'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const scope = buildHierarchyScope('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'down');
    const [r1, r2] = await Promise.all([
      askKnowledgeGraph({
        question: 'What is the population of Tokyo?',
        scope,
        relayOrigin: 'https://relay.example.test',
        fetchImpl: mockFetch,
      }),
      askKnowledgeGraph({
        question: 'What is the population of Tokyo?',
        scope,
        relayOrigin: 'https://relay.example.test',
        fetchImpl: mockFetch,
      }),
    ]);

    expect(calls).toBe(1); // Singleflight deduplicated concurrent identical asks
    expect(capturedUrl).toBe('https://relay.example.test/v1/ask');
    expect((capturedBody.scope as Record<string, unknown>).kind).toBe('hierarchy');
    expect(r1.answerKind).toBe('property_factoid');
    expect(r1.directValues[0]?.value).toBe(14094034);
    expect(r1.entities[0]?.lexicalScore).toBe(0.88);
    expect(r1.entities[0]?.vectorScore).toBe(0.92);
    expect(r1.entities[0]?.rerankScore).toBe(0.97);
    expect(r1.degradedLegs).toEqual(['rerank']);
    expect(r2.reading).toBe('deadbeef');
  });

  it('falls back cleanly to POST /v1/search (fusion=dbsf) when an older Relay returns 404', async () => {
    resetAskClientState();
    const urls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/v1/ask')) return new Response('not found', { status: 404 });
      return new Response(
        JSON.stringify({
          results: [{ id: 'cccccccccccccccccccccccccccccccc', name: 'Preservation Hall', score: 0.9 }],
          degradedLegs: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await askKnowledgeGraph({
      question: 'jazz clubs in New Orleans',
      relayOrigin: 'https://legacy-relay.example.test',
      fetchImpl: mockFetch,
    });
    expect(urls).toEqual(['https://legacy-relay.example.test/v1/ask', 'https://legacy-relay.example.test/v1/search']);
    expect(res.entities[0]?.name).toBe('Preservation Hall');
  });
});
