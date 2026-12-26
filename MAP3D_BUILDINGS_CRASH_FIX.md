# 3D crash with Buildings (Overture) / VIDA on — fix + terrain-viewer parity audit

Reported: opening 3D mode with **Clădiri (Overture)** or **VIDA** on crashed
the app, while doing exactly the same in Iconem's terrain-viewer
(https://github.com/iconem/terrain-viewer) worked.

## Diagnosis (reproduced in a real browser, stub PMTiles served locally)

With Overture on, the sequence open-3D → close-3D froze the page for ~19 s in
MapLibre's `Map.remove()` (`_cleanupContainer`, after `loseContext()`). The
canvas had been rendered on by the landmarks library's three.js renderer
(RoofsLayer), and destroying such a context stalls the tab — on a phone that
reads as a crash. Terrain-viewer never hits it because it never destroys its
map: it keeps one map alive and only unmounts layers (upstream comment:
"removing the custom layers runs the library's onRemove … and the last one
disposes the view's three.js renderer"). DetectLab recreated the 3D map on
every close, so every close with the roofs/trees renderer created stalled.

Two adjacent defects found while reproducing:

- **`setFilter` loop**: `ensureWall` compared `map.getFilter()` (`undefined`
  for "no filter") against `null`, so it called `setFilter` on every
  `styledata`, each firing the next — a permanent styledata churn with
  Overture on (wall-parts).
- **Geometry capture bug** in `js/landmarks-tiles.js`: geometries were captured
  through one shared `var`, so vt-pbf encoded every feature with the *last*
  feature's geometry. Upstream uses a per-iteration `const`.

VIDA alone never froze (no custom layers) — the reported VIDA crash is the
same session state (the renderer created once Overture was used).

## Fix

- **`js/vector-basemap.js`**
  - `detach3D(map)` — upstream unmount cleanup: styledata handler off first,
    then custom layers (trees, roofs — their `onRemove` disposes the three.js
    renderer while the map is healthy), walls, VIDA, roads, then sources.
    Idempotent. Called by the 3D view's `close()` before anything else.
  - `usedThreeOn(map)` — marks maps the three.js renderer drew on (roofs/trees
    added). The 3D view parks such a map across close instead of destroying
    it and reuses it on the next open with a fresh style (`setStyle`): same
    canvas, no teardown stall — the upstream lifecycle.
  - Live theme/season/density moved out of `sync3D` (which runs on every
    `styledata`) into `liveUpdate3D`, upstream's separate effects: applied
    only when the value changed.
  - Trees decoupled from the Overture toggle (upstream `treeSource` depends
    on the Trees switch + Protomaps key only; keyless trees still read
    Overture's base theme of the resolved release).
  - Liberty sprite parity with upstream `lib/style-overlay.ts`: `acquireSprite`
    (as `"default"`, else prefixed id), `withSprite`/`prefixImage` on the
    Liberty layers, `releaseSprite` on removal. Previously the 3D Liberty
    icons referenced a sprite the style never had.
  - Filter comparison normalized (`undefined` ≡ `null`) — kills the loop.
- **`js/map3d-terrain.js`**
  - `close()`: `DetectLabVectorBasemap.detach3D(map)` first; if the map drew
    the three.js renderer (`usedThreeOn`), park it (`state.parked`) instead
    of `map.remove()`; all other teardown unchanged.
  - `openNow()`: a parked map is reused — fresh `buildStyle`, camera jump,
    resize; fresh-only wiring (controls, context-loss watchers, handlers)
    registered once, with new firstSync triggers for the new generation.
  - `fail3D()`: a parked map that failed to return is destroyed for real so
    the retry gets a fresh canvas.
- **`js/landmarks-tiles.js`**: per-feature geometry capture (`withGeometry`),
  exactly upstream's `const geometry` semantics.
- **`sw.js`**: `CACHE_NAME` bumped to `detectlab-v521-buildings-3d-park` so
  installed PWAs pick up the fixed files.

## Upstream parity audit (borrowed sections vs iconem/terrain-viewer)

Aligned exactly: Overture/VIDA source specs (min/maxzoom, release resolution
+ fallback `2026-11-18.0`), VIDA category colors, wall layers + filters,
RoofsLayer/TreesLayer options (`farCutoff:false`, `wind:{strength:0}`,
fields for flat/inferred, keep-layers for overscaling), season mapping,
`tvlandmarks://` rewrite semantics + 24-tile cache, glyphs routing
(`dlfonts://`), Liberty layer cloning, sprite handling (above), cleanup
order (above), landmarks tile rewrites (after the geometry fix).

Kept, documented DetectLab adaptations: tile rewrites run on the main thread
(not a worker); season `"sun"` uses today's date (no sun-date setting to
read); layers insert before the first symbol layer (DetectLab's style has
no `VECTOR_OVERLAYS` slot layer); the 2D Leaflet overlay mirror and the
flat 2D fills are DetectLab's own (terrain-viewer has no 2D map).

## Verification

- Browser harness on the real app (PMTiles stubbed locally): open → close
  with Overture went from a ~19 s freeze to ~0.2 s; close → reopen reuses
  the parked canvas and the roofs/walls return; VIDA-only and trees-only
  (Overture off) close instantly; zero `setFilter` churn.
- `test-vector-basemap.js` (extended: sprite helpers, detach order/idempotence,
  hook/unhook, lifecycle pins), `test-landmarks-tiles.js` (extended:
  per-feature geometry regression), `test-map3d-terrain.js`,
  `test-map3d-startup.js`, `test-map3d-mobile.js`, `test-map3d-live-lighting.js`,
  `test-lidar-3d-focus.js`, `test-terrain-gl.js`, `test-layers-off-at-entry.js`,
  `test-pwa-shell-refresh.js`, `test-drawing-window-pin.js` — all pass.
  (`test-search-exit-3d.js` fails identically on the base commit — pre-existing.)

## Follow-up (v527): no globe in 3D, one persistent map — full upstream 3D parity

Reported again: the app still crashed in 3D with Clădiri (Overture), Clădiri
VIDA and Drumuri + etichete OSM (Liberty) on. The remaining divergences from
terrain-viewer's 3D mode (`components/TerrainViewer.tsx`, jo-chemla/terrain-viewer)
were:

1. **Globe projection.** DetectLab's 3D opened with MapLibre's `globe`
   projection (`state.globe = true`); upstream's `3d` view mode is flat
   Mercator (`projection={state.viewMode === "globe" ? "globe" : "mercator"}` —
   globe is a separate mode there, never the terrain mode). The globe
   transform is what the landmarks three.js layers (RoofsLayer/TreesLayer,
   fed by MapLibre's Mercator tile matrices) and the terrain
   render-to-texture churn on. DetectLab's 3D now fixes `mercator` in the
   style and re-asserts it after style reloads; `setGlobe()`/`getGlobe()`
   stay on the public API but always answer `false`. (The 2D country-picker
   globe is a different widget — Leaflet/ArcGIS — and is untouched.)
2. **Map destruction.** Only three.js-used maps were parked; every other
   close still ran `map.remove()` and the next open built a fresh map (new
   GL context, new terrain RTT, fresh protocol state), with VIDA/Liberty
   sessions on exactly that path. Upstream keeps one map per view for the
   session and only mounts/unmounts layers. `close()` now always detaches
   the vector layers upstream-order, parks the map (it hides with the
   surface) and never destroys it; `openNow()` reuses it with a fresh
   style. Only `fail3D()` destroys a parked map, so a retry gets a fresh
   canvas. Two guards come with it: the camera is handed back to the 2D
   map only when a live view closes (`wasOpen`), so the pre-open reset of
   the parked map cannot snap the user's current 2D pan to the last 3D
   camera; likewise `detectlab:3d-closed` is announced only on a live
   close.
3. **Liberty install churn.** `sync3D` runs on every `styledata` and used
   to queue a fresh `loadLiberty().then(buildRoads3D)` callback each time,
   re-running sprite acquire + glyph routing + ~110 layer specs on the
   map's busiest moments. The fetched style is now cached
   (`libertyStyle3D`) and `buildRoads3D` runs only while the map's
   `dl3d-osm` source is missing (first install or a fresh style).
4. **`rollEnabled: false`** at construction, as upstream: no Ctrl+drag
   horizon roll on a pitched terrain camera.

Verification: `test-map3d-terrain.js` (projection fixed Mercator, roll off,
status reports `globe.on === false`), `test-vector-basemap.js` (close never
calls `map.remove()`, always parks, camera hand-back gated on a live close,
Liberty install cached/guarded), `test-map3d-startup.js`,
`test-map3d-mobile.js`, `test-lidar-3d-focus.js`, `test-lidar-combo-pwa.js`,
`test-basemap-restore-and-picker.js`, `test-drawing-window-pin.js` — all pass.
Tags: `map3d-terrain.js`/`vector-basemap.js` → `20261226-no-globe-3d`; cache
`detectlab-v527-no-globe-3d`.

## Follow-up (v529): the loading veil that never lifted

Reported: 3D stuck forever at “Se descarcă MapLibre GL și modelul de
elevație.” Two causes, both in the open path:

1. **Parked-map first-sync consumption.** Since v527 every close parks the
   map, so every reopen reuses it. The first open's `styledata` handler set
   `state.firstSyncDone = true` *before* calling its own generation's
   `firstSync()`, which then returned on the generation guard — leaving
   `firstSyncDone` true, so the current generation's handler, the `idle`
   veil-hide and even the 2.5 s safety timer all stood down. The veil could
   never lift on a reopened (parked) map. The done-mark is now behind the
   generation check in both handler sets, and the reuse branch registers
   its own generation-bound `idle` veil-hide.
2. **The DEM gated the map.** `openNow()` awaited
   `Promise.all([loadMapLibre(), resolveTerrain()])`, and the LiDAR branch
   of `resolveTerrain()` reads the archive header with no timeout — a slow
   or silent storage backend pinned the veil indefinitely. Upstream never
   waits: its `<Map>` mounts at once and `applyTerrain` sets the terrain
   when the `terrainSource` source appears. DetectLab now does the same:
   the map is built as soon as the SDK arrives (with the synchronous DEM
   descriptor, or none while the header is in flight), `resolveTerrain()`
   runs alongside, and the new `applyResolvedTerrain()` switches the
   terrain source — LiDAR PMTiles + hillshade layer included — when it
   settles, generation-guarded. The header read is additionally bounded
   (10 s race → flat open with the reason reported).

Verification: `test-map3d-terrain.js` (no DEM gate in `Promise.all`,
`applyResolvedTerrain` present, header timeout, generation-checked
done-mark), `test-map3d-startup.js`, `test-map3d-mobile.js`,
`test-lidar-3d-focus.js`, `test-vector-basemap.js` — all pass. Tags:
`map3d-terrain.js` → `20261226-3d-open-fix`; cache
`detectlab-v529-3d-open-fix`.
