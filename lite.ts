/**
 * Lightweight entry point that re-exports everything from `@geoprotocol/geo-sdk`
 * that does NOT depend on `viem` (both GRC-20/ID utilities AND the full off-chain Relay SDK).
 */
export { Account } from './src/account.js';
export { DataBlock, TextBlock } from './src/blocks.js';
export * as Base58 from './src/core/base58.js';
export { getChecksumAddress } from './src/core/get-checksum-address.js';
export * as Encoding from './src/encoding.js';
export * as Graph from './src/graph/index.js';
export { Id } from './src/id.js';
export * as IdUtils from './src/id-utils.js';
export * as Ipfs from './src/ipfs.js';
export { defineGeoNetworkConfig, GeoTestnetConfig } from './src/networks.js';
export * as Ops from './src/ops/index.js';
export { Position } from './src/position.js';
export * as Rank from './src/ranks/index.js';
export { GraphUrl } from './src/scheme.js';
export { ContentIds, NetworkIds, SystemIds } from './src/system-ids.js';
export * from './src/types.js';

// Zero-viem off-chain Relay SDK exports
export {
  createGeoClient as createRelayGeoClient,
  GeoPaymentRequiredError,
  GeoQueryRefusalError,
  GeoRelayError,
  isGeoQueryRefusal,
  verifyGeoWebhookSignature,
  type GeoClient,
} from './src/relay/client.js';
export { createEdit, GeoEditBuilder, GeoEntityBuilder } from './src/relay/edit-builder.js';
export {
  buildEntityCardGeoql,
  decodeEntityCardGeoqlPages,
  type BuildEntityCardGeoqlOptions,
} from './src/relay/geoql-builder.js';
export {
  buildEntityGql,
  buildRowsGql,
  parseOrderSpec,
  parseWhereRules,
  type BuildRowsGqlInput,
  type BuiltRowsGql,
  type GeoGqlFilterOp,
  type GeoGqlOrderSpec,
  type GeoGqlWhereRule,
} from './src/relay/gql-builder.js';
export {
  blake2b,
  canonicalExternalId,
  DEFAULT_RELAY_URL,
  entityId,
  formatUuid,
  GEO,
  geoRef,
  isValidHexId,
  normalizeHexId,
  ONTOLOGY_SPACE_ID,
  randomUuidHex,
  SYS,
} from './src/relay/identity.js';
export {
  BASE_MAINNET_CAIP2,
  BASE_MAINNET_CHAIN_ID,
  BASE_MAINNET_USDC,
  buildEip3009TypedData,
  createX402PaymentHandler,
  encodeX402PaymentSignature,
  parseEvmChainId,
  randomBytes32Hex,
  type CreateX402PaymentHandlerOptions,
  type Eip3009Authorization,
  type Eip3009TypedData,
} from './src/relay/x402.js';
export type * from './src/relay/types.js';
