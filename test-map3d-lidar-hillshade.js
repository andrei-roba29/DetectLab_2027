// Regression suite for the Hillshade row's settings on the 3D LiDAR relief.
//
// The Romanian LiDAR layers of the Hillshade row are lit live from the LiDAR
// elevation archive. In 3D the relief is the viewer's own hillshade layer
// (m3d-lidar-hillshade, over the DEM the terrain is draped on), and the row's
// settings — method, direction, altitude, exaggeration, colours — are its
// paint (js/terrain-gl.js hillshadePaint, the reference's computeHillshadePaint).
// The reference's lifecycle is what this file pins:
//
//   • a layer that is always mounted, hidden by layout.visibility when the row
//     is off or its opacity is 0;
//   • a parameter change is a paint write (no layer is rebuilt);
//   • a change of shape (scalar ⇄ array paint, another set of properties)
//     rebuilds the layer, in the same place in the order.
//
// Usage: node test-map3d-lidar-hillshade.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('[Test] the Hillshade row on the 3D LiDAR relief...');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const viewer = read('js/map3d-terrain.js');
const registrySource = read('js/layer-registry.js');
const mirrorSource = read('js/map3d-mirror.js');
const terrainGlSource = read('js/terrain-gl.js');
const terrainTilesSource = read('js/terrain-tiles.js');

/* ── a DOM that is only ever asked for the obvious ─────────────────────────── */
const stubElement = () => ({
    style: {}, dataset: {}, children: [], checked: false, value: '', textContent: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, removeEventListener() {},
    appendChild(c) { return c; }, removeChild() {}, insertBefore(c) { return c; }, contains() { return false; },
    querySelector() { return stubElement(); }, querySelectorAll() { return []; }, focus() {},
    parentNode: null, ownerDocument: null
});
const stubCanvas = () => ({
    width: 0, height: 0, style: {},
    /* The probe is honest here: WebGL2 is granted, and nothing else is. */
    getContext(kind) {
        return kind === 'webgl2' ? { getExtension() { return null; } } : null;
    },
    addEventListener() {}, removeEventListener() {}
});
const mapElement = stubElement();
mapElement.parentNode = stubElement();
const documentStub = {
    readyState: 'complete', hidden: false,
    head: stubElement(), body: stubElement(), documentElement: stubElement(),
    createElement(tag) { return tag === 'canvas' ? stubCanvas() : stubElement(); },
    getElementById(id) { return id === 'detectlab-map' ? mapElement : null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {}
};

/* ── a MapLibre map that records what the viewer does to it ───────────────── */
const anyValue = () =>
    new Proxy(function () {}, {
        get(target, prop) {
            if (typeof prop === 'symbol') return Reflect.get(target, prop);
            if (prop === 'then') return undefined;
            return anyValue();
        },
        apply() { return anyValue(); }
    });
const cloneLayer = (spec, before) => ({
    id: spec.id,
    type: spec.type,
    source: spec.source,
    paint: Object.assign({}, spec.paint || {}),
    layout: Object.assign({}, spec.layout || {}),
    before
});
const makeMap = (options) => {
    const layers = new Map();
    const sources = new Map();
    const calls = [];
    const handlers = {};
    const style = (options && options.style) || { layers: [], sources: {} };
    Object.keys(style.sources || {}).forEach((id) => sources.set(id, Object.assign({ id: id }, style.sources[id])));
    (style.layers || []).forEach((spec) => layers.set(spec.id, cloneLayer(spec)));
    let terrain = style.terrain ? Object.assign({}, style.terrain) : null;
    const tileManager = {
        releaseAllRTT() { calls.push(['releaseAllRTT']); }
    };
    const base = {
        layers: layers,
        sources: sources,
        calls: calls,
        handlers: handlers,
        failPaint: false,
        on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); return api; },
        off(name, fn) {
            if (!handlers[name]) return api;
            handlers[name] = handlers[name].filter((one) => one !== fn);
            return api;
        },
        once(name, fn) { return api.on(name, fn); },
        fire(name, event) { (handlers[name] || []).slice().forEach((fn) => fn(event || { type: name })); },
        isStyleLoaded: () => true,
        loaded: () => true,
        areTilesLoaded: () => true,
        getStyle: () => ({ version: 8, sources: Object.fromEntries(sources), layers: [...layers.values()], terrain: terrain }),
        getLayer: (id) => layers.get(id) || null,
        getSource: (id) => sources.get(id) || null,
        addSource(id, spec) { calls.push(['addSource', id]); sources.set(id, Object.assign({ id: id }, spec)); },
        removeSource(id) { calls.push(['removeSource', id]); sources.delete(id); },
        addLayer(spec, before) {
            calls.push(['addLayer', spec.id, before]);
            /* As MapLibre does: before the layer named, or on top. */
            const placed = new Map();
            let done = false;
            for (const [key, value] of layers) {
                if (!done && key === before) {
                    placed.set(spec.id, cloneLayer(spec, before));
                    done = true;
                }
                placed.set(key, value);
            }
            if (!done) placed.set(spec.id, cloneLayer(spec, before));
            layers.clear();
            for (const [key, value] of placed) layers.set(key, value);
        },
        removeLayer(id) { calls.push(['removeLayer', id]); layers.delete(id); },
        moveLayer(id, before) { calls.push(['moveLayer', id, before]); },
        getLayersOrder: () => [...layers.keys()],
        setPaintProperty(id, name, value) {
            if (base.failPaint) throw new Error('Style is not done loading');
            calls.push(['setPaintProperty', id, name, value]);
            const layer = layers.get(id);
            if (layer) layer.paint[name] = value;
        },
        getPaintProperty(id, name) { const layer = layers.get(id); return layer ? layer.paint[name] : undefined; },
        setLayoutProperty(id, name, value) {
            calls.push(['setLayoutProperty', id, name, value]);
            const layer = layers.get(id);
            if (layer) layer.layout[name] = value;
        },
        getLayoutProperty(id, name) { const layer = layers.get(id); return layer ? layer.layout[name] : undefined; },
        setFilter() {},
        setLayerZoomRange() {},
        getTerrain: () => terrain,
        setTerrain(next) { calls.push(['setTerrain', next]); terrain = next; },
        triggerRepaint() { calls.push(['triggerRepaint']); },
        getCanvas: () => stubCanvas(),
        getContainer: () => stubElement(),
        getZoom: () => 12,
        getCenter: () => ({ lng: 25.5, lat: 45.5 }),
        getPitch: () => 0,
        getBearing: () => 0,
        getBounds: () => ({ getWest: () => 25, getSouth: () => 45, getEast: () => 26, getNorth: () => 46 }),
        getPixelRatio: () => 1,
        setPixelRatio() {},
        resize() {},
        remove() { calls.push(['remove']); },
        jumpTo() {}, easeTo() {}, flyTo() {}, setCenter() {}, setZoom() {}, setPitch() {}, setBearing() {},
        project: () => ({ x: 0, y: 0 }),
        unproject: () => ({ lng: 25.5, lat: 45.5 }),
        queryRenderedFeatures: () => [],
        setProjection() {},
        getProjection: () => ({ type: 'globe' })
    };
    const api = new Proxy(base, {
        get(target, prop) {
            if (prop === 'terrain') return terrain ? { tileManager: tileManager, options: terrain } : undefined;
            if (prop in target) return target[prop];
            return anyValue();
        }
    });
    return api;
};

/* ── the sandbox the viewer boots in ───────────────────────────────────────── */
const timers = [];
const windowStub = {
    document: documentStub,
    Blob: Blob,
    URL: URL,
    /* No timer runs on its own: the test drives what it needs. */
    setTimeout(fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; },
    clearTimeout(id) { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval() { return 0; },
    clearInterval() {},
    addEventListener() {}, removeEventListener() {},
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    navigator: { onLine: true, userAgent: 'node' },
    console: console,
    _dlIsPremium: () => true,
    maplibregl: {
        Map: function (options) { return makeMap(options); },
        addProtocol() {}
    }
};
windowStub.window = windowStub;

const archiveSpec = {
    type: 'raster-dem',
    tiles: ['pmtiles://https://storage.example/planet.pmtiles?token=t/{z}/{x}/{y}'],
    encoding: 'terrarium', tileSize: 512, minzoom: 0, maxzoom: 12,
    bounds: [20, 43, 30, 49],
    attribution: 'LiDAR elevation — Producer (CC BY 4.0)'
};
windowStub.DetectLabLidar = {
    isConfigured: () => true,
    register(maplibre) { maplibre.addProtocol('pmtiles', function () {}); return true; },
    header: () => Promise.resolve({ minZoom: 0, maxZoom: 12 }),
    attribution: () => Promise.resolve(archiveSpec.attribution),
    sourceSpec: () => Object.assign({}, archiveSpec),
    terrainSource: () => ({
        id: 'm3d-lidar-dem', provider: 'lidar-pmtiles', label: 'LiDAR PMTiles',
        tiles: archiveSpec.tiles, encoding: 'terrarium', tileSize: 512,
        minzoom: 0, maxzoom: 12, bounds: archiveSpec.bounds,
        attribution: archiveSpec.attribution, requiresKey: null, missingKey: false
    }),
    status: () => ({ configured: true, ready: true, error: null, header: { minzoom: 0, maxzoom: 12 } }),
    decodeTile: () => Promise.resolve(null)
};

/* The paint rules under test are the real ones (js/terrain-gl.js). */
new Function('window', 'location', terrainTilesSource)(windowStub, { href: 'https://detectlab.test/' });
const sandbox = {
    window: windowStub, document: documentStub, console: console, Blob: Blob, URL: URL, Promise: Promise,
    setTimeout: windowStub.setTimeout, clearTimeout: windowStub.clearTimeout, navigator: windowStub.navigator
};
vm.createContext(sandbox);
vm.runInContext(terrainGlSource, sandbox, { filename: 'js/terrain-gl.js' });
vm.runInContext(registrySource, sandbox, { filename: 'js/layer-registry.js' });
vm.runInContext(mirrorSource, sandbox, { filename: 'js/map3d-mirror.js' });
vm.runInContext(viewer, sandbox, { filename: 'js/map3d-terrain.js' });

const GL = windowStub.DLTerrainGL;
const api = windowStub.DetectLabMap3D;
assert(api && typeof api.applyHillshade === 'function', 'the viewer exposes applyHillshade(settings)');
assert(GL && typeof GL.hillshadePaint === 'function', 'the stack exposes the paint rules');

const SHADE = 'm3d-lidar-hillshade';
/* The viewer runs in its own context: its objects have another Object.prototype
 * than this file's, which deepStrictEqual refuses to call equal. */
const plain = (value) => JSON.parse(JSON.stringify(value));
const names = (calls, from) => calls.slice(from).map((call) => call[0]);
const paintWrites = (calls, from) =>
    calls.slice(from).filter((call) => call[0] === 'setPaintProperty').map((call) => [call[2], call[3]]);

async function main() {
    const opened = await api.open();
    assert.strictEqual(opened, true, 'the 3D view opens on the LiDAR archive');
    const map = api.getMap();
    /* Since v529 the map opens without waiting for the DEM and the LiDAR
     * terrain (source + hillshade layer) applies when resolveTerrain
     * settles, a few microtasks after open() resolves — flush them. */
    for (let spins = 0; spins < 100 && !(map && map.getLayer(SHADE)); spins += 1)
        await new Promise((resolve) => setImmediate(resolve));
    assert(map && map.getLayer(SHADE), 'the LiDAR relief is a hillshade layer of the map');
    assert.strictEqual(map.getLayer(SHADE).source, 'm3d-lidar-dem', 'over the DEM the terrain is draped on');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(api._lidarPaint(0.6)),
        'with the row off, the relief is the view\'s own (315°, 45°, exaggeration 1, 60 %)');
    assert.strictEqual(api.status().lidarArchive.row, false, 'and the status says the row does not paint it');

    /* A layer above the relief, to pin where a rebuilt layer lands. */
    map.addLayer({ id: 'zz-above', type: 'background' });
    const order = () => map.getLayersOrder();
    assert(order().indexOf(SHADE) < order().indexOf('zz-above'));

    /* ── the row is on: its settings are the relief's paint ─────────────── */
    const row = { method: 'combined', azimuth: 135, altitude: 20, exaggeration: 0.5, shadow: '#102030', highlight: '#f0f0f0' };
    let from = map.calls.length;
    assert.strictEqual(api.applyHillshade(row), row, 'applyHillshade keeps the settings it was given');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(GL.hillshadePaint(row, 0.6)),
        'direction, altitude, exaggeration and colours are the row\'s (the reference\'s paint rules)');
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-illumination-anchor'], 'map', 'the light is anchored to the map');
    assert.deepStrictEqual(paintWrites(map.calls, from), [
        ['hillshade-illumination-direction', 135],
        ['hillshade-shadow-color', 'rgba(16, 32, 48, 0.6)'],
        ['hillshade-highlight-color', 'rgba(240, 240, 240, 0.6)'],
        ['hillshade-illumination-altitude', 20],
        ['hillshade-exaggeration', 0.5]
    ], 'only the properties that moved are written');
    assert.deepStrictEqual(names(map.calls, from).filter((name) => name === 'releaseAllRTT'), ['releaseAllRTT'],
        'and the draped textures are dropped, so the relief is drawn again with the new light');
    assert(!names(map.calls, from).includes('removeLayer') && !names(map.calls, from).includes('addLayer'),
        'a parameter change rebuilds nothing');
    assert.strictEqual(api.status().lidarArchive.row, true, 'the status says the row paints it');

    from = map.calls.length;
    api.applyHillshade(row);
    assert.deepStrictEqual(map.calls.slice(from), [], 'the same settings again write nothing');

    /* ── the light turns: direction and altitude, nothing else ───────────── */
    from = map.calls.length;
    let current = Object.assign({}, row, { azimuth: 20, altitude: 80 });
    api.applyHillshade(current);
    assert.deepStrictEqual(paintWrites(map.calls, from), [
        ['hillshade-illumination-direction', 20],
        ['hillshade-illumination-altitude', 80]
    ], 'the light direction and altitude reach the LiDAR relief');
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-exaggeration'], 0.5, 'the exaggeration stays');

    /* ── the exaggeration ────────────────────────────────────────────────── */
    from = map.calls.length;
    current = Object.assign({}, current, { exaggeration: 0.25 });
    api.applyHillshade(current);
    assert.deepStrictEqual(paintWrites(map.calls, from), [['hillshade-exaggeration', 0.25]],
        'the exaggeration reaches the LiDAR relief');
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-exaggeration'], 0.25);

    /* ── another method, same shape: a paint write ───────────────────────── */
    from = map.calls.length;
    current = Object.assign({}, current, { method: 'basic' });
    api.applyHillshade(current);
    assert(!names(map.calls, from).includes('removeLayer'), 'basic is the same shape as combined: no rebuild');
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-method'], 'basic');
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-illumination-altitude'], 90 - (90 - 80) / 6.28,
        'the reference\'s altitude rule for basic');

    /* ── another shape: the layer is built again, in the same place ──────── */
    from = map.calls.length;
    current = Object.assign({}, current, { method: 'standard', accent: '#404040' });
    api.applyHillshade(current);
    assert.deepStrictEqual(names(map.calls, from).filter((name) => name === 'removeLayer' || name === 'addLayer'),
        ['removeLayer', 'addLayer'], 'standard (another set of properties) rebuilds the layer');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(GL.hillshadePaint(current, 0.6)));
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-accent-color'], '#404040');
    assert(order().indexOf(SHADE) < order().indexOf('zz-above'), 'and it keeps its place under the layer above it');
    assert(!names(map.calls, from).includes('releaseAllRTT'),
        'a rebuild is a style change: MapLibre drops the draped textures itself');

    from = map.calls.length;
    current = Object.assign({}, current, { method: 'aspect' });
    api.applyHillshade(current);
    assert.deepStrictEqual(names(map.calls, from).filter((name) => name === 'removeLayer' || name === 'addLayer'),
        ['removeLayer', 'addLayer'], 'a preset (array paint) rebuilds the layer, as the reference\'s key does');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint['hillshade-illumination-direction']), [270, 315, 0, 45]);
    assert(order().indexOf(SHADE) < order().indexOf('zz-above'));

    /* ── a style that is reloading refuses the write: the next pass does it ─ */
    current = Object.assign({}, row);
    api.applyHillshade(current);
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-method'], 'combined', 'back to a scalar preset');
    map.failPaint = true;
    const refused = Object.assign({}, current, { azimuth: 200 });
    assert.doesNotThrow(() => api.applyHillshade(refused), 'a style that is reloading never throws into the row');
    assert.notStrictEqual(map.getLayer(SHADE).paint['hillshade-illumination-direction'], 200);
    map.failPaint = false;
    api.applyHillshade(refused);
    assert.strictEqual(map.getLayer(SHADE).paint['hillshade-illumination-direction'], 200,
        'and the next pass writes it');

    /* ── the opacity: 0 hides the layer, the row's paint is kept ─────────── */
    api.applyHillshade(row);
    api.setLidarOpacity(0);
    assert.strictEqual(map.getLayer(SHADE).layout.visibility, 'none', 'an opacity of 0 hides the layer');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(GL.hillshadePaint(row, 0)), 'with the colours at alpha 0');
    api.setLidarOpacity(0.8);
    assert.strictEqual(map.getLayer(SHADE).layout.visibility, 'visible');
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(GL.hillshadePaint(row, 0.8)),
        'the opacity is the alpha of the row\'s colours');

    /* ── the row is switched off: the view's own relief again ────────────── */
    from = map.calls.length;
    assert.strictEqual(api.applyHillshade(null), null);
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(api._lidarPaint(0.8)), 'the view\'s own relief is drawn again');
    assert.strictEqual(api.status().lidarArchive.row, false);
    assert.strictEqual(map.getLayer(SHADE).layout.visibility, 'visible');
    api.setLidarOpacity(0);
    assert.strictEqual(map.getLayer(SHADE).layout.visibility, 'none', 'and the 3D opacity still hides it');
    api.setLidarOpacity(0.6);
    assert.deepStrictEqual(plain(map.getLayer(SHADE).paint), plain(api._lidarPaint(0.6)));

    /* ── closing the view forgets the row ────────────────────────────────── */
    api.applyHillshade(row);
    api.close();
    assert.strictEqual(api.status().open, false, 'the view is closed');
    assert.strictEqual(api.status().lidarArchive.row, false, 'and nothing of the row is kept for the next opening');

    assert.deepStrictEqual(plain(api.status().errors), [], 'nothing failed along the way');
    console.log('  ✓ the row\'s method, direction, altitude, exaggeration and colours are the 3D relief\'s paint');
    console.log('  ✓ a parameter change is a paint write; a change of shape rebuilds the layer in its place');
    console.log('  ✓ the draped textures are dropped on a paint change, so the relief is redrawn with the new light');
    console.log('  ✓ the row off, or an opacity of 0, hides the layer; closing the view forgets the row');
    console.log('\n✅ test-map3d-lidar-hillshade.js passed all checks successfully.');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
