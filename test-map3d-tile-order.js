'use strict';
/* ============================================================================
 * test-map3d-tile-order.js — the order MapLibre asks for tiles in
 * ----------------------------------------------------------------------------
 * Why this test exists
 *   MapLibre's `coveringTiles()` returns the tiles of the current view sorted
 *   by `distanceSq`, and `TileManager._updateRetainedTiles()` calls `_addTile`
 *   for each of them in that exact order — so that sort IS the network order.
 *   The key compares the map centre in *nominal-zoom* tile units with a
 *   tile's own x/y at *its* zoom. Flat maps use one zoom level, so the
 *   comparison is harmless; a pitched or terrain view mixes zoom levels (z12
 *   at the horizon, z18 under the camera), so every coarser tile gets a
 *   meaningless distance and the load order depends on the location on Earth.
 *   That is the "the tiles that load first are in the distance / not in the
 *   point of view" report. DetectLab has patched the vendored SDK since
 *   5.24.0; the patch is re-applied on every rebuild by
 *   tools/build-maplibre.mjs, and 6.22.0 still needs it (#8494 is open).
 *
 * What is checked
 *   1. The vendored bundle carries the fix (upstream maplibre/maplibre-gl-js
 *      #8494): tile centres are scaled to the nominal grid with a float power
 *      of two before the distance is taken.
 *   2. The *shipped minified expression* — extracted from js/maplibre-gl.js,
 *      not a copy — ranks a near z17 tile before a far z13 one, while the old
 *      expression ranked them the other way round. The minifier renames its
 *      locals on every release, so the names are read from the bundle.
 *   3. On a deterministic mixed-zoom set the shipped expression is monotonic
 *      in the true distance from the map centre (measured in one grid).
 *   4. The cache-busting tag and the shell cache point at the patched file, so
 *      an installed PWA picks it up instead of the bundle it cached before.
 *   5. tools/build-maplibre.mjs re-applies the patch, so re-vendoring a newer
 *      SDK cannot silently drop it.
 * ========================================================================== */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const sdk = fs.readFileSync('js/maplibre-gl.js', 'utf8');
const registry = fs.readFileSync('js/layer-registry.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
const buildScript = fs.readFileSync('tools/build-maplibre.mjs', 'utf8');

const TAG = '20261215-live-lighting';

/* The shipped key, with the minifier's own names captured:
 *   distanceSq: sqrLen([centre[0] - (x + .5) * 2^(nominalZ - tile.zoom),
 *                        centre[1] - (y + .5) * 2^(nominalZ - tile.zoom)])  */
const SHIPPED = /distanceSq:([$\w]+)\(\[([$\w]+)\[0\]-\(([$\w]+)\+\.5\)\*Math\.pow\(2,([$\w]+)-([$\w]+)\.zoom\),([$\w]+)\[1\]-\(([$\w]+)\+\.5\)\*Math\.pow\(2,\4-\5\.zoom\)\]\)/;

/* ── 1. the patch is present, and the old key is gone ─────────────────────── */
{
    assert(sdk.includes('DetectLab: coveringTiles nearest-first (upstream #8494)'),
        'the vendored SDK carries the documented coveringTiles patch');
    assert(SHIPPED.test(sdk), 'the distance is taken between scaled tile centres');
    assert(!/\[[$\w]+\[0\]-\.5-[$\w]+,[$\w]+\[1\]-\.5-[$\w]+\]/.test(sdk),
        'the mixed-zoom distance (a tile\'s own x/y against a nominal-zoom centre) is gone');
    assert.strictEqual((sdk.match(/distanceSq:/g) || []).length, 1,
        'there is exactly one coveringTiles sort key in the bundle');
    /* The bundle must still load after the edit (and stay the version the
     * registry/notes were written against). 6.x is an ES module bundled into
     * a classic script that defines `maplibregl`, and its footer reads
     * `document`, so it is evaluated in a sandbox with the few DOM globals the
     * SDK touches while loading. */
    const element = () => ({ style: {}, setAttribute() {}, appendChild() {},
        getContext: () => null, classList: { add() {}, remove() {}, contains: () => false } });
    const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
        TextDecoder, TextEncoder, URL, Blob, performance, navigator: { userAgent: 'node' },
        location: { href: 'http://localhost/' },
        document: { currentScript: null, documentElement: element(), head: element(), body: element(),
            createElement: element, addEventListener() {}, removeEventListener() {},
            querySelector: () => null, getElementsByTagName: () => [] } };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(sdk, sandbox, { filename: 'js/maplibre-gl.js' });
    const sdkModule = sandbox.maplibregl;
    assert(sdkModule, 'the patched bundle evaluates and defines maplibregl');
    assert.strictEqual(sdkModule.getVersion(), '6.22.0',
        'the patched bundle loads and reports the vendored version');
    assert.strictEqual(typeof sdkModule.createTileMesh, 'function',
        'the SDK exports createTileMesh, which the live lighting layers build their meshes with');
    console.log('  ✓ the vendored MapLibre 6.22.0 carries the coveringTiles ordering fix');
}

/* ── 2. execute the shipped expression, not a re-implementation ───────────── */
const marker = 'distanceSq:';
const start = sdk.indexOf(marker);
const end = sdk.indexOf(',tileDistanceToCamera', start);
assert(start !== -1 && end > start, 'the coveringTiles sort key is extractable');
const expression = sdk.slice(start + marker.length, end);
const shipped = SHIPPED.exec(sdk);
assert(shipped && shipped[0] === marker + expression,
    'the extracted key is exactly the scaled-centre expression the patch wrote');
/* The bundle's locals, named as they are in the minified function:
 *   centre   = centre point in NOMINAL-zoom tile units
 *   tileX/Y  = the tile's x/y at its own zoom
 *   nominal  = nominal zoom, stack = the stack entry ({zoom})
 *   sqrLen   = vec2.sqrLen                                              */
const [, sqrLen, centre, tileX, nominal, stack, , tileY] = shipped;
const distanceSq = new Function(centre, stack, nominal, sqrLen,
    'const ' + tileX + ' = ' + stack + '.x, ' + tileY + ' = ' + stack + '.y; return ' + expression + ';');
const t = { as: (pair) => pair[0] * pair[0] + pair[1] * pair[1] };
const key = (tile, nominalZ, centre) =>
    distanceSq(centre, { x: tile.x, y: tile.y, zoom: tile.z }, nominalZ, t.as);

/* The old key, for the comparison: centre in nominal units against the tile's
 * raw x/y at its own zoom. */
const oldKey = (tile, centre) =>
    t.as([centre[0] - 0.5 - tile.x, centre[1] - 0.5 - tile.y]);

/* A pitched view: the camera sits at nominal z16. The tile under the camera is
 * a z17 tile (close, magnified); the horizon is covered by a z13 tile that is
 * far away. Both are on screen at the same time. */
const NOMINAL = 16;
const CENTRE = [32768, 32768];
const near = { z: 17, x: 65538, y: 65538 };   /* ~1.5 nominal tiles from centre */
const far = { z: 13, x: 4104, y: 4104 };      /* ~68 nominal tiles from centre  */

assert(oldKey(far, CENTRE) < oldKey(near, CENTRE),
    'the old key sorted the far, coarse tile first — the reported symptom');
assert(key(near, NOMINAL, CENTRE) < key(far, NOMINAL, CENTRE),
    'the shipped key sorts the near, fine tile first');
console.log('  ✓ near z17 is requested before far z13 (the old key did the opposite)');

/* ── 3. monotonic in the true distance on a mixed-zoom set ────────────────── */
{
    /* Deterministic spread of tiles around the centre, z12–z18 — the range a
     * 62° pitched terrain view produces. All coordinates are at the tile's own
     * zoom, exactly what coveringTiles hands to the sort key. */
    const tiles = [];
    for (let z = 12; z <= 18; z += 1) {
        const span = Math.pow(2, z);
        const base = Math.floor(span / 2);
        for (let dx = -2; dx <= 2; dx += 1) {
            for (let dy = -2; dy <= 2; dy += 1) {
                tiles.push({ z, x: base + dx * (z >= 16 ? 3 : 1), y: base + dy * (z >= 16 ? 3 : 1) });
            }
        }
    }
    const trueDistance = (tile) => {
        const scale = Math.pow(2, NOMINAL - tile.z);
        const cx = (tile.x + 0.5) * scale;
        const cy = (tile.y + 0.5) * scale;
        return Math.hypot(CENTRE[0] - cx, CENTRE[1] - cy);
    };
    const shipped = tiles.slice().sort((a, b) => key(a, NOMINAL, CENTRE) - key(b, NOMINAL, CENTRE));
    for (let i = 1; i < shipped.length; i += 1) {
        const previous = trueDistance(shipped[i - 1]);
        const current = trueDistance(shipped[i]);
        assert(current + 1e-6 >= previous,
            'shipped order is monotonic in true distance (' + previous + ' → ' + current + ')');
    }
    /* And the old key was dominated by zoom, not distance: its first tile is
     * coarser than its last, which cannot happen on a distance sort. */
    const legacy = tiles.slice().sort((a, b) => oldKey(a, CENTRE) - oldKey(b, CENTRE));
    assert(legacy[0].z < legacy[legacy.length - 1].z,
        'the old key was dominated by the zoom level, not by distance');
    console.log('  ✓ the shipped key is ordered by distance across z12–z18');
}

/* ── 4. cache busting ─────────────────────────────────────────────────────── */
{
    assert(registry.includes("js: 'js/maplibre-gl.js?v=" + TAG + "'"),
        'the registry loads the patched SDK with a new tag');
    assert(sw.includes("'js/maplibre-gl.js?v=" + TAG + "'"),
        'the service worker pre-caches the patched SDK under the new tag');
    const cacheVersion = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert(sw.includes("'js/maplibre-gl-worker.js'"),
        'the service worker pre-caches the worker module the SDK now ships separately');
    assert(cacheVersion >= 463,
        'the app-shell cache is bumped so an installed PWA replaces the old bundle (found v' + cacheVersion + ')');
    console.log('  ✓ the SDK is cache-busted for the web and for installed PWAs');
}

/* ── 5. a rebuild cannot drop the patch ───────────────────────────────────── */
{
    assert(/function patchCoveringTiles\(/.test(buildScript) && buildScript.includes('#8494'),
        'tools/build-maplibre.mjs re-applies the coveringTiles patch on every rebuild');
    assert(/patchCoveringTiles\(join\(root, 'js', 'maplibre-gl\.js'\)\)/.test(buildScript),
        'the build patches the SDK bundle it has just written');
    console.log('  ✓ re-vendoring the SDK re-applies the patch (and fails loudly if upstream changes the key)');
}

console.log('\n✅ test-map3d-tile-order.js passed: MapLibre requests the tiles under the camera first.');
