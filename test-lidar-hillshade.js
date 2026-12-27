'use strict';
/*
 * test-lidar-hillshade.js
 * ───────────────────────
 * The Romanian LiDAR layers the Hillshade row of the Visualization panel can
 * be drawn from (js/lidar-hillshade.js): the eight layers and the four counties
 * left out, the paint the row's settings put on a tile, the flat tone each
 * layer is read against, the tiles (fetched once, repainted from what is held),
 * the raster layers js/terrain-gl.js stacks, and the elevation select of the
 * row's settings, built by the real panel.
 *
 * Run:  node test-lidar-hillshade.js
 *       node test-lidar-hillshade.js --panel   (the panel section alone)
 */
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');

/* The real panel (js/terrain-options.js), built against a DOM small enough to
 * run in Node: every element is a plain object that keeps its children, its
 * attributes and its dataset. It runs in a process of its own, so the stand-ins
 * the other sections install (fetch, document, L) are not in its way. */
function panel() {
    function makeEl(tag) {
        const t = { tagName: tag, children: [], dataset: {}, attributes: {}, value: '', textContent: '', hidden: false, className: '', checked: false, type: '', parentNode: null };
        t.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
        t.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
        t.append = (...els) => {
            for (const el of els) {
                t.children.push(el);
                if (el) el.parentNode = t;
            }
            return t;
        };
        t.appendChild = t.append;
        t.prepend = (...els) => {
            t.children.unshift(...els);
            for (const el of els) if (el) el.parentNode = t;
            return t;
        };
        t.replaceChildren = (...els) => {
            t.children = [];
            return t.append(...els);
        };
        t.insertBefore = (el) => {
            t.children.unshift(el);
            el.parentNode = t;
            return el;
        };
        t.setAttribute = (name, value) => {
            t.attributes[name] = value;
        };
        t.getAttribute = (name) => t.attributes[name];
        t.addEventListener = () => {};
        t.removeEventListener = () => {};
        t.contains = () => false;
        t.remove = () => {};
        t.focus = () => {};
        t.select = () => {};
        t.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 });
        t.getContext = () => ({ clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, setLineDash() {}, closePath() {}, save() {}, restore() {}, translate() {}, scale() {}, fillText() {}, measureText: () => ({ width: 10 }) });
        const matches = (el, selector) => {
            const attr = /^\[data-([a-z-]+)="([^"]*)"\]$/.exec(selector);
            if (attr) return el.dataset[attr[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] === attr[2];
            const parts = selector.split('.');
            const name = parts.shift();
            if (name && el.tagName !== name) return false;
            const classes = String(el.className || '').split(/\s+/);
            return parts.every((c) => classes.includes(c));
        };
        const walk = (el, selector, out) => {
            for (const child of el.children) {
                if (matches(child, selector)) out.push(child);
                walk(child, selector, out);
            }
            return out;
        };
        t.querySelector = (selector) => walk(t, selector, [])[0] || null;
        t.querySelectorAll = (selector) => walk(t, selector, []);
        const own = () => t.children.flatMap((child) => (child.tagName === 'optgroup' ? child.children : [child]));
        Object.defineProperty(t, 'options', { get: () => own().filter((el) => el.tagName === 'option') });
        Object.defineProperty(t, 'firstElementChild', { get: () => t.children[0] });
        Object.defineProperty(t, 'lastElementChild', { get: () => t.children[t.children.length - 1] });
        /* The light pad writes an SVG as a string: enough of a parser for it. */
        Object.defineProperty(t, 'innerHTML', {
            get: () => t.html || '',
            set: (html) => {
                t.html = html;
                t.children = [];
                const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link']);
                const stack = [t];
                const tagRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
                let m;
                while ((m = tagRe.exec(html))) {
                    const [, closing, name, attrs, selfClosing] = m;
                    if (closing) {
                        if (stack.length > 1) stack.pop();
                        continue;
                    }
                    const el = makeEl(name);
                    const attrRe = /([a-zA-Z-:]+)="([^"]*)"/g;
                    let a;
                    while ((a = attrRe.exec(attrs))) {
                        if (a[1] === 'class') el.className = a[2];
                        else el.setAttribute(a[1], a[2]);
                    }
                    stack[stack.length - 1].append(el);
                    if (!selfClosing && !VOID.has(name)) stack.push(el);
                }
            }
        });
        return t;
    }

    global.window = global;
    global.document = { createElement: makeEl, createElementNS: (_, name) => makeEl(name), activeElement: null, addEventListener() {}, removeEventListener() {} };
    global.requestAnimationFrame = () => 0;
    global.cancelAnimationFrame = () => {};
    window._currentLang = () => 'en';
    const sources = () => ({
        'dem-a': { label: 'DEM A', attribution: '© A' },
        'dem-b': { label: 'DEM B', attribution: '© B' }
    });
    window.terrainRasterSources = sources;
    window.DLTerrainRamps = {
        categories: [['classic', 'Classic']],
        list: () => ['classic/terrain'],
        get: (id) => ({ name: id, discrete: false, stops: [[0, '#000000'], [1, '#ffffff']] }),
        resolve: () => ({ stops: [[0, '#000000'], [1, '#ffffff']], discrete: false, lo: 0, hi: 1 }),
        stopsOf: () => [[0, '#000000'], [1, '#ffffff']],
        gradient: () => 'linear-gradient(#000, #fff)'
    };
    const H = require('./js/lidar-hillshade.js');
    window.DLLidarHillshade = H;
    window._lidarSubLayers = Object.fromEntries(
        H.KEYS.map((key) => [key, { url: 'https://tiles.arcgis.com/tiles/x/arcgis/rest/services/' + key + '/MapServer/tile/{z}/{y}/{x}', label: H.NAMES[key].split('|')[0] }])
    );
    require('./js/terrain-options.js');

    const panels = {};
    for (const id of ['base', 'shade', 'hypsometry', 'relief', 'analysis', 'lighting', 'contours', 'background']) panels[id] = makeEl('div');
    const calls = [];
    const options = window.buildTerrainOptions({ base: { range: { value: '100' } } }, panels, (...args) => calls.push(args));

    /* The elevation select: the sources, then the group of LiDAR layers. */
    const select = panels.shade.querySelector('[data-param="source"]');
    assert(select, 'the Hillshade settings have the elevation select');
    assert.deepStrictEqual(select.children.map((el) => el.tagName), ['option', 'option', 'optgroup'], 'the sources first, then one group');
    const group = select.children[2];
    assert.strictEqual(group.attributes.label, 'LiDAR Romania', 'the group is LiDAR Romania');
    assert.deepStrictEqual(
        group.children.map((option) => option.value),
        H.KEYS.map((key) => 'lidar:' + key),
        'one option per layer: the eight, and not the four counties'
    );
    assert.deepStrictEqual(
        group.children.map((option) => option.textContent),
        ['CS', 'Romania 2-5m/pixel', 'Romania 5m/pixel', 'Romania 1m/pixel agregare', 'CS - LAKI III', 'DJ - LAKI III', 'GJ - LAKI III', 'MH - LAKI III']
    );
    assert.strictEqual(select.value, 'dem-a', 'it starts on the first elevation source');
    assert.strictEqual(options.settings.shade.source, 'dem-a');
    assert.strictEqual(options.settings.shade.lidar, '');

    /* A LiDAR layer is chosen: the elevation source the other modes read stays. */
    const notes = panels.shade.children.filter((el) => String(el.className).includes('vm-note'));
    assert.strictEqual(notes.length, 3, 'one note without the elevation archive, one with it, plus the Default tick tip');
    assert(notes[2].textContent.includes('exactly as published on ArcGIS'), 'the tick tip says what ticking does');
    const shown = () => notes.filter((el) => !el.hidden);
    const credit = panels.shade.querySelector('.vm-credit');
    assert.strictEqual(shown().length, 0, 'nothing is said about LiDAR while a source is chosen');
    select.value = 'lidar:cs917';
    select.onchange();
    assert.strictEqual(options.settings.shade.lidar, 'cs917', 'the row is told which layer to draw');
    assert.strictEqual(options.settings.shade.source, 'dem-a', 'and the elevation source of every other mode does not move');
    assert.strictEqual(select.value, 'lidar:cs917', 'the select keeps showing it');
    assert.deepStrictEqual(calls, [['shade', 'source', 'shade']], 'the row is asked to rebuild itself');
    assert.strictEqual(credit.textContent, '© LIDAR CS - LAKI III', 'the credit is the layer\'s');
    /* No archive in this page: the tiles are the provider's own hillshades. */
    assert.strictEqual(shown().length, 1, 'and one note says what the light does not do');
    assert(shown()[0].textContent.includes('the relief is lit live from the elevation source above'));
    assert(shown()[0].textContent.includes('The other modes keep the elevation source you had'));
    /* With the archive, the relief is lit live from it. */
    window.DetectLabLidar = { isConfigured: () => true };
    options.update();
    assert.strictEqual(shown().length, 1, 'still one note');
    assert(shown()[0].textContent.includes('the relief is lit live from the LiDAR elevation archive'));
    assert(shown()[0].textContent.includes('the provider\'s own hillshade is drawn instead, with its light already in it'));
    delete window.DetectLabLidar;
    options.update();
    assert.strictEqual(shown().length, 1);
    assert(shown()[0].textContent.includes('the relief is lit live from the elevation source above'));

    /* The Reset button and the Default settings tick. */
    const resetButtons = panels.shade.querySelectorAll('.vm-reset');
    assert.strictEqual(resetButtons.length, 1, 'the Hillshade group carries its Reset to default button');
    assert(resetButtons[0].textContent.includes('Reset to default'), 'labelled as such');
    options.setLight(123, 30);
    options.settings.shade.exaggeration = 0.3;
    options.update();
    assert.strictEqual(options.settings.shade.azimuth, 123);
    resetButtons[0].onclick();
    assert.strictEqual(options.settings.shade.azimuth, 315, 'Reset puts the light back to its default');
    assert.strictEqual(options.settings.shade.exaggeration, 1, 'and the rest of the group with it');
    const defaultTick = panels.shade.querySelector('[data-param="lidarDefault"]');
    assert(defaultTick, 'the Default settings tick is in the Hillshade options');
    assert.strictEqual(defaultTick.parentNode.parentNode.hidden, false, 'shown while a LiDAR layer is chosen');
    options.setLight(222, 33);
    options.settings.shade.exaggeration = 0.4;
    options.update();
    defaultTick.checked = true;
    defaultTick.onchange();
    assert.strictEqual(options.settings.shade.azimuth, 315, 'ticking Default settings puts the row back to its defaults');
    assert.strictEqual(options.settings.shade.exaggeration, 1);
    assert.strictEqual(options.settings.shade.lidar, 'cs917', 'the chosen LiDAR layer is kept');
    assert.strictEqual(options.settings.shade.lidarDefault, true, 'the tick is a setting now, not a one-time action');
    assert.strictEqual(defaultTick.checked, true, 'and the box stays ticked');
    /* Untick: the settings from before the tick come back. */
    defaultTick.checked = false;
    defaultTick.onchange();
    assert.strictEqual(options.settings.shade.lidarDefault, false, 'unticked again');
    assert.strictEqual(defaultTick.checked, false, 'and the box shows it');
    assert.strictEqual(options.settings.shade.azimuth, 222, 'unticking restores the light from before the tick');
    assert.strictEqual(options.settings.shade.exaggeration, 0.4, 'and the rest of the group with it');
    assert.strictEqual(options.settings.shade.lidar, 'cs917', 'the layer is still the chosen one');

    /* An elevation source is chosen again. */
    select.value = 'dem-b';
    select.onchange();
    assert.strictEqual(options.settings.shade.source, 'dem-b');
    assert.strictEqual(options.settings.shade.lidar, '');
    assert.strictEqual(select.value, 'dem-b');
    assert.strictEqual(shown().length, 0);
    assert.strictEqual(credit.textContent, '© B');

    /* A source of your own, added later, joins the list above the group. */
    window.terrainRasterSources = () => ({ ...sources(), 'custom:1': { label: 'My DEM', attribution: '© me' } });
    options.update();
    assert.deepStrictEqual(select.children.map((el) => el.tagName), ['option', 'option', 'option', 'optgroup']);
    assert.deepStrictEqual(select.options.map((option) => option.value).slice(0, 3), ['dem-a', 'dem-b', 'custom:1']);
    assert.strictEqual(select.value, 'dem-b');

    console.log('PASS: the elevation select of the Hillshade row lists the eight LiDAR layers (panel)');
}

async function main() {
    if (process.argv.includes('--panel')) return panel();
    const html = read('index.html');
    const sw = read('sw.js');
    const mapApp = read('js/map-app.js');
    const options = read('js/terrain-options.js');
    const modes = read('js/visualization-modes.js');
    const gl = read('js/terrain-gl.js');

    /* ── 1. the shell that serves the new files ─────────────────────────── */
    for (const asset of [
        'js/lidar-hillshade.js?v=4',
        'js/map-app.js?v=20261226-bukowina1856-premium',
        'js/visualization-modes.js?v=20261227-mobile-viz-area',
        'js/terrain-options.js?v=18',
        'js/terrain-tiles.js?v=13',
        'js/terrain-gl.js?v=20261227-mobile-viz-area'
    ]) {
        assert(html.includes('src="' + asset + '"') && sw.includes("'" + asset + "'"), asset + ' is tagged in index.html and precached');
    }
    assert(/CACHE_NAME = 'detectlab-v(4[8-9]\d|[5-9]\d\d)-/.test(sw), 'the service worker cache is v485 or newer');
    assert(
        html.indexOf('src="js/lidar-hillshade.js') < html.indexOf('src="js/terrain-options.js') &&
            html.indexOf('src="js/lidar-hillshade.js') < html.indexOf('src="js/terrain-gl.js'),
        'the layers are loaded before the options and the engine that read them'
    );

    /* ── 2. the layers: the catalogue of js/map-app.js, read as it is ────── */
    global.window = global;
    global.location = { protocol: 'http:' };
    const catalogText = mapApp.slice(mapApp.indexOf('var LIDAR_SUB_LAYERS = {'), mapApp.indexOf('var LIDAR_COUNTRY_TOGGLE_IDS'));
    const catalogEntry = (key) => {
        const start = catalogText.indexOf('\n                ' + key + ': {');
        assert(start !== -1, key + ' is an entry of LIDAR_SUB_LAYERS');
        const body = catalogText.slice(start, catalogText.indexOf('\n                },', start));
        const field = (name) => {
            const m = new RegExp('\\b' + name + ":\\s*(?:'([^']*)'|(-?\\d+(?:\\.\\d+)?))").exec(body);
            return m ? (m[1] !== undefined ? m[1] : Number(m[2])) : undefined;
        };
        return { label: field('label'), url: field('url'), minZoom: field('minZoom'), maxNativeZoom: field('maxNativeZoom') };
    };
    const H = require('./js/lidar-hillshade.js');
    assert.strictEqual(H, global.DLLidarHillshade, 'the module is window.DLLidarHillshade');
    assert.deepStrictEqual(H.KEYS, ['cs', 'ro2m', 'ro5m', 'ro1m', 'cs917', 'dj917', 'gj917', 'mh917'], 'the eight layers, in the order they are stacked');
    for (const key of ['bh', 'ar', 'ab', 'hd']) {
        assert(catalogText.includes('\n                ' + key + ': {'), key + ' is still in the LiDAR panel');
        assert(!H.KEYS.includes(key), key + ' is not part of the Hillshade row');
        assert.strictEqual(H.layer(key), null, key + ' has no hillshade layer');
    }
    assert(mapApp.includes('window._lidarSubLayers = LIDAR_SUB_LAYERS;'), 'the catalogue is handed to the Hillshade row');
    const catalog = {};
    for (const key of H.KEYS) catalog[key] = catalogEntry(key);
    global._lidarSubLayers = catalog;
    for (const key of H.KEYS) {
        const def = H.layer(key);
        assert(def, key + ' has a hillshade layer');
        assert.strictEqual(def.url, catalog[key].url, key + ": the URL is the catalogue's");
        assert.strictEqual(def.minzoom, catalog[key].minZoom || 0, key + ": the first level is the catalogue's");
        assert.strictEqual(def.maxzoom, catalog[key].maxNativeZoom || 18, key + ": the last level is the catalogue's");
        const [w, s, e, n] = def.bounds;
        assert(w > 19 && e < 31 && s > 43 && n < 49 && w < e && s < n, key + ': the extent is in Romania: ' + JSON.stringify(def.bounds));
        assert(
            /^https:\/\/tiles\.arcgis\.com\/tiles\/[A-Za-z0-9]+\/arcgis\/rest\/services\/[A-Za-z0-9_]+\/MapServer\/tile\/\{z\}\/\{y\}\/\{x\}$/.test(def.url),
            key + ': an ArcGIS tile service'
        );
    }
    // A European entry (a factory, no URL) is not a layer of this row.
    global._lidarSubLayers = { ...catalog, nlAhn: { label: 'NL', factory: 'netherlands' } };
    assert.strictEqual(H.layer('nlAhn'), null);
    global._lidarSubLayers = { ...catalog, cs917: { label: 'CS - LAKI III' } };
    assert.strictEqual(H.layer('cs917'), null, 'an entry without a tile URL is not a layer');
    global._lidarSubLayers = catalog;
    assert.strictEqual(
        H.tileUrl(H.layer('cs917'), 14, 9202, 5877),
        catalog.cs917.url.replace('{z}', '14').replace('{y}', '5877').replace('{x}', '9202'),
        "the tile URL is the catalogue's, with z, row and column in its own order"
    );

    /* ── 3. the paint: the row's settings on a tile ─────────────────────── */
    const shade = { method: 'combined', shadow: '#102030', highlight: '#f0e0d0', accent: '#7f7f7f', exaggeration: 1, azimuth: 135, altitude: 20 };
    const at = (table, y) => Array.from(table.slice(y * 4, y * 4 + 4));
    const SHADOW = [16, 32, 48];
    const HIGHLIGHT = [240, 224, 208];
    const NONE = []; // a layer that was read and has no backdrop
    const p1 = H.params(shade, 0.5);
    assert.deepStrictEqual(p1, { method: 'combined', shadow: SHADOW, highlight: HIGHLIGHT, accent: [127, 127, 127], opacity: 0.5, exaggeration: 1 });
    const table = H.lut(p1, 180 / 255, NONE);
    assert.deepStrictEqual(at(table, 180).slice(3), [0], 'flat ground is transparent');
    assert.deepStrictEqual(at(table, 172).slice(3), [0], 'and so is the tone just under it');
    assert.deepStrictEqual(at(table, 0), [...SHADOW, 128], "the deepest shadow is the shadow colour, at the row's opacity");
    assert.deepStrictEqual(at(table, 255), [...HIGHLIGHT, 128], 'the brightest slope is the highlight colour');
    assert.deepStrictEqual(at(table, 86).slice(0, 3), SHADOW, 'below the flat tone it is the shadow colour');
    assert.deepStrictEqual(at(table, 221).slice(0, 3), HIGHLIGHT, 'above it the highlight colour');
    assert(at(table, 86)[3] > 60 && at(table, 86)[3] < 68 && at(table, 221)[3] > 60 && at(table, 221)[3] < 68, 'half way is half the strength');
    assert(at(table, 90)[3] < at(table, 60)[3] && at(table, 60)[3] < at(table, 30)[3], 'the darker the tone, the stronger the shadow');
    assert(at(table, 210)[3] < at(table, 230)[3] && at(table, 230)[3] < at(table, 250)[3], 'the lighter the tone, the stronger the highlight');
    // The light is not in the paint: the same tile under another azimuth and altitude.
    assert.deepStrictEqual(H.lut(H.params({ ...shade, azimuth: 20, altitude: 80 }, 0.5), 180 / 255, NONE), table);
    // Exaggeration scales the strength; at 0 nothing is drawn.
    const half = H.lut(H.params({ ...shade, exaggeration: 0.5 }, 0.5), 180 / 255, NONE);
    assert.deepStrictEqual(at(half, 0), [...SHADOW, 64]);
    assert.deepStrictEqual(at(half, 90).slice(0, 3), SHADOW);
    assert(at(half, 90)[3] > 26 && at(half, 90)[3] < 34);
    assert.strictEqual(at(H.lut(H.params({ ...shade, exaggeration: 0 }, 1), 180 / 255, NONE), 0)[3], 0);
    // Standard: the accent colour eases in with the slope.
    const standard = H.lut(H.params({ ...shade, method: 'standard' }, 1), 180 / 255, NONE);
    assert.deepStrictEqual(at(standard, 180), [0, 0, 0, 0], 'flat ground is transparent in every method');
    const mid = at(standard, 86);
    assert(mid[3] > 180 && mid[3] < 215 && mid[0] > 16 && mid[0] < 127, 'a half slope is partly the accent colour: ' + mid);
    assert.deepStrictEqual(at(standard, 0), [...SHADOW, 255], 'and the steepest shadow is the shadow colour');
    // The two presets carry their own colours and, as on the row's own hillshade, ignore the opacity.
    const aspect = H.params({ ...shade, method: 'aspect' }, 0.25);
    assert.strictEqual(aspect.opacity, 1);
    assert.deepStrictEqual(aspect.shadow, [112, 48, 223], "the mean of the aspect palette's shadows");
    assert.deepStrictEqual(aspect.highlight, [144, 207, 32], 'and of its highlights');
    assert.deepStrictEqual(at(H.lut(H.params({ ...shade, method: 'duotone' }, 0.25), 180 / 255, NONE), 0), [92, 53, 23, 255]);
    // A backdrop (white where there is no data) is left transparent whatever the flat tone is.
    const white = H.lut(p1, 180 / 255, [[253, 255]]);
    assert.deepStrictEqual(at(white, 255), [0, 0, 0, 0]);
    assert.deepStrictEqual(at(white, 250), [...HIGHLIGHT, 118]);
    assert.deepStrictEqual(at(H.lut(p1, 180 / 255), 255), [0, 0, 0, 0], 'until a layer has been read, white is taken for its backdrop');
    // paint(): the tile's own alpha is kept, and the tile as published is not touched.
    // black, white, the flat tone, and a half-transparent dark pixel
    const published = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 180, 180, 180, 255, 60, 60, 60, 128]);
    const source = { data: new Uint8ClampedArray(published), width: 2, height: 2 };
    const copy = { data: new Uint8ClampedArray(source.data), width: 2, height: 2 };
    H.paint(copy, p1, 180 / 255, NONE);
    assert.deepStrictEqual(Array.from(copy.data.slice(0, 4)), [...SHADOW, 128], 'a black pixel becomes the shadow colour at the row\'s opacity');
    assert.deepStrictEqual(Array.from(copy.data.slice(4, 8)), [...HIGHLIGHT, 128]);
    assert.strictEqual(copy.data[11], 0, 'a flat pixel is transparent');
    assert.deepStrictEqual(Array.from(copy.data.slice(12, 16)).slice(0, 3), SHADOW);
    assert(copy.data[15] > 40 && copy.data[15] < 45, 'a half-transparent pixel stays half-transparent: ' + copy.data[15]);
    assert.deepStrictEqual(Array.from(source.data), Array.from(published), 'the pixels as published are not modified (the caller paints a copy)');
    /* Default settings ticked: the tile exactly as published on ArcGIS — no
       row colours, no exaggeration, no row opacity, backdrop included. */
    const rawParams = H.params({ ...shade, lidarDefault: true }, 0.25);
    assert.strictEqual(rawParams.raw, true, 'the ticked params are the raw ones');
    assert.strictEqual(rawParams.opacity, 1, 'the row opacity does not touch a raw tile');
    assert.strictEqual(rawParams.exaggeration, 1, 'nor does exaggeration');
    assert.deepStrictEqual(at(H.lut(rawParams, 180 / 255, NONE), 60), [60, 60, 60, 255], 'the raw LUT is the identity: grey stays grey');
    assert.deepStrictEqual(at(H.lut(rawParams, 180 / 255, [[253, 255]]), 255), [255, 255, 255, 255], 'even the backdrop tone stays as published (the tile alpha says where data is)');
    const rawCopy = { data: new Uint8ClampedArray(published), width: 2, height: 2 };
    H.paint(rawCopy, rawParams, 180 / 255, NONE);
    assert.deepStrictEqual(Array.from(rawCopy.data), Array.from(published), 'raw paint leaves the published pixels untouched');
    const rawTransparent = { data: new Uint8ClampedArray([200, 200, 200, 0, 90, 90, 90, 255]), width: 2, height: 1 };
    H.paint(rawTransparent, rawParams, 180 / 255, NONE);
    assert.deepStrictEqual(Array.from(rawTransparent.data), [0, 0, 0, 0, 90, 90, 90, 255], 'a transparent pixel is emptied, an opaque one kept verbatim');
    // isBlank(): what a service answers where it has nothing.
    assert.strictEqual(H.isBlank({ data: new Uint8ClampedArray(4 * 16) }), true, 'nothing opaque');
    assert.strictEqual(H.isBlank({ data: new Uint8ClampedArray(4 * 16).fill(255) }), true, 'one single tone');
    const twoTones = new Uint8ClampedArray(4 * 16).fill(255);
    twoTones.set([0, 0, 0, 255], 40);
    assert.strictEqual(H.isBlank({ data: twoTones }), false);

    /* ── 4. the flat tone: what the tiles of a layer say about it ───────── */
    const SIZE = 256;
    /* A tile from a list of [share, lo, hi] bands: a tone uniform in each band. */
    const tile = (bands) => {
        const data = new Uint8ClampedArray(SIZE * SIZE * 4);
        let seed = 12345;
        const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
        const total = bands.reduce((s, b) => s + b[0], 0);
        for (let i = 0; i < SIZE * SIZE; i++) {
            let pick = random() * total,
                tone = bands[bands.length - 1][1];
            for (const [share, lo, hi] of bands) {
                if (pick < share) {
                    tone = lo + Math.floor(random() * (hi - lo + 1));
                    break;
                }
                pick -= share;
            }
            data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = tone;
            data[i * 4 + 3] = 255;
        }
        return { data, width: SIZE, height: SIZE };
    };
    const readLayer = (key, def, bands) => {
        H._reset();
        for (let i = 0; i < 4; i++) H.neutral(key, def, { z: def.maxzoom, x: 100 + i, y: 200 }, tile(bands));
        return { tone: H.neutralOf(key), backdrop: H.backdropOf(key), version: H.neutralVersion(key) };
    };
    const def = H.layer('cs917');
    const level = (v) => Math.round(v * 255);
    // A standard hillshade over plains: flat ground at 180 is the tone that holds the layer.
    let reading = readLayer('cs917', def, [[60, 177, 183], [20, 100, 140], [20, 215, 250]]);
    assert(Math.abs(level(reading.tone) - 180) <= 4 && reading.backdrop.length === 0, 'plains: flat ground at 180, no backdrop: ' + JSON.stringify(reading));
    // The same hillshade on a white backdrop: white is not data, the relief is read on its own.
    reading = readLayer('cs917', def, [[50, 255, 255], [30, 177, 183], [10, 100, 140], [10, 215, 250]]);
    assert.deepStrictEqual(reading.backdrop, [[253, 255]], 'a white backdrop is recognised');
    assert(Math.abs(level(reading.tone) - 180) <= 4, 'and the relief still has its flat ground at 180: ' + JSON.stringify(reading));
    assert.strictEqual(reading.version, 1, 'the reading moved once');
    // On a black backdrop.
    reading = readLayer('cs917', def, [[50, 0, 0], [30, 177, 183], [10, 100, 140], [10, 215, 250]]);
    assert.deepStrictEqual(reading.backdrop, [[0, 2]], 'a black backdrop is recognised');
    assert(Math.abs(level(reading.tone) - 180) <= 4);
    // Mountains: two humps of slopes and little flat ground. No tone holds the layer: 180 stands.
    reading = readLayer('cs917', def, [[45, 90, 140], [45, 200, 250], [10, 176, 184]]);
    assert.deepStrictEqual(reading, { tone: 180 / 255, backdrop: [], version: 1 }, 'mountains keep the standard flat tone: ' + JSON.stringify(reading));
    // Relief drawn dark on white (flat is white, the slopes are darker): its flat tone is its lightest end.
    reading = readLayer('cs917', def, [[50, 255, 255], [45, 200, 252], [5, 60, 200]]);
    assert.deepStrictEqual(reading.backdrop, [[253, 255]]);
    assert.strictEqual(reading.tone, 0.97, 'dark on white: the flat tone is the lightest end: ' + JSON.stringify(reading));
    const darkOnWhite = H.lut(p1, reading.tone, reading.backdrop);
    assert.deepStrictEqual(at(darkOnWhite, 255), [0, 0, 0, 0], 'white stays transparent');
    assert.strictEqual(at(darkOnWhite, 245)[3], 0, 'and so does the gentlest slope');
    assert.deepStrictEqual(at(darkOnWhite, 128).slice(0, 3), SHADOW, 'a steep slope is shadow');
    assert(at(darkOnWhite, 128)[3] > 50 && at(darkOnWhite, 128)[3] < 70);
    // The reading is per layer; a tile that was read once is not read twice.
    H._reset();
    const dark = tile([[50, 255, 255], [45, 200, 252], [5, 60, 200]]);
    for (let i = 0; i < 3; i++) H.neutral('cs917', def, { z: 17, x: 1 + i, y: 1 }, dark);
    assert.strictEqual(H.neutralVersion('cs917'), 0, 'four tiles are needed before a layer is read');
    assert.strictEqual(H.neutralOf('cs917'), 180 / 255);
    H.neutral('cs917', def, { z: 17, x: 4, y: 1 }, dark);
    assert.strictEqual(H.neutralVersion('cs917'), 1);
    assert.strictEqual(H.neutralOf('cs917'), 0.97);
    H.neutral('cs917', def, { z: 17, x: 4, y: 1 }, tile([[100, 100, 100]]));
    assert.strictEqual(H.neutralVersion('cs917'), 1, 'a tile already read does not move the reading');
    assert.strictEqual(H.neutral('cs917', def, { z: 8, x: 1, y: 1 }, tile([[100, 0, 0]])), 0.97, 'a tile of a level under 9 is not read');
    H._reset();

    /* ── 5. the tiles: fetched once, kept for the next paint ────────────── */
    const asked = [];
    let answer = null;
    global.fetch = (url) => {
        asked.push(url);
        return Promise.resolve(answer(url));
    };
    const bitmapOf = (frame) => ({ frame, close() { this.closed = true; } });
    global.createImageBitmap = (source) => (source && source.frame ? Promise.resolve(bitmapOf(source.frame)) : Promise.reject(Error('not an image')));
    global.document = {
        createElement: () => {
            const ctx = {
                imageSmoothingEnabled: true,
                bitmap: null,
                drawImage(bitmap) {
                    ctx.bitmap = bitmap;
                },
                getImageData: () => ctx.bitmap.frame
            };
            return { width: 0, height: 0, getContext: () => ctx };
        }
    };
    const ok = (frame) => ({ status: 200, ok: true, blob: async () => ({ frame }) });
    const relief = tile([[60, 177, 183], [20, 100, 140], [20, 215, 250]]);
    answer = () => ok(relief);
    const coords = { z: 14, x: 9202, y: 5877 };
    const first = await H.frame(def, coords, null);
    assert.strictEqual(first, relief, 'the tile as published');
    assert.deepStrictEqual(await H.frame(def, coords, null), relief);
    assert.deepStrictEqual(asked, [H.tileUrl(def, 14, 9202, 5877)], 'asked for once, kept for the next paint');
    // Nothing published there: an answer, not a failure.
    answer = () => ({ status: 404, ok: false });
    assert.strictEqual(await H.frame(def, { z: 14, x: 1, y: 1 }, null), null);
    // One single tone (what a service answers where it has no data) is nothing either.
    answer = () => ok({ data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(255), width: SIZE, height: SIZE });
    assert.strictEqual(await H.frame(def, { z: 14, x: 2, y: 1 }, null), null);
    // A tile nobody waits for any more is not kept as "nothing".
    answer = () => ok(relief);
    const controller = new AbortController();
    const cancelled = H.frame(def, { z: 14, x: 3, y: 1 }, controller.signal);
    controller.abort();
    assert.strictEqual(await cancelled, null);
    assert.strictEqual(await H.frame(def, { z: 14, x: 3, y: 1 }, null), relief, 'and is asked for again when it is needed');
    // A failing tile is not kept either.
    answer = () => ({ status: 500, ok: false });
    const failing = H.tileUrl(def, 14, 4, 1);
    await assert.rejects(H.frame(def, { z: 14, x: 4, y: 1 }, null), /LiDAR tile 500 \(cs917\)/);
    await assert.rejects(H.frame(def, { z: 14, x: 4, y: 1 }, null), /LiDAR tile 500/);
    assert.strictEqual(asked.filter((url) => url === failing).length, 2, 'and is asked for again next time');
    // A MIXED cache also answers with LERC: js/vendor/lerc-3.min.js reads it.
    global.createImageBitmap = () => Promise.reject(Error('not an image'));
    global.Lerc = {
        decode: (buffer) => {
            assert(buffer instanceof ArrayBuffer);
            const pixels = new Float32Array(SIZE * SIZE);
            for (let i = 0; i < pixels.length; i++) pixels[i] = i % 3 === 0 ? 40 : i % 3 === 1 ? 180 : 255;
            const mask = new Uint8Array(SIZE * SIZE).fill(1);
            mask[0] = 0;
            return { width: SIZE, height: SIZE, pixels: [pixels], mask, noDataValues: [-9999] };
        }
    };
    answer = () => ({ status: 200, ok: true, blob: async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }) });
    const lerc = await H.frame(def, { z: 14, x: 5, y: 1 }, null);
    assert.strictEqual(lerc.data[3], 0, 'a masked cell is transparent');
    assert.deepStrictEqual(Array.from(lerc.data.slice(4, 8)), [180, 180, 180, 255], 'the band is the grey level');
    assert.deepStrictEqual(Array.from(lerc.data.slice(8, 12)), [255, 255, 255, 255]);
    delete global.Lerc;
    H._reset();

    /* ── 6. the layers js/terrain-gl.js stacks over the hillshade ───────── */
    new Function('window', 'location', read('js/terrain-tiles.js'))(global.window, global.location);
    const GL = require('./js/terrain-gl.js');
    const T = global.DLTerrainTiles;
    /* The coverage outline (§6d) walks tiles: keep it out of the stack
     * sections below, whose exact layer lists it would land in. */
    const realOutlineFn = H.outline;
    H.outline = () => new Promise(() => {});
    assert(T.order.indexOf('lidar') > T.order.indexOf('shade') && T.order.indexOf('lidar') < T.order.indexOf('matcap'), 'the LiDAR slot is over the hillshade, under the light');
    assert(GL.ORDER.indexOf('lidar') > GL.ORDER.indexOf('shade') && GL.ORDER.indexOf('lidar') < GL.ORDER.indexOf('matcap'));
    const protocols = {};
    assert.strictEqual(GL.registerProtocols({ addProtocol: (name, fn) => (protocols[name] = fn) }), true);
    assert(typeof protocols['dl-lidar'] === 'function', 'the dl-lidar:// protocol is registered');
    assert(gl.includes('stack.lidarShade(live ? paint : null);') && gl.includes('stack.lidar(settings.shade, keys, layer.options.opacity);'),
        "the row's layer is drawn by the stack, over the hillshade the archive's DEM is lit with");
    assert(gl.includes('root.DetectLabMap3D?.applyHillshade?.(asPublished ? null : settings.shade);'),
        'and on the 3D map the viewer hillshade takes the row settings — or none at all while the Default tick draws the layer as published');
    assert(gl.includes("else if (slot === 'lidar') lidar(null);"), 'and cleared with the row');

    const fakeMap = () => {
        const layers = new Map(),
            sources = new Map(),
            calls = [];
        return {
            layers,
            sources,
            calls,
            isStyleLoaded: () => true,
            on() {},
            getLayer: (id) => layers.get(id) || null,
            getSource: (id) => sources.get(id) || null,
            addSource(id, spec) {
                calls.push(['addSource', id]);
                sources.set(id, {
                    id,
                    ...spec,
                    setTiles(tiles) {
                        calls.push(['setTiles', id, tiles]);
                        this.tiles = tiles;
                    }
                });
            },
            removeSource(id) {
                calls.push(['removeSource', id]);
                sources.delete(id);
            },
            addLayer(spec, before) {
                calls.push(['addLayer', spec.id, before]);
                layers.set(spec.id, { ...spec, before, paint: { ...(spec.paint || {}) } });
            },
            setPaintProperty(id, name, value) {
                calls.push(['setPaintProperty', id, name, value]);
                layers.get(id).paint[name] = value;
            },
            removeLayer(id) {
                calls.push(['removeLayer', id]);
                layers.delete(id);
            },
            getLayersOrder: () => [...layers.keys()],
            moveLayer() {}
        };
    };
    let synced = 0;
    global.DetectLabMap3D = { syncLayers: () => synced++ };
    const map = fakeMap();
    const stack = GL.stackFor(map);
    const assertSync = async (n) => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.strictEqual(synced, n, 'the 3D deck is told to re-stack');
    };
    const setTiles = () => map.calls.filter((call) => call[0] === 'setTiles');
    assert.strictEqual(stack.lidar(shade, ['cs917', 'dj917'], 0.5), true);
    assert.deepStrictEqual([...map.layers.keys()], ['dl-gl-lidar-cs917', 'dl-gl-lidar-dj917'], 'one raster layer per LiDAR layer, in the order they were ticked');
    const source917 = map.getSource('dl-gl-lidar-cs917-src');
    assert.deepStrictEqual(source917.tiles, ['dl-lidar://cs917/1/{z}/{x}/{y}']);
    assert.deepStrictEqual(source917.bounds, H.BOUNDS.cs917, 'the extent the service publishes');
    assert.strictEqual(source917.minzoom, 9);
    assert.strictEqual(source917.maxzoom, 17);
    assert.strictEqual(source917.tileSize, 256);
    assert.deepStrictEqual(map.getLayer('dl-gl-lidar-cs917').paint, { 'raster-opacity': 1, 'raster-resampling': 'linear', 'raster-fade-duration': 0 });
    assert.deepStrictEqual(stack.stats().lidar, ['cs917', 'dj917']);
    assert.deepStrictEqual(stack.below(), ['dl-gl-lidar-cs917', 'dl-gl-lidar-dj917'], 'the deck stacks them under the live lighting layers');
    await assertSync(1);

    // A tile: the row's colours on the pixels the layer holds.
    class FakeImageData {
        constructor(data, width, height) {
            this.data = new Uint8ClampedArray(data);
            this.width = width;
            this.height = height;
        }
    }
    global.ImageData = FakeImageData;
    const realFrame = H.frame;
    const realVersion = H.neutralVersion;
    const small = { data: new Uint8ClampedArray(published), width: 2, height: 2 };
    // The layer has been read: plains, flat ground at 180, no backdrop.
    for (let i = 0; i < 4; i++) H.neutral('cs917', def, { z: 17, x: 9000 + i, y: 5800 }, relief);
    assert.deepStrictEqual(H.backdropOf('cs917'), []);
    assert.strictEqual(H.neutralOf('cs917'), 180 / 255);
    H.frame = async () => small;
    global.createImageBitmap = async (data, opts) => ({ data: data.data, options: opts });
    const painted1 = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9202/5877' }, null);
    assert.deepStrictEqual(painted1.data.options, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }, 'the raster shader reads premultiplied pixels');
    const drawn = [16, 32, 48, 128, 240, 224, 208, 128, 240, 224, 208, 0, 16, 32, 48, 42];
    assert.deepStrictEqual(Array.from(painted1.data.data), drawn, 'black, white, flat and a half-transparent dark pixel, in the row\'s colours');
    assert.deepStrictEqual(Array.from(small.data), Array.from(published), 'the tile as published is kept for the next paint');
    // The same tile under another light is the same picture: the provider's
    // light is in the tiles (the row's own light is at work on the hillshade
    // over the archive's DEM — below).
    stack.lidar({ ...shade, azimuth: 10, altitude: 80 }, ['cs917', 'dj917'], 0.5);
    assert.strictEqual(setTiles().length, 0, 'the light does not repaint the LiDAR layers');
    // The colours, the exaggeration and the opacity do.
    stack.lidar({ ...shade, shadow: '#ff0000' }, ['cs917', 'dj917'], 0.5);
    assert.deepStrictEqual(setTiles().map((call) => [call[1], call[2]]), [
        ['dl-gl-lidar-cs917-src', ['dl-lidar://cs917/2/{z}/{x}/{y}']],
        ['dl-gl-lidar-dj917-src', ['dl-lidar://dj917/2/{z}/{x}/{y}']]
    ]);
    assert.deepStrictEqual(await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9202/5877' }, null), { data: null }, 'a tile of the settings that have moved on is not drawn');
    const painted2 = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/2/14/9202/5877' }, null);
    assert.deepStrictEqual(Array.from(painted2.data.data.slice(0, 4)), [255, 0, 0, 128], 'the new shadow colour is on the tile');
    stack.lidar({ ...shade, exaggeration: 0.5 }, ['cs917', 'dj917'], 0.5);
    assert.strictEqual(setTiles().length, 4, 'the exaggeration repaints');
    stack.lidar(shade, ['cs917', 'dj917'], 0.25);
    assert.strictEqual(setTiles().length, 6, "the row's opacity repaints");
    // A tile that told the row what its flat tone is: the layer is asked for its tiles again.
    const versions = [0, 1];
    H.neutralVersion = () => (versions.length ? versions.shift() : 1);
    // (the layer is at its fourth set of settings by now)
    await protocols['dl-lidar']({ url: 'dl-lidar://cs917/4/14/9202/5877' }, null);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.strictEqual(setTiles().length, 7, 'the layer is restamped when the reading moved');
    H.neutralVersion = realVersion;
    // A layer that is unticked is taken off the map, and the deck is told.
    stack.lidar(shade, ['cs917'], 0.25);
    assert.deepStrictEqual([...map.layers.keys()], ['dl-gl-lidar-cs917']);
    assert.strictEqual(map.getSource('dl-gl-lidar-dj917-src'), null, 'and its source with it');
    await assertSync(2);
    // Unknown layers, and the row switched off.
    assert.deepStrictEqual(await protocols['dl-lidar']({ url: 'dl-lidar://dj917/2/14/9202/5877' }, null), { data: null });
    assert.deepStrictEqual(await protocols['dl-lidar']({ url: 'dl-lidar://bh/1/14/9202/5877' }, null), { data: null });
    await assert.rejects(protocols['dl-lidar']({ url: 'nonsense' }, null), /malformed/);
    stack.clear('lidar');
    assert.deepStrictEqual([...map.layers.keys()], []);
    assert.deepStrictEqual([...map.sources.keys()], []);
    assert.deepStrictEqual(stack.below(), []);
    await assertSync(3);
    assert.strictEqual(stack.lidar(shade, ['bh', 'ar', 'ab', 'hd'], 1), true, 'the four counties are not layers of this row');
    assert.deepStrictEqual([...map.layers.keys()], []);

    /* ── 6b. the row's hillshade, lit live from the LiDAR elevation archive ── */
    const decoded = [];
    const archive = {
        isConfigured: () => true,
        header: async () => ({ minZoom: 0, maxZoom: 14 }),
        decodeTile: async (z, x, y) => {
            decoded.push([z, x, y]);
            return z === 14 && x === 4601 && y === 2938 ? { data: new Float32Array(4).fill(120), width: 2, height: 2, valid: null } : null;
        },
        covers: async (z, x, y) => x < 9203
    };
    global.DetectLabLidar = archive;
    const liveMap = fakeMap();
    const live = GL.stackFor(liveMap);
    const liveCalls = () => liveMap.calls.map((call) => call[0]);
    assert.strictEqual(await live.lidarDem(def), true, 'the archive is a DEM source of the stack');
    const demSource = liveMap.getSource('dl-gl-lidar-dem');
    assert.deepStrictEqual(demSource.tiles, ['dl-dem://lidar-pmtiles/{z}/{x}/{y}']);
    assert.strictEqual(demSource.type, 'raster-dem');
    assert.strictEqual(demSource.encoding, 'terrarium');
    assert.strictEqual(demSource.tileSize, 512, 'the archive\'s own tile size');
    assert.strictEqual(demSource.minzoom, 0);
    assert.strictEqual(demSource.maxzoom, 14, 'the zoom range is the header\'s');
    assert.deepStrictEqual(demSource.bounds, H.BOUNDS.cs917, 'over the extent of the layer the row draws');
    assert.strictEqual(await live.lidarDem(def), true);
    assert.strictEqual(liveCalls().filter((name) => name === 'addSource').length, 1, 'the DEM source is added once');
    // A tile of the archive: Terrarium heights for the raster-dem source.
    global.createImageBitmap = async (data, opts) => ({ data: data.data, width: data.width, height: data.height, options: opts });
    const demTile = await protocols['dl-dem']({ url: 'dl-dem://lidar-pmtiles/14/4601/2938' }, null);
    assert.strictEqual(demTile.data.width, 2);
    assert.strictEqual(demTile.data.height, 2);
    assert.deepStrictEqual(Array.from(demTile.data.data.slice(0, 4)), [128, 120, 0, 255], '120 m as Terrarium');
    assert.deepStrictEqual(decoded, [[14, 4601, 2938]]);
    // A tile the archive does not have rejects, so MapLibre stands in with the parent.
    await assert.rejects(protocols['dl-dem']({ url: 'dl-dem://lidar-pmtiles/14/1/1' }, null), (error) => error.lidarMissingTile === true);
    // No archive: nothing is added, and the baked tiles are all there is.
    global.DetectLabLidar = { isConfigured: () => false };
    assert.strictEqual(await live.lidarDem(def), false);
    assert.strictEqual(liveMap.getSource('dl-gl-lidar-dem'), null);
    global.DetectLabLidar = archive;
    assert.strictEqual(await live.lidarDem(def), true);

    // The hillshade: the row's paint, over that DEM, above the baked layers.
    const paint = GL.hillshadePaint({ ...shade, azimuth: 135, altitude: 20 }, 0.5);
    assert.strictEqual(live.lidarShade(paint), true);
    const shadeLayer = liveMap.getLayer('dl-gl-lidar-shade');
    assert.strictEqual(shadeLayer.type, 'hillshade');
    assert.strictEqual(shadeLayer.source, 'dl-gl-lidar-dem');
    assert.deepStrictEqual(shadeLayer.paint, paint, 'direction, altitude, exaggeration, colours and anchor are the row\'s');
    assert.strictEqual(shadeLayer.minzoom, undefined, 'at every zoom: the last level of the archive is overzoomed');
    assert.strictEqual(shadeLayer.maxzoom, undefined);
    live.lidar(shade, ['cs917'], 0.5);
    assert.deepStrictEqual(live.below(), ['dl-gl-lidar-cs917', 'dl-gl-lidar-shade'], 'the live hillshade is over the provider\'s tiles');
    // The light turns: a paint write, and no tile is asked for again.
    const turned = GL.hillshadePaint({ ...shade, azimuth: 20, altitude: 80 }, 0.5);
    assert.strictEqual(live.lidarShade(turned), true);
    assert.deepStrictEqual(
        liveMap.calls.filter((call) => call[0] === 'setPaintProperty').map((call) => [call[1], call[2], call[3]]),
        [
            ['dl-gl-lidar-shade', 'hillshade-illumination-direction', 20],
            ['dl-gl-lidar-shade', 'hillshade-illumination-altitude', 80]
        ],
        'the direction and the altitude are written on the layer'
    );
    assert.strictEqual(liveMap.getLayer('dl-gl-lidar-shade').paint['hillshade-exaggeration'], 1);
    assert.strictEqual(live.lidarShade(turned), true);
    assert.strictEqual(liveMap.calls.filter((call) => call[0] === 'setPaintProperty').length, 2, 'and only when they moved');
    // The exaggeration too.
    assert.strictEqual(live.lidarShade(GL.hillshadePaint({ ...shade, exaggeration: 0.4 }, 0.5)), true);
    assert.strictEqual(liveMap.getLayer('dl-gl-lidar-shade').paint['hillshade-exaggeration'], 0.4);
    // A preset (array paint) is another shape: the layer is built again.
    const before = liveMap.calls.length;
    assert.strictEqual(live.lidarShade(GL.hillshadePaint({ ...shade, method: 'aspect' }, 0.5)), true);
    assert.deepStrictEqual(liveMap.calls.slice(before).map((call) => call[0]), ['removeLayer', 'addLayer']);
    assert.deepStrictEqual(liveMap.getLayer('dl-gl-lidar-shade').paint['hillshade-illumination-direction'], [270, 315, 0, 45]);
    // Where the archive has elevation, the provider's tile is not drawn.
    assert.deepStrictEqual(await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9202/5877' }, null), { data: null });
    // …and where it has none, it is.
    H.frame = async () => small;
    const baked = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9203/5877' }, null);
    assert.deepStrictEqual(Array.from(baked.data.data), drawn);
    H.frame = realFrame;
    // Two layers ticked: one DEM source over the union of their extents.
    const second = H.layer('dj917');
    assert.strictEqual(await live.lidarDem([def, second]), true);
    assert.deepStrictEqual(
        liveMap.getSource('dl-gl-lidar-dem').bounds,
        [
            Math.min(def.bounds[0], second.bounds[0]),
            Math.min(def.bounds[1], second.bounds[1]),
            Math.max(def.bounds[2], second.bounds[2]),
            Math.max(def.bounds[3], second.bounds[3])
        ],
        'the DEM source spans every layer the row draws'
    );
    // The row is switched off: the hillshade and the DEM go with it.
    live.clear('lidar');
    assert.deepStrictEqual([...liveMap.layers.keys()], []);
    assert.deepStrictEqual([...liveMap.sources.keys()], []);
    assert.strictEqual(live.lidarShade(paint), false, 'no DEM source, no hillshade');

    /* ── 6c. no readable archive: the elevation source stands in as the DEM ── */
    /* The registry js/terrain-tiles.js reads its sources from (the real one
     * is the layer registry; this suite never loaded it). */
    global.DetectLabLayers = {
        terrainSource: () => ({
            provider: 'mapterhorn',
            tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
            encoding: 'terrarium',
            tileSize: 512,
            maxzoom: 18,
            attribution: '© World hillshade'
        }),
        TERRAIN_PROVIDERS: { 'aws-terrarium': { tiles: ['https://example.invalid/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 15 } },
        config: () => ({ terrain: {} })
    };
    /* The production shape of the bug: the signed URL is absent or expired. */
    global.DetectLabLidar = { isConfigured: () => false };
    const demAdds = () => liveMap.calls.filter((call) => call[0] === 'addSource' && call[1] === 'dl-gl-lidar-dem').length;
    const addsBefore = demAdds();
    assert.strictEqual(await live.lidarDem(def, 'mapterhorn'), true, 'the elevation source stands in as the DEM');
    const fallbackSource = liveMap.getSource('dl-gl-lidar-dem');
    assert.deepStrictEqual(fallbackSource.tiles, ['dl-dem://mapterhorn/{z}/{x}/{y}']);
    assert.strictEqual(fallbackSource.tileSize, 256);
    assert.strictEqual(fallbackSource.minzoom, 0);
    assert.strictEqual(fallbackSource.maxzoom, 19, 'the readable zoom of the source, its overzoom level included');
    assert.deepStrictEqual(fallbackSource.bounds, H.BOUNDS.cs917, 'over the LiDAR extent, not the whole world');
    assert.strictEqual(await live.lidarDem(def, 'mapterhorn'), true);
    assert.strictEqual(demAdds(), addsBefore + 1, 'the fallback source is added once, like the archive');
    /* The hillshade over it: the same row paint — direction, altitude,
     * exaggeration, colours — but translucent (the composite fallback):
     * it shades over the provider tiles instead of replacing them, so the
     * light moves the shading while the LiDAR detail stays. */
    assert.strictEqual(live.lidarShade(turned), true);
    assert.strictEqual(live.lidarShade(GL.hillshadePaint({ ...shade, azimuth: 200, altitude: 60 }, 0.5)), true);
    const compositePaint = liveMap.getLayer('dl-gl-lidar-shade').paint;
    assert.strictEqual(compositePaint['hillshade-illumination-direction'], 200, 'the fallback hillshade carries the light of the row');
    assert.strictEqual(compositePaint['hillshade-illumination-altitude'], 60);
    const alphaOf = (rgba) => Number(/([\d.]+)\)$/.exec(rgba)[1]);
    assert(Math.abs(alphaOf(compositePaint['hillshade-shadow-color']) - 0.5 * 0.45) < 1e-9, 'at the composite alpha (row opacity 0.5, scaled by 0.45)');
    assert(Math.abs(alphaOf(compositePaint['hillshade-highlight-color']) - 0.5 * 0.45) < 1e-9);
    /* A preset (array paint) is scaled the same way: opaque hex becomes rgba. */
    assert.strictEqual(live.lidarShade(GL.hillshadePaint({ ...shade, method: 'aspect' }, 0.5)), true);
    assert.strictEqual(liveMap.getLayer('dl-gl-lidar-shade').paint['hillshade-highlight-color'][0], 'rgba(255, 64, 0, 0.45)', 'the preset colours take the composite alpha too');
    assert.strictEqual(live.lidarShade(GL.hillshadePaint({ ...shade, azimuth: 200, altitude: 60 }, 0.5)), true);
    /* ...and the provider tiles are never held back in this mode: they are
     * the base relief under the translucent shading, at both tiles (the
     * archive edge included — the stand-in DEM is far coarser than they). */
    live.lidar(shade, ['cs917'], 0.5);
    H.frame = async () => small;
    try {
        const inside = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9202/5877' }, null);
        assert.deepStrictEqual(Array.from(inside.data.data), drawn, 'the baked tile stays as the base relief');
        const edge = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/1/14/9203/5877' }, null);
        assert.deepStrictEqual(Array.from(edge.data.data), drawn, 'past the archive edge as well');
    } finally {
        H.frame = realFrame;
    }
    /* The archive configured but unreadable (an expired token): same fallback. */
    global.DetectLabLidar = { isConfigured: () => true, header: async () => { throw new Error('signed URL expired'); } };
    assert.strictEqual(await live.lidarDem(def, 'mapterhorn'), true, 'an unreadable archive falls back the same way');
    /* Neither archive nor a usable source: no DEM, the baked tiles only. */
    global.DetectLabLidar = { isConfigured: () => false };
    assert.strictEqual(await live.lidarDem(def, 'esri'), false, 'a LERC source cannot stand in');
    assert.strictEqual(await live.lidarDem(def, 'custom'), false, 'a source without tiles cannot stand in');
    assert.strictEqual(liveMap.getSource('dl-gl-lidar-dem'), null, 'and nothing is left installed');
    /* Default settings ticked: the provider tile is drawn raw — never held
       back by the archive, pixels exactly as published. */
    global.DetectLabLidar = archive;
    assert.strictEqual(await live.lidarDem(def), true);
    assert.strictEqual(live.lidarShade(paint), true, 'the live hillshade is there before the tick');
    live.lidarShade(null);
    assert.strictEqual(liveMap.getLayer('dl-gl-lidar-shade'), null, 'and the ticked row takes it away (applyNow calls lidarShade(null))');
    const outlineBeforeTick = H.outline;
    H.outline = async () => [[[21, 44], [23, 44], [23, 46], [21, 46], [21, 44]]];
    live.lidar({ ...shade, lidarDefault: true }, ['cs917'], 0.25);
    const rawRev = liveMap.getSource('dl-gl-lidar-cs917-src').tiles[0].split('/')[3];
    const frameBeforeRaw = H.frame;
    H.frame = async () => ({ data: new Uint8ClampedArray(published), width: 2, height: 2 });
    try {
        const rawTile = await protocols['dl-lidar']({ url: 'dl-lidar://cs917/' + rawRev + '/14/9202/5877' }, null);
        assert.ok(rawTile && rawTile.data, 'the provider tile answers under the tick although the archive covers this ground (x < 9203)');
        assert.deepStrictEqual(Array.from(rawTile.data.data), Array.from(published), 'and its pixels are exactly as published on ArcGIS');
    } finally {
        H.frame = frameBeforeRaw;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert(liveMap.getLayer('dl-gl-lidar-outline'), 'the dashed outline still marks the coverage under the tick');
    assert.strictEqual(liveMap.getLayer('dl-gl-lidar-veil'), null, 'but no veil under the tick: drawn exactly as published, surroundings included');
    H.outline = outlineBeforeTick;
    live.clear('lidar');
    delete global.DetectLabLayers;
    global.DetectLabLidar = archive;
    /* ── 6d. the coverage outline, traced from the tiles that answer ── */
    {
        H.outline = realOutlineFn;
        /* Only the eastern tiles of the extent answer: the outline must
         * start near the middle of the extent, not at its west edge.
         * (On dj917/gj917, so cs917's readings and cache stay as §8 left
         * them — no _reset here.) */
        const eastHalf = (coords) => ((coords.x + 0.5) / Math.pow(2, coords.z)) * 360 - 180 > 23.5;
        H.frame = async (d, coords) => (eastHalf(coords) ? small : null);
        const rings = await H.outline('dj917');
        assert(Array.isArray(rings) && rings.length >= 1, 'the walk returns rings');
        for (const ring of rings) {
            assert.deepStrictEqual(ring[0], ring[ring.length - 1], 'each ring is closed');
            assert(ring.length >= 8, 'the traced ring is smoothed, not a bare rectangle');
            for (const [lon, lat] of ring) {
                /* Tile-aligned: a corner can sit up to a low-zoom tile outside the published rectangle. */
                assert(lon >= H.BOUNDS.dj917[0] - 0.3 && lon <= H.BOUNDS.dj917[2] + 0.3, 'around the extent (lon)');
                assert(lat >= H.BOUNDS.dj917[1] - 0.3 && lat <= H.BOUNDS.dj917[3] + 0.3, 'around the extent (lat)');
            }
        }
        const minLon = Math.min(...rings.flat().map((p) => p[0]));
        assert(minLon > 23.4, 'the outline follows the tiles that answer, not the whole extent: min lon ' + minLon.toFixed(3));
        /* Nothing answers anywhere: the published extent rectangle. */
        H.frame = async () => null;
        const rect = await H.outline('gj917');
        assert.strictEqual(rect.length, 1);
        assert.deepStrictEqual(rect[0], [
            [H.BOUNDS.gj917[0], H.BOUNDS.gj917[1]],
            [H.BOUNDS.gj917[2], H.BOUNDS.gj917[1]],
            [H.BOUNDS.gj917[2], H.BOUNDS.gj917[3]],
            [H.BOUNDS.gj917[0], H.BOUNDS.gj917[3]],
            [H.BOUNDS.gj917[0], H.BOUNDS.gj917[1]]
        ]);
        assert.strictEqual(await H.outline('nope'), null, 'an unknown layer has no outline');
        H.frame = realFrame;
        /* The stack draws it dashed while the layer is on, and takes it
         * away with the layer. */
        const outlineStub = [
            [
                [21.3, 44.6],
                [22.7, 44.6],
                [22.7, 45.7],
                [21.3, 45.7],
                [21.3, 44.6]
            ]
        ];
        H.outline = async () => outlineStub;
        const outlineMap = fakeMap();
        const outlineStack = GL.stackFor(outlineMap);
        global.DetectLabLidar = archive;
        await outlineStack.lidarDem(def, 'mapterhorn');
        outlineStack.lidar(shade, ['cs917'], 0.5);
        await new Promise((resolve) => setTimeout(resolve, 30));
        const outlineLayer = outlineMap.getLayer('dl-gl-lidar-outline');
        assert(outlineLayer && outlineLayer.type === 'line', 'the dashed outline layer is drawn with the LiDAR layer');
        assert.deepStrictEqual(outlineMap.getSource('dl-gl-lidar-outline-src').data.features[0].geometry.coordinates, outlineStub);
        const veil = outlineMap.getLayer('dl-gl-lidar-veil');
        assert(veil && veil.type === 'fill', 'the ground outside the traced coverage is veiled while the layer is on');
        const veilGeom = outlineMap.getSource('dl-gl-lidar-veil-src').data.features[0].geometry;
        assert.strictEqual(veilGeom.type, 'Polygon', 'the veil is the world polygon with the coverage cut out');
        assert.strictEqual(veilGeom.coordinates.length, 2, 'world ring + the traced ring as its hole');
        assert.strictEqual(veilGeom.coordinates[0].length, 5, 'the world ring is closed');
        assert(Math.abs(veilGeom.coordinates[0][0][0]) === 180, 'the world ring spans the map');
        const hole = veilGeom.coordinates[1];
        assert.strictEqual(hole.length, outlineStub[0].length, 'the hole is the traced ring, point for point');
        assert(hole.some((p) => p[0] === 21.3 && p[1] === 44.6), 'the hole follows the traced coverage, not the published rectangle');
        const signed = (ring) => ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
        assert(signed(veilGeom.coordinates[0]) * signed(hole) < 0, 'outer ring and hole wind opposite ways');
        outlineStack.lidar(null, [], 1);
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.strictEqual(outlineMap.getLayer('dl-gl-lidar-outline'), null, 'and goes with the layer');
        assert.strictEqual(outlineMap.getLayer('dl-gl-lidar-veil'), null, 'and the veil goes with it');
        H.outline = realOutlineFn;
    }
    // The hillshade alone, with no baked layer left: its removal is told too.
    const aloneMap = fakeMap();
    const alone = GL.stackFor(aloneMap);
    assert.strictEqual(await alone.lidarDem(def), true);
    assert.strictEqual(alone.lidarShade(paint), true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const told = synced;
    assert.strictEqual(alone.lidar(null, [], 1), true);
    assert.deepStrictEqual([...aloneMap.layers.keys()], []);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert(synced > told, 'the deck is told when the hillshade goes with the last layer');
    delete global.DetectLabLidar;
    await new Promise((resolve) => setTimeout(resolve, 100));
    synced = 0;

    /* ── 7. the row: the elevation select, and where the layers come from ── */
    assert(options.includes("say(group, 'LiDAR Romania|LiDAR România', 'label')"), 'the elevation select has a LiDAR Romania group');
    assert(options.includes("node(group, 'option', H.NAMES[key]).value = LIDAR_PREFIX + key;"), 'with one option per layer');
    assert(
        options.includes("select('source', 'Elevation source · all modes|Sursă de elevație · toate modurile', pick.source, labels, {"),
        'in the "Elevation source · all modes" select itself'
    );
    assert(
        options.includes('settings.shade.lidar = key;') && options.includes('if (!key) settings.shade.source = value;'),
        'a LiDAR layer is kept apart from the elevation source the other modes read'
    );
    assert(!options.includes("fold('LiDAR Romania|LiDAR România', false)"), 'the layers are not in a fold of their own');
    assert(options.includes('the relief is lit live from the elevation source above'), 'and the note says that without a readable archive the elevation source stands in as the DEM');
    assert(options.includes('the relief is lit live from it'), 'and that it is lit live with the archive');
    assert(modes.includes('const key = options.settings.shade.lidar;'), 'the row reads the layer the select has chosen');
    assert(gl.includes('stack.lidarDem(defs, settings.shade.source)'), 'and the row passes its elevation source in as the fallback DEM');
    assert(gl.includes("lidarDemMode = 'source:' + fallbackSourceId"), 'and the stack knows when the elevation source is standing in');
    assert(gl.includes('scaledAlphaPaint(paint, LIDAR_COMPOSITE_ALPHA)'), 'so in that case the live hillshade is shaded translucently over the provider tiles, which stay as the base relief');
    assert(gl.includes('lidarOutline(wanted.map'), 'and the stack draws the dashed coverage outline of the activated layer');
    assert(read('js/lidar-hillshade.js').includes('function outline(key)'), 'the outline traced from the tiles that answer');
    assert(options.includes('Reset to default|Resetează la valorile implicite'), 'every large settings group carries its Reset to default button');
    assert(options.includes("check('lidarDefault', 'Default settings|Setări implicite'"), 'and the LiDAR layers carry the Default settings tick');
    assert(options.includes('lidarUserShade'), 'the tick saves the shade settings it replaced, to give them back on untick');
    assert(gl.includes('settings.shade.lidarDefault') && gl.includes('asPublished'), 'and the GL row draws the layer as published while the tick is on');
    assert(read('js/lidar-hillshade.js').includes("method: 'raw'"), 'the tiles paint raw under the tick');
    assert(options.includes('function resetGroup(id)'), 'which puts the group back to the settings captured when the sheet was built');
    assert(modes.includes("layer.on('tileload'"), 'and a tile that arrives clears the row\'s message again');
    assert(read('js/terrain-tiles.js').includes('if (source.sparse && coords.z > 0) return overzoom(source, coords);'), 'and a sparse DEM tile stands in with its parent instead of failing the row');
    assert(read('js/map3d-terrain.js').includes('var on = !!snapshot && !!snapshot.enabled'), 'and the 3D lighting row off clears its latched failure');
    assert(modes.includes("gl.layer(map, 'lidar', snapshot, picked, row.name)"), 'and draws it with MapLibre when it is there');
    assert(modes.includes('H.leafletLayer(map, snapshot, picked, row.name)'), 'or as a Leaflet overlay without it');
    assert(!/localStorage[^\n]*lidar/i.test(modes) && !/localStorage[^\n]*lidar/i.test(options), 'the choice is for this visit: nothing is remembered');
    const sourcesUi = read('js/terrain-sources-ui.js');
    assert(
        sourcesUi.includes('if (terrainEntries().some((e) => e.id === id)) {'),
        'the Sources sheet does not take a LiDAR layer for an elevation source'
    );
    // The real panel, in a process of its own.
    try {
        execFileSync(process.execPath, [__filename, '--panel'], { stdio: 'pipe', encoding: 'utf8' });
    } catch (error) {
        assert.fail('the panel, built for real:\n' + (error.stderr || error.message));
    }

    /* ── 8. without MapLibre: the same tiles as a Leaflet overlay ───────── */
    const grids = [];
    const put = [];
    const ctx2d = {
        bitmap: null,
        clearRect() {},
        drawImage(bitmap) {
            ctx2d.bitmap = bitmap;
        },
        getImageData: () => ctx2d.bitmap.frame,
        putImageData: (image) => put.push(Array.from(image.data.slice(0, 8)))
    };
    global.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
    global.createImageBitmap = (source) => Promise.resolve({ frame: source.frame, close() {} });
    let fetched = 0;
    global.fetch = () => {
        fetched += 1;
        return Promise.resolve({ status: 200, ok: true, blob: async () => ({ frame: small }) });
    };
    global.L = {
        layerGroup() {
            const list = [];
            return {
                addLayer(layer) {
                    list.push(layer);
                    return this;
                },
                clearLayers() {
                    list.length = 0;
                },
                eachLayer(fn) {
                    list.forEach(fn);
                },
                addTo() {
                    return this;
                }
            };
        },
        gridLayer(options) {
            const grid = {
                options,
                createTile: null,
                on() {
                    return grid;
                }
            };
            grids.push(grid);
            return grid;
        }
    };
    const panes = {};
    const lmap = { getPane: (name) => panes[name] || null, createPane: (name) => (panes[name] = { style: {} }) };
    const overlay = H.leafletLayer(lmap, { shade }, ['cs917'], 'Hillshade');
    assert.strictEqual(panes['dl-viz-lidar'].style.zIndex, '400', 'the overlay sits where the terrain panes are');
    assert.strictEqual(grids.length, 1);
    assert.strictEqual(grids[0].options.maxNativeZoom, 17);
    assert.strictEqual(grids[0].options.minZoom, 0, 'the layer shows at every zoom');
    assert.strictEqual(grids[0].options.minNativeZoom, 9, 'the catalog minimum is the native floor');
    assert.strictEqual(grids[0].options.attribution, '© LIDAR CS - LAKI III');
    overlay.setOpacity(0.5); // the row sets its opacity on the layer it created
    let finished = null;
    const canvas = grids[0].createTile({ z: 14, x: 9202, y: 5877 }, (error, tile) => (finished = [error, tile]));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.strictEqual(finished[0], null);
    assert.strictEqual(finished[1], canvas);
    assert.deepStrictEqual(put, [drawn.slice(0, 8)], "the tile is painted once, in the row's colours");
    assert.deepStrictEqual(overlay.relight(), { changed: false, tiles: 0 }, 'the light is in the tiles');
    const fetchedAfterPaint = fetched;
    overlay.setOpacity(0.25);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.strictEqual(put.length, 2, 'the opacity repaints the tile it already has');
    assert.deepStrictEqual(put[1].slice(0, 3), SHADOW);
    assert(put[1][3] > 60 && put[1][3] < 68);
    assert.strictEqual(fetched, fetchedAfterPaint, 'and the tile is not asked for again (the low-zoom outline walk aside)');
    overlay.remove();

    console.log('PASS: the Romanian LiDAR layers of the Hillshade row (layers, paint, flat tone, tiles, stack, select, Leaflet fallback)');
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
