/*!
 * TRAIN loading preview: shows how each variable is measured on four real sites,
 * then how the variables are weighted into the score. One canvas, no I/O: never
 * fits the camera, fetches, changes tools/layers, or retains DEM tiles.
 * @typedef {{type:'start', total:number, limit:number}|{type:'sample', index:number,
 * valid:boolean, lat:number, lon:number, altitude:number, slope:number, aspect:number,
 * curvature:number, nearest:Object|null, patch:Object|null}|{type:'reference',
 * index:number, included:boolean, soilPercentile:number|null}} PreviewObservation
 */
(function (root, factory) {
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DetectLabApmLoadingPreview = api;
})(typeof window !== 'undefined' ? window : this, function (root) {
    'use strict';
    var LIMIT = 4, PHASE_MS = 2200, DRAW_MS = 1400, FRAME_MS = 1000 / 30;
    var PHASES = ['altitude', 'slope', 'aspect', 'soil', 'water'];
    var COLOURS = { altitude: '#d9b66a', slope: '#e08f62', aspect: '#c98bb9', soil: '#9fbf7a', water: '#6fb7d6' };

    function create(options) {
        var doc = root.document, T = options.t, host = options.host;
        var samples = new Array(LIMIT), total = 0, limit = LIMIT, stopped = false;
        var phase = 0, cursor = 0, phaseAt = root.performance.now(), lastFrame = -Infinity, raf = null;
        var weights = null, done = false, finishCancel = function () {};
        var reduce = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : null;
        var lowPower = !!(root.navigator.connection && root.navigator.connection.saveData);
        function node(tag, cls, parent) {
            var n = doc.createElement(tag); n.className = cls; if (parent) parent.appendChild(n); return n;
        }
        var box = node('section', 'apm-loading-preview', host);
        box.setAttribute('aria-label', T('preview.title'));
        var head = node('div', 'apm-preview-head', box);
        var title = node('strong', '', head); title.textContent = T('preview.title'); title.dataset.previewKey = 'preview.title';
        function button(key, parent, action) {
            var b = node('button', 'apm-btn apm-preview-button', parent);
            b.type = 'button'; b.dataset.previewKey = key; b.textContent = T(key); b.addEventListener('click', action); return b;
        }
        button('preview.skip', head, function () { stop(); if (options.onSkip) options.onSkip(); });
        button('run.cancel', head, function () { if (options.onCancel) options.onCancel(); });
        var stage = node('div', 'apm-note', box);
        stage.textContent = T('preview.wait');
        var scope = node('div', 'apm-note', box);
        var siteName = node('div', 'apm-preview-site', box);
        var slot = node('div', 'apm-preview-slot', box);
        // One row per variable: the row is the measurement, the reading and,
        // once the model is fitted, its share of the score.
        var list = node('div', 'apm-preview-vars', box), rows = [];
        PHASES.forEach(function (p, i) {
            var b = node('button', 'apm-preview-var', list);
            b.type = 'button'; b.style.setProperty('--var-colour', COLOURS[p]);
            var name = node('span', 'apm-preview-var-name', b); name.textContent = T('preview.' + p); name.dataset.previewKey = 'preview.' + p;
            var reading = node('span', 'apm-preview-var-value', b);
            var bar = node('span', 'apm-preview-var-bar', b), fill = node('span', 'apm-preview-var-fill', bar);
            b.addEventListener('click', function () { phase = i; phaseAt = root.performance.now(); renderText(); paint(1); });
            rows.push({ button: b, reading: reading, fill: fill });
        });
        var canvas = node('canvas', 'apm-preview-canvas', slot);
        canvas.setAttribute('aria-hidden', 'true');
        var ctx = canvas.getContext('2d');
        if (!ctx) { box.remove(); throw new Error('Canvas unavailable'); }
        var values = node('div', 'apm-preview-values', box);
        var method = node('p', 'apm-preview-method', box);
        var foot = node('div', 'apm-preview-foot', box);
        button('preview.next', foot, function () { cursor++; phaseAt = root.performance.now(); renderText(); paint(1); });
        var caveat = node('small', '', foot); caveat.textContent = T('preview.scope'); caveat.dataset.previewKey = 'preview.scope';
        var live = node('div', 'apm-preview-live', box);
        live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
        var lastAnnouncement = -Infinity, stageKey = 'preview.wait', stageVars = null;
        function available() { return samples.filter(function (s) { return s && s.valid && s.patch; }); }
        function selected() { var a = available(); return a.length ? a[cursor % a.length] : null; }
        function number(v, digits) { return typeof v === 'number' && isFinite(v) ? v.toFixed(digits == null ? 1 : digits) : '—'; }
        function staticMode() { return lowPower || !!(reduce && reduce.matches); }
        function readings(s) {
            var water = s.nearest, facing = s.slope >= s.minSlopeDeg;
            return {
                altitude: number(s.altitude) + ' m',
                slope: number(s.slope) + '°',
                aspect: facing ? number(s.aspect, 0) + '°' : T('preview.flat'),
                soil: typeof s.soilPercentile === 'number' ? number(s.soilPercentile * 100, 0) + '%' : number(s.curvature, 5) + ' m⁻¹',
                water: water ? number(water.distanceM, 0) + ' m (' + T('water.' + water.waterClass) + ')' : '—'
            };
        }
        function renderText() {
            var a = available(), s = selected(), p = PHASES[phase], r = s ? readings(s) : null;
            scope.textContent = T('preview.subset', { n: a.length, total: total, limit: limit });
            rows.forEach(function (row, i) {
                var key = PHASES[i], share = weights ? weights[key] || 0 : 0;
                row.button.setAttribute('aria-pressed', String(!done && i === phase));
                row.reading.textContent = done ? number(share * 100, 0) + '%' : r ? r[key] : '—';
                row.fill.style.width = done ? Math.round(share * 100) + '%' : !r ? '0%' : i <= phase ? '100%' : '0%';
            });
            box.classList.toggle('is-model', done);
            if (done) {
                siteName.textContent = T('preview.model');
                values.textContent = T('preview.formula', { formula: PHASES.filter(function (k) { return weights[k] >= 0.005; })
                    .sort(function (x, y) { return weights[y] - weights[x]; })
                    .map(function (k) { return number(weights[k], 2) + ' × ' + T('preview.' + k); }).join(' + ') });
                method.textContent = T('preview.method.model');
                return;
            }
            siteName.textContent = s ? (s.name || s.id || T('preview.site')) + ' · ' + number(s.lat, 5) + ', ' + number(s.lon, 5) : T('preview.wait');
            if (!s) { values.textContent = ''; method.textContent = T('preview.noSamples'); return; }
            values.textContent = T('preview.' + p) + ': ' + r[p];
            var reference = s.included === false ? T('preview.excluded') : s.included === true ? T('preview.percentile', { n: number(s.soilPercentile * 100, 0) }) : T('preview.referenceWait');
            method.textContent = T('preview.method.' + p, { radius: number(s.radiusM, 0), curvature: number(s.curvature, 6) }) + ' ' +
                (p === 'water' && !s.nearest ? T('preview.noWater') : '') + (p === 'soil' ? ' ' + reference : '') +
                (s.smoothed && (p === 'slope' || p === 'aspect') ? ' ' + T('preview.smoothed') : '');
            if (root.performance.now() - lastAnnouncement >= PHASE_MS) {
                live.textContent = values.textContent;
                lastAnnouncement = root.performance.now();
            }
        }
        var width = 320, height = 150;
        function resize() {
            if (stopped) return;
            width = Math.max(120, Math.min(400, canvas.getBoundingClientRect().width || 320));
            var dpr = Math.min(2, root.devicePixelRatio || 1);
            canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0); paint(1);
        }
        function line(x1, y1, x2, y2, colour, dashed) {
            ctx.strokeStyle = colour; ctx.lineWidth = 2; ctx.setLineDash(dashed ? [4, 4] : []);
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
        }
        function dot(x, y, r) { ctx.fillStyle = '#f4f1ff'; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
        function label(text, x, y) { ctx.fillStyle = '#eeeaf7'; ctx.font = '11px system-ui, sans-serif'; ctx.fillText(text, x, y); }
        function paint(fraction) {
            if (stopped) return;
            try {
            ctx.clearRect(0, 0, width, height); ctx.fillStyle = '#151722'; ctx.fillRect(0, 0, width, height);
            if (done) { paintModel(fraction); return; }
            var s = selected();
            if (!s) { label(T('preview.wait'), 10, 75); return; }
            ({ altitude: paintAltitude, slope: paintSlope, aspect: paintAspect, soil: paintSoil, water: paintWater })[PHASES[phase]](s, fraction);
            } catch (ignore) { stop(); }
        }
        // The fitted weights slide together into the single score bar.
        function paintModel(f) {
            var x = 10, full = width - 20;
            PHASES.forEach(function (k) {
                var w = (weights[k] || 0) * full * f;
                ctx.fillStyle = COLOURS[k]; ctx.fillRect(x, 58, Math.max(0, w - 1), 34); x += w;
            });
            label(T('preview.score'), 10, 44); label('0', 10, 108); label('1', width - 16, 108);
        }
        function paintWater(s, f) {
            var water = s.nearest;
            if (!water) { label(T('preview.noWater'), 10, 55); return; }
            // Same local equirectangular metric as nearestWaterM; true geometry, no decorative water.
            var mpd = root.DetectLabApmCore.metresPerDegree(s.lat);
            var dx = (water.point.lon - s.lon) * mpd.lon, dy = (water.point.lat - s.lat) * mpd.lat;
            var span = Math.max(50, Math.abs(dx), Math.abs(dy)) * 1.5;
            var scale = Math.min(width - 64, height - 42) / span;
            var ox = width / 2 - dx * scale / 2, oy = height / 2 + dy * scale / 2;
            function point(p) { return [ox + (p[0] - s.lon) * mpd.lon * scale, oy - (p[1] - s.lat) * mpd.lat * scale]; }
            var a = point(water.segment[0]), b = point(water.segment[1]), end = point([water.point.lon, water.point.lat]);
            ctx.save(); ctx.beginPath(); ctx.rect(8, 18, width - 16, height - 36); ctx.clip();
            line(a[0], a[1], b[0], b[1], COLOURS.water, false);
            line(ox, oy, ox + (end[0] - ox) * f, oy + (end[1] - oy) * f, '#eeeaf7', true);
            dot(ox, oy, 4); dot(end[0], end[1], 3); ctx.restore();
            label('N ↑', 8, 13); label(number(water.distanceM * f, 0) + ' m', width / 2 - 20, height - 7);
            label(T('preview.site'), Math.max(8, Math.min(width - 60, ox + 6)), Math.max(27, Math.min(height - 20, oy - 6)));
        }
        // Altitude: the west–east terrain profile, with a level read at the site.
        function paintAltitude(s, f) {
            var patch = s.patch, z = patch.elevation.slice(36, 45), finite = z.filter(function (v) { return v !== null && isFinite(v); });
            if (!finite.length) return;
            var lo = Math.min.apply(null, finite), hi = Math.max.apply(null, finite), range = Math.max(1, hi - lo);
            function px(i) { return 46 + i / 8 * (width - 66); }
            function py(v) { return 112 - (v - lo) / range * 86; }
            ctx.strokeStyle = '#b9b4c9'; ctx.lineWidth = 2; ctx.beginPath(); var started = false;
            z.forEach(function (v, i) { if (v === null) { started = false; return; } if (started) ctx.lineTo(px(i), py(v)); else ctx.moveTo(px(i), py(v)); started = true; });
            ctx.stroke();
            if (z[4] !== null) {
                var y = 126 - (126 - py(z[4])) * f;
                line(px(4), 126, px(4), y, COLOURS.altitude, false); line(8, y, px(4), y, COLOURS.altitude, true); dot(px(4), y, 4);
                label(number(s.altitude) + ' m', 8, Math.max(14, y - 5));
            }
            label('W ← ' + number(8 * patch.dxM, 0) + ' m → E', width / 2 - 55, 144);
        }
        // Slope: the 3×3 elevation window around the site and the resulting tilt.
        function paintSlope(s, f) {
            var z = s.patch.elevation, cells = [30, 31, 32, 39, 40, 41, 48, 49, 50];
            cells.forEach(function (c, i) {
                var x = 8 + (i % 3) * 46, y = 18 + Math.floor(i / 3) * 36, shown = i / 9 <= f;
                ctx.strokeStyle = i === 4 ? COLOURS.slope : '#4a4d63'; ctx.lineWidth = i === 4 ? 2 : 1; ctx.strokeRect(x, y, 43, 33);
                if (shown && z[c] !== null) label(number(z[c], 0), x + 9, y + 21);
            });
            var x0 = 166, run = Math.max(60, width - x0 - 14), deg = s.slope || 0;
            var rise = Math.min(96, Math.tan(Math.min(60, deg) * f * Math.PI / 180) * run);
            line(x0, 120, x0 + run, 120, '#4a4d63', false); line(x0, 120, x0 + run, 120 - rise, COLOURS.slope, false);
            line(x0 + run, 120, x0 + run, 120 - rise, COLOURS.slope, true);
            label(number(deg * f) + '°', x0 + 30, 138);
        }
        // Aspect: the compass bearing the ground falls towards.
        function paintAspect(s, f) {
            var cx = width / 2, cy = 75, r = 52, facing = s.slope >= s.minSlopeDeg;
            ctx.strokeStyle = '#4a4d63'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
            for (var i = 0; i < 16; i++) {
                var a = i / 16 * Math.PI * 2, inner = i % 4 ? r - 4 : r - 9;
                line(cx + Math.sin(a) * inner, cy - Math.cos(a) * inner, cx + Math.sin(a) * r, cy - Math.cos(a) * r, '#4a4d63', false);
            }
            label('N', cx - 4, cy - r - 6); label('S', cx - 4, cy + r + 15); label('E', cx + r + 8, cy + 4); label('W', cx - r - 19, cy + 4);
            if (!facing) { label(T('preview.flat'), cx - 30, cy + 4); return; }
            var bearing = s.aspect * f * Math.PI / 180;
            line(cx, cy, cx + Math.sin(bearing) * (r - 12), cy - Math.cos(bearing) * (r - 12), COLOURS.aspect, false);
            dot(cx, cy, 4); dot(cx + Math.sin(bearing) * (r - 12), cy - Math.cos(bearing) * (r - 12), 3);
        }
        function paintSoil(s, f) {
            var a = s.patch.curvature, max = a.reduce(function (v, x) { return x === null ? v : Math.max(v, Math.abs(x)); }, 0) || 1;
            var size = 12, left = (width - 99) / 2;
            a.forEach(function (v, i) {
                if (v === null) return;
                var tone = Math.round(95 + Math.max(-1, Math.min(1, v / max)) * 65);
                ctx.fillStyle = 'rgb(' + tone + ',' + tone + ',' + Math.min(255, tone + 25) + ')';
                ctx.fillRect(left + (i % 9) * size, 10 + Math.floor(i / 9) * size, size - 1, size - 1);
            });
            ctx.strokeStyle = '#f4f1ff'; ctx.lineWidth = 2; ctx.strokeRect(left + 4 * size, 10 + 4 * size, size - 1, size - 1);
            var row = Math.min(8, Math.floor(f * 9)); line(left - 4, 10 + row * size, left + 9 * size, 10 + row * size, COLOURS.soil, true);
            label(T('preview.concavity'), 6, 140); label('N ↑', 8, 14);
        }
        function schedule() {
            if (!stopped && !done && raf === null && !doc.hidden && !staticMode() && available().length) raf = root.requestAnimationFrame(tick);
        }
        function tick(now) {
            raf = null;
            if (stopped || doc.hidden || staticMode()) return;
            if (now - phaseAt >= PHASE_MS) { phase = (phase + 1) % PHASES.length; if (!phase) cursor++; phaseAt = now; renderText(); }
            if (now - lastFrame >= FRAME_MS) { paint(Math.min(1, (now - phaseAt) / DRAW_MS)); lastFrame = now; }
            schedule();
        }
        function refresh() {
            if (stopped) return;
            box.setAttribute('aria-label', T('preview.title'));
            box.querySelectorAll('[data-preview-key]').forEach(function(n) { n.textContent = T(n.dataset.previewKey); });
            stage.textContent = T(stageKey, stageVars); renderText(); paint(1);
        }
        function visibility() {
            if (raf !== null) { root.cancelAnimationFrame(raf); raf = null; }
            phaseAt = root.performance.now(); paint(1); schedule();
        }
        function stop() {
            if (stopped) return;
            stopped = true;
            finishCancel();
            if (raf !== null) root.cancelAnimationFrame(raf); raf = null;
            root.removeEventListener('resize', resize); root.removeEventListener('pagehide', stop);
            doc.removeEventListener('visibilitychange', visibility);
            doc.removeEventListener('detectlab:langchange', refresh);
            doc.removeEventListener('detectlab:hostchange', resize);
            if (reduce && reduce.removeEventListener) reduce.removeEventListener('change', visibility);
            samples.length = 0; box.remove();
            // Release the backing store, not just the DOM node.
            canvas.width = canvas.height = 0;
            if (options.onStop) options.onStop();
        }
        function update(event) {
            if (stopped) return;
            if (event.type === 'model') { weights = Object.assign({}, event.weights); }
            else if (event.type === 'start') { total = event.total; limit = Math.min(LIMIT, event.limit); }
            else if (Number.isInteger(event.index) && event.index >= 0 && event.index < limit) {
                if (event.type === 'sample') samples[event.index] = Object.assign({}, event);
                else if (event.type === 'reference' && samples[event.index]) samples[event.index] = Object.assign({}, samples[event.index], event);
            }
            renderText(); paint(1); schedule();
        }
        // Called when the run has succeeded: show how the variables combine and
        // wait for the user (or a few seconds) before handing the map back.
        function finish(onDone) {
            if (stopped || !weights) return false;
            done = true;
            if (raf !== null) { root.cancelAnimationFrame(raf); raf = null; }
            box.querySelectorAll('.apm-preview-button').forEach(function (b) { b.hidden = true; });
            var timer = null;
            function close() { if (timer !== null) root.clearTimeout(timer); timer = null; stop(); if (onDone) onDone(); }
            var show = button('preview.showMap', foot, close);
            show.className += ' apm-btn-primary';
            caveat.hidden = true;
            if (!staticMode()) timer = root.setTimeout(close, 9000);
            finishCancel = function () { if (timer !== null) root.clearTimeout(timer); timer = null; };
            var started = root.performance.now();
            (function grow(now) {
                raf = null;
                if (stopped) return;
                var f = staticMode() || doc.hidden ? 1 : Math.min(1, Math.max(0, (now - started) / DRAW_MS));
                paint(f);
                if (f < 1) raf = root.requestAnimationFrame(grow);
            })(started);
            renderText();
            return true;
        }
        root.addEventListener('resize', resize); root.addEventListener('pagehide', stop);
        doc.addEventListener('visibilitychange', visibility);
        doc.addEventListener('detectlab:langchange', refresh);
        // The panel can move this widget into a wider window (the run overlay);
        // it re-measures instead of drawing at the old width.
        doc.addEventListener('detectlab:hostchange', resize);
        if (reduce && reduce.addEventListener) reduce.addEventListener('change', visibility);
        renderText(); resize();
        return { update: update, stop: stop, finish: finish, setStage: function (key, vars) { if (!stopped) { stageKey = key; stageVars = vars; stage.textContent = T(key, vars); } } };
    }
    return { create: create, LIMIT: LIMIT };
});
