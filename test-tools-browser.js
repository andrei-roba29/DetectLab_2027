'use strict';
// The four Tools folds in a real browser, served from 127.0.0.1 with no outside
// network: the lazy loading of js/tools-*.js, the CSS, the pins / lines / dock /
// toast, drawing on the 2D map and on the 3D deck, the click-tool exclusivity,
// and a real video export.
//
// The 3D deck is a real MapLibre map with real terrain behind the
// DetectLabMap3D interface (js/map3d-terrain.js itself needs the whole layer
// registry, so the deck is stood in for here; the tools only ever see the
// interface).
//   PUPPETEER_MODULE_DIR=/path/to/node_modules node test-tools-browser.js
//   ONLY=drawing,3d node test-tools-browser.js      (some sections only)
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const VERSION = '20261224-drawing-window-pin';
const TOOL_FILES = ['tools-store', 'tools-ui', 'tools-solar', 'tools-elevation', 'tools-routing', 'tools-drawing-format', 'tools-map',
    'tools-profile-chart', 'tools-drawing', 'tools-drawing-ui', 'tools-elevation-ui', 'tools-solar-ui', 'tools-animation', 'tools-animation-ui'];

const failures = [];
const check = (ok, what, detail) => {
    const line = what + (!ok && detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '');
    if (!ok) failures.push(line);
    console.log((ok ? '  ok   ' : '  FAIL ') + line);
};

/* ── what the shell and the service worker must carry ───────────────────── */
const html = read('index.html');
const sw = read('sw.js');
const css = read('css/tools.css');
for (const asset of ['js/tools.js?v=20261224-drawing-window-pin', 'css/tools.css?v=20261224-drawing-window-pin', 'js/terrain-sheet.js?v=9']) {
    check(html.includes(asset) && sw.includes(asset), 'index.html and sw.js carry ' + asset);
}
for (const name of TOOL_FILES) {
    const asset = 'js/' + name + '.js?v=' + VERSION;
    check(sw.includes(asset) && fs.existsSync(path.join(root, 'js', name + '.js')), 'sw.js precaches ' + asset);
}
for (const asset of ['js/vendor/terra-draw.umd.js', 'js/vendor/terra-draw-maplibre-gl-adapter.umd.js', 'js/vendor/terra-draw-leaflet-adapter.umd.js',
    'js/vendor/flatgeobuf-geojson.min.js', 'js/vendor/mediabunny.min.mjs']) {
    check(sw.includes(asset) && fs.existsSync(path.join(root, asset)), 'sw.js precaches ' + asset);
}
check(Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]) >= 471, 'the service worker cache name');
for (const selector of [':is(#terrainSheet .ts-tools, #vizPanel .vm-sun, #map3d-animation-window, #map-drawing-window) [hidden]', ':is(#terrainSheet .ts-tools, #vizPanel .vm-sun, #map3d-animation-window, #map-drawing-window) .tl-btn', '.tl-pin', '.tl-dock', '.tl-toast', '.tl-drawing-active']) {
    check(css.includes(selector), 'css/tools.css has ' + selector);
}
if (!process.env.PUPPETEER_MODULE_DIR) {
    console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    process.exit(failures.length ? 1 : 0);
}
process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
const puppeteer = req('puppeteer-core');
const chromium = req('@sparticuz/chromium');
const bin = chromium.default || chromium;

/* ── fixtures ──────────────────────────────────────────────────────────── */
const SITES = {
    type: 'FeatureCollection',
    features: [
        { type: 'Feature', properties: { name: 'Alpha', kind: 'hillfort', height: 120 }, geometry: { type: 'Point', coordinates: [25.40, 45.50] } },
        { type: 'Feature', properties: { name: 'Beta', kind: 'hillfort', height: 340 }, geometry: { type: 'Point', coordinates: [25.55, 45.55] } },
        { type: 'Feature', properties: { name: 'Gamma', kind: 'villa', height: 80 }, geometry: { type: 'Point', coordinates: [25.60, 45.45] } }
    ]
};
const POINTS = {
    type: 'FeatureCollection',
    features: [
        { type: 'Feature', properties: { name: 'One' }, geometry: { type: 'Point', coordinates: [25.30, 45.40] } },
        { type: 'Feature', properties: { name: 'Two' }, geometry: { type: 'LineString', coordinates: [[25.32, 45.42], [25.36, 45.44]] } }
    ]
};
const fileImport = path.join(os.tmpdir(), 'detectlab-tools-import.geojson');
fs.writeFileSync(fileImport, JSON.stringify(POINTS));

function png(size, pixel) {
    const stride = size * 3 + 1;
    const raw = Buffer.alloc(stride * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const [r, g, b] = pixel(x, y);
        raw[y * stride + 1 + x * 3] = r; raw[y * stride + 2 + x * 3] = g; raw[y * stride + 3 + x * 3] = b;
    }
    const chunk = (type, data) => {
        const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([head, body, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/* A screenshot back to pixels: 8-bit RGB / RGBA, non-interlaced. */
function decodePng(buf) {
    let pos = 8, width = 0, height = 0, channels = 4;
    const idat = [];
    while (pos < buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString('latin1', pos + 4, pos + 8);
        const data = buf.subarray(pos + 8, pos + 8 + len);
        if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); channels = data[9] === 6 ? 4 : 3; }
        else if (type === 'IDAT') idat.push(data);
        pos += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const out = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const v = raw[y * (stride + 1) + 1 + x];
            const a = x >= channels ? out[y * stride + x - channels] : 0;
            const b = y ? out[(y - 1) * stride + x] : 0;
            const c = x >= channels && y ? out[(y - 1) * stride + x - channels] : 0;
            let r = v;
            if (filter === 1) r = v + a;
            else if (filter === 2) r = v + b;
            else if (filter === 3) r = v + ((a + b) >> 1);
            else if (filter === 4) { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
            out[y * stride + x] = r & 255;
        }
    }
    return { width, height, channels, data: out };
}
/* Terrarium: a ramp from 300 m at the tile's west edge to 700 m at its east
 * edge, 40 m lower for every third tile column, with a ridge along the rows. */
const demCache = new Map();
function demTile(x, y) {
    const key = x + '/' + y;
    if (!demCache.has(key)) {
        demCache.set(key, png(256, (px, py) => {
            const e = 300 + (px / 255) * 400 - ((x + y) % 3) * 40 + 30 * Math.sin(py / 9);
            const t = Math.round((e + 32768) * 256);
            return [(t >> 16) & 255, (t >> 8) & 255, t & 255];
        }));
    }
    return demCache.get(key);
}

const STUBS = `(() => {
    window.__lang = 'en';
    window._currentLang = () => window.__lang;
    window.__downloads = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        if (this.download) { window.__downloads.push({ name: this.download, href: this.href }); return; }
        return realClick.call(this);
    };
    const map = L.map('map2d', { zoomControl: false, attributionControl: false }).setView([45.5, 25.5], 12);
    map.createPane('pane_satellite');
    window._dlMap = map;
    window._dlIsPremium = () => true;
    window.DetectLabCountryDock = { isHillshadeOn: () => false, toggleHillshade() {} };
    window.DetectLabGlobeGate = { open() {} };
    window.openMapTutorial = () => {};
    window.__satCalls = [];
    window.__syncCount = 0;
    window._satPeriod = 'prezent';
    window._satLayer = L.layerGroup().addTo(map);
    window.setSatPeriod = (index) => {
        window._satPeriod = ['2012', '2018', '2021', 'prezent'][index];
        window.__satCalls.push(index);
        window.__syncCount++;
    };
    const dem = { id: 'test-dem', provider: 'test-dem', tiles: [location.origin + '/dem/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 14, encoding: 'terrarium', tileSize: 256, attribution: 'Test DEM' };
    window.DetectLabLayers = { TERRAIN_PROVIDERS: { 'test-dem': dem }, terrainSource: () => dem };

    /* The 3D deck: a real MapLibre map with real terrain. */
    const STYLE = () => ({
        version: 8,
        sources: { dem: { type: 'raster-dem', tiles: [location.origin + '/dem/{z}/{x}/{y}.png'], tileSize: 256, encoding: 'terrarium', maxzoom: 14 } },
        layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#1f2937' } },
            { id: 'hill', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.5 } }
        ],
        terrain: { source: 'dem', exaggeration: 1.5 }
    });
    window.__map3d = null;
    window.__cameraHold = false;
    window.DetectLabMap3D = {
        isOpen: () => !!window.__map3d,
        getMap: () => window.__map3d,
        open() {
            if (window.__map3d) return Promise.resolve(true);
            const el = document.getElementById('map3d');
            el.hidden = false;
            const map = new maplibregl.Map({ container: el, style: STYLE(), center: [25.5, 45.5], zoom: 12, pitch: 50, bearing: 0, attributionControl: false });
            window.__map3d = map;
            return new Promise((resolve, reject) => {
                map.once('load', () => { window.__syncCount++; window.dispatchEvent(new CustomEvent('detectlab:3d-ready')); resolve(true); });
                map.once('error', (event) => reject((event && event.error) || new Error('3D failed')));
            });
        },
        close() {
            const map = window.__map3d;
            window.__map3d = null;
            if (map) map.remove();
            document.getElementById('map3d').hidden = true;
            window.dispatchEvent(new CustomEvent('detectlab:3d-closed'));
        },
        getExaggeration: () => (window.__map3d && window.__map3d.getTerrain() ? window.__map3d.getTerrain().exaggeration : 1.5),
        setExaggeration(value) {
            if (window.__map3d) { window.__map3d.setTerrain({ source: 'dem', exaggeration: value }); window.__syncCount++; }
            return value;
        },
        setCameraHold: (on) => { window.__cameraHold = !!on; },
        getSyncCount: () => window.__syncCount,
        applyLighting() {},
        syncLayers() {}
    };

    window.__t = {
        fold: (id) => document.getElementById(id),
        q: (selector) => document.querySelector(selector),
        qa: (selector) => Array.from(document.querySelectorAll(selector)),
        press(selector) { const el = document.querySelector(selector); if (!el) throw new Error('no ' + selector); el.click(); },
        set(selector, value, type) {
            const el = document.querySelector(selector);
            if (!el) throw new Error('no ' + selector);
            if (el.type === 'checkbox') el.checked = !!value; else el.value = String(value);
            el.dispatchEvent(new Event(type || (el.tagName === 'SELECT' ? 'change' : 'input'), { bubbles: true }));
            if (el.tagName === 'SELECT' || el.type === 'number') el.dispatchEvent(new Event('change', { bubbles: true }));
        },
        pins: () => document.querySelectorAll('.leaflet-dl-tools-pins-pane .tl-pin').length,
        lines: () => document.querySelectorAll('.leaflet-dl-tools-lines-pane path').length,
        drawn: () => (window.DetectLabToolsDrawing ? window.DetectLabToolsDrawing.state.features.length : -1)
    };
})();`;

const SCRIPTS = ['leaflet', 'maplibre-gl', 'map3d-mirror', 'vendor/lerc-3.min', 'terrain-global', 'terrain-reference', 'terrain-kernels', 'vendor/tz-lookup',
    'terrain-ramps-library', 'terrain-ramps', 'terrain-options', 'terrain-tiles', 'visualization-modes', 'terrain-export', 'terrain-export-ui', 'tools', 'terrain-sheet'];   // as in index.html: tools.js before the sheet
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png' };
let failFile = null;
const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    const send = (body, type) => { response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); response.end(body); };
    if (url.pathname === '/test.html') {
        failFile = url.searchParams.get('fail');
        return send(`<!doctype html><meta charset="utf-8">
            <link rel="stylesheet" href="/css/leaflet.css"><link rel="stylesheet" href="/css/maplibre-gl.css">
            <link rel="stylesheet" href="/css/terrain-sheet.css"><link rel="stylesheet" href="/css/tools.css">
            <style>html,body{margin:0;height:100%}.map-frame{position:relative;height:100vh}
            #map2d,#map3d{position:absolute;left:0;top:0;width:720px;height:600px}#map3d{z-index:2}#map3d[hidden]{display:none}
            #terrainSheet{left:auto;right:12px;margin:0}</style>
            <body class="is-pwa"><div class="map-frame"><div id="map2d"></div><div id="map3d" hidden></div>
            <button id="transpTab"></button><aside id="terrainSheet"></aside><div id="vizPanel"></div></div>
            <div id="satPeriodTicks" hidden><span>2012</span><span>2018</span><span>2021</span><span>2025</span></div>
            ${SCRIPTS.map((name) => (name === 'map3d-mirror' ? '<script>' + STUBS + '</script>' : '') + `<script src="/js/${name}.js"></script>`).join('\n')}`, 'text/html');
    }
    if (url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/')) {
        const name = url.pathname.slice(1);
        if (failFile && name === 'js/' + failFile) { response.writeHead(500); return response.end('broken'); }
        let body;
        try { body = fs.readFileSync(path.join(root, name)); } catch (e) { response.writeHead(404); return response.end(); }
        return send(body, TYPES[path.extname(name)] || 'application/octet-stream');
    }
    const tile = /^\/dem\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url.pathname);
    if (tile) return send(demTile(Number(tile[2]), Number(tile[3])), 'image/png');
    if (url.pathname === '/fixtures/sites.geojson') return send(JSON.stringify(SITES), 'application/json');
    response.writeHead(404);
    response.end();
});

(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await puppeteer.launch({ executablePath: await bin.executablePath(), args: bin.args, headless: true });
    const errors = [];
    const consoleErrors = [];
    const outside = [];
    const requested = [];
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const only = (process.env.ONLY || '').split(',').filter(Boolean);
    const wanted = (name) => !only.length || only.includes(name);
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1400, height: 900 });
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => {
            if (m.type() !== 'error' || /Failed to load resource/.test(m.text())) return;
            consoleErrors.push(m.text());
            console.log('  [page] ' + m.text());
        });
        page.on('request', (r) => {
            const url = new URL(r.url());
            if (url.protocol.startsWith('http')) {
                requested.push(url.pathname + url.search);
                if (url.hostname !== '127.0.0.1') outside.push(r.url());
            }
        });
        const ev = (fn, ...args) => page.evaluate(fn, ...args);
        const until = (fn, ...args) => page.waitForFunction(fn, { timeout: 15000, polling: 100 }, ...args).then(() => true, () => false);
        const untilFor = (ms, fn, ...args) => page.waitForFunction(fn, { timeout: ms, polling: 100 }, ...args).then(() => true, () => false);
        /* A click on the map (720 × 600, on the left; the sheet sits to its right). */
        const clickMap = async (x, y) => { await page.mouse.move(x - 3, y - 2); await page.mouse.move(x, y); await sleep(40); await page.mouse.click(x, y); await sleep(90); };
        const dragMap = async (x1, y1, x2, y2) => {
            await page.mouse.move(x1, y1); await sleep(40);
            await page.mouse.down();
            for (let i = 1; i <= 6; i++) { await page.mouse.move(x1 + ((x2 - x1) * i) / 6, y1 + ((y2 - y1) * i) / 6); await sleep(20); }
            await page.mouse.up(); await sleep(120);
        };
        const openSheet = async () => {
            await until(() => document.querySelector('#terrainSheet .ts-body') && window.DetectLabTools);
            await ev(() => { const body = document.querySelector('#terrainSheet .ts-body'); if (body.hidden) document.querySelector('#terrainSheet [data-action="toggle"]').click(); });
            await sleep(350);
        };
        const openFold = (id) => ev((fold) => { document.getElementById(fold).open = true; }, id);
        const D = () => ev(() => { const s = window.DetectLabToolsDrawing.state; return { features: s.features.length, layers: s.layers.map((l) => ({ id: l.id, name: l.name, hidden: !!l.hidden, sourceUrl: l.sourceUrl || null })), active: s.activeLayerId, mode: s.mode, idle: s.idle, pending: s.pending, error: s.error, iterator: s.iterator.layerId, index: s.iterator.index }; });

        /* ── a fold whose files cannot be fetched ───────────────────────── */
        if (wanted('load')) {
            console.log('\nThe files');
            await page.goto(base + '/test.html?fail=tools-solar.js');
            await openSheet();
            const labels = await ev(() => ['tsToolsDrawing', 'tsToolsElevation', 'tsToolsSun', 'tsToolsAnimation'].map((id) => { const f = document.getElementById(id); return f ? f.querySelector('summary').textContent.trim() : null; }));
            check(JSON.stringify(labels) === JSON.stringify(['Drawing', 'Elevation Picker', 'Sun Shadow Calculator', 'Animation']), 'the sheet has the four folds, named', labels);
            check(requested.filter((u) => /^\/js\/tools-/.test(u)).length === 0, 'none of the tools\' own files is fetched before a fold is opened');
            check(await ev(() => window.DetectLabTools.tools === null), 'the tools are not built before a fold is opened');
            await openFold('tsToolsSun');
            const shown = await until(() => { const n = document.querySelector('#tsToolsSun .tl-load-error'); return !!n && !n.hidden && getComputedStyle(n).display !== 'none'; });
            check(shown, 'a fold whose files fail to load says so');
            check(await ev(() => window.DetectLabTools.tools === null), 'and the tools stay unbuilt');
            check(errors.length === 0, 'no uncaught error on the way', errors);
            errors.length = 0;
            consoleErrors.length = 0;   // the "[Tools] not loaded" line is the expected one
        }

        await page.goto(base + '/test.html');
        await openSheet();
        requested.length = 0;

        if (wanted('load')) {
            console.log('\nLazy loading');
            await openFold('tsToolsDrawing');
            const built = await until(() => !!window.DetectLabTools.tools);
            check(built, 'opening a fold loads the tools');
            const files = requested.filter((u) => /^\/js\/tools-/.test(u)).map((u) => u.replace(/^\/js\//, ''));
            check(files.length === TOOL_FILES.length && TOOL_FILES.every((n) => files.includes(n + '.js?v=' + VERSION)), 'the ' + TOOL_FILES.length + ' files are fetched once, in order', files);
            const tools = await ev(() => Object.keys(window.DetectLabTools.tools).sort().join(','));
            check(tools === 'animation,drawing,elevation,sun', 'the four tools are built', tools);
            check(await ev(() => window.DetectLabTools.ready() instanceof Promise), 'DetectLabTools.ready() resolves to the same tools');
            // The panels take over the fold's content: nothing of the failed attempt is left.
            const late = await ev(() => !document.querySelector('#tsToolsDrawing .tl-load-error') && !!document.querySelector('#tsToolsDrawing .tl-modes'));
            check(late, 'a fold that loads shows its panel, with nothing left of the failed attempt');
        } else {
            await openFold('tsToolsDrawing');
            await until(() => !!window.DetectLabTools.tools);
        }

        if (wanted('css')) {
            console.log('\nThe stylesheet');
            const styles = await ev(() => {
                const cs = (selector) => { const el = document.querySelector(selector); return el ? getComputedStyle(el) : null; };
                window.DetectLabToolsUI.toast('Hello', 'info');
                const toast = cs('.tl-toast');
                return {
                    switchW: cs('#tsToolsDrawing .tl-switch i').width,
                    modes: cs('#tsToolsDrawing .tl-modes').display,
                    hidden: cs('#tsToolsDrawing .tl-iterator').display,
                    toast: toast ? [toast.position, toast.zIndex, toast.opacity] : null,
                    toastText: document.querySelector('.tl-toast').textContent
                };
            });
            check(styles.switchW === '34px', 'the switch is styled', styles.switchW);
            check(styles.modes === 'flex', 'the mode row is a flex row', styles.modes);
            check(styles.hidden === 'none', 'a [hidden] element inside a fold stays hidden', styles.hidden);
            check(styles.toast && styles.toast[0] === 'fixed' && Number(styles.toast[1]) > 1000, 'the toast is fixed above everything', styles.toast);
            check(styles.toastText === 'Hello', 'the toast carries its message');
        }

        /* ── drawing on the 2D map ──────────────────────────────────────── */
        if (wanted('drawing')) {
            console.log('\nDrawing on the 2D map');
            await until(() => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady());
            let s = await D();
            check(s.features === 0 && s.layers.length === 1 && s.layers[0].name === 'Layer 1' && s.mode === 'select' && !s.idle, 'a fresh tool: one empty layer, select mode', s);

            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="point"]'));
            await clickMap(250, 250);
            await until(() => window.__t.drawn() === 1);
            s = await D();
            const first = await ev(() => { const f = window.DetectLabToolsDrawing.state.features[0]; return { mode: f.properties.mode, layerId: f.properties.layerId, type: f.geometry.type, coords: f.geometry.coordinates }; });
            check(s.features === 1 && first.mode === 'point' && first.layerId === 'default-layer' && first.type === 'Point', 'a click in point mode draws a point on the active layer', first);
            check(await ev(() => document.querySelector('#tsToolsDrawing .tl-count').textContent === '1' && /Features: 1/.test(document.querySelector('#tsToolsDrawing [data-count]').textContent)), 'the panel counts it');
            check(await ev(() => Object.keys(window._dlMap._panes).filter((n) => /^\d+$/.test(n)).every((n) => Number(window._dlMap._panes[n].style.zIndex) > 660)), 'terra-draw\'s Leaflet panes are raised above the other overlays', await ev(() => Object.keys(window._dlMap._panes).filter((n) => /^\d+$/.test(n)).map((n) => window._dlMap._panes[n].style.zIndex)));

            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="polygon"]'));
            for (const [x, y] of [[150, 420], [260, 420], [260, 520]]) await clickMap(x, y);
            await clickMap(150, 420);
            await until(() => window.__t.drawn() === 2);
            const polygon = await ev(() => { const f = window.DetectLabToolsDrawing.state.features[1]; return { mode: f.properties.mode, layerId: f.properties.layerId, rings: f.geometry.coordinates.length, points: f.geometry.coordinates[0].length }; });
            check(polygon.mode === 'polygon' && polygon.layerId === 'default-layer' && polygon.rings === 1 && polygon.points === 4, 'three clicks and a click on the first vertex close a polygon', polygon);

            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="linestring"]'));
            for (const [x, y] of [[480, 300], [560, 340], [640, 300]]) await clickMap(x, y);
            await clickMap(640, 300);
            await until(() => window.__t.drawn() === 3);
            check(await ev(() => window.DetectLabToolsDrawing.state.features[2].properties.mode === 'linestring'), 'a line is finished by clicking its last vertex');

            // terra-draw 1.41 draws its rectangles and circles click-move-click.
            const corner = async (x1, y1, x2, y2) => {
                await clickMap(x1, y1);
                for (let i = 1; i <= 4; i++) { await page.mouse.move(x1 + ((x2 - x1) * i) / 4, y1 + ((y2 - y1) * i) / 4); await sleep(30); }
                await clickMap(x2, y2);
            };
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="rectangle"]'));
            await corner(480, 420, 600, 520);
            await until(() => window.__t.drawn() === 4);
            check(await ev(() => { const f = window.DetectLabToolsDrawing.state.features[3]; return f && f.properties.mode === 'rectangle' && f.geometry.coordinates[0].length === 5; }), 'two clicks draw a rectangle');

            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="circle"]'));
            await corner(500, 470, 570, 530);
            await until(() => window.__t.drawn() === 5);
            check(await ev(() => { const f = window.DetectLabToolsDrawing.state.features[4]; return f && f.properties.mode === 'circle' && f.geometry.coordinates[0].length > 20; }), 'two clicks draw a circle');

            const cursor = await ev(() => document.getElementById('map2d').classList.contains('tl-drawing-active'));
            check(cursor === true, 'the map shows the crosshair while a drawing mode is on');
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="select"]'));
            check(await ev(() => !document.getElementById('map2d').classList.contains('tl-drawing-active')), 'and drops it in select mode');

            // Select mode: a point dragged with the mouse moves.
            const before = await ev(() => window.DetectLabToolsDrawing.state.features[0].geometry.coordinates.slice());
            await clickMap(250, 250);
            await dragMap(250, 250, 300, 290);
            const moved = await until((was) => { const c = window.DetectLabToolsDrawing.state.features[0].geometry.coordinates; return Math.abs(c[0] - was[0]) > 1e-5; }, before);
            check(moved, 'in select mode a drawn point can be dragged', await ev(() => window.DetectLabToolsDrawing.state.features[0].geometry.coordinates));

            // Export.
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="export"]'));
            const exported = await ev(async () => {
                const d = window.__downloads[window.__downloads.length - 1];
                if (!d) return null;
                const text = await (await fetch(d.href)).text();
                return { name: d.name, json: JSON.parse(text) };
            });
            check(exported && exported.name === 'DetectLab-drawings.geojson' && exported.json.type === 'FeatureCollection' && exported.json.features.length === 5, 'Export downloads all five features as GeoJSON', exported && exported.name);
            check(exported && exported.json.features.every((f) => f.properties.layerId === 'default-layer' && ['point', 'polygon', 'linestring', 'rectangle', 'circle'].includes(f.properties.mode)) && exported.json.features.every((f) => f.id), 'every exported feature carries its layer, its kind and its id');
            await ev(() => { window.__t.press('#tsToolsDrawing [data-action="export-menu"]'); window.__t.press('#tsToolsDrawing [data-export="perLayer"]'); });
            const zipped = await ev(async () => {
                const d = window.__downloads[window.__downloads.length - 1];
                const bytes = new Uint8Array(await (await fetch(d.href)).arrayBuffer());
                return { name: d.name, head: Array.from(bytes.slice(0, 4)), size: bytes.length };
            });
            check(zipped.name === 'DetectLab-drawings.zip' && zipped.head.join(',') === '80,75,3,4' && zipped.size > 200, 'Export → per layer downloads a zip', zipped);

            // Layers.
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="add"]'));
            s = await D();
            check(s.layers.length === 2 && s.active === s.layers[1].id && s.layers[1].name === 'Layer 2', 'Add layer makes a second, active layer', s.layers);
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="edit"]'));
            await ev(() => window.__t.set('#tsToolsDrawing .tl-layer.is-active [data-action="layer-rename"]', 'Fortresses', 'change'));
            await ev(() => window.__t.set('#tsToolsDrawing .tl-layer.is-active [data-action="layer-fill"]', '#ff0000', 'change'));
            s = await D();
            const colored = await ev(() => { const l = window.DetectLabToolsDrawing.state.layers[1]; return [l.fillColor, l.strokeColor]; });
            check(s.layers[1].name === 'Fortresses' && colored[0].slice(0, 7) === '#ff0000', 'in edit mode a layer can be renamed and recoloured', [s.layers[1].name, colored]);
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="edit"]'));
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="point"]'));
            await clickMap(380, 560);
            await until(() => window.__t.drawn() === 6);
            check(await ev(() => window.DetectLabToolsDrawing.state.features[5].properties.layerId === window.DetectLabToolsDrawing.state.layers[1].id), 'the next drawing lands on the active layer');
            await ev(() => { window.__t.press('#tsToolsDrawing [data-mode="select"]'); window.__t.press('#tsToolsDrawing .tl-layer.is-active [data-action="layer-pick"]'); });
            check(await ev(() => window.DetectLabToolsDrawing.state.layers[1].hidden === true && document.querySelector('#tsToolsDrawing .tl-layer.is-active [data-action="layer-show"]').checked === false), 'clicking the active layer\'s name hides it');
            await ev(() => window.__t.press('#tsToolsDrawing .tl-layer.is-active [data-action="layer-pick"]'));
            check(await ev(() => !window.DetectLabToolsDrawing.state.layers[1].hidden && document.querySelector('#tsToolsDrawing .tl-layer.is-active [data-action="layer-show"]').checked), 'and clicking it again shows it');

            // Import from a URL (kept in the browser) and from a file.
            await ev(() => { window.__t.press('#tsToolsDrawing [data-action="import-menu"]'); window.__t.press('#tsToolsDrawing [data-action="import-url"]'); });
            await ev((url) => { const form = document.querySelector('#tsToolsDrawing .tl-url'); form.elements.url.value = url; form.requestSubmit(); }, base + '/fixtures/sites.geojson');
            const imported = await until(() => window.DetectLabToolsDrawing.state.layers.length === 3 && window.DetectLabToolsDrawing.state.features.length === 9);
            s = await D();
            check(imported && s.layers[2].name === 'sites' && !s.layers[2].sourceUrl, 'Import from URL adds a layer named after the file', s.layers[2]);
            check(await ev(() => document.querySelector('#tsToolsDrawing .tl-status').dataset.tone === 'ok' && /3 feature/.test(document.querySelector('#tsToolsDrawing .tl-status').textContent)), 'and says how many features came in', await ev(() => document.querySelector('#tsToolsDrawing .tl-status').textContent));
            const input = await page.$('#tsToolsDrawing input[type=file]');
            await input.uploadFile(fileImport);
            const fromFile = await until(() => window.DetectLabToolsDrawing.state.layers.length === 4 && window.DetectLabToolsDrawing.state.features.length === 11);
            s = await D();
            check(fromFile && s.layers[3].name === 'detectlab-tools-import', 'Import from a file adds its own layer too', s.layers[3]);
            check(await ev(() => window.DetectLabToolsDrawing.state.features.filter((f) => f.geometry.type === 'LineString').length === 2), 'a LineString in a file is kept as a line');

            // The iterator over the imported sites.
            await ev(() => window.__t.press('#tsToolsDrawing .tl-layer[data-layer="' + window.DetectLabToolsDrawing.state.layers[2].id + '"] [data-action="layer-iterate"]'));
            const iterator = await ev(() => {
                const host = document.querySelector('#tsToolsDrawing .tl-iterator');
                const options = (selector) => Array.from(host.querySelector(selector).options).map((o) => o.textContent);
                return { hidden: host.hidden, index: host.querySelector('[data-action="iter-index"]').value, of: host.querySelector('.tl-iter-pos span').textContent, filters: options('[data-action="iter-filter"]'), sorts: options('[data-action="iter-sort"]') };
            });
            check(!iterator.hidden && iterator.index === '1' && /of 3/.test(iterator.of), 'the iterator opens on the first of three features', iterator);
            check(iterator.filters.some((t) => /kind: hillfort \(2\)/.test(t)) && iterator.sorts.some((t) => /height/.test(t)), 'it offers the string values as filters and the numeric ones as orders', iterator);
            await ev(() => window.__t.set('#tsToolsDrawing [data-action="iter-sort"]', 'height'));
            const sorted = await ev(() => window.DetectLabToolsDrawing.iteratorList().map((f) => f.properties.name).join(','));
            check(sorted === 'Beta,Alpha,Gamma', 'ordering by a numeric property puts the highest first', sorted);
            await ev(() => window.__t.set('#tsToolsDrawing [data-action="iter-filter"]', 'kind:hillfort'));
            const filtered = await ev(() => window.DetectLabToolsDrawing.iteratorList().map((f) => f.properties.name).join(','));
            check(filtered === 'Beta,Alpha' && await ev(() => document.querySelector('#tsToolsDrawing [data-action="iter-index"]').value === '1' && /of 2/.test(document.querySelector('#tsToolsDrawing .tl-iter-pos span').textContent)), 'filtering keeps the two hillforts', filtered);
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="iter-next"]'));
            check(await ev(() => window.DetectLabToolsDrawing.state.iterator.index === 1 && document.querySelector('#tsToolsDrawing [data-action="iter-index"]').value === '2'), 'Next goes to the second');
            // (The file input still has the focus from the import: a key typed
            // into a field must not step the iterator, so it is let go first.)
            await ev(() => document.activeElement && document.activeElement.blur());
            await page.keyboard.press('ArrowLeft');
            check(await until(() => window.DetectLabToolsDrawing.state.iterator.index === 0 && document.querySelector('#tsToolsDrawing [data-action="iter-index"]').value === '1'), 'the left arrow goes back');
            await ev(() => window.__t.press('#tsToolsDrawing [data-action="iter-delete"]'));
            check(await ev(() => window.DetectLabToolsDrawing.iteratorList().length === 1 && window.DetectLabToolsDrawing.state.features.length === 10), 'Delete removes the current feature');
            await ev(() => window.__t.press('#tsToolsDrawing .tl-layer[data-layer="' + window.DetectLabToolsDrawing.state.layers[2].id + '"] [data-action="layer-iterate"]'));
            check(await ev(() => document.querySelector('#tsToolsDrawing .tl-iterator').hidden), 'the iterator closes');

            // A linked layer: fetched again on every visit, never stored.
            await ev(() => { window.__t.press('#tsToolsDrawing [data-action="import-menu"]'); window.__t.press('#tsToolsDrawing [data-action="import-url"]'); });
            await ev((url) => { const form = document.querySelector('#tsToolsDrawing .tl-url'); form.elements.url.value = url; form.elements.keep.checked = true; form.requestSubmit(); }, base + '/fixtures/sites.geojson');
            const linked = await until(() => window.DetectLabToolsDrawing.state.layers.length === 5 && window.DetectLabToolsDrawing.state.features.length === 13);
            s = await D();
            check(linked && s.layers[4].sourceUrl === base + '/fixtures/sites.geojson', 'a URL imported with "keep linked" is a linked layer', s.layers[4]);
            // The layers are written to the browser's database a moment after they change.
            const stored = await untilFor(8000, async () => (await window.DetectLabToolsStore.keys('drawing.')).length === 4);
            const keys = await ev(async () => (await window.DetectLabToolsStore.keys('drawing.')).sort());
            check(stored && keys.join(',') === ['drawing.layer.default-layer'].concat(s.layers.slice(1, 4).map((l) => 'drawing.layer.' + l.id)).sort().join(','), 'the four stored layers are in the browser\'s database, the linked one is not', keys);
            check(await ev((id) => JSON.parse(localStorage.getItem('dl.tools.drawing.activeLayerId') || 'null') === id, s.active), 'the active layer is remembered');

            // A linked layer is fetched again on every visit: nothing drawn
            // into it would be kept, so it takes no drawings.
            check(await ev(() => window.DetectLabToolsDrawing.linkedActive() && document.querySelector('#tsToolsDrawing [data-linked]').hidden === false && Array.from(document.querySelectorAll('#tsToolsDrawing [data-mode]')).every((b) => b.disabled) && window.DetectLabToolsDrawing.liveMode() === 'static' && window.DetectLabToolsDrawing.setMode('point') === false), 'a linked layer takes no drawings: the modes are off and the panel says why', await ev(() => document.querySelector('#tsToolsDrawing [data-linked]').textContent));
            await clickMap(200, 500);
            check(await ev(() => window.DetectLabToolsDrawing.state.features.length === 13), 'and a click on the map adds nothing');
            await ev(() => window.__t.press('#tsToolsDrawing .tl-layer[data-layer="default-layer"] [data-action="layer-pick"]'));
            check(await until(() => !window.DetectLabToolsDrawing.linkedActive() && document.querySelector('#tsToolsDrawing [data-linked]').hidden && window.DetectLabToolsDrawing.liveMode() === 'select'), 'picking another layer brings the modes back');
        }

        /* ── the Elevation Picker ───────────────────────────────────────── */
        if (wanted('elevation')) {
            console.log('\nElevation Picker on the 2D map');
            await until(() => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady());
            await openFold('tsToolsElevation');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            let s = await D();
            check(s.idle === true, 'arming the picker puts the drawings in their idle mode', s);
            check(await ev(() => window.__t.qa('#tsToolsDrawing [data-mode]').every((b) => b.getAttribute('aria-pressed') === 'false')), 'and no drawing mode is pressed');
            await clickMap(250, 300);
            const read = await until(() => { const el = document.querySelector('#tsToolsElevation [data-table="point"] .tl-big'); return el && !el.closest('[hidden]') && /^\d+\.\d$/.test(el.textContent); });
            const table = await ev(() => ({ value: Number(document.querySelector('#tsToolsElevation [data-table="point"] .tl-big').textContent), rows: window.__t.qa('#tsToolsElevation [data-table="point"] .tl-trow').map((r) => r.textContent), pin: (document.querySelector('.leaflet-dl-tools-pins-pane .tl-pin-label') || {}).textContent }));
            check(read && table.value > 150 && table.value < 800, 'a click reads the elevation under it from the DEM', table.value);
            check(table.rows.length >= 8 && table.rows.some((r) => /Slope/.test(r)), 'the table lists the point\'s metrics', table.rows);
            check(/^\d+\.\d m$/.test(table.pin || ''), 'the pin on the map is labelled with the elevation', table.pin);
            check(await ev(() => window.__t.pins() === 1), 'one pin is on the map');

            await ev(() => window.__t.press('#tsToolsElevation [data-ref="lrm"]'));
            const lrm = await until(() => { const el = document.querySelector('#tsToolsElevation [data-table="point"] .tl-big'); return el && /^[+-]?\d+\.\d$/.test(el.textContent); });
            check(lrm, 'the Local Relief reference reads the height against the mean', await ev(() => document.querySelector('#tsToolsElevation [data-table="point"] .tl-big').textContent));
            await ev(() => window.__t.press('#tsToolsElevation [data-ref="absolute"]'));

            await ev(() => window.__t.press('#tsToolsElevation [data-action="profile"]'));
            check(await ev(() => !document.querySelector('#tsToolsElevation [data-action="pick"]').checked && window.__t.pins() === 1), 'switching to the profile keeps the point as its first');
            await clickMap(180, 560);
            const profiled = await until(() => window.__t.qa('#tsToolsElevation .tl-point').length === 2 && window.__t.qa('#tsToolsElevation .tl-point .tl-tval').every((el) => /^[+-]?\d+\.\d m$/.test(el.textContent)) && document.querySelector('#tsToolsElevation [data-chart-hint]').hidden && document.querySelector('#tsToolsElevation [data-chart] svg'));
            const profile = await ev(() => ({
                metrics: window.__t.qa('#tsToolsElevation .tl-metrics .tl-trow').map((r) => r.textContent),
                paths: document.querySelectorAll('#tsToolsElevation [data-chart] svg path').length,
                lines: window.__t.lines(),
                pins: window.__t.pins(),
                hint: document.querySelector('#tsToolsElevation [data-chart-hint]').hidden
            }));
            check(profiled && /km|m/.test(profile.metrics[0]) && /[+-]?\d+\.\d m/.test(profile.metrics[1]), 'two clicks give the distance and the height difference', profile.metrics);
            check(profile.paths > 0 && profile.hint === true, 'the profile chart is drawn', profile);
            check(profile.lines > 0 && profile.pins === 2, 'the line and its two pins are on the map', profile);

            await ev(() => window.__t.press('#tsToolsElevation [data-action="color-slope"]'));
            check(await ev(() => document.querySelector('#tsToolsElevation .tl-legend').children.length >= 3 && window.__t.lines() > 0), 'colouring by slope shows a legend and repaints the line');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="los"]'));
            check(await ev(() => /Clear|Blocked/.test(document.querySelector('#tsToolsElevation [data-los-result]').textContent)), 'the line of sight is computed', await ev(() => document.querySelector('#tsToolsElevation [data-los-result]').textContent));

            await ev(() => window.__t.press('#tsToolsElevation [data-action="dock"]'));
            const docked = await ev(() => { const dock = document.querySelector('.map-frame .tl-dock'); return !!dock && !dock.hidden && !!dock.querySelector('[data-chart] svg') && getComputedStyle(dock).position !== 'static'; });
            check(docked, 'Dock moves the chart into a dock over the map');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="dock"]'));
            check(await ev(() => { const dock = document.querySelector('.map-frame .tl-dock'); return !!dock && dock.hidden && !!document.querySelector('#tsToolsElevation .tl-chart-slot [data-chart]'); }), 'and back into the panel');

            // Plane Slicer.
            /* Painted share of the slicer's tiles: the terrain runs from
             * about 260 m to 740 m across the view. */
            const paintedShare = () => ev(() => {
                const tiles = Array.from(document.querySelectorAll('.leaflet-dl-tools-slicer-pane canvas'));
                let n = 0, total = 0;
                tiles.forEach((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; total += c.width * c.height; });
                return { tiles: tiles.length, share: total ? n / total : 0 };
            });
            await ev(() => { document.querySelector('#tsToolsElevation .tl-sub').open = true; window.__t.press('#tsToolsElevation [data-action="slicer"]'); });
            await ev(() => window.__t.set('#tsToolsElevation [data-action="slicer-value"]', 500));
            const sliced = await until(() => { const tiles = Array.from(document.querySelectorAll('.leaflet-dl-tools-slicer-pane canvas')); return tiles.length > 0 && tiles.every((c) => c.width === 256) && document.querySelector('#tsToolsElevation [data-slicer-out]').textContent === '500 m'; });
            await sleep(600);
            const half = await paintedShare();
            check(sliced && half.tiles > 0 && half.share > 0.02 && half.share < 0.98, 'the Plane Slicer paints the terrain below its altitude, and only that', half);
            await ev(() => window.__t.set('#tsToolsElevation [data-action="slicer-value"]', 100));
            await sleep(900);
            const none = await paintedShare();
            check(none.share === 0 && await ev(() => document.querySelector('#tsToolsElevation [data-slicer-out]').textContent === '100 m'), 'an altitude under the terrain paints nothing', none);
            await ev(() => window.__t.press('#tsToolsElevation [data-action="slicer"]'));
            check(await ev(() => !document.querySelector('.leaflet-dl-tools-slicer-pane canvas') && window.DetectLabToolsMap.view().kind === '2d'), 'switching the slicer off takes its tiles away');

            await ev(() => window.__t.press('#tsToolsElevation [data-action="profile"]'));
            s = await D();
            check(s.idle === false && await ev(() => window.__t.pins() === 0 && window.__t.lines() === 0), 'switching the picker off gives the map back', s);
        }

        /* ── the Sun Shadow Calculator ──────────────────────────────────── */
        if (wanted('sun')) {
            console.log('\nSun Shadow Calculator on the 2D map');
            await until(() => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady());
            await openFold('tsToolsSun');
            await ev(() => window.__t.press('#tsToolsSun [data-action="active"]'));
            check(await ev(() => window.DetectLabToolsDrawing.state.idle === true && !document.querySelector('#tsToolsSun [data-body]').hidden), 'the tool arms and shows its body');
            await clickMap(300, 250);
            const forward = await until(() => { const el = document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval'); return el && /\d/.test(el.textContent); });
            const result = await ev(() => ({ text: document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent, pins: window.__t.pins(), lines: window.__t.lines(), stroke: (document.querySelector('.leaflet-dl-tools-lines-pane path') || {}).getAttribute ? document.querySelector('.leaflet-dl-tools-lines-pane path').getAttribute('stroke') : null }));
            check(forward && /^\d+(\.\d)? (m|km)$/.test(result.text), 'a click gives the shadow length for the shared light', result.text);
            check(result.pins === 1 && result.lines === 1 && result.stroke === '#ffffff', 'the base pin and the shadow line are on the map', result);
            const light0 = await ev(() => Object.assign({}, window.DetectLabVisualization.light));
            const expected = await ev(() => { const l = window.DetectLabVisualization.light; return window.DetectLabToolsSolar.forwardShadow(10, l.altitude); });
            check(Math.abs(parseFloat(result.text) * (result.text.endsWith('km') ? 1000 : 1) - expected) < 1, 'the length is height / tan(altitude)', [result.text, expected]);

            // The pad turns the light.
            // Half-way out to the east: 90° azimuth, 60° altitude.
            const pad = await ev(() => { const el = document.querySelector('#tsToolsSun .tl-pad'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width * (112 + 50) / 224, y: r.top + r.height * 0.5 }; });
            await page.mouse.click(pad.x, pad.y);
            const light1 = await ev(() => Object.assign({}, window.DetectLabVisualization.light));
            check(Math.abs(light1.azimuth - 90) < 1.5 && Math.abs(light1.altitude - 60) < 1.5 && light1.mode === 'free', 'a click on the pad\'s east side sets the light to 90° az, 60° el', light1);

            // Datetime.
            await ev(() => window.__t.press('#tsToolsSun [data-light="datetime"]'));
            await ev(() => { window.__t.set('#tsToolsSun [data-action="day"]', 172); window.__t.set('#tsToolsSun [data-action="hour"]', 12); });
            const dt = await ev(() => {
                const S = window.DetectLabToolsSolar, c = window.DetectLabToolsMap.center(), l = window.DetectLabVisualization.light;
                const sun = S.solarPosition(c.lat, c.lng, 172, S.solarHourFromClock(c.lat, c.lng, 172, 12, 'local'));
                return { light: Object.assign({}, l), sun, text: document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent, day: document.querySelector('#tsToolsSun [data-out="day"]').textContent, hour: document.querySelector('#tsToolsSun [data-out="hour"]').textContent };
            });
            check(dt.light.mode === 'datetime' && Math.abs(dt.light.azimuth - dt.sun.azimuth) < 0.2 && Math.abs(dt.light.altitude - dt.sun.altitude) < 0.2 && dt.sun.altitude > 55 && dt.sun.azimuth > 90 && dt.sun.azimuth < 270 && /Jun/.test(dt.day) && dt.hour === '12:00', 'noon on the summer solstice puts the sun high in the south, where the solar maths says', dt);
            await ev(() => window.__t.set('#tsToolsSun [data-action="hour"]', 18.5));
            const evening = await ev(() => ({ text: document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent, azimuth: window.DetectLabVisualization.light.azimuth, hour: document.querySelector('#tsToolsSun [data-out="hour"]').textContent }));
            check(/^\d+(\.\d)? m$/.test(evening.text) && parseFloat(evening.text) > parseFloat(dt.text) * 2 && evening.azimuth > 240, 'half past six in the evening gives a longer shadow, from the west', evening);
            await ev(() => window.__t.set('#tsToolsSun [data-action="hour"]', 0));
            check(await ev(() => /below horizon/i.test(document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent) && window.__t.lines() === 0), 'at midnight the sun is below the horizon and no shadow is drawn');
            await ev(() => window.__t.set('#tsToolsSun [data-action="hour"]', 10));
            const ten = await ev(() => parseFloat(document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent));
            await ev(() => window.__t.set('#tsToolsSun [data-action="height"]', 100, 'change'));
            const taller = await ev(() => parseFloat(document.querySelector('#tsToolsSun .tl-result .is-strong .tl-tval').textContent));
            check(Math.abs(taller - ten * 10) < 0.3, 'ten times the height gives ten times the shadow', [ten, taller]);

            // Reverse.
            await ev(() => window.__t.press('#tsToolsSun [data-mode="reverse"]'));
            check(await ev(() => window.__t.pins() === 0 && window.__t.lines() === 0), 'switching to Reverse clears the points');
            await clickMap(600, 500);
            await clickMap(600, 400);
            const reverse = await until(() => window.__t.qa('#tsToolsSun .tl-result .is-strong .tl-tval').length === 3);
            const solved = await ev(() => ({ rows: window.__t.qa('#tsToolsSun .tl-result .is-strong .tl-tval').map((r) => r.textContent), pins: window.__t.pins(), lines: window.__t.lines(), light: Object.assign({}, window.DetectLabVisualization.light) }));
            check(reverse && /° az · \d+\.\d° el/.test(solved.rows[1]) && /· \d\d:\d\d solar/.test(solved.rows[2]), 'two clicks solve the light direction and the closest date and time', solved.rows);
            check(solved.pins === 2 && solved.lines === 1 && solved.light.mode === 'datetime', 'and push the solved sun into the shared light', solved.light);
            await clickMap(600, 300);
            check(await ev(() => window.__t.pins() === 1 && window.__t.lines() === 0), 'a third click starts over');

            await ev(() => window.__t.press('#tsToolsSun [data-action="active"]'));
            check(await ev(() => window.__t.pins() === 0 && window.__t.lines() === 0 && window.DetectLabToolsDrawing.state.idle === false), 'switching the tool off takes its pins and line away');
        }

        /* ── one tool at a time ─────────────────────────────────────────── */
        if (wanted('exclusive')) {
            console.log('\nOne tool at a time');
            await until(() => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady());
            await openFold('tsToolsElevation');
            await openFold('tsToolsSun');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            await clickMap(250, 300);
            await ev(() => window.__t.press('#tsToolsSun [data-action="active"]'));
            check(await ev(() => !document.querySelector('#tsToolsElevation [data-action="pick"]').checked && document.querySelector('#tsToolsSun [data-action="active"]').checked && window.__t.pins() === 0), 'arming the sun tool disarms the picker and clears it');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            check(await ev(() => document.querySelector('#tsToolsElevation [data-action="pick"]').checked && !document.querySelector('#tsToolsSun [data-action="active"]').checked), 'and the other way round');
            const count = (await D()).features;
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="point"]'));
            check(await ev(() => !document.querySelector('#tsToolsElevation [data-action="pick"]').checked && window.DetectLabToolsDrawing.state.idle === false && window.DetectLabToolsDrawing.state.mode === 'point'), 'picking a drawing mode switches the click tools off');
            await clickMap(250, 560);
            check(await until((n) => window.__t.drawn() === n + 1 && window.__t.qa('#tsToolsElevation [data-table="point"] .tl-trow').length === 0, count), 'the map click went to the drawing, not to the picker');
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="select"]'));
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            check(await ev(() => window.DetectLabToolsDrawing.state.idle === true), 'a click tool puts the drawings back in their idle mode');
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
        }

        /* ── the 3D deck ────────────────────────────────────────────────── */
        if (wanted('3d')) {
            console.log('\nOn the 3D deck');
            await openFold('tsToolsDrawing');
            await until(() => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady());
            await openFold('tsToolsElevation');
            await openFold('tsToolsSun');
            await ev(() => window.__t.press('#tsToolsSun [data-action="active"]'));
            await clickMap(300, 250);
            await until(() => window.__t.lines() === 1);
            await ev(() => window.__t.press('#tsToolsSun [data-action="active"]'));
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            await clickMap(250, 300);
            await until(() => window.__t.pins() === 1 && /^\d+\.\d m$/.test(document.querySelector('.leaflet-dl-tools-pins-pane .tl-pin-label').textContent));
            await ev(() => { document.querySelector('#tsToolsElevation .tl-sub').open = true; window.__t.press('#tsToolsElevation [data-action="slicer"]'); });
            await until(() => !!document.querySelector('.leaflet-dl-tools-slicer-pane canvas'));
            const before = await D();

            await ev(() => window.DetectLabMap3D.open());
            const on3d = await until(() => window.DetectLabToolsMap.view() && window.DetectLabToolsMap.view().kind === '3d' && window.DetectLabToolsDrawing.state.pending === false);
            check(on3d, 'the tools follow the map to the 3D deck');
            const moved = await until(() => {
                const map = window.__map3d;
                return document.querySelectorAll('#map3d .tl-pin').length === 1 && !!map.getLayer('tl-slicer-layer') && !!map.getSource('tl-slicer');
            });
            check(moved, 'the pin and the slicer are redrawn on the 3D map');
            const layers3d = await ev(() => ({ pins: document.querySelectorAll('#map3d .tl-pin').length, label: (document.querySelector('#map3d .tl-pin-label') || {}).textContent, slicer: window.__map3d.getPaintProperty('tl-slicer-layer', 'raster-opacity') }));
            check(layers3d.pins === 1 && /^\d+\.\d m$/.test(layers3d.label || '') && layers3d.slicer > 0, 'the pin kept its label, the slicer its opacity', layers3d);
            const height = await ev(() => window.DetectLabToolsMap.elevation(25.5, 45.5));
            check(Number.isFinite(height) && height > 200 && height < 900, 'the 3D mesh height under a point is read back in true metres', height);
            // The slicer really paints the 3D map: a pure colour at full
            // opacity over the terrain below the altitude, counted in a
            // screenshot of the deck's canvas.
            const painted3d = async (value) => {
                await ev((v) => window.__t.set('#tsToolsElevation [data-action="slicer-value"]', v), value);
                await untilFor(20000, () => window.__map3d.loaded() && window.__map3d.areTilesLoaded() && window.__map3d.getPaintProperty('tl-slicer-layer', 'raster-opacity') === 1);
                await sleep(400);
                const img = decodePng(Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: 720, height: 600 } })));
                let magenta = 0;
                for (let i = 0; i < img.data.length; i += img.channels) {
                    if (img.data[i] > 235 && img.data[i + 1] < 25 && img.data[i + 2] > 235) magenta++;
                }
                return { magenta, pixels: img.width * img.height };
            };
            await ev(() => {
                window.__t.set('#tsToolsElevation [data-action="slicer-color"]', '#ff00ff', 'change');
                window.__t.set('#tsToolsElevation [data-action="slicer-opacity"]', 100, 'change');
            });
            const sliced3d = await painted3d(500);
            check(sliced3d.magenta > 5000 && sliced3d.magenta < sliced3d.pixels * 0.8, 'the slicer paints the 3D terrain below its altitude', sliced3d);
            const clear3d = await painted3d(100);
            check(clear3d.magenta === 0, 'and an altitude under the terrain paints nothing', clear3d);
            let s = await D();
            check(s.features === before.features && s.error === null, 'the drawings moved over with their features', s);

            // Draw on the 3D canvas.
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="polygon"]'));
            for (const [x, y] of [[480, 150], [580, 150], [580, 250]]) await clickMap(x, y);
            await clickMap(480, 150);
            const drawn3d = await until((n) => window.DetectLabToolsDrawing.state.features.length === n + 1 && window.DetectLabToolsDrawing.state.features[n].properties.mode === 'polygon', before.features);
            check(drawn3d, 'a polygon can be drawn on the 3D map', await ev(() => window.DetectLabToolsDrawing.state.features.slice(-1)[0].geometry.coordinates[0].length));
            check(await ev(() => window.__map3d.getStyle().layers.some((l) => /polygon/.test(l.id) && l.source && !!window.__map3d.getSource(l.source))), 'terra-draw\'s MapLibre adapter put it in the 3D style', await ev(() => window.__map3d.getStyle().layers.map((l) => l.id)));
            await ev(() => window.__t.press('#tsToolsDrawing [data-mode="select"]'));

            // Elevation reads the same DEM in 3D (the picker was switched off
            // by the drawing mode: arm it again).
            await ev(() => window.__t.press('#tsToolsElevation [data-action="pick"]'));
            await clickMap(250, 320);
            const reread = await until(() => { const el = document.querySelector('#tsToolsElevation [data-table="point"] .tl-big'); return el && /^\d+\.\d$/.test(el.textContent) && window.DetectLabToolsMap.view().kind === '3d'; });
            check(reread, 'the picker reads the terrain again on the 3D map', await ev(() => document.querySelector('#tsToolsElevation [data-table="point"] .tl-big').textContent));

            // The Animation tool.
            await openFold('tsToolsAnimation');
            check(await until(() => document.querySelector('#tsToolsAnimation [data-need3d]').hidden && !document.querySelector('#tsToolsAnimation [data-action="pose1"]').disabled), 'with a 3D view the keyframe buttons are enabled');
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="pose1"]'));
            check(await until(() => !!window.DetectLabTools.tools.animation.engine.state.pose1 && /✓/.test(document.querySelector('#tsToolsAnimation [data-action="pose1"]').textContent)), 'Set Pose 1 captures the camera');
            check(await until(() => document.querySelector('#tsToolsAnimation [data-action="pose2"]').disabled === false), 'and unlocks Set Pose 2');
            await ev(() => window.__map3d.jumpTo({ center: [25.62, 45.58], zoom: 13.2, pitch: 62, bearing: 40 }));
            await ev(() => window.setSatPeriod(1));
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="pose2"]'));
            await until(() => /✓/.test(document.querySelector('#tsToolsAnimation [data-action="pose2"]').textContent));
            const poses = await ev(() => { const st = window.DetectLabTools.tools.animation.engine.state; return { one: st.pose1.pose, two: st.pose2.pose, sat: [st.pose1.discrete['sat-period'], st.pose2.discrete['sat-period']], steps: document.querySelector('#tsToolsAnimation [data-steps-line]').textContent }; });
            check(poses.two.zoom === 13.2 && poses.two.bearing === 40 && poses.sat[0] === 'prezent' && poses.sat[1] === '2018', 'Set Pose 2 captures the moved camera and the satellite period', poses);
            check(await until(() => { const t = document.querySelector('#tsToolsAnimation [data-steps-line]').textContent; return /Satellite period/.test(t) && /2025/.test(t) && /2018/.test(t); }), 'the panel says which periods the flight steps through', await ev(() => document.querySelector('#tsToolsAnimation [data-steps-line]').textContent));

            await ev(() => window.__t.set('#tsToolsAnimation [data-key="durationSec"]', 0.5));
            await ev(() => window.__t.set('#tsToolsAnimation [data-key="loop"]', 'none'));
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="play"]'));
            const playing = await until(() => window.DetectLabTools.tools.animation.engine.state.playing);
            const flown = await untilFor(20000, () => { const st = window.DetectLabTools.tools.animation.engine.state; const c = window.__map3d; return !st.playing && Math.abs(c.getBearing() - 40) < 0.01 && Math.abs(c.getZoom() - 13.2) < 0.01; });
            check(playing && flown, 'Play flies the camera to pose 2 and stops there', await ev(() => ({ bearing: window.__map3d.getBearing(), zoom: window.__map3d.getZoom(), hold: window.__cameraHold })));
            check(await ev(() => window.__cameraHold === false), 'and lets go of the camera');
            check(await ev(() => window.__satCalls.slice(-1)[0] === 1 && window._satPeriod === '2018'), 'the flight stepped the satellite period to 2018');

            await ev(() => window.__t.press('#tsToolsAnimation [data-action="fov40"]'));
            const fov = await until(() => Math.abs(window.__map3d.getVerticalFieldOfView() - 40) < 0.01);
            check(fov, 'VFOV 40° eases the field of view to 40°', await ev(() => window.__map3d.getVerticalFieldOfView()));
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="spin"]'));
            const spun = await until(() => window.__map3d.getBearing() > 1);
            check(spun, 'the 360° spin turns the camera');
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="spin"]'));
            const stopped = await untilFor(20000, () => { const b = window.__map3d.getBearing(); return new Promise((resolve) => setTimeout(() => resolve(Math.abs(window.__map3d.getBearing() - b) < 0.01 && !window.DetectLabTools.tools.animation.engine.state.spinning), 400)); });
            check(stopped, 'and stops when asked again');

            await ev(() => window.__t.set('#tsToolsAnimation [data-action="progress"]', 50));
            check(await ev(() => Math.abs(window.DetectLabTools.tools.animation.engine.state.progress - 0.5) < 1e-9 && !window.DetectLabTools.tools.animation.engine.state.playing), 'the timeline slider shows a progress without playing');

            // Export a real video.
            await ev(() => window.__t.set('#tsToolsAnimation [data-key="resolution"]', 'Quick 360p 16:9'));
            await ev(() => window.__t.set('#tsToolsAnimation [data-key="fps"]', 4));
            await ev(() => window.__t.set('#tsToolsAnimation [data-key="quality"]', 'quick'));
            const size0 = await ev(() => [window.__map3d.getCanvas().width, window.__map3d.getCanvas().height]);
            await ev(() => { window.__downloads.length = 0; window.__t.press('#tsToolsAnimation [data-action="export"]'); });
            const exported = await untilFor(120000, () => window.__downloads.length === 1 && window.DetectLabTools.tools.animation.engine.state.videos.length === 1 && !window.DetectLabTools.tools.animation.engine.state.exporting);
            const video = await ev(async () => {
                const d = window.__downloads[0];
                const bytes = new Uint8Array(await (await fetch(d.href)).arrayBuffer());
                const st = window.DetectLabTools.tools.animation.engine.state;
                return { name: d.name, size: bytes.length, box: String.fromCharCode.apply(null, bytes.slice(4, 8)), video: st.videos[0], status: st.status, sat: window.__satCalls.slice() };
            });
            check(exported, 'Export renders the animation to a file and keeps it in the list', video.name);
            check(video.name.endsWith('.mp4') && video.box === 'ftyp' && video.size > 2000, 'the file is an MP4 (H.264) made by MediaBunny', [video.name, video.box, video.size]);
            await until(() => !!document.querySelector('#tsToolsAnimation .tl-video-name') && !!document.querySelector('#tsToolsAnimation .tl-video-meta'));
            const listed = await ev(() => document.querySelector('#tsToolsAnimation .tl-video-meta').textContent);
            check(video.video && video.video.width === 640 && video.video.height === 360 && video.video.fps === 4 && /640×360/.test(listed), 'the saved video is listed as 640×360 at 4 fps', [video.video, listed]);
            const size1 = await ev(() => [window.__map3d.getCanvas().width, window.__map3d.getCanvas().height]);
            check(size0[0] === size1[0] && size0[1] === size1[1] && await ev(() => window.__cameraHold === false), 'the 3D canvas is back to its size afterwards', [size0, size1]);

            // The saved video: rename, download, delete.
            await ev(() => window.__t.press('#tsToolsAnimation .tl-video-name'));
            await page.keyboard.type('Test clip');
            await page.keyboard.press('Enter');
            const renamed = await until(() => window.DetectLabTools.tools.animation.engine.state.videos[0].name === 'Test clip' && document.querySelector('#tsToolsAnimation .tl-video-name').textContent === 'Test clip');
            check(renamed, 'a saved video can be renamed');
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="download"]'));
            const again = await until(() => window.__downloads.length === 2);
            check(again && await ev(() => window.__downloads[1].name === 'Test clip.mp4'), 'and downloaded again', await ev(() => window.__downloads[1] && window.__downloads[1].name));
            await ev(() => window.__t.press('#tsToolsAnimation [data-action="remove"]'));
            check(await until(() => window.DetectLabTools.tools.animation.engine.state.videos.length === 0 && /No exported videos/.test(document.querySelector('#tsToolsAnimation [data-videos]').textContent)), 'and deleted');

            // Back to the 2D map.
            await ev(() => window.DetectLabMap3D.close());
            const back = await until(() => window.DetectLabToolsMap.view().kind === '2d' && window.DetectLabToolsDrawing.state.pending === false && window.__t.pins() === 1 && !!document.querySelector('.leaflet-dl-tools-slicer-pane canvas'));
            check(back, 'closing the deck brings the pin, the slicer and the drawings back to the 2D map');
            check(await ev(() => document.querySelector('#tsToolsAnimation [data-need3d]').hidden === false && document.querySelector('#tsToolsAnimation [data-action="pose1"]').disabled), 'and the Animation fold asks for a 3D view again');
            // Without Premium the deck stays shut and the fold says why.
            await ev(() => { window._dlIsPremium = () => false; window.__openCalls = 0; const open = window.DetectLabMap3D.open; window.DetectLabMap3D.open = function () { window.__openCalls++; return open.apply(this, arguments); }; window.__t.press('#tsToolsAnimation [data-action="open3d"]'); });
            const refused = await ev(() => ({ calls: window.__openCalls, view: window.DetectLabToolsMap.view().kind, toast: (document.querySelector('.tl-toast') || {}).textContent || '' }));
            check(refused.calls === 0 && refused.view === '2d' && /requires Premium/.test(refused.toast), 'without Premium "Open 3D view" says so and leaves the deck shut', refused);
            await ev(() => { window._dlIsPremium = () => true; window.__t.press('#tsToolsAnimation [data-action="open3d"]'); });
            const reopened = await until(() => window.DetectLabToolsMap.view().kind === '3d' && Math.abs(window.__map3d.getVerticalFieldOfView() - 40) < 0.01);
            check(reopened, '"Open 3D view" opens the deck, with the remembered field of view');
            await ev(() => window.DetectLabMap3D.close());
            await until(() => window.DetectLabToolsMap.view().kind === '2d');
            await ev(() => { window.__t.press('#tsToolsElevation [data-action="pick"]'); window.__t.press('#tsToolsElevation [data-action="slicer"]'); });
        }

        /* ── the other language, and a second visit ─────────────────────── */
        if (wanted('i18n')) {
            console.log('\nRomanian, and a second visit');
            await ev(() => { window.__lang = 'ro'; document.dispatchEvent(new CustomEvent('detectlab:langchange')); });
            const ro = await ev(() => ({ folds: ['tsToolsDrawing', 'tsToolsElevation', 'tsToolsSun', 'tsToolsAnimation'].map((id) => document.getElementById(id).querySelector('summary').textContent.trim()), layers: document.querySelector('#tsToolsDrawing .tl-head span').textContent, export: document.querySelector('#tsToolsDrawing [data-action="export"]').textContent.trim(), pose: document.querySelector('#tsToolsAnimation [data-action="pose1"]').textContent }));
            check(ro.folds.join('|') === 'Desenare|Selector de elevație|Calculator de umbre solare|Animație' && ro.layers === 'Straturi' && /Export/.test(ro.export), 'the folds and the panels are in Romanian', ro);
            await ev(() => { window.__lang = 'en'; document.dispatchEvent(new CustomEvent('detectlab:langchange')); });
            check(await ev(() => document.getElementById('tsToolsSun').querySelector('summary').textContent.trim() === 'Sun Shadow Calculator'), 'and back in English');
        }
        if (wanted('reload')) {
            const before = await D();
            const kinds = () => window.DetectLabToolsDrawing.state.features.map((f) => [f.properties.layerId, f.properties.mode, f.geometry.type, String(f.id).slice(0, 8)].join(':'));
            const beforeKinds = await ev(kinds);
            await page.reload();
            await openSheet();
            await openFold('tsToolsDrawing');
            const restored = await until((n) => window.DetectLabToolsDrawing && window.DetectLabToolsDrawing.isReady() && window.DetectLabToolsDrawing.state.features.length === n, before.features);
            const s = await D();
            const afterKinds = await ev(kinds);
            check(restored, 'a second visit finds the drawings again', [before.features, s.features, beforeKinds.filter((k) => !afterKinds.includes(k)), afterKinds.filter((k) => !beforeKinds.includes(k))]);
            check(s.layers.length === before.layers.length && s.layers.map((l) => l.name).join('|') === before.layers.map((l) => l.name).join('|'), 'with their layers', s.layers.map((l) => l.name));
            check(s.layers.filter((l) => l.sourceUrl).length === before.layers.filter((l) => l.sourceUrl).length, 'the linked layer was fetched again');
            const prefs = await ev(() => ({ fps: window.DetectLabTools.tools.animation.engine.state.fps, res: window.DetectLabTools.tools.animation.engine.state.resolution, fov: window.DetectLabTools.tools.animation.engine.state.vfov }));
            check(prefs.fps === 4 && prefs.res === 'Quick 360p 16:9' && prefs.fov === 40, 'and the Animation settings are remembered', prefs);
        }

        console.log('');
        check(errors.length === 0, 'no uncaught error on the page', errors);
        check(consoleErrors.length === 0, 'nothing was logged as an error', consoleErrors);
        check(outside.length === 0, 'nothing was fetched from outside 127.0.0.1', outside.slice(0, 5));
    } catch (error) {
        failures.push('the run threw: ' + (error && error.stack ? error.stack : error));
        console.log('  FAIL the run threw: ' + (error && error.stack ? error.stack : error));
    } finally {
        await browser.close();
        server.close();
        try { fs.unlinkSync(fileImport); } catch (e) { /* already gone */ }
    }
    console.log(failures.length ? '\n' + failures.length + ' failed:\n  ' + failures.join('\n  ') : '\nall checks passed');
    process.exit(failures.length ? 1 : 0);
})();
