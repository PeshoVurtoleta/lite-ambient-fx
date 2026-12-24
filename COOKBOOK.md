# COOKBOOK

Recipes for `@zakkster/lite-ambient-fx`. Each is standalone, copy-paste-friendly,
and small enough to reason about at a glance.

Contents:

1. [Basic mount](#1-basic-mount)
2. [Switch themes](#2-switch-themes)
3. [Tweak a shipped theme without re-registering](#3-tweak-a-shipped-theme-without-re-registering)
4. [Register a custom theme](#4-register-a-custom-theme)
5. [Day/night cycle via `lerpTheme`](#5-daynight-cycle-via-lerptheme)
6. [Palette from `lite-hueforge`](#6-palette-from-lite-hueforge)
7. [Frame-budget auto-degrade](#7-frame-budget-auto-degrade)
8. [Pointer reactivity](#8-pointer-reactivity)
9. [Reduced-motion opt-out](#9-reduced-motion-opt-out)
10. [Layer two atmospheres](#10-layer-two-atmospheres)
11. [React integration](#11-react-integration)
12. [Vue 3 integration](#12-vue-3-integration)
13. [Custom behavior](#13-custom-behavior)
14. [Sprite-cache maintenance](#14-sprite-cache-maintenance)

---

## 1. Basic mount

The smallest working example. `createAmbientFX` mounts on any 2D-context canvas,
positions itself as a full-viewport atmosphere via CSS, and starts rendering
immediately.

```html
<canvas id="fx" style="position:fixed;inset:0;z-index:-1;"></canvas>
<script type="module">
    import { createAmbientFX } from '@zakkster/lite-ambient-fx';
    const fx = createAmbientFX(document.getElementById('fx'), { theme: 'Fire' });
    // fx.destroy() when you're done.
</script>
```

The canvas needs a physical size before mount. The instance handles DPR,
`ResizeObserver`, and `visibilitychange` internally.

---

## 2. Switch themes

Themes are just data; `setTheme` replaces the effective config and rebuilds the
sprite cache for the new palette. Live-tunable.

```js
fx.setTheme('Aurora');       // one of the 17 built-ins
fx.setTheme('Bioluminescence');
fx.setTheme('Sakura');
```

If the theme name isn't in the registry, `setTheme` throws `RangeError`. Guard
with `Object.hasOwn(THEMES, name)` if you're taking user input.

---

## 3. Tweak a shipped theme without re-registering

`updateConfig` merges a partial into the current baseConfig; unspecified fields
stay put. Reduced-motion state is preserved.

```js
fx.updateConfig({
    count: 500,             // heavier atmosphere
    wind:  { x: 0.4, y: -0.6 },
    turbulence: 0.8,
});
```

For pointer, use `setPointer` -- it's its own field.

---

## 4. Register a custom theme

`registerTheme(name, config, meta?)` appends to both `THEMES` and `THEME_META`,
so any UI built against `THEME_META` (a theme picker, a HUD) picks up the new
entry without a code change.

```js
import { registerTheme, validateConfig } from '@zakkster/lite-ambient-fx';

registerTheme('Rust', {
    behavior: 'EMBER',
    colors: ['#a44e2a', '#c8722d', '#e0a05a'],
    spark: '#ffe7b0',
    count: 220,
    wind:  { x: -0.08, y: -0.35 },
    decay: 0.004, speed: 1.4, size: 5, alpha: 0.9, turbulence: 0.4,
}, { name: 'Rust', icon: 'ember', behavior: 'EMBER' });

fx.setTheme('Rust');
```

`validateConfig` runs automatically inside `registerTheme`; malformed configs
throw before they can pollute the registry.

---

## 5. Day/night cycle via `lerpTheme`

`lerpTheme` interpolates two configs in OKLCH (perceptually smooth colors) and
lerps scalars/wind linearly. With an `out` scratch, the palette-slot hex strings
are the only per-call allocations.

```js
import { THEMES, lerpTheme } from '@zakkster/lite-ambient-fx';

const scratch = { colors: [], wind: { x: 0, y: 0 } };

let t = 0;
function step() {
    t = (t + 0.001) % 1;                    // 0 -> 1 -> 0 -> ...
    // cosine ping-pong so the endpoints hold briefly
    const s = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
    fx.updateConfig(lerpTheme(THEMES.Night, THEMES.Cosmic, s, scratch));
    requestAnimationFrame(step);
}
requestAnimationFrame(step);
```

Recommended cadence: drive at ~10 Hz for smooth-looking transitions. Full-RAF
works too but produces more unique hex strings, so the sprite cache warms up
larger.

---

## 6. Palette from `lite-hueforge`

`colorsFromPalette` duck-types the shape hueforge scales emit; no runtime import
of hueforge is needed. Ship whatever your designer produces.

```js
import { createScale } from '@zakkster/lite-hueforge';
import { colorsFromPalette } from '@zakkster/lite-ambient-fx';

const primary = createScale({
    name: 'primary',
    base: { l: 0.55, c: 0.22, h: 268 },
    curve: 'ease-in-out-quad',
});

fx.updateConfig({ colors: colorsFromPalette(primary.steps()) });
```

Accepted stop shapes: hex strings, `{l,c,h}` OKLCH triples (hueforge scale
steps), `{color: '#hex'}` wrappers, `[position, ...]` CSS-style tuples. Empty
array is allowed and produces an empty result -- guard your call sites.

---

## 7. Frame-budget auto-degrade

The v1.4.0 headline. Under load, `count` steps down; when frames recover, it
steps back up toward the base. Both the ceiling and the current effective count
are readable live.

```js
const fx = createAmbientFX(canvas, {
    theme: 'Aurora',
    frameBudget: {
        targetMs: 20,        // p90 above 20 ms -> degrade
        restoreMs: 14,       // p90 below 14 ms -> restore (defaults to targetMs * 0.7)
        cooldown: 60,        // frames between adjustments
        stepFrac: 0.10,      // each step = 10% of baseCount
        minCount: 20,        // floor -- never drop below
        onDegrade: (e) => {
            console.log(e.reason, e.from, '->', e.to, '(p90', e.p90.toFixed(1), 'ms)');
        },
    },
});

// Live introspection:
const b = fx.frameBudget;    // FrameBudget | null
b.currentCount;              // what's actually rendering
b.baseCount;                 // what would render at 100%
b.windowFilled;              // true once the 32-sample window is full
```

`fx.setFrameBudget(spec)` swaps the policy live -- pass `null` or `false` to
disable, `true` to re-enable with defaults, or a fresh options object.

Compatible with reduced-motion. The ceiling is `cfg.count` (post-reduced-motion),
so restore never blows through the accessibility floor.

---

## 8. Pointer reactivity

Attract or repel particles from the pointer position with a soft radius falloff.
Costs one distance check per particle per frame; the shipped presets tune it
so an atmosphere with ~300 particles pays for the interaction and stays smooth.

```js
fx.setPointer({ mode: 'attract', radius: 240, strength: 14 });

// Live-tune while the mouse is warm:
window.addEventListener('keydown', (e) => {
    if (e.key === 'a') fx.setPointer({ mode: 'attract' });
    if (e.key === 'r') fx.setPointer({ mode: 'repel' });
    if (e.key === 'o') fx.setPointer({ mode: 'off' });
});
```

`mode: 'off'` detaches the pointer listener entirely -- no cost when unused.

---

## 9. Reduced-motion opt-out

`prefers-reduced-motion` is honored by default: the effective `count`/`speed`/
`turbulence` are quietly degraded when the user has the OS toggle on. You can
opt out of the auto-degrade if you know your atmosphere is already gentle
enough.

```js
const fx = createAmbientFX(canvas, {
    theme: 'Fireflies',
    reducedMotion: false,    // default true; set false to opt out of auto-degrade
});
```

Read the effective state via `fx.reducedMotion` (boolean, live). The
transformation itself is exposed as `degradeForReducedMotion(cfg) -> cfg` for
custom rendering surfaces.

---

## 10. Layer two atmospheres

Two canvases stacked, two instances. Both handle their own DPR + resize.

```html
<canvas id="fxBack"  style="position:fixed;inset:0;z-index:-2;"></canvas>
<canvas id="fxFront" style="position:fixed;inset:0;z-index:-1;"></canvas>
```

```js
const back  = createAmbientFX(document.getElementById('fxBack'),  { theme: 'Cosmic' });
const front = createAmbientFX(document.getElementById('fxFront'), {
    theme: 'Fireflies',
    overrides: { count: 30, alpha: 0.6 },
});
```

Watch total particle count -- keep the front layer sparse and the back layer
rich. The two `RequestAnimationFrame` loops share the same rAF pool; there's no
extra scheduling cost.

---

## 11. React integration

Effect-based mount, cleanup in the return. The canvas ref stays across renders;
theme changes drive through `setTheme` inside a separate effect.

```jsx
import { useEffect, useRef } from 'react';
import { createAmbientFX } from '@zakkster/lite-ambient-fx';

export function Atmosphere({ theme = 'Fire', frameBudget = true }) {
    const canvasRef = useRef(null);
    const instanceRef = useRef(null);

    useEffect(() => {
        instanceRef.current = createAmbientFX(canvasRef.current, {
            theme,
            frameBudget,
        });
        return () => instanceRef.current.destroy();
    }, []); // mount once

    useEffect(() => {
        instanceRef.current?.setTheme(theme);
    }, [theme]);

    return (
        <canvas
            ref={canvasRef}
            style={{ position: 'fixed', inset: 0, zIndex: -1 }}
        />
    );
}
```

Do NOT put `theme` in the mount effect's dependency array -- that would
re-instantiate the whole engine on every theme change, thrashing the sprite
cache.

---

## 12. Vue 3 integration

Same idea in Composition API shape. `onMounted` mounts, `onBeforeUnmount`
destroys, a `watch` on `props.theme` drives `setTheme`.

```vue
<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { createAmbientFX } from '@zakkster/lite-ambient-fx';

const props = defineProps({
    theme: { type: String, default: 'Fire' },
});

const canvas = ref(null);
let fx = null;

onMounted(() => {
    fx = createAmbientFX(canvas.value, { theme: props.theme, frameBudget: true });
});
onBeforeUnmount(() => { fx?.destroy(); });
watch(() => props.theme, (t) => { fx?.setTheme(t); });
</script>

<template>
    <canvas ref="canvas" style="position:fixed;inset:0;z-index:-1;" />
</template>
```

---

## 13. Custom behavior

The five built-in behaviors are enough for most atmospheres, but you can drop
in your own. A behavior is a `{spriteLogical, spawn, tick}` triple; the frame
context is shared and reusable.

```js
import { registerBehavior, registerTheme, sampleDepth } from '@zakkster/lite-ambient-fx';

registerBehavior('SPIRAL', {
    spriteLogical: 32,

    spawn(p, frame) {
        const cfg = frame.cfg;
        p.z = sampleDepth(cfg.depthBands);
        p.color = cfg.colors[(Math.random() * cfg.colors.length) | 0];
        p.spriteCanvas = frame.getSprite(p.color, 32);
        p.life = 0;
        p.x = frame.W * 0.5;
        p.y = frame.H * 0.5;
        p.size = (cfg.size + Math.random() * cfg.size) * p.z;
        p.angle = Math.random() * Math.PI * 2;
        p.radius = 0;
        p.decay = cfg.decay;
        p.maxAlpha = cfg.alpha * p.z;
    },

    tick(particles, ctx, frame) {
        const ds = frame.ds;
        const cfg = frame.cfg;
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            p.angle += 0.05 * cfg.speed * ds;
            p.radius += cfg.speed * ds;
            p.x = frame.W * 0.5 + Math.cos(p.angle) * p.radius;
            p.y = frame.H * 0.5 + Math.sin(p.angle) * p.radius;
            p.life += p.decay * ds;
            if (p.life >= 1 || p.radius > Math.max(frame.W, frame.H)) {
                frame.respawn(p, false);
                continue;
            }
            ctx.globalAlpha = p.maxAlpha * (1 - p.life);
            const half = p.size * 0.5;
            ctx.drawImage(p.spriteCanvas,
                (p.x - half) | 0, (p.y - half) | 0,
                p.size | 0, p.size | 0);
        }
    },
});

registerTheme('Vortex', {
    behavior: 'SPIRAL',
    colors: ['#00b4d8', '#0077b6', '#48cae4'],
    spark: '#caf0f8',
    count: 180,
    wind: { x: 0, y: 0 }, decay: 0.008, speed: 1.5, size: 6, alpha: 0.85, turbulence: 0.2,
});
```

The invariants: `spawn` populates every field of `p` you'll read in `tick`; the
frame context is pooled -- don't retain references to it or its fields past the
current call.

---

## 14. Sprite-cache maintenance

The sprite cache keys on `(color, physicalSize)`. Long-running interpolations
(`lerpTheme` over many colors) generate fresh hex strings and grow the cache
over time. It self-clears on DPR change and theme swap; for cases where you
want to release intermediate sprites explicitly:

```js
import { clearAmbientSpriteCache } from '@zakkster/lite-ambient-fx';

// Post-transition cleanup:
clearAmbientSpriteCache();

// Or targeted -- keep the current active colors, drop everything else:
clearAmbientSpriteCache(fx.config.colors);
```

Cost: next-frame re-rasterization for whatever colors are still needed, then
steady state. Practical rule: call after a wide OKLCH sweep, or on scene changes
you know are permanent.

---

## 15. Translate `@zakkster/lite-fx-pro` presets into ambient themes

`lite-fx-pro` ships burst presets (`count: N`, `rate: 0` -- one-shot bursts of
particles like `explosion.json`, `stardust.json`, `molten_gold.json`).
`lite-ambient-fx` renders **continuous** atmospheres. Direct 1:1 porting
doesn't work, but the *vibe* of many fx-pro presets translates cleanly.

The translation pattern below is what shipped six of v1.5.0's atmospheres.

### Field map

| fx-pro                          | ambient-fx                                  |
|---------------------------------|---------------------------------------------|
| `emission.count`                | scale to `count` (drop 5-10x -- continuous streams don't need burst density) |
| `emission.angle` (radians)      | `wind.y` sign (angle around -pi/2 -> upward) |
| `emission.spread`               | pick behavior: narrow spread + upward -> EMBER; full circle -> CHAOS |
| `physics.speed`, `speedVariance`| divide by ~60 -> ambient's `speed` (which is a per-16ms delta multiplier) |
| `physics.gravity`               | negative gravity -> upward `wind.y`; positive -> FALL behavior |
| `physics.drag`                  | folded into `decay` (higher drag -> lower decay) |
| `lifecycle.lifeTime`            | inverse of `decay` |
| `visuals.baseRadius`            | `size` (divide by ~2) |
| `visuals.colors` (OKLCH strings)| convert to hex, keep the 3-4 color chain |
| `visuals.blendMode`             | keep as-is on the ambient `blendMode` field (v1.5.0) |

### Behavior chooser

| fx-pro shape                                | ambient behavior |
|---------------------------------------------|------------------|
| angle = -pi/2, moderate spread, upward pull | `EMBER`          |
| angle = -pi/2, wide spread, downward gravity| `FALL`           |
| full spread (~2*pi), fast, short life       | `CHAOS`          |
| upward pull, long life, sine sway feel      | `FLOAT`          |
| slow, wide, breathing scale curve           | `MIST`           |

### Worked example: `molten_gold.json` -> `MoltenGold` theme

fx-pro preset:

```json
{
  "id": "molten_gold",
  "emission": { "count": 11, "angle": -1.5708, "spread": 1.88 },
  "physics":  { "speed": 115, "speedVariance": 65, "gravity": 600, "drag": 0.96 },
  "lifecycle":{ "lifeTime": 1.0, "lifeVariance": 0.4 },
  "visuals":  { "colors": ["oklch(0.97 0.05 60)", "oklch(0.82 0.2 70)", ...],
                "baseRadius": 12, "blendMode": "screen" }
}
```

Ambient theme:

```js
MoltenGold: {
    behavior:  'EMBER',                              // upward + narrow spread
    colors:    ['#f8ecc5', '#dfa956', '#a86f28', '#5c3d18'],   // OKLCH -> hex
    spark:     '#fff5d9',
    count:     200,                                  // continuous, so multiply
    wind:      { x: 0.0, y: -0.4 },                  // upward bias
    decay:     0.005,                                // ~ 1/lifeTime scaled
    speed:     1.8,                                  // ~ 115 / 60
    size:      6,                                    // ~ baseRadius / 2
    alpha:     0.85,
    turbulence:0.4,
    depthBands:3,
    blendMode: 'screen',                             // same as fx-pro
},
```

### When to skip the port

Presets that don't map well:

- **Pure bursts** (`explosion.json`, `fireball.json`, `crystal_shatter.json`,
  `sparkles.json`) -- one-shot flash-and-die. Ambient wants continuous life.
  Use fx-pro directly for these.
- **Presets already covered by shipped themes.** `sakura_petals.json` maps
  onto ambient's `Sakura` (v1.4.0); `firefly_swarm.json` onto `Fireflies`
  (v1.4.0); `smoke.json` fits in the `Frost`/`Sandstorm` territory.

If in doubt, mount both instances stacked and see which reads right in your
scene.

---

## 16. Life-based curves for alpha and size (v1.6.0)

Two optional fields on `AmbientConfig` sample a piecewise-linear curve at
`life` (0 -> 1) and multiply the behavior's alpha/size outputs.

```js
fx.updateConfig({
    // Fade in fast, hold, fade out slow.
    alphaCurve: [0, 1, 1, 0],       // 4-point
    // Grow from 60% to 140% of base size.
    sizeCurve:  [0.6, 1.4],
});
```

**Semantics.** `alphaCurve` is a MULTIPLIER on the behavior's built-in alpha
(so it compounds with the EMBER/FLOAT/FALL fade envelope, MIST breathing,
CHAOS flicker). `sizeCurve` is a MULTIPLIER on `p.size` at draw time.

If you want to REPLACE the built-in envelope entirely, set `alphaCurve` to
match, or set alpha values on the behavior via `updateConfig`. There is no
"disable built-in envelope" flag -- v1.6.0 keeps every existing rendering
byte-identical when curves are absent (backward compat).

### `sampleCurve` directly

```js
import { sampleCurve } from '@zakkster/lite-ambient-fx';

// Custom loop that samples a curve per frame:
const c = [0, 1, 0];
for (let i = 0; i < N; i++) {
    const life = i / N;
    const a = sampleCurve(c, life);
    // ...
}
```

Cost per sample: 5-10 arithmetic ops for 2- and 3-point curves; O(1) index
math for N-point. Zero allocations.

### fx-pro parity

The v1.5.0 themes distilled from `@zakkster/lite-fx-pro` presets shipped
without curves in v1.5.0 -- particles held fixed size across life. In v1.6.0
each theme carries the same curve its fx-pro parent had:

```js
// v1.5.0 (flat):
ShadowWisp: { size: 90, alpha: 0.5, ... }

// v1.6.0 (matches shadow_wisp.json):
ShadowWisp: {
    size: 90, alpha: 0.5, ...,
    sizeCurve:  [2.0, 7.5],           // wisps expand 2x -> 7.5x
    alphaCurve: [0.0, 0.8, 0.0],      // fade in / fade out
}
```

If you're translating a fresh fx-pro preset to an ambient theme (see
recipe 15), copy `visuals.scaleCurve` -> `sizeCurve` and `visuals.alphaCurve`
-> `alphaCurve` directly.

---

## 17. Worker mode / OffscreenCanvas (v1.7.0)

An ambient backdrop on an overlay host (a Twitch extension, a dashboard, an
editor chrome) competes with whatever the host is already doing on the main
thread. Worker mode moves the whole simulation and its rasterization off-thread
via `transferControlToOffscreen`, so a busy main thread no longer stutters the
atmosphere -- and the atmosphere no longer stutters the host.

This lives on a **separate export path**. The core file stays zero-dependency;
`@zakkster/lite-worker` is only pulled in if you import `/worker`.

```js
import { createAmbientFXWorker } from '@zakkster/lite-ambient-fx/worker';

let fx = null;
try {
    fx = createAmbientFXWorker(document.getElementById('fx'), {
        theme: 'Aurora',
        pointer: { mode: 'repel', radius: 240, strength: 14 },
        frameBudget: { targetMs: 20 },
        onWorkerError: (err) => console.warn(err.message),
    });
    await fx.ready;          // the effect has started
    fx.setTheme('Cosmic');
} catch (err) {
    if (fx) fx.destroy();    // the worker stays until you do this
    else console.warn(err.message);   // creation threw: onWorkerError is not called
}
```

`ready` rejects when the effect cannot start: an unknown theme, the core module
does not load, or CSP forbids workers. By then the canvas has been transferred to
the worker, so a retry needs a new canvas element. If you neither handle `ready`
nor give `onWorkerError`, such a failure is an unhandled rejection.

`onWorkerError` gets each fault once, including the one that rejected `ready`,
and later ones such as `setTheme('Nope')` on a running effect. After a failed
start, `state()` gives `null`. `destroy()` before the effect has loaded leaves
`ready` pending.

Commands you send before `ready` (`setTheme`, `updateConfig`, `setPointer`,
`setFrameBudget`, `pause`, `resume`) are kept and applied at the start. A bad one
goes to `onWorkerError` and does not stop the start.

Install the peer when you use this path:

```
npm i @zakkster/lite-worker
```

### What differs from the main-thread instance

The instance lives on another thread, so the synchronous getters serve the last
snapshot rather than live state:

```js
fx.count;                    // as of ready, or of the last state()
const snap = await fx.state();   // fresh read: theme, count, running,
                                 // reducedMotion, spawned, config, spriteCache
```

`setTheme`, `updateConfig`, `setPointer`, `setFrameBudget`, `pause`, `resume` and
`destroy` are there, and `setPointer` is partial as on the main thread. The
differences:

- A command is a message. A bad theme name or spec does not throw at the call;
  it reaches `onWorkerError`.
- Themes and behaviors you added on the page with `registerTheme` or
  `registerBehavior` do not exist in the worker.
- Options are copied to the worker, and a function cannot be copied:
  `frameBudget.onDegrade` throws `DataCloneError`, at creation and in
  `setFrameBudget()`.
- There is no `baseConfig`, `pointer` or `frameBudget` getter.
- `resume()` also ends a `canvasControl.pause()`.

### What the worker entry handles for you

- **Resize and DPR.** `adoptCanvas` forwards device-pixel size and dpr; the
  instance re-derives its backing store and rescales particle positions exactly
  as it does on the main thread.
- **Visibility.** A worker's `requestAnimationFrame` is *not* throttled by the
  host tab's visibility the way the main thread's is, so the worker pauses the
  instance explicitly when the tab hides and resumes it when it returns. An
  explicit `pause()` you called yourself is never undone by a visibility flip.
  Built in a hidden tab, or resumed with `resume()` in one, the effect waits
  until the tab is shown. With `lite-worker` before 1.6.0, `canvasControl.pause()`
  ends at the next tab switch, and `canvasControl.resume()` runs the effect also
  in a hidden tab.
- **Reduced motion.** `matchMedia` does not exist in a worker, so the main side
  watches `(prefers-reduced-motion: reduce)` and forwards flips. Degrade and
  restore behave identically to on-thread.
- **Pointer.** Pointer events cannot reach a worker. The main side forwards
  coordinates already relative to the canvas rect, coalesced to at most one
  message per frame and only when the position changed. Nothing is sent while
  `pointer.mode` is `'off'`.

### Fallback

Worker mode needs `Worker`, `OffscreenCanvas` and
`canvas.transferControlToOffscreen`. When any of those is missing,
`createAmbientFXWorker` returns a main-thread instance behind the same interface,
so you do not need two code paths:

```js
const fx = createAmbientFXWorker(canvas, { theme: 'Aurora' });
fx.mode;    // 'worker' or 'main'
```

Pass `fallback: false` to make an unsupported environment throw instead.

In fallback mode an effect that cannot start (an unknown theme) throws from
`createAmbientFXWorker` itself, `ready` resolves to `null`, and `onWorkerError`
is not called.

Check up front if you want to branch yourself:

```js
import { supportsWorkerMode } from '@zakkster/lite-ambient-fx/worker';
if (supportsWorkerMode(canvas)) { /* ... */ }
```

### Why the worker body imports the core

The worker body is serialized with `Function.prototype.toString()`, so it has to
be self-contained. Rather than duplicating the behaviors into the worker (which
would drift the moment a behavior changed), the body dynamically imports the
real `AmbientFX.js` by absolute URL. Off-thread rendering is the same code as
on-thread rendering by construction, and `test/15-worker_test.mjs` asserts it.

---

## 18. Wire the atmosphere into `@zakkster/lite-profiler`

An integration **recipe, not a dependency** -- ambient-fx stays zero-dep. This
is for consumers already running the profiler who want the atmosphere's cost and
churn on the same timeline as the rest of their frame.

Two things are worth counting: how many particles respawned this frame (churn
tracks how hard the field is working), and how large the sprite cache has grown
(the one structure that can drift upward over a long session).

```js
import { Profiler } from '@zakkster/lite-profiler';
import { createAmbientFX, ambientSpriteCacheStats } from '@zakkster/lite-ambient-fx';

// Phases and counters are registered once at construction -- dynamic
// registration would allocate.
const profiler = new Profiler(1024, ['ambient'], ['spawned', 'sprites']);

const hSpawned = profiler.counterHandle('spawned');
const hSprites = profiler.counterHandle('sprites');
const hAmbient = profiler.handle('ambient');

const fx = createAmbientFX(canvas, { theme: 'Aurora' });

// `spawned` is monotonic, so diff it per frame.
let lastSpawned = fx.spawned;

function frame() {
    profiler.beginFrame();

    profiler.beginAt(hAmbient);
    // ... your own work for this frame ...
    profiler.endAt(hAmbient);

    const spawned = fx.spawned;
    profiler.countAt(hSpawned, spawned - lastSpawned);
    lastSpawned = spawned;

    profiler.countAt(hSprites, ambientSpriteCacheStats().sprites);

    profiler.endFrame();
    requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

`ambientSpriteCacheStats()` returns `{ colors, sprites, retained }`. `retained`
is the one to watch across a long session: it counts colors still claimed by a
live instance, so it should track your palette size, not climb with the number
of theme swaps you have done.

Counters are deterministic and lower-is-better, so they gate exactly:

```js
import { assertNoRegression } from '@zakkster/lite-profiler';

assertNoRegression(baseline, candidate, {
    'counter.sprites.max': 0,       // an exact ceiling on cache growth
    'counter.spawned.avg': 0.10,    // churn may drift 10%
});
```

Note the ambient instance runs its own `requestAnimationFrame` loop, so the
`ambient` phase above measures *your* frame, not the atmosphere's tick. To time
the tick itself, register a custom behavior (recipe 13) and wrap its `tick` body
in `beginAt`/`endAt`.

In worker mode the counters live off-thread; read them from the snapshot instead:

```js
const snap = await fx.state();
profiler.countAt(hSprites, snap.spriteCache.sprites);
```
