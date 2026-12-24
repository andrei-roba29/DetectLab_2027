// ADAF-style detection in the LIDAR Scanner (js/lidar-scanner-adaf.js):
// SLRM relief signal + geometric barrow/ringfort/enclosure detector, run
// separately on the World hillshade terrarium DEM and the Esri World Elevation
// LERC DEM, with only cross-confirmed candidates kept.
// Usage: node test-lidar-scanner-adaf.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const A = require('./js/lidar-scanner-adaf.js');

console.log('[Test] LIDAR Scanner ADAF detection (World hillshade + Esri LERC)...');

/* ── 1. the detector on synthetic relief ─────────────────────────────── */
{
    const W = 240, H = 240, CELL = 2; /* 480 m across, 2 m cells */
    function field(mound, ring) {
        const g = new Float32Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let v = 100 + 0.02 * (x - W / 2) + 0.01 * (H / 2 - y); /* gentle slope */
            if (mound) {
                const dx = x - mound[0], dy = y - mound[1];
                v += 2.6 * Math.exp(-(dx * dx + dy * dy) / (2 * 6 * 6));
            }
            if (ring) {
                const d = Math.hypot(x - ring[0], y - ring[1]);
                v += 1.8 * Math.exp(-((d - 15) ** 2) / (2 * 2 * 2));   /* bank at r=30 m */
                v += -1.1 * Math.exp(-((d - 19) ** 2) / (2 * 2 * 2));  /* ditch outside */
            }
            g[y * W + x] = v;
        }
        return g;
    }

    const found = A.detectFeatures(field([70, 70], [165, 165]), W, H, CELL, {});
    const barrow = found.find(c => c.kind === 'barrow');
    const ringfort = found.find(c => c.kind === 'ringfort');
    assert.ok(barrow, 'the gaussian mound is found as a barrow: ' + JSON.stringify(found));
    assert.ok(Math.abs(barrow.col - 70) <= 2 && Math.abs(barrow.row - 70) <= 2,
        'the barrow sits on the mound centre');
    assert.ok(barrow.diameterM > 15 && barrow.diameterM < 60,
        'barrow diameter is plausible (~' + Math.round(barrow.diameterM) + ' m)');
    assert.ok(barrow.reliefM >= 1.0, 'barrow relief clears a metre');
    assert.ok(ringfort, 'the banked ring is found as a ringfort: ' + JSON.stringify(found));
    assert.ok(Math.abs(ringfort.col - 165) <= 2 && Math.abs(ringfort.row - 165) <= 2,
        'the ringfort sits on the ring centre');
    assert.ok(Math.abs(ringfort.diameterM - 60) <= 14,
        'ringfort diameter matches the 30 m bank radius (~' + Math.round(ringfort.diameterM) + ' m)');

    assert.deepEqual(A.detectFeatures(field(null, null), W, H, CELL, {}), [],
        'a sloping but featureless DEM yields nothing');

    /* Segmentation on the two synthetic features: outlines, not discs. */
    assert.ok(Array.isArray(barrow.footprintCells) && barrow.footprintCells.length >= 8,
        'the barrow carries a segmented footprint contour, not just centre + diameter');
    const fpR = barrow.footprintCells.map(pt => Math.hypot(pt[0] - barrow.col, pt[1] - barrow.row) * CELL);
    assert.ok(Math.min(...fpR) > 4 && Math.max(...fpR) < 45,
        'the barrow footprint hugs the mound (radii ' + Math.min(...fpR).toFixed(0) + '-' + Math.max(...fpR).toFixed(0) + ' m)');
    assert.ok(Array.isArray(ringfort.footprintCells) && Array.isArray(ringfort.footprintHoleCells),
        'the banked ring carries outer + inner band contours for segmentation');
    const medRadius = (pts, cx, cy) => {
        const rs = pts.map(p => Math.hypot(p[0] - cx, p[1] - cy) * CELL).sort((a, b) => a - b);
        return rs[rs.length >> 1];
    };
    assert.ok(medRadius(ringfort.footprintCells, ringfort.col, ringfort.row) >
        medRadius(ringfort.footprintHoleCells, ringfort.col, ringfort.row) + 4,
        'the ring band outer edge sits clearly outside its inner edge');

    /* Flat but noisy: metres of correlated mosaic-style noise, no features.
     * The noise-adaptive floors must keep the detector silent here — with
     * the old absolute thresholds this field produced candidates. */
    const noisy = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let v = 100 + 0.02 * (x - W / 2) + 0.01 * (H / 2 - y);
        v += 1.5 * Math.sin(x * 0.11) * Math.cos(y * 0.09) + 1.1 * Math.sin((x + y) * 0.05 + 1.7) +
            0.8 * Math.cos(x * 0.21 - y * 0.13) + 0.6 * Math.sin(x * 0.31 + 2.0) * Math.sin(y * 0.27);
        noisy[y * W + x] = v;
    }
    assert.deepEqual(A.detectFeatures(noisy, W, H, CELL, {}), [],
        'correlated noise on flat ground yields no candidates (noise-adaptive floors)');

    /* An irregular ditch: radius wanders ±9 m around 60 m. The traced band
     * must follow the wandering centreline, not a perfect circle. */
    const irregular = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let v = 100 + 0.02 * (x - W / 2) + 0.01 * (H / 2 - y);
        const dx = x - 120, dy = y - 120;
        const d = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
        const ditchRCells = 30 + 3.5 * Math.sin(3 * th) + 1.5 * Math.sin(5 * th + 1.3);
        v += -1.7 * Math.exp(-((d - ditchRCells) ** 2) / (2 * 3 * 3));
        v += 0.9 * Math.exp(-((d - (ditchRCells + 5)) ** 2) / (2 * 2.5 * 2.5));
        irregular[y * W + x] = v;
    }
    const foundIrregular = A.detectFeatures(irregular, W, H, CELL, {});
    const ditch = foundIrregular.find(c => c.mode === 'ditch');
    assert.ok(ditch, 'the irregular ditch is found: ' + JSON.stringify(foundIrregular.map(c => c.kind + '/' + c.mode)));
    assert.ok(Array.isArray(ditch.footprintCells) && Array.isArray(ditch.footprintHoleCells),
        'the ditch is segmented as a band (outer + inner contours), not a radius circle');
    const ditchR = ditch.footprintCells.map(p => Math.hypot(p[0] - ditch.col, p[1] - ditch.row) * CELL);
    assert.ok(Math.max(...ditchR) / Math.min(...ditchR) > 1.25,
        'the traced ditch contour is irregular (radius spread x' + (Math.max(...ditchR) / Math.min(...ditchR)).toFixed(2) + ') — it follows the ditch');
    assert.ok(medRadius(ditch.footprintCells, ditch.col, ditch.row) > 40 &&
        medRadius(ditch.footprintCells, ditch.col, ditch.row) < 90,
        'the ditch band sits at roughly the true 60 m radius');
    assert.ok(medRadius(ditch.footprintHoleCells, ditch.col, ditch.row) <
        medRadius(ditch.footprintCells, ditch.col, ditch.row),
        'the ditch band inner contour lies inside the outer one');

    /* SLRM removes the plane, keeps the mound. */
    const relief = A.slrm(field([120, 120], null), W, H, CELL, 75);
    assert.ok(relief[120 * W + 120] > 1.5, 'SLRM peaks on the mound');
    assert.ok(Math.abs(relief[40 * W + 120]) < 0.05, 'SLRM is ~0 on the distant slope (interior point, full window)');
    console.log('  ✓ barrow + ringfort with segmented footprints; nothing on a bare slope or noisy flat ground; irregular ditch traced as a band');
}

/* ── 2. cross-source confirmation rules ──────────────────────────────── */
{
    const c = (lat, lng, kind, diameterM, reliefM) =>
        ({ lat, lng, kind, diameterM, reliefM, score: reliefM });
    const a = [c(46, 23, 'barrow', 30, 2.0), c(46.01, 23, 'ringfort', 40, 1.2)];
    const b = [c(46.0005, 23, 'barrow', 34, 1.6), c(46.0102, 23.0004, 'enclosure', 150, 1.1), c(46.02, 23, 'barrow', 30, 2.2)];
    const out = A.confirmCandidates(a, b);
    assert.equal(out.length, 1, 'only the matching barrow pair confirms (ring diameter ratio > 2.2 rejects, lone barrow unmatched)');
    assert.equal(out[0].kind, 'barrow');
    assert.ok(Math.abs(out[0].diameterM - 32) < 0.01, 'diameter is the two-source mean');
    assert.ok(out[0].matchDistM < 60, 'match distance reported');

    const ringPair = A.confirmCandidates(
        [c(46, 23, 'ringfort', 50, 1.0)], [c(46.0003, 23, 'enclosure', 80, 0.9)]);
    assert.equal(ringPair.length, 1, 'ringfort on one DEM + enclosure on the other still confirm (same ring feature)');
    assert.equal(ringPair[0].kind, 'ringfort', 'class resolved from the mean diameter (< 70 m)');

    const fpConfirmed = A.confirmCandidates(
        [{ lat: 46, lng: 23, kind: 'barrow', diameterM: 30, reliefM: 2, score: 2,
            footprint: [[46.001, 23.001], [46.002, 23.001], [46.002, 23.002], [46.001, 23.002]],
            footprintHoles: null }],
        [{ lat: 46.0004, lng: 23, kind: 'barrow', diameterM: 30, reliefM: 2, score: 2 }]);
    assert.equal(fpConfirmed.length, 1, 'footprint-carrying pair confirms');
    assert.ok(Math.abs(fpConfirmed[0].footprint[0][0] - 46.0012) < 1e-9,
        'the carried footprint is translated onto the confirmed midpoint');
    console.log('  ✓ confirmation: tolerance, class compatibility, diameter-ratio guard');
}

/* ── 3. the zoom follows the slider radius ───────────────────────────── */
{
    const z1 = A.zoomForRadius(500, 46);
    const z10 = A.zoomForRadius(10000, 46);
    assert.ok(z1 >= z10, 'a wider radius never uses a finer zoom');
    const range = A.tileRange(46, 23, 10000, z10);
    assert.ok((range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1) <= 81,
        'the tile window stays computable (<= 9x9) at 10 km');
    const cell10 = A.tileGroundM(z10, 46) / 256;
    assert.ok(cell10 < 30, 'cell stays finer than a 30 m DEM posting at 10 km (~' + cell10.toFixed(1) + ' m)');
    console.log('  ✓ zoomForRadius: 500 m -> z' + z1 + ', 10 km -> z' + z10 + ' (~' + cell10.toFixed(1) + ' m cells)');
}

/* ── 4. full two-source scan against a fake tile engine ───────────────── */
async function fakeScanTest() {
    const C = { lat: 46, lng: 23 };
    function elevationFor(moundsEastNorth) {
        return function (def, coords) {
            const g = new Float32Array(256 * 256);
            const cell = A.tileGroundM(coords.z, C.lat) / 256;
            for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
                const ll = A.latLngFromPixel(coords.x * 256 + x, coords.y * 256 + y, coords.z);
                const dxE = (ll.lng - C.lng) * 111320 * Math.cos(C.lat * Math.PI / 180);
                const dyN = (ll.lat - C.lat) * 110574;
                let v = 300 + 0.001 * dxE;
                for (const [mx, my] of moundsEastNorth) {
                    const ddx = dxE - mx, ddy = dyN - my;
                    v += 2.5 * Math.exp(-(ddx * ddx + ddy * ddy) / (2 * 12 * 12));
                }
                g[y * 256 + x] = v;
                void cell;
            }
            return Promise.resolve(g);
        };
    }
    const env = {
        sources: {
            mapterhorn: { attribution: '© World hillshade' },
            esri: { attribution: 'Esri World Elevation' }
        },
        elevation: (def, coords) => def.attribution.indexOf('World hillshade') !== -1
            ? elevationFor([[120, 80], [-220, -160]])(def, coords)   /* two mounds */
            : elevationFor([[120, 80]])(def, coords)                  /* only the shared one */
    };
    const result = await A.detectForPoint(C.lat, C.lng, 500, env);
    assert.equal(result.bySource.mapterhorn.candidates.length, 2, 'World hillshade sees both mounds');
    assert.equal(result.bySource.esri.candidates.length, 1, 'Esri sees only the shared mound');
    assert.equal(result.confirmed.length, 1, 'cross-check keeps only the candidate both DEMs confirm');
    const conf = result.confirmed[0];
    assert.equal(conf.kind, 'barrow');
    const targetLat = C.lat + 80 / 110574;
    const targetLng = C.lng + 120 / (111320 * Math.cos(C.lat * Math.PI / 180));
    assert.ok(Math.abs(conf.lat - targetLat) < 0.0005 && Math.abs(conf.lng - targetLng) < 0.0005,
        'the confirmed candidate lands on the shared mound (' + conf.lat.toFixed(5) + ', ' + conf.lng.toFixed(5) + ')');
    assert.ok(Array.isArray(conf.footprint) && conf.footprint.length >= 8,
        'the confirmed candidate carries its segmented footprint to the UI');
    let maxFpDist = 0;
    conf.footprint.forEach(pt => {
        const dM = Math.hypot((pt[0] - conf.lat) * 110574,
            (pt[1] - conf.lng) * 111320 * Math.cos(conf.lat * Math.PI / 180));
        if (dM > maxFpDist) maxFpDist = dM;
    });
    assert.ok(maxFpDist < 60,
        'the footprint hugs the shared mound through the full tile pipeline (max radius ' + Math.round(maxFpDist) + ' m)');
    assert.ok(result.attributions.length === 2, 'both source attributions ride along');

    await assert.rejects(
        A.detectForPoint(C.lat, C.lng, 500, { sources: { mapterhorn: {} }, elevation: env.elevation }),
        /Esri/, 'a missing Esri source refuses the cross-checked scan instead of silently degrading');
    console.log('  ✓ two-source scan: World hillshade 2 candidates, Esri 1, confirmed 1 at the right place');
}

/* ── 5. scanner integration in a vm DOM ───────────────────────────────── */
async function scannerIntegrationTest() {
    const elements = {};
    function el(id) {
        if (!elements[id]) {
            elements[id] = {
                id, value: id === 'lidarScannerDistance' ? '10' : '', textContent: '',
                style: {}, listeners: {}, checked: false,
                classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); }, contains(c) { return this._s.has(c); } },
                addEventListener(t, fn) { this.listeners[t] = fn; },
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
    const windowMock = {
        _dlMap: mockMap,
        _localLayerData: {},
        DetectLabAdaf: {
            detectForPoint: () => Promise.resolve({
                confirmed: [{
                    lat: 46.001, lng: 23.002, kind: 'barrow', diameterM: 80,
                    reliefM: 2.4, score: 2.4, matchDistM: 12,
                    footprint: [[46.0014, 23.0015], [46.0011, 23.0026], [46.0007, 23.0020], [46.0010, 23.0014]],
                    footprintHoles: null
                }],
                bySource: {
                    mapterhorn: { candidates: [{}], cellM: 5 },
                    esri: { candidates: [{}], cellM: 5 }
                },
                attributions: []
            })
        }
    };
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
        fetch: () => Promise.reject(new Error('no CSV in ADAF mode'))
    };
    windowMock.window = windowMock;
    windowMock.document = sandbox.document;
    sandbox.window.requestAnimationFrame = (fn) => fn();
    vm.createContext(sandbox);
    vm.runInContext(read('js/lidar-scanner.js'), sandbox);

    const api = windowMock._lidarScannerApi;
    assert.ok(api, 'scanner API installed');
    assert.equal(api.getMode(), 'cross', 'the mode select steers the scanner to cross-validation');
    el('lidarScannerToggle').checked = true;
    el('lidarScannerToggle').dispatch('change');   /* setActive(true): registers the map click */
    await new Promise(r => setTimeout(r, 10));      /* the rejected catalogue load settles */
    assert.equal(typeof handlers.click, 'function', 'map click handler registered after toggle on');
    handlers.click({ latlng: { lat: 46, lng: 23 } });
    el('lidarScannerRun').dispatch('click');
    await new Promise(r => setTimeout(r, 30));
    const everywhere = added.slice();
    added.forEach(l => { if (l && l.layers) everywhere.push(...l.layers); });
    const resultPolygons = everywhere.filter(l => l && Array.isArray(l.latlngs));
    assert.ok(resultPolygons.length >= 1, 'the confirmed ADAF candidate is drawn as its segmented footprint');
    assert.equal(JSON.stringify(resultPolygons[0].latlngs[0]),
        JSON.stringify([[46.0014, 23.0015], [46.0011, 23.0026], [46.0007, 23.0020], [46.0010, 23.0014]]),
        'the drawn polygon is the traced outline itself, not a circle around the centre');
    assert.equal(resultPolygons[0].options.color, '#ffd60a',
        'a candidate seen by one model only draws yellow (<50% șanse)');
    const resultCircles = everywhere.filter(l => l && l.options && Array.isArray(l.latlng) &&
        Math.abs(l.latlng[0] - 46.001) < 1e-9);
    assert.equal(resultCircles.length, 0, 'no radius circle substitutes for the segmented outline');
    assert.equal(api.getResultPoints().length, 1, 'the 3D bridge sees the ADAF result');
    assert.equal(api.getResultPoints()[0].radiusM, 40, 'the result point keeps the ADAF radius as fallback');
    assert.ok(Array.isArray(api.getResultPoints()[0].footprint), 'the result point carries the footprint');
    const bridge = api.resultsFeatures3d();
    assert.ok(bridge && bridge.geojson, 'the 3D bridge carries the ADAF result');
    const bridgePoly = bridge.geojson.features.find(f => f.geometry && f.geometry.type === 'Polygon');
    assert.ok(bridgePoly, 'the 3D bridge has a polygon feature');
    const bridgeRing = bridgePoly.geometry.coordinates[0];
    assert.equal(bridgeRing.length, 5, 'the bridge polygon closes the 4-point footprint ring');
    assert.ok(Math.abs(bridgeRing[0][0] - 23.0015) < 1e-9 && Math.abs(bridgeRing[0][1] - 46.0014) < 1e-9,
        'bridge coordinates are [lng, lat] of the traced footprint');
    assert.ok(el('lidarScannerStatus').textContent.indexOf('<50% șanse') !== -1,
        'the status reports the single-model result as <50% șanse: ' + el('lidarScannerStatus').textContent);
    console.log('  ✓ scanner cross-validation: a lone ADAF candidate draws its segmented footprint, draws yellow as <50% șanse (2D polygon + 3D bridge)');
}

/* ── 6. wiring in index.html / sw.js ──────────────────────────────────── */
{
    const html = read('index.html');
    const sw = read('sw.js');
    const scanner = read('js/lidar-scanner.js');
    const adaf = read('js/lidar-scanner-adaf.js');
    assert.ok(html.includes('id="lidarScannerMode"'), 'the method select exists in the row');
    assert.ok(html.includes('<option value="cross">'), 'the cross-validation method is offered (all four engines at once)');
    assert.ok(!html.includes('<option value="adaf">'), 'the old pick-one-model ADAF option is gone');
    assert.ok(html.includes('<option value="catalog" selected>'), 'catalogue points stay the default method');
    const at = (n) => html.indexOf('src="' + n);
    assert.ok(at('js/terrain-tiles.js') < at('js/lidar-scanner-adaf.js') &&
        at('js/lidar-scanner-adaf.js') < at('js/lidar-scanner.js'),
        'script order: DEM tile engine -> ADAF detector -> scanner');
    assert.ok(html.includes('js/lidar-scanner-adaf.js?v=20261223-adaf-segmentation'), 'index.html tags the ADAF module');
    assert.ok(sw.includes("'js/lidar-scanner-adaf.js?v=20261223-adaf-segmentation'"), 'sw.js precaches the ADAF module');
    assert.ok(sw.includes("'js/lidar-scanner.js?v=20261224-lidar-crossval'"), 'sw.js precaches the tagged scanner');
    assert.ok(scanner.includes('HERITAGE_RADIUS_M = 200'), 'the scanner guard distance is 200 m');
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 498, 'the service-worker shell is bumped (v' + cache + ')');
    assert.ok(scanner.includes('DetectLabAdaf') && scanner.includes('detectForPoint'),
        'the scanner branch calls the ADAF detector');
    assert.ok(scanner.includes('L.polygon'), 'the scanner draws ADAF footprints as traced polygons');
    assert.ok(scanner.includes('footprintRing3d'), 'the 3D bridge carries the footprint ring');
    assert.ok(adaf.includes('traceRingBand') && adaf.includes('contourRings'),
        'the detector segments features (marching-squares contours + traced ring bands)');
    assert.ok(adaf.includes('robustSigma'), 'detection floors adapt to the scene relief noise');
    assert.ok(scanner.includes('getMode: scannerMode'), 'the API exposes the current method');
    assert.ok(adaf.includes("'mapterhorn', 'esri'") || adaf.includes('"mapterhorn"') || adaf.includes('mapterhorn'),
        'the detector names both DEM sources');
    assert.ok(adaf.includes('terrainRasterSources') && adaf.includes('DLTerrainTiles'),
        'the detector reuses the app tile engine (terrarium + LERC decode)');
    assert.ok(!scanner.includes('pointsPromise = fetch(DATA_URL') === false, 'catalogue loading path intact');
    console.log('  ✓ wiring: method select, script order, tags, dual-source engine');
}

(async () => {
    await fakeScanTest();
    await scannerIntegrationTest();
    console.log('\nAll ADAF scanner checks passed.');
})().catch((err) => { console.error(err); process.exit(1); });
