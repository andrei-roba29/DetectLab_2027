'use strict';
// The Sources section in a real browser, served from 127.0.0.1 with no outside
// network: the three folds, the terrain sources of your own (library, form,
// TileJSON), the raster basemaps and overlays, the coverage tree with its
// footprints, search results, Use, the list under the cursor, what is kept
// between visits, and the Premium gate of the Layers panel.
//   PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-sources-browser.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
for (const asset of ['js/terrain-sources-library.js?v=1', 'js/terrain-sources.js?v=1', 'js/terrain-sources-ui.js?v=20261224-zoom-clamp',
    'js/terrain-kernels.js?v=6', 'js/vendor/tz-lookup.js?v=1', 'js/terrain-ramps-library.js?v=1', 'js/terrain-ramps.js?v=1',
    'js/lidar-hillshade.js?v=4', 'js/terrain-options.js?v=18', 'js/terrain-tiles.js?v=13', 'js/terrain-gl.js?v=20261227-mobile-viz-area', 'js/visualization-modes.js?v=20261227-mobile-viz-area', 'js/terrain-sheet.js?v=9', 'css/terrain-sheet.css?v=15']) {
    assert(read('index.html').includes(asset) && read('sw.js').includes(asset), 'missing asset ' + asset);
}
assert(Number((read('sw.js').match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]) >= 471, 'the service worker cache name');
for (const old of ['js/terrain-options.js?v=3', 'js/terrain-tiles.js?v=5', 'js/terrain-sheet.js?v=4', 'css/terrain-sheet.css?v=4',
    'js/terrain-options.js?v=4', 'js/terrain-tiles.js?v=6', 'js/terrain-sheet.js?v=5', 'css/terrain-sheet.css?v=5']) {
    assert(read('sw.js').includes(old), 'installed PWAs still fetch ' + old);
}
if (!process.env.PUPPETEER_MODULE_DIR) {
    console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    process.exit(0);
}
process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
const puppeteer = req('puppeteer-core');
const chromium = req('@sparticuz/chromium');
const bin = chromium.default || chromium;

const failures = [];
const check = (ok, what, detail) => {
    const line = what + (!ok && detail ? ' — ' + detail : '');
    if (!ok) failures.push(line);
    console.log((ok ? '  ok   ' : '  FAIL ') + line);
};
const section = (title) => console.log('\n' + title);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ── fixtures ─────────────────────────────────────────────────────────── */
function pngRgb(width, height, pixel) {
    const stride = width * 3 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const [r, g, b] = pixel(x, y);
        raw[y * stride + 1 + x * 3] = r; raw[y * stride + 2 + x * 3] = g; raw[y * stride + 3 + x * 3] = b;
    }
    const chunk = (type, data) => {
        const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([head, body, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('EIND'.replace('EIND', 'IEND'), Buffer.alloc(0))]);
}
const PNG = pngRgb(8, 8, (x, y) => [40 + x * 20, 90, 160 + y * 10]);
function varint(v) { const out = []; do { let b = v & 0x7f; v = Math.floor(v / 128); if (v) b |= 0x80; out.push(b); } while (v); return out; }
const tag = (field, wire) => varint((field << 3) | wire);
const bytes = (field, payload) => tag(field, 2).concat(varint(payload.length), payload);
const str = (field, value) => bytes(field, Array.from(Buffer.from(value, 'utf8')));
const zigzag = (v) => (v >= 0 ? v * 2 : -v * 2 - 1);
function mvtTile(layers) {
    const out = [];
    layers.forEach((layer) => {
        const keys = [], values = [], features = [];
        layer.features.forEach((f) => {
            const names = Object.keys(f.tags), packed = [];
            const idx = names.map((key) => { let i = keys.indexOf(key); if (i < 0) { keys.push(key); i = keys.length - 1; } return i; });
            names.forEach((key, i) => {
                let vi = values.findIndex((v) => v.value === f.tags[key]);
                if (vi < 0) { values.push({ value: f.tags[key], bytes: str(1, String(f.tags[key])) }); vi = values.length - 1; }
                packed.push(idx[i], vi);
            });
            const commands = [];
            let cx = 0, cy = 0;
            f.rings.forEach((ring) => {
                commands.push(9, zigzag(ring[0][0] - cx), zigzag(ring[0][1] - cy)); cx = ring[0][0]; cy = ring[0][1];
                commands.push(((ring.length - 1) << 3) | 2);
                ring.slice(1).forEach((p) => { commands.push(zigzag(p[0] - cx), zigzag(p[1] - cy)); cx = p[0]; cy = p[1]; });
                commands.push(15);
            });
            const g = []; commands.forEach((c) => g.push.apply(g, varint(c)));
            const body = [].concat(tag(3, 0), varint(3), bytes(4, g));
            const p = []; packed.forEach((v) => p.push.apply(p, varint(v)));
            body.push.apply(body, bytes(2, p));
            features.push(bytes(2, body));
        });
        const body = [].concat(str(1, layer.name), ...features, ...keys.map((k) => str(3, k)), ...values.map((v) => bytes(4, v.bytes)), tag(5, 0), varint(layer.extent || 4096));
        out.push.apply(out, bytes(3, body));
    });
    return Buffer.from(out);
}
const MVT = mvtTile([{ name: 'coverage', extent: 4096, features: [
    { tags: { source: 'ahn' }, rings: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]]] },
    { tags: { source: 'glo30' }, rings: [[[100, 100], [300, 100], [300, 300], [100, 300], [100, 100]]] }
] }]);

const STUBS = `(() => {
    window.__calls = [];
    window.__overlays = [];
    window.__premiumModal = 0;
    window.__panel = 0;
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:400px;z-index:-1';
    document.querySelector('.map-frame').append(host);
    const map = L.map(host, { zoomControl: false, attributionControl: false }).setView([44.5, 25.5], 9);
    map.createPane('pane_satellite');
    map.createPane('pane_sat_hist');
    window._dlMap = map;
    window._dlIsPremium = () => false;
    window.DetectLabMap3D = { isOpen: () => false, open() {}, close() {}, getExaggeration: () => 1, setExaggeration: (v) => v };
    window.DetectLabGlobeGate = { open() {} };
    window.openMapTutorial = () => {};
    window.SATELLITE_MAX_NATIVE_Z = 18;
    window._satPeriod = 'prezent';
    window.__base = 'imagery';
    window.getArcgisBasemap = () => window.__base;
    window.setArcgisBasemap = (key) => { window.__base = key; window.__calls.push('base:' + key); return key; };
    window.setSatPeriod = (index) => { window._satPeriod = ['2012', '2018', '2021', 'prezent'][index]; window.__calls.push('period:' + index); };
    const DEFS = [
        { id: 'uat.test', group: 'uat', kind: 'wms', title: { en: 'UAT test', ro: 'UAT test' }, bounds: [[44, 25], [45, 26]], maxNativeZoom: 16, url: 'https://example.test/wms', layer: 'a', ui: { toggle: 'uatToggle' } },
        { id: 'uat.edge', group: 'uat', kind: 'wms', title: { en: 'Edge layer', ro: 'Strat de margine' }, bounds: [[44.0, 24.9], [44.3, 25.2]], maxNativeZoom: 16, ui: { toggle: 'edgeToggle' } },
        { id: 'hist.sheet-1855', group: 'hist-free', kind: 'xyz', title: { en: 'Sheet 1855', ro: 'Foaia 1855' }, bounds: [[44.2, 25.2], [44.8, 25.8]], maxNativeZoom: 15, ui: { toggle: 'histToggle' } },
        { id: 'lidar.test', group: 'lidar', kind: 'xyz', title: { en: 'LiDAR test', ro: 'LiDAR test' }, bounds: [[44.1, 25.1], [44.9, 25.9]], maxNativeZoom: 12, ui: { toggle: 'lidarToggle' } },
        { id: 'premium.test', group: 'hist-premium', kind: 'xyz', title: { en: 'Premium sheet 1900', ro: 'Foaie premium 1900' }, bounds: [[44.3, 25.3], [44.7, 25.7]], ui: { toggle: 'premiumToggle' } },
        { id: 'base.imagery', group: 'base', kind: 'xyz', title: { en: 'Imagery' }, ui: {} },
        { id: 'mirror.stub', group: 'mirror', stub: true, title: { en: 'stub' }, bounds: [[0, 0], [1, 1]] }
    ];
    const aws = { tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 15, encoding: 'terrarium', tileSize: 256, attribution: 'AWS' };
    window.DetectLabLayers = {
        TERRAIN_PROVIDERS: { 'aws-terrarium': aws },
        terrainSource: () => Object.assign({ provider: 'aws-terrarium' }, aws),
        config: () => ({ terrain: {} }),
        GROUPS: { uat: { label: { en: 'UAT', ro: 'UAT' } }, 'hist-free': { label: { en: 'Historical maps', ro: 'Hărți istorice' } }, 'hist-premium': { label: { en: 'Premium historical maps', ro: 'Hărți istorice premium' } }, lidar: { label: { en: 'LiDAR', ro: 'LiDAR' } } },
        list: () => DEFS, get: (id) => DEFS.find((d) => d.id === id),
        is2dActive: (def) => { const el = def.ui && def.ui.toggle && document.getElementById(def.ui.toggle); return !!(el && el.checked); }
    };
    // The Layers panel's rule for a non-premium visitor: nothing in a premium row reacts.
    document.addEventListener('click', (event) => {
        if (event.target.closest && event.target.closest('.transp-layer-row[data-category="premium"]') && !window._dlIsPremium()) {
            event.preventDefault(); event.stopPropagation(); window.__premiumModal++;
        }
    }, true);
    document.getElementById('transpTab').onclick = () => { window.__panel++; };
    // The per-view catalogs and the provenance lookups answer from this server.
    const real = window.fetch.bind(window);
    window.fetch = (url, init) => {
        const u = String(url);
        if (u.includes('download.mapterhorn.com/attribution.json'))
            return real('/fixtures/attribution.json');
        if (u.includes('single-archive-tiles.mapterhorn.com/coverage/'))
            return real('/fixtures/coverage.mvt');
        if (u.startsWith('https://qms.nextgis.com/api/v1/geoservices/?'))
            return real('/fixtures/qms.json');
        if (u.startsWith('https://qms.nextgis.com/api/v1/geoservices/7/'))
            return real('/fixtures/qms-detail.json');
        if (u.startsWith('https://annotations.allmaps.org/maps.geojson'))
            return real('/fixtures/allmaps.json');
        if (u.includes('s3.amazonaws.com/elevation-tiles-prod/terrarium/'))
            return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'x-amz-meta-x-imagery-sources': 'srtm/srtm_20_04.tif, ned13/ned13_1arcsec.tif' } }));
        return real(url, init);
    };
    window.__t = {
        text(selector, value, scope) {
            const el = Array.from((scope || document).querySelectorAll(selector)).find((x) => x.textContent.trim() === value || x.getAttribute('aria-label') === value || x.getAttribute('title') === value);
            if (!el) throw new Error('no ' + selector + ' "' + value + '"');
            return el;
        },
        click(selector, value, scope) { this.text(selector, value, scope).click(); },
        fold(index) { return document.querySelectorAll('.ts-sources > details')[index]; },
        res(value, scope) {
            const el = Array.from((scope || document).querySelectorAll('.ts-cov-res')).find((x) => x.querySelector('.ts-src-name').textContent === value);
            if (!el) throw new Error('no result "' + value + '"');
            return el;
        },
        rasters() { const out = []; _dlMap.eachLayer((l) => { if (l.options && String(l.options.pane || '').startsWith('dl-src-') && l.options.pane !== 'dl-src-coverage') out.push(l); }); return out; },
        coverage() { let found = null; _dlMap.eachLayer((l) => { if (l._dl3dSkip && l.getLayers) found = l; }); return found; }
    };
})();`;

// js/terrain-tiles.js installs the real overlay factory when it loads; the test
// swaps it for a layer that downloads nothing (the engine's sources are
// checked through window.terrainRasterSources instead).
const OVERLAY_STUB = `window.createTerrainOverlay = (m, mode, settings) => {
    const layer = L.gridLayer({});
    window.__overlays.push({ mode, source: settings.shade.source });
    return layer;
};`;

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.mvt': 'application/vnd.mapbox-vector-tile', '.png': 'image/png' };
const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    const send = (body, type, extra) => { response.writeHead(200, Object.assign({ 'content-type': type, 'access-control-allow-origin': '*' }, extra || {})); response.end(body); };
    const file = (name) => { try { return fs.readFileSync(path.join(root, name)); } catch (e) { return null; } };
    if (url.pathname === '/test.html') {
        const scripts = ['leaflet', 'map3d-mirror', 'finland-tm35', 'danish-layers.config', 'vendor/lerc-3.min', 'terrain-global', 'terrain-reference', 'terrain-kernels', 'vendor/tz-lookup', 'terrain-ramps-library', 'terrain-ramps', 'basemap-ge-historical', 'basemap-sources', 'terrain-options', 'terrain-tiles', 'visualization-modes',
            'terrain-sources-library', 'terrain-sources', 'terrain-export', 'terrain-export-ui', 'terrain-sources-ui', 'terrain-sheet'];
        return send(`<!doctype html><meta charset="utf-8"><style>${read('css/leaflet.css')}\n${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
            body{margin:0}.map-frame{height:100vh;position:relative}</style><body class="is-pwa">
            <div class="map-frame"><button id="transpTab"></button>
                <div id="layerPanel"><div class="transp-layer-row" data-category="free">
                    <input type="checkbox" id="uatToggle"><input type="checkbox" id="edgeToggle"><input type="checkbox" id="histToggle"><input type="checkbox" id="lidarToggle"></div>
                    <div class="transp-layer-row" data-category="premium"><input type="checkbox" id="premiumToggle"></div></div>
                <aside id="terrainSheet"></aside><div id="vizPanel"></div></div>
            ${scripts.map((name) => `<script src="/js/${name}.js"></script>`).join('\n').replace('<script src="/js/terrain-options.js"></script>', '<script>' + STUBS + '</script>\n<script src="/js/terrain-options.js"></script>')
            .replace('<script src="/js/visualization-modes.js"></script>', '<script>' + OVERLAY_STUB + '</script>\n<script src="/js/visualization-modes.js"></script>')}`, 'text/html');
    }
    if (url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/')) {
        const body = file(url.pathname.slice(1));
        return body ? send(body, TYPES[path.extname(url.pathname)] || 'application/octet-stream') : (response.writeHead(404), response.end());
    }
    if (/^\/tiles\/\d+\/\d+\/\d+\.png$/.test(url.pathname) || url.pathname === '/wms') return send(PNG, 'image/png');
    if (url.pathname === '/tilejson.json') return send(JSON.stringify({ tiles: ['http://' + request.headers.host + '/tiles/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 9, bounds: [24, 43, 27, 46], attribution: '© Local' }), 'application/json');
    if (url.pathname === '/fixtures/coverage.mvt') return send(MVT, 'application/vnd.mapbox-vector-tile');
    if (url.pathname === '/fixtures/attribution.json') return send(JSON.stringify([{ source: 'ahn', name: 'AHN', producer: 'Rijkswaterstaat', license: 'CC BY 4.0', resolution: 0.5, website: 'https://www.ahn.nl/' }]), 'application/json');
    if (url.pathname === '/fixtures/qms.json') return send(JSON.stringify({ next: null, results: [
        { id: 7, name: 'Town plan', type: 'tms', extent: 'SRID=4326;POLYGON((25.2 44.2,25.8 44.2,25.8 44.8,25.2 44.8,25.2 44.2))' },
        { id: 8, name: 'Whole world', type: 'wms', extent: 'SRID=4326;POLYGON((-180 -85,180 -85,180 85,-180 85,-180 -85))' }
    ] }), 'application/json');
    if (url.pathname === '/fixtures/qms-detail.json') return send(JSON.stringify({ id: 7, name: 'Town plan', type: 'tms', url: 'http://' + request.headers.host + '/tiles/{z}/{x}/{y}.png', z_min: 3, z_max: 17, y_origin_top: true, copyright_text: '© Town' }), 'application/json');
    if (url.pathname === '/fixtures/allmaps.json') return send(JSON.stringify({ type: 'FeatureCollection', features: [{
        type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[25.2, 44.2], [25.6, 44.2], [25.6, 44.6], [25.2, 44.2]]] },
        properties: { id: 'https://annotations.allmaps.org/maps/a1', resource: { id: 'https://www.davidrumsey.com/luna/servlet/iiif/a1/canvas', provider: [{ label: { en: ['Rumsey'] } }], partOf: [{ label: { en: ['Plan de Paris 1739'] } }] }, _allmaps: { area: 25000000, scale: 4000 }, modified: '2026-01-02' }
    }] }), 'application/json');
    response.writeHead(404);
    response.end();
});

(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await puppeteer.launch({ executablePath: await bin.executablePath(), args: bin.args, headless: true });
    const errors = [];
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 900, height: 800 });
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) console.log('  [page] ' + m.text()); });
        const ev = (fn, ...args) => page.evaluate(fn, ...args);
        const until = (fn, ...args) => page.waitForFunction(fn, { timeout: 8000 }, ...args).then(() => true, () => false);
        // The sheet itself starts folded to its header: open it, then the Sources fold.
        const open = () => ev(() => {
            const body = document.querySelector('#terrainSheet .ts-body');
            if (body.hidden) document.querySelector('#terrainSheet [data-action="toggle"]').click();
            document.querySelector('.ts-sources').open = true;
        });
        const modalHidden = () => until(() => document.querySelector('.ts-src-modal').hidden);
        await page.goto(base + '/test.html');
        await until(() => window.DetectLabSources && window.__t && document.querySelector('.ts-sources') && window._dlMap);

        section('The section');
        await open();
        await sleep(350);   // the sheet's body grows over 0.2 s
        const shape = await ev(() => ({
            title: document.querySelector('.ts-sources > summary span').textContent,
            subs: Array.from(document.querySelectorAll('.ts-sources > details > summary > span')).map((e) => e.textContent),
            master: !!document.querySelector('.ts-sources .ts-src-master'),
            terrainRows: __t.fold(0).querySelectorAll('.ts-src-row').length,
            engine: Object.keys(window.terrainRasterSources()).join()
        }));
        check(shape.title === 'Sources', 'the fold is called Sources');
        check(shape.subs.join('|') === 'Terrain|Basemaps and Overlays|Sources Coverage', 'it holds the three parts: ' + shape.subs.join(' · '));
        check(shape.master, 'Sources Coverage has its switch in the header');
        check(shape.terrainRows === 4 && shape.engine === 'mapterhorn,esri,aws,gem15', 'Default Terrains lists every built-in elevation source: ' + shape.engine);

        section('Terrain');
        // A mode that is off has no overlay to rebuild: switch Hillshade on first, as a visitor would.
        await ev(() => { const box = document.querySelector('.vm-mode[data-mode=shade] input'); if (!box.checked) box.click(); });
        check(await ev(() => __overlays.length === 1 && __overlays[0].mode === 'shade' && DetectLabVisualization.isHillshadeOn() && localStorage.getItem('dl.viz.shade') === null && !document.querySelector('.vm-mode[data-mode=shade] .vm-body').hidden), 'switching Hillshade on draws its overlay, stores nothing and shows its settings in the card');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'Esri World Elevation - LERC'));
        check(await ev(() => document.querySelector('#vm-shade [data-param=source]').value === 'esri' && __overlays.at(-1).source === 'esri'), 'picking a terrain source drives the Visualization fold and rebuilds its overlays');
        await ev(() => { const row = __t.text('.ts-src-row', 'Esri World Elevation - LERC', __t.fold(0).parentElement); row.querySelector('.ts-src-iconbtn').click(); });
        const info = await ev(() => ({ open: !document.querySelector('.ts-src-modal').hidden, title: document.querySelector('.ts-src-modal-title').textContent, text: document.querySelector('.ts-src-modal-body').textContent }));
        check(info.open && info.title === 'Esri World Elevation - LERC' && /Licence/.test(info.text) && /TopoBathy/.test(info.text), 'its info dialog names the licence and the dataset');
        check(/GDAL command for the view/.test(info.text) && /elevation3d\.arcgis\.com/.test(info.text), 'and gives the tile address and the GDAL command to copy');
        const box = await ev(() => { const m = document.querySelector('.ts-src-modal').getBoundingClientRect(), s = document.getElementById('terrainSheet').getBoundingClientRect(); return { inside: m.left >= s.left - 1 && m.right <= s.right + 1 && m.top >= s.top - 1 && m.bottom <= s.bottom + 1, bottom: Math.abs(m.bottom - s.bottom) < 1, height: m.height / s.height }; });
        check(box.inside && box.bottom && box.height <= 0.83 && box.height > 0.3, 'the dialog sits inside the open sheet, at its bottom', JSON.stringify(box));
        await ev(() => __t.click('.ts-src-iconbtn', 'Close'));
        check(await ev(() => document.querySelector('.ts-src-modal').hidden), 'the dialog closes');
        await ev(() => __t.click('.ts-src-btn', 'Library', __t.fold(0)));
        await ev(() => { const f = document.querySelector('.ts-src-modal-body .ts-src-filter'); f.value = 'linz'; f.dispatchEvent(new Event('input', { bubbles: true })); });
        check(await ev(() => document.querySelectorAll('.ts-src-librow').length === 1 && /LINZ/.test(document.querySelector('.ts-src-librow').textContent)), 'the library search finds the New Zealand DEM');
        await ev(() => __t.click('.ts-src-librow .ts-src-btn', 'Add'));
        check(await ev(() => document.querySelector('.ts-src-librow .ts-src-btn').textContent === 'Added'), 'Add marks it as added');
        await ev(() => __t.click('.ts-src-iconbtn', 'Close'));
        const added = await ev(() => {
            const select = document.querySelector('#vm-shade [data-param=source]');
            const id = 'custom:custom-nz-linz-dem1';
            return {
                rows: __t.fold(0).querySelectorAll('.ts-src-row').length, option: !!select.querySelector('option[value="' + id + '"]'), source: window.terrainRasterSources()[id],
                keys: Object.keys(window.terrainRasterSources()).join(), options: Array.from(select.options).map((o) => o.value).join(), status: document.querySelector('.ts-src-status').textContent
            };
        });
        check(added.rows === 5 && added.option, 'the added dataset is a row, and an option of the Visualization fold', JSON.stringify({ rows: added.rows, option: added.option, keys: added.keys, options: added.options, status: added.status }));
        check(added.source && added.source.encoding === 'mapbox' && added.source.tiles.length === 1 && added.source.maxzoom === 18, 'the tile engine reads it as Terrain-RGB to z18', JSON.stringify(added.source));
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'NZL - LINZ national 1m LiDAR DEM - Terrain-RGB'));
        check(await ev(() => document.querySelector('#vm-shade [data-param=source]').value === 'custom:custom-nz-linz-dem1' && __overlays.at(-1).source === 'custom:custom-nz-linz-dem1'), 'picking it makes it the elevation source');
        await ev(() => __t.click('.ts-src-btn', 'Add Terrain', __t.fold(0)));
        await ev(() => document.querySelector('.ts-src-form').requestSubmit());
        check(await ev(() => document.querySelectorAll('.ts-src-errors div').length >= 2), 'an empty form names what is missing');
        await ev((origin) => { const f = document.querySelector('.ts-src-form').querySelectorAll('input, select, textarea'); f[0].value = 'Local DEM'; f[2].value = origin + '/tiles/{z}/{x}/{y}.png'; document.querySelector('.ts-src-form').requestSubmit(); }, base);
        check(await modalHidden(), 'a terrain source of your own is saved once its tiles are read');
        check(await ev(() => __t.fold(0).querySelectorAll('.ts-src-row').length === 6 && document.querySelector('#vm-shade [data-param=source]').value.startsWith('custom:custom-')), 'and becomes the elevation source');
        await ev(() => __t.click('.ts-src-btn', 'Add Terrain', __t.fold(0)));
        await ev((origin) => { const f = document.querySelector('.ts-src-form').querySelectorAll('input, select, textarea'); f[0].value = 'From TileJSON'; f[1].value = 'tilejson'; f[2].value = origin + '/tilejson.json'; document.querySelector('.ts-src-form').requestSubmit(); }, base);
        check(await modalHidden() && await ev(() => { const s = window.terrainRasterSources()[document.querySelector('#vm-shade [data-param=source]').value] || {}; return s.maxzoom === 9 && s.minzoom === 0 && /^https?:\/\/[^/]+\/tiles\//.test(s.tiles[0]); }), 'a TileJSON address resolves to its tiles, bounds and zoom');
        await ev(() => __t.click('.ts-src-btn', 'Edit', __t.fold(0)));
        await ev(() => { const row = __t.text('.ts-src-row', 'Local DEM', __t.fold(0).parentElement); __t.click('.ts-src-iconbtn', 'Remove', row); });
        check(await ev(() => { const names = Array.from(__t.fold(0).querySelectorAll('.ts-src-name')).map((n) => n.textContent); return names.length === 6 && !names.includes('Local DEM') && document.querySelector('#vm-shade [data-param=source]').value !== 'custom:' + 'x'; }), 'edit mode removes a source of your own', await ev(() => Array.from(__t.fold(0).querySelectorAll('.ts-src-name')).map((n) => n.textContent).join(' | ')));

        section('Basemaps and Overlays');
        // The rows are the terrain viewer's own (js/basemap-sources.js), in its order.
        check(await ev(() => Array.from(__t.fold(1).querySelector('.ts-src-list').querySelectorAll('.ts-src-row .ts-src-name')).map((n) => n.firstChild.textContent).join('|'))
            === 'Historical Imagery|Google Hybrid|Bing Aerial|ESRI World Imagery|Google Satellite|OpenStreetMap (OpenFreeMap Liberty)|None',
            'the seven default basemaps, in the viewer\'s order');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'Bing Aerial'));
        check(await ev(() => __calls.includes('base:bing') && __base === 'bing' && document.querySelector('#vm-base [data-param=source]').value === 'bing'
            && __t.text('.ts-src-row input[type=radio]', 'Bing Aerial').checked),
            'a default basemap goes through the map\'s own setter, and the fold follows');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'Historical Imagery'));
        check(await ev(() => __base === 'wayback' && document.querySelector('#vm-base [data-param=source]').value === 'historical'
            && Array.from(document.querySelectorAll('.ts-src-hist .ts-src-pills .ts-src-btn')).map((b) => b.textContent).join('|') === 'Wayback|HLS|GE Historical'
            && !!document.querySelector('.ts-src-hist input[type=date]') && !!document.querySelector('.ts-src-hist select')
            && !!document.querySelector('.ts-src-hist select option')),
            'Historical Imagery is the dated source picked last, with its three sources and a date');
        await ev(() => { Array.from(document.querySelectorAll('.ts-src-hist .ts-src-pills .ts-src-btn')).find((b) => b.textContent === 'HLS').click(); });
        check(await ev(() => __base === 'hls' && __calls.includes('base:hls') && document.querySelector('#vm-base [data-param=source]').value === 'historical'
            && Array.from(document.querySelectorAll('.ts-src-hist .ts-src-pills .ts-src-btn')).map((b) => b.getAttribute('aria-pressed')).join('') === 'falsetruefalse'),
            'another dated source can be picked under the same row');
        await ev(() => { const d = document.querySelector('.ts-src-hist input[type=date]'); d.value = '2021-06-15'; d.dispatchEvent(new Event('change', { bubbles: true })); });
        check(await ev(() => window.DetectLabBasemaps.getDate('hls') === '2021-06-15' && document.querySelector('.ts-src-hist select').value === '2021-06-15'),
            'a date typed in is kept for that source');
        await ev(() => { Array.from(document.querySelectorAll('.ts-src-hist .ts-src-btn')).find((b) => b.textContent === 'Newest').click(); });
        check(await ev(() => window.DetectLabBasemaps.getDate('hls') === '' && document.querySelector('.ts-src-hist input[type=date]').value === ''),
            'and "Newest" clears it');
        await ev(() => { const r = document.querySelectorAll('.ts-sources .ts-src-inline input[type=range]')[0]; r.value = 40; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
        check(await ev(() => document.querySelector('.vm-mode[data-mode=base] input[type=range]').value === '40'), 'the basemap opacity drives the Visualization fold\'s slider');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'None'));
        check(await ev(() => __base === 'none' && document.querySelector('#vm-base [data-param=source]').value === 'none'
            && !document.querySelector('.ts-src-hist')),
            'None is a basemap like any other, and shows no dated sources');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'ESRI World Imagery'));
        await ev(() => { const row = __t.text('.ts-src-row input[type=radio]', 'ESRI World Imagery').closest('.ts-src-row'); __t.text('.ts-src-iconbtn', 'Source info', row).click(); });
        check(await ev(() => { const m = document.querySelector('.ts-src-modal'); return !m.hidden && /ESRI World Imagery/.test(m.querySelector('.ts-src-modal-title').textContent) && /Esri/.test(m.querySelector('.ts-src-modal-body').textContent); }),
            'the rows with a source record open it');
        await ev(() => __t.click('.ts-src-iconbtn', 'Close'));
        await ev(() => __t.click('.ts-src-btn', 'Add Overlay', __t.fold(1)));
        await ev((origin) => { const f = document.querySelector('.ts-src-form').querySelectorAll('input, select, textarea'); f[0].value = 'Test overlay'; f[2].value = origin + '/tiles/{z}/{x}/{y}.png'; f[9].value = '25,44,26,45'; document.querySelector('.ts-src-form').requestSubmit(); }, base);
        check(await modalHidden(), 'an overlay of your own is saved');
        const overlay = await ev(() => { const l = __t.rasters()[0]; const pane = l && _dlMap.getPane(l.options.pane); return l && { pane: l.options.pane, z: pane.style.zIndex, url: l._url, bounds: !!l.options.bounds }; });
        check(overlay && overlay.z === '401' && /\/tiles\/\{z\}/.test(overlay.url) && overlay.bounds, 'it is on the map over the basemap, inside its bounds', JSON.stringify(overlay));
        await ev(() => { const box = __t.text('.ts-src-row input[type=checkbox]', 'Test overlay'); box.click(); });
        check(await ev(() => __t.rasters().length === 0 && !_dlMap.getPane('dl-src-raster-' + 'x')), 'switched off, it leaves the map (no tiles are loaded for it)');
        await ev(() => { const box = __t.text('.ts-src-row input[type=checkbox]', 'Test overlay'); box.click(); });
        await ev(() => { const s = document.querySelectorAll('.ts-src-opts select')[1]; s.value = 'top'; s.dispatchEvent(new Event('change', { bubbles: true })); const a = document.querySelectorAll('.ts-src-opts select')[0]; a.value = 'multiply'; a.dispatchEvent(new Event('change', { bubbles: true })); });
        check(await ev(() => { const l = __t.rasters()[0]; const pane = _dlMap.getPane(l.options.pane); return pane.style.zIndex === '660' && pane.style.mixBlendMode === 'multiply'; }), 'stack and transparency change where and how it is drawn');
        await ev(() => __t.click('.ts-src-btn', 'Add Basemap', __t.fold(1)));
        await ev((origin) => { const f = document.querySelector('.ts-src-form').querySelectorAll('input, select, textarea'); f[0].value = 'My base'; f[2].value = origin + '/tiles/{z}/{x}/{y}.png'; document.querySelector('.ts-src-form').requestSubmit(); }, base);
        check(await modalHidden() && await ev(() => document.querySelector('#vm-base [data-param=source]').value === 'none' && !document.querySelector('.ts-sources input[name="ts-src-base"]:checked')), 'a basemap of your own replaces the default one');
        await ev(() => { const box = __t.text('.ts-src-row input[type=checkbox]', 'My base'); box.click(); });
        check(await ev(() => document.querySelector('#vm-base [data-param=source]').value === 'esri' && __base === 'esri'), 'and gives it back when it is switched off');

        section('Sources Coverage');
        // The terrain test flew to New Zealand with its last source: back to the test area.
        await ev(() => new Promise((done) => { _dlMap.once('moveend', done); _dlMap.setView([44.5, 25.5], 9); }));
        const before = await ev(() => window.DetectLabMirror.collect(_dlMap).items.length);
        const beforeExport = await ev(() => window.DetectLabTerrainExport.layerCatalog({ inView: true }).entries.filter((e) => e.key.startsWith('live:')).length);
        await ev(() => document.querySelector('.ts-src-master').click());
        const tree = await ev(() => ({
            headings: Array.from(document.querySelectorAll('.ts-cov-tree > .ts-src-heading')).map((e) => e.textContent),
            groups: Array.from(document.querySelectorAll('.ts-cov-group > summary .ts-src-name')).map((e) => e.textContent),
            leaves: document.querySelectorAll('.ts-cov-leaf').length
        }));
        check(tree.headings.join('|') === 'Terrain|Basemaps · Static|Basemaps · Historical', 'the catalogs are three sections: ' + tree.headings.join(' · '));
        check(['World hillshade', 'National elevation datasets', 'Terrain library', 'Your terrain sources', 'Your basemaps and overlays', 'Basemap library', 'DetectLab layers', 'Historical maps and imagery', 'NextGIS QMS', 'Old maps (Allmaps)'].every((g) => tree.groups.includes(g)), 'every catalog group is there');
        const leavesWanted = await ev(() => {
            const lib = window.DETECTLAB_SOURCE_LIBRARY, saved = JSON.parse(localStorage.getItem('dl.sources.v1'));
            return lib.terrain.filter((s) => s.bounds).length + lib.basemap.filter((s) => s.bounds).length
                + saved.terrains.filter((s) => s.bounds).length + saved.rasters.filter((s) => s.bounds).length
                + window.DetectLabLayers.list().filter((d) => !d.stub && d.group !== 'base' && d.bounds).length + 4;
        });
        check(tree.leaves === leavesWanted && await ev(() => !!document.querySelector('.ts-cov-leaf input[data-leaf="reg:uat.test"]') && !!document.querySelector('.ts-cov-leaf input[data-leaf="mapterhorn"]') && !!document.querySelector('.ts-cov-leaf input[data-leaf="allmapsRumsey"]')),
            'every library entry with bounds, every source of your own, every registry layer and every catalog is a leaf (' + tree.leaves + ')', JSON.stringify({ tree: tree.leaves, wanted: leavesWanted }));
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="reg:uat.test"]').click());
        check(await until(() => __t.coverage() && __t.coverage().getLayers().length === 1), 'ticking a layer draws its footprint');
        check(await ev((n, e) => { const c = __t.coverage(); return window.DetectLabMirror.collect(_dlMap).items.length === n && window.DetectLabTerrainExport.layerCatalog({ inView: true }).entries.filter((x) => x.key.startsWith('live:')).length === e && c._dl3dSkip === true && c.getLayers().every((l) => l._dl3dSkip); }, before, beforeExport),
            'the footprint is a guide: the 3D mirror and the export leave it out');
        check(await ev(() => new URLSearchParams(location.search).get('coverage') === 'reg:uat.test'), 'the selection travels in the address');
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="reg:uat.edge"]').click());
        check(await until(() => document.querySelectorAll('.ts-cov-results .ts-cov-res').length === 2), 'Search results list what is in view');
        check(await ev(() => /Search results · 2 in view/.test(document.querySelector('.ts-cov-results').previousElementSibling.previousElementSibling.textContent)), 'with their count');
        await ev(() => __t.click('.ts-src-btn', 'Use', __t.res('UAT test')));
        check(await ev(() => document.getElementById('uatToggle').checked === true), 'Use switches the layer on through its own control');
        await ev(() => __t.click('.ts-src-btn', 'Use', __t.res('Edge layer')));
        check(await ev(() => document.getElementById('edgeToggle').checked === true), 'and so does the next one');
        check(await ev(() => { const b = __t.res('UAT test').querySelector('.ts-src-btn'); return b.textContent === 'On the map' && b.disabled && document.getElementById('uatToggle').checked === true; }), 'and the row says it is on the map');
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="reg:premium.test"]').click());
        await until(() => document.querySelectorAll('.ts-cov-results .ts-cov-res').length === 3);
        await ev(() => __t.click('.ts-src-btn', 'Use', __t.res('Premium sheet 1900')));
        check(await ev(() => document.getElementById('premiumToggle').checked === false && __premiumModal === 1), 'a Premium layer is not switched on behind the Layers panel\'s back');
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="reg:premium.test"]').click());
        check(await until(() => document.querySelectorAll('.ts-cov-results .ts-cov-res').length === 2), 'unticking it takes its footprint away');
        await ev(() => { const s = document.querySelectorAll('.ts-sources .ts-src-inline input[type=checkbox]'); const box = Array.from(document.querySelectorAll('.ts-src-switch')).find((l) => /Centre only/.test(l.textContent)).querySelector('input'); box.click(); });
        check(await ev(() => document.querySelectorAll('.ts-cov-results .ts-cov-res').length === 1 && /UAT test/.test(document.querySelector('.ts-cov-results .ts-cov-res').textContent)), 'Centre only keeps what covers the map centre');
        await ev(() => { const box = Array.from(document.querySelectorAll('.ts-src-switch')).find((l) => /Centre only/.test(l.textContent)).querySelector('input'); box.click(); });
        await ev(() => { const f = document.querySelector('input[aria-label="Search the checked catalogs…"]'); f.value = 'edge'; f.dispatchEvent(new Event('input', { bubbles: true })); });
        check(await ev(() => document.querySelectorAll('.ts-cov-results .ts-cov-res').length === 1 && /Edge layer/.test(document.querySelector('.ts-cov-results .ts-cov-res').textContent)), 'the search box filters the results');
        await ev(() => { const f = document.querySelector('input[aria-label="Search the checked catalogs…"]'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });

        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="mapterhorn"]').click());
        check(await until(() => __t.coverage() && __t.coverage().getLayers().length >= 4), 'World hillshade coverage is decoded from its vector tiles');
        check(await ev(() => Array.from(__t.coverage().getLayers()).some((l) => l.feature.properties.label === 'AHN' && /Rijkswaterstaat/.test(l.feature.properties.detail))), 'each area names its national source');
        check(await ev(() => {
            const badge = document.querySelector('.ts-cov-leaf input[data-leaf="mapterhorn"]').closest('.ts-cov-leaf').querySelector('.ts-src-badge');
            const group = document.querySelector('.ts-cov-group[data-key="mapterhorn"] > summary .ts-src-badge');
            return /AHN/.test(document.querySelector('.ts-cov-results').textContent) && /^\d+$/.test(badge.textContent) && Number(badge.textContent) > 0 && group.textContent === badge.textContent;
        }), 'it is in the results, and its leaf and group show the count');
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="allmapsRumsey"]').click());
        check(await until(() => /Plan de Paris 1739/.test(document.querySelector('.ts-cov-results').textContent)), 'Allmaps lists the old maps of the view');
        check(await ev(() => { const row = __t.res('Rumsey · Plan de Paris 1739'); return row.querySelector('img.ts-cov-thumb').src === 'https://www.davidrumsey.com/luna/servlet/iiif/a1/canvas/full/!256,256/0/default.jpg' && /1739/.test(row.textContent); }), 'with a thumbnail and the year');
        await ev(() => __t.click('.ts-src-btn', 'Use', __t.res('Rumsey · Plan de Paris 1739')));
        check(await ev(() => __t.rasters().some((l) => /^https:\/\/allmaps\.xyz\//.test(l._url)) && !__t.text('.ts-src-btn', 'Remove paper').hidden), 'Use adds it as an overlay, and Remove paper appears');
        await ev(() => __t.click('.ts-src-btn', 'Remove paper'));
        check(await ev(() => !__t.rasters().some((l) => /^https:\/\/allmaps\.xyz\//.test(l._url))), 'Remove paper takes the Allmaps overlays off');
        await ev(() => document.querySelector('.ts-cov-leaf input[data-leaf="qmsAll"]').click());
        check(await until(() => /Town plan/.test(document.querySelector('.ts-cov-results').textContent)), 'QMS lists the services sized to the view');
        await ev(() => __t.click('.ts-src-btn', 'Use', __t.res('Town plan')));
        check(await until(() => __t.rasters().some((l) => /\/tiles\/\{z\}/.test(l._url) && l.options.name === 'Town plan' && l.options.maxNativeZoom === 17)), 'Use adds the service with its own tile address and zoom range');

        await ev(() => { const c = _dlMap.getCenter(); _dlMap.fire('click', { latlng: c, containerPoint: _dlMap.latLngToContainerPoint(c) }); });
        check(await ev(() => !document.querySelector('.ts-src-modal').hidden && document.querySelector('.ts-src-modal-title').textContent === 'Coverage under the cursor'), 'a click on a footprint opens the list under the cursor');
        check(await ev(() => document.querySelectorAll('.ts-cov-dialog .ts-cov-res').length >= 1 && !!document.querySelector('.ts-src-chip')), 'with its rows and its source chips');
        await ev(() => __t.click('.ts-src-btn', 'Grid'));
        check(await ev(() => document.querySelector('.ts-cov-dialog').classList.contains('is-grid')), 'the list can be shown as a grid');
        await ev(() => { const box = Array.from(document.querySelectorAll('.ts-src-modal .ts-src-switch')).find((l) => /Usable/.test(l.textContent)).querySelector('input'); box.click(); });
        check(await ev(() => document.querySelectorAll('.ts-cov-dialog .ts-cov-res').length >= 1), 'Usable keeps what Use can act on');
        await ev(() => __t.click('.ts-src-iconbtn', 'Close'));
        await ev(() => { const c = _dlMap.getCenter(); _dlMap.fire('mousemove', { latlng: c, containerPoint: _dlMap.latLngToContainerPoint(c) }); });
        check(await until(() => !document.querySelector('.ts-cov-hover').hidden && /UAT test/.test(document.querySelector('.ts-cov-hover').textContent)), 'hovering lists the footprints under the pointer');

        section('Source info');
        await ev(() => __t.click('.ts-src-row input[type=radio]', 'AWS Terrain - Terrarium Mapzen'));
        const infoText = await ev(() => document.querySelector('.ts-src-infos').textContent);
        check(/World Imagery/.test(infoText) && /AWS Terrain/.test(infoText) && /Licence/.test(infoText) && /Dataset page/.test(infoText), 'the active basemap and the active terrain are described');
        check(/Tile URL/.test(infoText) && /GDAL command for the view/.test(infoText), 'with their tile addresses and GDAL commands');
        check(await ev(() => { const names = Array.from(document.querySelectorAll('.ts-src-infos > .ts-src-info > .ts-src-info-head > strong')).map((n) => n.textContent); return names.join('|') === 'ESRI World Imagery|Test overlay|Town plan|AWS Terrain - Terrarium Mapzen'; }), 'the basemap first, the overlays next, the terrain last', await ev(() => Array.from(document.querySelectorAll('.ts-src-infos > .ts-src-info > .ts-src-info-head > strong')).map((n) => n.textContent).join('|')));
        await ev(() => __t.click('.ts-src-btn', 'Show data provenance at map center'));
        check(await until(() => /SRTM/.test(document.querySelector('.ts-src-prov').textContent) && /USGS 3DEP/.test(document.querySelector('.ts-src-prov').textContent)), 'data provenance at the map centre names the datasets');

        section('Kept between visits, and the language');
        const left = await ev(() => ({ terrain: document.querySelector('#vm-shade [data-param=source]').value, rows: document.querySelectorAll('.ts-sources .ts-src-row').length }));
        await page.goto(base + '/test.html');
        await until(() => window.__t && document.querySelector('.ts-sources'));
        const kept = await ev(() => ({
            terrain: document.querySelector('#vm-shade [data-param=source]').value,
            rows: document.querySelectorAll('.ts-sources .ts-src-row').length,
            rasters: __t.rasters().map((l) => l.options.name).sort().join('|'),
            picks: Array.from(document.querySelectorAll('.ts-cov-leaf input:checked')).map((i) => i.dataset.leaf).sort().join(),
            master: document.querySelector('.ts-src-master').checked
        }));
        const picksBefore = await ev(() => JSON.parse(localStorage.getItem('dl.sources.v1')).coverage.picks.slice().sort().join());
        check(kept.terrain === left.terrain, 'the elevation source is the one left', kept.terrain + ' vs ' + left.terrain);
        check(kept.rows === left.rows && kept.rows === 6 + 7 + 3, 'the terrain sources, the basemaps and the overlays are still there (' + kept.rows + ')', JSON.stringify(kept));
        check(kept.rasters === '', 'no raster is back on the map: every layer starts off (' + kept.rasters + ')');
        check(!kept.master && kept.picks === picksBefore && kept.picks.includes('reg:uat.test'), 'the coverage selection is kept, its switch starts off', kept.picks + ' vs ' + picksBefore);
        await page.goto(base + '/test.html?coverage=reg%3Ahist.sheet-1855');
        await until(() => window.__t && document.querySelector('.ts-sources'));
        check(await ev(() => { const box = document.querySelector('.ts-cov-leaf input[data-leaf="reg:hist.sheet-1855"]'); return box.checked && document.querySelectorAll('.ts-cov-leaf input:checked').length === 1; }), 'a selection in the address is honoured');
        await page.goto(base + '/test.html');
        await ev(() => { window._currentLang = () => 'ro'; document.dispatchEvent(new Event('detectlab:langchange')); });
        const ro = await ev(() => Array.from(document.querySelectorAll('.ts-sources > summary span, .ts-sources > details > summary > span')).map((e) => e.textContent).join('|'));
        check(ro === 'Surse|Teren|Hărți de bază și suprapuneri|Acoperirea surselor', 'the section speaks Romanian: ' + ro);
        check(errors.length === 0, 'no script error on the page' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
    } finally {
        await browser.close();
        server.close();
    }
    console.log(`\n${failures.length ? failures.length + ' FAILED' : 'all checks passed'}`);
    if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
