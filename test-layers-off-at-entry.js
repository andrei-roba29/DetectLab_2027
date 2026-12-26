// Every layer starts OFF when the site opens.
//
// What used to put a layer over the basemap at entry, and what this test pins:
//   1. the browsers' form restoration, which re-ticks a switch that was on
//      before a reload, and the boot code that adds a layer whose switch is
//      ticked — index.html now resets every switch of the layer panel, before
//      any app script runs;
//   2. the Detect switch, restored from localStorage on every load — a cold
//      start now clears it and tells the service worker;
//   3. the modules that remembered a switch or started one by default:
//      Hillshade, the raster sources, the aligned sheets, the offline area,
//      the Danish / Finnish / Albanian rows, APM Next-Gen and the firing-plans
//      „disable background” option.
//
// Run: node test-layers-off-at-entry.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('index.html');
const mapApp = read('js/map-app.js');
const sw = read('sw.js');

let passed = 0;
function ok(name, cond) {
    if (!cond) {
        console.error('✗ ' + name);
        process.exitCode = 1;
        return;
    }
    passed++;
    console.log('✓ ' + name);
}

/* ── 1. the reset script in index.html ─────────────────────────────────── */
const PANEL_END = '</div><!-- /transpPanel -->';
const panelEnd = html.indexOf(PANEL_END);
ok('index.html closes the layer panel with its marker comment', panelEnd !== -1);
const scriptStart = html.indexOf('<script>', panelEnd);
const scriptEnd = html.indexOf('</script>', scriptStart);
const resetScript = html.slice(scriptStart + '<script>'.length, scriptEnd);
ok('a reset script follows the layer panel', /Every layer switch starts OFF/.test(resetScript) &&
    /getElementById\('transpPanel'\)/.test(resetScript));
const firstAppScript = html.indexOf('<script src="js/', panelEnd);
const firstLayerScript = html.indexOf('<script src="js/map-app.js', panelEnd);
ok('the reset runs before every app script (first: ' + html.slice(firstAppScript, html.indexOf('"', firstAppScript + 13)) + ')',
    scriptEnd < firstAppScript && scriptEnd < firstLayerScript);
ok('it puts every switch back at its HTML default',
    /boxes\[i\]\.checked = boxes\[i\]\.defaultChecked;/.test(resetScript));
ok('it keeps the browsers from restoring a tick later in the load',
    /setAttribute\('autocomplete', 'off'\)/.test(resetScript));

/* The panel's own markup: no layer switch is ticked in the HTML. The DARE
   categories of the Roman row are options of that layer, not layers of their
   own — they only matter once the Roman switch is on. */
const panel = html.slice(html.indexOf('<div class="transp-panel" id="transpPanel">'), panelEnd);
const inputs = panel.match(/<input\b[^>]*>/g) || [];
const boxes = inputs.filter((tag) => /type="checkbox"/.test(tag));
const ticked = boxes.filter((tag) => /\schecked(\s|>|=)/.test(tag));
ok('the layer panel holds the layer switches (' + boxes.length + ')', boxes.length >= 100);
ok('no layer switch is ticked in the HTML — only the DARE categories (' + ticked.length + ')',
    ticked.length > 0 && ticked.every((tag) => /id="roman_dare_/.test(tag)));
ok('the Detect switch is not restored by the browser either',
    /<input type="checkbox" id="detectSwitch" autocomplete="off"/.test(html));

/* The script itself, run against a panel whose switches the browser restored. */
{
    const make = (id, defaultChecked, restored) => ({
        id, defaultChecked, checked: restored, attrs: {},
        setAttribute(key, value) { this.attrs[key] = value; }
    });
    const restored = [
        make('apmToggle', false, true),          // was on before the reload
        make('lidarToggle', false, true),
        make('histToggle', false, true),
        make('firingPlansDisableBg', false, true), // a sub-option, off in the HTML
        make('roman_dare_11', true, false),      // an option of the Roman row
        make('roman_dare_17', true, true),
        make('archeoPotToggle', false, true)
    ];
    const context = {
        document: {
            getElementById(id) {
                return id === 'transpPanel'
                    ? { querySelectorAll(sel) { assert.strictEqual(sel, 'input[type="checkbox"]'); return restored; } }
                    : null;
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(resetScript, context);
    ok('a restored tick is cleared on every layer switch',
        restored.filter((b) => !b.defaultChecked).every((b) => b.checked === false));
    ok('the DARE categories go back to their HTML default',
        restored.find((b) => b.id === 'roman_dare_11').checked === true &&
        restored.find((b) => b.id === 'roman_dare_17').checked === true);
    ok('every switch is marked autocomplete="off"', restored.every((b) => b.attrs.autocomplete === 'off'));
}

/* ── 2. the Detect switch ──────────────────────────────────────────────── */
{
    const loadHandlers = mapApp.match(/window\.addEventListener\('load', function \(\) \{[^}]*\}\);/g) || [];
    const detectLoad = loadHandlers.filter((h) => /_detColdStartOff|_detRestorePersistedState/.test(h));
    ok('the cold start calls _detColdStartOff() and not the restore',
        detectLoad.length === 1 && /_detColdStartOff\(\);/.test(detectLoad[0]) && !/_detRestorePersistedState/.test(detectLoad[0]));
    const cold = mapApp.slice(mapApp.indexOf('function _detColdStartOff() {'), mapApp.indexOf("window.addEventListener('load', function () {\n                _detColdStartOff();"));
    ok('a cold start clears the persisted flag',
        /localStorage\.setItem\('detection_enabled', 'false'\)/.test(cold) &&
        /localStorage\.removeItem\('detection_enabled_at'\)/.test(cold));
    ok('a cold start tells the service worker that detection is off',
        /postMessage\(\{ type: 'SET_DETECTION', enabled: false \}\)/.test(cold));
    ok('a cold start shows the switch off', /_syncDetectSwitchUI\(false\)/.test(cold));
    ok('a resume inside the visit still re-asserts what the visitor switched on',
        /visibilitychange[\s\S]{0,160}_detRestorePersistedState\(\)/.test(mapApp) &&
        /pageshow[\s\S]{0,160}_detRestorePersistedState\(\)/.test(mapApp) &&
        /addEventListener\('focus', function \(\) \{\s*window\._detRestorePersistedState\(\);/.test(mapApp));
}

/* The worker itself: a cached "on" left by an earlier visit must not win over
   the "off" the page sends at a cold start.  The worker's restore reads the
   cache asynchronously, so the message can land while it is still reading —
   the real sw.js is run here with a cache whose answer is held back until the
   page has spoken. */
function workerRace() {
    const store = new Map();
    let releaseJson;
    const held = new Promise((resolve) => { releaseJson = resolve; });
    store.set('detection-state', {
        json: () => held.then(() => ({ detectionEnabled: true, backgroundDetectionEnabled: true }))
    });
    const listeners = {};
    const shown = [];
    const closed = [];
    const self = {
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        registration: {
            showNotification: (title) => { shown.push(title); return Promise.resolve(); },
            getNotifications: () => Promise.resolve([{ close: () => closed.push(1) }]),
            periodicSync: { register: () => Promise.resolve() }
        },
        clients: { matchAll: () => Promise.resolve([]) },
        skipWaiting() {}
    };
    const cache = {
        match: (key) => Promise.resolve(store.get(key)),
        put: (key, value) => { store.set(key, value); return Promise.resolve(); }
    };
    const context = vm.createContext({
        self,
        console: { log() {}, info() {}, warn() {}, error() {} },
        caches: {
            open: () => Promise.resolve(cache),
            match: () => Promise.resolve(undefined),
            keys: () => Promise.resolve([]),
            delete: () => Promise.resolve(true)
        },
        fetch: () => Promise.reject(new Error('no network in the test')),
        Response, URL, Request, setTimeout, clearTimeout
    });
    vm.runInContext(sw, context);
    const onMessage = listeners.message[0];
    return onMessage({ data: { type: 'SET_DETECTION', enabled: false } })
        .then(() => { releaseJson(); return new Promise((resolve) => setTimeout(resolve, 0)); })
        .then(() => {
            const status = {};
            return onMessage({ data: { type: 'GET_DETECTION_STATUS' }, ports: [{ postMessage: (m) => Object.assign(status, m) }] })
                .then(() => status);
        })
        .then((status) => {
            ok('the worker keeps the page\'s "off" when a cached "on" lands late',
                status.detectionEnabled === false && status.backgroundDetectionEnabled === true);
            return store.get('detection-state').json();
        })
        .then((saved) => {
            ok('the worker saved the "off" it was told', saved.detectionEnabled === false);
            ok('the worker closes the notification left by the earlier visit',
                closed.length === 1 && shown.length === 0);
        });
}

/* ── 3. the modules that remembered a switch or started one ────────────── */
{
    const modes = read('js/visualization-modes.js');
    ok('Hillshade: nothing is read from storage any more',
        !/localStorage\.getItem/.test(modes) && !/rememberShade|rememberedShade/.test(modes));
    ok('Hillshade: only the Raster Basemap row starts on', /row\.box\.checked = key === 'base';/.test(modes));
    ok('Hillshade: the stale keys are dropped',
        /removeItem\('dl\.viz\.shade'\)/.test(modes) && /removeItem\('detectlab_world_hillshade_v1'\)/.test(modes));

    const sources = read('js/terrain-sources-ui.js');
    const load = sources.slice(sources.indexOf('function load() {'), sources.indexOf('const state = load();'));
    ok('Raster sources: a saved `visible` is not restored', !/state\.visible = raw\.visible/.test(load));
    ok('Raster sources: the coverage outlines start off', /\{ on: false, picks:/.test(load));

    const other = read('js/other-maps.js');
    const attach = other.slice(other.indexOf('function attach(map) {'), other.indexOf('/* ── auto-attach'));
    ok('Aligned sheets: a saved switch is not applied', !/setEnabled\(true\)/.test(attach) && !/stored\.enabled/.test(attach));

    const offline = read('js/offline-maps.js');
    ok('Offline area: nothing is put back at entry',
        !/restoreActive/.test(offline) && /function forgetActiveAtEntry\(\)/.test(offline) &&
        /forgetActiveAtEntry\(\); \}\);/.test(offline));
    ok('Offline library: its row starts off',
        /var savedToggle = document\.getElementById\('switchOfflineMaps'\);\s*if \(savedToggle\) savedToggle\.checked = false;/.test(offline));

    const danish = read('js/danish-layers.js');
    const applyStored = danish.slice(danish.indexOf('function applyStored() {'), danish.indexOf('/* ── Leaflet helpers'));
    ok('Danish rows: no stored choice and no default starts a layer',
        !/savedActive/.test(applyStored) && /runtime\.active\[layer\.id\] = false;/.test(applyStored));

    const finland = read('js/finland-layers.js');
    const finlandStored = finland.slice(finland.indexOf('function applyStored() {'), finland.indexOf('function getMap()'));
    ok('Finnish rows: a stored "on" is not restored',
        !/savedActive/.test(finlandStored) && /runtime\.active\[layer\.id\] = false;/.test(finlandStored));

    const asig = read('js/asig-albania-layers.js');
    const asigLoad = asig.slice(asig.indexOf('function load() {'), asig.indexOf('/* ═══════════════════════════════════════════════════════════════════════\n     * 10. EXPANSION'));
    ok('Albanian rows: a stored "on" is not restored',
        !/data\.active/.test(asigLoad) && /runtime\.active\[def\.id\] = false;/.test(asigLoad));

    const apm = read('js/apm-next/apm-ui.js');
    ok('APM Next-Gen: the switch is neither read nor written',
        !/SWITCH_KEY/.test(apm) && !/localStorage\.(getItem|setItem)\('detectlab_apm_next'/.test(apm) &&
        /state\.enabled = false;[\s\S]{0,400}ui\.panel = buildPanel\(\);/.test(apm));

    ok('Firing plans: the „disable background” option is neither written nor restored',
        !mapApp.includes("localStorage.setItem('detectlab.firingPlansVectorOn'") &&
        !mapApp.includes("localStorage.getItem('detectlab.firingPlansVectorOn')") &&
        !/firingPlansDisableBg'\)\.checked = true/.test(mapApp));
}

/* ── 4. the shell that serves the new files ────────────────────────────── */
{
    const version = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]);
    ok('the service worker cache is bumped (v' + version + ')', version >= 483);
    for (const file of ['js/map-app.js', 'js/visualization-modes.js', 'js/terrain-sources-ui.js', 'js/other-maps.js',
        'js/offline-maps.js', 'js/danish-layers.js', 'js/danish-layers.config.js', 'js/finland-layers.js',
        'js/asig-albania-layers.js', 'js/apm-next/apm-ui.js']) {
        // map-app.js and visualization-modes.js were re-tagged by v484 (the
        // Romanian LiDAR layers in the Hillshade row), and visualization-modes.js
        // and terrain-sources-ui.js by v485 (the layers in the elevation
        // select); the files are the same.
        const RETAGGED = {
            'js/map-app.js': '?v=20261226-bukowina1856-premium',
            'js/visualization-modes.js': '?v=20261226-pwa-hillshade-disc',
            'js/terrain-sources-ui.js': '?v=20261224-zoom-clamp',
            // apm-ui.js was re-tagged by v506 (Wikidata TRAIN source outside RO).
            'js/apm-next/apm-ui.js': '?v=20261224-wikidata-train'
        };
        const tag = file + (RETAGGED[file] || '?v=20261221-layers-off');
        ok(tag + ' is tagged in index.html and precached',
            html.includes('src="' + tag + '"') && sw.includes("'" + tag + "'"));
    }
}

workerRace().then(() => {
    if (!process.exitCode) console.log('\nAll layers-off-at-entry checks passed (' + passed + ').');
}, (err) => {
    console.error('✗ the worker race check crashed: ' + (err && err.stack || err));
    process.exitCode = 1;
});
