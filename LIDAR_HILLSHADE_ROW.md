# The Romanian LiDAR layers in the Hillshade row (v484, v485)

Date: 2026-12-22 · Files: `js/lidar-hillshade.js` (new), `js/terrain-gl.js`,
`js/terrain-tiles.js`, `js/terrain-options.js`, `js/visualization-modes.js`,
`js/terrain-sources-ui.js`, `js/map-app.js`, `index.html`, `sw.js` ·
Test: `node test-lidar-hillshade.js`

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

## What the row's settings do to a LiDAR tile

Every one of these services is a cache of hillshades the provider rendered
(ArcGIS MapServer, `TilesOnly`; no elevation behind it, no `exportImage`
either), so a tile is one grey level per pixel and cannot be lit again.

| Setting | On a LiDAR tile |
|---|---|
| Shadow / Highlight colours | the shade below the tile's flat tone is painted in the shadow colour, above it in the highlight colour |
| Accent (Standard method) | eases in with the slope, as in MapLibre's Standard hillshade |
| Aspect / Duotone presets | the mean of the preset's palette (one baked light cannot be split into several directions); they ignore the opacity, as on the row's own hillshade |
| Exaggeration | scales the strength (0 = no relief, 1 = as published) |
| Opacity (the row's slider) | the alpha of the row's colours |
| **Light** (direction, altitude) | **not applied — it is baked into the tiles.** The note under the select says so. |

Flat ground is left transparent, as MapLibre's own hillshade leaves it.

### The flat tone

A standard hillshade (315°, 45°) paints flat ground at 180/255, and that is
what the row assumes. A layer's own tiles can say otherwise, and the reading is
per layer, from its first tiles (levels 9 and up, at most 24):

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
  overlay in the pane the terrain overlays use.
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

- **The light does not apply** to these layers (see above). Exaggeration,
  colours, method and opacity do.
- The content of `CS_MDH_tif`, `Ro2m`, `Ro5m` and `1m` could not be verified:
  the services publish single-band caches (`format: MIXED`) without a
  description, and their tiles could not be inspected. The paint reads each
  layer against its own flat tone (above); a layer that is not a hillshade is
  not turned into one.
- On 2026-12-22 the `CS_917` service answered HTTP 500 for tiles inside its
  extent (`/tile/12/1469/2300`, `/tile/14/5877/9202`); the cause was not
  diagnosed. Such a tile is not drawn and the parent tile shows through.
- No browser was available where this was written. The behaviour was checked
  with `test-lidar-hillshade.js` (Node, with a stand-in for MapLibre and for
  the network, and the real settings panel against a small DOM of its own), not
  on the live map.

## Cache

`CACHE_NAME = 'detectlab-v485-lidar-source'`; re-tagged
`js/visualization-modes.js?v=20261222-lidar-source`,
`js/terrain-options.js?v=11`, `js/terrain-gl.js?v=4`,
`js/terrain-sources-ui.js?v=20261222-lidar-source`. `js/lidar-hillshade.js?v=1`
and `js/map-app.js?v=20261222-lidar-hillshade` are new in v484. Installed PWAs
must refetch them.

## History

- **v484** put the layers in a fold of their own, „LiDAR Romania”, in the
  Hillshade settings, drawn over the row's own hillshade.
- **v485** moved them into the „Elevation source · all modes” select, where
  the chosen one is the row's hillshade; the fold is gone.
