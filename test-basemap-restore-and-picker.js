/*
 * test-basemap-restore-and-picker.js
 * ─────────────────────────────────────────────────────────────
 * “When LiDAR is loaded in 3D the base map automatically changes but it
 *  still appears to be in terrain mode. When trying to change the basemap
 *  nothing happens.”
 *
 * The field report behind this fix, and the three defects it stands on:
 *
 *   1. RELOAD FORGETS THE MAP, NOT THE SELECTOR. map-app.js restores
 *      `detectlab_arcgis_basemap_v1` into `_arcgisCurrentBasemap` but never
 *      applied it to the Leaflet stack — every boot shows satellite imagery
 *      while the control caption and the 3D select report the stored key
 *      (e.g. “terrain”). The state/map divergence made every picker attempt
 *      read as “nothing happens” (picking the already-visible sheet is a
 *      layer no-op) and made the 3D view claim terrain forever. The stored
 *      choice is now re-applied at the end of the setter block.
 *
 *   2. THE 2D SETTER COULD THROW MID-SWAP. `setArcgisBasemap` moved the
 *      sheets and synced the control outside any try — a throw propagated to
 *      the 3D select's catch, which snapped the value back (“reverts”) and
 *      left half a basemap behind. Every layer op and the control sync are
 *      now guarded and the setter always returns the key it applied.
 *
 *   3. ONE FAILED 3D SYNC FREEZE THE DECK. The 1.5 s signature poll marked
 *      the new signature BEFORE calling syncLayers(): a throw anywhere
 *      unwrapped (collect/plan/applyDeck) meant the poll considered the deck
 *      up to date and never retried — while the 2D map kept switching under
 *      a 3D view stuck on the old plan. Sync passes are now guarded,
 *      reported, and the signature only commits on a pass that really ran.
 *
 * Since v476 the basemaps are the terrain viewer's own (js/basemap-sources.js):
 * one layer at a time, built by the module for the key the sheet, the fold
 * and 3D share. Part A runs the REAL map-app basemap block (slice of
 * js/map-app.js) in a sandbox against that contract; Parts B/C assert the
 * viewer's retry wiring and the version tags.
 *
 * Run:  node test-basemap-restore-and-picker.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('[Test] basemap restore + the 3D deck sync path...');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const mapApp = read('js/map-app.js');
const viewer = read('js/map3d-terrain.js');
const indexHtml = read('index.html');
const swJs = read('sw.js');

const TAG = '20261219-default-basemaps';
const APP_TAG = '20261226-bukowina1856-premium'; // re-tagged by v534 (bukowina1856 premium) // re-tagged by v488 (historical-world PMTiles catalogue)
const KEYS = ['wayback', 'hls', 'ge', 'google', 'bing', 'esri', 'googlesat', 'osm', 'none'];

/* ═══════════════════════════════════════════════════════════
 * A. The real basemap block, run end to end
 * ═══════════════════════════════════════════════════════════ */
{
    const start = mapApp.indexOf('// ── The basemap ──');
    const end = mapApp.indexOf('// ── SATELIT / ISTORIC');
    assert(start > 0 && end > start, 'the basemap block is where it was');
    assert(!/arcgisBasemapCtrl|addArcgisBasemapControl/.test(mapApp),
        'the bottom-left switcher is gone from the block (v474)');
    const block = mapApp.slice(start, end);
    assert(/window\.setArcgisBasemap\(_arcgisCurrentBasemap\);/.test(block),
        'the stored basemap is re-applied to the map at boot');
    assert(!/World_Topo_Map|World_Terrain_Base|World_Terrain_Shaded_Relief/.test(block),
        'the retired topographic and terrain sheets are gone from the block');

    function boot(stored, legacy, refusing) {
        const made = [];            /* every layer the module is asked for */
        const onMap = new Set();
        let storageThrows = false;
        const storage = {
            getItem: (k) => (k === 'detectlab_arcgis_basemap_v1' ? stored : k === 'dl.sources.v1' ? legacy : null),
            setItem: () => { if (storageThrows) throw new Error('storage refused the write'); }
        };
        const sandbox = {
            console: { log: console.log, warn() { /* expected in the failure tests */ }, error() {} },
            localStorage: storage,
            document: {
                getElementById: () => null,
                querySelector: () => null,
                addEventListener: () => {}
            },
            DetectLabBasemaps: {
                DEFAULT: 'esri',
                normalizeKey: (key) => (KEYS.includes(key) ? key : 'esri'),
                createLayer(key, options) {
                    if (key === 'none') return null;
                    const layer = {
                        key,
                        options: options || {},
                        addTo(map) {
                            if (refusing && refusing.has(key)) throw new Error('sheet refused to load');
                            map.addLayer(layer);
                            return layer;
                        }
                    };
                    made.push(layer);
                    return layer;
                }
            },
            map: {
                createPane(name) { this[name] = { style: {} }; },
                getPane(name) { return this[name] || null; },
                hasLayer(layer) { return onMap.has(layer); },
                addLayer(layer) { onMap.add(layer); },
                removeLayer(layer) { onMap.delete(layer); }
            }
        };
        sandbox.window = sandbox;
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(block, sandbox, { filename: 'js/map-app.js#basemap-block' });
        return {
            sandbox, made, onMap,
            layerOf: (key) => made.filter((l) => l.key === key).pop(),
            /* The basemap keys on the map, in order: what a reader sees. */
            keys: () => Array.from(onMap).map((l) => l.key),
            failStorage() { storageThrows = true; }
        };
    }

    /* 1. The stored choice is applied: Bing in storage = Bing on the map,
     *    not Esri with a caption that lies. */
    {
        const env = boot('bing');
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'bing');
        assert.deepStrictEqual(env.keys(), ['bing'], 'the stored sheet is on the map after boot, and only it');
        assert.strictEqual(env.sandbox._satLayer, env.layerOf('bing'), '_satLayer follows the basemap');
    }

    /* 2. Fresh visitor boots on ESRI World Imagery, exactly as before. */
    {
        const env = boot(null);
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'esri');
        assert.deepStrictEqual(env.keys(), ['esri']);
    }

    /* 3. The picker path itself: a clean swap round trip, "None" included. */
    {
        const env = boot(null);
        assert.strictEqual(env.sandbox.setArcgisBasemap('google'), 'google');
        assert.deepStrictEqual(env.keys(), ['google'], 'Google swapped in');
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'google');
        assert.strictEqual(env.sandbox.setArcgisBasemap('none'), 'none');
        assert.deepStrictEqual(env.keys(), [], 'None leaves no basemap layer');
        assert.strictEqual(env.sandbox._satLayer, null, 'and nothing for the readers of _satLayer');
        assert.strictEqual(env.sandbox.setArcgisBasemap('esri'), 'esri');
        assert.deepStrictEqual(env.keys(), ['esri'], 'Esri swapped back');
    }

    /* 4. A sheet that refuses to load must not abort the swap or flip the
     *    state back — the 3D picker's catch used to be that abort. */
    {
        const refusing = new Set(['bing']);
        const env = boot(null, null, refusing);
        assert.doesNotThrow(() => env.sandbox.setArcgisBasemap('bing'),
            'the setter never propagates a layer failure');
        assert.strictEqual(env.sandbox.setArcgisBasemap('bing'), 'bing',
            'the setter still returns the key it applied');
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'bing');
        assert.deepStrictEqual(env.keys(), [], 'the old sheet is still removed');
        assert.strictEqual(env.sandbox._satLayer, null, 'no half-applied basemap is published');
        /* Recovery: the next pick works even after the failure — and the
         * failed one can be asked for again. */
        assert.strictEqual(env.sandbox.setArcgisBasemap('esri'), 'esri');
        assert.deepStrictEqual(env.keys(), ['esri']);
        refusing.delete('bing');
        assert.strictEqual(env.sandbox.setArcgisBasemap('bing'), 'bing');
        assert.deepStrictEqual(env.keys(), ['bing']);
    }

    /* 5. A storage write that throws cannot reach the caller (private mode,
     *    a full quota): the map still follows the choice made in the sheet. */
    {
        const env = boot(null);
        env.failStorage();
        assert.doesNotThrow(() => env.sandbox.setArcgisBasemap('googlesat'));
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'googlesat');
        assert.deepStrictEqual(env.keys(), ['googlesat'], 'layers swapped even when the choice cannot be stored');
    }

    /* 6. The stored key is validated: garbage — and the retired sheets —
     *    boot the default basemap. */
    {
        assert.strictEqual(boot('not-a-basemap').sandbox.getArcgisBasemap(), 'esri');
        assert.strictEqual(boot('topographic').sandbox.getArcgisBasemap(), 'esri');
        const env = boot('terrain');
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'esri');
        assert.deepStrictEqual(env.keys(), ['esri']);
    }

    /* 7. The sheet's old copy of the choice is read when the map's own key
     *    is not there yet (a browser that used the Sources sheet before). */
    {
        const env = boot(null, JSON.stringify({ base: { key: 'osm', period: 'prezent' } }));
        assert.strictEqual(env.sandbox.getArcgisBasemap(), 'osm');
        assert.deepStrictEqual(env.keys(), ['osm']);
    }

    /* 8. The module's own migration agrees with the block's expectations. */
    {
        const basemaps = require('./js/basemap-sources.js');
        assert.strictEqual(basemaps.normalizeKey('imagery'), 'esri');
        assert.strictEqual(basemaps.normalizeKey('topographic'), 'esri');
        assert.strictEqual(basemaps.normalizeKey('terrain'), 'esri');
        assert.strictEqual(basemaps.normalizeKey('bing'), 'bing');
        assert.strictEqual(basemaps.normalizeKey(undefined), 'esri');
        assert.deepStrictEqual(basemaps.ROWS.map((r) => r.key),
            ['historical', 'google', 'bing', 'esri', 'googlesat', 'osm', 'none']);
    }

    console.log('  ✓ the stored basemap is applied at boot and the setter cannot throw');
}

/* ═══════════════════════════════════════════════════════════
 * B. The 3D sync pass retries instead of freezing
 * ═══════════════════════════════════════════════════════════ */
{
    /* The poll commits the signature ONLY after a pass that really ran. */
    assert(/if \(runSync\('poll'\)\) state\.signature = signature;/.test(viewer),
        'the signature poll retries a failed pass on the next tick');
    /* Both event-driven entry points go through the guarded pass. */
    assert(/runSync\('scheduled'\)/.test(viewer), 'the 120 ms timer runs a guarded pass');
    assert(/function runSync\(reason\)/.test(viewer) &&
        /return syncLayers\(\) !== false;/.test(viewer),
        'runSync reports pass failure instead of letting it escape');
    /* The pass guards each phase and returns a status. */
    assert(/function syncLayers\(\) \{\s*\n\s*if \(!map \|\| !state\.open\) return false;/.test(viewer),
        'syncLayers reports its status');
    assert(/try \{ collectMirror\(\); \} catch/.test(viewer) &&
        /try \{ ensureBaseFallback\(\); \} catch/.test(viewer) &&
        /try \{ p = plan\(\); \} catch/.test(viewer) &&
        /try \{ applyDeck\(p\); \} catch/.test(viewer),
        'mirror, fallback, plan and ordering are individually guarded');
    /* The 3D bar has no basemap picker of its own any more: the deck follows
     * the 2D basemap through the mirror and the signature poll. */
    assert(!/syncBasemapSelect|map3d-basemap/.test(viewer),
        'the viewer renders no basemap picker');
    /* The basemap is the mirrored 2D layer — no registry copy of it — and
     * its key and revision are part of the signature the poll compares. */
    assert(!/desktopBasemapDefs/.test(viewer), 'no registry-drawn desktop basemap');
    assert(/signature \+= '\|basemap:' \+ basemap \+ ':' \+ basemapRevision\(\);/.test(viewer),
        'the poll signature carries the basemap key and what its tiles mean');
    assert(/if \(mirroredBaseItem\(\) \|\| basemapKey\(\) !== null\) \{/.test(viewer),
        '"None" stays none: no fallback imagery under a basemap the user chose');
    /* Failures are surfaced, not swallowed silently. */
    assert(/pushError\('sync' \+ \(reason \? ' \[' \+ reason \+ '\]' : ''\) \+ ': ' \+ msg\)/.test(viewer),
        'a failed pass is reported in status().errors');
    console.log('  ✓ every sync pass is guarded, reported and retried');
}

/* ═══════════════════════════════════════════════════════════
 * C. Cache wiring — the contract for anything touching these files
 * ═══════════════════════════════════════════════════════════ */
{
    const TAGS = {
        'js/basemap-ge-historical.js': TAG,
        'js/basemap-sources.js': TAG,
        'js/map-app.js': APP_TAG,
        'js/layer-registry.js': '20261226-bukowina1856-premium',
        'js/map3d-terrain.js': '20261226-hillshade-late-header',
        'js/terrain-options.js': '18',
        'js/visualization-modes.js': '20261226-pwa-hillshade-disc',
        'js/terrain-sources-ui.js': '20261224-zoom-clamp',
        'css/terrain-sheet.css': '15'
    };
    Object.keys(TAGS).forEach((file) => {
        const url = file + '?v=' + TAGS[file];
        assert(indexHtml.includes(url), 'index.html loads ' + url);
        assert(swJs.includes("'" + url + "'"), 'sw.js precaches ' + url);
    });
    /* The module builds the layers map-app.js puts on the map: before it. */
    assert(indexHtml.indexOf('<script src="js/basemap-sources.js') < indexHtml.indexOf('<script src="js/map-app.js'),
        'js/basemap-sources.js loads before js/map-app.js');
    assert(indexHtml.indexOf('<script src="js/basemap-ge-historical.js') < indexHtml.indexOf('<script src="js/basemap-sources.js'),
        'js/basemap-ge-historical.js loads before the module that asks it for tiles');
    const version = Number((swJs.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert(version >= 476, 'the shell cache moved to v476 (found v' + version + ')');
    console.log('  ✓ cache wiring: ?v=' + TAG + ', shell v' + version);
}

console.log('OK: the stored basemap is applied, the setter cannot throw, and a failed 3D sync retries.');
