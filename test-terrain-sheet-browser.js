'use strict';
// PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-sheet-browser.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
async function main() {
    const html = read('index.html');
    for (const asset of ['js/terrain-sheet.js?v=1', 'css/terrain-sheet.css?v=1']) {
        assert(html.includes(asset) && read('sw.js').includes(asset));
    }
    if (!process.env.PUPPETEER_MODULE_DIR) return console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
    const chromium = req('@sparticuz/chromium');
    const browser = await req('puppeteer-core').launch({executablePath: await chromium.executablePath(), args: chromium.args, headless:true});
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
        await page.setContent(`<style>${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
            body {margin:0} .map-frame {height:100vh}</style><body class="is-pwa">
            <div class="map-frame"><button id="transpTab"></button>${html.match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0]}</div>`);
        await page.evaluate(() => {
            window._dlMap = {setView() {}, setBearing() {}};
            window._dlIsPremium = () => false;
            window.DetectLabCountryDock = {isHillshadeOn: () => !!window.shaded, toggleHillshade: value => window.shaded = value};
            window.DetectLabMap3D = {
                isOpen: () => document.body.classList.contains('is-3d'),
                open: () => document.body.classList.add('is-3d'), close: () => document.body.classList.remove('is-3d'),
                getExaggeration: () => 2, setExaggeration: value => window.amount = Number(value)
            };
            window.DetectLabGlobeGate = {open: () => document.documentElement.classList.add('globe-gate-open')};
            window.openMapTutorial = () => window.guided = true;
            document.getElementById('transpTab').onclick = () => window.layerPanel = true;
        });
        await page.addScriptTag({content:read('js/terrain-sheet.js')});
        const click = name => page.click(`[data-action="${name}"]`);
        const closed = () => page.$eval('#terrainSettings', el => el.hidden);
        for (const width of [320,390,768,1280]) {
            await page.setViewport({width,height:800});
            assert(await page.$eval('#terrainSheet', el => el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom===800));
        }
        await page.setViewport({width:390,height:800});
        assert(await closed());
        await page.mouse.move(195,740);
        await page.mouse.down();
        await page.mouse.move(195,520,{steps:6});
        await page.mouse.up();
        assert(!await closed());
        assert(await page.$eval('[data-action=three]', el => el.disabled));
        await page.click('#terrainSheet input[type=checkbox]');
        assert(await page.evaluate(() => window.shaded));
        await click('fold');
        assert.strictEqual(await page.$$eval('details[open]', els => els.length),0);
        await click('fold');
        await click('layers');
        assert(await closed() && await page.evaluate(() => window.layerPanel));
        await click('guide');
        assert(await page.evaluate(() => window.guided));
        await page.evaluate(() => window._dlIsPremium = () => true);
        await click('switch');
        await click('three');
        await click('settings');
        await click('reset');
        assert.strictEqual(await page.evaluate(() => window.amount),1);
        await click('flat');
        await click('toggle');
        await page.keyboard.press('Escape');
        assert(await closed());
        await click('grip');
        await click('globe');
        assert(await page.$eval('#terrainSheet', el => !el.offsetHeight));
        assert.deepStrictEqual(errors,[]);
        console.log('PASS: terrain sheet layout, drag, folding, controls, Premium gating and globe handoff');
    } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
