// Node test harness for the Wikidata settlement source of APM Next-Gen
// (js/apm-next/apm-wikidata-sites.js + the shared reader js/pmtiles-decode.js).
// Usage: node test-apm-wikidata-sites.js
//
// A tiny MVT encoder stands in for the real wikidata-heritage.pmtiles: the
// fake pmtiles library serves tiles built around fixture points, so the
// real decoder, tile math, class filter, Romania exclusion, dedupe and
// meta contract all execute against the shipped code.
'use strict';

const path = require('path');
const decode = require(path.join(__dirname, 'js', 'pmtiles-decode.js'));
const wiki = require(path.join(__dirname, 'js', 'apm-next', 'apm-wikidata-sites.js'));
const sitesMod = require(path.join(__dirname, 'js', 'apm-next', 'apm-sites.js'));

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

/* geometry command stream for one point at tile pixels (px, py) */
function pointGeom(px, py) { return [(1 | (1 << 3)), zigzag(px), zigzag(py)]; }
/* a small closed square ring around (px, py) */
function ringGeom(px, py) {
    return [
        (1 | (1 << 3)), zigzag(px - 4), zigzag(py - 4),
        (2 | (3 << 3)), zigzag(8), zigzag(0), zigzag(0), zigzag(8), zigzag(-8), zigzag(0),
        7
    ];
}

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

/* pixel position of lng/lat inside tile (z, tx, ty), extent 4096 */
function pixelsFor(lng, lat, z, tx, ty) {
    const n = Math.pow(2, z);
    const fx = (lng + 180) / 360 * n - tx;
    const latRad = lat * Math.PI / 180;
    const fy = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n - ty;
    return [Math.round(fx * 4096), Math.round(fy * 4096)];
}

/* fake pmtiles library: serves the fixture points that fall in the asked tile */
function fakeLib(fixture) {
    class FakePMTiles {
        constructor(url) { this.url = url; }
        getHeader() { return Promise.resolve({ minZoom: 0, maxZoom: 14 }); }
        getZxy(z, x, y) {
            const feats = [];
            fixture.forEach((p) => {
                const t = decode.tileForLatLon(p.lat, p.lng, z);
                if (t.x !== x || t.y !== y) return;
                const [px, py] = pixelsFor(p.lng, p.lat, z, x, y);
                feats.push({
                    type: p.type || 1,
                    geom: p.type === 3 ? ringGeom(px, py) : pointGeom(px, py),
                    properties: p.properties
                });
            });
            // Deliberately NOT the name the provider used to assume: the real
            // archive's layer name is owned by the external export, so the
            // provider must read settlements whatever the layer is called.
            return Promise.resolve(feats.length ? { data: encodeTile('wikidata-heritage-points', feats) } : null);
        }
    }
    return { PMTiles: FakePMTiles };
}

/* ── decoder ─────────────────────────────────────────────────────────── */

section('pmtiles-decode: tile math');
{
    const t = decode.tileForLatLon(48.85, 2.35, 14);
    check('Paris lands in its slippy tile', t.x >= 0 && t.y >= 0 && t.z === 14);
    const small = { west: 2.3, south: 48.8, east: 2.4, north: 48.9 };
    check('small bbox keeps the finest zoom', decode.zoomForTileCount(small, 14, 8, 49) === 14,
        decode.zoomForTileCount(small, 14, 8, 49));
    const huge = { west: -10, south: 40, east: 30, north: 55 };
    const zHuge = decode.zoomForTileCount(huge, 14, 8, 49);
    check('huge bbox backs the zoom off to the minZoom floor',
        zHuge === 8, zHuge);
}

section('pmtiles-decode: decodeTile round-trip');
{
    const centre = { lat: 48.85, lng: 2.35 };
    const t = decode.tileForLatLon(centre.lat, centre.lng, 14);
    const [px, py] = pixelsFor(centre.lng, centre.lat, 14, t.x, t.y);
    const bytes = encodeTile('wikidata', [
        { type: 1, geom: pointGeom(px, py), properties: { qid: 'Q532', label: 'Village', cls: 'Q484170,Q532', n: 42 } },
        { type: 3, geom: ringGeom(px + 100, py + 100), properties: { qid: 'Q1' } }
    ]);
    const feats = decode.decodeTile(bytes, 14, t.x, t.y);
    check('two features decoded', feats.length === 2, feats.length);
    const pt = feats[0];
    check('point carries layer, type and properties',
        pt.layer === 'wikidata' && pt.type === 1 && pt.properties.qid === 'Q532' &&
        pt.properties.cls === 'Q484170,Q532' && pt.properties.n === 42);
    const ll = pt.coordinates[0][0];
    check('point lands back on the fixture lng/lat',
        Math.abs(ll[0] - centre.lng) < 0.01 && Math.abs(ll[1] - centre.lat) < 0.01, ll);
    const ring = feats[1].coordinates[0];
    check('polygon ring is explicitly closed',
        ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] && ring.length === 5,
        JSON.stringify(ring));
}

/* ── wikidata provider ───────────────────────────────────────────────── */

const PARIS = { lat: 48.85, lon: 2.35 };
function near(centre, dLat, dLon) { return { lat: centre.lat + dLat, lng: centre.lon + dLon }; }

const fixture = [
    // a village, a human settlement and a former (deserted) settlement: kept
    Object.assign(near(PARIS, 0.01, 0.02), { properties: { qid: 'Q100', label: 'Petit Village', cls: 'Q532' } }),
    Object.assign(near(PARIS, -0.02, 0.03), { properties: { qid: 'Q101', label: 'Grande Ville', cls: 'Q486972' } }),
    Object.assign(near(PARIS, 0.03, -0.01), { properties: { qid: 'Q102', label: 'Gone Bourne', cls: 'Q22674925', gone: '1' } }),
    // qid stored as a full Wikidata URL: normalised to the bare QID
    Object.assign(near(PARIS, -0.01, -0.03), { properties: { qid: 'https://www.wikidata.org/wiki/Q103', label: 'URL Village', cls: 'Q532' } }),
    // same qid twice: dedupe keeps one
    Object.assign(near(PARIS, 0.01, 0.02), { properties: { qid: 'Q100', label: 'Petit Village (dup)', cls: 'Q532' } }),
    // not settlements: dropped by the class filter
    Object.assign(near(PARIS, 0.0, 0.01), { properties: { qid: 'Q200', label: 'Mont Chauve', cls: 'Q8502' } }),
    Object.assign(near(PARIS, 0.0, -0.02), { properties: { qid: 'Q201', label: 'Église', cls: 'Q16970' } }),
    // right class, wrong geometry: dropped
    Object.assign(near(PARIS, 0.02, 0.0), { type: 3, properties: { qid: 'Q202', label: 'Area Town', cls: 'Q3957' } }),
    // settlement far outside the training radius: dropped by distance
    Object.assign(near(PARIS, 0.5, 0.5), { properties: { qid: 'Q300', label: 'Far Away', cls: 'Q532' } })
];

section('apm-wikidata-sites: class filter');
{
    check('village Q532 is a settlement', wiki.isSettlement({ cls: 'Q532' }));
    check('mixed cls list matches', wiki.isSettlement({ cls: 'Q484170,Q532' }));
    check('mountain Q8502 is not', !wiki.isSettlement({ cls: 'Q8502' }));
    check('missing cls is not', !wiki.isSettlement({}) && !wiki.isSettlement({ cls: '' }));
    check('malformed cls tokens are tolerated', wiki.isSettlement({ cls: 'foo, Q515 ,bar' }));
}

section('apm-wikidata-sites: settlement labels by country-specific name');
{
    const L = wiki.isSettlementLabel;
    check('commune of France', L('commune of France'));
    check('municipality of Spain', L('municipality of Spain'));
    check('municipality of the Czech Republic', L('municipality of the Czech Republic'));
    check('village of Ukraine / town of China', L('village of Ukraine') && L('town of China'));
    check('town in the United States', L('town in the United States'));
    check('locality of Mexico / settlement in Croatia', L('locality of Mexico') && L('settlement in Croatia'));
    check('generic nouns (case-insensitive)', L('human settlement') && L('Village') && L('town') && L('locality'));
    check('former/abandoned forms', L('former settlement') && L('abandoned village') && L('ghost town'));
    check('local-language names', L('Ortsteil') && L('frazione') && L('desa') && L('masia'));
    check('non-settlements rejected', !L('mountain') && !L('church building') && !L('village church') && !L('city wall') && !L('primary school') && !L('river'));
    check('administrative divisions are not settlements', !L('administrative divisions of Russia'));
    const qids = wiki.settlementQidsFromIndex([
        { q: 'Q484170', label: 'commune of France' },
        { q: 'Q8502', label: 'mountain' },
        { q: 'Q777001', label: 'municipality of Ruritania' },
        { q: 'Q999999', label: null },
        { q: 'https://www.wikidata.org/wiki/Q532', label: 'Village' }
    ]);
    check('index rows → settlement QIDs only',
        qids.Q484170 && qids.Q777001 && qids.Q532 && !qids.Q8502 && !qids.Q999999,
        JSON.stringify(Object.keys(qids)));
    check('props JSON blob is unwrapped for cls', wiki.isSettlement({ props: JSON.stringify({ cls: 'Q532' }) }));
    check('props object blob is unwrapped for cls', wiki.isSettlement({ props: { cls: 'Q515' } }));
}

section('apm-sites: undated wikidata records under a chosen period');
{
    const rec = { id: 'Q1', lat: PARIS.lat + 0.01, lon: PARIS.lon, type: 'settlement', positionAccuracy: 50, approximatePosition: false, positionAccepted: true, source: 'wikidata', periods: [], periodSource: 'unknown' };
    const period = { start: -500, end: 500 };
    const dropped = sitesMod.filterSites([rec], { center: PARIS, radiusKm: 50, period: period, dedupeM: -1 });
    check('undated record dropped for a chosen period by default (Romania behaviour)',
        dropped.sites.length === 0 && dropped.dropped.undated === 1, JSON.stringify(dropped.dropped));
    const kept = sitesMod.filterSites([rec], { center: PARIS, radiusKm: 50, period: period, includeUndated: true, dedupeM: -1 });
    check('includeUndated keeps undated records (outside-Romania wikidata)',
        kept.sites.length === 1 && kept.dropped.undated === 0, JSON.stringify(kept.dropped));
    const dated = Object.assign({}, rec, { periods: [{ label: 'Roman', start: -100, end: 400 }] });
    const out = sitesMod.filterSites([dated], { center: PARIS, radiusKm: 50, period: { start: 1000, end: 1200 }, includeUndated: true, dedupeM: -1 });
    check('dated out-of-period record still dropped with includeUndated',
        out.sites.length === 0 && out.dropped.outOfPeriod === 1, JSON.stringify(out.dropped));
}

section('apm-wikidata-sites: provider');
(async function main() {
    const provider = wiki.createProvider();
    const records = await provider.getSites({ lat: PARIS.lat, lon: PARIS.lon }, 10, { lib: fakeLib(fixture) });
    check('settlements returned (village + city + former + URL-qid, deduped)', records.length === 4,
        records.map((r) => r.id).join(','));
    check('records carry the TRAIN shape',
        records.every((r) => r.type === 'settlement' && r.positionAccuracy === 50 &&
            r.periodSource === 'unknown' && Array.isArray(r.periods) && r.source === 'wikidata'));
    const meta = records._meta;
    check('meta says outside-romania with wikidata stats',
        meta.region === 'outside-romania' && meta.outsideRomania === false &&
        meta.sources.wikidata.ok === true && meta.sources.wikidata.records === 4 &&
        meta.returned === 4 && meta.incomplete === false, JSON.stringify(meta && meta.sources));
    check('duplicate qid counted as repeated', meta.sources.wikidata.repeated === 1,
        meta.sources.wikidata.repeated);
    check('a qid stored as a URL is normalised to the bare QID',
        records.some((r) => r.id === 'Q103'), records.map((r) => r.id).join(','));
    check('observed archive layer names are reported, not assumed',
        Array.isArray(meta.sources.wikidata.layers) &&
        meta.sources.wikidata.layers.indexOf('wikidata-heritage-points') !== -1,
        JSON.stringify(meta.sources.wikidata.layers));

    const romania = await provider.getSites({ lat: 46.77, lon: 23.62 }, 10, { lib: fakeLib(fixture) });
    check('Romania centre answers with the romania region, no records',
        romania.length === 0 && romania._meta.region === 'romania', JSON.stringify(romania._meta));

    const noLib = await provider.getSites({ lat: PARIS.lat, lon: PARIS.lon }, 10, {});
    check('missing pmtiles lib fails honestly in meta (no throw)',
        noLib.length === 0 && noLib._meta.sources.wikidata.ok === false &&
        /pmtiles/.test(noLib._meta.sources.wikidata.error), JSON.stringify(noLib._meta.sources));

    /* a disc crossing the border: Romanian-side settlements are excluded.
     * Points verified against apm-romania-sites' polygon: (48.0, 23.05) is
     * inside Romania, (48.0, 22.80) is outside it (Zakarpattia side).
     * (caches cleared: the decoder keeps one archive per URL by design) */
    decode._clearCaches();
    const borderFixture = [
        { lat: 48.0, lng: 23.05, properties: { qid: 'Q400', label: 'RO side', cls: 'Q532' } },
        { lat: 48.0, lng: 22.80, properties: { qid: 'Q401', label: 'UA side', cls: 'Q532' } }
    ];
    const cross = await provider.getSites({ lat: 48.05, lon: 22.70 }, 30, { lib: fakeLib(borderFixture) });
    check('cross-border disc keeps only the non-Romanian settlement',
        cross.length === 1 && cross[0].id === 'Q401', cross.map((r) => r.id).join(','));

    /* Archive shape + country-specific classes: the export packs the full
     * properties into a `props` JSON string; flat cls/qid/label reads find
     * nothing there ("no settlement anywhere"). And a settlement whose only
     * class is its own country's name ("municipality of Ruritania") is
     * selected only once the class index widens the static list. */
    decode._clearCaches();
    const blobFixture = [
        Object.assign(near(PARIS, 0.01, 0.01), { properties: { props: JSON.stringify({ qid: 'Q500', label: 'Blob Village', cls: 'Q532' }) } }),
        Object.assign(near(PARIS, -0.01, 0.02), { properties: { qid: 'Q501', label: 'Ruritan Town', cls: 'Q777001' } })
    ];
    const blobStatic = await provider.getSites({ lat: PARIS.lat, lon: PARIS.lon }, 10, { lib: fakeLib(blobFixture) });
    check('props-blob feature is read (qid/label/cls inside the JSON)',
        blobStatic.length === 1 && blobStatic[0].id === 'Q500' && blobStatic[0].name === 'Blob Village',
        blobStatic.map((r) => r.id).join(','));
    check('static list alone misses the country-specific class',
        blobStatic._meta.sources.wikidata.classIndex === 'static',
        JSON.stringify(blobStatic._meta.sources.wikidata));
    decode._clearCaches();
    const blobIndexed = await provider.getSites({ lat: PARIS.lat, lon: PARIS.lon }, 10, { lib: fakeLib(blobFixture), classIndex: [
        { q: 'Q777001', label: 'municipality of Ruritania' },
        { q: 'Q8502', label: 'mountain' }
    ] });
    check('country-specific settlement name from the index selects its places',
        blobIndexed.length === 2 && blobIndexed.some((r) => r.id === 'Q501'),
        blobIndexed.map((r) => r.id).join(','));
    check('index stats recorded (source + extra classes)',
        blobIndexed._meta.sources.wikidata.classIndex === 'index' &&
        blobIndexed._meta.sources.wikidata.classIndexExtra >= 1 &&
        blobIndexed._meta.sources.wikidata.settlementClasses > Object.keys(wiki.SETTLEMENT_QIDS).length,
        JSON.stringify(blobIndexed._meta.sources.wikidata));

    console.log(failures ? `\n✘ ${failures} check(s) failed` : '\n✔ all checks passed');
    process.exit(failures ? 1 : 0);
})().catch((error) => {
    console.error('✘ harness crashed:', error);
    process.exit(1);
});
