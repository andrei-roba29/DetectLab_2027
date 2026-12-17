/* ==========================================================================
 * DetectLab Tools — the Elevation Picker's profile chart.
 *
 *   window.DetectLabToolsProfileChart.create(host, { onHover })
 *     → { update({ points, mastHeightM, showLineOfSight, colorBySlope, classes }), destroy() }
 *
 * A self-contained inline SVG: filled terrain area and top line, the dashed
 * straight sight line between the two ends, the terrain that rises above it in
 * red, optional slope bands. Wheel zooms around the cursor, dragging pans,
 * a double-click resets; a finger scrubs the point along the chart.
 * update() returns false when there is too little data to draw.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/elevation-profile-chart.tsx.
 * ========================================================================== */
(function () {
    'use strict';
    const NS = 'http://www.w3.org/2000/svg';
    const PAD = { l: 4, r: 4, t: 10, b: 4 };
    const MIN_WINDOW = 0.02;

    function niceStep(range, parts) {
        const raw = Math.max(range, 1e-9) / parts;
        const p = Math.pow(10, Math.floor(Math.log10(raw)));
        const m = raw / p;
        return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
    }
    function tickText(m, step) {
        if (step >= 1000) return +(m / 1000).toFixed(1) + ' km';
        if (step >= 1) return Math.round(m) + ' m';
        return +m.toFixed(2) + ' m';
    }
    const short = (m) => (Math.abs(m) >= 1000 ? (m / 1000).toFixed(1) + 'km' : Math.round(m) + 'm');
    const esc = (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    function create(host, options) {
        const onHover = (options && options.onHover) || (() => {});
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('role', 'img');
        svg.classList.add('tl-chart-svg');
        svg.style.touchAction = 'none';
        host.appendChild(svg);

        let model = null;
        let W = 320;
        const H = 150;
        let win = [0, 1];
        let hoverIdx = null;
        let drag = null;
        let valid = [];
        let fullDistanceM = 0;

        function measure() {
            const width = Math.round(host.clientWidth);
            W = width > 40 ? width : 320;
            svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
        }
        function distanceAt(clientX) {
            const box = svg.getBoundingClientRect();
            if (!box.width) return 0;
            const d0 = win[0] * fullDistanceM;
            const d1 = win[1] * fullDistanceM;
            const vx = ((clientX - box.left) / box.width) * W;
            return d0 + Math.min(1, Math.max(0, (vx - PAD.l) / (W - PAD.l - PAD.r))) * (d1 - d0);
        }
        function nearestIndex(d) {
            let best = 0;
            let bestDiff = Infinity;
            for (let i = 0; i < model.points.length; i++) {
                if (model.points[i].elevation === null) continue;
                const diff = Math.abs(model.points[i].distanceM - d);
                if (diff < bestDiff) { bestDiff = diff; best = i; }
            }
            return best;
        }
        function setHover(index) {
            if (index === hoverIdx) return;
            hoverIdx = index;
            onHover(index);
            render();
        }
        function onMove(event) {
            if (!model) return;
            if (event.pointerType === 'touch') {
                setHover(nearestIndex(distanceAt(event.clientX)));
                return;
            }
            if (drag) {
                const box = svg.getBoundingClientRect();
                const span = drag.win[1] - drag.win[0];
                const dx = ((event.clientX - drag.x) / (box.width || 1)) * span;
                let a = drag.win[0] - dx;
                let b = drag.win[1] - dx;
                if (a < 0) { b -= a; a = 0; }
                if (b > 1) { a -= b - 1; b = 1; }
                win = [a, b];
                render();
                return;
            }
            setHover(nearestIndex(distanceAt(event.clientX)));
        }
        function onDown(event) {
            if (!model) return;
            if (event.pointerType === 'touch') {
                try { svg.setPointerCapture(event.pointerId); } catch (e) { /* not capturable */ }
                setHover(nearestIndex(distanceAt(event.clientX)));
                return;
            }
            drag = { x: event.clientX, win: [win[0], win[1]] };
        }
        function onUp() {
            drag = null;
        }
        function onLeave(event) {
            drag = null;
            if (event.pointerType !== 'touch') setHover(null);
        }
        function onWheel(event) {
            event.preventDefault();
            event.stopPropagation();
            if (!model || !fullDistanceM) return;
            const d = distanceAt(event.clientX) / fullDistanceM;
            const factor = event.deltaY > 0 ? 1.25 : 0.8;
            let a = d - (d - win[0]) * factor;
            let b = d + (win[1] - d) * factor;
            if (b - a > 1) { a = 0; b = 1; }
            if (b - a < MIN_WINDOW) return;
            if (a < 0) { b -= a; a = 0; }
            if (b > 1) { a -= b - 1; b = 1; }
            win = [a, b];
            render();
        }
        function onDoubleClick() {
            win = [0, 1];
            render();
        }
        svg.addEventListener('pointermove', onMove);
        svg.addEventListener('pointerdown', onDown);
        svg.addEventListener('pointerup', onUp);
        svg.addEventListener('pointercancel', onUp);
        svg.addEventListener('pointerleave', onLeave);
        svg.addEventListener('dblclick', onDoubleClick);
        svg.addEventListener('wheel', onWheel, { passive: false });
        let observer = null;
        if (typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(() => { measure(); render(); });
            observer.observe(host);
        }

        function render() {
            if (!model) {
                svg.innerHTML = '';
                return;
            }
            const points = model.points;
            if (valid.length < 2) {
                svg.innerHTML = '';
                return;
            }
            const mast = model.mastHeightM || 0;
            const startElev = valid[0].elevation + mast;
            const endElev = valid[valid.length - 1].elevation + mast;
            const losAt = (d) => startElev + ((endElev - startElev) * d) / (fullDistanceM || 1);
            let minE = Infinity;
            let maxE = -Infinity;
            valid.forEach((p) => { minE = Math.min(minE, p.elevation); maxE = Math.max(maxE, p.elevation); });
            if (model.showLineOfSight) {
                minE = Math.min(minE, startElev, endElev);
                maxE = Math.max(maxE, startElev, endElev);
            }
            if (maxE === minE) { maxE += 1; minE -= 1; }
            const margin = (maxE - minE) * 0.08;
            minE -= margin;
            maxE += margin;
            const d0 = win[0] * fullDistanceM;
            const d1 = win[1] * fullDistanceM;
            const x = (d) => PAD.l + (d1 > d0 ? (d - d0) / (d1 - d0) : 0) * (W - PAD.l - PAD.r);
            const y = (e) => PAD.t + (1 - (e - minE) / (maxE - minE)) * (H - PAD.t - PAD.b);
            const floor = (H - PAD.b).toFixed(1);
            const at = (p) => x(p.distanceM).toFixed(1) + ',' + y(p.elevation).toFixed(1);

            const eStep = niceStep(maxE - minE, 4);
            const dStep = niceStep(d1 - d0, W > 700 ? 10 : 5);
            const eTicks = [];
            for (let e = Math.ceil(minE / eStep) * eStep; e <= maxE; e += eStep) eTicks.push(e);
            const dTicks = [];
            for (let d = Math.ceil(d0 / dStep) * dStep; d <= d1; d += dStep) if (d > d0) dTicks.push(d);
            const exaggeration = ((H - PAD.t - PAD.b) / (maxE - minE)) / ((W - PAD.l - PAD.r) / Math.max(d1 - d0, 1e-9));

            const terrainLine = valid.map(at).join(' ');
            const areaPath = 'M ' + x(valid[0].distanceM).toFixed(1) + ',' + floor + ' L ' + valid.map(at).join(' L ') + ' L ' + x(fullDistanceM).toFixed(1) + ',' + floor + ' Z';

            let intrusions = '';
            if (model.showLineOfSight) {
                for (let i = 1; i < valid.length; i++) {
                    const a = valid[i - 1];
                    const b = valid[i];
                    if (a.elevation > losAt(a.distanceM) || b.elevation > losAt(b.distanceM)) {
                        intrusions += '<path d="M ' + at(a) + ' L ' + at(b) + '" fill="none" stroke="#ef4444" stroke-width="2" vector-effect="non-scaling-stroke"/>';
                    }
                }
            }

            let slopeArea = '';
            let slopeLines = '';
            let grades = null;
            const classes = model.classes || [];
            if (model.colorBySlope && classes.length) {
                grades = window.DetectLabToolsElevation.profileSlopes(points).grades;
                const lines = classes.map(() => []);
                const areas = classes.map(() => []);
                window.DetectLabToolsElevation.slopeSegments(points, grades, classes).forEach((segment) => {
                    const a = points[segment.from];
                    const b = points[segment.to];
                    const xa = x(a.distanceM).toFixed(1);
                    const ya = y(a.elevation).toFixed(1);
                    const xb = x(b.distanceM).toFixed(1);
                    const yb = y(b.elevation).toFixed(1);
                    lines[segment.band].push('M ' + xa + ',' + ya + ' L ' + xb + ',' + yb);
                    areas[segment.band].push('M ' + xa + ',' + floor + ' L ' + xa + ',' + ya + ' L ' + xb + ',' + yb + ' L ' + xb + ',' + floor + ' Z');
                });
                areas.forEach((list, k) => {
                    if (list.length) slopeArea += '<path d="' + list.join(' ') + '" fill="' + classes[k].color + '" fill-opacity="0.3" stroke="' + classes[k].color + '" stroke-opacity="0.3" stroke-width="0.5"/>';
                });
                lines.forEach((list, k) => {
                    if (list.length) slopeLines += '<path d="' + list.join(' ') + '" fill="none" stroke="' + classes[k].color + '" stroke-width="3.5" stroke-linecap="round" vector-effect="non-scaling-stroke"/>';
                });
            }

            const hovered = hoverIdx !== null && points[hoverIdx] && points[hoverIdx].elevation !== null ? points[hoverIdx] : null;
            let readout = '';
            if (hovered) {
                const hx = x(hovered.distanceM);
                readout = '<line x1="' + hx.toFixed(1) + '" y1="' + PAD.t + '" x2="' + hx.toFixed(1) + '" y2="' + (H - PAD.b) + '" stroke="currentColor" stroke-opacity="0.4" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
                    '<circle cx="' + hx.toFixed(1) + '" cy="' + y(hovered.elevation).toFixed(1) + '" r="3.5" fill="#ffffff" stroke="#111827" stroke-width="1.25" vector-effect="non-scaling-stroke"/>';
            }
            const readoutText = hovered
                ? short(hovered.distanceM) + ' · ' + hovered.elevation.toFixed(0) + ' m' +
                    (grades && grades[hoverIdx] !== null && grades[hoverIdx] !== undefined ? ' · ' + window.DetectLabToolsElevation.formatGrade(grades[hoverIdx], model.unit || '%') : '')
                : '';

            svg.setAttribute('aria-label', 'Terrain elevation profile along ' + short(fullDistanceM) + ', from ' + valid[0].elevation.toFixed(0) + ' m to ' + valid[valid.length - 1].elevation.toFixed(0) + ' m');
            svg.innerHTML =
                '<defs><clipPath id="tl-profile-clip"><rect x="' + PAD.l + '" y="' + PAD.t + '" width="' + (W - PAD.l - PAD.r) + '" height="' + (H - PAD.t - PAD.b) + '"/></clipPath></defs>' +
                '<rect x="' + PAD.l + '" y="' + PAD.t + '" width="' + (W - PAD.l - PAD.r) + '" height="' + (H - PAD.t - PAD.b) + '" fill="none" stroke="currentColor" stroke-opacity="0.15" stroke-width="1"/>' +
                '<g clip-path="url(#tl-profile-clip)">' +
                eTicks.map((e) => '<line x1="' + PAD.l + '" x2="' + (W - PAD.r) + '" y1="' + y(e).toFixed(1) + '" y2="' + y(e).toFixed(1) + '" stroke="currentColor" stroke-opacity="0.12" stroke-width="1" vector-effect="non-scaling-stroke"/>').join('') +
                dTicks.map((d) => '<line x1="' + x(d).toFixed(1) + '" x2="' + x(d).toFixed(1) + '" y1="' + PAD.t + '" y2="' + (H - PAD.b) + '" stroke="currentColor" stroke-opacity="0.12" stroke-width="1" vector-effect="non-scaling-stroke"/>').join('') +
                (model.colorBySlope && classes.length ? slopeArea : '<path d="' + areaPath + '" fill="currentColor" fill-opacity="0.08"/>') +
                slopeLines +
                '<polyline points="' + terrainLine + '" fill="none" stroke="currentColor" stroke-opacity="0.7" stroke-width="' + (slopeLines ? 1 : 1.25) + '" vector-effect="non-scaling-stroke"/>' +
                (model.showLineOfSight ? '<line x1="' + x(0).toFixed(1) + '" y1="' + y(startElev).toFixed(1) + '" x2="' + x(fullDistanceM).toFixed(1) + '" y2="' + y(endElev).toFixed(1) + '" stroke="#f59e0b" stroke-width="1.25" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>' : '') +
                intrusions +
                '<circle cx="' + x(0).toFixed(1) + '" cy="' + y(valid[0].elevation).toFixed(1) + '" r="3" fill="#ef4444"/>' +
                '<circle cx="' + x(fullDistanceM).toFixed(1) + '" cy="' + y(valid[valid.length - 1].elevation).toFixed(1) + '" r="2.5" fill="#ffffff" stroke="#ef4444" stroke-width="1.5"/>' +
                readout +
                '</g>' +
                (hovered ? '<text x="' + Math.min(W - PAD.r - 2, Math.max(PAD.l + 2, x(hovered.distanceM))).toFixed(1) + '" y="' + (PAD.t + 18) + '" font-size="9" fill="currentColor" text-anchor="' + (x(hovered.distanceM) > W / 2 ? 'end' : 'start') + '">' + esc(readoutText) + '</text>' : '') +
                eTicks.filter((e) => y(e) > PAD.t + 9 && y(e) < H - PAD.b - 10).map((e) => '<text x="' + (PAD.l + 2) + '" y="' + (y(e) - 2).toFixed(1) + '" font-size="8" fill="currentColor" fill-opacity="0.6">' + esc(tickText(e, eStep)) + '</text>').join('') +
                dTicks.filter((d) => x(d) > PAD.l + 24 && x(d) < W - PAD.r - 44).map((d) => '<text x="' + (x(d) + 2).toFixed(1) + '" y="' + (H - PAD.b - 2) + '" font-size="8" fill="currentColor" fill-opacity="0.6">' + esc(tickText(d, dStep)) + '</text>').join('') +
                '<text x="' + (PAD.l + 2) + '" y="' + (PAD.t + 8) + '" font-size="8" fill="currentColor" fill-opacity="0.6"><title>How much taller the relief is drawn than it is, against the horizontal scale</title>vertical ×' + (exaggeration >= 10 ? exaggeration.toFixed(0) : exaggeration.toFixed(1)) + '</text>' +
                '<text x="' + (W - PAD.r - 2) + '" y="' + (H - PAD.b - 2) + '" font-size="9" fill="currentColor" fill-opacity="0.6" text-anchor="end">' + esc(win[0] > 0 || win[1] < 1 ? short(d0) + ' – ' + short(d1) : short(fullDistanceM)) + '</text>';
        }

        /** A new profile (or the same one with other options). False when
         *  there is too little data to draw. */
        function update(next) {
            const sameLine = model && next && model.key && model.key === next.key;
            model = next || null;
            valid = model ? model.points.filter((p) => p.elevation !== null) : [];
            fullDistanceM = valid.length ? valid[valid.length - 1].distanceM : 0;
            if (!sameLine) {
                win = [0, 1];
                hoverIdx = null;
            }
            measure();
            render();
            return valid.length >= 2;
        }
        function destroy() {
            if (observer) observer.disconnect();
            svg.removeEventListener('pointermove', onMove);
            svg.removeEventListener('pointerdown', onDown);
            svg.removeEventListener('pointerup', onUp);
            svg.removeEventListener('pointercancel', onUp);
            svg.removeEventListener('pointerleave', onLeave);
            svg.removeEventListener('dblclick', onDoubleClick);
            svg.removeEventListener('wheel', onWheel);
            svg.remove();
        }
        return { update, destroy, svg };
    }

    window.DetectLabToolsProfileChart = { create };
})();
