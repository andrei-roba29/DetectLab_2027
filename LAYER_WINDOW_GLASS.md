# The layers window: one glass pane, glass rows, and a tile photo per sheet

Phase 2 of the 2026-10-25 glass release (phase 1 — the map buttons and the
Google-Earth compass — is described in `MAP_CONTROLS_GLASS_COMPASS.md`).

Three things changed in `#transpPanel`:

1. the **window** is the same translucent violet glass as the map controls;
2. **every row in it** — the top-level `.transp-layer-row` *and* the nested
   rows the `*SubLayers` accordions render — is the same material;
3. every **historical-map row** carries, as its own background, **a photo of
   one of its own tiles**, mean-ed out under a violet wash so the switch, the
   slider, the info button and the labels stay readable on top of it.

## 1. The window

`css/styles.css` § `.transp-panel`. The near-opaque navy slab
(`rgba(10,20,42,.97)` → `rgba(6,14,30,.97)`, `blur(20px)`, sky-blue border) is
replaced by the control tokens:

| Property | Before | Now |
|---|---|---|
| tint | two opaque navy stops | `rgba(20,14,34,.66)` → `rgba(12,9,24,.76)` |
| violet wash | `rgba(107,63,160,.16)` | `rgba(107,63,160,.30)` top-right + `rgba(126,94,214,.16)` bottom-left |
| frost | `blur(20px)` | `var(--ctl-blur)` — `blur(18px) saturate(150%)` |
| edge | `1px solid rgba(184,216,240,.16)` | `1px solid var(--ctl-border)` |
| drop | `-10px 0 40px rgba(0,0,0,.55)` | `-10px 0 40px rgba(4,6,18,.42)` + inner highlight |

The two tint stops are **custom properties** (`--panel-top-alpha`,
`--panel-bottom-alpha`) because of the LiDAR / archeology drag path: it drops
the panel's backdrop blur for performance on a phone, and a translucent pane
without its frost would flash much darker. That rule now thickens the tint to
`0.92 / 0.94` for the duration of the drag instead, so the window still reads
as the same window while the per-frame re-blur work is gone.

The tab row below the title uses the same tokens (idle `--ctl-bg`, hover
`--ctl-bg-hover`, active `--ctl-bg-engaged`), so the three tabs are the same
material as the rows under them.

In the installed PWA (`index.html`, `body.is-pwa .transp-panel`) the panel
uses a uniform opaque `rgb(20,14,34)` color from top to bottom, including the
safe-area clearance. The opaque fill prevents the map beneath from changing its apparent color. Backdrop blur remains disabled for mobile performance,
and the bottom padding still keeps the last controls above the system bar.

## 2. The rows

`css/styles.css` § `.transp-layer-row, .dl-sublayer-row` — one rule, one
material: `var(--ctl-bg)`, `var(--ctl-border)`, `var(--ctl-radius)`,
`var(--ctl-shadow)`, and the `--ctl-bg-hover` / `--ctl-border-hover` /
`--ctl-shadow-hover` set on hover.

The nested rows (the sheet rows inside `#histPremiumSubLayers`,
`#histSubLayers`, `#lidarSubLayers`, `#romanSubLayers`, the country groups —
any element inside an element whose id ends in `SubLayers` that owns a layer
control) had **no box at all** before: they floated bare on the panel. They
are tagged `.dl-sublayer-row` at runtime by `js/layer-panel-rows.js` (the rows
are static markup plus several generators, so a CSS-only selector would have
had to enumerate every container and would have caught the accordion wrappers
too), and get the compact cut of the same box: 10px radius, `10px 11px 12px`
padding.

**The rows carry no `backdrop-filter` of their own.** The window above them
already creates a backdrop root, so a row-level blur would only re-blur the
pane's own flat tint — invisible — while every row still bought a compositing
layer. On a phone that is dozens of layers over a live map, exactly the cost
the LiDAR drag path had to work around. Translucency + the hairline violet
edge + the inner highlight are what make a row read as glass inside the pane.

The CENAGIS catalogue rows (`js/historical-eu-maps.js` `renderUi()`) are
generated with their own dark inline box; `js/layer-panel-rows.js` drops the
whole `style` attribute on them rather than fighting it with `!important` (a
style parser is free to expand `background`/`border` into longhands, so
removing them one by one leaves half a box behind).

## 3. The tile photo

`js/layer-panel-rows.js` — new file, loaded after `js/layer-registry.js`
(`index.html`) and precached by `sw.js`.

* A row opts in with `data-preview-layer="<registry layer id>"` (29 rows in
  `index.html`: the three free historical rows and the 26 premium sheets), and
  since 2026-11-15 also the six rows `js/danish-layers.js` generates for
  Denmark's **Historical maps** section (`danish.dtk25`, `danish.hist_hoeje`,
  `danish.hist_lave`, `danish.hist_preussen`, `danish.topo4cm_1953_1976`,
  `danish.topo4cm_1980_2001`). CENAGIS catalogue rows are resolved from their
  own `data-map-id` as `cenagis.<key>`, so the whole country catalogue gets
  photos without a second copy of anything. Albania's tile-only historical
  rows opt in with `data-preview-wmts`; the preview uses a real EPSG:4326 WMTS
  tile for that exact layer, including `hartat_historike:italiane_100k`.
* Which rows are *historical-map* rows is the registry's answer, not a list
  kept here: the two Romanian groups (`hist-free`, `hist-premium`), plus any
  layer whose own country config files it under a Historical maps section —
  mirrored as `panelGroup: 'historical'` (`isHistoricalSheet()`). A Danish
  sheet previews through the same-origin `/api/geo/dk-dtk25` proxy that draws
  it, so its row photo needs no credential either; a deployment without
  `DATAFORSYNINGEN_TOKEN` answers 503, the image fails once, and the row stays
  plain glass. The LiDAR, heritage and orthophoto rows of the same country
  module are not sheets and are left alone.
* For registry-backed historical layers, the URL is built from **the layer's
  own definition** in `js/layer-registry.js` — never from a second endpoint
  copy:
  * `kind: 'xyz'` / `'arcgis-image'` → the layer's own tile template, filled
    with the `{z}/{x}/{y}` of the tile under the sheet (ArcGIS templates are
    `{z}/{y}/{x}`; the template decides the order). The preview zoom is
    `min(maxNativeZoom, 13)`, clamped into `[minZoom, maxZoom]`.
  * `kind: 'wms'` → a 168×96 `GetMap` over the middle of the sheet, in
    `EPSG:3857`, `srs=` for 1.1.x and `crs=` for 1.3.0 (`wmsPreviewUrl()`).
    The `_2180` CENAGIS mosaics are asked exactly the way the 2D map asks them
    (3857 request, the GeoServer re-projects). A mosaic may declare extra
    points in `SPARSE_PREVIEWS` — the scanned Danish series are sheet-by-sheet,
    so one town can sit in a gap — and each becomes one more window the loader
    tries in order; `zooms` in that table stays XYZ-only.
  * The anchor is the centre of the layer's `bounds`; the 26 layers whose
    definition carries no box have an explicit anchor in the module's
    `ANCHORS` table (a town inside that sheet's footprint) — the 20 Romanian
    ones plus the six Danish sheets, whose country-wide box would centre in
    the Kattegat and whose Prussian series only exists for South Jutland
    (Aabenraa, not Aarhus). The test fails if a new historical layer has
    neither.
* `css/styles.css` § `[data-row-preview]` paints it: `::before` is the photo
  (`blur(7px) saturate(.45) brightness(.72)`, `opacity .7`, clipped back to
  the row radius), `::after` is the violet fade over it, and every direct
  child is lifted to `z-index: 1`.
* Loading is lazy and fail-soft: nothing is fetched while the window is
  closed, collapsed accordions and hidden tabs are skipped (`getClientRects`),
  at most 4 requests are in flight, each row remembers it was already tried
  (`data-row-preview-state`), and the photo only lands on the row once the
  image really loaded. A service that is down leaves the plain glass row —
  never an empty frame.

To see it without the app: `preview/layer-window.html` (outside the repo,
built by `preview/build-layer-window.py`) assembles the real panel markup over
the real stylesheets and modules.

## 4. Assets

`index.html` loads `js/layer-panel-rows.js?v=20261025-layer-glass` and re-tags
the skin set (`css/styles.css`, `css/tutorial.css`, `css/offline-maps.css`,
`css/map3d-terrain.css`, `js/tutorial.js`) to the same tag — the release tag
moves from `20261025-glass-controls` to `20261025-layer-glass`. The same URLs
are appended to `PRECACHE_URLS` in `sw.js` and `CACHE_NAME` moves to
`detectlab-v270-layer-glass`. `js/layer-registry.js` and
`js/historical-eu-maps.js` are **not** retagged: the row chrome reads the
registry, it does not edit it.

The 2026-11-15 release (Denmark's generated rows) re-tags four assets to
`20261115-danish-panel-rows` and appends them to `PRECACHE_URLS`, with
`CACHE_NAME` at `detectlab-v425-danish-panel-rows`:
`js/layer-panel-rows.js` (the sheet test + the Danish anchors),
`js/layer-registry.js` (it now mirrors the config's `panelGroup`),
`js/danish-layers.js` (it tags the rows it builds, and stops building the
leading marker) and `css/styles.css` (the marker's two dead rules).
`js/danish-layers.config.js` is untouched: `panelGroup: 'historical'` was
already there, driving the panel order.

## 5. Tests

`test-layer-panel-rows.js` (new):

* the window and both row kinds share the `--ctl-*` material, the window is
  translucent (`< .8` alpha stops) and the old `rgba(10,20,42,.97)` slab is
  gone;
* rows add no second blur layer inside the blurred pane;
* the photo is `var(--row-preview)`, blurred/desaturated/dimmed, violet-washed
  and lifted children above it;
* all 29 tagged rows resolve to a URL from their own registry definition; every
  bounded pyramid's preview tile decodes back to a point inside that layer's
  own `bounds`; unbounded layers are anchored; WMS previews carry the right
  `GetMap` parameters (`srs` vs `crs`, the layer's own endpoint);
* the six Danish sheet rows (generated at runtime, so loaded into the test's
  sandbox from `js/danish-layers.config.js` in the page's own order) resolve to
  a `GetMap` over their anchor town through the same-origin proxy — while the
  Danish LiDAR, heritage and orthophoto rows resolve to nothing at all;
* the loader is lazy, capped, fail-soft and remembers failures;
* cache-busting / precache / shell version wiring.

The tag bump touches the tests that pin `?v=20261025-…`: they were updated in
the same pass (`test-map-control-spacing.js`, `test-map3d-terrain.js`,
`test-mobile-fullscreen-controls.js`, `test-country-layer-filter.js`,
`test-country-exit-3d-stack.js`, `test-lidar-3d-focus.js`,
`test-3d-basemap-picker-lidar.js`, `test-3d-switch-base-layer-column.js` (retired in v474, replaced by
`test-3d-switch-anchor.js`),
`test-map3d-mobile.js`, `test-map3d-slider-layout.js`,
`test-basemap-restore-and-picker.js`).

## 6. Gestures defrost the glass — `body.map-gesturing`

Every backdrop-filter in the window (and across the chrome) re-blurs its
background on every composited frame. A map gesture animates the whole map —
with the Sat60/WMS stacks on, hundreds of heavy tiles — under that glass, which
is the GPU spike Android reported as "the screen starts glitching" (and the
same surfaces are the ones that stop painting when the compositor gives out —
"the panel goes fully transparent"). So for the duration of each gesture the
glass is dropped, exactly like the LiDAR/Arch distance-drag block does for its
drag:

* `js/tile-perf.js` (§7a of the governor) toggles `body.map-gesturing` from
  the shared `activity()` hook — every `zoomstart / movestart / zoomanim /
  move / zoom / zoomend / moveend` re-arms it — and lifts it after
  quiet window + CSS tile fade + margin through a self-healing timer (a cut
  event chain cannot leave it stuck). Low-power devices by default:
  `window.DLTILE_PERF = { gestureGlassOff: true|false }` overrides;
* `css/styles.css`: `body.map-gesturing *` sets
  `backdrop-filter: none !important` (covers the `--ctl-blur` consumers and
  the hard-coded `blur()` rules alike), and `body.map-gesturing .transp-panel`
  raises `--panel-top-alpha / --panel-bottom-alpha` to 0.92 / 0.94 with the
  darker edge shadow — the pane stays readable without the blur instead of
  turning into a sharp map overlay;
* the installed-PWA rule in `index.html` (`body.is-pwa .transp-panel`) already
  ships the panel without a backdrop filter, so there the gesture only defrosts
  the surrounding chrome.

The zoom transitions themselves are untouched: the animation is the feature,
only its backdrop work is dropped. Shipped with shell
`detectlab-v295-android-zoom-glass` (`?v=20261029-android-zoom-glass` on
`css/styles.css`, `js/tile-perf.js`, `js/map-app.js`); covered by
`test-tile-perf.js` §12 and the fail-open tests in `test-layer-visibility.js`.
