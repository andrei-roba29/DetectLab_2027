# The Romanian LiDAR layers in the Hillshade row (v484, v485, v487)

Date: 2026-12-23 · Files: `js/lidar-hillshade.js` (new in v484),
`js/terrain-gl.js`, `js/terrain-tiles.js`, `js/terrain-options.js`,
`js/visualization-modes.js`, `js/terrain-sources-ui.js`, `js/map-app.js`,
`js/lidar-source.js`, `js/map3d-terrain.js`, `js/map3d-live-lighting.js`,
`index.html`, `sw.js` · Tests: `node test-lidar-hillshade.js`,
`node test-map3d-lidar-hillshade.js`, `node test-lidar-source.js`

## What it is

The **Hillshade** row of the Visualization panel can be drawn from eight
Romanian LiDAR layers, in 2D and in 3D:

| Key | Layer | Service |
|---|---|---|
| `cs` | CS | `CS_MDH_tif` |
| `ro2m` | Romania 2-5m/pixel | `Ro2m` |
| `ro5m` | Romania 5m/pixel | `Ro5m` |
| `ro1m` | Romania 1m/pixel agregare | `1m` |
| `cs917` | CS - LAKI III | `CS_917` |
| `dj917` | DJ - LAKI III | `DJ` |
| `gj917` | GJ - LAKI III | `GJ_917` |
| `mh917` | MH - LAKI III | `MH` |

**Bihor, Arad, Alba and Hunedoara are not part of it.** They stay in the LiDAR
panel, as they are. The switches of the LiDAR panel are untouched: a layer
chosen here is drawn by the Hillshade row, a layer switched on in the LiDAR
panel is drawn by the LiDAR panel.

The URL, the zoom range and the name of each layer come from the LiDAR
catalogue of `js/map-app.js` (`LIDAR_SUB_LAYERS`, handed over as
`window._lidarSubLayers`), so a service is named in one place.
`js/lidar-hillshade.js` adds the extent each service publishes (MapServer
`fullExtent`, read 2026-12-22) and the paint.

## Where

**Visualization ▸ Hillshade ▸ Settings ▸ „Elevation source · all modes”** — the
layers are at the end of the list, in the group **LiDAR Romania**. The one that
is chosen is drawn as the row's hillshade; choosing an elevation source again
goes back to the row's own hillshade.

- Nothing is remembered: the choice is for this visit, like the row's own
  switch.
- The layers are drawn only while the Hillshade row is on.
- **The other modes keep the elevation source they had** (Elevation Color,
  Terrain Analysis, Relief Visualization, Lighting Effects, Contours): a LiDAR
  layer is not elevation (see below), so it only replaces what the Hillshade
  row draws. A note under the select says so while a LiDAR layer is chosen, and
  the credit under it is the layer's.

## The light (v487)

Every one of these services is a cache of hillshades the provider rendered
(ArcGIS MapServer, `TilesOnly`; no elevation behind it, no `exportImage`
either), so **a tile is one grey level per pixel and cannot be lit again**.
Until v487 that was the whole story: the row's light did nothing to a LiDAR
layer, in 2D or in 3D.

The elevation behind them is the **LiDAR elevation archive**
(`js/lidar-source.js`: a PMTiles archive of heights, the DEM the 3D terrain is
draped on). With that archive configured, the row's hillshade is drawn **live
from it**, the way terrain-viewer draws its hillshade from its DEM:

| Setting | With the archive | Without a readable archive |
|---|---|---|
| **Light direction** | the light of the native hillshade over the archive's DEM | translucent live shading over the row's elevation source, over the provider's tile (see below) |
| **Light altitude** | idem (Combined and Basic methods) | idem |
| **Exaggeration** | `hillshade-exaggeration` of that hillshade | idem, of the shading |
| Shadow / Highlight colours | the hillshade's two colours | idem, translucent |
| Accent (Standard method) | `hillshade-accent-color` | idem, translucent |
| Aspect / Duotone presets | the preset's palette, each with its own direction | idem, translucent |
| Opacity (the row's slider) | the alpha of the row's colours | the baked tile's opacity, and the shading's alpha scaled |

**v489/v490 — the fallback DEM, composited.** The archive depends on a signed
URL generated at build time (`SUPABASE_PMTILES_URL` →
`js/lidar-source.generated.js`); an absent or expired one leaves the row with
no DEM at all, and the light was dead — the reported bug. So when the archive
cannot be read (not configured, or its header fails), the elevation source the
row keeps for the other modes (`settings.shade.source`) stands in as the live
DEM over the LiDAR extent. A source that cannot stand in (LERC, protocol- or
loader-backed, keyless-tiled) leaves the baked tiles, provider light and all,
as they were before v487.

v490 corrected the first form of this (v489): burying the provider's fine
tiles under the coarse stand-in relief read as that source cropped to the
layer's extent, with the LiDAR layer nowhere to be seen. Now the provider's
tiles are never held back in fallback mode — they stay as the base relief —
and the live hillshade over the stand-in DEM is shaded **translucently** over
them (`scaledAlphaPaint`, alpha scaled by `LIDAR_COMPOSITE_ALPHA` 0.45), so
direction and altitude visibly move the shading while the LiDAR detail remains.

The note under the select says which DEM applies: *„the relief is lit live from
the LiDAR elevation archive”* when the archive is configured, otherwise *„the
relief is lit live from the elevation source above”*.

### In 2D (`js/terrain-gl.js`)

- The archive is a `raster-dem` source of the stack, `dl-gl-lidar-dem`
  (`dl-dem://lidar-pmtiles/{z}/{x}/{y}`, 512 px, Terrarium, the header's zoom
  range, the union of the extents of the chosen layers). A tile of the archive
  is decoded by `DetectLabLidar.decodeTile`, its empty texels take the height
  of the texels around them, and what is still empty is the DEM floor, which is
  never lit. A tile the archive does not have **rejects**, so MapLibre stands
  in with the parent tile.
- The row's hillshade is a native `hillshade` layer over it, `dl-gl-lidar-shade`,
  with the row's paint (`hillshadePaint`, the reference's
  `computeHillshadePaint`, light anchored to the map). It has **no zoom
  window**: the last level of the archive is overzoomed, so the light is at
  work at every zoom. A change of paint is a `setPaintProperty`; a change of
  shape (scalar ⇄ array, another set of properties) rebuilds the layer, as the
  reference's layer key does.
- The provider's tiles stay underneath, and are **not drawn where the archive
  has elevation** for the ground (`DetectLabLidar.covers(z, x, y)`): there the
  live hillshade is the relief. Where the archive has none, the baked tile is
  drawn as before, with the provider's light in it.
- **Without a readable archive** (`lidarDem(defs, settings.shade.source)`), the
  same source id, bounds and zoom window carry the fallback DEM instead:
  `dl-dem://<elevation source>/{z}/{x}/{y}`, 256 px, through the same protocol
  the row's own DEM is decoded by. `lidarDemMode` records which DEM is
  installed. In that mode no baked tile is ever held back (they are far finer
  than the stand-in DEM); instead `lidarShade` scales the paint's alpha by
  `LIDAR_COMPOSITE_ALPHA` (0.45, `scaledAlphaPaint`: hex/rgb count as opaque,
  arrays element-wise), so the row's light shades translucidly over the
  provider's relief.

### In 3D (`js/map3d-terrain.js`)

The relief is the viewer's own hillshade layer, `m3d-lidar-hillshade`, over the
DEM the terrain is draped on (`m3d-lidar-dem`). `applyNow` hands it the row's
settings — `DetectLabMap3D.applyHillshade(settings.shade)` — and the layer
follows the reference's lifecycle:

- it is always mounted, and hidden by `layout.visibility` when the row is off
  or the opacity is 0;
- a parameter change is a paint write, and the draped textures are dropped
  (`terrain.tileManager.releaseAllRTT()`), so the relief is drawn again with
  the new light;
- a change of shape rebuilds the layer in the same place in the order.

With the row off, the view draws its own relief as before (315°, 45°,
exaggeration 1). The 3D view's LiDAR opacity is the alpha of the colours.

**v489 — the Lighting Effects row no longer latches.** `applyLighting` used to
set `liveLightingFailed` on the first pass that found no DEM — which is every
pass while the archive header is in flight or unavailable — and never retried,
so the row reported its failure for the whole session. Now: *no DEM yet* is not
a failure (the next pass tries again); *row off* always succeeds and clears a
latched failure, so the row's own message („Reactivează stratul…” — toggle the
layer to retry) is true; and `liveDem()` itself falls back to the registry DEM
when the terrain's DEM is the archive's unavailable descriptor, so the
lighting layers shade the relief even while the draped terrain stays flat.

## The coverage outline (v491)

While a LiDAR layer is the row's hillshade, its coverage is outlined dashed
(`#ff5533`) so the user can see where the layer actually is. The services
publish no footprint polygon — a MapServer tile service names only its
rectangular `fullExtent` (verified on `CS_917`, 2026-12-23) — so the contour
is **derived from the tiles themselves** (`DLLidarHillshade.outline(key)` in
`js/lidar-hillshade.js`): the extent is walked tile by tile at the finest low
zoom whose tile count stays ≤180, through the same `frame()` the map reads
(a tile answered with nothing — 404 or one flat tone — counts as no data),
the boundary of the answering tiles is traced, collinear steps dropped and
the ring smoothed once (Chaikin). Cached per layer for the visit; if no tile
answers, the published extent rectangle is outlined instead. Drawn by the
stack (`dl-gl-lidar-outline`, a `line` layer over the baked tiles) and by the
Leaflet overlay alike; it goes with the layer.

## Default settings, and Reset to default (v491, revised v494)

- **„Default settings”** (the tick under the LiDAR notes in the Hillshade
  options, shown while a LiDAR layer is chosen): ticking it puts the
  Hillshade group's settings back to their defaults — and the tick *stays*
  on (v494: it used to clear itself through the restore, which read as a
  box that would not tick). While it is on, the layer is drawn **exactly
  as published on ArcGIS**: the provider's own hillshade tiles raw (no
  row colours, exaggeration or opacity — `params()` returns the raw set,
  `paint()` leaves the published pixels alone), no live hillshade over
  them, and the tiles are never held back for the elevation archive. The
  settings held before the tick are saved and come back when it is
  unticked; the chosen LiDAR layer is kept either way. A group Reset
  clears the tick with everything else (it is part of the snapshot).
- **„Reset to default”** heads every large settings group (Hillshade,
  Contours, Hypsometry, Relief, Analysis, Lighting Effects, Background —
  not the Raster Basemap, whose source the sheet re-syncs on show). It
  restores the settings captured when the sheet was built (sub-groups
  included), redraws the controls and rebuilds the row's layers; the shared
  light returns to 315°/45° with Hillshade and Lighting (and both rows are
  refreshed then). A row's on/off state is not part of the snapshot and is
  kept.

## The flat tone (baked tiles)

A standard hillshade (315°, 45°) paints flat ground at 180/255, and that is
what the row assumes of a baked tile. A layer's own tiles can say otherwise,
and the reading is per layer, from its first tiles (levels 9 and up, at most
24):

1. a tone at either end of the scale (white or black) that holds a quarter of
   the layer is its **backdrop** — where it has no data — and is left
   transparent;
2. a tone that holds a quarter of what is left, sharply, is its **flat ground**;
3. relief that is almost all lighter than 180 is drawn **dark on white**, and
   its flat tone is its lightest end;
4. anything else keeps 180/255.

Until a layer has been read (four tiles), white is taken for its backdrop. When
the reading moves, the layer's tiles are painted again from the pixels already
held — nothing is downloaded twice.

## How it is drawn

- `js/terrain-gl.js` keeps one MapLibre `raster` layer per chosen layer in a
  slot above the hillshade and under the live lighting layers
  (`dl-gl-lidar-<key>`), on the 2D host and on the 3D map. Its tiles come
  through the `dl-lidar://` protocol: the tile's pixels as published are
  fetched once, kept, and painted with the row's settings; a change of settings
  or of the reading re-stamps the source, and the tiles are painted again from
  what is held.
- Without MapLibre, `js/lidar-hillshade.js` draws the same tiles as a Leaflet
  overlay in the pane the terrain overlays use. The live hillshade needs
  MapLibre (it is a native hillshade layer).
- The tiles are 256 px, and a 256 px source in MapLibre is asked for one level
  above the map's zoom; the 2D host sits one level below the Leaflet zoom
  (`zoom: lmap.getZoom() - 1`), so a layer appears at the same zoom here as in
  the LiDAR panel (9 for the LAKI III sheets, with full detail at 17). On the
  3D map the source is the same as the row's other raster layers.
- A tile that answers 404, or with one single tone, is nothing and is not drawn;
  a tile that fails is not kept and the parent tile shows through.
- The Sources sheet lists elevation sources only: a LiDAR layer chosen in the
  select is not taken for the terrain there, and is not saved with it.

## Limits, and what was not verified

- **The light needs a DEM — the archive, or failing that the row's elevation
  source.** When the archive cannot be read (no signed URL in the deployment,
  an expired one, `js/lidar-source.generated.js` absent), the row's elevation
  source stands in over the LiDAR extent (v489), composited over the provider's
  tiles (v490): direction and altitude still move the shading — at that
  source's resolution, not the archive's centimetric detail. When the stand-in
  cannot be had at all (LERC, protocol/loader source) the baked tiles remain,
  provider light and all. Fixing the deployment's signed URL remains the way
  to get the archive's own heights; the note under the select says which DEM
  is in use.
- The content of `CS_MDH_tif`, `Ro2m`, `Ro5m` and `1m` could not be verified:
  the services publish single-band caches (`format: MIXED`) without a
  description, and their tiles could not be inspected. The paint reads each
  layer against its own flat tone (above); a layer that is not a hillshade is
  not turned into one.
- On 2026-12-22 the `CS_917` service answered HTTP 500 for tiles inside its
  extent (`/tile/12/1469/2300`, `/tile/14/5877/9202`); the cause was not
  diagnosed. Such a tile is not drawn and the parent tile shows through.
- **No browser was available where this was written, and the real PMTiles
  archive was not read.** The behaviour is checked with
  `test-lidar-hillshade.js` (§6, §6b, §6c and §6d: the stack, the DEM source,
  the protocol, the paint writes, the rebuild, the `covers` hand-over, the
  v489/v490 fallback DEM when the archive is absent or unreadable — the
  composite translucency included — and the v491 tile-traced outline and
  resets, the panel built for real included — Node, with
  a stand-in for MapLibre and for the network, and the real settings panel
  against a small DOM of its own) and with `test-map3d-lidar-hillshade.js`
  (the viewer opened on a recording stand-in for the map), not on the live
  map. What the live map shows where the archive's last level is overzoomed
  was not looked at.

## Cache

`CACHE_NAME = 'detectlab-v496-lidar-coverage-veil'`; re-tagged
`js/terrain-gl.js?v=10`. (v495: `CACHE_NAME =
'detectlab-v495-world-hillshade-coverage'`;
`js/visualization-modes.js?v=20261223-shade-info`,
`css/styles.css?v=20261223-shade-info-coverage`.) (v494:
`CACHE_NAME = 'detectlab-v494-lidar-default-arcgis'`;
`js/terrain-gl.js?v=9`, `js/terrain-options.js?v=16`,
`js/lidar-hillshade.js?v=3`.) (v493 bumped the shell for the ADAF scanner;
v491: `CACHE_NAME = 'detectlab-v491-lidar-outline-reset'`,
`js/terrain-gl.js?v=8`, `js/terrain-options.js?v=15`,
`js/lidar-hillshade.js?v=2`, `css/terrain-sheet.css?v=10`.) The previous URLs
stay precached for installed PWAs. (v490: `CACHE_NAME =
'detectlab-v490-lidar-composite'`; `js/terrain-gl.js?v=7`,
`js/terrain-options.js?v=14`. v489: `CACHE_NAME =
'detectlab-v489-lidar-light-fix'`; `js/terrain-gl.js?v=6`,
`js/terrain-tiles.js?v=12`, `js/terrain-options.js?v=13`,
`js/visualization-modes.js?v=20261223-lidar-light-fix`,
`js/map3d-terrain.js?v=20261223-lidar-light-fix`. v487: `CACHE_NAME =
'detectlab-v487-lidar-relight'`; `js/lidar-source.js?v=20261223-lidar-relight`,
`js/terrain-gl.js?v=5`, `js/terrain-options.js?v=12`,
`js/visualization-modes.js?v=20261223-lidar-relight`,
`js/map3d-live-lighting.js?v=5`, `js/map3d-terrain.js?v=20261223-lidar-relight`.
`js/lidar-hillshade.js?v=1` and `js/map-app.js?v=20261222-lidar-hillshade` are
new in v484.)

## History

- **v484** put the layers in a fold of their own, „LiDAR Romania”, in the
  Hillshade settings, drawn over the row's own hillshade.
- **v485** moved them into the „Elevation source · all modes” select, where
  the chosen one is the row's hillshade; the fold is gone.
- **v487** lights them live from the LiDAR elevation archive, in 2D and in
  3D: direction, altitude and exaggeration now move them. The baked tiles
  remain where the archive has no elevation.
- **v489** keeps the light alive when the archive cannot be read: the row's
  elevation source stands in as the DEM (2D fallback source; 3D registry-DEM
  fallback for the lighting layers), the 3D row's failure no longer latches
  for the session, sparse DEM tiles stand in with their parent instead of
  erroring the row, and a tile that arrives clears the row's message. Fixes
  the reported „Date de elevație indisponibile” with LiDAR Romania selected.
- **v490** composites that fallback: the provider's tiles are no longer held
  back under the coarse stand-in relief (which read as the stand-in source
  cropped to the layer's extent, the LiDAR layer nowhere to be seen); they
  stay as the base relief, with the live hillshade shaded translucently
  (alpha × 0.45) over them.
- **v491** outlines the activated layer's coverage, traced from its own
  tiles; adds the „Default settings” tick on the LiDAR layers and a
  „Reset to default” button to every large settings group.
- **v494** makes the tick persistent and meaningful: while ticked, the
  group sits at its defaults and the LiDAR layer is drawn exactly as
  published on ArcGIS (provider tiles raw, no live shading over them, no
  archive hold-back); unticking restores the settings from before the tick.
- **v496** veils the ground outside the traced coverage while a LiDAR
  layer is drawn (not under the tick): the live shade fills the whole
  published rectangle, so a coarser second hillshade showed behind the
  provider's tiles wherever the layer itself has no data, and the
  rectangle passed for the layer's extent. A fill of the world with the
  traced rings cut out (`dl-gl-lidar-veil`, over the live shade, under
  the dashed outline) dims everything outside the coverage the outline
  walks and nothing inside it — the layer's own pixels and shading are
  untouched in both the archive and the composite modes.
- **v495** renames the row „Hillshade” → „LiDAR/Hillshade” (both languages)
  and rebrands every user-facing „Mapterhorn” as „World hillshade” (source
  ids, tile URLs and the internal `mapterhorn` keys are unchanged, so no
  lookup breaks). The row gains an ⓘ button next to its on/off switch,
  styled like the attribution info buttons; it opens the same layer info
  window, which now carries a coverage map of the World hillshade redrawn
  by us on canvas — countries from the precached
  `data/countries-50m.json`, national LiDAR footprints gold and the
  Copernicus GLO-30 fallback hollow, from the existing coverage vector
  tiles (`DetectLabSources.loadMapterhornCoverage`), in the popup's dark
  theme, with a link to the original map.
