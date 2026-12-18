'use strict';
/*
 * test-hillshade-basemap-browser.js
 * ───────────────────────────────────────────────────────────────────────────
 * “I deactivate all layers, basemap included, and a hillshade is still there.”
 *
 * THE DEFECT
 *   The 3D deck builds its own hillshade into the style (js/map3d-terrain.js
 *   buildStyle → m3d-hillshade) and js/visualization-modes.js style3D() kept
 *   it visible — and ticked its row — whenever the user had not touched the
 *   Hillshade row. With “Raster Basemap” off (or its source set to None, or
 *   its opacity at 0) nothing was left under it: a grey relief on an empty
 *   map was the one layer the user could not switch off by switching
 *   everything off. Unchecking that auto-ticked row was not remembered
 *   either when the country dock's hillshade was already off, so a reload
 *   brought it back.
 *
 * THE RULE
 *   The viewer's own hillshade is a tint that reads THROUGH a basemap: with
 *   no basemap it is not drawn and its row is not ticked. A hillshade the
 *   user asks for (the Hillshade row, the country dock, the basemap
 *   switcher) is the mirrored 2D overlay and is left alone; an explicit
 *   “off” is persisted even when the dock already agreed.
 *
 * Run:  PUPPETEER_MODULE_DIR=/path/to/node_modules node test-hillshade-basemap-browser.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');

async function main() {
    const html = read('index.html');
    const sw = read('sw.js');
    /* Installed PWAs keep the old script until it is re-tagged in both. */
    for (const asset of ['js/visualization-modes.js?v=10']) {
        assert(html.includes(asset) && sw.includes(asset), asset + ' is tagged in index.html and precached');
    }
    if (!process.env.PUPPETEER_MODULE_DIR) return console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    // @sparticuz/chromium only unpacks the shared libraries it bundles when it
    // believes it runs on Lambda; without them the binary will not start.
    process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
    const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
    const chromium = req('@sparticuz/chromium');
    const bin = chromium.default || chromium;      // the package is ESM: require() hands back its namespace
    const browser = await req('puppeteer-core').launch({ executablePath: await bin.executablePath(), args: bin.args, headless: true });
    try {
        const errors = [];
        async function open(opts = {}) {
            const page = await browser.newPage();
            page.on('pageerror', (e) => errors.push(e.message));
            await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
            await page.setContent(`<style>${read('css/leaflet.css')}\n${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
                body {margin:0} .map-frame {height:100vh}</style><body class="is-pwa">
                <div class="map-frame"><button id="transpTab"></button>${html.match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0]}</div>`);
            for (const script of ['leaflet', 'map3d-mirror']) await page.addScriptTag({ content: read('js/' + script + '.js') });
            await page.evaluate((dockDisabled) => {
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
                /* The country dock: its own state, and every call the sheet
                 * makes on it, so “was the decision persisted?” is answerable. */
                window.__dockCalls = [];
                window.__dockDisabled = dockDisabled;      // what the dock read from its stored flag
                window.DetectLabCountryDock = {
                    isHillshadeOn: () => !!window.shaded,
                    hillshadeDisabled: () => window.__dockDisabled,
                    toggleHillshade: (value, opts) => { window.__dockCalls.push({ value: !!value, opts }); window.shaded = !!value; }
                };
                /* A stand-in for the 3D deck: the layers style3D() talks to,
                 * and the layout calls it makes (a real MapLibre map treats
                 * every setLayoutProperty as a style change). */
                window.__deck = {
                    layers: { 'm3d-background': {}, 'm3d-hillshade': {}, 'base.imagery': {} },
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
            }, !!opts.dockDisabled);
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
        const shade = (page) => page.$eval('.vm-mode[data-mode=shade] .vm-line input[type=checkbox]', (el) => el.checked);
        /* MapLibre's default: a layer whose visibility was never set is drawn. */
        const visibility = (page, id = 'm3d-hillshade') => page.evaluate((layer) => window.__deck.layers[layer].visibility ?? 'visible', id);
        const setRow = async (page, mode, on) => {
            const isOn = await page.$eval(`.vm-mode[data-mode=${mode}] .vm-line input[type=checkbox]`, (el) => el.checked);
            if (isOn !== on) await page.click(`.vm-mode[data-mode=${mode}] .vm-line input[type=checkbox]`);
        };
        const deckSync = (page) => page.evaluate(() => { DetectLabVisualization.sync(); window.__style(); });

        /* ── 1. the default, with a basemap: unchanged ─────────────────────── */
        let page = await open();
        await page.evaluate(() => { window.__3d = true; });
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'visible', 'the viewer starts with its hillshade over the basemap');
        assert(await shade(page), 'and its row shows it');
        const calls = await page.evaluate(() => window.__deck.layoutCalls.length);
        await deckSync(page);
        await deckSync(page);
        assert.strictEqual(await page.evaluate(() => window.__deck.layoutCalls.length), calls,
            'a deck pass that changes nothing does not touch the layout (every set is a style change)');

        /* ── 2. basemap off: nothing may be left on the map ───────────────── */
        await setRow(page, 'base', false);
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'none', 'no basemap, no hillshade');
        assert(!await shade(page), 'the row is not ticked for a layer that is not drawn');
        assert(await page.$eval('#vm-opt-shade', (el) => el.hidden), 'and its options section goes with it');
        await page.evaluate(() => DetectLabVisualization.sync());
        assert(!await shade(page), 'and a later sync does not tick it back');
        assert.strictEqual(await page.evaluate(() => window.__dockCalls.length), 0,
            'the sheet did not touch the country dock: the user switched nothing');

        /* ── 3. back on, and the other ways a basemap can be absent ────────── */
        await setRow(page, 'base', true);
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'visible', 'the basemap brings the relief back');
        assert(await shade(page));
        await page.evaluate(() => { DetectLabVisualization.settings.base.source = 'none'; window.__style(); });
        assert.strictEqual(await visibility(page), 'none', 'source “None” is no basemap either');
        assert(!await shade(page));
        await page.evaluate(() => { DetectLabVisualization.settings.base.source = 'imagery'; });
        await page.$eval('.vm-mode[data-mode=base] .vm-line input[type=range]', (el) => {
            el.value = '0';
            el.dispatchEvent(new Event('input'));
        });
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'none', 'a basemap at 0% is no basemap either');
        await page.$eval('.vm-mode[data-mode=base] .vm-line input[type=range]', (el) => {
            el.value = '100';
            el.dispatchEvent(new Event('input'));
        });
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'visible');

        /* ── 4. the service hillshade follows the same rule ────────────────── */
        await page.evaluate(() => { window.__deck.layers['m3d-hillshade-service'] = {}; window.__style(); });
        assert.strictEqual(await visibility(page, 'm3d-hillshade-service'), 'visible');
        await setRow(page, 'base', false);
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page, 'm3d-hillshade-service'), 'none', 'Esri World Hillshade: no basemap, no relief');
        assert.strictEqual(await visibility(page), 'none');
        await page.close();

        /* ── 5. a hillshade the user asks for is left alone ────────────────── */
        page = await open();
        await page.evaluate(() => { window.__3d = true; });
        await deckSync(page);
        await setRow(page, 'base', false);
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'none');
        await setRow(page, 'shade', true);
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'none', 'the user’s hillshade is the mirrored 2D overlay, never a second native one');
        assert(await page.evaluate(() => {
            let found = false;
            _dlMap.eachLayer((layer) => { if (layer.options.pane === 'dl-viz-shade') found = true; });
            return found;
        }), 'the 2D overlay exists for the mirror to drape');
        assert(await shade(page) && await page.evaluate(() => !!window.shaded), 'and both the row and the dock say so');
        await setRow(page, 'shade', false);
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'none', 'off again: nothing on the empty map');
        await page.close();

        /* ── 6. the country dock's hillshade is the user's too ─────────────── */
        page = await open();
        await page.evaluate(() => { window.__3d = true; window.shaded = true; });
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'none', 'no native hillshade beside the dock’s own');
        assert(await shade(page), 'the row follows the dock');
        await page.close();

        /* ── 7. an explicit “off” is remembered, even when the dock agrees ─── */
        page = await open();
        await page.evaluate(() => { window.__3d = true; });
        await deckSync(page);
        assert(await shade(page), 'the viewer ticked the row by itself');
        assert.strictEqual(await page.evaluate(() => window.__dockCalls.length), 0);
        await setRow(page, 'shade', false);
        assert.deepStrictEqual(await page.evaluate(() => window.__dockCalls), [{ value: false, opts: { fromSheet: true, persist: true } }],
            'unticking the viewer’s own tick is persisted — the dock already said “off”, so nothing was written before');
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'none');
        await page.close();

        /* ── 8. …and a reload keeps it off (dock flag “0” → shadeChanged) ─── */
        page = await open({ dockDisabled: true });
        await page.evaluate(() => { window.__3d = true; });
        await deckSync(page);
        assert.strictEqual(await visibility(page), 'none', 'after a reload the hillshade stays off');
        assert(!await shade(page), 'and its row stays unticked');
        await setRow(page, 'base', false);
        await page.evaluate(() => window.__style());
        assert.strictEqual(await visibility(page), 'none');
        await page.close();

        assert.deepStrictEqual(errors, []);
        console.log('PASS: the 3D hillshade needs a basemap; explicit choices and persistence hold');
    } finally { await browser.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
