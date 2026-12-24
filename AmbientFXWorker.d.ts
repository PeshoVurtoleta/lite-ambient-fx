/**
 * @zakkster/lite-ambient-fx/worker -- OffscreenCanvas worker mode.
 *
 * Separate entry point: importing the core never pulls @zakkster/lite-worker in.
 */

import type { AmbientConfig, AmbientOptions, PointerSpec, FrameBudgetOptions } from './AmbientFX.js';

export declare const WORKER_VERSION: string;

/** Cache census as seen from inside the worker. */
export interface WorkerSpriteCacheStats {
    colors: number;
    sprites: number;
    retained: number;
}

/** Snapshot of the off-thread instance. */
export interface AmbientWorkerState {
    theme: string;
    count: number;
    running: boolean;
    reducedMotion: boolean;
    spawned: number;
    config: AmbientConfig;
    spriteCache: WorkerSpriteCacheStats | null;
}

/**
 * In worker mode the options are copied to the worker, and a function cannot be
 * copied: `frameBudget.onDegrade` makes createAmbientFXWorker() throw
 * DataCloneError. Themes and behaviors registered on the page do not exist there.
 */
export interface AmbientWorkerOptions extends AmbientOptions {
    /** Degrade to a main-thread instance when the environment cannot do worker mode. Default true. */
    fallback?: boolean;
    /** Worker name, for devtools. Default 'ambient-fx'. */
    workerName?: string;
    /** Device-pixel-ratio ceiling forwarded to adoptCanvas. Default 2. */
    maxDpr?: number;
    /**
     * Called once for each fault the worker reports: one that stops the start
     * (`ready` rejects with the same Error), a command that threw, a later error
     * of the worker. When it is given, a `ready` you never handle is not an
     * unhandled rejection. Not called in fallback mode, or when
     * createAmbientFXWorker() itself throws.
     */
    onWorkerError?: (err: Error) => void;
}

/** Control surface for an atmosphere running on a worker thread. */
export interface AmbientWorkerInstance {
    /** The underlying lite-worker handle (escape hatch); null in fallback mode. */
    readonly worker: unknown | null;
    /**
     * adoptCanvas control; null in fallback mode. pause() holds the effect until
     * canvasControl.resume() or resume(); canvasControl.resume() does not end a
     * pause(). After dispose() the tab and the size are no longer forwarded.
     * lite-worker before 1.6.0 ends this pause() at the next tab switch, and its
     * resume() runs the effect also in a hidden tab.
     */
    readonly canvasControl: { resize(): void; pause(): void; resume(): void; dispose(): void } | null;
    /**
     * Resolves once the worker has started the effect (null in fallback mode).
     * Rejects when the effect cannot start; call destroy() then. Stays pending
     * if destroy() comes first.
     */
    readonly ready: Promise<AmbientWorkerState | null>;
    /** 'worker' when off-thread, 'main' when it fell back. */
    readonly mode: 'worker' | 'main';
    readonly destroyed: boolean;

    /** From the last snapshot: ready, then each state(). A command does not update them. */
    readonly theme: string | undefined;
    readonly count: number;
    readonly config: AmbientConfig | undefined;
    readonly running: boolean;
    readonly reducedMotion: boolean;
    readonly spawned: number;

    /** A fresh snapshot. null after a failed start. */
    state(): Promise<AmbientWorkerState | null>;

    setTheme(name: string): this;
    updateConfig(partial: Partial<AmbientConfig>): this;
    /** A spec with onDegrade throws DataCloneError in worker mode. */
    setFrameBudget(spec: FrameBudgetOptions | boolean | null): this;
    /** Partial, as on the main thread: a key left out keeps its value. */
    setPointer(spec: PointerSpec): this;
    pause(): this;
    /**
     * Also ends a canvasControl.pause(). In a hidden tab the effect waits until
     * the tab is shown.
     */
    resume(): this;
    destroy(): void;
}

/** True when this environment can hand `canvas` to a worker. */
export declare function supportsWorkerMode(canvas: unknown): boolean;

/**
 * Run an ambient atmosphere on a worker thread against an OffscreenCanvas.
 * Falls back to a main-thread instance unless `fallback: false`.
 */
export declare function createAmbientFXWorker(
    canvas: HTMLCanvasElement,
    options?: AmbientWorkerOptions,
): AmbientWorkerInstance;

/**
 * The serialized worker body. Exported for conformance testing; you do not need
 * to call this directly.
 */
export declare function ambientWorkerBody(ctx: unknown): void;

export default createAmbientFXWorker;
