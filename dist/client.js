/**
 * Unified Relay-first client for Geo public and private knowledge spaces.
 *
 * Defaults to `https://relay.geobrowser.io` and allows developers to point to any Relay
 * instance (staging, localhost, self-hosted community Relay, or a same-origin browser proxy).
 */
import { DEFAULT_RELAY_URL, normalizeHexId, randomUuidHex } from './identity';
const DEFAULT_TIMEOUT_MS = 10_000;
export class GeoRelayError extends Error {
    status;
    code;
    field;
    retryAfterMs;
    constructor(status, code, options = {}) {
        super(options.message ?? (options.field ? `${code} (${options.field})` : code));
        this.name = 'GeoRelayError';
        this.status = status;
        this.code = code;
        this.field = options.field;
        this.retryAfterMs = options.retryAfterMs;
    }
}
export class GeoPaymentRequiredError extends GeoRelayError {
    challenge;
    constructor(challenge) {
        super(402, challenge.error || 'payment_required', {
            message: `Geo Relay payment required (x402 v${challenge.x402Version})`,
        });
        this.name = 'GeoPaymentRequiredError';
        this.challenge = challenge;
    }
}
export class GeoQueryRefusalError extends GeoRelayError {
    category;
    queryCode;
    span;
    hint;
    constructor(refusal) {
        super(422, refusal.error || 'query_refused', {
            message: refusal.hint ?? `Geo query refused (${refusal.category}, code ${refusal.code})`,
        });
        this.name = 'GeoQueryRefusalError';
        this.category = refusal.category;
        this.queryCode = refusal.code;
        this.span = refusal.span;
        this.hint = refusal.hint;
    }
}
/** Type guard returning true when a `queryGql` or `queryGeoql` response is a structured refusal. */
export function isGeoQueryRefusal(res) {
    return res.ok === false;
}
function parseIntHeader(headers, name) {
    const raw = headers.get(name);
    if (!raw)
        return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
}
function extractRateLimitInfo(headers) {
    const limit = parseIntHeader(headers, 'x-ratelimit-limit');
    const remaining = parseIntHeader(headers, 'x-ratelimit-remaining');
    const resetAt = parseIntHeader(headers, 'x-ratelimit-reset');
    const creditsRemaining = parseIntHeader(headers, 'x-geo-credits-remaining');
    const paymentResponse = headers.get('payment-response') ?? undefined;
    const etag = headers.get('etag') ?? undefined;
    const queryCost = parseIntHeader(headers, 'x-geo-query-cost');
    const queryTimeMs = parseIntHeader(headers, 'x-geo-query-time-ms');
    const agentCapRemaining = parseIntHeader(headers, 'x-geo-agent-cap-remaining');
    if (limit === undefined &&
        remaining === undefined &&
        resetAt === undefined &&
        creditsRemaining === undefined &&
        paymentResponse === undefined &&
        etag === undefined &&
        queryCost === undefined &&
        queryTimeMs === undefined &&
        agentCapRemaining === undefined) {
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
    };
}
function parseX402Challenge(parsed, rawHeader) {
    const accepts = Array.isArray(parsed.accepts)
        ? parsed.accepts
        : [];
    const freeAllotment = parsed.freeAllotment && typeof parsed.freeAllotment === 'object'
        ? parsed.freeAllotment
        : undefined;
    return {
        error: typeof parsed.error === 'string' ? parsed.error : 'payment_required',
        x402Version: typeof parsed.x402Version === 'number' ? parsed.x402Version : 2,
        accepts,
        freeAllotment,
        ...(rawHeader ? { rawHeader } : {}),
    };
}
function normalizeRelayBase(raw) {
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
async function resolveAuthToken(override, provider) {
    if (override !== undefined)
        return override?.trim() || null;
    if (typeof provider === 'function') {
        const val = await provider();
        return val?.trim() || null;
    }
    return provider?.trim() || null;
}
function parseRetryAfterMs(header) {
    if (!header)
        return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0)
        return Math.round(seconds * 1000);
    const dateMs = Date.parse(header);
    if (Number.isFinite(dateMs))
        return Math.max(0, dateMs - Date.now());
    return undefined;
}
async function sha256Hex(bytes) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    const view = new Uint8Array(digest);
    let out = '';
    for (let i = 0; i < view.length; i++) {
        out += view[i].toString(16).padStart(2, '0');
    }
    return out;
}
/**
 * Creates a Geo client bound to a Relay server (defaults to `https://relay.geobrowser.io`).
 */
export function createGeoClient(config = {}) {
    const pub = normalizeRelayBase(config.relayUrl);
    const transport = config.apiOrigin ? normalizeRelayBase(config.apiOrigin) : pub;
    const fetcher = config.fetch ?? ((...args) => globalThis.fetch(...args));
    const defaultTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const defaultHeaders = config.headers ?? {};
    const hostOverride = config.hostHeader ?? (!pub.isRelative && transport.baseUrl !== pub.baseUrl ? pub.host : undefined);
    async function executeFetch(path, init) {
        const qs = new URLSearchParams();
        if (init.query) {
            for (const [k, v] of Object.entries(init.query)) {
                if (v === undefined || v === '')
                    continue;
                qs.set(k, String(v));
            }
        }
        const queryStr = qs.toString();
        const url = `${transport.baseUrl}${path}${queryStr ? `?${queryStr}` : ''}`;
        const token = await resolveAuthToken(init.options?.bearer, config.auth);
        const headers = {
            ...(init.accept ? { Accept: init.accept } : {}),
            ...defaultHeaders,
            ...init.options?.headers,
        };
        if (hostOverride)
            headers.Host = hostOverride;
        if (token)
            headers.Authorization = `Bearer ${token}`;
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
            if (extSignal.aborted)
                controller.abort(extSignal.reason);
            else
                extSignal.addEventListener('abort', onAbort, { once: true });
        }
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort(new Error(`Geo Relay request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        try {
            const fetchInit = {
                method: init.method,
                headers,
                body: init.body,
                signal: controller.signal,
                ...(init.options?.next ? { next: init.options.next } : {}),
            };
            let response;
            try {
                response = await fetcher(url, fetchInit);
            }
            catch (err) {
                if (!timedOut && extSignal?.aborted)
                    throw err;
                throw new GeoRelayError(timedOut ? 504 : 502, timedOut ? 'timeout' : 'network_error', { message: timedOut ? `Geo Relay timed out for ${path}` : `Geo Relay unreachable for ${path}` });
            }
            if (config.onRateLimit) {
                const rl = extractRateLimitInfo(response.headers);
                if (rl)
                    config.onRateLimit(rl);
            }
            return { response, url };
        }
        finally {
            clearTimeout(timer);
            extSignal?.removeEventListener('abort', onAbort);
        }
    }
    async function requestJson(path, init = {}) {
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
        const raw = await response.text();
        let parsed = {};
        if (raw.length > 0) {
            try {
                parsed = JSON.parse(raw);
            }
            catch {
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
                    return requestJson(path, {
                        ...init,
                        paymentRetry: true,
                        options: { ...init.options, paymentSignature: sig.trim() },
                    });
                }
            }
            throw new GeoPaymentRequiredError(challenge);
        }
        if (!response.ok) {
            const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
            const field = typeof parsed.field === 'string' ? parsed.field : undefined;
            const message = typeof parsed.message === 'string' ? parsed.message : undefined;
            throw new GeoRelayError(response.status, code, {
                field,
                message,
                retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
            });
        }
        return parsed;
    }
    return {
        relayUrl: pub.baseUrl,
        apiOrigin: transport.baseUrl,
        mcpUrl: `${pub.baseUrl}/v1/mcp`,
        openApiUrl: `${pub.baseUrl}/v1/agent/openapi.json`,
        spaces: {
            listPublic(input, options) {
                return requestJson('/v1/knowledge/spaces', {
                    query: { scope: 'public', limit: input?.limit },
                    options,
                });
            },
            find(query, input, options) {
                return requestJson('/v1/knowledge/spaces', {
                    query: {
                        scope: 'public',
                        query,
                        limit: input?.limit,
                        includeSchema: input?.includeSchema ? '1' : undefined,
                        schemaLimit: input?.schemaLimit,
                    },
                    options,
                });
            },
            listWorkspaces(input, options) {
                return requestJson('/v1/knowledge/spaces', {
                    query: { after: input?.after },
                    options,
                });
            },
            access(spaceId, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/access`, { options });
            },
            schema(spaceId, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/schema`, { options });
            },
            versions(spaceId, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/versions`, { query: { limit: input?.limit, before: input?.before }, options });
            },
            versionDiff(spaceId, versionSeq, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/versions/${versionSeq}/diff`, { query: { entityId: input?.entityId ? normalizeHexId(input.entityId, 'entityId') : undefined }, options });
            },
            entityVersions(spaceId, entityId, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/${normalizeHexId(entityId, 'entityId')}/versions`, { query: { limit: input?.limit, before: input?.before }, options });
            },
        },
        ontology(options) {
            return requestJson('/v1/knowledge/ontology', { options });
        },
        queryGql(input, options) {
            const spaceIds = input.spaceIds?.length
                ? input.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
                : input.spaceId
                    ? [normalizeHexId(input.spaceId, 'spaceId')]
                    : [];
            if (spaceIds.length === 0) {
                throw new Error('queryGql requires spaceId or non-empty spaceIds');
            }
            return requestJson('/v1/knowledge/query', {
                method: 'POST',
                query: input.explain ? { dryRun: true } : undefined,
                body: {
                    spaceIds,
                    query: input.query,
                    ...(input.params ? { params: input.params } : {}),
                    ...(input.limit !== undefined ? { limit: input.limit } : {}),
                    ...(input.cursor ? { cursor: input.cursor } : {}),
                    ...(input.explain ? { explain: true } : {}),
                },
                options,
            });
        },
        queryGeoql(input, options) {
            const spaceIds = input.spaceIds?.length
                ? input.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
                : input.spaceId
                    ? [normalizeHexId(input.spaceId, 'spaceId')]
                    : [];
            if (spaceIds.length === 0) {
                throw new Error('queryGeoql requires spaceId or non-empty spaceIds');
            }
            return requestJson('/v1/knowledge/geoql', {
                method: 'POST',
                query: input.explain ? { dryRun: true } : undefined,
                body: {
                    spaceIds,
                    doc: input.doc,
                    ...(input.params ? { params: input.params } : {}),
                    ...(input.limit !== undefined ? { limit: input.limit } : {}),
                    ...(input.cursor ? { cursor: input.cursor } : {}),
                    ...(input.explain ? { explain: true } : {}),
                },
                options,
            });
        },
        async *iterateGql(input, options) {
            let cursor = input.cursor;
            while (true) {
                const res = await this.queryGql({ ...input, cursor }, options);
                if (isGeoQueryRefusal(res))
                    throw new GeoQueryRefusalError(res);
                for (const row of res.rows)
                    yield row;
                if (!res.hasMore || !res.nextCursor)
                    break;
                cursor = res.nextCursor;
            }
        },
        rows(spaceId, input, options) {
            const sid = normalizeHexId(spaceId, 'spaceId');
            const tid = normalizeHexId(input.typeId, 'typeId');
            const props = input.properties?.map(p => normalizeHexId(p, 'propertyId'));
            const usePost = Boolean(input.preferPost || input.cursor || (props && props.length > 8));
            if (usePost) {
                return requestJson(`/v1/knowledge/spaces/${sid}/rows`, {
                    method: 'POST',
                    body: {
                        typeId: tid,
                        ...(props?.length ? { select: props } : {}),
                        ...(input.limit !== undefined ? { limit: input.limit } : {}),
                        ...(input.cursor ? { cursor: input.cursor } : {}),
                    },
                    options,
                });
            }
            return requestJson(`/v1/knowledge/spaces/${sid}/rows`, {
                method: 'GET',
                query: {
                    type: tid,
                    properties: props?.length ? props.join(',') : undefined,
                    limit: input.limit,
                },
                options,
            });
        },
        async *iterateRows(spaceId, input, options) {
            let cursor = input.cursor;
            while (true) {
                const page = await this.rows(spaceId, { ...input, cursor }, options);
                for (const row of page.rows)
                    yield row;
                if (!page.hasMore || !page.nextCursor)
                    break;
                cursor = page.nextCursor;
            }
        },
        entity(spaceId, entityId, options) {
            return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/${normalizeHexId(entityId, 'entityId')}`, { options });
        },
        entities(spaceId, entityIds, options) {
            return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/entities/batch`, {
                method: 'POST',
                body: { entityIds: entityIds.map(id => normalizeHexId(id, 'entityId')) },
                options,
            });
        },
        entitiesCrossSpace(input, options) {
            return requestJson('/v1/knowledge/entities/batch', {
                method: 'POST',
                body: {
                    spaceIds: input.spaceIds.map(id => normalizeHexId(id, 'spaceId')),
                    entityIds: input.entityIds.map(id => normalizeHexId(id, 'entityId')),
                },
                options,
            });
        },
        search(input, options) {
            const normalizedSpaces = input.spaceIds?.length
                ? input.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
                : undefined;
            const normalizedTypes = input.typeIds?.length
                ? [...new Set(input.typeIds.map(id => normalizeHexId(id, 'typeId')))].sort()
                : undefined;
            const primaryTypeId = input.typeId
                ? normalizeHexId(input.typeId, 'typeId')
                : normalizedTypes?.[0];
            const usePost = Boolean(normalizedSpaces?.length ||
                normalizedTypes?.length ||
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
                input.embeddingSpaceId);
            if (usePost) {
                return requestJson('/v1/knowledge/search', {
                    method: 'POST',
                    body: {
                        ...(input.query ? { query: input.query } : {}),
                        ...(input.spaceId ? { spaceId: normalizeHexId(input.spaceId, 'spaceId') } : {}),
                        ...(normalizedSpaces ? { spaceIds: normalizedSpaces } : {}),
                        ...(primaryTypeId ? { typeId: primaryTypeId } : {}),
                        ...(normalizedTypes ? { typeIds: normalizedTypes } : {}),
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
                    },
                    options,
                });
            }
            return requestJson('/v1/knowledge/search', {
                query: {
                    query: input.query,
                    space: input.spaceId ? normalizeHexId(input.spaceId, 'spaceId') : undefined,
                    typeId: primaryTypeId,
                    mode: input.mode,
                    limit: input.limit,
                },
                options,
            });
        },
        async *subscribe(input, options) {
            const spaceIds = input.spaceIds?.length
                ? input.spaceIds.map(id => normalizeHexId(id, 'spaceId'))
                : input.spaceId
                    ? [normalizeHexId(input.spaceId, 'spaceId')]
                    : [];
            if (spaceIds.length === 0) {
                throw new Error('subscribe requires spaceId or non-empty spaceIds');
            }
            const subHeaders = { ...options?.headers };
            if (input.lastEventId !== undefined) {
                subHeaders['Last-Event-ID'] = String(input.lastEventId);
            }
            const { response } = await executeFetch('/v1/knowledge/subscribe', {
                method: 'POST',
                body: JSON.stringify({
                    spaceIds,
                    ...(input.doc ? { doc: input.doc } : { query: input.query }),
                    ...(input.params ? { params: input.params } : {}),
                    ...(input.limit !== undefined ? { limit: input.limit } : {}),
                    ...(input.pollIntervalMs !== undefined ? { pollIntervalMs: input.pollIntervalMs } : {}),
                    ...(input.maxEvents !== undefined ? { maxEvents: input.maxEvents } : {}),
                    ...(input.lastEtag ? { lastEtag: input.lastEtag } : {}),
                }),
                contentType: 'application/json',
                accept: 'text/event-stream',
                options: { ...options, headers: subHeaders, timeoutMs: options?.timeoutMs ?? 60 * 60 * 1000 },
            });
            if (!response.ok || !response.body) {
                throw new GeoRelayError(response.status, 'subscribe_failed');
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            let eventName = 'snapshot';
            const dataLines = [];
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done)
                        break;
                    buf += decoder.decode(value, { stream: true });
                    let idx;
                    while ((idx = buf.indexOf('\n')) !== -1) {
                        const line = buf.slice(0, idx).replace(/\r$/, '');
                        buf = buf.slice(idx + 1);
                        if (line === '') {
                            if (dataLines.length > 0) {
                                const raw = dataLines.join('\n');
                                dataLines.length = 0;
                                const parsed = JSON.parse(raw);
                                yield {
                                    event: eventName,
                                    seq: typeof parsed.seq === 'number' ? parsed.seq : undefined,
                                    kind: parsed.kind === 'gql' || parsed.kind === 'geoql' ? parsed.kind : undefined,
                                    etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
                                    unchanged: typeof parsed.unchanged === 'boolean' ? parsed.unchanged : undefined,
                                    result: parsed.result,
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
                        }
                        else if (line.startsWith('data:')) {
                            dataLines.push(line.slice(5).trimStart());
                        }
                    }
                }
            }
            finally {
                reader.releaseLock();
            }
        },
        branches: {
            list(spaceId, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/branches`, { query: { status: input?.status }, options });
            },
            create(spaceId, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/branches`, {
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
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}`, { options });
            },
            applyEdit(branchId, edit, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/edit`, {
                    method: 'POST',
                    body: {
                        key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
                        edit,
                    },
                    options,
                });
            },
            save(branchId, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/save`, {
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
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/discard`, {
                    method: 'POST',
                    body: {
                        expectedHead: input.expectedHead,
                        key: input.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
                    },
                    options,
                });
            },
            diff(branchId, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/diff`, { query: { against: input?.against, cursor: input?.cursor, limit: input?.limit }, options });
            },
            rebase(branchId, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/rebase`, {
                    method: 'POST',
                    body: {
                        policy: input?.policy ?? 'fail',
                        key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex(),
                    },
                    options,
                });
            },
            merge(branchId, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/merge`, {
                    method: 'POST',
                    body: { key: input?.key ? normalizeHexId(input.key, 'key') : randomUuidHex() },
                    options,
                });
            },
            delete(branchId, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}`, { method: 'DELETE', options });
            },
        },
        changeRequests: {
            open(branchId, input, options) {
                return requestJson(`/v1/knowledge/branches/${normalizeHexId(branchId, 'branchId')}/change-requests`, { method: 'POST', body: input, options });
            },
            listForSpace(spaceId, input, options) {
                return requestJson(`/v1/knowledge/spaces/${normalizeHexId(spaceId, 'spaceId')}/change-requests`, { query: { status: input?.status }, options });
            },
            inbox(input, options) {
                return requestJson('/v1/knowledge/change-requests', {
                    query: {
                        role: input?.role,
                        status: input?.status,
                        spaceId: input?.spaceId ? normalizeHexId(input.spaceId, 'spaceId') : undefined,
                        branchId: input?.branchId ? normalizeHexId(input.branchId, 'branchId') : undefined,
                    },
                    options,
                });
            },
            get(crId, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}`, { options });
            },
            diff(crId, input, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/diff`, { query: { against: input?.against, cursor: input?.cursor, limit: input?.limit }, options });
            },
            comments(crId, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/comments`, { options });
            },
            addComment(crId, body, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/comments`, { method: 'POST', body: { body }, options });
            },
            update(crId, input, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/update`, { method: 'POST', body: input, options });
            },
            approve(crId, input, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/approve`, { method: 'POST', body: input ?? {}, options });
            },
            requestChanges(crId, note, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/request-changes`, { method: 'POST', body: { note }, options });
            },
            reject(crId, note, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/reject`, { method: 'POST', body: { note }, options });
            },
            merge(crId, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/merge`, { method: 'POST', body: {}, options });
            },
            close(crId, options) {
                return requestJson(`/v1/knowledge/change-requests/${normalizeHexId(crId, 'crId')}/close`, { method: 'POST', body: {}, options });
            },
        },
        objects: {
            async upload(workspaceId, bytes, input, options) {
                const digest = await sha256Hex(bytes);
                const grant = await requestJson('/v1/objects/upload', {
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
                return requestJson('/v1/objects/finalize', {
                    method: 'POST',
                    body: { objectId: grant.objectId },
                    options,
                });
            },
            downloadGrant(objectId, options) {
                return requestJson('/v1/objects/download', {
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
                if (!res.ok)
                    throw new GeoRelayError(res.status, 'object_download_failed');
                return new Uint8Array(await res.arrayBuffer());
            },
        },
        auth: {
            session(options) {
                return requestJson('/v1/auth/session', { options });
            },
            startAgentDevice(input, options) {
                return requestJson('/v1/auth/agents/device/start', {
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
                return requestJson('/v1/auth/agents/device/exchange', {
                    method: 'POST',
                    body: { deviceCode },
                    options,
                });
            },
        },
        billing: {
            getBalance(options) {
                return requestJson('/v1/billing/balance', { options });
            },
            getUsage(options) {
                return requestJson('/v1/billing/usage', { options });
            },
            getReceipts(options) {
                return requestJson('/v1/billing/receipts', { options });
            },
            getAgentCaps(options) {
                return requestJson('/v1/billing/agent-caps', { options });
            },
            setAgentCap(tokenId, input, options) {
                return requestJson(`/v1/billing/agent-caps/${encodeURIComponent(tokenId)}`, {
                    method: 'PUT',
                    body: {
                        capUnits: input.capUnits ?? 0,
                        ...(input.windowMs !== undefined ? { windowMs: input.windowMs } : {}),
                        ...(input.resetUsed !== undefined ? { resetUsed: input.resetUsed } : {}),
                    },
                    options,
                });
            },
            topUpX402(paymentSignature, options) {
                return requestJson('/v1/billing/x402/topup', {
                    method: 'POST',
                    body: {},
                    paymentRetry: true,
                    options: { ...options, paymentSignature },
                });
            },
        },
        media: {
            async upload(bytes, input, options) {
                const body = new Uint8Array(bytes.byteLength);
                body.set(bytes);
                const query = input.dedup ? { dedup: true } : undefined;
                const { response, url } = await executeFetch('/v1/media/upload', {
                    method: 'POST',
                    query,
                    body,
                    contentType: input.contentType,
                    accept: 'application/json',
                    options,
                });
                if (response.status === 402 && config.onPaymentRequired && !options?.paymentSignature) {
                    const text = await response.text().catch(() => '');
                    let challenge;
                    try {
                        challenge = JSON.parse(text);
                    }
                    catch {
                        challenge = { error: 'payment_required', x402Version: 2, accepts: [] };
                    }
                    const sig = await config.onPaymentRequired(challenge, {
                        url,
                        path: '/v1/media/upload',
                        method: 'POST',
                    });
                    if (sig) {
                        return this.upload(bytes, input, { ...options, paymentSignature: sig });
                    }
                    throw new GeoPaymentRequiredError(challenge);
                }
                const text = await response.text().catch(() => '');
                if (!response.ok) {
                    throw new GeoRelayError(response.status, 'media_upload_failed', { message: text });
                }
                return JSON.parse(text);
            },
            presign(input, options) {
                return requestJson('/v1/media/presign', {
                    method: 'POST',
                    body: input,
                    options,
                });
            },
        },
        apiKeys: {
            create(input, options) {
                return requestJson('/v1/auth/agents/tokens', {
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
                return requestJson('/v1/auth/agents/tokens', {
                    method: 'GET',
                    options,
                });
            },
            revoke(id, options) {
                return requestJson('/v1/auth/agents/tokens/revoke', {
                    method: 'POST',
                    body: { id },
                    options,
                });
            },
        },
        edits: {
            submit(spaceId, input, options) {
                const sid = normalizeHexId(spaceId, 'spaceId');
                const idempotencyKey = options?.idempotencyKey ?? randomUuidHex();
                return requestJson(`/v1/knowledge/spaces/${sid}/edits`, {
                    method: 'POST',
                    body: input,
                    options: { ...options, idempotencyKey },
                });
            },
        },
        webhooks: {
            create(input, options) {
                return requestJson('/v1/webhooks', {
                    method: 'POST',
                    body: input,
                    options,
                });
            },
            list(options) {
                return requestJson('/v1/webhooks', {
                    method: 'GET',
                    options,
                });
            },
            remove(id, options) {
                return requestJson(`/v1/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE', options });
            },
            test(id, options) {
                return requestJson(`/v1/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST', body: {}, options });
            },
        },
        async mcp(method, params, options) {
            const payload = await requestJson('/v1/mcp', {
                method: 'POST',
                body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
                options,
            });
            if (payload.error) {
                throw new GeoRelayError(400, `mcp_${payload.error.code}`, {
                    message: payload.error.message,
                });
            }
            return payload.result;
        },
    };
}
/**
 * Verifies Relay's `X-Geo-Webhook-Signature` header (`t=<unix_s>,v1=<hmac_sha256_hex>`) using
 * WebCrypto HMAC-SHA256 in constant time with optional replay-window tolerance (default 300s).
 */
export async function verifyGeoWebhookSignature(payload, signatureHeader, secret, toleranceSeconds = 300) {
    const parts = Object.fromEntries(signatureHeader
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(part => {
        const eq = part.indexOf('=');
        return eq > 0 ? [part.slice(0, eq), part.slice(eq + 1)] : [part, ''];
    }));
    const ts = parts.t;
    const sigHex = parts.v1?.toLowerCase();
    if (!ts || !sigHex || !/^[0-9a-f]{64}$/.test(sigHex))
        return false;
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum))
        return false;
    if (toleranceSeconds > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        if (Math.abs(nowSec - tsNum) > toleranceSeconds)
            return false;
    }
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${payload}`)));
    let expectedHex = '';
    for (let i = 0; i < mac.length; i++)
        expectedHex += mac[i].toString(16).padStart(2, '0');
    let diff = 0;
    for (let i = 0; i < 64; i++)
        diff |= expectedHex.charCodeAt(i) ^ sigHex.charCodeAt(i);
    return diff === 0;
}
//# sourceMappingURL=client.js.map