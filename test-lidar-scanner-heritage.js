/* Worldwide 200 m heritage guard of the LIDAR Scanner (v502):
 * js/lidar-scanner-heritage.js reads the global heritage PMTiles
 * (national/regional inventories, Wikidata, OSM destroyed/damaged,
 * OSM) with its own minimal MVT decoder and excludes every scanner
 * result within 200 m of a heritage feature — in any country. This
 * test exercises the decoder and the spatial rule on crafted tiles,
 * runs filterPoints against a stubbed pmtiles library, and pins the
 * scanner / report wiring. */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const H = require('./js/lidar-scanner-heritage.js');

/* ── tiny MVT encoder (test fixture builder) ─────────────────────────── */
function varint(v) {
    const out = [];
    v = Math.floor(v);
    do { let b = v % 128; v = Math.floor(v / 128); if (v > 0) b |= 128; out.push(b); } while (v > 0);
    return out;
}
const tag = (field, wt) => varint((field << 3) | wt);
const lenField = (field, bytes) => [...tag(field, 2), ...varint(bytes.length), ...bytes];
const zz = (v) => (v >= 0 ? v * 2 : -v * 2 - 1);

function mercatorXY(lng, lat, z) {
    const n = Math.pow(2, z);
    const fx = ((lng + 180) / 360) * n;
    const fy = ((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2) * n;
    return { fx, fy, x: Math.floor(fx), y: Math.floor(fy) };
}
function tileCentreLngLat(z, x, y) {
    const n = Math.pow(2, z);
    const lng = ((x + 0.5) / n) * 360 - 180;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / n))) * 180 / Math.PI;
    return [lng, lat];
}
function pointFeature(tx, ty) {
    const geom = [(1 << 3) | 1, zz(tx), zz(ty)];
    return [...tag(1, 0), ...varint(1), ...lenField(4, geom.flatMap(varint))];
}
function ringFeature(type, pts) {
    const cmds = [];
    let cx = 0, cy = 0;
    cmds.push((1 << 3) | 1, zz(pts[0][0] - cx), zz(pts[0][1] - cy));
    cx = pts[0][0]; cy = pts[0][1];
    if (pts.length > 1) {
        cmds.push(((pts.length - 1) << 3) | 2);
        for (let i = 1; i < pts.length; i++) {
            cmds.push(zz(pts[i][0] - cx), zz(pts[i][1] - cy));
            cx = pts[i][0]; cy = pts[i][1];
        }
    }
    if (type === 3) cmds.push((1 << 3) | 7);
    return [...tag(1, 0), ...varint(type), ...lenField(4, cmds.flatMap(varint))];
}
function makeTile(features) {
    const layer = [
        ...lenField(1, [...Buffer.from('data')]),
        ...features.flatMap((f) => lenField(2, f)),
        ...tag(5, 0), ...varint(4096)
    ];
    return Uint8Array.from(lenField(3, layer));
}

/* ── 1. MVT decoder ──────────────────────────────────────────────────── */
{
    assert.equal(H.DEFAULT_RADIUS_M, 200, 'the guard radius defaults to 200 m');
    const ids = H.SOURCES.map((s) => s.file);
    for (const f of ['sources-all.pmtiles', 'wikidata-heritage.pmtiles',
        'osm-damage-planet.pmtiles', 'osm-heritage-planet.pmtiles',
        'osm-heritage-planet-shapes.pmtiles']) {
        assert.ok(ids.includes(f), 'the guard reads ' + f);
    }
    const Z = 14, TX = 8700, TY = 5400;
    const feats = H._decodeTile(makeTile([
        pointFeature(2048, 2048),
        ringFeature(3, [[3000, 1000], [3600, 1000], [3600, 1600], [3000, 1600]]),
        ringFeature(2, [[100, 3900], [900, 3900]])
    ]), Z, TX, TY);
    assert.equal(feats.length, 3, 'all three crafted features decode');
    const C = tileCentreLngLat(Z, TX, TY);
    assert.ok(Math.abs(feats[0].paths[0][0][0] - C[0]) < 1e-6 &&
        Math.abs(feats[0].paths[0][0][1] - C[1]) < 1e-6,
        'the point lands on the tile centre lng/lat');
    assert.ok(feats[1].type === 3 && feats[1].paths[0].length === 4, 'the polygon ring decodes');
    assert.ok(feats[2].type === 2 && feats[2].paths[0].length === 2, 'the line decodes');

    /* featureNear: point distance, polygon containment/edge, line edge. */
    assert.ok(H._featureNear(C[1], C[0], feats[0], 200), 'candidate on the heritage point is inside 200 m');
    assert.ok(!H._featureNear(C[1] + 0.004, C[0], feats[0], 200), '~440 m north is outside 200 m');
    const n = Math.pow(2, Z);
    const polyXY = (tx, ty) => {
        const fx = (TX + tx / 4096) / n, fy = (TY + ty / 4096) / n;
        return [fx * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180 / Math.PI];
    };
    const inside = polyXY(3300, 1300);
    assert.ok(H._featureNear(inside[1], inside[0], feats[1], 200), 'candidate inside the heritage polygon is excluded');
    const nearEdge = polyXY(3000, 1300);   /* on the west edge */
    assert.ok(H._featureNear(nearEdge[1], nearEdge[0], feats[1], 200), 'candidate on the polygon edge is excluded');
    const lineMid = polyXY(500, 3900);
    assert.ok(H._featureNear(lineMid[1], lineMid[0], feats[2], 200), 'candidate on the heritage line is excluded');
    const farNW = polyXY(100, 100);
    assert.ok(!H._featureNear(farNW[1], farNW[0], feats[1], 200), 'candidate far from the polygon stays eligible');

    /* Tile addressing near a corner expands to neighbouring tiles. */
    const cornerLng = (TX / n) * 360 - 180;
    const cornerLat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (TY / n)))) * 180 / Math.PI;
    const tiles = H._tilesCovering(cornerLat, cornerLng, Z, 500);
    assert.ok(tiles.length >= 2 && tiles.length <= 4,
        'a corner candidate pulls in neighbouring tiles (got ' + tiles.length + ')');
    console.log('  ✓ decoder + geometry: point/polygon/line at the 200 m rule, tile coverage at corners');
}

/* ── 2. filterPoints against a stubbed pmtiles archive ──────────────── */
(async () => {
    const Z = 14;
    const HLNG = 23.5, HLAT = 45.5;               /* the planted heritage point */
    const hp = mercatorXY(HLNG, HLAT, Z);
    const htx = Math.round((hp.fx - hp.x) * 4096);
    const hty = Math.round((hp.fy - hp.y) * 4096);
    const heritageTile = makeTile([pointFeature(htx, hty)]);
    let fetches = 0;
    class FakePMTiles {
        constructor(url) { this.url = url; }
        async getHeader() { return { minZoom: 0, maxZoom: 14 }; }
        async getZxy(z, x, y) {
            fetches++;
            if (z === Z && x === hp.x && y === hp.y) return { data: heritageTile.slice().buffer };
            return undefined;   /* absent tile = no features */
        }
    }
    const src = [{ id: 'wikidata', file: 'wikidata-heritage.pmtiles' }];
    const mPerDegLat = 111195;
    const pts = [
        { lat: HLAT, lng: HLNG, tag: 'on973' },                                   /* 0 m → excluded */
        { lat: HLAT + 100 / mPerDegLat, lng: HLNG, tag: '100m' },                 /* ~100 m → excluded */
        { lat: HLAT + 400 / mPerDegLat, lng: HLNG, tag: '400m' },                 /* ~400 m → kept */
        { lat: HLAT + 0.05, lng: HLNG + 0.05, tag: 'far' }                        /* kept */
    ];
    let progressCalls = 0;
    const res = await H.filterPoints(pts, {
        radiusM: 200, lib: { PMTiles: FakePMTiles }, sources: src,
        onProgress: (done, total) => { progressCalls++; assert.equal(total, 4); assert.equal(done, progressCalls); }
    });
    assert.equal(res.ok, true, 'the stubbed archive serves cleanly');
    assert.deepEqual(res.points.map((p) => p.tag), ['400m', 'far'],
        'only the points beyond 200 m survive: ' + res.points.map((p) => p.tag).join(','));
    assert.equal(res.excluded, 2, 'two points excluded by the guard');
    assert.equal(progressCalls, 4, 'progress reported per point');

    /* Session cache: a second scan over the same neighbourhood must not
     * re-fetch the tile. */
    const before = fetches;
    const res2 = await H.filterPoints([pts[0]], {
        radiusM: 200, lib: { PMTiles: FakePMTiles }, sources: src
    });
    assert.equal(res2.excluded, 1, 'the cached tile still excludes');
    assert.equal(fetches, before, 'no new archive fetch on the cached neighbourhood');

    /* No library: fail open, honestly reported. (Caches reset first:
     * the session archive cache would otherwise keep serving the stub.) */
    H._resetCaches();
    const noLib = await H.filterPoints(pts, { radiusM: 200, lib: {} });
    assert.equal(noLib.ok, false, 'a broken library reports ok=false');
    assert.equal(noLib.points.length, 4, 'fail-open keeps every point');
    assert.equal(noLib.excluded, 0, 'fail-open excludes nothing');
    assert.ok(noLib.failedSources.length >= 4, 'all global sources report failed: ' + noLib.failedSources.join(','));

    /* A throwing archive fails open per source instead of rejecting. */
    H._resetCaches();
    class BoomTiles {
        async getHeader() { throw new Error('HTTP 503'); }
        async getZxy() { throw new Error('HTTP 503'); }
    }
    const boom = await H.filterPoints(pts, { radiusM: 200, lib: { PMTiles: BoomTiles }, sources: src });
    assert.equal(boom.ok, false, 'a down archive reports ok=false');
    assert.equal(boom.points.length, 4, 'a down archive still fails open');
    assert.deepEqual(boom.failedSources, ['wikidata'], 'the failed source is named');
    H._resetCaches();
    console.log('  ✓ filterPoints: <200 m excluded at 0/100 m, kept at 400 m; tile cache; fail-open with failedSources');

    /* ── 3. scanner + report wiring ──────────────────────────────────── */
    const html = read('index.html');
    const sw = read('sw.js');
    const scanner = read('js/lidar-scanner.js');
    const report = read('js/archeo-report.js');
    assert.ok(scanner.includes('var HERITAGE_RADIUS_M = 200;'), 'the scanner guard distance is 200 m');
    assert.ok(scanner.includes('applyGlobalHeritageGuard'), 'both scan flows pass through the global guard');
    assert.ok(scanner.includes('getEligiblePointsAsync'), 'the API exposes the async eligible-points twin');
    assert.ok(report.includes('getEligiblePointsAsync'), 'the archaeological report uses the guarded eligibility');
    const at = (n) => html.indexOf('src="' + n);
    assert.ok(at('js/vendor/pmtiles.js') < at('js/lidar-scanner-heritage.js') &&
        at('js/lidar-scanner-heritage.js') < at('js/lidar-scanner.js'),
        'script order: pmtiles library -> heritage guard -> scanner');
    assert.ok(html.includes('js/lidar-scanner-heritage.js?v=20261223-scanner-heritage200'), 'index.html loads the guard');
    assert.ok(sw.includes("'js/lidar-scanner-heritage.js?v=20261223-scanner-heritage200'"), 'sw.js precaches the guard');
    assert.ok(html.includes('200 m of heritage are never shown'), 'the row copy states the worldwide 200 m rule');
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 502, 'the service-worker shell is bumped (v' + cache + ')');
    console.log('  ✓ wiring: guard loaded before the scanner, precached, report guarded, copy states the rule');

    console.log('\nAll heritage-guard checks passed.');
})().catch((err) => { console.error(err); process.exit(1); });
