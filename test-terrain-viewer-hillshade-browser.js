'use strict';
/*
 * test-terrain-viewer-hillshade-browser.js
 * ───────────────────────────────────────────────────────────────────────────
 * “Only the terrain-viewer's base layers and hillshade are left.”
 *
 * THE RULE (v474, entry changed 2026-12-21)
 *   The 3D deck builds no hillshade of its own, the registry has no
 *   base.hillshade, the country dock has no World-hillshade overlay and the
 *   map has no bottom-left basemap switcher. The only hillshade is the
 *   terrain sheet's Hillshade row, and it is OFF until it is ticked — or
 *   until a tint mode switches it on by itself. The row is no longer
 *   remembered: every layer starts off when the site opens, so a tick lasts
 *   for the visit, nothing is written to localStorage, and neither
 *   'dl.viz.shade' nor the old dock's flag brings it back (both keys are
 *   dropped at startup).
 *
 * Run:  PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-viewer-hillshade-browser.js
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
    /* Installed PWAs keep the old script until it is re-tagged in both. */
    for (const asset of ['js/visualization-modes.js?v=20261226-pwa-hillshade-disc', 'js/country-dock.js?v=20261224-search-country-switch']) {
        assert(html.includes(asset) && sw.includes(asset), asset + ' is tagged in index.html and precached');
    }
    /* The legacy hillshades and the switcher are gone from the sources. */
    assert(!read('js/country-dock.js').includes('hillshade'), 'the country dock has no hillshade code');
    assert(!read('js/map3d-terrain.js').includes('m3d-hillshade'), 'the 3D deck builds no hillshade layer');
    assert(!read('js/layer-registry.js').includes('base.hillshade'), 'the registry has no base.hillshade');
    assert(!html.includes('arcgis-basemap') && !read('js/map-app.js').includes('arcgisBasemapCtrl'),
        'the bottom-left basemap switcher is gone');
    if (!process.env.PUPPETEER_MODULE_DIR) return console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    // @sparticuz/chromium only unpacks the shared libraries it bundles when it
    // believes it runs on Lambda; without them the binary will not start.
    process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
    const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
    const chromium = req('@sparticuz/chromium');
    const bin = chromium.default || chromium;      // the package is ESM: require() hands back its namespace
    const browser = await req('puppeteer-core').launch({ executablePath: await bin.executablePath(), args: bin.args, headless: true });

    /* A real origin, so localStorage behaves as it does in the app (and
     * survives the “reload” cases below). Only the harness page and the
     * repository's own files are served. */
    const harness = `<!doctype html><meta charset="utf-8"><style>${read('css/leaflet.css')}\n${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
        body {margin:0} .map-frame {height:100vh}</style><body class="is-pwa">
        <div class="map-frame"><div id="vizPanel" style="position:fixed;top:0;right:0;width:272px;max-height:60vh;overflow:auto;z-index:20000"></div><button id="transpTab"></button>${html.match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0]}</div>`;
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
            response.writeHead(200, { 'content-type': url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
            response.end(body);
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    try {
        const errors = [];
        async function open(opts = {}) {
            const page = await browser.newPage();
            page.on('pageerror', (e) => errors.push(e.message));
            await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
            await page.goto(origin + '/__harness');
            for (const script of ['leaflet', 'map3d-mirror']) await page.addScriptTag({ content: read('js/' + script + '.js') });
            await page.evaluate((stored) => {
                localStorage.clear();
                for (const key of Object.keys(stored || {})) localStorage.setItem(key, stored[key]);
                const host = document.createElement('div');
                host.style.cssText = 'width:256px;height:256px;position:absolute;top:0;z-index:-1';
                document.body.append(host);
                window._dlMap = L.map(host, { zoomControl: false, attributionControl: false }).setView([0, 0], 12);
                _dlMap.createPane('pane_satellite');
                // A flat tile, so the 2D hillshade overlay has elevation to read.
                const tile = document.createElement('canvas');
                tile.width = tile.height = 256;
                const ctx = tile.getContext('2d');
                for (let x = 0; x < 256; x++) {
                    ctx.fillStyle = `rgb(128,${x},0)`;
                    ctx.fillRect(x, 0, 1, 256);
                }
                const url = tile.toDataURL();
                window.DetectLabLayers = {
                    TERRAIN_PROVIDERS: { 'aws-terrarium': { tiles: [url], minzoom: 0, maxzoom: 15 } },
                    terrainSource: () => ({ provider: 'aws-terrarium', tiles: [url], minzoom: 0, maxzoom: 15 })
                };
                window._dlIsPremium = () => true;
                /* No country dock at all: the sheet must not look for one. */
                /* A stand-in for the 3D deck: the layers style3D() talks to,
                 * and the layout calls it makes (a real MapLibre map treats
                 * every setLayoutProperty as a style change). It has no
                 * hillshade layer, as the real deck no longer has one. */
                window.__deck = {
                    layers: { 'm3d-background': {}, 'base.imagery': {} },
                    layoutCalls: [],
                    getLayer(id) { return this.layers[id] || null; },
                    getLayoutProperty(id, prop) { return this.layers[id] ? this.layers[id][prop] : undefined; },
                    setLayoutProperty(id, prop, value) {
                        (this.layers[id] = this.layers[id] || {})[prop] = value;
                        this.layoutCalls.push([id, prop, value]);
                    },
                    setPaintProperty(id, prop, value) { (this.layers[id] = this.layers[id] || {})[prop] = value; },
                    getSky() { return this.sky; },
                    setSky(sky) { this.sky = sky; }
                };
                window.__3d = false;
                window.DetectLabMap3D = {
                    isOpen: () => window.__3d,
                    open: () => { window.__3d = true; },
                    close: () => { window.__3d = false; },
                    getMap: () => window.__deck,
                    getExaggeration: () => 1,
                    setExaggeration: (value) => Number(value)
                };
                window.DetectLabGlobeGate = { open() {} };
                window.openMapTutorial = () => {};
                document.getElementById('transpTab').onclick = () => {};
            }, opts.stored || null);
            for (const script of ['vendor/lerc-3.min', 'terrain-global', 'terrain-reference', 'terrain-kernels', 'vendor/tz-lookup',
                'terrain-ramps-library', 'terrain-ramps', 'terrain-options', 'terrain-tiles', 'visualization-modes',
                'terrain-export', 'terrain-export-ui', 'terrain-sheet']) await page.addScriptTag({ content: read('js/' + script + '.js') });
            /* What applyDeck() hands style3D(): the deck's entries (the desktop
             * basemap here) and the registry config. */
            await page.evaluate(() => {
                window.__entries = [{ id: 'base.imagery', def: { base: true } }];
                window.__config = { sky: { paint: { 'fog-color': '#a8c6dd', 'fog-ground-blend': 0.5 } } };
                window.__style = () => DetectLabVisualization.style3D(window.__deck, window.__entries, window.__config);
            });
            await page.click('[data-action="toggle"]');      // the sheet starts folded
            return page;
        }
        const shadeRow = (page) => page.$eval('.vm-mode[data-mode=shade] .vm-line input[type=checkbox]', (el) => el.checked);
        const shadeLayers = (page) => page.evaluate(() => {
            let found = 0;
            _dlMap.eachLayer((layer) => { if (layer.options && layer.options.pane === 'dl-viz-shade') found += 1; });
            return found;
        });
        const stored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
        const setRow = async (page, mode, on) => {
            const isOn = await page.$eval(`.vm-mode[data-mode=${mode}] .vm-line input[type=checkbox]`, (el) => el.checked);
            if (isOn !== on) await page.click(`.vm-mode[data-mode=${mode}] .apm-toggle-switch`);
        };
        const deckSync = (page) => page.evaluate(() => { DetectLabVisualization.sync(); window.__style(); });

        /* ── 1. the default: no hillshade until it is ticked ──────────────── */
        let page = await open();
        assert(!await shadeRow(page), 'the Hillshade row starts unticked');
        assert.strictEqual(await shadeLayers(page), 0, 'and no shade overlay exists');
        assert.strictEqual(await page.evaluate(() => DetectLabVisualization.isHillshadeOn()), false);
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'nothing was remembered');
        assert.strictEqual(await page.evaluate(() => typeof window.toggleWorldHillshade), 'undefined',
            'the old global hook is gone');
        await page.evaluate(() => { window.__3d = true; });
        await deckSync(page);
        assert(!await shadeRow(page), 'opening 3D does not tick it');
        assert.strictEqual(await shadeLayers(page), 0, 'and 3D adds no hillshade of its own');
        assert.deepStrictEqual(await page.evaluate(() => Object.keys(window.__deck.layers)), ['m3d-background', 'base.imagery']);
        assert.strictEqual(await page.evaluate(() => window.__deck.layoutCalls.length), 0,
            'a deck pass never touches the visibility of a hillshade layer');

        /* ── 2. ticking the row is the only hillshade there is ────────────── */
        await setRow(page, 'shade', true);
        assert(await shadeRow(page), 'the row is ticked');
        assert.strictEqual(await shadeLayers(page), 1, 'the terrain-viewer shade overlay is on the 2D map (the mirror drapes it)');
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'a tick is not stored');
        await deckSync(page);
        assert.strictEqual(await page.evaluate(() => window.__deck.layoutCalls.length), 0,
            'the deck still gets no native hillshade beside it');
        await setRow(page, 'shade', false);
        assert.strictEqual(await shadeLayers(page), 0, 'unticking removes it');
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'and neither is an untick');
        /* All layers off, basemap included: nothing is left on the map. */
        await setRow(page, 'base', false);
        await deckSync(page);
        assert(!await shadeRow(page));
        assert.strictEqual(await shadeLayers(page), 0, 'an empty map carries no hillshade');
        await page.close();

        /* ── 3. a reload starts off, whatever was stored ──────────────────── */
        page = await open({ stored: { 'dl.viz.shade': '0' } });
        assert(!await shadeRow(page), 'a stored “off” leaves it off');
        assert.strictEqual(await shadeLayers(page), 0);
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'and the stale key is dropped');
        await page.close();
        page = await open({ stored: { 'dl.viz.shade': '1' } });
        assert(!await shadeRow(page), 'a stored “on” does not survive a reload: every layer starts off');
        assert.strictEqual(await shadeLayers(page), 0, 'and no overlay comes back with it');
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'the stale key is dropped');
        await page.close();

        /* ── 4. the old dock checkbox's flag is gone, not adopted ─────────── */
        page = await open({ stored: { detectlab_world_hillshade_v1: '1' } });
        assert(!await shadeRow(page), 'the legacy flag no longer switches the row on');
        assert.strictEqual(await shadeLayers(page), 0);
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'nothing is adopted into the row\'s key');
        assert.strictEqual(await stored(page, 'detectlab_world_hillshade_v1'), null, 'and the legacy flag is gone');
        await page.close();
        page = await open({ stored: { detectlab_world_hillshade_v1: '0' } });
        assert(!await shadeRow(page));
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null);
        assert.strictEqual(await stored(page, 'detectlab_world_hillshade_v1'), null);
        await page.close();
        page = await open({ stored: { detectlab_world_hillshade_v1: '1', 'dl.viz.shade': '0' } });
        assert(!await shadeRow(page));
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null);
        assert.strictEqual(await stored(page, 'detectlab_world_hillshade_v1'), null);
        await page.close();

        /* ── 5. a tint switches it on by itself, and that is not a decision ─ */
        page = await open();
        await setRow(page, 'hypsometry', true);
        assert(await shadeRow(page), 'Elevation Hypso needs relief, so the shade comes on');
        assert.strictEqual(await shadeLayers(page), 1);
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null, 'an automatic switch is not a decision');
        await setRow(page, 'hypsometry', false);
        assert(!await shadeRow(page), 'and it goes off again with the tint');
        assert.strictEqual(await shadeLayers(page), 0);
        await page.close();

        /* ── 6. the view presets drive the same row ───────────────────────── */
        page = await open();
        await page.evaluate(() => DetectLabVisualization.toggleHillshade(true));
        assert(await shadeRow(page) && await shadeLayers(page) === 1, 'a preset can switch the hillshade on');
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null);
        await page.evaluate(() => DetectLabVisualization.toggleHillshade(false));
        assert(!await shadeRow(page) && await shadeLayers(page) === 0, 'and off');
        assert.strictEqual(await stored(page, 'dl.viz.shade'), null);
        await page.close();

        assert.deepStrictEqual(errors, []);
        console.log('PASS: the terrain sheet\'s Hillshade row is the only hillshade — off until ticked, never restored from storage');
    } finally {
        await browser.close();
        server.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
