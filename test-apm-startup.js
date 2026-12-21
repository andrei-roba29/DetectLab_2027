// The APM Next-Gen layer starts OFF on every startup — a saved switch is no
// longer restored (every layer starts off when the site opens) — and its
// configuration window never opens by itself.
// Executes the shipped init, visibility, minimization and switch functions in a
// minimal DOM fixture; no network, model runs or browser dependency required.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const source = read('js/apm-next/apm-ui.js');
const lifecycle = source.slice(source.indexOf('    function setPanelVisible(open)'),
    source.indexOf('    root.DetectLabApmUi ='));
const enable = source.slice(source.indexOf('    function setEnabled(on)'),
    source.indexOf('    function renderSwitch()'));

function boot(saved, { pwa = false, row = true, dock = true, storageError = false } = {}) {
    const classes = new Set(pwa ? ['is-pwa'] : []);
    const entries = new Map();
    const toggle = { checked: false, addEventListener(type, callback) { this[type] = callback; } };
    const panel = { hidden: true, attrs: {}, setAttribute(key, value) { this.attrs[key] = value; } };
    let builds = 0;
    const state = { enabled: false, picking: false, mode: 'manual', centre: null };
    const ui = {};
    const host = { appendChild() {} };
    const root = {
        localStorage: {
            getItem() { if (storageError) throw Error('storage blocked'); return saved; },
            setItem(key, value) { saved = value; }
        },
        DetectLabWindowDock: dock ? {
            minimize(id, label, restore) { entries.set(id, restore); },
            remove(id) { entries.delete(id); }
        } : null
    };
    for (const dependency of ['Heatmap', 'Pipeline', 'Core', 'Sites', 'Providers', 'I18n']) {
        root['DetectLabApm' + dependency] = {};
    }
    const context = {
        root, state, ui,
        document: {
            body: { classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); } } },
            getElementById(id) { return id === 'apmNextToggle' && row ? toggle : null; },
            querySelector() { return host; }, addEventListener() {}
        },
        SWITCH_KEY: 'detectlab_apm_next',
        T: key => key,
        buildPanel() { builds++; return panel; },
        h() { return { setAttribute() {} }; },
        renderSwitch() { toggle.checked = state.enabled; },
        updateGate() {}, renderDebugLog() {}, refreshI18n() {}, applyOpacity() {},
        stopPick() { state.picking = false; },
        // Optional loading preview: the shipped module owns this; the extracted fixture only needs a no-op.
        stopLoadingPreview() {},
        cancelRun() {}, cancelSiteLoad() {}, clearResult() {}, clearCentre() {}, drawCentre() {}, loadBuiltinSites() {}
    };
    vm.createContext(context);
    vm.runInContext(lifecycle + enable + '\ninit();', context);
    return { context, state, ui, panel, classes, entries, toggle, saved: () => saved, builds: () => builds };
}

for (const pwa of [false, true]) {
    for (const saved of [null, 'off', 'on']) {
        const app = boot(saved, { pwa });
        assert.equal(app.state.enabled, false, 'the layer starts off whatever was saved');
        assert.equal(app.toggle.checked, false, 'the layer checkbox starts off');
        assert.equal(app.saved(), saved, 'boot neither reads nor overwrites the stored value');
        assert.equal(app.panel.hidden, true, 'no automatic window on startup');
        assert.equal(app.classes.has('apm-panel-open'), false, 'no open-window layout class');
        assert.equal(app.entries.has('apm-next'), false, 'nothing to restore in the drawer at startup');
        vm.runInContext('init();', app.context);
        assert.equal(app.builds(), 1, 'repeated init is idempotent');
        // A deliberate layer switch still opens the panel, and minimizing it
        // keeps the layer on with a restore action in the drawer.
        app.toggle.checked = true;
        app.toggle.change();
        assert.equal(app.panel.hidden, false, 'explicit enable opens configuration');
        assert.equal(app.state.enabled, true, 'explicit enable turns the layer on');
        assert.equal(app.saved(), saved, 'the stored value is not written any more');
        vm.runInContext('minimizePanel();', app.context);
        assert.equal(app.panel.hidden, true, 'minimizing hides the window');
        assert.equal(app.state.enabled, true, 'minimizing does not disable APM');
        assert.equal(app.entries.has('apm-next'), true, 'the drawer holds a restore action');
        app.entries.get('apm-next')();
        assert.equal(app.panel.hidden, false, 'the drawer entry reopens the window');
        assert.equal(app.panel.attrs['aria-hidden'], 'false');
        assert.equal(app.entries.size, 0, 'restoring removes the minimized entry');
        app.toggle.checked = false;
        app.toggle.change();
        assert.equal(app.panel.hidden, true, 'explicit disable closes configuration');
        assert.equal(app.state.enabled, false, 'explicit disable turns the layer off');
        assert.equal(app.entries.size, 0);
        // A fresh app instance starts closed and off again, whatever is stored.
        const again = boot(app.saved(), { pwa });
        assert.equal(again.panel.hidden, true);
        assert.equal(again.state.enabled, false, 'a new visit starts with the layer off');
    }
}
assert.equal(boot('on', { storageError: true }).state.enabled, false, 'storage is not consulted at all');
assert.equal(boot('on', { row: false }).panel.hidden, true, 'standalone launcher stays closed');
assert.equal(boot('on', { dock: false }).panel.hidden, true, 'missing optional drawer does not auto-open');
const url = (read('index.html').match(/src="(js\/apm-next\/apm-ui\.js\?v=[^"]+)"/) || [])[1];
assert(url && url.includes('apm-ui.js?v='), 'UI has a cache tag');
assert(read('sw.js').includes("'" + url + "'"), 'service worker precaches the exact UI URL');
// Every release bumps the shell cache; keep this check independent of the tag.
const shellVersion = Number((read('sw.js').match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]);
assert(shellVersion >= 366, 'shell cache was bumped for the current release');
console.log('APM startup: starts off whatever was saved, PWA/web, drawer restore, explicit toggles, repeated init, storage failure and cache wiring passed.');
