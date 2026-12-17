'use strict';
// The Drawing tool's engine (js/tools-drawing.js) over the real Terra Draw
// core (js/vendor/terra-draw.umd.js) with a fake map adapter, the real vector
// format reader and the real store over an in-memory IndexedDB.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

globalThis.window = globalThis;
const source = fs.readFileSync(path.join(__dirname, 'js/tools-drawing.js'), 'utf8');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'js/vendor/terra-draw.umd.js'), 'utf8'));
require('./js/tools-drawing-format.js');
require('./js/tools-store.js');
const td = globalThis.terraDraw;
const RealTerraDraw = td.TerraDraw;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const point = (x, y, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [x, y] } });
const line = (coords, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: coords } });
const polygon = (ring, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [ring] } });
const bytesOf = (value) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const file = (name, value) => ({ name, arrayBuffer: async () => bytesOf(value).buffer });
const evt = (lng, lat) => ({ lng, lat, containerX: lng * 100, containerY: lat * 100, button: 'left', heldKeys: [], isContextMenu: false });

/* ── browser stand-ins ───────────────────────────────────────────────────── */

function fakeIndexedDB() {
    const dbs = new Map();
    return {
        _dbs: dbs,
        open(name) {
            const request = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
            queueMicrotask(() => {
                let db = dbs.get(name);
                if (!db) {
                    const stores = new Map();
                    db = {
                        stores,
                        objectStoreNames: { contains: (n) => stores.has(n) },
                        createObjectStore(n) { stores.set(n, new Map()); return {}; },
                        transaction(storeName) {
                            const data = stores.get(storeName);
                            const tx = { oncomplete: null, onerror: null, onabort: null };
                            const make = (work) => {
                                const r = { result: undefined, error: null };
                                queueMicrotask(() => { try { r.result = work(); } catch (error) { r.error = error; } });
                                return r;
                            };
                            tx.objectStore = () => ({
                                get: (key) => make(() => data.get(key)),
                                put: (value, key) => make(() => { data.set(key, value); return key; }),
                                delete: (key) => make(() => { data.delete(key); }),
                                getAllKeys: () => make(() => [...data.keys()].sort())
                            });
                            queueMicrotask(() => queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); }));
                            return tx;
                        }
                    };
                    dbs.set(name, db);
                    request.result = db;
                    if (request.onupgradeneeded) request.onupgradeneeded();
                }
                request.result = db;
                if (request.onsuccess) request.onsuccess();
            });
            return request;
        }
    };
}
function define(name, value) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function makeMap(w) {
    return {
        on() {},
        off() {},
        getStyle: () => ({ layers: [] }),
        getContainer: () => ({ classList: { toggle: (name, on) => { w.classes[name] = on; } } })
    };
}
/** What a MapLibre adapter does for terra-draw, without a map: 1° is 100 px. */
function makeAdapter(w) {
    const adapter = {
        cursor: 'unset',
        cb: null,
        last: [],
        project: (lng, lat) => ({ x: lng * 100, y: lat * 100 }),
        unproject: (x, y) => ({ lng: x / 100, lat: y / 100 }),
        setCursor(cursor) { adapter.cursor = cursor; },
        getLngLatFromEvent: () => ({ lng: 0, lat: 0 }),
        setDoubleClickToZoom() {},
        setDraggability() {},
        getMapEventElement: () => ({}),
        register(callbacks) { adapter.cb = callbacks; if (callbacks.onReady) callbacks.onReady(); },
        unregister() { adapter.cb = null; },
        render(changes, styling) {
            const features = [...changes.created, ...changes.updated, ...changes.unchanged];
            adapter.last = features.map((f) => ({ id: f.id, mode: f.properties.mode, feature: f, styles: styling[f.properties.mode](f) }));
        },
        clear() { adapter.last = []; },
        getCoordinatePrecision: () => 9
    };
    w.adapters.push(adapter);
    return adapter;
}

let current = null;
td.TerraDraw = function (options) {
    const instance = new RealTerraDraw(options);
    current.draws.push(instance);
    return instance;
};
globalThis.addEventListener = (type, fn) => { if (type === 'keydown' && current) current.keydown.push(fn); };
globalThis.history = { replaceState: (state, title, url) => { if (current) current.history.push(String(url)); } };
globalThis.fetch = async (url) => {
    current.fetches.push(String(url));
    const body = current.responses[String(url)];
    if (body === undefined) return { ok: false, status: 404, headers: { get: () => '' } };
    return { ok: true, status: 200, headers: { get: () => 'application/geo+json' }, arrayBuffer: async () => bytesOf(body).buffer };
};

/** A fresh browser: empty storage, one 3D map on screen. */
function world(search = '') {
    const w = {
        markers: {}, lines: {}, removed: [], fit: [], centerOn: [], history: [], keydown: [], classes: {},
        adapters: [], draws: [], fetches: [], responses: {}, viewWatchers: [], ls: new Map()
    };
    current = w;
    w.idb = fakeIndexedDB();
    define('indexedDB', w.idb);
    // A fresh copy of the store too, so that a timer left running by the
    // previous test writes to the previous browser's database, not this one.
    delete require.cache[require.resolve('./js/tools-store.js')];
    require('./js/tools-store.js');
    define('localStorage', {
        getItem: (key) => (w.ls.has(key) ? w.ls.get(key) : null),
        setItem: (key, value) => { w.ls.set(key, String(value)); },
        removeItem: (key) => { w.ls.delete(key); }
    });
    define('location', { href: 'https://detectlab.test/' + search, search });
    w.map = makeMap(w);
    w.view = { kind: '3d', map: w.map };
    globalThis.DetectLabToolsMap = {
        view: () => w.view,
        onView(fn) { w.viewWatchers.push(fn); return () => {}; },
        marker(id, spec) { if (!spec) { delete w.markers[id]; w.removed.push(id); } else w.markers[id] = spec; },
        line(id, spec) { if (!spec) { delete w.lines[id]; w.removed.push(id); } else w.lines[id] = spec; },
        remove(id) { delete w.markers[id]; delete w.lines[id]; w.removed.push(id); },
        fit(bbox, share) { w.fit.push([bbox, share]); },
        centerOn(lng, lat, zoom) { w.centerOn.push([lng, lat, zoom]); }
    };
    globalThis.terraDrawMaplibreGlAdapter = { TerraDrawMaplibreGlAdapter: function () { return makeAdapter(w); } };
    return w;
}
/** A fresh copy of the engine over the current browser. */
function load() {
    delete globalThis.DetectLabToolsDrawing;
    vm.runInThisContext(source, { filename: 'js/tools-drawing.js' });
    return globalThis.DetectLabToolsDrawing;
}
function key(name) {
    const event = { key: name, target: { tagName: 'BODY' }, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, stopPropagation() {} };
    current.keydown.forEach((fn) => fn(event));
    return event;
}
const stored = (w) => {
    const db = w.idb._dbs.get('detectlab-tools');
    return db ? db.stores.get('kv') : new Map();
};
const stylesOf = (adapter, mode) => adapter.last.filter((f) => f.mode === mode).map((f) => f.styles);

const sample = {
    type: 'FeatureCollection',
    features: [
        point(23.4, 45.4, { name: 'A', score: 3, class: 'a' }),
        line([[23.5, 45.5], [23.6, 45.6]], { name: 'B' }),
        polygon([[23.4, 45.4], [23.6, 45.4], [23.6, 45.6], [23.4, 45.4]], { name: 'C' })
    ]
};

/* ── the pure rules ──────────────────────────────────────────────────────── */

world();
const P = load().pure;

test('a layer colour: 8-digit hex → the colour and the alpha it carries', () => {
    assert.deepStrictEqual(P.splitHexAlpha('#3b82f6ff'), { color: '#3b82f6', opacity: 1 });
    near(P.splitHexAlpha('#3b82f680').opacity, 128 / 255, 1e-12, 'alpha');
    assert.deepStrictEqual(P.splitHexAlpha('#3b82f6'), { color: '#3b82f6', opacity: 1 });
    assert.strictEqual(P.darkenHex('#3b82f6ff', 0.2), '#2f68c5ff');
    assert.strictEqual(P.darkenHex('#3b82f680', 0.2), '#2f68c580', 'the alpha channel is kept');
    assert.strictEqual(P.isHexColor('#3b82f6'), true);
    assert.strictEqual(P.isHexColor('#3b82f6ff'), true);
    assert.strictEqual(P.isHexColor('3b82f6'), false);
    assert.strictEqual(P.isHexColor('#3b82f'), false);
    assert.strictEqual(P.isHexColor(null), false);
});

test('new layers take the next colour of the palette; the first one is fixed', () => {
    assert.deepStrictEqual(P.DEFAULT_LAYER, { id: 'default-layer', name: 'Layer 1', fillColor: '#3b82f6ff', strokeColor: '#2f68c5ff', strokeWidth: 2 });
    assert.deepStrictEqual(P.makeLayer(1, 'X', 'id1'), { id: 'id1', name: 'X', fillColor: '#ef4444ff', strokeColor: '#bf3636ff', strokeWidth: 2 });
    assert.strictEqual(P.makeLayer(7).fillColor, P.PALETTE[1], 'the palette wraps');
    assert.strictEqual(P.makeLayer(2).name, 'Layer 3');
    assert.notStrictEqual(P.makeLayer(0).id, P.makeLayer(0).id);
});

test('a feature without a layer of its own is drawn as the first layer', () => {
    const layers = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    assert.strictEqual(P.resolveLayer(layers, { properties: { layerId: 'b' } }).id, 'b');
    assert.strictEqual(P.resolveLayer(layers, { properties: {} }).id, 'a');
    assert.strictEqual(P.resolveLayer(layers, { properties: { layerId: 'gone' } }).id, 'a');
    assert.strictEqual(P.resolveLayer([], { properties: { layerId: 'b' } }).id, 'default-layer');
    assert.strictEqual(P.layerIdOf(layers, { properties: { layerId: 'gone' } }), 'a');
});

test('layer styling: fill, stroke, width, half-transparent areas, hidden is zero', () => {
    const layers = [
        { id: 'a', name: 'A', fillColor: '#3b82f6ff', strokeColor: '#2f68c5ff', strokeWidth: 2 },
        { id: 'b', name: 'B', fillColor: '#ef444480', strokeColor: '#bf3636ff', strokeWidth: 4, hidden: true }
    ];
    const s = P.buildModeStyles(layers, true, 1);
    const fa = { properties: { layerId: 'a' } };
    const fb = { properties: { layerId: 'b' } };
    assert.strictEqual(s.point.pointColor(fa), '#3b82f6');
    assert.strictEqual(s.point.pointOpacity(fa), 1);
    assert.strictEqual(s.point.pointWidth(fa), 6);
    assert.strictEqual(s.point.pointOutlineColor(fa), '#2f68c5');
    assert.strictEqual(s.point.pointOutlineWidth(fa), 2);
    assert.strictEqual(s.linestring.lineStringColor(fa), '#3b82f6', 'a line is drawn in the fill colour');
    assert.strictEqual(s.linestring.lineStringWidth(fa), 2);
    assert.strictEqual(s.polygon.fillColor(fa), '#3b82f6');
    near(s.polygon.fillOpacity(fa), 0.5, 1e-12, 'an area is half as opaque');
    assert.strictEqual(s.polygon.outlineColor(fa), '#2f68c5');
    assert.strictEqual(s.polygon.outlineWidth(fa), 2);
    assert.strictEqual(s.rectangle.fillColor(fa), '#3b82f6');
    assert.strictEqual(s.circle.outlineWidth(fa), 2);
    assert.strictEqual(s.select.selectedLineStringColor, '#f59e0b', 'the selection accent');
    assert.strictEqual(s.select.selectedPointOutlineColor, '#f59e0b');
    assert.strictEqual(s.select.selectedLineStringWidth(fa), 4);
    assert.strictEqual(s.select.selectedLineStringOpacity(fa), 1);
    assert.strictEqual(s.select.selectedPolygonColor(fa), '#3b82f6');
    assert.strictEqual(s.select.selectedPolygonOutlineColor, '#f59e0b');
    near(s.select.selectedPolygonFillOpacity(fa), 0.5, 1e-12, 'an area is half as opaque');
    assert.strictEqual(s.select.selectedPolygonOutlineWidth(fa), 4);
    assert.strictEqual(s.select.selectedPointWidth(fa), 8);
    assert.strictEqual(s.select.selectionPointColor, '#ffffff');
    assert.strictEqual(s.select.midPointColor, '#f59e0b');
    assert.strictEqual(s.select.selectedLineStringWidth(fb), 2, 'a hidden layer is not drawn selected either');
    assert.strictEqual(s.select.selectedLineStringOpacity(fb), 0);
    ['pointOpacity', 'pointWidth', 'pointOutlineOpacity', 'pointOutlineWidth'].forEach((k) => assert.strictEqual(s.point[k](fb), 0, 'point ' + k));
    ['lineStringOpacity', 'lineStringWidth'].forEach((k) => assert.strictEqual(s.linestring[k](fb), 0, 'line ' + k));
    ['fillOpacity', 'outlineOpacity', 'outlineWidth'].forEach((k) => assert.strictEqual(s.polygon[k](fb), 0, 'polygon ' + k));
    assert.strictEqual(s.point.pointColor({ properties: {} }), '#3b82f6', 'no layer of its own');
    const half = P.buildModeStyles([{ id: 'b', name: 'B', fillColor: '#ef444480', strokeColor: '#bf3636ff', strokeWidth: 4 }], true, 1);
    near(half.point.pointOpacity(fb), 128 / 255, 1e-12, 'the fill alpha');
    near(half.polygon.fillOpacity(fb), (128 / 255) * 0.5, 1e-12, 'the fill alpha of an area');
    const faded = P.buildModeStyles(layers, true, 0.5);
    assert.strictEqual(faded.point.pointOpacity(fa), 0.5);
    near(faded.polygon.fillOpacity(fa), 0.25, 1e-12, 'drawings at half opacity');
    const off = P.buildModeStyles(layers, false, 1);
    assert.strictEqual(off.point.pointWidth(fa), 0);
    assert.strictEqual(off.polygon.fillOpacity(fa), 0);
});

test('terra-draw\'s guidance features and flags are not part of the drawing', () => {
    const snapshot = [
        { id: 1, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'point', layerId: 'a', name: 'x', selected: true, currentlyDrawing: true, edited: true } },
        { id: 2, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'select', selectionPoint: true, selectionPointFeatureId: 1 } },
        { id: 3, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'polygon', closingPoint: true } },
        { id: 4, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'point', midPoint: true } },
        { id: 5, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'linestring', coordinatePoint: true } },
        { id: 6, geometry: { type: 'Point', coordinates: [0, 0] }, properties: { mode: 'point', snappingPoint: true } },
        { id: 7, geometry: null, properties: { mode: 'point' } }
    ];
    const out = P.userFeatures(snapshot);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].id, 1);
    assert.deepStrictEqual(out[0].properties, { mode: 'point', layerId: 'a', name: 'x' });
    assert.deepStrictEqual(P.userFeatures(undefined), []);
});

test('a link with its own state: which remembered layers are on', () => {
    assert.strictEqual(P.openedFromLink('?a=1', 'navigate'), true);
    assert.strictEqual(P.openedFromLink('?a=1', undefined), true);
    assert.strictEqual(P.openedFromLink('', 'navigate'), false);
    assert.strictEqual(P.openedFromLink('?', 'navigate'), false);
    assert.strictEqual(P.openedFromLink('?a=1', 'reload'), false);
    assert.strictEqual(P.openedFromLink('?a=1', 'back_forward'), false);
    const layers = [
        { id: 'default-layer', name: 'Layer 1' },
        { id: 'l1', name: 'One', sourceUrl: 'https://x/a.geojson', hidden: true },
        { id: 'l2', name: 'Two', sourceUrl: 'https://x/b.geojson' },
        { id: 'l3', name: 'Three' }
    ];
    const untouched = (l) => l.id === 'default-layer';
    const fromLink = P.applyDrawingLinkRule(layers, { fromLink: true, linkUrls: ['https://x/a.geojson'], isUntouchedDefault: untouched });
    assert.strictEqual(fromLink.changed, true);
    assert.strictEqual(fromLink.layers[0].hidden, undefined, 'the untouched default layer is left alone');
    assert.strictEqual(fromLink.layers[1].hidden, undefined, 'the layer the link names is on');
    assert.strictEqual(fromLink.layers[2].hidden, true, 'another remembered linked layer is off');
    assert.strictEqual(fromLink.layers[3].hidden, true, 'another remembered layer is off');
    assert.deepStrictEqual(fromLink.restoreUrls, []);
    assert.strictEqual(layers[1].hidden, true, 'the remembered layers are not changed in place');
    assert.strictEqual(P.applyDrawingLinkRule(fromLink.layers, { fromLink: true, linkUrls: ['https://x/a.geojson'], isUntouchedDefault: untouched }).changed, false);
    const plain = P.applyDrawingLinkRule(layers, { fromLink: false, linkUrls: ['https://x/a.geojson'], isUntouchedDefault: untouched });
    assert.strictEqual(plain.changed, false);
    assert.deepStrictEqual(plain.layers, layers);
    assert.deepStrictEqual(plain.restoreUrls, ['https://x/b.geojson'], 'the linked layers that are on are fetched again');
});

test('the drawingUrl parameter: addresses in link order, a comma inside one kept', () => {
    assert.deepStrictEqual(P.linkDrawingUrls(new URLSearchParams('')), []);
    assert.deepStrictEqual(P.linkDrawingUrls(new URLSearchParams('drawingUrl=a%252Cb,c')), ['a,b', 'c']);
    assert.deepStrictEqual(P.linkDrawingUrls(new URLSearchParams('drawingUrl=%20a%20,,b')), ['a', 'b']);
});

test('a link that starts the Feature Iterator, and on which layer', () => {
    assert.strictEqual(P.linkStartsIterator(new URLSearchParams('scrollTo=featureIterator')), true);
    assert.strictEqual(P.linkStartsIterator(new URLSearchParams('iteratorLayer=l1')), true);
    assert.strictEqual(P.linkStartsIterator(new URLSearchParams('iteratorIndex=3')), true);
    assert.strictEqual(P.linkStartsIterator(new URLSearchParams('iteratorFeature=name%3Ax')), true);
    assert.strictEqual(P.linkStartsIterator(new URLSearchParams('scrollTo=layers')), false);
    const layers = [{ id: 'l1', name: 'Alpha', sourceUrl: 'u1' }, { id: 'l2', name: 'Beta', sourceUrl: 'u2' }, { id: 'l3', name: 'Gamma' }];
    const has = (l) => l.id !== 'l2';
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: 'beta', drawingUrls: ['u1'] }), undefined, 'waits for a named layer without features');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: 'l1', drawingUrls: [] }).id, 'l1');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: 'L1', drawingUrls: [] }), undefined, 'an id is matched as it is');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: 'u1', drawingUrls: [] }).id, 'l1');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: '  alpha ', drawingUrls: [] }).id, 'l1');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: null, drawingUrls: ['u2'] }), undefined, 'waits for the link\'s own layer, not a remembered one');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: null, drawingUrls: ['u2', 'u1'] }).id, 'l1');
    assert.strictEqual(P.pickLinkIteratorLayer(layers, has, { iteratorLayer: null, drawingUrls: [] }).id, 'l1');
});

test('the feature a link names: property:value, id, or name', () => {
    const features = [
        { id: 'f1', properties: { name: 'Crater A', kind: 'pit' } },
        { id: 'f2', properties: { name: 'Crater B', kind: 'pit:deep' } },
        { id: 'f3', properties: { title: 'Rim' } }
    ];
    assert.strictEqual(P.findIteratorFeature(features, 'kind:pit'), 0);
    assert.strictEqual(P.findIteratorFeature(features, 'kind:pit:deep'), 1, 'the first colon splits');
    assert.strictEqual(P.findIteratorFeature(features, 'f3'), 2);
    assert.strictEqual(P.findIteratorFeature(features, 'Crater B'), 1);
    assert.strictEqual(P.findIteratorFeature(features, 'Rim'), 2);
    assert.strictEqual(P.findIteratorFeature(features, 'kind:mound'), -1);
    assert.strictEqual(P.findIteratorFeature(features, 'nope'), -1);
});

test('the Feature Iterator list: filter, then order', () => {
    const feats = [
        { id: 1, properties: { score: 5, class: 'a', mode: 'point', layerId: 'l' } },
        { id: 2, properties: { score: 9, class: 'b' } },
        { id: 3, properties: { score: 1, class: 'a' } },
        { id: 4, properties: { class: 'b' } },
        { id: 5, properties: { score: 7, class: 'c', note: 'x' } }
    ];
    const ids = (list) => list.map((f) => f.id);
    assert.deepStrictEqual(P.iteratorSortKeys(feats), ['score']);
    const options = P.iteratorFilterOptions(feats);
    assert.deepStrictEqual(options.map((o) => o.id), ['class:a', 'class:b', 'class:c'], 'by count, the most first; one-valued and terra-draw\'s own properties are not offered');
    assert.ok(options[0].label.endsWith('(2)'));
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { sort: 'score' })), [2, 5, 1, 3, 4], 'highest first, the one without the property last');
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { sort: 'score', asc: true })), [3, 1, 5, 2, 4]);
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { filter: 'class:b' })), [2, 4]);
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { filter: 'class:a', sort: 'score' })), [1, 3]);
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { filter: 'class:zzz' })), [1, 2, 3, 4, 5], 'a filter that matches nothing is not applied');
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, { sort: 'nope' })), [1, 2, 3, 4, 5]);
    assert.deepStrictEqual(ids(P.iteratorFeatures(feats, {})), [1, 2, 3, 4, 5]);
});

/* ── the engine ──────────────────────────────────────────────────────────── */

test('first run: import a file, draw, restyle, wait for another tool, layers', async () => {
    const w = world();
    const D = load();
    const claims = [];
    D.onClaim = (mode) => claims.push(mode);
    await D.init();
    assert.strictEqual(D.state.layers.length, 1);
    assert.strictEqual(D.state.layers[0].id, 'default-layer');
    assert.strictEqual(D.isReady(), false, 'nothing to show: Terra Draw is not loaded');

    assert.strictEqual(await D.importFile(file('craters.geojson', sample)), 3);
    const layer = D.state.layers[1];
    assert.strictEqual(layer.name, 'craters', 'a file lands in a layer named after it');
    assert.strictEqual(D.state.activeLayerId, layer.id);
    assert.strictEqual(D.isReady(), true);
    assert.strictEqual(D.liveMode(), 'select');
    assert.strictEqual(w.adapters.length, 1);
    const a = w.adapters[0];
    assert.strictEqual(a.last.length, 3);
    const [pt, ln, pg] = [stylesOf(a, 'point')[0], stylesOf(a, 'linestring')[0], stylesOf(a, 'polygon')[0]];
    assert.strictEqual(pt.pointColor, '#ef4444');
    assert.strictEqual(pt.pointWidth, 6);
    assert.strictEqual(pt.pointOutlineColor, '#bf3636');
    assert.strictEqual(pt.pointOutlineWidth, 2);
    assert.strictEqual(ln.lineStringColor, '#ef4444');
    assert.strictEqual(ln.lineStringWidth, 2);
    assert.strictEqual(pg.polygonFillColor, '#ef4444');
    near(pg.polygonFillOpacity, 0.5, 1e-9, 'an area is half as opaque');
    assert.strictEqual(pg.polygonOutlineWidth, 2);
    assert.deepStrictEqual(w.fit, [[[23.4, 45.4, 23.6, 45.6], undefined]], 'the import frames the file');
    D.state.features.forEach((f) => {
        assert.match(f.id, UUID4, 'terra-draw accepts the id');
        assert.strictEqual(f.properties.layerId, layer.id);
        assert.strictEqual(f.properties.currentlyDrawing, undefined);
    });
    assert.deepStrictEqual(D.state.features.map((f) => f.properties.name).sort(), ['A', 'B', 'C']);

    // drawing a point puts it in the active layer
    assert.strictEqual(D.setMode('point'), true);
    assert.deepStrictEqual(claims, ['point']);
    assert.strictEqual(D.liveMode(), 'point');
    assert.strictEqual(w.classes['tl-drawing-active'], true, 'the crosshair is on while drawing');
    a.cb.onClick(evt(24, 46));
    await sleep(60);
    assert.strictEqual(D.state.features.length, 4);
    const drawn = D.state.features.find((f) => f.geometry.type === 'Point' && f.geometry.coordinates[0] === 24);
    assert.ok(drawn, 'the point is in the drawing');
    assert.strictEqual(drawn.properties.layerId, layer.id);
    assert.strictEqual(drawn.properties.mode, 'point');
    assert.match(drawn.id, UUID4);
    assert.strictEqual(D.featureCount(layer.id), 4);

    // a polygon: only a click within 8 px of the first vertex closes it (20 px
    // would close it with terra-draw's default 40 px grab radius)
    D.setMode('polygon');
    a.cb.onClick(evt(30, 50));
    a.cb.onClick(evt(31, 50));
    a.cb.onClick(evt(31, 51));
    a.cb.onClick(evt(30.2, 50));
    await sleep(30);
    const drawingNow = () => a.last.filter((f) => f.feature.properties.currentlyDrawing).length;
    const drawnPolys = () => D.state.features.filter((f) => f.properties.mode === 'polygon' && f.properties.name === undefined);
    assert.strictEqual(drawingNow(), 1, 'still being drawn');
    a.cb.onClick(evt(30, 50));
    await sleep(60);
    assert.strictEqual(drawingNow(), 0);
    const polys = drawnPolys();
    assert.strictEqual(polys.length, 1);
    assert.deepStrictEqual(polys[0].geometry.coordinates[0], [[30, 50], [31, 50], [31, 51], [30.2, 50], [30, 50]]);
    assert.strictEqual(polys[0].properties.layerId, layer.id);

    // Esc goes back to Select; Backspace deletes the selection
    D.setMode('linestring');
    assert.strictEqual(D.liveMode(), 'linestring');
    key('Escape');
    assert.strictEqual(D.state.mode, 'select');
    assert.strictEqual(D.liveMode(), 'select');
    assert.strictEqual(w.classes['tl-drawing-active'], false);
    assert.deepStrictEqual(claims, ['point', 'polygon', 'linestring', 'select']);
    const victim = D.state.features.find((f) => f.properties.name === 'A');
    w.draws[0].selectFeature(victim.id);
    const backspace = key('Backspace');
    assert.strictEqual(backspace.defaultPrevented, true);
    await sleep(60);
    assert.ok(!D.state.features.some((f) => f.id === victim.id), 'Backspace deleted the selected feature');
    assert.strictEqual(D.state.features.length, 4);
    assert.strictEqual(key('Backspace').defaultPrevented, false, 'nothing selected: the key is left alone');

    // another click tool has the map
    D.setIdle(true);
    assert.strictEqual(D.liveMode(), 'static');
    assert.strictEqual(D.claimsClicks(), false);
    a.cb.onClick(evt(40, 40));
    await sleep(40);
    assert.strictEqual(D.state.features.length, 4, 'a click in the static mode draws nothing');
    assert.strictEqual(a.last.length, 4, 'the drawings stay on the map');
    D.setIdle(false);
    assert.strictEqual(D.liveMode(), 'select');
    assert.strictEqual(D.claimsClicks(), true);

    // styling follows the layer
    D.setLayerHidden(layer.id, true);
    assert.strictEqual(stylesOf(a, 'point')[0].pointWidth, 0);
    assert.strictEqual(stylesOf(a, 'point')[0].pointOpacity, 0);
    assert.strictEqual(stylesOf(a, 'linestring')[0].lineStringWidth, 0);
    assert.strictEqual(stylesOf(a, 'polygon')[0].polygonFillOpacity, 0);
    assert.strictEqual(stylesOf(a, 'polygon')[0].polygonOutlineWidth, 0);
    D.setLayerHidden(layer.id, false);
    assert.strictEqual(stylesOf(a, 'point')[0].pointWidth, 6);
    D.setVisible(false);
    assert.strictEqual(stylesOf(a, 'point')[0].pointWidth, 0, 'hidden drawings');
    D.setLayerColor(layer.id, 'fillColor', '#00ff00');
    assert.strictEqual(D.state.visible, true, 'restyling turns the drawings on');
    assert.strictEqual(D.state.layers[1].fillColor, '#00ff00ff');
    assert.strictEqual(stylesOf(a, 'point')[0].pointColor, '#00ff00');
    D.setLayerColor(layer.id, 'strokeColor', '#123456');
    assert.strictEqual(stylesOf(a, 'polygon')[0].polygonOutlineColor, '#123456');
    D.setLayerColor(layer.id, 'fillColor', 'red');
    assert.strictEqual(D.state.layers[1].fillColor, '#00ff00ff', 'not a colour: ignored');
    D.setLayerStrokeWidth(layer.id, 9);
    assert.strictEqual(D.state.layers[1].strokeWidth, 5, 'clamped');
    assert.strictEqual(stylesOf(a, 'linestring')[0].lineStringWidth, 5);
    D.setLayerStrokeWidth(layer.id, 0.1);
    assert.strictEqual(D.state.layers[1].strokeWidth, 0.5);
    D.setOpacity(0.5);
    near(stylesOf(a, 'point')[0].pointOpacity, 0.5, 1e-9, 'drawings at half opacity');
    D.setOpacity(1);
    D.renameLayer(layer.id, '  Field notes  ');
    assert.strictEqual(D.state.layers[1].name, 'Field notes');
    D.renameLayer(layer.id, '   ');
    assert.strictEqual(D.state.layers[1].name, 'Field notes', 'a blank name is ignored');

    // the last layer can go; with none, the drawing modes refuse to start
    const before = D.state.features.length;
    D.removeLayer(layer.id);
    assert.strictEqual(D.state.layers.length, 1);
    assert.strictEqual(D.state.features.length, 0);
    assert.strictEqual(D.state.activeLayerId, 'default-layer');
    await sleep(40);
    assert.strictEqual(a.last.length, 0, 'the layer\'s features left the map with it');
    D.removeLayer('default-layer');
    assert.strictEqual(D.state.layers.length, 0);
    assert.strictEqual(D.setMode('point'), false);
    assert.strictEqual(D.liveMode(), 'static');
    assert.strictEqual(before, 4);
    const id = D.addLayer('New');
    assert.strictEqual(D.state.layers.length, 1);
    assert.strictEqual(D.state.layers[0].name, 'New');
    assert.strictEqual(D.state.activeLayerId, id);
    assert.strictEqual(D.setMode('point'), true);
    assert.strictEqual(D.liveMode(), 'point');
    assert.strictEqual(D.setMode('nonsense'), false);
});

test('what was drawn is kept and comes back on the next visit', async () => {
    const w = world();
    let D = load();
    await D.init();
    await D.importFile(file('craters.geojson', sample));
    const layerId = D.state.layers[1].id;
    D.setMode('point');
    w.adapters[0].cb.onClick(evt(25, 47));
    await sleep(60);
    D.setMode('select');
    const second = D.addLayer('Second');
    D.setLayerColor('default-layer', 'fillColor', '#22c55e');
    assert.strictEqual(D.state.features.length, 4);
    await sleep(1900);
    const kept = stored(w);
    assert.deepStrictEqual([...kept.keys()].sort(), ['drawing.layer.' + layerId, 'drawing.layer.' + second, 'drawing.layer.default-layer'].sort());
    assert.strictEqual(kept.get('drawing.layer.' + layerId).features.length, 4);
    assert.strictEqual(kept.get('drawing.layer.default-layer').features.length, 0, 'an empty layer is kept as an empty record');
    assert.ok(!kept.has('drawing.layer.Second'), 'the key is the id of the layer, not its name');
    assert.strictEqual(JSON.parse(w.ls.get('dl.tools.drawing.activeLayerId')), second, 'the active layer is kept by id');
    assert.strictEqual(JSON.parse(w.ls.get('dl.tools.drawing.layers')).length, 3);

    D = load(); // the next visit
    await D.init();
    assert.strictEqual(D.state.layers.length, 3);
    assert.strictEqual(D.state.activeLayerId, second);
    assert.strictEqual(D.state.layers[2].name, 'Second');
    assert.strictEqual(D.state.layers[0].fillColor, '#22c55eff');
    assert.strictEqual(D.state.features.length, 4);
    assert.strictEqual(D.state.features.filter((f) => f.properties.layerId === layerId).length, 4);
    assert.strictEqual(D.isReady(), true, 'kept drawings are on the map without opening the panel');
    assert.strictEqual(w.adapters.length, 2);
    assert.strictEqual(w.adapters[1].last.length, 4, 'and only once');
    assert.strictEqual(stylesOf(w.adapters[1], 'point')[0].pointColor, '#ef4444', 'in their layer\'s colour');

    // the store can be switched off: nothing more is written
    D.setPersist(false);
    D.removeLayer('Second');
    await sleep(1900);
    assert.ok(kept.has('drawing.layer.' + layerId), 'what was already kept stays');
    assert.ok(!kept.has('drawing.layer.Second'), 'the deleted layer\'s record was not written again');
    D.setPersist(true);
    await sleep(1900);
    assert.ok(!kept.has('drawing.layer.Second'), 'and is dropped once keeping is on again');
});

test('export: everything in one file, one file per layer, or the active layer', async () => {
    const w = world();
    const D = load();
    await D.init();
    await D.importFile(file('craters.geojson', sample));
    D.addLayer('Empty layer');
    const active = D.addLayer('Site A/B');
    D.setMode('point');
    w.adapters[0].cb.onClick(evt(25, 47));
    await sleep(60);

    const flat = D.exportBlob('flat');
    assert.strictEqual(flat.filename, 'DetectLab-drawings.geojson');
    assert.strictEqual(flat.count, 4);
    const parsed = JSON.parse(await flat.blob.text());
    assert.strictEqual(parsed.type, 'FeatureCollection');
    assert.strictEqual(parsed.features.length, 4);
    assert.strictEqual(parsed.features.filter((f) => f.properties.layerId === active).length, 1);

    const one = D.exportBlob('active');
    assert.strictEqual(one.filename, 'DetectLab-drawings_Site_A-B.geojson');
    assert.strictEqual(JSON.parse(await one.blob.text()).features.length, 1);

    const zip = D.exportBlob('perLayer');
    assert.strictEqual(zip.filename, 'DetectLab-drawings.zip');
    assert.strictEqual(zip.count, 4);
    const target = path.join(os.tmpdir(), 'detectlab-tools-drawing-export-test.zip');
    fs.writeFileSync(target, Buffer.from(await zip.blob.arrayBuffer()));
    const script = 'import zipfile, json, sys; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([[i.filename, len(json.loads(z.read(i))["features"])] for i in z.infolist()]))';
    const got = JSON.parse(execFileSync('python3', ['-c', script, target], { encoding: 'utf8' }));
    fs.unlinkSync(target);
    assert.deepStrictEqual(got, [['craters.geojson', 3], ['Site_A-B.geojson', 1]], 'an empty layer makes no file');
});

test('the Feature Iterator: wraps, orders, filters, deletes, follows a selection', async () => {
    const w = world();
    const D = load();
    await D.init();
    const pts = [
        point(20, 45, { name: 'p1', score: 5, class: 'a' }),
        point(21, 45, { name: 'p2', score: 9, class: 'b' }),
        point(22, 45, { name: 'p3', score: 1, class: 'a' }),
        point(23, 45, { name: 'p4', score: 7, class: 'b' }),
        point(24, 45, { name: 'p5', score: 3, class: 'c' })
    ];
    await D.importFile(file('points.geojson', { type: 'FeatureCollection', features: pts }));
    const layerId = D.state.layers[1].id;
    const names = () => D.iteratorList().map((f) => f.properties.name);
    D.iteratorStart(layerId);
    assert.strictEqual(D.state.iterator.layerId, layerId);
    assert.strictEqual(D.state.iterator.index, 0);
    assert.strictEqual(w.markers['drawing-iterator'].hollow, true);
    assert.deepStrictEqual([w.markers['drawing-iterator'].lng, w.markers['drawing-iterator'].lat], [20, 45]);
    assert.deepStrictEqual(w.centerOn.at(-1), [20, 45, undefined], 'a point is centred at the zoom the map has');
    D.iteratorSetZoom(14);
    D.iteratorStep(1);
    assert.strictEqual(D.state.iterator.index, 1);
    assert.deepStrictEqual(w.centerOn.at(-1), [21, 45, 14]);
    D.iteratorSetZoom('');
    D.iteratorStep(-1);
    D.iteratorStep(-1);
    assert.strictEqual(D.state.iterator.index, 4, 'wraps backwards');
    D.iteratorSet(99);
    assert.strictEqual(D.state.iterator.index, 4, 'clamped');
    D.iteratorSet(-3);
    assert.strictEqual(D.state.iterator.index, 0);
    D.iteratorSetSort('score', false);
    assert.deepStrictEqual(names(), ['p2', 'p4', 'p1', 'p5', 'p3']);
    assert.deepStrictEqual(w.centerOn.at(-1), [21, 45, undefined], 'the order change starts over on the first');
    D.iteratorSetSort('score', true);
    assert.deepStrictEqual(names(), ['p3', 'p5', 'p1', 'p4', 'p2']);
    D.iteratorSetSort('', false);
    assert.deepStrictEqual(names(), ['p1', 'p2', 'p3', 'p4', 'p5'], 'the file\'s own order');
    D.iteratorSetFilter('class:b');
    assert.deepStrictEqual(names(), ['p2', 'p4']);
    assert.strictEqual(D.state.features.length, 5, 'the filter narrows what is walked, not what is drawn');
    D.iteratorSet(1);
    assert.strictEqual(D.state.iterator.index, 1);
    key('ArrowLeft');
    assert.strictEqual(D.state.iterator.index, 0);
    key('ArrowRight');
    assert.strictEqual(D.state.iterator.index, 1);
    key('p');
    assert.strictEqual(D.state.iterator.index, 0);
    key('N');
    assert.strictEqual(D.state.iterator.index, 1);
    key('ArrowRight');
    assert.strictEqual(D.state.iterator.index, 0, 'wraps forwards');
    key('d');
    await sleep(60);
    assert.deepStrictEqual(names(), ['p4'], 'D deleted the framed feature');
    assert.strictEqual(D.state.features.length, 4);
    assert.strictEqual(w.adapters[0].last.length, 4);
    assert.deepStrictEqual([w.markers['drawing-iterator'].lng, w.markers['drawing-iterator'].lat], [23, 45], 'and the iterator moved on to the next');
    assert.deepStrictEqual(w.centerOn.at(-1), [23, 45, undefined]);
    D.iteratorSetFilter(null);
    assert.deepStrictEqual(names(), ['p1', 'p3', 'p4', 'p5']);
    D.setMode('select');
    const p5 = D.state.features.find((f) => f.properties.name === 'p5');
    w.draws[0].selectFeature(p5.id);
    assert.strictEqual(D.state.iterator.index, 3, 'selecting a feature of the layer jumps the iterator to it');
    w.draws[0].selectFeature(D.state.features.find((f) => f.properties.name === 'p1').id);
    assert.strictEqual(D.state.iterator.index, 0);
    const hidden = D.setLayerHidden(layerId, true);
    assert.strictEqual(hidden, undefined);
    assert.strictEqual(w.markers['drawing-iterator'], undefined, 'no ring around a feature of a hidden layer');
    D.setLayerHidden(layerId, false);
    assert.ok(w.markers['drawing-iterator']);
    D.iteratorStop();
    assert.strictEqual(w.markers['drawing-iterator'], undefined);
    assert.strictEqual(D.state.iterator.layerId, null);
    assert.ok(w.removed.includes('drawing-iterator'));
});

test('the Feature Iterator rings a line or a polygon, framed with a fifth of the view free', async () => {
    const w = world();
    const D = load();
    await D.init();
    await D.importFile(file('shapes.geojson', {
        type: 'FeatureCollection',
        features: [
            line([[20, 45], [21, 46]]),
            polygon([[22, 45], [23, 45], [23, 46], [22, 46], [22, 45]]),
            { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: [[[24, 45], [25, 46]], [[26, 45], [27, 46]]] } }
        ]
    }));
    D.iteratorStart(D.state.layers[1].id);
    assert.strictEqual(D.iteratorList().length, 4, 'a multi-line is imported as one feature per line');
    assert.deepStrictEqual(w.lines['drawing-iterator-line'].segments.map((s) => s.coords), [[[20, 45], [21, 46]]]);
    assert.deepStrictEqual(w.fit.at(-1), [[20, 45, 21, 46], 0.2]);
    D.iteratorStep(1);
    assert.strictEqual(w.lines['drawing-iterator-line'].segments.length, 1, 'the outer ring');
    assert.deepStrictEqual(w.lines['drawing-iterator-line'].segments[0].coords[0], [22, 45]);
    assert.deepStrictEqual(w.fit.at(-1), [[22, 45, 23, 46], 0.2]);
    assert.strictEqual(w.markers['drawing-iterator'], undefined, 'a shape is ringed, not pinned');
    assert.strictEqual(w.lines['drawing-iterator-line'].width, 4);
});

test('a link that brings a drawing: its own layer, switched-off remembered layers, the iterator', async () => {
    const w = world('?drawingUrl=https%3A%2F%2Fx%2Fnew.geojson&scrollTo=featureIterator&iteratorIndex=2');
    w.responses['https://x/new.geojson'] = { type: 'FeatureCollection', features: [point(1, 1, { name: 'n1' }), point(2, 2, { name: 'n2' }), point(3, 3, { name: 'n3' })] };
    w.responses['https://x/old.geojson'] = { type: 'FeatureCollection', features: [point(9, 9, { name: 'o1' })] };
    w.ls.set('dl.tools.drawing.layers', JSON.stringify([
        { id: 'default-layer', name: 'Layer 1', fillColor: '#3b82f6ff', strokeColor: '#2f68c5ff', strokeWidth: 2 },
        { id: 'old', name: 'old', fillColor: '#22c55eff', strokeColor: '#1c9c4cff', strokeWidth: 2, sourceUrl: 'https://x/old.geojson' }
    ]));
    const D = load();
    await D.init();
    await sleep(120);
    assert.deepStrictEqual(w.fetches, ['https://x/new.geojson'], 'only the link\'s own address is fetched');
    const linked = D.state.layers.find((l) => l.sourceUrl === 'https://x/new.geojson');
    assert.ok(linked, 'the link\'s drawing has a layer');
    assert.strictEqual(linked.name, 'new');
    assert.strictEqual(D.state.layers.find((l) => l.id === 'old').hidden, true, 'the remembered linked layer is switched off');
    assert.strictEqual(D.state.features.length, 3);
    assert.ok(D.state.features.every((f) => f.properties.layerId === linked.id));
    assert.strictEqual(D.state.iterator.layerId, linked.id, 'the iterator is on the link\'s layer');
    assert.strictEqual(D.state.iterator.index, 1, 'on the second feature (the link counts from 1)');
    assert.deepStrictEqual(w.centerOn.at(-1), [2, 2, undefined]);
    assert.deepStrictEqual(w.fit, [], 'the iterator frames the feature, not the whole file');
    const url = new URL(w.history.at(-1));
    assert.strictEqual(url.searchParams.get('drawingUrl'), 'https://x/new.geojson');
    assert.strictEqual(url.searchParams.get('iteratorLayer'), linked.id);
    assert.strictEqual(url.searchParams.get('iteratorIndex'), '2');
});

test('a reload keeps the layers as they were left and fetches the linked ones that are on', async () => {
    const w = world('?drawingUrl=https%3A%2F%2Fx%2Fnew.geojson');
    w.responses['https://x/new.geojson'] = { type: 'FeatureCollection', features: [point(1, 1, { name: 'n1' })] };
    w.responses['https://x/old.geojson'] = { type: 'FeatureCollection', features: [point(9, 9, { name: 'o1' }), point(9, 10, { name: 'o2' })] };
    w.ls.set('dl.tools.drawing.layers', JSON.stringify([
        { id: 'default-layer', name: 'Layer 1', fillColor: '#3b82f6ff', strokeColor: '#2f68c5ff', strokeWidth: 2 },
        { id: 'old', name: 'old', fillColor: '#22c55eff', strokeColor: '#1c9c4cff', strokeWidth: 2, sourceUrl: 'https://x/old.geojson' }
    ]));
    const real = performance.getEntriesByType;
    performance.getEntriesByType = () => [{ type: 'reload' }];
    let D;
    try {
        D = load();
        await D.init();
        await sleep(120);
    } finally {
        delete performance.getEntriesByType;
        if (real) performance.getEntriesByType = real;
    }
    assert.deepStrictEqual(w.fetches.sort(), ['https://x/new.geojson', 'https://x/old.geojson']);
    assert.strictEqual(D.state.layers.find((l) => l.id === 'old').hidden, undefined);
    assert.strictEqual(D.featureCount('old'), 2, 'the remembered linked layer is refilled');
    assert.strictEqual(D.state.layers.filter((l) => l.sourceUrl === 'https://x/new.geojson').length, 1);
    assert.strictEqual(D.state.iterator.layerId, null, 'the link does not start the iterator');
});

test('importing an address: kept in the link, refilled not duplicated, errors are readable', async () => {
    const w = world();
    const D = load();
    await D.init();
    w.responses['https://x/track.geojson'] = { type: 'FeatureCollection', features: [point(1, 1), point(2, 2)] };
    assert.strictEqual(await D.importUrl('https://x/track.geojson', true), 2);
    assert.strictEqual(D.state.layers.length, 2);
    assert.strictEqual(D.state.layers[1].sourceUrl, 'https://x/track.geojson');
    assert.ok(new URL(w.history.at(-1)).searchParams.get('drawingUrl'), 'a kept address is in the link');
    w.responses['https://x/track.geojson'] = { type: 'FeatureCollection', features: [point(3, 3)] };
    assert.strictEqual(await D.importUrl('https://x/track.geojson', true), 1);
    assert.strictEqual(D.state.layers.length, 2, 'the same address refills its layer');
    assert.strictEqual(D.state.features.length, 1);
    await assert.rejects(D.importUrl('https://x/missing.geojson', false), /answered 404/);
    await assert.rejects(D.importUrl('   ', true), /No URL/);
    await assert.rejects(D.importFile(file('notes.txt', 'hello')), /unsupported format/);
    await assert.rejects(D.importFile(file('empty.geojson', { type: 'FeatureCollection', features: [] })), /no importable features/);
    assert.strictEqual(D.state.layers.length, 2, 'a failed import leaves no layer behind');
    assert.strictEqual(D.state.features.length, 1);
    w.responses['https://x/once.geojson'] = { type: 'FeatureCollection', features: [point(5, 5)] };
    assert.strictEqual(await D.importUrl('https://x/once.geojson', false), 1);
    assert.strictEqual(D.state.layers[2].sourceUrl, undefined, 'an address not kept in the link is a plain layer');
    assert.strictEqual(new URL(w.history.at(-1)).searchParams.get('drawingUrl'), 'https://x/track.geojson');
});

test('a linked layer is read-only: nothing is drawn into it or deleted from it', async () => {
    const w = world();
    const D = load();
    await D.init();
    w.responses['https://x/sites.geojson'] = { type: 'FeatureCollection', features: [point(1, 1), point(2, 2), point(3, 3)] };
    D.setMode('polygon');
    assert.strictEqual(await D.importUrl('https://x/sites.geojson', true), 3);
    const layer = D.state.layers[1];
    const a = w.adapters[0];
    assert.strictEqual(D.linkedActive(), true);
    assert.strictEqual(D.liveMode(), 'static', 'Terra Draw waits while a linked layer is active');
    assert.strictEqual(w.classes['tl-drawing-active'], false);
    assert.strictEqual(D.setMode('point'), false);
    assert.strictEqual(D.setMode('select'), false);
    assert.strictEqual(D.state.mode, 'polygon', 'the picked mode is kept for the next layer');
    a.cb.onClick(evt(24, 46));
    a.cb.onClick(evt(25, 46));
    await sleep(60);
    assert.strictEqual(D.state.features.length, 3, 'a click draws nothing');
    assert.strictEqual(D.featureCount(layer.id), 3);
    assert.strictEqual(D.featureCount('default-layer'), 0);

    // its features cannot be deleted, by id or through the iterator
    const first = D.layerFeatures(layer.id)[0];
    assert.strictEqual(D.deleteFeature(first.id), false);
    D.iteratorStart(layer.id);
    D.iteratorDelete();
    assert.strictEqual(D.state.features.length, 3);
    D.iteratorStop();

    // picking another layer brings the mode back
    D.setActiveLayer('default-layer');
    assert.strictEqual(D.linkedActive(), false);
    assert.strictEqual(D.liveMode(), 'polygon');
    assert.strictEqual(w.classes['tl-drawing-active'], true);
    a.cb.onClick(evt(30, 50));
    a.cb.onClick(evt(31, 50));
    a.cb.onClick(evt(31, 51));
    a.cb.onClick(evt(30.2, 50));
    await sleep(60);
    assert.strictEqual(D.featureCount('default-layer'), 1, 'the polygon went into the layer that was picked');
    assert.strictEqual(D.featureCount(layer.id), 3);

    // removing the linked layer while it is active leaves a layer to draw into
    D.setActiveLayer(layer.id);
    D.removeLayer(layer.id);
    assert.strictEqual(D.linkedActive(), false);
    assert.strictEqual(D.state.activeLayerId, 'default-layer');
    assert.strictEqual(D.liveMode(), 'polygon');
});

test('the drawings move to the map that is on screen', async () => {
    const w = world();
    const D = load();
    await D.init();
    await D.importFile(file('craters.geojson', sample));
    const first = w.adapters[0];
    assert.strictEqual(first.last.length, 3);
    w.map = makeMap(w);
    w.view = { kind: '3d', map: w.map };
    w.viewWatchers.forEach((fn) => fn());
    await sleep(80);
    assert.strictEqual(w.adapters.length, 2);
    assert.strictEqual(first.cb, null, 'the old adapter let go of the old map');
    assert.strictEqual(w.adapters[1].last.length, 3, 'the new map shows the same drawings');
    assert.strictEqual(D.liveMode(), 'select');
    assert.strictEqual(D.state.features.length, 3, 'and the engine still holds them once');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ok  ' + name);
        } catch (error) {
            failed++;
            console.log('FAIL  ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, process.env.VERBOSE ? 40 : 5).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
