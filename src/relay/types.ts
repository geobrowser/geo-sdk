/**
 * Shared TypeScript types for the unified Geo Relay HTTP/MCP API.
 */

export type GeoJsonValue = null | boolean | number | string | GeoJsonValue[] | { [key: string]: GeoJsonValue };

export type GeoFetchLike = typeof fetch;

export type GeoAuthTokenProvider =
  | string
  | null
  | undefined
  | (() => string | null | undefined | Promise<string | null | undefined>);

export interface GeoX402AcceptOption {
  readonly scheme: string;
  readonly network: string;
  readonly maxAmountRequired: string;
  readonly asset: string;
  readonly payTo: string;
  readonly resource: string;
  readonly description?: string;
  readonly maxTimeoutSeconds?: number;
  readonly extra?: { readonly creditsPerPayment?: number; [key: string]: unknown };
}

export interface GeoX402Challenge {
  readonly error: string;
  readonly x402Version: number;
  readonly accepts: readonly GeoX402AcceptOption[];
  readonly freeAllotment?: {
    readonly limit: number;
    readonly remaining: number;
    readonly resetAt: number;
  };
  readonly rawHeader?: string;
}

export interface GeoRateLimitInfo {
  readonly limit?: number;
  readonly remaining?: number;
  readonly resetAt?: number;
  readonly creditsRemaining?: number;
  readonly paymentResponse?: string;
  readonly etag?: string;
  readonly queryCost?: number;
  readonly queryTimeMs?: number;
  readonly agentCapRemaining?: number;
  readonly reading?: string;
}

export type GeoPaymentHandler = (
  challenge: GeoX402Challenge,
  context: { readonly url: string; readonly path: string; readonly method: string },
) => string | null | undefined | Promise<string | null | undefined>;

export interface GeoX402TopUpResult {
  readonly credited: number;
  readonly creditsRemaining: number;
  readonly freeRemaining: number;
  readonly freeLimit: number;
  readonly resetAt: number;
}

export interface GeoAgentCap {
  readonly tokenId: string;
  readonly capUnits: number;
  readonly usedUnits: number;
  readonly remainingUnits: number;
  readonly windowMs: number;
  readonly resetAt: number;
  readonly updatedAt?: number;
}

export interface GeoBillingBalance {
  readonly authenticated: boolean;
  readonly freeLimit: number;
  readonly freeUsed: number;
  readonly freeRemaining: number;
  readonly resetAt: number;
  readonly creditsRemaining: number;
  readonly lifetimeCredited: number;
  readonly lifetimeTopUps: number;
  readonly unitsPerUsd: number;
  readonly agentCap?: GeoAgentCap;
  readonly x402: {
    readonly enabled: boolean;
    readonly network: string;
    readonly asset: string;
    readonly payTo: string;
    readonly priceAtomic: string;
    readonly creditsPerPayment: number;
  };
}

export interface GeoBillingReceipt {
  readonly txHash: string;
  readonly amountAtomic: string;
  readonly credits: number;
  readonly network: string;
  readonly asset: string;
  readonly settledAt: number;
}

export interface GeoBillingReceiptsResponse {
  readonly receipts: readonly GeoBillingReceipt[];
}

export interface GeoAgentCapsResponse {
  readonly caps: readonly GeoAgentCap[];
}

export interface GeoSetAgentCapInput {
  /** Max allotment units for this agent token (`0` or `null` removes the cap). */
  readonly capUnits: number | null;
  /** Optional rolling window in ms (`0` = lifetime cap). */
  readonly windowMs?: number;
  /** Reset accumulated usage for this agent token to 0. */
  readonly resetUsed?: boolean;
}

export interface GeoSetAgentCapResponse {
  readonly tokenId: string;
  readonly capUnits: number | null;
  readonly usedUnits?: number;
  readonly remainingUnits?: number;
  readonly windowMs?: number;
  readonly resetAt?: number;
  readonly removed: boolean;
}

export interface GeoBillingUsageDay {
  readonly date: string;
  readonly units: number;
  readonly requests: number;
}

export interface GeoBillingUsage {
  readonly totalUnits: number;
  readonly totalRequests: number;
  readonly unitsPerUsd: number;
  readonly byCategory: {
    readonly gql: number;
    readonly geoql: number;
    readonly search: number;
    readonly rowsEntity: number;
    readonly schemaList: number;
    readonly batch: number;
    readonly subscribe: number;
    readonly media: number;
    readonly mcp: number;
  };
  readonly daily: readonly GeoBillingUsageDay[];
}

export interface GeoFileUploadInput {
  readonly contentType: string;
  readonly dedup?: boolean;
}

export interface GeoFileUploadResult {
  readonly blake3: string;
  readonly ref: string;
  readonly url: string;
  readonly contentType: string;
  readonly size: number;
  readonly costUnits: number;
  readonly deduplicated: boolean;
}

export interface GeoFilePresignInput {
  readonly blake3: string;
  readonly size: number;
  readonly contentType: string;
}

export interface GeoFilePresignResult {
  readonly uploadUrl: string;
  readonly method: 'PUT';
  readonly headers: Readonly<Record<string, string>>;
  readonly blake3: string;
  readonly ref: string;
  readonly url: string;
  readonly size: number;
  readonly expiresAt: number;
  readonly costUnits: number;
}

export interface GeoClientOptions {
  /**
   * Relay base URL. Defaults to `https://relay.geobrowser.io`.
   * May also be a same-origin proxy prefix in browsers (e.g. `'/api/geo'`).
   */
  readonly relayUrl?: string;
  /**
   * Optional internal transport origin for server-to-server calls over loopback/VPC
   * (e.g. `'http://127.0.0.1:8081'`). When set and different from `relayUrl`, the client sends
   * `Host` derived from `relayUrl` (or explicit `hostHeader`).
   */
  readonly apiOrigin?: string;
  /** Explicit `Host` header override when using `apiOrigin`. */
  readonly hostHeader?: string;
  /** Static bearer token (`geo_agt_...` or Relay session JWT) or async provider. */
  readonly auth?: GeoAuthTokenProvider;
  /** Extra default headers attached to every request. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Custom `fetch` implementation (e.g. Next.js `fetch` or mock in tests). */
  readonly fetch?: GeoFetchLike;
  /** Default request timeout in milliseconds (default `10_000`). */
  readonly timeoutMs?: number;
  /**
   * Optional x402 payment callback invoked when Relay answers `402 Payment Required` after
   * exhausting the caller's free allotment. Return a signed `PAYMENT-SIGNATURE` header value to
   * credit the caller's bucket and transparently retry the request once.
   */
  readonly onPaymentRequired?: GeoPaymentHandler;
  /** Optional observer invoked whenever Relay returns `X-RateLimit-*` / credit headers. */
  readonly onRateLimit?: (info: GeoRateLimitInfo) => void;
  /** Default `X-Geo-Error-Status: strict` header for `/query` and `/geoql` (maps `query_refused` to 4xx/5xx). */
  readonly strictErrors?: boolean;
}

export interface GeoRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly bearer?: string | null;
  /** Explicit `PAYMENT-SIGNATURE` header attached to this request. */
  readonly paymentSignature?: string;
  /** Optional `If-None-Match` ETag for conditional GET revalidation (`304 Not Modified`). */
  readonly ifNoneMatch?: string;
  /** Optional `Idempotency-Key` header for safe retry deduplication on write/media POSTs. */
  readonly idempotencyKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Next.js fetch cache hint when running in Next.js RSC/Route Handlers. */
  readonly next?: { readonly revalidate?: number | false; readonly tags?: string[] };
}

export interface GeoNamedRef {
  readonly id: string;
  readonly name: string | null;
}

export interface GeoTypeSchema {
  readonly id: string;
  readonly name: string | null;
  readonly description?: string | null;
  readonly aliases?: readonly string[];
  readonly entityCount?: number;
  readonly relevanceScore?: number;
  readonly subtypeOf?: readonly string[];
  readonly spaceIds?: readonly string[];
  readonly shouldIndex?: boolean;
  readonly properties: readonly GeoNamedRef[];
}

export interface GeoPropertySchema {
  readonly id: string;
  readonly name: string | null;
  readonly description?: string | null;
  readonly aliases?: readonly string[];
  readonly valueType: string | null;
  readonly inverseLabel?: string | null;
  readonly unitId?: string | null;
  readonly maxCount?: number;
  readonly targetTypes: readonly GeoNamedRef[];
}

export interface GeoOntologySubtypeEdge {
  readonly subtypeId: string;
  readonly supertypeId: string;
}

export interface GeoOntologySubpropertyEdge {
  readonly subpropertyId: string;
  readonly superpropertyId: string;
}

export interface GeoOntologyEquivalentPropertyEdge {
  readonly propertyId: string;
  readonly equivalentId: string;
}

export interface GeoOntologyInverseEdge {
  readonly propertyId: string;
  readonly inverseId: string;
}

export interface GeoOntologyUnit {
  readonly id: string;
  readonly name: string;
  readonly dimensionId?: string | null;
  readonly dimensionName?: string | null;
  readonly scale: number;
  readonly offset: number;
}

export interface GeoOntologyTypeSpaceRoute {
  readonly typeId: string;
  readonly spaceIds: readonly string[];
}

export interface GeoSpaceSchema {
  readonly spaceId: string;
  readonly gqlHint?: string;
  readonly types: readonly GeoTypeSchema[];
  readonly properties: readonly GeoPropertySchema[];
}

export interface GeoOntologySchema extends GeoSpaceSchema {
  readonly versionId?: string | null;
  readonly overlaySpaceId?: string | null;
  readonly subtypeEdges?: readonly GeoOntologySubtypeEdge[];
  readonly subpropertyEdges?: readonly GeoOntologySubpropertyEdge[];
  readonly equivalentPropertyEdges?: readonly GeoOntologyEquivalentPropertyEdge[];
  readonly inverseEdges?: readonly GeoOntologyInverseEdge[];
  readonly units?: readonly GeoOntologyUnit[];
  readonly typeRoutes?: readonly GeoOntologyTypeSpaceRoute[];
  readonly nonIndexedTypeIds?: readonly string[];
}

export interface GeoPublicSpaceSummary {
  readonly id: string;
  readonly name: string;
  readonly kind?: string;
  readonly schema?: GeoSpaceSchema;
}

export interface GeoPublicSpacesResponse {
  readonly scope?: 'public';
  readonly query?: string;
  readonly spaces: readonly GeoPublicSpaceSummary[];
  readonly totalCached: number;
}

export interface GeoWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly visibility?: 'private' | 'shared' | 'public';
  readonly state?: string;
  readonly role?: 'owner' | 'editor' | 'viewer';
  readonly revision?: number;
  readonly parentId?: string | null;
  readonly inherit?: 'same' | 'view' | 'none';
}

export interface GeoWorkspacesResponse {
  readonly spaces: readonly GeoWorkspaceSummary[];
  readonly next?: string;
}

export interface GeoSpaceAccess {
  readonly spaceId: string;
  readonly role: 'owner' | 'editor' | 'viewer' | 'none';
  readonly revision?: number;
  readonly access?: 'private' | 'team' | 'published';
  readonly canRead?: boolean;
  readonly canWrite?: boolean;
  readonly canAdmin?: boolean;
}

export type GeoComposition = 'union' | 'override' | 'intersect';

export type GeoReadScope =
  | {
      readonly kind: 'spaces';
      readonly spaceIds: readonly string[];
      readonly versions?: Readonly<Record<string, number | string>>;
      readonly composition?: GeoComposition;
    }
  | {
      readonly kind: 'topic';
      readonly topicId: string;
      readonly perspectiveId?: string;
      readonly downDepth?: number;
      readonly candidates?: boolean;
      readonly disagreement?: boolean;
      readonly resolve?: Readonly<Record<string, string>>;
      readonly excludeSpaceIds?: readonly string[];
    }
  | {
      readonly kind: 'branch';
      readonly branchId: string;
      readonly includeDraft?: boolean;
    }
  | {
      readonly kind: 'all';
      readonly filter?: 'public' | 'both';
    };

export interface GeoPerspectiveSummary {
  readonly id: string;
  readonly name: string;
  readonly isDefault?: boolean;
}

export interface GeoPerspectivesResponse {
  readonly perspectives: readonly GeoPerspectiveSummary[];
}

export interface GeoTopicCandidate {
  readonly spaceId: string;
  readonly rank?: number | null;
  readonly name?: string | null;
}

export interface GeoTopicSummary {
  readonly id: string;
  readonly name?: string | null;
  readonly description?: string | null;
}

export interface GeoTopicsResponse {
  readonly perspectiveId: string;
  readonly topics: readonly GeoTopicSummary[];
}

export interface GeoTopicDetail {
  readonly id: string;
  readonly perspectiveId: string;
  readonly primarySpaceId: string | null;
  readonly candidates: readonly GeoTopicCandidate[];
}

export interface GeoTopicCandidatesResponse {
  readonly topicId: string;
  readonly perspectiveId: string;
  readonly primarySpaceId: string | null;
  readonly candidates: readonly GeoTopicCandidate[];
}

export interface GeoTopicEntitiesQueryInput {
  readonly typeId: string;
  readonly perspectiveId?: string;
  readonly downDepth?: number;
  readonly candidates?: boolean;
  readonly disagreement?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
  readonly reading?: string;
  readonly cellFormat?: GeoCellFormat;
}

export type GeoProposalReviewDecision = 'approve' | 'request_changes' | 'reject';

export interface GeoProposalReviewInput {
  readonly decision: GeoProposalReviewDecision;
  readonly note?: string;
}

export type GeoProposal = GeoChangeRequest;

export type GeoGqlParamScalar = boolean | number | string;

export type GeoQueryLanguage = 'gql' | 'geoql';

export type GeoCellFormat = 'plain' | 'typed';

export interface GeoDetachedCell {
  readonly detached: true;
  readonly valueType: string;
  readonly blob: string;
  readonly byteLength: number;
  readonly codec: number;
  readonly flags: number;
}

export interface GeoReadBlobInput {
  /** 64-hex BLAKE3 digest from a detached cell's `blob` field. */
  readonly digest: string;
  /** Total uncompressed byte length (`> 2048`) from the detached cell's `byteLength` field. */
  readonly byteLength: number;
  /** Codec byte (`0` raw, `1` lz4, `2` zstd) from the detached cell's `codec` field. */
  readonly codec?: number;
  /** Byte offset within the blob (defaults to `0`). */
  readonly offset?: number;
  /** Byte length to read (capped by Relay at 2 MiB per request). */
  readonly length?: number;
}

export interface GeoQueryOptions extends GeoRequestOptions {
  /** Unified 4-kind read scope (`spaces` | `topic` | `branch` | `all`). */
  readonly scope?: GeoReadScope;
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  readonly params?: Readonly<Record<string, GeoGqlParamScalar>>;
  readonly limit?: number;
  readonly cursor?: string;
  /** Hex-encoded GeoDB `DbRef` reading token for snapshot-consistent pagination. */
  readonly reading?: string;
  /** Result cell encoding: `'plain'` (default) or lossless `'typed'` envelopes. */
  readonly cellFormat?: GeoCellFormat;
  /** @deprecated Relay now returns 4xx/5xx by default on `query_refused`. */
  readonly strictErrors?: boolean;
  readonly explain?: boolean;
  /** Query language: `'gql'` (default, ISO GQL) or `'geoql'` (low-level GeoQL). */
  readonly lang?: GeoQueryLanguage;
}

export interface GeoGqlQueryInput {
  /** One space ID or 1..32 space IDs to query as a unified graph. */
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  /** Read-only ISO GQL query string. */
  readonly query: string;
  /**
   * Named `$param` bindings. Pass entity references as `"id:<32-hex>"`
   * (or use `geoRef(entityId)`).
   */
  readonly params?: Readonly<Record<string, GeoGqlParamScalar>>;
  readonly limit?: number;
  readonly cursor?: string;
  readonly reading?: string;
  readonly cellFormat?: GeoCellFormat;
  readonly strictErrors?: boolean;
  /** Validate and return dry-run plan metadata (costs 1 unit instead of 5). */
  readonly explain?: boolean;
}

export interface GeoQueryExplainResponse {
  readonly ok: true;
  readonly explain: true;
  readonly dryRun: true;
  readonly kind: 'gql' | 'geoql';
  readonly spaceIds: readonly string[];
  readonly spacesCount: number;
  readonly paramCount: number;
  readonly limit: number;
  readonly queryBytes: number;
  readonly estimatedCostUnits: number;
  readonly private: boolean;
}

export interface GeoGqlQuerySuccess {
  readonly ok?: true;
  readonly spaceIds: readonly string[];
  readonly reading?: string | null;
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, GeoJsonValue>[];
  readonly rowCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface GeoGqlQueryRefusal {
  readonly ok: false;
  readonly error: 'query_refused';
  readonly category: string;
  readonly code: number;
  readonly codeName?: string;
  readonly span?: { readonly start: number; readonly end: number; readonly excerpt: string };
  readonly hint?: string;
  readonly didYouMean?: readonly string[];
}

export type GeoGqlQueryResponse = GeoGqlQuerySuccess | GeoGqlQueryRefusal;

export interface GeoGeoqlQueryInput {
  /** One space ID or 1..32 space IDs to query as a unified graph. */
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  /** Parameterized GeoQL document (DR-186) returning nested pages in one round trip. */
  readonly doc: string;
  readonly params?: Readonly<Record<string, GeoGqlParamScalar>>;
  readonly limit?: number;
  readonly cursor?: string;
  readonly reading?: string;
  readonly cellFormat?: GeoCellFormat;
  readonly strictErrors?: boolean;
  /** Validate and return dry-run plan metadata (costs 1 unit instead of 5). */
  readonly explain?: boolean;
}

export interface GeoGeoqlPage {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly GeoJsonValue[])[];
  readonly rowCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface GeoGeoqlQuerySuccess {
  readonly ok?: true;
  readonly spaceIds: readonly string[];
  readonly reading?: string | null;
  readonly pages: readonly GeoGeoqlPage[];
}

export type GeoGeoqlQueryResponse = GeoGeoqlQuerySuccess | GeoGqlQueryRefusal;

export interface GeoRowsQueryInput {
  readonly typeId: string;
  readonly properties?: readonly string[];
  readonly propertyIds?: readonly string[];
  readonly limit?: number;
  readonly cursor?: string;
  /** Hex-encoded GeoDB `DbRef` reading token for snapshot-consistent pagination. */
  readonly reading?: string;
  /** Result cell encoding: `'plain'` (default) or lossless `'typed'` envelopes. */
  readonly cellFormat?: GeoCellFormat;
  /** Force POST transport (automatically used when `cursor` is set or `properties.length > 8`). */
  readonly preferPost?: boolean;
}

export interface GeoEntityReadOptions extends GeoRequestOptions {
  readonly reading?: string;
  readonly cellFormat?: GeoCellFormat;
}

export interface GeoRow {
  readonly id: string;
  readonly name: string | null;
  readonly values?: Readonly<Record<string, GeoJsonValue>>;
}

export interface GeoRowsPage {
  readonly spaceId: string;
  readonly typeId: string;
  readonly reading?: string | null;
  readonly rows: readonly GeoRow[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface GeoEntityStatement {
  readonly statementId?: string | null;
  readonly spaceId?: string | null;
  readonly propertyId: string;
  readonly propertyName?: string | null;
  readonly valueType?: string | null;
  readonly value: GeoJsonValue;
  readonly targetName?: string | null;
  readonly propertyCount?: number | null;
}

export interface GeoEntityBacklink {
  readonly statementId?: string | null;
  readonly spaceId?: string | null;
  readonly subjectId: string;
  readonly propertyId: string;
  readonly propertyName?: string | null;
  readonly targetName?: string | null;
}

export interface GeoEntityCard {
  readonly spaceId: string;
  readonly reading?: string | null;
  readonly id: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly statements: readonly GeoEntityStatement[];
  readonly backlinks: readonly GeoEntityBacklink[];
}

export interface GeoEntitiesBatchResponse {
  readonly spaceId: string;
  readonly entities: readonly GeoEntityCard[];
}

export interface GeoEntitiesCrossSpaceBatchInput {
  readonly spaceIds: readonly string[];
  readonly entityIds: readonly string[];
}

export interface GeoEntitiesCrossSpaceBatchResponse {
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  readonly entities: readonly GeoEntityCard[];
}

export type GeoSearchMode = 'auto' | 'bm25' | 'typeahead' | 'exact' | 'vector' | 'hybrid';
export type GeoSearchMetric = 'cosine' | 'l2' | 'inner_product';
export type GeoSearchFusion = 'rrf' | 'linear';
export type GeoSearchHydrate = 'none' | 'basic' | 'card';
export type GeoSearchRerankMode = 'auto' | 'off' | 'always';

export interface GeoSearchInput {
  readonly query?: string;
  readonly scope?: GeoReadScope;
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  readonly typeId?: string;
  readonly typeIds?: readonly string[];
  readonly limit?: number;
  readonly mode?: GeoSearchMode;
  readonly hydrate?: boolean | GeoSearchHydrate;
  readonly prefix?: boolean;
  readonly fuzzy?: boolean;
  readonly tiePrior?: boolean;
  readonly nameOnly?: boolean;
  readonly rerank?: GeoSearchRerankMode;
  readonly propertyId?: string;
  readonly embeddingSpaceId?: string;
  readonly embedding?: readonly number[];
  readonly metric?: GeoSearchMetric;
  readonly fusion?: GeoSearchFusion;
  /** Explicit non-default opt-in to expand unscoped search across all cluster shards. */
  readonly allShards?: boolean;
}

export interface GeoSubscribeOptions extends GeoRequestOptions {
  readonly scope?: GeoReadScope;
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  /** Query language: `'gql'` (default, ISO GQL) or `'geoql'` (low-level GeoQL). */
  readonly lang?: GeoQueryLanguage;
  readonly params?: Readonly<Record<string, GeoGqlParamScalar>>;
  readonly limit?: number;
  readonly pollIntervalMs?: number;
  readonly maxEvents?: number;
  /** Resume cursor sent as `Last-Event-ID` header on reconnect. */
  readonly lastEventId?: string | number;
  /** Previously observed ETag; Relay emits compact `synced` instead of resending snapshot. */
  readonly lastEtag?: string;
}

export interface GeoSubscribeInput {
  readonly spaceId?: string;
  readonly spaceIds?: readonly string[];
  /** ISO GQL query string (provide either `query` or `doc`). */
  readonly query?: string;
  /** Parameterized GeoQL document (provide either `doc` or `query`). */
  readonly doc?: string;
  readonly params?: Readonly<Record<string, GeoGqlParamScalar>>;
  readonly limit?: number;
  readonly pollIntervalMs?: number;
  readonly maxEvents?: number;
  /** Resume cursor sent as `Last-Event-ID` header on reconnect. */
  readonly lastEventId?: string | number;
  /** Previously observed ETag; Relay emits compact `synced` instead of resending snapshot. */
  readonly lastEtag?: string;
}

export interface GeoSubscribeEvent<T = unknown> {
  readonly event: 'snapshot' | 'synced' | 'delta' | 'error';
  readonly seq?: number;
  readonly kind?: 'gql' | 'geoql';
  readonly etag?: string;
  readonly unchanged?: boolean;
  readonly result?: T;
  readonly error?: string;
}

export interface GeoSearchHit {
  readonly id: string;
  readonly spaceId: string | null;
  readonly spaceIds?: readonly string[];
  readonly spaceName?: string;
  readonly spaceNames?: readonly string[];
  readonly score: number;
  readonly ordinal?: number | null;
  /** Retrieval leg bitmask: `1 = lexical`, `2 = vector`, `3 = both lexical & vector`. */
  readonly matchedLegs?: number | null;
  readonly lexicalScore?: number;
  readonly vectorScore?: number;
  readonly rerankScore?: number;
  readonly snippet: string | null;
  readonly name?: string | null;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imageFocalX?: number | null;
  readonly imageFocalY?: number | null;
  readonly typeIds?: readonly string[];
  readonly typeNames?: readonly string[];
  readonly badges?: readonly string[];
  readonly popularity?: number;
  readonly statementCount?: number;
}

export interface GeoSearchResponse {
  readonly query: string;
  readonly spaceId: string | null;
  readonly results: readonly GeoSearchHit[];
  readonly total?: number;
  readonly hint?: string;
}

/** The 11 timeless core `ValueTag`s of GeoDB (embeddings live in `extension` envelopes). */
export type GeoEditValueType =
  | 'boolean'
  | 'integer'
  | 'decimal'
  | 'text'
  | 'bytes'
  | 'instant'
  | 'date'
  | 'point'
  | 'reference'
  | 'content'
  | 'extension';

export interface GeoEditPointValue {
  readonly lon: number;
  readonly lat: number;
  readonly alt?: number;
}

export interface GeoEditInstantObjectValue {
  readonly seconds: number | string;
  readonly nanoseconds?: number;
}

export interface GeoEditExtensionValue {
  /** Registered extension type tag (e.g. `'geo.ext.dense_vector.v1'`). */
  readonly extType: string;
  /** Even-length hex bytes (`"0x..."` or bare hex). */
  readonly bytes: string;
}

export type GeoEditValueInput =
  | string
  | number
  | boolean
  | GeoEditPointValue
  | GeoEditInstantObjectValue
  | GeoEditExtensionValue;

export interface GeoEditQualifierSpec {
  readonly property: string;
  readonly value: GeoEditValueInput;
  readonly valueType: GeoEditValueType;
}

export type GeoEditStatementSpec =
  | {
      readonly property: string;
      readonly op?: 'set' | 'put' | 'add';
      readonly value: GeoEditValueInput;
      readonly valueType: GeoEditValueType;
      readonly position?: string;
      readonly qualifiers?: readonly GeoEditQualifierSpec[];
    }
  | {
      readonly property: string;
      readonly op?: 'set' | 'put' | 'add';
      readonly target: string;
      readonly position?: string;
      readonly qualifiers?: readonly GeoEditQualifierSpec[];
    }
  | {
      readonly property: string;
      readonly op?: 'unset';
      readonly remove?: true;
    }
  | {
      readonly property: string;
      readonly op: 'deactivate' | 'activate';
      readonly statementId: string;
    }
  | {
      readonly property: string;
      readonly op: 'reposition';
      readonly statementId: string;
      readonly position: string;
    }
  | {
      readonly property: string;
      readonly remove: true;
      readonly statementId: string;
    };

export interface GeoEditStatementClaimSpec {
  readonly statementId: string;
  readonly property: string;
  readonly value?: GeoEditValueInput;
  readonly valueType?: GeoEditValueType;
  readonly target?: string;
}

export interface GeoEditEntitySpec {
  readonly types?: readonly string[];
  readonly name?: string;
  readonly description?: string;
  /** Canonical `geo-edit/v1` flag to delete the entity (closes all active statements on it). */
  readonly delete?: true;
  /** @deprecated Use `delete` (`geo-edit/v1` canonical field). Relay accepts both. */
  readonly deleteEntity?: true;
  readonly statements?: readonly GeoEditStatementSpec[];
}

export interface GeoEditOptionsSpec {
  readonly seal?: boolean;
  readonly label?: string;
  readonly title?: string;
  readonly description?: string;
  readonly mode?: 'publish' | 'propose';
}

export interface GeoEditV1 {
  readonly format: 'geo-edit/v1';
  readonly entities: Readonly<Record<string, GeoEditEntitySpec>>;
  readonly statementClaims?: readonly GeoEditStatementClaimSpec[];
  readonly options?: GeoEditOptionsSpec;
  readonly when?: { readonly expectedHead: number };
}

/**
 * @deprecated Use `GeoEditV1` (`format: 'geo-edit/v1'`). Relay still accepts `'geo-graph-edit/v1'`
 * as a backwards-compatible input alias.
 */
export type GeoGraphEditV1 = GeoEditV1 | (Omit<GeoEditV1, 'format'> & { readonly format: 'geo-graph-edit/v1' });

export interface GeoBranchEditResult {
  readonly headSeq?: number;
  readonly statementCount?: number;
  readonly [key: string]: unknown;
}

export interface GeoBranchSaveResult {
  readonly versionSeq?: number;
  readonly versionId?: string;
  readonly [key: string]: unknown;
}

export interface GeoDiffResult {
  readonly changes?: readonly Record<string, unknown>[];
  readonly hasMore?: boolean;
  readonly nextCursor?: string | null;
  readonly [key: string]: unknown;
}

export interface GeoChangeRequestComment {
  readonly id?: string;
  readonly author?: string;
  readonly body: string;
  readonly createdAt?: number;
  readonly [key: string]: unknown;
}

export interface GeoAuthSession {
  readonly subject?: string;
  readonly authenticated?: boolean;
  readonly [key: string]: unknown;
}

export interface GeoBranch {
  readonly id: string;
  readonly spaceId?: string;
  readonly name: string;
  readonly visibility?: 'personal' | 'shared';
  readonly baseVersionSeq?: number;
  readonly headVersionSeq?: number;
  readonly status?: string;
}

export interface GeoChangeRequest {
  readonly id: string;
  readonly spaceId?: string;
  readonly branchId?: string;
  readonly title: string;
  readonly description?: string;
  readonly status: string;
  readonly sourceVersionSeq?: number;
  readonly genesisUrl?: string;
  readonly tablesUrl?: string;
  readonly decisionNote?: string | null;
}

export interface GeoVersionItem {
  readonly seq: number;
  readonly versionId?: string;
  readonly label?: string | null;
  readonly createdAt?: number;
  readonly author?: string | null;
  readonly changeRequestId?: string | null;
}

export interface GeoObjectUploadGrant {
  readonly objectId: string;
  readonly grant: string;
  readonly expiresAt: number;
}

export interface GeoObjectFinalizeResult {
  readonly objectId: string;
  readonly state: string;
  readonly class: string;
}

export interface GeoAgentDeviceStart {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export interface GeoAgentDeviceExchange {
  readonly id: string;
  readonly token: string;
  readonly label: string;
  readonly actions: readonly string[];
  readonly resources: readonly string[];
}

export interface GeoApiKeyCreateInput {
  readonly label: string;
  readonly appId?: string;
  readonly actions: readonly string[];
  readonly resources?: readonly string[];
  readonly expiresAt?: number | null;
}

export interface GeoApiKeySummary {
  readonly id: string;
  readonly agent: string;
  readonly delegation: string;
  readonly label: string;
  readonly appId: string;
  readonly actions: readonly string[];
  readonly resources: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly revoked: boolean;
}

export interface GeoApiKeyCreated extends Omit<GeoApiKeySummary, 'revoked'> {
  readonly token: string;
}

export interface GeoSpaceEditPublishInput {
  readonly edit: GeoGraphEditV1 | Record<string, unknown>;
  readonly title?: string;
  readonly description?: string;
  readonly branchName?: string;
  readonly publish?: boolean;
}

export interface GeoSpaceEditPublishResult {
  readonly mode: 'merged' | 'change_request';
  readonly spaceId: string;
  readonly branchId: string;
  readonly versionSeq: number;
  readonly merged?: boolean;
  readonly changeRequestId?: string;
  readonly status?: string;
}

export type GeoWebhookEventName =
  | 'space.updated'
  | 'change_request.opened'
  | 'change_request.merged'
  | 'billing.low_credits';

export interface GeoWebhookCreateInput {
  readonly url: string;
  readonly events: readonly GeoWebhookEventName[];
  readonly spaceId?: string | null;
}

export interface GeoWebhookSummary {
  readonly id: string;
  readonly url: string;
  readonly events: readonly GeoWebhookEventName[];
  readonly spaceId: string | null;
  readonly createdAt: number;
}

export interface GeoWebhookCreated extends GeoWebhookSummary {
  readonly secret: string;
}

export interface GeoWebhookTestResult {
  readonly delivered: boolean;
  readonly status: number;
  readonly webhookId: string;
}
