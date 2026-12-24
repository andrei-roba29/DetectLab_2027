'use strict';
/* Raster maps with a narrow native zoom range stay visible at EVERY map
 * zoom: below the source's first zoom the boundary tiles are fetched (and
 * composited into the map-zoom tile, stride-sampled past 16×16 so the tile
 * count stays bounded — never Leaflet's 4^gap native scaling, which froze
 * the tab on the PMTiles layers); above its last zoom the covering boundary
 * tile is fetched and cropped. The layer's own min/max zoom never hides the
 * source. The pure plan math lives in xyzBoundaryPlan (js/terrain-sources-ui.js). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const windowStub = {};
const sandbox = { window: windowStub, console };
vm.createContext(sandbox);
vm.runInContext(read('js/terrain-sources-ui.js'), sandbox, { filename: 'terrain-sources-ui.js' });
const plan = windowStub.initTerrainSources && windowStub.initTerrainSources._xyzBoundaryPlan;
assert.equal(typeof plan, 'function', 'xyzBoundaryPlan is exposed for tests');

/* ── in range: the tile itself ─────────────────────────────────────────── */
let p = plan(10, 512, 340, 0, 5, 18);
assert.equal(p.z, 10, 'in range keeps the zoom');
assert.deepEqual(p.draws, [{ x: 512, y: 340, dx: 0, dy: 0, dw: 1, dh: 1, sx: 0, sy: 0, sw: 1, sh: 1 }],
    'in range draws the tile itself, full canvas');

/* ── exactly at the boundaries: still the tile itself ──────────────────── */
p = plan(5, 3, 2, 0, 5, 18);
assert.equal(p.z, 5, 'at the minimum zoom the tile itself is fetched');
assert.equal(p.draws.length, 1, 'one draw at the minimum');
p = plan(18, 900, 700, 0, 5, 18);
assert.equal(p.z, 18, 'at the maximum zoom the tile itself is fetched');
assert.equal(p.draws.length, 1, 'one draw at the maximum');

/* ── above the maximum: the covering boundary tile, cropped ────────────── */
p = plan(18, 100, 50, 0, 5, 15);           // urlZ 18, native max 15, gap 3
assert.equal(p.z, 15, 'overzoom fetches the maximum native zoom');
assert.equal(p.draws.length, 1, 'one covering tile');
const crop = p.draws[0];
assert.equal(crop.x, 12, 'covering tile x = floor(100 / 8)');
assert.equal(crop.y, 6, 'covering tile y = floor(50 / 8)');
assert.ok(Math.abs(crop.sx - 0.5) < 1e-12 && Math.abs(crop.sy - 0.25) < 1e-12,
    'the source rect is the screen tile\u2019s quadrant of the covering tile');
assert.ok(Math.abs(crop.sw - 0.125) < 1e-12 && Math.abs(crop.sh - 0.125) < 1e-12,
    'the cropped eighth is drawn full-canvas');

/* ── below the minimum: the covering boundary tiles, exactly ───────────── */
p = plan(7, 10, 20, 0, 9, 18);             // gap 2 → 4×4 native tiles
assert.equal(p.z, 9, 'underzoom fetches the minimum native zoom');
assert.equal(p.draws.length, 16, 'all 16 covering tiles at gap 2');
assert.deepEqual([p.draws[0].x, p.draws[0].y, p.draws[0].dx, p.draws[0].dy, p.draws[0].dw],
    [40, 80, 0, 0, 0.25], 'the first covering tile lands at the canvas origin at quarter size');
const lastCell = p.draws[p.draws.length - 1];
assert.deepEqual([lastCell.x, lastCell.y, lastCell.dx, lastCell.dy], [43, 83, 0.75, 0.75],
    'the last covering tile fills the canvas corner');

/* ── far below the minimum: bounded, stride-sampled ────────────────────── */
p = plan(2, 1, 1, 0, 14, 18);              // gap 12 → 4096 covering tiles
assert.equal(p.z, 14, 'extreme underzoom still fetches the minimum zoom');
assert.equal(p.draws.length, 256, 'the plan is capped at 16×16 draws — never 4^gap');
assert.equal(p.draws[0].dw, 1 / 16, 'each sampled tile fills a 1/16 cell (the minified map)');
assert.deepEqual([p.draws[0].x, p.draws[0].y], [4096, 4096], 'sampling starts at the covering range origin');
assert.equal(p.draws[1].x - p.draws[0].x, 256, 'the stride skips 256 native tiles between samples');

/* ── 512 px services (urlOffset -1): coords arrive at URL density ──────── */
p = plan(9, 100, 60, -1, 8, 18);           // map z9 → tile z8 = the minimum
assert.equal(p.z, 8, 'a 512 service at map zoom 9 fetches tile zoom 8');
assert.equal(p.draws.length, 1, 'identity at the 512 minimum');
assert.equal(p.draws[0].x, 100, 'coords are already at URL density (tileSize division)');
p = plan(20, 100, 60, -1, 5, 18);          // tile z19 → clamp 18, gap 1
assert.equal(p.z, 18, '512 overzoom clamps to the maximum tile zoom');
assert.deepEqual([p.draws[0].x, p.draws[0].y, p.draws[0].sw], [50, 30, 0.5],
    'the covering tile and its half-crop');

/* ── wiring pins ────────────────────────────────────────────────────────── */
const tsui = read('js/terrain-sources-ui.js');
assert.ok(tsui.includes('xyzRasterLayer'), 'XYZ rasters are composited grid layers');
assert.ok(tsui.includes('layer._clampZoom = (z) => z'), 'Leaflet native scaling is neutralised (bounded tile count)');
assert.ok(tsui.includes('minNativeZoom: nMin - urlOffset'), 'the native range is declared for the mirror');
assert.ok(!tsui.includes('minZoom: (r.minzoom'), 'the layer-level minZoom gate is gone');
assert.ok(tsui.includes('common, { maxZoom: 22 }'), 'WMS rasters show at every zoom');
const hillshade = read('js/lidar-hillshade.js');
assert.ok(hillshade.includes('minNativeZoom: def.minzoom'), 'the hillshade grid declares its archive minimum');
assert.ok(!hillshade.includes('minZoom: def.minzoom'), 'the hillshade grid no longer hides below its minimum');

console.log('test-raster-zoom-clamp: PASS');
