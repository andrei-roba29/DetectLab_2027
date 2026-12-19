/*
 * zoom-fluid.js — continuous zoom for the 2D (Leaflet) map
 * ───────────────────────────────────────────────────────────────────────────
 * Loaded right after js/tile-perf.js (before js/map-app.js). It replaces two
 * Leaflet handlers, but ONLY for maps created with `zoomSnap: 0` — the option
 * js/map-app.js gives the DetectLab map. Every other Leaflet map on the page
 * keeps Leaflet's own behaviour, untouched.
 *
 * Why
 * ───
 * Leaflet's scroll-wheel handler turns each wheel burst into a whole number of
 * zoom levels (`zoomSnap: 1` plus a `Math.ceil` in `_performZoom`, so one
 * 100 px notch is two levels) and plays a 250 ms CSS zoom animation for it.
 * While that animation runs `_tryAnimatedZoom()` returns early, so every wheel
 * event arriving in between is dropped: a stream of notches is answered with a
 * few big steps and dead time in between. A touch pinch is continuous while
 * the fingers are down, but it snaps to a whole level when they lift, and the
 * 250 ms animation of that snap makes `TouchZoom` ignore a pinch that starts
 * inside it. Tiles only start loading once the animation is over
 * (js/tile-perf.js), so each step is "animate → wait → load → fade".
 *
 * What this file does
 * ───────────────────
 * 1. Wheel / trackpad — the handler follows MapLibre's scroll zoom (the
 *    terrain viewer's) step by step, so the two maps feel alike:
 *      • the wheel delta of every event is accumulated and consumed once per
 *        animation frame; the zoom it asks for is
 *        `log2(2 / (1 + exp(-|delta · rate|)))` — a sigmoid, so small scrolls
 *        still move the map and large ones are compressed;
 *      • `rate` is 1/450 for a mouse-wheel burst larger than one macOS tick
 *        and 1/100 for everything else (trackpad scroll, trackpad pinch,
 *        single small ticks), exactly like MapLibre; Shift divides the delta
 *        by 4 for precise zooming;
 *      • a wheel step eases from wherever the view is now to the accumulated
 *        target over `easeMs` (200 ms), with a curve whose initial speed
 *        continues the previous step's — a stream of notches is one fluid
 *        motion; a trackpad is applied at once, like a pinch;
 *      • the geographic point under the cursor stays under the cursor, and a
 *        new notch in the middle of the motion simply adds to the target —
 *        there is no animation to wait for, so nothing is dropped;
 *      • the gesture ends once the view has settled and no wheel event has
 *        arrived for `idleMs` (200 ms): `zoomend` / `moveend` then fire once
 *        for the whole stream.
 *    The map is driven the way Leaflet's own pinch is (`map._move()` once per
 *    frame with `{pinch: true}`), so tiles, markers, vectors and the app's
 *    canvases follow through the code paths they already use for a pinch.
 *    Only `zoom` is fired per frame; `move` fires once, when the gesture ends.
 *
 * 2. Touch pinch — with `zoomSnap: 0` the map already rests where the fingers
 *    left it, so there is nothing to animate. The gesture is settled in place
 *    instead of paying for Leaflet's 250 ms no-op zoom animation, which also
 *    blocked the next pinch. A pinch that overshot a zoom limit still animates
 *    back (Leaflet's own path).
 *
 * Live knobs (no redeploy), all optional:
 *   window.DLZOOM = { wheelRate: 1/300, trackpadRate: 1/80, easeMs: 200 };
 */
(function (window, document) {
    'use strict';

    var L = window.L;
    if (!L || !L.Map || !L.Map.ScrollWheelZoom || !L.Map.TouchZoom) { return; }

    var wheelProto = L.Map.ScrollWheelZoom.prototype;
    var touchProto = L.Map.TouchZoom.prototype;
    if (wheelProto._dlFluid || touchProto._dlFluid) { return; }
    if (typeof wheelProto._onWheelScroll !== 'function' || typeof touchProto._onTouchEnd !== 'function') { return; }
    wheelProto._dlFluid = touchProto._dlFluid = true;

    /* ── Configuration ─────────────────────────────────────────────────── */

    var DEFAULTS = {
        // px of wheel delta → input of the sigmoid. MapLibre's wheelZoomRate
        // and defaultZoomRate.
        wheelRate: 1 / 450,
        trackpadRate: 1 / 100,
        // A wheel step is eased over this long (MapLibre: 200 ms).
        easeMs: 200,
        // A gesture ends once the view has settled AND no wheel event has
        // arrived for this long (MapLibre's finish timeout)…
        idleMs: 200,
        // …and at the latest this long after the last wheel event.
        maxGestureMs: 1500,
        // Settle a finished pinch in place when there is nothing to animate.
        pinchSettle: true
    };

    var CFG = {};
    (function () {
        var k, j, over = window.DLZOOM;
        for (k in DEFAULTS) { CFG[k] = DEFAULTS[k]; }
        if (over && typeof over === 'object') {
            for (j in over) {
                if (j in CFG && typeof over[j] === typeof CFG[j]) { CFG[j] = over[j]; }
            }
        }
    })();

    // One macOS mouse-wheel tick in px — MapLibre's wheelZoomDelta.
    var WHEEL_TICK = 4.000244140625;

    function now() {
        return (window.performance && typeof window.performance.now === 'function')
            ? window.performance.now() : Date.now();
    }

    // MapLibre: maxScalePerFrame / (1 + exp(-|delta · rate|)), maxScalePerFrame = 2.
    function sigmoidScale(delta, rate) {
        return 2 / (1 + Math.exp(-Math.abs(delta * rate)));
    }

    // MapLibre adds this to the time since the last wheel event before easing,
    // so a burst of events 0–0.3 ms apart still advances the curve.
    var WHEEL_TIME_ADJUST = 5;

    /* ── MapLibre's easing (src/util/util.ts → bezier, scroll_zoom.ts) ──── */

    // y(x) of the cubic bezier with control points (0,0) (x1,y1) (x2,y2) (1,1)
    // — WebKit's UnitBezier, as used by @mapbox/unitbezier.
    function unitBezier(p1x, p1y, p2x, p2y) {
        var cx = 3 * p1x,
            bx = 3 * (p2x - p1x) - cx,
            ax = 1 - cx - bx,
            cy = 3 * p1y,
            by = 3 * (p2y - p1y) - cy,
            ay = 1 - cy - by;

        function sampleCurveX(t) { return ((ax * t + bx) * t + cx) * t; }
        function sampleCurveY(t) { return ((ay * t + by) * t + cy) * t; }
        function sampleCurveDerivativeX(t) { return (3 * ax * t + 2 * bx) * t + cx; }

        function solveCurveX(x) {
            var t = x, i, x2, d2;
            // A few iterations of Newton's method — normally very fast.
            for (i = 0; i < 8; i++) {
                x2 = sampleCurveX(t) - x;
                if (Math.abs(x2) < 1e-6) { return sampleCurveY(t); }
                d2 = sampleCurveDerivativeX(t);
                if (Math.abs(d2) < 1e-6) { break; }
                t -= x2 / d2;
            }
            // Bisection for reliability.
            var t0 = 0, t1 = 1;
            t = x;
            while (t0 < t1) {
                x2 = sampleCurveX(t);
                if (Math.abs(x2 - x) < 1e-6) { return sampleCurveY(t); }
                if (x > x2) { t0 = t; } else { t1 = t; }
                t = (t1 - t0) * 0.5 + t0;
            }
            return sampleCurveY(t);
        }

        return function (x) { return solveCurveX(x); };
    }

    var defaultEasing = unitBezier(0.25, 0.1, 0.25, 1);

    // MapLibre's _smoothOutEasing: the first wheel step of a gesture eases with
    // the default curve; every following step starts with a curve whose initial
    // speed matches the speed the previous one had, so the motion never jerks.
    function smoothOutEasing(f, duration, t) {
        var easing = defaultEasing;
        if (f.prevEase) {
            var prev = f.prevEase;
            var pt = (t - prev.start) / prev.duration;
            var speed = prev.easing(pt + 0.01) - prev.easing(pt);
            var x = 0.27 / Math.sqrt(speed * speed + 0.0001) * 0.01;
            var y = Math.sqrt(0.27 * 0.27 - x * x);
            easing = unitBezier(x, y, 0.25, 1);
        }
        f.prevEase = { start: t, duration: duration, easing: easing };
        return easing;
    }

    /* ── 1. Wheel / trackpad ────────────────────────────────────────────── */

    var stockOnWheel = wheelProto._onWheelScroll;
    var stockRemoveHooks = wheelProto.removeHooks;

    // The app's overlays skip their per-frame redraw while
    // `map.touchZoom._zooming` is set and transform their last frame from the
    // `zoom` events instead (js/map-app.js, js/other-maps.js,
    // js/other-maps-overlay.js, js/archeo-potential.js). A wheel gesture is a
    // continuous zoom in exactly the same sense, so it raises the same flag.
    // While it is up, Leaflet's TouchZoom refuses to start a real pinch, and a
    // real pinch in progress stops the wheel handler from starting — the two
    // never drive the map at the same time.
    function pinchFlag(handler, on) {
        var tz = handler._map && handler._map.touchZoom;
        if (!tz) { return false; }
        if (on) { tz._zooming = true; return true; }
        if (handler._fluidOwnsPinch) { tz._zooming = false; }
        return false;
    }

    wheelProto._onWheelScroll = function (e) {
        var map = this._map;
        // Maps that snap to whole levels keep Leaflet's own handler.
        if (!map || map.options.zoomSnap !== 0) {
            return stockOnWheel.call(this, e);
        }
        // The bearing shortcuts of js/map-rotate.js own Alt / Ctrl+Shift + wheel.
        if (e.altKey || (e.ctrlKey && e.shiftKey)) { return; }
        // A real two-finger pinch owns the view. (While this handler's own
        // gesture is running it holds that flag itself — see pinchFlag — and
        // must of course keep accepting wheel events.)
        if (map.touchZoom && map.touchZoom._zooming && !this._fluidOwnsPinch) { return; }

        L.DomEvent.stop(e);
        if (!map._loaded) { return; }

        var value = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;   // px; > 0 scrolls down
        if (!value) { return; }

        // Which device is scrolling? MapLibre's own heuristic: a delta that is
        // a whole macOS tick is a mouse wheel, a tiny delta is a trackpad, and
        // anything else is decided by the next event (a 40 ms wait for the
        // first event of a new scroll action).
        var t = now();
        var timeDelta = t - (this._lastWheelEventTime || 0);
        this._lastWheelEventTime = t;

        if (value % WHEEL_TICK === 0) {
            this._fluidType = 'wheel';
        } else if (Math.abs(value) < 4) {
            this._fluidType = 'trackpad';
        } else if (timeDelta > 400) {
            this._fluidType = null;
            this._fluidLastValue = value;
            clearTimeout(this._fluidTimeout);
            this._fluidTimeout = setTimeout(L.Util.bind(this._fluidLate, this, e), 40);
            return;
        } else if (!this._fluidType) {
            this._fluidType = (Math.abs(timeDelta * value) < 200) ? 'trackpad' : 'wheel';
            if (this._fluidTimeout) {
                clearTimeout(this._fluidTimeout);
                this._fluidTimeout = null;
                value += this._fluidLastValue;
            }
        }

        // Shift = precise zooming (MapLibre): a quarter of the delta.
        if (e.shiftKey && value) { value /= 4; }

        this._fluidAccumulate(e, value, t);
    };

    // The first event of a scroll action turned out to be alone: a mouse wheel.
    wheelProto._fluidLate = function (e) {
        this._fluidTimeout = null;
        if (this._fluidType) { return; }
        this._fluidType = 'wheel';
        var value = this._fluidLastValue;
        if (e.shiftKey && value) { value /= 4; }
        this._fluidAccumulate(e, value, now());
    };

    wheelProto._fluidAccumulate = function (e, value, t) {
        var map = this._map;
        // A view that moved under us (setView, flyTo…) since the last frame is
        // not ours to continue: start over from where it is now.
        if (this._fluid && map.getZoom() !== this._fluid.lastZoom) { this._fluidAbandon(); }
        this._delta -= value;                 // > 0 zooms in, like Leaflet's own _delta
        if (!this._fluid) {
            this._fluidStart(e, t);
        } else {
            this._fluid.lastEvent = t;
            this._fluidAnchor(e);
        }
        if (!this._fluidRaf) {
            this._fluidRaf = L.Util.requestAnimFrame(this._fluidFrame, this);
        }
    };

    wheelProto._fluidStart = function (e, t) {
        var map = this._map;
        // Finish a running CSS zoom (button / double-click) at once, and cancel
        // a flyTo / pan inertia, so the gesture starts from a settled view.
        if (map._animatingZoom && typeof map._onZoomTransitionEnd === 'function') {
            map._onZoomTransitionEnd();
        }
        map._stop();
        var z = map.getZoom();
        this._fluid = {
            target: z,
            lastZoom: z,
            lastEvent: t,
            // Wheel easing: from `startZoom` to `target` over `easeMs`.
            startZoom: z,
            easing: null,
            prevEase: null,
            started: false,
            pos: null,
            anchor: null,
            offset: null
        };
        this._fluidAnchor(e);
        this._fluidOwnsPinch = pinchFlag(this, true);
    };

    // The geographic point that stays under the cursor, and its offset from
    // the view centre in unrotated layer pixels (js/map-rotate.js turns the
    // container, so the offset is taken through the map's own conversion).
    wheelProto._fluidAnchor = function (e) {
        var map = this._map, f = this._fluid;
        var pos = map.mouseEventToContainerPoint(e);
        if (f.pos && pos.distanceTo(f.pos) < 3) { return; }   // the cursor has not moved
        f.pos = pos;
        if (map.options.scrollWheelZoom === 'center') {
            f.anchor = map.getCenter();
            f.offset = L.point(0, 0);
            return;
        }
        f.anchor = map.containerPointToLatLng(pos);
        f.offset = map.containerPointToLayerPoint(pos)
            .subtract(map.latLngToLayerPoint(map.getCenter()));
    };

    wheelProto._fluidApply = function (z) {
        var map = this._map, f = this._fluid;
        z = map._limitZoom(z);
        if (z === map.getZoom()) { return; }                   // nothing to do
        var center = map.unproject(map.project(f.anchor, z).subtract(f.offset), z);
        if (map.options.maxBounds && typeof map._limitCenter === 'function') {
            center = map._limitCenter(center, z, map.options.maxBounds);
        }
        if (!f.started) {
            map._moveStart(true, false);       // zoomstart + movestart
            f.started = true;
        }
        // The pinch path of Leaflet's TouchZoom: set the view and fire `zoom`
        // (with `pinch: true`) so every layer re-projects for the new zoom.
        // `move` is deliberately not fired per frame.
        map._move(center, z, { pinch: true }, true);
        f.lastZoom = map.getZoom();
    };

    wheelProto._fluidFrame = function () {
        this._fluidRaf = null;
        var map = this._map, f = this._fluid;
        if (!f || !map) { return; }
        if (!map._loaded || map._animatingZoom || map.getZoom() !== f.lastZoom) {
            // Somebody else owns the view now (button zoom, setView, flyTo…):
            // leave it to them; they fire their own zoomend / moveend.
            this._fluidAbandon();
            return;
        }

        var t = now();
        var z = map.getZoom();
        var easeMs = Math.max(1, CFG.easeMs);

        // If we've had wheel events since the last frame, consume the
        // accumulated delta and move the target.
        if (this._delta !== 0) {
            // Trackpad events and single mouse-wheel ticks use the default rate.
            var rate = (this._fluidType === 'wheel' && Math.abs(this._delta) > WHEEL_TICK)
                ? CFG.wheelRate : CFG.trackpadRate;
            var dZoom = Math.log(sigmoidScale(this._delta, rate)) / Math.LN2;
            // _delta > 0 is a scroll up (zoom in), like Leaflet's own _delta.
            f.target = map._limitZoom(f.target + (this._delta > 0 ? dZoom : -dZoom));
            this._delta = 0;
            if (this._fluidType === 'wheel') {
                // A wheel step eases from wherever the view is now.
                f.startZoom = z;
                f.easing = smoothOutEasing(f, easeMs, t);
            }
        }

        var finished;
        if (this._fluidType === 'wheel' && f.easing) {
            var elapsed = t - f.lastEvent + WHEEL_TIME_ADJUST;
            z = f.startZoom + (f.target - f.startZoom) * f.easing(Math.min(elapsed / easeMs, 1));
            finished = elapsed >= easeMs;
        } else {
            // A trackpad is applied at once, like a pinch.
            z = f.target;
            finished = true;
        }

        if (z !== map.getZoom()) { this._fluidApply(z); }

        var idle = t - f.lastEvent;
        if (finished && idle >= CFG.idleMs) {
            this._fluidEnd();
            return;
        }
        if (!finished && idle > CFG.maxGestureMs) {
            this._fluidApply(f.target);
            this._fluidEnd();
            return;
        }
        this._fluidRaf = L.Util.requestAnimFrame(this._fluidFrame, this);
    };

    // The gesture is over: the same events Leaflet fires when a zoom animation
    // ends (`zoom`, `move`, then `zoomend` + `moveend`).
    wheelProto._fluidEnd = function () {
        var f = this._fluid, map = this._map;
        this._fluid = null;
        this._delta = 0;
        this._fluidOwnsPinch = pinchFlag(this, false);
        if (!f || !map || !f.started) { return; }
        map.fire('zoom');
        map.fire('move');
        map._moveEnd(true);
    };

    // Drop the gesture without events (another gesture owns the view).
    wheelProto._fluidAbandon = function () {
        this._fluid = null;
        this._delta = 0;
        this._fluidOwnsPinch = pinchFlag(this, false);
    };

    wheelProto._fluidCancel = function () {
        if (this._fluidTimeout) { clearTimeout(this._fluidTimeout); this._fluidTimeout = null; }
        if (this._fluidRaf) { L.Util.cancelAnimFrame(this._fluidRaf); this._fluidRaf = null; }
    };

    wheelProto.removeHooks = function () {
        if (this._fluid) { this._fluidEnd(); }
        this._fluidCancel();
        stockRemoveHooks.call(this);
    };

    /* ── 2. Touch pinch: settle in place when there is nothing to animate ── */

    var stockTouchEnd = touchProto._onTouchEnd;

    touchProto._onTouchEnd = function () {
        var map = this._map;
        if (!CFG.pinchSettle || !map || !map.options || map.options.zoomSnap !== 0 ||
                !map.options.zoomAnimation || !this._moved || !this._zooming) {
            return stockTouchEnd.call(this);
        }
        var target = map._limitZoom(this._zoom);
        if (target !== this._zoom) {
            // The pinch overshot a zoom limit: Leaflet animates back.
            return stockTouchEnd.call(this);
        }
        this._zooming = false;
        L.Util.cancelAnimFrame(this._animRequest);
        L.DomEvent.off(document, 'touchmove', this._onTouchMove, this);
        L.DomEvent.off(document, 'touchend touchcancel', this._onTouchEnd, this);
        map._move(this._center, target, undefined, true);
        map.fire('zoom');
        map.fire('move');
        map._moveEnd(true);
    };

    /* ── Public API ─────────────────────────────────────────────────────── */

    window.DLZoomFluid = {
        version: '20261218-fluid-zoom',
        config: CFG,
        // True while a wheel / trackpad gesture is driving `map`.
        isGesturing: function (map) {
            return !!(map && map.scrollWheelZoom && map.scrollWheelZoom._fluid);
        }
    };
})(window, document);
