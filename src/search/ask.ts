/**
 * Single-RTT natural-language graph QA transport (`POST /v1/ask`, `geo-db#31`, `#48`).
 *
 * Replaces multi-RTT client-side ontology download + JS decomposition with one Relay round-trip
 * returning `{ answerKind, directValues, entities, compiledPlan, reading, degradedLegs }`,
 * falling back cleanly to `POST /v1/search` (`fusion: 'dbsf'`) if an older Relay returns 404.
 */
import { normalizeHexId } from '../relay/identity.js';
import { resolveMediaUrl } from '../relay/media.js';
import type { RelaySemanticHit } from './index.js';
import { CircuitBreaker, isAbortError, SingleflightGroup } from './state-machines.js';

export type AskScope =
  | { readonly kind: 'all' }
  | {
      readonly kind: 'spaces';
      readonly spaceIds: readonly string[];
      readonly composition?: 'union' | 'override' | 'intersect';
    }
  | {
      readonly kind: 'hierarchy';
      readonly anchorSpaceId: string;
      readonly direction?: 'up' | 'down' | 'both';
      readonly hierarchySpaceId?: string;
      readonly maxDepth?: number;
    }
  | {
      readonly kind: 'topic';
      readonly topicId: string;
      readonly downDepth?: number;
    };

export interface AskSupportingFact {
  readonly propertyId: string;
  readonly propertyName?: string;
  readonly targetId?: string;
  readonly targetName?: string;
  readonly value?: string | number | boolean;
  readonly spaceId: string;
  readonly versionId?: string;
}

export interface AskDirectValue {
  readonly kind: 'scalar' | 'count' | 'boolean';
  readonly propertyId?: string;
  readonly propertyName?: string;
  readonly value: string | number | boolean | null;
  readonly unit?: string | null;
  readonly supportingFacts?: readonly AskSupportingFact[];
}

export interface AskRequest {
  readonly question: string;
  readonly scope?: AskScope;
  readonly perspectiveSpaceId?: string;
  readonly limit?: number;
  readonly rerank?: boolean;
  readonly relayOrigin?: string;
  readonly relayToken?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}

export interface AskResponse {
  readonly answerKind: 'entity_list' | 'property_factoid' | 'count' | 'boolean_check';
  readonly directValues: readonly AskDirectValue[];
  readonly entities: readonly RelaySemanticHit[];
  readonly compiledPlan: { readonly ir: unknown; readonly gql: string };
  readonly reading?: string;
  readonly degradedLegs: readonly string[];
  readonly timingsMs?: Readonly<Record<string, number>>;
}

interface RawAskHit {
  id?: string;
  spaceId?: string | null;
  spaceIds?: string[];
  spaceName?: string | null;
  spaceNames?: string[];
  name?: string | null;
  description?: string | null;
  facets?: string | null;
  imageUrl?: string | null;
  typeIds?: string[];
  typeNames?: string[];
  score?: number;
  rerankScore?: number;
  lexicalScore?: number;
  vectorScore?: number;
  matchedLegs?: number | null;
  popularity?: number;
  ordinal?: number | null;
}

const askSingleflight = new SingleflightGroup<string, AskResponse>();
const askBreaker = new CircuitBreaker({ cooldownMs: 5_000, maxCooldownMs: 30_000, failureThreshold: 5 });
const askUnsupportedOrigins = new Set<string>();

export function resetAskClientState(): void {
  askBreaker.reset();
  askUnsupportedOrigins.clear();
}

/** Builds a canonical `hierarchy` scope (`geo-db#33`) for Space-anchored navigation. */
export function buildHierarchyScope(
  anchorSpaceId: string,
  direction: 'up' | 'down' | 'both' = 'down',
  opts?: { readonly hierarchySpaceId?: string; readonly maxDepth?: number },
): AskScope {
  const cleanAnchor = normalizeHexId(anchorSpaceId) ?? anchorSpaceId;
  const cleanHier = opts?.hierarchySpaceId
    ? (normalizeHexId(opts.hierarchySpaceId) ?? opts.hierarchySpaceId)
    : undefined;
  return {
    kind: 'hierarchy',
    anchorSpaceId: cleanAnchor,
    direction,
    ...(cleanHier ? { hierarchySpaceId: cleanHier } : {}),
    ...(opts?.maxDepth !== undefined ? { maxDepth: opts.maxDepth } : {}),
  };
}

function mapRawHit(h: RawAskHit): RelaySemanticHit | null {
  const id = typeof h.id === 'string' ? (normalizeHexId(h.id) ?? h.id) : '';
  if (!id) return null;
  const space = typeof h.spaceId === 'string' ? (normalizeHexId(h.spaceId) ?? h.spaceId) : '';
  const typeIds = Array.isArray(h.typeIds) ? h.typeIds : [];
  const typeNames = Array.isArray(h.typeNames) ? h.typeNames : [];
  const types = typeIds.map((tid, idx) => ({
    id: normalizeHexId(tid) ?? tid,
    ...(typeNames[idx] ? { name: typeNames[idx] } : {}),
  }));
  return {
    id,
    space,
    ...(Array.isArray(h.spaceIds) ? { spaceIds: h.spaceIds } : {}),
    ...(typeof h.spaceName === 'string' ? { spaceName: h.spaceName } : {}),
    ...(Array.isArray(h.spaceNames) ? { spaceNames: h.spaceNames } : {}),
    name: typeof h.name === 'string' && h.name.trim() ? h.name : id,
    ...(typeof h.description === 'string' ? { description: h.description } : {}),
    ...(typeof h.facets === 'string' ? { facets: h.facets } : {}),
    ...(resolveMediaUrl(h.imageUrl) ? { imageUrl: resolveMediaUrl(h.imageUrl) ?? undefined } : {}),
    ...(types.length > 0 ? { types } : {}),
    ...(typeof h.score === 'number' ? { score: h.score } : {}),
    ...(typeof h.rerankScore === 'number' ? { rerankScore: h.rerankScore } : {}),
    ...(typeof h.lexicalScore === 'number' ? { lexicalScore: h.lexicalScore } : {}),
    ...(typeof h.vectorScore === 'number' ? { vectorScore: h.vectorScore } : {}),
    ...(typeof h.matchedLegs === 'number' ? { matchedLegs: h.matchedLegs } : {}),
    ...(typeof h.popularity === 'number' ? { popularity: h.popularity } : {}),
    ...(typeof h.ordinal === 'number' ? { ordinal: h.ordinal } : {}),
    semanticMode: 'hybrid',
  };
}

function emptyAskResponse(degradedLegs: readonly string[] = []): AskResponse {
  return {
    answerKind: 'entity_list',
    directValues: [],
    entities: [],
    compiledPlan: { ir: null, gql: '' },
    degradedLegs,
  };
}

/**
 * Executes a single-RTT natural-language graph query against Relay `POST /v1/ask`.
 * Deduplicates concurrent identical questions via `SingleflightGroup`, honors `AbortSignal`,
 * and falls back cleanly to `POST /v1/search` (`fusion: 'dbsf'`) on HTTP 404.
 */
export async function askKnowledgeGraph(req: AskRequest): Promise<AskResponse> {
  const question = req.question.trim();
  if (!question) return emptyAskResponse();
  if (req.signal?.aborted) return emptyAskResponse();

  const origin = (req.relayOrigin ?? 'https://relay.geobrowser.io').replace(/\/+$/, '');
  const fetchFn = req.fetchImpl ?? fetch;
  const key = `${origin}|${question}|${JSON.stringify(req.scope ?? null)}|${req.limit ?? 20}|${req.rerank ? 1 : 0}`;

  return askSingleflight.run(key, async () => {
    if (askBreaker.isOpen()) return emptyAskResponse(['circuit_open']);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'GeoSDK-Ask/1.0',
    };
    if (req.relayToken?.trim()) headers.authorization = `Bearer ${req.relayToken.trim()}`;

    const runOnce = async (useFallback: boolean): Promise<AskResponse | 'retry_fallback'> => {
      const url = useFallback ? `${origin}/v1/search` : `${origin}/v1/ask`;
      const body = useFallback
        ? {
            query: question,
            mode: 'hybrid',
            fusion: 'dbsf',
            fuzzy: true,
            hydrate: 'card',
            limit: req.limit ?? 20,
            ...(req.scope ? { scope: req.scope } : {}),
            ...(req.rerank ? { rerank: true } : {}),
          }
        : {
            question,
            ...(req.scope ? { scope: req.scope } : {}),
            ...(req.perspectiveSpaceId ? { perspectiveSpaceId: req.perspectiveSpaceId } : {}),
            ...(req.limit !== undefined ? { limit: req.limit } : {}),
            ...(req.rerank !== undefined ? { rerank: req.rerank } : {}),
          };

      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: req.signal,
        });
        if (!useFallback && res.status === 404) {
          askUnsupportedOrigins.add(origin);
          return 'retry_fallback';
        }
        if (!res.ok) {
          askBreaker.recordFailure({ httpStatus: res.status });
          return emptyAskResponse([`http_${res.status}`]);
        }
        askBreaker.recordSuccess();
        const json = (await res.json()) as Record<string, unknown>;
        const rawHits = (
          Array.isArray(json.entities)
            ? json.entities
            : Array.isArray(json.results)
              ? json.results
              : Array.isArray(json.hits)
                ? json.hits
                : []
        ) as RawAskHit[];
        const entities = rawHits.map(mapRawHit).filter((h): h is RelaySemanticHit => h !== null);
        const rawPlan = (json.compiledPlan ?? {}) as { ir?: unknown; gql?: unknown };
        const degradedLegs = Array.isArray(json.degradedLegs)
          ? json.degradedLegs.filter((x): x is string => typeof x === 'string')
          : [];
        const answerKind =
          json.answerKind === 'property_factoid' || json.answerKind === 'count' || json.answerKind === 'boolean_check'
            ? json.answerKind
            : 'entity_list';
        return {
          answerKind,
          directValues: Array.isArray(json.directValues) ? (json.directValues as AskDirectValue[]) : [],
          entities,
          compiledPlan: {
            ir: rawPlan.ir ?? null,
            gql: typeof rawPlan.gql === 'string' ? rawPlan.gql : '',
          },
          ...(typeof json.reading === 'string' ? { reading: json.reading } : {}),
          degradedLegs,
          ...(json.timingsMs && typeof json.timingsMs === 'object'
            ? { timingsMs: json.timingsMs as Record<string, number> }
            : {}),
        };
      } catch (err) {
        if (isAbortError(err)) return emptyAskResponse(['aborted']);
        askBreaker.recordFailure({ error: err });
        return emptyAskResponse(['network_error']);
      }
    };

    const first = await runOnce(askUnsupportedOrigins.has(origin));
    if (first === 'retry_fallback') {
      const second = await runOnce(true);
      return second === 'retry_fallback' ? emptyAskResponse(['http_404']) : second;
    }
    return first;
  });
}
