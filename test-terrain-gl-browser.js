'use strict';
/*
 * test-terrain-gl-browser.js
 * ──────────────────────────
 * The terrain layers are drawn by MapLibre itself, as Iconem's terrain-viewer
 * draws them (js/terrain-gl.js): on a hidden host glued to the 2D Leaflet map
 * and on the 3D map. This drives the real sheet against a synthetic DEM:
 *
 *   · the host follows the Leaflet map (zoom − 1, centre, size), frame by
 *     frame under a fluid zoom, and through a CSS zoom animation;
 *   · Hillshade is a native `hillshade` layer over a `raster-dem` source, with
 *     no canvas tiles and no kernel jobs, and a zoom asks for one level of DEM;
 *   · Elevation Hypso is a native `color-relief` under the hillshade, with the
 *     DEM floor transparent;
 *   · Terrain Analysis is a raster layer over the tiles the kernels draw;
 *   · Lighting Effects are the live GL layers;
 *   · the same layers move to the 3D map and back.
 *
 * Run:  PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-gl-browser.js
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

async function main() {
    const html = read('index.html');
    const sw = read('sw.js');
    for (const asset of ['js/lidar-hillshade.js?v=4', 'js/terrain-gl.js?v=20261227-mobile-viz-area', 'js/terrain-tiles.js?v=13', 'js/visualization-modes.js?v=20261227-mobile-viz-area']) {
        assert(html.includes(asset) && sw.includes(asset), asset + ' is tagged in index.html and precached');
    }
    if (!process.env.PUPPETEER_MODULE_DIR) return console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
    const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
    const chromium = req('@sparticuz/chromium');
    const bin = chromium.default || chromium;
    const browser = await req('puppeteer-core').launch({ executablePath: await bin.executablePath(), args: bin.args, headless: true });

    /* A real origin: MapLibre loads its worker from a URL. Only the harness
     * page and the repository's own files are served. */
    const harness = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/css/maplibre-gl.css">
        <style>${read('css/leaflet.css')}\n${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
        body {margin:0} .map-frame {height:100vh}</style><body class="is-pwa">
        <div class="map-frame"><div id="vizPanel" style="position:fixed;top:0;right:0;width:272px;max-height:100vh;overflow:auto;z-index:20000"></div><button id="transpTab"></button>${html.match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0]}</div>`;
    const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
    const server = http.createServer((request, response) => {
        const url = decodeURIComponent(request.url.split('?')[0]);
        if (url === '/__harness') {
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            return response.end(harness);
        }
        const file = path.normalize(path.join(root, url));
        if (!file.startsWith(root + path.sep)) { response.writeHead(403); return response.end(); }
        fs.readFile(file, (error, body) => {
            if (error) { response.writeHead(404); return response.end(); }
            response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
            response.end(body);
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    try {
        const errors = [];
        const page = await browser.newPage();
        page.on('pageerror', (e) => errors.push(e.message));
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
        await page.setViewport({ width: 900, height: 800 });
        await page.goto(origin + '/__harness');
        for (const script of ['leaflet', 'map3d-mirror', 'map3d-live-lighting', 'map-rotate']) await page.addScriptTag({ content: read('js/' + script + '.js') });
        await page.evaluate(() => {
            localStorage.clear();
            const host = document.createElement('div');
            host.style.cssText = 'width:256px;height:256px;position:absolute;top:0;left:0';
            document.body.append(host);
            window._dlMap = L.map(host, { zoomControl: false, attributionControl: false, zoomSnap: 0, rotate: true }).setView([0, 0], 12);
            _dlMap.createPane('pane_satellite');
            /* A 64 px ridge, 2000 m at the crest (x % 64 = 0), 32 m per pixel,
             * as Terrarium RGB — and a 64 px block of nodata in the corner of
             * every tile. No external requests. The view is centred on the
             * corner of four tiles, so tile x % 64 = screen x % 64. */
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            const ctx = tile.getContext('2d');
            for (let x = 0; x < 256; x++) {
                const height = 2000 - 32 * Math.min(x % 64, 64 - x % 64);
                ctx.fillStyle = `rgb(${128 + (height >> 8)},${height % 256},0)`;
                ctx.fillRect(x, 0, 1, 256);
            }
            ctx.clearRect(0, 0, 64, 64);
            const url = tile.toDataURL();
            window.DetectLabLayers = {
                TERRAIN_PROVIDERS: {},
                terrainSource: () => ({ provider: 'stub', label: 'Stub DEM', tiles: [url], minzoom: 0, maxzoom: 15, tileSize: 256, encoding: 'terrarium' })
            };
            window._dlIsPremium = () => false;
            window.__three = null;
            window.DetectLabMap3D = {
                isOpen: () => !!window.__three,
                open: () => (window.__three = true),
                close: () => (window.__three = null),
                getMap: () => window.__threeMap || null,
                loadMapLibre: () => new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = '/js/maplibre-gl.js';
                    script.onload = () => resolve(window.maplibregl);
                    script.onerror = () => reject(Error('MapLibre did not load'));
                    document.head.append(script);
                }),
                syncLayers: () => { window.__syncs = (window.__syncs || 0) + 1; },
                applyLighting: () => true,
                getExaggeration: () => 2,
                setExaggeration: () => {}
            };
            window.DetectLabGlobeGate = { open: () => {} };
            window.openMapTutorial = () => {};
            document.getElementById('transpTab').onclick = () => {};
        });
        for (const script of ['vendor/lerc-3.min', 'terrain-global', 'terrain-reference', 'terrain-kernels', 'vendor/tz-lookup',
            'terrain-ramps-library', 'terrain-ramps', 'terrain-options', 'terrain-tiles', 'terrain-gl', 'visualization-modes',
            'terrain-export', 'terrain-export-ui', 'terrain-sheet']) {
            await page.addScriptTag({ content: read('js/' + script + '.js') });
        }
        await page.waitForFunction(() => window.DLTerrainGL && DLTerrainGL.isEnabled(), { timeout: 30000 });
        await page.evaluate(async () => { window.__stack = await DLTerrainGL.enable(_dlMap); });
        const idle = () => page.evaluate(() => new Promise((resolve) => {
            const map = __stack.map;
            if (map.loaded() && map.areTilesLoaded()) return resolve();
            map.once('idle', () => resolve());
            setTimeout(resolve, 8000);
        }));
        /* The sheet is closed in the harness: its rows are ticked in place. */
        const tick = (selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
        const row = (mode, on) => page.evaluate(([id, wanted]) => {
            const box = document.querySelector(`[data-mode=${id}] .vm-line input[type=checkbox]`);
            if (box.checked !== wanted) box.click();
        }, [mode, on]);
        /* The host canvas as pixels: redrawn and read in one task. */
        const pixels = (points) => page.evaluate((pts) => {
            const map = __stack.map;
            map.redraw();
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(map.getCanvas(), 0, 0, 256, 256);
            return pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
        }, points);
        const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];

        // ── the host is glued to the Leaflet map ───────────────────────────
        const glued = await page.evaluate(() => {
            const map = __stack.map;
            const pane = document.querySelector('.dl-terrain-gl-pane');
            const c = _dlMap.getCenter();
            return {
                zoom: map.getZoom(),
                center: map.getCenter().toArray().map((v) => Math.round(v * 1e6) / 1e6),
                leaflet: [c.lng, c.lat],
                size: [map.getCanvas().clientWidth, map.getCanvas().clientHeight],
                z: getComputedStyle(pane).zIndex,
                inMapPane: pane.parentNode === _dlMap.getPane('mapPane')
            };
        });
        assert.strictEqual(glued.zoom, 11, 'Leaflet zoom 12 with 256 px tiles is MapLibre zoom 11');
        assert.deepStrictEqual(glued.center, glued.leaflet);
        assert.deepStrictEqual(glued.size, [256, 256]);
        assert.strictEqual(glued.z, '400', 'the host sits where the terrain panes were');
        assert(glued.inMapPane, 'inside the map pane, so markers and every pane above 400 stay above it');

        // ── rotation: the map pane turns the host with it, the host stays north-up ──
        const turned = await page.evaluate(async () => {
            _dlMap.setBearing(30);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return { pane: _dlMap.getPane('mapPane').style.transform, bearing: __stack.map.getBearing(), zoom: __stack.map.getZoom() };
        });
        assert(/rotate\(30deg\)/.test(turned.pane), 'Leaflet turns its map pane: ' + turned.pane);
        assert.strictEqual(turned.bearing, 0, 'the host is north-up: the turn of the pane is the only one');
        assert.strictEqual(turned.zoom, 11);
        await page.evaluate(() => _dlMap.setBearing(0));

        // ── Hillshade: a native layer, no canvas tiles ─────────────────────
        await tick('[data-mode=shade] .vm-line input[type=checkbox]');
        await page.waitForFunction(() => __stack.map.getLayer('dl-gl-shade'));
        await idle();
        const shaded = await page.evaluate(() => {
            const map = __stack.map;
            const layer = map.getLayer('dl-gl-shade');
            return {
                type: layer.type,
                source: layer.source,
                sourceType: map.getSource(layer.source).type,
                tiles: map.getSource(layer.source).tiles,
                encoding: map.getSource(layer.source).encoding,
                order: map.getLayersOrder(),
                panes: ['dl-viz-shade'].map((pane) => !!_dlMap.getPane(pane)),
                method: map.getPaintProperty('dl-gl-shade', 'hillshade-method'),
                anchor: map.getPaintProperty('dl-gl-shade', 'hillshade-illumination-anchor')
            };
        });
        assert.strictEqual(shaded.type, 'hillshade');
        assert.strictEqual(shaded.sourceType, 'raster-dem');
        assert.deepStrictEqual(shaded.tiles, ['dl-dem://configured/{z}/{x}/{y}']);
        assert.strictEqual(shaded.encoding, 'terrarium');
        assert.strictEqual(shaded.method, 'combined');
        assert.strictEqual(shaded.anchor, 'map');
        assert.deepStrictEqual(shaded.panes, [false], 'nothing is drawn by a Leaflet pane');
        assert.deepStrictEqual(shaded.order, ['dl-gl-bg', 'dl-gl-shade']);
        /* x=112 (48 px east of a crest, rising to the east): the west face.
         * x=144 (16 px east of a crest, falling to the east): the east face.
         * (160,160) is inside the nodata block. */
        const ridge = await pixels([[144, 100], [112, 100], [160, 160]]);
        assert(lum(ridge[0]) < 30 && lum(ridge[1]) > 80 && ridge[1][3] > 150,
            'the west face is lit, the east face is in shadow: ' + JSON.stringify(ridge));
        assert.strictEqual(ridge[2][3], 0, 'nodata is not painted');

        // ── a fluid zoom: the host follows every frame, the DEM is asked for once ──
        const zoomed = await page.evaluate(async () => {
            const map = __stack.map;
            const asked = [];
            const source = map.getSource('dl-gl-dem');
            const load = source.loadTile.bind(source);
            source.loadTile = function (tile, callback) {
                asked.push(tile.tileID.canonical.z);
                return load(tile, callback);
            };
            const seen = [];
            for (let i = 1; i <= 12; i++) {
                const z = 12 + i / 12;
                _dlMap._move(_dlMap.getCenter(), z, { pinch: true }, true);
                seen.push(Math.round(map.getZoom() * 1e4) / 1e4);
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
            source.loadTile = load;
            return { seen, levels: Array.from(new Set(asked)).sort(), asked: asked.length };
        });
        assert.deepStrictEqual(zoomed.seen, Array.from({ length: 12 }, (_, i) => Math.round((11 + (i + 1) / 12) * 1e4) / 1e4),
            'every frame of the zoom is the host\'s zoom, minus one');
        assert.deepStrictEqual(zoomed.levels, [13], 'one level of DEM for a whole zoom: nothing is redrawn per frame');
        assert(zoomed.asked <= 24, 'and only the tiles of the view: ' + zoomed.asked);

        // ── a CSS zoom animation: glued to the panes, then drawn at the new view ──
        /* A panned map: Leaflet's map pane is translated, the host's pane is
         * moved back by the same amount, and a zoom has to scale both alike. */
        await page.evaluate(() => _dlMap.panBy([37, -23], { animate: false }));
        const during = await page.evaluate(() => new Promise((resolve) => {
            const seen = {};
            const wrap = document.querySelector('.dl-terrain-gl-pane > div');
            _dlMap.once('zoomanim', (event) => {
                const scale = _dlMap.getZoomScale(event.zoom, _dlMap._zoom);
                const from = _dlMap._pixelOrigin,
                    to = _dlMap._getNewPixelOrigin(event.center, event.zoom),
                    pos = _dlMap._getMapPanePos();
                seen.expected = [Math.round(from.x * scale - to.x + pos.x * (1 - scale)), Math.round(from.y * scale - to.y + pos.y * (1 - scale)), scale];
                seen.pos = [pos.x, pos.y];
                seen.transform = wrap.style.transform;
                seen.transition = wrap.style.transition;
                seen.hostZoom = __stack.map.getZoom();
            });
            /* Leaflet starts the animation on the next frame (js/leaflet.js
             * _tryAnimatedZoom). */
            _dlMap.setZoomAround(_dlMap.containerPointToLatLng([200, 200]), 14);
            requestAnimationFrame(() => requestAnimationFrame(() => resolve({ animating: _dlMap._animatingZoom, ...seen })));
        }));
        assert(during.animating, 'Leaflet animates the zoom');
        assert(during.pos[0] !== 0 && during.pos[1] !== 0, 'the map pane is translated: ' + JSON.stringify(during.pos));
        assert.strictEqual(during.transform, `translate3d(${during.expected[0]}px, ${during.expected[1]}px, 0px) scale(${during.expected[2]})`,
            'the host is scaled like a tile level: ' + JSON.stringify(during));
        assert(/0\.25s/.test(during.transition), 'with the same 250 ms curve');
        assert.strictEqual(during.hostZoom, 12, 'and keeps the view it has while the panes are scaled');
        await page.waitForFunction(() => !_dlMap._animatingZoom && _dlMap.getZoom() === 14, { timeout: 5000 });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const after = await page.evaluate(() => ({
            transform: document.querySelector('.dl-terrain-gl-pane > div').style.transform,
            zoom: __stack.map.getZoom()
        }));
        assert.strictEqual(after.transform, 'none', 'the transform is let go when the animation is over');
        assert.strictEqual(after.zoom, 13);
        await page.evaluate(() => _dlMap.setView([0, 0], 12, { animate: false }));

        // ── glued to the panes: the same place, a tile corner against the host ──
        /* A reference tile layer in one of Leaflet's own panes. The screen
         * position of one of its tile corners is read through the real DOM
         * transforms (so through a CSS zoom, the panes' rotation and the map
         * pane's translation), and the host has to put the same geographic
         * point in the same place through its own transforms. */
        const glue = await page.evaluate(async () => {
            const lmap = _dlMap;
            const ref = L.gridLayer({ tileSize: 256, pane: 'overlayPane', opacity: 0 });
            ref.createTile = () => {
                const c = document.createElement('canvas');
                c.width = c.height = 256;
                return c;
            };
            ref.addTo(lmap);
            await new Promise((resolve) => {
                if (Object.keys(ref._tiles).length) return resolve();
                ref.once('load', resolve);
                setTimeout(resolve, 3000);
            });
            const marker = L.marker(lmap.getCenter(), { opacity: 0, interactive: false, icon: L.divIcon({ iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(lmap);
            const pane = document.querySelector('.dl-terrain-gl-pane');
            const wrap = pane.firstElementChild;
            const matrix = (el) => {
                const t = getComputedStyle(el).transform;
                return t && t !== 'none' ? new DOMMatrix(t) : new DOMMatrix();
            };
            const apply = (el, p, offset) => {
                const o = getComputedStyle(el).transformOrigin.split(' ').map(parseFloat);
                const q = new DOMPoint(p.x - o[0], p.y - o[1]).matrixTransform(matrix(el));
                return new DOMPoint(q.x + o[0] + offset[0], q.y + o[1] + offset[1]);
            };
            const chain = (els, p) => els.reduce((acc, [el, off]) => apply(el, acc, off || [0, 0]), new DOMPoint(p[0], p[1]));
            const hostChain = [[wrap, [0, 0]], [pane, [0, 0]], [lmap._mapPane, [0, 0]]];
            const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
            const corner = () => {
                const size = lmap.getSize();
                let best = null;
                for (const tile of Object.values(ref._tiles)) {
                    const pos = tile.el._leaflet_pos;
                    if (!pos || !tile.el.isConnected) continue;
                    const level = tile.el.parentElement;
                    const p = chain([[level, [0, 0]], [level.parentElement, [0, 0]], [lmap._mapPane, [0, 0]]], [pos.x, pos.y]);
                    const d = Math.hypot(p.x - size.x / 2, p.y - size.y / 2);
                    if (!best || d < best.d) best = { d, level, container: level.parentElement, pos: [pos.x, pos.y], p };
                }
                return best;
            };
            const results = [];
            for (const c of [
                { name: 'north-up, map pane translated', bearing: 0, pan: [37, -23] },
                { name: 'turned 30 degrees', bearing: 30, pan: [0, 0] },
                { name: 'turned 30 degrees, map pane translated', bearing: 30, pan: [37, -23] }
            ]) {
                lmap.setView([0, 0], 12, { animate: false });
                lmap.setBearing(c.bearing);
                lmap.panBy(c.pan, { animate: false });
                await frame();
                await frame();
                const tp = corner();
                const ll = lmap.containerPointToLatLng([tp.p.x, tp.p.y]);
                marker.setLatLng(ll);
                await frame();
                const h0 = __stack.map.project(ll);
                const sH = chain(hostChain, [h0.x, h0.y]);
                const rest = Math.hypot(sH.x - tp.p.x, sH.y - tp.p.y);
                const during = [];
                lmap.setZoomAround(lmap.containerPointToLatLng([128, 128]), 13);
                const t0 = performance.now();
                while (performance.now() - t0 < 200) {
                    await frame();
                    if (!lmap._animatingZoom || !tp.level.isConnected) continue;
                    const sL = chain([[tp.level, [0, 0]], [tp.container, [0, 0]], [lmap._mapPane, [0, 0]]], tp.pos);
                    const h = __stack.map.project(ll);
                    const sH2 = chain(hostChain, [h.x, h.y]);
                    during.push(Math.hypot(sH2.x - sL.x, sH2.y - sL.y));
                }
                await new Promise((resolve) => {
                    const wait = () => (!lmap._animatingZoom && __stack.map.getZoom() === 12 && wrap.style.transform === 'none' ? resolve() : requestAnimationFrame(wait));
                    wait();
                });
                const icon = marker._icon;
                const sL = chain([[icon, [0, 0]], [icon.parentElement, [0, 0]], [lmap._mapPane, [0, 0]]], [0, 0]);
                const h = __stack.map.project(ll);
                const sH3 = chain(hostChain, [h.x, h.y]);
                const pos = lmap._getMapPanePos();
                results.push({ name: c.name, rest, during, after: Math.hypot(sH3.x - sL.x, sH3.y - sL.y), panePos: [pos.x, pos.y] });
            }
            lmap.removeLayer(ref);
            lmap.removeLayer(marker);
            lmap.setBearing(0);
            lmap.setView([0, 0], 12, { animate: false });
            return results;
        });
        for (const g of glue) {
            assert(g.rest <= 1, `${g.name}: at rest the host is on the tile corner (${g.rest.toFixed(2)} px)`);
            assert(g.during.length >= 2 && Math.max(...g.during) <= 1.5,
                `${g.name}: through a CSS zoom the host stays on the tile corner (${g.during.map((d) => d.toFixed(2)).join(', ')} px)`);
            assert(g.after <= 1, `${g.name}: after the zoom the host is on the marker (${g.after.toFixed(2)} px)`);
        }

        // ── Elevation Hypso: a native colour relief under the hillshade ────
        await tick('[data-mode=hypsometry] .vm-line input[type=checkbox]');
        await page.waitForFunction(() => __stack.map.getLayer('dl-gl-hypsometry'));
        await idle();
        const hypso = await page.evaluate(() => {
            const map = __stack.map;
            return {
                type: map.getLayer('dl-gl-hypsometry').type,
                source: map.getLayer('dl-gl-hypsometry').source,
                order: map.getLayersOrder(),
                color: map.getPaintProperty('dl-gl-hypsometry', 'color-relief-color'),
                opacity: map.getPaintProperty('dl-gl-hypsometry', 'color-relief-opacity'),
                pane: !!_dlMap.getPane('dl-viz-hypsometry')
            };
        });
        assert.strictEqual(hypso.type, 'color-relief');
        assert.strictEqual(hypso.source, 'dl-gl-dem', 'the same DEM as the hillshade');
        assert.deepStrictEqual(hypso.order, ['dl-gl-bg', 'dl-gl-hypsometry', 'dl-gl-shade'], 'the tint is under the hillshade');
        assert.strictEqual(hypso.opacity, 0.35);
        assert.strictEqual(hypso.color[0], 'interpolate');
        assert.deepStrictEqual(hypso.color.slice(3, 7), [-10000, 'rgba(0, 0, 0, 0)', -9999.5, hypso.color[6]], 'the DEM floor is transparent');
        assert.strictEqual(hypso.pane, false);
        const tinted = await pixels([[160, 160]]);
        assert.strictEqual(tinted[0][3], 0, 'the nodata block stays a hole in the tint');
        /* The tint itself, with the hillshade row off for a moment: 1936 m,
         * two pixels from a crest, on the terrain ramp (green → yellow → pink). */
        await row('shade', false);
        await page.waitForFunction(() => !__stack.map.getLayer('dl-gl-shade'));
        await idle();
        const plain = await pixels([[194, 100]]);
        assert(plain[0][0] > 200 && plain[0][0] > plain[0][2] + 40 && plain[0][3] > 80 && plain[0][3] < 100,
            'the crest is warm on the terrain ramp: ' + JSON.stringify(plain[0]));
        await row('shade', true);
        await page.waitForFunction(() => __stack.map.getLayer('dl-gl-shade'));

        // ── Terrain Analysis: a raster layer over the tiles the kernels draw ──
        await page.evaluate(() => {
            document.querySelector('[data-mode=analysis] .vm-line input[type=checkbox]').click();
            const slope = document.querySelector('[data-effect=slope] [data-param=enabled]');
            if (!slope.checked) slope.click();
        });
        await page.waitForFunction(() => __stack.map.getLayer('dl-gl-analysis'));
        await idle();
        const analysis = await page.evaluate(() => {
            const map = __stack.map;
            return {
                type: map.getLayer('dl-gl-analysis').type,
                tiles: map.getSource('dl-gl-analysis-src').tiles,
                fade: map.getPaintProperty('dl-gl-analysis', 'raster-fade-duration'),
                order: map.getLayersOrder(),
                pane: !!_dlMap.getPane('dl-viz-analysis')
            };
        });
        assert.strictEqual(analysis.type, 'raster');
        assert(/^dl-tile:\/\/dl-gl-analysis\/\d+\/\{z\}\/\{x\}\/\{y\}$/.test(analysis.tiles[0]), analysis.tiles[0]);
        assert.strictEqual(analysis.fade, 0, 'the viewer\'s raster layers do not cross-fade');
        assert.deepStrictEqual(analysis.order, ['dl-gl-bg', 'dl-gl-hypsometry', 'dl-gl-analysis', 'dl-gl-shade']);
        assert.strictEqual(analysis.pane, false);
        /* On its own: a 40° face is bright on the grey ramp, the crest (0°) is
         * black. The tiles come from the same kernels as the Leaflet overlays. */
        await row('shade', false);
        await row('hypsometry', false);
        await page.waitForFunction(() => __stack.map.getLayersOrder().length === 2);
        await idle();
        const slope = await pixels([[16, 100], [64, 100]]);
        assert(slope[0][0] > 150 && slope[0][3] === 255 && slope[1][0] < 60,
            'the slope layer paints the faces and leaves the crest dark: ' + JSON.stringify(slope));
        await row('hypsometry', true);
        await row('shade', true);
        await page.waitForFunction(() => __stack.map.getLayersOrder().length === 4);

        // ── the light: paint follows it, the layer is not rebuilt ──────────
        const relit = await page.evaluate(async () => {
            const before = __stack.map.getLayer('dl-gl-shade');
            const input = document.querySelector('#vm-shade [data-param=azimuth]');
            input.value = '135';
            input.dispatchEvent(new Event('change'));
            await new Promise((resolve) => setTimeout(resolve, 100));
            return {
                same: __stack.map.getLayer('dl-gl-shade') === before,
                direction: __stack.map.getPaintProperty('dl-gl-shade', 'hillshade-illumination-direction')
            };
        });
        assert(relit.same, 'the hillshade layer is kept');
        assert.strictEqual(relit.direction, 135);
        await idle();
        const flipped = await pixels([[144, 100], [112, 100]]);
        assert(lum(flipped[0]) > lum(flipped[1]) + 40, 'a south-east light lights the east face now: ' + JSON.stringify(flipped));

        // ── opacity: the row's slider is the alpha of the hillshade colours ──
        await page.evaluate(() => {
            const slider = document.querySelector('[data-mode=shade] .vm-opacity input');
            slider.value = '40';
            slider.dispatchEvent(new Event('input'));
            slider.dispatchEvent(new Event('change'));
        });
        const alpha = await page.evaluate(() => __stack.map.getPaintProperty('dl-gl-shade', 'hillshade-shadow-color'));
        assert.strictEqual(alpha, 'rgba(0, 0, 0, 0.4)');

        // ── Lighting Effects: the live GL layers ───────────────────────────
        await page.evaluate(() => {
            document.querySelector('[data-mode=lighting] .vm-line input[type=checkbox]').click();
            for (const effect of ['matcap', 'phong', 'shadow']) {
                const box = document.querySelector(`[data-effect=${effect}] [data-param=enabled]`);
                if (box && !box.checked) box.click();
            }
        });
        await page.waitForFunction(() => __stack.map.getLayer('m3d-live-shadow') && __stack.map.getLayer('m3d-live-phong'));
        await idle();
        const lit = await page.evaluate(() => ({
            order: __stack.map.getLayersOrder(),
            panes: ['dl-viz-matcap', 'dl-viz-lighting', 'dl-viz-highlights', 'dl-viz-materials'].map((pane) => !!_dlMap.getPane(pane)),
            stats: __stack.stats().live
        }));
        assert.deepStrictEqual(lit.order.slice(-4), ['dl-gl-shade', 'm3d-live-matcap', 'm3d-live-phong', 'm3d-live-shadow'],
            'matcap, phong and shadows sit above the hillshade: ' + JSON.stringify(lit.order));
        assert.deepStrictEqual(lit.panes, [false, false, false, false], 'no Leaflet pane for the light');
        assert(lit.stats && lit.stats.mounted, 'the live layers are mounted');

        // ── 3D: the same layers on the terrain map, and back ───────────────
        const three = await page.evaluate(async () => {
            const holder = document.createElement('div');
            holder.style.cssText = 'width:256px;height:256px;position:absolute;top:300px;left:0';
            document.body.append(holder);
            const map = new maplibregl.Map({
                container: holder, center: [0, 0], zoom: 12, attributionControl: false, interactive: false,
                style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#ffffff' } }] }
            });
            await new Promise((resolve) => map.once('load', resolve));
            window.__threeMap = map;
            window.__three = true;
            window.dispatchEvent(new Event('detectlab:3d-ready'));
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return {
                host: __stack.map.getLayersOrder(),
                three: map.getLayersOrder(),
                deck: DLTerrainGL.deckIds(map),
                shadeType: map.getLayer('dl-gl-shade').type,
                reliefType: map.getLayer('dl-gl-hypsometry').type
            };
        });
        assert.deepStrictEqual(three.host, ['dl-gl-bg'], 'the 2D host is emptied while 3D is open: ' + JSON.stringify(three.host));
        assert.deepStrictEqual(three.three, ['bg', 'dl-gl-hypsometry', 'dl-gl-analysis', 'dl-gl-shade'],
            'the 3D map carries the same layers: ' + JSON.stringify(three.three));
        assert.strictEqual(three.shadeType, 'hillshade');
        assert.strictEqual(three.reliefType, 'color-relief');
        assert.deepStrictEqual(three.deck.below, ['dl-gl-hypsometry', 'dl-gl-analysis', 'dl-gl-shade'], 'below the live lighting layers');
        assert.deepStrictEqual(three.deck.above, [], 'and nothing above them');
        const back = await page.evaluate(async () => {
            window.__three = null;
            window.__threeMap = null;
            window.dispatchEvent(new Event('detectlab:3d-closed'));
            await new Promise((resolve) => setTimeout(resolve, 800));
            return __stack.map.getLayersOrder();
        });
        assert.deepStrictEqual(back, ['dl-gl-bg', 'dl-gl-hypsometry', 'dl-gl-analysis', 'dl-gl-shade', 'm3d-live-matcap', 'm3d-live-phong', 'm3d-live-shadow'],
            'and back on the host when 3D closes: ' + JSON.stringify(back));

        // ── every mode off: the host is empty ──────────────────────────────
        for (const mode of ['shade', 'hypsometry', 'analysis', 'lighting']) await row(mode, false);
        await page.waitForFunction(() => __stack.map.getLayersOrder().length === 1, { timeout: 5000 });
        assert.deepStrictEqual(errors, []);
        console.log('PASS: the MapLibre terrain layers on the 2D host and on the 3D map (hillshade, colour relief, raster tiles, live lighting)');
    } finally {
        await browser.close();
        server.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
