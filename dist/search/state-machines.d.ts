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
/**
 * Fixed-capacity O(1) Least-Recently-Used (LRU) + TTL cache backed by JS `Map` insertion order.
 */
export declare class BoundedTtlCache<K, V> {
    private readonly maxEntries;
    private readonly ttlMs;
    private readonly now;
    private readonly store;
    constructor(options: BoundedTtlCacheOptions);
    get size(): number;
    get(key: K): V | undefined;
    set(key: K, value: V, customTtlMs?: number): void;
    delete(key: K): boolean;
    clear(): void;
}
/**
 * Coalesces concurrent identical in-flight async operations so cold bursts trigger 1 upstream call.
 */
export declare class SingleflightGroup<K, V> {
    private readonly inflight;
    run(key: K, fn: () => Promise<V>): Promise<V>;
    get activeCount(): number;
}
export type CircuitState = 'closed' | 'open' | 'half_open';
export interface CircuitBreakerOptions {
    readonly cooldownMs?: number;
    readonly failureThreshold?: number;
    readonly now?: () => number;
}
/**
 * Explicit 3-state (`closed` | `open` | `half_open`) circuit breaker for external search/GQL legs.
 *
 * Invariant: Caller cancellation (`AbortError` or `callerSignal.aborted`) NEVER trips the breaker.
 */
export declare class CircuitBreaker {
    private stateTag;
    private openedUntil;
    private consecutiveFailures;
    private halfOpenProbeInFlight;
    private readonly cooldownMs;
    private readonly failureThreshold;
    private readonly now;
    constructor(options?: CircuitBreakerOptions);
    get state(): CircuitState;
    isOpen(): boolean;
    /** Returns true when a request is permitted to execute (`closed` or the single `half_open` probe). */
    canPass(): boolean;
    recordSuccess(): void;
    /** Immediately opens the circuit on definitive auth/quota refusals (`401`, `402`, `403`). */
    tripAuthOrQuota(customCooldownMs?: number): void;
    recordFailure(opts?: {
        readonly callerSignal?: AbortSignal;
        readonly error?: unknown;
    }): void;
    reset(): void;
}
export declare function isAbortError(err: unknown): boolean;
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
export declare class SearchCancellationTree {
    private readonly requestCtrl;
    private readonly waveCtrl;
    private readonly fallbackCtrl;
    private phaseTag;
    private readonly cleanups;
    readonly requestSignal: AbortSignal;
    readonly waveSignal: AbortSignal;
    readonly fallbackSignal: AbortSignal;
    constructor(options?: {
        readonly callerSignal?: AbortSignal;
        readonly requestTimeoutMs?: number;
    });
    get phase(): CancellationPhase;
    /** Cancels hedged fallback scans (`fallbackSignal`) while keeping primary waves and request alive. */
    cancelFallbacks(): void;
    /**
     * Completes the retrieval wave phase (`waveSignal` + `fallbackSignal`), cancelling unfinished
     * retrieval stragglers while keeping `requestSignal` **live** for cross-encoder reranking.
     */
    completeWaves(): void;
    /** Aborts the entire search request across all 3 tiers. */
    abortRequest(): void;
    dispose(): void;
}
export type SearchPipelineStage = 'parse_ir' | 'resolve_slots' | 'dispatch_waves' | 'score_and_fuse' | 'cross_encoder_rerank' | 'type_mmr' | 'complete';
export interface SearchStageTimings {
    readonly totalMs: number;
    readonly byStageMs: Readonly<Partial<Record<SearchPipelineStage, number>>>;
}
/**
 * Monotonic search pipeline stage state machine with per-stage timing telemetry.
 */
export declare class SearchPipelineTracker {
    private current;
    private readonly startMs;
    private stageEnteredMs;
    private readonly durations;
    private readonly clock;
    constructor(clock?: () => number);
    get stage(): SearchPipelineStage;
    elapsedMs(): number;
    transitionTo(next: SearchPipelineStage): void;
    finish(): SearchStageTimings;
}
//# sourceMappingURL=state-machines.d.ts.map