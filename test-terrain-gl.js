'use strict';
/*
 * test-terrain-gl.js
 * ───────────────────
 * The paint of the MapLibre terrain layers (js/terrain-gl.js) is Iconem's
 * terrain-viewer paint (lib/layer-paints.ts, lib/color-ramps.ts), over
 * DetectLab's settings: the hillshade methods and their presets, the colour
 * relief's real-unit stops (hole stop, top stop, hard bands, symmetric and
 * inverted ramps) and the Terrarium DEM tile with its holes.
 *
 * Run:  node test-terrain-gl.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');

const html = read('index.html');
const sw = read('sw.js');
for (const asset of ['js/lidar-hillshade.js?v=4', 'js/terrain-gl.js?v=20261227-mobile-viz-area', 'js/terrain-tiles.js?v=13', 'js/visualization-modes.js?v=20261227-mobile-viz-area', 'js/map3d-terrain.js?v=20261227-mobile-viz-area']) {
    assert(html.includes(asset) && sw.includes(asset), asset + ' is tagged in index.html and precached');
}
assert(/CACHE_NAME = 'detectlab-v(4[8-9]\d|[5-9]\d\d)-/.test(sw), 'the service worker cache is v482 or newer');

/* js/terrain-tiles.js needs a window; nothing here touches the DOM. */
global.window = global;
global.location = { protocol: 'http:' };
new Function('window', 'location', read('js/terrain-tiles.js'))(global.window, global.location);
const T = global.DLTerrainTiles;
for (const key of ['size', 'order', 'sources', 'maxZoom', 'elevation', 'padded', 'localTile', 'matcap', 'octavesFor', 'haloFor', 'pyramid', 'runJob', 'overlaySpec', 'tileBitmap', 'projectShadows', 'buildingShadows']) {
    assert(typeof T[key] !== 'undefined', 'DLTerrainTiles.' + key);
}
assert.strictEqual(T.haloFor(['slope'], { slope: { radius: 3 } }, true), 0, 'a local / grid-only tile has no halo');
assert.strictEqual(T.haloFor(['slope'], { slope: { radius: 3 } }, false), 3);

const GL = require('./js/terrain-gl.js');
assert.deepStrictEqual(GL.ORDER.slice(0, 4), ['local', 'hypsometry', 'analysis', 'aspect']);
assert.strictEqual(GL.ORDER[GL.ORDER.length - 1], 'buildings', 'building shadows sit above the terrain shadows');
assert(GL.ORDER.indexOf('shade') < GL.ORDER.indexOf('matcap') && GL.ORDER.indexOf('matcap') < GL.ORDER.indexOf('materials'));

// ── hillshade: computeHillshadePaint ────────────────────────────────────────
const shade = { method: 'combined', azimuth: 300, altitude: 40, exaggeration: 0.75, shadow: '#102030', highlight: '#f0e0d0', accent: '#7f7f7f' };
assert.deepStrictEqual(GL.hillshadePaint(shade, 0.6), {
    'hillshade-illumination-direction': 300,
    'hillshade-shadow-color': 'rgba(16, 32, 48, 0.6)',
    'hillshade-highlight-color': 'rgba(240, 224, 208, 0.6)',
    'hillshade-illumination-altitude': 40,
    'hillshade-exaggeration': 0.75,
    'hillshade-method': 'combined',
    'hillshade-illumination-anchor': 'map'
});
const standard = GL.hillshadePaint({ ...shade, method: 'standard' }, 1);
assert.strictEqual(standard['hillshade-accent-color'], '#7f7f7f');
assert(!('hillshade-method' in standard), 'standard is the default method: it is left out');
assert.strictEqual(GL.hillshadePaint({ ...shade, method: 'igor' }, 1)['hillshade-method'], 'igor');
assert(!('hillshade-illumination-altitude' in GL.hillshadePaint({ ...shade, method: 'igor' }, 1)), 'igor has no altitude');
const basic = GL.hillshadePaint({ ...shade, method: 'basic' }, 1);
assert.strictEqual(basic['hillshade-illumination-altitude'], 90 - (90 - 40) / 6.28, 'basic: the viewer divides the altitude');
// The presets carry their own colours: multidr-colors and duotone-nw-ne.
assert.deepStrictEqual(GL.hillshadePaint({ ...shade, method: 'aspect' }, 0.5), {
    'hillshade-method': 'multidirectional',
    'hillshade-highlight-color': ['#FF4000', '#FFFF00', '#40ff00', '#00FF80'],
    'hillshade-shadow-color': ['#00bfff', '#0000ff', '#bf00ff', '#FF0080'],
    'hillshade-illumination-direction': [270, 315, 0, 45],
    'hillshade-illumination-altitude': [30, 30, 30, 30],
    'hillshade-illumination-anchor': 'map'
});
assert.deepStrictEqual(GL.hillshadePaint({ ...shade, method: 'duotone' }, 1), {
    'hillshade-method': 'multidirectional',
    'hillshade-highlight-color': ['#FFFFFF', '#4A90D9'],
    'hillshade-shadow-color': ['#000000', '#B8692E'],
    'hillshade-illumination-direction': [315, 45],
    'hillshade-illumination-altitude': [35, 35],
    'hillshade-illumination-anchor': 'map'
});

// ── colour relief: computeColorReliefPaint over a resolved ramp ─────────────
const ramp = { rampStops: [[0, '#000000ff'], [0.5, '#ff000080'], [1, '#ffffffff']], rampLo: 100, rampHi: 1100, rampDiscrete: false };
assert.deepStrictEqual(GL.colorReliefPaint(ramp, 0.35), {
    'color-relief-opacity': 0.35,
    'color-relief-color': ['interpolate', ['linear'], ['elevation'],
        -10000, 'rgba(0, 0, 0, 0)', -9999.5, 'rgba(0, 0, 0, 1)',
        100, 'rgba(0, 0, 0, 1)', 600, 'rgba(255, 0, 0, 0.502)', 1100, 'rgba(255, 255, 255, 1)']
});
// Min / Max of the row replace the ramp's own range.
assert.deepStrictEqual(GL.realStops({ ...ramp, min: 0, max: 2000 }), [[0, 'rgba(0, 0, 0, 1)'], [1000, 'rgba(255, 0, 0, 0.502)'], [2000, 'rgba(255, 255, 255, 1)']]);
// Symmetric: the wider side decides, around zero.
assert.deepStrictEqual(GL.realStops({ ...ramp, min: -20, max: 60, symmetric: true }).map((s) => s[0]), [-60, 0, 60]);
// Invert: the colour of the mirrored position.
assert.deepStrictEqual(GL.realStops({ ...ramp, invert: true }), [[100, 'rgba(255, 255, 255, 1)'], [600, 'rgba(255, 0, 0, 0.502)'], [1100, 'rgba(0, 0, 0, 1)']]);
// Equal values collapse to the later colour: MapLibre wants strictly ascending stops.
const collapsed = GL.realStops({ rampStops: [[0, '#000000ff'], [0.5, '#00ff00ff'], [0.5, '#0000ffff'], [1, '#ffffffff']], rampLo: 0, rampHi: 100 });
assert.deepStrictEqual(collapsed.map((s) => s[0]), [0, 50, 100]);
assert.strictEqual(collapsed[1][1], 'rgba(0, 0, 255, 1)');
// Hard bands: each colour holds to a hair before the next stop, and the top
// class gets one more stop so the last pair cannot collapse in the encoding.
const bands = GL.colorReliefPaint({ rampStops: [[0, '#2ecc40ff'], [0.5, '#ffdc00ff'], [1, '#ff4136ff']], rampLo: 0, rampHi: 40, rampDiscrete: true }, 1)['color-relief-color'];
assert.deepStrictEqual(bands.slice(3), [
    -10000, 'rgba(0, 0, 0, 0)', -9999.5, 'rgba(46, 204, 64, 1)',
    0, 'rgba(46, 204, 64, 1)', 19.999, 'rgba(46, 204, 64, 1)', 20, 'rgba(255, 220, 0, 1)',
    39.999, 'rgba(255, 220, 0, 1)', 40, 'rgba(255, 65, 54, 1)', 40.25, 'rgba(255, 65, 54, 1)'
]);
// A ramp that already reaches the DEM floor keeps its first stop.
const floor = GL.colorReliefPaint({ rampStops: [[0, '#000000ff'], [1, '#ffffffff']], rampLo: -10000, rampHi: 0 }, 1)['color-relief-color'];
assert.strictEqual(floor[3], -10000);
assert.strictEqual(floor[4], 'rgba(0, 0, 0, 1)');
// The library ramp of DetectLab resolves the same way as the kernels draw it.
const Ramps = require('./js/terrain-ramps.js');
const terrain = Ramps.resolve({ ramp: 'builtin/terrain' });
assert.deepStrictEqual(GL.realStops({ rampStops: terrain.stops, rampLo: terrain.lo, rampHi: terrain.hi }).map((s) => s[0]), [0, 1250, 2500]);
// A degenerate range (Min = Max) cannot be an interpolate expression: the
// layer still paints, in grey, with the DEM floor left transparent.
const degenerate = GL.colorReliefPaint({ rampStops: [[0, '#000000ff'], [1, '#ffffffff']], rampLo: 5, rampHi: 5 }, 1)['color-relief-color'];
assert.deepStrictEqual(degenerate.slice(3), [-10000, 'rgba(0, 0, 0, 0)', -9999.5, 'rgb(0, 0, 0)', 0, 'rgb(0, 0, 0)', 1, 'rgb(255, 255, 255)']);
assert.deepStrictEqual(GL.realStops({ rampStops: [[0, '#000000ff'], [1, '#ffffffff']], rampLo: 5, rampHi: 5 }), []);

// ── the DEM tile: Terrarium, holes at the floor ─────────────────────────────
const grid = new Float32Array([0, 1000, -12.5, NaN, 8848.86, -32768, 32767.99, Infinity, 1]);
const px = GL.encodeDem(grid, 3);
assert.strictEqual(px.length, 9 * 4);
const at = (i) => [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]];
const decode = (i) => (at(i)[0] * 65536 + at(i)[1] * 256 + at(i)[2]) / 256 - 32768;
assert.deepStrictEqual(at(0), [128, 0, 0, 255]);
assert.strictEqual(decode(1), 1000);
assert.strictEqual(decode(2), -12.5);
assert.deepStrictEqual(at(3), [88, 240, 0, 255], 'nodata is the viewer\'s hole: −10000 m');
assert.strictEqual(decode(3), -10000);
assert.strictEqual(decode(4), 8848.859375, '1/256 m');
assert.strictEqual(decode(5), -32768);
assert.strictEqual(decode(6), 32767.98828125);
assert.deepStrictEqual(at(7), [88, 240, 0, 255], 'a non-finite height is a hole');
assert.deepStrictEqual(at(8), [128, 1, 0, 255], '1 m');
assert.strictEqual(GL.demUrl('my source/1'), 'dl-dem://my%20source%2F1/{z}/{x}/{y}');

console.log('PASS: terrain-gl paint (hillshade methods and presets, colour relief stops, DEM tile), DLTerrainTiles exports, asset tags');
