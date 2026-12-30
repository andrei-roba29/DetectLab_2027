# „Alte hărți” — Historical Map Finder

Sub-layer of *Hărți istorice* in the layers panel. Switch it on, tap the map,
set a radius (1–25 km), press *Caută hărți*.

| File | Role |
| --- | --- |
| `js/historical-finder.js` | area picker, window, favourites, sub-layers, overlays |
| `js/historical-finder-sources.js` | search engine (Allmaps, ArcGIS, Map Warper, SLUB, USGS, IGN, swisstopo, national catalogues, web services) |
| `data/historical-finder-maps.json` | built-in national historical layers |
| `data/historical-finder-services.json` | tile / WMS list; services that embed an access key were left out |
| `js/vendor/allmaps-leaflet-1.0.0-beta.55.min.js` | `@allmaps/leaflet` (MIT), bundled with esbuild against `window.L` |

Favourites are kept in `localStorage` (`dl_hf_favorites_v1`) on the device and
appear under the row when their footprint overlaps the map view.

Warped Allmaps maps draw on the 2D map only; tile-based maps also reach 3D.

The previous Hungaricana / NLS implementation (`js/other-maps*.js`, see
`OTHER_MAPS.md`) is no longer loaded.
