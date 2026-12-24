/* UNESCO World Heritage + Components in Heritage (v504) — the two
 * terrain-viewer vector layers wired into js/heritage-global.js as
 * external sources (GeoJSON sites / PMTiles components) and rendered by
 * the declarative popup spec in js/heritage-popup.js. heritage-global is
 * loaded under vm with a stubbed Leaflet/DOM; the specs it carries are
 * fed to specHTML and the HTML is asserted. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function stubEl() {
    return {
        style: {}, dataset: {}, children: [], textContent: '', hidden: false, checked: false,
        classList: { toggle() {}, add() {}, remove() {} },
        appendChild(c) { this.children.push(c); return c; },
        append(c) { this.children.push(c); },
        setAttribute() {}, addEventListener() {},
        querySelector() { return stubEl(); },
    };
}
const byId = {
    globalHeritageRow: stubEl(),
    globalHeritageSubLayers: stubEl(),
    globalHeritageExpand: stubEl(),
    globalHeritageTitle: stubEl(),
};
const leaflet = {
    on() {}, getZoom: () => 6, getCenter: () => ({ lat: 45.65, lng: 25.6 }),
    getSize: () => ({ x: 900, y: 700 }), getZoomScale: () => 1,
    getContainer: () => stubEl(),
};
const root = {
    _dlMap: leaflet,
    pmtiles: {},
    _currentLang: () => 'en',
};
const doc = {
    documentElement: { lang: 'en' },
    getElementById: (id) => byId[id] || null,
    createElement: () => stubEl(),
    addEventListener() {},
    head: { appendChild() {} },
};
const sandbox = { window: root, document: doc, console, URL, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {} };
vm.runInNewContext(fs.readFileSync('js/heritage-popup.js', 'utf8'), sandbox);
vm.runInNewContext(fs.readFileSync('js/heritage-global.js', 'utf8'), sandbox);

const H = root.DetectLabHeritage;
assert.ok(H, 'DetectLabHeritage exposed');
const specHTML = root.DetectLabHeritagePopups._test.specHTML;
assert.equal(typeof specHTML, 'function');

const ids = H.sources.map((s) => s.id);
assert.equal(JSON.stringify(ids.slice(-2)), JSON.stringify(['unesco-wh', 'unesco-components']), 'UNESCO pair appended, existing four untouched');
assert.equal(ids.length, 6);
const wh = H.sources.find((s) => s.id === 'unesco-wh');
const comp = H.sources.find((s) => s.id === 'unesco-components');
assert.equal(wh.kind, 'geojson');
assert.ok(wh.url.includes('unesco-open-sites.geojson'));
assert.equal(comp.kind, 'pmtiles');
assert.ok(comp.url.includes('unesco-open-components.pmtiles'));
assert.equal(comp.sourceLayer, 'components');
assert.equal(comp.minzoom, 0);
assert.equal(comp.maxzoom, 9);
for (const colour of ['#dc2626', '#f59e0b', '#16a34a', '#7c3aed']) {
    assert.ok(JSON.stringify(wh.paint).includes(colour), colour + ' in sites paint');
    assert.ok(JSON.stringify(comp.paint).includes(colour), colour + ' in components paint');
}
assert.ok(JSON.stringify(comp.paint).includes('point_count'), 'cluster radius reads point_count');

/* ── World Heritage popup ──────────────────────────────────────────────── */
const ctx = { iso: 'RO', name: 'Romania' };
const danger = specHTML({
    name_en: 'Old Town of Brasov', name_fr: 'Vieille ville de Brasov', states: 'Romania',
    category: 'Cultural', inscribed: '1999', danger: 'true', danger_list: '1999-2001',
    criteria: '(ii)(iii)', region: 'Europe', components_count: '1', area_ha: '56.4',
    transboundary: 'false', short_description_en: 'A fortified town.',
    main_image_url: 'https://example.org/brasov.jpg', property_id: '1234', iso_codes: 'RO',
    url: 'https://whc.unesco.org/en/list/1234',
}, wh.popup, ctx);
assert.ok(danger.includes('Old Town of Brasov'), 'title from name_en');
assert.ok(danger.includes('Vieille ville de Brasov'), 'French name as local line');
assert.ok(danger.includes('brasov.jpg'), 'photo rendered');
assert.ok(danger.includes('In danger'), 'danger badge');
assert.ok(!danger.includes('<b>In danger</b>'), 'danger row folded into the badge');
assert.ok(danger.includes('56.4 ha'), 'area suffix');
assert.ok(danger.includes('href="https://whc.unesco.org/en/list/1234"'), 'UNESCO link from url field');
assert.ok(!danger.includes('<b>property_id</b>') && !danger.includes('<b>iso_codes</b>'), 'hidden fields stay hidden');
assert.ok(!danger.includes('main_image_url'), 'image field not listed as a row');

const safe = specHTML({
    name_en: 'X', category: 'Natural', danger: 'false', inscribed: '2001',
    url: 'https://evil.example/list/1', property_id: '77',
}, wh.popup, ctx);
assert.ok(!safe.includes('is-damaged'), 'no badge when not in danger');
assert.ok(!safe.includes('evil.example'), 'link pattern rejects a non-UNESCO url');

/* ── Components popup ──────────────────────────────────────────────────── */
const compHtml = specHTML({
    name: 'Frontier stretch A', site_name: 'Danube Limes', site_name_fr: 'Limes du Danube',
    ref: '1710', category: 'Cultural', danger: 'false', point_count: '7',
    property_id: '1710', clustered: 'true', sqrt_point_count: '2.6',
}, comp.popup, ctx);
assert.ok(compHtml.includes('Frontier stretch A'), 'component title');
assert.ok(compHtml.includes('Danube Limes'), 'subtitle = the property');
assert.ok(compHtml.includes('Components merged here') && compHtml.includes('</b> 7<'), 'cluster count row');
assert.ok(compHtml.includes('href="https://whc.unesco.org/en/list/1710"'), 'link built from property_id');
assert.ok(!compHtml.includes('<b>clustered</b>') && !compHtml.includes('sqrt_point_count'), 'internal fields hidden');

console.log('test-heritage-unesco: PASS');
