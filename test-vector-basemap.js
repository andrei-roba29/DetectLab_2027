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
    assert.ok(at('js/vector-basemap.js?v=20261224-vector-basemap') >= 0, 'module script tag');
    assert.ok(at('js/vector-basemap.js') < at('js/terrain-sources-ui.js'), 'loads before the sources UI mounts it');
    assert.ok(at('js/heritage-global.js?v=20261224-vector-basemap') >= 0, 'heritage-global re-tagged');
    const sw = read('sw.js');
    assert.ok(Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]) >= 504, 'v504+ cache');
    for (const asset of ['js/vector-basemap.js?v=20261224-vector-basemap',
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

    console.log('test-vector-basemap: PASS');
})().catch((e) => { console.error(e); process.exit(1); });
