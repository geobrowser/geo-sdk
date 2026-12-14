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
/**
 * Fixed-capacity O(1) Least-Recently-Used (LRU) + TTL cache backed by JS `Map` insertion order.
 */
export class BoundedTtlCache {
    maxEntries;
    ttlMs;
    now;
    store = new Map();
    constructor(options) {
        this.maxEntries = Math.max(1, Math.trunc(options.maxEntries));
        this.ttlMs = Math.max(1, Math.trunc(options.ttlMs));
        this.now = options.now ?? Date.now;
    }
    get size() {
        const now = this.now();
        for (const [k, entry] of this.store) {
            if (now >= entry.expiresAt) {
                this.store.delete(k);
            }
        }
        return this.store.size;
    }
    get(key) {
        const entry = this.store.get(key);
        if (!entry)
            return undefined;
        if (this.now() >= entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        // Promote to MRU position in O(1)
        this.store.delete(key);
        this.store.set(key, entry);
        return entry.value;
    }
    set(key, value, customTtlMs) {
        const ttl = customTtlMs !== undefined ? Math.max(1, Math.trunc(customTtlMs)) : this.ttlMs;
        if (this.store.has(key)) {
            this.store.delete(key);
        }
        else if (this.store.size >= this.maxEntries) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey !== undefined) {
                this.store.delete(oldestKey);
            }
        }
        this.store.set(key, { value, expiresAt: this.now() + ttl });
    }
    delete(key) {
        return this.store.delete(key);
    }
    clear() {
        this.store.clear();
    }
}
/**
 * Coalesces concurrent identical in-flight async operations so cold bursts trigger 1 upstream call.
 */
export class SingleflightGroup {
    inflight = new Map();
    run(key, fn) {
        const existing = this.inflight.get(key);
        if (existing)
            return existing;
        const p = fn().finally(() => {
            this.inflight.delete(key);
        });
        this.inflight.set(key, p);
        return p;
    }
    get activeCount() {
        return this.inflight.size;
    }
}
/**
 * Explicit 3-state (`closed` | `open` | `half_open`) circuit breaker for external search/GQL legs.
 *
 * Invariant: Caller cancellation (`AbortError` or `callerSignal.aborted`) NEVER trips the breaker.
 */
export class CircuitBreaker {
    stateTag = 'closed';
    openedUntil = 0;
    consecutiveFailures = 0;
    halfOpenProbeInFlight = false;
    cooldownMs;
    failureThreshold;
    now;
    constructor(options = {}) {
        this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
        this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
        this.now = options.now ?? Date.now;
    }
    get state() {
        if (this.stateTag === 'open' && this.now() >= this.openedUntil) {
            this.stateTag = 'half_open';
            this.halfOpenProbeInFlight = false;
        }
        return this.stateTag;
    }
    isOpen() {
        return this.state === 'open';
    }
    /** Returns true when a request is permitted to execute (`closed` or the single `half_open` probe). */
    canPass() {
        const current = this.state;
        if (current === 'closed')
            return true;
        if (current === 'half_open' && !this.halfOpenProbeInFlight) {
            this.halfOpenProbeInFlight = true;
            return true;
        }
        return false;
    }
    recordSuccess() {
        this.stateTag = 'closed';
        this.consecutiveFailures = 0;
        this.openedUntil = 0;
        this.halfOpenProbeInFlight = false;
    }
    /** Immediately opens the circuit on definitive auth/quota refusals (`401`, `402`, `403`). */
    tripAuthOrQuota(customCooldownMs) {
        this.stateTag = 'open';
        this.openedUntil = this.now() + (customCooldownMs ?? this.cooldownMs);
        this.halfOpenProbeInFlight = false;
    }
    recordFailure(opts) {
        if (opts?.callerSignal?.aborted || isAbortError(opts?.error)) {
            if (this.stateTag === 'half_open') {
                this.halfOpenProbeInFlight = false;
            }
            return;
        }
        this.consecutiveFailures += 1;
        if (this.stateTag === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
            this.stateTag = 'open';
            this.openedUntil = this.now() + this.cooldownMs;
            this.halfOpenProbeInFlight = false;
        }
    }
    reset() {
        this.stateTag = 'closed';
        this.openedUntil = 0;
        this.consecutiveFailures = 0;
        this.halfOpenProbeInFlight = false;
    }
}
export function isAbortError(err) {
    return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}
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
    requestCtrl = new AbortController();
    waveCtrl = new AbortController();
    fallbackCtrl = new AbortController();
    phaseTag = 'active';
    cleanups = [];
    requestSignal;
    waveSignal;
    fallbackSignal;
    constructor(options = {}) {
        const signals = [this.requestCtrl.signal];
        if (options.callerSignal) {
            signals.push(options.callerSignal);
        }
        if (options.requestTimeoutMs !== undefined && options.requestTimeoutMs > 0) {
            signals.push(AbortSignal.timeout(options.requestTimeoutMs));
        }
        this.requestSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
        this.waveSignal = AbortSignal.any([this.requestSignal, this.waveCtrl.signal]);
        this.fallbackSignal = AbortSignal.any([this.waveSignal, this.fallbackCtrl.signal]);
        if (this.requestSignal.aborted) {
            this.phaseTag = 'request_aborted';
        }
        else {
            const onOuterAbort = () => {
                this.phaseTag = 'request_aborted';
            };
            this.requestSignal.addEventListener('abort', onOuterAbort, { once: true });
            this.cleanups.push(() => this.requestSignal.removeEventListener('abort', onOuterAbort));
        }
    }
    get phase() {
        if (this.requestSignal.aborted)
            return 'request_aborted';
        return this.phaseTag;
    }
    /** Cancels hedged fallback scans (`fallbackSignal`) while keeping primary waves and request alive. */
    cancelFallbacks() {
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
    completeWaves() {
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
    abortRequest() {
        this.phaseTag = 'request_aborted';
        if (!this.fallbackCtrl.signal.aborted)
            this.fallbackCtrl.abort();
        if (!this.waveCtrl.signal.aborted)
            this.waveCtrl.abort();
        if (!this.requestCtrl.signal.aborted)
            this.requestCtrl.abort();
    }
    dispose() {
        for (const fn of this.cleanups)
            fn();
        this.cleanups.length = 0;
    }
}
const STAGE_ORDER = {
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
    current = 'parse_ir';
    startMs;
    stageEnteredMs;
    durations = {};
    clock;
    constructor(clock = () => performance.now()) {
        this.clock = clock;
        this.startMs = clock();
        this.stageEnteredMs = this.startMs;
    }
    get stage() {
        return this.current;
    }
    elapsedMs() {
        return Math.max(0, this.clock() - this.startMs);
    }
    transitionTo(next) {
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
    finish() {
        if (this.current !== 'complete') {
            this.transitionTo('complete');
        }
        return {
            totalMs: this.elapsedMs(),
            byStageMs: { ...this.durations },
        };
    }
}
//# sourceMappingURL=state-machines.js.map