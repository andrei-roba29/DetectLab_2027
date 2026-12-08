// Test suite for the country-scoped layer window and the visible country
// bounds. Once a country is selected:
//   1. the layer panel keeps ONLY the layers attributed to that country
//      (rows get .country-layer-unavailable and are hidden while
//      #transpPanel keeps .country-filter-active — e.g. Italy must not offer
//      Denmark's LiDAR, nor France's / Switzerland's, whose boxes merely
//      graze Italy's bbox; Denmark must not see Sweden's / Poland's rows).
//      Neighbouring countries' rows that are merely visible in the locked
//      viewport never leak in. A group row hides too when none of its
//      sublayers survives;
//   2. the selected country's real outline stays visible on the Leaflet map
//      once the gate geometry is loaded — drawn non-interactive in its own pane
//      above the data layers, replaced on every selection and removed on
//      unlock. The selection bbox is NEVER drawn as a stand-in: a bounding box
//      is a rectangle, and the locked view used to show one until the atlas
//      arrived (the “rectangle that later merges into the country shape”).
// Covers js/map-app.js (filterLayersForCountry / unfilterLayersForCountry),
// js/globe-country-picker.js (bounds overlay), css/styles.css and sw.js.
// No network, account or npm dependencies.
// Usage: node test-country-layer-filter.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('[Test] Country-scoped layer window + visible country bounds...');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const source = read('js/map-app.js');
const gateSource = read('js/globe-country-picker.js');
const html = read('index.html');
const css = read('css/styles.css');
const sw = read('sw.js');

const UNAVAILABLE = 'country-layer-unavailable';
const FILTER_ACTIVE = 'country-filter-active';

// Hand-off bboxes exactly as the gate stores them ([west, south, east, north]).
const IT_BBOX = [6.62, 35.49, 18.52, 47.09];   // Italy
const DK_BBOX = [8.08, 54.56, 15.19, 57.75];   // Denmark proper
const CA_BBOX = [-141.0, 41.0, -52.0, 83.0];    // Canada (group availability fallback)

/* ══════════════════════════════════════════════════════════════
   1. Static wiring: the hiding CSS, versioned assets, precache
   ══════════════════════════════════════════════════════════════ */
assert(/#transpPanel\.country-filter-active \.country-layer-unavailable\s*\{\s*display:\s*none\s*!important/.test(css),
    'styles.css hides rows marked country-layer-unavailable while the filter is active');
function assetUrl(re, label) {
    const match = html.match(re);
    assert(match, 'index.html loads ' + label);
    return match[1];
}
const stylesUrl = assetUrl(/href="(css\/styles\.css\?v=[^"]+)"/, 'styles.css');
const mapAppUrl = assetUrl(/src="(js\/map-app\.js\?v=[^"]+)"/, 'map-app.js');
const histMapsUrl = assetUrl(/src="(js\/historical-eu-maps\.js\?v=[^"]+)"/, 'the country-attribution catalog');
const pickerUrl = assetUrl(/src="(js\/globe-country-picker\.js\?v=[^"]+)"/, 'the globe country picker');
[stylesUrl, mapAppUrl, histMapsUrl, pickerUrl].forEach(function (p) {
    assert(sw.includes("'" + p + "'"), 'sw.js precaches ' + p);
});
assert(/window\.DetectLabUkHeritage[\s\S]{0,300}filterForCountry\(null\)/.test(source),
    'unfilterLayersForCountry() also restores the UK heritage group');
const shellVersion = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]);
assert(shellVersion >= 172, 'sw.js cache is v172 or newer (got v' + shellVersion + ')');
console.log('  ✓ hiding CSS, country-attribution assets and sw.js v' + shellVersion + ' precache verified');

/* ══════════════════════════════════════════════════════════════
   2. Sandbox for the map-app.js layer-filter section
      (same extraction as test-layer-visibility.js: the production
      code runs against the real index.html panel structure)
   ══════════════════════════════════════════════════════════════ */
function section(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert(from >= 0 && to > from, 'production section must exist: ' + start);
    return source.slice(from, to);
}

const coverageConfig = section('var premiumMapCoverageBounds = {', '// Create coverage polygons');
const visibilityCode = section('// ── LAYER VIEWPORT FILTER', '// ── BUCOVINA 1861-1864 (XYZ tiles');

function normPt(p) { return Array.isArray(p) ? { lat: p[0], lng: p[1] } : p; }
// Leaflet-compatible bounds accepting both L.latLngBounds([[s,w],[n,e]]) and
// the L.latLngBounds([s,w],[n,e]) form the country-bbox fallback uses.
function latLngBounds(a, b) {
    if (a && typeof a.intersects === 'function') return a;
    const pts = (b === undefined) ? a : [a, b];
    const p1 = normPt(pts[0]), p2 = normPt(pts[1]);
    const south = Math.min(p1.lat, p2.lat), west = Math.min(p1.lng, p2.lng);
    const north = Math.max(p1.lat, p2.lat), east = Math.max(p1.lng, p2.lng);
    return {
        south, west, north, east,
        intersects(other) {
            return other.north >= south && other.south <= north &&
                other.east >= west && other.west <= east;
        }
    };
}

class MapMock {
    constructor(points) { this.bounds = latLngBounds(points); this.listeners = {}; }
    getBounds() { return this.bounds; }
    on(types, cb) { types.split(' ').forEach(t => (this.listeners[t] = this.listeners[t] || new Set()).add(cb)); }
    off(types, cb) { types.split(' ').forEach(t => this.listeners[t] && this.listeners[t].delete(cb)); }
}

class ElementMock extends EventTarget {
    constructor(tag, attrs, parent) {
        super();
        this.tagName = tag;
        this.id = attrs.id || '';
        this.parentElement = parent;
        // Real DOM `children`: map-app.js counts mount containers with
        // `mount.children.length` when it decides whether the LiDAR group is
        // still available, so the mock tree must expose it too.
        this.children = [];
        if (parent && parent.children) parent.children.push(this);
        this.style = {};
        this.dataset = { category: attrs['data-category'], tab: attrs['data-tab'] };
        const classes = new Set((attrs.class || '').split(/\s+/));
        this.classList = {
            add: name => classes.add(name),
            remove: name => classes.delete(name),
            contains: name => classes.has(name),
            toggle(name, on = !classes.has(name)) {
                if (on) classes.add(name); else classes.delete(name);
                return on;
            }
        };
        // Deliberately NO Element.contains(): the production group check must
        // survive on the parentElement walk alone.
    }
    closest(selector) {
        for (let el = this; el; el = el.parentElement) {
            if (selector.startsWith('.') && el.classList.contains(selector.slice(1))) return el;
        }
        return null;
    }
    setAttribute(k, v) { this[k] = v; (this.attrs = this.attrs || {})[k] = String(v); }
    getAttribute(k) { return this.attrs && Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
}

// Parse the real index.html markup into the mock tree (scripts/styles out).
function makeDocument() {
    const document = new EventTarget();
    document.ids = new Map();
    document.elements = [];
    document.hidden = false;
    const stack = [];
    const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
    const markup = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
    const tags = /<(\/?)([\w-]+)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
    for (const match of markup.matchAll(tags)) {
        const [, closing, tag, rawAttrs] = match;
        if (closing) {
            const index = stack.map(el => el.tagName).lastIndexOf(tag);
            if (index >= 0) stack.length = index;
            continue;
        }
        const attrs = {};
        for (const attr of rawAttrs.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
            attrs[attr[1]] = attr[2] ?? attr[3];
        }
        const el = new ElementMock(tag, attrs, stack.at(-1) || null);
        document.elements.push(el);
        if (el.id && !document.ids.has(el.id)) document.ids.set(el.id, el);
        if (tag === 'body') document.body = el;
        if (!voidTags.has(tag) && !rawAttrs.endsWith('/')) stack.push(el);
    }
    document.getElementById = id => document.ids.get(id) || null;
    return document;
}

function setupPanel() {
    const document = makeDocument();
    const window = new EventTarget();
    // The country gate ships on the .eu site: model the European market so
    // market-dependent bounds (the Roman Empire box) resolve like production.
    window.DetectLabSite = { isEurope: true };
    const catalogSpecs = [
        // Curated coverage subset of js/historical-eu-maps.js COUNTRIES_DATA:
        // WIG 300k is a Polish sheet (it grazes Denmark's bbox but has ZERO
        // data for Denmark), Gaul is a Poznań-area sheet.
        { id: 'wig300k', bounds: [14.33, 49.00, 27.50, 55.80], curated: ['PL', 'DE', 'UA', 'BY', 'LT', 'CZ', 'SK', 'RU'] },
        { id: 'gaul', bounds: [15.12, 51.49, 17.36, 52.99], curated: ['PL', 'DE', 'RU'] },
        // Fixture to exercise the parent's hasAvailableMaps() fallback when a
        // dynamic catalog row is the only available Historical Maps sublayer.
        // It has no curated coverage (country outside the analysis) and relies
        // on the extent fallback.
        { id: 'fixture', bounds: [-130.0, 40.0, -50.0, 80.0], curated: null }
    ];
    // The analyzed set (COUNTRIES_DATA entries; BE-LU = BE + LU).
    const analyzedIso = new Set(['PL', 'DE', 'UA', 'BY', 'LT', 'LV', 'CZ', 'SK', 'AT', 'HU', 'RU', 'MD', 'RO', 'FR', 'BE', 'LU', 'NL', 'DK', 'EE', 'CH']);
    const catalogContainer = document.getElementById('histEuMapsSection');
    const catalogRows = catalogSpecs.map(spec => {
        const row = new ElementMock('div', { id: 'cenagisMapRow_' + spec.id, class: 'cenagis-map-row' }, catalogContainer);
        row.getAttribute = key => key === 'data-map-id' ? spec.id : null;
        document.elements.push(row);
        document.ids.set(row.id, row);
        return { spec, row };
    });
    let availableCatalogCount = 0;
    // Mirrors production js/historical-eu-maps.js filterForCountry: curated
    // coverage lists decide membership for analyzed countries; a country
    // outside the analysis falls back to the sheet extents.
    window.DetectLabEuMaps = {
        filterForCountry(code, bounds) {
            const bbox = Array.isArray(bounds) ? bounds : null;
            const iso = code && String(code).toUpperCase() !== 'ALL' ? String(code).toUpperCase() : null;
            availableCatalogCount = 0;
            catalogRows.forEach(({ spec, row }) => {
                let available = true;
                if (iso) {
                    if (analyzedIso.has(iso)) {
                        available = !!spec.curated && spec.curated.includes(iso);
                    } else {
                        const b = spec.bounds;
                        available = !!bbox &&
                            (b[2] >= bbox[0] && b[0] <= bbox[2] && b[3] >= bbox[1] && b[1] <= bbox[3]);
                    }
                }
                row.classList.toggle(UNAVAILABLE, !available);
                row.setAttribute('aria-hidden', available ? 'false' : 'true');
                if (available) availableCatalogCount++;
            });
        },
        hasAvailableMaps() { return availableCatalogCount > 0; },
        toggleHistEuLayer() {}
    };
    // Mirrors production js/danish-layers.js filterForCountry: the Danish
    // group row, its generated sub-rows and the shared LiDAR mount
    // (#danishLidarLayers, which replaced the old static #lidarDkLidarRow)
    // are gated strictly by ISO. The rows themselves are generated at
    // runtime, so only the static #danishRow / #danishLidarLayers are in
    // this parsed tree — the mount carries the class only, like production.
    // Production generates the Danish LiDAR rows inside this mount.
    new ElementMock('div', {}, document.getElementById('danishLidarLayers'));
    window.DetectLabDanishLayers = {
        filterForCountry(iso) {
            const code = String(iso || '').toUpperCase();
            const inCountry = !code || code === 'DK';
            document.ids.forEach((el, id) => {
                if (id !== 'danishRow' && id.indexOf('danishRow_') !== 0 &&
                    id.indexOf('danishGroup_') !== 0) return;
                el.classList.toggle(UNAVAILABLE, !inCountry);
                el.setAttribute('aria-hidden', inCountry ? 'false' : 'true');
            });
            const mount = document.getElementById('danishLidarLayers');
            if (mount) mount.classList.toggle(UNAVAILABLE, !inCountry);
        }
    };
    const frames = [];
    const context = vm.createContext({
        window, document,
        map: new MapMock([[20, -20], [21, -19]]),   // viewport far from any coverage
        L: { latLngBounds },
        setInterval: () => 0,
        setTimeout: cb => { frames.push(cb); return frames.length; },
        clearTimeout: () => {}
    });
    vm.runInContext(source.match(/var ROMANIA_BOUNDS = [^;]+;/)[0], context);
    vm.runInContext(source.match(/var APM_BOUNDS = [^;]+;/)[0], context);
    vm.runInContext(coverageConfig + visibilityCode, context);
    vm.runInContext(section('function measureSubLayersHeight', '(function initMap()'), context);
    return { window, document, context, catalogRows };
}

function unavailable(document, id) {
    const el = document.getElementById(id);
    assert(el, '#' + id + ' exists in index.html');
    return el.classList.contains(UNAVAILABLE);
}
// Same walk as getDirectChildRowByElement in map-app.js: the row that gets
// the class is the direct child of the sublayer container, not the slider.
function rowOfSlider(document, sliderId, containerId) {
    let cur = document.getElementById(sliderId);
    assert(cur, '#' + sliderId + ' exists in index.html');
    const container = document.getElementById(containerId);
    assert(container, '#' + containerId + ' exists in index.html');
    while (cur && cur.parentElement) {
        if (cur.parentElement === container || cur.parentElement.id === containerId) return cur;
        cur = cur.parentElement;
        if (cur === container) break;
    }
    assert.fail('no row for #' + sliderId + ' inside #' + containerId);
}
function rowOfToggle(document, toggleId) {
    const el = document.getElementById(toggleId);
    assert(el, '#' + toggleId + ' exists in index.html');
    const row = el.closest('.transp-layer-row');
    assert(row, '#' + toggleId + ' sits in a .transp-layer-row');
    return row;
}
function groupRowOf(document, iconId) {
    const row = document.getElementById(iconId).closest('.transp-layer-row');
    assert(row, iconId + ' lives in a .transp-layer-row');
    return row;
}

/* APM Next-Gen is an on-demand premium analysis, not a Romanian tile layer.
   Exercise the real country and viewport filtering for every picker country,
   including after a stale visibility marker and a country switch. */
{
    const { window, document } = setupPanel();
    const row = document.getElementById('apmNextRow');
    assert(row && row.dataset.category === 'premium', 'Next-Gen is in the Premium tab');
    const names = gateSource.match(/var NAMES = \{([\s\S]*?)\n    \};/);
    assert(names, 'picker country list exists');
    const countries = Array.from(names[1].matchAll(/^\s*([A-Z]{2}):/gm), m => m[1]);
    assert(countries.length >= 45 && countries.includes('RO') && countries.includes('IS') && countries.includes('CY'));
    for (const iso of countries) {
        row.classList.add('country-layer-unavailable');
        row.classList.add('viewport-layer-unavailable');
        window.filterLayersForCountry(iso);
        window.checkLayerVisibility(); // fixture viewport is far outside Romania and Europe
        assert.equal(row.classList.contains(UNAVAILABLE), false, iso + ' country filter');
        assert.equal(row.classList.contains('viewport-layer-unavailable'), false, iso + ' viewport filter');
        assert.equal(row.getAttribute('aria-hidden'), 'false', iso + ' accessible');
    }
    window.unfilterLayersForCountry();
    assert.equal(row.classList.contains(UNAVAILABLE), false, 'Next-Gen remains available on exit');
    console.log('  ✓ APM Next-Gen stays in Premium for all ' + countries.length + ' picker countries and viewports');
}

/* ══════════════════════════════════════════════════════════════
   3. Italy selected: only layers attributed to Italy remain
   ══════════════════════════════════════════════════════════════ */
{
    const { window, document } = setupPanel();
    assert(typeof window.filterLayersForCountry === 'function', 'filterLayersForCountry exported');
    assert(typeof window.unfilterLayersForCountry === 'function', 'unfilterLayersForCountry exported');

    // The globe gate's hand-off: a fake country layer exposing the bbox.
    window._detectlabCountryLayer = {
        eachLayer(cb) {
            cb({
                feature: { properties: { ISO_A2: 'IT' } },
                getBounds() { return latLngBounds([[IT_BBOX[1], IT_BBOX[0]], [IT_BBOX[3], IT_BBOX[2]]]); }
            });
        }
    };
    window.filterLayersForCountry('IT');

    // National services of other countries must NEVER leak in — not even the
    // neighbours visible at the edges of the locked viewport whose published
    // boxes graze Italy's bbox (France's MNT, Switzerland's relief).
    assert.equal(unavailable(document, 'danishLidarLayers'), true, 'Denmark LiDAR mount hidden for Italy');
    assert.equal(unavailable(document, 'lidarSeLidarRow'), true, 'Sweden LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarNoLidarRow'), true, 'Norway LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarUkLidarRow'), true, 'UK LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarPlLidarRow'), true, 'Poland LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarNlAhnRow'), true, 'Netherlands LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarEsLidarRow'), true, 'Spain LiDAR hidden for Italy');
    assert.equal(unavailable(document, 'lidarFrLidarRow'), true, 'France LiDAR hidden for Italy — the box grazes Italy but carries no Italian data');
    assert.equal(unavailable(document, 'lidarChLidarRow'), true, 'Switzerland LiDAR hidden for Italy — the box grazes Italy but carries no Italian data');
    // The Romanian county catalogue is not Italian either.
    assert.equal(rowOfSlider(document, 'lidarHdOpacitySlider', 'lidarSubLayers').classList.contains(UNAVAILABLE),
        true, 'HD county row hidden for Italy');
    assert.equal(document.getElementById('lidarDerivateRow'), null,
        'the global Hillshade LiDAR derivate row is removed for all countries');
    assert.equal(groupRowOf(document, 'lidarExpandIcon').classList.contains(UNAVAILABLE), true,
        'LiDAR group is hidden for Italy when no supported LiDAR layers remain');
    assert.equal(unavailable(document, 'otherMapsRow'), false, 'Other maps remains available for Italy');
    assert.equal(groupRowOf(document, 'histExpandIcon').classList.contains(UNAVAILABLE), false, 'free historical group kept for Other maps');
    // Premium historical maps: the Central-European series (Mitteleuropa,
    // Reymann, KDR…) substantially cover the Alps even though the curated
    // analysis never computed Italy → group stays, Romania-only sheets go.
    assert.equal(groupRowOf(document, 'histPremiumExpandIcon').classList.contains(UNAVAILABLE), false,
        'premium historical group kept for Italy (Central-European sheets cover the Alps)');
    assert.equal(unavailable(document, 'mitteleuropaRow'), false, 'Mitteleuropa kept for Italy');
    assert.equal(unavailable(document, 'reymannRow'), false, 'Reymann kept for Italy');
    assert.equal(unavailable(document, 'kdr100kRow'), false, 'KDR 100k kept for Italy');
    assert.equal(unavailable(document, 'chrzanowskiRow'), true, 'Chrzanowski (Old Poland) hidden for Italy — bbox graze is not coverage');
    assert.equal(unavailable(document, 'bucovinaRow'), true, 'Bucovina sheet hidden for Italy');
    assert.equal(groupRowOf(document, 'vegfpExpandIcon').classList.contains(UNAVAILABLE), true, 'vegetation group hidden for Italy');
    // The Roman Empire coverage box spans Italy → the Roman group stays.
    assert.equal(groupRowOf(document, 'romanExpandIcon').classList.contains(UNAVAILABLE), false, 'Roman group kept for Italy');
    // EU-wide layers keep working anywhere in Europe.
    assert.equal(unavailable(document, 'satellite60sRow'), false,
        'the satellite row is kept while the CORONA catalogue is unknown (never hidden on a guess)');
    // European catalog rows are nested in the single premium group and are
    // independently hidden when they are not maps of Italy.
    assert.equal(document.getElementById('histEuRow'), null, 'separate European Historical Maps group removed');
    assert.equal(unavailable(document, 'cenagisMapRow_wig300k'), true, 'WIG 300k catalog row hidden for Italy');
    assert.equal(unavailable(document, 'babelScroll'), true, 'Romania-only premium layer hidden for Italy');
    assert.equal(unavailable(document, 'romanianHeritageRow'), true, 'Romanian Heritage group hidden for Italy');
    assert.equal(rowOfToggle(document, 'apmToggle').classList.contains(UNAVAILABLE), true, 'APM row hidden for Italy');
    // Panel carries the filter class and hidden rows are aria-hidden.
    assert(document.getElementById('transpPanel').classList.contains(FILTER_ACTIVE), 'panel marked country-filter-active');
    assert.equal(document.getElementById('danishRow').getAttribute('aria-hidden'), 'true', 'hidden rows are aria-hidden');

    // Italy's real bounds come back with the exit: everything selectable again.
    window.unfilterLayersForCountry();
    assert.equal(unavailable(document, 'danishLidarLayers'), false, 'Denmark LiDAR restored');
    assert.equal(unavailable(document, 'lidarFrLidarRow'), false, 'France LiDAR restored');
    assert.equal(unavailable(document, 'babelScroll'), false, 'Romania-only rows restored');
    assert.equal(unavailable(document, 'romanianHeritageRow'), false, 'Romanian Heritage group restored');
    ['lidarExpandIcon', 'histExpandIcon', 'histPremiumExpandIcon', 'vegfpExpandIcon', 'romanExpandIcon'].forEach(function (icon) {
        assert.equal(groupRowOf(document, icon).classList.contains(UNAVAILABLE), false, icon + ' group restored');
    });
    assert.equal(document.getElementById('transpPanel').classList.contains(FILTER_ACTIVE), false, 'filter class removed');
    console.log('  ✓ Italy: every foreign national LiDAR row hidden (incl. France/Switzerland), empty groups hidden, exit restores all');
}

/* ══════════════════════════════════════════════════════════════
   4. Denmark selected via the stored-bbox fallback
      (no _detectlabCountryLayer — filter must use the bbox)
   ══════════════════════════════════════════════════════════════ */
{
    const { window, document } = setupPanel();
    window._detectlabCountryLayer = null;
    window._detectlabCountryBounds = DK_BBOX;
    window.filterLayersForCountry('DK');

    assert.equal(unavailable(document, 'danishLidarLayers'), false, 'Denmark LiDAR available for Denmark');
    // The neighbours visible around Denmark's bbox must not leak in: Sweden's
    // and Poland's boxes clip the Danish bbox but their services have ZERO
    // data for Denmark.
    assert.equal(unavailable(document, 'lidarSeLidarRow'), true, 'Sweden LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarPlLidarRow'), true, 'Poland LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarNlAhnRow'), true, 'Netherlands LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarEsLidarRow'), true, 'Spain LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarFrLidarRow'), true, 'France LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarUkLidarRow'), true, 'UK LiDAR hidden for Denmark');
    assert.equal(unavailable(document, 'lidarNoLidarRow'), true, 'Norway LiDAR hidden for Denmark');
    assert.equal(groupRowOf(document, 'lidarExpandIcon').classList.contains(UNAVAILABLE), false, 'LiDAR group kept for Denmark');
    assert.equal(unavailable(document, 'otherMapsRow'), false, 'Other maps available for Denmark');
    assert.equal(groupRowOf(document, 'histExpandIcon').classList.contains(UNAVAILABLE), false, 'free historical group kept for Other maps');
    assert.equal(groupRowOf(document, 'romanExpandIcon').classList.contains(UNAVAILABLE), false, 'Roman group kept for Denmark');
    assert.equal(groupRowOf(document, 'vegfpExpandIcon').classList.contains(UNAVAILABLE), true, 'vegetation group hidden for Denmark');
    // Premium historical sheets follow the curated CENAGIS coverage: sheets
    // that really reach Denmark's territory stay, Polish-only sheets go.
    assert.equal(groupRowOf(document, 'histPremiumExpandIcon').classList.contains(UNAVAILABLE), false,
        'premium historical group kept for Denmark (curated sheets cover its territory)');
    assert.equal(unavailable(document, 'josephineRow'), true, 'Josephine sheet hidden for Denmark');
    assert.equal(unavailable(document, 'wig100kRow'), true, 'WIG 100k (Polish sheet) hidden for Denmark');
    assert.equal(unavailable(document, 'mitteleuropaRow'), false, 'Mitteleuropa kept for Denmark (curated coverage)');
    assert.equal(unavailable(document, 'chrzanowskiRow'), false, 'Chrzanowski kept for Denmark (curated coverage)');
    assert.equal(unavailable(document, 'reymannRow'), false, 'Reymann kept for Denmark (curated coverage)');
    assert.equal(unavailable(document, 'kdr100kRow'), false, 'KDR 100k kept for Denmark (curated coverage)');
    assert.equal(unavailable(document, 'kdrGbRow'), true, 'KDR Großblatt hidden for Denmark (not in the curated list)');
    assert.equal(unavailable(document, 'galicia1855Row'), true, 'Galicia 1855 hidden for Denmark');
    assert.equal(document.getElementById('histEuRow'), null, 'separate European Historical Maps group removed');
    assert.equal(unavailable(document, 'cenagisMapRow_wig300k'), true,
        'WIG 300k catalog row hidden for Denmark — the bbox graze is not coverage');
    assert.equal(unavailable(document, 'cenagisMapRow_gaul'), true, 'Gaul catalog row hidden for Denmark');
    assert(document.getElementById('transpPanel').classList.contains(FILTER_ACTIVE), 'panel marked country-filter-active');
    console.log('  ✓ Denmark (bbox fallback): own + curated sheets kept, grazing neighbours hidden');
}

/* ══════════════════════════════════════════════════════════════
   5. A matching dynamic European map keeps the single group available
      even when no legacy premium sheet covers the selected country
   ══════════════════════════════════════════════════════════════ */
{
    const { window, document } = setupPanel();
    window._detectlabCountryLayer = null;
    window._detectlabCountryBounds = CA_BBOX;
    window.filterLayersForCountry('CA');

    assert.equal(unavailable(document, 'cenagisMapRow_fixture'), false, 'matching dynamic catalog sheet available for Canada fixture');
    assert.equal(unavailable(document, 'mitteleuropaRow'), true, 'Central-European premium sheets stay hidden for Canada');
    assert.equal(groupRowOf(document, 'histPremiumExpandIcon').classList.contains(UNAVAILABLE), false,
        'single premium historical group stays visible for a matching dynamic catalog sheet');
    window.unfilterLayersForCountry();
    assert.equal(unavailable(document, 'cenagisMapRow_fixture'), false, 'dynamic catalog row restored on exit');
    console.log('  ✓ dynamic CENAGIS catalog participates in country filtering and keeps the single parent group available');
}

/* ══════════════════════════════════════════════════════════════
   5b. Romania selected: the Central-European sheets whose published
       rectangle overshoots their real data are gone; the region-gated
       sheets (WIG 1:100k → far north, Valahia → southern half) only
       appear while their region is the subject of the view
   ══════════════════════════════════════════════════════════════ */
const RO_BBOX = [20.26, 43.62, 29.72, 48.27];   // Romania
const VIEWPORT_UNAVAILABLE = 'viewport-layer-unavailable';
{
    const { window, document, context } = setupPanel();
    // The gate stores the ISO before it calls the filter (same hand-off).
    window._detectlabSelectedCountry = 'RO';
    window._detectlabCountryLayer = {
        eachLayer(cb) {
            cb({
                feature: { properties: { ISO_A2: 'RO' } },
                getBounds() { return latLngBounds([[RO_BBOX[1], RO_BBOX[0]], [RO_BBOX[3], RO_BBOX[2]]]); }
            });
        }
    };
    // The locked view opens on the country fit: the whole country is visible.
    context.map.bounds = latLngBounds([[RO_BBOX[1], RO_BBOX[0]], [RO_BBOX[3], RO_BBOX[2]]]);
    window.filterLayersForCountry('RO');
    assert.equal(unavailable(document, 'romanianHeritageRow'), false,
        'Romanian Heritage group stays available for Romania');

    // Mitteleuropa / Chrzanowski / Reymann / KDR 1:100k / KDR Großblatt all
    // publish a rectangle over northern Romania, but none of them carries a
    // Romanian sheet — a bbox graze is not coverage.
    ['mitteleuropaRow', 'chrzanowskiRow', 'reymannRow', 'kdr100kRow', 'kdrGbRow'].forEach(function (id) {
        assert.equal(unavailable(document, id), true, id + ' hidden for Romania — its rectangle grazes the bbox but has no Romanian data');
    });
    // WIG 1:100k IS a Romanian sheet (far north only), so it keeps its
    // attribution — the viewport gate, not the country filter, hides it.
    assert.equal(unavailable(document, 'wig100kRow'), false, 'WIG 1:100k is attributed to Romania (far north)');
    assert.equal(document.getElementById('wig100kRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
        'WIG 1:100k stays behind at the country fit — the far north does not fill the view');
    // Valahia 1855-1859 is the southern half of the country: same contract.
    assert.equal(unavailable(document, 'walachiaRow'), false, 'Valahia is attributed to Romania');
    assert.equal(document.getElementById('walachiaRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
        'Valahia stays behind at the country fit — the southern half does not fill the view');

    // Panning/zooming into Maramureș and northern Bucovina brings the WIG row
    // back and keeps Valahia out (it is the opposite end of the country).
    context.map.bounds = latLngBounds([[47.60, 23.00], [48.20, 26.20]]);
    window.checkLayerVisibility();
    assert.equal(document.getElementById('wig100kRow').classList.contains(VIEWPORT_UNAVAILABLE), false,
        'WIG 1:100k appears once the far north of Romania fills the viewport');
    assert.equal(document.getElementById('walachiaRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
        'Valahia stays hidden in a northern viewport');

    // Moving down into Muntenia/Oltenia is the mirror image: Valahia appears,
    // the WIG sheets disappear.
    context.map.bounds = latLngBounds([[44.00, 24.00], [45.40, 26.60]]);
    window.checkLayerVisibility();
    assert.equal(document.getElementById('walachiaRow').classList.contains(VIEWPORT_UNAVAILABLE), false,
        'Valahia appears once the view moves into the southern half of Romania');
    assert.equal(document.getElementById('wig100kRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
        'WIG 1:100k disappears again when the view leaves the far north');

    // A Bucharest-level viewport keeps it, a Transylvanian one does not.
    context.map.bounds = latLngBounds([[44.30, 25.90], [44.60, 26.30]]);
    window.checkLayerVisibility();
    assert.equal(document.getElementById('walachiaRow').classList.contains(VIEWPORT_UNAVAILABLE), false,
        'Valahia is listed over Bucharest');
    context.map.bounds = latLngBounds([[46.60, 23.40], [46.90, 23.80]]);
    window.checkLayerVisibility();
    assert.equal(document.getElementById('walachiaRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
        'Valahia is not listed over Cluj / Transylvania');

    // Exiting the locked view restores every row (state is never destroyed).
    window.unfilterLayersForCountry();
    ['mitteleuropaRow', 'chrzanowskiRow', 'reymannRow', 'kdr100kRow', 'kdrGbRow', 'wig100kRow', 'walachiaRow'].forEach(function (id) {
        assert.equal(unavailable(document, id), false, id + ' restored on exit');
    });
    console.log('  ✓ Romania: Central-European sheets without Romanian data hidden; WIG 1:100k only over the far north; Valahia only over the southern half');
}

/* ══════════════════════════════════════════════════════════════
   6. The gate draws the country bounds on the Leaflet map
   ══════════════════════════════════════════════════════════════ */
function makeStubElement() {
    return {
        classList: { add() {}, remove() {}, toggle() {}, contains() { return true; } },
        style: {},
        setAttribute() {}, getAttribute() { return null; },
        addEventListener() {}, appendChild() {},
        getBoundingClientRect() { return { width: 800, height: 600, left: 0, top: 0 }; },
        options: [], textContent: '', innerHTML: ''
    };
}
class MockMap {
    constructor() {
        this.options = { minZoom: 2, maxZoom: 20 };
        this.added = []; this.removed = []; this.panes = {};
        this.maxBounds = 'unset'; this.fitCalls = [];
    }
    setMaxBounds(b) { this.maxBounds = b; }
    setMinZoom(z) { this.minZoom = z; }
    setMaxZoom(z) { this.maxZoom = z; }
    getBoundsZoom() { return 6; }
    fitBounds(b, o) { this.fitCalls.push([b, o]); }
    addLayer(l) { this.added.push(l); }
    removeLayer(l) { this.removed.push(l); }
    getPane(n) { return this.panes[n] || null; }
    createPane(n) { this.panes[n] = { style: {} }; return this.panes[n]; }
    setView() {}
}
const gateListeners = {};
const gateSandbox = {
    console: console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    performance: { now: () => Date.now() },
    fetch() { return Promise.reject(new Error('no network in tests')); },
    Image: function () { return {}; }
};
gateSandbox.window = gateSandbox;
gateSandbox.self = gateSandbox;
gateSandbox.globalThis = gateSandbox;
gateSandbox.requestAnimationFrame = cb => setTimeout(cb, 0);
gateSandbox.cancelAnimationFrame = id => clearTimeout(id);
gateSandbox.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
gateSandbox.document = {
    documentElement: { lang: 'en', classList: { add() {}, remove() {} } },
    body: { classList: { add() {}, remove() {} } },
    hidden: false,
    getElementById() { return makeStubElement(); },
    createElement() { return makeStubElement(); },
    querySelector() { return null; },
    head: { appendChild() {} },
    addEventListener(t, fn) { (gateListeners[t] = gateListeners[t] || []).push(fn); },
    dispatchEvent() {}, createEvent() { return { initCustomEvent() {} }; }
};
gateSandbox.addEventListener = function (t, fn) { (gateListeners[t] = gateListeners[t] || []).push(fn); };
// Minimal Leaflet: the gate only needs bounds, GeoJSON outlines and the
// rectangle() the bounds overlay must never fall back to. `rectangleCalls`
// stays a module-level counter so the bounds test can prove it stayed at 0.
let rectangleCalls = 0;
gateSandbox.L = {
    latLng(lat, lng) { return { lat, lng }; },
    latLngBounds(a, b) {
        const pts = (b === undefined) ? a : [a, b];
        const p1 = normPt(pts[0]), p2 = normPt(pts[1]);
        const bounds = {
            south: Math.min(p1.lat, p2.lat), west: Math.min(p1.lng, p2.lng),
            north: Math.max(p1.lat, p2.lat), east: Math.max(p1.lng, p2.lng),
            pad() { return bounds; },
            intersects(o) {
                return o.north >= bounds.south && o.south <= bounds.north &&
                    o.east >= bounds.west && o.west <= bounds.east;
            }
        };
        return bounds;
    },
    geoJSON(feature, options) { return { kind: 'geojson', feature, options }; },
    rectangle(bounds, options) { rectangleCalls++; return { kind: 'rectangle', bounds, options }; }
};
vm.createContext(gateSandbox);
vm.runInContext(gateSource, gateSandbox);

const gate = gateSandbox.DetectLabGlobeGate;
const T = gate._test;
assert(typeof T.showCountryBoundsLayer === 'function', 'showCountryBoundsLayer exposed for tests');
assert(typeof T.removeCountryBoundsLayer === 'function', 'removeCountryBoundsLayer exposed for tests');
assert(typeof T.refreshCountryBoundsLayer === 'function', 'refreshCountryBoundsLayer exposed for tests');

{
    const map = new MockMap();
    gateSandbox._dlMap = map;
    gateSandbox._detectlabSelectedCountry = 'IT';
    gateSandbox._detectlabCountryBounds = IT_BBOX;

    // Lock to Italy before any geometry is loaded: the lock applies, but no
    // overlay is drawn — an approximate bounding box would be a rectangle.
    T.restrictLeafletToCountry(map, IT_BBOX);
    assert.equal(T.state.locked, true, 'selection locks the view');
    assert.equal(map.added.length, 0, 'no geometry yet → nothing is drawn (never the bbox rectangle)');
    assert.equal(T.state.boundsLayer, null, 'no bounds layer before the geometry exists');
    assert.equal(map.panes[T.BOUNDS_PANE], undefined, 'the outline pane is only created with a real outline');

    // The atlas arrives (dock prefetch / globe open): the outline appears.
    const itFeature = {
        type: 'Feature', properties: { iso: 'IT' },
        geometry: { type: 'MultiPolygon', coordinates: [[[[6.7, 36], [17, 38], [12, 46], [6.7, 36]]]] }
    };
    T.G.byIso['IT'] = { feature: itFeature };
    T.refreshCountryBoundsLayer();
    assert.equal(map.added.length, 1, 'the outline is drawn as soon as the geometry exists');
    assert.equal(T.state.boundsLayer.kind, 'geojson', 'the locked view shows the real country outline');
    assert.equal(T.state.boundsLayer.feature, itFeature, 'outline uses the gate geometry');
    assert.equal(T.state.boundsLayer.options.pane, T.BOUNDS_PANE, 'outline sits in the dedicated pane');
    assert.equal(map.panes[T.BOUNDS_PANE].style.zIndex, T.BOUNDS_PANE_Z, 'pane sits above the data panes');
    assert(T.BOUNDS_PANE_Z > 652, 'pane z-index above the highest data pane (652)');
    assert.equal(T.state.boundsLayer.options.interactive, false, 'the outline never captures clicks');
    assert.equal(T.state.boundsLayer.options.bubblingMouseEvents, false, 'clicks pass through to the map');

    // Re-locking on the same country / refreshing again must not flash it.
    T.restrictLeafletToCountry(map, IT_BBOX);
    T.refreshCountryBoundsLayer();
    assert.equal(map.added.length, 1, 'unchanged geometry is not re-added');
    assert.equal(map.removed.length, 0, 'unchanged geometry is not removed either');

    // Switching country replaces the outline with the new country's geometry —
    // and, while that geometry is missing, with nothing at all.
    gateSandbox._detectlabSelectedCountry = 'DK';
    gateSandbox._detectlabCountryBounds = DK_BBOX;
    T.restrictLeafletToCountry(map, DK_BBOX);
    assert.equal(T.state.boundsLayer, null, 'Denmark has no geometry yet → no overlay, not a rectangle');
    assert(map.removed.some(l => l.kind === 'geojson'), 'the Italian outline was removed on the switch');
    assert.equal(map.added.length, 1, 'exactly one bounds layer per selection with geometry');

    // The 10m refinement swaps the feature object: the outline is redrawn once.
    const dkFeature = {
        type: 'Feature', properties: { iso: 'DK' },
        geometry: { type: 'MultiPolygon', coordinates: [[[[8.1, 54.6], [15.2, 55], [12.6, 57.75], [8.1, 54.6]]]] }
    };
    T.G.byIso['DK'] = { feature: dkFeature };
    T.refreshCountryBoundsLayer();
    assert.equal(map.added.length, 2, 'the Danish outline is drawn when its geometry arrives');
    assert.equal(T.state.boundsLayer.feature, dkFeature, 'and it uses the refined geometry');
    T.refreshCountryBoundsLayer();
    assert.equal(map.added.length, 2, 'refreshing with the same geometry does not churn the outline');

    // “Exit view” / unlock clears the outline from the map.
    T.unlockCountryView();
    assert.equal(T.state.locked, false, 'view unlocked');
    assert.equal(T.state.boundsLayer, null, 'bounds layer forgotten');
    assert.equal(T.state.boundsFeature, null, 'the drawn geometry is forgotten too');
    assert.equal(map.removed.length, 2, 'the Danish outline removed on unlock');
    assert.equal(map.maxBounds, null, 'maxBounds released');

    // A reattached/replaced map must not reuse an outline owned by the old
    // map, and removing a layer externally must not fool the geometry cache.
    T.restrictLeafletToCountry(map, DK_BBOX);
    const oldOutline = T.state.boundsLayer;
    const nextMap = new MockMap();
    nextMap.hasLayer = layer => nextMap.added.includes(layer) && !nextMap.removed.includes(layer);
    gateSandbox._dlMap = nextMap;
    T.refreshCountryBoundsLayer();
    assert(map.removed.includes(oldOutline), 'outline removed from its owning map, not the new active map');
    assert.equal(T.state.boundsMap, nextMap, 'new outline records its owning map');
    assert.notEqual(T.state.boundsLayer, oldOutline, 'identical geometry is rebuilt on a new map');
    const detachedOutline = T.state.boundsLayer;
    nextMap.removeLayer(detachedOutline);
    T.refreshCountryBoundsLayer();
    assert.notEqual(T.state.boundsLayer, detachedOutline, 'an externally detached outline is rebuilt');
    T.unlockCountryView();

    // A selection bbox is never turned into a visible rectangle, anywhere.
    assert.equal(rectangleCalls, 0, 'the bounds overlay never falls back to L.rectangle');

    // Removing twice / without a map is harmless.
    assert.doesNotThrow(() => T.removeCountryBoundsLayer(), 'double remove is a no-op');
    gateSandbox._dlMap = null;
    assert.doesNotThrow(() => T.removeCountryBoundsLayer(), 'no map, no crash');

    // The country outline is readable by the layer window (CORONA's coverage
    // test needs the real shape, not the bbox), and the filter is asked again
    // once that geometry exists.
    assert(typeof gate.featureOf === 'function', 'the gate exposes the selected country outline');
    assert.strictEqual(gate.featureOf('DK'), T.G.byIso['DK'].feature, 'featureOf returns the atlas geometry');
    assert.strictEqual(gate.featureOf('dk'), T.G.byIso['DK'].feature, '…case-insensitively');
    assert.strictEqual(gate.featureOf('ZZ'), null, '…and null for an unknown country');
    assert.strictEqual(gate.featureOf(null), null, '…and null without an ISO');
    const refiltered = [];
    gateSandbox.filterLayersForCountry = iso => refiltered.push(iso);
    gateSandbox._detectlabSelectedCountry = 'DK';
    gateSandbox._detectlabCountryBounds = DK_BBOX;
    T.restrictLeafletToCountry(map, DK_BBOX);
    T.refilterLayersForSelection();
    assert.deepStrictEqual(refiltered, ['DK'], 'a locked selection re-runs the country filter when its geometry arrives');
    T.unlockCountryView();
    T.refilterLayersForSelection();
    assert.deepStrictEqual(refiltered, ['DK'], 'an unlocked view is never re-filtered');
    delete gateSandbox.filterLayersForCountry;
    console.log('  ✓ bounds overlay: outline only (no bbox rectangle), refreshed on geometry, cleared on unlock');
    console.log('  ✓ the country outline is exposed and the layer filter re-runs when it arrives');
}

/* ══════════════════════════════════════════════════════════════════════
   7. "Satellite imagery 60's" is listed only where CORONA really has
      imagery — never on the Europe-wide rectangle alone
   ══════════════════════════════════════════════════════════════════════ */
// The real geometry helpers of js/corona-wms-layer.js, loaded against a
// minimal Leaflet stub (the module only needs L.TileLayer.WMS.extend and
// L.extend at load time).
function loadCoronaAtlas() {
    function classExtend(proto) {
        function SubClass() { if (this.initialize) this.initialize.apply(this, arguments); }
        SubClass.prototype = Object.create(this.prototype || {});
        for (const k in proto) SubClass.prototype[k] = proto[k];
        return SubClass;
    }
    function WMSBase(url, options) { this._url = url; this.options = options || {}; }
    WMSBase.extend = classExtend;
    const stub = {
        console,
        L: {
            extend: (target, ...rest) => { rest.forEach(src => Object.assign(target, src || {})); return target; },
            TileLayer: { WMS: WMSBase },
            latLngBounds: () => ({}),
            layerGroup: () => ({}),
            tileLayer: { wms: () => ({}) }
        },
        encodeURIComponent,
        Promise,
        Object
    };
    stub.window = stub;
    stub.self = stub;
    vm.createContext(stub);
    vm.runInContext(read('js/corona-wms-layer.js'), stub, { filename: 'js/corona-wms-layer.js' });
    return stub.CoronaAtlas;
}
const Atlas = loadCoronaAtlas();

// Crude but real geography: Jutland, Zealand, Bornholm — and the sea between
// them, where a pass can cross Denmark's bounding box without imaging any
// Danish land.
const DK_OUTLINE = {
    type: 'MultiPolygon',
    coordinates: [
        [[[8.1, 54.6], [9.9, 54.6], [10.9, 56.0], [10.6, 57.7], [8.1, 57.1], [8.1, 54.6]]],
        [[[10.9, 54.9], [12.6, 54.9], [12.6, 56.1], [10.9, 56.1], [10.9, 54.9]]],
        [[[14.7, 54.9], [15.2, 54.9], [15.2, 55.3], [14.7, 55.3], [14.7, 54.9]]]
    ]
};
const RO_OUTLINE = {
    type: 'Polygon',
    coordinates: [[[20.3, 43.6], [29.7, 43.6], [29.7, 48.3], [20.3, 48.3], [20.3, 43.6]]]
};
// Two passes: one over Transylvania, one over the Baltic between Zealand and
// Bornholm (inside the Danish bbox, over water only).
const CORONA_CATALOG = [
    { id: 'ro', location: 'ro-strip', extent: [21.0, 44.0, 27.0, 47.5],
      rings: [[[21.0, 44.0], [27.0, 45.0], [27.0, 47.5], [21.0, 46.5], [21.0, 44.0]]], images: [] },
    { id: 'baltic', location: 'baltic-strip', extent: [13.0, 54.5, 13.4, 55.6],
      rings: [[[13.0, 54.5], [13.4, 54.5], [13.4, 55.6], [13.0, 55.6], [13.0, 54.5]]], images: [] }
];

(async function () {
    // (a) Unknown coverage never hides a row.
    {
        const { window, document } = setupPanel();
        // A catalogue request that never answers (still loading / offline).
        window.CoronaAtlas = Object.assign({}, Atlas, { loadCatalog: () => new Promise(() => {}) });
        window._detectlabSelectedCountry = 'DK';
        window._detectlabCountryBounds = DK_BBOX;
        window.filterLayersForCountry('DK');
        assert.equal(unavailable(document, 'satellite60sRow'), false,
            'until the catalogue is known the satellite row is never hidden');
    }

    // (b) With a real catalogue, a country no pass reaches loses the row —
    //     and the country's outline, not its bounding box, decides.
    {
        const { window, document } = setupPanel();
        window.CoronaAtlas = Atlas;
        window._detectlabSelectedCountry = 'DK';
        window._detectlabCountryBounds = DK_BBOX;
        // No geometry yet (atlas still loading): the bbox is generous, and the
        // Baltic strip crosses it, so the row is still listed…
        assert.equal(window._sat60Coverage.adopt({ blocks: CORONA_CATALOG, source: 'test' }), true);
        assert.equal(unavailable(document, 'satellite60sRow'), false,
            'bbox-only fallback: the Baltic strip does cross the Danish bbox');
        // …until the real outline arrives and the filter runs again.
        window.DetectLabGlobeGate = { featureOf: iso => (iso === 'DK' ? { type: 'Feature', properties: {}, geometry: DK_OUTLINE } : null) };
        window.filterLayersForCountry('DK');
        assert.equal(unavailable(document, 'satellite60sRow'), true,
            'Denmark: the strip over the Baltic images no Danish land → no satellite row');
        assert.equal(document.getElementById('satellite60sRow').getAttribute('aria-hidden'), 'true',
            'the hidden satellite row is aria-hidden');

        // A country the catalogue really covers keeps it.
        window._detectlabSelectedCountry = 'RO';
        window._detectlabCountryBounds = RO_BBOX;
        window.DetectLabGlobeGate = { featureOf: iso => (iso === 'RO' ? { type: 'Feature', properties: {}, geometry: RO_OUTLINE } : null) };
        window.filterLayersForCountry('RO');
        assert.equal(unavailable(document, 'satellite60sRow'), false, 'Romania: the Transylvanian pass keeps the row');

        // And one it does not loses it.
        window._detectlabSelectedCountry = 'IT';
        window._detectlabCountryBounds = IT_BBOX;
        window.DetectLabGlobeGate = { featureOf: () => null };
        window.filterLayersForCountry('IT');
        assert.equal(unavailable(document, 'satellite60sRow'), true, 'Italy: no pass reaches it → no satellite row');

        window.unfilterLayersForCountry();
        assert.equal(unavailable(document, 'satellite60sRow'), false, 'exiting the country view restores the row');
    }

    // (c) Every catalogue source unreachable: the raster manager and the
    //     coverage outlines draw from the built-in safety net, so the row is
    //     offered exactly where that list reaches — still never in Denmark.
    {
        const { window, document } = setupPanel();
        // A catalogue request that never answers (offline / proxy down).
        window.CoronaAtlas = Object.assign({}, Atlas, { loadCatalog: () => new Promise(() => {}) });
        window._detectlabSelectedCountry = 'DK';
        window._detectlabCountryBounds = DK_BBOX;
        assert.equal(window._sat60Coverage.adopt({ blocks: Atlas.FALLBACK_BLOCKS, source: 'fallback' }), true);
        window.filterLayersForCountry('DK');
        assert.equal(unavailable(document, 'satellite60sRow'), true,
            'on the fallback list Denmark lists no satellite row either');
        window._detectlabSelectedCountry = 'RO';
        window._detectlabCountryBounds = RO_BBOX;
        window.filterLayersForCountry('RO');
        assert.equal(unavailable(document, 'satellite60sRow'), false,
            'Romania — where the fallback passes are — keeps it');
        assert.equal(window._sat60Coverage.adopt({ blocks: [], source: 'x' }), false,
            'an empty catalogue proves nothing');
        assert.equal(window._sat60Coverage.blocks(), Atlas.FALLBACK_BLOCKS,
            'and leaves the known coverage in place');
    }

    // (d) The viewport rule in the free view: the row follows the footprints.
    {
        const { window, document, context } = setupPanel();
        window.CoronaAtlas = Object.assign({}, Atlas, { loadCatalog: () => new Promise(() => {}) });
        window._sat60Coverage.adopt({ blocks: CORONA_CATALOG, source: 'test' });
        context.map.bounds = latLngBounds([[55.5, 8.2], [57.5, 10.5]]);      // Jutland: no pass here
        window.checkLayerVisibility();
        assert.equal(document.getElementById('satellite60sRow').classList.contains(VIEWPORT_UNAVAILABLE), true,
            'a view over Jutland lists no satellite row');
        context.map.bounds = latLngBounds([[45.0, 23.0], [46.0, 25.0]]);     // inside the Transylvanian strip
        window.checkLayerVisibility();
        assert.equal(document.getElementById('satellite60sRow').classList.contains(VIEWPORT_UNAVAILABLE), false,
            'a view inside a pass lists it');
        context.map.bounds = latLngBounds([[54.6, 12.8], [55.4, 13.6]]);     // the Baltic strip itself
        window.checkLayerVisibility();
        assert.equal(document.getElementById('satellite60sRow').classList.contains(VIEWPORT_UNAVAILABLE), false,
            'a view that shows a pass — even over the sea — lists it');
    }

    // (e) The lazy load: a country selection asks for the catalogue once and
    //     the row is corrected as soon as it answers.
    {
        const { window, document } = setupPanel();
        let calls = 0;
        window.CoronaAtlas = Object.assign({}, Atlas, {
            loadCatalog: () => { calls++; return Promise.resolve({ blocks: CORONA_CATALOG, source: 'test' }); }
        });
        window._detectlabSelectedCountry = 'DK';
        window._detectlabCountryBounds = DK_BBOX;
        window.DetectLabGlobeGate = { featureOf: iso => (iso === 'DK' ? { type: 'Feature', properties: {}, geometry: DK_OUTLINE } : null) };
        window.filterLayersForCountry('DK');
        assert.equal(calls, 1, 'selecting a country requests the catalogue');
        assert.equal(unavailable(document, 'satellite60sRow'), false, 'nothing is hidden while the answer is pending');
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(unavailable(document, 'satellite60sRow'), true, 'the row is corrected when the catalogue arrives');
        window.filterLayersForCountry('DK');
        window.checkLayerVisibility();
        assert.equal(calls, 1, 'the catalogue is requested once, not on every filter pass');
    }
    console.log('  ✓ Satellite imagery 60\'s: listed only where a real CORONA pass reaches the country / the view (unknown coverage never hides it)');

    console.log('\nAll country layer-filter + bounds tests passed ✔');
})().catch(function (err) {
    console.error(err);
    process.exit(1);
});
