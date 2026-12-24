// Part of test/browser.mjs. A classic script that runs before any module of the
// page. It counts what a consumer could leave behind: Workers, Blob URLs,
// listeners, ResizeObservers. It also records what is posted to a Worker and
// every error the page sees.
(() => {
    const P = globalThis.__probe = {
        made: 0,
        ended: 0,
        urls: new Set(),
        listeners: new Set(),
        observers: new Set(),
        posts: [],
        initOptionKeys: [],
        errors: [],
    };

    const RealWorker = globalThis.Worker;
    globalThis.Worker = class Worker extends RealWorker {
        constructor(url, options) {
            super(url, options);
            P.made++;
            this.__alive = true;
            // An "error" message of the worker is an error of the page unless the row expects it.
            add.call(this, 'message', (e) => {
                if (e.data && e.data.t === 'error') {
                    P.errors.push('worker handler: ' + (e.data.d && e.data.d.message));
                }
            });
        }

        terminate() {
            if (this.__alive) { this.__alive = false; P.ended++; }
            super.terminate();
        }

        postMessage(message, transfer) {
            super.postMessage(message, transfer);
            // Recorded after the call: a message that throws was never posted.
            if (message && typeof message.t === 'string') {
                P.posts.push(message.t);
                if (message.t === 'afx:init') {
                    P.initOptionKeys = Object.keys((message.d && message.d.options) || {});
                }
            }
        }
    };

    const createURL = URL.createObjectURL;
    const revokeURL = URL.revokeObjectURL;
    URL.createObjectURL = function (blob) {
        const url = createURL.call(URL, blob);
        P.urls.add(url);
        return url;
    };
    URL.revokeObjectURL = function (url) {
        P.urls.delete(url);
        return revokeURL.call(URL, url);
    };

    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    const ids = new WeakMap();
    let nextId = 0;
    const idOf = (fn) => {
        if (!ids.has(fn)) ids.set(fn, ++nextId);
        return ids.get(fn);
    };
    const nameOf = (target) => {
        if (target === window || target == null) return 'window';
        if (target === document) return 'document';
        if (target instanceof HTMLCanvasElement) return 'canvas';
        if (target instanceof MediaQueryList) return 'media';
        return null;
    };
    EventTarget.prototype.addEventListener = function (type, fn, options) {
        const name = nameOf(this);
        if (name && fn) P.listeners.add(name + ':' + type + ':' + idOf(fn));
        return add.call(this ?? window, type, fn, options);
    };
    EventTarget.prototype.removeEventListener = function (type, fn, options) {
        const name = nameOf(this);
        if (name && fn) P.listeners.delete(name + ':' + type + ':' + idOf(fn));
        return remove.call(this ?? window, type, fn, options);
    };

    const RealObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class extends RealObserver {
        observe(element, options) { P.observers.add(this); super.observe(element, options); }
        disconnect() { P.observers.delete(this); super.disconnect(); }
    };

    add.call(window, 'error', (e) => P.errors.push('error: ' + (e.message || e)));
    add.call(window, 'unhandledrejection', (e) => {
        P.errors.push('unhandledrejection: ' + ((e.reason && e.reason.message) || e.reason));
    });
})();
