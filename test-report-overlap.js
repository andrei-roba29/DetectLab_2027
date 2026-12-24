// Node test harness for the report's building/road overlap source
// (js/report-overlap.js, exclusion D of js/archeo-report.js).
// Usage: node test-report-overlap.js
//
// A tiny MVT encoder + fake pmtiles library + fake fetcher stand in for the
// Overture buildings PMTiles, the VIDA PMTiles and the OpenFreeMap planet
// road tiles, so release resolution, layer/class filtering and the merged
// contract all execute against the shipped code.
'use strict';

const path = require('path');
const decode = require(path.join(__dirname, 'js', 'pmtiles-decode.js'));
const overlap = require(path.join(__dirname, 'js', 'report-overlap.js'));

let failures = 0;
function check(name, cond, extra) {
    if (cond) console.log('  ✔ ' + name);
    else { failures++; console.error('  ✘ ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}
function section(t) { console.log('\n[' + t + ']'); }

/* ── minimal MVT encoder ─────────────────────────────────────────────── */

function varint(n) {
    const out = [];
    let v = n;
    do { let b = v % 128; v = Math.floor(v / 128); if (v > 0) b += 128; out.push(b); } while (v > 0);
    return out;
}
function zigzag(n) { return n < 0 ? (-n) * 2 - 1 : n * 2; }
function fieldVarint(field, val) { return varint(field * 8).concat(varint(val)); }
function fieldBytes(field, bytes) { return varint(field * 8 + 2).concat(varint(bytes.length), bytes); }
function packedVarints(field, vals) {
    const body = [];
    vals.forEach((v) => body.push(...varint(v)));
    return fieldBytes(field, body);
}
function utf8bytes(s) { return Array.from(Buffer.from(s, 'utf8')); }

function valueMessage(v) {
    if (typeof v === 'string') return fieldBytes(1, utf8bytes(v));
    if (typeof v === 'boolean') return fieldVarint(7, v ? 1 : 0);
    if (Number.isInteger(v)) return fieldVarint(5, v);
    throw new Error('encoder: unsupported value ' + v);
}

function encodeTileMulti(layers) {
    const out = [];
    layers.forEach(({ name, features }) => {
        const keys = [], values = [], valueIndex = new Map();
        const vidx = (v) => {
            const k = typeof v + ':' + v;
            if (!valueIndex.has(k)) { valueIndex.set(k, values.length); values.push(v); }
            return valueIndex.get(k);
        };
        const kidx = (k) => {
            const i = keys.indexOf(k);
            if (i === -1) { keys.push(k); return keys.length - 1; }
            return i;
        };
        const layer = [];
        layer.push(...fieldBytes(1, utf8bytes(name)));
        features.forEach((f) => {
            const tags = [];
            Object.entries(f.properties || {}).forEach(([k, v]) => { tags.push(kidx(k), vidx(v)); });
            const feat = [];
            feat.push(...fieldVarint(1, f.type));
            if (tags.length) feat.push(...packedVarints(2, tags));
            feat.push(...packedVarints(3, f.geom));
            layer.push(...fieldBytes(2, feat));
        });
        keys.forEach((k) => layer.push(...fieldBytes(3, utf8bytes(k))));
        values.forEach((v) => layer.push(...fieldBytes(4, valueMessage(v))));
        layer.push(...fieldVarint(5, 4096));
        layer.push(...fieldVarint(15, 2));
        out.push(...fieldBytes(3, layer));
    });
    return new Uint8Array(out);
}

/* geometry command stream (delta-encoded) for lng/lat parts in one tile */
function pixelsFor(lng, lat, z, tx, ty) {
    const n = Math.pow(2, z);
    const fx = (lng + 180) / 360 * n - tx;
    const latRad = lat * Math.PI / 180;
    const fy = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n - ty;
    return [Math.round(fx * 4096), Math.round(fy * 4096)];
}
function cmdsForParts(partsPx, close) {
    const cmds = [];
    partsPx.forEach((pts) => {
        if (!pts.length) return;
        let [px, py] = pts[0];
        cmds.push(1 | (1 << 3), zigzag(px), zigzag(py));
        if (pts.length > 1) {
            cmds.push(2 | ((pts.length - 1) << 3));
            for (let i = 1; i < pts.length; i++) {
                cmds.push(zigzag(pts[i][0] - px), zigzag(pts[i][1] - py));
                px = pts[i][0]; py = pts[i][1];
            }
        }
        if (close) cmds.push(7);
    });
    return cmds;
}
function featureAt(partsLngLat, type, props, z, tx, ty) {
    const parts = partsLngLat.map((part) => part.map(([lng, lat]) => pixelsFor(lng, lat, z, tx, ty)));
    return { type, geom: cmdsForParts(parts, type === 3), properties: props };
}

/* ── fixtures ────────────────────────────────────────────────────────── */

const sq = (lat, lng, d) => [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d]]];
const OVERTURE_SPEC = [
    { name: 'building', features: [{ parts: sq(46.7700, 23.6000, 0.0003), type: 3, properties: {} }] },
    { name: 'building_part', features: [{ parts: sq(46.7712, 23.6012, 0.0003), type: 3, properties: {} }] },
    { name: 'other', features: [{ parts: sq(46.7690, 23.5990, 0.0003), type: 3, properties: {} }] }
];
const VIDA_SPEC = [
    { name: 'goog_msft_osm_building_footprints', features: [{ parts: sq(46.7724, 23.6024, 0.0003), type: 3, properties: {} }] }
];
const ROAD_SPEC = [
    { name: 'transportation', features: [
        { parts: [[[23.5985, 46.7690], [23.6000, 46.7700], [23.6015, 46.7710]]], type: 2, properties: { class: 'primary' } },
        { parts: [[[23.5985, 46.7720], [23.6015, 46.7730]]], type: 2, properties: { class: 'ferry' } }
    ] },
    { name: 'waterway', features: [
        { parts: [[[23.5985, 46.7680], [23.6015, 46.7690]]], type: 2, properties: { class: 'river' } }
    ] }
];

function layersForSpec(spec, z, x, y) {
    const out = [];
    spec.forEach((layer) => {
        const feats = [];
        layer.features.forEach((f) => {
            const a = f.parts[0][0];   /* [lng, lat] anchor */
            const t = decode.tileForLatLon(a[1], a[0], z);
            if (t.x === x && t.y === y) feats.push(featureAt(f.parts, f.type, f.properties, z, x, y));
        });
        if (feats.length) out.push({ name: layer.name, features: feats });
    });
    return out;
}

function fakeLib() {
    const seenUrls = [];
    class FakePMTiles {
        constructor(url) { this.url = url; seenUrls.push(url); }
        getHeader() { return Promise.resolve({ minZoom: 0, maxZoom: 14 }); }
        getZxy(z, x, y) {
            const spec = this.url.includes('overturemaps.org') ? OVERTURE_SPEC
                : this.url.includes('source.coop') ? VIDA_SPEC : null;
            if (!spec) return Promise.resolve(null);
            const layers = layersForSpec(spec, z, x, y);
            return Promise.resolve(layers.length ? { data: encodeTileMulti(layers) } : null);
        }
    }
    return { lib: { PMTiles: FakePMTiles }, seenUrls };
}

let stacLatest = '2026-01-01.0';
let stacFails = false;
let roadTileStatus = 200;
function okJson(o) { return { ok: true, status: 200, json: () => Promise.resolve(o) }; }
function fetcher(url) {
    if (url.includes('stac.overturemaps.org')) {
        if (stacFails) return Promise.reject(new Error('stac down'));
        return Promise.resolve(okJson({ latest: stacLatest }));
    }
    if (url === 'https://tiles.openfreemap.org/planet') {
        return Promise.resolve(okJson({ tiles: ['https://ofm.test/planet/{z}/{x}/{y}.pbf'] }));
    }
    if (url.startsWith('https://ofm.test/planet/')) {
        if (roadTileStatus !== 200) return Promise.resolve({ ok: false, status: roadTileStatus });
        const m = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url);
        const bytes = encodeTileMulti(layersForSpec(ROAD_SPEC, +m[1], +m[2], +m[3]));
        return Promise.resolve({
            ok: true, status: 200,
            arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        });
    }
    return Promise.reject(new Error('unexpected fetch ' + url));
}

const BOX = { west: 23.595, south: 46.765, east: 23.605, north: 46.775 };

function reset() {
    overlap._clearCaches();
    decode._clearCaches();
    stacFails = false;
    stacLatest = '2026-01-01.0';
    roadTileStatus = 200;
}
function optsFor(lib) { return { lib, decode, fetcher }; }

(async function main() {
    section('merged buildings + roads from all three sources');
    {
        reset();
        const { lib, seenUrls } = fakeLib();
        const data = await overlap.loadOverlap(BOX, optsFor(lib));
        check('Overture release comes from the STAC catalog',
            seenUrls.some((u) => u === 'https://tiles.overturemaps.org/2026-01-01.0/buildings.pmtiles'),
            seenUrls.join(' | '));
        check('buildings merge Overture building + building_part + VIDA (other layers ignored)',
            data.buildings.length === 3, data.buildings.length);
        const src = Object.fromEntries(data.sources.map((s) => [s.id, s.features]));
        check('source counts are honest', src.overture === 2 && src.vida === 1 && src['osm-roads'] === 1,
            JSON.stringify(src));
        check('roads keep the primary line, drop the ferry and the waterway',
            data.roads.length === 1 && data.roads[0].length === 3, JSON.stringify(data.roads));
        const ringA = data.buildings.map((b) => b.rings[0]).find((r) =>
            Math.abs(r[0][0] - 23.5997) < 0.001 && Math.abs(r[0][1] - 46.7697) < 0.001);
        check('building rings come back closed around the fixture',
            !!ringA && ringA[0][0] === ringA[ringA.length - 1][0] && ringA[0][1] === ringA[ringA.length - 1][1],
            JSON.stringify(data.buildings.map((b) => b.rings[0][0])));
    }

    section('Overture release fallbacks');
    {
        reset();
        stacFails = true;
        const { lib, seenUrls } = fakeLib();
        const data = await overlap.loadOverlap(BOX, optsFor(lib));
        check('a dead STAC catalog falls back to the pinned release',
            seenUrls.some((u) => u.includes('/2026-11-18.0/buildings.pmtiles')), seenUrls.join(' | '));
        check('buildings still resolve on the fallback release', data.buildings.length === 3, data.buildings.length);
    }

    section('failure policy: never silently clean');
    {
        reset();
        roadTileStatus = 500;
        const { lib } = fakeLib();
        let rejected = null;
        try { await overlap.loadOverlap(BOX, optsFor(lib)); } catch (e) { rejected = e; }
        check('an HTTP 500 road tile rejects the whole load', !!rejected && /500/.test(rejected.message),
            rejected && rejected.message);

        reset();
        roadTileStatus = 404;
        const f2 = fakeLib();
        const data404 = await overlap.loadOverlap(BOX, optsFor(f2.lib));
        check('a missing road tile (404) is empty country, not an error',
            data404.roads.length === 0 && data404.buildings.length === 3,
            'roads=' + data404.roads.length + ' buildings=' + data404.buildings.length);

        reset();
        let rejected2 = null;
        try { await overlap.loadOverlap(BOX, { fetcher }); } catch (e) { rejected2 = e; }
        check('without the pmtiles library/decode the load rejects', !!rejected2,
            rejected2 && rejected2.message);
    }

    console.log(failures === 0 ? '\nALL TESTS PASSED' : '\n' + failures + ' TEST(S) FAILED');
    process.exit(failures === 0 ? 0 : 1);
})().catch(function (e) {
    console.error('harness crashed:', e);
    process.exit(1);
});
