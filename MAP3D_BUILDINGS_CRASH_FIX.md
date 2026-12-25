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
