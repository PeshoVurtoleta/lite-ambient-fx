// Part of test/browser.mjs: the rows. Each row runs in a page of its own.
// "B<n>" is assertion n of the 1.9.0 spec; its expected values come from there.
// This file is also imported by Node (for the row names), so it touches no DOM
// at the top level.

let P;              // the counters of browser-probes.js
let cfg;            // { engineHolds, dpr, limit, move, stalls, base }
let waits;          // waits over 1 s for a moving picture, ms
let make;           // createAmbientFXWorker

const BACKGROUND = [32, 64, 96];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- waiting: every wait has a limit, and says what never came ---- */

function within(what, promise, ms = cfg.limit) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(what + ' in ' + ms + ' ms')), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function until(what, test, ms = cfg.limit) {
    const end = performance.now() + ms;
    let value;
    while (!(value = await test())) {
        if (performance.now() > end) throw new Error('no ' + what + ' in ' + ms + ' ms');
        await sleep(25);
    }
    return value;
}

const ready = (fx) => within('ready never settled', fx.ready);
const state = (fx, ms) => within('state() did not end', fx.state(), ms);

/** ready must reject; resolves with the reason. */
function rejection(fx) {
    return within('ready never settled', fx.ready.then(
        () => { throw new Error('ready resolved, a rejection was expected'); },
        (error) => error,
    ));
}

/** The assertions' "R": polled until it has the value, then still so after 300 ms. */
async function running(fx, want) {
    await until('running === ' + want, async () => (await state(fx)).running === want);
    await sleep(300);
    const now = (await state(fx)).running;
    if (now !== want) throw new Error('running === ' + want + ' did not hold for 300 ms');
}

/* ---- the picture ---- */

function canvas(width = 600, height = 400, left = 0, top = 0) {
    const c = document.createElement('canvas');
    c.style.cssText = `position:absolute;left:${left}px;top:${top}px;display:block;`
        + `width:${width}px;height:${height}px`;
    document.body.style.cssText = `margin:0;background:rgb(${BACKGROUND})`;
    document.body.append(c);
    return c;
}

/**
 * What the user sees: a screenshot taken by the browser. `box` is [x, y, w, h]
 * in CSS px inside the canvas. A pixel counts when it is not the background.
 */
async function snap(c, box) {
    const rect = c.getBoundingClientRect();
    const [x, y, w, h] = box || [0, 0, c.clientWidth, c.clientHeight];
    const bytes = atob(await __host('shot', [rect.left + x, rect.top + y, w, h]));
    const png = Uint8Array.from(bytes, (ch) => ch.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
    const scratch = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = scratch.getContext('2d');
    g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, scratch.width, scratch.height).data;
    let pixels = 0;
    let hash = 0;
    for (let i = 0; i < d.length; i += 4) {
        const far = Math.abs(d[i] - BACKGROUND[0]) + Math.abs(d[i + 1] - BACKGROUND[1])
            + Math.abs(d[i + 2] - BACKGROUND[2]);
        if (far > 6) pixels++;
        hash = (Math.imul(hash, 31) + d[i] + d[i + 1] * 3 + d[i + 2] * 5) | 0;
    }
    return { pixels, hash, share: pixels / (scratch.width * scratch.height) };
}

/**
 * Two screenshots 60 ms apart that differ. In Firefox a worker may get no
 * animation frame for about 10 s, so cfg.move is 25 s there.
 */
async function moving(c) {
    const start = performance.now();
    let pixels = 0;
    try {
        await until('moving picture', async () => {
            const a = await snap(c);
            await sleep(60);
            const b = await snap(c);
            pixels = b.pixels;
            return a.pixels > 0 && b.pixels > 0 && a.hash !== b.hash;
        }, cfg.move);
    } catch (error) {
        throw new Error(error.message + ' (' + pixels + ' pixels in the last picture)');
    }
    const took = Math.round(performance.now() - start);
    if (took > 1000) waits.push(took);
}

/** The box is drawn about as densely as the rest; a stray particle is not enough. */
async function filled(c, box) {
    const whole = (await snap(c)).share;
    return whole > 0 && (await snap(c, box)).share > 0.5 * whole;
}

async function still(c) {
    await sleep(300);
    const a = await snap(c);
    await sleep(500);
    return a.hash === (await snap(c)).hash;
}

/* ---- the page ---- */

function setHidden(hidden) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
}

const options = (more) => ({ theme: 'Snow', overrides: { count: 200 }, fallback: false, ...more });
const unhandled = () => P.errors.filter((e) => e.startsWith('unhandledrejection')).length;
const describe = (error) => (error ? error.name + ': ' + error.message : 'nothing');

/** A new instance on a new canvas, already ready and drawing. */
async function started(more, width, height, left, top) {
    const c = canvas(width, height, left, top);
    const fx = make(c, options(more));
    await ready(fx);
    await moving(c);
    return { c, fx };
}

/** B6 and B8: what a start that fails must do. `name` / `message` may be null (any). */
async function failedStart(t, more, name, message) {
    // No onWorkerError, `ready` watched.
    let fx = make(canvas(), options(more));
    let error = await rejection(fx);
    t.check(error instanceof Error, 'ready rejects with an Error: ' + describe(error));
    if (name) t.check(error.name === name, 'its name is ' + name + ': ' + error.name);
    if (message) t.check(message.test(error.message), 'its message: ' + error.message);
    t.check(await state(fx, 1000) === null, 'state() gives null within 1 s');
    fx.setTheme('Fire');
    await sleep(200);
    t.check(await state(fx, 1000) === null && fx.theme === undefined, 'a later setTheme() changes nothing');
    fx.destroy();

    // With onWorkerError: one call, the same object.
    const got = [];
    fx = make(canvas(), options({ ...more, onWorkerError: (e) => got.push(e) }));
    error = await rejection(fx);
    await sleep(700);
    fx.setTheme('Fire');
    await sleep(300);
    t.note('onWorkerError calls: ' + got.length + ' [' + got.map(describe).join(' | ') + ']');
    t.check(got.length === 1, 'onWorkerError is called once: ' + got.length);
    t.check(got[0] === error, 'with the object ready rejected with');
    fx.destroy();

    // A callback that throws does not stop the rejection.
    t.expect(/callback boom/);
    let calls = 0;
    fx = make(canvas(), options({
        ...more,
        onWorkerError: () => { calls++; throw new Error('callback boom'); },
    }));
    error = await rejection(fx);
    await sleep(100);
    t.check(error instanceof Error && calls === 1, 'a callback that throws: ready still rejects, calls ' + calls);
    fx.destroy();
}

/** B17: every method of a destroyed instance. */
async function useAfterDestroy(t, fx, where) {
    try {
        fx.destroy();
        fx.setTheme('Fire');
        fx.updateConfig({ count: 10 });
        fx.setPointer({ mode: 'repel' });
        fx.setFrameBudget({ targetMs: 20 });
        fx.pause();
        fx.resume();
        await within('state() after destroy() did not end', fx.state(), 1000);
        fx.destroy();
        t.check(fx.destroyed === true, where + ': destroy() twice, then every method, no throw');
    } catch (error) {
        t.check(false, where + ': after destroy(): ' + describe(error));
    }
}

/* ---- the rows ---- */

export const ROWS = {
    /* The assertions marked B. */

    async 'good run (B1)'(t) {
        const got = [];
        const c = canvas();
        const fx = make(c, options({ onWorkerError: (e) => got.push(e) }));
        t.check(fx.mode === 'worker', 'worker mode, not the fallback');
        const s = await ready(fx);
        t.check(s && s.theme === 'Snow' && s.count === 200 && s.running === true,
            'the ready snapshot: ' + JSON.stringify(s && [s.theme, s.count, s.running]));
        await moving(c);
        const first = P.posts.slice(0, 3).join(' ');
        t.check(first === 'afx:init lw:canvas lw:canvas:vis', 'posted first: ' + first);
        t.check(P.initOptionKeys.length > 0 && !P.initOptionKeys.includes('onWorkerError'),
            'init options: ' + P.initOptionKeys.join());
        t.check(got.length === 0, 'onWorkerError is not called: ' + got.length);
        fx.destroy();
    },

    async 'commands before ready (B2)'(t) {
        const c = canvas();
        const fx = make(c, options());
        fx.pause();
        fx.setTheme('Fire');
        fx.updateConfig({ count: 77 });
        const s = await ready(fx);
        t.check(s.running === false && s.theme === 'Fire' && s.count === 77,
            `ready: paused, Fire, 77 (got ${s.running} ${s.theme} ${s.count})`);
        fx.resume();
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'bad theme after ready (B5)'(t) {
        const got = [];
        const { c, fx } = await started({ onWorkerError: (e) => got.push(e) });
        t.expect(/unknown theme "Nope"/);
        fx.setTheme('Nope');
        await until('onWorkerError call', () => got.length > 0);
        await running(fx, true);
        t.check(got.length === 1 && got[0] instanceof Error, 'exactly one Error: ' + got.map(describe).join(' | '));
        t.check((await state(fx)).theme === 'Snow', 'the theme is unchanged');
        await moving(c);
        fx.destroy();
    },

    async 'unknown theme: the start fails (B6)'(t) {
        t.expect(/unknown theme "NoSuch"/);
        await failedStart(t, { theme: 'NoSuch' }, 'RangeError', /unknown theme "NoSuch"/);
    },

    // The page has the core already; only the worker's import of it gets a 404.
    // A browser might also fire an error event: onWorkerError must still be
    // called once.
    async 'core blocked for the worker (B6)'(t) {
        await __host('blockCore');
        t.expect(/AmbientFX\.js|404|dynamically imported module|importing a module/i);
        await failedStart(t, {}, null, null);
    },

    async 'workers forbidden by CSP (B8)'(t) {
        t.expect(/Content.?Security.?Policy/i);
        await failedStart(t, {}, null, null);
    },

    async 'unhandled rejection only without onWorkerError (B9)'(t) {
        t.expect(/unknown theme "NoSuch"/);
        const silent = make(canvas(), options({ theme: 'NoSuch' }));
        await until('unhandled rejection', () => unhandled() > 0, 3000).catch(() => {});
        await sleep(500);
        const without = unhandled();
        t.check(without === 1, without + ' unhandled rejection(s) without onWorkerError, expected 1');
        silent.destroy();
        const got = [];
        const told = make(canvas(), options({ theme: 'NoSuch', onWorkerError: (e) => got.push(e) }));
        await until('onWorkerError call', () => got.length > 0);
        await sleep(1000);
        t.check(unhandled() === without, (unhandled() - without) + ' more with onWorkerError, expected 0');
        told.destroy();
    },

    async 'DataCloneError at create (B10)'(t) {
        const c = canvas();
        let error = null;
        try {
            make(c, options({ frameBudget: { targetMs: 20, onDegrade() {} } }));
        } catch (e) {
            error = e;
        }
        t.check(error && error.name === 'DataCloneError', 'throws DataCloneError: ' + describe(error));
        t.check(P.made === 1 && P.ended === 1, `Workers terminated ${P.ended} of ${P.made}, expected 1 of 1`);
        t.check(t.newListeners().length === 0, 'listeners left by the throw: ' + t.newListeners().join(' '));
        const fx = make(c, options());
        await ready(fx);
        await moving(c);
        t.check(true, 'the same canvas works with clean options');
        fx.destroy();
    },

    async 'canvas that has a context (B10)'(t) {
        const c = canvas();
        c.getContext('2d');
        let error = null;
        try {
            make(c, options());
        } catch (e) {
            error = e;
        }
        t.check(error && error.name === 'InvalidStateError', 'throws InvalidStateError: ' + describe(error));
        t.check(P.made === 1 && P.ended === 1, `Workers terminated ${P.ended} of ${P.made}, expected 1 of 1`);
        t.check(t.newListeners().length === 0, 'listeners left by the throw: ' + t.newListeners().join(' '));
    },

    async 'built in a hidden tab (B11)'(t) {
        setHidden(true);
        const c = canvas();
        const fx = make(c, options());
        await ready(fx);
        await running(fx, false);
        t.check(await still(c), 'hidden: the picture stands still');
        for (const [hidden, want] of [[false, true], [true, false], [false, true]]) {
            setHidden(hidden);
            await running(fx, want);
        }
        await moving(c);
        fx.destroy();
        setHidden(true);
        const other = make(canvas(), options({ autoStart: false }));
        await ready(other);
        setHidden(false);
        await running(other, false);
        t.check(true, 'autoStart: false stays stopped after the tab is shown');
        other.destroy();
    },

    async 'resume() in a hidden tab (B12)'(t) {
        const { c, fx } = await started();
        setHidden(true);
        fx.resume();
        await running(fx, false);
        t.check(await still(c), 'hidden: the picture stands still');
        setHidden(false);
        await running(fx, true);
        fx.pause();
        setHidden(true);
        fx.resume();
        await running(fx, false);
        setHidden(false);
        await running(fx, true);
        await moving(c);
        setHidden(true);
        fx.pause();
        setHidden(false);
        await running(fx, false);
        t.check(true, 'pause() in a hidden tab holds after it is shown');
        fx.destroy();
    },

    async 'canvasControl.pause(), then fx.resume() (B13a)'(t) {
        const { c, fx } = await started();
        fx.canvasControl.pause();
        await running(fx, false);
        fx.resume();
        await running(fx, true);
        for (let i = 0; i < 2; i++) {
            setHidden(true);
            await running(fx, false);
            setHidden(false);
            await running(fx, true);
        }
        await moving(c);
        t.check(true, 'two tab switches after fx.resume()');
        fx.destroy();
    },

    async 'canvasControl.pause() while the core loads (B13b)'(t) {
        const c = canvas();
        const fx = make(c, options());
        fx.canvasControl.pause();
        await ready(fx);
        await running(fx, false);
        t.check(true, 'not running after ready');
        setHidden(true);
        await sleep(100);
        setHidden(false);
        // lite-worker 1.6.0 and later keep the hold over a tab switch; 1.2.0 does not.
        await running(fx, !cfg.engineHolds);
        t.check(true, 'after hide and show: running ' + !cfg.engineHolds);
        fx.canvasControl.resume();
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'fx.pause() holds under canvasControl (B13c)'(t) {
        const { c, fx } = await started();
        fx.pause();
        fx.canvasControl.pause();
        fx.canvasControl.resume();
        await running(fx, false);
        t.check(await still(c), 'still paused after canvasControl.resume()');
        fx.resume();
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'fx.resume() in a hidden tab under canvasControl.pause() (B13d)'(t) {
        const { c, fx } = await started();
        fx.canvasControl.pause();
        setHidden(true);
        fx.resume();
        await running(fx, false);
        t.check(true, 'not running while hidden');
        setHidden(false);
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'destroy() at every point (B17)'(t) {
        t.expect(/unknown theme "(NoSuch|Nope)"/);
        for (const where of ['same tick', 'one task later']) {
            let settled = false;
            let calls = 0;
            const fx = make(canvas(), options({ onWorkerError: () => calls++ }));
            fx.ready.then(() => { settled = true; }, () => { settled = true; });
            if (where !== 'same tick') await sleep(0);
            fx.destroy();
            fx.destroy();
            await sleep(500);
            t.check(!settled, where + ': ready is still pending after 500 ms');
            t.check(calls === 0, where + ': onWorkerError calls ' + calls);
            await useAfterDestroy(t, fx, where);
        }

        const { fx } = await started();
        fx.destroy();
        await useAfterDestroy(t, fx, 'after ready');

        const failed = make(canvas(), options({ theme: 'NoSuch' }));
        await rejection(failed);
        failed.destroy();
        await useAfterDestroy(t, failed, 'after a failed start');

        for (const theme of ['NoSuch', 'Snow']) {
            const where = theme === 'Snow' ? 'inside onWorkerError after ready' : 'inside onWorkerError at start';
            let done = false;
            let thrown = null;
            const own = make(canvas(), options({
                theme,
                onWorkerError: () => {
                    try { own.destroy(); own.destroy(); } catch (e) { thrown = e; }
                    done = true;
                },
            }));
            if (theme === 'Snow') {
                await ready(own);
                own.setTheme('Nope');
            } else {
                await rejection(own);
            }
            await until('onWorkerError call', () => done);
            t.check(thrown === null, where + ': destroy() twice does not throw: ' + describe(thrown));
            await useAfterDestroy(t, own, where);
        }
    },

    // After canvasControl.dispose() nobody forwards the tab to the worker;
    // fx.resume() in a shown tab must still start it.
    async 'resume() after canvasControl.dispose() (B23)'(t) {
        for (const builtHidden of [false, true]) {
            const where = builtHidden ? 'built hidden' : 'built visible';
            setHidden(builtHidden);
            const c = canvas();
            const fx = make(c, options());
            await ready(fx);
            if (!builtHidden) {
                await moving(c);
                setHidden(true);
                await running(fx, false);
            }
            fx.canvasControl.dispose();
            setHidden(false);
            fx.resume();
            await running(fx, true);
            await moving(c);
            t.check(true, where + ': runs after fx.resume()');
            fx.destroy();
            c.remove();
        }
    },

    // setPointer() with a mode is the one method that binds listeners on the
    // page; a destroyed instance must not bind any (left over = the row fails).
    async 'setPointer() after destroy() binds nothing (B24)'(t) {
        const { fx } = await started();
        fx.destroy();
        let thrown = null;
        try { fx.setPointer({ mode: 'repel' }); } catch (e) { thrown = e; }
        t.check(thrown === null, 'does not throw: ' + describe(thrown));
        t.check(t.newListeners().length === 0, 'listeners bound after destroy(): ' + t.newListeners().length);
    },

    // A spec without `mode` keeps the last mode, as the core does.
    async 'setPointer() without a mode (B25)'(t) {
        const posted = () => P.posts.filter((x) => x === 'afx:pointer').length;
        let x = 100;
        /** Moves the pointer for 250 ms; true when a move reached the worker. */
        const reaches = async () => {
            await sleep(100);
            const before = posted();
            for (let i = 0; i < 10; i++) {
                window.dispatchEvent(new PointerEvent('pointermove', {
                    clientX: ++x, clientY: 200, pointerType: 'mouse',
                }));
                await sleep(25);
            }
            return posted() > before;
        };
        const step = async (what, want) => {
            const got = await reaches();
            t.check(got === want, what + ': ' + (got ? 'afx:pointer is posted' : 'no afx:pointer'));
        };

        for (const atCreation of [true, false]) {
            const how = atCreation ? 'mode at creation' : 'mode set later';
            const { c, fx } = await started(atCreation ? { pointer: { mode: 'repel' } } : {});
            if (!atCreation) {
                await step(how + ', no mode yet', false);
                fx.setPointer({ mode: 'repel' });
            }
            await step(how + ', repel', true);
            fx.setPointer({ radius: 50 });
            await step(how + ', after setPointer({radius: 50})', true);
            fx.setPointer({ mode: 'off' });
            await step(how + ', after setPointer({mode: "off"})', false);
            fx.setPointer({ radius: 60 });
            await step(how + ', after setPointer({radius: 60}) while off', false);
            fx.setPointer({ mode: 'attract' });
            await step(how + ', after setPointer({mode: "attract"})', true);
            fx.destroy();
            c.remove();
        }

        // A bad mode: the worker refuses it, one error, the binding as it was.
        t.expect(/pointer\.mode/);
        for (const mode of ['repel', 'off']) {
            const got = [];
            const { c, fx } = await started({ pointer: { mode }, onWorkerError: (e) => got.push(e) });
            fx.setPointer({ mode: 'bogus' });
            await until('onWorkerError call', () => got.length > 0);
            await step('bad mode while ' + mode, mode === 'repel');
            t.check(got.length === 1 && /pointer\.mode/.test(got[0].message),
                'onWorkerError once: ' + got.map(describe).join(' | '));
            fx.destroy();
            c.remove();
        }
    },

    /* The effect really draws. */

    async 'draw'(t) {
        const { c, fx } = await started();
        // Firefox may give a worker no animation frame for about 10 s (also a worker
        // without this library), and the canvas is blank until then. So this waits
        // like moving(); what the first screenshot showed is printed.
        let picture = await snap(c);
        if (picture.pixels <= 200 && cfg.stalls) {
            t.note('first screenshot after it moved: ' + picture.pixels + ' pixels');
            const start = performance.now();
            await until('more than 200 pixels', async () => (picture = await snap(c)).pixels > 200, cfg.move);
            waits.push(Math.round(performance.now() - start));
        }
        // Nothing stalls in the other browsers: no picture there may be blank.
        for (let i = 0; !cfg.stalls && i < 10 && picture.pixels > 200; i++) {
            await sleep(60);
            picture = await snap(c);
        }
        t.check(picture.pixels > 200, 'pixels drawn: ' + picture.pixels);
        t.check(picture.share < 0.5, 'the page shows through: ' + picture.share.toFixed(3) + ' covered');
        t.check(c.width === 600 * cfg.dpr && c.height === 400 * cfg.dpr,
            `size ${c.width}x${c.height} at ratio ${cfg.dpr}`);
        fx.destroy();
    },

    async 'resize'(t) {
        const { c, fx } = await started({}, 300, 200);
        c.style.width = '700px';
        c.style.height = '500px';
        await until('new canvas size', () => c.width === 700 * cfg.dpr && c.height === 500 * cfg.dpr);
        await until('particles in the new part',
            async () => filled(c, [310, 210, 380, 280]), cfg.move);
        t.check(true, 'larger: the size follows and the new part is drawn');
        c.style.width = '120px';
        c.style.height = '90px';
        await until('smaller canvas', () => c.width === 120 * cfg.dpr && c.height === 90 * cfg.dpr);
        await moving(c);
        t.check(true, 'smaller: the size follows and it moves');
        fx.destroy();
    },

    async 'resize while the core loads'(t) {
        const c = canvas(300, 200);
        const fx = make(c, options());
        c.style.width = '500px';
        fx.canvasControl.resize();
        await ready(fx);
        await until('the size given before ready', () => c.width === 500 * cfg.dpr);
        await moving(c);
        await until('particles right of the old edge',
            async () => filled(c, [310, 0, 180, 190]), cfg.move);
        t.check(true, 'drawn at the new width');
        fx.destroy();
    },

    async 'visibility'(t) {
        const { c, fx } = await started();
        setHidden(true);
        await running(fx, false);
        t.check(await still(c), 'a hidden tab: the picture stands still');
        setHidden(false);
        await running(fx, true);
        await moving(c);
        fx.pause();
        await running(fx, false);
        setHidden(true);
        await sleep(100);
        setHidden(false);
        await running(fx, false);
        t.check(true, 'pause() holds over hide and show');
        fx.resume();
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'pause and resume'(t) {
        const { c, fx } = await started();
        fx.pause();
        await running(fx, false);
        t.check(await still(c), 'pause(): the picture stands still');
        fx.resume();
        await running(fx, true);
        await moving(c);
        fx.destroy();
    },

    async 'pointer'(t) {
        const { c, fx } = await started({
            overrides: { count: 600 },
            pointer: { mode: 'repel', radius: 150, strength: 60 },
        }, 600, 400, 200, 100);
        // How full the box round the pointer is, against the whole canvas, over 30
        // pictures that are not blank. Measured once, never repeated until it fits:
        // the field is thin, and now and then the box empties by chance.
        const density = async () => {
            const end = performance.now() + cfg.move;
            let box = 0;
            let all = 0;
            for (let n = 0; n < 30;) {
                const whole = (await snap(c)).share;
                if (whole > 0) {
                    all += whole;
                    box += (await snap(c, [250, 150, 100, 100])).share;
                    n++;
                } else if (performance.now() > end) throw new Error('blank for ' + cfg.move + ' ms');
                await sleep(30);
            }
            return box / all;
        };
        const before = await density();
        let after;
        let k = 0;
        const timer = setInterval(() => window.dispatchEvent(new PointerEvent('pointermove', {
            clientX: 500 + (k++ & 1), clientY: 300, pointerType: 'mouse',
        })), 16);
        try {
            await sleep(1000);
            await moving(c);
            after = await density();
        } finally {
            clearInterval(timer);
        }
        const what = `box against canvas ${before.toFixed(2)} -> ${after.toFixed(2)}`;
        t.note(what);
        t.check(before > 0.3 && after < 0.1, 'particles pushed away: ' + what);
        t.check(P.posts.includes('afx:pointer'), 'pointer messages are posted');
        fx.setPointer({ mode: 'off' });
        t.check(!t.newListeners().some((x) => x.includes('pointer')), 'mode off takes the listeners off');
        fx.destroy();
    },

    async 'theme and config'(t) {
        const { c, fx } = await started();
        fx.setTheme('Fire');
        let s = await state(fx);
        t.check(s.theme === 'Fire' && fx.theme === 'Fire', 'theme ' + s.theme);
        await moving(c);
        fx.updateConfig({ count: 33 });
        s = await state(fx);
        t.check(s.count === 33 && s.config.count === 33, 'count ' + s.count);
        t.check(s.spriteCache && s.spriteCache.sprites > 0, 'sprite cache ' + JSON.stringify(s.spriteCache));
        const many = await within('50 state() calls did not end',
            Promise.all(Array.from({ length: 50 }, () => fx.state())));
        t.check(many.every((x) => x.theme === 'Fire' && x.count === 33), '50 state() calls at once');
        fx.destroy();
    },

    async 'reduced motion'(t) {
        const { fx } = await started();
        t.check((await state(fx)).reducedMotion === false, 'not reduced at first');
        await __host('motion', 'reduce');
        await until('reducedMotion', async () => (await state(fx)).reducedMotion === true);
        t.check(true, 'reduced motion reaches the worker');
        await __host('motion', 'no-preference');
        await until('reducedMotion off', async () => (await state(fx)).reducedMotion === false);
        t.check(true, 'and goes away again');
        fx.destroy();
    },

    async 'build again on a new canvas'(t) {
        const first = await started();
        first.fx.destroy();
        first.fx.destroy();
        t.check(first.fx.destroyed === true, 'destroyed');
        const last = await state(first.fx);
        t.check(last && last.theme === 'Snow', 'state() after destroy() gives the last snapshot');
        first.c.remove();
        for (let i = 0; i < 3; i++) {
            const next = await started({ theme: 'Fire' });
            next.fx.destroy();
            next.c.remove();
        }
        t.check(P.made === 4, 'Workers made: ' + P.made);
    },

    async 'two at once'(t) {
        const a = await started({}, 600, 400);
        const b = await started({ theme: 'Fire' }, 300, 200, 620);
        a.fx.destroy();
        await sleep(100);
        await moving(b.c);
        t.check((await state(b.fx)).theme === 'Fire', 'the other one goes on');
        b.fx.destroy();
    },

    async 'destroy with state() in flight'(t) {
        const { fx } = await started();
        const pending = fx.state().then(() => 'a value', (e) => 'rejected: ' + e.message);
        fx.destroy();
        const end = await within('state() in flight did not end', pending);
        t.note('state() in flight at destroy(): ' + end);
        t.check(true, 'it ends');
    },

    async 'state() before ready'(t) {
        const c = canvas();
        const fx = make(c, options());
        const early = await within('state() before ready did not end', fx.state());
        t.check(early === null, 'state() before ready is null');
        await ready(fx);
        t.check((await state(fx)).count === 200, 'state() after it');
        await moving(c);
        fx.destroy();
    },
};

/* ---- one row in one page ---- */

export async function run(name, config) {
    cfg = config;
    P = globalThis.__probe;
    waits = [];
    const problems = [];
    const notes = [];
    const expected = [];
    let checks = 0;
    let before = null;
    const t = {
        check(ok, what) { checks++; if (!ok) problems.push(what); },
        note(what) { notes.push(what); },
        expect(re) { expected.push(re); },
        newListeners: () => [...P.listeners].filter((x) => !before.listeners.has(x)),
    };

    try {
        make = (await import(cfg.base + 'AmbientFXWorker.js')).createAmbientFXWorker;
        before = { listeners: new Set(P.listeners), observers: P.observers.size };
        if (devicePixelRatio !== cfg.dpr) throw new Error('pixel ratio is ' + devicePixelRatio);
        await ROWS[name](t);
    } catch (error) {
        problems.push(describe(error));
    }

    // Nothing of the consumer may be left, whatever the row did.
    if (before) {
        await sleep(100);
        if (P.made !== P.ended) problems.push(`left: Workers terminated ${P.ended} of ${P.made}`);
        if (P.urls.size) problems.push('left: ' + P.urls.size + ' Blob URL(s)');
        if (t.newListeners().length) problems.push('left: listeners ' + t.newListeners().join(' '));
        if (P.observers.size !== before.observers) problems.push('left: a ResizeObserver');
    }
    problems.push(...P.errors.filter((e) => !expected.some((re) => re.test(e))).map((e) => 'page: ' + e));

    return { checks, problems, notes, waits, expected: expected.map((re) => [re.source, re.flags]) };
}
