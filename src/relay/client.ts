/**
 * Unified Relay-first client for Geo public and private knowledge spaces.
 *
 * Defaults to `https://relay.geobrowser.io` and allows developers to point to any Relay
 * instance (staging, localhost, self-hosted community Relay, or a same-origin browser proxy).
 */

import { DEFAULT_RELAY_URL, normalizeHexId, randomUuidHex } from './identity.js';
import type {
  GeoAgentCapsResponse,
  GeoAgentDeviceExchange,
  GeoAgentDeviceStart,
  GeoApiKeyCreated,
  GeoApiKeyCreateInput,
  GeoApiKeySummary,
  GeoAuthSession,
  GeoAuthTokenProvider,
  GeoBillingBalance,
  GeoBillingReceiptsResponse,
  GeoBillingUsage,
  GeoBranch,
  GeoBranchEditResult,
  GeoBranchSaveResult,
  GeoChangeRequest,
  GeoChangeRequestComment,
  GeoClientOptions,
  GeoDiffResult,
  GeoEntitiesBatchResponse,
  GeoEntitiesCrossSpaceBatchInput,
  GeoEntitiesCrossSpaceBatchResponse,
  GeoEntityCard,
  GeoEntityReadOptions,
  GeoFetchLike,
  GeoFilePresignInput,
  GeoFilePresignResult,
  GeoFileUploadInput,
  GeoFileUploadResult,
  GeoGeoqlQueryResponse,
  GeoGqlQueryRefusal,
  GeoGqlQueryResponse,
  GeoGqlQuerySuccess,
  GeoGraphEditV1,
  GeoObjectFinalizeResult,
  GeoObjectUploadGrant,
  GeoOntologySchema,
  GeoPerspectivesResponse,
  GeoProposal,
  GeoProposalReviewInput,
  GeoPublicSpacesResponse,
  GeoQueryOptions,
  GeoRateLimitInfo,
  GeoReadBlobInput,
  GeoReadScope,
  GeoRequestOptions,
  GeoRow,
  GeoRowsPage,
  GeoRowsQueryInput,
  GeoSearchInput,
  GeoSearchResponse,
  GeoSetAgentCapInput,
  GeoSetAgentCapResponse,
  GeoSpaceAccess,
  GeoSpaceEditPublishInput,
  GeoSpaceEditPublishResult,
  GeoSpaceSchema,
  GeoSubscribeEvent,
  GeoSubscribeOptions,
  GeoTopicCandidatesResponse,
  GeoTopicDetail,
  GeoTopicEntitiesQueryInput,
  GeoTopicsResponse,
  GeoVersionItem,
  GeoWebhookCreated,
  GeoWebhookCreateInput,
  GeoWebhookSummary,
  GeoWebhookTestResult,
  GeoWorkspacesResponse,
  GeoX402Challenge,
  GeoX402TopUpResult,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 10_000;

export class GeoRelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  readonly retryAfterMs?: number;

  constructor(status: number, code: string, options: { field?: string; message?: string; retryAfterMs?: number } = {}) {
    super(options.message ?? (options.field ? `${code} (${options.field})` : code));
    this.name = 'GeoRelayError';
    this.status = status;
    this.code = code;
    this.field = options.field;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export class GeoPaymentRequiredError extends GeoRelayError {
  readonly challenge: GeoX402Challenge;

  constructor(challenge: GeoX402Challenge) {
    super(402, challenge.error || 'payment_required', {
      message: `Geo Relay payment required (x402 v${challenge.x402Version})`,
    });
    this.name = 'GeoPaymentRequiredError';
    this.challenge = challenge;
  }
}

export class GeoQueryRefusalError extends GeoRelayError {
  readonly category: string;
  readonly queryCode: number;
  readonly codeName?: string;
  readonly span?: GeoGqlQueryRefusal['span'];
  readonly hint?: string;
  readonly didYouMean?: readonly string[];

  constructor(refusal: GeoGqlQueryRefusal, status = 422) {
    super(status, refusal.error || 'query_refused', {
      message: refusal.hint ?? `Geo query refused (${refusal.category}, code ${refusal.code})`,
    });
    this.name = 'GeoQueryRefusalError';
    this.category = refusal.category;
    this.queryCode = refusal.code;
    this.codeName = refusal.codeName;
    this.span = refusal.span;
    this.hint = refusal.hint;
    this.didYouMean = refusal.didYouMean;
  }
}

export class GeoNotModifiedError extends GeoRelayError {
  readonly etag?: string;

  constructor(etag?: string | null) {
    super(304, 'not_modified', { message: 'Resource not modified (304)' });
    this.name = 'GeoNotModifiedError';
    if (etag) this.etag = etag;
  }
}

export function isGeoNotModified(err: unknown): err is GeoNotModifiedError {
  return err instanceof GeoNotModifiedError || (err instanceof GeoRelayError && err.status === 304);
}

/** Type guard returning true when a `query` (GQL or GeoQL) response is a structured refusal. */
export function isGeoQueryRefusal(res: GeoGqlQueryResponse | GeoGeoqlQueryResponse): res is GeoGqlQueryRefusal {
  return res.ok === false;
}

function parseIntHeader(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function extractRateLimitInfo(headers: Headers): GeoRateLimitInfo | null {
  const limit = parseIntHeader(headers, 'x-ratelimit-limit');
  const remaining = parseIntHeader(headers, 'x-ratelimit-remaining');
  const resetAt = parseIntHeader(headers, 'x-ratelimit-reset');
  const creditsRemaining =
    parseIntHeader(headers, 'geo-credits-remaining') ?? parseIntHeader(headers, 'x-geo-credits-remaining');
  const paymentResponse = headers.get('payment-response') ?? undefined;
  const etag = headers.get('etag') ?? undefined;
  const queryCost = parseIntHeader(headers, 'geo-query-cost') ?? parseIntHeader(headers, 'x-geo-query-cost');
  const queryTimeMs = parseIntHeader(headers, 'geo-query-time-ms') ?? parseIntHeader(headers, 'x-geo-query-time-ms');
  const agentCapRemaining =
    parseIntHeader(headers, 'geo-agent-cap-remaining') ?? parseIntHeader(headers, 'x-geo-agent-cap-remaining');
  const reading = headers.get('geo-reading') ?? headers.get('x-geo-reading') ?? undefined;
  if (
    limit === undefined &&
    remaining === undefined &&
    resetAt === undefined &&
    creditsRemaining === undefined &&
    paymentResponse === undefined &&
    etag === undefined &&
    queryCost === undefined &&
    queryTimeMs === undefined &&
    agentCapRemaining === undefined &&
    reading === undefined
  ) {
    return null;
  }
  return {
    limit,
    remaining,
    resetAt,
    creditsRemaining,
    paymentResponse,
    etag,
    queryCost,
    queryTimeMs,
    agentCapRemaining,
    reading,
  };
}

function normalizeReadScope(scope: GeoReadScope): GeoReadScope {
  switch (scope.kind) {
    case 'spaces': {
      if (!scope.spaceIds.length) throw new Error('spaces scope requires non-empty spaceIds');
      return {
        kind: 'spaces',
        spaceIds: scope.spaceIds.map(id => normalizeHexId(id, 'spaceId')),
        ...(scope.versions ? { versions: scope.versions } : {}),
        ...(scope.composition ? { composition: scope.composition } : {}),
      };
    }
    case 'topic':
      return {
        kind: 'topic',
        topicId: normalizeHexId(scope.topicId, 'topicId'),
        ...(scope.perspectiveId ? { perspectiveId: normalizeHexId(scope.perspectiveId, 'perspectiveId') } : {}),
        ...(scope.downDepth !== undefined ? { downDepth: scope.downDepth } : {}),
        ...(scope.candidates !== undefined ? { candidates: scope.candidates } : {}),
        ...(scope.disagreement !== undefined ? { disagreement: scope.disagreement } : {}),
        ...(scope.resolve ? { resolve: scope.resolve } : {}),
        ...(scope.excludeSpaceIds?.length
          ? { excludeSpaceIds: scope.excludeSpaceIds.map(id => normalizeHexId(id, 'spaceId')) }
          : {}),
      };
    case 'branch':
      return {
        kind: 'branch',
        branchId: normalizeHexId(scope.branchId, 'branchId'),
        ...(scope.includeDraft !== undefined ? { includeDraft: scope.includeDraft } : {}),
      };
    case 'all':
      return {
        kind: 'all',
        ...(scope.filter ? { filter: scope.filter } : {}),
      };
  }
}

function decodeX402Header(rawHeader: string): Record<string, unknown> | null {
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad);
    let jsonText: string;
    if (typeof atob === 'function') {
      const bin = atob(padded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      jsonText = new TextDecoder().decode(bytes);
    } else if (typeof Buffer !== 'undefined') {
      jsonText = Buffer.from(padded, 'base64').toString('utf8');
    } else {
      return null;
    }
    const decoded = JSON.parse(jsonText);
    return decoded && typeof decoded === 'object' ? (decoded as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseX402Challenge(parsed: Record<string, unknown>, rawHeader: string | null): GeoX402Challenge {
  const fromHeader =
    rawHeader && (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) ? decodeX402Header(rawHeader) : null;
  const source = fromHeader ? { ...fromHeader, ...parsed } : parsed;
  const bodyAccepts = Array.isArray(parsed.accepts) ? (parsed.accepts as GeoX402Challenge['accepts']) : [];
  const headerAccepts =
    fromHeader && Array.isArray(fromHeader.accepts) ? (fromHeader.accepts as GeoX402Challenge['accepts']) : [];
  const accepts = bodyAccepts.length > 0 ? bodyAccepts : headerAccepts;
  const freeAllotment =
    source.freeAllotment && typeof source.freeAllotment === 'object'
      ? (source.freeAllotment as GeoX402Challenge['freeAllotment'])
      : undefined;
  return {
    error: typeof source.error === 'string' ? source.error : 'payment_required',
    x402Version: typeof source.x402Version === 'number' ? source.x402Version : 2,
    accepts,
    freeAllotment,
    ...(rawHeader ? { rawHeader } : {}),
  };
}

function normalizeRelayBase(raw?: string): { baseUrl: string; isRelative: boolean; host?: string } {
  const trimmed = (raw?.trim() || DEFAULT_RELAY_URL).replace(/\/+$/, '');
  if (trimmed.startsWith('/')) {
    return { baseUrl: trimmed, isRelative: true };
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported Geo Relay URL protocol: ${parsed.protocol}`);
  }
  return {
    baseUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
    isRelative: false,
    host: parsed.host,
  };
}

async function resolveAuthToken(
  override: string | null | undefined,
  provider: GeoAuthTokenProvider,
): Promise<string | null> {
  if (override !== undefined) return override?.trim() || null;
  if (typeof provider === 'function') {
    const val = await provider();
    return val?.trim() || null;
  }
  return provider?.trim() || null;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return undefined;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += view[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export interface GeoClient {
  /** Public Relay base URL (e.g. `https://relay.geobrowser.io` or custom Relay). */
  readonly relayUrl: string;
  /** Transport origin used for HTTP calls (equals `relayUrl` unless `apiOrigin` was set). */
  readonly apiOrigin: string;
  /** Streamable HTTP MCP endpoint (`${relayUrl}/v1/mcp`). */
  readonly mcpUrl: string;
  /** OpenAPI 3.1 schema URL (`${relayUrl}/v1/agent/openapi.json`). */
  readonly openApiUrl: string;

  readonly perspectives: {
    /** Lists available Perspectives for Topic resolution (`GET /v1/perspectives`). */
    list(options?: GeoRequestOptions): Promise<GeoPerspectivesResponse>;
  };

  readonly topics: {
    /** Lists or searches Topics under a Perspective (`GET /v1/topics`). */
    list(
      input?: { query?: string; perspectiveId?: string; limit?: number },
      options?: GeoRequestOptions,
    ): Promise<GeoTopicsResponse>;
    /** Returns Topic metadata, resolved primary Space, and candidates (`GET /v1/topics/{id}`). */
    get(topicId: string, input?: { perspectiveId?: string }, options?: GeoRequestOptions): Promise<GeoTopicDetail>;
    /** Lists competing candidate Spaces for a Topic (`GET /v1/topics/{id}/candidates`). */
    candidates(
      topicId: string,
      input?: { perspectiveId?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoTopicCandidatesResponse>;
    /** Returns schema of the Topic's resolved primary Space (`GET /v1/topics/{id}/schema`). */
    schema(topicId: string, input?: { perspectiveId?: string }, options?: GeoRequestOptions): Promise<GeoSpaceSchema>;
    /** Lists typed entities under a Topic scope (`GET /v1/topics/{id}/entities`). */
    entities(
      topicId: string,
      input: GeoTopicEntitiesQueryInput,
      options?: GeoRequestOptions,
    ): Promise<GeoGeoqlQueryResponse>;
    /** Fetches one entity under a Topic scope (`GET /v1/topics/{id}/entities/{entityId}`). */
    entity(
      topicId: string,
      entityId: string,
      input?: {
        perspectiveId?: string;
        downDepth?: number;
        candidates?: boolean;
        disagreement?: boolean;
        reading?: string;
        cellFormat?: 'plain' | 'typed';
      },
      options?: GeoRequestOptions,
    ): Promise<GeoGeoqlQueryResponse>;
  };

  readonly spaces: {
    listPublic(input?: { limit?: number }, options?: GeoRequestOptions): Promise<GeoPublicSpacesResponse>;
    find(
      query: string,
      input?: { limit?: number; includeSchema?: boolean; schemaLimit?: number },
      options?: GeoRequestOptions,
    ): Promise<GeoPublicSpacesResponse>;
    listWorkspaces(input?: { after?: string }, options?: GeoRequestOptions): Promise<GeoWorkspacesResponse>;
    access(spaceId: string, options?: GeoRequestOptions): Promise<GeoSpaceAccess>;
    schema(spaceId: string, options?: GeoRequestOptions): Promise<GeoSpaceSchema>;
    versions(
      spaceId: string,
      input?: { limit?: number; before?: number },
      options?: GeoRequestOptions,
    ): Promise<{ versions: readonly GeoVersionItem[]; hasMore?: boolean }>;
    versionDiff(
      spaceId: string,
      versionSeq: number,
      input?: { entityId?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoDiffResult>;
    entityVersions(
      spaceId: string,
      entityId: string,
      input?: { limit?: number; before?: number },
      options?: GeoRequestOptions,
    ): Promise<{ versions: readonly GeoVersionItem[] }>;
    /** Paginated typed entities in one Space (canonical alias of `rows`). */
    entities(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): Promise<GeoRowsPage>;
    /** Async generator paginating typed entities with automatic `reading` snapshot pinning. */
    iterateEntities(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): AsyncIterable<GeoRow>;
    /** Hydrates one entity in a Space (`GET /v1/spaces/{id}/entities/{entityId}`). */
    entity(spaceId: string, entityId: string, options?: GeoEntityReadOptions): Promise<GeoEntityCard>;
    /** Streams raw bytes of a detached GeoDB value (`GET /v1/spaces/{id}/blobs/{digest}`). */
    blob(spaceId: string, input: GeoReadBlobInput, options?: GeoRequestOptions): Promise<Uint8Array>;
  };

  /** Canonical Geo Ontology schema (`GET /v1/ontology`, including 534+ Types & `subtypeOf` DAG). */
  ontology(options?: GeoRequestOptions): Promise<GeoOntologySchema>;
  /**
   * Executes a parameterized ISO GQL (default) or GeoQL (`lang: 'geoql'`) query over 1..32 spaces.
   */
  query(query: string, options: GeoQueryOptions & { readonly lang: 'geoql' }): Promise<GeoGeoqlQueryResponse>;
  query(query: string, options: GeoQueryOptions & { readonly lang?: 'gql' }): Promise<GeoGqlQueryResponse>;
  /** Async generator paginating through all rows of an ISO GQL query via `nextCursor`. */
  iterate(
    query: string,
    options: GeoQueryOptions & { readonly lang?: 'gql' },
  ): AsyncIterable<GeoGqlQuerySuccess['rows'][number]>;
  rows(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): Promise<GeoRowsPage>;
  /** Async generator paginating through all typed rows of a space via `nextCursor`. */
  iterateRows(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): AsyncIterable<GeoRow>;
  entity(spaceId: string, entityId: string, options?: GeoEntityReadOptions): Promise<GeoEntityCard>;
  /** Streams raw bytes of a detached GeoDB value (`GET /v1/spaces/{spaceId}/blobs/{digest}`). */
  blob(spaceId: string, input: GeoReadBlobInput, options?: GeoRequestOptions): Promise<Uint8Array>;
  /** Batch hydrate entities in one space (`entities(spaceId, entityIds)`) or across 1..32 spaces (`entities({ spaceIds, entityIds })`). */
  entities(
    spaceId: string,
    entityIds: readonly string[],
    options?: GeoRequestOptions,
  ): Promise<GeoEntitiesBatchResponse>;
  entities(
    input: GeoEntitiesCrossSpaceBatchInput,
    options?: GeoRequestOptions,
  ): Promise<GeoEntitiesCrossSpaceBatchResponse>;
  search(input: GeoSearchInput, options?: GeoRequestOptions): Promise<GeoSearchResponse>;
  /** Real-time reactive SSE subscription (`POST /v1/subscribe`) matching `query(str, opts)`. */
  subscribe<T = unknown>(query: string, options: GeoSubscribeOptions): AsyncIterable<GeoSubscribeEvent<T>>;

  readonly branches: {
    list(
      spaceId: string,
      input?: { status?: 'active' | 'all' },
      options?: GeoRequestOptions,
    ): Promise<{ branches: readonly GeoBranch[] }>;
    create(
      spaceId: string,
      input: { name: string; baseVersionSeq?: number; visibility?: 'personal' | 'shared'; key?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoBranch>;
    get(branchId: string, options?: GeoRequestOptions): Promise<GeoBranch>;
    applyEdit(
      branchId: string,
      edit: GeoGraphEditV1,
      input?: { key?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoBranchEditResult>;
    save(
      branchId: string,
      input: { expectedHead: number; label: string; key?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoBranchSaveResult>;
    discard(
      branchId: string,
      input: { expectedHead: number; key?: string },
      options?: GeoRequestOptions,
    ): Promise<Record<string, unknown>>;
    diff(
      branchId: string,
      input?: { against?: 'base' | 'target_head'; cursor?: string; limit?: number },
      options?: GeoRequestOptions,
    ): Promise<GeoDiffResult>;
    rebase(
      branchId: string,
      input?: { policy?: 'fail' | 'keep_source' | 'keep_target'; key?: string },
      options?: GeoRequestOptions,
    ): Promise<Record<string, unknown>>;
    merge(branchId: string, input?: { key?: string }, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
    delete(branchId: string, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
    /** Executes a read-only GQL or GeoQL query composed over this branch (and optional open draft). */
    query(
      branchId: string,
      query: string,
      options?: Omit<GeoQueryOptions, 'scope' | 'spaceId' | 'spaceIds'> & {
        readonly includeDraft?: boolean;
        readonly lang: 'geoql';
      },
    ): Promise<GeoGeoqlQueryResponse>;
    query(
      branchId: string,
      query: string,
      options?: Omit<GeoQueryOptions, 'scope' | 'spaceId' | 'spaceIds'> & {
        readonly includeDraft?: boolean;
        readonly lang?: 'gql';
      },
    ): Promise<GeoGqlQueryResponse>;
  };

  /** Canonical v1 Proposals API (`/v1/proposals/*`). */
  readonly proposals: {
    create(
      branchId: string,
      input: {
        sourceVersionSeq?: number;
        title: string;
        description?: string;
        model?: string;
        client?: string;
      },
      options?: GeoRequestOptions,
    ): Promise<GeoProposal>;
    list(
      spaceId: string,
      input?: { status?: string },
      options?: GeoRequestOptions,
    ): Promise<{ proposals: readonly GeoProposal[] }>;
    inbox(
      input?: { role?: 'editor' | 'author'; status?: string; spaceId?: string; branchId?: string },
      options?: GeoRequestOptions,
    ): Promise<{ proposals: readonly GeoProposal[] }>;
    get(proposalId: string, options?: GeoRequestOptions): Promise<GeoProposal>;
    update(
      proposalId: string,
      input: { sourceVersionSeq: number; title?: string; description?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoProposal>;
    diff(
      proposalId: string,
      input?: { against?: 'base' | 'target_head'; cursor?: string; limit?: number },
      options?: GeoRequestOptions,
    ): Promise<GeoDiffResult>;
    comments(
      proposalId: string,
      options?: GeoRequestOptions,
    ): Promise<{ comments?: readonly GeoChangeRequestComment[]; [key: string]: unknown }>;
    addComment(proposalId: string, body: string, options?: GeoRequestOptions): Promise<GeoChangeRequestComment>;
    /** Submits a unified review decision (`POST /v1/proposals/{id}/reviews`). */
    review(proposalId: string, input: GeoProposalReviewInput, options?: GeoRequestOptions): Promise<GeoProposal>;
    merge(proposalId: string, options?: GeoRequestOptions): Promise<GeoProposal>;
    close(proposalId: string, options?: GeoRequestOptions): Promise<GeoProposal>;
  };

  readonly edits: {
    /** 1-call idempotent publish: forks, applies edit, saves, and merges (or proposes if review is required). */
    publish(
      spaceId: string,
      input: GeoSpaceEditPublishInput,
      options?: GeoRequestOptions,
    ): Promise<GeoSpaceEditPublishResult>;
    /** Proposes a saved branch for review in its target space. */
    propose(
      branchId: string,
      input: {
        sourceVersionSeq: number;
        title: string;
        description?: string;
        model?: string;
        client?: string;
      },
      options?: GeoRequestOptions,
    ): Promise<GeoChangeRequest>;
    list(
      spaceId: string,
      input?: { status?: string },
      options?: GeoRequestOptions,
    ): Promise<{ edits: readonly GeoChangeRequest[] }>;
    inbox(
      input?: { role?: 'editor' | 'author'; status?: string; spaceId?: string; branchId?: string },
      options?: GeoRequestOptions,
    ): Promise<{ edits: readonly GeoChangeRequest[] }>;
    get(editId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    diff(
      editId: string,
      input?: { against?: 'base' | 'target_head'; cursor?: string; limit?: number },
      options?: GeoRequestOptions,
    ): Promise<GeoDiffResult>;
    comments(
      editId: string,
      options?: GeoRequestOptions,
    ): Promise<{ comments?: readonly GeoChangeRequestComment[]; [key: string]: unknown }>;
    addComment(editId: string, body: string, options?: GeoRequestOptions): Promise<GeoChangeRequestComment>;
    update(
      editId: string,
      input: { sourceVersionSeq: number; title?: string; description?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoChangeRequest>;
    approve(editId: string, input?: { note?: string }, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    requestChanges(editId: string, note: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    reject(editId: string, note: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    merge(editId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    close(editId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
  };

  readonly objects: {
    upload(
      workspaceId: string,
      bytes: Uint8Array,
      input?: { class?: 'standard' | 'replicated' | 'archival' | 'cache'; key?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoObjectFinalizeResult>;
    downloadGrant(objectId: string, options?: GeoRequestOptions): Promise<GeoObjectUploadGrant>;
    downloadBytes(objectId: string, grant: string, options?: GeoRequestOptions): Promise<Uint8Array>;
  };

  readonly auth: {
    session(options?: GeoRequestOptions): Promise<GeoAuthSession>;
    startAgentDevice(
      input: { label: string; appId?: string; clientOrigin?: string },
      options?: GeoRequestOptions,
    ): Promise<GeoAgentDeviceStart>;
    exchangeAgentDevice(deviceCode: string, options?: GeoRequestOptions): Promise<GeoAgentDeviceExchange>;
  };

  readonly billing: {
    balance(options?: GeoRequestOptions): Promise<GeoBillingBalance>;
    usage(options?: GeoRequestOptions): Promise<GeoBillingUsage>;
    receipts(options?: GeoRequestOptions): Promise<GeoBillingReceiptsResponse>;
    agentCaps(options?: GeoRequestOptions): Promise<GeoAgentCapsResponse>;
    setAgentCap(
      tokenId: string,
      input: GeoSetAgentCapInput,
      options?: GeoRequestOptions,
    ): Promise<GeoSetAgentCapResponse>;
    topUp(paymentSignature: string, options?: GeoRequestOptions): Promise<GeoX402TopUpResult>;
  };

  readonly files: {
    /** Metered content-addressed BLAKE3 upload to Cloudflare R2 (`POST /v1/files`). */
    upload(bytes: Uint8Array, input: GeoFileUploadInput, options?: GeoRequestOptions): Promise<GeoFileUploadResult>;
    /** Metered SigV4 presigned R2 PUT URL for large files up to 100 MiB (`POST /v1/files/presign`). */
    presign(input: GeoFilePresignInput, options?: GeoRequestOptions): Promise<GeoFilePresignResult>;
  };

  readonly apiKeys: {
    /** Mints a 1-click scoped `geo_agt_...` API key (`POST /v1/auth/agents/tokens`). */
    create(input: GeoApiKeyCreateInput, options?: GeoRequestOptions): Promise<GeoApiKeyCreated>;
    /** Lists scoped API keys / agent tokens (`GET /v1/auth/agents/tokens`). */
    list(options?: GeoRequestOptions): Promise<{ tokens: readonly GeoApiKeySummary[] }>;
    /** Revokes an API key immediately (`POST /v1/auth/agents/tokens/revoke`). */
    revoke(id: string, options?: GeoRequestOptions): Promise<{ revoked: string }>;
  };

  readonly webhooks: {
    create(input: GeoWebhookCreateInput, options?: GeoRequestOptions): Promise<GeoWebhookCreated>;
    list(options?: GeoRequestOptions): Promise<{ webhooks: readonly GeoWebhookSummary[] }>;
    remove(id: string, options?: GeoRequestOptions): Promise<{ deleted: boolean; id: string }>;
    test(id: string, options?: GeoRequestOptions): Promise<GeoWebhookTestResult>;
  };

  /** Low-level JSON-RPC 2.0 helper against `${relayUrl}/v1/mcp`. */
  mcp<T = unknown>(method: string, params?: Record<string, unknown>, options?: GeoRequestOptions): Promise<T>;
}

/**
 * Creates a Geo client bound to a Relay server (defaults to `https://relay.geobrowser.io`).
 */
export function createGeoClient(config: GeoClientOptions = {}): GeoClient {
  const pub = normalizeRelayBase(config.relayUrl);
  const transport = config.apiOrigin ? normalizeRelayBase(config.apiOrigin) : pub;
  const fetcher: GeoFetchLike = config.fetch ?? ((...args) => globalThis.fetch(...args));
  const defaultTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultHeaders = config.headers ?? {};
  const hostOverride =
    config.hostHeader ?? (!pub.isRelative && transport.baseUrl !== pub.baseUrl ? pub.host : undefined);

  async function executeFetch(
    path: string,
    init: {
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      query?: Record<string, string | number | boolean | undefined>;
      body?: BodyInit;
      contentType?: string;
      accept?: string;
      options?: GeoRequestOptions;
    },
  ): Promise<{ response: Response; url: string }> {
    const qs = new URLSearchParams();
    if (init.query) {
      for (const [k, v] of Object.entries(init.query)) {
        if (v === undefined || v === '') continue;
        qs.set(k, String(v));
      }
    }
    const queryStr = qs.toString();
    const url = `${transport.baseUrl}${path}${queryStr ? `?${queryStr}` : ''}`;

    const token = await resolveAuthToken(init.options?.bearer, config.auth);
    const headers: Record<string, string> = {
      ...(init.accept ? { Accept: init.accept } : {}),
      ...defaultHeaders,
      ...init.options?.headers,
    };
    if (hostOverride) headers.Host = hostOverride;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (init.options?.paymentSignature) {
      headers['PAYMENT-SIGNATURE'] = init.options.paymentSignature;
    }
    if (init.options?.ifNoneMatch) {
      headers['If-None-Match'] = init.options.ifNoneMatch;
    }
    if (init.options?.idempotencyKey) {
      headers['Idempotency-Key'] = init.options.idempotencyKey;
    }
    if (init.contentType) {
      headers['Content-Type'] = init.contentType;
    }

    const timeoutMs = init.options?.timeoutMs ?? defaultTimeoutMs;
    const controller = new AbortController();
    const extSignal = init.options?.signal;
    const onAbort = () => controller.abort(extSignal?.reason);
    if (extSignal) {
      if (extSignal.aborted) controller.abort(extSignal.reason);
      else extSignal.addEventListener('abort', onAbort, { once: true });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Geo Relay request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const fetchInit: RequestInit & { next?: GeoRequestOptions['next'] } = {
        method: init.method,
        headers,
        body: init.body,
        signal: controller.signal,
        ...(init.options?.next ? { next: init.options.next } : {}),
      };
      let response: Response;
      try {
        response = await fetcher(url, fetchInit);
      } catch (err) {
        if (!timedOut && extSignal?.aborted) throw err;
        throw new GeoRelayError(timedOut ? 504 : 502, timedOut ? 'timeout' : 'network_error', {
          message: timedOut ? `Geo Relay timed out for ${path}` : `Geo Relay unreachable for ${path}`,
        });
      }
      if (config.onRateLimit) {
        const rl = extractRateLimitInfo(response.headers);
        if (rl) config.onRateLimit(rl);
      }
      return { response, url };
    } finally {
      clearTimeout(timer);
      extSignal?.removeEventListener('abort', onAbort);
    }
  }

  async function requestJson<T>(
    path: string,
    init: {
      method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      options?: GeoRequestOptions;
      paymentRetry?: boolean;
    } = {},
  ): Promise<T> {
    const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET');
    const bodyText = init.body !== undefined ? JSON.stringify(init.body) : undefined;
    const { response, url } = await executeFetch(path, {
      method,
      query: init.query,
      body: bodyText,
      contentType: bodyText !== undefined ? 'application/json' : undefined,
      accept: 'application/json',
      options: init.options,
    });

    if (response.status === 304) {
      throw new GeoNotModifiedError(response.headers.get('etag'));
    }

    const raw = await response.text();
    let parsed: Record<string, unknown> = {};
    if (raw.length > 0) {
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        if (!response.ok) {
          throw new GeoRelayError(response.status, 'upstream_error', {
            message: raw.slice(0, 200),
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
          });
        }
        throw new GeoRelayError(502, 'invalid_json', {
          message: 'Geo Relay returned malformed JSON',
        });
      }
    }

    if (response.status === 402) {
      const challenge = parseX402Challenge(parsed, response.headers.get('payment-required'));
      if (!init.paymentRetry && config.onPaymentRequired) {
        const sig = await config.onPaymentRequired(challenge, { url, path, method });
        if (sig && sig.trim().length > 0) {
          return requestJson<T>(path, {
            ...init,
            paymentRetry: true,
            options: { ...init.options, paymentSignature: sig.trim() },
          });
        }
      }
      throw new GeoPaymentRequiredError(challenge);
    }

    if (!response.ok) {
      if (
        parsed.error === 'query_refused' &&
        typeof parsed.category === 'string' &&
        (typeof parsed.code === 'number' || typeof parsed.codeNumber === 'number')
      ) {
        const refusal: GeoGqlQueryRefusal = {
          ...(parsed as unknown as GeoGqlQueryRefusal),
          code: typeof parsed.codeNumber === 'number' ? parsed.codeNumber : (parsed.code as number),
          codeName:
            typeof parsed.codeName === 'string'
              ? parsed.codeName
              : typeof parsed.code === 'string'
                ? parsed.code
                : undefined,
        };
        throw new GeoQueryRefusalError(refusal, response.status);
      }
      const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
      const field = typeof parsed.field === 'string' ? parsed.field : undefined;
      const message = typeof parsed.message === 'string' ? parsed.message : undefined;
      throw new GeoRelayError(response.status, code, {
        field,
        message,
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      });
    }

    return parsed as T;
  }

  return {
    relayUrl: pub.baseUrl,
    apiOrigin: transport.baseUrl,
    mcpUrl: `${pub.baseUrl}/v1/mcp`,
    openApiUrl: `${pub.baseUrl}/v1/agent/openapi.json`,

    perspectives: {
      list(options) {
        return requestJson<GeoPerspectivesResponse>('/v1/perspectives', { options });
      },
    },

    topics: {
      list(input, options) {
        return requestJson<GeoTopicsResponse>('/v1/topics', {
          query: {
            query: input?.query,
            perspectiveId: input?.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
            limit: input?.limit,
          },
          options,
        });
      },
      get(topicId, input, options) {
        return requestJson<GeoTopicDetail>(`/v1/topics/${normalizeHexId(topicId, 'topicId')}`, {
          query: {
            perspectiveId: input?.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
          },
          options,
        });
      },
      candidates(topicId, input, options) {
        return requestJson<GeoTopicCandidatesResponse>(`/v1/topics/${normalizeHexId(topicId, 'topicId')}/candidates`, {
          query: {
            perspectiveId: input?.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
          },
          options,
        });
      },
      schema(topicId, input, options) {
        return requestJson<GeoSpaceSchema>(`/v1/topics/${normalizeHexId(topicId, 'topicId')}/schema`, {
          query: {
            perspectiveId: input?.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
          },
          options,
        });
      },
      entities(topicId, input, options) {
        return requestJson<GeoGeoqlQueryResponse>(`/v1/topics/${normalizeHexId(topicId, 'topicId')}/entities`, {
          query: {
            typeId: normalizeHexId(input.typeId, 'typeId'),
            perspectiveId: input.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
            downDepth: input.downDepth,
            candidates: input.candidates ? '1' : undefined,
            disagreement: input.disagreement ? '1' : undefined,
            limit: input.limit,
            cursor: input.cursor,
            reading: input.reading,
            cellFormat: input.cellFormat,
          },
          options,
        });
      },
      entity(topicId, entityId, input, options) {
        return requestJson<GeoGeoqlQueryResponse>(
          `/v1/topics/${normalizeHexId(topicId, 'topicId')}/entities/${normalizeHexId(entityId, 'entityId')}`,
          {
            query: {
              perspectiveId: input?.perspectiveId ? normalizeHexId(input.perspectiveId, 'perspectiveId') : undefined,
              downDepth: input?.downDepth,
              candidates: input?.candidates ? '1' : undefined,
              disagreement: input?.disagreement ? '1' : undefined,
              reading: input?.reading,
              cellFormat: input?.cellFormat,
            },
            options,
          },
        );
      },
    },

    spaces: {
      listPublic(input, options) {
        return requestJson<GeoPublicSpacesResponse>('/v1/spaces', {
          query: { kind: 'onchain', limit: input?.limit },
          options,
        });
      },
      find(query, input, options) {
        return requestJson<GeoPublicSpacesResponse>('/v1/spaces', {
          query: {
            kind: 'onchain',
            query,
            limit: input?.limit,
            includeSchema: input?.includeSchema ? '1' : undefined,
            schemaLimit: input?.schemaLimit,
          },
          options,
        });
      },
      listWorkspaces(input, options) {
        return requestJson<GeoWorkspacesResponse>('/v1/spaces', {
          query: { kind: 'workspace', after: input?.after },
          options,
        });
      },
      access(spaceId, options) {
        return requestJson<GeoSpaceAccess>(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/access`, {
          options,
        });
      },
      schema(spaceId, options) {
        return requestJson<GeoSpaceSchema>(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/schema`, {
          options,
        });
      },
      versions(spaceId, input, options) {
        return requestJson(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/versions`, {
          query: { limit: input?.limit, before: input?.before },
          options,
        });
      },
      versionDiff(spaceId, versionSeq, input, options) {
        return requestJson(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/versions/${versionSeq}/diff`, {
          query: { entityId: input?.entityId ? normalizeHexId(input.entityId, 'entityId') : undefined },
          options,
        });
      },
      entityVersions(spaceId, entityId, input, options) {
        return requestJson(
          `/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/${normalizeHexId(entityId, 'entityId')}/versions`,
          { query: { limit: input?.limit, before: input?.before }, options },
        );
      },
      entities(spaceId, input, options) {
        return requestJson<GeoRowsPage>(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities`, {
          method: input.preferPost || input.cursor || (input.propertyIds ?? input.properties)?.length ? 'POST' : 'GET',
          ...(input.preferPost || input.cursor || (input.propertyIds ?? input.properties)?.length
            ? {
                body: {
                  typeId: normalizeHexId(input.typeId, 'typeId'),
                  ...((input.propertyIds ?? input.properties)?.length
                    ? {
                        propertyIds: (input.propertyIds ?? input.properties)!.map(p => normalizeHexId(p, 'propertyId')),
                      }
                    : {}),
                  ...(input.limit !== undefined ? { limit: input.limit } : {}),
                  ...(input.cursor ? { cursor: input.cursor } : {}),
                  ...(input.reading ? { reading: input.reading } : {}),
                  ...(input.cellFormat ? { cellFormat: input.cellFormat } : {}),
                },
              }
            : {
                query: {
                  typeId: normalizeHexId(input.typeId, 'typeId'),
                  limit: input.limit,
                  reading: input.reading,
                  cellFormat: input.cellFormat,
                },
              }),
          options,
        });
      },
      async *iterateEntities(spaceId, input, options) {
        let cursor = input.cursor;
        let reading = input.reading;
        while (true) {
          const page = await this.entities(spaceId, { ...input, cursor, reading }, options);
          if (!reading && page.reading) reading = page.reading;
          for (const row of page.rows) yield row;
          if (!page.hasMore || !page.nextCursor) break;
          cursor = page.nextCursor;
        }
      },
      entity(spaceId, entityId, options) {
        return requestJson<GeoEntityCard>(
          `/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/${normalizeHexId(entityId, 'entityId')}`,
          {
            query: {
              reading: options?.reading,
              cellFormat: options?.cellFormat,
            },
            options,
          },
        );
      },
      async blob(spaceId, input, options) {
        const sid = normalizeHexId(spaceId, 'spaceId');
        const digest = input.digest.trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(digest)) {
          throw new Error(`Invalid Geo blob digest: expected 64 hex digits, got "${input.digest}"`);
        }
        const { response } = await executeFetch(`/v1/spaces/${sid}/blobs/${digest}`, {
          method: 'GET',
          query: {
            byteLength: input.byteLength,
            codec: input.codec,
            offset: input.offset,
            length: input.length,
          },
          accept: 'application/octet-stream',
          options,
        });
        if (!response.ok) throw new GeoRelayError(response.status, `http_${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
      },
    },

    ontology(options) {
      return requestJson<GeoOntologySchema>('/v1/ontology', { options });
    },

    query(query: string, options: GeoQueryOptions): Promise<any> {
      const normalizedScope = options.scope ? normalizeReadScope(options.scope) : undefined;
      const spaceIds = normalizedScope
        ? []
        : options.spaceIds?.length
          ? options.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
          : options.spaceId
            ? [normalizeHexId(options.spaceId, 'spaceId')]
            : [];
      if (!normalizedScope && spaceIds.length === 0) {
        throw new Error('query requires scope, spaceId, or non-empty spaceIds');
      }
      const strict = options.strictErrors ?? config.strictErrors;
      const reqOpts: GeoRequestOptions = {
        bearer: options.bearer,
        headers: strict ? { ...options.headers, 'X-Geo-Error-Status': 'strict' } : options.headers,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        paymentSignature: options.paymentSignature,
        idempotencyKey: options.idempotencyKey,
        ifNoneMatch: options.ifNoneMatch,
        next: options.next,
      };
      const scopePayload = normalizedScope ? { scope: normalizedScope } : { spaceIds };
      if (options.lang === 'geoql') {
        return requestJson<GeoGeoqlQueryResponse>('/v1/geoql', {
          method: 'POST',
          query: options.explain ? { dryRun: true } : undefined,
          body: {
            ...scopePayload,
            doc: query,
            ...(options.params ? { params: options.params } : {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(options.cursor ? { cursor: options.cursor } : {}),
            ...(options.reading ? { reading: options.reading } : {}),
            ...(options.cellFormat ? { cellFormat: options.cellFormat } : {}),
            ...(options.explain ? { explain: true } : {}),
          },
          options: reqOpts,
        });
      }
      return requestJson<GeoGqlQueryResponse>('/v1/query', {
        method: 'POST',
        query: options.explain ? { dryRun: true } : undefined,
        body: {
          ...scopePayload,
          query,
          ...(options.params ? { params: options.params } : {}),
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.cursor ? { cursor: options.cursor } : {}),
          ...(options.reading ? { reading: options.reading } : {}),
          ...(options.cellFormat ? { cellFormat: options.cellFormat } : {}),
          ...(options.explain ? { explain: true } : {}),
        },
        options: reqOpts,
      });
    },

    async *iterate(query, options) {
      let cursor = options.cursor;
      let reading = options.reading;
      while (true) {
        const res = await this.query(query, { ...options, lang: 'gql', cursor, reading });
        if (isGeoQueryRefusal(res)) throw new GeoQueryRefusalError(res);
        if (!reading && res.reading) reading = res.reading;
        for (const row of res.rows) yield row;
        if (!res.hasMore || !res.nextCursor) break;
        cursor = res.nextCursor;
      }
    },

    rows(spaceId, input, options) {
      const sid = normalizeHexId(spaceId, 'spaceId');
      const tid = normalizeHexId(input.typeId, 'typeId');
      const rawProps = input.propertyIds ?? input.properties;
      const props = rawProps?.map(p => normalizeHexId(p, 'propertyId'));
      const usePost = Boolean(input.preferPost || input.cursor || (props && props.length > 8));
      if (usePost) {
        return requestJson<GeoRowsPage>(`/v1/spaces/${sid}/entities`, {
          method: 'POST',
          body: {
            typeId: tid,
            ...(props?.length ? { select: props } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.cursor ? { cursor: input.cursor } : {}),
            ...(input.reading ? { reading: input.reading } : {}),
            ...(input.cellFormat ? { cellFormat: input.cellFormat } : {}),
          },
          options,
        });
      }
      return requestJson<GeoRowsPage>(`/v1/spaces/${sid}/entities`, {
        method: 'GET',
        query: {
          type: tid,
          properties: props?.length ? props.join(',') : undefined,
          limit: input.limit,
          reading: input.reading,
          cellFormat: input.cellFormat,
        },
        options,
      });
    },

    async *iterateRows(spaceId, input, options) {
      let cursor = input.cursor;
      let reading = input.reading;
      while (true) {
        const page = await this.rows(spaceId, { ...input, cursor, reading }, options);
        if (!reading && page.reading) reading = page.reading;
        for (const row of page.rows) yield row;
        if (!page.hasMore || !page.nextCursor) break;
        cursor = page.nextCursor;
      }
    },

    entity(spaceId, entityId, options) {
      return requestJson<GeoEntityCard>(
        `/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/${normalizeHexId(entityId, 'entityId')}`,
        {
          query: {
            reading: options?.reading,
            cellFormat: options?.cellFormat,
          },
          options,
        },
      );
    },

    async blob(spaceId, input, options) {
      const sid = normalizeHexId(spaceId, 'spaceId');
      const digest = input.digest.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(digest)) {
        throw new Error(`Invalid Geo blob digest: expected 64 hex digits, got "${input.digest}"`);
      }
      const path = `/v1/spaces/${sid}/blobs/${digest}`;
      const query = {
        byteLength: input.byteLength,
        codec: input.codec,
        offset: input.offset,
        length: input.length,
      };
      let { response, url } = await executeFetch(path, {
        method: 'GET',
        query,
        accept: 'application/octet-stream',
        options,
      });
      if (response.status === 402) {
        const raw = await response.text().catch(() => '');
        let parsed: Record<string, unknown> = {};
        try {
          if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // non-JSON 402 body; fall back to PAYMENT-REQUIRED header
        }
        const challenge = parseX402Challenge(parsed, response.headers.get('payment-required'));
        if (config.onPaymentRequired) {
          const sig = await config.onPaymentRequired(challenge, { url, path, method: 'GET' });
          if (sig && sig.trim().length > 0) {
            ({ response } = await executeFetch(path, {
              method: 'GET',
              query,
              accept: 'application/octet-stream',
              options: { ...options, paymentSignature: sig.trim() },
            }));
          } else {
            throw new GeoPaymentRequiredError(challenge);
          }
        } else {
          throw new GeoPaymentRequiredError(challenge);
        }
      }
      if (response.status === 304) {
        throw new GeoNotModifiedError(response.headers.get('etag'));
      }
      if (!response.ok) {
        const raw = await response.text().catch(() => '');
        let parsed: Record<string, unknown> = {};
        try {
          if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // non-JSON error
        }
        const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
        const field = typeof parsed.field === 'string' ? parsed.field : undefined;
        throw new GeoRelayError(response.status, code, {
          field,
          message: typeof parsed.message === 'string' ? parsed.message : undefined,
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
        });
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    entities(
      spaceIdOrInput: string | GeoEntitiesCrossSpaceBatchInput,
      entityIdsOrOptions?: readonly string[] | GeoRequestOptions,
      maybeOptions?: GeoRequestOptions,
    ): Promise<any> {
      if (typeof spaceIdOrInput === 'string') {
        const entityIds = entityIdsOrOptions as readonly string[];
        return requestJson<GeoEntitiesBatchResponse>(
          `/v1/spaces/${normalizeHexId(spaceIdOrInput, 'spaceId')}/entities/batch`,
          {
            method: 'POST',
            body: { entityIds: entityIds.map(id => normalizeHexId(id, 'entityId')) },
            options: maybeOptions,
          },
        );
      }
      return requestJson<GeoEntitiesCrossSpaceBatchResponse>('/v1/entities/batch', {
        method: 'POST',
        body: {
          spaceIds: spaceIdOrInput.spaceIds.map(id => normalizeHexId(id, 'spaceId')),
          entityIds: spaceIdOrInput.entityIds.map(id => normalizeHexId(id, 'entityId')),
        },
        options: entityIdsOrOptions as GeoRequestOptions | undefined,
      });
    },

    search(input, options) {
      const normalizedScope = input.scope ? normalizeReadScope(input.scope) : undefined;
      const normalizedSpaces = normalizedScope
        ? undefined
        : input.spaceIds?.length
          ? input.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
          : undefined;
      const normalizedTypes = input.typeIds?.length
        ? [...new Set(input.typeIds.map(id => normalizeHexId(id, 'typeId')))].sort()
        : undefined;
      const singleTypeId =
        normalizedTypes && normalizedTypes.length > 1
          ? undefined
          : input.typeId
            ? normalizeHexId(input.typeId, 'typeId')
            : normalizedTypes?.[0];
      const multiTypeIds = normalizedTypes && normalizedTypes.length > 1 ? normalizedTypes : undefined;
      const usePost = Boolean(
        normalizedScope ||
          normalizedSpaces?.length ||
          multiTypeIds?.length ||
          input.hydrate !== undefined ||
          input.prefix !== undefined ||
          input.fuzzy !== undefined ||
          input.tiePrior !== undefined ||
          input.nameOnly !== undefined ||
          input.rerank !== undefined ||
          input.embedding?.length ||
          input.mode === 'auto' ||
          input.mode === 'vector' ||
          input.mode === 'hybrid' ||
          input.propertyId ||
          input.embeddingSpaceId ||
          input.allShards !== undefined,
      );
      if (usePost) {
        return requestJson<GeoSearchResponse>('/v1/search', {
          method: 'POST',
          body: {
            ...(input.query ? { query: input.query } : {}),
            ...(normalizedScope ? { scope: normalizedScope } : {}),
            ...(!normalizedScope && input.spaceId ? { spaceId: normalizeHexId(input.spaceId, 'spaceId') } : {}),
            ...(normalizedSpaces ? { spaceIds: normalizedSpaces } : {}),
            ...(singleTypeId ? { typeId: singleTypeId } : {}),
            ...(multiTypeIds ? { typeIds: multiTypeIds } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.mode ? { mode: input.mode === 'auto' ? 'hybrid' : input.mode } : {}),
            ...(input.hydrate !== undefined
              ? { hydrate: input.hydrate === true ? 'card' : input.hydrate === false ? 'none' : input.hydrate }
              : {}),
            ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
            ...(input.fuzzy !== undefined ? { fuzzy: input.fuzzy } : {}),
            ...(input.tiePrior !== undefined ? { tiePrior: input.tiePrior } : {}),
            ...(input.nameOnly !== undefined ? { nameOnly: input.nameOnly } : {}),
            ...(input.rerank !== undefined ? { rerank: input.rerank } : {}),
            ...(input.propertyId ? { propertyId: normalizeHexId(input.propertyId, 'propertyId') } : {}),
            ...(input.embeddingSpaceId ? { embeddingSpaceId: input.embeddingSpaceId } : {}),
            ...(input.embedding ? { embedding: input.embedding } : {}),
            ...(input.metric ? { metric: input.metric } : {}),
            ...(input.fusion ? { fusion: input.fusion } : {}),
            ...(input.allShards !== undefined ? { allShards: input.allShards } : {}),
          },
          options,
        });
      }
      return requestJson<GeoSearchResponse>('/v1/search', {
        query: {
          query: input.query,
          space: input.spaceId ? normalizeHexId(input.spaceId, 'spaceId') : undefined,
          typeId: singleTypeId,
          mode: input.mode,
          limit: input.limit,
        },
        options,
      });
    },

    async *subscribe<T = unknown>(query: string, options: GeoSubscribeOptions): AsyncIterable<GeoSubscribeEvent<T>> {
      const spaceIds = options.spaceIds?.length
        ? options.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
        : options.spaceId
          ? [normalizeHexId(options.spaceId, 'spaceId')]
          : [];
      if (spaceIds.length === 0) {
        throw new Error('subscribe requires spaceId or non-empty spaceIds');
      }
      const subHeaders: Record<string, string> = { ...options.headers };
      if (options.lastEventId !== undefined) {
        subHeaders['Last-Event-ID'] = String(options.lastEventId);
      }
      const payload = JSON.stringify({
        spaceIds,
        ...(options.lang === 'geoql' ? { doc: query } : { query }),
        ...(options.params ? { params: options.params } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
        ...(options.maxEvents !== undefined ? { maxEvents: options.maxEvents } : {}),
        ...(options.lastEtag ? { lastEtag: options.lastEtag } : {}),
      });
      const reqOpts: GeoRequestOptions = {
        bearer: options.bearer,
        headers: subHeaders,
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? 60 * 60 * 1000,
        paymentSignature: options.paymentSignature,
        idempotencyKey: options.idempotencyKey,
        ifNoneMatch: options.ifNoneMatch,
        next: options.next,
      };
      let { response, url } = await executeFetch('/v1/subscribe', {
        method: 'POST',
        body: payload,
        contentType: 'application/json',
        accept: 'text/event-stream',
        options: reqOpts,
      });
      if (response.status === 402) {
        const raw = await response.text().catch(() => '');
        let parsed: Record<string, unknown> = {};
        try {
          if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // non-JSON 402 body; fall back to PAYMENT-REQUIRED header
        }
        const challenge = parseX402Challenge(parsed, response.headers.get('payment-required'));
        if (config.onPaymentRequired && !options.paymentSignature) {
          const sig = await config.onPaymentRequired(challenge, {
            url,
            path: '/v1/subscribe',
            method: 'POST',
          });
          if (sig && sig.trim().length > 0) {
            const retried = await executeFetch('/v1/subscribe', {
              method: 'POST',
              body: payload,
              contentType: 'application/json',
              accept: 'text/event-stream',
              options: { ...reqOpts, paymentSignature: sig.trim() },
            });
            response = retried.response;
          } else {
            throw new GeoPaymentRequiredError(challenge);
          }
        } else {
          throw new GeoPaymentRequiredError(challenge);
        }
      }
      if (!response.ok || !response.body) {
        const raw = await response.text().catch(() => '');
        let parsed: Record<string, unknown> = {};
        try {
          if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // plain-text error body
        }
        const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
        const field = typeof parsed.field === 'string' ? parsed.field : undefined;
        const message = typeof parsed.message === 'string' ? parsed.message : raw.slice(0, 200) || undefined;
        throw new GeoRelayError(response.status, code, {
          field,
          message,
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
        });
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let eventName: 'snapshot' | 'synced' | 'delta' | 'error' = 'snapshot';
      const dataLines: string[] = [];
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx = buf.indexOf('\n');
          while (idx !== -1) {
            const line = buf.slice(0, idx).replace(/\r$/, '');
            buf = buf.slice(idx + 1);
            idx = buf.indexOf('\n');
            if (line === '') {
              if (dataLines.length > 0) {
                const raw = dataLines.join('\n');
                dataLines.length = 0;
                const parsed = JSON.parse(raw) as Record<string, unknown>;
                yield {
                  event: eventName,
                  seq: typeof parsed.seq === 'number' ? parsed.seq : undefined,
                  kind: parsed.kind === 'gql' || parsed.kind === 'geoql' ? parsed.kind : undefined,
                  etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
                  unchanged: typeof parsed.unchanged === 'boolean' ? parsed.unchanged : undefined,
                  result: parsed.result as T | undefined,
                  error: typeof parsed.error === 'string' ? parsed.error : undefined,
                };
              }
              eventName = 'snapshot';
              continue;
            }
            if (line.startsWith('event:')) {
              const ev = line.slice(6).trim();
              if (ev === 'snapshot' || ev === 'synced' || ev === 'delta' || ev === 'error') {
                eventName = ev;
              }
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    },

    branches: {
      list(spaceId, input, options) {
        return requestJson(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/branches`, {
          query: { status: input?.status },
          options,
        });
      },
      create(spaceId, input, options) {
        return requestJson(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/branches`, {
          method: 'POST',
          body: {
            name: input.name,
            visibility: input.visibility ?? 'personal',
            key: input.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
            ...(input.baseVersionSeq !== undefined ? { baseVersionSeq: input.baseVersionSeq } : {}),
          },
          options,
        });
      },
      get(branchId, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}`, { options });
      },
      applyEdit(branchId, edit, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/edits`, {
          method: 'POST',
          body: {
            key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
            edit,
          },
          options,
        });
      },
      save(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/save`, {
          method: 'POST',
          body: {
            expectedHead: input.expectedHead,
            label: input.label,
            key: input.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
          },
          options,
        });
      },
      discard(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/discard`, {
          method: 'POST',
          body: {
            expectedHead: input.expectedHead,
            key: input.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
          },
          options,
        });
      },
      diff(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/diff`, {
          query: { against: input?.against, cursor: input?.cursor, limit: input?.limit },
          options,
        });
      },
      rebase(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/rebase`, {
          method: 'POST',
          body: {
            policy: input?.policy ?? 'fail',
            key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
          },
          options,
        });
      },
      merge(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/merge`, {
          method: 'POST',
          body: { key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex() },
          options,
        });
      },
      delete(branchId, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}`, {
          method: 'DELETE',
          options,
        });
      },
      query(branchId: string, query: string, options: any = {}): Promise<any> {
        const { includeDraft, ...rest } = options;
        const scope: GeoReadScope = {
          kind: 'branch',
          branchId: normalizeHexId(branchId, 'branchId'),
          includeDraft: includeDraft ?? true,
        };
        const strict = rest.strictErrors ?? config.strictErrors;
        const reqOpts: GeoRequestOptions = {
          bearer: rest.bearer,
          headers: strict ? { ...rest.headers, 'X-Geo-Error-Status': 'strict' } : rest.headers,
          signal: rest.signal,
          timeoutMs: rest.timeoutMs,
          paymentSignature: rest.paymentSignature,
          idempotencyKey: rest.idempotencyKey,
          ifNoneMatch: rest.ifNoneMatch,
          next: rest.next,
        };
        const isGeoql = rest.lang === 'geoql';
        return requestJson(isGeoql ? '/v1/geoql' : '/v1/query', {
          method: 'POST',
          query: rest.explain ? { dryRun: true } : undefined,
          body: {
            scope,
            ...(isGeoql ? { doc: query } : { query }),
            ...(rest.params ? { params: rest.params } : {}),
            ...(rest.limit !== undefined ? { limit: rest.limit } : {}),
            ...(rest.cursor ? { cursor: rest.cursor } : {}),
            ...(rest.reading ? { reading: rest.reading } : {}),
            ...(rest.cellFormat ? { cellFormat: rest.cellFormat } : {}),
            ...(rest.explain ? { explain: true } : {}),
          },
          options: reqOpts,
        });
      },
    },

    proposals: {
      create(branchId, input, options) {
        return requestJson<GeoProposal>(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/proposals`, {
          method: 'POST',
          body: input,
          options,
        });
      },
      async list(spaceId, input, options) {
        const res = await requestJson<{
          proposals?: readonly GeoProposal[];
          changeRequests?: readonly GeoProposal[];
        }>(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/proposals`, {
          query: { status: input?.status },
          options,
        });
        return { proposals: res.proposals ?? res.changeRequests ?? [] };
      },
      async inbox(input, options) {
        const res = await requestJson<{
          proposals?: readonly GeoProposal[];
          changeRequests?: readonly GeoProposal[];
        }>('/v1/proposals', {
          query: {
            role: input?.role,
            status: input?.status,
            spaceId: input?.spaceId ? normalizeHexId(input.spaceId, 'spaceId') : undefined,
            branchId: input?.branchId ? normalizeHexId(input.branchId, 'branchId') : undefined,
          },
          options,
        });
        return { proposals: res.proposals ?? res.changeRequests ?? [] };
      },
      get(proposalId, options) {
        return requestJson<GeoProposal>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}`, { options });
      },
      update(proposalId, input, options) {
        return requestJson<GeoProposal>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}`, {
          method: 'PATCH',
          body: input,
          options,
        });
      },
      diff(proposalId, input, options) {
        return requestJson<GeoDiffResult>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/diff`, {
          query: { against: input?.against, cursor: input?.cursor, limit: input?.limit },
          options,
        });
      },
      comments(proposalId, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/comments`, { options });
      },
      addComment(proposalId, body, options) {
        return requestJson<GeoChangeRequestComment>(
          `/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/comments`,
          {
            method: 'POST',
            body: { body },
            options,
          },
        );
      },
      review(proposalId, input, options) {
        return requestJson<GeoProposal>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/reviews`, {
          method: 'POST',
          body: input,
          options,
        });
      },
      merge(proposalId, options) {
        return requestJson<GeoProposal>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/merge`, {
          method: 'POST',
          body: {},
          options,
        });
      },
      close(proposalId, options) {
        return requestJson<GeoProposal>(`/v1/proposals/${normalizeHexId(proposalId, 'proposalId')}/close`, {
          method: 'POST',
          body: {},
          options,
        });
      },
    },

    edits: {
      publish(spaceId, input, options) {
        const sid = normalizeHexId(spaceId, 'spaceId');
        const idempotencyKey = options?.idempotencyKey ?? randomUuidHex();
        return requestJson<GeoSpaceEditPublishResult>(`/v1/spaces/${sid}/edits`, {
          method: 'POST',
          body: input,
          options: { ...options, idempotencyKey },
        });
      },
      propose(branchId, input, options) {
        return requestJson(`/v1/branches/${normalizeHexId(branchId, 'branchId')}/proposals`, {
          method: 'POST',
          body: input,
          options,
        });
      },
      async list(spaceId, input, options) {
        const res = await requestJson<{
          proposals?: readonly GeoChangeRequest[];
          edits?: readonly GeoChangeRequest[];
          changeRequests?: readonly GeoChangeRequest[];
        }>(`/v1/spaces/${normalizeHexId(spaceId, 'spaceId')}/proposals`, {
          query: { status: input?.status },
          options,
        });
        return { edits: res.proposals ?? res.edits ?? res.changeRequests ?? [] };
      },
      async inbox(input, options) {
        const res = await requestJson<{
          proposals?: readonly GeoChangeRequest[];
          edits?: readonly GeoChangeRequest[];
          changeRequests?: readonly GeoChangeRequest[];
        }>('/v1/proposals', {
          query: {
            role: input?.role,
            status: input?.status,
            spaceId: input?.spaceId ? normalizeHexId(input.spaceId, 'spaceId') : undefined,
            branchId: input?.branchId ? normalizeHexId(input.branchId, 'branchId') : undefined,
          },
          options,
        });
        return { edits: res.proposals ?? res.edits ?? res.changeRequests ?? [] };
      },
      get(editId, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}`, { options });
      },
      diff(editId, input, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/diff`, {
          query: { against: input?.against, cursor: input?.cursor, limit: input?.limit },
          options,
        });
      },
      comments(editId, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/comments`, { options });
      },
      addComment(editId, body, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/comments`, {
          method: 'POST',
          body: { body },
          options,
        });
      },
      update(editId, input, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}`, {
          method: 'PATCH',
          body: input,
          options,
        });
      },
      approve(editId, input, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/reviews`, {
          method: 'POST',
          body: { decision: 'approve', ...(input?.note ? { note: input.note } : {}) },
          options,
        });
      },
      requestChanges(editId, note, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/reviews`, {
          method: 'POST',
          body: { decision: 'request_changes', note },
          options,
        });
      },
      reject(editId, note, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/reviews`, {
          method: 'POST',
          body: { decision: 'reject', note },
          options,
        });
      },
      merge(editId, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/merge`, {
          method: 'POST',
          body: {},
          options,
        });
      },
      close(editId, options) {
        return requestJson(`/v1/proposals/${normalizeHexId(editId, 'editId')}/close`, {
          method: 'POST',
          body: {},
          options,
        });
      },
    },

    objects: {
      async upload(workspaceId, bytes, input, options) {
        const digest = await sha256Hex(bytes);
        const grant = await requestJson<GeoObjectUploadGrant>('/v1/objects/upload', {
          method: 'POST',
          body: {
            resource: normalizeHexId(workspaceId, 'workspaceId'),
            size: bytes.byteLength,
            digest,
            class: input?.class ?? 'standard',
            ...(input?.key ? { key: normalizeHexId(input.key, 'key') } : {}),
          },
          options,
        });
        const putBody = new Uint8Array(bytes.byteLength);
        putBody.set(bytes);
        const { response: putRes } = await executeFetch('/v1/objects/bytes', {
          method: 'POST',
          query: { object: grant.objectId, grant: grant.grant },
          body: putBody,
          contentType: 'application/octet-stream',
          options,
        });
        if (!putRes.ok) {
          throw new GeoRelayError(putRes.status, 'object_upload_failed');
        }
        return requestJson<GeoObjectFinalizeResult>('/v1/objects/finalize', {
          method: 'POST',
          body: { objectId: grant.objectId },
          options,
        });
      },
      downloadGrant(objectId, options) {
        return requestJson<GeoObjectUploadGrant>('/v1/objects/download', {
          method: 'POST',
          body: { objectId: normalizeHexId(objectId, 'objectId') },
          options,
        });
      },
      async downloadBytes(objectId, grant, options) {
        const { response: res } = await executeFetch('/v1/objects/bytes', {
          method: 'GET',
          query: { object: normalizeHexId(objectId, 'objectId'), grant },
          options,
        });
        if (!res.ok) throw new GeoRelayError(res.status, 'object_download_failed');
        return new Uint8Array(await res.arrayBuffer());
      },
    },

    auth: {
      session(options) {
        return requestJson('/v1/auth/session', { options });
      },
      startAgentDevice(input, options) {
        return requestJson<GeoAgentDeviceStart>('/v1/auth/agents/device/start', {
          method: 'POST',
          body: {
            label: input.label,
            appId: input.appId ?? 'geo.genesis',
            ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
          },
          options,
        });
      },
      exchangeAgentDevice(deviceCode, options) {
        return requestJson<GeoAgentDeviceExchange>('/v1/auth/agents/device/exchange', {
          method: 'POST',
          body: { deviceCode },
          options,
        });
      },
    },

    billing: {
      balance(options) {
        return requestJson<GeoBillingBalance>('/v1/billing/balance', { options });
      },
      usage(options) {
        return requestJson<GeoBillingUsage>('/v1/billing/usage', { options });
      },
      receipts(options) {
        return requestJson<GeoBillingReceiptsResponse>('/v1/billing/receipts', { options });
      },
      agentCaps(options) {
        return requestJson<GeoAgentCapsResponse>('/v1/billing/agent-caps', { options });
      },
      setAgentCap(tokenId, input, options) {
        return requestJson<GeoSetAgentCapResponse>(`/v1/billing/agent-caps/${encodeURIComponent(tokenId)}`, {
          method: 'PUT',
          body: {
            capUnits: input.capUnits ?? 0,
            ...(input.windowMs !== undefined ? { windowMs: input.windowMs } : {}),
            ...(input.resetUsed !== undefined ? { resetUsed: input.resetUsed } : {}),
          },
          options,
        });
      },
      topUp(paymentSignature, options) {
        return requestJson<GeoX402TopUpResult>('/v1/billing/x402/topup', {
          method: 'POST',
          body: {},
          paymentRetry: true,
          options: { ...options, paymentSignature },
        });
      },
    },

    files: {
      async upload(bytes, input, options) {
        const body = new Uint8Array(bytes.byteLength);
        body.set(bytes);
        const query = input.dedup ? { dedup: true } : undefined;
        let { response, url } = await executeFetch('/v1/files', {
          method: 'POST',
          query,
          body,
          contentType: input.contentType,
          accept: 'application/json',
          options,
        });
        if (response.status === 402) {
          const text = await response.text().catch(() => '');
          let parsed: Record<string, unknown> = {};
          try {
            if (text) parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            // non-JSON 402 body; fall back to PAYMENT-REQUIRED header
          }
          const challenge = parseX402Challenge(parsed, response.headers.get('payment-required'));
          if (config.onPaymentRequired && !options?.paymentSignature) {
            const sig = await config.onPaymentRequired(challenge, {
              url,
              path: '/v1/files',
              method: 'POST',
            });
            if (sig && sig.trim().length > 0) {
              const retried = await executeFetch('/v1/files', {
                method: 'POST',
                query,
                body,
                contentType: input.contentType,
                accept: 'application/json',
                options: { ...options, paymentSignature: sig.trim() },
              });
              response = retried.response;
            } else {
              throw new GeoPaymentRequiredError(challenge);
            }
          } else {
            throw new GeoPaymentRequiredError(challenge);
          }
        }
        const text = await response.text().catch(() => '');
        if (!response.ok) {
          let parsed: Record<string, unknown> = {};
          try {
            if (text) parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            // plain-text error body
          }
          const code = typeof parsed.error === 'string' ? parsed.error : 'file_upload_failed';
          const field = typeof parsed.field === 'string' ? parsed.field : undefined;
          const message = typeof parsed.message === 'string' ? parsed.message : text || undefined;
          throw new GeoRelayError(response.status, code, {
            field,
            message,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
          });
        }
        return JSON.parse(text) as GeoFileUploadResult;
      },
      presign(input, options) {
        return requestJson<GeoFilePresignResult>('/v1/files/presign', {
          method: 'POST',
          body: input,
          options,
        });
      },
    },

    apiKeys: {
      create(input, options) {
        return requestJson<GeoApiKeyCreated>('/v1/auth/agents/tokens', {
          method: 'POST',
          body: {
            label: input.label,
            ...(input.appId ? { appId: input.appId } : {}),
            actions: input.actions,
            resources: input.resources ?? ['00000000000000000000000000000000'],
            ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
          },
          options,
        });
      },
      list(options) {
        return requestJson<{ tokens: readonly GeoApiKeySummary[] }>('/v1/auth/agents/tokens', {
          method: 'GET',
          options,
        });
      },
      revoke(id, options) {
        return requestJson<{ revoked: string }>('/v1/auth/agents/tokens/revoke', {
          method: 'POST',
          body: { id },
          options,
        });
      },
    },

    webhooks: {
      create(input, options) {
        return requestJson<GeoWebhookCreated>('/v1/webhooks', {
          method: 'POST',
          body: input,
          options,
        });
      },
      list(options) {
        return requestJson<{ webhooks: readonly GeoWebhookSummary[] }>('/v1/webhooks', {
          method: 'GET',
          options,
        });
      },
      remove(id, options) {
        return requestJson<{ deleted: boolean; id: string }>(`/v1/webhooks/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          options,
        });
      },
      test(id, options) {
        return requestJson<GeoWebhookTestResult>(`/v1/webhooks/${encodeURIComponent(id)}/test`, {
          method: 'POST',
          body: {},
          options,
        });
      },
    },

    async mcp<T = unknown>(method: string, params?: Record<string, unknown>, options?: GeoRequestOptions): Promise<T> {
      const payload = await requestJson<{ result?: T; error?: { code: number; message: string } }>('/v1/mcp', {
        method: 'POST',
        body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
        options,
      });
      if (payload.error) {
        throw new GeoRelayError(400, `mcp_${payload.error.code}`, {
          message: payload.error.message,
        });
      }
      return payload.result as T;
    },
  };
}

/**
 * Verifies Relay's `X-Geo-Webhook-Signature` header (`t=<unix_s>,v1=<hmac_sha256_hex>`) using
 * WebCrypto HMAC-SHA256 in constant time with optional replay-window tolerance (default 300s).
 */
export async function verifyGeoWebhookSignature(
  payload: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300,
): Promise<boolean> {
  const parts = Object.fromEntries(
    signatureHeader
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(part => {
        const eq = part.indexOf('=');
        return eq > 0 ? [part.slice(0, eq), part.slice(eq + 1)] : [part, ''];
      }),
  );
  const ts = parts.t;
  const sigHex = parts.v1?.toLowerCase();
  if (!ts || !sigHex || !/^[0-9a-f]{64}$/.test(sigHex)) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return false;
  if (toleranceSeconds > 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > toleranceSeconds) return false;
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${payload}`)));
  let expectedHex = '';
  for (let i = 0; i < mac.length; i++) expectedHex += mac[i]!.toString(16).padStart(2, '0');
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= expectedHex.charCodeAt(i) ^ sigHex.charCodeAt(i);
  return diff === 0;
}
