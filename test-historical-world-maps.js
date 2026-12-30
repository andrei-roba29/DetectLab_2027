// The 171-archive historical-world PMTiles catalogue (premium.hist-*):
// premium sublayers of „Hărți istorice”, each offered for every country its
// REAL extent intersects.
//
// What this suite pins:
//   1. the registry definitions: 171 archives, slug-based ids, z above the
//      founding Austro-Hungary sheet, `proxy: 'never'`, EMPTY attribution
//      (by request — nothing may name the source), pmtiles:// 3D template;
//   2. the country lists are RECOMPUTED from the picker atlas polygons
//      (data/countries-50m.json through js/globe-country-picker.js): the
//      stored list of every map must equal the polygons its extent touches;
//   3. the reader (js/historical-pmtiles.js) serves the catalogue through
//      its generic countries()/ids() fallback;
//   4. the panel module (js/historical-world-maps.js) against a fake DOM:
//      grouped rendering, search, country filter, viewport pass, the master
//      switch's toggleAll, and info popups carrying no attribution;
//   5. the wiring: premium guard, map-app passes, row photos, opacity
//      mirror pattern, script order, cache tags.
// No network, no browser, no npm dependencies.
// Usage: node test-historical-world-maps.js
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = __dirname;
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('index.html');
const sw = read('sw.js');
const NEW_TAG = '20261223-hist-world-maps';

console.log('[Test] Historical-world PMTiles catalogue (171 archives + Bonneblad)...');

/* ── 1. the registry definitions ───────────────────────────────────────── */
const registry = require('./js/layer-registry.js');
const catalogue = registry.list().filter(def => def.id.indexOf('premium.hist-') === 0);
{
    assert.equal(catalogue.length, 172, '171 catalogue archives + the Bonneblad archive');
    const ids = catalogue.map(d => d.id);
    assert.equal(new Set(ids).size, 172, 'ids are unique (slug-based: one duplicated file name is disambiguated)');
    const slugs = catalogue.map(d => d.slug);
    assert.equal(new Set(slugs).size, 172, 'slugs are unique');
    const urls = catalogue.map(d => d.url);
    assert.equal(new Set(urls).size, 172, 'archive URLs are unique');
    const zs = catalogue.map(d => d.z);
    assert.equal(new Set(zs).size, 172, 'pane z-indices are unique');
    assert.ok(Math.min(...zs) > 668 && Math.max(...zs) === 668 + 172,
        'z starts above premium.austro-hungary-19 (668) and climbs by one (Bonneblad takes the next slot)');

    const URL_RE = /^https:\/\/dacboefvooxgsngxkavx\.supabase\.co\/storage\/v1\/object\/public\/Harti\/etomesto\/sqlitedb\/([^/]+)\/([^/]+)\.pmtiles$/;
    catalogue.forEach(def => {
        if (def.id === 'premium.hist-bonnebladen_allmaps') return; /* §1b: different URL root, carries an attribution */
        assert.equal(def.group, 'hist-premium', def.id);
        assert.equal(def.kind, 'pmtiles', def.id);
        assert.equal(def.proxy, 'never', def.id + ': an archive is never fetched through the tile proxy');
        assert.equal(def.attribution, '', def.id + ': NO attribution is carried, by request');
        assert.ok(!/eto-mesto/i.test(def.attribution + ' ' + def.url + ' ' + def.notes + ' ' +
            Object.values(def.title).join(' ')), def.id + ': nothing names the source site');
        const m = URL_RE.exec(def.url);
        assert.ok(m, def.id + ': archive URL shape');
        assert.equal(m[1], def.slug, def.id + ': URL folder is the slug');
        assert.equal(m[2], def.mapName, def.id + ': URL file is the map name');
        assert.ok(Array.isArray(def.bounds) && def.bounds.length === 2 &&
            def.bounds[0].length === 2 && def.bounds[1].length === 2, def.id + ': Leaflet corner bounds');
        const [[south, west], [north, east]] = def.bounds;
        assert.ok(west < east && south < north && west >= -180 && east <= 180 && south >= -90 && north <= 90,
            def.id + ': a sane world extent');
        assert.ok(Number.isInteger(def.minZoom) && def.minZoom >= 0 && def.maxNativeZoom >= def.minZoom,
            def.id + ': zoom window from the publisher list');
        assert.ok(def.ui && def.ui.toggle && def.ui.slider && def.ui.pct && def.ui.status &&
            def.ui.fn === 'DetectLabHistWorldMaps.toggleMap' && def.ui.fnKey === def.id &&
            def.ui.parent === 'histPremiumToggle', def.id + ': one wrapped toggle, armed by the premium master');
        assert.equal(Object.keys(def.title).length, 27, def.id + ': title in every registry language');
        assert.ok(Object.values(def.title).every(t => t === def.title.en && t.trim()), def.id + ': proper-name title');
        const template = 'pmtiles://' + def.url + '/{z}/{x}/{y}';
        assert.equal(registry.directTemplate(def), template, def.id + ': 3D reads the archive itself');
        assert.deepEqual(registry.map3dTiles(def, { proxyHosts: ['dacboefvooxgsngxkavx.supabase.co'] }), [template]);
        const source = registry.rasterSource(def, {});
        assert.deepEqual(source.bounds, [west, south, east, north], def.id + ': 3D extent');
        assert.equal(source.maxzoom, def.maxNativeZoom, def.id + ': 3D zoom window');
    });

    /* Spot checks whose answers are known without running any geometry. */
    assert.equal(registry.get('premium.hist-america_usa_1875').minZoom, 5);
    assert.equal(registry.get('premium.hist-america_usa_1875').maxNativeZoom, 9);
    assert.equal(registry.get('premium.hist-tomsk_1933').title.en, 'Tomsk 1933 Plan');
    assert.equal(registry.get('premium.hist-moscow_moskovskiy-uezd-1919').title.en, 'Moskovskiy Uezd 1919',
        'an upload serial glued to the year is stripped from the title');
    assert.equal(registry.get('premium.hist-moscow_dmitrov-100m').title.en, 'Dmitrov 100m',
        'the 48045 serial is stripped, the scale unit stays');
    console.log('  ✓ 171 definitions: urls, extents, zoom windows, empty attributions, 3D templates');
}

/* ── 1b. the Bonneblad archive: a bucket-root file WITH its attribution ── */
{
    const def = registry.get('premium.hist-bonnebladen_allmaps');
    assert.ok(def, 'the Bonneblad definition is registered');
    assert.equal(def.group, 'hist-premium');
    assert.equal(def.kind, 'pmtiles');
    assert.equal(def.proxy, 'never', 'an archive is never fetched through the tile proxy');
    assert.equal(def.url,
        'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti/bonnebladen_allmaps_z14.pmtiles',
        'the archive sits at the bucket root, not under etomesto/sqlitedb');
    assert.deepEqual(def.bounds,
        [[50.6902153, 3.1934411], [53.6131832, 7.2990017]],
        'the PMTiles header bounds (W,S,E,N) as Leaflet corners');
    assert.equal(def.minZoom, 0);
    assert.equal(def.maxNativeZoom, 14, 'the archive holds its own tiles to zoom 14');
    assert.deepEqual(Array.from(def.countries).sort(), ['BE', 'DE', 'FR', 'NL'],
        'every country the extent touches (recomputed from the atlas in §2)');
    assert.equal(def.attribution,
        'Kadaster / Topografische Dienst; TU Delft Library Map Room & DANS (doi:10.17026/DANS-XQF-R4XF); georeferencing via Allmaps. Source: https://allmaps.org',
        'the publisher attribution is carried verbatim');
    assert.equal(Object.keys(def.title).length, 27, 'title in every registry language');
    assert.equal(new Set(Object.values(def.title)).size, 27,
        'proper translations: no language shares another one text');
    assert.equal(def.title.en, 'Bonneblad, 19th century');
    assert.equal(def.title.nl, 'Bonneblad, 19e eeuw');
    assert.equal(def.title.ro, 'Planșa Bonne, sec. XIX');
    assert.ok(Object.values(def.title).every(t => t.trim()), 'no empty title');
    assert.ok(def.ui && def.ui.toggle && def.ui.slider && def.ui.pct && def.ui.status &&
        def.ui.fn === 'DetectLabHistWorldMaps.toggleMap' && def.ui.fnKey === def.id &&
        def.ui.parent === 'histPremiumToggle', 'same wrapped-toggle wiring as the catalogue rows');
    const template = 'pmtiles://' + def.url + '/{z}/{x}/{y}';
    assert.equal(registry.directTemplate(def), template, '3D reads the archive itself');
    assert.deepEqual(registry.map3dTiles(def, { proxyHosts: ['dacboefvooxgsngxkavx.supabase.co'] }), [template]);
    assert.deepEqual(registry.rasterSource(def, {}).bounds,
        [3.1934411, 50.6902153, 7.2990017, 53.6131832], '3D extent');
    assert.equal(registry.rasterSource(def, {}).maxzoom, 14, '3D zoom window');
    console.log('  ✓ Bonneblad: bucket-root archive, header bounds, 27 translated titles, attribution');
}

/* ── 2. the country lists, recomputed from the real atlas polygons ─────── */
/* Rectangle/polygon intersection in lng/lat space, mirroring the generator
   (/tmp/nm/geo.js) exactly: ring-bbox prefilter, vertices of every ring,
   box corners, and edge/segment crossing against the polygon's last ring.
   Mirroring keeps the stored country lists honestly recomputable. */
function rectTouchesFeature(box, feature) {
    const inBox = (x, y) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
    const pointInRing = (x, y, ring) => {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], c = ring[j];
            if ((a[1] > y) !== (c[1] > y) && x < (c[0] - a[0]) * (y - a[1]) / (c[1] - a[1]) + a[0]) inside = !inside;
        }
        return inside;
    };
    const pointInPolygon = (x, y, poly) => {
        if (!pointInRing(x, y, poly[0])) return false;
        for (let h = 1; h < poly.length; h++) if (pointInRing(x, y, poly[h])) return false;
        return true;
    };
    const segCross = (ax, ay, bx, by, cx, cy, dx, dy) => {
        const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
        const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
        const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
        return d1 * d2 < 0 && d3 * d4 < 0;
    };
    const ringBBox = (ring) => {
        let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
        for (let i = 0; i < ring.length; i++) {
            const x = ring[i][0], y = ring[i][1];
            if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
        }
        return [w, s, e, n];
    };
    const boxesIntersect = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    const rectTouchesPolygon = (poly) => {
        let ring = null;
        for (let r = 0; r < poly.length; r++) {
            ring = poly[r];
            for (let i = 0; i < ring.length; i++) if (inBox(ring[i][0], ring[i][1])) return true;
        }
        for (let c = 0; c < 4; c++) if (pointInPolygon(corners[c][0], corners[c][1], poly)) return true;
        for (let e = 0; e < 4; e++) {
            const a = corners[e], b = corners[(e + 1) % 4];
            for (let k = 0; k < ring.length; k++) {
                const p = ring[k], q = ring[(k + 1) % ring.length];
                if (segCross(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1])) return true;
            }
        }
        return false;
    };
    const g = feature && feature.geometry;
    if (!g) return false;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (let i = 0; i < polys.length; i++) {
        const poly = polys[i];
        if (!poly || !poly.length) continue;
        if (!boxesIntersect(box, ringBBox(poly[0]))) continue;
        if (rectTouchesPolygon(poly)) return true;
    }
    return false;
}
{
    const listeners = {};
    const stubEl = () => ({
        classList: { add() {}, remove() {}, toggle() {}, contains() { return true; } },
        style: {}, setAttribute() {}, getAttribute() { return null; }, addEventListener() {},
        appendChild() {}, getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
        options: [], textContent: '', innerHTML: ''
    });
    const sandbox = {
        console, setTimeout, clearTimeout, setInterval, clearInterval,
        performance: { now: () => Date.now() },
        fetch: () => Promise.reject(new Error('no network')), Image: function () { return {}; }, TextDecoder
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
    sandbox.requestAnimationFrame = cb => setTimeout(cb, 0);
    sandbox.cancelAnimationFrame = () => {};
    sandbox.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    sandbox.document = {
        documentElement: { lang: 'en', classList: { add() {}, remove() {} } },
        body: { classList: { add() {}, remove() {} } }, hidden: false,
        getElementById: () => stubEl(), createElement: () => stubEl(),
        querySelector: () => null, head: { appendChild() {} },
        addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
        dispatchEvent() {}, createEvent() { return { initCustomEvent() {} }; }
    };
    sandbox.addEventListener = (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); };
    vm.createContext(sandbox);
    vm.runInContext(read('js/d3.min.js'), sandbox);
    vm.runInContext(read('js/topojson-client.min.js'), sandbox);
    vm.runInContext(read('js/globe-country-picker.js'), sandbox);
    const gate = sandbox.DetectLabGlobeGate;
    assert.equal(typeof gate.getCountryFeature, 'function', 'the picker exposes real country geometry');
    const atlas = JSON.parse(read('data/countries-50m.json'));
    gate._test.G.world = sandbox.topojson.feature(atlas, atlas.objects.countries).features;
    const eu = gate._test.buildEurope(null);
    assert.equal(eu.length, 50, 'the picker universe is the 50 atlas countries');

    let recomputed = 0;
    catalogue.forEach(def => {
        const [[south, west], [north, east]] = def.bounds;
        const box = [west, south, east, north];
        const expected = eu.filter(entry =>
            rectTouchesFeature(box, gate.getCountryFeature(entry.iso))).map(entry => entry.iso);
        /* Array.from + sort: the picker list is a vm-realm array (deepEqual
           compares prototypes) and country order carries no meaning. */
        assert.deepEqual(Array.from(def.countries).sort(), Array.from(expected).sort(),
            def.id + ': stored countries are exactly the picker polygons its extent touches');
        recomputed++;
    });
    const byIso = eu.filter(entry => catalogue.some(d => d.countries.includes(entry.iso)))
        .map(entry => entry.iso + '=' + catalogue.filter(d => d.countries.includes(entry.iso)).length);
    const noCountry = catalogue.filter(d => d.countries.length === 0).map(d => d.id);
    assert.deepEqual(noCountry, [
        'premium.hist-america_usa_1875',
        'premium.hist-asia_pochva-1971',
        'premium.hist-asia_turkmenistan_pochva-1946',
        'premium.hist-asia_uzbekistan_tashkent_golodnaya-step-1910'
    ], 'only the United States and Central Asia maps meet no selectable country');
    assert.ok(byIso.includes('RU=164'), '164 maps intersect Russia (incl. the Asian sheets): ' + byIso.join(' '));
    console.log('  ✓ all 172 country lists recomputed from the atlas polygons (' + byIso.join(' ') + ')');
}

/* ── 3. the reader's generic coverage ──────────────────────────────────── */
{
    const pm = require('./js/historical-pmtiles.js');
    assert.equal(pm.ids().length, 177, 'founding archive + catalogue + Bonneblad + the four bukowina1856 raster sheets');
    assert.deepEqual(pm.countries('premium.hist-europe_moldova_topo-wwii-1km'),
        registry.get('premium.hist-europe_moldova_topo-wwii-1km').countries);
    assert.equal(pm.availableFor('premium.hist-america_usa_1875', ''), true, 'global view offers it');
    assert.equal(pm.availableFor('premium.hist-america_usa_1875', 'RU'), false, 'a locked country does not');
    assert.equal(pm.credit('premium.hist-america_usa_1875'), '', 'the credit line stays empty');
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', 'NL'), true, 'the Netherlands sees the Bonneblad');
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', 'DE'), true);
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', 'FR'), true);
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', 'BE'), true);
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', 'PL'), false, 'Poland does not intersect it');
    assert.equal(pm.availableFor('premium.hist-bonnebladen_allmaps', ''), true, 'the global view offers it too');
    assert.ok(pm.credit('premium.hist-bonnebladen_allmaps').indexOf('allmaps.org') !== -1,
        'the reader surfaces the Bonneblad attribution as the credit line');
    console.log('  ✓ the PMTiles reader answers coverage for the whole catalogue');
}

/* ── 4. the panel module against a fake DOM ────────────────────────────── */
function makeClassList() {
    const values = new Set();
    return {
        add(name) { values.add(name); },
        remove(name) { values.delete(name); },
        contains(name) { return values.has(name); },
        toggle(name, force) {
            const on = force === undefined ? !values.has(name) : !!force;
            if (on) values.add(name); else values.delete(name);
            return on;
        },
        _values: values
    };
}
{
    const section = { innerHTML: '', classList: makeClassList(), style: {} };
    const statusEl = { textContent: '', style: {} };
    const noMatches = { style: { display: 'none' } };
    const searchInput = {
        value: '', _handler: null,
        addEventListener(type, fn) { if (type === 'input') this._handler = fn; }
    };
    const toggles = new Map();
    const rowsById = new Map();
    let rowStubs = [];
    let headStubs = [];
    const document = {
        readyState: 'complete',
        documentElement: { lang: 'en' },
        addEventListener() {},
        getElementById(id) {
            if (id === 'histWorldMapsSection') return section;
            if (id === 'histWorldFilterStatus') return statusEl;
            if (id === 'histWorldNoMatches') return noMatches;
            if (id === 'histWorldSearch') return searchInput;
            if (rowsById.has(id)) return rowsById.get(id);
            if (toggles.has(id)) return toggles.get(id);
            return null;
        },
        querySelectorAll(selector) {
            if (selector === '.hist-world-map-row') return rowStubs;
            if (selector === '[data-region-heading]') return headStubs;
            return [];
        }
    };
    const mockWindow = { document, console, _dlMap: null };
    const sandbox = { window: mockWindow, document, console, setTimeout, clearTimeout };
    vm.createContext(sandbox);
    vm.runInContext(read('js/layer-registry.js'), sandbox);
    vm.runInContext(read('js/historical-world-maps.js'), sandbox);
    const api = mockWindow.DetectLabHistWorldMaps;
    assert.ok(api && api.MAPS.length === 172, 'the module snapshots the 171 catalogue definitions plus Bonneblad');

    /* Materialise the rows the renderer just wrote, the way a browser would. */
    const rowRe = /<div id="(histWorldRow_[^"]+)" class="hist-world-map-row[^"]*" data-map-id="([^"]+)" data-region="([^"]+)"[^>]*data-search="([^"]*)"/g;
    for (const m of section.innerHTML.matchAll(rowRe)) {
        const attrs = { 'data-map-id': m[2], 'data-region': m[3], 'data-search': m[4], 'data-preview-layer': m[2] };
        const row = {
            classList: makeClassList(), style: {}, attrs,
            getAttribute: n => (n in attrs ? attrs[n] : null),
            setAttribute: (n, v) => { attrs[n] = String(v); },
            hasAttribute: n => n in attrs
        };
        row.classList.add('hist-world-map-row');
        row.classList.add('dl-sublayer-row');
        rowStubs.push(row);
        rowsById.set(m[1], row);
    }
    for (const m of section.innerHTML.matchAll(/data-region-heading="([^"]+)"/g)) {
        const attrs = { 'data-region-heading': m[1] };
        headStubs.push({
            classList: makeClassList(), style: {}, attrs,
            getAttribute: n => (n in attrs ? attrs[n] : null),
            setAttribute: (n, v) => { attrs[n] = String(v); }
        });
    }
    for (const m of section.innerHTML.matchAll(/id="(histWorldToggle_[^"]+)"/g)) {
        if (!toggles.has(m[1])) toggles.set(m[1], { checked: false, type: 'checkbox' });
    }
    assert.equal(rowStubs.length, 172, '172 rows rendered (the Bonneblad sits in the Europe group)');
    assert.equal(headStubs.length, 27, '27 region headings');
    assert.equal(headStubs[0].getAttribute('data-region-heading'), 'america', 'first region is America');
    assert.ok(section.innerHTML.indexOf('id="histWorldSearch"') < section.innerHTML.indexOf('histWorldRow_'),
        'the search field sits above the rows');
    assert.equal(rowStubs.filter(r => r.getAttribute('data-region') === 'moscow').length, 113,
        'moscow_* and moskva_* merge into one Moscow region of 113 rows');
    assert.equal((section.innerHTML.match(/data-preview-layer="premium\.hist-/g) || []).length, 172,
        'every rendered row is tagged for its tile photo');
    assert.ok(section.innerHTML.indexOf('data-preview-layer="premium.hist-bonnebladen_allmaps"') !== -1,
        'the Bonneblad row carries its tile-photo tag');

    /* Search: name, slug and diacritic-free matching; headings follow. */
    api.applySearch('kerch');
    const kerchVisible = rowStubs.filter(r => !r.classList.contains('hist-world-search-hidden'))
        .map(r => r.getAttribute('data-map-id'));
    assert.deepEqual(kerchVisible.sort(), ['premium.hist-krym_kerch-okrest-1853', 'premium.hist-krym_rayon-kerchi']);
    const crimeaHead = headStubs.find(h => h.getAttribute('data-region-heading') === 'crimea');
    const americaHead = headStubs.find(h => h.getAttribute('data-region-heading') === 'america');
    assert.equal(crimeaHead.classList.contains('hist-world-search-hidden'), false, 'the matching region heading stays');
    assert.equal(americaHead.classList.contains('hist-world-search-hidden'), true, 'an emptied region heading hides');
    assert.equal(noMatches.style.display, 'none', 'matches exist, so no empty-search note');
    api.applySearch('centrala');   /* matches "Asia Centrală" without the diacritic */
    assert.equal(rowStubs.filter(r => !r.classList.contains('hist-world-search-hidden')).length, 4,
        'the four Central Asia maps match by their Romanian region label');
    api.applySearch('no-such-map-xyz');
    assert.equal(noMatches.style.display, 'block', 'the empty-search note shows');
    api.applySearch('');
    assert.equal(rowStubs.filter(r => r.classList.contains('hist-world-search-hidden')).length, 0, 'clearing the search restores all rows');

    /* Country filter: the stored lists, fail-closed for the empty ones. */
    assert.equal(api.filterForCountry('RU', null), 164);
    assert.equal(api.hasAvailableMaps(), true);
    const usaRow = rowStubs.find(r => r.getAttribute('data-map-id') === 'premium.hist-america_usa_1875');
    assert.equal(usaRow.classList.contains('country-layer-unavailable'), true,
        'the USA map hides under a locked Russia');
    assert.equal(usaRow.style.display, 'none');
    assert.equal(api.filterForCountry('PL', null), 3, 'Poland 1937, Königsberg and the Baltic RKKA sheet');
    assert.equal(api.filterForCountry(null, null), 172, 'the unlocked view offers everything, empty lists included');
    assert.equal(api.filterForCountry('NL', null), api.MAPS.filter(d => d.countries.indexOf('NL') !== -1).length,
        'the Netherlands filter counts every map that touches it, Bonneblad included');
    api.filterForCountry(null, null);
    assert.equal(usaRow.classList.contains('country-layer-unavailable'), false);

    /* Viewport pass with the module's own plain-bounds reading. */
    const visible = api.viewportPass({ west: 36, south: 55, east: 38, north: 56 });
    assert.ok(visible > 0, 'the Moscow view sees sheets');
    const depoRow = rowStubs.find(r => r.getAttribute('data-map-id') === 'premium.hist-moscow_1852-depo-kart');
    assert.equal(depoRow.classList.contains('viewport-layer-unavailable'), false, 'the Moscow sheet is in view');
    assert.equal(usaRow.classList.contains('viewport-layer-unavailable'), true, 'the USA sheet is not');

    /* Toggling delegates to the PMTiles reader; toggleAll(false) — the master
     * switch — only touches sheets that are actually on. */
    const calls = [];
    const onSet = new Set(['premium.hist-moscow_1852-depo-kart']);
    mockWindow.DetectLabHistPmtiles = {
        toggle(id, on) { calls.push([id, on]); if (on) onSet.add(id); else onSet.delete(id); },
        isOn: id => onSet.has(id),
        status: () => ({ opacity: 0.8 }),
        countries: id => (registry.get(id) ? registry.get(id).countries.slice() : [])
    };
    api.toggleMap('premium.hist-moscow_1852-depo-kart', true);
    toggles.get('histWorldToggle_moscow_1852-depo-kart').checked = true;
    api.toggleAll(false);
    assert.deepEqual(calls.filter(c => c[1] === false),
        [['premium.hist-moscow_1852-depo-kart', false]],
        'the master switch turns off only the sheet that was on');
    assert.equal(toggles.get('histWorldToggle_moscow_1852-depo-kart').checked, false, 'and unchecks its switch');
    assert.equal(calls.length, 2, 'no layer is instantiated just to be turned off');

    /* The info popup carries the title and region — never an attribution. */
    let info = null;
    mockWindow.showLayerInfo = (title, desc) => { info = [title, desc]; };
    api.showMapInfo('premium.hist-moscow_1852-depo-kart');
    assert.deepEqual(info, ['Moskva 1853 Fitingoff', 'Moscow region · 1853']);
    assert.ok(!/eto/i.test(info.join(' ')), 'the popup names no source');
    console.log('  ✓ grouped rendering, search, country/viewport filters, master switch, info popup');
}

/* ── 5. wiring: guard, map-app passes, row photos, tags ────────────────── */
{
    const subscriptions = read('js/subscriptions.js');
    assert.ok(subscriptions.includes("target.closest('#histWorldSearch')"),
        'the search field stays usable for free visitors (browsing the locked catalogue)');
    assert.ok(subscriptions.includes('DetectLabHistWorldMaps') && subscriptions.includes('_premiumToggleWrapped'),
        'one wrapped toggle guards all 172 rows');
    const mapApp = read('js/map-app.js');
    assert.ok(mapApp.includes('histWorldCatalog.viewportPass(mapBounds'), 'the viewport pass lends its row marking');
    assert.ok(mapApp.includes('histWorldMaps.filterForCountry(iso, countryExtent)'), 'the country pass calls the module');
    assert.ok(mapApp.includes('DetectLabHistWorldMaps.filterForCountry(null, null)'), 'leaving a country restores the catalogue');
    assert.ok(mapApp.includes('DetectLabHistWorldMaps.toggleAll(false)'), 'the master switch clears the catalogue');
    assert.ok(mapApp.includes("String(def.id).indexOf('premium.hist-') !== 0) return;") &&
        mapApp.includes("premiumMapCoverageBounds[key] = {") &&
        mapApp.includes('layerVar: def.ui && def.ui.var2d') &&
        mapApp.includes('pmtilesId: def.id'),
        'coverage rectangles register from the registry, keyed to each sheet\'s layer variable');
    assert.ok(read('js/vertical-opacity-control.js').includes("sliderId.replace('histWorldOpacity_', 'histWorldToggle_')"),
        'the map-side opacity mirror resolves the runtime switch pairs by pattern');
    assert.ok(read('js/layer-panel-rows.js').includes("querySelectorAll('[data-preview-layer]')"),
        'runtime rows are glass-tagged by their preview attribute');

    /* Row photos resolve for catalogue sheets through the reader. */
    const fakeDocument = {
        readyState: 'complete', getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {}
    };
    const sandboxWindow = { document: fakeDocument };
    const sandbox = { window: sandboxWindow, document: fakeDocument, console, setTimeout, clearTimeout, Image: function () {} };
    vm.createContext(sandbox);
    vm.runInContext(read('js/layer-registry.js'), sandbox);
    vm.runInContext(read('js/historical-pmtiles.js'), sandbox);
    vm.runInContext(read('js/layer-panel-rows.js'), sandbox);
    const panelRows = sandboxWindow.DetectLabPanelRows;
    ['premium.hist-america_usa_1875', 'premium.hist-moscow_1852-depo-kart', 'premium.hist-europe_poland_1937',
        'premium.hist-bonnebladen_allmaps']
        .forEach(id => {
            const candidates = panelRows.urlsFor(id);
            assert.equal(candidates.length, 9, id + ': nine reader candidates around the extent centre');
            assert.ok(candidates.every(c => typeof c === 'function' && c.key.indexOf('dl-histpm:' + id + '/') === 0),
                id + ': candidates read this archive');
        });
    /* …and no hand-written tagged row was added for them. */
    assert.equal([...html.matchAll(/data-preview-layer="/g)].length, 34,
        'index.html keeps its 30 hand-written preview rows plus the four bukowina1856 raster rows; the 171 are runtime rows');

    const mountAt = html.indexOf('id="histWorldMapsSection"');
    const groupStart = html.indexOf('id="histPremiumSubLayers"');
    const groupEnd = html.indexOf('<!-- /histPremiumSubLayers -->');
    assert.ok(mountAt > groupStart && mountAt < groupEnd, 'the catalogue mounts inside the premium historical group');
    assert.ok(mountAt < html.indexOf('id="histEuMapsSection"'), '…before the flat CENAGIS catalogue');
    const at = name => html.indexOf('src="' + name);   /* script tags, not comment mentions */
    assert.ok(at('js/layer-registry.js') < at('js/historical-pmtiles.js') &&
        at('js/historical-pmtiles.js') < at('js/historical-world-maps.js') &&
        at('js/historical-world-maps.js') < at('js/layer-panel-rows.js'),
        'script order: registry → reader → catalogue → row chrome');
    ['js/layer-registry.js', 'js/map-app.js', 'js/historical-pmtiles.js', 'js/historical-world-maps.js',
        'js/layer-panel-rows.js', 'js/vertical-opacity-control.js', 'js/subscriptions.js', 'css/styles.css']
        .forEach(file => {
            const tag = file === 'css/styles.css' ? '20261228-vertical-sliders'
                : (file === 'js/layer-registry.js') ? '20261226-bukowina1856-premium'
                : (file === 'js/vertical-opacity-control.js') ? '20261228-vertical-sliders'
                : (file === 'js/map-app.js' || file === 'js/subscriptions.js') ? '20261226-bukowina1856-premium'
                : (file === 'js/historical-pmtiles.js') ? '20261226-bukowina1856-premium' : NEW_TAG;
            assert.ok(html.includes(file + '?v=' + tag), 'index.html tags ' + file);
            assert.ok(sw.includes("'" + file + '?v=' + tag + "'"), 'sw.js precaches ' + file);
        });
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 488, 'the service-worker shell is bumped (v' + cache + ')');
    console.log('  ✓ premium guard, map-app passes, row photos, script order and cache tags');
}

console.log('\nAll historical-world catalogue checks passed.');
