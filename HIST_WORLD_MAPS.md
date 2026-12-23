# Historical-world PMTiles catalogue — 171 premium sheets (`premium.hist-*`)

*Added in `js/layer-registry.js` (`registerHistWorldMaps()`), `js/historical-world-maps.js`
(catalogue UI), `js/historical-pmtiles.js` (shared reader), wired in `js/map-app.js`,
`js/layer-panel-rows.js`, `js/vertical-opacity-control.js`, `js/subscriptions.js`,
`index.html`, `sw.js` (v488) and `css/styles.css`. Regression suites:
`node test-historical-world-maps.js`, `node test-austro-hungary-19-pmtiles.js`.*

## 1. What it is

171 single-sheet historical maps are served as **premium sublayers** of the
“Historical maps” group, one row per archive. Each archive is a PMTiles v3 file in the
project's public Supabase bucket `Harti`, laid out as `<slug>/<name>.pmtiles` (the URL
template is the `BASE` constant in `registerHistWorldMaps()`; the Austro-Hungarian
sheet of v486 lives in the same bucket). Registry ids are `premium.hist-<slug>`, group
`hist-premium`, `kind: 'pmtiles'`, `proxy: 'never'`, stacked above the Austro-Hungary
sheet at z 669–839 in list order. **Attribution is intentionally empty** for every
sheet — no source is named in the registry, the rows, or the map credits.

The catalogue mounts as `#histWorldMapsSection` inside `#histPremiumSubLayers`,
before the flat CENAGIS group, and renders at runtime: `index.html` keeps its 30
hand-written preview rows; the 171 rows are built by `DetectLabHistWorldMaps.renderUi()`.

## 2. Extents and countries

Every definition carries a real `bounds` extent and a `countries` list.

* **Extents** start from the source list's boxes. Where a box was coarse (whole
  countries, oceans, “Asia”), it was narrowed to the sheet's real extent as named by
  its region (the Moscow-oblast sheets, the Baltic, Moldova, Poland 1937, …);
  already-specific boxes were kept as listed. 110 extents were narrowed this way,
  61 kept verbatim.
* **Countries** are the picker-atlas polygons (`data/countries-50m.json`, the same 50
  countries the globe picker offers) that the extent rectangle intersects — computed
  in lng/lat space (vertex-in-box, corner-in-polygon, edge/segment crossing, with a
  ring-bbox prefilter). Russia therefore appears for most sheets (164 of 171),
  including the Asian ones whose polygons the picker keeps whole, while the
  United States 1875 sheet and three Central-Asian sheets intersect no selectable
  country and only appear when no country is locked. The test recomputes all 171
  lists from the atlas and fails on any drift.

Titles are derived from file names (`titleOf()` in the registry block): touristic
prefixes such as year tokens glued to serials are cleaned (`1919184f92` → `1919`,
`mosobl1792` → `Mosobl 1792`), trailing upload serials are dropped, and the result
is localised through `ALL_LANG_TITLE` like every other registry title. The zoom
window (`minZoom` from the source list, `maxNativeZoom` from the archive header at
runtime) is enforced by the shared reader, and the 2D/3D templates are the standard
`pmtiles://` pair, so the sheets drape in 3D views like the Austro-Hungary sheet.

## 3. The panel catalogue (`js/historical-world-maps.js`)

Rows are grouped under **region headings** (27 regions; `moscow_*`/`moskva_*` merge
into one Moscow region of 113 rows), grouped by first appearance so a heading never
repeats. Each row has the usual switch, opacity slider (mirrored to the map by
`js/vertical-opacity-control.js` through the `histWorldOpacity_*` →
`histWorldToggle_*` pattern), percent label, status line and an info button
(title + region/year).

* **Search** — the field on top filters rows by normalised text (diacritic-folded):
  map title, slug, file name, region label in Romanian/English and year. Headings
  hide with their last row; a “no map matches” note shows on empty results. The field
  stays usable for free visitors (see the premium gate below).
* **Country filter** — locking a country on the globe shows only the sheets whose
  `countries` list contains it (through `DetectLabHistWorldMaps.filterForCountry`,
  called from `filterLayersForCountry` in `js/map-app.js`); leaving the country
  restores the full catalogue. A status line explains the filter while it is active.
* **Viewport pass** — `checkLayerVisibility` lends its row marking to the catalogue
  (`viewportPass`): rows whose sheet is outside the current view are dimmed/hidden
  with the rest of the panel.
* **Coverage rectangles** — the registry-driven block in `js/map-app.js` registers
  every `premium.hist-*` definition into `premiumMapCoverageBounds`
  (`histworld_<slug>`), so each sheet's red rectangle follows the shared rule: shown
  only while the sheet is on and the view is coarser than the archive header's first
  zoom.
* **Master switch** — turning the Historical premium master off clears the whole
  catalogue (`toggleAll(false)`); individual rows stay premium-gated by
  `js/subscriptions.js` (switching **off** is always free, switching **on** requires
  the subscription, with the usual pending-toggle restore after purchase).
* **Row photos** — rows carry `data-preview-layer`, so `js/layer-panel-rows.js`
  glass-tags them and photographs them with the reader's own tiles around the sheet
  centre, exactly like the Austro-Hungary row.

## 4. The shared reader

`js/historical-pmtiles.js` is generic over registry PMTiles definitions: its
`ids()` are the curated coverage first, then every other `kind: 'pmtiles'` registry
definition (the Austro-Hungary sheet and this catalogue), and `countries(id)` falls
back to the definition's own `countries` list when no curated entry exists. Header
reads (`minzoom`/`maxzoom`/bounds), tile loading, abort-on-unload and the status
line error reporting are shared with the Austro-Hungary sheet — a broken archive
reaches its row's status line verbatim and is not retried per tile.

Every historical map extends over the zoom levels its pyramid does not have
(v497): the Leaflet layer's own range is the whole map range and the archive's
header window is declared as the native range (`minNativeZoom`/`maxNativeZoom`),
so below the first level its tiles show scaled down and above the deepest they
show scaled up — in the 2D view, in the GL sources (`minzoom`/`maxzoom`) and in
the 3D mirror alike. The red coverage rectangle that used to mark the
out-of-range zooms no longer shows.

The clamp is only as good as the declared native range, and for the XYZ
premium sheets those declarations were guesses (v499): Bucovina declared
z8–z15 while its bucket really holds z10–z14 — verified tile by tile — so
the map vanished below z10 and above z14 because Leaflet requested
nonexistent tiles at the declared (wrong) clamp. XYZ historical layers are
therefore built through `DL.historicalTileLayer()` (`js/layer-registry.js`),
which on first add probes the bucket itself (loads the tile over a point
inside the coverage at candidate levels; a plain `<img>` needs no CORS),
derives the true range and corrects `layer.options` and the def — the
lowest native level then shows from zoom 0 up and the highest from its
level to the map ceiling, whatever was declared. PMTiles archives need no
probing: the header is the truth. WMS renders at any zoom natively.

One more render path had to change (v500): Leaflet's own out-of-range scaling
mints every native tile under the viewport — 4^gap tiles — so enabling a
z13–17 archive (Königsberg) at map zoom 5 froze the tab. Historical layers no
longer use that scaling: out-of-range tiles are composited at the MAP zoom
from the native pyramid — the parent tile cropped above the ceiling, the
covering native tiles below the floor (exact for gaps of 1–2 levels, an 8×8
sampling deeper) — so the tile count is always the map zoom's. The declared
native range stays in `options` for the 3D mirror; only the tile-zoom clamp
is neutralised (`DL.patchHistoricalTileLayer` for XYZ/WMS/Bbox layers, the
compositor inside `js/historical-pmtiles.js` for archives).

## 5. Extending the catalogue

Append rows to the `HIST_WORLD_MAPS` literal in `js/layer-registry.js`
(`{s, n, z, b, r, c}` = slug, file name, native zoom, `[W,S,E,N]` extent, region,
countries) and raise the starting z. Keep attributions empty. The recomputation
guard in `test-historical-world-maps.js` will fail if a stored country list does not
match the atlas polygons, so derive `c` from the picker's real geometry, not by eye.
