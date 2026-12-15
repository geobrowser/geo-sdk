# `@geoprotocol/geo-sdk`

Unified TypeScript SDK for building apps, agents, and clients on **Geo** — supporting both **off-chain GeoDB / Relay workflows** and **on-chain GRC-20 space & governance workflows** in a single package.

## Install

```bash
npm install @geoprotocol/geo-sdk
```

## Quick Start

### Off-Chain & Unified Client: Querying, Searching, Files & Edits via Relay

```ts
import { createGeoClient, createEdit, GeoTestnetConfig } from '@geoprotocol/geo-sdk';

// Off-chain Relay client (or pass `network: GeoTestnetConfig` alongside `relayUrl` for ONE unified client!)
const geo = createGeoClient({
  relayUrl: 'https://relay.geobrowser.io',
  auth: process.env.GEO_RELAY_TOKEN,
});

// Hybrid BM25 + Voyage-4 semantic search
const hits = await geo.search({ query: 'restaurants in Tokyo', mode: 'hybrid', limit: 10 });

// Parameterized ISO GQL (or pass `lang: 'geoql'` for low-level GeoQL)
const schema = await geo.ontology();
const res = await geo.query('MATCH (n:Restaurant) RETURN n.Name AS name LIMIT 10', { spaceId });
const rows = await geo.rows(spaceId, { typeId, properties: [namePropId] });
const batch = await geo.entities({ spaceIds: [spaceId], entityIds: [entityId] });

// Real-time reactive SSE subscription
for await (const ev of geo.subscribe('MATCH (n:Restaurant) RETURN n.Name LIMIT 10', { spaceId })) {
  console.log(ev.event, ev.result);
}

// 1-call idempotent edit publish (or propose from a branch)
await geo.edits.publish(spaceId, {
  edit: createEdit().entity('$x', e => e.name('Kyoto')).build(),
  title: 'Add Kyoto',
});
```

### On-Chain: Personal Spaces, DAO Spaces, GRC-20 Ops & Wallets

```ts
import { createGeoClient, GeoTestnetConfig, Ops, personalSpace, daoSpace } from '@geoprotocol/geo-sdk';

const onchain = createGeoClient({ network: GeoTestnetConfig });

const { ops } = Ops.entities.create({ name: 'Geo', description: 'Decentralized knowledge graph' });
const { cid, editId, to, calldata } = await onchain.personalSpaces.publishEdit({
  name: 'Add Geo',
  spaceId,
  ops,
  author: spaceId,
});
```

## Subpath Exports (Tree-Shakeable)

- `@geoprotocol/geo-sdk` — Unified root barrel (on-chain + off-chain, overloaded `createGeoClient`, plus explicit `createOnchainGeoClient` & `createRelayGeoClient`)
- `@geoprotocol/geo-sdk/lite` — Zero-`viem` entry point (GRC-20 `Ops`, IDs, constants + full off-chain Relay SDK)
- `@geoprotocol/geo-sdk/relay` — Off-chain Relay client, GQL/GeoQL/Edit/x402 builders (zero blockchain deps)
- `@geoprotocol/geo-sdk/search` — Shared semantic search engine (Ontology DAG, QueryIR, GQL compiler, DBSF/MMR scorer, Voyage reranker)
- `@geoprotocol/geo-sdk/gql`, `./geoql`, `./edit`, `./identity`, `./x402` — Individual off-chain modules
- `@geoprotocol/geo-sdk/ops`, `./client`, `./networks`, `./contracts`, `./abis` — Individual on-chain modules

## Scripts

```bash
bun run build          # Compile TypeScript (NodeNext ESM + .d.ts)
bun run test           # Run both on-chain (vitest) and Relay/search (bun test) suites
bun run test:onchain   # Run on-chain unit tests (vitest)
bun run test:relay     # Run Relay & semantic search tests (bun test)
```
