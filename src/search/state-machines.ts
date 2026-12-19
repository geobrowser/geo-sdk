/**
 * Explicit bounded data structures and finite-state machines for Geo Search:
 *   1. `BoundedTtlCache<K, V>`: O(1) LRU + TTL cache (eliminates unbounded Map growth).
 *   2. `SingleflightGroup<K, V>`: Coalesces concurrent identical async lookups.
 *   3. `CircuitBreaker`: 3-state (`closed -> open -> half_open`) upstream health state machine
 *      that strictly ignores caller `AbortError` / `signal.aborted`.
 *   4. `SearchCancellationTree`: 3-tier hierarchical `AbortSignal` tree (`requestSignal` >
 *      `waveSignal` > `fallbackSignal`) so early retrieval wave completion NEVER aborts
 *      downstream cross-encoder reranking or speculative IR decomposition.
 *   5. `SearchPipelineTracker`: Monotonic stage state machine & latency telemetry.
 */

export interface BoundedTtlCacheOptions {
  readonly maxEntries: number;
  readonly ttlMs: number;
  readonly now?: () => number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Fixed-capacity O(1) Least-Recently-Used (LRU) + TTL cache backed by JS `Map` insertion order.
 */
export class BoundedTtlCache<K, V> {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly store = new Map<K, CacheEntry<V>>();

  constructor(options: BoundedTtlCacheOptions) {
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries));
    this.ttlMs = Math.max(1, Math.trunc(options.ttlMs));
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    const now = this.now();
    for (const [k, entry] of this.store) {
      if (now >= entry.expiresAt) {
        this.store.delete(k);
      }
    }
    return this.store.size;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Promote to MRU position in O(1)
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, customTtlMs?: number): void {
    const ttl = customTtlMs !== undefined ? Math.max(1, Math.trunc(customTtlMs)) : this.ttlMs;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: this.now() + ttl });
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * Coalesces concurrent identical in-flight async operations so cold bursts trigger 1 upstream call.
 */
export class SingleflightGroup<K, V> {
  private readonly inflight = new Map<K, Promise<V>>();

  run(key: K, fn: () => Promise<V>): Promise<V> {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = fn().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, p);
    return p;
  }

  get activeCount(): number {
    return this.inflight.size;
  }
}

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  readonly cooldownMs?: number;
  readonly maxCooldownMs?: number;
  readonly failureThreshold?: number;
  readonly now?: () => number;
}

/**
 * Explicit 3-state (`closed` | `open` | `half_open`) circuit breaker for external search/GQL legs
 * with bounded exponential backoff (`cooldownMs` -> `maxCooldownMs`).
 *
 * Invariant: Caller cancellation (`AbortError`/`TimeoutError`) and rate limiting (`HTTP 429`)
 * NEVER trip the breaker (`geo-db#28`).
 */
export class CircuitBreaker {
  private stateTag: CircuitState = 'closed';
  private openedUntil = 0;
  private consecutiveFailures = 0;
  private consecutiveTrips = 0;
  private halfOpenProbeInFlight = false;
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly failureThreshold: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? 5_000;
    this.maxCooldownMs = Math.max(this.cooldownMs, options.maxCooldownMs ?? this.cooldownMs);
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 5);
    this.now = options.now ?? Date.now;
  }

  get state(): CircuitState {
    if (this.stateTag === 'open' && this.now() >= this.openedUntil) {
      this.stateTag = 'half_open';
      this.halfOpenProbeInFlight = false;
    }
    return this.stateTag;
  }

  isOpen(): boolean {
    return this.state === 'open';
  }

  /** Returns true when a request is permitted to execute (`closed` or the single `half_open` probe). */
  canPass(): boolean {
    const current = this.state;
    if (current === 'closed') return true;
    if (current === 'half_open' && !this.halfOpenProbeInFlight) {
      this.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.stateTag = 'closed';
    this.consecutiveFailures = 0;
    this.consecutiveTrips = 0;
    this.openedUntil = 0;
    this.halfOpenProbeInFlight = false;
  }

  /** Immediately opens the circuit on definitive auth/quota refusals (`401`, `402`, `403`). */
  tripAuthOrQuota(customCooldownMs?: number): void {
    this.stateTag = 'open';
    this.openedUntil = this.now() + (customCooldownMs ?? this.maxCooldownMs);
    this.halfOpenProbeInFlight = false;
  }

  recordFailure(opts?: {
    readonly callerSignal?: AbortSignal;
    readonly error?: unknown;
    readonly httpStatus?: number;
  }): void {
    if (opts?.callerSignal?.aborted || isAbortError(opts?.error) || opts?.httpStatus === 429) {
      if (this.stateTag === 'half_open') {
        this.halfOpenProbeInFlight = false;
      }
      return;
    }
    this.consecutiveFailures += 1;
    if (this.stateTag === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
      const backoff = Math.min(this.maxCooldownMs, this.cooldownMs * 2 ** Math.min(this.consecutiveTrips, 4));
      this.consecutiveTrips += 1;
      this.stateTag = 'open';
      this.openedUntil = this.now() + backoff;
      this.halfOpenProbeInFlight = false;
    }
  }

  reset(): void {
    this.stateTag = 'closed';
    this.openedUntil = 0;
    this.consecutiveFailures = 0;
    this.consecutiveTrips = 0;
    this.halfOpenProbeInFlight = false;
  }
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) return true;
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    return name === 'AbortError' || name === 'TimeoutError';
  }
  return false;
}

export type CancellationPhase = 'active' | 'fallbacks_cancelled' | 'waves_completed' | 'request_aborted';

/**
 * 3-tier hierarchical cancellation scope (`requestSignal` > `waveSignal` > `fallbackSignal`):
 *   - `requestSignal`: Full request lifetime (outer caller signal + hard request deadline).
 *     Passed to **Speculative IR Decomposition** and **Post-Fusion Cross-Encoder Reranking**.
 *   - `waveSignal`: Retrieval wave lifetime. Aborted by `completeWaves()` when primary retrieval
 *     legs satisfy early-exit quorum — **never** aborts `requestSignal`!
 *   - `fallbackSignal`: Hedged `/tables/*` fallback lifetime. Aborted by `cancelFallbacks()` as
 *     soon as primary GQL/Hybrid legs deliver verified matches.
 */
export class SearchCancellationTree {
  private readonly requestCtrl = new AbortController();
  private readonly waveCtrl = new AbortController();
  private readonly fallbackCtrl = new AbortController();
  private phaseTag: CancellationPhase = 'active';
  private readonly cleanups: Array<() => void> = [];

  readonly requestSignal: AbortSignal;
  readonly waveSignal: AbortSignal;
  readonly fallbackSignal: AbortSignal;

  constructor(options: { readonly callerSignal?: AbortSignal; readonly requestTimeoutMs?: number } = {}) {
    const signals: AbortSignal[] = [this.requestCtrl.signal];
    if (options.callerSignal) {
      signals.push(options.callerSignal);
    }
    if (options.requestTimeoutMs !== undefined && options.requestTimeoutMs > 0) {
      signals.push(AbortSignal.timeout(options.requestTimeoutMs));
    }
    this.requestSignal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);
    this.waveSignal = AbortSignal.any([this.requestSignal, this.waveCtrl.signal]);
    this.fallbackSignal = AbortSignal.any([this.waveSignal, this.fallbackCtrl.signal]);

    if (this.requestSignal.aborted) {
      this.phaseTag = 'request_aborted';
    } else {
      const onOuterAbort = () => {
        this.phaseTag = 'request_aborted';
      };
      this.requestSignal.addEventListener('abort', onOuterAbort, { once: true });
      this.cleanups.push(() => this.requestSignal.removeEventListener('abort', onOuterAbort));
    }
  }

  get phase(): CancellationPhase {
    if (this.requestSignal.aborted) return 'request_aborted';
    return this.phaseTag;
  }

  /** Cancels hedged fallback scans (`fallbackSignal`) while keeping primary waves and request alive. */
  cancelFallbacks(): void {
    if (this.phaseTag === 'active') {
      this.phaseTag = 'fallbacks_cancelled';
    }
    if (!this.fallbackCtrl.signal.aborted) {
      this.fallbackCtrl.abort();
    }
  }

  /**
   * Completes the retrieval wave phase (`waveSignal` + `fallbackSignal`), cancelling unfinished
   * retrieval stragglers while keeping `requestSignal` **live** for cross-encoder reranking.
   */
  completeWaves(): void {
    if (this.phaseTag === 'active' || this.phaseTag === 'fallbacks_cancelled') {
      this.phaseTag = 'waves_completed';
    }
    if (!this.fallbackCtrl.signal.aborted) {
      this.fallbackCtrl.abort();
    }
    if (!this.waveCtrl.signal.aborted) {
      this.waveCtrl.abort();
    }
  }

  /** Aborts the entire search request across all 3 tiers. */
  abortRequest(): void {
    this.phaseTag = 'request_aborted';
    if (!this.fallbackCtrl.signal.aborted) this.fallbackCtrl.abort();
    if (!this.waveCtrl.signal.aborted) this.waveCtrl.abort();
    if (!this.requestCtrl.signal.aborted) this.requestCtrl.abort();
  }

  dispose(): void {
    for (const fn of this.cleanups) fn();
    this.cleanups.length = 0;
  }
}

export type SearchPipelineStage =
  | 'parse_ir'
  | 'resolve_slots'
  | 'dispatch_waves'
  | 'score_and_fuse'
  | 'cross_encoder_rerank'
  | 'type_mmr'
  | 'complete';

export interface SearchStageTimings {
  readonly totalMs: number;
  readonly byStageMs: Readonly<Partial<Record<SearchPipelineStage, number>>>;
}

const STAGE_ORDER: Readonly<Record<SearchPipelineStage, number>> = {
  parse_ir: 0,
  resolve_slots: 1,
  dispatch_waves: 2,
  score_and_fuse: 3,
  cross_encoder_rerank: 4,
  type_mmr: 5,
  complete: 6,
};

/**
 * Monotonic search pipeline stage state machine with per-stage timing telemetry.
 */
export class SearchPipelineTracker {
  private current: SearchPipelineStage = 'parse_ir';
  private readonly startMs: number;
  private stageEnteredMs: number;
  private readonly durations: Partial<Record<SearchPipelineStage, number>> = {};
  private readonly clock: () => number;

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock;
    this.startMs = clock();
    this.stageEnteredMs = this.startMs;
  }

  get stage(): SearchPipelineStage {
    return this.current;
  }

  elapsedMs(): number {
    return Math.max(0, this.clock() - this.startMs);
  }

  transitionTo(next: SearchPipelineStage): void {
    if (STAGE_ORDER[next] < STAGE_ORDER[this.current]) {
      throw new Error(`Invalid search pipeline transition: ${this.current} -> ${next}`);
    }
    const now = this.clock();
    if (this.current !== 'complete') {
      this.durations[this.current] = (this.durations[this.current] ?? 0) + Math.max(0, now - this.stageEnteredMs);
    }
    this.current = next;
    this.stageEnteredMs = now;
  }

  finish(): SearchStageTimings {
    if (this.current !== 'complete') {
      this.transitionTo('complete');
    }
    return {
      totalMs: this.elapsedMs(),
      byStageMs: { ...this.durations },
    };
  }
}
