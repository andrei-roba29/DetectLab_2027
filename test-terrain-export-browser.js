'use strict';
// Download and Snapshot in a real browser, with no outside network: the 2D
// snapshot (flat and turned), the 3D snapshot, the elevation export end to
// end, every layer as files (the real registry and mirror, the real country
// modules), the controls of the fold and the layout at phone widths.
//
// The page is served from 127.0.0.1 and every tile from localhost, so the
// tiles really are cross-origin: one server allows it, one does not.
//   PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-export-browser.js
const fs = require('fs');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');
const zlib = require('zlib');

if (!process.env.PUPPETEER_MODULE_DIR) {
    console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    process.exit(0);
}
process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
const puppeteer = req('puppeteer-core');
const chromium = req('@sparticuz/chromium');
const root = __dirname;
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const R = 6378137;
const TILE = 256;
const DEM_MAX_ZOOM = 10;
const tileToLonLat = (x, y, z) => {
    const n = 2 ** z;
    return [(x / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI];
};
/** One DEM tile has no data at any zoom; the view straddles it and its neighbours. */
const HOLE = { z: DEM_MAX_ZOOM, x: 586, y: 370 };
const CENTER = { ...Object.fromEntries(['lon', 'lat'].map((key, i) => [key, tileToLonLat(585.95, 370.9, HOLE.z)[i]])), zoom: 12 };
/** The ground truth of the test tiles: a plane, so every pixel can be checked. */
const elevationAt = (lon, lat) => 500 + 4000 * (lon - CENTER.lon) + 3000 * (lat - CENTER.lat);
const lonLatToTile = (lon, lat, z) => {
    const n = 2 ** z, rad = (lat * Math.PI) / 180;
    return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n];
};
const isHole = (z, x, y) => z <= HOLE.z && z >= HOLE.z - 6 && x === HOLE.x >> (HOLE.z - z) && y === HOLE.y >> (HOLE.z - z);
/** Tiles the source lacks at the export zoom: the engine must fall back to their parents. */
const standsIn = (z, x, y) => z === HOLE.z && y === HOLE.y && !isHole(z, x, y) && (x + y) % 2 === 1;
const baseColor = (z, x, y) => [40 + (x % 8) * 20, 60 + (y % 8) * 20, 200];
/** What the test vector services answer with: two points in the view, one far outside it. */
const TEST_FEATURES = [
    { type: 'Feature', properties: { name: 'alpha', popup: '<b>alpha</b>' }, geometry: { type: 'Point', coordinates: [CENTER.lon + 0.01, CENTER.lat + 0.01] } },
    { type: 'Feature', properties: { name: 'gamma' }, geometry: { type: 'Point', coordinates: [CENTER.lon + 0.3, CENTER.lat + 0.3] } },
    { type: 'Feature', properties: { name: 'beta' }, geometry: { type: 'Point', coordinates: [CENTER.lon - 0.01, CENTER.lat - 0.01] } }
];

const failures = [];
const check = (ok, what) => {
    if (!ok) failures.push(what);
    console.log((ok ? '  ok   ' : '  FAIL ') + what);
};
const near = (a, b, tol, what) => check(Math.abs(a - b) <= tol, `${what} (${Number(a).toFixed(6)} vs ${Number(b).toFixed(6)}, tolerance ${tol})`);
const section = title => console.log('\n' + title);

// ── the tile server ────────────────────────────────────────────────────────
function pngRgb(width, height, pixel) {
    const stride = width * 3 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b] = pixel(x, y);
            raw[y * stride + 1 + x * 3] = r;
            raw[y * stride + 2 + x * 3] = g;
            raw[y * stride + 3 + x * 3] = b;
        }
    }
    const chunk = (type, data) => {
        const head = Buffer.alloc(4);
        head.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([head, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
    ]);
}
const pngCache = new Map();
const cachedPng = (key, make) => {
    if (!pngCache.has(key)) pngCache.set(key, make());
    return pngCache.get(key);
};
const solid = key => cachedPng(key, () => pngRgb(32, 32, () => key.split(':').map(Number)));
const basePng = (z, x, y) => cachedPng(`base:${z}:${x}:${y}`, () => pngRgb(TILE, TILE, () => baseColor(z, x, y)));
const demPng = (z, x, y) => cachedPng(`dem:${z}:${x}:${y}`, () => pngRgb(TILE, TILE, (px, py) => {
    const [lon, lat] = tileToLonLat(x + (px + 0.5) / TILE, y + (py + 0.5) / TILE, z);
    const v = Math.round((elevationAt(lon, lat) + 32768) * 256);
    return [Math.floor(v / 65536) & 255, Math.floor(v / 256) & 255, v & 255];
}));
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };

function pageHtml(cross) {
    const lat = offset => (CENTER.lat + offset).toFixed(6);
    const lon = offset => (CENTER.lon + offset).toFixed(6);
    const aside = read('index.html').match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0];
    const scripts = ['leaflet', 'map-rotate', 'map3d-mirror'].map(name => `<script src="/js/${name}.js"></script>`).join('\n') + `
<script>
(() => {
    const R = 6378137, DEG = Math.PI / 180;
    const frame = document.querySelector('.map-frame');

    // ── the 2D map: cross-origin tiles (readable), a cross-origin overlay
    //    that cannot be read, a readable one, a marker, a label, a line ──
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:400px;z-index:-1';
    frame.append(host);
    const map = L.map(host, { zoomControl: false, rotate: true, fadeAnimation: false, zoomAnimation: false })
        .setView([${CENTER.lat}, ${CENTER.lon}], ${CENTER.zoom});
    map.createPane('pane_satellite');
    const base = L.tileLayer('${cross}/base/{z}/{x}/{y}.png', { maxZoom: 18, attribution: 'Test base © Example' }).addTo(map);
    const blocked = L.imageOverlay('${cross}/nocors/overlay.png', [[${lat(0.015)}, ${lon(-0.04)}], [${lat(0.025)}, ${lon(-0.01)}]]).addTo(map);
    const readable = L.imageOverlay('${cross}/cors/overlay.png', [[${lat(-0.025)}, ${lon(-0.04)}], [${lat(-0.015)}, ${lon(-0.01)}]]).addTo(map);
    const marker = L.marker([${lat(0.01)}, ${lon(0.04)}], { icon: L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10],
        html: '<div style="width:20px;height:20px;background:#ff00ff"></div>' }) }).addTo(map);
    const label = L.marker([${lat(-0.03)}, ${lon(0.05)}], { icon: L.divIcon({ className: '', iconSize: [40, 22], iconAnchor: [20, 11],
        html: '<div style="background:#ffff00;color:#000;font:bold 14px sans-serif;padding:2px 6px;white-space:nowrap">DL</div>' }) }).addTo(map);
    const line = L.polyline([[${lat(-0.01)}, ${lon(-0.02)}], [${lat(0.01)}, ${lon(0.01)}]], { color: '#00ffff', weight: 6 }).addTo(map);
    window._dlMap = map;
    window.__probe = { map, base, marker, label, line, blocked, readable };
    window.__whenLoaded = () => new Promise(resolve => {
        const poll = () => {
            const imgs = Array.from(map.getPane('mapPane').querySelectorAll('img'));
            if (base._noTilesToLoad() && imgs.length && imgs.every(img => img.complete)) resolve();
            else setTimeout(poll, 40);
        };
        poll();
    });

    // ── the 3D view: a stand-in for MapLibre with the parts the engine uses ──
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 400;
    canvas.style.cssText = 'width:640px;height:400px;display:block';
    /* A WebGL canvas, like MapLibre's: its drawing buffer is only readable in
     * the frame that drew it, and is cleared afterwards (here as the browser
     * does it: by the next task, and by the next frame). A capture that reads
     * the canvas outside that frame gets a blank picture. */
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: false }) || canvas.getContext('webgl', { preserveDrawingBuffer: false });
    window.__probe3d = { webgl: !!gl };
    const drawFrame = () => {
        if (gl) {
            gl.viewport(0, 0, 640, 400);
            gl.disable(gl.SCISSOR_TEST);
            gl.clearColor(32 / 255, 64 / 255, 96 / 255, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(300, 190, 40, 20);            // the white box, y counted from the bottom
            gl.clearColor(1, 1, 1, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.disable(gl.SCISSOR_TEST);
        } else {
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#204060'; ctx.fillRect(0, 0, 640, 400);
            ctx.fillStyle = '#ffffff'; ctx.fillRect(300, 190, 40, 20);
        }
    };
    const wipeFrame = () => {
        if (!gl) return;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
    };
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:400px;z-index:-2';
    const bar = document.createElement('div');
    bar.className = 'maplibregl-ctrl-scale';
    bar.textContent = '500 m';
    bar.style.cssText = 'position:absolute;left:10px;bottom:10px;width:80px;height:20px;font:12px sans-serif;line-height:20px;text-align:center';
    box.append(canvas, bar);
    frame.append(box);
    const sources = document.createElement('div');
    sources.id = 'map3d-sources';
    sources.textContent = 'Surse: Test 3D © Example';
    sources.style.display = 'none';
    document.body.append(sources);
    const S = 30;   // metres per pixel
    const origin = [${CENTER.lon} * DEG * R - 320 * S, Math.log(Math.tan(Math.PI / 4 + ${CENTER.lat} * DEG / 2)) * R + 200 * S];
    const unproject = ([x, y]) => {
        const mx = origin[0] + x * S, my = origin[1] - y * S;
        return { lng: (mx / R) / DEG, lat: ((2 * Math.atan(Math.exp(my / R)) - Math.PI / 2) / DEG) };
    };
    const handlers = {};
    const state = { open: false, pitch: 0, eased: [] };
    const map3d = {
        getCanvas: () => canvas,
        getContainer: () => box,
        loaded: () => true,
        areTilesLoaded: () => true,
        on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
        off(type, fn) { handlers[type] = (handlers[type] || []).filter(fn2 => fn2 !== fn); },
        triggerRepaint() {
            drawFrame();
            (handlers.render || []).slice().forEach(fn => fn());
            setTimeout(wipeFrame, 0);
            requestAnimationFrame(wipeFrame);
        },
        getPitch: () => state.pitch,
        getBearing: () => 0,
        // What the visualization modes ask of a MapLibre map.
        getLayer: () => null,
        getLayoutProperty: () => undefined,
        setLayoutProperty() {},
        setPaintProperty() {},
        getSky: () => undefined,
        setSky() {},
        unproject,
        getBounds() {
            const nw = unproject([0, 0]), se = unproject([640, 400]);
            return { getWest: () => nw.lng, getNorth: () => nw.lat, getEast: () => se.lng, getSouth: () => se.lat };
        },
        easeTo(options) { state.eased.push(options); state.pitch = options.pitch; }
    };
    window.DetectLabMap3D = {
        state,
        isOpen: () => state.open,
        open: () => { state.open = true; return Promise.resolve(true); },
        close: () => { state.open = false; },
        getMap: () => map3d,
        getExaggeration: () => 2,
        setExaggeration: value => Number(value),
        resetView() {}
    };

    // ── what the sheet and the visualization modes expect from the app ──
    const dem = { id: 'detectlab-dem', provider: 'aws-terrarium', label: 'Test DEM', encoding: 'terrarium', tileSize: 256,
        minzoom: 0, maxzoom: ${DEM_MAX_ZOOM}, attribution: 'Test DEM © Example', missingKey: false,
        tiles: ['${cross}/dem/{z}/{x}/{y}.png'] };
    window.DetectLabLayers = { TERRAIN_PROVIDERS: { 'aws-terrarium': dem }, terrainSource: () => dem };
    window._dlIsPremium = () => true;
    window.DetectLabCountryDock = { isHillshadeOn: () => false, toggleHillshade() {} };
    window.DetectLabGlobeGate = { open() {} };
    window.openMapTutorial = () => {};
})();
</script>` + ['vendor/lerc-3.min', 'terrain-global', 'terrain-reference', 'terrain-kernels', 'vendor/tz-lookup', 'terrain-ramps-library', 'terrain-ramps', 'terrain-options', 'terrain-tiles',
        'visualization-modes', 'terrain-export', 'terrain-export-ui', 'terrain-sheet'].map(name => `<script src="/js/${name}.js"></script>`).join('\n');
    return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/css/leaflet.css"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/terrain-sheet.css">
<style>body{margin:0}.map-frame{height:100vh}</style></head>
<body class="is-pwa"><div class="map-frame"><div id="vizPanel"></div><button id="transpTab"></button>${aside}</div>
${scripts}</body></html>`;
}

function startServer() {
    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        const parts = url.pathname.split('/').filter(Boolean);
        const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
        const send = (status, type, body, headers = cors) => {
            response.writeHead(status, { 'Content-Type': type, ...headers });
            response.end(body);
        };
        const tileCoords = () => parts.slice(1).map(part => Number(part.replace(/\.png$/, '')));
        if ((parts[0] === 'base' || parts[0] === 'layer') && parts.length === 4) return send(200, 'image/png', basePng(...tileCoords()));
        if (parts[0] === 'dem' && parts.length === 4) {
            const [z, x, y] = tileCoords();
            if (![z, x, y].every(Number.isInteger) || isHole(z, x, y) || standsIn(z, x, y)) return send(404, 'text/plain', 'no tile');
            return send(200, 'image/png', demPng(z, x, y));
        }
        if (url.pathname === '/test/wfs') {
            /* A service that caps its answer, as the Danish WFS does. */
            const cap = Number(url.searchParams.get('maxFeatures')) || 400;
            return send(200, 'application/json', JSON.stringify({
                type: 'FeatureCollection', features: TEST_FEATURES.slice(0, cap),
                totalFeatures: TEST_FEATURES.length, truncated: TEST_FEATURES.length > cap
            }));
        }
        if (url.pathname === '/test/points.geojson') return send(200, 'application/geo+json', JSON.stringify({ type: 'FeatureCollection', features: TEST_FEATURES }));
        if (url.pathname === '/cors/overlay.png') return send(200, 'image/png', solid('0:200:0'));
        if (url.pathname === '/nocors/overlay.png') return send(200, 'image/png', solid('255:0:0'), { 'Cache-Control': 'no-store' });
        if (url.pathname === '/') return send(200, 'text/html', pageHtml(`http://localhost:${server.address().port}`));
        const file = path.join(root, decodeURIComponent(url.pathname));
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'text/plain', 'not found');
        return send(200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
    });
    return new Promise(resolve => server.listen(0, () => resolve(server)));
}

// ── readers for what the fold saves ────────────────────────────────────────
function jpegSize(bytes) {
    for (let at = 2; at + 9 < bytes.length;) {
        if (bytes[at] !== 0xff) { at++; continue; }
        const marker = bytes[at + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
        }
        at += 2 + bytes.readUInt16BE(at + 2);
    }
    return null;
}
function readTiff(buffer) {
    const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const ifd = dv.getUint32(4, true);
    const count = dv.getUint16(ifd, true);
    const tags = {};
    for (let i = 0; i < count; i++) {
        const at = ifd + 2 + i * 12;
        const id = dv.getUint16(at, true), type = dv.getUint16(at + 2, true), n = dv.getUint32(at + 4, true);
        const offset = n * { 2: 1, 3: 2, 4: 4, 12: 8 }[type] > 4 ? dv.getUint32(at + 8, true) : at + 8;
        if (type === 2) tags[id] = buffer.subarray(offset, offset + n);
        else {
            tags[id] = [];
            for (let k = 0; k < n; k++) {
                tags[id].push(type === 3 ? dv.getUint16(offset + k * 2, true)
                    : type === 4 ? dv.getUint32(offset + k * 4, true)
                    : dv.getFloat64(offset + k * 8, true));
            }
        }
    }
    return tags;
}
/** The entries of a stored ZIP archive, read from its central directory. */
function readZip(buffer) {
    const end = buffer.length - 22;
    if (buffer.readUInt32LE(end) !== 0x06054b50) throw new Error('not a ZIP archive');
    const count = buffer.readUInt16LE(end + 10);
    const entries = [];
    for (let i = 0, at = buffer.readUInt32LE(end + 16); i < count; i++) {
        if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory');
        const nameLength = buffer.readUInt16LE(at + 28);
        const local = buffer.readUInt32LE(at + 42);
        const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        const size = buffer.readUInt32LE(at + 24);
        entries.push({
            name: buffer.toString('utf8', at + 46, at + 46 + nameLength),
            bytes: buffer.subarray(start, start + size),
            crc: buffer.readUInt32LE(at + 16)
        });
        at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    }
    return entries;
}
const fromMercator = (x, y) => [(x / R) * 180 / Math.PI, ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI];
const toMercator = (lon, lat) => [lon * Math.PI / 180 * R, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R];

(async () => {
    const [centreX, centreY] = lonLatToTile(CENTER.lon, CENTER.lat, HOLE.z).map(Math.floor);
    if (centreX === HOLE.x && centreY === HOLE.y) throw new Error('the view centre must not be inside the hole tile');

    const server = await startServer();
    const port = server.address().port;
    const pageUrl = `http://127.0.0.1:${port}/`;
    const crossHost = `localhost:${port}`;
    const bin = chromium.default || chromium;
    const browser = await puppeteer.launch({
        executablePath: await bin.executablePath(),
        headless: true,
        protocolTimeout: 240000,
        args: [...bin.args.filter(arg => !['--disable-gpu', '--disable-webgl', '--disable-web-security'].includes(arg)), '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => {
        errors.push('pageerror: ' + error.message);
        console.log('       page error:', error.message);
    });
    page.on('console', message => {
        // The unreadable overlay and the 404 tiles fail on purpose.
        if (message.type() === 'error' && !/Failed to load resource|CORS policy/.test(message.text())) errors.push('console.error: ' + message.text());
    });
    const saved = [];
    await page.exposeFunction('__save', (name, bytes) => { saved.push({ name, bytes: Buffer.from(bytes) }); return true; });
    await page.goto(pageUrl, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction('window._dlMap && window.DetectLabTerrainExport && document.querySelector("#terrainSheet .ts-export")', { timeout: 60000 });
    await page.evaluate(() => {
        // The engine hands each file to an anchor; keep the bytes instead.
        const realClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
            if (!this.download) return realClick.call(this);
            fetch(this.href).then(r => r.arrayBuffer()).then(buffer => window.__save(this.download, Array.from(new Uint8Array(buffer))))
                .then(() => { window.__saveCount++; });
        };
    });
    await page.evaluate(() => window.__whenLoaded());

    /** What a capture of the current view shows, measured in the page. */
    const capture = () => page.evaluate(async () => {
        const E = window.DetectLabTerrainExport;
        const map = window._dlMap;
        const shot = await E.captureView({ timeout: 3000 });
        const { width, height } = shot;
        const px = shot.canvas.getContext('2d').getImageData(0, 0, width, height).data;
        const at = (x, y) => Array.from(px.subarray((Math.round(y) * width + Math.round(x)) * 4, (Math.round(y) * width + Math.round(x)) * 4 + 3));
        const find = test => {
            let n = 0, sx = 0, sy = 0, minX = width, maxX = -1, minY = height, maxY = -1;
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                if (test(px[i], px[i + 1], px[i + 2])) { n++; sx += x; sy += y; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
            }
            return n ? { n, x: sx / n, y: sy / n, minX, maxX, minY, maxY } : null;
        };
        const yellow = find((r, g, b) => r > 235 && g > 235 && b < 40);
        let labelInk = 0;
        if (yellow) {
            for (let y = yellow.minY; y <= yellow.maxY; y++) for (let x = yellow.minX; x <= yellow.maxX; x++) {
                const i = (y * width + x) * 4;
                if (px[i] < 90 && px[i + 1] < 90 && px[i + 2] < 90) labelInk++;
            }
        }
        const k = width / map.getSize().x;   // picture pixels per CSS pixel
        const screenOf = (el, fx = 0.5, fy = 0.5) => {
            const r = el.getBoundingClientRect(), c = map.getContainer().getBoundingClientRect();
            return [(r.left + r.width * fx - c.left) * k, (r.top + r.height * fy - c.top) * k];
        };
        const mid = window.__probe.line.getLatLngs().reduce((a, b) => L.latLng((a.lat + b.lat) / 2, (a.lng + b.lng) / 2));
        const midPoint = map.latLngToContainerPoint(mid);
        // Where each of four screen points really is on the ground.
        const ground = [[120, 80], [520, 80], [120, 320], [520, 320]].map(([x, y]) => {
            const ll = map.containerPointToLatLng([x, y]);
            return { x, y, lon: ll.lng, lat: ll.lat, tile: E.lonLatToTileXY(ll.lng, ll.lat, map.getZoom()).map(Math.floor) };
        });
        const result = {
            view: shot.view, width, height, k, mercAffine: shot.mercAffine, notes: shot.notes, credits: shot.credits,
            webgl: window.__probe3d.webgl,
            ground: ground.map(g => ({ ...g, color: at(g.x * k, g.y * k) })),
            magenta: find((r, g, b) => r > 235 && g < 40 && b > 235),
            yellow, labelInk,
            dark: find((r, g, b) => r < 90 && g < 90 && b < 90),
            overlay: at(...screenOf(window.__probe.readable.getElement())),
            blocked: at(...screenOf(window.__probe.blocked.getElement())),
            line: at(midPoint.x * k, midPoint.y * k),
            corner: at(4, 4), centre: at(width / 2, height / 2),
            bar: at(50 * k, 380 * k)
        };
        if (shot.mercAffine && result.magenta) {
            const a = shot.mercAffine;
            result.markerGround = E.fromMercator(a[0] + a[1] * result.magenta.x + a[2] * result.magenta.y, a[3] + a[4] * result.magenta.x + a[5] * result.magenta.y);
        }
        result.markerLatLng = [window.__probe.marker.getLatLng().lng, window.__probe.marker.getLatLng().lat];
        return result;
    });
    const sameColor = (c, expected) => Math.abs(c[0] - expected[0]) < 3 && Math.abs(c[1] - expected[1]) < 3 && Math.abs(c[2] - expected[2]) < 3;
    const checkPicture = (shot, label) => {
        check(shot.width === 640 * shot.k && shot.height === 400 * shot.k, `${label}: the picture is the map at device pixel ratio ${shot.k} (${shot.width}×${shot.height})`);
        for (const g of shot.ground) {
            check(sameColor(g.color, baseColor(0, g.tile[0], g.tile[1])), `${label}: the tile under screen point ${g.x},${g.y} is where the map says it is`);
        }
        check(sameColor(shot.overlay, [0, 200, 0]), `${label}: the cross-origin overlay that allows reading is in the picture`);
        check(!sameColor(shot.blocked, [255, 0, 0]), `${label}: the overlay that forbids reading is not`);
        check(sameColor(shot.line, [0, 255, 255]), `${label}: the vector line is drawn`);
        check(shot.magenta && shot.magenta.n > 300 * shot.k * shot.k, `${label}: the marker is drawn (${shot.magenta && shot.magenta.n} px)`);
        check(shot.yellow && shot.yellow.n > 400 * shot.k * shot.k, `${label}: the label box is drawn (${shot.yellow && shot.yellow.n} px)`);
        const metresPerPixel = Math.hypot(shot.mercAffine[1], shot.mercAffine[4]);
        const tolerance = (1.5 * metresPerPixel) / 111320;   // a pixel and a half, in degrees
        near(shot.markerGround[0], shot.markerLatLng[0], tolerance, `${label}: the marker in the picture is at its longitude through the world file`);
        near(shot.markerGround[1], shot.markerLatLng[1], tolerance, `${label}: the marker in the picture is at its latitude through the world file`);
    };

    // ── the fold ──────────────────────────────────────────────────────────
    section('The Download and Snapshot fold');
    const geometry = await page.evaluate(() => {
        const sheet = document.getElementById('terrainSheet');
        const toggle = sheet.querySelector('[data-action=toggle]');
        const rect = el => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
        return { sheet: rect(sheet), toggle: rect(toggle), display: getComputedStyle(toggle).display, hidden: sheet.hidden };
    });
    console.log('       sheet geometry:', JSON.stringify(geometry));
    // Open the sheet the way its own header button does (the header may sit
    // under the map at this width, so the click is dispatched, not hit-tested).
    await page.evaluate(() => document.querySelector('#terrainSheet [data-action=toggle]').click());
    const fold = await page.evaluate(() => {
        const sheet = document.getElementById('terrainSheet');
        const section = sheet.querySelector('.ts-export');
        section.open = true;
        section.querySelector('.ts-export-settings').open = true;
        return {
            summary: section.querySelector('summary').textContent.trim(),
            buttons: [...section.querySelectorAll('button')].map(b => b.dataset.action || b.dataset.snap).filter(Boolean),
            labels: [...section.querySelectorAll('[data-export-label]')].map(el => el.textContent),
            rangeCount: document.querySelectorAll('.vm-opacity input').length,
            vmModes: document.querySelectorAll('.vm-mode').length,
            flatFileHasOnchange: typeof sheet.querySelector('.ts-flat [type=file]')?.onchange === 'function',
            options: [...section.querySelectorAll('select option')].map(o => o.value),
            disabled: ['snapshot', 'snapshot-menu', 'dem', 'layers'].map(name => section.querySelector(`[data-action=${name}]`).disabled),
            panelHidden: section.querySelector('.ts-layers').hidden
        };
    });
    check(fold.summary === 'Download and Snapshot', 'the fold is titled "Download and Snapshot"');
    check(JSON.stringify(fold.buttons) === JSON.stringify(['snap', 'snapshot', 'snapshot-menu', 'download', 'clipboard', 'dem', 'layers', 'layers-refresh', 'layers-all', 'layers-none', 'layers-download', 'cancel', 'flatten']),
        'controls: summary shortcut, split button with its two actions, DEM, the Layers panel and its buttons, cancel, flatten');
    check(fold.panelHidden === true, 'the Layers panel starts closed');
    check(fold.labels.includes('Max download resolution (px)') && fold.labels.includes('Output CRS') && fold.labels.includes('Layer image format'), 'export settings are labelled in English');
    check(JSON.stringify(fold.options) === JSON.stringify(['3857', '4326', 'utm', 'png', 'jpeg']), 'three output CRS choices, and the picture format of a layer');
    check(fold.disabled.every(value => value === false), 'the snapshot and DEM buttons are enabled while a map exists');
    check(fold.vmModes === 8, `the eight visualization modes are untouched (${fold.vmModes})`);
    check(fold.rangeCount === 6, `the six sliders of the modes section are untouched (${fold.rangeCount})`);
    check(fold.flatFileHasOnchange, 'the Export/Import view fold is untouched');
    const ro = await page.evaluate(() => {
        const real = window._currentLang;
        window._currentLang = () => 'ro';
        document.dispatchEvent(new Event('detectlab:langchange'));
        const section = document.querySelector('#terrainSheet .ts-export');
        const labels = [...section.querySelectorAll('[data-export-label]')].map(el => el.textContent);
        const snapshot = section.querySelector('[data-action=snapshot]').textContent.trim();
        window._currentLang = real;
        document.dispatchEvent(new Event('detectlab:langchange'));
        return { labels, snapshot, back: section.querySelector('[data-export-label=title]').textContent };
    });
    check(ro.labels[0] === 'Descărcare și instantaneu' && ro.snapshot === 'Instantaneu', 'the fold and its Snapshot button are translated into Romanian');
    check(ro.labels.includes('Rezoluție maximă la descărcare (px)') && ro.labels.includes('CRS de ieșire'), 'the settings are translated into Romanian');
    check(ro.back === 'Download and Snapshot', 'and back into English');

    // ── a 2D snapshot ─────────────────────────────────────────────────────
    section('A snapshot of the 2D view');
    const flat = await capture();
    check(flat.view === '2d', 'the 2D map is captured');
    check(flat.mercAffine && flat.mercAffine.length === 6, 'the picture is georeferenced');
    near(flat.mercAffine[2], 0, 1e-9, 'a north-up view has no skew along rows');
    near(flat.mercAffine[4], 0, 1e-9, 'a north-up view has no skew along columns');
    near(flat.mercAffine[1], -flat.mercAffine[5], 1e-6, 'the pixels are square');
    check(JSON.stringify(flat.notes) === JSON.stringify([{ kind: 'images', host: crossHost, count: 1 }]), `the picture reports what it could not include: ${JSON.stringify(flat.notes)}`);
    check(/Test base/.test(flat.credits), `the credits name the base layer: ${flat.credits}`);
    checkPicture(flat, 'flat');
    check(flat.labelInk > 20 * flat.k * flat.k, `the text of the label is drawn inside its box (${flat.labelInk} dark px)`);

    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });
    await new Promise(resolve => setTimeout(resolve, 300));
    const dense = await capture();
    check(dense.k === 2, 'at device pixel ratio 2 the picture is twice the size');
    checkPicture(dense, 'flat @2x');
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    await new Promise(resolve => setTimeout(resolve, 300));

    await page.evaluate(() => window.__probe.map.setBearing(30));
    await page.evaluate(() => window.__whenLoaded());
    const turned = await capture();
    check(turned.mercAffine && Math.abs(turned.mercAffine[2]) > 1 && Math.abs(turned.mercAffine[4]) > 1, 'a turned view has skew in its world file');
    near(Math.hypot(turned.mercAffine[1], turned.mercAffine[4]), Math.hypot(flat.mercAffine[1], flat.mercAffine[4]), 1e-6, 'turning the map does not change the pixel size');
    checkPicture(turned, 'turned 30°');
    await page.evaluate(() => window.__probe.map.setBearing(0));
    await page.evaluate(() => window.__whenLoaded());

    // The Snapshot button: JPEG + world file + .prj.
    const waitStatus = () => page.waitForFunction('document.querySelector("#terrainSheet .ts-export-status").textContent.length > 0', { timeout: 60000 });
    const statusLines = () => page.evaluate(() => [...document.querySelectorAll('#terrainSheet .ts-export-status > div')].map(el => [el.className, el.textContent]));
    /** Presses the Snapshot button and waits for `expected` files (or a moment). */
    const takeFiles = async expected => {
        saved.length = 0;
        await page.evaluate(() => { window.__saveCount = 0; });
        await page.click('#terrainSheet [data-action=snapshot]');
        await page.waitForFunction(n => window.__saveCount >= n, { timeout: 60000 }, expected).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 150));
        return statusLines();
    };
    const status = await takeFiles(3);
    console.log('       status:', JSON.stringify(status));
    check(saved.length === 3, `three files are saved: ${saved.map(f => f.name.replace(/^DetectLab_[\d-]+/, 'DetectLab_…')).join(', ')}`);
    if (saved.length === 3) {
        const [jpg, jgw, prj] = saved;
        check(/^DetectLab_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}_snapshot\.jpg$/.test(jpg.name), 'the picture is named <stamp>_snapshot.jpg');
        check(jpg.bytes[0] === 0xff && jpg.bytes[1] === 0xd8 && jpg.bytes[jpg.bytes.length - 2] === 0xff && jpg.bytes[jpg.bytes.length - 1] === 0xd9, 'it is a complete JPEG');
        const size = jpegSize(jpg.bytes);
        check(size && size.width === 640 && size.height === 400, `it is 640×400 (${size && size.width}×${size && size.height})`);
        check(jpg.bytes.includes(Buffer.from('Exif\0\0')) && jpg.bytes.includes(Buffer.from(pageUrl)), 'it carries EXIF metadata with the link of the view');
        check(/^DetectLab_[\d-]+_snapshot\.jgw$/.test(jgw.name) && prj.name === jgw.name.replace(/\.jgw$/, '.prj'), 'the sidecars are .jgw and .prj with the same base name');
        const world = jgw.bytes.toString('utf8').trim().split('\n').map(Number);
        check(world.length === 6 && world.every(Number.isFinite), 'the world file has six numbers');
        near(world[0], flat.mercAffine[1], 1e-6, 'the world file x scale is the picture scale');
        near(world[3], flat.mercAffine[5], 1e-6, 'the world file y scale is the picture scale');
        near(world[4], flat.mercAffine[0] + flat.mercAffine[1] / 2, 1e-3, 'the world file x origin is the centre of the top-left pixel');
        near(world[5], flat.mercAffine[3] + flat.mercAffine[5] / 2, 1e-3, 'the world file y origin is the centre of the top-left pixel');
        check(prj.bytes.toString('utf8').startsWith('PROJCS["WGS 84 / Pseudo-Mercator"'), 'the .prj is the WKT of the output CRS');
        check(status.some(([tone, text]) => tone === 'ts-ok' && /_snapshot\.jpg \+ .*\.jgw \+ .*\.prj \(EPSG:3857/.test(text)), 'the status line names the three files and the CRS');
        check(status.some(([tone, text]) => tone === 'ts-warn' && text.includes(crossHost) && text.includes('1 image(s)')), 'the status line says which images could not be included');
    }

    // The summary shortcut does the same without folding the section.
    const wasOpen = await page.evaluate(() => document.querySelector('#terrainSheet .ts-export').open);
    saved.length = 0;
    await page.evaluate(() => { window.__saveCount = 0; });
    await page.click('#terrainSheet [data-action=snap]');
    await page.waitForFunction(() => window.__saveCount >= 3, { timeout: 60000 }).catch(() => {});
    check(saved.length === 3 && (await page.evaluate(() => document.querySelector('#terrainSheet .ts-export').open)) === wasOpen, 'the camera in the fold header takes a snapshot without folding it');

    // Output CRS changes what the world file says.
    await page.select('#terrainSheet .ts-export select', 'utm');
    const utmStatus = await takeFiles(3);
    const utmPrj = saved.find(f => f.name.endsWith('.prj'));
    check(!!utmPrj && utmPrj.bytes.toString('utf8').includes('UTM zone 35N'), 'with UTM the .prj is the zone of the view');
    check(!utmStatus.some(([, text]) => /approximate/i.test(text)), 'and a small view is georeferenced in UTM without a warning');
    await page.select('#terrainSheet .ts-export select', '3857');

    // The split menu: remembers the choice, Escape closes it, copy writes the link then the picture.
    await page.evaluate(() => {
        window.__clip = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            writeText: async text => { window.__clip.push({ kind: 'text', text }); },
            write: async items => { window.__clip.push({ kind: 'write', items }); }
        } });
        window.ClipboardItem = class { constructor(items) { this.items = items; } get types() { return Object.keys(this.items); } };
    });
    const menuShown = () => page.evaluate(() => getComputedStyle(document.querySelector('#terrainSheet .ts-menu')).display !== 'none');
    const rowsShown = () => page.evaluate(() => ['.ts-menu', '.ts-progress', '.ts-export-busy', '.ts-export-tilt']
        .filter(selector => getComputedStyle(document.querySelector('#terrainSheet ' + selector)).display !== 'none'));
    check((await rowsShown()).length === 0, 'nothing is on screen while the fold is idle: no menu, progress, busy row or tilt row');
    await page.click('#terrainSheet [data-action=snapshot-menu]');
    check(await menuShown(), 'the arrow opens the menu');
    await page.keyboard.press('Escape');
    check(!(await menuShown()), 'Escape closes the menu');
    await page.click('#terrainSheet [data-action=snapshot-menu]');
    await page.click('#terrainSheet [data-snap=clipboard]');
    await waitStatus();
    check(!(await menuShown()), 'choosing an action closes the menu');
    const clip = await page.evaluate(async () => {
        const entries = window.__clip.map(entry => entry.kind === 'text' ? entry : { kind: 'write', types: entry.items[0].types, promised: typeof entry.items[0].items['image/png'].then === 'function' });
        const blob = await window.__clip.find(e => e.kind === 'write').items[0].items['image/png'];
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return {
            entries, type: blob.type, size: bytes.length, png: bytes[0] === 0x89 && bytes[1] === 0x50,
            source: (() => {
                const needle = new TextEncoder().encode('Source\0' + location.href);
                return bytes.some((byte, i) => needle.every((n, k) => bytes[i + k] === n));
            })(),
            stored: localStorage.getItem('dl.export.snapshot'),
            label: document.querySelector('#terrainSheet [data-action=snapshot]').getAttribute('aria-label'),
            status: [...document.querySelectorAll('#terrainSheet .ts-export-status > div')].map(el => [el.className, el.textContent])
        };
    });
    check(JSON.stringify(clip.entries) === JSON.stringify([{ kind: 'text', text: pageUrl }, { kind: 'write', types: ['image/png'], promised: true }]),
        `copy writes the link of the view first, then the picture as a promise: ${JSON.stringify(clip.entries)}`);
    check(clip.png && clip.type === 'image/png' && clip.source, `the clipboard picture is a PNG with the link of the view (${clip.size} bytes)`);
    check(clip.stored === 'clipboard' && clip.label === 'Copy a snapshot of the current view to the clipboard', 'the chosen action is remembered and titled');
    check(clip.status.some(([tone, text]) => tone === 'ts-ok' && text === 'Snapshot copied to the clipboard.'), 'the status line confirms the copy');

    // The choice is remembered, so the later snapshots need "download" again.
    // Choosing runs the action: three files, the same as the first snapshot.
    saved.length = 0;
    await page.evaluate(() => { window.__saveCount = 0; });
    await page.click('#terrainSheet [data-action=snapshot-menu]');
    await page.click('#terrainSheet [data-snap=download]');
    await page.waitForFunction(() => window.__saveCount >= 3, { timeout: 60000 }).catch(() => {});
    const back = await page.evaluate(() => ({
        stored: localStorage.getItem('dl.export.snapshot'),
        label: document.querySelector('#terrainSheet [data-action=snapshot]').getAttribute('aria-label'),
        open: getComputedStyle(document.querySelector('#terrainSheet .ts-menu')).display !== 'none'
    }));
    check(saved.length === 3 && back.stored === 'download' && back.label === 'Download a snapshot of the current view' && !back.open,
        `choosing download again saves the three files and is remembered (${saved.map(file => file.name.split('.').pop()).join(', ')})`);
    saved.length = 0;
    await page.evaluate(() => localStorage.setItem('dl.export.snapshot', 'download'));

    // ── the elevation export ──────────────────────────────────────────────
    section('An elevation export of the view');
    const dem = await page.evaluate(async () => {
        const E = window.DetectLabTerrainExport;
        const source = E.demSource();
        const view = E.viewFootprint();
        const size = E.exportOutputSize(view.width, view.height, 256);
        let progress = 0, calls = 0;
        const result = await E.exportElevation({ source, bbox: view.bbox, size, onProgress: value => { progress = value; calls++; } });
        const data = Array.from(result.data, value => (Number.isNaN(value) ? null : value));
        return { view, size, data, width: result.width, height: result.height, zoom: result.zoom, bbox: result.bbox,
            resolutionLimited: result.resolutionLimited, filled: result.filled, missing: result.missing, progress, calls };
    });
    check(dem.zoom === DEM_MAX_ZOOM, `the export reads zoom ${dem.zoom} of the source`);
    check(dem.width === 256 && dem.height === 160 && dem.data.length === 256 * 160, `the raster is the requested size (${dem.width}×${dem.height})`);
    check(dem.progress === 1 && dem.calls >= 1, 'progress ends at 100%');
    const range = (() => {
        const a = lonLatToTile(dem.bbox[0], dem.bbox[3], dem.zoom), b = lonLatToTile(dem.bbox[2], dem.bbox[1], dem.zoom);
        const xMin = Math.floor(a[0]), yMin = Math.floor(a[1]), xMax = Math.max(xMin, Math.ceil(b[0]) - 1), yMax = Math.max(yMin, Math.ceil(b[1]) - 1);
        let missing = 0, filled = 0;
        for (let y = yMin; y <= yMax; y++) for (let x = xMin; x <= xMax; x++) {
            if (isHole(dem.zoom, x, y)) missing++;
            else if (standsIn(dem.zoom, x, y)) filled++;
        }
        return { xMin, yMin, xMax, yMax, missing, filled };
    })();
    check(dem.missing === range.missing && range.missing >= 1, `the tile with no data at any zoom is reported missing (${dem.missing})`);
    check(dem.filled === range.filled && range.filled >= 1, `the tiles missing at this zoom are filled from their parents (${dem.filled})`);
    check(dem.resolutionLimited === true, 'the export says the source has no deeper data for this size');
    /* Beside the hole the export keeps the nearest sample, so that a hole does
     * not bleed into its neighbours: there an error of up to half a source
     * pixel is the design. Everywhere else a sample must be the plane itself,
     * which is what catches a shift of a fraction of a pixel. */
    const perPixel = (() => {
        const [west, north] = tileToLonLat(HOLE.x, HOLE.y, HOLE.z), [east, south] = tileToLonLat(HOLE.x + 1, HOLE.y + 1, HOLE.z);
        return Math.hypot(4000 * (east - west), 3000 * (north - south)) / TILE;
    })();
    const atHoleEdge = (lon, lat) => {
        const [tx, ty] = lonLatToTile(lon, lat, HOLE.z);
        return Math.hypot(Math.max(HOLE.x - tx, 0, tx - HOLE.x - 1), Math.max(HOLE.y - ty, 0, ty - HOLE.y - 1)) * TILE < 1;
    };
    let worst = 0, worstEdge = 0, nodata = 0, interior = 0, edge = 0, lowest = Infinity, highest = -Infinity;
    for (let j = 0; j < dem.height; j++) {
        for (let i = 0; i < dem.width; i++) {
            const value = dem.data[j * dem.width + i];
            if (value === null) { nodata++; continue; }
            const lon = dem.bbox[0] + ((i + 0.5) * (dem.bbox[2] - dem.bbox[0])) / dem.width;
            const north = toMercator(0, dem.bbox[3])[1], south = toMercator(0, dem.bbox[1])[1];
            const lat = fromMercator(0, north - ((j + 0.5) * (north - south)) / dem.height)[1];
            const error = Math.abs(value - elevationAt(lon, lat));
            if (atHoleEdge(lon, lat)) { edge++; worstEdge = Math.max(worstEdge, error); }
            else { interior++; worst = Math.max(worst, error); }
            lowest = Math.min(lowest, value);
            highest = Math.max(highest, value);
        }
    }
    check(nodata > 0 && nodata < dem.data.length, `${nodata} of ${dem.data.length} samples have no data (the hole)`);
    const pixelOf = (lon, lat) => {
        const north = toMercator(0, dem.bbox[3])[1], south = toMercator(0, dem.bbox[1])[1];
        const i = Math.floor(((lon - dem.bbox[0]) / (dem.bbox[2] - dem.bbox[0])) * dem.width);
        const j = Math.floor(((north - toMercator(0, lat)[1]) / (north - south)) * dem.height);
        return j * dem.width + i;
    };
    /** The middle of the part of a tile that the raster covers. */
    const pointInTile = (tx, ty) => {
        const [west, north] = tileToLonLat(tx, ty, HOLE.z), [east, south] = tileToLonLat(tx + 1, ty + 1, HOLE.z);
        return [(Math.max(west, dem.bbox[0]) + Math.min(east, dem.bbox[2])) / 2, (Math.max(south, dem.bbox[1]) + Math.min(north, dem.bbox[3])) / 2];
    };
    const inRaster = ([lon, lat]) => lon > dem.bbox[0] && lon < dem.bbox[2] && lat > dem.bbox[1] && lat < dem.bbox[3];
    const holePoint = pointInTile(HOLE.x, HOLE.y), solidPoint = pointInTile(HOLE.x - 1, HOLE.y);
    check(inRaster(holePoint) && lonLatToTile(holePoint[0], holePoint[1], HOLE.z).map(Math.floor).join() === `${HOLE.x},${HOLE.y}`
        && dem.data[pixelOf(holePoint[0], holePoint[1])] === null, `a point inside the tile with no data has no elevation (${holePoint.map(v => v.toFixed(4))})`);
    check(inRaster(solidPoint) && lonLatToTile(solidPoint[0], solidPoint[1], HOLE.z).map(Math.floor).join() === `${HOLE.x - 1},${HOLE.y}`
        && Number.isFinite(dem.data[pixelOf(solidPoint[0], solidPoint[1])]), `a point in a tile that stands in has one (${solidPoint.map(v => v.toFixed(4))})`);
    check(worst <= 0.05 && interior > 20000, `every sample away from the hole is the elevation of the test tiles (largest error ${worst.toFixed(3)} m over ${interior} samples, range ${lowest.toFixed(0)}…${highest.toFixed(0)} m)`);
    check(edge > 0 && worstEdge <= perPixel / 2 + 0.05, `the ${edge} samples beside the hole stay within half a source pixel (largest error ${worstEdge.toFixed(2)} m of ${(perPixel / 2).toFixed(2)} m)`);

    // The DEM button: a float32 GeoTIFF through the real control path.
    await page.evaluate(() => {
        const input = document.querySelector('#terrainSheet .ts-export input[type=number]');
        input.value = '512';
        input.dispatchEvent(new Event('change'));
    });
    saved.length = 0;
    await page.evaluate(() => { window.__saveCount = 0; });
    await page.click('#terrainSheet [data-action=dem]');
    await page.waitForFunction(() => window.__saveCount >= 1, { timeout: 60000 }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 150));
    const demStatus = await statusLines();
    console.log('       status:', JSON.stringify(demStatus));
    check(saved.length === 1 && /_dem\.tif$/.test(saved[0].name), `one file is saved: ${saved[0] && saved[0].name}`);
    if (saved.length === 1) {
        const tiff = readTiff(saved[0].bytes);
        check(tiff[256][0] === 512 && tiff[257][0] === 320, `the GeoTIFF is 512×320 (${tiff[256][0]}×${tiff[257][0]})`);
        check(tiff[258][0] === 32 && tiff[339][0] === 3 && tiff[277][0] === 1, 'one band of 32-bit floats');
        check(tiff[42113].toString('latin1') === 'nan\0', 'nodata is NaN');
        check(Array.from(tiff[34735]).includes(3857), 'the CRS is EPSG:3857');
        const [sx, sy] = tiff[33550], tie = tiff[33922];
        const [westX, northY] = toMercator(dem.bbox[0], dem.bbox[3]);
        const [eastX, southY] = toMercator(dem.bbox[2], dem.bbox[1]);
        near(tie[3], westX, 1e-3, 'the tiepoint is the north-west corner of the view');
        near(tie[4], northY, 1e-3, 'the tiepoint is the north-west corner of the view');
        near(sx, (eastX - westX) / 512, 1e-6, 'the pixel scale spans the view');
        near(sy, (northY - southY) / 320, 1e-6, 'the pixel scale spans the view');
        const strip = tiff[273][0];
        let tiffWorst = 0, tiffEdgeWorst = 0, tiffNodata = 0, samples = 0, edgeSamples = 0;
        for (let j = 4; j < 320; j += 8) {
            for (let i = 4; i < 512; i += 8) {
                const value = saved[0].bytes.readFloatLE(strip + (j * 512 + i) * 4);
                if (Number.isNaN(value)) { tiffNodata++; continue; }
                const [lon, lat] = fromMercator(tie[3] + (i + 0.5) * sx, tie[4] - (j + 0.5) * sy);
                const error = Math.abs(value - elevationAt(lon, lat));
                if (atHoleEdge(lon, lat)) { edgeSamples++; tiffEdgeWorst = Math.max(tiffEdgeWorst, error); }
                else { samples++; tiffWorst = Math.max(tiffWorst, error); }
            }
        }
        check(samples > 500 && tiffNodata > 500, `${samples} sampled pixels have data, ${tiffNodata} are in the hole`);
        check(tiffWorst <= 0.05, `the pixels of the file are the elevation of the ground there (largest error ${tiffWorst.toFixed(3)} m over ${samples} pixels)`);
        check(tiffEdgeWorst <= perPixel / 2 + 0.05, `and beside the hole within half a source pixel (largest error ${tiffEdgeWorst.toFixed(2)} m over ${edgeSamples} pixels)`);
        check(demStatus.some(([tone, text]) => tone === 'ts-ok' && text === `Saved ${saved[0].name} — 512×320 px, EPSG:3857 (Web Mercator)`),
            'the status line names the file that was saved, with its size and CRS');
        check(demStatus.some(([tone, text]) => tone === 'ts-warn' && text.startsWith('Exported below the maximum resolution')), 'the status line warns that the source ran out of detail');
        check(demStatus.some(([tone, text]) => tone === 'ts-warn' && text === `${range.filled} tile(s) stood in for missing data at this zoom.`), 'the status line counts the tiles that stood in');
        check(demStatus.some(([tone, text]) => tone === 'ts-warn' && text === `${range.missing} tile(s) have no data over this area.`), 'the status line counts the tiles with no data');
    }

    // A turned map has no rectangle on the ground to export.
    await page.evaluate(() => window.__probe.map.setBearing(30));
    saved.length = 0;
    await page.click('#terrainSheet [data-action=dem]');
    await new Promise(resolve => setTimeout(resolve, 300));
    const turnedStatus = await statusLines();
    check(saved.length === 0 && turnedStatus.length === 1 && turnedStatus[0][0] === 'ts-error' && turnedStatus[0][1].startsWith('Turn the map back to north'),
        `a turned map does not export: ${JSON.stringify(turnedStatus)}`);
    check(await page.evaluate(() => getComputedStyle(document.querySelector('#terrainSheet .ts-export-tilt')).display !== 'none'
        && document.querySelector('#terrainSheet [data-action=flatten]').textContent.trim() === 'Turn the map to north'), 'and offers to turn it to north');
    const errorColor = await page.evaluate(() => getComputedStyle(document.querySelector('#terrainSheet .ts-export-status .ts-error')).color);
    check(errorColor === 'rgb(163, 43, 24)', `and the message is red, not the colour of the sheet's text (${errorColor})`);
    await page.click('#terrainSheet [data-action=flatten]');
    await new Promise(resolve => setTimeout(resolve, 900));
    check(await page.evaluate(() => window.__probe.map.getBearing() === 0
        && getComputedStyle(document.querySelector('#terrainSheet .ts-export-tilt')).display === 'none'
        && document.querySelector('#terrainSheet .ts-export-status').textContent === ''), 'the button turns the map to north and clears the message');
    await page.evaluate(() => window.__whenLoaded());

    // ── the 3D view ───────────────────────────────────────────────────────
    section('A snapshot of the 3D view');
    await page.evaluate(() => {
        window.DetectLabMap3D.state.open = true;
        window.dispatchEvent(new Event('detectlab:authchange'));
    });
    const flat3d = await capture();
    console.log(`       3D stand-in: ${flat3d.webgl ? 'WebGL, drawing buffer cleared after the frame' : '2D canvas (no WebGL here)'}`);
    check(flat3d.view === '3d' && flat3d.width === 640 && flat3d.height === 400, 'the 3D canvas is captured');
    check(sameColor(flat3d.centre, [255, 255, 255]) && sameColor(flat3d.corner, [32, 64, 96]), 'the frame that was drawn is the frame in the picture');
    check(flat3d.bar[0] > 170, `the scale bar is in the picture (${flat3d.bar.join(',')})`);
    check(flat3d.dark && flat3d.dark.maxX > 500 && flat3d.dark.maxY > 360 && /Test 3D/.test(flat3d.credits), 'the credits strip is bottom right');
    near(flat3d.mercAffine[1], 30, 1e-9, 'a flat 3D view is georeferenced at 30 m per pixel');
    const centre3d = await page.evaluate(a => window.DetectLabTerrainExport.fromMercator(a[0] + a[1] * 320 + a[2] * 200, a[3] + a[4] * 320 + a[5] * 200), flat3d.mercAffine);
    near(centre3d[0], CENTER.lon, 1e-9, 'the centre of the picture is the centre of the view (longitude)');
    near(centre3d[1], CENTER.lat, 1e-9, 'the centre of the picture is the centre of the view (latitude)');

    await page.evaluate(() => { window.DetectLabMap3D.state.pitch = 40; });
    const tilted = await capture();
    check(tilted.mercAffine === null, 'a tilted 3D view is not georeferenced');
    const tiltedStatus = await takeFiles(1);
    check(saved.length === 1 && saved[0].name.endsWith('.jpg'), 'its snapshot is the picture alone');
    check(tiltedStatus.some(([tone, text]) => tone === 'ts-warn' && text.startsWith('No world file')), 'and says there is no world file');
    saved.length = 0;
    await page.click('#terrainSheet [data-action=dem]');
    await new Promise(resolve => setTimeout(resolve, 300));
    const pitchStatus = await statusLines();
    check(saved.length === 0 && pitchStatus[0][1].startsWith('Tilt the 3D view flat'), `a tilted view does not export elevation: ${JSON.stringify(pitchStatus)}`);
    await page.click('#terrainSheet [data-action=flatten]');
    await new Promise(resolve => setTimeout(resolve, 900));
    check(await page.evaluate(() => window.DetectLabMap3D.state.pitch === 0
        && window.DetectLabMap3D.state.eased.length === 1
        && getComputedStyle(document.querySelector('#terrainSheet .ts-export-tilt')).display === 'none'
        && document.querySelector('#terrainSheet .ts-export-status').textContent === ''), 'the button tilts the view flat and clears the message');
    await page.evaluate(() => {
        window.DetectLabMap3D.state.open = false;
        window.dispatchEvent(new Event('detectlab:authchange'));
    });

    // ── every layer ───────────────────────────────────────────────────────
    section('Every layer, as files');
    /* The real registry, with the data and the configs it mirrors, and the
     * real country modules whose URL builders it calls — in the order
     * index.html loads them. */
    await page.evaluate(() => new Promise((resolve, reject) => {
        const load = src => new Promise((ok, fail) => {
            const tag = document.createElement('script');
            tag.src = src;
            tag.onload = ok;
            tag.onerror = () => fail(new Error('cannot load ' + src));
            document.head.append(tag);
        });
        [
            '/js/danish-layers.config.js', '/data/asig-layers.data.js', '/js/asig-albania-layers.config.js',
            '/js/finland-tm35.js', '/js/finland-layers.config.js',
            '/js/hoydedata-layer.js', '/js/ahn-layer.js', '/js/geoportal-nmt-layer.js', '/js/ign-mdt-layer.js',
            '/js/swisstopo-relief-layer.js', '/js/ea-lidar-wmts-layer.js', '/js/dataforsyningen-dhm-layer.js',
            '/js/lantmateriet-hojdmodell-layer.js',
            '/js/layer-registry.js', '/js/finland-layers.js'
        ].reduce((chain, src) => chain.then(() => load(src)), Promise.resolve()).then(resolve, reject);
    }));
    /* The hosts the tile relay accepts (netlify/lib/map3d-tile.mjs): the
     * fallback of every layer whose host the browser may not read. */
    const { relayAllowedHosts } = await import(pathToFileURL(path.join(root, 'netlify/lib/map3d-tile.mjs')).href);
    const relayHosts = relayAllowedHosts();
    const layerRun = await page.evaluate(async (cross, demMaxZoom) => {
        const E = window.DetectLabTerrainExport;
        const reg = window.DetectLabLayers;
        const map = window._dlMap;
        const probe = window.__probe;
        const names = { base: 'Test base', line: 'Test line', marker: 'Test marker', label: 'Test label', readable: 'Test overlay (readable)', blocked: 'Test overlay (blocked)' };
        Object.keys(names).forEach(key => { probe[key].options.name = names[key]; });
        const origin = 'http://' + cross;      // the tile server, as the page's own layers name it

        /* Five rows the registry does not have, one per kind of off-map route,
         * all served by the test server. Their tiles have a path of their own:
         * a row that shared the live base layer's URL would be that layer as
         * far as the mirror is concerned. */
        const moduleCalls = [];
        window.TestModule = {
            CONFIG: { byId: id => ({ id }) },
            urlBuilders: {
                tileUrl: (entry, bbox, size) => {
                    moduleCalls.push([entry.id, bbox.slice(), size]);
                    const half = Math.PI * 6378137, z = 12, span = (2 * half) / 4096;
                    return `${origin}/layer/${z}/${Math.floor((bbox[0] + half) / span)}/${Math.floor((half - bbox[3]) / span)}.png`;
                }
            }
        };
        const builderCalls = [];
        window.TestLidar = {
            MODES: { test: { label: 'Test mode' } },
            modeKeys: () => ['test'],
            tileUrl: (mode, bbox, size, crs) => {
                builderCalls.push([mode, size, crs]);
                const half = Math.PI * 6378137, z = 12, span = (2 * half) / 4096;
                return `${origin}/layer/${z}/${Math.floor((bbox[0] + half) / span)}/${Math.floor((half - bbox[3]) / span)}.png`;
            }
        };
        reg.register({ id: 'test.raster', group: 'finland-raster', z: 1, kind: 'xyz', title: { en: 'Test raster' }, url: `${origin}/layer/{z}/{x}/{y}.png`, tileSize: 256, maxZoom: 18 });
        reg.register({ id: 'test.wfs', group: 'finland-vector', z: 1, kind: 'wfs', title: { en: 'Test vector service' }, url: '/test/wfs', ui: { configId: 'wfs' }, query: { api: 'bbox', maxFeatures: 2 } });
        reg.register({ id: 'test.file', group: 'finland-vector', z: 1, kind: 'dynamic', title: { en: 'Test GeoJSON file' }, url: '/test/points.geojson' });
        reg.register({ id: 'test.module', group: 'finland-raster', z: 1, kind: 'arcgis-image', title: { en: 'Test module tiles' }, url: 'https://example.invalid/service', layer: null, tileSize: 256, ui: { configId: 'm' }, tileBuilder: { module: 'TestModule', fn: 'tileUrl' } });
        reg.register({
            id: 'test.builder', group: 'lidar', z: 1, kind: 'dynamic', title: { en: 'Test per-tile builder' },
            builder: { module: 'TestLidar', fn: 'tileUrl', kind: 'bbox' },
            resolve: () => ({ mode: 'test', module: 'TestLidar' }),
            url: 'https://example.invalid/service', layer: 'exportImage', tileSize: 256, minZoom: 0, maxZoom: 18, maxNativeZoom: 18,
            bounds: [[44.3, 25.8], [44.5, 26.2]], cors: 'yes', proxy: 'auto', ui: { select: 'testLidarModeSelect' }
        });

        const catalog = E.layerCatalog();
        const view = E.viewFootprint();
        const size = { width: view.width, height: view.height };
        const options = { bbox: view.bbox, size, crs: '3857' };
        const entry = title => catalog.entries.find(e => e.title === title);
        const text = blob => blob.text();
        const pixel = async (blob, x, y) => {
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
            const data = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
            return { width: bitmap.width, height: bitmap.height, rgba: Array.from(data) };
        };
        const world = async blob => (await text(blob)).trim().split('\n').map(Number);
        /* The world file of a picture stretched over a lon/lat box, in 3857. */
        const expectedWorld = (bbox, width, height) => {
            const a = (E.toMercator(bbox[2], bbox[1])[0] - E.toMercator(bbox[0], bbox[1])[0]) / width;
            const e = (E.toMercator(bbox[0], bbox[1])[1] - E.toMercator(bbox[0], bbox[3])[1]) / height;
            return [a, 0, 0, e, E.toMercator(bbox[0], bbox[3])[0] + a / 2, E.toMercator(bbox[0], bbox[3])[1] + e / 2];
        };
        const centre = map.getCenter();
        const zoom = Math.min(18, Math.max(0, E.pickZoom(view.bbox, size.width, size.height, 256, 18)));
        const tileColor = (lon, lat) => {
            const t = E.lonLatToTileXY(lon, lat, zoom).map(Math.floor);
            return [40 + (t[0] % 8) * 20, 60 + (t[1] % 8) * 20, 200];
        };
        const at = (x, y) => [view.bbox[0] + ((x + 0.5) / size.width) * (view.bbox[2] - view.bbox[0]), view.bbox[3] - ((y + 0.5) / size.height) * (view.bbox[3] - view.bbox[1])];
        const off = catalog.entries.filter(e => e.branch === 'off');
        const real = off.map(e => e.source.def).filter(def => !/^test\./.test(def.id));
        const via = {};
        off.forEach(e => { if (e.route === 'registry') via[e.source.route.via] = (via[e.source.route.via] || 0) + 1; });
        const hostOf = url => { const m = /^https?:\/\/([^/?#]+)/i.exec(String(url || '')); return m ? m[1].toLowerCase() : ''; };
        /* The first URL the engine asks for one row, whatever its route. */
        const urlOf = e => {
            const def = e.source.def, r = e.source.route;
            if (r.via === 'tiles') return E.fillTemplate(r.template, 12, 0, 0, reg, false);
            if (r.via === 'query') return reg.vectorUrlAt(def, [0, 0, 0.01, 0.01], {});
            if (r.via === 'file') return r.url;
            if (r.via === 'module') return reg.moduleTileUrlAt(def, 12, 2200, 1100, {});
            if (r.via === 'dl3d') return reg.tileUrlAt(def, 12, 0, 0, {});
            return '';
        };
        const out = {
            modules: {
                danish: !!window.DANISH_LAYERS_CONFIG, asig: !!window.ASIG_ALBANIA_CONFIG, finland: !!window.FINLAND_LAYERS_CONFIG,
                tm35: !!window.FinlandTM35, finnishModule: !!window.FinlandLayers,
                lidar: ['AhnLidar', 'Hoydedata', 'GeoportalNMT', 'IgnMdt', 'SwisstopoRelief', 'EaLidarWmts', 'DataforsyningenDHM', 'LantmaterietHojdmodell'].filter(name => !window[name])
            },
            counts: {
                map: catalog.entries.filter(e => e.branch === 'map').length,
                off: off.length,
                elevation: catalog.entries.filter(e => e.branch === 'elevation').length
            },
            problems: E.coverageProblems(catalog),
            live: catalog.entries.filter(e => e.branch === 'map').map(e => [e.title, e.format, e.route]).sort(),
            noRoute: catalog.entries.filter(e => e.route === 'none').map(e => [e.key, e.reason]).sort(),
            elevation: catalog.entries.filter(e => e.branch === 'elevation').map(e => [e.key, e.route, e.reason]).sort(),
            registry: {
                total: reg.list().length,
                live: reg.list().filter(d => /^2d\./.test(d.id)).length,
                listed: off.length,
                byVia: via,
                /* Every way a row is read, counted from the registry itself. */
                expected: {
                    query: real.filter(d => d.query).length + 1,
                    module: real.filter(d => d.tileBuilder).length + 1,
                    file: real.filter(d => d.kind === 'dynamic' && /\.(geo)?json(\?|$)/i.test(String(d.url))).length + 1,
                    dl3d: real.filter(d => d.builder && (d.builder.kind || 'tile') === 'bbox' && d.proxy !== 'always').length + 1
                },
                lidar: off.filter(e => e.source.def && e.source.def.builder && e.source.def.builder.module !== 'TestLidar').map(e => {
                    const def = e.source.def, r = e.source.route || {};
                    const b = def.bounds;
                    const box = b && Array.isArray(b[0]) ? [b[0][1], b[0][0], b[1][1], b[1][0]] : b;
                    const z = Math.min(def.maxNativeZoom || 18, Math.max(def.minZoom || 0, 12));
                    const t = box ? E.lonLatToTileXY((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, z).map(Math.floor) : [0, 0, z];
                    const url = r.via === 'dl3d' ? reg.tileUrlAt(def, t[2], t[0], t[1], {})
                        : r.via === 'tiles' ? E.fillTemplate(r.template, t[2], t[0], t[1], reg, false) : '';
                    return [def.id, e.route, r.via || null, url, def.builder.kind || 'tile', def.proxy || 'auto'];
                }),
                danish: (() => {
                    const d = catalog.entries.find(e => e.key === 'registry:danish.fortidsminder');
                    return d && [d.format, d.route, reg.vectorUrlAt(d.source.def, [12.5, 55.6, 12.6, 55.7], {})];
                })(),
                hosts: off.filter(e => e.route === 'registry' && !/^registry:test\./.test(e.key)).map(e => [e.key, hostOf(urlOf(e))]).filter(([, host]) => host)
            },
            errors: {}
        };

        // The layers of the live 2D map, through the mirror.
        const base = await E.exportLayer(entry('Test base'), { ...options, name: 'base' });
        out.base = {
            files: base.files.map(f => f.name), notes: base.notes,
            centre: await pixel(base.files[0].blob, size.width / 2, size.height / 2),
            corner: await pixel(base.files[0].blob, 8, 8),
            world: await world(base.files[1].blob),
            expected: expectedWorld(view.bbox, size.width, size.height),
            prj: (await text(base.files[2].blob)).slice(0, 80)
        };
        out.base.expectedCentre = tileColor(centre.lng, centre.lat);
        out.base.expectedCorner = tileColor(...at(8, 8));
        const line = await E.exportLayer(entry('Test line'), { ...options, name: 'line' });
        const lineJson = JSON.parse(await text(line.files[0].blob));
        out.line = {
            files: line.files.map(f => f.name), notes: line.notes,
            type: lineJson.type, count: lineJson.features.length, geometry: lineJson.features[0].geometry.type,
            coordinates: lineJson.features[0].geometry.coordinates,
            expected: probe.line.getLatLngs().map(ll => [ll.lng, ll.lat]),
            metadata: lineJson.metadata
        };
        const marker = await E.exportLayer(entry('Test marker'), { ...options, name: 'marker' });
        const markerJson = JSON.parse(await text(marker.files[0].blob));
        out.marker = {
            files: marker.files.map(f => f.name), count: markerJson.features.length,
            geometry: markerJson.features[0].geometry.type,
            coordinates: markerJson.features[0].geometry.coordinates,
            expected: [probe.marker.getLatLng().lng, probe.marker.getLatLng().lat]
        };
        const overlay = await E.exportLayer(entry('Test overlay (readable)'), { ...options, name: 'overlay' });
        const box = probe.readable.getBounds();
        out.overlay = {
            files: overlay.files.map(f => f.name), notes: overlay.notes,
            picture: await pixel(overlay.files[0].blob, 16, 16),
            world: await world(overlay.files[1].blob),
            expected: expectedWorld([box.getWest(), box.getSouth(), box.getEast(), box.getNorth()], 32, 32)
        };
        try {
            await E.exportLayer(entry('Test overlay (blocked)'), { ...options, name: 'blocked' });
            out.errors.blocked = null;
        } catch (error) {
            out.errors.blocked = error.message;
        }

        // The same view, through the registry, without the layer being on the map.
        const raster = await E.exportLayer(entry('Test raster'), { ...options, name: 'raster' });
        out.raster = { files: raster.files.map(f => f.name), notes: raster.notes, centre: await pixel(raster.files[0].blob, size.width / 2, size.height / 2) };
        const wfs = await E.exportLayer(entry('Test vector service'), { ...options, name: 'wfs' });
        const wfsJson = JSON.parse(await text(wfs.files[0].blob));
        out.wfs = { files: wfs.files.map(f => f.name), notes: wfs.notes, names: wfsJson.features.map(f => f.properties.name), total: wfsJson.metadata.totalCount };
        const file = await E.exportLayer(entry('Test GeoJSON file'), { ...options, name: 'file' });
        const fileJson = JSON.parse(await text(file.files[0].blob));
        out.file = { files: file.files.map(f => f.name), notes: file.notes, names: fileJson.features.map(f => f.properties.name) };
        const built = await E.exportLayer(entry('Test module tiles'), { ...options, name: 'module' });
        out.module = { files: built.files.map(f => f.name), centre: await pixel(built.files[0].blob, size.width / 2, size.height / 2), calls: moduleCalls.length, size: moduleCalls[0] && moduleCalls[0][2] };
        const builder = await E.exportLayer(entry('Test per-tile builder'), { ...options, name: 'builder' });
        out.builder = {
            files: builder.files.map(f => f.name), centre: await pixel(builder.files[0].blob, size.width / 2, size.height / 2),
            calls: builderCalls.length, mode: builderCalls[0] && builderCalls[0][0], size: builderCalls[0] && builderCalls[0][1], crs: builderCalls[0] && builderCalls[0][2]
        };

        // An elevation source, as the catalogue offers it.
        const dem = { id: 'detectlab-dem', provider: 'aws-terrarium', label: 'Test DEM', encoding: 'terrarium', tileSize: 256, minzoom: 0, maxzoom: demMaxZoom, attribution: 'Test DEM © Example', missingKey: false, tiles: [`${origin}/dem/{z}/{x}/{y}.png`] };
        const demEntry = { key: 'elevation:test', title: 'Test DEM', group: 'elevation', groupTitle: '', branch: 'elevation', format: 'dem', route: 'elevation', reason: null, detail: '', attribution: dem.attribution, bounds: null, source: { elevation: dem, route: { route: 'elevation', format: 'dem', via: 'tiles' } } };
        const demOut = await E.exportLayer(demEntry, { ...options, name: 'dem' });
        const demBytes = new Uint8Array(await demOut.files[0].blob.arrayBuffer());
        out.dem = { files: demOut.files.map(f => f.name), type: demOut.files[0].blob.type, notes: demOut.notes.map(n => n.key), length: demBytes.length, magic: Array.from(demBytes.subarray(0, 4)) };

        // The real Finnish module, through the registry.
        const F = window.FinlandLayers;
        const rows = catalog.entries.filter(e => e.source.def && e.source.def.query && e.source.def.query.module === 'FinlandLayers');
        const aland = catalog.entries.filter(e => e.source.def && e.source.def.tileBuilder && e.source.def.tileBuilder.module === 'FinlandLayers');
        const bbox = [24.9, 60.1, 25, 60.2];
        out.finland = {
            module: !!F,
            wfs: rows.length,
            routes: rows.map(e => [e.format, e.route, e.source.route.via]).filter((v, i, a) => a.findIndex(w => w.join() === v.join()) === i),
            urls: rows.slice(0, 3).map(e => [reg.vectorUrlAt(e.source.def, bbox, {}), reg.vectorUrlAt(e.source.def, bbox, { proxy: true })]),
            expected: rows.slice(0, 3).map(e => [F.urlBuilders.wfsUrl(F.CONFIG.byId(e.source.def.ui.configId), bbox, false), F.urlBuilders.wfsUrl(F.CONFIG.byId(e.source.def.ui.configId), bbox, true)]),
            aland: aland.map(e => [e.source.def.id, e.route, e.source.route.via, reg.moduleTileUrlAt(e.source.def, 12, 2200, 1100, {})]),
            alandExpected: aland.map(e => F.urlBuilders.alandTileUrl(F.CONFIG.byId(e.source.def.ui.configId), reg.tileBounds3857At(12, 2200, 1100), 256))
        };
        return out;
    }, crossHost, DEM_MAX_ZOOM);

    const sameWorld = (a, b) => a.length === 6 && b.length === 6 && a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(b[i])));
    const sameCoords = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 1e-9 && Math.abs(p[1] - b[i][1]) < 1e-9);
    const noteKeys = result => result.notes.map(note => note.key);
    const hostOfUrl = url => { const m = /^https?:\/\/([^/?#]+)/i.exec(String(url || '')); return m ? m[1].toLowerCase() : ''; };
    console.log('       catalogue:', JSON.stringify(layerRun.counts), JSON.stringify(layerRun.registry.byVia));
    check(layerRun.modules.danish && layerRun.modules.asig && layerRun.modules.finland && layerRun.modules.tm35 && layerRun.modules.finnishModule && layerRun.modules.lidar.length === 0,
        `the registry's configs and the country modules are loaded${layerRun.modules.lidar.length ? ' (missing ' + layerRun.modules.lidar.join(', ') + ')' : ''}`);
    check(layerRun.registry.listed === layerRun.registry.total - 1 - layerRun.registry.live,
        `every registry row but the runtime-overlay placeholder is listed (${layerRun.registry.listed} of ${layerRun.registry.total}, ${layerRun.registry.live} of them the live map's own rows)`);
    check(JSON.stringify(layerRun.noRoute) === JSON.stringify([
        ['elevation:maptiler', 'key'], ['registry:finland.hkp-rajat', 'module'], ['registry:finland.hkp-tunnukset', 'module'],
        ['registry:finland.maastokartta', 'module'], ['registry:finland.mml-hillshade', 'module'], ['registry:sat.corona-60s', 'product']
    ]), `the rows without an off-map route are only the module-drawn ones and the one-product service: ${JSON.stringify(layerRun.noRoute)}`);
    check(layerRun.problems.length === 0, 'no kind of layer and no elevation encoding is left unreadable');
    check(JSON.stringify(layerRun.live) === JSON.stringify([
        ['Test base', 'raster', 'live'], ['Test label', 'vector', 'live'], ['Test line', 'vector', 'live'], ['Test marker', 'vector', 'live'],
        ['Test overlay (blocked)', 'image', 'live'], ['Test overlay (readable)', 'image', 'live']
    ]), `the live map's layers are listed, whatever they are made of: ${JSON.stringify(layerRun.live)}`);
    check(layerRun.elevation.length >= 4 && layerRun.elevation.every(([, route, reason]) => route === 'elevation' || reason === 'key'),
        `the elevation sources are listed (${layerRun.elevation.length})`);
    check(['query', 'module', 'file', 'dl3d'].every(key => layerRun.registry.byVia[key] === layerRun.registry.expected[key]) && layerRun.registry.byVia.tiles >= 140,
        `tile templates, bbox queries, GeoJSON files, module-built tiles and per-tile builders, as the registry declares them: ${JSON.stringify(layerRun.registry.byVia)}`);
    check(layerRun.registry.lidar.length === 8 && layerRun.registry.lidar.every(([, route, via, url, kind, proxy]) => route === 'registry' && via === (kind === 'bbox' && proxy !== 'always' ? 'dl3d' : 'tiles') && !!url),
        `the eight LiDAR rows are read through their modules: ${layerRun.registry.lidar.map(([id, , via]) => id.replace('lidar.', '') + ' ' + via).join(', ')}`);
    const foreign = layerRun.registry.hosts.filter(([, host]) => !relayHosts.has(host));
    check(foreign.length === 0, `every upstream host of the catalogue can be relayed when the browser may not read it (${layerRun.registry.hosts.length} hosts${foreign.length ? ', not ' + JSON.stringify(foreign) : ''})`);
    check(JSON.stringify(layerRun.registry.danish) === JSON.stringify(['vector', 'registry', '/api/geo/dk-heritage?bbox=12.5,55.6,12.6,55.7&layer=fortidsminder&maxFeatures=400']),
        `the Danish WFS is queried through the same-origin service: ${JSON.stringify(layerRun.registry.danish)}`);
    // The live raster layer.
    check(JSON.stringify(layerRun.base.files) === JSON.stringify(['base.png', 'base.pgw', 'base.prj']) && layerRun.base.notes.length === 0,
        `a tile layer of the map is a picture, a world file and a .prj: ${layerRun.base.files.join(', ')}`);
    check(sameColor(layerRun.base.centre.rgba, layerRun.base.expectedCentre) && sameColor(layerRun.base.corner.rgba, layerRun.base.expectedCorner),
        `and the picture is the tiles under the view (${layerRun.base.centre.rgba.slice(0, 3)} vs ${layerRun.base.expectedCentre}, ${layerRun.base.corner.rgba.slice(0, 3)} vs ${layerRun.base.expectedCorner})`);
    check(sameWorld(layerRun.base.world, layerRun.base.expected) && /^PROJCS/.test(layerRun.base.prj), 'its world file is the view footprint in EPSG:3857');
    // The live vector layers.
    check(JSON.stringify(layerRun.line.files) === JSON.stringify(['line.geojson']) && layerRun.line.type === 'FeatureCollection' && layerRun.line.count === 1
        && layerRun.line.geometry === 'LineString' && sameCoords(layerRun.line.coordinates, layerRun.line.expected) && layerRun.line.metadata.featureCount === 1,
        'a line of the map is GeoJSON with its own coordinates');
    check(layerRun.marker.count === 1 && layerRun.marker.geometry === 'Point' && sameCoords([layerRun.marker.coordinates], [layerRun.marker.expected]), 'and so is a marker');
    // The live image overlay.
    check(JSON.stringify(layerRun.overlay.files) === JSON.stringify(['overlay.png', 'overlay.pgw', 'overlay.prj'])
        && layerRun.overlay.picture.width === 32 && layerRun.overlay.picture.height === 32 && sameColor(layerRun.overlay.picture.rgba, [0, 200, 0]),
        'an image overlay is its own picture, untouched');
    check(sameWorld(layerRun.overlay.world, layerRun.overlay.expected), 'georeferenced by its corners');
    check(layerRun.errors.blocked === 'The picture is no longer available.', `an overlay the page may not read fails with a reason: ${layerRun.errors.blocked}`);
    // The registry routes.
    check(JSON.stringify(layerRun.raster.files) === JSON.stringify(['raster.png', 'raster.pgw', 'raster.prj']) && sameColor(layerRun.raster.centre.rgba, layerRun.base.expectedCentre),
        'a registry tile template is read without the layer being on the map');
    check(JSON.stringify(layerRun.wfs.files) === JSON.stringify(['wfs.geojson']) && JSON.stringify(layerRun.wfs.names) === JSON.stringify(['alpha']) && layerRun.wfs.total === 2
        && JSON.stringify(noteKeys(layerRun.wfs)) === JSON.stringify(['clipped', 'capped']),
        `a registry bbox query is clipped to the view and says when the service capped it: ${JSON.stringify(layerRun.wfs.names)}, ${JSON.stringify(noteKeys(layerRun.wfs))}`);
    check(JSON.stringify(layerRun.file.names) === JSON.stringify(['alpha', 'beta']) && JSON.stringify(noteKeys(layerRun.file)) === JSON.stringify(['clipped']),
        `a registry GeoJSON file is clipped to the view: ${JSON.stringify(layerRun.file.names)}`);
    check(JSON.stringify(layerRun.module.files) === JSON.stringify(['module.png', 'module.pgw', 'module.prj']) && sameColor(layerRun.module.centre.rgba, layerRun.base.expectedCentre)
        && layerRun.module.calls > 0 && layerRun.module.size === 256,
        'a registry row whose module builds the tile URL is read through that module');
    check(JSON.stringify(layerRun.builder.files) === JSON.stringify(['builder.png', 'builder.pgw', 'builder.prj']) && sameColor(layerRun.builder.centre.rgba, layerRun.base.expectedCentre)
        && layerRun.builder.calls > 0 && layerRun.builder.mode === 'test' && layerRun.builder.size === 256 && layerRun.builder.crs === 'EPSG:3857',
        'and so is a row whose module builds every tile URL from the tile\'s bbox and the selected mode');
    check(JSON.stringify(layerRun.dem.files) === JSON.stringify(['dem.tif']) && layerRun.dem.type === 'image/tiff' && layerRun.dem.length >= 640 * 400 * 4
        && JSON.stringify(layerRun.dem.magic) === JSON.stringify([0x49, 0x49, 0x2a, 0]),
        `an elevation source is a float32 GeoTIFF (${layerRun.dem.length} bytes, notes ${JSON.stringify(layerRun.dem.notes)})`);
    // The real Finnish module.
    check(layerRun.finland.module && layerRun.finland.wfs === 20 && JSON.stringify(layerRun.finland.routes) === JSON.stringify([['vector', 'registry', 'query']])
        && JSON.stringify(layerRun.finland.urls) === JSON.stringify(layerRun.finland.expected),
        'the twenty Finnish WFS rows are queried with the module\'s own URL builder, direct and proxied');
    check(layerRun.finland.aland.length === 4 && layerRun.finland.aland.every(([, route, via]) => route === 'registry' && via === 'module')
        && JSON.stringify(layerRun.finland.aland.map(row => row[3])) === JSON.stringify(layerRun.finland.alandExpected)
        && layerRun.finland.aland.every(row => /^https:\/\/kartor\.regeringen\.ax\/.+\/export\?bbox=/.test(row[3])),
        'and the four Åland rows are read through the module\'s tile builder');

    // ── the Layers panel ──────────────────────────────────────────────────
    /* Switched on, but drawing nothing in the view: elsewhere (a marker, a
     * bounded tile layer), below the zoom its tiles start at, or a line that
     * only crosses the view. */
    await page.evaluate(() => {
        const { map } = window.__probe;
        const c = map.getCenter();
        const icon = L.divIcon({ className: '', iconSize: [12, 12], iconAnchor: [6, 6], html: '<div style="width:12px;height:12px;background:#0000ff"></div>' });
        const tiles = (name, options) => L.tileLayer('/layer/{z}/{x}/{y}.png', Object.assign({ maxZoom: 18, name }, options)).addTo(map);
        window.__extra = {
            nearTiles: tiles('Near tiles', { bounds: L.latLngBounds([c.lat - 0.01, c.lng - 0.01], [c.lat + 0.01, c.lng + 0.01]) }),
            farTiles: tiles('Far tiles', { bounds: L.latLngBounds([c.lat + 5, c.lng + 5], [c.lat + 6, c.lng + 6]) }),
            deepTiles: tiles('Deep tiles', { minZoom: 14 }),
            farMarker: L.marker([c.lat + 5, c.lng + 5], { name: 'Far marker', icon }).addTo(map),
            crossing: L.polyline([[c.lat - 0.01, c.lng - 0.02], [c.lat + 3, c.lng + 3]], { name: 'Crossing line', color: '#ff8800', weight: 3 }).addTo(map)
        };
    });
    const rowTitles = () => page.evaluate(() => [...document.querySelectorAll('#terrainSheet .ts-export .ts-layer-title')].map(el => el.textContent).sort());
    await page.click('#terrainSheet .ts-export [data-action=layers]');
    const panel = await page.evaluate(() => {
        const section = document.querySelector('#terrainSheet .ts-export');
        const box = section.querySelector('.ts-layers');
        const rows = [...box.querySelectorAll('.ts-layer')];
        return {
            hidden: box.hidden,
            display: getComputedStyle(box).display,
            expanded: section.querySelector('[data-action=layers]').getAttribute('aria-expanded'),
            legends: [...box.querySelectorAll('legend')].map(el => el.textContent),
            rows: rows.length,
            disabled: rows.filter(row => row.querySelector('input').disabled).length,
            reasons: [...new Set([...box.querySelectorAll('.ts-layer-why')].map(el => el.textContent))].sort(),
            go: section.querySelector('[data-action=layers-download]').textContent,
            goDisabled: section.querySelector('[data-action=layers-download]').disabled
        };
    });
    const inViewTitles = [...layerRun.live.map(([title]) => title), 'Near tiles', 'Crossing line'].sort();
    check(panel.hidden === false && panel.display !== 'none' && panel.expanded === 'true', 'the Layers button opens the panel');
    check(JSON.stringify(panel.legends) === JSON.stringify([`In the view (${inViewTitles.length})`]),
        `the list is one group, the layers that are switched on and in the view: ${panel.legends.join(', ')}`);
    check(panel.rows === inViewTitles.length && JSON.stringify(await rowTitles()) === JSON.stringify(inViewTitles),
        `nothing else is offered: ${(await rowTitles()).join(', ')}`);
    check(panel.disabled === 0 && panel.reasons.length === 0, 'and every row of the view can be exported');
    check(panel.go === 'Download selected (0)' && panel.goDisabled, 'nothing is selected yet');
    /* The list follows the view: what leaves it goes, what enters it comes. */
    await page.evaluate(center => window.__probe.map.setView([center.lat + 5, center.lon + 5], center.zoom, { animate: false }), CENTER);
    await new Promise(resolve => setTimeout(resolve, 400));
    const moved = await rowTitles();
    check(JSON.stringify(moved) === JSON.stringify(['Far marker', 'Far tiles', 'Test base']),
        `moving the map rebuilds the list: ${moved.join(', ')}`);
    await page.evaluate(center => window.__probe.map.setView([center.lat, center.lon], center.zoom, { animate: false }), CENTER);
    await new Promise(resolve => setTimeout(resolve, 400));
    check(JSON.stringify(await rowTitles()) === JSON.stringify(inViewTitles), 'and moving back restores it');

    await page.type('#terrainSheet .ts-export .ts-layers-filter', 'Test line');
    const filtered = await page.evaluate(() => [...document.querySelectorAll('#terrainSheet .ts-export .ts-layer')].map(row => row.querySelector('.ts-layer-title').textContent));
    check(JSON.stringify(filtered) === JSON.stringify(['Test line']), 'the filter narrows the list to the matching layer');
    await page.evaluate(() => {
        const input = document.querySelector('#terrainSheet .ts-export .ts-layers-filter');
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const pick = titles => page.evaluate(list => {
        const rows = [...document.querySelectorAll('#terrainSheet .ts-export .ts-layer')];
        list.forEach(title => rows.find(row => row.querySelector('.ts-layer-title').textContent === title).querySelector('input').click());
    }, titles);
    const download = async (expected, done) => {
        saved.length = 0;
        await page.evaluate(() => { window.__saveCount = 0; });
        await page.click('#terrainSheet .ts-export [data-action=layers-download]');
        if (expected) await page.waitForFunction(n => window.__saveCount >= n, { timeout: 60000 }, expected).catch(() => {});
        if (done) await page.waitForFunction(pattern => new RegExp(pattern).test(document.querySelector('#terrainSheet .ts-export-status').textContent), { timeout: 60000 }, done).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 200));
        return statusLines();
    };

    await pick(['Test base', 'Test line']);
    const zipStatus = await download(1, '^Saved .*_layers\\.zip');
    check(saved.length === 1 && /_layers\.zip$/.test(saved[0].name), `two layers are saved as one ZIP (${saved.map(f => f.name).join(', ')})`);
    if (saved.length === 1) {
        const entries = readZip(saved[0].bytes);
        const suffixes = entries.map(entry => entry.name.replace(/^.*_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}_/, '')).sort();
        check(JSON.stringify(suffixes) === JSON.stringify(['test-base.pgw', 'test-base.png', 'test-base.prj', 'test-line.geojson']),
            `the ZIP holds each layer's files: ${suffixes.join(', ')}`);
        check(entries.every(entry => (zlib.crc32(entry.bytes) >>> 0) === entry.crc), 'and every entry matches its CRC');
        const geo = JSON.parse(entries.find(entry => entry.name.endsWith('.geojson')).bytes.toString('utf8'));
        check(geo.features.length === 1 && geo.features[0].geometry.type === 'LineString' && geo.metadata.featureCount === 1, 'the vector layer in the ZIP is its GeoJSON');
        check(entries.find(entry => entry.name.endsWith('.png')).bytes.subarray(1, 4).toString('latin1') === 'PNG', 'and the raster layer is its picture');
    }
    check(zipStatus.some(([tone, text]) => tone === 'ts-ok' && /^Saved .*_layers\.zip — 4 file\(s\)$/.test(text)), `the status says what was saved: ${JSON.stringify(zipStatus)}`);

    await page.click('#terrainSheet .ts-export [data-action=layers-none]');
    await pick(['Test overlay (blocked)', 'Test line']);
    const mixed = await download(1, 'Saved ');
    check(saved.length === 1 && saved[0].name.endsWith('.geojson'), 'a layer that fails does not cost the others: the line is saved on its own');
    check(mixed.some(([tone, text]) => tone === 'ts-error' && text === 'Test overlay (blocked): The picture is no longer available.'), `and the failure is reported: ${JSON.stringify(mixed)}`);
    await page.click('#terrainSheet .ts-export [data-action=layers-none]');
    await pick(['Test overlay (blocked)']);
    const failed = await download(0, 'Nothing was saved');
    check(saved.length === 0 && failed.some(([tone, text]) => tone === 'ts-error' && text === 'Nothing was saved: every selected layer failed.'), `when every selected layer fails nothing is saved: ${JSON.stringify(failed)}`);

    const roLayers = await page.evaluate(() => {
        const real = window._currentLang;
        window._currentLang = () => 'ro';
        document.dispatchEvent(new Event('detectlab:langchange'));
        const section = document.querySelector('#terrainSheet .ts-export');
        const out = {
            button: section.querySelector('[data-action=layers]').textContent.trim(),
            legends: [...section.querySelectorAll('.ts-layers legend')].map(el => el.textContent.split(' (')[0]),
            placeholder: section.querySelector('.ts-layers-filter').placeholder,
            go: section.querySelector('[data-action=layers-download]').textContent
        };
        window._currentLang = real;
        document.dispatchEvent(new Event('detectlab:langchange'));
        out.back = section.querySelector('[data-export-label=title]').textContent;
        out.backLegends = [...section.querySelectorAll('.ts-layers legend')].map(el => el.textContent);
        return out;
    });
    check(roLayers.button === 'Straturi…' && roLayers.placeholder === 'Filtrează straturile' && roLayers.go === 'Descarcă selecția (1)',
        `the panel is translated into Romanian: ${JSON.stringify(roLayers)}`);
    check(JSON.stringify(roLayers.legends) === JSON.stringify(['În câmpul vizual']) && roLayers.back === 'Download and Snapshot'
        && JSON.stringify(roLayers.backLegends) === JSON.stringify(panel.legends),
        `its groups too, and back into English: ${JSON.stringify(roLayers)}`);
    await page.evaluate(() => document.querySelector('#terrainSheet .ts-export').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    check(await page.evaluate(() => document.querySelector('#terrainSheet .ts-export .ts-layers').hidden
        && document.querySelector('#terrainSheet .ts-export [data-action=layers]').getAttribute('aria-expanded') === 'false'), 'Escape closes the panel');

    // ── layout ────────────────────────────────────────────────────────────
    section('Layout');
    for (const width of [320, 390, 768, 1280]) {
        await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
        await new Promise(resolve => setTimeout(resolve, 400));
        const layout = await page.evaluate(() => {
            const sheet = document.getElementById('terrainSheet');
            const section = sheet.querySelector('.ts-export');
            const main = section.querySelector('.ts-split-main').getBoundingClientRect();
            const arrow = section.querySelector('.ts-split-arrow').getBoundingClientRect();
            const demButton = section.querySelector('.ts-dem').getBoundingClientRect();
            // Every control that can be on screen: the row, the open menu, the
            // busy and tilt rows, and the settings (opened for the measure).
            const settings = section.querySelector('.ts-export-settings');
            const measure = () => [...section.querySelectorAll('input, select, button')]
                .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
                .map(el => ({ name: el.dataset.action || el.dataset.snap || el.tagName.toLowerCase(), height: el.getBoundingClientRect().height }));
            const shown = measure();
            settings.open = true;
            const withSettings = measure();
            settings.open = false;
            const smallest = withSettings.reduce((a, b) => (b.height < a.height ? b : a));
            return {
                overflow: sheet.scrollWidth - sheet.clientWidth,
                rowRight: section.querySelector('.ts-export-row').getBoundingClientRect().right,
                sheetRight: sheet.getBoundingClientRect().right,
                mainW: main.width, arrowW: arrow.width, demW: demButton.width,
                shown: shown.length, controls: withSettings.length,
                minHeight: smallest.height, smallest: smallest.name
            };
        });
        check(layout.overflow <= 0, `${width}px: the sheet does not scroll sideways (${layout.overflow})`);
        check(layout.mainW > 60 && layout.arrowW >= 32 && layout.demW > 60, `${width}px: the split button and the DEM button fit (${Math.round(layout.mainW)} + ${Math.round(layout.arrowW)} + ${Math.round(layout.demW)} px)`);
        check(layout.rowRight <= layout.sheetRight + 1, `${width}px: the row stays inside the sheet (${Math.round(layout.rowRight)} ≤ ${Math.round(layout.sheetRight)})`);
        check(layout.shown >= 4 && layout.controls >= 6 && layout.minHeight >= 30,
            `${width}px: the ${layout.controls} controls, settings included, are at least 30 px tall (${layout.smallest} ${Math.round(layout.minHeight)} px)`);
    }

    check(errors.length === 0, 'no page errors: ' + errors.slice(0, 3).join(' | '));
    await browser.close();
    server.close();
    if (failures.length) {
        console.error(`\n${failures.length} check(s) failed:\n - ` + failures.join('\n - '));
        process.exit(1);
    }
    console.log('\nDownload and Snapshot in the browser: all checks passed.');
})().catch(error => {
    console.error(error);
    process.exit(1);
});
