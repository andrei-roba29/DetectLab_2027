/*
 * test-zoom-fluid.js
 * ──────────────────────────────────────────────────────────────────────────
 * Guards the continuous zoom of the 2D (Leaflet) map — js/zoom-fluid.js.
 *
 * The bug it fixes: Leaflet's own scroll-wheel handler turns a burst of wheel
 * events into whole zoom levels (one 100 px notch was two levels) and plays a
 * 250 ms CSS animation for each step; while that animation runs every further
 * wheel event is dropped. A stream of notches was answered with a few big
 * steps and dead time in between — "it locks out on each zoom level". A touch
 * pinch was continuous but snapped to a whole level when the fingers lifted,
 * and the 250 ms animation of that snap made the next pinch be ignored.
 *
 * js/zoom-fluid.js replaces both handlers for maps created with `zoomSnap: 0`
 * (the DetectLab map): the wheel follows MapLibre's scroll-zoom curve and
 * eases towards the accumulated target, nothing is dropped, the point under
 * the cursor stays under the cursor, and a pinch settles where it ended.
 *
 * The real file is run against a minimal fake Leaflet and a fake clock, so
 * every frame of the gesture is deterministic.
 *
 * Run:  node test-zoom-fluid.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
    checks++;
    if (cond) {
        console.log('  \u2713 ' + name);
    } else {
        failures++;
        console.error('  \u2717 ' + name + (detail !== undefined ? ' — ' + detail : ''));
    }
}

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');

const src = read('js/zoom-fluid.js');
const indexHtml = read('index.html');
const swJs = read('sw.js');
const mapApp = read('js/map-app.js');
const hashSrc = read('js/leaflet-hash.js');

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Wiring
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[1] js/zoom-fluid.js is wired in the right place');

let parseError = null;
try {
    new vm.Script(src, { filename: 'js/zoom-fluid.js' });
} catch (err) {
    parseError = err;
}
check('js/zoom-fluid.js parses as a script', parseError === null,
    parseError ? parseError.message : '');

const iLeaflet = indexHtml.indexOf('<script src="js/leaflet.js">');
const iTilePerf = indexHtml.indexOf('<script src="js/tile-perf.js');
const iFluid = indexHtml.indexOf('<script src="js/zoom-fluid.js');
const iMapApp = indexHtml.indexOf('<script src="js/map-app.js');
check('index.html loads js/zoom-fluid.js', iFluid !== -1);
check('it is loaded after Leaflet and the tile governor',
    iLeaflet !== -1 && iTilePerf !== -1 && iFluid > iTilePerf);
check('it is loaded before map-app.js', iMapApp !== -1 && iFluid < iMapApp);
const zfVer = (indexHtml.match(/js\/zoom-fluid\.js\?v=([0-9a-z-]+)/) || [])[1];
check('it is cache-busted like the other scripts', !!zfVer, String(zfVer));
check('sw.js precaches the plain file', swJs.indexOf("'js/zoom-fluid.js'") !== -1);
check('sw.js precaches the exact versioned URL',
    !!zfVer && swJs.indexOf("'js/zoom-fluid.js?v=" + zfVer + "'") !== -1);
check('the DetectLab map is created with zoomSnap: 0', /zoomSnap:\s*0/.test(mapApp));
check('the hash keeps fractional zooms (parseFloat, not parseInt)',
    /var zoom = parseFloat\(args\[0\]\)/.test(hashSrc) && !/parseInt\(args\[0\]/.test(hashSrc));

/* ══════════════════════════════════════════════════════════════════════════
 * Harness — the real file against a minimal fake Leaflet and a fake clock
 * ═════════════════════════════════════════════════════════════════════════ */

function makeClock() {
    let t = 1000;
    let seq = 0;
    const timers = new Map();
    const frames = new Map();
    return {
        now: () => t,
        setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: t + (ms || 0), fn }); return id; },
        clearTimeout(id) { timers.delete(id); },
        raf(fn) { const id = ++seq; frames.set(id, fn); return id; },
        caf(id) { frames.delete(id); },
        pendingFrames: () => frames.size,
        // Advance time, running the timers that are due and one animation
        // frame every 16 ms.
        advance(ms) {
            const end = t + ms;
            for (let guard = 0; guard < 100000; guard++) {
                const nextFrame = Math.min(end, t + 16);
                let due = null;
                let dueId = 0;
                for (const [id, tm] of timers) {
                    if (tm.at <= nextFrame && (!due || tm.at < due.at)) { due = tm; dueId = id; }
                }
                if (due) {
                    t = Math.max(t, due.at);
                    timers.delete(dueId);
                    due.fn();
                    continue;
                }
                if (t >= end) { break; }
                if (frames.size) {
                    t = nextFrame;
                    const fns = Array.from(frames.values());
                    frames.clear();
                    fns.forEach((fn) => fn());
                    continue;
                }
                let next = Infinity;
                for (const tm of timers.values()) { next = Math.min(next, tm.at); }
                if (next < end) { t = next; continue; }
                break;
            }
            if (t < end) { t = end; }
        }
    };
}

function makeWorld(opts) {
    opts = opts || {};

    function Point(x, y) { this.x = x; this.y = y; }
    Point.prototype.add = function (p) { return new Point(this.x + p.x, this.y + p.y); };
    Point.prototype.subtract = function (p) { return new Point(this.x - p.x, this.y - p.y); };
    Point.prototype.multiplyBy = function (k) { return new Point(this.x * k, this.y * k); };
    Point.prototype.distanceTo = function (p) {
        return Math.sqrt(Math.pow(this.x - p.x, 2) + Math.pow(this.y - p.y, 2));
    };

    const clock = makeClock();
    const events = [];           // every map event, in order
    const times = [];            // the clock time of each of them
    const zoomData = [];         // the payload of every `zoom` event
    const size = new Point(1000, 600);
    const stats = { stockWheel: 0, stockRemove: 0, stockTouchEnd: 0, stopped: 0 };

    const map = {
        options: {
            zoomSnap: opts.zoomSnap === undefined ? 0 : opts.zoomSnap,
            scrollWheelZoom: true,
            zoomAnimation: true,                    // Leaflet's default
            maxBounds: null
        },
        _loaded: true,
        _animatingZoom: false,
        _zoom: 4,
        _center: { lat: 46, lng: 25 },
        minZoom: 2,
        maxZoom: 20,
        stopCalls: 0,
        animateCalls: 0,
        transitionEnds: 0,
        getZoom() { return this._zoom; },
        getCenter() { return this._center; },
        _limitZoom(z) { return Math.max(this.minZoom, Math.min(this.maxZoom, z)); },
        // A toy Mercator: enough for the "the point under the cursor stays
        // under the cursor" invariant to be a real check.
        project(latlng, z) {
            const s = Math.pow(2, z);
            return new Point(latlng.lng * s, -latlng.lat * s);
        },
        unproject(p, z) {
            const s = Math.pow(2, z);
            return { lat: -p.y / s, lng: p.x / s };
        },
        _pixelOrigin() {
            return this.project(this._center, this._zoom).subtract(size.multiplyBy(0.5));
        },
        latLngToLayerPoint(latlng) { return this.project(latlng, this._zoom); },
        containerPointToLayerPoint(p) { return p.add(this._pixelOrigin()); },
        containerPointToLatLng(p) { return this.unproject(this.containerPointToLayerPoint(p), this._zoom); },
        mouseEventToContainerPoint(e) { return new Point(e.clientX, e.clientY); },
        // Leaflet 1.9.4's own _move / _moveStart / _moveEnd.
        _move(center, zoom, data, supressEvent) {
            const zoomChanged = this._zoom !== zoom;
            this._zoom = zoom;
            this._center = center;
            if (!supressEvent) {
                if (zoomChanged || (data && data.pinch)) { this.fire('zoom', data); }
                this.fire('move', data);
            } else if (data && data.pinch) {
                this.fire('zoom', data);
            }
            return this;
        },
        _moveStart(zoomChanged, noMoveStart) {
            if (!noMoveStart) { this.fire('movestart'); }
            if (zoomChanged) { this.fire('zoomstart'); }
            return this;
        },
        _moveEnd(zoomChanged) {
            if (zoomChanged) { this.fire('zoomend'); }
            this.fire('moveend');
            return this;
        },
        _stop() { this.stopCalls++; return this; },
        _onZoomTransitionEnd() { this._animatingZoom = false; this.transitionEnds++; },
        _animateZoom() { this.animateCalls++; this._animatingZoom = true; },
        fire(name, data) {
            events.push(name);
            times.push(clock.now());
            if (name === 'zoom') { zoomData.push(data || {}); }
            return this;
        }
    };

    function ScrollWheelZoom() { this._map = map; }
    ScrollWheelZoom.prototype = {
        _delta: 0,
        _onWheelScroll() { stats.stockWheel++; },
        removeHooks() { stats.stockRemove++; }
    };
    function TouchZoom() { this._map = map; }
    TouchZoom.prototype = {
        _zooming: false,
        _moved: false,
        _onTouchEnd() { stats.stockTouchEnd++; map._animateZoom(); }
    };
    map.scrollWheelZoom = new ScrollWheelZoom();
    map.touchZoom = new TouchZoom();

    const L = {
        Map: { ScrollWheelZoom, TouchZoom },
        point: (x, y) => new Point(x, y),
        Util: {
            bind: (fn, ctx, ...args) => fn.bind(ctx, ...args),
            requestAnimFrame: (fn, ctx) => clock.raf(() => fn.call(ctx)),
            cancelAnimFrame: (id) => clock.caf(id)
        },
        DomEvent: {
            stop(e) { stats.stopped++; e.defaultPrevented = true; },
            off() {}
        }
    };

    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        L,
        document: {},
        performance: { now: clock.now },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
    };
    sandbox.window = sandbox;
    if (opts.knobs) { sandbox.DLZOOM = opts.knobs; }
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox, { filename: 'js/zoom-fluid.js' });

    function wheelEvt(deltaY, extra) {
        return Object.assign({
            deltaY, deltaMode: 0, altKey: false, ctrlKey: false, shiftKey: false,
            clientX: 300, clientY: 200
        }, extra || {});
    }
    const handler = map.scrollWheelZoom;
    const scroll = (deltaY, extra) => handler._onWheelScroll(wheelEvt(deltaY, extra));

    return { sandbox, L, map, clock, events, times, zoomData, stats, scroll, wheelEvt, handler, size, Point };
}

const count = (arr, name) => arr.filter((n) => n === name).length;
const sigmoidZoom = (delta, rate) => Math.log(2 / (1 + Math.exp(-Math.abs(delta * rate)))) / Math.LN2;
const near = (a, b, eps) => Math.abs(a - b) <= (eps === undefined ? 1e-9 : eps);

/* ══════════════════════════════════════════════════════════════════════════
 * 2. A stream of notches is ONE continuous gesture, and nothing is dropped
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[2] A stream of wheel notches is one continuous gesture');

const w = makeWorld();
const step = sigmoidZoom(100, 1 / 450);            // MapLibre's wheel rate

for (let i = 0; i < 6; i++) {
    w.scroll(-100);                                // scroll up = zoom in
    w.clock.advance(100);
    if (i === 2) {
        check('the app\'s "pinch" flag is up while the wheel drives the map',
            w.map.touchZoom._zooming === true);
        check('the gesture is still the same one after three notches',
            count(w.events, 'zoomstart') === 1);
    }
}
w.clock.advance(2000);

check('every notch was consumed (no event dropped mid-gesture)',
    near(w.map.getZoom(), 4 + 6 * step, 1e-9), w.map.getZoom() + ' vs ' + (4 + 6 * step));
check('the whole stream is ONE zoomstart / zoomend / moveend',
    count(w.events, 'zoomstart') === 1 && count(w.events, 'zoomend') === 1 &&
    count(w.events, 'moveend') === 1 && count(w.events, 'movestart') === 1,
    JSON.stringify(w.events.filter((n) => n !== 'zoom')));
check('the view moved through many intermediate zooms, not whole levels',
    count(w.events, 'zoom') > 20, String(count(w.events, 'zoom')));
check('no `move` event is fired per frame (only `zoom`)',
    count(w.events, 'move') === 1, String(count(w.events, 'move')));
check('the gesture ends with zoom, move, zoomend, moveend',
    w.events.slice(-4).join(',') === 'zoom,move,zoomend,moveend', w.events.slice(-4).join(','));
check('every per-frame `zoom` event is reported as a pinch (tile layers follow it)',
    w.zoomData.length > 20 && w.zoomData.slice(0, -1).every((d) => d.pinch === true));
check('the last `zoom` is the settled one (no pinch flag), as after a Leaflet pinch',
    w.zoomData[w.zoomData.length - 1].pinch === undefined);
check('Leaflet\'s own wheel handler was never used', w.stats.stockWheel === 0);
check('the wheel events are consumed (preventDefault)', w.stats.stopped === 6, String(w.stats.stopped));
check('the pinch flag is down again when the gesture ends',
    w.map.touchZoom._zooming === false);
check('no frame is left running after the gesture', w.clock.pendingFrames() === 0);

/* ══════════════════════════════════════════════════════════════════════════
 * 3. The point under the cursor stays under the cursor
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[3] The wheel zooms around the cursor');

const c = makeWorld();
const cursor = new c.Point(300, 200);
const before = c.map.containerPointToLatLng(cursor);
for (let i = 0; i < 5; i++) {
    c.scroll(i % 2 ? 100 : -100, { clientX: 300, clientY: 200 });
    c.clock.advance(80);
}
c.clock.advance(2000);
const after = c.map.containerPointToLatLng(cursor);
check('the geographic point under the cursor is unchanged',
    near(after.lat, before.lat, 1e-9) && near(after.lng, before.lng, 1e-9),
    JSON.stringify(before) + ' → ' + JSON.stringify(after));
check('the map did move (zoom and centre changed)',
    c.map.getZoom() !== 4 && (c.map.getCenter().lat !== 46 || c.map.getCenter().lng !== 25));

const centered = makeWorld();
centered.map.options.scrollWheelZoom = 'center';
for (let i = 0; i < 4; i++) {
    centered.scroll(-100, { clientX: 100, clientY: 100 });
    centered.clock.advance(80);
}
centered.clock.advance(2000);
check('scrollWheelZoom: "center" keeps the centre fixed',
    near(centered.map.getCenter().lat, 46, 1e-9) && near(centered.map.getCenter().lng, 25, 1e-9) &&
    centered.map.getZoom() > 4,
    JSON.stringify(centered.map.getCenter()) + ' @' + centered.map.getZoom());

/* ══════════════════════════════════════════════════════════════════════════
 * 4. The curve: mouse wheel vs trackpad, direction, limits, knobs
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[4] MapLibre\'s curve: wheel, trackpad, direction, limits');

const down = makeWorld();
down.scroll(100);                                  // scroll down = zoom out
down.clock.advance(2000);
check('scrolling down zooms out', near(down.map.getZoom(), 4 - step, 1e-9), String(down.map.getZoom()));

const pad = makeWorld();
const padStep = sigmoidZoom(2, 1 / 100);           // MapLibre's default (trackpad) rate
for (let i = 0; i < 20; i++) {
    pad.scroll(-2);                                // a trackpad sends many tiny deltas
    pad.clock.advance(16);
}
pad.clock.advance(2000);
check('small trackpad deltas use the 1/100 rate and add up',
    near(pad.map.getZoom(), 4 + 20 * padStep, 1e-9), pad.map.getZoom() + ' vs ' + (4 + 20 * padStep));

const tick = makeWorld();
const tickStep = sigmoidZoom(4.000244140625, 1 / 100);
for (let i = 0; i < 10; i++) {
    tick.scroll(-4.000244140625);                  // one macOS mouse-wheel tick
    tick.clock.advance(16);
}
tick.clock.advance(2000);
check('a macOS wheel tick is recognised as a wheel, at the default rate',
    near(tick.map.getZoom(), 4 + 10 * tickStep, 1e-9), tick.map.getZoom() + ' vs ' + (4 + 10 * tickStep));

const big = makeWorld();
for (let i = 0; i < 400; i++) {
    big.scroll(-100);
    big.clock.advance(5);
}
big.clock.advance(2000);
check('the target stops at the map\'s maximum zoom', big.map.getZoom() === 20, String(big.map.getZoom()));

const knob = makeWorld({ knobs: { wheelRate: 1 / 100 } });
knob.scroll(-100);
knob.clock.advance(2000);
check('window.DLZOOM.wheelRate tunes the curve live',
    near(knob.map.getZoom(), 4 + sigmoidZoom(100, 1 / 100), 1e-9), String(knob.map.getZoom()));

const eased = makeWorld();
eased.scroll(-100);
eased.clock.advance(40);                          // the first notch waits 40 ms to be classified
const tEvent = eased.clock.now();
eased.clock.advance(16);
const z16 = eased.map.getZoom();
eased.clock.advance(84);                          // about 100 ms after the event
const z100 = eased.map.getZoom();
eased.clock.advance(110);                         // about 210 ms after the event
const z210 = eased.map.getZoom();
check('a wheel step is eased over 200 ms instead of jumping to the target',
    z16 > 4 && z16 < z100 && z100 < 4 + step && near(z210, 4 + step, 1e-9),
    [z16, z100, z210].join(' / '));
eased.clock.advance(1000);
const tEnd = eased.times[eased.events.indexOf('zoomend')] - tEvent;
check('the gesture ends 200 ms after the last wheel event (MapLibre\'s finish window)',
    tEnd >= 200 && tEnd <= 216, String(tEnd));

const imm = makeWorld();
imm.scroll(-2);                                   // a trackpad delta is classified at once
imm.clock.advance(16);                            // one frame
check('a trackpad delta is applied at once, like a pinch',
    near(imm.map.getZoom(), 4 + padStep, 1e-9), String(imm.map.getZoom()));

const precise = makeWorld();
precise.scroll(-100, { shiftKey: true });
precise.clock.advance(2000);
check('Shift + wheel zooms a quarter as far (precise zooming)',
    near(precise.map.getZoom(), 4 + sigmoidZoom(25, 1 / 450), 1e-9), String(precise.map.getZoom()));

const stream = makeWorld();
let prevZ = stream.map.getZoom();
let maxStep = 0;
let reversals = 0;
for (let i = 0; i < 12; i++) {
    stream.scroll(-100);
    for (let k = 0; k < 6; k++) {                 // six frames between two notches
        stream.clock.advance(16);
        const z = stream.map.getZoom();
        maxStep = Math.max(maxStep, z - prevZ);
        if (z < prevZ - 1e-12) { reversals++; }
        prevZ = z;
    }
}
stream.clock.advance(1000);
check('a stream of notches never jumps a whole level in a frame and never reverses',
    maxStep < 0.5 && reversals === 0, 'max step ' + maxStep + ', reversals ' + reversals);
check('...and still ends exactly on the accumulated target',
    near(stream.map.getZoom(), 4 + 12 * step, 1e-9), String(stream.map.getZoom()));

/* ══════════════════════════════════════════════════════════════════════════
 * 5. Other gestures and other maps are left alone
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[5] Other gestures and other maps keep Leaflet\'s behaviour');

const snapping = makeWorld({ zoomSnap: 1 });
snapping.scroll(-100);
snapping.clock.advance(500);
check('a map that snaps to whole levels keeps Leaflet\'s own wheel handler',
    snapping.stats.stockWheel === 1 && snapping.events.length === 0 && snapping.map.getZoom() === 4);

const alt = makeWorld();
alt.scroll(-100, { altKey: true });
alt.scroll(-100, { ctrlKey: true, shiftKey: true });
alt.clock.advance(500);
check('Alt / Ctrl+Shift + wheel are left to the bearing shortcuts',
    alt.stats.stopped === 0 && alt.events.length === 0 && alt.map.getZoom() === 4 &&
    alt.stats.stockWheel === 0);

const pinching = makeWorld();
pinching.map.touchZoom._zooming = true;            // a real two-finger pinch
pinching.scroll(-100);
pinching.clock.advance(500);
check('a real pinch owns the view (the wheel is ignored, not consumed)',
    pinching.stats.stopped === 0 && pinching.events.length === 0 && pinching.map.getZoom() === 4);

const unloaded = makeWorld();
unloaded.map._loaded = false;
unloaded.scroll(-100);
unloaded.clock.advance(500);
check('nothing happens before the map has loaded',
    unloaded.events.length === 0 && unloaded.map.getZoom() === 4);

const taken = makeWorld();
taken.scroll(-100);
taken.clock.advance(60);
taken.map._zoom = 9;                               // a setView / flyTo took the view
taken.clock.advance(2000);
check('a view that moved under the gesture is left to whoever moved it',
    taken.map.getZoom() === 9 && count(taken.events, 'zoomend') === 0 &&
    taken.map.touchZoom._zooming === false && taken.clock.pendingFrames() === 0,
    taken.map.getZoom() + ' ' + JSON.stringify(taken.events.filter((n) => n !== 'zoom')));

const removed = makeWorld();
removed.scroll(-100);
removed.clock.advance(60);
removed.handler.removeHooks();
check('removing the handler ends the gesture with Leaflet\'s events',
    count(removed.events, 'zoomend') === 1 && count(removed.events, 'moveend') === 1 &&
    removed.map.touchZoom._zooming === false && removed.stats.stockRemove === 1);

const animated = makeWorld();
animated.map._animatingZoom = true;                // a button / double-click zoom is running
animated.scroll(-100);
animated.clock.advance(60);
check('a running CSS zoom animation is finished, not fought',
    animated.map.transitionEnds === 1 && animated.map._animatingZoom === false);

/* ══════════════════════════════════════════════════════════════════════════
 * 6. Touch pinch: settle where the fingers left it
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[6] A pinch ends where the fingers left it');

const p = makeWorld();
p.map._zoom = 4.585;                               // the map already rests on a fractional zoom
const tz = p.map.touchZoom;
tz._zooming = true;
tz._moved = true;
tz._zoom = 4.585;
tz._center = p.map.getCenter();
tz._onTouchEnd();
check('no 250 ms zoom animation is played for a pinch that has nothing to snap',
    p.stats.stockTouchEnd === 0 && p.map.animateCalls === 0 && p.map._animatingZoom === false);
check('the pinch ends with zoom, move, zoomend, moveend',
    p.events.join(',') === 'zoom,move,zoomend,moveend', p.events.join(','));
check('the handler state is cleaned up', tz._zooming === false);
check('the zoom did not change', p.map.getZoom() === 4.585);

// The last touchmove of a pinch is applied on the next animation frame; when
// the fingers lift before it ran, the map is still one frame behind. The
// release then catches it up in place — no animation, so `map._animatingZoom`
// never blocks the next pinch (Leaflet's own release always played one).
const p2 = makeWorld();
p2.map.touchZoom._zooming = true;
p2.map.touchZoom._moved = true;
p2.map.touchZoom._zoom = 5.3;
p2.map.touchZoom._center = p2.map.getCenter();
p2.map.touchZoom._onTouchEnd();
check('a pinch whose last frame has not been applied yet is settled in place',
    p2.map.getZoom() === 5.3 && p2.map.animateCalls === 0 && p2.map._animatingZoom === false &&
    p2.map.touchZoom._zooming === false && p2.events.join(',') === 'zoom,move,zoomend,moveend',
    p2.map.getZoom() + ' ' + p2.events.join(','));

const over = makeWorld();
over.map.touchZoom._zooming = true;
over.map.touchZoom._moved = true;
over.map.touchZoom._zoom = 25;                     // the pinch overshot the maximum zoom
over.map.touchZoom._center = over.map.getCenter();
over.map.touchZoom._onTouchEnd();
check('a pinch that overshot a zoom limit still animates back (Leaflet\'s path)',
    over.stats.stockTouchEnd === 1 && over.map.animateCalls === 1);

const snapPinch = makeWorld({ zoomSnap: 1 });
snapPinch.map.touchZoom._zooming = true;
snapPinch.map.touchZoom._moved = true;
snapPinch.map.touchZoom._zoom = 5.3;
snapPinch.map.touchZoom._center = snapPinch.map.getCenter();
snapPinch.map.touchZoom._onTouchEnd();
check('a map that snaps keeps Leaflet\'s own pinch release',
    snapPinch.stats.stockTouchEnd === 1 && snapPinch.map.animateCalls === 1);

const noAnim = makeWorld();
noAnim.map.options.zoomAnimation = false;
noAnim.map.touchZoom._zooming = true;
noAnim.map.touchZoom._moved = true;
noAnim.map.touchZoom._zoom = 4.585;
noAnim.map.touchZoom._center = noAnim.map.getCenter();
noAnim.map.touchZoom._onTouchEnd();
check('with zoomAnimation off Leaflet\'s own release is used',
    noAnim.stats.stockTouchEnd === 1);

/* ══════════════════════════════════════════════════════════════════════════
 * 7. The public API
 * ═════════════════════════════════════════════════════════════════════════ */
console.log('\n[7] window.DLZoomFluid');

const api = makeWorld();
check('the API is exposed', !!api.sandbox.DLZoomFluid && typeof api.sandbox.DLZoomFluid.isGesturing === 'function');
check('isGesturing() is false on an idle map', api.sandbox.DLZoomFluid.isGesturing(api.map) === false);
api.scroll(-100);
api.clock.advance(60);
check('isGesturing() is true while the wheel drives the map',
    api.sandbox.DLZoomFluid.isGesturing(api.map) === true);
api.clock.advance(2000);
check('...and false again afterwards', api.sandbox.DLZoomFluid.isGesturing(api.map) === false);

console.log('\n' + (checks - failures) + '/' + checks + ' checks passed');
if (failures > 0) {
    console.error(failures + ' FAILED');
    process.exit(1);
}
console.log('All continuous-zoom checks passed.');
