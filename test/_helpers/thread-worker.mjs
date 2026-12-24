// A main-thread DOM stub and a global Worker that is a node:worker_threads
// thread running the text of the Blob that lite-worker built. The engine under
// test is the real installed @zakkster/lite-worker; structured clone is real.
//
// Importing this file installs the globals. Import it before the module under
// test.

import { Worker as Thread } from 'node:worker_threads';
import { resolveObjectURL } from 'node:buffer';

// -- DOM stubs ---------------------------------------------------------------

export class EventTargetStub {
    constructor() { this._l = new Map(); }
    addEventListener(t, f) {
        if (typeof f !== 'function') return;
        let s = this._l.get(t);
        if (!s) { s = new Set(); this._l.set(t, s); }
        s.add(f);
    }
    removeEventListener(t, f) { const s = this._l.get(t); if (s) s.delete(f); }
    dispatchEvent(e) { const s = this._l.get(e.type); if (s) for (const f of [...s]) f(e); return true; }
    listenerCount() { let n = 0; for (const s of this._l.values()) n += s.size; return n; }
}

const mediaLists = [];
export const observers = new Set();

class Ctx2D {
    constructor() { this.globalAlpha = 1; }
    setTransform() {} clearRect() {} fillRect() {} beginPath() {} arc() {} fill() {} drawImage() {}
    createRadialGradient() { return { addColorStop() {} }; }
}

class OffscreenStub {
    constructor(w = 0, h = 0) { this.width = w; this.height = h; }
    getContext() { return new Ctx2D(); }
}

export class CanvasStub extends EventTargetStub {
    constructor(w = 400, h = 300) {
        super();
        this.width = w; this.height = h;
        this.clientWidth = w; this.clientHeight = h;
        this.parentElement = null;
        this._ctx = null;
        this._transferred = false;
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight,
            width: this.clientWidth, height: this.clientHeight };
    }
    getContext() { return this._ctx || (this._ctx = new Ctx2D()); }
    transferControlToOffscreen() {
        if (this._ctx !== null || this._transferred) {
            throw new DOMException('canvas already has a context or was transferred', 'InvalidStateError');
        }
        this._transferred = true;
        return new OffscreenStub(this.width, this.height);
    }
}

export const doc = Object.assign(new EventTargetStub(), {
    hidden: false,
    createElement(tag) { return tag === 'canvas' ? new CanvasStub(1, 1) : new EventTargetStub(); },
});
export const win = Object.assign(new EventTargetStub(), {
    devicePixelRatio: 1,
    matchMedia(q) {
        const m = Object.assign(new EventTargetStub(), { media: q, matches: false });
        mediaLists.push(m);
        return m;
    },
});
export const mediaListenerCount = () => mediaLists.reduce((n, m) => n + m.listenerCount(), 0);

export function setHidden(hidden) {
    doc.hidden = hidden;
    doc.dispatchEvent({ type: 'visibilitychange' });
}

// -- The fake Worker ---------------------------------------------------------

/** `workers`: every Worker constructed since reset(). The rest: per-test knobs. */
// noThread: a Worker that is a stub only, which answers afx:init with afx:ready.
// For the lite-leak count, which also counts what a real thread registers.
export const rig = { workers: [], neverRun: false, noThread: false, coreUrl: null };

export function resetRig() {
    rig.workers = []; rig.neverRun = false; rig.noThread = false; rig.coreUrl = null;
    doc.hidden = false; win.devicePixelRatio = 1;
    mediaLists.length = 0;
}

const BOOT = new URL('./thread-worker-boot.mjs', import.meta.url);

export class ThreadWorker {
    constructor(url) {
        // The engine revokes the URL right after this constructor: resolve now.
        const blob = resolveObjectURL(url);
        if (!blob) throw new Error('rig: the Worker URL does not resolve to a Blob: ' + url);
        this.onmessage = null; this.onerror = null; this.onmessageerror = null;
        this.posted = [];        // { t, d } of every message that was accepted
        this.errorPosts = [];    // messages of {t:'error'} posts from the thread
        this.faults = [];        // uncaught errors / rejections / load failures in the thread
        this.mainThrows = [];    // throws out of the engine's main-side onmessage / onerror
        this.size = null;        // last reported size of the adopted surface
        this.terminated = false;
        this.closed = false;
        this.thread = null;
        this.exited = Promise.resolve();
        rig.workers.push(this);
        this.stub = rig.noThread && !rig.neverRun;
        if (this.stub) return;
        if (rig.neverRun) {
            // A worker whose script never ran: a plain Event, no message.
            setTimeout(() => { if (!this.terminated) this._call('onerror', { type: 'error' }); }, 20);
            return;
        }
        const thread = new Thread(BOOT);
        this.thread = thread;
        this.exited = new Promise((r) => thread.once('exit', () => r()));
        thread.on('message', (m) => this._fromThread(m));
        thread.on('error', (e) => this.faults.push('thread: ' + ((e && e.stack) || e)));
        blob.text().then(
            (source) => { if (!this.terminated) thread.postMessage({ k: 'src', source }); },
            (e) => this.faults.push('rig: blob.text(): ' + e),
        );
    }

    _call(name, ev) {
        const fn = this[name];
        if (this.terminated || typeof fn !== 'function') return;
        try { fn(ev); } catch (e) { this.mainThrows.push(e); }
    }

    _fromThread(m) {
        if (m.k === 'm') {
            if (m.data && m.data.t === 'error') this.errorPosts.push(String(m.data.d && m.data.d.message));
            this._call('onmessage', { data: m.data });
        } else if (m.k === 'size') {
            this.size = { width: m.width, height: m.height };
        } else if (m.k === 'closed') {
            this.closed = true;
        } else if (m.k === 'fault') {
            this.faults.push(m.kind + ': ' + m.message);
            // A browser reports an uncaught worker error to onerror, but not a rejection.
            if (m.kind === 'uncaught') this._call('onerror', { type: 'error', message: m.message });
        }
    }

    postMessage(message, transfer) {
        if (this.terminated) return;
        let msg = message;
        let list = transfer || [];
        const d = msg && msg.d;
        if (d && d.canvas instanceof OffscreenStub) {
            const marker = { marker: 'canvas', width: d.canvas.width, height: d.canvas.height };
            msg = { t: msg.t, i: msg.i, d: { ...d, canvas: marker } };
            if (!list.includes(d.canvas)) throw new DOMException('canvas not transferred', 'DataCloneError');
            list = list.filter((x) => !(x instanceof OffscreenStub));
        } else if (rig.coreUrl !== null && msg && msg.t === 'afx:init') {
            msg = { t: msg.t, i: msg.i, d: { ...d, coreUrl: rig.coreUrl } };
        }
        // Both of these clone for real and throw DataCloneError synchronously.
        const copy = structuredClone(msg);
        if (this.thread !== null) this.thread.postMessage({ k: 'm', data: msg }, list);
        this.posted.push({ t: copy.t, d: copy.d });
        if (this.stub && copy.t === 'afx:init') {
            setTimeout(() => this._call('onmessage', { data: { t: 'afx:ready', d: { running: true } } }), 0);
        }
    }

    terminate() {
        this.terminated = true;
        if (this.thread !== null) this.thread.terminate();
    }
}

// -- Install -----------------------------------------------------------------

export function installGlobals() {
    globalThis.EventTarget = EventTargetStub;
    globalThis.OffscreenCanvas = OffscreenStub;
    globalThis.Worker = ThreadWorker;
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.matchMedia = win.matchMedia;
    globalThis.ResizeObserver = class {
        constructor(cb) { this._cb = cb; }
        observe() { observers.add(this); }
        unobserve() { observers.delete(this); }
        disconnect() { observers.delete(this); }
    };
    // unref(): an effect that a broken build leaves running must not keep the
    // failed test run from ending.
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16).unref();
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
}
installGlobals();
