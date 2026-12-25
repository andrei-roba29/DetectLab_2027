/* Overture tile rewrites for the 3D Buildings (Overture) layers (v504) —
 * js/landmarks-tiles.js, ported from Iconem terrain-viewer's
 * lib/landmarks-tiles.ts: inferred roof shapes (tv_roof_shape) on building
 * tiles, and keyless Overture trees renamed to Protomaps layer/kind names.
 * Probed offline with the vendored MVT codec on synthetic tiles. */
'use strict';
const assert = require('node:assert/strict');

const codec = require('./js/vendor/landmarks/mvt-codec.bundle.js');
const lt = require('./js/landmarks-tiles.js');
const tiles = lt.create(codec);
const { Pbf, VectorTile, vtpbf } = codec;

const layer = (n, feats) => ({ name: n, extent: 4096, version: 2, length: feats.length, feature: (i) => feats[i] });
const feat = (id, type, properties, rings) => ({ id, type, properties, loadGeometry: () => rings });
const sq = (x, y, s) => [[{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }, { x, y }]];
const decode = (bytes) => new VectorTile(new Pbf(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));

/* ── inferRoofShape (the guess rules) ──────────────────────────────────── */
assert.equal(lt.inferRoofShape({ class: 'church', num_floors: 2 }, 500), 'gabled');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 2 }, 200), 'gabled');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 5 }, 200), null, 'tall house: no guess');
assert.equal(lt.inferRoofShape({ class: 'barn', height: 6 }, 300), 'gabled', 'floors from height/3');
assert.equal(lt.inferRoofShape({ class: 'apartment', num_floors: 5 }, 800), 'mansard');
assert.equal(lt.inferRoofShape({ class: 'apartment', num_floors: 9 }, 800), 'mansard');
assert.equal(lt.inferRoofShape({ class: 'apartment', num_floors: 10 }, 800), null, 'tower: flat');
assert.equal(lt.inferRoofShape({ class: 'apartment', num_floors: 2 }, 800), 'hipped');
assert.equal(lt.inferRoofShape({ class: 'apartment', height: 15 }, 800), 'mansard', 'height/3 = 5 floors');
assert.equal(lt.inferRoofShape({ class: 'retail', num_floors: 2 }, 500), null, 'retail class: flat');
assert.equal(lt.inferRoofShape({ class: 'x', subtype: 'military', num_floors: 2 }, 500), null, 'military subtype: flat');
assert.equal(lt.inferRoofShape({ class: 'house', subtype: 'agricultural', num_floors: 1 }, 500), 'gabled');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 2, has_parts: true }, 500), null, 'drawn by parts');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 2, is_underground: true }, 500), null);
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 0 }, 500), null, 'no floors, no height');
assert.equal(lt.inferRoofShape({ class: 'house' }, 500), null, 'neither height nor floors');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 2 }, 10), null, 'below 15 m²');
assert.equal(lt.inferRoofShape({ class: 'house', num_floors: 2 }, 4000), null, 'over 3000 m²');

/* ── footprintAreaM2 ───────────────────────────────────────────────────── */
const area = lt.footprintAreaM2(sq(0, 0, 50), 4096, 14, 5500);
assert.ok(area > 300 && area < 420, '50-unit square at z14 ≈ 356 m², got ' + area);

/* ── buildingsWithInferredRoofs on a synthetic tile ────────────────────── */
const z = 14, y = 5500;
const buildingTile = vtpbf.fromVectorTileJs({ layers: {
    building: layer('building', [
        feat(1, 3, { class: 'house', height: 6, sources: 'long-json', num_floors: 2 }, sq(100, 100, 50)),
        feat(2, 3, { class: 'church', height: 12, roof_shape: 'dome' }, sq(300, 300, 60)),
        feat(3, 3, { class: 'industrial', height: 9 }, sq(500, 500, 80)),
        feat(4, 3, { class: 'house', height: 6, has_parts: true }, sq(700, 700, 50)),
        feat(5, 3, { class: 'apartment', num_floors: 6 }, sq(900, 900, 70)),
        feat(6, 3, { class: 'apartment', height: 4, num_floors: 1 }, sq(1200, 1200, 10)),
    ]),
    building_part: layer('building_part', [feat(7, 3, { class: 'house', height: 5 }, sq(100, 100, 50))]),
}});
const vt = decode(tiles.buildingsWithInferredRoofs(buildingTile, z, y));
const get = (ln, i) => vt.layers[ln].feature(i);
assert.equal(get('building', 0).properties.tv_roof_shape, 'gabled');
assert.equal(get('building', 0).properties.tv_roof_inferred, true);
assert.equal(get('building', 0).properties.sources, undefined, 'GERS sources dropped');
assert.equal(get('building', 1).properties.tv_roof_shape, 'dome', 'stated shape kept');
assert.equal(get('building', 1).properties.tv_roof_inferred, undefined);
assert.equal(get('building', 2).properties.tv_roof_shape, undefined, 'industrial stays flat');
assert.equal(get('building', 3).properties.tv_roof_shape, undefined, 'has_parts stays unguessed');
assert.equal(get('building', 4).properties.tv_roof_shape, 'mansard');
assert.equal(get('building', 5).properties.tv_roof_shape, undefined, 'tiny footprint: no guess');
assert.equal(get('building_part', 0).properties.tv_roof_shape, undefined, 'parts never guessed');
assert.equal(get('building', 0).id, 1, 'feature ids preserved');

/* ── overtureTreesTile on a synthetic base tile ────────────────────────── */
const baseTile = vtpbf.fromVectorTileJs({ layers: {
    land: layer('land', [
        feat(1, 1, { class: 'tree' }, [[{ x: 10, y: 10 }]]),
        feat(2, 3, { class: 'forest' }, sq(100, 100, 200)),
        feat(3, 3, { class: 'wood' }, sq(400, 400, 150)),
        feat(4, 3, { class: 'meadow' }, sq(600, 600, 100)),
    ]),
    land_use: layer('land_use', [
        feat(5, 3, { subtype: 'park', class: 'park' }, sq(800, 800, 120)),
        feat(6, 3, { class: 'dog_park', subtype: 'park' }, sq(1000, 1000, 80)),
        feat(7, 3, { class: 'cemetery' }, sq(1200, 1200, 90)),
    ]),
    water: layer('water', [feat(8, 3, { class: 'river' }, sq(1500, 1500, 200))]),
}});
const tv = decode(tiles.overtureTreesTile(baseTile));
const kinds = (ln) => {
    const l = tv.layers[ln];
    const out = [];
    for (let i = 0; i < l.length; i++) out.push(l.feature(i).properties.kind);
    return out;
};
assert.deepEqual(kinds('pois'), ['tree']);
assert.deepEqual(kinds('landuse'), ['forest', 'wood', 'park', 'park'], 'dog_park excluded, cemetery is a park');
assert.deepEqual(kinds('water'), ['river']);
assert.equal(tv.layers.land, undefined, 'roads-heavy land layer fully replaced');
assert.equal(tv.layers.land_use, undefined);

/* ── every feature keeps ITS geometry (upstream's per-iteration const) ────
 * Regression: the port captured geometries through one shared `var`, so
 * vt-pbf read the LAST feature's geometry for all of them during encode —
 * buildings/trees drawn at the wrong place or not at all. */
const twoHouses = vtpbf.fromVectorTileJs({ layers: {
    building: layer('building', [
        feat(11, 3, { class: 'house', height: 6, num_floors: 2 }, sq(100, 100, 40)),
        feat(12, 3, { class: 'house', height: 6, num_floors: 2 }, sq(2000, 2000, 40)),
    ]),
}});
const rewritten = decode(tiles.buildingsWithInferredRoofs(twoHouses, z, y));
const inLayer = rewritten.layers.building;
const ringXs = (i) => inLayer.feature(i).loadGeometry()[0].map((p) => p.x);
assert.equal(JSON.stringify(ringXs(0)), JSON.stringify([100, 140, 140, 100, 100]), 'first house keeps its own footprint');
assert.equal(JSON.stringify(ringXs(1)), JSON.stringify([2000, 2040, 2040, 2000, 2000]), 'second house keeps its own footprint');
const treeTile = vtpbf.fromVectorTileJs({ layers: {
    land: layer('land', [
        feat(21, 1, { class: 'tree' }, [[{ x: 111, y: 222 }]]),
        feat(22, 3, { class: 'forest' }, sq(3000, 3000, 100)),
    ]),
}});
const treeOut = decode(tiles.overtureTreesTile(treeTile));
assert.equal(JSON.stringify(treeOut.layers.pois.feature(0).loadGeometry()), JSON.stringify([[[{ x: 111, y: 222 }]]].flat()), 'tree point kept');
assert.equal(treeOut.layers.landuse.feature(0).loadGeometry()[0][0].x, 3000, 'forest polygon kept');

console.log('test-landmarks-tiles: PASS');
