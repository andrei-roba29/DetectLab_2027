> Layer removal (2026-11-15): two Heritage rows are retired — **Finds and
> ancient monuments (marine points)** (`fortidsminder_punkt_marin`, WMS
> `fundogfortidsminder_punkt_marin`) and **Relief hillshade (Danish heritage
> service)** (`kulturarv_relief`, WMS `relief`). Both entries left
> `js/danish-layers.config.js`, and because the panel, the registry mirror, the
> backend catalogue copy and the health probes all read that one file, the rows,
> `danish.fortidsminder_punkt_marin` / `danish.kulturarv_relief`, their
> `GetMap` requests (and the marine points' `GetFeatureInfo` identify) and
> their health probes disappeared with them. The Heritage section now has 12
> rows. Service worker shell v426, config tag `20261115-heritage-trim` — see
> “Retired rows” below.

> UI update (2026-12-13): the Danish thematic sections no longer display a
> decorative blue vertical bar to the left of their sublayers. The outer
> Denmark mount and the Heritage, Historical maps and Ortophoto bodies use the
> same unbordered glass-row layout as the shared Heritage sources; the existing
> LiDAR accordion is unaffected.

> UI update (2026-11-15): the three generated Denmark sections — **Patrimoniu**
> (Heritage), **Hărți istorice** (Historical maps) and **Ortophoto** — no
> longer carry an icon in front of the title. They used to copy the LiDAR
> accordion's blue target glyph, which read as “this is a LiDAR section” over
> registers, scanned sheets and orthophoto years; the element is gone from
> `js/danish-layers.js` and its two rules from `css/styles.css`. The header is
> the title, its ⓘ button, the expand chevron and the master switch.
> At the same time every **Historical maps** sublayer row gained the layers
> window's tile photo — a picture of one of that sheet's OWN tiles behind the
> controls, dimmed under the shared violet wash, exactly as the Romanian
> historical sublayers have had since 2026-10-25. The photo is a 168×96
> `GetMap` over a town the series covers (Aarhus / Odense / Aabenraa / Aalborg
> / Copenhagen — see `DENMARK_ROW_STYLE.md`), asked through the same-origin
> `/api/geo/dk-dtk25` proxy, so the token stays server-side and a deployment
> without one leaves the plain glass row. Service worker shell v425, tag
> `20261115-danish-panel-rows`.

> UI update (2026-11-18): parent categories that contain sublayers (Albania,
> Denmark, Finland, UK Heritage, Hoards and the historical/heritage groups) no
> longer show their own switches. The sublayer rows remain independently
> switchable; standalone layers keep their switch. Existing group state inputs
> remain only as hidden compatibility state for older programmatic controls.

> UI update (2026-10-26): thematic sections now appear directly in the layer list, without a country master layer. All Albanian and Danish LiDAR rows live once under the existing shared LiDAR accordion. Country filtering and per-layer controls remain in place.

> UI update (2026-10-28): the Heritage section now exposes **every** layer of
> the official Slots- og Kulturstyrelsen Kulturarv WMS
> (`www.kulturarv.dk/ffgeoserver/public/wms`, GetCapabilities updateSequence
> 526). Ten sublayers were added beside the three rows that already were
> there — five more area views (all / administrative / heritage /
> protection-zone / marine), the three line views (all / protected / marine),
> the marine points and the service's own `relief` raster — all direct,
> public, CC0 1.0, EPSG:3857 like their siblings, off by default, with the
> vector rows answering GetFeatureInfo clicks (a small map-module fix makes
> polygon/line records open their popup anchored on the click). Service
> worker shell v290, config/module tag `20261028-kulturarv-sublayers`.
> (2026-11-15: two of those ten — the marine points and the `relief` raster —
> were retired again; see “Retired rows”.)

> UI update (2026-10-27): every free Denmark layer is now styled exactly like
> the other countries' rows (Romania's free rows are the template) — a glass
> sublayer row with the pill on/off switch (`.apm-toggle-switch`), an
> “Opacity” line with the ⓘ button and percentage badge, and its own opacity
> slider. The “Base map” section is gone: there are no Danish radio base maps
> any more. All rendered layers are independent overlays (the historical
> sheets, orthophoto years and DTK25 included; DTK25 now lives under
> Historical maps; it used to be the one layer on by default, and since
> 2026-12-21 no Danish layer starts on). The former base rows — the
> GeoDanmark spring-orthophoto year dropdown and the Danish OSM
> base — are no longer rendered; their catalogue entries remain for the
> proxy, the registry and the 3D catalogue, but stored preferences for them
> are never restored. The separate “Denmark · DHM hillshade (DHM/Terræn)”
> WMTS row is also removed from the LiDAR accordion: its terrain/surface
> products are the Danish WMS LiDAR rows below; the WMTS module stays loaded
> only as the 3D registry builder (`lidar.dk-dhm`).

## Free Denmark-only source groups (October 2026)

The Danish panel shows four collapsible groups, with no premium gate. Each
group header carries an expand chevron; there is no group-level switch, and
every layer inside has its own switch and opacity slider:

- **LiDAR** (inside the shared LiDAR accordion, after the global “Hillshade
  LiDAR derivate” row): LiDAR hillshade 1.6 m (DHM historik); LiDAR
  hillshade, exaggerated terrain (quickDHM); LiDAR terrain hillshade (DHM);
  LiDAR surface hillshade (DHM).
- **Heritage**: Protected nature types (NBL § 3); Scheduled ancient monuments
  (areas); then the official Kulturarv WMS family as sublayers — Finds and
  ancient monuments: all areas, administrative areas, heritage areas,
  protection zones, marine areas, all lines, protected lines, marine lines,
  protected points, unprotected points (12 rows in total). The marine point
  view and the service's `relief` hillshade were retired on 2026-11-15. The
  monument layers reuse the official Kulturarv public services (CC0), while
  the nature overlay comes from Danmarks Miljøportal.
- **Historical maps**: Topographic map 1980–2001; Topographic map 1953–1976;
  Low measuring table leaves 1901–1971; High measuring table leaves 1842–1899;
  Prussian measuring table leaves 1877–1920; Denmark · DTK25 topographic map
  (1:25,000).
- **Ortophoto**: 2008, 2005, 2002, 1999.

These groups inherit the Danish panel's country filter: selecting a country
other than Denmark hides them. All of them are overlays now, so any
combination can be stacked and each slider blends its sheet over the
basemap — the same rule as the Romanian free layers. Existing layer
IDs/preferences are preserved.

### Deployment

Set **DATAFORSYNINGEN_TOKEN** on the backend/Netlify deployment for both the
five historical maps and the summer orthophotos. Historical maps use the
original Dataforsyningen `_DAF` WMS endpoints; **no Datafordeler API key is
needed for these groups**. Free app access does not remove provider authentication.
The token stays server-side and is never sent to browsers. Missing credentials
produce the existing explicit unavailable status, not silent tiles.

The supplied “2002” request actually points at 2008. The catalogue retains its
separate `orto_sommer_2002` endpoint rather than mislabelling 2008 imagery.
Live availability of that endpoint (and the other upstream services) must be
checked in deployment; the sandbox cannot reach these provider hosts. WMS tiles
continue to use the existing EPSG:3857 / WMS 1.3.0 integration, rather than copying
a fixed EPSG:25832 viewport from a sample request.

---

# Denmark · Danish maps — how the layer group works

*(README section for the Danish work; the machine-checked catalogue lives in
`WMS_WMTS_LAYER_AUDIT.md`, the licences and credentials in `DATA_SOURCES.md`,
and the LiDAR/terrain companion in `DENMARK_LIDAR_DATAFORSYNINGEN.md`.)*

The Danish entries — topographic, orthophoto, LiDAR and heritage base maps and
overlays, plus the permission-gated witx placeholders — are described in
**`js/danish-layers.config.js`** and drawn by **`js/danish-layers.js`**. They
appear in the existing layer panel as one group,
*“Danmark · danske kort / Denmark · Danish maps”*, and the base maps also appear
as buttons in the existing basemap control. Nothing about the existing layers,
their controls, the projections or the default view changed.

```
index.html                          #danishRow … #danishSubLayers (one empty container)
js/danish-layers.config.js          the Danish layer catalogue — the only file to edit for a change
js/danish-layers.js                 reads the config, builds rows, panes, tiles, WFS
backend/src/lib/danish-layers.mjs   the three routes: credentials, params, cache
backend/src/lib/danish-layers.config.cjs  generated copy of the config (see below)
backend/src/routes/geoProxy.js      the same routes for the Express deployment
netlify/functions/dk-*.mjs          thin wrappers for Netlify
tools/map3d-dev-server.mjs          serves the routes locally (phone testing, 375 px)
tools/sync-danish-config.mjs        regenerates that copy; --check fails on drift
```

The backend owns those routes and is deployed **on its own** — Railway builds this
repository with `backend/` as the root directory, so the container only contains
`/app/src/…`. No file under `backend/` may therefore import anything above it
(an `../../../netlify/…` or `../../../js/…` specifier becomes `/netlify/…` in the
container and the process dies at startup with `ERR_MODULE_NOT_FOUND`). That is
why the library lives at `backend/src/lib/` and why the layer config is vendored
next to it as `danish-layers.config.cjs`:

```bash
node tools/sync-danish-config.mjs          # after editing js/danish-layers.config.js
node tools/sync-danish-config.mjs --check  # what the test suite runs
```

It is a `.cjs` file because `backend/package.json` is `"type": "module"`: a `.js`
copy there would be parsed as ESM and `require()` would return an empty object.
The proxy library imports it with a **static**
`import danishLayerConfig from './danish-layers.config.cjs'`. Do not replace that
with a runtime `createRequire(path.resolve(...))` lookup: Netlify could not trace
that lookup, omitted the config from the deployed Danish function bundles, and
made every LiDAR, historical-map and orthophoto request fail with
`MODULE_NOT_FOUND`. The static import works in both the Netlify and Railway
deployments.
`test-danish-layers.js` enforces both rules — it scans every `backend/` source for
a relative `import`/`require` that resolves outside `backend/`, and it runs the
`--check` above, so neither the crash nor a stale mirror can come back unnoticed.

## The layers

| id | group | type | group-switch default | needs |
|---|---|---|---|---|
| `danish.dtk25` | overlay (Historical maps) | WMS 1.3.0 | **yes** — off at entry | `DATAFORSYNINGEN_TOKEN` |
| `danish.orto` | base (catalogue only, no panel row) | WMS 1.3.0 | no | `DATAFORDELER_USERNAME` + `DATAFORDELER_PASSWORD` |
| `danish.osm` | base (catalogue only, no panel row) | XYZ | no | — |
| `danish.naturtyper` | overlay | WMS 1.3.0 (direct) | no | — |
| `danish.fortidsminder` | overlay | WFS 2.0.0 → GeoJSON | no | — |
| `danish.fortidsminder_punkt_fredet` | overlay | WMS 1.3.0 (direct) | no | — |
| `danish.fortidsminder_punkt_ikkefredet` | overlay | WMS 1.3.0 (direct, z8+) | no | — |
| `danish.fortidsminder_areal_*`, `danish.fortidsminder_linie_*`, `danish.fortidsminder_linje_fredet` | overlay (Heritage sublayers) | WMS 1.3.0 (direct, z8–z9+) | no | — |
| `danish.lidar_dhm_surface_hillshade` | overlay | WMS 1.3.0 | no | `DATAFORSYNINGEN_TOKEN` |
| `danish.historic-witx` | base | XYZ | **disabled** | written permission from witx.dk |
| `danish.witx_fundogfortidsminder_areal`, `danish.witx_fundogfortidsminder` | overlay | WFS | **disabled placeholders** | written permission from witx.dk |

The full list — historical maps, summer/spring orthophotos, the three other
LiDAR overlays — is in `DATA_SOURCES.md`, which is the licence and attribution
register.

## Retired rows

Two Heritage rows were removed on 2026-11-15 at the user's request:

| id (gone) | row title (gone) | WMS layer it asked for |
|---|---|---|
| `danish.fortidsminder_punkt_marin` | Finds and ancient monuments (marine points) | `fundogfortidsminder_punkt_marin` |
| `danish.kulturarv_relief` | Relief hillshade (Danish heritage service) | `relief` |

They are **deleted from the catalogue, not switched off.** `enabled: false` is
this project's marker for a third-party host we have no written permission for
(the `witx.dk` placeholders), and it keeps the entry — title, endpoint, licence
— in the file. A retired official layer should leave nothing to load, so the two
objects were removed from `js/danish-layers.config.js` together with their ids in
the Heritage `panelGroups` list.

Everything else follows from that one file, so there was nothing to unpick
elsewhere:

- `js/danish-layers.js` renders `CONFIG.enabledLayers()` and the `panelGroups`
  ids — the rows, switches, sliders and ⓘ buttons simply stop being built.
- `js/layer-registry.js` (`registerDanishLayers()`) mirrors the config, so
  `danish.fortidsminder_punkt_marin` and `danish.kulturarv_relief` are no longer
  registered, in 2D or in the 3D catalogue.
- `backend/src/lib/danish-layers.config.cjs` is generated by
  `node tools/sync-danish-config.mjs` and was regenerated.
- `js/wms-health.js` derives its probe URLs from the registry, so no health
  check asks `kulturarv.dk` for those two names any more; the offline audit
  (`tools/audit-wms-layers.mjs` → `WMS_WMTS_LAYER_AUDIT.md`) no longer lists
  them either.
- A returning visitor's `localStorage['detectlab_danish_layers_v1']` may still
  name them. `applyStored()` walks the layers the config knows and ignores
  unknown keys, so a stale preference cannot resurrect a row or issue a request.

The Kulturarv service still publishes both names (GetCapabilities
updateSequence 526); they are simply not offered here. `test-danish-layers.js`
asserts the retirement: eleven of the thirteen published names stay wired, and
the two retired ones appear in no config entry, no `panelGroups` list, no panel
row and no registry id.

## Provider access: the Dataforsyningen token

Everything the Danish group asks of
`api.dataforsyningen.dk` is authenticated with one credential, the personal
**token** in `DATAFORSYNINGEN_TOKEN`. Per Dataforsyningen's own *Log ind og Token*
page (<https://confluence.kds.dk/display/MYD/Log+ind+og+Token>):

* every request must be **HTTPS** (TLS ≥ 1.2); HTTP is not served, and a call
  with no token or a wrong token fails — the service keeps no session, so the
  token travels with **every** request;
* the token is created and rotated by the account owner on
  [dataforsyningen.dk](https://dataforsyningen.dk/user#token) (user icon →
  *Administrer token til webservices og API'er* → *Opret ny token*), where it can
  also be named and given an expiry date;
* it may be sent **either** as the `token` HTTP header (what the docs recommend,
  because a header stays out of access logs, browser history and `Referer`)
  **or** as the `token` query parameter (what Dataforsyningen's own KVP examples
  and this repo's proxy use; the KVP is what their WMS/WMTS documents show).

This repo never puts the token in a browser: `js/danish-layers.config.js` points
credentialed rows at the same-origin `/api/geo/…` routes, and
`backend/src/lib/danish-layers.mjs` adds the KVP server-side. A token is
account-wide, so exposing it client-side would hand the whole subscription to
every visitor.

Two things to check when copying request URLs out of a browser's Network tab:

1. **The token in the copied URL is not yours.** Example requests in docs,
   screenshots and other people's sites carry *their* token (and sometimes a
   `9854…` sample). Replace it — pasting it into this repository would leak a
   third party's credential and still fail if it was revoked.
2. **`wms.datafordeler.dk` uses a different credential from
   `api.dataforsyningen.dk`.** The Datafordeler WMS/WMTS answers to a service
   user (`username`/`password`, what `DATAFORDELER_USERNAME` /
   `DATAFORDELER_PASSWORD` are for) or to a Datafordeler **`apikey`** query
   parameter. An `apikey=` copied from a Network tab is not the Dataforsyningen
   token and cannot be swapped for it. This repo reaches the same historical
   products through `api.dataforsyningen.dk/…_DAF` with the token instead, so
   only one credential is needed for the Danish WMS group.

`js/dataforsyningen-dhm-layer.js` is the one piece that uses the header form: it
asks the same-origin `/api/geo/dk-dhm` route, which attaches `token` as a header
when it talks to the WMTS.

## Environment variables

Set these on the deployment (Netlify / Express / local shell) — never in the
repository or browser:

```bash
DATAFORSYNINGEN_TOKEN=…   # Dataforsyningen personal token → DTK25
DATAFORDELER_USERNAME=…   # Datafordeler service user (tjenestebruger) → orthophoto
DATAFORDELER_PASSWORD=…
```

A missing variable is a first-class state, not a crash: the route logs the
missing variable name server-side and returns a generic HTTP 503. The row shows
a generic configuration notice without variable names or secret values. For a
Netlify-to-Railway proxy, configure `DANISH_PROXY_ALLOWED_ORIGINS` with exact
frontend origins; do not use wildcards. The local preview uses the same
server-side proxy; no secret is injected into served HTML.

## Adding or changing a layer

Everything is data. Edit `js/danish-layers.config.js` — no map code changes:

```js
{
    id: 'orto2019',                       // stable id: pane/row/storage names
    title: { da: 'GeoDanmark Ortofoto 2019', en: 'GeoDanmark orthophoto 2019' },
    group: 'base',                        // 'base' (mutually exclusive) | 'overlay'
    type: 'wms',                          // 'wms' | 'xyz' | 'wfs'
    url: '/api/geo/dk-orto',              // what the browser calls
    upstream: 'https://services.datafordeler.dk/…/WMS',   // docs / direct fallback
    layers: 'geodanmark_2019_12_5cm',     // the LAYERS value (or typeName for WFS)
    crs: 'EPSG:3857', format: 'image/png', transparent: false,
    version: '1.3.0', tiled: true, tileSize: 256,
    minZoom: 6, maxZoom: 22, maxNativeZoom: 19,
    attribution: 'Ortofoto © <a href="…">Klimadatastyrelsen</a> / GeoDanmark',
    opacity: 1, defaultOn: false, enabled: true, auth: 'token' | 'basic' | 'none',
    requiresCredentials: ['DATAFORDELER_USERNAME', 'DATAFORDELER_PASSWORD'],
    auth: 'basic',
    provider: 'GeoDanmark / Klimadatastyrelsen, distributed by Datafordeleren',
    licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourcePage: 'https://dataforsyningen.dk/data/981',
    bounds: [[54.4265, 7.99125], [57.7781, 15.5995]],
    notes: '…', wfs: null, permission: { required: false, note: '' }
}
```

Then, in order:

1. `node test-danish-layers.js` — the suite reads the config and checks the row,
   the request format, the credential handling, the i18n strings and the
   `index.html`/`sw.js` wiring. It fails loudly if the config and the panel
   disagree.
2. `node tools/audit-wms-layers.mjs --write=WMS_WMTS_LAYER_AUDIT.md` — rebuilds
   every layer's real request; it also insists that a third-party host is either
   guarded (`js/wms-health.js` `HOSTS`) or declares `guard: false` **with** a
   `selfGuardedReason`, so a new endpoint cannot silently go unmonitored.
3. `node test-wms-layer-audit.js`, `node test-wms-health.js`.
4. Bump the `?v=` tag of the changed files **and** of every test that pins them
   (`grep -rl '<tag>' .`), plus `sw.js`'s `CACHE_NAME` and precache list.
5. Update `DATA_SOURCES.md` (licence, attribution, credential, permission) and
   the checklist at its end.

Rules the config may not break: no secret ever appears in it; a `base` layer is
added to the `base` group only if the provider licence permits tiles; a layer
whose licence is unclear or non-commercial ships `enabled: false` with
`permission.required: true` and a note saying what is missing.

## Known limitations

* **Orthophoto needs a service user.** Datafordeler rejects every anonymous
  request (`Unauthorized access`), so `danish.orto` stays off until the
  credentials above are set. Everything else about the row works: it is visible,
  it explains itself, and it switches on as soon as the deployment can answer.
* **DTK25 is capped at zoom 17** (`maxNativeZoom`): beyond that Leaflet upscales
  the last real tile instead of asking the provider for tiles it does not have.
* **The heritage overlay starts at zoom 13** and shows at most 400 features per
  view (`maxFeatures`), debounced 450 ms after the map settles. That is
  deliberate: the register's terms forbid harvesting — we query per view, we do
  not copy the dataset. Its polygons are drawn in **neon orange**
  (`#ff5e00` outline, `#ff9e3d` fill) so the scheduled monuments stand out over
  any basemap.
* **The two monument point layers draw from zoom 7 (protected) and zoom 8
  (not protected).** The Denmark view lands at zoom ≈7–8, so a higher gate made
  "switch on" look like nothing happened — the dots were simply not requested
  at that zoom. Both layers are raster WMS read directly from the agency
  GeoServer; the service answers `GetFeatureInfo` on a map click and the
  browser opens a popup on the nearest monument (type, dating, register
  numbers, link to the Fund og Fortidsminder page). If the cross-origin JSON
  answer is CORS-blocked, the same request is asked as HTML and rendered in a
  sandboxed iframe, so the record still shows.
* **The other eight Kulturarv WMS rows (added 2026-10-28) follow the same
  contract** — direct, tokenless, EPSG:3857, CC0 — with their layer names
  taken from the live GetCapabilities (updateSequence 526): the broad views
  open at z8 and the dense area/line views at z9. Their polygon/line records
  answer clicks too; `tools/verify-danish-capabilities.mjs` re-checks all the
  names against the service from a network that may reach it. (The ninth and
  tenth rows of that batch — the marine points and the `relief` raster — were
  retired on 2026-11-15; see “Retired rows”.)
* **The kultur arv tile service answers failures with HTTP 200** — either a
  `ServiceExceptionReport` XML document or all-alpha tiles, which look like an
  empty layer until the tile is re-requested. `watchTiles` therefore re-issues
  the tile layer once (2 s) when nothing has loaded yet, which clears the cold
  cache on first switch-on.
* **DTK25 2023 only.** The service also publishes `dtk25` (latest) and 2002–2023
  vintages, and the orthophoto service publishes one layer per year plus a faster
  WMTS twin; all of them are *reported* in `DATA_SOURCES.md` and none is enabled,
  because only the six requested layers were added.
* **`danish.historic-witx` is disabled** and nothing in the site requests
  `witx.dk`: its licence is unknown and hotlinking needs the owner's written
  permission first.
* **The heritage WFS is proxied**, because its `fetch()` response needs CORS and
  the register's answers are large; the raster layers are not, since Leaflet
  draws WMS as an `<img>` and needs no CORS for that.
* **Mobile:** the group is one more accordion row in the existing panel; it was
  checked against the 375 px layout and every switch, slider and info button is
  reachable by keyboard (`Tab`, `Space`, arrow keys, `Escape` for the info
  panel).

## The archaeological layers, Danish edition (2026-11-10)

The two Premium archaeological layers — **„Zone cu potențial arheologic"** and
**„Raport arheologic"** — are not Romanian-only any more. Their scoring,
triangulation, bubble packing, heatmap, legend, exclusions and PDF layout are
**unchanged**; only two inputs are swapped per country, and both swap points are
explicit in the code:

| | Romania | Denmark |
|---|---|---|
| sites | `window._localLayerData[0\|5\|6]` (RAN points, tumuli, RAN polygons) | `js/archeo-dk-source.js` → public `Fund og Fortidsminder` **WFS** (`public:fundogfortidsminder_punkt_fredet`, `_punkt_ikkefredet`, `_areal_fredet`, `_linje_fredet`), CC0 |
| protection radius | 600 m + 100 m clearance | **100 m + 25 m** (the 100 m `beskyttelseslinje` around ancient monuments, § 18 naturbeskyttelsesloven, plus a 25 m allowance) |
| built-up (UAT) exclusion | UAT red raster, fail-closed, 500 m clearance in the report | **none** — see below |
| APM baseline in the report | APM 2.0 or Next-Gen | **Next-Gen only** (APM 2.0's raster stops at the Romanian border) |

### How the Danish sites reach the existing engine

`js/archeo-dk-source.js` is a source adapter, not a second algorithm. It maps
each WFS `Feature` onto the exact shape `buildGlobalSiteIndex()` already reads
from `_localLayerData`:

```
{ 0: FeatureCollection(points), 6: FeatureCollection(polygons) }
```

* points → layer `0`; `areal_fredet` polygons → layer `6`; `linje_fredet`
  lines → one point at the **midpoint** of the line (a linear monument is still
  a monument);
* properties are trimmed to `anlaegstype`, `datering`, `frednr`, `stednr`,
  `url`, `betegnelse`, `kommune`, `sogn` and flagged with `__dk: true`, so the
  report knows `frednr` is not a RAN code and links to
  `kulturarv.dk/fundogfortidsminder` instead of `ran.cimec.ro`;
* one request per type, `bbox` in `W,S,E,N` + `EPSG:4326`, capped at 1500
  features per type and 4000 per run; a reached cap is reported as
  `truncated`, never hidden;
* `areal_fredet` falls back to the same-origin proxy `/api/geo/dk-heritage`
  (400-feature cap) when the direct WFS answer is refused;
* a 10-minute in-memory cache keyed by the bbox keeps a repeated run off the
  network; `_archeoPotentialResetCache()` clears it.

If **every** type fails, the run ends with `heritage_unavailable` and says so —
no empty map, no invented sites. The status line, the info window and the
report's site table all name the actual source (Slots- og Kulturstyrelsen, CC0).

### Why Denmark gets no UAT exclusion

The `zona roșie` in Romania is the UAT built-up raster: candidates are only
allowed on land *outside* the built-up area. Denmark has no equivalent raster in
this app (no Danish UAT/GBB tiles are wired), and inventing one from a WMS
overlay would be a different product decision. So:

* the potential layer sets `field.uat.applied = false` and never requests a
  single UAT tile (asserted in `test-archeo-denmark.js`);
* the report writes `meta.uatApplied: false`, `meta.uatAvailable: false` and
  `thresholds.uatClearanceM: null`, and the PDF does not claim a UAT clearance;
* all the *real* exclusions stay: site protection radii (100 + 25 m), site
  polygon outlines, the analysis circle, and the chosen APM baseline.

Country detection is geometric — a point inside the Danish bbox
(54.3–58.0 N, 7.5–16.0 E) runs the Danish path, a point inside the Romanian bbox
runs the Romanian one, and a point in neither keeps the legacy Romanian
behaviour. `ARCH_POTENTIAL_CONFIG.REGION.OVERRIDE = 'DK'` (or `'RO'`) forces a
region from the console.

### Known limitations of the Danish edition

* **Bulk coverage is not the goal.** The WFS is queried per analysis window,
  capped, and never used to replicate the register; the sanctioned route for the
  full dataset is the official CSV/MapInfo/shp dump (see `DATA_SOURCES.md`).
* **No dating field per record.** `datering` is free text ("Jernalder",
  "Bronzealder", "Oldtid"); the report shows it verbatim and only derives a
  period key when the text matches a known rule — same policy as the Romanian
  names, which also carry the dating instead of a column.
* **APM 2.0 cannot be used in Denmark.** The report refuses it with an explicit
  status message instead of silently switching to Next-Gen.
* **The threshold values differ by country on purpose.** A Danish candidate may
  sit 130 m from a monument while a Romanian one must stay 700 m away; the two
  radii come from two different legal regimes, not from a tuning choice.

### The same register as the TRAIN site source (2026-11-11)

The potential layer and the report read `api/geo/dk-heritage`-style WFS queries;
**APM Next-Gen TRAIN reads the same register separately**, through
`js/apm-next/apm-denmark-sites.js`, because TRAIN needs a different shape
(categories, periods, deduplication) and must not inherit the analysis cache or
the 1 500-feature cap of the map layer. The swap point is `settlementGetSites()`
in `apm-ui.js`:

* centre inside the Danish bbox → `DetectLabApmDenmarkSites` (settlements:
  `Kulturlag`, `%grube%`, `%ildsted%`, `%stolpehul%`; hoards: `%depotfund%`,
  `%mønt%`);
* centre anywhere else → the previous source, untouched.

One record per locality (`stednr`), the register's own `datering` turned into a
period through a reviewed table, 50 m working accuracy, 2 000 features per
request / 4 000 per category, every cap and every failure surfaced in the status
line and in `_meta`. Details, counts and limitations: `NEXT_GEN_APM.md`
§ *TRAIN in Denmark*.
