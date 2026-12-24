// The thread side of test/_helpers/thread-worker.mjs: the few worker globals the
// lite-worker runtime and the worker body use, then the Blob's own text run as a
// module. Every error in here is reported to the main side, never swallowed.

import { parentPort } from 'node:worker_threads';

const fault = (kind, e) => parentPort.postMessage({
    k: 'fault', kind, message: String((e && e.stack) || e),
});
process.on('uncaughtException', (e) => fault('uncaught', e));
process.on('unhandledRejection', (e) => fault('rejection', e));

class Ctx2D {
    constructor() { this.globalAlpha = 1; this.fillStyle = '#000'; this.globalCompositeOperation = 'source-over'; }
    setTransform() {} clearRect() {} fillRect() {} beginPath() {} arc() {} fill() {} drawImage() {}
    createRadialGradient() { return { addColorStop() {} }; }
    createLinearGradient() { return { addColorStop() {} }; }
}
class OffscreenCanvasShim {
    constructor(w, h) { this._w = w; this._h = h; this._c = null; this._report = false; }
    get width() { return this._w; }
    set width(v) { this._w = v; this._tell(); }
    get height() { return this._h; }
    set height(v) { this._h = v; this._tell(); }
    _tell() { if (this._report) parentPort.postMessage({ k: 'size', width: this._w, height: this._h }); }
    getContext(kind) { if (kind !== '2d') return null; return this._c || (this._c = new Ctx2D()); }
}

globalThis.self = globalThis;
globalThis.OffscreenCanvas = OffscreenCanvasShim;
globalThis.postMessage = (data, transfer) => parentPort.postMessage({ k: 'm', data }, transfer || []);
let closed = false;
globalThis.close = () => {
    closed = true;
    parentPort.postMessage({ k: 'closed' });
    setImmediate(() => process.exit(0));
};
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const queue = [];
let loaded = false;

function deliver(data) {
    if (closed) return;
    const d = data && data.d;
    if (d && d.canvas && d.canvas.marker === 'canvas') {
        const c = new OffscreenCanvasShim(d.canvas.width, d.canvas.height);
        c._report = true;
        c._tell();
        d.canvas = c;
    }
    try { globalThis.onmessage({ data }); } catch (e) { fault('uncaught', e); }
}

parentPort.on('message', async (m) => {
    if (m.k === 'm') {
        if (loaded) deliver(m.data); else queue.push(m.data);
        return;
    }
    try {
        await import('data:text/javascript,' + encodeURIComponent(m.source));
        if (typeof globalThis.onmessage !== 'function') throw new Error('rig: the script set no self.onmessage');
    } catch (e) { fault('load', e); return; }
    loaded = true;
    for (const data of queue.splice(0)) deliver(data);
});
