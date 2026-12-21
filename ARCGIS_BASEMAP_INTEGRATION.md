# ArcGIS basemap integration (PR #283 fix — v184, gate layout v185, flat hand-off v186, retractable list v218)

## v476 — the basemaps are the terrain viewer's own

The base map is no longer "the three ArcGIS sheets". The Sources sheet's
**Default Basemaps** (Sources ▸ Basemaps and Overlays) offers the list of
Iconem's terrain-viewer, in its order and with its settings:

| Row | What it draws |
|---|---|
| **Historical Imagery** | one of three dated sources, each with its own date: Esri World Imagery Wayback, NASA HLS, Google Earth Historical |
| **Google Hybrid** | Google Maps satellite imagery with the road map's labels |
| **Bing Aerial** | Bing's one current mosaic (its capture date at the map centre is shown beside the row) |
| **ESRI World Imagery** | the default; its capture date is read from the newest Wayback release |
| **Google Satellite** | Google Maps satellite imagery without labels |
| **OpenStreetMap (OpenFreeMap Liberty)** | the OpenFreeMap Liberty vector style |
| **None** | no base imagery at all |

World Topographic, World Terrain and the sheet's satellite-period select are
gone. The Layers ▸ Satellite period slider was removed on 2026-12-21 as well
(it drew a second satellite image over the base); the Raster Basemap row now
offers the „Historical images” switch — see `SATELLITE_COPERNICUS_VHR.md`.
Mapbox, MapTiler and HERE are not offered, and Planet is left out.

- `js/basemap-sources.js` (new) builds the 2D layer for a key and resolves the
  dates; `js/basemap-ge-historical.js` (new) reads Google Earth's quadtree
  packets. `js/map-app.js` keeps the one key
  (`localStorage['detectlab_arcgis_basemap_v1']`, migrated from the sheet's old
  copy) and puts the layer on `pane_satellite` (z-index 398); the Raster
  Basemap fold, the sheet and the 3D view read and write it through
  `window.setArcgisBasemap(key)` / `window.getArcgisBasemap()`.
- **3D** mirrors that very layer — a dated release, a quadkey tile, a canvas
  tile — so the deck can never show a different basemap than the 2D map, and
  "None" stays none. OpenStreetMap is a vector style the mirror does not carry:
  3D installs its sources and layers (`ofm-liberty-*`), glyphs and sprite
  itself, and takes them off again when another basemap is chosen.
- Tiles a browser cannot read cross-origin (Google, Bing, the Wayback releases,
  NASA HLS) go through the 3D tile relay, whose allow-list now carries their
  hosts; Google Earth Historical's packets use its `?raw=1` passthrough. The 2D
  `<img>` tiles are unaffected.
- Checks: `node test-basemap-restore-and-picker.js`,
  `node test-desktop-3d-basemap.js`, and the Sources sheet in a real browser:
  `PUPPETEER_MODULE_DIR=… node test-terrain-sources-browser.js`.

## v474 — the switcher is gone; the terrain sheet picks the base map

The bottom-left switcher (`#arcgisBasemapCtrl`), its World Hillshade checkbox
and the country dock's World hillshade are **removed**. What is left of this
integration is the basemap stack itself:

- the three ArcGIS base maps (Imagery / Topographic / Terrain) stayed on
  `pane_satellite`, chosen with `window.setArcgisBasemap(key)` /
  `window.getArcgisBasemap()` (`js/map-app.js`, stored in
  `localStorage['detectlab_arcgis_basemap_v1']`) — *replaced in v476 by the
  list above; the two functions and the storage key are still the interface*;
- the only place that calls them is the terrain sheet — Visualization ▸
  **Raster Basemap** and Sources ▸ **Basemaps** (`js/terrain-options.js`,
  `js/terrain-sources-ui.js`). The 3D deck follows the 2D basemap through the
  mirror; its bar has no basemap row any more.

`test-arcgis-basemap-collapse.js`, `test-3d-basemap-button.js`,
`test-desktop-3d-basemap-row.js`, `test-3d-switch-base-layer-column.js` and
`tools/basemap-control-preview.html` described the removed control and were
retired with it (`test-3d-switch-anchor.js` covers the switch's new anchor). Everything below is the
history of the switcher.

## v218 — the base-map options are a retractable list

The three base maps (**Imagery / Topographic / Terrain**) used to be a
permanent block of three buttons plus a hillshade row in the bottom-left glass
control — four lines of map chrome that are needed only while the base map is
being chosen. They now live in a **retractable list**:

- the control shows **one header row**: the layers icon, the **name of the
  active base map**, and a chevron. Folded — the default state — the control is
  a single line tall, on desktop and on a phone alike;
- **clicking the header unfolds the list** (Imagery / Topographic / Terrain,
  the World Hillshade checkbox, and the Danish base maps mirrored by
  `js/danish-layers.js` — they are inserted next to the hillshade row, so they
  fold with it);
- **choosing a base map applies it and folds the list again**, so the control
  never stays open over the map; a **click elsewhere on the page** or the
  **Escape key** also folds it;
- the header caption is re-painted by `_syncArcgisBasemapControl()` whenever the
  base map changes, so the retracted row always names the base map actually on
  screen — and it follows the RO/EN language switch like everything else.

Implementation: `js/map-app.js` (`addArcgisBasemapControl()`), styles in
`index.html` (`.arcgis-basemap-ctrl.is-open .arcgis-basemap-list`). The list is
scriptable through `window.setArcgisBasemapListOpen(open)` /
`window.toggleArcgisBasemapList()`. The control still sits bottom-left, clear of
the search bar, the layer panel and the PWA action dock.

Regression checks (both retired in v474, with the control):
`node test-arcgis-basemap-collapse.js` ran the real control in jsdom (folded by
default, the header caption names the active base map, unfold / refold, a
choice applies *and* folds, outside click and Escape fold, the Danish anchor
lands inside the list, and the CSS contract).
`tools/basemap-control-preview.html` rendered the control standalone over a real
Esri tile for manual inspection.

## v185 — country gate "black screen" fix

After v184 the country gate could open as a flat black panel with only the
country list: `#globeGateArcGIS` is the SceneView's own container, so the SDK
tags it with `.esri-view` (`display: flex`), and the gate CSS overrode that with
`display: block`. `.esri-view-root` (`flex: 100%`) then collapsed to 0 px, the
SDK kept its 300×150 fallback canvas and never resized it, and nothing was
drawn. v185 keeps `display: flex` on the ArcGIS host, restates the view-root
sizing in the gate stylesheet, and has `js/globe-arcgis-gate.js` measure the
drawable surface after `open()` — repairing the layout once and, if it is still
collapsed, rejecting so the gate opens the canvas globe instead of an empty
screen. Full explanation and the regression checks:
`GLOBE_COUNTRY_GATE.md` → “Drawable-surface guard”.

PR #283 replaced the working map with an embedded ArcGIS SceneView atlas
(`europe-roman-atlas.html?embed=1` in an iframe with `z-index: 10050`) and put
the whole DetectLab interface (tabs, search, layer panel, country dock,
country gate, APM/LIDAR/historical/DARE/report/offline layers) behind a
“2D map & layers” toggle. That integration broke the acceptance rule that the
DetectLab interface must stay primary, visible and functional.

## What v184 does

**Only the basemap engine was replaced; the app is not.**

- The DetectLab Leaflet map is again the **primary, always-visible** interface:
  the map tabs (Free Preview / Vreme), the search bar, the full layer panel
  (tabs, categories, sublayers, visibility + opacity), APM, LIDAR, historical
  maps, DARE/Roman layers, reports and offline maps all behave as before the
  PR. The iframe stage and the 2D/3D mode toggles are removed from
  `index.html`; nothing with a high `z-index` covers the panels or buttons.
- The **basemap engine is the ArcGIS basemap stack** *(v476: the terrain
  viewer's default basemaps, see the top of this file)* (the retired MapLibre 3D
  globe, `js/globe-base-layer.js` + `js/maplibre-gl.js` +
  `js/leaflet-maplibre-gl.js`, is not restored — it is the old basemap
  implementation the ArcGIS variant replaces). The same Esri tile services the
  SceneView atlas uses, served as plain Web Mercator tiles on the existing
  `pane_satellite` (z-index 398, below every data pane):
  - **Imagery** — `World_Imagery` (default, keeps the historical `window._satLayer`
    contract and offline satellite tiles; the “Istoric” Copernicus slider was
    removed on 2026-12-21);
  - **Topographic** — `World_Topo_Map`;
  - **Terrain** — `World_Terrain_Base` + `World_Terrain_Shaded_Relief`;
  - **World Hillshade** (30 m relief overlay) — shared with the country dock
    checkbox via `window.toggleWorldHillshade`. *(Both removed in v474.)*
  A compact bottom-left Leaflet control (`#arcgisBasemapCtrl`,
  `js/map-app.js`) switched the basemap and toggled the hillshade; the choice
  persists in `localStorage`. *(The control was removed in v474; the choice is
  made in the terrain sheet.)*
- The **country gate** (lazy ArcGIS **SceneView** renderer
  `js/globe-arcgis-gate.js` + canvas fallback `js/globe-country-picker.js`),
  the **country dock** (`js/country-dock.js`: country switcher, “Exit view”;
  its World hillshade was removed in v474), the locked country view, the country-scoped layer
  window and the search bar's country-aware lookup are restored exactly as
  before the PR (`DetectLabGlobeGate.attach(map)` +
  `DetectLabCountryDock.attach(map)` in `js/map-app.js`).
- The **full-screen ArcGIS SceneView atlas** (`europe-roman-atlas.html`:
  SceneView, Imagery/Topographic, hillshade, 3D elevation terrain, DARE/Roman
  layers) is kept as an **optional new-tab experience** from the map header
  (“3D ArcGIS atlas”) and the top nav (“Roman Atlas”) — it never replaces or
  covers the main interface. `js/atlas-shell.js` (the iframe message bridge)
  stays in the repo and in the PWA precache for that page bundle, but is no
  longer loaded by `index.html` because the page no longer embeds an iframe.

## Why the SceneView is not the main map's engine

An ArcGIS **SceneView** is a standalone WebGL scene: it renders only ArcGIS
SDK layers (tiles, vector/feature layers, graphics). The DetectLab overlay
stack — APM rasters, ~10 national LIDAR WMS/WMTS services (some with custom
`createTile` canvas rendering), Copernicus VHR mosaics, historical scans,
DARE/AWMC vectors, Patrimoniu clusters, trail recording, the measure control,
the offline-tile manager — is built on the **Leaflet** API on a shared
Web-Mercator projection. A SceneView cannot host those Leaflet layers, and
compositing one inside the map area would put the whole analytical stack
(plus the country lock) behind a second rendering engine, which is exactly
the covering-iframe situation v183 introduced. So:

- the **2D ArcGIS tile basemap** hosts all existing Leaflet layers on the
  working map (they stay 100% functional);
- the **3D SceneView experience** (elevation terrain, 3D globe, Roman layers)
  stays available in the two ArcGIS views above (gate + full-screen atlas).

Known, accepted differences vs. the pre-PR 3D globe: the selected-country
outline is no longer projected with a globe camera — `js/globe-country-picker.js`
uses Leaflet placement (`L.geoJSON`/`L.rectangle` in `pane_country_bounds`), and
the canvas-drawn LIDAR sources no longer need the zoom-11 gate because there is
no permanent globe camera to drift from.

## v186 — seamless 3D gate to flat 2D country view

The ArcGIS SceneView and canvas globe are temporary selection surfaces, not the
selected-country basemap. On a direct globe click, `selectCountry()` first calls
`prepareFlatMapTransition()` in `js/globe-country-picker.js`. That routine:

1. switches the flat map to the same World Imagery service, stops stale Leaflet
   motion, invalidates its size, and starts an animated `fitBounds()` to the
   selected country's bounds;
2. records the fit zoom so `restrictLeafletToCountry()` can apply the lock
   without starting a second camera movement;
3. runs concurrently with ArcGIS `goToCountry()` or the canvas `flyTo()`;
4. keeps the final 3D renderer visible while the gate fades for 720 ms, then
   destroys the ArcGIS view and hides the gate.

Both renderer paths therefore reveal the same country in the flat Leaflet/Web-
Mercator view. The country lock, persistence, layer filtering, bounds overlay,
and dock remain unchanged. A country selected from the dock skips the 3D gate
and continues on the ordinary 2D working-map path.

## PWA / service worker

- `sw.js` is bumped to **v187** (`detectlab-v187-flat-country-handoff`, replacing
  `detectlab-v186-country-click`), so installed PWAs pick up direct
  click-to-select and the staged 3D-to-flat-2D hand-off along with the v184
  integration.
- The retired MapLibre/globe assets stay out of the precache; the restored
  gate/dock assets and the new `js/map-app.js?v=20261011-arcgis-basemap`
  are precached; the atlas page assets remain precached.
- In installed PWA mode the map header (tabs) is hidden by design, exactly as
  before the PR — the floating PWA controls carry those actions. *(The basemap
  switcher that stayed visible bottom-left was removed in v474.)*

## Verification

- `node test-arcgis-primary-atlas.js` — integration checks for this fix
  (primary UI, no iframe, ArcGIS basemap stack, SceneView preserved).
- `node test-globe-arcgis-gate.js` — v185: the gate keeps the SceneView's
  `display: flex` contract, the adapter refuses a collapsed (undrawable)
  surface and repairs the layout once before falling back to the canvas globe.
- Restored suites: `test-globe-arcgis-gate.js`, `test-globe-canvas-picker.js`,
  `test-country-dock.js`, `test-country-layer-filter.js`,
  `test-globe-lockin-logic.mjs`.
- Updated: `test-historical-eu-maps.js`, `test-roman-reference-layer.js`
  (map-app version). `test-sat-historic-periods.js` (2D satellite base) was
  retired on 2026-12-21, with the period slider it tested.
- Not restored (they test the deliberately retired MapLibre globe engine):
  `test-globe-base-layer.js`, `test-globe-raster-twin.js`,
  `test-globe-outline-projection.js`, `test-lidar-canvas-zoom-gate.js`,
  `test-base-satellite-native-zoom.js`.
- Full run: 77/77 non-network suites pass in the sandbox
  (13 jsdom suites included); browser-level visual inspection of the ArcGIS
  tile rendering needs a normal browser session (desktop + `?pwa=1`).
