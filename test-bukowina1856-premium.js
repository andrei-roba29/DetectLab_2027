#!/usr/bin/env node
'use strict';
/* bukowina1856 premium sublayers — five PMTiles archives (USV digitisation,
 * public Supabase bucket „Harti", prefix bukowina1856/).
 *
 * What this suite pins:
 *   1. the registry definitions (js/layer-registry.js): exact ids, archive
 *      URLs, bounds, native zoom windows, attributions, the vector
 *      source-layer for Legendarium, and the curated country lists;
 *   2. the country lists are THE SAME in the three places they live
 *      (registry `countries`, COVERAGE in js/historical-pmtiles.js,
 *      LAYER_COUNTRIES in js/map-app.js) — and they are recomputed here from
 *      the picker atlas (data/countries-50m.json): every country covering
 *      >=0.05% of an archive's bounds is listed, every listed country really
 *      covers that much, with the single documented exception of Mieg's MD
 *      strip (0.13%, excluded in v1 until the eastern edge is confirmed
 *      visually). Legendarium is point-based (RO+UA), checked by bounds;
 *   3. the panel rows (index.html): ids, toggles, sliders, status lines,
 *      translation keys; the raster rows carry data-preview-layer, the
 *      vector row does not (the photo loader is raster-only);
 *   4. the map-app wiring: premiumKeys, HIST_PREMIUM_SUBLAYER_TOGGLES,
 *      premiumMapCoverageBounds, the subscriptions premium guard, the
 *      vertical opacity mirror, and the country-change cleanup hook;
 *   5. the translations: each layer_* key in all 26 language blocks, ro/en
 *      identical to the registry titles;
 *   6. the Legendarium runtime (js/historical-bukowina1856.js) against stub
 *      Leaflet/decoder: points decoded once, duplicates collapsed, popup
 *      HTML escaped with https-only links, opacity applied, and
 *      filterForCountry switching off exactly the sublayers that do not
 *      belong to the selected country. Activating a sublayer never moves
 *      the camera (no flyTo/setView/fitBounds anywhere in the module);
 *   7. the release plumbing: index.html script order + retags, sw.js
 *      precache entries and the v534 cache name.
 *
 * No network, no browser, no npm dependencies.
 * Usage: node test-bukowina1856-premium.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = __dirname;
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BASE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti/bukowina1856/';
const TAG = '20261226-bukowina1856-premium';
const CACHE = 'detectlab-v545-report-train-sites';

const EXPECTED = [
    {
        id: 'premium.charta-principatelor-1864', file: 'Charta_Principatelor.pmtiles',
        kind: 'pmtiles', z: 841, maxNativeZoom: 11,
        bounds: [21.4526541, 42.9138677, 30.9714402, 48.9559323],
        countries: ['BG', 'HU', 'MD', 'RO', 'RS', 'SK', 'UA'],
        attribution: 'Charta Principatelor Unite ale României (1864) — digitizare: USV',
        short: 'charta1864', layerVar: '_charta1864MapLayer'
    },
    {
        id: 'premium.siebenburgen-1859', file: 'Siebenburgen_1859.pmtiles',
        kind: 'pmtiles', z: 842, maxNativeZoom: 14,
        bounds: [22.2319317, 45.2059494, 26.7036896, 47.7299950],
        countries: ['RO'],
        attribution: 'Administrativ Karte des Grossfürstenthums Siebenbürgen (1859, 1:144 000) — digitizare: USV · Sursă: bukowina1856.eu',
        short: 'siebenburgen1859', layerVar: '_siebenburgen1859MapLayer'
    },
    {
        id: 'premium.kummerer-1855', file: 'Kummerer_1855.pmtiles',
        kind: 'pmtiles', z: 843, maxNativeZoom: 14,
        bounds: [18.3936692, 46.8116094, 26.6844006, 50.8712902],
        countries: ['CZ', 'HU', 'PL', 'RO', 'SK', 'UA'],
        attribution: 'Harta administrativă a Regatelor Galiției și Lodomeriei (Kummerer, 1855) — digitizare: USV',
        short: 'kummerer1855', layerVar: '_kummerer1855MapLayer'
    },
    {
        id: 'premium.mieg-1778', file: 'Mieg.pmtiles',
        kind: 'pmtiles', z: 844, maxNativeZoom: 15,
        bounds: [24.3843057, 47.1331195, 26.7342476, 48.8003722],
        countries: ['RO', 'UA'],
        attribution: 'Harta Districtului Bucovina (Mieg, 1778, 1:28 800) — digitizare: USV',
        short: 'mieg1778', layerVar: '_mieg1778MapLayer',
        excludedMarginal: { MD: [0.05, 1] }   /* % of bounds, per the atlas recompute below */
    },
    {
        id: 'premium.legendarium-volkssagen', file: 'Legendarium.pmtiles',
        kind: 'pmtiles-vector', z: 845, maxNativeZoom: 15, sourceLayer: 'volkssagen',
        bounds: [24.9245401, 47.3205995, 26.4428466, 48.6360950],
        countries: ['RO', 'UA'],
        attribution: 'Legendarium (Volkssagen) — USV · Sursă: bukowina1856.eu',
        short: 'legendarium', layerVar: '_legendariumLayer'
    }
];

const registrySource = read('js/layer-registry.js');
const pmtilesSource = read('js/historical-pmtiles.js');
const moduleSource = read('js/historical-bukowina1856.js');
const mapApp = read('js/map-app.js');
const html = read('index.html');
const sw = read('sw.js');
const subscriptions = read('js/subscriptions.js');
const verticalOpacity = read('js/vertical-opacity-control.js');
const translationsSource = read('js/translations.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function settle(times = 5) { for (let i = 0; i < times; i++) await tick(); }

function defSlice(id) {
    const start = registrySource.indexOf("id: '" + id + "'");
    assert.ok(start >= 0, 'registry definition exists: ' + id);
    const end = registrySource.indexOf("\n            notes:", start);
    assert.ok(end > start, 'definition complete: ' + id);
    return registrySource.slice(start, end + 200);
}

/* Leaflet bounds [[south, west], [north, east]] → [south, west, north, east]
 * as numbers (text comparison would trip on trailing zeros: 48.6360950). */
function boundsOf(slice) {
    const m = /bounds: \[\[(-?[\d.]+), (-?[\d.]+)\], \[(-?[\d.]+), (-?[\d.]+)\]\]/.exec(slice);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
}

function parseList(textFound) {
    const inner = textFound.slice(textFound.indexOf('[') + 1, textFound.indexOf(']'));
    return inner.split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
}

console.log('[Test] bukowina1856 premium sublayers (PMTiles)...');

/* ── 1. the registry definitions ────────────────────────────────────────── */
{
    for (const exp of EXPECTED) {
        const slice = defSlice(exp.id);
        assert.match(slice, new RegExp("kind: '" + exp.kind + "'"), exp.id + ' kind');
        assert.ok(slice.includes("url: '" + BASE + exp.file + "'"), exp.id + ' archive URL');
        assert.ok(slice.includes("attribution: '" + exp.attribution + "'"), exp.id + ' attribution, verbatim');
        assert.ok(slice.includes("maxNativeZoom: " + exp.maxNativeZoom), exp.id + ' maxNativeZoom');
        assert.ok(slice.includes("minNativeZoom: 1"), exp.id + ' minNativeZoom (archives start at z1)');
        assert.ok(slice.includes("z: " + exp.z + ","), exp.id + ' pane z above the premium historical stack');
        assert.match(slice, /proxy: 'never'/, exp.id + ' never through the tile proxy');
        assert.ok(!/reproject\s*:/.test(slice), exp.id + ' declares no reprojection (tiles are EPSG:3857 as published)');
        const [w, s, e, n] = exp.bounds;
        assert.deepEqual(boundsOf(slice), [s, w, n, e],
            exp.id + ' bounds stored Leaflet-style [[south, west], [north, east]]');
        const cm = /countries: \[([^\]]*)\]/.exec(slice);
        assert.ok(cm, exp.id + ' carries its country list');
        assert.deepEqual(parseList(cm[0]), exp.countries.slice().sort(), exp.id + ' country list');
        if (exp.sourceLayer) {
            assert.ok(slice.includes("sourceLayer: '" + exp.sourceLayer + "'"), exp.id + ' vector source-layer');
        }
        assert.ok(slice.includes("var2d: '" + exp.layerVar + "'"), exp.id + ' 2D layer variable');
    }
    /* the new panes sit above every existing premium historical pane
     * (640–668 static + 669–839 catalogue + Bonneblad 840) */
    assert.ok(EXPECTED.every(e2 => e2.z >= 841), 'z stack starts above Bonneblad (840)');
    console.log('  ✓ registry definitions (urls, bounds, zooms, attributions, countries)');
}

/* ── 2. the country lists, recomputed from the picker atlas ─────────────── */
{
    /* COVERAGE (raster reader) mirrors the registry for the four sheets */
    for (const exp of EXPECTED.filter(e2 => e2.kind === 'pmtiles')) {
        const m = new RegExp("'" + exp.id.replace(/\./g, '\\.') + "': \\[([^\\]]*)\\]").exec(pmtilesSource);
        assert.ok(m, 'COVERAGE carries ' + exp.id);
        assert.deepEqual(parseList('[' + m[1] + ']'), exp.countries.slice().sort(),
            'COVERAGE == registry countries for ' + exp.id);
    }
    assert.ok(!pmtilesSource.includes("'premium.legendarium-volkssagen':"),
        'the vector archive is NOT in the raster reader coverage');

    /* LAYER_COUNTRIES (map-app) mirrors all five */
    for (const exp of EXPECTED) {
        const key = 'premium_' + exp.short;
        const m = new RegExp('\\b' + key + ": \\[([^\\]]*)\\]").exec(mapApp);
        assert.ok(m, 'LAYER_COUNTRIES carries ' + key);
        assert.deepEqual(parseList('[' + m[1] + ']'), exp.countries.slice().sort(),
            'LAYER_COUNTRIES == registry countries for ' + exp.id);
    }

    /* …and the lists are the atlas's answer: decode data/countries-50m.json
     * (TopoJSON, Natural Earth 50m) and sample each archive's bounds. */
    const topo = JSON.parse(read('data/countries-50m.json'));
    const arcs = topo.arcs.map(arc => {
        let x = 0, y = 0;
        return arc.map(([dx, dy]) => {
            x += dx; y += dy;
            return [x * topo.transform.scale[0] + topo.transform.translate[0],
                    y * topo.transform.scale[1] + topo.transform.translate[1]];
        });
    });
    const stitch = indices => {
        const line = [];
        for (const idx of indices) {
            const seg = idx < 0 ? arcs[~idx].slice().reverse() : arcs[idx];
            if (line.length && seg.length && seg[0][0] === line[line.length - 1][0] && seg[0][1] === line[line.length - 1][1]) line.push(...seg.slice(1));
            else line.push(...seg);
        }
        return line;
    };
    const NUM2A2 = { '642': 'RO', '804': 'UA', '498': 'MD', '348': 'HU', '703': 'SK', '203': 'CZ',
                     '616': 'PL', '100': 'BG', '688': 'RS', '040': 'AT', '191': 'HR', '070': 'BA',
                     '705': 'SI', '499': 'ME', '380': 'IT', '276': 'DE', '792': 'TR', '300': 'GR' };
    const countries = [];
    for (const g of topo.objects.countries.geometries) {
        const a2 = NUM2A2[String(g.id)];
        if (!a2) continue;
        const polys = g.type === 'Polygon' ? [g.arcs]
            : g.type === 'MultiPolygon' ? g.arcs : [];
        const decoded = polys.map(poly => poly.map(stitch));
        let bb = null;
        for (const poly of decoded) for (const ring of poly) for (const [x, y] of ring) {
            if (!bb) bb = [x, y, x, y];
            else { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], y); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], y); }
        }
        if (bb) countries.push({ a2, polys: decoded, bb });
    }
    function ringContains(ring, x, y) {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }
    function inCountry(c, x, y) {
        for (const poly of c.polys) {
            let inside = false;
            for (const ring of poly) if (ringContains(ring, x, y)) inside = !inside;
            if (inside) return true;
        }
        return false;
    }
    const NX = 220, NY = 160;
    for (const exp of EXPECTED) {
        const [w, s, e, n] = exp.bounds;
        const cands = countries.filter(c => c.bb[0] < e && c.bb[2] > w && c.bb[1] < n && c.bb[3] > s);
        const hits = {};
        let total = 0;
        for (let iy = 0; iy < NY; iy++) {
            const lat = s + (n - s) * (iy + 0.5) / NY;
            const wgt = Math.cos(lat * Math.PI / 180);
            for (let ix = 0; ix < NX; ix++) {
                const lon = w + (e - w) * (ix + 0.5) / NX;
                total += wgt;
                for (const c of cands) {
                    if (lon < c.bb[0] || lon > c.bb[2] || lat < c.bb[1] || lat > c.bb[3]) continue;
                    if (inCountry(c, lon, lat)) { hits[c.a2] = (hits[c.a2] || 0) + wgt; break; }
                }
            }
        }
        const shares = {};
        for (const [a2, area] of Object.entries(hits)) shares[a2] = 100 * area / total;
        const substantial = Object.keys(shares).filter(a2 => shares[a2] >= 0.05).sort();
        const expectedListed = exp.countries.slice().sort();
        if (exp.excludedMarginal) {
            for (const [a2, [lo, hi]] of Object.entries(exp.excludedMarginal)) {
                assert.ok(shares[a2] > lo && shares[a2] < hi,
                    exp.id + ': ' + a2 + ' is the documented marginal strip (' +
                    (shares[a2] || 0).toFixed(2) + '% of bounds)');
            }
            assert.deepEqual(substantial.filter(a2 => !(a2 in exp.excludedMarginal)), expectedListed,
                exp.id + ': listed countries == substantial atlas countries (minus the marginal strip)');
        } else {
            assert.deepEqual(substantial, expectedListed,
                exp.id + ': listed countries == atlas countries covering >=0.05% of the bounds (got ' +
                substantial.join(',') + ')');
        }
    }
    console.log('  ✓ country lists mirror each other and recompute from the atlas');
}

/* ── 3. the panel rows ──────────────────────────────────────────────────── */
{
    const slice = (from, to) => {
        const a = html.indexOf(from), b = html.indexOf(to, a + from.length);
        assert.ok(a >= 0 && b > a, 'row slice ' + from + ' … ' + to);
        return html.slice(a, b);
    };
    const charta = slice('id="charta1864Row"', 'id="siebenburgen1859Row"');
    const sieben = slice('id="siebenburgen1859Row"', 'id="kummerer1855Row"');
    const kummerer = slice('id="kummerer1855Row"', 'id="mieg1778Row"');
    const mieg = slice('id="mieg1778Row"', 'id="legendariumRow"');
    const legend = slice('id="legendariumRow"', '<!-- Moldova 1868 -->');
    const rows = { charta1864: charta, siebenburgen1859: sieben, kummerer1855: kummerer, mieg1778: mieg, legendarium: legend };
    for (const exp of EXPECTED) {
        const body = rows[exp.short];
        assert.match(body, new RegExp('<span class="t" data-key="layer_' + exp.short + '">'), exp.id + ' translated title key');
        assert.match(body, new RegExp('<input type="checkbox" id="' + exp.short + 'MapToggle" onchange="[A-Za-z0-9]+Map\\(this\\.checked\\)">'),
            exp.id + ' switch calls its own toggle');
        assert.match(body, new RegExp('id="' + exp.short + 'MapOpacitySlider"'), exp.id + ' opacity slider');
        assert.match(body, new RegExp('id="' + exp.short + 'MapPct"'), exp.id + ' opacity readout');
        assert.match(body, new RegExp('id="' + exp.short + 'MapStatus"'), exp.id + ' status line');
        assert.match(body, /PREMIUM/, exp.id + ' premium badge');
        if (exp.kind === 'pmtiles') {
            assert.ok(body.includes('data-preview-layer="' + exp.id + '"'), exp.id + ' row photo hook');
        } else {
            assert.ok(!body.includes('data-preview-layer'), exp.id + ' vector row carries no raster photo hook');
        }
    }
    /* the five rows form one block inside the premium group, right after
     * Austro-Ungaria sec XIX and before Moldova 1868 */
    const order = ['austrohu19Row', 'charta1864Row', 'siebenburgen1859Row', 'kummerer1855Row', 'mieg1778Row', 'legendariumRow', 'moldova1868Row'];
    for (let i = 0; i + 1 < order.length; i++) {
        assert.ok(html.indexOf('id="' + order[i] + '"') < html.indexOf('id="' + order[i + 1] + '"'),
            'row order: ' + order[i] + ' before ' + order[i + 1]);
    }
    console.log('  ✓ panel rows (raster photo hooks, no photo hook on the vector row)');
}

/* ── 4. map-app wiring + guards ─────────────────────────────────────────── */
{
    for (const exp of EXPECTED) {
        assert.match(mapApp, new RegExp("\\{ key: '" + exp.short + "', toggle: '" + exp.short + "MapToggle', row: '" + exp.short + "Row'\\s*\\}"),
            exp.id + ' premiumKeys entry');
        assert.match(mapApp, new RegExp("\\{ id: '" + exp.short + "MapToggle', fnName: '\\w+Map'\\s*\\}"),
            exp.id + ' HIST_PREMIUM_SUBLAYER_TOGGLES entry');
        const at = mapApp.indexOf(exp.short + ': {');
        assert.ok(at >= 0, exp.id + ' coverage-bounds entry');
        const slice = mapApp.slice(at, at + 400);
        const [w, s, e, n] = exp.bounds;
        assert.deepEqual(boundsOf(slice), [s, w, n, e], exp.id + ' coverage bounds');
        assert.ok(slice.includes("layerVar: '" + exp.layerVar + "'"), exp.id + ' coverage layerVar');
        if (exp.kind === 'pmtiles') {
            assert.ok(slice.includes("pmtilesId: '" + exp.id + "'"), exp.id + ' coverage pmtilesId (header-driven zoom window)');
        }
        const fnName = exp.short === 'legendarium' ? 'toggleLegendariumMap'
            : 'toggle' + exp.short[0].toUpperCase() + exp.short.slice(1) + 'Map';
        assert.ok(subscriptions.includes("'" + fnName + "'"), exp.id + ' switch wrapped by the premium guard');
        assert.ok(verticalOpacity.includes(exp.short + "MapOpacitySlider: '" + exp.short + "MapToggle'"),
            exp.id + ' vertical opacity mirror wired');
    }
    assert.match(mapApp, /DetectLabBukowina1856[\s\S]{0,200}filterForCountry\(iso\)/,
        'filterLayersForCountry calls the bukowina1856 cleanup');
    assert.ok(html.includes('js/historical-bukowina1856.js?v=' + TAG), 'index.html loads the new module, versioned');
    assert.ok(html.indexOf('src="js/pmtiles-decode.js') < html.indexOf('src="js/historical-bukowina1856.js'),
        'the module loads after the shared PMTiles/MVT decoder');
    console.log('  ✓ map-app wiring, premium guard, opacity mirror, country cleanup hook');
}

/* ── 5. translations ────────────────────────────────────────────────────── */
{
    for (const exp of EXPECTED) {
        const count = translationsSource.split("layer_" + exp.short + ":").length - 1;
        assert.equal(count, 26, exp.id + ' title key present in all 26 language blocks (found ' + count + ')');
        const slice = defSlice(exp.id);
        const ro = /"ro": "([^"]*)"/.exec(slice)[1];
        const en = /"en": "([^"]*)"/.exec(slice)[1];
        assert.ok(translationsSource.includes("layer_" + exp.short + ": '" + ro + "'"),
            exp.id + ' ro translation matches the registry title');
        assert.ok(translationsSource.includes("layer_" + exp.short + ": '" + en + "'"),
            exp.id + ' en translation matches the registry title');
    }
    console.log('  ✓ translations in all 26 blocks, ro/en identical to the registry');
}

/* ── 6. the Legendarium runtime against stubs ───────────────────────────── */
async function legendariumSuite() {
    const els = {};
    const mkEl = id => (els[id] = { id, checked: false, textContent: '', hidden: true, value: '80' });
    ['histPremiumToggle', 'legendariumMapToggle', 'legendariumMapPct', 'legendariumMapOpacitySlider', 'legendariumMapStatus']
        .forEach(mkEl);

    const panes = {};
    const onMap = new Set();
    const mapStub = {
        createPane(name) { panes[name] = { style: {} }; return panes[name]; },
        getPane(name) { return panes[name] || null; },
        hasLayer(l) { return onMap.has(l); },
        addLayer(l) { onMap.add(l); },
        removeLayer(l) { onMap.delete(l); }
    };
    const L = {
        geoJSON(data, opts) {
            const layer = {
                options: opts, _markers: [], _data: data,
                addTo(m) { m.addLayer(this); return this; },
                addData(collection) {
                    this._data = collection;
                    (collection.features || []).forEach(f => {
                        const latlng = [f.geometry.coordinates[1], f.geometry.coordinates[0]];
                        const marker = opts.pointToLayer(f, latlng);
                        if (opts.onEachFeature) opts.onEachFeature(f, marker);
                        this._markers.push(marker);
                    });
                },
                eachLayer(cb) { this._markers.forEach(cb); }
            };
            return layer;
        },
        circleMarker(latlng, style) {
            return {
                latlng, style, popup: null,
                setStyle(s) { this.style = s; },
                bindPopup(htmlText) { this.popup = htmlText; return this; }
            };
        }
    };

    const rasterCountries = {
        'premium.charta-principatelor-1864': ['BG', 'HU', 'MD', 'RO', 'RS', 'SK', 'UA'],
        'premium.siebenburgen-1859': ['RO'],
        'premium.kummerer-1855': ['CZ', 'HU', 'PL', 'RO', 'SK', 'UA'],
        'premium.mieg-1778': ['RO', 'UA']
    };
    const rasterOn = {};
    const rasterCalls = [];
    const histPmtilesStub = {
        countries: id => (rasterCountries[id] || []).slice(),
        isOn: id => !!rasterOn[id],
        toggle: (id, on) => { rasterCalls.push([id, on]); rasterOn[id] = on; }
    };

    const readCalls = [];
    const fixture = {
        features: [
            { layer: 'volkssagen', type: 1, coordinates: [[25.9, 47.9]],
              properties: { GlobalID: 'g1', Titlu_RO: 'Legenda <b>Zane</b>', Titlu_DE: 'Sagen <i>Feen</i>',
                            Origine: 'culegere locală', Localizare: 'Suceava',
                            DESCRIPTION: 'Text cu <script>alert(1)</script>',
                            IMAGE_URL: 'javascript:alert(2)', IMAGE_LINK_URL: 'https://example.org/legenda-1',
                            Sursa: 'Legendarium' } },
            { layer: 'volkssagen', type: 1, coordinates: [[25.9, 47.9]],
              properties: { GlobalID: 'g1', Titlu_RO: 'duplicat din tile-ul vecin' } },
            { layer: 'volkssagen', type: 1, coordinates: [[26.2, 48.1]],
              properties: { OBJECTID: 7, Titlu_RO: 'A doua legendă', IMAGE_URL: 'https://example.org/foto.jpg' } },
            { layer: 'volkssagen', type: 2, coordinates: [[[25.0, 47.0], [25.5, 47.5]]],
              properties: { GlobalID: 'lin' } }
        ]
    };

    const sandbox = {
        console,
        setTimeout, clearTimeout, Promise, Map, Set, Array, Object, String, Number, Boolean, RegExp, Error, JSON, Math, Date,
        document: {
            getElementById: id => els[id] || null,
            documentElement: { lang: 'ro' },
            createElement: () => ({ style: {} })
        },
        L,
        pmtiles: { PMTiles: function () {} },
        DetectLabPmtilesDecode: {
            readFeatures(lib, url, bbox, opts) {
                readCalls.push({ lib, url, bbox, opts });
                return Promise.resolve(fixture);
            }
        },
        DetectLabHistPmtiles: histPmtilesStub,
        DetectLabLayers: {
            get(id) {
                if (id === 'premium.legendarium-volkssagen') {
                    return {
                        id, z: 845, opacity: 0.8, sourceLayer: 'volkssagen',
                        url: BASE + 'Legendarium.pmtiles',
                        bounds: [[47.3205995, 24.9245401], [48.6360950, 26.4428466]],
                        countries: ['RO', 'UA'],
                        ui: { toggle: 'legendariumMapToggle', slider: 'legendariumMapOpacitySlider',
                              pct: 'legendariumMapPct', status: 'legendariumMapStatus',
                              fn: 'toggleLegendariumMap', opacityFn: 'setLegendariumMapOpacity',
                              var2d: '_legendariumLayer', parent: 'histPremiumToggle' }
                    };
                }
                const countries = rasterCountries[id];
                return countries ? { id, countries } : null;
            }
        },
        _dlMap: mapStub,
        toggleHistPremiumLayer(on) { this._histPremiumOn = on; }
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(moduleSource, sandbox, { filename: 'js/historical-bukowina1856.js' });

    const api = sandbox.DetectLabBukowina1856;
    assert.ok(api, 'module exposes DetectLabBukowina1856');
    assert.equal(typeof sandbox.toggleLegendariumMap, 'function', 'row toggle global installed');
    assert.equal(typeof sandbox.setLegendariumMapOpacity, 'function', 'row opacity global installed');
    assert.deepEqual(Array.from(api.IDS).sort(), EXPECTED.map(e2 => e2.id).sort(), 'module knows the five ids');

    /* popup: escaped, https-only (unit level, no layer needed) */
    const html1 = api.popupHtml(fixture.features[0].properties);
    assert.ok(html1.includes('Legenda &lt;b&gt;Zane&lt;/b&gt;'), 'popup escapes the title HTML');
    assert.ok(!html1.includes('<script>'), 'popup carries no raw script tag');
    assert.ok(!html1.includes('javascript:'), 'popup refuses the javascript: photo URL');
    assert.ok(html1.includes('href="https://example.org/legenda-1"'), 'popup keeps the https source link');
    assert.ok(html1.includes('culegere locală') && html1.includes('Suceava'), 'popup shows origin and place');

    /* toggle on: decode once, dedupe, skip the line, markers get popups */
    sandbox.toggleLegendariumMap(true);
    await settle();
    assert.equal(readCalls.length, 1, 'the archive is decoded exactly once');
    assert.equal(readCalls[0].url, BASE + 'Legendarium.pmtiles', 'decoded the Legendarium archive');
    assert.deepEqual(Array.from(readCalls[0].opts.layers), ['volkssagen'], 'decoded only the volkssagen source-layer');
    assert.deepEqual({ ...readCalls[0].bbox }, { west: 24.9245401, south: 47.3205995, east: 26.4428466, north: 48.6360950 },
        'decoded over the archive bounds');
    assert.ok(readCalls[0].opts.maxTiles >= 100, 'tile budget keeps the read zoom high enough for points');
    const layer = sandbox._legendariumLayer;
    assert.ok(layer, 'the 2D layer is published under its var2d name');
    assert.equal(panes['pane_histpm_premium_legendarium_volkssagen'].style.zIndex, '845',
        'pane z sits above the premium historical stack');
    assert.ok(api.isOn(), 'layer is on the map');
    assert.equal(layer._markers.length, 2, 'duplicate GlobalID collapsed, line geometry skipped (2 points remain)');
    assert.ok(layer._markers[0].popup.includes('Legenda &lt;b&gt;'), 'marker popup bound');
    assert.ok(layer._markers[1].popup.includes('<img src="https://example.org/foto.jpg"'), 'https photo shown');
    assert.equal(els.legendariumMapToggle.checked, true, 'checkbox synced on');
    assert.equal(els.histPremiumToggle.checked, true, 'master premium switch synced on');

    /* opacity: label, slider and markers follow */
    sandbox.setLegendariumMapOpacity(50);
    assert.equal(els.legendariumMapPct.textContent, '50%', 'opacity readout updated');
    assert.equal(layer._markers[0].style.fillOpacity, 0.5, 'marker fill opacity updated');
    assert.equal(layer._markers[0].style.opacity, 0.5, 'marker opacity updated');

    /* second toggle on does not decode again */
    sandbox.toggleLegendariumMap(false);
    assert.ok(!api.isOn(), 'layer removed on toggle off');
    sandbox.toggleLegendariumMap(true);
    await settle();
    assert.equal(readCalls.length, 1, 'points are cached across toggles');

    /* country cleanup: DE belongs to none of the five → everything off */
    rasterOn['premium.charta-principatelor-1864'] = true;
    rasterOn['premium.siebenburgen-1859'] = true;
    rasterOn['premium.kummerer-1855'] = true;
    rasterOn['premium.mieg-1778'] = true;
    const off1 = api.filterForCountry('DE');
    assert.deepEqual(Array.from(off1).sort(), Array.from(api.IDS).sort(),
        'DE turns off all five bukowina1856 sublayers that are on');
    assert.ok(!api.isOn(), 'Legendarium layer removed by the country change');
    assert.equal(els.legendariumMapToggle.checked, false, 'Legendarium switch unchecked by the country change');
    assert.ok(rasterCalls.some(c => c[0] === 'premium.charta-principatelor-1864' && c[1] === false),
        'raster sheets switched off through the generic reader');

    /* RO belongs to all five → nothing turns off; empty iso → nothing either */
    sandbox.toggleLegendariumMap(true);
    rasterOn['premium.mieg-1778'] = true;
    rasterCalls.length = 0;
    assert.deepEqual(Array.from(api.filterForCountry('RO')), [], 'RO keeps every bukowina1856 sublayer');
    assert.ok(api.isOn() && rasterOn['premium.mieg-1778'], 'layers stay on for RO');
    assert.deepEqual(Array.from(api.filterForCountry('')), [], 'no country locked → nothing is switched off');
    assert.deepEqual(Array.from(api.filterForCountry('ALL')), [], 'global view → nothing is switched off');
    /* MD: offered by Charta only (Mieg stays out in v1) */
    const offMd = api.filterForCountry('MD');
    assert.ok(offMd.includes('premium.legendarium-volkssagen'), 'MD turns the Legendarium off');
    assert.ok(offMd.includes('premium.mieg-1778'), 'MD turns Mieg off (not offered in v1)');
    assert.ok(!offMd.includes('premium.charta-principatelor-1864'), 'MD keeps Charta Principatelor');

    /* activation never moves the camera */
    assert.ok(!/flyTo|setView|fitBounds|panTo/.test(moduleSource), 'module never moves the camera');

    console.log('  ✓ Legendarium decode/dedupe/popup/opacity + country cleanup');
}

/* ── 7. release plumbing ────────────────────────────────────────────────── */
{
    for (const file of ['js/layer-registry.js', 'js/historical-pmtiles.js', 'js/historical-bukowina1856.js',
                        'js/map-app.js', 'js/subscriptions.js', 'js/translations.js']) {
        const tag = file === 'js/translations.js' ? '20261231-report-train-sites' : TAG;
        assert.ok(html.includes(file + '?v=' + tag), 'index.html tags ' + file);
        assert.ok(sw.includes("'" + file + '?v=' + tag + "'"), 'sw.js precaches ' + file);
    }
    assert.ok(sw.includes("const CACHE_NAME = '" + CACHE + "';"), 'cache bumped to v534');
    assert.ok(!html.includes('js/historical-pmtiles.js?v=20261223-hist-lowzoom-guard'),
        'the raster reader no longer loads under its old tag');
    console.log('  ✓ retags, precache and cache name');
}

legendariumSuite().then(() => {
    console.log('\nAll bukowina1856 checks passed.');
}).catch(err => {
    console.error(err);
    process.exit(1);
});
