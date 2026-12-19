# Country dock — search-bar country switcher & “Exit view”

## What changed

Selecting a country on the globe used to be a pure hand-off: the Leaflet map
was fitted to the country with a loose `maxBounds` and the only way back to
another country was the “Change Country” pill. That pill is now gone as well
(it sat next to the “?” help button) — the dock below carries country switching
entirely. Now the choice *owns* the map:

- **The view is locked to the country.** After the temporary 3D gate zooms to
  the clicked country, the gate cross-fades into the working map's flat 2D
  Leaflet/Web-Mercator basemap. The same World Imagery tiles are used on both
  surfaces, so the hand-off has no unrelated basemap flash. Panning is then
  clamped to the country box (`maxBoundsViscosity: 1`) and the zoom floor sits
  just under the fitted zoom, so the user cannot wander off.
- **A country dock is glued under the search bar** (inside `#mapSearchWrap`,
  so it shares the bar's anchor point and hidden/visible state). It shows the
  current 2-letter code and drops open the full list of country initials;
  hovering (or focusing) an initial prints the full country name, clicking it
  moves and re-locks the map to that country — no globe needed.
- **No hillshade here.** The dock used to carry a “World hillshade” checkbox
  (Esri World Hillshade tiles over the basemap). It was removed in v474: the
  only hillshade left in the app is the terrain sheet's **Hillshade** row.
- **“Exit view”** appears centred in the lower part of the screen once the
  locked country view is zoomed all the way out. It releases the lock, pulls
  back to the European overview and reopens the globe, so leaving a country
  view always means choosing the next one.

## Files

- `js/country-dock.js` — the whole UI: initials grid, hover names,
  exit-view button. Talks to the globe only through
  `window.DetectLabGlobeGate`.
- `css/country-dock.css` — dock strip, slide-down panel, initials cells and
  the exit pill.
- `js/globe-country-picker.js` — new country-switching / lock API:
  `listCountries()`, `nameOf(iso)`, `selectCountry(iso)`, `prefetch()`,
  `isLocked()`, `unlock()`, `exitView()`, plus the tightened
  `restrictLeafletToCountry()` and the `detectlab:country-lockchange` event.
- `js/map-app.js` — `window.DetectLabCountryDock.attach(map)` right after the
  globe gate, `window.unfilterLayersForCountry()` (the layer-coverage dimming
  belongs to the locked view only), and the flat ArcGIS Web-Mercator basemap
  stack used by the working map.
- `js/globe-arcgis-gate.js` plus `js/globe-country-picker.js` — the temporary
  3D selection surface and canvas fallback. Both stage the Leaflet 2D camera
  before the gate fades away; the working map remains the source of truth after
  the hand-off.
- `index.html` — the dock markup (inside `#mapSearchWrap`), the exit-view
  button (inside `.map-frame`), the CSS/JS tags.
- `js/translations.js` — `country_dock_title`, `country_dock_hint`,
  `country_exit_view` (EN + RO).
- `sw.js` — shell `v192`, precaches the dock, the local ArcGIS gate adapter,
  and the canvas fallback assets (not the remote ArcGIS SDK).
- `tools/country-dock-preview.html` — dev harness: the dock on a real Leaflet
  map with Esri imagery, no auth, no rest of the app.
- `test-country-dock.js` — the regression suite.

## How it works

### 1. The lock

`restrictLeafletToCountry(map, bbox)` (gate module) now:

- remembers the map's *own* `minZoom`/`maxZoom` once (`state.baseMinZoom` /
  `baseMaxZoom`), so switching country after country can never ratchet the
  zoom floor upwards;
- computes the opening zoom as `min(FIT_MAX_ZOOM = 11, boundsZoom(country
  box, 2 × FIT_PADDING))`, measured inside the map's *base* zoom range, clamped
  to that baseline — micro-states (Monaco, Vatican, San Marino) open on a sane
  local view instead of a single street, and switching country after country
  neither inherits the previous lock's zoom floor nor mis-measures the fit
  (Leaflet's `fitBounds()` frees `FIT_PADDING` on each side, i.e. counts a
  symmetric padding twice). It is the *same* call (`countryFitZoom` +
  `countryHandoffFrame`) that the 3D globe camera is flown to, so the two
  surfaces meet on one zoom (see `GLOBE_COUNTRY_GATE.md` → “One hand-off frame”
  and “A lock never leaks its zoom floor into the next country”);
- applies `maxBounds = country bbox padded by LOCK_PAD (0.15°)` with
  `maxBoundsViscosity = 1` (a drag past the edge snaps straight back);
- sets `minZoom = fitZoom − LOCK_ZOOM_SLACK (1)` and `fitBounds(...,
  { padding: [24, 24], maxZoom: fitZoom })`. The floor is a **full zoom level**
  below the fit on purpose, so the zoom-out that reveals “Exit view” always has
  room. (It used to be a hard requirement: Leaflet snapped zooms to whole
  levels. Since the continuous-zoom change the 2D map has `zoomSnap: 0` — see
  `js/zoom-fluid.js` — so a fractional floor is reachable too; the slack is now
  a choice, and `fitZoom` itself may be fractional);
- adds `country-view-locked` to `<html>` and fires
  `detectlab:country-lockchange` (`{locked, iso, bbox, fitZoom}`).

`unlockCountryView()` reverses all of it (`setMaxBounds(null)`, baseline zoom
range, `unfilterLayersForCountry()`, class removed, event fired).

### 2. Switching country without the globe

The dock calls `DetectLabGlobeGate.selectCountry(iso)`, which warms the local
atlas (`ensureReady()`), takes the country's `bboxEU` — or `approxBbox(iso)`
built from the static `APPROX_CENTER` table when the geometry is unavailable —
and then runs the *same* path as a globe pick: `persistSelection` →
`applySelection` (lock + `filterLayersForCountry`) → the
`detectlab:country-selected` event. A dock switch starts directly on the normal
flat 2D working-map path; it does not reopen or animate the 3D gate. Search
sources and layer filtering therefore follow a dock switch exactly like they
follow a globe pick. `prefetch()` is fired after any selection so the next
switch is instant.

### 3. The dock UI

- It lives inside `#mapSearchWrap`, so it inherits the search bar's centring,
  width and the `auth-hidden` reveal that already hides the bar until a country
  is active. CSS shows it only with `body.country-selected`.
- `html.globe-gate-open` (set/cleared by the gate while the globe is on screen)
  hides the dock while the globe is on screen. The gate has no “Change Country”
  pill any more; to reach the globe from a locked country view the user zooms
  out to the floor and takes “Exit view”.
- A `MutationObserver` on `#mapSearchResults` adds `dock-suppressed` while the
  search autocomplete is open, so the two never overlap.
- The initials grid is rebuilt from `listCountries()` on every open, on
  `detectlab:country-selected` and on `detectlab:langchange` (the names follow
  the UI language). Hover/focus prints the name into the panel footer *and*
  sets the native `title`, so both mouse and touch/keyboard users get it.
- Clicking a cell sets `is-busy` until the promise resolves (geometry load),
  then closes the panel and refreshes the chip.

### 4. Hillshade — removed in v474

The dock's “World hillshade” overlay (`World_Hillshade` tiles in
`pane_world_hillshade`, `localStorage['detectlab_world_hillshade_v1']`,
`window.toggleWorldHillshade`) is gone, with its checkbox and its ⓘ. It was a
base-layer hillshade from an earlier implementation; the terrain sheet's
**Hillshade** row (`js/visualization-modes.js` → `window.createTerrainOverlay`)
is the only hillshade. A stored flag is read once by the sheet and then deleted,
so a choice made in the old checkbox is not lost.

### 5. “Exit view”

Visible only when `isLocked()` **and** the map sits on the *reachable* zoom
floor — `reachableFloor()` rounds `minZoom` up to the next `zoomSnap` step on a
map that snaps (a 5.65 floor counts as 6; the 2D map has `zoomSnap: 0` since
the continuous-zoom change, so there the floor is the raw `minZoom`) — **and**
the user actually asked to zoom out since the
country was locked. Two signals count as “asked”: a `zoomend` that lowered the
zoom, and a map-container `wheel` with `deltaY > 0` (countries like Russia whose
floor equals the map's own minimum cannot zoom out at all, so Leaflet swallows
the gesture and no `zoomend` ever fires). The pill therefore never shows on the
freshly fitted view. Clicking it calls
`DetectLabGlobeGate.exitView()`: unlock → `setView([48.5, 14], max(baseMinZoom,
4))` → `openGate()`. If the user then closes the globe with ✕ they keep a free
map with the previous country's layers intact (nothing was forgotten — only the
lock was released).

**PWA stacking.** The pill is bottom-centred and, in the installed PWA, lifted
to `60px + env(safe-area-inset-bottom)` above the home indicator — the same
slot the bottom-centre 2D/3D switch uses. `evaluateExitButton()` therefore also
toggles `body.country-exit-open`, and `css/country-dock.css` turns that class
into `--country-exit-lift: 46px` (PWA only) so `css/map3d-terrain.css` can step
the 3D switch and the 3D bar above the pill. Details, measurements and the
regression test: `PWA_EXIT_VIEW_3D_STACK.md` / `node test-country-exit-3d-stack.js`.

## Notes for future changes

- Run `node test-country-dock.js` and `node test-globe-arcgis-gate.js` after
  touching the country flow; `node test-globe-canvas-picker.js` continues to
  guard the no-WebGL fallback. The dock suite covers the initials grid, hover
  names, switch call, the hand-off frame (`countryHandoffFrame` / `fitZoom`),
  and every exit-button transition.
- The dock's UI is intentionally free of `querySelectorAll`: it keeps an
  `iso → element` map (`_test.state.buttons`) so the headless suite can drive
  it with the same minimal DOM stub the other suites use.
- Versioning: bump the `?v=` query of a changed local asset in `index.html`
  **and** the matching `sw.js` precache entry together, then raise
  `CACHE_NAME` (currently `detectlab-v192-flat-hist-maps`). The SDK/theme CDN stays
  lazy and is not an app-shell precache entry.
- Manual QA: `python3 -m http.server` at the repo root, open
  `/tools/country-dock-preview.html`; the overlay status line reports the lock
  and the zoom floor while you click through.
