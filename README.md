# `@geoprotocol/geo-sdk` (v2 — Relay-first)

Unified, zero-dependency TypeScript SDK for reading, querying (**ISO GQL** and **GeoQL**), branching, and contributing to **both public and private Geo spaces** through Geo Relay — with built-in **rate-limit telemetry** and **x402 (`402 Payment Required`)** overage handling.

Defaults to `https://relay.geobrowser.io` and lets any app or developer configure a custom Relay server (staging, local `http://127.0.0.1:8080`, self-hosted community Relay, or a same-origin browser proxy).

## Quick start

```ts
import {
  buildRowsGql,
  createEdit,
  createGeoClient,
  entityId,
  geoRef,
} from '@geoprotocol/geo-sdk';

// Connects to https://relay.geobrowser.io by default
const geo = createGeoClient({
  relayUrl: process.env.GEO_RELAY_URL, // optional override
  auth: process.env.GEO_AGENT_TOKEN,   // optional for public reads, required for private workspaces/writes
  onRateLimit: info => {
    console.debug('Relay quota:', info.remaining, 'credits:', info.creditsRemaining);
  },
  // Optional x402 handler invoked automatically if the caller exceeds their free allotment
  onPaymentRequired: async challenge => signX402Payment(challenge),
});

// 1. Discover public spaces with inline schemas
const found = await geo.spaces.find('travel', { includeSchema: true });
const spaceId = found.spaces[0]!.id;

// 2. Run native ISO GQL (best for filtered, ranked, aggregated, multi-space directory queries)
const rows = await geo.queryGql({
  spaceIds: [spaceId],
  query: 'MATCH (n:`City`) WHERE n = $target RETURN n.Name AS name LIMIT 10',
  params: { target: geoRef(entityId('wikidata', 'Q42')) },
});

// 3. Or run parameterized GeoQL (best for nested multi-list screen trees & entity cards in 1 RTT)
const nested = await geo.queryGeoql({
  spaceId,
  doc: '.{ .version = 1, .select = .{ .types = .{ .field = "types", .args = .{ .first = 64 }, .select = .{ .name = true } } } }',
});

// 4. Fork a branch, apply a declarative geo-graph-edit/v1 edit, save, and open a Change Request
const branch = await geo.branches.create(spaceId, { name: 'add-observatory' });
const edit = createEdit()
  .entity('$station', e =>
    e
      .type(stationTypeId)
      .name('Mauna Loa Observatory')
      .setValue(elevationPropId, 3397, 'number')
  )
  .whenExpectedHead(0)
  .build();

await geo.branches.applyEdit(branch.id, edit);
await geo.branches.save(branch.id, { expectedHead: 0, label: 'Add Mauna Loa' });
await geo.changeRequests.open(branch.id, {
  sourceVersionSeq: 1,
  title: 'Add Mauna Loa Observatory',
});
```

## Run tests & build

```bash
bun test
bun run build
```
