/**
 * Gated Neural Cross-Encoder Reranking (`voyage-rerank-2.5-lite`), Speculative Structured-IR
 * Decomposition, and Optional Single-Shot LLM Semantic Fallback.
 *
 * Uses `BoundedTtlCache` and binds strictly to the outer `requestSignal` (never `waveSignal`).
 */

import { extractNegatedTerms } from './lexicon.js';
import type { DynamicOntologyIndex } from './ontology.js';
import { parseSemanticPlanJson, type SingleShotSemanticPlan, type StructuredQueryIr } from './plan-ir.js';
import { BoundedTtlCache } from './state-machines.js';

export interface RerankableCandidate {
  readonly id: string;
  readonly name: string;
  readonly primaryType: string;
  readonly description: string;
  readonly score: number;
  readonly authorityViews?: number;
}

export interface RerankTriggerInput {
  readonly query: string;
  readonly executionPlan: 'entity_lookup' | 'structured_graph' | 'semantic_discovery';
  readonly hasSoftQualifiers: boolean;
  readonly hasNegation: boolean;
  readonly topScores: readonly number[];
  readonly elapsedMs: number;
  readonly maxElapsedMs?: number;
}

const SOFT_SUBJECTIVE_RE =
  /\b(for families|family[- ]friendly|peaceful|cozy|romantic|hidden gems?|underrated|quiet|kid[- ]friendly|for kids|beginners?|mind[- ]bending|comfort|rainy day|date night|scenic|relaxing|chill|atmospheric|intimate|vibrant|lively|off the beaten path|affordable|budget|luxury|upscale|casual|authentic|classic|modern|experimental|dark|uplifting|inspiring|thought[- ]provoking|fast[- ]paced|slow[- ]burn)\b/i;

const COMPARATIVE_OR_MULTIHOP_RE =
  /\b(under\s+\$?\d+|below\s+\$?\d+|over\s+\$?\d+|above\s+\$?\d+|more\s+than\s+\d+|less\s+than\s+\d+|fewer\s+than\s+\d+|at\s+least\s+\d+|who\s+(?:trained|worked|studied|founded|directed|wrote|starred|played|graduated|lived|born)|whose\s+[a-z]+|that\s+(?:won|starred|featured|trained|beat)|by\s+(?:chefs?|directors?|authors?|artists?|founders?|scientists?)\s+who)\b/i;

function readServerEnv(key: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return (proc?.env?.[key] ?? '').trim();
}

export function hasSoftSubjectiveCue(query: string): boolean {
  return SOFT_SUBJECTIVE_RE.test(query);
}

export function hasComplexCompositionalCue(query: string): boolean {
  return COMPARATIVE_OR_MULTIHOP_RE.test(query) || extractNegatedTerms(query).length > 0;
}

export function shouldTriggerCrossEncoderRerank(input: RerankTriggerInput): boolean {
  // Never let a neural cross-encoder override deterministic exact-title + authority ranking
  // on bare entity lookups ("Chicago", "Apple", "Radiohead"), where a cross-encoder frequently
  // promotes compound names ("Chicago Building") above the canonical entity ("Chicago").
  if (input.executionPlan === 'entity_lookup') return false;
  const maxElapsed = input.maxElapsedMs ?? 700;
  if (input.elapsedMs >= maxElapsed) return false;
  if (input.topScores.length < 3) return false;
  if (input.executionPlan === 'semantic_discovery') return true;
  if (input.hasNegation || input.hasSoftQualifiers || hasSoftSubjectiveCue(input.query)) return true;
  const top1 = input.topScores[0] ?? 0;
  const top5 = input.topScores[Math.min(4, input.topScores.length - 1)] ?? 0;
  if (top1 > 0 && (top1 - top5) / top1 < 0.08) return true;
  return false;
}

export function isVoyageRerankConfigured(explicitKey?: string): boolean {
  return Boolean((explicitKey ?? readServerEnv('VOYAGE_API_KEY')).trim());
}

export async function rerankCandidatesWithVoyage<T extends RerankableCandidate>(opts: {
  readonly query: string;
  readonly candidates: readonly T[];
  readonly apiKey?: string;
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<Array<T & { readonly rerankScore: number; readonly crossEncoderRelevance: number }> | null> {
  if (opts.signal?.aborted) return null;
  const apiKey = (opts.apiKey ?? readServerEnv('VOYAGE_API_KEY')).trim();
  if (!apiKey || opts.candidates.length < 2) return null;

  const pool = opts.candidates.slice(0, 24);
  const documents = pool.map(c => {
    const typeLabel = c.primaryType ? ` (${c.primaryType})` : '';
    const desc = c.description ? `: ${c.description.slice(0, 180)}` : '';
    return `${c.name}${typeLabel}${desc}`;
  });

  const f = opts.fetchImpl ?? fetch;
  const endpoint = (opts.endpoint ?? readServerEnv('VOYAGE_RERANK_ENDPOINT')) || 'https://api.voyageai.com/v1/rerank';
  const rawModel = (opts.model ?? readServerEnv('VOYAGE_RERANK_MODEL')) || 'rerank-2.5-lite';
  const model =
    endpoint.includes('api.voyageai.com') && rawModel.startsWith('voyage-')
      ? rawModel.slice('voyage-'.length)
      : rawModel;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 450);
  const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await f(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: opts.query,
        documents,
        model,
        top_k: pool.length,
        return_documents: false,
      }),
      signal: requestSignal,
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      data?: Array<{ index?: number; relevance_score?: number }>;
    };
    const items = payload.data;
    if (!Array.isArray(items) || items.length === 0) return null;

    const ceByIndex = new Map<number, number>();
    for (const item of items) {
      if (
        typeof item.index === 'number' &&
        item.index >= 0 &&
        item.index < pool.length &&
        typeof item.relevance_score === 'number' &&
        Number.isFinite(item.relevance_score)
      ) {
        ceByIndex.set(item.index, Math.max(0, Math.min(1, item.relevance_score)));
      }
    }
    if (ceByIndex.size === 0) return null;

    const maxPrior = Math.max(1, ...pool.map(c => c.score));
    const minPrior = Math.min(...pool.map(c => c.score));
    const spanPrior = Math.max(1e-6, maxPrior - minPrior);

    const reranked = pool.map((c, idx) => {
      const priorNorm = Math.max(0, Math.min(1, (c.score - minPrior) / spanPrior));
      const ce = ceByIndex.get(idx) ?? priorNorm * 0.5;
      const views = typeof c.authorityViews === 'number' && c.authorityViews > 0 ? c.authorityViews : 0;
      const authGate = views > 0 ? ce * ce * Math.min(0.12, Math.log10(1 + views) * 0.015) : 0;
      const blended = 0.72 * ce + 0.28 * priorNorm + authGate;
      return {
        ...c,
        rerankScore: blended * maxPrior,
        crossEncoderRelevance: ce,
      };
    });
    reranked.sort((a, b) => b.rerankScore - a.rerankScore);
    return reranked;
  } catch {
    return null;
  }
}

const defaultStructuredIrCache = new BoundedTtlCache<string, StructuredQueryIr>({
  maxEntries: 500,
  ttlMs: 15 * 60_000,
});

export function shouldTriggerStructuredIrDecomposer(opts: {
  readonly query: string;
  readonly matchedTypeCount: number;
  readonly hasLocation: boolean;
  readonly hasCreator: boolean;
  readonly unconsumedTokenCount: number;
}): boolean {
  if (hasComplexCompositionalCue(opts.query)) return true;
  // Arbitrary non-ASCII / non-English NL queries where deterministic English slot parsing found no type/location
  const hasNonAscii = [...opts.query].some(ch => (ch.codePointAt(0) ?? 0) > 0x7f);
  if (
    hasNonAscii &&
    opts.matchedTypeCount === 0 &&
    !opts.hasLocation &&
    !opts.hasCreator &&
    opts.unconsumedTokenCount >= 2
  ) {
    return true;
  }
  // Multi-clause compositional NL ("books adapted into Oscar-winning films", "companies founded by Stanford dropouts")
  if (opts.matchedTypeCount >= 1 && !opts.hasLocation && !opts.hasCreator && opts.unconsumedTokenCount >= 3) {
    return true;
  }
  if (opts.matchedTypeCount === 0 && !opts.hasLocation && !opts.hasCreator && opts.unconsumedTokenCount >= 4) {
    return true;
  }
  return false;
}

export function isStructuredIrLlmConfigured(explicitKey?: string): boolean {
  return Boolean(
    (
      explicitKey ??
      (readServerEnv('GROQ_API_KEY') ||
        readServerEnv('CEREBRAS_API_KEY') ||
        readServerEnv('GEMINI_API_KEY') ||
        readServerEnv('GEMINI_KEY') ||
        readServerEnv('OPENAI_API_KEY'))
    ).trim(),
  );
}

function parseStructuredIrPayload(raw: string): StructuredQueryIr | null {
  try {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const toStrArr = (v: unknown): string[] =>
      Array.isArray(v)
        ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim().toLowerCase())
        : [];
    const targetType =
      typeof parsed.targetType === 'string' && parsed.targetType.trim() ? parsed.targetType.trim() : undefined;
    const location = typeof parsed.location === 'string' && parsed.location.trim() ? parsed.location.trim() : undefined;
    const creator = typeof parsed.creator === 'string' && parsed.creator.trim() ? parsed.creator.trim() : undefined;
    const minYear =
      typeof parsed.minYear === 'number' && parsed.minYear >= 1000 && parsed.minYear <= 2100
        ? Math.floor(parsed.minYear)
        : undefined;
    const maxYear =
      typeof parsed.maxYear === 'number' && parsed.maxYear >= 1000 && parsed.maxYear <= 2100
        ? Math.floor(parsed.maxYear)
        : undefined;
    const semanticQuery =
      typeof parsed.semanticQuery === 'string' && parsed.semanticQuery.trim() ? parsed.semanticQuery.trim() : undefined;
    return {
      targetType,
      location,
      creator,
      includeTerms: toStrArr(parsed.includeTerms).slice(0, 8),
      excludeTerms: toStrArr(parsed.excludeTerms).slice(0, 8),
      minYear,
      maxYear,
      semanticQuery,
    };
  } catch {
    return null;
  }
}

export async function decomposeComplexQueryToIr(opts: {
  readonly query: string;
  readonly candidateTypes: readonly string[];
  readonly apiKey?: string;
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly irCache?: BoundedTtlCache<string, StructuredQueryIr>;
}): Promise<StructuredQueryIr | null> {
  if (opts.signal?.aborted) return null;
  const groqKey = readServerEnv('GROQ_API_KEY');
  const cerebrasKey = readServerEnv('CEREBRAS_API_KEY');
  const geminiKey = readServerEnv('GEMINI_API_KEY') || readServerEnv('GEMINI_KEY');
  const openaiKey = readServerEnv('OPENAI_API_KEY');
  const useGemini = !opts.apiKey && !opts.endpoint && !groqKey && !cerebrasKey && Boolean(geminiKey);
  const apiKey = (opts.apiKey ?? (groqKey || cerebrasKey || geminiKey || openaiKey)).trim();
  if (!apiKey) return null;

  const cache = opts.irCache ?? defaultStructuredIrCache;
  const cacheKey = opts.query.trim().toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const allowedTypes = opts.candidateTypes.slice(0, 60).join(', ');
  const systemInstruction =
    `Decompose the user search query (in any language) into strict JSON with keys: ` +
    `targetType (one of [${allowedTypes}] or null), location (canonical English place name or null), ` +
    `creator (string or null), includeTerms (English string[]), excludeTerms (string[]), ` +
    `minYear (number or null), maxYear (number or null), semanticQuery (concise English search query).`;

  const f = opts.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 420);
  const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  try {
    let raw: string | undefined;
    if (useGemini) {
      const geminiModel = opts.model ?? (readServerEnv('GEO_IR_LLM_MODEL') || 'gemini-2.5-flash-lite');
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;
      const res = await f(geminiUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: opts.query }] }],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 200,
            responseMimeType: 'application/json',
          },
        }),
        signal: requestSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      raw = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    } else {
      const endpoint =
        opts.endpoint ??
        (readServerEnv('GEO_IR_LLM_ENDPOINT') ||
          (groqKey
            ? 'https://api.groq.com/openai/v1/chat/completions'
            : cerebrasKey
              ? 'https://api.cerebras.ai/v1/chat/completions'
              : 'https://api.openai.com/v1/chat/completions'));
      const model =
        opts.model ??
        (readServerEnv('GEO_IR_LLM_MODEL') ||
          (groqKey ? 'llama-3.3-70b-versatile' : cerebrasKey ? 'llama-3.3-70b' : 'gpt-4o-mini'));
      const res = await f(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 180,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: opts.query },
          ],
        }),
        signal: requestSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      raw = data.choices?.[0]?.message?.content?.trim();
    }
    if (!raw) return null;
    const ir = parseStructuredIrPayload(raw);
    if (ir) cache.set(cacheKey, ir);
    return ir;
  } catch {
    return null;
  }
}

const defaultSemanticPlanCache = new BoundedTtlCache<string, SingleShotSemanticPlan>({
  maxEntries: 400,
  ttlMs: 15 * 60_000,
});

function detectLlmProvider():
  | { kind: 'anthropic'; key: string; model: string }
  | { kind: 'gemini'; key: string; model: string }
  | { kind: 'openai'; key: string; model: string }
  | null {
  const geminiKey = readServerEnv('GEMINI_KEY') || readServerEnv('GEMINI_API_KEY');
  if (geminiKey) {
    return { kind: 'gemini', key: geminiKey, model: readServerEnv('GEO_SEARCH_MODEL') || 'gemini-2.5-flash' };
  }
  const anthropicKey = readServerEnv('CLAUDE_API_KEY') || readServerEnv('ANTHROPIC_API_KEY');
  if (anthropicKey) {
    return { kind: 'anthropic', key: anthropicKey, model: readServerEnv('GEO_SEARCH_MODEL') || 'claude-haiku-4-5' };
  }
  const openaiKey = readServerEnv('OPENAI_API_KEY');
  if (openaiKey) {
    return { kind: 'openai', key: openaiKey, model: readServerEnv('GEO_SEARCH_MODEL') || 'gpt-4o-mini' };
  }
  return null;
}

export function isSemanticLlmConfigured(): boolean {
  return detectLlmProvider() !== null;
}

export async function runSingleShotSemanticPlan(opts: {
  readonly query: string;
  readonly ontology: DynamicOntologyIndex;
  readonly validSpaceIds: ReadonlySet<string>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly planCache?: BoundedTtlCache<string, SingleShotSemanticPlan>;
}): Promise<SingleShotSemanticPlan | null> {
  if (opts.signal?.aborted) return null;
  const provider = detectLlmProvider();
  if (!provider) return null;

  const cache = opts.planCache ?? defaultSemanticPlanCache;
  const cacheKey = opts.query.trim().toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const systemPrompt = `You are Geo's ultra-fast ontology-aware semantic search planner.
Given a user's natural-language search query and Geo's live Space catalog, return ONE compact JSON object — no prose, no markdown fences:
{
  "normalizedQuery": "<spell-corrected clean query or null>",
  "spaceIds": ["<1 to 3 best 32-hex Space IDs from the catalog>"],
  "preferredTypes": ["<1 to 3 canonical ontology Type names>"],
  "location": "<canonical city, region, or country if geographically constrained, else null>",
  "searchTerms": ["<6 to 8 CONCRETE canonical real-world entity titles/names that answer the query>"],
  "globalTerms": ["<1 to 3 concrete canonical entity names to search globally>"],
  "summary": null
}
Spaces (Name:id): ${opts.ontology.spaceCatalogPrompt}`;

  const f = opts.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 2_600);
  const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  try {
    let rawText = '';
    if (provider.kind === 'anthropic') {
      const res = await f('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': provider.key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: provider.model,
          max_tokens: 320,
          system: systemPrompt,
          messages: [{ role: 'user', content: `Query: ${JSON.stringify(opts.query)}` }],
        }),
        signal: requestSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      rawText = data.content?.[0]?.text ?? '';
    } else if (provider.kind === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(provider.key)}`;
      const res = await f(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: `Query: ${JSON.stringify(opts.query)}` }] }],
          generationConfig: {
            maxOutputTokens: 320,
            temperature: 0.1,
            responseMimeType: 'application/json',
            ...(provider.model.includes('2.5') ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        signal: requestSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } else {
      const res = await f('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${provider.key}`,
        },
        body: JSON.stringify({
          model: provider.model,
          max_tokens: 260,
          temperature: 0.1,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: `Query: ${JSON.stringify(opts.query)}` },
          ],
        }),
        signal: requestSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawText = data.choices?.[0]?.message?.content ?? '';
    }

    const plan = parseSemanticPlanJson(rawText, opts.validSpaceIds);
    if (plan) cache.set(cacheKey, plan);
    return plan;
  } catch {
    return null;
  }
}
