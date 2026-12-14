/**
 * Unified Relay-first client for Geo public and private knowledge spaces.
 *
 * Defaults to `https://relay.geobrowser.io` and allows developers to point to any Relay
 * instance (staging, localhost, self-hosted community Relay, or a same-origin browser proxy).
 */
import type { GeoAgentCapsResponse, GeoAgentDeviceExchange, GeoAgentDeviceStart, GeoApiKeyCreated, GeoApiKeyCreateInput, GeoApiKeySummary, GeoAuthSession, GeoBillingBalance, GeoBillingReceiptsResponse, GeoBillingUsage, GeoBranch, GeoBranchEditResult, GeoBranchSaveResult, GeoChangeRequest, GeoChangeRequestComment, GeoClientOptions, GeoDiffResult, GeoEntitiesBatchResponse, GeoEntitiesCrossSpaceBatchInput, GeoEntitiesCrossSpaceBatchResponse, GeoEntityCard, GeoGeoqlQueryInput, GeoGeoqlQueryResponse, GeoGqlQueryInput, GeoGqlQueryRefusal, GeoGqlQueryResponse, GeoGqlQuerySuccess, GeoGraphEditV1, GeoMediaPresignInput, GeoMediaPresignResult, GeoMediaUploadInput, GeoMediaUploadResult, GeoObjectFinalizeResult, GeoObjectUploadGrant, GeoOntologySchema, GeoPublicSpacesResponse, GeoRequestOptions, GeoRow, GeoRowsPage, GeoRowsQueryInput, GeoSearchInput, GeoSearchResponse, GeoSetAgentCapInput, GeoSetAgentCapResponse, GeoSpaceAccess, GeoSpaceEditSubmitInput, GeoSpaceEditSubmitResult, GeoSpaceSchema, GeoSubscribeEvent, GeoSubscribeInput, GeoVersionItem, GeoWebhookCreated, GeoWebhookCreateInput, GeoWebhookSummary, GeoWebhookTestResult, GeoWorkspacesResponse, GeoX402Challenge, GeoX402TopUpResult } from './types';
export declare class GeoRelayError extends Error {
    readonly status: number;
    readonly code: string;
    readonly field?: string;
    readonly retryAfterMs?: number;
    constructor(status: number, code: string, options?: {
        field?: string;
        message?: string;
        retryAfterMs?: number;
    });
}
export declare class GeoPaymentRequiredError extends GeoRelayError {
    readonly challenge: GeoX402Challenge;
    constructor(challenge: GeoX402Challenge);
}
export declare class GeoQueryRefusalError extends GeoRelayError {
    readonly category: string;
    readonly queryCode: number;
    readonly span?: GeoGqlQueryRefusal['span'];
    readonly hint?: string;
    constructor(refusal: GeoGqlQueryRefusal);
}
/** Type guard returning true when a `queryGql` or `queryGeoql` response is a structured refusal. */
export declare function isGeoQueryRefusal(res: GeoGqlQueryResponse | GeoGeoqlQueryResponse): res is GeoGqlQueryRefusal;
export interface GeoClient {
    /** Public Relay base URL (e.g. `https://relay.geobrowser.io` or custom Relay). */
    readonly relayUrl: string;
    /** Transport origin used for HTTP calls (equals `relayUrl` unless `apiOrigin` was set). */
    readonly apiOrigin: string;
    /** Streamable HTTP MCP endpoint (`${relayUrl}/v1/mcp`). */
    readonly mcpUrl: string;
    /** OpenAPI 3.1 schema URL (`${relayUrl}/v1/agent/openapi.json`). */
    readonly openApiUrl: string;
    readonly spaces: {
        listPublic(input?: {
            limit?: number;
        }, options?: GeoRequestOptions): Promise<GeoPublicSpacesResponse>;
        find(query: string, input?: {
            limit?: number;
            includeSchema?: boolean;
            schemaLimit?: number;
        }, options?: GeoRequestOptions): Promise<GeoPublicSpacesResponse>;
        listWorkspaces(input?: {
            after?: string;
        }, options?: GeoRequestOptions): Promise<GeoWorkspacesResponse>;
        access(spaceId: string, options?: GeoRequestOptions): Promise<GeoSpaceAccess>;
        schema(spaceId: string, options?: GeoRequestOptions): Promise<GeoSpaceSchema>;
        versions(spaceId: string, input?: {
            limit?: number;
            before?: number;
        }, options?: GeoRequestOptions): Promise<{
            versions: readonly GeoVersionItem[];
            hasMore?: boolean;
        }>;
        versionDiff(spaceId: string, versionSeq: number, input?: {
            entityId?: string;
        }, options?: GeoRequestOptions): Promise<GeoDiffResult>;
        entityVersions(spaceId: string, entityId: string, input?: {
            limit?: number;
            before?: number;
        }, options?: GeoRequestOptions): Promise<{
            versions: readonly GeoVersionItem[];
        }>;
    };
    /** Canonical Geo Ontology schema (`GET /v1/knowledge/ontology`, including 534+ Types & `subtypeOf` DAG). */
    ontology(options?: GeoRequestOptions): Promise<GeoOntologySchema>;
    queryGql(input: GeoGqlQueryInput, options?: GeoRequestOptions): Promise<GeoGqlQueryResponse>;
    queryGeoql(input: GeoGeoqlQueryInput, options?: GeoRequestOptions): Promise<GeoGeoqlQueryResponse>;
    /** Async generator paginating through all rows of a `queryGql` query via `nextCursor`. */
    iterateGql(input: GeoGqlQueryInput, options?: GeoRequestOptions): AsyncIterable<GeoGqlQuerySuccess['rows'][number]>;
    rows(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): Promise<GeoRowsPage>;
    /** Async generator paginating through all typed rows of a space via `nextCursor`. */
    iterateRows(spaceId: string, input: GeoRowsQueryInput, options?: GeoRequestOptions): AsyncIterable<GeoRow>;
    entity(spaceId: string, entityId: string, options?: GeoRequestOptions): Promise<GeoEntityCard>;
    entities(spaceId: string, entityIds: readonly string[], options?: GeoRequestOptions): Promise<GeoEntitiesBatchResponse>;
    /** Cross-space batch hydration of 1..50 entities across 1..32 spaces in one call. */
    entitiesCrossSpace(input: GeoEntitiesCrossSpaceBatchInput, options?: GeoRequestOptions): Promise<GeoEntitiesCrossSpaceBatchResponse>;
    search(input: GeoSearchInput, options?: GeoRequestOptions): Promise<GeoSearchResponse>;
    /** Real-time reactive SSE subscription (`POST /v1/knowledge/subscribe`). */
    subscribe<T = unknown>(input: GeoSubscribeInput, options?: GeoRequestOptions): AsyncIterable<GeoSubscribeEvent<T>>;
    readonly branches: {
        list(spaceId: string, input?: {
            status?: 'active' | 'all';
        }, options?: GeoRequestOptions): Promise<{
            branches: readonly GeoBranch[];
        }>;
        create(spaceId: string, input: {
            name: string;
            baseVersionSeq?: number;
            visibility?: 'personal' | 'shared';
            key?: string;
        }, options?: GeoRequestOptions): Promise<GeoBranch>;
        get(branchId: string, options?: GeoRequestOptions): Promise<GeoBranch>;
        applyEdit(branchId: string, edit: GeoGraphEditV1, input?: {
            key?: string;
        }, options?: GeoRequestOptions): Promise<GeoBranchEditResult>;
        save(branchId: string, input: {
            expectedHead: number;
            label: string;
            key?: string;
        }, options?: GeoRequestOptions): Promise<GeoBranchSaveResult>;
        discard(branchId: string, input: {
            expectedHead: number;
            key?: string;
        }, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
        diff(branchId: string, input?: {
            against?: 'base' | 'target_head';
            cursor?: string;
            limit?: number;
        }, options?: GeoRequestOptions): Promise<GeoDiffResult>;
        rebase(branchId: string, input?: {
            policy?: 'fail' | 'keep_source' | 'keep_target';
            key?: string;
        }, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
        merge(branchId: string, input?: {
            key?: string;
        }, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
        delete(branchId: string, options?: GeoRequestOptions): Promise<Record<string, unknown>>;
    };
    readonly changeRequests: {
        open(branchId: string, input: {
            sourceVersionSeq: number;
            title: string;
            description?: string;
            model?: string;
            client?: string;
        }, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        listForSpace(spaceId: string, input?: {
            status?: string;
        }, options?: GeoRequestOptions): Promise<{
            changeRequests: readonly GeoChangeRequest[];
        }>;
        inbox(input?: {
            role?: 'editor' | 'author';
            status?: string;
            spaceId?: string;
            branchId?: string;
        }, options?: GeoRequestOptions): Promise<{
            changeRequests: readonly GeoChangeRequest[];
        }>;
        get(crId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        diff(crId: string, input?: {
            against?: 'base' | 'target_head';
            cursor?: string;
            limit?: number;
        }, options?: GeoRequestOptions): Promise<GeoDiffResult>;
        comments(crId: string, options?: GeoRequestOptions): Promise<{
            comments?: readonly GeoChangeRequestComment[];
            [key: string]: unknown;
        }>;
        addComment(crId: string, body: string, options?: GeoRequestOptions): Promise<GeoChangeRequestComment>;
        update(crId: string, input: {
            sourceVersionSeq: number;
            title?: string;
            description?: string;
        }, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        approve(crId: string, input?: {
            note?: string;
        }, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        requestChanges(crId: string, note: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        reject(crId: string, note: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        merge(crId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
        close(crId: string, options?: GeoRequestOptions): Promise<GeoChangeRequest>;
    };
    readonly objects: {
        upload(workspaceId: string, bytes: Uint8Array, input?: {
            class?: 'standard' | 'replicated' | 'archival' | 'cache';
            key?: string;
        }, options?: GeoRequestOptions): Promise<GeoObjectFinalizeResult>;
        downloadGrant(objectId: string, options?: GeoRequestOptions): Promise<GeoObjectUploadGrant>;
        downloadBytes(objectId: string, grant: string, options?: GeoRequestOptions): Promise<Uint8Array>;
    };
    readonly auth: {
        session(options?: GeoRequestOptions): Promise<GeoAuthSession>;
        startAgentDevice(input: {
            label: string;
            appId?: string;
            clientOrigin?: string;
        }, options?: GeoRequestOptions): Promise<GeoAgentDeviceStart>;
        exchangeAgentDevice(deviceCode: string, options?: GeoRequestOptions): Promise<GeoAgentDeviceExchange>;
    };
    readonly billing: {
        getBalance(options?: GeoRequestOptions): Promise<GeoBillingBalance>;
        getUsage(options?: GeoRequestOptions): Promise<GeoBillingUsage>;
        getReceipts(options?: GeoRequestOptions): Promise<GeoBillingReceiptsResponse>;
        getAgentCaps(options?: GeoRequestOptions): Promise<GeoAgentCapsResponse>;
        setAgentCap(tokenId: string, input: GeoSetAgentCapInput, options?: GeoRequestOptions): Promise<GeoSetAgentCapResponse>;
        topUpX402(paymentSignature: string, options?: GeoRequestOptions): Promise<GeoX402TopUpResult>;
    };
    readonly media: {
        /** Metered content-addressed BLAKE3 upload to Cloudflare R2 (`POST /v1/media/upload`). */
        upload(bytes: Uint8Array, input: GeoMediaUploadInput, options?: GeoRequestOptions): Promise<GeoMediaUploadResult>;
        /** Metered SigV4 presigned R2 PUT URL for large files up to 100 MiB (`POST /v1/media/presign`). */
        presign(input: GeoMediaPresignInput, options?: GeoRequestOptions): Promise<GeoMediaPresignResult>;
    };
    readonly apiKeys: {
        /** Mints a 1-click scoped `geo_agt_...` API key (`POST /v1/auth/agents/tokens`). */
        create(input: GeoApiKeyCreateInput, options?: GeoRequestOptions): Promise<GeoApiKeyCreated>;
        /** Lists scoped API keys / agent tokens (`GET /v1/auth/agents/tokens`). */
        list(options?: GeoRequestOptions): Promise<{
            tokens: readonly GeoApiKeySummary[];
        }>;
        /** Revokes an API key immediately (`POST /v1/auth/agents/tokens/revoke`). */
        revoke(id: string, options?: GeoRequestOptions): Promise<{
            revoked: string;
        }>;
    };
    readonly edits: {
        /** 1-call idempotent write: forks, applies edit, saves, and merges or opens a CR. */
        submit(spaceId: string, input: GeoSpaceEditSubmitInput, options?: GeoRequestOptions): Promise<GeoSpaceEditSubmitResult>;
    };
    readonly webhooks: {
        create(input: GeoWebhookCreateInput, options?: GeoRequestOptions): Promise<GeoWebhookCreated>;
        list(options?: GeoRequestOptions): Promise<{
            webhooks: readonly GeoWebhookSummary[];
        }>;
        remove(id: string, options?: GeoRequestOptions): Promise<{
            deleted: boolean;
            id: string;
        }>;
        test(id: string, options?: GeoRequestOptions): Promise<GeoWebhookTestResult>;
    };
    /** Low-level JSON-RPC 2.0 helper against `${relayUrl}/v1/mcp`. */
    mcp<T = unknown>(method: string, params?: Record<string, unknown>, options?: GeoRequestOptions): Promise<T>;
}
/**
 * Creates a Geo client bound to a Relay server (defaults to `https://relay.geobrowser.io`).
 */
export declare function createGeoClient(config?: GeoClientOptions): GeoClient;
/**
 * Verifies Relay's `X-Geo-Webhook-Signature` header (`t=<unix_s>,v1=<hmac_sha256_hex>`) using
 * WebCrypto HMAC-SHA256 in constant time with optional replay-window tolerance (default 300s).
 */
export declare function verifyGeoWebhookSignature(payload: string, signatureHeader: string, secret: string, toleranceSeconds?: number): Promise<boolean>;
//# sourceMappingURL=client.d.ts.map