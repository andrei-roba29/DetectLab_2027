'use strict';
/* LiDAR Scanner cross-validation: Scan in 'cross' mode runs ALL FOUR
 * engines (ADAF, Tumulus, Prospector, Vilbig) over the same disc, pools
 * their dual-DEM-confirmed candidates, and reports each agreed place
 * ONCE — framed by the intersection of the agreeing models' outlines —
 * with the vote probability: 4/4 models = 100%, 3/4 = 75%, 2/4 = 50%.
 * A place seen by a single model is still shown, yellow, labelled only
 * '<50% șanse' — never an invented percentage like '25%'. The old
 * pick-one-model options must not exist any more. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const SCANNER = read('js/lidar-scanner.js');

/* ── geometry helpers for fixtures ─────────────────────────────────────── */

function ring(lat, lng, radiusM, points) {
    const n = points || 16, out = [];
    const dLat = radiusM / 111320;
    const dLng = radiusM / Math.max(1, 111320 * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i < n; i++) {
        const t = i / n * Math.PI * 2;
        out.push([lat + dLat * Math.sin(t), lng + dLng * Math.cos(t)]);
    }
    return out;
}

function squareRing(clat, clng, halfM) {
    const dLat = halfM / 111320;
    const dLng = halfM / Math.max(1, 111320 * Math.cos(clat * Math.PI / 180));
    return [
        [clat - dLat, clng - dLng], [clat - dLat, clng + dLng],
        [clat + dLat, clng + dLng], [clat + dLat, clng - dLng]
    ];
}

function distM(aLat, aLng, bLat, bLng) {
    const dx = (bLng - aLng) * 111320 * Math.cos((aLat + bLat) / 2 * Math.PI / 180);
    const dy = (bLat - aLat) * 111320;
    return Math.hypot(dx, dy);
}

function cand(over) {
    return Object.assign({
        lat: 45.0, lng: 25.0, kind: 'barrow', diameterM: 40, reliefM: 2.4,
        score: 0.9, matchDistM: 10, footprint: null, footprintHoles: null
    }, over || {});
}

/* ── harness: the vm DOM of test-lidar-scanner-adaf.js §5, with all four
      engine globals stubbed by fixtures (no DEM is fetched) ───────────── */

async function loadCrossval(fixtures, opts) {
    opts = opts || {};
    const calls = [];
    const elements = {};
    function el(id) {
        if (!elements[id]) {
            elements[id] = {
                id, value: id === 'lidarScannerDistance' ? '10' : '', textContent: '',
                style: {}, listeners: {}, checked: false,
                classList: {
                    _s: new Set(),
                    add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
                    toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
                    contains(c) { return this._s.has(c); }
                },
                addEventListener(t, fn) { this.listeners[t] = fn; },
                removeEventListener() {},
                dispatch(t) { if (this.listeners[t]) this.listeners[t].call(this); }
            };
        }
        return elements[id];
    }
    el('lidarScannerMode').value = 'cross';

    const added = [];
    const handlers = {};
    const mockMap = {
        on(e, fn) { handlers[e] = fn; }, off() {},
        createPane() { return { style: {} }; },
        getPane(n) { return { style: {} }; },
        addLayer(l) { added.push(l); return this; },
        removeLayer() { return this; },
        fitBounds() {}
    };
    const L = {
        circle(latlng, options) {
            const o = { latlng, options, bindTooltip() { return this; }, bindPopup() { return this; }, addTo(m) { m.addLayer(this); return this; }, setRadius() {}, setStyle() {} };
            return o;
        },
        polygon(latlngs, options) {
            const o = { latlngs, options, bindTooltip() { return this; }, bindPopup() { return this; }, addTo(m) { m.addLayer(this); return this; }, setRadius() {}, setStyle() {} };
            return o;
        },
        marker(latlng, options) {
            return { latlng, options, bindTooltip() { return this; }, addTo(m) { m.addLayer(this); return this; } };
        },
        divIcon(o) { return o; },
        canvas(o) { return { options: o }; },
        layerGroup() {
            const layers = [];
            return { layers, addLayer(l) { layers.push(l); }, clearLayers() { layers.length = 0; }, addTo(m) { m.addLayer(this); return this; } };
        },
        latLngBounds() { return { pad() { return this; } }; }
    };

    function engineStub(ns) {
        return {
            detectForPoint(lat, lng, radiusM) {
                calls.push({ engine: ns, lat, lng, radiusM });
                const fx = fixtures[ns];
                if (fx && fx.__reject) return Promise.reject(new Error(fx.__reject));
                return Promise.resolve({
                    confirmed: (fx && fx.confirmed) || [],
                    bySource: {
                        mapterhorn: { candidates: [{}], cellM: 5 },
                        esri: { candidates: [{}], cellM: 5 }
                    },
                    attributions: []
                });
            }
        };
    }

    const windowMock = {
        _dlMap: mockMap,
        _localLayerData: {},
        DetectLabAdaf: engineStub('DetectLabAdaf'),
        DetectLabTumulus: engineStub('DetectLabTumulus'),
        DetectLabProspector: engineStub('DetectLabProspector'),
        DetectLabVilbig: engineStub('DetectLabVilbig')
    };
    if (opts.omitEngines) {
        delete windowMock.DetectLabAdaf;
        delete windowMock.DetectLabTumulus;
        delete windowMock.DetectLabProspector;
        delete windowMock.DetectLabVilbig;
    }
    const sandbox = {
        console, Promise, Math, JSON, setTimeout, clearTimeout,
        document: {
            readyState: 'complete', addEventListener() {},
            getElementById: (id) => el(id),
            body: { classList: { toggle() {} } }
        },
        window: windowMock,
        L,
        LidarGeo: { scan: () => [], load_points: () => [] },
        fetch: () => Promise.reject(new Error('no CSV in cross-validation mode'))
    };
    windowMock.window = windowMock;
    windowMock.document = sandbox.document;
    sandbox.window.requestAnimationFrame = (fn) => fn();
    vm.createContext(sandbox);
    vm.runInContext(SCANNER, sandbox, { filename: 'lidar-scanner.js' });

    const api = windowMock._lidarScannerApi;
    assert.ok(api, 'scanner API installed');
    assert.equal(api.getMode(), 'cross', 'the mode select steers the scanner to cross-validation');

    el('lidarScannerToggle').checked = true;
    el('lidarScannerToggle').dispatch('change');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(typeof handlers.click, 'function', 'map click handler registered after toggle on');
    handlers.click({ latlng: { lat: 45.0, lng: 25.0 } });
    el('lidarScannerRun').dispatch('click');

    return { api, el, calls, added };
}

async function waitForStatus(env, needle, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 4000)) {
        if (env.el('lidarScannerStatus').textContent.indexOf(needle) !== -1) return true;
        await new Promise(r => setTimeout(r, 10));
    }
    return env.el('lidarScannerStatus').textContent.indexOf(needle) !== -1;
}

function everywhereOf(env) {
    const all = env.added.slice();
    env.added.forEach(l => { if (l && l.layers) all.push(...l.layers); });
    return all;
}

function drawnPolygons(env) {
    return everywhereOf(env).filter(l => l && Array.isArray(l.latlngs));
}

function drawnCircles(env) {
    return everywhereOf(env).filter(l => l && Array.isArray(l.latlng) && l.options &&
        typeof l.options.radius === 'number');
}

/* '<50% șanse' is the label itself; ANY other numeric percentage on a
   single-model result would be an invented probability. */
function assertNoInventedPercent(text, what) {
    const stripped = text.split('<50% șanse').join('');
    assert.ok(!/\d+\s*%/.test(stripped), what + ' carries no invented percentage: ' + text);
}

(async () => {
    /* ── wiring: the method select offers cross-validation, not a model ── */
    const html = read('index.html');
    assert.ok(html.includes('<option value="cross">'), 'the method select offers cross-validation');
    for (const v of ['adaf', 'tumulus', 'prospector', 'vilbig']) {
        assert.ok(!html.includes('<option value="' + v + '">'),
            'no pick-one-model option remains for ' + v);
    }
    assert.ok(html.includes('<option value="catalog" selected>'), 'catalogue points stay the default method');
    assert.ok(SCANNER.includes('runCrossValidation'), 'the scanner runs the cross-validation');
    assert.ok(SCANNER.includes('CV_ENGINES'), 'the cross-validation runs the four-engine roster');
    assert.ok(SCANNER.includes('<50% șanse'), 'single-model results are labelled <50% șanse');
    for (const ns of ['DetectLabAdaf', 'DetectLabTumulus', 'DetectLabProspector', 'DetectLabVilbig']) {
        assert.ok(SCANNER.includes("'" + ns + "'"), 'the scanner references ' + ns);
    }
    console.log('  ✓ wiring: cross-validation option, no single-model pick, four engines referenced');

    /* ── 4/4 agreement → 100% framed by the intersection; 1/4 → yellow ── */
    const adafSquare = squareRing(45.0, 25.0, 30);   /* 60×60 m outline */
    const envA = await loadCrossval({
        DetectLabAdaf: { confirmed: [
            cand({ footprint: adafSquare }),
            cand({ lat: 45.0030, lng: 25.0030, reliefM: 1.8 })
        ] },
        DetectLabTumulus: { confirmed: [
            cand({ lat: 45.0002, lng: 25.0003, kind: 'kurgan', diameterM: 44, reliefM: 3.1 })
        ] },
        DetectLabProspector: { confirmed: [
            cand({ lat: 45.0001, lng: 24.9998, kind: 'mound', diameterM: 38, reliefM: 2.0 })
        ] },
        DetectLabVilbig: { confirmed: [
            cand({ kind: 'earthwork', reliefM: 2.2 })
        ] }
    });
    assert.ok(await waitForStatus(envA, 'Cross-validation / Cross-validare:'),
        'the cross-validation summary settles: ' + envA.el('lidarScannerStatus').textContent);

    assert.equal(envA.calls.length, 4, 'all four engines ran');
    assert.deepEqual(envA.calls.map(c => c.engine).sort(),
        ['DetectLabAdaf', 'DetectLabProspector', 'DetectLabTumulus', 'DetectLabVilbig'],
        'each engine was asked once');
    assert.ok(envA.calls.every(c => c.lat === 45.0 && c.lng === 25.0 && c.radiusM === 10000),
        'every engine scanned the same disc');

    const pointsA = envA.api.getResultPoints();
    assert.equal(pointsA.length, 2, 'two places: the agreed one and the lone one');

    const agreed = pointsA.find(p => p.probability === 100);
    assert.ok(agreed, 'the four-model place is reported at 100%');
    assert.ok(agreed.category.indexOf('100%') !== -1, 'its label carries the 100%: ' + agreed.category);
    assert.equal(agreed.cvEngines.length, 4, 'all four engines are credited');
    assert.ok(Array.isArray(agreed.footprint) && agreed.footprint.length >= 3,
        'the agreed place is framed by its intersection outline');
    assert.notEqual(JSON.stringify(agreed.footprint), JSON.stringify(adafSquare),
        'the framed outline is the intersection, not ADAF\u2019s square alone');
    /* These four centres sit up to ~32 m apart — inside the clustering
       tolerance, but their circles only just touch, so the strict
       intersection is a sliver: the frame falls back to the smallest
       member\u2019s circle (r 19 m) on the shared centre instead of hiding
       the earthwork inside a hairline. Either way every vertex stays in
       the agreed neighbourhood and the radius matches the smallest model. */
    agreed.footprint.forEach(pt => {
        assert.ok(distM(45.0, 25.0, pt[0], pt[1]) <= 30,
            'every frame vertex stays within the agreed place');
    });
    assert.ok(agreed.radiusM >= 15 && agreed.radiusM < 21,
        'the framed radius matches the smallest agreeing model: ' + agreed.radiusM);
    const centreDist = distM(45.0, 25.0, agreed.lat, agreed.lng);
    assert.ok(centreDist < 40, 'the framed place sits on the agreed centre (' + Math.round(centreDist) + ' m)');

    const lone = pointsA.find(p => p.probability === 0);
    assert.ok(lone, 'the single-model place is kept at <50%');
    assert.ok(lone.category.indexOf('<50% șanse') !== -1,
        'the single-model label is "<50% șanse": ' + lone.category);
    assertNoInventedPercent(lone.category, 'the single-model category');
    assertNoInventedPercent(lone.name, 'the single-model description');
    assert.deepEqual(lone.cvEngines, ['adaf'], 'only ADAF saw the lone place');

    const statusA = envA.el('lidarScannerStatus').textContent;
    assert.ok(statusA.indexOf('@100%') !== -1, 'the status counts the 100% tier: ' + statusA);
    assert.ok(statusA.indexOf('<50% șanse') !== -1, 'the status counts the yellow tier: ' + statusA);

    const polysA = drawnPolygons(envA);
    assert.ok(polysA.some(p => p.options.color === '#8cff66'), 'the consensus ring draws green');
    const circlesA = drawnCircles(envA);
    assert.ok(circlesA.some(c => c.options.color === '#ffd60a'),
        'the single-model ring draws yellow');
    console.log('  ✓ tiers: 4/4 = 100% framed by the intersection, 1/4 = yellow "<50% șanse" (no invented %)');

    /* ── the 3D bridge carries the tiers ── */
    const bridge = envA.api.resultsFeatures3d();
    assert.ok(bridge && bridge.geojson && Array.isArray(bridge.geojson.features),
        'the 3D bridge mirrors the cross-validation results');
    const polyFeats = bridge.geojson.features.filter(f => f.properties && f.properties.kind === 'lidar-result');
    const pointFeats = bridge.geojson.features.filter(f => f.properties && f.properties.kind === 'lidar-result-point');
    assert.equal(polyFeats.length, 2, 'two result polygons reach 3D');
    assert.deepEqual(polyFeats.map(f => f.properties.color).sort(), ['#8cff66', '#ffd60a'],
        'the consensus paints green and the single-model yellow in 3D');
    const loneLabel = pointFeats.map(f => f.properties.label).find(l => l && l.indexOf('<50% șanse') !== -1);
    assert.ok(loneLabel, 'the yellow tier reaches 3D labelled');
    assertNoInventedPercent(loneLabel, 'the 3D point label');
    console.log('  ✓ 3D bridge: consensus green, single-model yellow, labels carried');

    /* ── 3/4 → 75%, 2/4 → 50%, same-place grouping across engines ── */
    const envB = await loadCrossval({
        DetectLabAdaf: { confirmed: [
            cand({ lat: 45.0010, lng: 25.0010 }),
            cand({ lat: 45.0020, lng: 25.0020 })
        ] },
        DetectLabTumulus: { confirmed: [
            cand({ lat: 45.00105, lng: 25.00095, kind: 'kurgan', diameterM: 42 }),
            cand({ lat: 45.0021, lng: 25.0019, kind: 'kurgan', diameterM: 42 })
        ] },
        DetectLabProspector: { confirmed: [
            cand({ lat: 45.00095, lng: 25.00105, kind: 'line', diameterM: 38 })
        ] },
        DetectLabVilbig: { confirmed: [
            cand({ lat: 45.0100, lng: 25.0100, kind: 'earthwork' })
        ] }
    });
    assert.ok(await waitForStatus(envB, 'Cross-validation / Cross-validare:'),
        'the tier summary settles: ' + envB.el('lidarScannerStatus').textContent);
    const pointsB = envB.api.getResultPoints();
    assert.deepEqual(pointsB.map(p => p.probability).sort((x, y) => y - x), [75, 50, 0],
        'three places: 3 models = 75%, 2 models = 50%, 1 model = <50%');
    const p75 = pointsB.find(p => p.probability === 75);
    assert.ok(p75.category.indexOf('75%') !== -1, 'the 75% label carries its percentage');
    assert.equal(p75.cvEngines.length, 3, 'the 75% result credits its three models');
    /* With centres ~10 m apart the true intersection exists: every frame
       vertex lies inside EACH agreeing model\u2019s circle, and the framed
       core is smaller than the smallest member (Prospector r 19 m). */
    assert.ok(Array.isArray(p75.footprint) && p75.footprint.length >= 3,
        'the 75% place is framed by the intersection outline');
    const members75 = [
        { lat: 45.0010, lng: 25.0010, r: 20 },
        { lat: 45.00105, lng: 25.00095, r: 21 },
        { lat: 45.00095, lng: 25.00105, r: 19 }
    ];
    p75.footprint.forEach(pt => {
        members75.forEach(m => {
            assert.ok(distM(m.lat, m.lng, pt[0], pt[1]) <= m.r + 1,
                'every intersection vertex lies inside every agreeing model');
        });
    });
    assert.ok(p75.radiusM > 3 && p75.radiusM < 19,
        'the common core is smaller than the smallest member: ' + p75.radiusM);
    const p50 = pointsB.find(p => p.probability === 50);
    assert.ok(p50.category.indexOf('50%') !== -1, 'the 50% label carries its percentage');
    assert.equal(p50.cvEngines.length, 2, 'the 50% result credits its two models');
    assert.ok(drawnCircles(envB).filter(c => c.options.color === '#ffd60a').length === 1,
        'only the single-model place draws yellow');
    console.log('  ✓ tiers: 3/4 = 75%, 2/4 = 50%, grouped by place across engines');

    /* ── a rejecting engine never sinks the others ── */
    const envC = await loadCrossval({
        DetectLabAdaf: { confirmed: [cand({})] },
        DetectLabTumulus: { confirmed: [
            cand({ lat: 45.0002, lng: 25.0002, kind: 'kurgan', diameterM: 44 })
        ] },
        DetectLabProspector: { confirmed: [] },
        DetectLabVilbig: { __reject: 'DEM unreachable' }
    });
    assert.ok(await waitForStatus(envC, 'failed / eșuat'),
        'the failed engine is reported, not hidden: ' + envC.el('lidarScannerStatus').textContent);
    const pointsC = envC.api.getResultPoints();
    assert.equal(pointsC.length, 1, 'the agreeing pair survives the failed engine');
    assert.equal(pointsC[0].probability, 50, 'ADAF + Tumulus alone are a 50% consensus');
    assert.ok(envC.el('lidarScannerStatus').textContent.indexOf('Vilbig') !== -1,
        'the status names the failed engine');
    console.log('  ✓ resilience: a rejecting engine never blocks the consensus of the others');

    /* ── detector JSON can contain numeric strings / a bad vertex: the
       3D bridge must normalise or fall back, never throw and hide the result. */
    const stringRing = squareRing(45.0, 25.0, 30).map((pt, i) =>
        i === 0 ? [String(pt[0]), String(pt[1])] : pt);
    const envE = await loadCrossval({
        DetectLabAdaf: { confirmed: [cand({ footprint: stringRing })] },
        DetectLabTumulus: { confirmed: [] },
        DetectLabProspector: { confirmed: [] },
        DetectLabVilbig: { confirmed: [] }
    });
    assert.ok(await waitForStatus(envE, 'Cross-validation / Cross-validare:'),
        'the numeric-string footprint scan settles');
    const pointsE = envE.api.getResultPoints();
    assert.equal(pointsE.length, 1, 'the single-model result survives');
    let bridgeE;
    assert.doesNotThrow(() => { bridgeE = envE.api.resultsFeatures3d(); },
        'numeric strings must not reach toFixed() in the 3D stamp');
    const resultE = bridgeE.geojson.features.find(f => f.properties.kind === 'lidar-result');
    assert.ok(resultE && resultE.geometry.type === 'Polygon', 'the footprint reaches 3D');
    const ringE = resultE.geometry.coordinates[0];
    assert.ok(ringE.length >= 4 && ringE.every(pt => pt.length === 2 &&
        typeof pt[0] === 'number' && typeof pt[1] === 'number' && isFinite(pt[0]) && isFinite(pt[1])),
    'GeoJSON coordinates are finite numbers, not numeric strings');
    assert.deepEqual(ringE[0], ringE[ringE.length - 1], 'the footprint ring is closed');
    pointsE[0].footprint = [[45, 25], [null, 25], [45, 26], [46, 25]];
    const fallbackE = envE.api.resultsFeatures3d();
    const fallbackRing = fallbackE.geojson.features.find(f => f.properties.kind === 'lidar-result').geometry.coordinates[0];
    assert.equal(fallbackRing.length, 33, 'an invalid footprint falls back to the 32-segment ground circle');
    console.log('  ✓ 3D robustness: numeric strings normalised; malformed footprints fall back safely');

    /* ── no engine at all: honest refusal, no fake results ── */
    const envD = await loadCrossval({}, { omitEngines: true });
    assert.ok(await waitForStatus(envD, 'No detector model is available'),
        'the scanner refuses honestly: ' + envD.el('lidarScannerStatus').textContent);
    assert.equal(envD.api.getResultPoints().length, 0, 'no results are invented');
    console.log('  ✓ resilience: with no engine available the scan refuses instead of inventing');

    console.log('PASS test-lidar-scanner-crossval');
})().catch(err => {
    console.error('FAIL test-lidar-scanner-crossval');
    console.error(err && err.stack || err);
    process.exit(1);
});
