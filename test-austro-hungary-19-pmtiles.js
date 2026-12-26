#!/usr/bin/env node
'use strict';
/* „Austro-Ungaria sec XIX” — a historical map kept as ONE PMTiles archive.
 *
 * What this suite pins:
 *   1. the row (index.html): inside the premium „Hărți istorice” group, right
 *      after the other Austro-Hungarian sheet, never the last card; its ids,
 *      its translated title key, its credit;
 *   2. the registry definition: a new id of its own (the Galicia–Bucovina
 *      strip of 1861–1864 is a different map and stays untouched), the
 *      archive URL, the credit, `proxy: 'never'`, and a `pmtiles://` tile
 *      template for the 3D view;
 *   3. the translations: the title in every menu language (and the legacy
 *      Russian pack), identical to the registry's own title table;
 *   4. the country coverage: the curated list of the module, mirrored by
 *      LAYER_COUNTRIES in js/map-app.js — never the archive's bounding box;
 *   5. the module (js/historical-pmtiles.js) against a stub archive: the
 *      header drives the zoom window, a missing tile is transparent, an
 *      unloaded tile is aborted, a broken archive reaches the status line and
 *      is not hammered;
 *   6. the row photo loader painting a row from a reader candidate;
 *   7. the export route (js/terrain-export.js) for the new kind;
 *   8. low-zoom activation: out-of-range tiles composite at the map zoom
 *      (the registry plan + patched tile layers + the PMTiles compositor),
 *      never Leaflet's 4^gap native enumeration (the Königsberg freeze).
 *
 * No network, no browser, no npm dependencies.
 * Usage: node test-austro-hungary-19-pmtiles.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = __dirname;
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ID = 'premium.austro-hungary-19';
const ARCHIVE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti/austro_hungarian_maps_geo.pmtiles';
const CREDIT = '© Library of Congress, Geography and Map Division — Spezialkarte der österreichisch-ungarischen Monarchie (1:75 000)';
const TITLE_RO = 'Austro-Ungaria sec XIX';
const COUNTRIES = ['AT', 'BA', 'HR', 'CZ', 'HU', 'IT', 'MD', 'ME', 'PL', 'RO', 'RS', 'SK', 'SI', 'UA'];
const TAG = '20261223-hist-world-maps'; /* re-tagged by v488 (historical-world catalogue); translations.js kept its v486 tag */
const TAG_TRANSLATIONS = '20261226-bukowina1856-premium';  // re-tagged by v534 (bukowina1856 premium)  // re-tagged by v507 (exclusion D strings)
const UI_LANGS = ['en', 'ro', 'de', 'fr', 'it', 'es', 'pl', 'uk', 'hu', 'cs', 'sk', 'nl', 'bg', 'el', 'pt', 'da', 'sv', 'no', 'fi', 'et', 'lv', 'lt', 'hr', 'sr', 'sl'];
const BOX = [10.33, 40.25, 28.02, 53.00];            /* west, south, east, north */

const html = read('index.html');
const sw = read('sw.js');
const registrySource = read('js/layer-registry.js');
const moduleSource = read('js/historical-pmtiles.js');
const rowsSource = read('js/layer-panel-rows.js');
const mapApp = read('js/map-app.js');
const translationsSource = read('js/translations.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function settle(times = 4) { for (let i = 0; i < times; i++) await tick(); }

console.log('[Test] Austro-Ungaria sec XIX — PMTiles historical map...');

/* ── 1. the row ─────────────────────────────────────────────────────────── */
{
    const flat = html.replace(/\n\s*/g, ' ');
    const row = /<div id="austrohu19Row" data-preview-layer="premium\.austro-hungary-19">([\s\S]*?)<\/div>\s*<!-- Charta Principatelor 1864/.exec(html);
    assert(row, 'the row #austrohu19Row exists, right before the bukowina1856 rows');
    const body = row[1];
    assert.match(body, /<span class="t" data-key="layer_austrohu19">Austro-Ungaria sec XIX<\/span>/,
        'the row shows the title the user asked for, under its own translation key');
    assert.match(body, /<input type="checkbox" id="austrohu19MapToggle" onchange="toggleAustrohu19Map\(this\.checked\)">/,
        'the switch calls the row\'s own toggle');
    assert.match(body, /id="austrohu19MapOpacitySlider"[\s\S]{0,120}oninput="setAustrohu19MapOpacity\(this\.value\)"/,
        'the slider calls the row\'s own opacity setter');
    assert.match(body, /<span class="pct" id="austrohu19MapPct">80%<\/span>/, 'the opacity label starts at 80%');
    assert.match(body, /id="austrohu19MapStatus"[^>]*role="status"/, 'the row has a status line for the archive');
    assert.ok(body.includes(CREDIT), 'the info button carries the Library of Congress credit');
    assert.ok(body.includes("window.DetectLabHistPmtiles.title('premium.austro-hungary-19')"),
        'the info popup takes its title from the registry, in the page language');

    /* The premium gate: every control of the row sits inside the premium
     * parent row (js/subscriptions.js blocks them for free users). */
    const stack = [];
    let inside = null;
    const tags = /<(\/?)([\w-]+)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
    for (const m of html.matchAll(tags)) {
        const [, closing, tag, rawAttrs] = m;
        if (closing) {
            const at = stack.map(el => el.tag).lastIndexOf(tag);
            if (at >= 0) stack.length = at;
            continue;
        }
        const attrs = {};
        for (const a of rawAttrs.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = a[2] ?? a[3];
        const el = { tag, attrs };
        if (attrs.id === 'austrohu19Row') {
            inside = stack.slice();
            break;
        }
        if (!/^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(tag)) stack.push(el);
    }
    assert(inside, 'the row is found in the markup');
    assert(inside.some(el => el.attrs.id === 'histPremiumSubLayers'), 'the row is a sublayer of the premium historical group');
    assert(inside.some(el => el.attrs['data-category'] === 'premium' && /transp-layer-row/.test(el.attrs.class || '')),
        'the row is inside the premium parent row, so the subscription gate covers it');

    const subStart = html.indexOf('id="histPremiumSubLayers"');
    const subEnd = html.indexOf('/histPremiumSubLayers');
    const sub = html.slice(subStart, subEnd);
    assert.ok(sub.indexOf('id="austrohu19Row"') > sub.indexOf('id="austrohuRow"'), 'the new row comes after the 1861–1864 sheet');
    assert.ok(/id="\w+Row"/.test(sub.slice(sub.indexOf('id="austrohu19Row"') + 1)),
        'the new row is not the last card of the accordion');

    const at = name => html.indexOf(name);
    assert.ok(at('js/layer-registry.js') < at('js/vendor/pmtiles.js') && at('js/vendor/pmtiles.js') < at('js/historical-pmtiles.js') &&
        at('js/historical-pmtiles.js') < at('js/layer-panel-rows.js'),
        'the module loads after the registry and the pmtiles library, before the row chrome');
    assert.ok(flat.includes('js/historical-pmtiles.js?v=20261226-bukowina1856-premium'), 'index.html loads the module, versioned');
    ['js/historical-pmtiles.js', 'js/layer-registry.js', 'js/map-app.js', 'js/layer-panel-rows.js',
        'js/vertical-opacity-control.js', 'js/subscriptions.js'].forEach(file => {
        const tag = file === 'js/historical-pmtiles.js' ? '20261226-bukowina1856-premium'
            : (file === 'js/layer-registry.js') ? '20261226-bukowina1856-premium'
                : (file === 'js/map-app.js' || file === 'js/subscriptions.js' || file === 'js/vertical-opacity-control.js') ? '20261226-bukowina1856-premium' : TAG;
        assert.ok(flat.includes(file + '?v=' + tag), 'index.html re-tags ' + file);
        assert.ok(sw.includes("'" + file + '?v=' + tag + "'"), 'sw.js precaches the re-tagged ' + file);
    });
    /* The premium gate, second line: a programmatic call (the map-side opacity
     * mirror switches a layer on by dispatching `change` on its checkbox)
     * must not turn a premium map on for a free user. */
    assert.ok(read('js/subscriptions.js').includes("'toggleAustrohu19Map'"),
        'subscriptions.js wraps the row switch (premium-only ON)');
    assert.ok(read('js/vertical-opacity-control.js').includes("austrohu19MapOpacitySlider: 'austrohu19MapToggle'"),
        'the map-side opacity mirror is wired to the row switch');
    assert.ok(flat.includes('js/translations.js?v=' + TAG_TRANSLATIONS) && sw.includes("'js/translations.js?v=" + TAG_TRANSLATIONS + "'"),
        'translations.js carries the current release tag (v507 report overlap)');
    assert.ok(flat.includes('js/terrain-export.js?v=5') && sw.includes("'js/terrain-export.js?v=5'"),
        'the export module is re-tagged and precached');
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 486, 'the service-worker shell is bumped (v' + cache + ')');
    console.log('  ✓ the row, its gate, the script order and the cache-busting tags');
}

/* ── 2. the registry definition ─────────────────────────────────────────── */
const registry = require('./js/layer-registry.js');
{
    const def = registry.get(ID);
    assert(def, 'the registry knows the map');
    assert.equal(def.group, 'hist-premium');
    assert.equal(def.kind, 'pmtiles');
    assert.equal(def.z, 668);
    assert.equal(def.url, ARCHIVE);
    assert.equal(def.attribution, CREDIT);
    assert.equal(def.proxy, 'never', 'a 10 GB archive is never fetched through the tile proxy');
    assert.equal(def.tileSize, 256);
    assert.equal(def.minZoom, 0);
    assert.equal(def.maxZoom, 20);
    assert.equal(def.maxNativeZoom, 14);
    assert.equal(def.opacity, 0.8);
    assert.deepEqual(def.bounds, [[BOX[1], BOX[0]], [BOX[3], BOX[2]]]);
    assert.deepEqual(def.ui, {
        toggle: 'austrohu19MapToggle', slider: 'austrohu19MapOpacitySlider', pct: 'austrohu19MapPct',
        status: 'austrohu19MapStatus', fn: 'toggleAustrohu19Map', opacityFn: 'setAustrohu19MapOpacity',
        var2d: '_austrohu19MapLayer', parent: 'histPremiumToggle'
    });
    assert.deepEqual([...UI_LANGS, 'ru', 'sq'].sort(), Object.keys(def.title).sort(), 'the registry title is translated everywhere');
    assert.equal(def.title.ro, TITLE_RO);
    assert.equal(def.title.en, 'Austria-Hungary, 19th century');

    const template = 'pmtiles://' + ARCHIVE + '/{z}/{x}/{y}';
    assert.equal(registry.directTemplate(def), template);
    assert.deepEqual(registry.map3dTiles(def, {}), [template]);
    assert.deepEqual(registry.map3dTiles(def, { proxyHosts: ['dacboefvooxgsngxkavx.supabase.co'] }), [template],
        'a healed host never sends the archive through the proxy');
    const source = registry.rasterSource(def, {});
    assert.equal(source.type, 'raster');
    assert.deepEqual(source.tiles, [template]);
    assert.equal(source.tileSize, 256);
    assert.deepEqual(source.bounds, BOX);
    assert.equal(source.minzoom, 0);
    assert.equal(source.maxzoom, 14);

    /* The other Austro-Hungarian row is a different map and is untouched. */
    const other = registry.get('premium.austro-hungarian');
    assert.equal(other.kind, 'xyz');
    assert.equal(other.z, 642);
    assert.match(other.url, /r2\.dev\/Galitzien_and_Bukovina-1861-1864/);
    assert.equal(other.ui.toggle, 'austrohuMapToggle');
    assert.equal(other.title.ro, 'Harta Austro-Ungară (1869–1912)');
    console.log('  ✓ the registry definition, its pmtiles:// template and the untouched 1861–1864 sheet');
}

/* ── 3. the translations ────────────────────────────────────────────────── */
function parseTranslations(src) {
    const start = src.indexOf('const translations = {');
    const open = src.indexOf('{', start);
    let depth = 0, quote = null, esc = false, inLine = false, inBlock = false, end = -1;
    for (let i = open; i < src.length; i++) {
        const ch = src[i], next = src[i + 1];
        if (inLine) { if (ch === '\n') inLine = false; continue; }
        if (inBlock) { if (ch === '*' && next === '/') { inBlock = false; i++; } continue; }
        if (quote) { if (esc) { esc = false; continue; } if (ch === '\\') { esc = true; continue; } if (ch === quote) quote = null; continue; }
        if (ch === '/' && next === '/') { inLine = true; i++; continue; }
        if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    const sandbox = {};
    vm.runInNewContext('translations = ' + src.slice(open, end) + ';', sandbox);
    return sandbox.translations;
}
const translations = parseTranslations(translationsSource);
{
    const def = registry.get(ID);
    [...UI_LANGS, 'ru'].forEach(lang => {
        const dict = translations[lang];
        assert(dict, lang + ': dictionary exists');
        assert.equal(dict.layer_austrohu19, def.title[lang], lang + ': the row title is translated');
        assert.ok(dict.layer_austrohu19 && dict.layer_austrohu19.trim().length > 5, lang + ': the title is not empty');
        ['hist_pmtiles_loading', 'hist_pmtiles_error'].forEach(key => {
            assert.ok(dict[key] && dict[key].trim().length > 3, lang + ': ' + key + ' is translated');
        });
    });
    assert.equal(translations.ro.layer_austrohu19, TITLE_RO);
    assert.equal(translations.ro.layer_austrohu, 'Harta Austro-Ungară (1861–1864)', 'the old row keeps its own title');
    const titles = new Set([...UI_LANGS, 'ru'].map(lang => translations[lang].layer_austrohu19));
    assert.ok(titles.size >= 20, 'the title is really translated, not copied everywhere (' + titles.size + ' distinct)');
    ['en', 'ro'].forEach(lang => {
        const json = JSON.parse(read('tools/' + lang + '.json'));
        assert.equal(json.layer_austrohu19, translations[lang].layer_austrohu19, 'tools/' + lang + '.json carries the title');
    });
    console.log('  ✓ the title and the status line in all 25 menu languages + the Russian pack');
}

/* ── 4. the country coverage ────────────────────────────────────────────── */
{
    const module = require('./js/historical-pmtiles.js');
    /* ids() is registry-aware since v488: the founding archive first, then
     * every other PMTiles definition (the 171-archive historical-world
     * catalogue, pinned in test-historical-world-maps.js). */
    assert.equal(module.ids()[0], ID);
    assert.equal(module.ids().length, 177, 'the founding archive plus the 171 catalogue archives plus Bonneblad plus the four bukowina1856 raster sheets');
    assert.ok(module.ids().includes('premium.hist-moscow_1852-depo-kart'));
    assert.deepEqual(module.countries('premium.hist-moscow_1852-depo-kart'), ['RU'],
        'a catalogue map answers with its registry country list');
    assert.equal(module.availableFor('premium.hist-america_usa_1875', 'RU'), false,
        'a map with no picker country is not offered under a locked country');
    assert.equal(module.availableFor('premium.hist-america_usa_1875', ''), true,
        '…but the global view still offers it');
    assert.deepEqual(module.countries(ID), COUNTRIES);
    assert.notEqual(module.countries(ID), module.COVERAGE[ID], 'the list is handed out as a copy');
    COUNTRIES.forEach(iso => assert.equal(module.availableFor(ID, iso), true, iso + ' is covered'));
    ['DE', 'BG', 'GR', 'TR', 'FR', 'RU', 'US', 'AL', 'MK', 'BY'].forEach(iso =>
        assert.equal(module.availableFor(ID, iso), false, iso + ' is not covered (the bounding box grazes it)'));
    assert.equal(module.availableFor(ID, ''), true, 'the global view offers every map');
    assert.equal(module.availableFor(ID, 'ALL'), true);

    const list = /premium_austrohu19:\s*\[([^\]]+)\]/.exec(mapApp);
    assert(list, 'LAYER_COUNTRIES names the row');
    const mirrored = list[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
    assert.deepEqual(mirrored, module.COVERAGE[ID], 'the country filter mirrors the module\'s curated list');
    assert.match(mapApp, /\{\s*key: 'austrohu19', toggle: 'austrohu19MapToggle', row: 'austrohu19Row'\s*\}/,
        'the row takes part in the viewport filter');
    assert.match(mapApp, /\{\s*id: 'austrohu19MapToggle', fnName: 'toggleAustrohu19Map'\s*\}/,
        'the master switch turns the row off with the others');
    const coverage = /austrohu19:\s*\{([\s\S]*?)\n\s*\},/.exec(mapApp);
    assert(coverage, 'premiumMapCoverageBounds knows the row');
    assert.match(coverage[1], /bounds:\s*\[\[40\.25,\s*10\.33\],\s*\[53\.00,\s*28\.02\]\]/);
    assert.match(coverage[1], /layerVar: '_austrohu19MapLayer'/);
    assert.match(coverage[1], /pmtilesId: 'premium\.austro-hungary-19'/);
    console.log('  ✓ the curated coverage (14 countries), mirrored by the country filter');
}

/* ── the coverage rectangle stays hidden: the archive range is extended ── */
{
    const start = mapApp.indexOf('window.updatePremiumMapCoverageVisibility = function() {');
    const end = mapApp.indexOf('// Listen for zoom changes', start);
    assert(start > 0 && end > start, 'the coverage function is found');
    const bounds = { austrohu19: { bounds: [[40.25, 10.33], [53, 28.02]], label: TITLE_RO, layerVar: '_austrohu19MapLayer', pmtilesId: ID } };
    const shown = new Set();
    const polygons = { austrohu19: { addTo: target => { assert.equal(target, map); shown.add(polygons.austrohu19); } } };
    const layer = {};
    let zoom = 7;
    let header = { minzoom: 8, maxzoom: 14 };
    const map = {
        getZoom: () => zoom,
        hasLayer: l => shown.has(l),
        removeLayer: l => shown.delete(l)
    };
    const win = { _austrohu19MapLayer: layer, DetectLabHistPmtiles: { status: () => ({ header }) } };
    /* The slice only defines the function on `window` (as the page does);
     * the stub map stands in for the page's Leaflet map. */
    const define = new Function('window', 'map', 'premiumMapCoverageBounds', 'premiumMapCoveragePolygons', mapApp.slice(start, end));
    define(win, map, bounds, polygons);
    const refresh = () => win.updatePremiumMapCoverageVisibility();
    const visible = () => shown.has(polygons.austrohu19);

    shown.add(layer);
    refresh();
    assert.equal(visible(), false, 'below the archive\'s first level the tiles show, scaled down — no rectangle');
    zoom = 8; refresh();
    assert.equal(visible(), false, 'at the archive\'s own first level the tiles are there');
    zoom = 15; refresh();
    assert.equal(visible(), false, 'above it Leaflet over-zooms the deepest tiles');
    header = null; zoom = 3; refresh();
    assert.equal(visible(), false, 'before the header is read nothing is claimed');
    header = { minzoom: 0, maxzoom: 14 }; refresh();
    assert.equal(visible(), false, 'an archive with tiles from z0 never needs the rectangle');
    shown.delete(layer); header = { minzoom: 8, maxzoom: 14 }; zoom = 5; refresh();
    assert.equal(visible(), false, 'the rectangle is only for a layer that is on the map');
    console.log('  ✓ no coverage rectangle at any zoom: the archive range is extended, not marked');
}

/* ── 5. the module against a stub archive ───────────────────────────────── */
function makeSandbox(options) {
    options = options || {};
    const calls = { header: 0, zxy: [], objectUrls: 0, revoked: [] };
    const header = options.header || {
        minZoom: 0, maxZoom: 14, tileType: 3, numTileEntries: 516671,
        minLon: BOX[0], minLat: BOX[1], maxLon: BOX[2], maxLat: BOX[3]
    };
    function PMTiles(url) { this.url = url; calls.url = url; }
    PMTiles.prototype.getHeader = function () {
        calls.header++;
        return options.headerError ? Promise.reject(options.headerError) : Promise.resolve(header);
    };
    PMTiles.prototype.getZxy = function (z, x, y, signal) {
        calls.zxy.push({ z, x, y, signal });
        if (options.zxy) return options.zxy(z, x, y, signal);
        if (options.missing && options.missing.has(z + '/' + x + '/' + y)) return Promise.resolve(undefined);
        return Promise.resolve({ data: new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9]).buffer });
    };

    function makeImg() {
        const img = { alt: '', onload: null, onerror: null, _src: '' };
        Object.defineProperty(img, 'src', {
            get() { return img._src; },
            set(value) {
                img._src = value;
                setTimeout(() => {
                    if (String(value).indexOf('broken') === 0) { if (img.onerror) img.onerror(); }
                    else if (img.onload) img.onload();
                }, 0);
            }
        });
        return img;
    }

    const elements = new Map();
    const element = (id, value) => { const el = Object.assign({ id }, value); elements.set(id, el); return el; };
    element('histPremiumToggle', { checked: false });
    element('austrohu19MapToggle', { checked: false });
    element('austrohu19MapOpacitySlider', { value: '80' });
    element('austrohu19MapPct', { textContent: '80%' });
    element('austrohu19MapStatus', { textContent: '', hidden: true });

    function makeCanvas() {
        const canvas = { width: 0, height: 0, _draws: [], style: {} };
        canvas.getContext = kind => {
            assert.equal(kind, '2d');
            return { drawImage: (...args) => canvas._draws.push(args) };
        };
        return canvas;
    }

    const document = {
        createElement: tag => {
            if (tag === 'canvas') return makeCanvas();
            assert.equal(tag, 'img');
            return makeImg();
        },
        getElementById: id => elements.get(id) || null
    };

    const L = {
        latLngBounds(a, b) {
            const pts = b === undefined ? a : [a, b];
            const sw = { lat: Math.min(pts[0][0], pts[1][0]), lng: Math.min(pts[0][1], pts[1][1]) };
            const ne = { lat: Math.max(pts[0][0], pts[1][0]), lng: Math.max(pts[0][1], pts[1][1]) };
            return {
                _sw: sw, _ne: ne,
                isValid: () => true,
                getSouthWest: () => sw,
                getNorthEast: () => ne,
                equals: other => !!other && other._sw.lat === sw.lat && other._sw.lng === sw.lng &&
                    other._ne.lat === ne.lat && other._ne.lng === ne.lng
            };
        },
        gridLayer(layerOptions) {
            return {
                options: Object.assign({}, layerOptions),
                handlers: {},
                redraws: 0,
                on(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); return this; },
                fire(type, event) { (this.handlers[type] || []).forEach(fn => fn(event)); },
                addTo(map) { map.layers.add(this); return this; },
                setOpacity(value) { this.options.opacity = value; },
                redraw() { this.redraws++; },
                getTileSize() { return { x: this.options.tileSize, y: this.options.tileSize }; }
            };
        }
    };

    const map = {
        layers: new Set(),
        panes: {},
        hasLayer: l => map.layers.has(l),
        removeLayer: l => map.layers.delete(l),
        createPane: name => { map.panes[name] = { style: {} }; return map.panes[name]; },
        getPane: name => map.panes[name] || null
    };

    const parentCalls = [];
    const coverageCalls = [];
    const win = {
        document, L, map,
        pmtiles: { PMTiles },
        _dlMap: map,
        Blob, AbortController, setTimeout, clearTimeout,
        URL: {
            createObjectURL: () => 'blob:' + (++calls.objectUrls),
            revokeObjectURL: url => calls.revoked.push(url)
        },
        toggleHistPremiumLayer: on => { parentCalls.push(on); elements.get('histPremiumToggle').checked = !!on; },
        updatePremiumMapCoverageVisibility: () => { coverageCalls.push(map.layers.size); }
    };
    if (options.translate) win._t = options.translate;
    win.window = win;
    vm.createContext(win);
    vm.runInContext(registrySource, win, { filename: 'js/layer-registry.js' });
    vm.runInContext(moduleSource, win, { filename: 'js/historical-pmtiles.js' });
    return { api: win.DetectLabHistPmtiles, win, calls, elements, map, parentCalls, coverageCalls };
}

(async function () {
    /* Header and tiles. */
    {
        const { api, calls } = makeSandbox({ missing: new Set(['13/4529/2958']) });
        assert.equal(api.VERSION, '2026-12-22-austro-hungary-19-v1');
        const h = await api.header(ID);
        assert.equal(h.maxZoom, 14);
        assert.equal(calls.url, ARCHIVE, 'the archive is the registry URL');
        await api.header(ID);
        assert.equal(calls.header, 1, 'the header is read once');
        const found = await api.tile(ID, 13, 4529, 2957);
        assert.equal(found.mime, 'image/jpeg', 'the Blob is typed from the header (JPEG)');
        assert.ok(found.blob instanceof Blob && found.blob.size === 4);
        assert.equal(calls.zxy.length, 1);
        assert.equal(calls.zxy[0].z, 13);
        assert.equal(await api.tile(ID, 13, 4529, 2958), null, 'a tile the archive does not have is not an error');
        assert.equal(await api.tile(ID, 15, 4529, 2957), null, 'above the archive\'s deepest level nothing is asked for');
        assert.equal(calls.zxy.length, 2, 'and no request was made for it');
        assert.equal(await api.tile(ID, 3, 0, 0), null, 'a tile outside the archive\'s extent is not asked for');
        assert.equal(calls.zxy.length, 2);
        const aborted = new AbortController();
        aborted.abort();
        assert.equal(await api.tile(ID, 13, 4529, 2957, { signal: aborted.signal }), null, 'an aborted request reads nothing');
        assert.equal(calls.zxy.length, 2);
        const status = api.status(ID);
        assert.equal(status.ready, true);
        /* The module runs in its own vm realm, so compare plain JSON. */
        assert.deepEqual(JSON.parse(JSON.stringify(status.header)),
            { minzoom: 0, maxzoom: 14, bounds: BOX, tileType: 3, mime: 'image/jpeg', tiles: 516671 });
        console.log('  ✓ the header drives the zoom range, the extent and the image type');
    }

    /* A vector archive is refused with a reason. */
    {
        const { api } = makeSandbox({ header: { minZoom: 0, maxZoom: 14, tileType: 1 } });
        await assert.rejects(api.header(ID), /vector tiles/);
    }

    /* The 2D layer. */
    {
        const { api, win, map, elements, calls, parentCalls, coverageCalls } = makeSandbox();
        assert.equal(typeof win.toggleAustrohu19Map, 'function', 'the row\'s toggle is installed');
        assert.equal(typeof win.setAustrohu19MapOpacity, 'function', 'the row\'s opacity setter is installed');
        const layer = api.leafletLayer(ID, map);
        assert.equal(layer, api.leafletLayer(ID, map), 'the layer is created once');
        const pane = map.panes[api.paneName(ID)];
        assert.equal(pane.style.zIndex, '668');
        assert.equal(pane.style.pointerEvents, 'none');
        assert.equal(win._austrohu19MapLayer, layer, 'the coverage logic finds the layer under its registry name');
        assert.equal(layer.options.dlDefId, ID, 'the mirror and the shift tool find the definition');
        assert.equal(layer.options.attribution, CREDIT);
        assert.equal(layer.options.pane, api.paneName(ID));
        assert.equal(layer.options.tileSize, 256);
        assert.equal(layer.options.minZoom, 0);
        assert.equal(layer.options.minNativeZoom, 0);
        assert.equal(layer.options.maxZoom, 20);
        assert.equal(layer.options.maxNativeZoom, 14);
        assert.equal(layer.options.opacity, 0.8);
        assert.deepEqual([layer.options.bounds.getSouthWest().lat, layer.options.bounds.getSouthWest().lng], [40.25, 10.33]);

        /* A real tile: the archive's bytes through an object URL. */
        const done = [];
        const img = layer.createTile({ z: 13, x: 4529, y: 2957 }, (error, tile) => done.push([error, tile]));
        assert.equal(done.length, 0, 'the tile is not ready when createTile returns');
        await settle();
        assert.equal(done.length, 1);
        assert.equal(done[0][0], null);
        assert.equal(done[0][1], img);
        assert.match(img.src, /^blob:/);
        assert.equal(api.status(ID).tiles.loaded, 1);
        await settle();
        assert.deepEqual(calls.revoked, [img.src], 'the object URL is released once the image has loaded');

        /* A tile the archive does not have: a transparent pixel, never an error. */
        const blank = [];
        const missing = makeSandbox({ missing: new Set(['13/4529/2958']) });
        const blankImg = missing.api.leafletLayer(ID, missing.map).createTile({ z: 13, x: 4529, y: 2958 }, (error, tile) => blank.push([error, tile]));
        await settle();
        assert.equal(blank.length, 1);
        assert.equal(blank[0][0], null);
        assert.match(blankImg.src, /^data:image\/gif/);
        assert.equal(missing.api.status(ID).tiles.missing, 1);
        assert.equal(missing.elements.get('austrohu19MapStatus').hidden, true, 'a ragged edge is not an error');

        /* An unloaded tile is aborted and never completed. */
        let release;
        const pending = makeSandbox({ zxy: () => new Promise(resolve => { release = resolve; }) });
        const pendingLayer = pending.api.leafletLayer(ID, pending.map);
        const never = [];
        const pendingImg = pendingLayer.createTile({ z: 13, x: 4529, y: 2957 }, error => never.push(error));
        await settle();
        assert.equal(pending.calls.zxy.length, 1);
        const signal = pending.calls.zxy[0].signal;
        assert.ok(signal && typeof signal.aborted === 'boolean', 'the request carries an abort signal');
        assert.equal(signal.aborted, false);
        pendingLayer.fire('tileunload', { tile: pendingImg, coords: { z: 13, x: 4529, y: 2957 } });
        assert.equal(signal.aborted, true, 'unloading the tile aborts its request');
        release({ data: new Uint8Array([1]).buffer });
        await settle();
        assert.deepEqual(never, [], 'an unloaded tile never calls back');

        /* The archive itself fails: the tile fails and the row says why. */
        const broken = makeSandbox({ zxy: () => Promise.reject(new Error('Failed to fetch')) });
        broken.win._t = key => key === 'hist_pmtiles_error' ? 'Arhiva PMTiles nu poate fi citită: ' : key;
        const brokenLayer = broken.api.leafletLayer(ID, broken.map);
        const failures = [];
        brokenLayer.createTile({ z: 13, x: 4529, y: 2957 }, error => failures.push(error));
        await settle();
        assert.equal(failures.length, 1);
        assert.match(failures[0].message, /Failed to fetch/);
        const line = broken.elements.get('austrohu19MapStatus');
        assert.equal(line.hidden, false);
        assert.equal(line.textContent, 'Arhiva PMTiles nu poate fi citită: Failed to fetch');
        assert.equal(broken.api.status(ID).tiles.failed, 1);
        assert.equal(broken.api.status(ID).error, 'Failed to fetch');

        /* Toggle: the parent group is switched on with the row. */
        api.toggle(ID, true);
        assert.equal(elements.get('austrohu19MapToggle').checked, true);
        assert.equal(elements.get('histPremiumToggle').checked, true);
        assert.deepEqual(parentCalls, [true]);
        assert.equal(api.isOn(ID), true);
        assert.ok(map.hasLayer(layer));
        assert.equal(elements.get('austrohu19MapStatus').hidden, false, 'the status line shows while the archive is read');
        /* No page dictionary in this sandbox: the app's default language. */
        assert.equal(elements.get('austrohu19MapStatus').textContent, 'Se citește arhiva PMTiles…');
        await settle();
        assert.equal(elements.get('austrohu19MapStatus').hidden, true);
        assert.equal(elements.get('austrohu19MapStatus').textContent, '');
        assert.ok(coverageCalls.length >= 2, 'the coverage rectangle is refreshed when the layer and its header are in');
        api.toggle(ID, false);
        assert.equal(elements.get('austrohu19MapToggle').checked, false);
        assert.equal(api.isOn(ID), false);
        assert.equal(map.hasLayer(layer), false);

        /* Opacity. */
        api.setOpacity(ID, 35);
        assert.equal(layer.options.opacity, 0.35);
        assert.equal(elements.get('austrohu19MapPct').textContent, '35%');
        assert.equal(elements.get('austrohu19MapOpacitySlider').value, '35');
        api.setOpacity(ID, 250);
        assert.equal(layer.options.opacity, 1);
        api.setOpacity(ID, 'abc');
        assert.equal(layer.options.opacity, 1, 'a value that is not a number changes nothing');
        assert.equal(layer.redraws, 0, 'a header that agrees with the registry redraws nothing');
        console.log('  ✓ the 2D layer: tiles, transparent gaps, abort on unload, errors on the status line, toggle and opacity');
    }

    /* The header disagrees with the registry: the layer follows the archive. */
    {
        const { api, map } = makeSandbox({
            header: { minZoom: 8, maxZoom: 12, tileType: 2, minLon: 12, minLat: 42, maxLon: 26, maxLat: 51 }
        });
        const layer = api.leafletLayer(ID, map);
        api.toggle(ID, true);
        await settle();
        assert.equal(layer.options.minZoom, 0, 'the layer shows below the archive range too, scaled down');
        assert.equal(layer.options.minNativeZoom, 8, 'the archive first level is the native floor');
        assert.equal(layer.options.maxNativeZoom, 12);
        assert.deepEqual([layer.options.bounds.getSouthWest().lat, layer.options.bounds.getNorthEast().lng], [42, 26]);
        assert.equal(layer.redraws, 1, 'the layer is redrawn once, with the archive\'s own window');
        assert.equal(api.status(ID).header.mime, 'image/png');
    }

    /* A broken header is reported once, not once per tile. */
    {
        const { api, calls, elements } = makeSandbox({ headerError: new Error('CORS: no Access-Control-Allow-Origin') });
        await assert.rejects(api.header(ID), /CORS/);
        for (let i = 0; i < 5; i++) await assert.rejects(api.tile(ID, 13, 4529, 2957), /CORS/);
        assert.equal(calls.header, 1, 'the archive is not hammered while it is down');
        assert.equal(calls.zxy.length, 0);
        api.toggle(ID, true);
        await settle();
        const line = elements.get('austrohu19MapStatus');
        assert.equal(line.hidden, false);
        assert.match(line.textContent, /CORS: no Access-Control-Allow-Origin/);
        console.log('  ✓ a broken archive reaches the status line verbatim and is not retried per tile');
    }

    /* The row photo candidates. */
    {
        const centre = { lat: 47.498, lng: 19.040 };          /* Budapest */
        const n = Math.pow(2, 13);
        const latRad = centre.lat * Math.PI / 180;
        const anchor = {
            x: Math.floor((centre.lng + 180) / 360 * n),
            y: Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n)
        };
        assert.deepEqual(anchor, { x: 4529, y: 2864 }, 'Budapest is tile 13/4529/2864');
        const { api, calls } = makeSandbox({ missing: new Set(['13/' + anchor.x + '/' + anchor.y]) });
        const candidates = api.previewCandidates(ID, centre, 13);
        assert.equal(candidates.length, 9);
        candidates.forEach(c => {
            assert.equal(typeof c, 'function');
            assert.match(c.key, /^dl-histpm:premium\.austro-hungary-19\/13\/\d+\/\d+$/);
        });
        assert.equal(new Set(candidates.map(c => c.key)).size, 9);
        assert.equal(candidates[0].key, 'dl-histpm:' + ID + '/13/' + anchor.x + '/' + anchor.y,
            'the first candidate is the tile under the anchor town');
        assert.equal(await candidates[0](), null, 'the anchor tile is missing in this stub');
        const url = await candidates[1]();
        assert.match(url, /^blob:/);
        assert.equal(await candidates[1](), url, 'a candidate keeps its object URL');
        assert.equal(calls.zxy.length, 2);
        assert.equal(api.previewCandidates(ID, null, 13).length, 0, 'no centre, no candidates');
        console.log('  ✓ the row photo reads the archive\'s own tiles around its anchor town');
    }

    /* Titles. */
    {
        const plain = makeSandbox();
        assert.equal(plain.api.title(ID), TITLE_RO, 'Romanian is the default');
        assert.equal(plain.api.title(ID, 'fr'), 'Autriche-Hongrie, XIXe siècle');
        assert.equal(plain.api.title(ID, 'xx'), 'Austria-Hungary, 19th century', 'an unknown language falls back to English');
        assert.equal(plain.api.credit(ID), CREDIT);
        const translated = makeSandbox({ translate: value => typeof value === 'object' ? value.de : value });
        assert.equal(translated.api.title(ID), 'Österreich-Ungarn, 19. Jahrhundert', 'the page dictionary wins');
        assert.equal(translated.api.title(ID, 'pl'), 'Austro-Węgry, XIX wiek');
    }

    /* ── 6. the row photo loader paints a row from a reader ─────────────── */
    function runRowLoader(candidates) {
        const attrs = { 'data-preview-layer': ID };
        const row = {
            style: { props: {}, setProperty(name, value) { this.props[name] = value; } },
            classList: { contains: () => false, add() {}, remove() {} },
            hasAttribute: name => Object.prototype.hasOwnProperty.call(attrs, name),
            getAttribute: name => (name in attrs ? attrs[name] : null),
            setAttribute: (name, value) => { attrs[name] = value; },
            getClientRects: () => [{}],
            parentElement: null
        };
        const host = {
            classList: { contains: name => name === 'open' },
            querySelectorAll: selector => (selector.indexOf('data-preview-layer') !== -1 ? [row] : []),
            addEventListener() {}
        };
        const images = [];
        const sandbox = {
            document: {
                readyState: 'complete',
                getElementById: id => (id === 'transpPanel' ? host : null),
                addEventListener() {}
            },
            console, setTimeout, clearTimeout,
            Image: function () {
                const img = { onload: null, onerror: null, _src: '' };
                Object.defineProperty(img, 'src', {
                    get() { return img._src; },
                    set(value) {
                        img._src = value;
                        setTimeout(() => {
                            if (String(value).indexOf('broken') === 0) { if (img.onerror) img.onerror(); }
                            else if (img.onload) img.onload();
                        }, 0);
                    }
                });
                images.push(img);
                return img;
            },
            DetectLabHistPmtiles: {
                previewCandidates: (id, centre, zoom) => {
                    assert.equal(id, ID);
                    assert.equal(centre.lat, 47.498);
                    assert.equal(centre.lng, 19.040);
                    assert.equal(zoom, 13);
                    return candidates;
                }
            }
        };
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(registrySource, sandbox, { filename: 'js/layer-registry.js' });
        vm.runInContext(rowsSource, sandbox, { filename: 'js/layer-panel-rows.js' });
        return { row, attrs, images, api: sandbox.DetectLabPanelRows };
    }
    {
        const reader = (key, value) => { const fn = () => Promise.resolve(value); fn.key = key; return fn; };
        const ok = runRowLoader([reader('a', null), reader('b', 'blob:row-photo')]);
        await settle(6);
        assert.equal(ok.attrs['data-row-preview-state'], 'ok', 'the second reader paints the row');
        assert.equal(ok.attrs['data-row-preview'], '');
        assert.equal(ok.row.style.props['--row-preview'], 'url("blob:row-photo")');
        assert.equal(ok.images.length, 1, 'the photo is painted once the image really loaded');
        assert.equal(ok.api.sweep(), 0, 'a painted row is not asked again');

        const failed = runRowLoader([reader('a', null), reader('b', null)]);
        await settle(6);
        assert.equal(failed.attrs['data-row-preview-state'], 'failed', 'an archive with no tile there leaves a plain glass row');
        assert.equal(failed.images.length, 0);

        const broken = runRowLoader([reader('a', 'broken-url'), reader('b', 'blob:row-photo')]);
        await settle(8);
        assert.equal(broken.attrs['data-row-preview-state'], 'ok', 'an image that fails to load falls through to the next reader');
        assert.equal(broken.images.length, 2);
        console.log('  ✓ the row photo loader takes reader candidates (PMTiles) like URLs');
    }

    /* ── 7. the export reads the new kind ───────────────────────────────── */
    {
        /* The engine reads the page's globals from its root: in Node that is
         * the global object, as in test-terrain-export.js. */
        globalThis.window = globalThis;
        const E = require('./js/terrain-export.js');
        const real = globalThis.DetectLabHistPmtiles;
        assert.ok(real && typeof real.tile === 'function', 'the module is loaded on the page');
        const catalog = E.layerCatalog();
        const entry = catalog.entries.find(e => e.key === 'registry:' + ID);
        assert(entry, 'the export lists the map');
        assert.equal(entry.route, 'registry');
        assert.equal(entry.branch, 'off');
        assert.equal(entry.format, 'raster');
        assert.equal(entry.reason, null);
        assert.equal(entry.source.route.via, 'pmtiles', 'its tiles are read from the archive, not from a URL');
        assert.equal(entry.attribution, CREDIT);
        assert.deepEqual(entry.bounds, BOX);
        assert.deepEqual(E.coverageProblems(catalog), [], 'no kind of layer is left unreadable');

        /* The tile reader asks the module for the archive's own bytes. */
        const asked = [];
        globalThis.DetectLabHistPmtiles = {
            tile: async (id, z, x, y, opts) => {
                asked.push([id, z, x, y, !!(opts && opts.signal)]);
                if (z === 13 && y === 2864) return { blob: new Blob([new Uint8Array([1, 2, 3])]), mime: 'image/jpeg' };
                if (z === 13 && y === 2865) return { blob: new Blob([]) };
                if (z === 13 && y === 2866) return null;
                throw new Error('Failed to fetch');
            }
        };
        try {
            const plan = E.tilePlan(entry);
            assert.equal(plan.ancestors, true);
            assert.equal(plan.tileSize, 256);
            assert.equal(plan.minzoom, 0);
            assert.equal(plan.maxzoom, 14);
            const signal = new AbortController().signal;
            const got = await plan.tile(13, 4529, 2864, signal);
            assert.ok(got.data instanceof ArrayBuffer && got.data.byteLength === 3, 'the tile is the archive\'s bytes');
            assert.deepEqual(asked[0], [ID, 13, 4529, 2864, true], 'the reader is asked for this tile, with the abort signal');
            assert.equal(await plan.tile(13, 4529, 2865), null, 'an empty tile is a hole');
            assert.equal(await plan.tile(13, 4529, 2866), null, 'a tile the archive does not have is a hole');
            await assert.rejects(plan.tile(13, 4529, 2867), /Failed to fetch/, 'a broken archive fails the export, it is not a blank sheet');
        } finally {
            globalThis.DetectLabHistPmtiles = real;
        }

        /* Without the module on the page the row says so, instead of being
         * reported as a kind nothing can read. */
        globalThis.DetectLabHistPmtiles = undefined;
        try {
            const without = E.layerCatalog().entries.find(e => e.key === 'registry:' + ID);
            assert.equal(without.route, 'none');
            assert.equal(without.reason, 'module');
            assert.deepEqual(E.coverageProblems(E.layerCatalog()), []);
        } finally {
            globalThis.DetectLabHistPmtiles = real;
        }
        console.log('  ✓ the export catalogue and its tile reader go through the module');
    }

    /* The registry tile plan: pure geometry, bounded at every gap. */
    {
        const { win } = makeSandbox();
        const DL = win.DetectLabLayers;
        assert.equal(typeof DL.nativeTilePlan, 'function');
        assert.equal(typeof DL.patchHistoricalTileLayer, 'function');
        assert.equal(DL.nativeTilePlan({ z: 13, x: 1, y: 2 }, 10, 14, 256).length, 0, 'in range: no plan, Leaflet\'s own tile');
        const over = DL.nativeTilePlan({ z: 16, x: 5, y: 6 }, 10, 14, 256);
        assert.equal(over.length, 1, 'overzoom draws the one parent tile');
        assert.deepEqual([over[0].z, over[0].x, over[0].y], [14, 1, 1]);
        assert.deepEqual([over[0].sx, over[0].sy, over[0].sw, over[0].sh], [64, 128, 64, 64], 'cropped to this tile\'s quadrant');
        assert.deepEqual([over[0].dx, over[0].dy, over[0].dw, over[0].dh], [0, 0, 256, 256]);
        const gap1 = DL.nativeTilePlan({ z: 12, x: 10, y: 20 }, 13, 17, 256);
        assert.equal(gap1.length, 4, 'a one-level gap is exact: 2x2 native tiles');
        assert.ok(gap1.every(p => p.z === 13));
        assert.deepEqual(JSON.parse(JSON.stringify(gap1.map(p => [p.x, p.y]))), [[20, 40], [21, 40], [20, 41], [21, 41]]);
        const deep = DL.nativeTilePlan({ z: 5, x: 17, y: 11 }, 13, 17, 256);
        assert.equal(deep.length, 64, 'a deep gap samples 8x8 — bounded, never 4^gap');
        assert.ok(deep.every(p => p.z === 13 && p.x >= 4352 && p.x < 4608 && p.y >= 2816 && p.y < 3072),
            'every sample lies inside the screen tile\'s native footprint');
        assert.deepEqual([deep[0].x, deep[0].y, deep[0].dx, deep[0].dy, deep[0].dw], [4368, 2832, 0, 0, 32]);
        console.log('  ✓ the native tile plan: exact inside ±2 levels, sampled (bounded) beyond');
    }

    /* The patched XYZ layer: in-range delegates, out-of-range composites. */
    {
        const { win } = makeSandbox();
        const DL = win.DetectLabLayers;
        let delegated = 0;
        const fake = {
            _url: 'https://tiles.example/{z}/{x}/{y}.png',
            options: { minNativeZoom: 13, maxNativeZoom: 17, tileSize: 256 },
            handlers: {},
            on(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); return this; },
            getTileSize() { return { x: 256, y: 256 }; },
            createTile(coords, done) {
                delegated++;
                const el = win.document.createElement('img');
                el.src = 'native';
                if (done) done(null, el);
                return el;
            }
        };
        DL.patchHistoricalTileLayer(fake);
        assert.equal(fake._clampZoom(5), 5, 'the tile zoom follows the map zoom');
        fake.createTile({ z: 14, x: 1, y: 1 }, () => {});
        assert.equal(delegated, 1, 'in-range tiles keep Leaflet\'s own path');
        const outDone = [];
        const canvas = fake.createTile({ z: 5, x: 17, y: 11 }, (err, t) => outDone.push([err, t]));
        assert.equal(delegated, 1, 'out-of-range tiles never reach the native template at the map zoom');
        await settle();
        assert.equal(outDone.length, 1);
        assert.equal(outDone[0][1], canvas, 'the composited canvas is the tile');
        assert.equal(canvas._draws.length, 64, 'a deep underzoom draws at most 8x8 native samples');
        const wrapped = fake.createTile;
        DL.patchHistoricalTileLayer(fake);
        assert.equal(fake.createTile, wrapped, 'patching twice changes nothing');
        console.log('  ✓ the patched tile layer composites out-of-range zooms at the map zoom');
    }

    /* The Königsberg case: a z13–17 archive enabled at map zoom 5. */
    {
        const header = {
            minZoom: 13, maxZoom: 17, tileType: 3, numTileEntries: 1000,
            minLon: BOX[0], minLat: BOX[1], maxLon: BOX[2], maxLat: BOX[3]
        };
        const { api, calls, map } = makeSandbox({ header });
        await api.header(ID);
        const layer = api.leafletLayer(ID, map);
        assert.equal(layer.options.minNativeZoom, 13, 'the header floor is the native floor');
        assert.equal(layer.options.maxNativeZoom, 17);
        assert.equal(layer._clampZoom(5), 5, 'no native-level clamp: Leaflet cannot enumerate 4^gap tiles');

        const done = [];
        const screen = layer.createTile({ z: 5, x: 17, y: 11 }, (err, t) => done.push([err, t]));
        await settle();
        assert.equal(done.length, 1);
        assert.equal(done[0][0], null);
        assert.equal(done[0][1], screen, 'the composited canvas is the tile');
        assert.equal(calls.zxy.length, 64, 'bounded: 8x8 samples, not 4^8 tiles');
        assert.ok(calls.zxy.every(c => c.z === 13), 'every load is at the archive floor');
        assert.equal(screen._draws.length, 64, 'every sample is drawn into the screen tile');
        assert.ok(calls.revoked.length >= 64, 'the sample object URLs are released after the draw');

        calls.zxy.length = 0;
        const overDone = [];
        layer.createTile({ z: 19, x: 289888, y: 189280 }, (err, t) => overDone.push([err, t]));
        await settle();
        assert.equal(overDone.length, 1);
        assert.equal(calls.zxy.length, 1, 'a single native load above the ceiling');
        assert.equal(calls.zxy[0].z, 17);

        const imgDone = [];
        const img = layer.createTile({ z: 13, x: 4529, y: 2957 }, (err, t) => imgDone.push(t));
        await settle();
        assert.equal(imgDone[0], img, 'in range the tile is still the archive\'s own image');
        assert.match(img.src, /^blob:/);
        console.log('  ✓ low-zoom activation composites at the map zoom (no tile explosion)');
    }

    console.log('OK — Austro-Ungaria sec XIX: row, registry, 26 languages, 14 countries, PMTiles layer, row photo, export.');
})().catch(error => {
    console.error(error);
    process.exit(1);
});
