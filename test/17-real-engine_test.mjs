// Worker mode on the REAL installed @zakkster/lite-worker, through its default
// spawn. The global Worker is a node:worker_threads thread that runs the Blob's
// own text (test/_helpers/thread-worker.mjs). Test names carry the assertion
// numbers of the 1.9.0 spec; A15 and A16 drive the body with a mock ctx.
// Expected values are the spec's, not read back from a run.

import {
    rig, resetRig, doc, win, setHidden, CanvasStub, observers,
    mediaListenerCount, installGlobals,
} from './_helpers/thread-worker.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defineWorker } from '@zakkster/lite-worker';
import {
    createLeakTracker, createTimerOrphanKernel,
    createObserverOrphanKernel, createAsyncRetentionKernel,
} from '@zakkster/lite-leak';

const { createAmbientFXWorker, ambientWorkerBody, WORKER_VERSION } = await import('../AmbientFXWorker.js');
const { VERSION, THEMES } = await import('../AmbientFX.js');
const CORE_URL = new URL('../AmbientFX.js', import.meta.url).href;
const SLOW_CORE = new URL('./_helpers/thread-worker-slow-core.mjs', import.meta.url).href;

const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const ENGINE = readJson(new URL('package.json', import.meta.resolve('@zakkster/lite-worker'))).version;
// The two ends of the peer range behave differently: from 1.6.0 on a
// canvasControl.pause() outlasts a tab switch. Nothing between was tried.
const MINOR = /^1\.(\d+)\.\d+$/.exec(ENGINE);
const HOLDS = MINOR !== null && Number(MINOR[1]) >= 6;

// -- Helpers -----------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTLE = 300;
const LIMIT = 5000;

/** Fails on an engine whose defineWorker() throws, and on an unknown version. */
function engineGuard() {
    assert.ok(HOLDS || ENGINE === '1.2.0', 'unknown lite-worker version ' + ENGINE);
    defineWorker(function () {});
}

function within(promise, ms, what) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, reject) => { t = setTimeout(() => reject(new Error('no answer in ' + ms + ' ms: ' + what)), ms); }),
    ]).finally(() => clearTimeout(t));
}

/** Watches a promise from now on (so it is handled). */
function watch(promise) {
    const w = { state: 'pending', value: undefined };
    w.done = promise.then(
        (v) => { w.state = 'resolved'; w.value = v; },
        (e) => { w.state = 'rejected'; w.value = e; },
    );
    return w;
}

async function until(fn, what, ms = LIMIT) {
    const end = Date.now() + ms;
    while (!(await fn())) {
        if (Date.now() > end) assert.fail('not within ' + ms + ' ms: ' + what);
        await sleep(20);
    }
}

async function ready(fx) { return within(fx.ready, LIMIT, 'ready'); }

async function rejected(promise, what = 'ready') {
    const w = watch(promise);
    await within(w.done, LIMIT, what);
    assert.equal(w.state, 'rejected', what + ' did not reject');
    return w.value;
}

/** R of the spec: running has the value, then still has it 300 ms later. */
async function R(fx, want, what) {
    const read = async () => {
        const s = await within(fx.state(), 2000, 'state()');
        return s ? s.running : s;
    };
    await until(async () => (await read()) === want, 'running === ' + want + ' (' + what + ')', 3000);
    await sleep(SETTLE);
    assert.equal(await read(), want, 'running did not stay ' + want + ' (' + what + ')');
}

/** Takes over the process-level error events, for the rows that expect them. */
function capture() {
    const names = ['unhandledRejection', 'uncaughtException'];
    const saved = names.map((n) => process.rawListeners(n));
    const got = { unhandledRejection: [], uncaughtException: [] };
    for (const n of names) {
        process.removeAllListeners(n);
        process.on(n, (e) => got[n].push(e));
    }
    got.restore = () => {
        names.forEach((n, i) => {
            process.removeAllListeners(n);
            for (const f of saved[i]) process.on(n, f);
        });
    };
    return got;
}

const DEFAULTS = () => ({ theme: 'Snow', overrides: { count: 200 }, fallback: false });

/**
 * One row. After the body: every instance destroyed, every thread ended, no
 * fault in any thread, and exactly the expected "error" posts (none unless given).
 */
function row(name, body, { errors = [] } = {}) {
    test(name, { timeout: 60000 }, async () => {
        engineGuard();
        resetRig();
        const made = [];
        const env = {
            canvas: new CanvasStub(400, 300),
            errors: [],
            make(extra = {}, canvas = env.canvas) {
                const fx = createAmbientFXWorker(canvas, { ...DEFAULTS(), ...extra });
                made.push(fx);
                return fx;
            },
        };
        env.onWorkerError = (e) => env.errors.push(e);
        let passed = false;
        try {
            await body(env);
            passed = true;
        } finally {
            const trouble = [];
            for (const fx of made) {
                try { fx.destroy(); } catch (e) { trouble.push('destroy() threw: ' + e); }
            }
            for (const w of rig.workers) {
                w.terminate();
                await within(w.exited, LIMIT, 'thread exit');
            }
            const faults = rig.workers.flatMap((w) => w.faults);
            const posts = rig.workers.flatMap((w) => w.errorPosts);
            const throwsOut = rig.workers.flatMap((w) => w.mainThrows).map(String)
                .filter((s) => !s.includes('callback boom'));
            trouble.push(...faults.map((f) => 'thread fault: ' + f), ...throwsOut.map((s) => 'main throw: ' + s));
            if (passed) {
                assert.deepEqual(trouble, []);
                assert.equal(posts.length, errors.length, 'error posts from the thread: ' + JSON.stringify(posts));
                errors.forEach((re, i) => assert.match(posts[i], re));
            } else if (trouble.length || posts.length) {
                console.error(name + ' -- also: ' + JSON.stringify({ trouble, posts }).slice(0, 900));
            }
        }
    });
}

/** The core arrives late, so what the row does next happens while it loads. */
function slowCore() { rig.coreUrl = SLOW_CORE; }

// -- Good start and early commands -------------------------------------------

row('A1 a good run: ready, no error, init first and without onWorkerError', async (env) => {
    const fx = env.make({ onWorkerError: env.onWorkerError });
    const snap = await ready(fx);
    assert.equal(snap.theme, 'Snow');
    assert.equal(snap.count, 200);
    assert.equal(snap.running, true);
    await sleep(SETTLE);
    assert.equal(env.errors.length, 0);
    const posted = rig.workers[0].posted;
    assert.deepEqual(posted.slice(0, 3).map((m) => m.t), ['afx:init', 'lw:canvas', 'lw:canvas:vis']);
    assert.ok(!('onWorkerError' in posted[0].d.options), 'onWorkerError was posted');
});

row('A2 pause, setTheme and updateConfig before ready are kept', async (env) => {
    slowCore();
    const fx = env.make();
    fx.pause(); fx.setTheme('Fire'); fx.updateConfig({ count: 77 });
    const snap = await ready(fx);
    assert.equal(snap.running, false);
    assert.equal(snap.theme, 'Fire');
    assert.equal(snap.count, 77);
    fx.resume();
    await R(fx, true, 'resume()');
});

row('A3a early updateConfig then setTheme: the order is kept', async (env) => {
    slowCore();
    const fx = env.make();
    fx.updateConfig({ count: 77 }); fx.setTheme('Ice');
    const snap = await ready(fx);
    assert.equal(snap.theme, 'Ice');
    assert.notEqual(THEMES.Ice.count, 77);
    assert.equal(snap.count, THEMES.Ice.count);
});

row('A3 two early updateConfig() calls both count', async (env) => {
    slowCore();
    const fx = env.make();
    fx.updateConfig({ count: 77 }); fx.updateConfig({ speed: 3 });
    const snap = await ready(fx);
    assert.equal(snap.count, 77);
    assert.equal(snap.config.speed, 3);
});

// Regression pin: 9f41f87 already runs here.
row('A3b early pause() then resume() runs', async (env) => {
    slowCore();
    const fx = env.make();
    fx.pause(); fx.resume();
    await ready(fx);
    await R(fx, true, 'pause, resume');
});

row('A3c autoStart:false then an early resume() runs', async (env) => {
    slowCore();
    const fx = env.make({ autoStart: false });
    fx.resume();
    await ready(fx);
    await R(fx, true, 'autoStart:false, resume');
});

// Regression pin.
row('A3d autoStart:false stays stopped through hide and show', async (env) => {
    const fx = env.make({ autoStart: false });
    await ready(fx);
    setHidden(true); setHidden(false);
    await R(fx, false, 'hide, show');
});

row('A4 early bad commands: ready resolves, one Error each, in order', async (env) => {
    slowCore();
    const fx = env.make({ onWorkerError: env.onWorkerError });
    fx.setTheme('Nope');
    fx.setPointer({ mode: 'bogus' });
    fx.setFrameBudget({ targetMs: -1 });
    fx.updateConfig({ count: 77 });
    const snap = await ready(fx);
    assert.equal(snap.theme, 'Snow');
    assert.equal(snap.count, 77);
    await until(() => env.errors.length >= 3, '3 errors');
    await sleep(SETTLE);
    assert.equal(env.errors.length, 3);
    for (const e of env.errors) assert.ok(e instanceof Error, 'not an Error: ' + e);
    assert.match(env.errors[0].message, /unknown theme "Nope"/);
    assert.match(env.errors[1].message, /pointer.mode/);
    assert.match(env.errors[2].message, /targetMs/);
}, { errors: [/unknown theme "Nope"/, /pointer.mode/, /targetMs/] });

row('A5 a bad setTheme after ready is reported once and changes nothing', async (env) => {
    const fx = env.make({ onWorkerError: env.onWorkerError });
    await ready(fx);
    fx.setTheme('Nope');
    await until(() => env.errors.length >= 1, 'the error');
    await sleep(SETTLE);
    assert.equal(env.errors.length, 1);
    assert.ok(env.errors[0] instanceof Error);
    assert.match(env.errors[0].message, /unknown theme "Nope"/);
    await R(fx, true, 'after the bad theme');
    assert.equal((await within(fx.state(), 2000, 'state()')).theme, 'Snow');
}, { errors: [/unknown theme "Nope"/] });

// -- A start that fails ------------------------------------------------------

/** The common part of rows 6, 7 and 8. */
async function failedStart(env, extra, check) {
    const fx = env.make({ ...extra, onWorkerError: env.onWorkerError });
    const error = await rejected(fx.ready);
    check(error);
    await sleep(SETTLE);
    assert.equal(env.errors.length, 1, 'onWorkerError calls');
    assert.equal(env.errors[0], error, 'not the same object');
    assert.equal(await within(fx.state(), 1000, 'state()'), null);
    fx.setTheme('Fire');
    await sleep(SETTLE);
    assert.equal(await within(fx.state(), 1000, 'state()'), null);
    assert.equal(fx.theme, undefined);
    assert.equal(env.errors.length, 1, 'a later command reported again');
}

row('A6 an unknown theme rejects ready with a RangeError', async (env) => {
    await failedStart(env, { theme: 'NoSuch' }, (e) => {
        assert.equal(e.name, 'RangeError');
        assert.match(e.message, /unknown theme "NoSuch"/);
    });
});

row('A6 an onWorkerError that throws does not stop the rejection', async () => {
    const got = capture();
    try {
        let calls = 0;
        const fx = createAmbientFXWorker(new CanvasStub(), {
            ...DEFAULTS(), theme: 'NoSuch',
            onWorkerError() { calls++; throw new Error('callback boom'); },
        });
        try {
            const error = await rejected(fx.ready);
            assert.match(error.message, /unknown theme "NoSuch"/);
            await sleep(SETTLE);
            assert.equal(calls, 1);
            const other = [...got.uncaughtException, ...got.unhandledRejection]
                .filter((e) => !String(e).includes('callback boom'));
            assert.deepEqual(other.map(String), []);
        } finally { fx.destroy(); }
    } finally { got.restore(); }
});

row('A7 a core URL that does not exist rejects ready', async (env) => {
    rig.coreUrl = new URL('./_no-such-core.mjs', import.meta.url).href;
    await failedStart(env, {}, (e) => assert.ok(e instanceof Error, 'not an Error: ' + e));
});

row('A8 a worker that never runs rejects ready', async (env) => {
    rig.neverRun = true;
    await failedStart(env, {}, (e) => assert.ok(e instanceof Error, 'not an Error: ' + e));
});

row('A9 a failed start, no callback, ready untouched: 1 unhandledrejection', async (env) => {
    const got = capture();
    try {
        env.make({ theme: 'NoSuch' });
        await until(() => got.unhandledRejection.length >= 1, 'an unhandledrejection');
        await sleep(SETTLE);
        assert.equal(got.unhandledRejection.length, 1);
        assert.match(got.unhandledRejection[0].message, /unknown theme "NoSuch"/);
    } finally { got.restore(); }
});

row('A9 a failed start with onWorkerError: no unhandledrejection', async (env) => {
    const got = capture();
    try {
        env.make({ theme: 'NoSuch', onWorkerError: env.onWorkerError });
        await until(() => env.errors.length >= 1, 'the callback');
        await sleep(SETTLE);
        assert.equal(got.unhandledRejection.length, 0);
    } finally { got.restore(); }
});

// -- Throws after spawn ------------------------------------------------------

const ended = () => rig.workers.filter((w) => w.terminated || w.closed).length;

function assertNothingLeft() {
    assert.equal(win.listenerCount(), 0, 'window listeners');
    assert.equal(doc.listenerCount(), 0, 'document listeners');
    assert.equal(mediaListenerCount(), 0, 'media query listeners');
    assert.equal(observers.size, 0, 'ResizeObservers');
}

const BAD_BUDGET = () => ({ frameBudget: { targetMs: 20, onDegrade() {} } });

row('A10 a function in the options throws and leaves nothing; the canvas still works', async (env) => {
    assert.throws(() => env.make({ ...BAD_BUDGET(), onWorkerError: env.onWorkerError }), { name: 'DataCloneError' });
    assert.equal(env.errors.length, 0, 'onWorkerError was called too');
    assert.equal(rig.workers.length, 1, 'Workers made');
    assert.equal(ended(), 1, 'Workers ended');
    assertNothingLeft();
    const fx = env.make();
    assert.equal((await ready(fx)).running, true);
});

row('A10 a canvas transfer that throws: that error, and no Worker left', async (env) => {
    const boom = new DOMException('canvas has a context', 'InvalidStateError');
    env.canvas.transferControlToOffscreen = () => { throw boom; };
    assert.throws(() => env.make(), (e) => e === boom);
    assert.equal(rig.workers.length, 1, 'Workers made');
    assert.equal(ended(), 1, 'Workers ended');
    assertNothingLeft();
});

row('A10 a matchMedia that throws: that error, and no Worker left', async (env) => {
    const real = win.matchMedia;
    const boom = new Error('no media');
    win.matchMedia = () => { throw boom; };
    try { assert.throws(() => env.make(), (e) => e === boom); } finally { win.matchMedia = real; }
    assert.equal(ended(), rig.workers.length, 'Workers ended');
    assertNothingLeft();
});

// -- Visibility --------------------------------------------------------------

row('A11 built in a hidden tab it does not run', async (env) => {
    slowCore();
    setHidden(true);
    const fx = env.make();
    await ready(fx);
    await R(fx, false, 'built hidden');
    setHidden(false);
    await R(fx, true, 'show');
    setHidden(true);
    await R(fx, false, 'hide');
    setHidden(false);
    await R(fx, true, 'show again');
});

// Alone this half holds on 9f41f87 too: a regression pin.
row('A11 built hidden with autoStart:false it does not run after show', async (env) => {
    slowCore();
    setHidden(true);
    const fx = env.make({ autoStart: false });
    await ready(fx);
    await R(fx, false, 'built hidden');
    setHidden(false);
    await R(fx, false, 'show');
});

row('A12 resume() in a hidden tab waits for the tab', async (env) => {
    const fx = env.make();
    await ready(fx);
    setHidden(true);
    await R(fx, false, 'hide');
    fx.resume();
    await R(fx, false, 'resume while hidden');
    setHidden(false);
    await R(fx, true, 'show');
    fx.pause();
    setHidden(true);
    fx.resume();
    await R(fx, false, 'pause, hide, resume');
    setHidden(false);
    await R(fx, true, 'show');
    setHidden(true);
    fx.pause();
    setHidden(false);
    await R(fx, false, 'hide, pause, show');
});

// On lite-worker 1.2.0 a regression pin: the fault is 1.6.1's hold.
row('A13a canvasControl.pause(), fx.resume(): runs, and survives two tab switches', async (env) => {
    const fx = env.make();
    await ready(fx);
    fx.canvasControl.pause();
    fx.resume();
    await R(fx, true, 'fx.resume()');
    for (let i = 1; i <= 2; i++) {
        setHidden(true);
        await R(fx, false, 'hide ' + i);
        setHidden(false);
        await R(fx, true, 'show ' + i);
    }
});

row('A13b canvasControl.pause() right after create holds the effect', async (env) => {
    slowCore();
    const fx = env.make();
    fx.canvasControl.pause();
    await ready(fx);
    await R(fx, false, 'after ready');
    setHidden(true); setHidden(false);
    // 1.2.0 has no hold: showing the tab says "visible". 1.6 keeps the hold.
    await R(fx, !HOLDS, 'hide, show on ' + ENGINE);
    fx.canvasControl.resume();
    await R(fx, true, 'canvasControl.resume()');
});

// Regression pin.
row('A13c canvasControl.resume() does not undo fx.pause()', async (env) => {
    const fx = env.make();
    await ready(fx);
    fx.pause();
    fx.canvasControl.pause();
    fx.canvasControl.resume();
    await R(fx, false, 'canvasControl.resume()');
    fx.resume();
    await R(fx, true, 'fx.resume()');
});

row('A13d canvasControl.pause(), hide, fx.resume(): waits for the tab', async (env) => {
    const fx = env.make();
    await ready(fx);
    fx.canvasControl.pause();
    setHidden(true);
    fx.resume();
    await R(fx, false, 'hidden');
    setHidden(false);
    await R(fx, true, 'show');
});

row('A14 a pixel ratio change while the core loads reaches the surface', async (env) => {
    slowCore();
    const fx = env.make({}, new CanvasStub(300, 200));
    win.devicePixelRatio = 2;
    fx.canvasControl.resize();
    await ready(fx);
    const w = rig.workers[0];
    const is = () => w.size !== null && w.size.width === 600 && w.size.height === 400;
    await until(is, 'a 600x400 surface', 3000).catch(() => {});
    await sleep(SETTLE);
    assert.deepEqual(w.size, { width: 600, height: 400 });
});

row('maxDpr is the ceiling of the pixel ratio', async (env) => {
    win.devicePixelRatio = 2;
    const fx = env.make({ maxDpr: 1 }, new CanvasStub(300, 200));
    await ready(fx);
    assert.deepEqual(rig.workers[0].size, { width: 300, height: 200 });
});

row('reduced motion of the page reaches the worker, and so does a change', async (env) => {
    const real = win.matchMedia;
    let list = null;
    win.matchMedia = (q) => (list = Object.assign(real(q), { matches: true }));
    let fx;
    try { fx = env.make(); } finally { win.matchMedia = real; }
    assert.equal((await ready(fx)).reducedMotion, true);
    list.dispatchEvent({ type: 'change', matches: false });
    await until(async () => (await fx.state()).reducedMotion === false, 'the change', 2000);
});

// -- The body with a mock ctx ------------------------------------------------

function mockBody(failOn = null) {
    const handlers = new Map();
    const posted = [];
    let canvasCb = null;
    const ctx = {
        on(t, f) { handlers.set(t, f); return () => handlers.delete(t); },
        off(t) { handlers.delete(t); },
        post(type, data) {
            if (type === failOn) throw new Error('post failed');
            posted.push({ type, data });
        },
        onCanvas(cb) { canvasCb = cb; },
        close() {},
    };
    ambientWorkerBody(ctx);
    const visCbs = [];
    const sizeCbs = [];
    const surface = new OffscreenCanvas(800, 600);
    const ctl = {
        canvas: surface, width: 800, height: 600, dpr: 2, visible: true,
        onResize(cb) { sizeCbs.push(cb); }, onVisibility(cb) { visCbs.push(cb); },
        pause() {}, resume() {}, dispose() {},
    };
    return {
        posted, surface,
        deliver: (t, d) => { const h = handlers.get(t); return h ? h(d) : undefined; },
        start() {
            handlers.get('afx:init')({ coreUrl: CORE_URL, options: { theme: 'Snow' }, reduced: false });
            canvasCb(surface, ctl);
        },
        // As lite-worker 1.6: the listeners of the canvas before are dropped.
        nextCanvas() { visCbs.length = 0; sizeCbs.length = 0; canvasCb(surface, ctl); },
        visibility(v) { ctl.visible = v; for (const cb of visCbs) cb(v); },
        resize(w, h, dpr) { ctl.width = w; ctl.height = h; ctl.dpr = dpr; for (const cb of sizeCbs) cb(w, h, dpr); },
    };
}

row('A15 visibilitychange fires only when the visibility changes', async () => {
    const b = mockBody();
    try {
        b.start();
        await until(() => b.posted.some((p) => p.type === 'afx:ready'), 'afx:ready');
        let events = 0;
        globalThis.document.addEventListener('visibilitychange', () => events++);
        b.visibility(true);
        assert.equal(events, 0, 'visible while visible');
        b.visibility(false);
        assert.equal(events, 1, 'hidden');
        assert.equal(globalThis.document.hidden, true);
        b.visibility(false);
        assert.equal(events, 1, 'hidden again');
        b.visibility(true);
        assert.equal(events, 2, 'visible');
    } finally {
        // Also on failure: a running instance would keep the process alive.
        b.deliver('afx:destroy');
        installGlobals();
    }
});

row('A resize after ready reaches the core', async () => {
    const b = mockBody();
    try {
        b.start();
        await until(() => b.posted.some((p) => p.type === 'afx:ready'), 'afx:ready');
        assert.equal(b.surface.width, 800);
        b.resize(1200, 600, 2);   // only the core writes the size of this surface
        await until(() => b.surface.width === 1200, 'the new width', 2000);
    } finally { b.deliver('afx:destroy'); installGlobals(); }
});

row('A second canvas while the core loads: one effect, and it still hears the tab', async () => {
    const b = mockBody();
    try {
        b.start();
        b.nextCanvas();
        await until(() => b.posted.some((p) => p.type === 'afx:ready'), 'afx:ready');
        await sleep(SETTLE);
        assert.deepEqual(b.posted.map((p) => p.type), ['afx:ready']);
        b.visibility(false);
        assert.equal(b.deliver('afx:state').running, false);
    } finally { b.deliver('afx:destroy'); installGlobals(); }
});

row('A throw after the effect was built ends the effect', async () => {
    const b = mockBody('afx:ready');
    try {
        b.start();
        await until(() => b.posted.some((p) => p.type === 'afx:failed'), 'afx:failed');
        assert.equal(b.deliver('afx:state'), null);
    } finally { b.deliver('afx:destroy'); installGlobals(); }
});

row('A16 destroy while the core loads: nothing posted, nothing rejected', async () => {
    const got = capture();
    try {
        const b = mockBody();
        b.start();
        b.deliver('afx:destroy');
        await sleep(2 * SETTLE);
        assert.deepEqual(got.unhandledRejection.map(String), []);
        assert.deepEqual(got.uncaughtException.map(String), []);
        assert.deepEqual(b.posted.map((p) => p.type)
            .filter((t) => t === 'afx:ready' || t === 'afx:failed' || t === 'error'), []);
    } finally { got.restore(); installGlobals(); }
});

// -- destroy() ---------------------------------------------------------------

/** Every method of a destroyed instance. */
async function deadCalls(fx) {
    assert.doesNotThrow(() => {
        fx.setTheme('Fire');
        fx.updateConfig({ count: 5 });
        fx.setFrameBudget(null);
        fx.setPointer({ mode: 'repel' });
        fx.setPointer({ mode: 'off' });
        fx.pause();
        fx.resume();
        fx.destroy();
    });
    await within(fx.state(), 1000, 'state() after destroy');
}

for (const [label, wait] of [['in the same tick', false], ['one task later', true]]) {
    row('A17 destroy() twice ' + label + ': ready stays pending, no report', async (env) => {
        const fx = env.make({ onWorkerError: env.onWorkerError });
        const w = watch(fx.ready);
        if (wait) await sleep(0);
        assert.doesNotThrow(() => { fx.destroy(); fx.destroy(); });
        await deadCalls(fx);
        await sleep(500);
        assert.equal(w.state, 'pending');
        assert.equal(env.errors.length, 0);
    });
}

// Regression pin.
row('A17 destroy() twice after ready', async (env) => {
    const fx = env.make();
    await ready(fx);
    assert.doesNotThrow(() => { fx.destroy(); fx.destroy(); });
    await deadCalls(fx);
});

row('A17 destroy() twice after a failed start', async (env) => {
    const fx = env.make({ theme: 'NoSuch', onWorkerError: env.onWorkerError });
    await rejected(fx.ready);
    assert.doesNotThrow(() => { fx.destroy(); fx.destroy(); });
    await deadCalls(fx);
});

row('A17 destroy() twice inside onWorkerError', async (env) => {
    let inside = null;
    let fx = null;
    fx = env.make({
        theme: 'NoSuch',
        onWorkerError() {
            try { fx.destroy(); fx.destroy(); inside = 'ok'; } catch (e) { inside = e; }
        },
    });
    await rejected(fx.ready);
    await until(() => inside !== null, 'the callback');
    assert.equal(inside, 'ok');
    await deadCalls(fx);
});

/** 40 cycles, 10 of each kind. `failedStart` sets the rig for the third kind. */
async function cycles(env, failedStart, alive) {
    for (let i = 0; i < 40; i++) {
        const extra = { pointer: { mode: 'repel' } };
        const canvas = new CanvasStub();
        const kind = i % 4;
        rig.neverRun = false;
        if (kind === 0) {
            env.make(extra, canvas).destroy();
        } else if (kind === 1) {
            const fx = env.make(extra, canvas);
            await ready(fx);
            alive();
            fx.destroy();
        } else if (kind === 2) {
            const theme = failedStart();
            const fx = env.make({ ...extra, ...theme, onWorkerError: env.onWorkerError }, canvas);
            await rejected(fx.ready);
            fx.destroy();
        } else {
            assert.throws(() => env.make({ ...extra, ...BAD_BUDGET() }, canvas), { name: 'DataCloneError' });
        }
    }
    assert.equal(rig.workers.length, 40, 'Workers made');
    assert.equal(rig.workers.filter((w) => !w.terminated && !w.closed).length, 0, 'live workers');
}

row('A18 40 create / destroy cycles leave no thread, listener or observer', async (env) => {
    await cycles(env, () => ({ theme: 'NoSuch' }), () => {});
    await within(Promise.all(rig.workers.map((w) => w.exited)), LIMIT, 'thread exits');
    await sleep(SETTLE);
    assertNothingLeft();
});

// No lite-leak listener kernel: in 1.8.1 it does not untrack on removeEventListener,
// so it counts every listener ever added. assertNothingLeft() counts the live ones.
// The stub Worker keeps real threads out of the timer and async counts.
row('A18 40 create / destroy cycles leave lite-leak tracker.size() at 0', async (env) => {
    const tracker = createLeakTracker({ name: 'ambient-fx-worker', onFinding() {}, onWarning() {} });
    const uninstall = [
        createTimerOrphanKernel, createObserverOrphanKernel, createAsyncRetentionKernel,
    ].map((k) => tracker.registerKernel(k({ warnOnNoOwner: false })));
    try {
        rig.noThread = true;
        let seen = 0;
        await cycles(env, () => { rig.neverRun = true; return {}; },
            () => { seen = Math.max(seen, tracker.size()); });
        await sleep(SETTLE);
        assert.ok(seen > 0, 'the tracker saw nothing of a live instance');
        assertNothingLeft();
        assert.equal(tracker.size(), 0, 'lite-leak tracker.size()');
    } finally {
        for (const u of uninstall) if (typeof u === 'function') u();
    }
});

// -- canvasControl.dispose() and the page-side pointer binding ----------------

// On 9f41f87 a regression pin: the fault is in the first version of the fix.
row('A23 after canvasControl.dispose() fx.resume() runs (tab hidden after ready)', async (env) => {
    const fx = env.make();
    await ready(fx);
    setHidden(true);
    await R(fx, false, 'hide');
    fx.canvasControl.dispose();
    setHidden(false);
    fx.resume();
    await R(fx, true, 'resume() after dispose()');
});

row('A23 after canvasControl.dispose() fx.resume() runs (built hidden)', async (env) => {
    setHidden(true);
    const fx = env.make();
    await ready(fx);
    fx.canvasControl.dispose();
    setHidden(false);
    fx.resume();
    await R(fx, true, 'resume() after dispose()');
});

for (const [label, loaded] of [['after ready', true], ['in the same tick', false]]) {
    row('A24 setPointer() after destroy() ' + label + ' binds nothing', async (env) => {
        const fx = env.make();
        if (loaded) await ready(fx);
        fx.destroy();
        fx.setPointer({ mode: 'repel' });
        assert.equal(win.listenerCount(), 0, 'window listeners');
        assert.equal(doc.listenerCount(), 0, 'document listeners');
    });
}

const pointerPosts = () => rig.workers[0].posted.filter((m) => m.t === 'afx:pointer' && m.d && 'x' in m.d).length;
let pointerAt = 0;

/** One pointer move on the page, to a new place. */
function move() {
    pointerAt += 7;
    win.dispatchEvent({ type: 'pointermove', clientX: pointerAt, clientY: pointerAt });
}

async function reaches(what) {
    const before = pointerPosts();
    move();
    await until(() => pointerPosts() > before, 'a pointer move posted (' + what + ')', 2000);
}

async function silent(what) {
    const before = pointerPosts();
    move();
    await sleep(SETTLE);
    assert.equal(pointerPosts(), before, 'a pointer move was posted (' + what + ')');
}

for (const [label, atCreation] of [['at creation', true], ['set later', false]]) {
    row('A25 a setPointer() without a mode keeps the binding, mode ' + label, async (env) => {
        const fx = env.make(atCreation ? { pointer: { mode: 'repel' } } : {});
        await ready(fx);
        if (!atCreation) fx.setPointer({ mode: 'repel' });
        await reaches('repel');
        win.dispatchEvent({ type: 'pointerup' });
        assert.ok(rig.workers[0].posted.some((m) => m.t === 'afx:pointer' && m.d.end), 'the pointer up was not posted');
        fx.setPointer({ radius: 50 });
        await reaches('after { radius: 50 }');
        fx.setPointer({ mode: 'off' });
        await silent('off');
        fx.setPointer({ radius: 60 });
        await silent('off, then { radius: 60 }');
        fx.setPointer({ mode: 'attract' });
        await reaches('attract');
    });
}

row('A25 a bad pointer mode is reported and leaves the binding as it was', async (env) => {
    const fx = env.make({ pointer: { mode: 'repel' }, onWorkerError: env.onWorkerError });
    await ready(fx);
    const bad = async (calls) => {
        fx.setPointer({ mode: 'bogus' });
        await until(() => env.errors.length >= calls, 'onWorkerError call ' + calls);
        await sleep(SETTLE);
        assert.equal(env.errors.length, calls);
        assert.match(env.errors[calls - 1].message, /pointer.mode/);
    };
    await bad(1);
    await reaches('bound, after a bad mode');
    fx.setPointer({ mode: 'off' });
    await bad(2);
    await silent('off, after a bad mode');
}, { errors: [/pointer.mode/, /pointer.mode/] });

row('a pointer move is posted relative to the canvas, in CSS pixels', async (env) => {
    win.devicePixelRatio = 2;
    let left = 30;
    const rect = env.canvas.getBoundingClientRect();
    env.canvas.getBoundingClientRect = () => ({ ...rect, left, top: 20 });
    const fx = env.make({ pointer: { mode: 'repel' } });
    await ready(fx);
    const { posted } = rig.workers[0];
    const sent = async (clientX, clientY) => {
        const before = posted.length;
        win.dispatchEvent({ type: 'pointermove', clientX, clientY });
        await until(() => posted.length > before, 'a pointer message', 2000);
        return posted.at(-1);
    };
    assert.deepEqual(await sent(100, 50), { t: 'afx:pointer', d: { x: 70, y: 30 } });
    left = 10;   // the page scrolled
    assert.deepEqual(await sent(100, 50), { t: 'afx:pointer', d: { x: 90, y: 30 } });
});

row('two instances: both hear the pointer, and each lets go of it', async (env) => {
    const a = env.make({ pointer: { mode: 'repel' } });
    const b = env.make({ pointer: { mode: 'repel' } }, new CanvasStub());
    await ready(a);
    await ready(b);
    const moves = (i) => rig.workers[i].posted.filter((m) => m.t === 'afx:pointer').length;
    move();
    await until(() => moves(0) === 1 && moves(1) === 1, 'the move in both', 2000);
    a.destroy();
    move();
    await until(() => moves(1) === 2, 'the next move in the second', 2000);
    assert.equal(moves(0), 1);
    b.destroy();
    assertNothingLeft();
});

// -- Late errors, fallback, version ------------------------------------------

row('A19 a later worker error is reported once; ready stays resolved', async (env) => {
    const fx = env.make({ onWorkerError: env.onWorkerError });
    const w = watch(fx.ready);
    await ready(fx);
    rig.workers[0].onerror({ type: 'error', message: 'boom' });
    await sleep(SETTLE);
    assert.equal(env.errors.length, 1);
    assert.match(env.errors[0].message, /boom/);
    assert.equal(w.state, 'resolved');
    fx.pause();
    await R(fx, false, 'state() is still fresh');
});

// Regression pin: the fallback is unchanged.
row('A20 fallback: ready gives null; an unknown theme throws at once', async (env) => {
    const plain = () => { const c = new CanvasStub(); c.transferControlToOffscreen = undefined; return c; };
    const fx = env.make({ fallback: true, onWorkerError: env.onWorkerError }, plain());
    assert.equal(fx.mode, 'main');
    assert.equal(await within(fx.ready, 1000, 'ready'), null);
    assert.throws(() => env.make({ fallback: true, theme: 'NoSuch', onWorkerError: env.onWorkerError }, plain()),
        { name: 'RangeError' });
    assert.equal(env.errors.length, 0, 'onWorkerError was called too');
    assert.equal(rig.workers.length, 0);
});

row('A21 WORKER_VERSION and VERSION are the version in package.json', async () => {
    const pkg = readJson(new URL('../package.json', import.meta.url));
    assert.equal(VERSION, pkg.version);
    assert.equal(WORKER_VERSION, pkg.version);
});
