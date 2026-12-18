'use strict';
// PUPPETEER_MODULE_DIR=/path/to/node_modules node test-terrain-sheet-browser.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
async function main() {
    const html = read('index.html');
    for (const asset of ['js/terrain-global.js?v=1','js/terrain-reference.js?v=1','js/vendor/lerc-3.min.js?v=1','js/terrain-kernels.js?v=5','js/vendor/tz-lookup.js?v=1','js/terrain-ramps-library.js?v=1','js/terrain-ramps.js?v=1', 'js/terrain-options.js?v=7', 'js/terrain-tiles.js?v=9', 'js/visualization-modes.js?v=10', 'js/terrain-export.js?v=3', 'js/terrain-export-ui.js?v=2', 'js/terrain-sources-library.js?v=1', 'js/terrain-sources.js?v=1', 'js/terrain-sources-ui.js?v=2', 'js/terrain-sheet.js?v=7', 'css/terrain-sheet.css?v=6']) {
        assert(html.includes(asset) && read('sw.js').includes(asset));
    }
    if (!process.env.PUPPETEER_MODULE_DIR) return console.log('Set PUPPETEER_MODULE_DIR for browser checks');
    // @sparticuz/chromium only unpacks the shared libraries it bundles when it
    // believes it runs on Lambda; without them the binary will not start.
    process.env.AWS_EXECUTION_ENV = process.env.AWS_EXECUTION_ENV || 'AWS_Lambda_nodejs22.x';
    const req = require('module').createRequire(path.join(process.env.PUPPETEER_MODULE_DIR, '..', 'package.json'));
    const chromium = req('@sparticuz/chromium');
    const bin = chromium.default || chromium;      // the package is ESM: require() hands back its namespace
    const browser = await req('puppeteer-core').launch({executablePath: await bin.executablePath(), args: bin.args, headless:true});
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
        await page.setContent(`<style>${read('css/leaflet.css')}\n${read('css/styles.css')}\n${read('css/terrain-sheet.css')}
            body {margin:0} .map-frame {height:100vh}</style><body class="is-pwa">
            <div class="map-frame"><button id="transpTab"></button>${html.match(/<aside id="terrainSheet"[^>]*><\/aside>/)[0]}</div>`);
        for (const script of ['leaflet','map3d-mirror']) await page.addScriptTag({content:read('js/'+script+'.js')});
        await page.evaluate(() => {
            const host = document.createElement('div');
            host.style.cssText = 'width:256px;height:256px;position:absolute;top:0;z-index:-1';
            document.body.append(host);
            window._dlMap = L.map(host, {zoomControl:false,attributionControl:false}).setView([0,0],12);
            _dlMap.createPane('pane_satellite');
            // 0..255 m eastward ramp encoded as RGB elevation. No external requests.
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            const ctx = tile.getContext('2d');
            for (let x=0; x<256; x++) {
                ctx.fillStyle = `rgb(128,${x},0)`;
                ctx.fillRect(x,0,1,256);
            }
            const url = tile.toDataURL();
            window.DetectLabLayers = {TERRAIN_PROVIDERS:{'aws-terrarium':{tiles:[url], minzoom:0,maxzoom:15}},terrainSource: () => ({provider:'aws-terrarium',tiles:[url], minzoom:0,maxzoom:15})};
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
        for (const script of ['vendor/lerc-3.min','terrain-global','terrain-reference','terrain-kernels','vendor/tz-lookup','terrain-ramps-library','terrain-ramps','terrain-options','terrain-tiles','visualization-modes','terrain-export','terrain-export-ui','terrain-sheet']) await page.addScriptTag({content:read('js/'+script+'.js')});
        assert(await page.$eval('.ts-flat [type=file]', input=>typeof input.onchange==='function'), 'preset input must not use the basemap directory handler');
        const workerPixel=await page.evaluate(async source=>{
            const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
            const worker=new Worker(url);
            try {
                const bitmap=await new Promise((resolve,reject)=>{
                    worker.onerror=reject;
                    worker.onmessage=({data})=>data.error ? reject(Error(data.error)) : resolve(data.bitmap);
                    worker.postMessage({mode:'analysis',active:['slope'],settings:{slope:{min:0,max:45,ramp:'gray'}},
                        coords:{x:0,y:0,z:10},grid:new Float32Array(258*258),halo:1});
                });
                const ctx=document.createElement('canvas').getContext('2d');
                ctx.drawImage(bitmap,0,0);
                bitmap.close();
                return [...ctx.getImageData(0,0,1,1).data];
            } finally { worker.terminate();URL.revokeObjectURL(url); }
        },read('js/terrain-reference.js')+'\n'+read('js/terrain-kernels.js'));
        assert.deepStrictEqual(workerPixel,[0,0,0,255]);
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
        assert.strictEqual(await page.$$eval('.vm-mode', els => els.length),8);
        assert.strictEqual(await page.$$eval('.vm-line input[type=range]', els => els.length),6);
        await page.click('.vm-pin');
        await click('fold');
        assert(await page.$eval('.vm-section', el => el.open));
        await page.click('.vm-pin');
        await page.click('[data-mode=base] input[type=checkbox]');
        assert.strictEqual(await page.evaluate(() => _dlMap.getPane('pane_satellite').style.opacity),'0');
        await page.click('[data-mode=base] input[type=checkbox]');
        // With every mode off there is no Options fold to show.
        assert(await page.$eval('.ts-options', el => el.hidden));
        await page.click('[data-mode=background] input[type=checkbox]');
        assert(await page.$eval('.ts-options', el => !el.hidden && !el.open), 'the Options fold appears, folded, with the first mode on');
        await page.click('[data-mode=background] .vm-go');
        assert(await page.$eval('.vm-opt[data-mode=background]', el => el.open && !el.hidden));
        assert.strictEqual(await page.$eval('[data-mode=background] .vm-go', el => el.getAttribute('aria-expanded')), 'true');
        assert.strictEqual(await page.$$eval('#vm-background select', els => els.length), 0, 'Background has swatches, not a select');
        const sky3D = () => page.evaluate(() => {
            const map = {getLayer:()=>false, setPaintProperty() {}, setSky: sky => window.sky=sky};
            DetectLabVisualization.style3D(map, [], {sky:{paint:{'fog-color':'#a8c6dd','fog-ground-blend':0.5}}});
            return window.sky;
        });
        // Match Theme Colors (on by default): DetectLab's own sky, only the fog blend is the visitor's.
        assert.deepStrictEqual(await sky3D(), {'fog-color':'#a8c6dd','fog-ground-blend':0.12});
        await page.click('#vm-background [data-param=match]');
        await page.evaluate(() => {
            const row = Array.from(document.querySelectorAll('#vm-background .vm-setting')).find(line => line.querySelector('.vm-label')?.textContent === 'Fog Color');
            const input = row.querySelector('input[type=color]');
            input.value = '#fafafa';
            input.dispatchEvent(new Event('input'));
            input.dispatchEvent(new Event('change'));
        });
        assert.deepStrictEqual(await sky3D(), {'sky-color':'#80ccff','sky-horizon-blend':0.5,'horizon-color':'#ccddff','horizon-fog-blend':0.5,'fog-color':'#fafafa','fog-ground-blend':0.12,'atmosphere-blend':1});
        await page.click('[data-mode=background] input[type=checkbox]');
        assert.strictEqual(await sky3D(), undefined, 'the mode off gives the deck its own sky back');
        assert(await page.$eval('.ts-options', el => el.hidden));
        assert.strictEqual(await page.$eval('#vm-shade [data-param=source]',s=>s.value),'mapterhorn');
        assert.strictEqual(await page.$eval('#vm-shade [data-param=method]',s=>s.value),'combined');
        assert.strictEqual(await page.$$eval('[data-target=matcap][data-param=material] option',items=>items.length),20);
        // At 100% tint opacity the two faces of a symmetric ridge should
        // still differ in the *composited* map, not just on the shade tile.
        await page.evaluate(()=>{
            const host=_dlMap.getContainer();
            host.style.zIndex='999999';
            host.style.left='0';
            host.style.background='#060e1e';
            const tile=document.createElement('canvas');
            tile.width=tile.height=512;
            const ctx=tile.getContext('2d');
            for(let x=0;x<512;x++){
                const height=2000-32*Math.min(x%64,64-x%64);
                ctx.fillStyle=`rgb(${128+(height>>8)},${height%256},0)`;
                ctx.fillRect(x,0,1,512);
            }
            const fine=tile.toDataURL();
            ctx.fillStyle='rgb(128,0,0)';ctx.fillRect(0,0,512,512);
            const coarse=tile.toDataURL(),template=L.Util.template;
            L.Util.template=(url,coords)=>url.includes('mapterhorn')?(coords.z===11?fine:coarse):template(url,coords);
        });
        const tint=async mode=>page.evaluate(id=>{
            const line=document.querySelector(`[data-mode=${id}] .vm-line`);
            line.querySelector('[type=checkbox]').click();
            const slider=line.querySelector('[type=range]');
            slider.value=100;slider.dispatchEvent(new Event('input'));
            const live=[];
            _dlMap.eachLayer(layer=>{if(layer.options.pane.startsWith('dl-viz-'))live.push(layer);});
            return Promise.all(live.map(layer=>layer.isLoading()?new Promise(resolve=>layer.once('load',()=>resolve())):null));
        },mode);
        for(const mode of ['hypsometry','relief','analysis']){
            await tint(mode);
            assert(await page.evaluate(()=>window.shaded),'automatic hillshade for '+mode);
            assert.strictEqual(await page.evaluate(()=>getComputedStyle(_dlMap.getContainer()).backgroundColor),'rgb(255, 255, 255)');
            const order=await page.evaluate(()=>{
                const stack=[];
                _dlMap.eachLayer(layer=>stack.push(DetectLabMirror.describe(layer,_dlMap)));
                return stack.sort((a,b)=>a.z-b.z).map(d=>d.pane);
            });
            assert.deepStrictEqual(order,['dl-viz-'+mode,'dl-viz-shade']);
            await page.waitForFunction(()=>[..._dlMap.getContainer().querySelectorAll('canvas')].every(el=>getComputedStyle(el).opacity==='1'));
            const png=await page.screenshot({encoding:'base64',clip:{x:0,y:0,width:256,height:256}});
            const contrast=await page.evaluate(async data=>{
                const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
                const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(img,0,0);
                const light=x=>ctx.getImageData(x,100,1,1).data[1];
                return light(112)-light(144);
            },png);
            assert(contrast>55,`${mode}: expected NW-lit ridge at full opacity, got ${contrast}`);
            await tint(mode);
            assert(!await page.evaluate(()=>window.shaded),'temporary hillshade removed');
            assert.strictEqual(await page.evaluate(()=>getComputedStyle(_dlMap.getContainer()).backgroundColor),'rgb(6, 14, 30)');
        }
        // Independently transparent effects must remain interleaved when the
        // last group edited was analysis (slope < LRM < roughness < shade).
        await tint('relief');
        await tint('analysis');
        assert.deepStrictEqual(await page.evaluate(()=>{
            const roughness=document.querySelector('[data-effect=roughness] [data-param=enabled]');
            roughness.click();
            const slider=document.querySelector('[data-mode=analysis] .vm-line input[type=range]');
            slider.value=45;slider.dispatchEvent(new Event('input'));
            const layers=[];
            _dlMap.eachLayer(layer=>layers.push(layer));
            const stack=layers.sort((a,b)=>DetectLabMirror.paneZIndex(_dlMap,a)-DetectLabMirror.paneZIndex(_dlMap,b))
                .map(l=>[l.options.pane,l.options.opacity]);
            roughness.click();
            return stack;
        }),[['dl-viz-analysis',.45],['dl-viz-relief',1],['dl-viz-roughness',.45],['dl-viz-shade',1]]);
        await tint('relief');
        assert(await page.evaluate(()=>window.shaded),'analysis still needs the shade');
        await tint('analysis');
        await page.evaluate(()=>_dlMap.getContainer().style.zIndex='-1');
        // A mode that is off is not switched on by a setting: turn Hillshade on, then change its source.
        await page.select('#vm-shade [data-param=source]','aws');
        assert(!await page.evaluate(()=>window.shaded),'a setting does not switch a mode on');
        await page.click('[data-mode=shade] .vm-line input');
        await page.select('#vm-shade [data-param=source]','mapterhorn');
        await page.select('#vm-shade [data-param=source]','aws');
        assert(await page.evaluate(()=>window.shaded));
        assert.strictEqual(await page.$eval('#vm-shade [data-param=source]',s=>s.value),'aws');
        await page.click('[data-mode=shade] .vm-line input');
        await page.evaluate(()=>{
            // The country dock restores the saved flag before _dlMap is assigned.
            const map=window._dlMap;
            delete window._dlMap;
            DetectLabVisualization.toggleHillshade(true,map);
            window._dlMap=map;
            let layer;
            map.eachLayer(item=>{if(item.options.pane==='dl-viz-shade')layer=item;});
            if(!layer)throw Error('persisted hillshade not restored');
            DetectLabVisualization.toggleHillshade(false,map);
            if(map.hasLayer(layer))throw Error('country dock failed to remove shade');
        });
        for (const mode of ['contours','hypsometry','relief','analysis','lighting']) {
            const selector = `[data-mode=${mode}] .vm-line input[type=checkbox]`;
            await page.click(selector);
            assert(!await page.evaluate(()=>window.shaded),'manual shade opt-out is respected');
            const result = await page.evaluate(async key => {
                let layer;
                _dlMap.eachLayer(item => { if (item.options.pane === 'dl-viz-' + key) layer = item; });
                const slider = document.querySelector(`[data-mode=${key}] .vm-line input[type=range]`);
                if (slider) {
                    slider.value = '42';
                    slider.dispatchEvent(new Event('input'));
                    if (layer.options.opacity !== .42) throw Error('opacity not applied');
                }
                const canvas = await new Promise((resolve,reject) => layer.createTile({x:2048,y:2048,z:12},
                    (error,tile) => error ? reject(error) : resolve(tile)));
                const pixel = Array.from(canvas.getContext('2d').getImageData(100,100,1,1).data);
                const desc = DetectLabMirror.describe(layer, _dlMap);
                const tile = await DetectLabMirror.renderTile(layer,12,2048,2048,3000);
                /* What the 3D view is handed: a bitmap when the browser can
                 * make one (js/map3d-mirror.js tileBitmap), PNG bytes otherwise
                 * — and either way the pixels the layer drew. */
                const isBitmap = !!(tile && typeof tile.close === 'function');
                const handed = isBitmap ? tile : await createImageBitmap(new Blob([tile], { type: 'image/png' }));
                const probe = document.createElement('canvas');
                probe.width = probe.height = 256;
                const probeCtx = probe.getContext('2d', { willReadFrequently: true });
                probeCtx.drawImage(handed, 0, 0);
                const handedPixel = Array.from(probeCtx.getImageData(100,100,1,1).data);
                return {pixel, render:desc.render, kind:isBitmap ? 'bitmap' : 'bytes', handedPixel};
            },mode);
            const samePixel = result.handedPixel.every((value, at) => Math.abs(value - result.pixel[at]) <= 2);
            assert((mode==='analysis' ? result.pixel[3]===0 : result.pixel[3]>0) && result.render === 'canvas' && samePixel, mode);
            if (mode === 'relief') assert.deepStrictEqual(result.pixel,[178,24,43,255],'fine minus coarser XYZ tile exceeds the LRM range');
            if(mode==='lighting')assert.deepStrictEqual(await page.evaluate(()=>['lighting','highlights'].map(k=>_dlMap.getPane('dl-viz-'+k).style.mixBlendMode)),['multiply','plus-lighter']);
            if (mode === 'hypsometry') assert.strictEqual(result.pixel[0],70,'100 m on 2500 m ramp');
            await page.click(selector);
        }
        // Each arrow must open real controls, not a read-only caption — and only for a mode that is on.
        for (const mode of ['contours','shade','base','hypsometry','relief','analysis','lighting']) {
            const root=`[data-mode=${mode}]`;
            const home = mode === 'base' ? '#vm-base-fold' : `#vm-opt-${mode}`;
            if (mode !== 'base') {
                await page.click(`${root} .vm-go`);
                assert(await page.$eval('.vm-toast', el => !el.hidden && /Turn the mode on first/.test(el.textContent)), 'off: ' + mode);
                assert(await page.$eval(home, el => el.hidden), 'no section while off: ' + mode);
                await page.click(`${root} .vm-line input`);
            }
            await page.click(`${root} .vm-go`);
            assert(await page.$eval(home, el => !el.hidden && el.open), mode);
            await new Promise(resolve => setTimeout(resolve, 250));   // the arrow scrolls to the section 120 ms later
            assert.strictEqual(await page.$eval(`${root} .vm-go`, el => el.getAttribute('aria-expanded')), 'true', mode);
            assert(await page.$eval(`${home} .vm-options`, el => el.querySelectorAll('[data-param]').length > 0), mode);
            if (mode==='analysis' || mode==='lighting' || mode==='relief') {
                assert.strictEqual(await page.$$eval(`${home} .vm-sub`,els=>els.length),{analysis:10,lighting:4,relief:5}[mode]);
                const effect={analysis:'aspect',lighting:'matcap',relief:'svf'}[mode];
                await page.$eval(`[data-effect=${effect}] summary`, el => el.click());
                assert(await page.$eval(`[data-effect=${effect}]`,el=>el.open),'expand '+effect);
                await page.click(`[data-effect=${effect}] [data-param=enabled]`);
                assert(await page.$eval(`[data-effect=${effect}]`,el=>el.querySelector('[data-param=enabled]').checked && el.open && !el.classList.contains('is-bare')),effect);
                // The Basic/Advanced switch: pressed means collapsed to basic.
                const adv = `${home} .vm-adv`;
                assert.strictEqual(await page.$eval(adv, el => el.getAttribute('aria-pressed')), 'false');
                await page.click(adv);
                assert.strictEqual(await page.$eval(adv, el => el.getAttribute('aria-pressed')), 'true');
                assert(await page.$$eval(`${home} .vm-sub.is-bare`, els => els.length > 0) && await page.$$eval(`${home} .vm-advanced`, els => els.every(el => el.hidden)), 'basic ' + mode);
                await page.click(adv);
                assert.strictEqual(await page.$eval(adv, el => el.getAttribute('aria-pressed')), 'false');
                assert(await page.$$eval(`${home} .vm-advanced`, els => els.every(el => !el.hidden)), 'advanced ' + mode);
            }
            if (mode==='shade') {
                // One light for hillshade, Phong and both kinds of shadow.
                await page.$eval('#vm-shade [data-param=azimuth]',el=>{el.value='95';el.dispatchEvent(new Event('change'));});
                assert.deepStrictEqual(await page.evaluate(() => ['shade','phong','shadow','buildings'].map(k => DetectLabVisualization.settings[k].azimuth)), [95,95,95,95]);
                await page.select('#vm-shade [data-param=method]','standard');
                assert(await page.evaluate(()=>{
                    let found=false;
                    _dlMap.eachLayer(layer=>{ if(layer.options.pane==='dl-viz-shade') found=true; });
                    return found;
                }));
                await page.select('#vm-shade [data-param=method]','combined');
                assert(await page.evaluate(()=>window.shaded));
            }
            if (mode !== 'base') {
                await page.click(`${root} .vm-line input`);
                assert(await page.$eval(home, el => el.hidden), 'the section goes with the mode: ' + mode);
            }
        }
        await page.click('[data-mode=shade] input[type=checkbox]');
        assert(await page.evaluate(() => window.shaded));
        // ── the light pad: the wheel turns the light, a drag repaints in place ──
        await page.click('[data-mode=shade] .vm-go');
        await new Promise(resolve => setTimeout(resolve, 250));   // the arrow scrolls to the section 120 ms later
        const pad = await page.evaluate(() => {
            const host = document.querySelector('#vm-opt-shade .vm-pad');
            host.closest('details').open = true;
            const light = DetectLabVisualization.light;
            const at = () => ({ azimuth: light.azimuth, altitude: light.altitude });
            const wheel = (init) => { const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }); host.dispatchEvent(ev); return ev.defaultPrevented; };
            const key = (k) => { const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); host.dispatchEvent(ev); return ev.defaultPrevented; };
            const out = { role: host.getAttribute('role'), name: host.getAttribute('aria-label'), start: at() };
            out.wheelPrevented = wheel({ deltaY: -100 });
            out.afterWheel = at();
            out.shiftPrevented = wheel({ deltaY: -100, shiftKey: true });
            out.afterShift = at();
            out.keyPrevented = key('ArrowRight');
            out.afterKey = at();
            out.settings = ['shade', 'phong', 'shadow', 'buildings'].map(k => DetectLabVisualization.settings[k].azimuth);
            return out;
        });
        const tenth = v => Math.round(v * 10) / 10;
        const around = v => tenth(((v % 360) + 360) % 360);
        assert.strictEqual(pad.role, 'slider');
        assert(pad.name && pad.name.length > 10, 'the pad has an accessible name');
        assert(pad.wheelPrevented && pad.shiftPrevented && pad.keyPrevented, 'the pad takes the wheel and the arrow keys (the sheet does not scroll)');
        assert.strictEqual(pad.afterWheel.azimuth, around(pad.start.azimuth - 5), 'one notch of the wheel turns the light 5°');
        assert.strictEqual(pad.afterWheel.altitude, pad.start.altitude);
        assert.strictEqual(pad.afterShift.altitude, tenth(Math.min(90, pad.afterWheel.altitude + 5)), 'Shift+wheel raises the light 5°');
        assert.strictEqual(pad.afterShift.azimuth, pad.afterWheel.azimuth);
        assert.strictEqual(pad.afterKey.azimuth, around(pad.afterShift.azimuth + 5), 'ArrowRight turns the light 5°');
        assert.deepStrictEqual(pad.settings, [pad.afterKey.azimuth, pad.afterKey.azimuth, pad.afterKey.azimuth, pad.afterKey.azimuth], 'one light for hillshade, Phong and both shadows');
        await page.evaluate(() => {
            const host = document.querySelector('#vm-opt-shade .vm-pad');
            host.scrollIntoView({ block: 'center' });
            window.__light = { calls: 0, rev: 0 };
            _dlMap.eachLayer(layer => {
                if (layer.options.pane !== 'dl-viz-shade' || !layer.relight) return;
                layer._dlProbe = 1;
                const relight = layer.relight;
                layer.relight = next => { window.__light.calls++; return relight(next); };
            });
        });
        await page.waitForFunction(() => _dlMap.getPane('dl-viz-shade').querySelectorAll('canvas').length > 0, { timeout: 10000 });
        const box = await page.$eval('#vm-opt-shade .vm-pad', el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; });
        const ink = () => page.evaluate(() => {
            const canvases = Array.from(_dlMap.getPane('dl-viz-shade').querySelectorAll('canvas'));
            let painted = 0, same = 0;
            for (const canvas of canvases) {
                const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                for (let k = 3; k < data.length; k += 16) if (data[k]) { painted++; break; }
            }
            _dlMap.eachLayer(layer => { if (layer.options.pane === 'dl-viz-shade' && layer._dlProbe) same++; });
            return { tiles: canvases.length, painted, same };
        });
        await page.mouse.move(box.x, box.y);
        await page.mouse.down();
        const frames = [];
        for (let i = 1; i <= 6; i++) {
            await page.mouse.move(box.x + box.w * 0.05 * i, box.y - box.w * 0.03 * i);
            await new Promise(resolve => setTimeout(resolve, 70));
            frames.push(await ink());
        }
        await page.mouse.up();
        const dragged = await page.evaluate(() => ({ azimuth: DetectLabVisualization.light.azimuth, calls: window.__light.calls }));
        assert(frames.every(f => f.tiles > 0 && f.painted === f.tiles), 'no tile goes blank while the light turns: ' + JSON.stringify(frames));
        assert(frames.every(f => f.same === 1), 'the layer is repainted, not rebuilt');
        assert(dragged.calls >= 2 && dragged.azimuth !== pad.afterKey.azimuth, 'the shading follows the drag: ' + JSON.stringify(dragged));
        await click('fold');
        // Everything on show is folded; a section that is hidden keeps the folds it comes with.
        assert.strictEqual(await page.$$eval('details[open]', els => els.filter(el => el.checkVisibility()).length),0);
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
        console.log('PASS: sheet layout, controls, pin, DEM pixels, 3D canvas mirror, opacity, sky, Premium gating and globe handoff');
    } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
