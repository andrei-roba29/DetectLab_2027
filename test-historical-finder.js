/* „Alte hărți” Historical Map Finder: wiring, favourites and catalogue checks. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const index = read('index.html');
const sw = read('sw.js');

const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(read('js/historical-finder.js'), sandbox);
const finder = sandbox.DLHistoricalFinder;
assert.strictEqual(typeof sandbox.toggleOtherMaps, 'function');
assert.strictEqual(typeof sandbox.setOtherMapsOpacity, 'function');

const cluj = { kind: 'allmaps', url: 'https://annotations.allmaps.org/maps/a', title: 'Cluj', bbox: [23, 46, 24, 47] };
const paris = { kind: 'tiles', spec: { url: 'https://x.test/{z}/{x}/{y}.png' }, title: 'Paris', bbox: [2, 48, 3, 49] };
assert.deepStrictEqual(Array.from(finder.favoritesInView([cluj, paris], [23.5, 46.5, 23.6, 46.6]), (f) => f.title), ['Cluj']);
assert.strictEqual(finder.favoritesInView([cluj, paris], [10, 10, 11, 11]).length, 0);
assert.strictEqual(finder.validFavorite(cluj), true);
assert.strictEqual(finder.validFavorite(paris), true);
assert.strictEqual(finder.validFavorite({ ...cluj, url: 'javascript:alert(1)' }), false);
assert.strictEqual(finder.validFavorite({ ...paris, bbox: null }), false);

for (const asset of ['css/historical-finder.css', 'js/historical-finder.js']) {
    const tag = (index.match(new RegExp('(' + asset.replace(/[./]/g, '\\$&') + '\\?v=[\\w-]+)')) || [])[1];
    assert.ok(tag, asset + ' is loaded by index.html');
    assert.ok(sw.includes("'" + tag + "'"), asset + ' is precached under the same tag');
}
for (const m of read('js/historical-finder.js').matchAll(/'((?:js|data)\/[^'?]+)(\?v=[\w-]+)?'/g)) {
    assert.ok(fs.existsSync(path.join(__dirname, m[1])), m[1] + ' exists');
}
for (const id of ['otherMapsToggle', 'hfRowActions', 'hfSublayers']) assert.ok(index.includes('id="' + id + '"'), id);

const maps = JSON.parse(read('data/historical-finder-maps.json'));
const services = JSON.parse(read('data/historical-finder-services.json'));
assert.ok(maps.layers.length > 300 && services.svc.length > 3000);
const keyed = /apikey=|api_key=|access_token=|[?&]key=|[?&]token=|\/token\//i;
assert.ok(![...maps.layers.map((l) => l[4]), ...services.svc.map((s) => s[5])].some((u) => keyed.test(u)), 'no third-party keys');

// The engine builds with a stub Leaflet and keeps its area maths.
const layerClass = { prototype: {} };
layerClass.extend = () => Object.assign(function () {}, layerClass);
sandbox.L = { TileLayer: layerClass };
vm.runInContext(read('js/historical-finder-sources.js'), sandbox);
const engine = sandbox.DLFinderEngine({ data: maps, run: () => 1, opacity: () => 1, agolText: () => '', pane: 'p' });
assert.ok(engine.SOURCES.some((s) => s.id === 'allmaps') && engine.SOURCES.length > 20);
assert.strictEqual(engine.distance(engine.boxGeom([23, 46, 24, 47]), { lat: 46.5, lng: 23.5 }), 0);
assert.ok(engine.distance(engine.boxGeom([23, 46, 24, 47]), { lat: 46.5, lng: 25 }) > 70);
// Terrain library: coverage by bounds, worldwide sets everywhere, empty tiles dropped.
const lib = require('./js/terrain-sources-library.js').terrain;
const at = (w, s2, e, n) => finder.terrainsFor(lib, [w, s2, e, n]).map((x) => x.id);
assert.ok(at(-3.8, 40.3, -3.6, 40.5).includes('custom-1762932753467'));
assert.ok(!at(23.5, 46.7, 23.7, 46.8).includes('custom-1762932753467'));
assert.ok(at(23.5, 46.7, 23.7, 46.8).includes('custom-reearth-terrarium'));
assert.strictEqual(finder.validFavorite({ kind: 'terrain', title: 'x', bbox: [1, 2, 3, 4], spec: { url: 'https://a.test/{z}', terrainId: 'a' } }), true);
assert.strictEqual(finder.hasRelief([0, 0, 0], { name: 'x' }), false);
assert.strictEqual(finder.hasRelief([10, 300], { name: 'x' }), true);
assert.strictEqual(finder.hasRelief([10, 300], { name: 'Open Waters Seascape Bathymetry' }), false);
assert.deepStrictEqual({ ...finder.areaTile({ lat: 0, lng: 0 }, 5, 18) }, { z: 12, x: 2048, y: 2048 });
// The satellite base map's pane is at 398: the finder's maps must sit above it.
assert.ok(Number(read('js/historical-finder.js').match(/zIndex = (\d+)/)[1]) > 398);
console.log('historical finder tests passed');
