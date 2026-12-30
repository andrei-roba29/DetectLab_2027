/*
 * test-drawing-window-pin.js
 * ───────────────────────────────────────────────────────────────────────────
 * The pin button (#btnCoord) also opens the Drawing window on the 2D map
 * (js/map-drawing-window.js): the terrain-viewer's Drawing fold in a
 * DetectLab dark-glass card with a scroll cue and a bottom-bar minimize,
 * sharing the one engine (js/tools-drawing.js) with the sheet fold.
 *
 * Drawings follow the signed-in account: the engine exposes
 * snapshot()/restoreSnapshot() and js/tools-drawing-sync.js keeps the
 * per-user copy in Supabase (public.user_drawings — see
 * supabase/migrations/20261224000000_user_drawings.sql), last-write-wins
 * by updated_at.
 *
 * Run:  node test-drawing-window-pin.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
const TAG = '20261224-drawing-window-pin';

const mapApp = read('js/map-app.js');
const winJs = read('js/map-drawing-window.js');
const syncJs = read('js/tools-drawing-sync.js');
const engineJs = read('js/tools-drawing.js');
const winCss = read('css/map-drawing-window.css');
const toolsCss = read('css/tools.css');
const indexHtml = read('index.html');
const swJs = read('sw.js');
const migration = read('supabase/migrations/20261224000000_user_drawings.sql');

console.log('[Test] pin button opens the Drawing window; drawings sync per user…');

/* ═════════════════════════════════════════════════════════════════════
 * 1. The pin hook and the click guard in js/map-app.js
 * ═════════════════════════════════════════════════════════════════════ */
{
    assert(/window\.DetectLabDrawingWindow\.open\(\)/.test(mapApp),
        'startCoord opens the Drawing window');
    assert(/dlLiveMode !== 'select' && dlLiveMode !== 'static'/.test(mapApp),
        'onCoordClick yields the click to an active drawing mode');
    console.log('  ✓ pin button: opens the window; drawing modes own their clicks');
}

/* ═════════════════════════════════════════════════════════════════════
 * 2. The window module: fold host, scroll cue, minimize, mount path
 * ═════════════════════════════════════════════════════════════════════ */
{
    for (const id of ['map-drawing-window', 'map-drawing-title', 'map-drawing-body', 'map-drawing-fold']) {
        assert(winJs.includes("'" + id + "'") || winJs.includes('id="' + id + '"') ||
               winJs.includes("id', '" + id + "'"), 'window carries #' + id);
    }
    assert(/class="dl-draw-fold" id="map-drawing-fold" open/.test(winJs),
        'the fold is a mounted-open <details> inside the scrollable body');
    assert(/dl-draw-scrollcue/.test(winJs) && /scrollHeight > body\.clientHeight \+ 4/.test(winJs) &&
           /scrollBy\(\{ top: step, behavior: 'smooth' \}\)/.test(winJs),
        'the scroll cue appears only while content hides below the fold and scrolls by a page');
    assert(/dl-draw-min/.test(winJs) && /aria-controls="map-drawing-body"/.test(winJs) &&
           /is-collapsed/.test(winJs),
        'minimize lives in the bottom bar and collapses the body (v510 pattern)');
    assert(/api\.ready\(\)/.test(winJs) && /initToolsDrawing\(fold, \{\}\)/.test(winJs) &&
           /typeof mounted\.start === 'function'/.test(winJs),
        'the fold mounts through DetectLabTools.ready (own loader as fallback), stub mounts rejected');
    assert(/root\.DetectLabDrawingWindow = \{/.test(winJs) &&
           /open: open/.test(winJs) && /close: close/.test(winJs) && /toggle: toggle/.test(winJs),
        'the window exposes open/close/toggle');
    assert(/Desenare/.test(winJs) && /Restrânge/.test(winJs), 'window copy is localized (RO)');
    console.log('  ✓ window: fold host, scroll cue, bottom-bar minimize, shared-engine mount');
}

/* ═════════════════════════════════════════════════════════════════════
 * 3. Styling and wiring: dark glass, shared-rules host, shell + cache
 * ═════════════════════════════════════════════════════════════════════ */
{
    assert(/#map-drawing-window \{/.test(winCss) && /color-scheme: dark/.test(winCss) &&
           /rgba\(200, 169, 110/.test(winCss),
        'the window chrome is the dark-glass card (gold edge, dark color-scheme)');
    assert(/#map-drawing-window \.dl-draw-fold \.tl-modes button/.test(winCss) &&
           /#map-drawing-window \.dl-draw-fold \.tl-layer\.is-active/.test(winCss) &&
           /\.dl-draw-scrollcue/.test(winCss) && /\.dl-draw-min \{/.test(winCss),
        'fold controls and the scroll cue are re-skinned scoped to the window');
    const shared = toolsCss.split(':is(#terrainSheet .ts-tools, #vizPanel .vm-sun, #map3d-animation-window, #map-drawing-window)').length - 1;
    assert(shared >= 150, 'the shared .tl-* rules now also serve #map-drawing-window (' + shared + ')');

    assert(indexHtml.includes('css/map-drawing-window.css?v=' + TAG), 'index loads the window skin');
    assert(indexHtml.includes('js/map-drawing-window.js?v=' + TAG), 'index loads the window module');
    assert(indexHtml.includes('js/tools-drawing-sync.js?v=' + TAG), 'index loads the sync module');
    assert(indexHtml.indexOf('css/tools.css?v=') < indexHtml.indexOf('css/map-drawing-window.css?v='),
        'the window skin loads after tools.css so its overrides win the cascade');
    assert(swJs.includes("'css/map-drawing-window.css?v=" + TAG + "'") &&
           swJs.includes("'js/map-drawing-window.js?v=" + TAG + "'") &&
           swJs.includes("'js/tools-drawing-sync.js?v=" + TAG + "'"),
        'the service worker precaches the new files');
    assert(/const CACHE_NAME = 'detectlab-v543-sun-calculator-layers';/.test(swJs), 'cache bumped to v538');
    console.log('  ✓ styling: dark glass scoped to the window; shell + precache wired');
}

/* ═════════════════════════════════════════════════════════════════════
 * 4. The Supabase side: table, RLS, owner-only policies (pinned here;
 *    applied live via the connector — see the migration file)
 * ═════════════════════════════════════════════════════════════════════ */
{
    assert(/create table if not exists public\.user_drawings/.test(migration), 'user_drawings table');
    assert(/user_id\s+uuid primary key references auth\.users\(id\) on delete cascade/.test(migration),
        'one row per user, removed with the account');
    assert(/drawings\s+jsonb not null/.test(migration), 'the snapshot rides as jsonb');
    assert(/alter table public\.user_drawings enable row level security/.test(migration), 'RLS enabled');
    assert.strictEqual((migration.match(/create policy/g) || []).length, 3,
        'read/insert/update policies');
    assert.strictEqual((migration.match(/auth\.uid\(\) = user_id/g) || []).length, 4,
        'every policy is owner-only (update checks both USING and WITH CHECK)');
    assert(/grant select, insert, update on public\.user_drawings to authenticated/.test(migration),
        'only signed-in users hold grants (no anon access)');
    console.log('  ✓ Supabase: user_drawings, RLS on, owner-only policies');
}

/* ═════════════════════════════════════════════════════════════════════
 * 5. The sync module against a stub engine + stub Supabase client
 * ═════════════════════════════════════════════════════════════════════ */
function loadSync(options) {
    const calls = { restore: [], upsert: [], subscriber: null, intervalCb: null };
    let snap = options.snap;
    const D = {
        snapshot: () => JSON.parse(JSON.stringify(snap)),
        restoreSnapshot: async (s) => { calls.restore.push(s); snap = JSON.parse(JSON.stringify(s)); return true; },
        subscribe: (fn) => { calls.subscriber = fn; }
    };
    const store = new Map(Object.entries(options.storage || {}));
    const db = {
        from: () => ({
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: options.row }) }) }),
            upsert: (row, opts) => {
                calls.upsert.push([row, opts]);
                return { select: () => ({ single: async () => ({ data: { updated_at: row.updated_at } }) }) };
            }
        }),
        auth: {
            getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }),
            onAuthStateChange: () => {}
        }
    };
    const sandbox = {
        console: console,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v))
        },
        setTimeout: setTimeout,
        clearTimeout: clearTimeout,
        setInterval: (cb) => { calls.intervalCb = cb; return 1; },
        clearInterval: () => {}
    };
    sandbox.window = sandbox;
    sandbox.DetectLabToolsDrawing = D;
    sandbox.supabaseClient = db;
    vm.createContext(sandbox);
    vm.runInContext(syncJs, sandbox);
    return {
        calls: calls,
        store: store,
        tick: () => { if (calls.intervalCb) calls.intervalCb(); },
        setSnap: (s) => { snap = s; },
        getSnap: () => snap
    };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function flush() {
    for (let i = 0; i < 30; i++) await sleep(5);
}

const LAYER = (id, name) => ({ id, name, fillColor: '#ff0000ff', strokeColor: '#00ff00ff', strokeWidth: 2 });
const POINT = (id, layerId) => ({
    type: 'Feature', id,
    geometry: { type: 'Point', coordinates: [25.1, 45.2] },
    properties: { layerId, mode: 'point' }
});

/* ═════════════════════════════════════════════════════════════════════
 * 6. Behaviour: engine snapshot round-trip; cloud newer → restore;
 *    local change → debounced upsert; marker newer → no restore
 * ═════════════════════════════════════════════════════════════════════ */
(async () => {
    /* ── the engine, headless (its UMD factory needs no DOM) ── */
    const D = require('./js/tools-drawing.js');
    assert.strictEqual(typeof D.snapshot, 'function', 'engine exposes snapshot()');
    assert.strictEqual(typeof D.restoreSnapshot, 'function', 'engine exposes restoreSnapshot()');

    const cloud = {
        v: 1,
        layers: [Object.assign(LAYER('l1', 'Alpha'), { strokeWidth: 3 }), LAYER('l2', 'Beta')],
        activeLayerId: 'l2', visible: true, opacity: 0.7, multiLayer: false, edit: true,
        features: [
            POINT('f1', 'l1'),
            { type: 'Feature', id: 'f2', geometry: { type: 'Polygon', coordinates: [[[25, 45], [26, 45], [26, 46], [25, 45]]] }, properties: { layerId: 'l2', mode: 'polygon' } },
            POINT('ghost', 'no-such-layer')
        ]
    };
    assert.strictEqual(await D.restoreSnapshot(cloud), true, 'a valid snapshot restores');
    assert.deepStrictEqual(D.state.layers.map((l) => l.id), ['l1', 'l2'], 'layers replaced by the snapshot’s');
    assert.strictEqual(D.state.activeLayerId, 'l2', 'the active layer follows the snapshot');
    assert.strictEqual(D.state.opacity, 0.7, 'panel switches follow the snapshot');
    assert.strictEqual(D.state.multiLayer, false, 'multiLayer follows the snapshot');
    assert.deepStrictEqual(D.state.features.map((f) => f.id).sort(), ['f1', 'f2'],
        'features of unknown layers are dropped, the rest kept');
    const roundTrip = D.snapshot();
    assert.deepStrictEqual(roundTrip.features.map((f) => f.id).sort(), ['f1', 'f2'], 'snapshot() returns the kept work');
    assert.strictEqual(roundTrip.layers[0].strokeWidth, 3, 'layer styling survives the round trip');

    /* Linked (URL) layers are never part of a snapshot, and a restore
     * leaves them — and their features — alone. */
    D.state.layers.push(Object.assign(LAYER('lnk', 'URL'), { sourceUrl: 'https://example.org/x.geojson' }));
    D.state.features.push(POINT('lf', 'lnk'));
    const noLink = D.snapshot();
    assert(!noLink.layers.some((l) => l.id === 'lnk') && !noLink.features.some((f) => f.id === 'lf'),
        'snapshot() excludes linked layers and their features');
    assert.strictEqual(await D.restoreSnapshot(cloud), true, 'restore over a linked layer works');
    assert(D.state.layers.some((l) => l.id === 'lnk') && D.state.features.some((f) => f.id === 'lf'),
        'the linked layer and its feature survive a restore');
    assert(D.state.features.some((f) => f.id === 'f1'), 'and the cloud features land beside them');

    /* Invalid snapshots change nothing. */
    const before = JSON.stringify(D.snapshot());
    assert.strictEqual(await D.restoreSnapshot({ layers: [] }), false, 'an empty snapshot is refused');
    assert.strictEqual(await D.restoreSnapshot(null), false, 'a missing snapshot is refused');
    assert.strictEqual(await D.restoreSnapshot({ layers: [{ id: 7 }] }), false, 'a malformed layer is refused');
    assert.strictEqual(JSON.stringify(D.snapshot()), before, 'refused restores leave the state untouched');
    console.log('  ✓ engine: snapshot/restore round-trip, linked layers preserved, invalid refused');

    /* ── newer cloud copy wins on sign-in ── */
    {
        const local = { v: 1, layers: [LAYER('local1', 'Local')], activeLayerId: 'local1', visible: true, opacity: 1, multiLayer: true, edit: false, features: [] };
        const remote = { v: 1, layers: [LAYER('cloud1', 'Cloud')], activeLayerId: 'cloud1', visible: true, opacity: 1, multiLayer: true, edit: false, features: [POINT('pf', 'cloud1')] };
        const h = loadSync({
            snap: local,
            row: { drawings: remote, updated_at: '2026-12-24T10:00:00.000Z' }
        });
        h.tick();
        await flush();
        assert.strictEqual(h.calls.restore.length, 1, 'a newer cloud copy is restored on sign-in');
        assert.deepStrictEqual(h.calls.restore[0], remote, '…with the cloud snapshot itself');
        assert.strictEqual(typeof h.calls.subscriber, 'function', 'the module subscribed to engine changes');

        const edited = JSON.parse(JSON.stringify(remote));
        edited.features.push(POINT('nf', 'cloud1'));
        h.setSnap(edited);
        h.calls.subscriber('features');
        await sleep(950);
        assert.strictEqual(h.calls.upsert.length, 1, 'a local change is pushed (debounced)');
        const [row, opts] = h.calls.upsert[0];
        assert.strictEqual(row.user_id, 'u1', '…for the signed-in user');
        assert.strictEqual(row.drawings.features.length, 2, '…carrying the drawn points/polygons');
        assert.strictEqual(opts.onConflict, 'user_id', '…upserted on the user key');
        assert(h.store.get('dl-drawings-synced-at:u1'), '…and the sync marker is recorded');
        console.log('  ✓ sync: restore on newer cloud copy; debounced per-user upsert');
    }

    /* ── this browser already synced past the cloud copy: no restore ── */
    {
        const mine = { v: 1, layers: [LAYER('mine1', 'Mine')], activeLayerId: 'mine1', visible: true, opacity: 1, multiLayer: true, edit: false, features: [POINT('mf', 'mine1')] };
        const h = loadSync({
            snap: mine,
            row: { drawings: { v: 1, layers: [LAYER('old1', 'Old')], activeLayerId: 'old1', visible: true, opacity: 1, multiLayer: true, edit: false, features: [] }, updated_at: '2026-12-24T10:00:00.000Z' },
            storage: { 'dl-drawings-synced-at:u1': '2026-12-24T11:00:00.000Z' }
        });
        h.tick();
        await flush();
        assert.strictEqual(h.calls.restore.length, 0, 'a marker newer than the cloud copy skips the restore');
        h.calls.subscriber('features');
        await sleep(950);
        assert.strictEqual(h.calls.upsert.length, 1, '…but local work still pushes up');
        console.log('  ✓ sync: marker guard prevents a stale cloud copy from overwriting local work');
    }

    /* ── source-level guarantees the harness cannot show ── */
    assert(/onAuthStateChange/.test(syncJs) && /SIGNED_OUT/.test(syncJs), 'sign-out stops the sync');
    assert(/featureCount\(remoteJson\) > 0/.test(syncJs),
        'a trivial empty snapshot never overwrites a cloud copy holding drawings');
    assert(/from\(TABLE\)/.test(syncJs) && /user_drawings/.test(syncJs), 'sync targets public.user_drawings');
    assert(/snapshot\(\)/.test(engineJs) && /restoreSnapshot\(snap\)/.test(engineJs),
        'the engine carries the snapshot pair the sync drives');

    console.log('\nAll drawing window + sync tests passed ✔');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
