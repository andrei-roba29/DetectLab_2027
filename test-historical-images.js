'use strict';
/*
 * test-historical-images.js
 * ──────────────────────────
 * „Historical images”: the switch of the Raster Basemap row and the year bar
 * under the map — js/historical-imagery.js (engine), js/historical-imagery-ui.js
 * (switch + bar), css/historical-imagery.css, data/historical-imagery-catalog.js.
 *
 *   A. wiring — the old „Istoric” period slider, which drew a Copernicus VHR
 *      mosaic ON TOP of the base satellite image, is gone from the page, the
 *      styles and the scripts; the switch and the bar are tagged in index.html
 *      and precached by sw.js.
 *   B. the engine, against a fake Leaflet and scripted pictures: nothing is
 *      requested while the switch is off; a pass lists the years that have an
 *      image at the map centre; picking a year parks the base and shows that
 *      image alone; „Present” brings the base back.
 *
 * No browser and no network: the engine is created with its own environment.
 *
 * Usage: node test-historical-images.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let checks = 0;
function ok(cond, msg) { checks++; assert(cond, msg); }
function eq(actual, expected, msg) { checks++; assert.deepStrictEqual(actual, expected, msg); }

/* ════════════════════════════════════════════════════════════════════════
   A. wiring
   ════════════════════════════════════════════════════════════════════════ */

const html = read('index.html');
const sw = read('sw.js');
const mapApp = read('js/map-app.js');
const vo = read('js/vertical-opacity-control.js');
const viz = read('js/visualization-modes.js');
const ui = read('js/historical-imagery-ui.js');
const engineSrc = read('js/historical-imagery.js');
const styles = read('css/styles.css');
const barCss = read('css/historical-imagery.css');

/* ── A1. the old period slider is gone ─────────────────────────────────── */

ok(!/satPeriod(Slider|Ticks|Label)|verticalSatPeriod/.test(html),
    'index.html has neither the „Istoric” slider nor its map-side mirror');
ok(!/satPeriod|SAT_PERIOD_ORDER|SAT_HIST_PERIODS|setSatPeriod|_satHistPeriods|_satPeriod\b/.test(mapApp),
    'js/map-app.js no longer overlays a period mosaic on the base image');
ok(mapApp.includes("map.createPane('pane_sat_hist')"),
    'the pane the historical images are drawn in is still created');
const satOpacity = /window\.setSatOpacity = function \(val\) \{[\s\S]*?\n            \};/.exec(mapApp);
ok(satOpacity && !/_satHistPeriods/.test(satOpacity[0]),
    'the Satellite opacity slider fades the base layer only');
ok(!/satPeriod|verticalSatPeriod|pairActive/.test(vo),
    'js/vertical-opacity-control.js has no Satellite period mirror left');
ok(!/vm-period|strings\.imagery|satPeriod/.test(viz),
    'the Raster Basemap row has no „Imagery year” slider left');
ok(!/sat-period|vertical-period-control|satperiod/.test(styles),
    'css/styles.css has no period slider styles left');

/* ── A2. the switch and the bar ────────────────────────────────────────── */

ok(/id="vm-historical"/.test(viz) && /'vm-line vm-hist'/.test(viz),
    'the Raster Basemap row builds the „Historical images” switch');
ok(/rows\.base\.body\.insertBefore\(historical, sections\.base\)/.test(viz),
    'the switch sits in the Raster Basemap row, above its settings');
ok(/historical: \['Historical images', 'Imagini istorice'\]/.test(viz),
    'the switch is labelled in English and in Romanian');
ok(/getElementById\('vm-historical'\)/.test(ui) && /engine\.setEnabled\(box\.checked\)/.test(ui),
    'the switch turns the engine on and off');
ok(/engine\.on\(render\)/.test(ui) && /box\.checked = state\.enabled/.test(ui),
    'the switch follows the engine (the bar’s × unticks it)');
ok(/id = 'historicalImagesBar'/.test(ui) && /frame\.appendChild\(bar\)/.test(ui) && /querySelector\('\.map-frame'\)/.test(ui),
    'the year bar is a child of the map frame');
ok(/window\._currentLang/.test(ui) && /detectlab:langchange/.test(ui),
    'the bar follows the language');
ok(/engine\.selectYear\(Number\(value\)\)/.test(ui) && /engine\.selectPresent\(\)/.test(ui),
    'a year chip shows that year, the last chip brings the base back');
ok(/\.hist-bar\s*\{[\s\S]*?position:\s*absolute/.test(barCss) && /--sheet-bar/.test(barCss) &&
   /--hist-lift: calc\(34px[^;]*var\(--hist-bar-h, 112px\)/.test(barCss) &&
   /translate: 0 calc\(-1 \* max\(0px, var\(--hist-lift\)/.test(barCss),
    'the bar owns the bottom edge of the map, lifts with the sheet, and the bottom-centre controls step above it');
ok(/frame\.style\.setProperty\('--hist-bar-h'/.test(ui) && /frame\.style\.removeProperty\('--hist-bar-h'/.test(ui),
    'the bar publishes its height on the map frame while it is on screen');
ok(/const pane = map\.getPane\('pane_satellite'\)/.test(viz) && !/pane_sat_hist/.test(/else if \(key === 'base'\) \{[\s\S]*?\} else if \(key === 'background'\)/.exec(viz)[0]),
    'the base map’s opacity no longer fades the pane of the historical images');

/* ── A3. the shell: tags, order, cache ─────────────────────────────────── */

const ASSETS = [
    'data/historical-imagery-catalog.js?v=20261221-historical-images',
    'js/historical-imagery.js?v=20261221-historical-images',
    'js/historical-imagery-ui.js?v=20261221-historical-images',
    'css/historical-imagery.css?v=20261221-historical-images',
    'css/styles.css?v=20261223-shade-info-coverage',
    'css/terrain-sheet.css?v=10',
    'js/visualization-modes.js?v=20261223-shade-info',
    'js/map-app.js?v=20261223-hist-native-calibration',
    'js/vertical-opacity-control.js?v=20261223-hist-world-maps'
];
ASSETS.forEach((asset) => ok(html.includes(asset) && sw.includes("'" + asset + "'"),
    asset + ' is tagged in index.html and precached'));
ok(html.indexOf('<script src="js/layer-registry.js') < html.indexOf('<script src="data/historical-imagery-catalog.js') &&
   html.indexOf('<script src="data/historical-imagery-catalog.js') < html.indexOf('<script src="js/historical-imagery.js') &&
   html.indexOf('<script src="js/historical-imagery.js') < html.indexOf('<script src="js/map-app.js'),
    'the catalog and the engine load after the layer registry and before map-app.js');
ok(html.indexOf('<script src="js/terrain-sheet.js') < html.indexOf('<script src="js/historical-imagery-ui.js'),
    'the bar loads after the sheet that builds the card the switch lives in');
ok(/const CACHE_NAME = 'detectlab-v(4[8-9]\d|[5-9]\d\d)-/.test(sw), 'the shell cache is v482 or newer');
ok(sw.includes("'js/map-app.js?v=20261221-historical-images'") && sw.includes("'js/visualization-modes.js?v=16'"),
    'the v482 tags stay precached for installed shells');
[
    'js/map-app.js?v=20261221-viz-panel',
    'css/styles.css?v=20261213-albania-chevron',
    'js/visualization-modes.js?v=15',
    'css/terrain-sheet.css?v=8',
    'js/vertical-opacity-control.js?v=20261109-arch-report-zone'
].forEach((old) => ok(sw.includes("'" + old + "'"), 'installed PWAs still fetch ' + old));

/* ── A4. the ported code names files that exist ────────────────────────── */

ok(fs.existsSync(path.join(root, 'js/vendor/terrain-viewer-LICENSE.txt')),
    'the licence of the ported code ships with it');
ok(/MIT License/.test(read('js/vendor/terrain-viewer-LICENSE.txt')),
    'it is the MIT licence the engine header names');
ok(engineSrc.includes('js/vendor/terrain-viewer-LICENSE.txt') && engineSrc.includes('js/historical-imagery-ui.js'),
    'the engine header names files that exist');

/* ── A5. the catalog ───────────────────────────────────────────────────── */

const cat = require(path.join(root, 'data/historical-imagery-catalog.js'));
const kinds = cat.sources.reduce((acc, s) => { acc[s.kind || 'national'] = (acc[s.kind || 'national'] || 0) + 1; return acc; }, {});
ok(kinds.national >= 70 && kinds.timelapse === 1 && kinds.pc === 2 && kinds.merra2 === 5,
    'the catalog holds the national agencies, the two global series and the climate data that stays out: ' + JSON.stringify(kinds));
ok(cat.sources.filter((s) => s.fi).map((s) => s.id).join() === 'cat-nat-nrw,cat-nat-bayern,cat-nat-tirol',
    'the agencies with a flight index are NRW, Bavaria and Tyrol');
const layered = cat.sources.filter((s) => Array.isArray(s.layers) && Array.isArray(s.layers[0]));
ok(layered.every((s) => s.layers.every((r) => (r.length === 9 || r.length === 10) && typeof r[4] === 'string')),
    'every layer row is [key, year, endYear, label, url, wms, maxzoom, minzoom, tileSize, bbox?]');
ok(layered.every((s) => s.layers.every((r) => /\{z\}/.test(s.pre + r[4] + s.suf) || /\{bbox-epsg-3857\}/.test(s.pre + r[4] + s.suf))),
    'every layer URL is a template with a zoom or a bbox placeholder');

/* ════════════════════════════════════════════════════════════════════════
   B. the engine
   ════════════════════════════════════════════════════════════════════════ */

const H = require(path.join(root, 'js/historical-imagery.js'));
const I = H._internals;
const R = 20037508.34;

/** A Leaflet with the few classes and helpers the engine builds layers with. */
function fakeL() {
    let id = 0;
    const listeners = {};
    function Layer() {}
    Layer.prototype = {
        onAdd() {},
        onRemove() {},
        on(type, fn) { (listeners[this._id] = listeners[this._id] || {})[type] = fn; return this; },
        off(type) { if (listeners[this._id]) delete listeners[this._id][type]; return this; },
        addTo(map) { map.addLayer(this); return this; },
        setOpacity() { return this; },
        getTileSize() { return { x: this.options.tileSize || 256, y: this.options.tileSize || 256 }; },
        _tileCoordsToNwSe(coords) {
            const map = this._map, size = this.getTileSize();
            const nwPoint = { x: coords.x * size.x, y: coords.y * size.y };
            const sePoint = { x: nwPoint.x + size.x, y: nwPoint.y + size.y };
            return [map.unproject(nwPoint, coords.z), map.unproject(sePoint, coords.z)];
        },
        _getZoomForUrl() { return this._tileZoom; }
    };
    function TileLayer(url, options) { this._id = 'L' + (++id); this._url = url; this.options = Object.assign({}, options); this._tileZoom = 0; }
    TileLayer.prototype = Object.create(Layer.prototype);
    TileLayer.prototype.constructor = TileLayer;
    TileLayer.prototype.getTileUrl = function (coords) {
        return this._url.replace('{z}', String(this._getZoomForUrl())).replace('{x}', String(coords.x)).replace('{y}', String(coords.y));
    };
    function GridLayer(options) { this._id = 'L' + (++id); this.options = Object.assign({}, options); this._tileZoom = 0; }
    GridLayer.prototype = Object.create(Layer.prototype);
    GridLayer.prototype.constructor = GridLayer;
    GridLayer.extend = function (props) {
        function Sub(options) { GridLayer.call(this, options); }
        Sub.prototype = Object.create(GridLayer.prototype);
        Object.keys(props).forEach((k) => { Sub.prototype[k] = props[k]; });
        return Sub;
    };
    const project = (latlng) => ({
        x: latlng.lng * R / 180,
        y: Math.log(Math.tan(Math.PI / 4 + latlng.lat * Math.PI / 360)) / Math.PI * R
    });
    const tileLayer = (url, options) => new TileLayer(url, options);
    tileLayer.wms = (url, options) => new TileLayer(url, options);
    const latLngBounds = (corners) => ({
        getSouth: () => corners[0][0], getWest: () => corners[0][1],
        getNorth: () => corners[1][0], getEast: () => corners[1][1],
        isValid: () => true
    });
    return { TileLayer, GridLayer, latLngBounds, tileLayer, CRS: { EPSG3857: { project } } };
}

/** A map with panes, layer events and a Web-Mercator CRS. */
function fakeMap(centre) {
    const layers = new Set();
    const handlers = {};
    const panes = { pane_satellite: { style: {} } };
    return {
        _handlers: handlers, _panes: panes, _layers: layers,
        options: { crs: { project: (latlng) => ({
            x: latlng.lng * R / 180,
            y: Math.log(Math.tan(Math.PI / 4 + latlng.lat * Math.PI / 360)) / Math.PI * R
        }) } },
        getCenter() { return centre; },
        setCenter(c) { centre = c; },
        getPane(name) { return panes[name] || null; },
        createPane(name) { panes[name] = { style: {} }; },
        hasLayer(l) { return layers.has(l); },
        addLayer(l) {
            layers.add(l); l._map = this;
            if (typeof l.onAdd === 'function') l.onAdd(this);
            (handlers.layeradd || []).forEach((fn) => fn({ layer: l }));
        },
        removeLayer(l) {
            layers.delete(l);
            if (typeof l.onRemove === 'function') l.onRemove(this);
            (handlers.layerremove || []).forEach((fn) => fn({ layer: l }));
        },
        on(type, fn) { String(type).split(' ').forEach((t) => { (handlers[t] = handlers[t] || []).push(fn); }); },
        fire(type, e) { (handlers[type] || []).forEach((fn) => fn(e)); },
        eachLayer(fn) { layers.forEach(fn); },
        unproject(point, z) {
            const n = Math.pow(2, z);
            const lng = (point.x / (256 * n)) * 360 - 180;
            const y = 0.5 - point.y / (256 * n);
            const lat = (2 * Math.atan(Math.exp(y * 2 * Math.PI)) - Math.PI / 2) * 180 / Math.PI;
            return { lat, lng };
        }
    };
}

/** The tile of zoom z that holds a point, as Leaflet numbers it. */
function tileAt(lng, lat, z) {
    const n = Math.pow(2, z);
    const latR = lat * Math.PI / 180;
    return {
        x: Math.floor((lng + 180) / 360 * n),
        y: Math.floor((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2 * n)
    };
}

async function main() {
    /* ── B1. the probe URL of a WMS and of a 512 px TMS entry ──────────── */
    const nrw = cat.sources.find((s) => s.id === 'cat-nat-nrw');
    const e1 = I.makeEntry(nrw, { key: 'nw_hist_dop_1988', year: 1988, label: 'x', url: nrw.pre + nrw.layers[0][4] + nrw.suf, type: 'wms', maxzoom: 20 });
    ok(/BBOX=779046\.\d+,6692214\.\d+,780269\.\d+,6693437\.\d+/.test(I.natTileAt(e1, 7.0, 51.4)),
        'a WMS probe asks for the bbox of the zoom-15 tile at the centre');
    const ven = cat.sources.find((s) => s.id === 'cat-nat-timeatlas-venice');
    const row = ven.layers[0];
    const e3 = I.makeEntry(ven, { key: row[0], year: row[1], label: row[3], url: ven.pre + row[4] + ven.suf, type: 'tms', maxzoom: row[6], minzoom: row[7], tileSize: row[8] });
    ok(/EPSG:900913x2:15\/11731\/17506\?format=image\/png$/.test(I.natTileAt(e3, 12.33, 45.43)),
        'a 512 px service is numbered like the 256 px grid (WMTS REST: {TileMatrix}/{TileRow}/{TileCol})');

    /* ── B2. which sources answer at a few places ──────────────────────── */
    const A = H.create({ catalog: cat })._internals;
    const ids = (lat, lng) => A.activeSources(lat, lng).map((s) => s.id);
    ok(ids(44.4, 26.1).includes('dl-copernicus-vhr') && ids(44.4, 26.1).includes('cat-nat-gtimelapse') &&
       ids(44.4, 26.1).includes('cat-nat-mspc-landsat') && ids(44.4, 26.1).includes('cat-nat-mspc-s2'),
        'Bucharest: the Copernicus mosaics and the global series');
    ok(ids(48.85, 2.35).includes('cat-ign'), 'Paris: IGN');
    ok(ids(46.95, 7.45).includes('cat-swissimage') && ids(46.95, 7.45).includes('cat-swiss-maps'), 'Bern: swisstopo');
    ok(ids(59.91, 10.75).includes('cat-kartverket'), 'Oslo: Kartverket');
    ok(ids(40.7, -74).includes('cat-nat-nyc') && ids(35.7, 139.7).includes('cat-nat-gsi'), 'New York and Tokyo: their own agencies');
    eq(ids(88, 0), [], 'the North Pole: no source');
    ok(!cat.sources.some((s) => s.kind === 'merra2' && ids(44.4, 26.1).includes(s.id)), 'MERRA-2 is climate data, not imagery');

    /* ── B3. a pass with scripted pictures ─────────────────────────────── */
    const L = fakeL();
    const map = fakeMap({ lat: 44.4, lng: 26.1 });
    const base = new L.TileLayer('https://base/{z}/{x}/{y}', { pane: 'pane_satellite' });
    map.addLayer(base);
    const seen = [];
    const env = {
        window: { _dlMap: map, _satLayer: base, getArcgisBasemap: () => 'esri', console },
        L, catalog: cat, map,
        registry: {
            get: (id) => ({ layer: id === 'sat.vhr-2012' ? 'Image' : 'VHR', format: 'image/jpeg', version: '1.1.1', maxNativeZoom: 17 }),
            url2d: (id) => 'https://discomap.example/' + id,
            wms2dOptions: (id, extra) => Object.assign({ layers: 'x' }, extra)
        },
        now: () => Date.UTC(2026, 11, 8),
        /* The national probes answer nothing; the three Copernicus mosaics do. */
        picture: (url) => { seen.push(url); return Promise.resolve(url.includes('discomap') ? 'img:' + url : null); }
    };
    env.window.L = L;
    const hi = H.create(env);
    const states = [];
    hi.on((s) => states.push(s));
    eq(hi.isEnabled(), false, 'the engine starts off');
    eq(map.hasLayer(base), true, 'the base image is the only layer');
    eq(seen.length, 0, 'nothing is requested while the switch is off');

    hi.setEnabled(true);
    await wait(400);
    let st = hi.getState();
    eq(st.loading, false, 'the pass finished');
    eq(st.years.map((g) => g.year).slice(0, 3), [1982, 1983, 1984], 'the years come sorted, oldest first');
    ok(st.years.length >= 40, 'Bucharest lists the years of the global series and of the mosaics: ' + st.years.length);
    const y2012 = st.years.find((g) => g.year === 2012);
    eq(y2012.entries[0].source, 'dl-copernicus-vhr', 'the 2.5 m mosaic is the first image of 2012');
    ok(y2012.entries.some((e) => e.type === 'timelapse') && y2012.entries.some((e) => e.type === 'pc'),
        'the global series are listed behind it');
    eq(seen.filter((u) => u.includes('discomap')).length, 3, 'the three Copernicus mosaics were probed');
    ok(states.length >= 3, 'the bar is told as the answers land');

    /* ── B4. a year replaces the base; „Present” brings it back ────────── */
    eq(hi.selectYear(2012), true, '2012 is listed');
    eq(map.hasLayer(base), false, 'the base image is parked');
    eq(map._layers.size, 1, 'one image on the map — never one over another');
    eq(hi.getState().selected.year, 2012);
    const at = hi.selectedIndex();
    eq(hi.step(1), true, 'the next image of the year');
    ok(hi.selectedIndex() !== at, '… is a different one');
    eq(hi.selectPresent(), true);
    eq(map.hasLayer(base), true, 'the base image is back');
    eq(map._layers.size, 1);
    eq(hi.getState().selected, null);

    /* ── B5. a base that arrives while an image is shown wins ──────────── */
    hi.selectYear(2018);
    const other = new L.TileLayer('https://other/{z}/{x}/{y}', { pane: 'pane_satellite' });
    env.window._satLayer = other;
    map.addLayer(other);
    await wait(10);
    eq(hi.getState().selected, null, 'the present is back');
    eq(map.hasLayer(other), true);
    eq(map._layers.size, 1);

    /* ── B6. a year asked for before the pass answered ─────────────────── */
    hi.setEnabled(false);
    hi.setEnabled(true);
    eq(hi.selectYear(2021), false, 'nothing is listed yet');
    eq(hi.getState().pending, { year: 2021, index: null });
    await wait(400);
    eq(hi.getState().selected.year, 2021, 'applied when the pass landed');
    eq(hi.getState().pending, null);

    /* ── B7. a WMS layer: bounded, and the same tile in 2D and in 3D ───── */
    const centre = { lat: 51.4, lng: 7.0 };
    map.setCenter(centre);
    env.picture = (url) => { seen.push(url); return Promise.resolve('px:' + url); };
    hi.setEnabled(false);
    hi.setEnabled(true);
    await wait(400);
    st = hi.getState();
    ok(st.years.length >= 50, 'NRW lists its flight years: ' + st.years.length);
    eq(hi.selectYear(st.years[0].year), true);
    const wms = [...map._layers][0];
    eq(wms.options.pane, 'pane_sat_hist');
    eq(wms.options.bounds.getSouth(), nrw.bbox[1], 'the layer is bounded by the extent of the source');
    const z = 15;
    const tile = tileAt(centre.lng, centre.lat, z);
    const want = I.tileBbox(z, tile.x, tile.y);
    wms._tileZoom = z;
    const url2d = wms.getTileUrl({ x: tile.x, y: tile.y, z });
    const shim = Object.create(wms);          // what js/map3d-mirror.js asks through
    shim._tileZoom = z;
    eq(wms.getTileUrl.call(shim, { x: tile.x, y: tile.y, z }), url2d, 'the 3D mirror asks for the same tile');
    const got = /BBOX=([^&]+)/.exec(url2d)[1].split(',').map(Number);
    eq(got.length, 4);
    got.forEach((v, i) => ok(Math.abs(v - want[i]) < 0.01, 'bbox ' + i + ': ' + v + ' vs ' + want[i]));
    ok(/^https:\/\/www\.wms\.nrw\.de\/geobasis\/wms_nw_hist_dop\?/.test(url2d), url2d);

    /* ── B8. 512 px tiles: Leaflet’s grid is the service’s own zoom ─────── */
    const venice = { lat: 45.43, lng: 12.33 };
    map.setCenter(venice);
    map.fire('moveend');
    await wait(900);
    st = hi.getState();
    ok(st.years.some((g) => g.year === 1729), 'Venice lists its old maps');
    eq(hi.selectYear(1729), true);
    const big = [...map._layers][0];
    eq(big.getTileSize().x, 512);
    const vt = tileAt(venice.lng, venice.lat, 15);
    const expected = (ven.pre + row[4] + ven.suf)
        .replace('{z}', '15').replace('{x}', String(vt.x)).replace('{y}', String(vt.y));
    big._tileZoom = 15;
    eq(big.getTileUrl({ x: vt.x, y: vt.y, z: 15 }), expected);
    const bigShim = Object.create(big);
    bigShim._tileZoom = 15;
    eq(big.getTileUrl.call(bigShim, { x: vt.x, y: vt.y, z: 15 }), expected, 'and the same in 3D');

    /* ── B9. every pane a base image can be drawn in is hidden meanwhile ─ */
    const panes = map._panes;
    panes.offlineBase = { style: {} };
    panes['dl-viz-local'] = { style: {} };
    const offline = new L.TileLayer('offline/{z}/{x}/{y}', { pane: 'offlineBase' });
    map.addLayer(offline);
    eq(hi.selectYear(1729), true);
    eq(panes.pane_satellite.style.display, 'none');
    eq(panes.offlineBase.style.display, 'none');
    eq(panes['dl-viz-local'].style.display, 'none');
    eq(offline._dl3dSkip, true, 'the hidden offline tiles are not mirrored into 3D');
    eq(map.hasLayer(offline), true, 'but stay in the layer tree');
    eq(hi.selectPresent(), true);
    eq(panes.pane_satellite.style.display, '');
    eq(panes.offlineBase.style.display, '');
    eq(offline._dl3dSkip, false);

    /* ── B9b. a base that was already off the map is not put back ───────── */
    map.removeLayer(env.window._satLayer);      // the offline tiles had replaced it
    eq(hi.selectYear(1729), true);
    eq(hi.selectPresent(), true);
    eq(map.hasLayer(env.window._satLayer), false, 'no second satellite image under the offline tiles');
    map.addLayer(env.window._satLayer);

    /* ── B10. moving away from a source: the base comes back ───────────── */
    eq(hi.selectYear(1729), true);
    map.setCenter({ lat: 48.85, lng: 2.35 });
    map.fire('moveend');
    await wait(900);
    eq(hi.getState().selected, null, 'the Venice map does not cover Paris');
    eq(map.hasLayer(env.window._satLayer), true, 'so the base image is back');

    /* ── B11. the switch off: the image goes, the base stays ───────────── */
    hi.selectYear(2012);
    ok(!map.hasLayer(env.window._satLayer), 'an image is showing');
    hi.setEnabled(false);
    st = hi.getState();
    eq(st.enabled, false);
    eq(st.years.length, 0);
    eq(st.selected, null);
    eq(map.hasLayer(env.window._satLayer), true, 'the base image is back');
    ok(![...map._layers].some((l) => l.options.pane === 'pane_sat_hist'), 'no historical layer is left on the map');
    const before = seen.length;
    await wait(500);
    eq(seen.length, before, 'and nothing is requested while the switch is off');

    console.log('OK — ' + checks + ' checks: the „Istoric” slider and its overlay are gone; the „Historical images”');
    console.log('    switch and the year bar are wired, tagged and precached; the engine lists the years, shows one');
    console.log('    image at a time in place of the base, and brings the base back.');
}

main().catch((error) => {
    console.error('FAILED:', error && error.message ? error.message : error);
    if (error && error.stack) console.error(error.stack.split('\n').slice(1, 4).join('\n'));
    process.exit(1);
});
