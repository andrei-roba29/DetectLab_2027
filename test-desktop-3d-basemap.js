'use strict';
/*
 * test-desktop-3d-basemap.js
 * ──────────────────────────
 * The 3D deck's base is the 2D basemap, whatever that is (v476): the mirror
 * carries the layer in pane_satellite — a dated Wayback release, a Google
 * Earth capture, a Bing quadkey — and the registry never draws a basemap of
 * its own under it. "None" stays none, and a page with no basemap stack at
 * all (no window.getArcgisBasemap) keeps the registry fallback it always had.
 *
 * The real functions are cut out of js/map3d-terrain.js and run in a sandbox.
 * Run:  node test-desktop-3d-basemap.js
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('js/map3d-terrain.js', 'utf8');
/* Arrays built inside the vm have that realm's prototype, so the comparisons
 * below read them with Array.from() (as the previous version of this test did). */
const from = source.indexOf('    function basemapKey() {');
const to = source.indexOf('    /* ═', source.indexOf('    function plan() {'));
assert(from > 0 && to > from, 'the basemap / plan block is where it was');
const code = source.slice(from, to);

function boot({ stack, selected, items = [], active = {} }) {
    const defs = {
        'base.imagery': { id: 'base.imagery', base: true, ui: { var2d: '_satLayer' } },
        'hist.foo': { id: 'hist.foo' }
    };
    const on = { 'base.imagery': true, 'hist.foo': false, ...active };
    const calls = { addSource: [], addLayer: [], removeLayer: [], removeSource: [] };
    const sources = {};
    const layers = {};
    const context = {
        root: { _satLayer: null },
        state: { mirror: { items, unsupported: [] }, status: {}, proxyHosts: {} },
        REGISTRY: {
            get: (id) => defs[id],
            ordered: () => [defs['base.imagery'], defs['hist.foo']],
            config: () => ({}),
            is2dActive: (def) => on[def.id] === true,
            rasterSource: (def) => ({ type: 'raster', tiles: ['https://example.invalid/{z}/{x}/{y}.png'] })
        },
        registryLidarAllowed: () => true,
        leafletMap: () => null,
        MIRROR: { errors: () => ({}) },
        lidarFilter: () => () => true,
        map: {
            getSource: (id) => sources[id] || null,
            addSource: (id, spec) => { sources[id] = spec; calls.addSource.push(id); },
            removeSource: (id) => { delete sources[id]; calls.removeSource.push(id); },
            getLayer: (id) => layers[id] || null,
            addLayer: (spec) => { layers[spec.id] = spec; calls.addLayer.push(spec.id); },
            removeLayer: (id) => { delete layers[id]; calls.removeLayer.push(id); }
        }
    };
    if (stack) context.root.getArcgisBasemap = () => selected;
    vm.createContext(context);
    vm.runInContext(code, context);
    return { context, calls, sources, layers };
}

/* 1. A mirrored basemap is the deck's base, with every overlay above it. */
{
    const base = { key: 'base', kind: 'raster', pane: 'pane_satellite', z: 398, layer: { id: 'L-base' } };
    const overlay = { key: 'overlay', kind: 'raster', pane: 'pane_history', z: 640, layer: { id: 'L-over' } };
    const { context } = boot({ stack: true, selected: 'bing', items: [base, overlay] });
    context.root._satLayer = base.layer;
    assert.strictEqual(context.basemapKey(), 'bing');
    assert.strictEqual(context.mirroredBaseItem(), base);
    const plan = context.plan();
    assert.deepStrictEqual(Array.from(plan.entries.map((e) => e.id)), ['m3d-2d-base', 'm3d-2d-overlay'],
        'the mirrored basemap and the overlay are both drawn, in the 2D order');
    assert(plan.entries.every((e) => e.mirrored), 'and neither is replaced by a registry copy');
    assert.strictEqual(plan.baseEntryId, undefined,
        'the plan carries no hillshade anchor (the deck has no hillshade of its own since v474)');
}

/* 2. The vector basemap the mirror does not carry (OpenFreeMap Liberty):
 *    the registry must not put its own imagery under it. */
{
    const { context, calls } = boot({ stack: true, selected: 'osm', items: [] });
    context.root._satLayer = { id: 'L-liberty' };
    assert.deepStrictEqual(Array.from(context.activeRegistryFallbacks()), [],
        'no registry basemap under a basemap the 2D stack owns');
    context.ensureBaseFallback();
    assert.deepStrictEqual(calls.addSource, [], 'and no boot fallback either');
    assert.deepStrictEqual(Array.from(context.plan().entries), []);
}

/* 3. "None" means none. */
{
    const { context, calls } = boot({ stack: true, selected: 'none', items: [] });
    assert.deepStrictEqual(Array.from(context.activeRegistryFallbacks()), []);
    context.ensureBaseFallback();
    assert.deepStrictEqual(calls.addSource, [], 'nothing is drawn under "None"');
    assert.deepStrictEqual(calls.addLayer, []);
}

/* 4. Only basemap definitions are held back. */
{
    const { context } = boot({ stack: true, selected: 'esri', items: [], active: { 'hist.foo': true } });
    assert.deepStrictEqual(Array.from(context.activeRegistryFallbacks().map((d) => d.id)), ['hist.foo'],
        'a registry layer that is not a basemap is still a fallback');
}

/* 5. A page with no basemap stack of its own keeps the registry fallback —
 *    and drops it the moment the 2D stack is there. */
{
    const { context, calls } = boot({ stack: false, items: [] });
    assert.strictEqual(context.basemapKey(), null);
    context.ensureBaseFallback();
    assert.deepStrictEqual(calls.addSource, ['base.imagery']);
    assert.deepStrictEqual(calls.addLayer, ['base.imagery']);
    assert.strictEqual(context.state.status['base.imagery'].fallbackBase, true);
    assert.deepStrictEqual(Array.from(context.activeRegistryFallbacks().map((d) => d.id)), ['base.imagery']);
    context.root.getArcgisBasemap = () => 'esri';
    context.ensureBaseFallback();
    assert.deepStrictEqual(calls.removeLayer, ['base.imagery'], 'the boot fallback is taken off again');
    assert.deepStrictEqual(calls.removeSource, ['base.imagery']);
    assert.strictEqual(context.state.status['base.imagery'], undefined);
}

console.log('3D basemap regression tests passed: the deck follows the 2D basemap, and "None" stays none.');
