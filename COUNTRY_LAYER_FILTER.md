# Country-scoped layer window + visible country bounds

## What changed

Selecting a country now *scopes* the layer catalogue to **that country's own
layers** and keeps the selection visible on the map:

- **The layer window only offers the layers that are aferente țării selectate.**
  Membership is decided by **country attribution**, not by rectangle
  intersection: after a selection, every row in `#transpPanel` that is not
  attributed to the selected country gets `.country-layer-unavailable` and is
  hidden (CSS rule under `#transpPanel.country-filter-active`). Neighbouring
  countries' rows never leak in just because their published box grazes the
  country's bbox or because those countries are visible at the edges of the
  locked viewport:
  - **National services are strictly their own country.** The European LiDAR
    rows (`js/map-app.js` `LAYER_COUNTRIES`) — Denmark · DHM, Sweden ·
    Lantmäteriet, France · IGN MNT, Switzerland · swisstopo, Norway, Poland,
    Netherlands, Spain, UK — show ONLY for their own ISO. Italy selected →
    **no** France/Switzerland rows (their boxes reach Italy's bbox but the
    services carry zero Italian data); Denmark selected → **no** Sweden/Poland
    rows (their boxes clip Denmark's bbox at Bornholm/Zealand).
  - **Hillshade LiDAR derivate** (MapTiler Hillshade,
    `api.maptiler.com/tiles/hillshade`, transparent shaded-relief raster
    tiles) is **ONE continent-wide row**, not a per-country one. It used to be
    duplicated as `derivate<ISO>` for every European country, but the service
    is a single GLOBAL raster: all 50 copies requested exactly the same tiles,
    so the panel showed "Hillshade LiDAR derivate" once per country whose box
    touched the viewport (the same layer, tripled) and every extra toggle added
    another identical overlay. It is now a single `LIDAR_SUB_LAYERS.derivate`
    layer with a continent box in `LIDAR_DERIVATE_BOUNDS`, rendered as one row
    (`#lidarDerivateRow`) inside `lidarEuropeanSubLayers`, declared
    `countryIndependent` so every country view keeps it — a global shaded-relief
    overlay belongs to every European country and never leaks a *national*
    service into the wrong ISO. The layer also carries `maxNativeZoom: 12`
    (the tileset's real `maxzoom`, from its TileJSON): without it Leaflet asked
    for z13+ tiles the service does not have, so above zoom 12 the overlay went
    blank and only the basemap was left on screen. Above z12 the last native
    tile is upscaled instead.
  - **Romanian national layers** (county LiDAR grids, APM, UAT, patrimoniu,
    Biblioteca din Babel, the free historical sheets, battles, scanner, archeo
    tools, Amprenta Vegetației) are attributed `['RO']` and disappear for every
    other country — including the neighbours whose bboxes overlap
    `ROMANIA_BOUNDS`.
  - **The Albanian ASIG rows** (`albania.*`, `js/asig-albania-layers.js`) live in
    one Albania-owned panel group (`#albaniaRow` → `#albaniaSubLayers`) and are
    strictly `['AL']`: they are hidden for every other ISO **and** in the global
    view with no country selected. They are no longer mounted inside the
    Romanian Historical Maps / Satellite / Heritage Sites rows or in the LiDAR
    group that hosts Denmark's DHM; the module removes their tile layers from the
    map (keeping the user's switch state) while another country is on screen.
    `buildPanel()` always re-renders them inside `#albaniaSubLayers`, and no
    pre-catalogue Albanian row exists any more, so the catalogue is the only
    Albanian content a country view can show.
  - **Premium sheets** list the modern countries whose territory the sheet
    genuinely shows (e.g. Bucovina → `RO, UA`; Banat → `RO, HU, RS`; the
    Moldavia sheets → `RO, MD`).
  - **Shared CENAGIS sheets** (the premium rows hosting `ukvme` /
    Mitteleuropa, Chrzanowski, Reymann, KDR 1:100k, KDR Großblatt, WIG 100k,
    Kummersberg / Galiția 1855) follow the catalog's **curated coverage**
    (`COUNTRIES_DATA` in `js/historical-eu-maps.js`, `pct > 0` = the sheet
    really covers part of that country). Denmark therefore keeps KDR,
    Reymann, Chrzanowski and Mitteleuropa (they cover its territory) but no
    longer sees WIG 100k / WIG 300k ("Harta Poloniei" — their boxes merely
    graze the Danish bbox). Romania keeps **none** of the Central-European
    series (Mitteleuropa, Chrzanowski, Reymann, KDR 1:100k, KDR Großblatt):
    their rectangles span northern Romania but not one of them carries a
    Romanian sheet. Two sheets really do reach the country, but only a region
    of it, so they stay attributed to `RO` and are instead **viewport-gated**
    by that region (`PREMIUM_VIEWPORT_REGIONS` → `viewportShowsRegion()`),
    i.e. they are listed only while the region is the subject of the view:
    WIG 1:100k → the far north (Maramureș / northern Bucovina), Valahia
    1855-1859 → the bottom half of the country (Oltenia + Muntenia). See
    `ROMANIA_HIST_MAP_COVERAGE.md`.
  - **Pan-European catalogues** (CORONA "Satellite imagery 60's", the Roman
    Empire group) carry no country list and keep the coverage rule — they are
    declared by their real extent and belong to every country they span.
  - Rows **without** any attribution or bounds record (live/API layers) are
    left untouched.
- **The CENAGIS dynamic catalog** (`js/historical-eu-maps.js` — `renderUi` /
  `filterForCountry`, rendered flat in `#histEuMapsSection` without a
  subcategory heading) is curated-first: for the 19 analyzed countries the
  `COUNTRIES_DATA` lists decide (rectangle overlap alone leaked neighbouring
  countries' sheets into the window — the exact bug this fixes). For a country
  outside that analysis (Italy, Norway…) the sheets' own extents are used, and
  only a *substantial* overlap counts (≥ 5% of the country's box **or** ≥ 5%
  of the sheet's box) — a bbox graze is not "a map of this country".
- **The selected country's real outline stays visible on the map — never its
  bounding box.** The overlay is the country geometry from the gate's atlas
  (`L.geoJSON`, non-interactive). While that geometry is not in yet (a
  `localStorage` selection restored before the atlas finishes loading, or the
  10 m refinement still in flight) *nothing* is drawn: the selection bbox is
  used for `maxBounds`, the layer-coverage math and the camera — but a bbox is
  a rectangle around e.g. Sweden, and drawing it as the country's outline made
  a fresh selection look like a rectangle that “merged” into the real shape a
  couple of seconds later. `refreshCountryBoundsLayer()` draws the outline as
  soon as `ensureReady()` / `refineFromShapefile()` delivers geometry (and
  re-draws it when the refined feature object replaces the atlas one), so the
  first frame with an overlay is already the correct shape. `attach()` warms
  the atlas immediately for a restored selection, so that frame comes as early
  as possible. Once the hand-off completes, Leaflet/Web Mercator owns the
  outline and its highlight fill, so the overlay stays aligned with every
  working-map raster and vector layer. It sits in its own pane
  `pane_country_bounds` at z-index **688** (above every data pane — LIDAR 610,
  historical maps ≤ 652 — under tracks 690 / measure 700), is replaced on every
  new selection and removed on unlock (“Exit view”, `reset()`).

## Files

- `js/asig-albania-layers.js` / `js/asig-albania-layers.config.js` — the
  Albania-only group: `filterForCountry(iso)` shows `#albaniaRow` only for `AL`,
  marks the group and every row `country-layer-unavailable` otherwise, and parks
  the tile layers. `buildPanel()` re-renders the catalogue rows inside
  `#albaniaSubLayers` — the only Albanian rows the panel has.
  `js/map-app.js` calls it on selection and on exit;
  `js/layer-registry.js` mirrors the rows with `countries: ['AL']`.
- `js/map-app.js` — `LAYER_COUNTRIES` (per-row ISO attribution, Romanian
  county LiDAR keys added programmatically), `SHARED_PREMIUM_CATALOG_KEYS` /
  `SHARED_PREMIUM_COUNTRIES` (static mirror of the catalog's curated coverage
  for the premium rows that host the shared sheets — the filter runs before /
  without `historical-eu-maps.js`), `PREMIUM_VIEWPORT_REGIONS` (the country
  region a sheet really covers where its box overshoots — WIG 1:100k over the
  far north of Romania, Valahia 1855-1859 over the bottom half) and
  `CURATED_COVERAGE_COUNTRIES` (the analyzed ISO set).
  `filterLayersForCountry(iso)` matches attributed rows strictly by ISO
  (BE-LU ↔ BE/LU and GB ↔ UK aliases), falls back to substantial coverage for
  shared sheets when the country is outside the analysis, and keeps the
  coverage rule for unattributed pan-European rows. Region-gated rows are
  decided by `viewportShowsRegion()` inside `checkLayerVisibility()` (refreshed
  at the end of `filterLayersForCountry`), so they stay attributed to the
  country but only list while that region is the subject of the view. Group
  rows still hide when no sublayer survives.
- `js/historical-eu-maps.js` — `filterForCountry` is curated-first
  (`COUNTRIES_DATA`), with the substantial-extent fallback for unanalyzed
  countries and `[]` for an unknown ISO without geometry. The empty-state text
  notes that premium-hosted sheets appear above.
- `css/styles.css` — `#transpPanel.country-filter-active
  .country-layer-unavailable { display: none !important; }` (unchanged).
- `js/globe-country-picker.js` — `showCountryBoundsLayer` /
  `removeCountryBoundsLayer` / `refreshCountryBoundsLayer`, wired into
  `restrictLeafletToCountry`, `unlockCountryView`, `ensureReady` and
  `refineFromShapefile`; `state.boundsLayer` / `state.boundsIso` /
  `state.boundsFeature` track the overlay (outline only — no bbox rectangle
  fallback) and always use Leaflet/Web-Mercator placement in the working view.
- `tools/country-dock-preview.html` — the dev harness implements the same
  contract (national rows strict by ISO, `histEuRow` pan-European by coverage).
- `test-country-layer-filter.js` — regression suite: Italy must not see
  France/Switzerland rows, Denmark must not see Sweden/Poland rows or the
  Polish WIG sheets; curated premium sheets stay for their countries; Romania
  keeps no Central-European sheet, offers WIG 1:100k only over its far north
  and Valahia only over its southern half (`ROMANIA_HIST_MAP_COVERAGE.md`).
- `test-historical-eu-maps.js` — curated-first catalog + a drift guard that
  asserts `SHARED_PREMIUM_COUNTRIES` mirrors `COUNTRIES_DATA` exactly.
- `index.html` / `sw.js` — version bumps
  (`js/map-app.js?v=20261101-ro-region-sheets`,
  `js/historical-eu-maps.js?v=20261101-ro-hist-sheets`,
  `js/globe-country-picker.js?v=20261017-outline-zoom-settle`), shell `v356`.
  The CENAGIS sheets are listed **flat** in the single “Hărți istorice” group: there is no “European maps · CENAGIS / IH PAN”
  subcategory heading (nor any replacement one) above them.

## Semantics

- *Aferentă țării* = the layer provides data for that country's territory:
  the country's own national services, sheets whose footprint genuinely covers
  the country (curated lists), and pan-European catalogues the country sits in.
  Rectangle intersection alone is **not** enough — published boxes routinely
  overshoot their data (service capability boxes include sea/foreign margins).
- Substantial coverage fallback (unanalyzed countries only): the rectangles
  must intersect and the overlap must be ≥ 5% of the country's bbox area OR
  ≥ 5% of the sheet's bbox area.
- Region gate (`viewportRegions`): a sheet that is aferentă but only reaches a
  region of the country is listed only while that region is the subject of the
  view — at least `minShare` of the visible latitude span inside the declared
  region (30 % by default, 55 % for the southern half), or the view centre
  inside it. WIG 1:100k over `RO` → far north; Valahia 1855-1859 over `RO` →
  the bottom half of the country (Oltenia + Muntenia). The country fit keeps
  both rows hidden; moving into the matching region shows them. Layer state is
  untouched, and the rows return as soon as the view moves back.
- Layer on/off state is not changed by the filter — the map is locked to the
  country anyway, and switching back restores rows with their previous state.
- The filter belongs to the locked view: it applies on every selection
  (globe pick, dock switch, restored selection) and is released by
  “Exit view” / `DetectLabGlobeGate.unlock()` / `reset()`.
- Market note: attribution is market-independent. On the .eu market the Roman
  layers keep the Empire-wide box (kept for Italy/Denmark), while
  vegetation-fingerprint rows stay `['RO']` and hide abroad.

## A rectangle that is only a capability box: the `coverage` hook (2026-12-08)

“Satellite imagery 1960's” (CORONA) has no country attribution and a published
rectangle that spans the whole of Europe, so the bbox rule above listed it for
every European country — Denmark included, where no 1960s pass exists at all.
Such a layerDef now carries `coverage: sat60CoverageFor`, and
`filterLayersForCountry` asks that hook instead of `coversSubstantially`:

- the target is the selected country's **real outline**
  (`DetectLabGlobeGate.featureOf(iso)`, a GeoJSON Feature); the
  `_detectlabCountryBounds` bbox is used only until the atlas has the geometry,
  because a pass that crosses the box over the sea is not coverage of the land;
- the answer is **tri-state** — `true` / `false` / `undefined`. Only `false`
  hides the row, so a catalogue that is still loading (or a missing
  `CoronaAtlas`) never hides anything;
- the test is `CoronaAtlas.coversPolygon(blocks, outline)` /
  `coversBbox(blocks, bbox)` on the **footprint polygons of the catalogue in
  use**: the same `loadCatalog()` result the raster manager and the coverage
  outlines draw from, including the built-in `FALLBACK_BLOCKS` when every
  source is unreachable (the layer can only draw those, so the row is offered
  exactly where they reach);
- the catalogue is fetched lazily and once (`sat60CoverageEnsure()`): on a
  country selection, when the layer window is open on the Premium tab, or when
  the layer is switched on. When it answers, the filter runs again; the globe
  gate re-runs it when the 10 m outline replaces the bbox
  (`refilterLayersForSelection()`).

The free view gets the same rule in `checkLayerVisibility`: the row is listed
only while a footprint reaches the viewport. Covered by section 7 of
`test-country-layer-filter.js` and section [8] of `test-sat60-layers.js`.
Shell `detectlab-v437-sat60-coverage-gate`.

## Manual QA

- `python3 -m http.server` at the repo root → open
  `/tools/country-dock-preview.html`: pick Italy → the mini panel loses every
  national LiDAR row (including France/Switzerland); pick Denmark → only
  "Denmark · DHM" remains of the national services; "Exit view" restores
  everything.
- In the full app: select Italy → the LiDAR group is gone, Mitteleuropa /
  Reymann / KDR remain (they cover the Alps), the Romanian groups are gone.
  Select Denmark → Danish LiDAR + Mitteleuropa/Chrzanowski/Reymann/KDR 100k
  remain; Sweden/Poland LiDAR and the WIG sheets are gone.
- Run `node test-country-layer-filter.js`, then `node test-historical-eu-maps.js`,
  `node test-country-dock.js`, `node test-globe-canvas-picker.js` and
  `node test-layer-visibility.js` after touching any of this.
