// Resilience of the shared PMTiles reader (js/pmtiles-decode.js) and its
// two WORLD consumers (js/archeo-dk-source.js loadInventorySites, the
// APM Wikidata settlement provider): one bad tile or one transient header
// failure must not sink the whole source — and must never be cached as a
// permanent failure. A read where EVERYTHING fails still rejects, so the
// fail-closed heritage gates upstream keep their meaning.
//
// Usage: node test-pmtiles-decode-resilience.js
'use strict';

const path = require('path');
const decode = require(path.join(__dirname, 'js', 'pmtiles-decode.js'));
const regions = require(path.join(__dirname, 'js', 'archeo-dk-source.js'));
const wiki = require(path.join(__dirname, 'js', 'apm-next', 'apm-wikidata-sites.js'));

let failures = 0;
function check(name, cond, extra) {
    if (cond) console.log('  ✔ ' + name);
    else { failures++; console.error('  ✘ ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}
function section(t) { console.log('\n[' + t + ']'); }

/* ── minimal MVT encoder (same stand-in as test-apm-wikidata-sites.js) ── */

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
function pointGeom(px, py) { return [(1 | (1 << 3)), zigzag(px), zigzag(py)]; }

function encodeTile(layerName, features) {
    const keys = [], values = [], valueIndex = new Map();
    function vidx(v) {
        const k = typeof v + ':' + v;
        if (!valueIndex.has(k)) { valueIndex.set(k, values.length); values.push(v); }
        return valueIndex.get(k);
    }
    function kidx(k) {
        const i = keys.indexOf(k);
        if (i === -1) { keys.push(k); return keys.length - 1; }
        return i;
    }
    const layer = [];
    layer.push(...fieldBytes(1, utf8bytes(layerName)));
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
    return new Uint8Array(fieldBytes(3, layer));
}

function pixelsFor(lng, lat, z, tx, ty) {
    const n = Math.pow(2, z);
    const fx = (lng + 180) / 360 * n - tx;
    const latRad = lat * Math.PI / 180;
    const fy = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n - ty;
    return [Math.round(fx * 4096), Math.round(fy * 4096)];
}

/* ── fake pmtiles library with injectable failures ───────────────────── */

function fakeLib(opts) {
    const state = { headerCalls: 0, instances: 0 };
    class FakePMTiles {
        constructor(url) { this.url = url; state.instances++; }
        getHeader() {
            state.headerCalls++;
            if (state.headerCalls <= (opts.headerFails || 0)) {
                return Promise.reject(new Error('header boom'));
            }
            return Promise.resolve({ minZoom: 0, maxZoom: 14 });
        }
        getZxy(z, x, y) {
            const key = z + '/' + x + '/' + y;
            if (opts.rejectTiles && opts.rejectTiles.has(key)) {
                return Promise.reject(new Error('tile boom'));
            }
            if (opts.corruptTiles && opts.corruptTiles.has(key)) {
                return Promise.resolve({ data: new Uint8Array([0xff, 0xff, 0xff]) });
            }
            const feats = [];
            (opts.points || []).forEach((p) => {
                const t = decode.tileForLatLon(p.lat, p.lng, z);
                if (t.x !== x || t.y !== y) return;
                const [px, py] = pixelsFor(p.lng, p.lat, z, x, y);
                feats.push({ type: 1, geom: pointGeom(px, py), properties: p.properties || {} });
            });
            return Promise.resolve(feats.length ? { data: encodeTile(opts.layer || 'test-layer', feats) } : null);
        }
    }
    return { lib: { PMTiles: FakePMTiles }, state };
}

const PARIS = { lat: 48.85, lng: 2.35 };
const tileKey = (t) => t.z + '/' + t.x + '/' + t.y;

/* A bbox covering exactly two z14 tiles side by side (the Paris tile and
 * its eastern neighbour), built from the tile math itself and inset by an
 * epsilon so boundary rounding cannot pull in a third tile. */
const tParis = decode.tileForLatLon(PARIS.lat, PARIS.lng, 14);
const N14 = Math.pow(2, 14);
const lngOfX = (x) => x * 360 / N14 - 180;
const latOfY = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N14))) * 180 / Math.PI;
const EPS = 1e-7;
const bbox2 = {
    west: lngOfX(tParis.x) + EPS,
    east: lngOfX(tParis.x + 2) - EPS,
    south: latOfY(tParis.y + 1) + EPS,
    north: latOfY(tParis.y) - EPS
};
const tiles2 = decode.tilesCoveringBBox(bbox2, 14);
const westTile = { z: 14, x: tParis.x, y: tParis.y };
const eastTile = { z: 14, x: tParis.x + 1, y: tParis.y };
const midLat = (latOfY(tParis.y) + latOfY(tParis.y + 1)) / 2;
const westPoint = { lat: midLat, lng: lngOfX(tParis.x) + 0.011, properties: { name: 'West', qid: 'Q1', cls: 'Q532', rid: 'w1' } };
const eastPoint = { lat: midLat, lng: lngOfX(tParis.x + 1) + 0.011, properties: { name: 'East', qid: 'Q2', cls: 'Q532', rid: 'e1' } };
const smallBbox = { west: 2.34, south: 48.84, east: 2.36, north: 48.86 };

section('pmtiles-decode: baseline read');
(async function main() {
    check('the two-tile bbox covers exactly the west and east tiles',
        tiles2.length === 2 &&
        tiles2.some((t) => tileKey(t) === tileKey(westTile)) &&
        tiles2.some((t) => tileKey(t) === tileKey(eastTile)),
        JSON.stringify(tiles2));
    {
        const { lib } = fakeLib({ points: [westPoint, eastPoint] });
        const read = await decode.readFeatures(lib, 'test://baseline', smallBbox, {});
        check('small bbox reads its points (tile-granular, unclipped)',
            read.features.length === 2, read.features.length);
        check('failedTiles reported as 0', read.failedTiles === 0, read.failedTiles);
    }

    section('pmtiles-decode: a rejected header is not cached');
    {
        const { lib, state } = fakeLib({ points: [westPoint], headerFails: 1 });
        let rejected = false;
        try { await decode.readFeatures(lib, 'test://flaky-header', smallBbox, {}); }
        catch (e) { rejected = true; }
        check('first read rejects on the failed header', rejected);
        const read = await decode.readFeatures(lib, 'test://flaky-header', smallBbox, {});
        check('second read retries and succeeds', read.features.length === 1, read.features.length);
        check('the archive was rebuilt after the failure (fresh instance)', state.instances >= 2, state.instances);
    }

    section('pmtiles-decode: one bad tile does not sink the read');
    {
        const { lib } = fakeLib({
            points: [westPoint, eastPoint],
            rejectTiles: new Set([tileKey(westTile)])
        });
        const read = await decode.readFeatures(lib, 'test://one-bad-tile', bbox2, { minZoom: 14, maxZoomCap: 14 });
        check('the good tile’s feature survives', read.features.length === 1 &&
            read.features[0].properties.name === 'East', JSON.stringify(read.features.map((f) => f.properties)));
        check('failedTiles names the loss', read.failedTiles === 1, read.failedTiles);
    }

    section('pmtiles-decode: a corrupt tile is a failed tile, not a failed read');
    {
        const { lib } = fakeLib({
            points: [westPoint, eastPoint],
            corruptTiles: new Set([tileKey(westTile)])
        });
        const read = await decode.readFeatures(lib, 'test://corrupt-tile', bbox2, { minZoom: 14, maxZoomCap: 14 });
        check('the good tile’s feature survives corruption next door',
            read.features.length === 1 && read.features[0].properties.name === 'East');
        check('failedTiles names the corrupt tile', read.failedTiles === 1, read.failedTiles);
    }

    section('pmtiles-decode: total failure still rejects (fail-closed)');
    {
        const { lib } = fakeLib({
            points: [westPoint, eastPoint],
            rejectTiles: new Set([tileKey(westTile), tileKey(eastTile)])
        });
        let message = '';
        try { await decode.readFeatures(lib, 'test://all-bad', bbox2, { minZoom: 14, maxZoomCap: 14 }); }
        catch (e) { message = String(e && e.message || e); }
        check('every tile failing rejects the read', /all .* tile\(s\) failed/.test(message), message);

        const ctrl = new AbortController();
        ctrl.abort();
        const good = fakeLib({ points: [westPoint] });
        let aborted = false;
        try { await decode.readFeatures(good.lib, 'test://aborted', smallBbox, { signal: ctrl.signal }); }
        catch (e) { aborted = true; }
        check('an aborted read still rejects (abort is the caller stopping)', aborted);
    }

    section('archeo-dk-source: WORLD inventory failures are not cached');
    {
        const opts = { points: [westPoint, eastPoint], headerFails: Infinity };
        const { lib, state } = fakeLib(opts);
        const first = await regions.loadInventorySites(PARIS.lat, PARIS.lng, 10000, { lib: lib });
        check('total header failure reports meta.failed=1 of 1 source',
            first.meta.failed === 1 && first.meta.sources.length === 1, JSON.stringify(first.meta));
        const callsAfterFirst = state.headerCalls;
        const second = await regions.loadInventorySites(PARIS.lat, PARIS.lng, 10000, { lib: lib });
        check('the failure was not cached: the archive is asked again',
            state.headerCalls > callsAfterFirst && second.meta.failed === 1,
            'headerCalls ' + callsAfterFirst + ' -> ' + state.headerCalls);
        opts.headerFails = 0;   // the archive "recovers"
        const third = await regions.loadInventorySites(PARIS.lat, PARIS.lng, 10000, { lib: lib });
        check('once readable, the same call succeeds with the sites',
            third.meta.failed === 0 && third.meta.points >= 1,
            'failed=' + third.meta.failed + ' points=' + third.meta.points);
        check('meta carries failedTiles', third.meta.failedTiles === 0 && 'failedTiles' in first.meta);
    }

    section('apm wikidata provider: partial tile loss still trains, named incomplete');
    {
        const centre = { lat: PARIS.lat, lon: PARIS.lng };
        const bbox = wiki.bboxFor(centre, 10);
        const z = decode.zoomForTileCount(bbox, 14, 8, 49);
        const cover = decode.tilesCoveringBBox(bbox, z);
        const rejectKey = tileKey(cover[0]);
        const provider = wiki.createProvider();
        const { lib } = fakeLib({
            points: [
                { lat: PARIS.lat + 0.01, lng: PARIS.lng + 0.01, properties: { qid: 'Q100', label: 'Village', cls: 'Q532' } },
                { lat: PARIS.lat - 0.01, lng: PARIS.lng - 0.01, properties: { qid: 'Q101', label: 'Hamlet', cls: 'Q5084' } }
            ],
            rejectTiles: new Set([rejectKey]),
            layer: 'wikidata-heritage-points'
        });
        const records = await provider.getSites(centre, 10, { lib: lib });
        const src = records._meta && records._meta.sources && records._meta.sources.wikidata;
        check('settlements still returned from the readable tiles', records.length === 2,
            'got ' + records.length);
        check('failedTiles surfaces in the provider stats', !!src && src.failedTiles === 1,
            JSON.stringify(src));
        check('the answer is named incomplete', records._meta.incomplete === true);
    }

    console.log(failures ? '\n' + failures + ' FAILURES' : '\nAll PMTiles resilience checks passed ✔');
    process.exit(failures ? 1 : 0);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
