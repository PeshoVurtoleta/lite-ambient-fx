// The worker entry in real browsers, on the real lite-worker. Run by hand: it is
// not part of `npm test`.
//
//   LW_PLAYWRIGHT=<playwright-core>/index.mjs node test/browser.mjs
//
// LW_PLAYWRIGHT      required: absolute path of playwright-core's index.mjs.
// LITE_WORKER_BUILDS paths of lite-worker's Worker.js, separated by ":"
//                    (";" on Windows).
//                    Default: the installed one. The version is read from the
//                    package.json beside each file.
// BROWSERS           default "chromium firefox".
// JOBS               pages at a time, default 3.
// ROW                a regular expression: run only these rows (for debugging;
//                    such a run never exits 0).
//
// Every row runs on every browser and every build. Then the controls: each one
// breaks something on purpose, and the named row must FAIL for the stated
// reason. Exit 0 only if every row ran, checked something and held, and every
// control failed.

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ROWS } from './_helpers/browser-rows.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const UNFIXED_COMMIT = '9f41f87b43f4ebcee35f452ca31c3364c3614c03';   // 1.8.0
const UNFIXED_SHA = '342a65cf';

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);
const read = (path) => readFileSync(path, 'utf8');

function stop(message) {
    console.error('FAIL ' + message);
    process.exit(1);
}

/* ---- what is under test ---- */

if (!process.env.LW_PLAYWRIGHT) {
    stop('LW_PLAYWRIGHT is not set. Give the absolute path of playwright-core/index.mjs.');
}
let playwright;
try {
    playwright = await import(pathToFileURL(resolve(process.env.LW_PLAYWRIGHT)).href);
} catch (error) {
    stop('LW_PLAYWRIGHT cannot be loaded: ' + error.message);
}

const installed = join(ROOT, 'node_modules', '@zakkster', 'lite-worker', 'Worker.js');
const buildPaths = process.env.LITE_WORKER_BUILDS
    ? process.env.LITE_WORKER_BUILDS.split(delimiter).filter(Boolean)
    : [installed].filter(existsSync);
if (buildPaths.length === 0) stop('no lite-worker build: install it or set LITE_WORKER_BUILDS.');

const builds = buildPaths.map((path) => {
    const full = resolve(path);
    let text;
    let version;
    try {
        text = read(full);
        const pkg = JSON.parse(read(join(dirname(full), 'package.json')));
        if (pkg.name !== '@zakkster/lite-worker') throw new Error('package.json names ' + pkg.name);
        version = pkg.version;
    } catch (error) {
        stop('lite-worker build ' + path + ': ' + error.message);
    }
    const [major, minor] = version.split('.').map(Number);
    if (major !== 1 || !(minor >= 2)) stop('lite-worker ' + version + ' is outside ^1.2.0');
    // 1.6.0 and later keep a canvasControl.pause() over a tab switch.
    return { label: 'lw' + version, text, holds: minor >= 6, sha: sha(text) };
});

const source = {
    worker: read(join(ROOT, 'AmbientFXWorker.js')),
    core: read(join(ROOT, 'AmbientFX.js')),
};

let unfixed;
try {
    unfixed = execFileSync('git', ['-C', ROOT, 'show', UNFIXED_COMMIT + ':AmbientFXWorker.js'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (error) {
    stop('the unfixed file ' + UNFIXED_COMMIT + ':AmbientFXWorker.js was not found (it needs this repository with its full history): ' + error.message);
}
if (sha(unfixed) !== UNFIXED_SHA) stop('the unfixed file has sha ' + sha(unfixed) + ', expected ' + UNFIXED_SHA);

console.log('AmbientFXWorker.js ' + sha(source.worker) + ', AmbientFX.js ' + sha(source.core)
    + ', unfixed ' + sha(unfixed));
for (const b of builds) console.log('build ' + b.label + ' ' + b.sha);

/* ---- the plan ---- */

const ratiosOf = (row) => (['draw', 'resize', 'pointer'].includes(row) ? [1, 2] : [1]);
const only = process.env.ROW ? new RegExp(process.env.ROW) : null;
const rowNames = Object.keys(ROWS).filter((name) => !only || only.test(name));

/** `text` with `find` (a string, found exactly once) replaced, or a reason why not. */
function splice(text, find, put, what) {
    const count = text.split(find).length - 1;
    if (count !== 1) return { broken: what + ': control text found ' + count + ' times: ' + find };
    return { text: text.split(find).join(put) };
}

// Controls on the unfixed file: [row, reason, which builds].
const OLD = [
    ['good run (B1)', /DataCloneError|could not be cloned/],
    ['commands before ready (B2)', /got true Snow 200/],
    ['bad theme after ready (B5)', /DataCloneError|could not be cloned/],
    ['unknown theme: the start fails (B6)', /ready never settled/],
    ['core blocked for the worker (B6)', /ready never settled/],
    ['workers forbidden by CSP (B8)', /ready never settled/],
    ['unhandled rejection only without onWorkerError (B9)', /^0 unhandled rejection\(s\) without/],
    ['DataCloneError at create (B10)', /terminated 0 of 1/],
    ['canvas that has a context (B10)', /terminated 0 of 1/],
    ['built in a hidden tab (B11)', /no running === false/],
    ['resume() in a hidden tab (B12)', /no running === false/],
    // With lite-worker 1.2.0 the unfixed file does this one right.
    ['canvasControl.pause(), then fx.resume() (B13a)', /no running === true/, (b) => b.holds],
    ['canvasControl.pause() while the core loads (B13b)', /no running === false/],
    ['fx.resume() in a hidden tab under canvasControl.pause() (B13d)', /no running === false/],
    ['setPointer() after destroy() binds nothing (B24)', /listeners bound after destroy\(\): 4/],
    ['setPointer() without a mode (B25)', /after setPointer\(\{radius: 50\}\): no afx:pointer/],
];

// One splice per fix: the fix is cut out of the final source, and the row that
// covers it must fail.
//   fix    the fix that is taken out
//   file   'worker' (AmbientFXWorker.js), 'core' or 'engine'
//   edits  [find, put] pairs; every `find` must occur exactly once
//   row    a name of ROWS; reason: a RegExp one of its problems must match
//   when   (build) => boolean, for a fault that only some builds can show
const onHolds = (build) => build.holds;       // lite-worker 1.6.0 and later
const onOld = (build) => !build.holds;

// The visibility listener registered after the core has loaded, not at the canvas.
const LATE_VISIBILITY = [
    ['        control.onVisibility(show);\n        show(control.visible);\n', ''],
    ['            proxy = makeCanvasProxy(ctl.canvas, ctl);\n',
        '            ctl.onVisibility(show);\n            proxy = makeCanvasProxy(ctl.canvas, ctl);\n'],
];
const RESUME_SHOW = '        show(!hidden);\n';

const SPLICES = [
    {
        fix: 'A0 resume() ends a canvasControl.pause()',
        file: 'worker',
        edits: [['            canvasCtl.resume();\n', '']],
        row: 'canvasControl.pause(), then fx.resume() (B13a)',
        reason: /no running === true/,
        when: onHolds,
    },
    {
        fix: 'A3 built hidden (listener at the canvas)',
        file: 'worker',
        edits: LATE_VISIBILITY,
        row: 'built in a hidden tab (B11)',
        reason: /no running === false/,
    },
    {
        fix: 'A0b pause while loading (listener at the canvas)',
        file: 'worker',
        edits: LATE_VISIBILITY,
        row: 'canvasControl.pause() while the core loads (B13b)',
        reason: /no running === false/,
    },
    {
        fix: 'A1 onWorkerError is not posted',
        file: 'worker',
        edits: [['maxDpr = 2, onWorkerError, ...rest } = options;',
            'maxDpr = 2, ...rest } = options;\n    const onWorkerError = rest.onWorkerError;']],
        row: 'good run (B1)',
        reason: /DataCloneError|could not be cloned/,
    },
    ...['DataCloneError at create (B10)', 'canvas that has a context (B10)'].map((row) => ({
        fix: 'A1b no Worker left by a throw',
        file: 'worker',
        edits: [['        handle.destroy();   // the caller gets no instance to destroy\n', '']],
        row,
        reason: /terminated 0 of 1/,
    })),
    {
        fix: 'A2 afx:failed',
        file: 'worker',
        edits: [["        handle.on('afx:failed', (d) => { onFault(toError(d), true); });\n", '']],
        row: 'unknown theme: the start fails (B6)',
        reason: /ready never settled/,
    },
    {
        fix: "A2 handle.on('error')",
        file: 'worker',
        edits: [["        handle.on('error', (e) => {\n"
            + '            if (e instanceof Error) onFault(e, true);\n'
            + '            else onFault(toError(e), false);\n'
            + '        });\n', '']],
        row: 'workers forbidden by CSP (B8)',
        reason: /ready never settled/,
    },
    {
        fix: 'A5 commands before ready are kept',
        file: 'worker',
        edits: [['        else if (early !== null) early.push([name, d]);\n', '']],
        row: 'commands before ready (B2)',
        // pause() is not queued, so only the theme and the count are lost.
        reason: /got false Snow 200/,
    },
    {
        // 1.6 keeps the tab state itself; only 1.2 says "visible" in a hidden tab.
        fix: 'A6 resume() in a hidden tab',
        file: 'worker',
        edits: [[RESUME_SHOW, '']],
        row: 'resume() in a hidden tab (B12)',
        reason: /no running === false/,
        when: onOld,
    },
    {
        fix: 'E1 resume() says "shown" too',
        file: 'worker',
        edits: [[RESUME_SHOW, '        if (hidden) show(false);\n']],
        row: 'resume() after canvasControl.dispose() (B23)',
        reason: /no running === true/,
        when: onHolds,
    },
    {
        fix: 'A7 a { message } error is reported',
        file: 'worker',
        edits: [['            else onFault(toError(e), false);\n', '']],
        row: 'bad theme after ready (B5)',
        reason: /no onWorkerError call/,
    },
    {
        fix: 'E2 no listeners after destroy()',
        file: 'worker',
        edits: [['pointerBound || destroyed || ', 'pointerBound || ']],
        row: 'setPointer() after destroy() binds nothing (B24)',
        reason: /listeners bound after destroy\(\): 4/,
    },
    {
        fix: 'E3 a spec without a mode keeps the mode',
        file: 'worker',
        edits: [['            trackPointer(spec);\n',
            "            if (spec && spec.mode && spec.mode !== 'off') bindPointer();\n"
            + '            else unbindPointer();\n']],
        row: 'setPointer() without a mode (B25)',
        reason: /after setPointer\(\{radius: 50\}\): no afx:pointer/,
    },
];

function controlsFor(build) {
    const list = [];
    const add = (kind, row, reason, change) => list.push({ kind, row, reason, ...change });

    for (const [row, reason, when] of OLD) {
        if (!when || when(build)) add('unfixed file', row, reason, { worker: unfixed });
    }

    // A dead engine: every row must notice it.
    const dead = 'export function defineWorker(moduleFn, options = {}) {';
    const engine = splice(build.text, dead + '\n', dead + ' throw new Error("DEAD ENGINE");\n', 'dead engine');
    for (const row of Object.keys(ROWS)) {
        add('dead engine', row, /DEAD ENGINE/, { engine: engine.text, broken: engine.broken });
    }

    const lost = splice(build.text, 'this.post("lw:canvas", {', 'this.post("lw:canvas-lost", {', 'lost canvas');
    for (const row of ['draw', 'two at once']) {
        add('canvas message lost', row, /ready never settled/, { engine: lost.text, broken: lost.broken });
    }

    const blank = splice(source.core, 'behavior.tick(particles, ctx, frame);', '', 'core that does not draw');
    for (const row of ['draw', 'two at once']) {
        add('core does not draw', row, /no moving picture .*\(0 pixels/, { core: blank.text, broken: blank.broken });
    }

    const deaf = splice(source.worker, "        fire(winListeners, 'pointermove', {", "        if (0) fire(winListeners, 'pointermove', {", 'worker that ignores the pointer');
    add('worker ignores the pointer', 'pointer', /particles pushed away/, { worker: deaf.text, broken: deaf.broken });

    for (const s of SPLICES) {
        if (s.when && !s.when(build)) continue;
        let text = { worker: source.worker, core: source.core, engine: build.text }[s.file];
        let broken;
        for (const [find, put] of s.edits) {
            const result = splice(text, find, put, s.fix);
            if (result.broken) { broken = result.broken; break; }
            text = result.text;
        }
        add('without ' + s.fix, s.row, s.reason, { [s.file]: text, broken });
    }
    return only ? list.filter((c) => only.test(c.row)) : list;
}

/* ---- the server: every page has its own copy of the three files ---- */

const pages = new Map();
let pageCount = 0;

const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const match = url.pathname.match(/^\/(\d+)\/(.*)$/);
    const page = match && pages.get(match[1]);
    let body = null;
    let type = 'text/javascript';
    const headers = { 'Cache-Control': 'no-store' };
    if (page) {
        const [, id, file] = match;
        if (file === '') {
            type = 'text/html';
            if (page.csp) headers['Content-Security-Policy'] = "worker-src 'none'";
            const imports = { '@zakkster/lite-worker': `/${id}/Worker.js` };
            body = '<!doctype html><meta charset="utf-8"><title>browser test</title>'
                + '<link rel="icon" href="data:,">'
                + `<script src="/${id}/probes.js"></script>`
                + `<script type="importmap">${JSON.stringify({ imports })}</script><body></body>`;
        } else if (file === 'probes.js') body = read(join(HERE, '_helpers', 'browser-probes.js'));
        else if (file === 'rows.js') body = read(join(HERE, '_helpers', 'browser-rows.js'));
        else if (file === 'Worker.js') body = page.engine;
        else if (file === 'AmbientFXWorker.js') body = page.worker;
        else if (file === 'AmbientFX.js' && !page.coreBlocked) body = page.core;
    }
    response.writeHead(body === null ? 404 : 200, { ...headers, 'Content-Type': type });
    response.end(body === null ? '' : body);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;

/** One row in a new browser context. */
async function runRow(browser, row, files, ratio, limit, move) {
    const id = String(++pageCount);
    const page = { csp: row.includes('CSP'), coreBlocked: false, ...files };
    pages.set(id, page);
    const context = await browser.newContext({ deviceScaleFactor: ratio, viewport: { width: 1000, height: 700 } });
    const errors = [];
    let result;
    let timer;
    try {
        const tab = await context.newPage();
        tab.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
        tab.on('crash', () => errors.push('the page crashed'));
        tab.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
        await tab.exposeFunction('__host', async (what, value) => {
            if (what === 'shot') {
                const [x, y, width, height] = value;
                const png = await tab.screenshot({ clip: { x, y, width, height }, scale: 'device' });
                return png.toString('base64');
            }
            if (what === 'motion') await tab.emulateMedia({ reducedMotion: value });
            if (what === 'blockCore') page.coreBlocked = true;
            return null;
        });
        await tab.goto(`${origin}/${id}/`);
        const config = { engineHolds: files.holds, dpr: ratio, limit, move, stalls: move > 3000, base: `/${id}/` };
        const tooLong = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('no end in 150 s')), 150000);
        });
        result = await Promise.race([
            tab.evaluate(async ([name, cfg]) => (await import(cfg.base + 'rows.js')).run(name, cfg), [row, config]),
            tooLong,
        ]);
        await new Promise((done) => setTimeout(done, 100));
        if (tab.workers().length) errors.push(tab.workers().length + ' worker(s) alive in the browser at the end');
    } catch (error) {
        result = { checks: 0, problems: [error.message.split('\n')[0]], notes: [], waits: [], expected: [] };
    } finally {
        clearTimeout(timer);
        await context.close();
        pages.delete(id);
    }
    const expected = result.expected.map(([pattern, flags]) => new RegExp(pattern, flags));
    result.problems.push(...errors.filter((e) => !expected.some((re) => re.test(e))));
    if (!result.checks && !result.problems.length) result.problems.push('checked nothing');
    return result;
}

/* ---- run ---- */

const browserNames = (process.env.BROWSERS || 'chromium firefox').split(/\s+/).filter(Boolean);
if (browserNames.length === 0) stop('BROWSERS is empty');
for (const name of browserNames) {
    if (!['chromium', 'firefox', 'webkit'].includes(name)) stop('unknown browser ' + name);
}

const count = { rows: 0, held: 0, controls: 0, failed: 0 };
const problems = [];
const startedAt = Date.now();
const seconds = () => ((Date.now() - startedAt) / 1000).toFixed(0);

async function withBrowser(name, work) {
    let browser;
    try {
        browser = await playwright[name].launch();
    } catch (error) {
        const line = 'FAIL browser ' + name + ' did not start: ' + error.message.split('\n')[0];
        problems.push(line);
        console.log(line);
        return;
    }
    try {
        await work(browser);
    } finally {
        await browser.close();
    }
}

const jobs = [];
for (const name of browserNames) {
    // In Firefox a picture may stand still for 10 s. No row is tried twice. Chromium
    // does not stall: there a late or a blank picture is a fault of ours.
    const move = name === 'firefox' ? 25000 : 3000;
    for (const build of builds) {
        jobs.push(() => withBrowser(name, async (browser) => {
            for (const row of rowNames) {
                for (const ratio of ratiosOf(row)) {
                    const files = { engine: build.text, holds: build.holds, ...source };
                    const r = await runRow(browser, row, files, ratio, 8000, move);
                    const tag = `${name} ${build.label} ${row}${ratio > 1 ? ' ratio ' + ratio : ''}`;
                    const ok = r.problems.length === 0;
                    count.rows++;
                    if (ok) count.held++;
                    else problems.push('row ' + tag);
                    console.log(`${ok ? 'ok  ' : 'FAIL'} ${tag} [${r.checks}]`
                        + (ok ? '' : ' :: ' + r.problems.join(' | '))
                        + (r.notes.length ? ' -- ' + r.notes.join('; ') : '')
                        + (r.waits.length ? ' -- waited ' + r.waits.join(', ') + ' ms for a moving picture' : ''));
                }
            }
        }));
        jobs.push(() => withBrowser(name, async (browser) => {
            for (const control of controlsFor(build)) {
                const tag = `${name} ${build.label} [${control.kind}] ${control.row}`;
                count.controls++;
                let verdict;
                let detail = '';
                if (control.broken || !ROWS[control.row]) {
                    verdict = 'FAIL control is broken';
                    detail = control.broken || 'no such row';
                } else {
                    const files = {
                        engine: control.engine ?? build.text,
                        worker: control.worker ?? source.worker,
                        core: control.core ?? source.core,
                        holds: build.holds,
                    };
                    // The full picture wait here too: a control must not fail because
                    // of the Firefox stall instead of its own reason.
                    const r = await runRow(browser, control.row, files, 1, 5000, move);
                    const hit = r.problems.find((x) => control.reason.test(x));
                    if (hit) verdict = 'ok   control fails';
                    else verdict = r.problems.length ? 'FAIL control fails for ANOTHER reason' : 'FAIL CONTROL PASSED';
                    detail = hit || r.problems.join(' | ');
                }
                if (verdict.startsWith('ok')) count.failed++;
                else problems.push('control ' + tag);
                console.log(`${verdict} ${tag} :: ${detail.slice(0, 220)}`);
            }
        }));
    }
}

let next = 0;
await Promise.all(Array.from({ length: Number(process.env.JOBS) || 3 }, async () => {
    while (next < jobs.length) await jobs[next++]();
}));
server.close();

const skipped = SPLICES.filter((s) => s.when && !builds.some(s.when));
if (skipped.length) console.log('no build given can show: ' + skipped.map((s) => s.fix).join('; '));
if (only) problems.push('ROW is set: a partial run');
if (count.rows === 0) problems.push('no row ran');

for (const p of problems) console.log('not held: ' + p);
console.log(`${problems.length ? 'FAILED' : 'ALL HELD'}: rows ${count.held} of ${count.rows} held, `
    + `controls ${count.failed} of ${count.controls} failed as they must, `
    + `${rowNames.length} rows x ${browserNames.join('+')} x ${builds.map((b) => b.label).join('+')}, `
    + `${SPLICES.length - skipped.length} of ${SPLICES.length} splices apply, node ${process.version}, ${seconds()} s`);
process.exit(problems.length ? 1 : 0);
