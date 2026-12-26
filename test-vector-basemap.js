/* Vector layers under the base map (v504) — js/vector-basemap.js:
 * Overture buildings + Buildings (Overture) settings (roofs / facade
 * colors / height when unknown / trees / season / tree density / lights),
 * VIDA buildings, OSM roads + labels. The module is probed under vm with
 * stubbed DOM/timers; the pure parts (state, expressions, season mapping,
 * STAC release resolution, Liberty layer cloning) and the wiring pins
 * (index.html script order, service-worker precache, sheet mount) are
 * asserted. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function stubEl() {
    return {
        style: {}, dataset: {}, children: [], textContent: '', hidden: false, checked: false,
        classList: { toggle() {}, add() {}, remove() {} },
        appendChild(c) { this.children.push(c); return c; },
        append(c) { this.children.push(c); },
        setAttribute() {}, addEventListener() {}, remove() {},
        querySelector() { return stubEl(); },
    };
}
const root = {
    localStorage: { getItem: () => null, setItem() {} },
    _currentLang: () => 'en',
    document: undefined, // set below (the module reads the global `document`)
};
const intervals = [];
const sandbox = {
    window: root,
    document: {
        documentElement: { lang: 'en' },
        createElement: () => stubEl(),
        head: { appendChild() {} },
        addEventListener() {},
    },
    console,
    setInterval: (cb) => { intervals.push(cb); return intervals.length; },
    clearInterval() {},
    setTimeout: (cb) => { return 0; },
    clearTimeout() {},
    fetch: () => Promise.reject(new Error('offline stub')),
};
root.document = sandbox.document;
vm.runInNewContext(read('js/vector-basemap.js'), sandbox);
const api = root.DetectLabVectorBasemap;
assert.ok(api, 'DetectLabVectorBasemap exposed');
const T = api._test;

/* ── state normalisation ───────────────────────────────────────────────── */
assert.deepEqual(
    { roofs: api.state.roofs, facades: api.state.facades, defaultHeight: api.state.defaultHeight,
      season: api.state.season, treeDensity: api.state.treeDensity, theme: api.state.theme,
      overture: api.state.overture, trees: api.state.trees },
    { roofs: 'real', facades: false, defaultHeight: 4, season: 'sun', treeDensity: 1, theme: 'day', overture: false, trees: false });
assert.equal(T.normaliseState({ defaultHeight: 99 }).defaultHeight, 20);
assert.equal(T.normaliseState({ defaultHeight: -3 }).defaultHeight, 0);
assert.equal(T.normaliseState({ defaultHeight: 'x' }).defaultHeight, 4);
assert.equal(T.normaliseState({ treeDensity: 2 }).treeDensity, 1);
assert.equal(T.normaliseState({ treeDensity: -1 }).treeDensity, 0);
assert.equal(T.normaliseState({ roofs: 'bogus' }).roofs, 'real');
assert.equal(T.normaliseState({ season: 'bogus' }).season, 'sun');
assert.equal(T.normaliseState({ theme: 'bogus' }).theme, 'day');
assert.equal(T.normaliseState({ protomapsKey: '  abc  ' }).protomapsKey, 'abc');
assert.equal(T.normaliseState(null).roofs, 'real');

/* ── expressions ───────────────────────────────────────────────────────── */
const height = T.fallbackHeightExpression(4);
assert.equal(height[0], 'case');
assert.deepEqual(height[height.length - 1], 4);
assert.ok(JSON.stringify(height).includes('"num_floors"'), 'floors feed the height');
assert.equal(T.fallbackBaseExpression()[0], 'max');
assert.ok(JSON.stringify(T.facadeColorExpression()).includes('facade_color'));
const vida = JSON.stringify(T.vidaColorExpression());
for (const colour of ['#7ebc6f', '#4285f4', '#f25022']) assert.ok(vida.includes(colour), colour + ' in VIDA expression');
assert.ok(vida.includes('bf_source'));
assert.ok(JSON.stringify(T.knownHeightFilter()).includes('"any"'));

/* ── season mapping (upstream treeSeason) ──────────────────────────────── */
assert.equal(T.seasonForSetting('today', 180, 45, () => 'X'), 'auto');
assert.equal(T.seasonForSetting('winter', 180, 45, () => 'X'), 'winter');
let seenDate = null, seenLat = null;
const sun = T.seasonForSetting('sun', 180, -33.9, (d, lat) => { seenDate = d; seenLat = lat; return 'summer'; });
assert.equal(sun, 'summer');
assert.equal(seenLat, -33.9);
assert.equal(seenDate.getUTCMonth(), 5, 'day 180 lands in late June (UTC)');

/* ── Overture STAC release + URLs ──────────────────────────────────────── */
assert.equal(T.overtureBaseUrl('https://tiles.overturemaps.org/2026-11-18.0/buildings.pmtiles'),
    'https://tiles.overturemaps.org/2026-11-18.0/base.pmtiles');
assert.equal(T.tvlandmarksTemplate('trees', 'https://x/base.pmtiles'),
    'tvlandmarks://trees/{z}/{x}/{y}?src=' + encodeURIComponent('https://x/base.pmtiles'));

(async () => {
    const latest = await T.latestOvertureRelease(async () => ({ ok: true, json: async () => ({ latest: '2027-02-01.0' }) }));
    assert.equal(latest, '2027-02-01.0');
    T.resetOvertureRelease();
    assert.equal(await T.latestOvertureRelease(async () => ({ ok: false })), null, 'HTTP failure → fallback release upstream');
    T.resetOvertureRelease();
    assert.equal(await T.latestOvertureRelease(async () => ({ ok: true, json: async () => ({ latest: 'bad/../path' }) })), null,
        'malformed release rejected');

    /* ── Liberty cloning: line+symbol of the vector source only ──────── */
    const style = {
        sources: {
            openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
            ne2_shaded: { type: 'raster', tiles: ['https://x/{z}.png'] },
        },
        layers: [
            { id: 'background', type: 'background' },
            { id: 'park', type: 'fill', source: 'openmaptiles' },
            { id: 'waterway', type: 'line', source: 'openmaptiles' },
            { id: 'road', type: 'line', source: 'openmaptiles' },
            { id: 'place', type: 'symbol', source: 'openmaptiles', layout: { 'text-font': ['Noto Sans Regular'] } },
            { id: 'ne', type: 'raster', source: 'ne2_shaded' },
        ],
    };
    assert.equal(T.libertyVectorSourceId(style), 'openmaptiles');
    const cloned = T.libertyLayers(style, 'vb2d-osm-', 'vb2d-osm');
    assert.equal(JSON.stringify(cloned.map((l) => l.id)), JSON.stringify(['vb2d-osm-waterway', 'vb2d-osm-road', 'vb2d-osm-place']));
    assert.ok(cloned.every((l) => l.source === 'vb2d-osm'));
    assert.equal(JSON.stringify(T.collectStacks(cloned)), JSON.stringify([['Noto Sans Regular']]));
    assert.equal(T.stackKey(['Noto Sans Regular', 'Arial']), 'Noto Sans Regular,Arial');

    /* ── wiring pins ─────────────────────────────────────────────────── */
    const html = read('index.html');
    const at = (needle) => html.indexOf(needle);
    assert.ok(at('js/vector-basemap.js?v=20261226-no-globe-3d') >= 0, 'module script tag');
    assert.ok(at('js/vector-basemap.js') < at('js/terrain-sources-ui.js'), 'loads before the sources UI mounts it');
    assert.ok(at('js/heritage-global.js?v=20261224-vector-basemap') >= 0, 'heritage-global re-tagged');
    const sw = read('sw.js');
    assert.ok(Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]) >= 504, 'v504+ cache');
    for (const asset of ['js/vector-basemap.js?v=20261226-no-globe-3d',
        'js/landmarks-tiles.js?v=20261224-vector-basemap',
        'js/vendor/landmarks/maplibre-landmarks.bundle.js?v=20261224-vector-basemap',
        'js/vendor/landmarks/mvt-codec.bundle.js?v=20261224-vector-basemap']) {
        assert.ok(sw.includes("'" + asset + "'"), 'precached: ' + asset);
    }
    const sourcesUi = read('js/terrain-sources-ui.js');
    assert.ok(sourcesUi.includes('DetectLabVectorBasemap.mount(vectorBasemapBox)'), 'the sources UI mounts the controls');
    assert.ok(sourcesUi.includes('Vector layers'), 'vector heading in the Layers sidebar');
    assert.ok(sourcesUi.includes('[data-mode="base"]'), 'the control host anchors under the Raster Basemap card in the sidebar');
    const foldAt = sourcesUi.indexOf('basemapFold = fold(');
    const foldEnd = sourcesUi.indexOf("'Raster basemaps'", foldAt);
    assert.ok(foldAt >= 0 && foldEnd > foldAt && !sourcesUi.slice(foldAt, foldEnd).includes('vectorBasemapBox'),
        'the vector controls left the bottom sheet fold (sidebar, under Basemap — not the sheet)');
    const bundle = read('js/vendor/landmarks/maplibre-landmarks.bundle.js');
    assert.ok(!bundle.includes('from"three"') && !bundle.includes("from 'three'"), 'three is bundled in');
    assert.ok(bundle.length > 400000, 'landmarks bundle present (' + bundle.length + ' bytes)');

    /* ── sprites (upstream lib/style-overlay.ts) ───────────────────────── */
    assert.equal(T.prefixImage('bus_11', 'vo-x'), 'vo-x:bus_11');
    assert.equal(T.prefixImage('', 'vo-x'), '', 'empty stays empty');
    const eq = (a, b, m) => assert.equal(JSON.stringify(a), JSON.stringify(b), m);
    eq(T.prefixImage(['image', 'a'], 'vo-x'), ['image', 'vo-x:a']);
    eq(T.prefixImage(['match', ['get', 'c'], 'a', 'bus', 'def'], 'vo-x'),
        ['match', ['get', 'c'], 'a', 'vo-x:bus', 'vo-x:def'], 'match outputs prefixed, inputs not');
    eq(T.prefixImage(['literal', ['a']], 'vo-x'), ['literal', ['a']]);
    eq(T.prefixImage(['concat', 'x_', ['get', 'c']], 'vo-x'), ['concat', 'vo-x:', ['concat', 'x_', ['get', 'c']]]);
    const iconL = { id: 'l', type: 'symbol', layout: { 'icon-image': 'bus_11', 'text-field': 'x' }, paint: { 'fill-pattern': 'p' } };
    const patched = T.withSprite(iconL, 'vo-x');
    assert.equal(patched.layout['icon-image'], 'vo-x:bus_11');
    assert.equal(patched.layout['text-field'], 'x', 'non-image layout untouched');
    assert.equal(patched.paint['fill-pattern'], 'vo-x:p');
    assert.equal(iconL.layout['icon-image'], 'bus_11', 'original layer not mutated');
    assert.equal(T.withSprite(iconL, 'default'), iconL, 'default sprite: names stay');
    // acquire/release against a fake sprite host (MapLibre v6 shape)
    const sprites = [];
    const spriteHost = {
        getSprite: () => sprites.slice(),
        addSprite: (id, url) => { sprites.push({ id, url }); },
        removeSprite: (id) => { const i = sprites.findIndex((s) => s.id === id); if (i >= 0) sprites.splice(i, 1); },
    };
    assert.equal(T.acquireSprite(spriteHost, 'https://x/sprite', 'default'), 'default');
    assert.equal(T.acquireSprite(spriteHost, 'https://x/sprite', 'default'), 'default', 'second acquire reuses');
    T.releaseSprite(spriteHost, 'default');
    assert.equal(sprites.length, 1, 'still held by the second acquire');
    T.releaseSprite(spriteHost, 'default');
    assert.equal(sprites.length, 0, 'removed with the last release');
    sprites.push({ id: 'other', url: 'https://x/sprite' });
    assert.equal(T.acquireSprite(spriteHost, 'https://x/sprite', 'default'), 'other', 'present sprite at the address wins');
    T.releaseSprite(spriteHost, 'other');
    assert.equal(sprites.length, 1, 'a sprite that was already there is never removed');

    /* ── detach3D: upstream unmount cleanup on a fake 3D map ───────────── */
    function fakeMap3D(layerIds, sourceIds) {
        const layers = new Set(layerIds), sources = new Set(sourceIds), calls = [];
        const handlers = {};
        return {
            calls, layers, sources, handlers,
            on: (ev, fn) => { handlers[ev] = fn; },
            off: (ev, fn) => { calls.push(['off', ev]); if (handlers[ev] === fn) delete handlers[ev]; },
            getStyle: () => ({ layers: [...layers].map((id) => ({ id })) }),
            getLayer: (id) => (layers.has(id) ? { id } : undefined),
            getSource: (id) => (sources.has(id) ? { id } : undefined),
            addLayer: (l) => { layers.add(l.id); calls.push(['addLayer', l.id]); },
            addSource: (id) => { sources.add(id); calls.push(['addSource', id]); },
            removeLayer: (id) => { layers.delete(id); calls.push(['removeLayer', id]); },
            removeSource: (id) => { sources.delete(id); calls.push(['removeSource', id]); },
            setPaintProperty: () => {}, setFilter: () => {}, getFilter: () => undefined,
            getCenter: () => ({ lat: 46.8, lng: 25.7 }),
        };
    }
    const seededLayers = ['dl3d-trees', 'dl3d-roofs', 'dl3d-trees-keep', 'dl3d-trees-keep-pois', 'dl3d-trees-keep-water',
        'dl3d-wall-parts', 'dl3d-wall-buildings', 'dl3d-vida-fill', 'dl3d-osm-road'];
    const seededSources = ['dl3d-overture-trees', 'dl3d-overture', 'dl3d-vida', 'dl3d-osm'];
    const fm = fakeMap3D(seededLayers, seededSources);
    assert.equal(api.usedThreeOn(fm), false, 'not marked three-used yet');
    T.markThreeUsed(fm);
    assert.equal(api.usedThreeOn(fm), true, 'marked three-used (the park signal)');
    api.detach3D(fm);
    const removed = fm.calls.filter((c) => c[0] === 'removeLayer').map((c) => c[1]);
    const idx = (id) => removed.indexOf(id);
    assert.ok(idx('dl3d-trees') >= 0 && idx('dl3d-roofs') > idx('dl3d-trees'), 'custom layers first (trees, roofs)');
    assert.ok(idx('dl3d-wall-parts') > idx('dl3d-roofs') && idx('dl3d-wall-buildings') > idx('dl3d-wall-parts'),
        'walls after the custom layers that wrap them');
    assert.ok(idx('dl3d-vida-fill') > idx('dl3d-wall-buildings'), 'VIDA fill after the buildings');
    assert.equal(fm.layers.size, 0, 'every dl3d layer removed');
    assert.equal(fm.sources.size, 0, 'every dl3d source removed');
    api.detach3D(fm); // idempotent: a parked map is detached again on reopen
    assert.equal(fm.layers.size, 0);
    // hook → detach takes the named styledata handler off again
    const fm2 = fakeMap3D([], []);
    root.DetectLabMap3D = { isOpen: () => true, getMap: () => fm2 };
    api.state.overture = true;
    api.apply();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(typeof fm2.handlers.styledata === 'function', 'styledata resync hooked');
    api.detach3D(fm2);
    assert.equal(fm2.handlers.styledata, undefined, 'detach unhooks styledata (upstream cleanup off first)');
    api.state.overture = false;
    delete root.DetectLabMap3D;

    /* ── map3d lifecycle pins: upstream single-map lifecycle ──────────────
     * One map for the whole session: close() detaches the vector layers
     * (upstream unmount cleanup) and parks the map — it never destroys it.
     * Destroying canvases (fresh GL context + terrain RTT per close) is
     * the teardown the crash reports have in common, with the landmarks
     * renderer, VIDA and the Liberty roads+labels alike. */
    const m3d = read('js/map3d-terrain.js');
    const closeAt = m3d.indexOf('function close()');
    const closeEnd = m3d.indexOf('function fail3D', closeAt);
    const closeSrc = m3d.slice(closeAt, closeEnd);
    assert.ok(closeSrc.includes('vb.detach3D(map)'), 'close detaches the vector layers first');
    assert.ok(!closeSrc.includes('map.remove()'),
        'close never destroys the map (parked for the next open)');
    assert.ok(closeSrc.includes('state.parked = true'), 'the map is always parked, not destroyed');
    assert.ok(closeSrc.includes('if (wasOpen) cameraTo2D()'),
        'the camera is handed back only on a live close, not on the pre-open reset');
    assert.ok(m3d.includes('var reuseMap = !!(map && state.parked)'), 'openNow reuses the parked map');
    assert.ok(m3d.includes("map.setStyle(buildStyle(maplibre, false))"), 'reuse installs a fresh style on the same canvas');

    /* ── labelledRange label resolution (PWA panel photos) ─────────────── */
    // Callers pass a FUNCTION returning the resolved string; the old code
    // fed it to t() (pair[1] off a function = undefined) and every slider
    // caption rendered EMPTY. Pin the normalising resolver + no raw calls.
    const vbSrc = read('js/vector-basemap.js');
    assert.ok(vbSrc.includes('function resolveLabel()'), 'labelledRange resolves function/pair labels via resolveLabel');
    assert.ok(!vbSrc.includes("labelNode.textContent = t(labelPair())"), 'slider label is not built from t(function)');

    /* ── roads install once per style generation ──────────────────────────
     * sync3D runs on every styledata; the Liberty install (sprite, glyphs,
     * ~110 layers) must not re-run from a fresh promise callback each
     * time — it builds only while the map's dl3d-osm source is missing. */
    assert.ok(vbSrc.includes("if (!map.getSource('dl3d-osm'))") &&
              vbSrc.includes('libertyStyle3D') && vbSrc.includes('libertyJob3D'),
        'the Liberty roads+labels install is cached and guarded by the missing source');

    console.log('test-vector-basemap: PASS');
})().catch((e) => { console.error(e); process.exit(1); });
