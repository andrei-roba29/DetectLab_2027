# Next-Gen APM (archaeological potential model)

Status: **MANUAL and TRAIN are implemented in the panel. Live data endpoints are not verified from a browser.**
Premium-only, behind an on/off switch. Cache: `detectlab-v321-apm-pick-hidden`.

## What it does

Scores the area around a point you choose on the map.

- **MANUAL**: search radius **1–10 km** (default 5 km). Relief (slope, aspect, altitude percentile), water distance and an optional soil proxy, combined with weights and fixed, editable curves. Thresholded into three classes. Default weights: relief 0.6, water 0.4, **soil proxy 0**.
- **TRAIN**: fixed 50 km area. Romanian sites load from the premium-gated Supabase RPC over `archaeological_sites_a`. Only `COORD=DA` exact-position rows are included; the browser does not query the table directly. Default choice is All periods. Editable name-keyword period inference and settlement-type exclusions are approximate and require archaeological review. A logistic model is fitted with 5-fold cross-validation and applied over the same area. Variables redundant with slope (|r| > 0.8) are excluded and reported.

## Hybrid result: heatmap + highest-potential polygons

Both MANUAL and TRAIN show a **continuous, semi-transparent score heatmap**, with **unfilled polygon outlines only for the very-high class**. This is the model score field, not a point-density map of known settlements.

- Colour is continuous: navy → teal → amber → orange → deep red. The intermediate ramp stops follow the run's medium/high/very-high thresholds; scores are **not stretched to the local minimum/maximum**. Lower-scoring areas remain visible without becoming polygons. Labels describe relative archaeological potential, not calibrated discovery probabilities.
- Only `score >= thresholds.veryhigh` is contoured. MANUAL's default is 0.85; TRAIN uses its learned very-high threshold. The legend shows the actual cutoff. Existing minimum fragment area and boundary smoothing apply; if no hotspot survives, **no lower class is promoted** to produce a polygon.
- All scoring and contouring stay at the (bounded) analysis resolution in the worker; see *TRAIN heatmap: bounded prediction raster and UAT budget* below. Only the display texture is downsampled to at most **512 × 512** pixels, averaging valid scores with coverage alpha at masked edges. No-data cells are transparent; valid zero scores are retained. The RGBA texture is transferred to the main thread without cloning the full score raster.
- Leaflet canvas tiles project map pixels back to geographic raster coordinates and interpolate the texture with premultiplied alpha. This avoids the north/south distortion of stretching a geographic image over Web Mercator. Heat tiles do not intercept map gestures; outlines remain clickable above them. Re-run, Clear and switching APM off remove both result layers together.
- Medium/high/very-high areas in the panel are calculated from the **full-resolution classified score cells**, independent of contour smoothing or omitted polygon fragments. These totals should not be read as exact exported polygon areas.
- **Export hotspot GeoJSON** contains only very-high polygon features plus provenance, chosen settlement period, thresholds and rendering metadata. It does not embed the heatmap image or full score raster. The legacy polygonisation helper still supports all-class polygons for compatibility, but the production worker requests highest-only contours.

## Availability across Europe

APM Next-Gen is in the Premium layer list for every country supported by the
country picker, in desktop and PWA views. It is an on-demand analysis, not the
Romania-only APM or APM 2.0 tile layer. MANUAL uses the available elevation and
water providers at the chosen point; coverage, resolution, network access and
fallbacks vary by location and are reported in the result. Availability of the
control does not guarantee that external data services will respond everywhere.

TRAIN's built-in settlement dataset is **Romania only**. Elsewhere, select a
point and explicitly upload a CSV of suitable local sites; no European built-in
site database is implied. The Archaeological Report TRAIN integration currently
uses only the Romanian built-in dataset. Premium entitlement remains required.

## Using it

1. In the layer list, open **Premium** and enable **APM Next-Gen**. The switch starts off on every visit (it used to be stored as `localStorage.detectlab_apm_next`; that key is no longer read or written) and must be on, and the account must be premium. Otherwise the panel shows a gate message and Run is disabled.
2. Click **Pick point on map**. The APM settings window disappears completely and stays hidden while you pan or zoom. Select a point on the map to set the search-area centre; only then do the settings return. A dashed circle shows the search radius. Attempts to reopen the settings during selection are ignored; an explicit close or switching APM off still cancels selection.
3. Choose MANUAL or TRAIN. TRAIN loads only the Romania Supabase RPC and defaults to All periods. Outside Romania, upload CSV. Database errors offer an explicit CSV upload, never an automatic fallback. Period options show counts; fewer than 10 sites blocks TRAIN, fewer than 30 warns.
4. Run. Results show area per class, the sources actually used (label, version, resolution), warnings in the chosen language, and (TRAIN) model diagnostics. **Export hotspot GeoJSON** writes only the highest-potential polygons with provenance, thresholds, rendering metadata and diagnostics.

## Report integration (Archeological Report)

The Archeological Report's configuration window (`#archReportPanel` in
`index.html`, the same `.apm-panel` shell) can use this engine as its **APM
baseline**, through the small API exported on the panel object:

- `DetectLabApmUi.report.run({ mode: 'custom' | 'train', centre: {lat, lon}, radiusKm, periodKey, token, onProgress })`
  → runs **this panel's** curves / weights / thresholds / Strahler map (custom)
  or a model trained on the known-site pool for `periodKey` (`'all'` or null =
  all periods) on the *report's* centre and radius, and resolves with the
  usual pipeline result (`geojson` class polygons, thresholds, provenance).
  The report rasterises those polygons onto its own classified grid.
- `DetectLabApmUi.report.periods({ lat, lon }, token)`
  → the period groups the report's TRAIN tab offers for that centre (same
  50 km `DetectLabRomaniaApmSites` pool, cached per centre; the report applies
  the same ≥10-sites disabled rule to each option).

The report claims the shared worker sessions with `state.reportBusy` while its
run is in flight, and `run()` refuses to start on top of it (and vice versa:
`report.run` refuses while `state.busy`). A cancelled `token` aborts the run at
the pipeline's checkpoints. Failures are keyed/plain `Error`s that the report
turns into its `arch_report_baseline_failed` status — never a silently
downgraded baseline.

## Premium gate: what `_dlIsPremium()` returns

Defined in `js/subscriptions.js` as `window._dlIsPremium = isPremium`. `isPremium()`:

- returns `false` when there is no current user (`window._authUser()` returns nothing, i.e. logged out);
- for a logged-in user with `plan === 'premium'` and a `premiumExpiresAt` in the future, returns `true`;
- otherwise returns false; browser-local records do not grant entitlement;
- returns `false` for free users and for expired premium.

It always returns a boolean. The panel reads it through a wrapper that also returns `false` when the function is missing or throws.

**Developer override: removed in phase 4.** The `?apmDevPremium=1` / `localStorage.apmDevPremium` switch, its banner, its CSS and its translation keys are gone. The gate now follows only `_dlIsPremium()`. To test as premium, use a premium account.

## Point picking and other map tools

While **Pick point on map** is armed, `window.dlApmPicking` is `true`. Every app click handler on the Leaflet map (measure, coordinates, heritage hit test, Norway elevation, iOS building suggest, archeo points, Albania, Denmark, Finland, LiDAR focus and photo filter, LiDAR scanner, offline draw, other maps, RVT profile) returns early while it is set, so the pick click only sets the APM point. The flag is set when picking starts and cleared after the pick click has reached every handler. Closing the APM panel cancels a pick armed in it. Map clicks work normally when APM is off (the flag is then `false`).

Not covered: click handlers on other map objects (the ArcGIS views, the MapLibre 3D layer click in `map3d-terrain.js`), and one dead handler in `map-app.js` that returns on its first line. A pick armed while a marker is clicked stays armed until a click reaches the map; the Pick button shows that it is active.

## Data sources

Order is chosen by location. The EEA39 test is a coarse bounding approximation (`inEea39Approx`).

### Elevation (DEM): order of attempts

| Order | Source | Endpoint | Notes |
|---|---|---|---|
| 1 (primary) | EU-DEM **v1.1** (EEA, 25 m), inside EEA39 | `https://image.discomap.eea.europa.eu/arcgis/services/Elevation/EUElev_DEM_V11/MapServer/WCSServer` | GetCapabilities read at runtime |
| 2 (secondary, older) | EU-DEM **v1.0** (EEA, 25 m, lower quality), inside EEA39 | `https://image.discomap.eea.europa.eu/arcgis/services/GioLandPublic/DEM/MapServer/WCSServer` | GetCapabilities read at runtime. Shows a warning that it is the older version |
| 3 (fallback only) | Terrarium tiles (mixed global sources, about 30 m) | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | Always used outside EEA39. Inside EEA39 only if both EU-DEM candidates fail |

The former `copernicus.discomap` candidate has been removed: its GetCapabilities returned HTML, not WCS XML.

**At run time** each EU-DEM candidate is probed with a 300 m window before use. Its GetCapabilities document is read and the following is taken from it and logged: the coverage id (matched by `/dem/i`), the advertised output formats (must include `image/tiff`), the CRS list, and any advertised maximum request size in pixels (which sets the tile size). Failures are recorded with a reason:

- `HTTP <status>` (for example 503);
- `no HTTP response (network failure or CORS block)`;
- `empty response body`;
- `wrong format (got …, expected …)`;
- `no EU-DEM coverage listed (found …)`;
- `mostly no-data at this location`.

**Fallbacks are always visible.** When an EU-DEM candidate fails, the result shows *Elevation source "EU-DEM v1.1 (EEA, 25 m)" failed (<reason>); used <source> instead*. When Terrarium is used after an EU-DEM candidate failed (inside Europe), a second warning gives its resolution and says that terrain values are less precise than 25 m. When Terrarium is the only possible source (outside EU-DEM coverage, Europe only), the result shows a plain note instead ("Outside EU-DEM coverage … Terrarium is the only elevation source"), not a warning. Keys starting with `info.` are notes: they are shown in the warnings list in italics and do not change the status to *Done with warnings*. The provenance line always shows the source, version and cell size actually used.

**Not verified:** none of the three endpoints has been called from a browser. The sandbox cannot reach the EEA host. The GioLandPublic path is the one the user supplied; its existence is not confirmed here.

### Water

| Order | Source | Endpoint | Layers |
|---|---|---|---|
| 1 | EU-Hydro River Network (EEA39) | `https://image.discomap.eea.europa.eu/arcgis/rest/services/EUHydro/EUHydro_RiverNetworkDatabase/MapServer/{id}/query` (envelope, GeoJSON, paged, quadtree split on overflow) | Layers read from `…/MapServer?f=json`, de-duplicated by name (lowest id). Strahler layers mapped to size classes (see below). River_Net_polygon and InlandWater → large |
| 2 | OpenStreetMap via Overpass (global) | `https://overpass-api.de/api/interpreter` (POST) | waterway river/stream/brook/riverbank/canal/drain/ditch; natural=water |

Not used by default: Coastal_polygon (sea), Transit_polygon, and the duplicate scale ranges (InlandWater id 3; Strahler 6–9 at ids 15–18).

**EU-Hydro Drainage Network (beta) is an advanced option, default off.** Enable it in *Advanced water options*. It is a modelled network: lines can be intermittent or incorrect, and are **not** mapped rivers. The panel and the result warn when it is included. Its layer names are not confirmed: the code matches names containing "drain" with a Strahler order. A drainage layer without a Strahler order is logged and left out.

**Strahler → size class (configurable).** The default map is:

| Class | Strahler orders | Status |
|---|---|---|
| small | 1, 2 | **untested assumption** |
| medium | 3, 4 | **untested assumption** |
| large | 5–9 | **untested assumption** |

The panel shows three text fields (comma-separated orders). An order not listed in any class is skipped. Duplicates or values outside 1–20 are refused with a message. These defaults have not been checked against any archaeological or hydrological source.

## CORS: which requests need a proxy

Requests made by the browser to other origins. Each is a potential CORS block; the browser hides the reason, so the Network tab shows it.

| Request | Host | Needs CORS on the response |
|---|---|---|
| EU-DEM WCS GetCapabilities and GetCoverage (×2 candidates) | image.discomap.eea.europa.eu | yes |
| EU-Hydro layer JSON and `/query` | image.discomap.eea.europa.eu | yes |
| Terrarium tiles | s3.amazonaws.com | yes (usually permitted) |
| Overpass | overpass-api.de | yes (usually permitted) |

**Status:** not verified. If the EEA host does not send `Access-Control-Allow-Origin` for the app's domain, every EEA request fails and the chain falls to Terrarium/Overpass with the reasons logged.

**Proxy switch (built, disabled).** `CONFIG.proxy` in `apm-providers.js` has `enabled: false`, a `prefix` and a `hosts` list. When enabled, requests to those hosts go through `prefix + encodeURIComponent(url)`. Nothing is routed through it while `enabled` is false.

**Proxy design (not built).** Use the existing Netlify pattern (`netlify/functions/*.mjs`, configured in `netlify.toml` with `[functions] directory = "netlify/functions"`):

- Function `netlify/functions/apm-proxy.mjs`. Reads `?url=`, decodes it once.
- **Domain allow-list**: only `image.discomap.eea.europa.eu` (and optionally `s3.amazonaws.com`, `overpass-api.de`). Any other host returns 403. Only `GET`, plus `POST` for Overpass.
- **Caching**: honour the upstream `Cache-Control`. Otherwise cache GetCapabilities for 24 h and GetCoverage responses for 7 days. Use Netlify Blobs or the CDN cache keyed by the full URL.
- **Rate limiting**: a per-IP token bucket (for example 30 requests/minute), held in Blobs. Respond 429 with `Retry-After`.
- Returns the upstream body and content type, adds `Access-Control-Allow-Origin` for the app origin, and logs status and duration only (no request bodies).
- Estimate: about 80 lines. It needs a decision on whether the proxy may be called from third-party origins (it should not be).

The proxy is not built, and no request is changed until a user enables it.

## Debug mode and diagnostics

- **Debug mode** (panel → *Debug log*, or `?apmDebug=1`) prints every record to the console as `[APM] {…}`.
- Records are always kept in memory (last 500). Each request record has: step (dem / water), method, URL, HTTP status, duration, content type, response size in bytes, reason on failure, and whether it went through the proxy.
- Each source decision is a `step` record: the provider, its endpoint, `used` / `failed` / `skipped`, the reason (for example *outside EEA-39 coverage* or *an earlier source was used*), and the duration. Capability reads are `caps` records (coverages, formats, CRS, limits, layer list).
- **Download diagnostics** exports a JSON bundle: the record list, app version, user agent, page path, point, radius, settings (weights, thresholds, minimum area and slope, water classes, drainage, Strahler map, proxy switch, debug flag) and the last result's provenance and warnings.

## TRAIN input

See [Romania TRAIN implementation](ROMANIA_APM_TRAIN_IMPLEMENTATION.md). Built-in data covers Romania only; elsewhere upload CSV.

## Approximation error (distance to water)

`raster.nearestWaterM` uses a local equirectangular distance at the query latitude, not the haversine distance. Measured against an exact haversine reference (dense sampling of each water segment), 300 random points per radius, 60 random water segments per fixture:

| Radius | Max abs error | Max relative error (points ≥ 100 m from water) | Mean relative error |
|---|---|---|---|
| 5 km | 5.1 m | 0.56 % | 0.22 % |
| 10 km | 21.6 m | 0.56 % | 0.25 % |
| 50 km | 130.7 m | 0.56 % | 0.26 % |

Notes:

- The relative error is stable at about 0.56 % at every radius. The absolute error grows with distance, and depends on how far the water segments spread. An earlier scratch run with a different fixture gave 79 m at 50 km. Treat 131 m as the figure for this fixture, not a universal bound.
- Relative error is not stated for points closer than 100 m to water, because the ratio becomes meaningless there. An earlier figure of "0.2 %" and a 9.6 % maximum at 5 km came from that near-zero case and is withdrawn.
- The tests check these bounds (`test-apm-next.js`, *approximation error vs exact haversine*). The brute-force tests check the implementation against a same-metric reference with per-point latitude scaling.

## Files

| Path | Role |
|---|---|
| `js/apm-next/apm-core.js` | Curves, MANUAL score, logistic fit, validation, thresholds, keyed validation messages. UMD. |
| `js/apm-next/apm-raster.js` | Grids, Horn slope/aspect, distance transform, rbush water distance. |
| `js/apm-next/apm-polygonise.js` | Score grid → highest-only production contours and classified raster areas; legacy all-class helper. Worker only. |
| `js/apm-next/apm-heatmap.js` | Bounded score-to-RGBA display raster, continuous ramp, geographic canvas-tile projection. |
| `js/apm-next/apm-worker.js` | Web Worker: `setAnalysis`, `score`, `train`, sampling. |
| `js/apm-next/apm-providers.js` | DEM candidates, GetCapabilities parsing, water sources, Strahler map, proxy switch, step and request log. |
| `js/apm-next/apm-pipeline.js` | `runManual`, `runTrain`, DEM and water decisions, keyed warnings, site-count status. |
| `js/apm-next/apm-i18n.js` | Romanian and English panel, period-selection and hybrid-map strings. |
| `css/next-gen-apm.css` | `.apm-*` styles. |
| `samples/apm-next-SYNTHETIC-sample-sites.csv` | Synthetic TRAIN sample (36 rows). |
| `test-apm-next.js` | Node test suite: `node test-apm-next.js` (60 tests). |
| `test-apm-train-performance.js` | TRAIN heatmap regression: bounded 50 km grid, worker guard, real pipeline/worker run, UAT tile budget and fallback. |
| `test-apm-next-browser.js` | Browser checks (14), run with `PUPPETEER_MODULE_DIR` set. |
| `LIVE_TEST.md` | Steps for the first live test and what to send back. |

Wiring: `index.html` loads the stylesheet and eight scripts (versioned `?v=20261030-apm-pick-hidden`). `sw.js` precaches the same files, including the heatmap module used by both worker and UI, under `detectlab-v321-apm-pick-hidden`.

## Verification status

- `node test-apm-next.js`: **60 tests pass.** (Browser checks: see below.) They cover terrain numerics (including the cos-latitude slope test at 65°N), distance transform, water distance (brute force at 10 km and 50 km, and the haversine error bounds), curves, logistic recovery, AUC and Kvamme, thresholds, the MANUAL score, polygonisation, CSV parsing (including BCE and the sample file), TRAIN thresholds (blocked below 10, before any download), provider parsers on fixtures (EU-Hydro layer list, Overpass, GetCapabilities), DEM candidate order, every failure reason, the fallback warnings (v1.1 → v1.0, and 25 m → Terrarium), the Strahler map, the drainage default, the proxy default, debug logging, translation key coverage (EN and RO), and the synthetic TRAIN recovery.
- **Browser checks (`test-apm-next-browser.js`, headless Chromium, real Leaflet, heatmap canvases and panel, pipeline stubbed):** 14 checks, all pass. They cover: APM off (a normal map click reaches the handler); a pick click goes to APM only and the flag clears after it; a handler registered during a pick is also blocked; closing the panel cancels a pick; the legend and the panel do not overlap at 390 px with a result, the legend returns when the panel closes, and the legend is visible at 1280 px; and the Terrarium-only note is shown as an info note with status *Done*; and a free account stays gated, with no developer banner. Point-selection checks verify computed display/zero panel height on desktop and phone, in both modes, including panning, attempts to reopen settings and CSS display overrides; settings return only after a point is accepted. Hybrid checks also verify coloured canvas pixels, unfilled outlines above the heat layer, zoom/pan, replacement/cleanup, no-hotspot behaviour and highest-only GeoJSON export. Run with `PUPPETEER_MODULE_DIR=<dir with puppeteer-core and @sparticuz/chromium>/ node test-apm-next-browser.js`; without the variable it is skipped.
- **Browser check limits:** the pipeline's `runManual` is stubbed, so no real DEM or water request is made. The map is a bare Leaflet map: the app's own click handlers (map-app.js etc.) are not loaded, because the full page needs login, Supabase and CDN scripts that the sandbox cannot reach. Their guard lines are checked by source in `test-apm-next.js`.
- **Not verified:** all live endpoints, their CORS headers, and the appearance on the real app map.

## Resolved in phase 4

0. **Developer premium override removed** (`?apmDevPremium=1` and its banner). Checked by a source test and a browser test: a free account stays gated even with the old localStorage key set.
1. **Map-pick click conflict.** Fixed with the shared `window.dlApmPicking` flag (see *Point picking and other map tools*). Checked by a source test for each handler and by the browser checks. Not yet checked in the real app.
2. **Legend overlapped the panel on phones.** Fixed: the map legend is hidden on narrow screens while the panel is open (see *Phone layout*). Measured in the browser at 390 px: before the fix the legend (x 213–380, y 741–834) overlapped the panel (x 12–352, y 183–774) by 139 × 33 px, about 4,600 px². After the fix there is no overlap.

## Phone layout (legend)

On screens up to 600 px wide the map legend (bottom-right) is hidden while the APM panel is open, because the panel (bottom-left, 340 px) would cover it. The panel repeats the heat gradient, very-high outline legend, score cutoff and class areas, so nothing is lost. The legend returns when the panel closes. Desktop widths are unchanged (checked at 1280 px).

## TRAIN robust site handling

After terrain/environment sampling, TRAIN hard-excludes sites on sea/water polygons, outside the DEM, on no-data cells, and exact duplicate coordinates with the same normalised name, recording each reason. Site altitude, slope, aspect and terrain-texture samples use a circular median neighbourhood with configurable `positionRadiusM=60 m`, never smaller than a DEM cell; water distance remains at the exact point. The motivation is to reduce small geocoding/DEM cell-position errors without blurring the water-distance signal.

Robust fitting uses a plain initial fit, then robust median/MAD standardized feature distances across site samples, Tukey-style soft site weights, and a refit. It skips below 20 valid sites; weights stay positive; no more than 20% are down-weighted. A compact flagged cluster of at least 8 sites and more than 15% of the set is preserved/reported as a possible second pattern. Spatial block CV repeats that robust process inside each training fold and scores every held-out site; panel diagnostics show robust and plain AUC/Kvamme. Grey map markers have reason tooltips and individual/restore-all actions; refits use cached samples and do not reload data.

Synthetic fixture performance: for 45 rule-following sites plus 5 uniformly random injected sites, this implementation down-weighted **5/5 injected**, **0/45 genuine**, and reduced L1 error from **0.314 (plain) to 0.275 (robust)** against the known illustrative weights. A 30% coherent second rule was preserved as a possible second pattern. **Real data will do worse**: this clean synthetic result is not an estimate of field-data detection accuracy.

The defaults are in one object, `DetectLabApmCore.robustTrainConfig` (`js/apm-next/apm-core.js`): position radius 60 m (at least one DEM cell), minimum 20 sites, maximum 20% down-weighted, Tukey weight floor 0.08, outlier distance 3.25 MAD-scaled units, and alternate-pattern cluster minimum 8 / >15% with radius 1 standardized unit. CV optimizer tolerance is relaxed to 1e-4 to meet the browser budget; the full-data optimizer uses the same tolerance. These are configurable starting points, not calibrated archaeological thresholds. A local synthetic benchmark with 1,000 sites plus 3,000 backgrounds completed the fit/CV path in about 1.8 s; actual browser hardware and bigger site pools may differ.

## TRAIN heatmap: bounded prediction raster and UAT budget (2026-11-02)

**Reported problem:** TRAIN was very slow and the tab crashed exactly when the heatmap should have appeared.

**Cause.** TRAIN trains on a fixed 50 km area and also *predicted* over that whole area at the native 25 m DEM resolution. That grid is about **4240 × 4240 = 18 million cells**. Every stage keeps one or more full-size arrays: terrain (slope/aspect/curvature/valid), altitude and soil percentiles, water distance transforms, the score grid, d3's Float64 contour grid and polygon-clipping's ring/exclusion geometry. A local reproduction with 12.5 million cells (30 m) died with `FATAL ERROR: … JavaScript heap out of memory` during `score`, i.e. right before the reply carrying the RGBA heatmap. The main thread was also doing ~4,000 native z14 UAT tile downloads, block by block, with tiles evicted from the bounded 600-entry cache before they could be sampled, leaving unverified (excluded) cells.

**What changed.**

- `raster.boundedGridForBBox()` keeps the same geographic extent but grows the cell size when a window exceeds **1,048,576 cells (1024 × 1024)**. A 50 km TRAIN prediction is now ~1024 × 1024 at roughly 100 m per cell; MANUAL's 1–10 km windows stay within a few percent of the native 25 m. TRAIN's site/background sampling grid uses a separate 4-million-cell budget, which also reduces the number of full-size WCS DEM tiles. The 512 × 512 display texture, contouring and class areas still use the full (bounded) analysis raster; the effective cell size is reported in provenance and as an `info.coarsePrediction` note (EN/RO), not as a warning.
- `computeArcheoExclusionMask()` uses a **coarser UAT pyramid level** (up to three zooms below native, at most 400 tiles) for large TRAIN windows and keeps all decoded tile masks in a run-local map, so there are no cache evictions, repeated downloads or unverified holes. If that pyramid level is incomplete or all-transparent, it falls back to the native level and the previous block-prewarm path — slower, but still fail-closed and correct. Row-wise Mercator caching and four probes per large cell keep the mask loop cheap.
- The worker now rejects any analysis above **2,097,152 cells** with a readable error instead of exhausting the tab; the pipeline's budget means normal runs never hit it.
- TRAIN no longer duplicates its warning list in the result (`t.warnings` and `warnings` were the same array).
- Asset tag `20261102-apm-train-bounded-grid`, shell cache `detectlab-v380-apm-train-bounded-grid`.

**Verification.** `node test-apm-train-performance.js` (9 checks) runs the real pipeline, protection-mask contract and worker source with mocked providers/tiles: the 25 m / 50 km run returns a visible 512 × 512 heatmap from a 1024 × 1024 grid in about 7 s in Node (10 DEM blocks), the coarse UAT pass uses ~290 tiles with zero unknown cells even with a 120-tile cache, cancellation aborts the download, missing or all-transparent coarse pyramids fall back to native coverage, and an oversized grid is refused with a readable error. `node test-apm-next.js`, `test-apm-exclusions.js`, `test-apm-heatmap.js`, `test-apm-train-network.js` and `test-archeo-potential.js` still pass. **Not verified:** live R2 pyramid levels, live WCS/Supabase latency, and the appearance on a real device; all numbers above are local synthetic measurements.

## TRAIN heatmap on phones: exclusion mask without polygon-clipping (2026-11-02)

**Reported problem:** on a phone the TRAIN run completed every step, then crashed the tab at the moment the final heatmap should have appeared.

**Cause.** With a bounded 1024 × 1024 grid the remaining peak was the last operation before the reply: `polygonise` subtracted the exclusion mask geometrically. `exclusionRectangles` emitted one polygon-clipping rectangle per horizontal run of masked cells — outside-circle cells, every UAT built-up blob and a protection disc per known site — and `polygonClipping.difference` swept all of them against the hotspot region. On a realistic TRAIN mask (1,200 sites, UAT blobs, 475k excluded cells of a 1024 × 1024 grid) that is ~12,000 clipping rings at roughly **18 kB and 75 µs each**: a local profile went from 19 MB to **377 MB of heap (551 MB RSS) inside `polygonise` alone**, and the full pipeline run peaked at 556 MB RSS. Desktop heaps absorb that; an Android renderer does not, and Web Workers share the page's process, so the tab died exactly at the display step.

**What changed.** The mask is applied in raster space, before marching squares, instead of as a boolean geometry:

- `applyExclusionBand()` in `js/apm-next/apm-polygonise.js` marks every masked cell **and its 8 neighbours** as `NaN` in the contour values. `NaN` is below every finite threshold d3-contour compares against (including the threshold-0 callers in the tests, where a band of zeroes would still count as "≥ 0" and be contoured straight back in).
- One cell of band is enough to be exact: d3-contour's smooth mode re-interpolates each vertex between the two cells sharing its edge (displacement ≤ half a cell) and every emitted segment stays inside its own 2×2 cell block. A 2×2 block containing a forbidden cell lies entirely inside the 3×3 band, is all-`NaN` and is never contoured — so no vertex and no segment can reach forbidden land, while the band itself (valid land) may be shaved by up to a cell. Masked runs still force `smoothIters: 0` and `preserveHoles: true`, so Chaikin corner-cutting cannot grow a polygon back into a hole, and every hole is at least 3×3 cells and survives the fragment-area filter.
- `exclusionRectangles` is deleted. The class-vs-class `difference` calls (medium − high, high − very-high) are unchanged: they only ever see contour regions, not mask runs.
- Same contract as before, now stronger in places: no forbidden cell centre inside any exported polygon, no segment through a forbidden cell's interior, zero measurable clipping area against forbidden cells. Class areas were already counted from the full-resolution score cells and do not move; the heatmap never used this path (it reads the mask directly at display resolution), so the continuous heat over protection zones is untouched.
- Asset tag `20261102-apm-mask-band` (apm-polygonise import in the worker, apm-worker URL in apm-ui), shell cache `detectlab-v396-apm-mask-band`; the older tags stay precached for shells that have not refreshed.

**Verification.** The same realistic mask that cost 954 ms / +229 MB for the boolean op now polygonises in **56 ms / +4.2 MB** (whole `polygonise`, local Node), and the full pipeline profile dropped from 556 MB to 198 MB peak RSS with `polygonise` adding 1.8 MB instead of 358 MB. New `node test-apm-heatmap-crash.js` (6 checks): the strict mask contract on adversarial patterns (thin lines, checkerboards, diagonal chains, scattered cells, discs, protection discs with scores present or NaN, highest-only and all-class paths), a realistic 1024 × 1024 TRAIN mask inside a phone-sized budget with **zero** `polygon-clipping` calls on the production path, and the worker/panel/PWA wiring. `test-apm-exclusions.js`, `test-apm-heatmap.js`, `test-apm-train-performance.js` (9), `test-apm-next.js` (62), `test-apm-robust*.js`, `test-apm-romania*.js`, `test-apm-server-rpc.js`, `test-apm-train-network.js`, `test-archeo-potential.js`, `test-archeo-report.js` and `test-apm-startup.js` pass. **Not verified:** frame rate and heap headroom on a real device.

## Known limitations

- Distances use a local equirectangular approximation (see the error table above).
- Large TRAIN heatmaps are scored at ~100 m cells (not the 25 m DEM native resolution), and their UAT exclusions are sampled from a coarser tile pyramid; small built-up features may be missed inside a coarse cell.
- If the UAT tile pyramid is unavailable below the native level, a 50 km run falls back to thousands of native tiles and remains slow, though it no longer crashes.
- The EEA39 test is a coarse bounding approximation.
- Curves are editable in MANUAL only. In TRAIN they are learned from the sites.
- The panel's position next to the app's other controls is not verified in the real app.

## Romania TRAIN correction (2026-11-01)

See [implementation and deployment gates](ROMANIA_APM_TRAIN_IMPLEMENTATION.md) and [verification report](TRAIN_CORRECTION_REPORT.md). The manual SQL was applied to production with user approval as migration `20261101163027_apm_romania_train_correction`; frontend deployment still requires the PR/static-host release. Historical test numbers elsewhere in this document are not evidence for this correction.

## Startup window behaviour (2026-11-01, changed 2026-12-21)

The stored `detectlab_apm_next` on/off preference no longer opens the
configuration window on startup. On web and installed-PWA launches, an enabled
feature starts minimized in the shared window drawer; restoring it is an
explicit user action. Switching the layer on deliberately still opens the
panel, and minimizing it does not switch APM off. Standalone embeddings without
the layer row continue to use their launcher.

Since 2026-12-21 the switch is not stored at all: every layer starts off when
the site opens, so APM Next-Gen starts off too and nothing is put in the
drawer at startup. A window that was open when the page was left is still
minimized to the drawer, with an explicit restore action.

Regression: `node test-apm-startup.js` (starts off whatever was saved, drawer
restore, explicit switches, repeated initialization, blocked storage, optional drawer/launcher
and matching versioned assets). The UI asset is
`20261101-apm-start-minimized`; the shell cache is
`detectlab-v366-apm-start-minimized`.

## Android PWA: heritage-like circles, slow zoom over a result (2026-11-02)

**Reported problem (Android PWA):** APM Next Gen loaded slowly, zooming over a finished result was very jerky, and circles that look like the Heritage layer's site radii appeared even with the Heritage layer switched off.

**Causes.**

- The circles were not the Heritage layer. Both modes exclude a 600 m + 100 m protection zone around every known site (`computeArcheoExclusionMask`). The heatmap made those cells **transparent**, so every site showed up as a circular hole that sharpened on zoom-in.
- Each 256 px heat tile was built in JavaScript on the main thread: 65,536 projected, bilinear, mask-checked samples per tile, repeated for every tile at every zoom.
- The mask loop queried a string-keyed spatial index for every cell (about 1 M cells for TRAIN). It yielded only every 16 rows, so on a phone it blocked the UI for long stretches.

**What changed.**

- Exclusion mask values are now: `0` scoreable; `1` forbidden and hidden (built-up, unverified UAT, outside the circle); `2` known-site protection zone on **verified free land**. A `2` cell is still never a result: no very-high polygons, no class areas, no score statistics, nothing exported. The worker scores it only for the display heatmap, so the heat stays continuous and no circles appear. A protection zone over built-up or unverified land stays hidden. Turning the Heritage layer on still draws its own red radii on top.
- The worker resamples the display raster **once** into a Web Mercator texture (at most 1024 px per side). Each texel comes from `sampleRGBA`, so the source-resolution mask applies exactly. The texture is transferred, and the full-resolution mask is no longer sent to the main thread. Each heat tile is now one `drawImage` from a shared `ImageBitmap`. In a real Chromium test, 48 tiles took **2 ms** of main-thread time instead of **~300 ms**, with the same colours and coverage at z8–z15.
- `computeArcheoExclusionMask` rasterises each site disc and polygon once, using the same predicates as `exclusionReason`. A randomised comparison against the previous code gave 0 differing cells. The loop now yields every ~10 ms with `scheduler.yield` / `MessageChannel`, which avoids the 4 ms `setTimeout` clamp. UAT row sampling reuses the last tile and the row's Mercator values. A 50 km / 1024 × 1024 TRAIN mask with 2,500 sites dropped from ~850 ms to ~250 ms in Node.
- Very-high outlines use `smoothFactor: 1.5`, so fewer path vertices are re-projected after each zoom.
- Asset tag `20261102-apm-continuous-heat` (apm-heatmap, apm-ui, apm-worker, archeo-potential), shell cache `detectlab-v386-apm-continuous-heat`.

**Verification.** `node test-apm-exclusions.js`, `test-apm-heatmap.js`, `test-apm-train-performance.js`, `test-apm-next.js`, `test-apm-train-network.js` and `test-archeo-potential.js` pass. With `PUPPETEER_MODULE_DIR` pointing at `puppeteer-core` + `@sparticuz/chromium`, `test-apm-next-browser.js` and the new `test-apm-heat-texture-browser.js` pass as well. **Not verified:** frame rate on a real Android device; the timings above come from desktop Node and headless Chromium.

## TRAIN "Run" step feels like it loads forever (2026-11-02)

**Reported problem:** after pressing "Run TRAIN model" (and in MANUAL mode too), the run can take a very long time, with no clear end in sight.

**Cause.** The prediction step fetched its three inputs strictly one after another even though none of them depends on another's result:

1. the prediction-window DEM raster (`prov.loadDemGrid`),
2. the water geometry in MANUAL mode (`fetchWaterChain`; TRAIN already has it from the sampling phase), and
3. the UAT built-up/known-site protection mask (`computeArcheoExclusionMask`) — for TRAIN's fixed 50 km window this is often a few hundred tiles on a cold cache.

Each of these is a separate network round trip. Fetching them in sequence added their times together instead of taking the longest of the three, so the run step's wall-clock time was roughly DEM + water + mask instead of `max(DEM, water, mask)`.

**What changed.** `js/apm-next/apm-pipeline.js` now starts all of the independent fetches together (`Promise.all`) and only combines them once every one has resolved, right before handing the analysis to the worker. `setPredictionAnalysis` (the function MANUAL and TRAIN both funnel through before scoring — see the 2026-11-01 note below) accepts an already-settled exclusion-mask result instead of always starting its own request, so the shared-mask contract and its regression test still hold; callers that don't pre-fetch (including the existing unit tests) keep working exactly as before. No scoring, masking or terrain logic changed — this only changes *when* each network request starts.

Asset tag `20261102-apm-parallel-fetch` (apm-pipeline.js only), shell cache `detectlab-v388-apm-parallel-fetch`.

**Verification.** `node test-apm-exclusions.js`, `test-apm-train-performance.js`, `test-apm-next.js`, `test-apm-train-network.js`, `test-apm-robust-train.js` and `test-apm-romania-contract.js` pass, including the "both prediction modes use the shared mask before sending data to the worker" contract test. **Not measured:** real-world wall-clock improvement against the production UAT/DEM endpoints (the automated tests use mocked network providers); the saving is proportional to how much the mask/water fetches previously added on top of the DEM fetch, which varies with connection speed and site density.

## Run window — the variable analysis on screen, loading bar underneath (2026-11-09)

A TRAIN run takes tens of seconds and the panel's progress bar is 6 px tall,
inside a panel the user has usually scrolled away from. The run now opens a
**window** (`.apm-run-overlay` / `.apm-run-card`, `js/apm-next/apm-run-overlay.js`,
styled in `css/next-gen-apm.css`): the page behind is blurred, the window itself
is translucent glass, and the loading bar sits directly under the animation.

What is in the window, in DOM order:

1. a title bar — what is running (panel TRAIN, hoard model, or the report's
   Next-Gen baseline) and a Cancel button when the caller can cancel;
2. the animation: the **existing loading preview**, i.e. the real variable
   analysis for up to four training sites — altitude, slope, aspect, curvature,
   the nearest water distance with its class, and the water / relief / soil
   diagrams, exactly as the panel showed it before. It is mounted inside the
   window and re-measures its canvas there (`detectlab:hostchange`). Where it
   cannot start (no 2D canvas, or the user unticked the preview) the window falls
   back to three pulsing rings and a sweep, so it is never an empty card;
3. the step text (the same progress message as the panel's status line);
4. the loading bar and the percentage.

The analysis is now offered for **hoards** too — the sampling work is the same
`sampleTile` call, so `apm-pipeline.js` no longer excludes hoard runs from the
preview.

The report path is identical: while the archaeological report asks this engine
for its baseline (*APM Next-Gen custom* or *APM Next-Gen train*), the same window
opens, the same widget is borrowed from the panel, and the bar follows the
engine's progress. The report's own status line keeps its per-stage text.

Accessibility and cost: the window is a `role="dialog"`, the bar is a
`role="progressbar"` with `aria-valuenow`/`aria-valuetext`, the decoration is
`aria-hidden`, and `prefers-reduced-motion: reduce` stops the motion while keeping
the geometry. The module mirrors state — `update({pct,label})`, `close()`,
`setAnimation(node)`, `clearAnimation()` — with no timers, no requests and no map
access, and only one window can exist at a time.

**Verification.** `node test-apm-run-overlay.js` (layout order, bar semantics and
clamping, single instance, borrowed animation host, cancel contract, CSS blur and
reduced motion, no I/O) and `test-apm-train-network.js`: a real settlement TRAIN
shows the widget with real sample values and the bar under it, a hoard TRAIN shows
the hoard title and the same widget, a run without a 2D canvas keeps the rings, and
a real `report.run({mode:'train'})` shows and removes the same window.

## Hoards / tezaure: the same result as settlements, and a hoard baseline for the report (2026-11-09)

The TEZAURE category used to produce a different *kind* of answer: a 1–10 km
prediction disc at its own lattice, its own tile size, its own filters and a
narrower period choice, so the same engine looked like two products. It no
longer does.

**What is now shared, not mirrored**

- **Prediction window.** A hoard TRAIN predicts over `TRAIN_AREA_KM` (**50 km**),
  exactly like a settlement run — `radiusKm` no longer depends on the category.
  The 150 km is the *training* radius (`hoards.config.js: trainingRadiusKm`), the
  same way settlements train and predict on 50 km. The dashed circle on the map
  still shows the radius that was trained.
- **Exclusions.** The same `computeArcheoExclusionMask` call over the same
  prediction grid with the same radius: protection radii, UAT mask and heritage
  layers decide what can be scored, for both categories.
- **Output.** `apm-worker.js` is shared, so the hoard run returns the same
  `geojson` (veryhigh outlines), the same continuous heat raster
  (`MAX_PREDICTION_CELLS`-bounded), the same thresholds, `scoreStats`,
  `areaKm2`, `provenance` and `diagnostics`; `drawResult` renders both through
  one code path. `test-apm-train-network.js` compares a hoard run with a
  settlement run and requires the same threshold keys and the same extent
  (±5 %).
- **Filters.** The same `minSites` (10) / `warnSites` (30) rule, the same
  period list mechanics, the same `TRAIN_ROBUST_CONFIG` folds, the same
  `minAreaM2` and smoothing. `hoardProvider.filter` only replaces *which
  records* are the positives; the period selection is applied by the same
  `params.period`.
- **The radius control** is MANUAL-only for both categories, and the analysis
  preview is offered to hoards too.

`apm-pipeline.js` keeps one guard: a hoard prediction radius must be
`> 0` and `<= 50 km` (`Hoard prediction radius must be between 1 and 50 km`).
The report passes its own radius (1–10 km), which is why the lower bound exists.

**The archaeological report can now train on hoards**

`Report settings → Baseline → APM Next-Gen — train mode` gained a second field,
**Training category** (`#archReportTrainCategory`: *Settlements* / *Treasures /
hoards*, next to *Training period*). Choosing *hoards*:

1. `DetectLabApmUi.report.periods(centre, token, 'hoards')` lists the deposit
   period groups from `DetectLabHoardProvider.groups()` — the same groups the
   TEZAURE panel shows, fetched from the same `apm_hoards_within` RPC, cached
   per centre and category. The settlement repertory is not touched;
2. the note under the select speaks about deposit periods, and groups with
   fewer than 10 deposits stay disabled, exactly like the settlement ones;
3. `report.run({mode:'train', category:'hoards', …})` trains the model on the
   hoards, over the report's own radius, and the result is used as the APM
   baseline component in the same way as a settlement model (same class map
   `veryhigh/high/medium → 5/4.5/4`, same allowed-class filter, same PDF
   figures);
4. the model records `meta.baselineCategory` (`'settlements'` or `'hoards'`), so
   the PDF cover/method lines read *APM Next-Gen — train mode · Tezaure / comori
   · <period>*. Outside train mode the choice is ignored and reset to
   settlements, so a later custom run never inherits it.

The hoard release gate still applies: without `trainingAllowed()` the report
fails closed with the same `hoard.pending` message the panel shows.

**Verification.** `node test-apm-train-network.js` (13 checks: hoard result
structure/thresholds/extent against a settlement run, the report hoard period
list from the hoard RPC only, and the report hoard run in the same window),
`node test-archeo-report.js` (markup, default category, period re-fetch on
change, `category` handed to the engine, `baselineCategory` in the model),
`test-apm-hoards.js` and the rest of the APM suite. Shell cache
`detectlab-v417-apm-train-parity`, asset tag `20261109-apm-train-parity`.
**Not measured:** wall-clock and network cost of a real hoard run at 150 m
resolution — the tests use synthetic DEM/hoard fixtures, never live services.

## Panel copy removed from TEZAURE TRAIN (2026-11-09, operator request)

The hoard TRAIN settings used to carry four explanatory paragraphs and an
operator-override note under the controls: the radius/resolution sentence
(`hoard.area`), the discovery-bias paragraph (`hoard.notice`), the
sources/licence line (`hoard.attribution`), the "periods describe the objects"
paragraph (`hoard.objectDates`) and the override statement (`hoard.override`).
All five are gone — the elements, the run-button tooltip and the i18n keys in
both languages. What stays in that block is controls only: *Include approximate
positions*, *Background comparison points*, and the closed-gate note
(`hoard.pending`) that explains a disabled button.

Nothing about safety moved out of the data: `warn.hoardOverride` still travels
in every result produced under the operator switch, and the result panel lists
it, so an export cannot be mistaken for a reviewed model. `test-apm-train-network.js`
asserts the panel no longer contains those texts and that the result still does.

## TRAIN in Denmark — Fund og Fortidsminder as the site source (2026-11-11)

APM Next-Gen TRAIN used to have exactly one settlement source (the Romanian
National Archaeological Repertory) and one hoard source (DARMC / RAN through
Supabase). A centre inside the Danish box (54.3–58.0 N, 7.5–16.0 E) now reads
its positives from **Fund og Fortidsminder** (Slots- og Kulturstyrelsen, CC0)
instead — for **both** TRAIN categories. Nothing about the Romanian path moved:
the same point outside Denmark still queries `archaeological_sites_a`, and the
module is loaded but never called.

| | Settlements (`AȘEZĂRI`) | Hoards (`TEZAURE`) |
|---|---|---|
| module | `js/apm-next/apm-denmark-sites.js` (`DetectLabApmDenmarkSites`) | same module, `getHoards()` |
| layers | `public:fundogfortidsminder_punkt_fredet` + `_punkt_ikkefredet` | same two point layers |
| CQL (`anlaegstype ILIKE …`) | `Kulturlag`, `%grube%`, `%ildsted%`, `%stolpehul%` | `%depotfund%`, `%mønt%` |
| verified counts in the DK box, 2026-11-11 | 3 004 / 10 045 / 466 / 366 | 1 117 / 2 193 |
| record | one per locality (`stednr`) — a place with a cultural layer *and* four pits is one site, `featureCount: 5` | one per locality, `hoardType` from the register's own `anlaegstype` |
| period | `datering` free text → the reviewed table below | same |
| position accuracy | 50 m (working value, `positionAccepted: true`) | same |

`Enkeltfund` (44 210 features) is a **single find**, not a hoard, and is
deliberately left out of the hoard class. `%skattefund%`, `%offerfund%`,
`%bebyggelse%`, `%boplads%` and `%hustomt%` all answer **0** on this service, so
no "settlement" or "hoard" flag exists to filter on: the settlement class is the
register's habitation vocabulary (a cultural layer or a house's post-holes *is*
a settlement trace) and the hoard class is the two deposit types above. Both
derivations are ours and are named as such in the status line.

### Dating

`datering` is the only dating the register publishes, and it is coarse
("Jernalder", "Romersk jernalder", "Oldtid"). The period table in
`CONFIG.danishPeriods` is consulted **specific → general**, first hit wins, so a
record that says "Germansk jernalder" is `germansk` and never also plain
`jernalder`; "Oldtid" is only the fallback. Unrecognised text stays **undated**
rather than becoming a date. The year ranges are conventional Danish
boundaries — broad envelopes for filtering, **not** excavated dates — and the
same table is repeated in `js/apm-next/hoards.config.js`
(`danishPeriodGroups`) so the hoard period picker can offer the Danish groups
next to the Roman-era ones.

### Backgrounds — the same trap as outside Romania

`params.backgroundAllowed` is the Romanian repertory predicate. A Danish box
answers "no" for every candidate, so the fit ends with *needs both site and
background samples*. The pipeline now recognises `_meta.region === 'denmark'`
(`denmarkRecords`) and passes `null` — backgrounds are terrain samples from the
same 50 km box, and the run says so in a `warn.denmarkBackground` line.

### What the panel shows

`train.denmarkLoaded` / `hoard.denmarkLoaded` (RO + EN) name the register, the
number of localities, the number of raw features behind them, and the per-type
breakdown; a reached feature cap, the per-run budget or a failed query are
appended, never swallowed. Below ten positives the run blocks as everywhere else
and the CSV upload stays available. The exported result records
`siteSource.id = 'denmark-heritage'` (or `'denmark-heritage-hoards'`) with the
WFS URL and "Feature points; 50 m working value".

### Known limitations

* **Heritage register, not a settlement census.** Only what has been recorded and
  left a trace on that layer; a Danish village with no register entry is not a
  positive. The TRAIN result in Denmark is a comparison against *recorded* sites.
* **Capped queries.** 2 000 features per request, 4 000 per category, 25 s per
  request, 8 requests per category. A reached cap is reported as `truncated`.
* **Accuracy is a working value.** The register publishes no per-feature
  positional accuracy; 50 m passes the 100 m filter but is not a measurement.
* **No find-level detail.** The record points at the register's locality page
  (`url`); the app does not pull the individual find lists.
* **Easting/northing.** The service silently answers in EPSG:25832 metres when
  `CQL_FILTER` is sent without `bbox`; every request here always carries
  `bbox=W,S,E,N,EPSG:4326` (asserted in `test-apm-denmark-sites.js`).
* `witx.dk` remains disabled — no request is made to that host.
* Verified against the live service on 2026-11-11 from a machine that could reach
  `kulturarv.dk`; the sandbox that built this cannot, so the test suite uses
  fixtures and the counts above are the recorded probe answers.

### 2026-11-23 — elevation selection must not wait forever

The reported stop at `prog.chooseDem` exposed an unbounded wait: sequential
EU-DEM probes used fetch/body reads without deadlines, so an endpoint that
never settled prevented reaching Terrarium. This is a confirmed code defect,
not a live verification that EEA is currently down (external DEM hosts are not
reachable from this development environment).

DEM HTTP requests and body reads now have 10-second deadlines and abort their
network controller. The complete centre probe (including cache access and
image/TIFF decoding) has a 15-second deadline per candidate and checks run
cancellation while waiting. Failed probes retain keyed timeout diagnostics and
continue through the existing source preference order; if all fail, the normal
`err.noDem` error is returned instead of indefinite progress. There is no
synthetic/flat elevation fallback. Other provider HTTP requests/body reads have
a 75-second deadline (Overpass advertises 60 seconds). The shell cache and the
three affected script URLs are bumped for installed PWAs.

Offline verification: `node test-apm-dem-timeout.js` covers stalled fetch,
stalled body, abort, probe fallback, all providers failing, and cancellation;
`node test-apm-next.js` passes 62 tests. Actual EEA/AWS availability and browser
CORS behaviour still require a deployed-browser check.
