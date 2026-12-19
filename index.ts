/**
 * Unified `@geoprotocol/geo-sdk` entry point supporting both:
 *   - On-chain workflows: GRC-20 `Ops`, `personalSpace`, `daoSpace`, wallets, IPFS, ranks, networks
 *   - Off-chain Relay workflows: ISO GQL, GeoQL, hybrid/vector search, ontology, declarative edits,
 *     branches, edits, files, billing, webhooks, MCP, and x402 payments.
 */

import {
  type Client,
  type CreateGeoClientParams,
  createGeoClient as createOnchainGeoClientImpl,
} from './src/client.js';
import { createGeoClient as createRelayGeoClientImpl, type GeoClient } from './src/relay/client.js';
import type { GeoClientOptions } from './src/relay/types.js';

// ── Unified `createGeoClient` (on-chain `{ network }`, off-chain `{ relayUrl? }`, or BOTH `{ network, relayUrl }`) ──
export { createGeoClient as createOnchainGeoClient } from './src/client.js';
export { createGeoClient as createRelayGeoClient } from './src/relay/client.js';

export type UnifiedGeoClientOptions = GeoClientOptions & CreateGeoClientParams;
export type ComposedGeoClientOptions = GeoClientOptions & {
  /** Optional isolated on-chain GRC-20 v2 client config attached as `geo.onchain` (zero key collision). */
  readonly onchain?: CreateGeoClientParams;
  readonly network?: never;
};
export type UnifiedGeoClient = GeoClient &
  Omit<Client, 'entities'> & {
    /** Explicit handle to the on-chain client (including `onchain.entities.delete(...)`). */
    readonly onchain: Client;
  };
export type ComposedGeoClient = GeoClient & {
  readonly onchain?: Client;
};

export function createGeoClient(config?: ComposedGeoClientOptions): ComposedGeoClient;
export function createGeoClient(params: UnifiedGeoClientOptions & { relayUrl: string }): UnifiedGeoClient;
export function createGeoClient(params: CreateGeoClientParams): Client;
export function createGeoClient(
  paramsOrConfig?: ComposedGeoClientOptions | UnifiedGeoClientOptions | CreateGeoClientParams,
): ComposedGeoClient | UnifiedGeoClient | Client {
  if (paramsOrConfig && 'network' in paramsOrConfig && paramsOrConfig.network !== undefined) {
    const onchain = createOnchainGeoClientImpl(paramsOrConfig as CreateGeoClientParams);
    if ('relayUrl' in paramsOrConfig && typeof paramsOrConfig.relayUrl === 'string') {
      const relay = createRelayGeoClientImpl(paramsOrConfig as GeoClientOptions);
      const { entities: _onchainEntities, ...onchainRest } = onchain;
      return { ...onchainRest, ...relay, onchain };
    }
    return onchain;
  }
  const relay = createRelayGeoClientImpl(paramsOrConfig as GeoClientOptions | undefined);
  if (paramsOrConfig && 'onchain' in paramsOrConfig && paramsOrConfig.onchain !== undefined) {
    return { ...relay, onchain: createOnchainGeoClientImpl(paramsOrConfig.onchain) };
  }
  return relay;
}

// ── On-chain Geo SDK exports (v0.x compatible) ──
export { Account } from './src/account.js';
export { DataBlock, TextBlock } from './src/blocks.js';
export * as Base58 from './src/core/base58.js';
export { getChecksumAddress } from './src/core/get-checksum-address.js';
export * as daoSpace from './src/dao-space/index.js';
export * as Encoding from './src/encoding.js';
export {
  DEFAULT_VOTING_SETTINGS,
  daysToSeconds,
  getAcceptEditorArguments,
  getAcceptSubspaceArguments,
  getCalldataForSpaceGovernanceType,
  getCreateDaoSpaceCalldata,
  getCreatePersonalSpaceCalldata,
  getProcessGeoProposalArguments,
  getRemoveEditorArguments,
  getRemoveSubspaceArguments,
  MINIMUM_EXECUTION_GRACE_PERIOD,
  MINIMUM_EXECUTION_GRACE_PERIOD_DAYS,
  MINIMUM_VOTING_DURATION,
  MINIMUM_VOTING_DURATION_DAYS,
  percentageToRatio,
  toContractVotingSettings,
  validateIpfsUri,
  validateVotingSettingsInput,
} from './src/encodings/index.js';
/**
 * @deprecated Use `Ops` for pure operation builders and `createGeoClient({ network })`
 * for API, storage, image, comment, entity-delete, and transaction workflows.
 */
export * as Graph from './src/graph/index.js';
export { Id } from './src/id.js';
export * as IdUtils from './src/id-utils.js';
export * as Ipfs from './src/ipfs.js';
export { defineGeoNetworkConfig, GeoTestnetConfig } from './src/networks.js';
export * as Ops from './src/ops/index.js';
export * as personalSpace from './src/personal-space/index.js';
export { Position } from './src/position.js';
export * as Rank from './src/ranks/index.js';
// ── Off-chain / Relay Geo SDK exports ──
export {
  type GeoClient,
  GeoNotModifiedError,
  GeoPaymentRequiredError,
  GeoQueryRefusalError,
  GeoRelayError,
  isGeoNotModified,
  isGeoQueryRefusal,
  verifyGeoWebhookSignature,
} from './src/relay/client.js';
export { createEdit, GeoEditBuilder, GeoEntityBuilder } from './src/relay/edit-builder.js';
export {
  type BuildEntityCardGeoqlOptions,
  buildEntityCardGeoql,
  decodeEntityCardGeoqlPages,
} from './src/relay/geoql-builder.js';
export {
  type BuildRowsGqlInput,
  type BuiltRowsGql,
  buildEntityGql,
  buildRowsGql,
  type GeoGqlFilterOp,
  type GeoGqlOrderSpec,
  type GeoGqlWhereRule,
  parseOrderSpec,
  parseWhereRules,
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
  isValidUuidV4,
  normalizeHexId,
  ONTOLOGY_SPACE_ID,
  randomUuidHex,
  SYS,
} from './src/relay/identity.js';
export {
  DEFAULT_MEDIA_CDN_ORIGIN,
  extractBlake3Digest,
  MEDIA_SPACE_ID,
  normalizeBlake3Digest,
  resolveMediaUrl,
} from './src/relay/media.js';
export type * from './src/relay/types.js';
export {
  BASE_MAINNET_CAIP2,
  BASE_MAINNET_CHAIN_ID,
  BASE_MAINNET_USDC,
  buildEip3009TypedData,
  type CreateX402PaymentHandlerOptions,
  createX402PaymentHandler,
  type Eip3009Authorization,
  type Eip3009TypedData,
  encodeX402PaymentSignature,
  parseEvmChainId,
  randomBytes32Hex,
} from './src/relay/x402.js';
export { GraphUrl } from './src/scheme.js';
export { ContentIds, NetworkIds, SystemIds } from './src/system-ids.js';
export * from './src/types.js';
export {
  type CreateGeoWalletClientParams,
  createGeoWalletClient,
  type GeoWalletClient,
  type GeoWalletPublicClient,
} from './src/wallet.js';
