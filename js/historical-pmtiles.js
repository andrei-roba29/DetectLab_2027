/* ============================================================================
 * historical-pmtiles.js — historical maps kept as PMTiles archives
 * ----------------------------------------------------------------------------
 * WHAT IT IS
 *   A historical map can be ONE file: a PMTiles archive (the whole tile
 *   pyramid inside a single object) on Supabase Storage. The browser reads it
 *   with HTTP byte-range requests — the header, then the directory entries,
 *   then each tile — through the pmtiles library (js/vendor/pmtiles.js).
 *   No tile server and no proxy are involved.
 *
 *   The first archive is „Austro-Ungaria sec XIX” (premium.austro-hungary-19
 *   in js/layer-registry.js): the Spezialkarte der österreichisch-ungarischen
 *   Monarchie 1:75 000 (Library of Congress, Geography and Map Division),
 *   JPEG tiles, z0–z14. The same reader serves the 171-archive
 *   historical-world catalogue (premium.hist-*, HIST_WORLD_MAPS.md), whose
 *   rows js/historical-world-maps.js renders and switches through the
 *   generic toggle/opacity functions below.
 *
 * WHAT IT GUARANTEES
 *   • the zoom range and the extent come from the archive HEADER at runtime;
 *     the registry's numbers are only what the layer starts with;
 *   • a tile the archive does not have is a transparent tile, never an error
 *     (a mosaic of map sheets has ragged edges);
 *   • a failure of the archive itself (CORS, a backend that cannot serve
 *     ranges, a URL that no longer answers) is never swallowed: it reaches
 *     the row's status line, verbatim;
 *   • the 2D layer draws its own tiles (createTile), so a sheet the user
 *     moved in 2D is draped in 3D from the very same pixels; unshifted, the
 *     3D view reads the archive itself through the `pmtiles` protocol (the
 *     registry's tile template).
 *
 * Exposes window.DetectLabHistPmtiles:
 *   .VERSION .COVERAGE .ids() .countries(id) .availableFor(id, iso)
 *   .title(id, lang) .credit(id) .def(id) .header(id) .tile(id, z, x, y, opts)
 *   .leafletLayer(id, map) .paneName(id) .toggle(id, on) .setOpacity(id, pct)
 *   .isOn(id) .previewCandidates(id, centre, zoom) .status(id)
 * ========================================================================== */
(function (root) {
    'use strict';

    var VERSION = '2026-12-22-austro-hungary-19-v1';
    var HEADER_TIMEOUT_MS = 20000;
    var TILE_TIMEOUT_MS = 30000;
    /* A failed archive is not asked again for this long: one broken header
     * would otherwise be retried once per tile of the view. */
    var HEADER_RETRY_MS = 15000;
    var TILE_SIZE = 256;
    /* A 1×1 transparent GIF — the tile the layer shows where the archive has
     * none. It really loads, so the 3D mirror never waits for an <img> that
     * will not fire. */
    var TRANSPARENT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    /* The modern countries the map really covers — a curated list, exactly
     * like COUNTRIES_DATA for the CENAGIS sheets, mirrored by LAYER_COUNTRIES
     * in js/map-app.js (the country filter's own data; test-austro-hungary-19-
     * pmtiles.js checks the two against each other). The archive's bounding
     * box is NOT coverage: it also spans Germany, Bulgaria, Greece or Turkey,
     * where no Austro-Hungarian sheet was ever drawn, and a rectangle test
     * would offer the map to every country the box grazes (France and the
     * United States included, whose own boxes wrap the globe). The source of
     * the set (Library of Congress) names these countries. */
    var COVERAGE = {
        'premium.austro-hungary-19': ['AT', 'BA', 'HR', 'CZ', 'HU', 'IT', 'MD', 'ME', 'PL', 'RO', 'RS', 'SK', 'SI', 'UA'],
        /* bukowina1856 (USV digitisation, Supabase bucket „Harti"): the four
         * RASTER archives join the founding map here, so their rows get the
         * same globals (install() below reads ui.fn), the same header-driven
         * zoom window and the same status line. The lists are the curated
         * country coverage of each sheet — verified against the picker atlas
         * (data/countries-50m.json) by test-bukowina1856-premium.js, mirrored
         * by `countries` in js/layer-registry.js and LAYER_COUNTRIES in
         * js/map-app.js. The fifth bukowina1856 archive (Legendarium) is
         * VECTOR and lives in js/historical-bukowina1856.js instead. */
        'premium.charta-principatelor-1864': ['BG', 'HU', 'MD', 'RO', 'RS', 'SK', 'UA'],
        'premium.siebenburgen-1859': ['RO'],
        'premium.kummerer-1855': ['CZ', 'HU', 'PL', 'RO', 'SK', 'UA'],
        'premium.mieg-1778': ['RO', 'UA']
    };

    var state = Object.create(null);

    function entry(id) {
        if (!state[id]) {
            state[id] = {
                id: id,
                archive: null,
                url: '',
                header: null,
                headerPromise: null,
                headerError: null,
                retryAt: 0,
                error: null,
                layer: null,
                opacity: null,
                pending: new Map(),          /* <img> → { controller, url, settled } */
                tiles: { loaded: 0, missing: 0, failed: 0 }
            };
        }
        return state[id];
    }

    function describe(error) {
        return String((error && error.message) || error || 'unknown error');
    }

    function registry() {
        var r = root.DetectLabLayers;
        return r && typeof r.get === 'function' ? r : null;
    }

    function defOf(id) {
        var r = registry();
        return r ? r.get(id) : null;
    }

    function library() {
        var lib = root.pmtiles;
        return lib && typeof lib.PMTiles === 'function' ? lib : null;
    }

    function lang() {
        try {
            if (typeof root._currentLang === 'function') {
                var current = root._currentLang();
                if (current) return String(current).toLowerCase();
            }
            var docLang = root.document && root.document.documentElement && root.document.documentElement.lang;
            if (docLang) return String(docLang).toLowerCase();
        } catch (e) { /* a restricted WebView: Romanian is the default */ }
        return 'ro';
    }

    /** A UI string: the page's own dictionary first, Romanian/English after. */
    function text(key, ro, en) {
        try {
            if (typeof root._t === 'function') {
                var value = root._t(key);
                if (value && value !== key) return value;
            }
        } catch (e) { /* the dictionary is optional */ }
        return lang() === 'ro' ? ro : en;
    }

    /** The row's title in `code` (the page language by default). */
    function title(id, code) {
        var def = defOf(id);
        var t = def && def.title;
        if (!t) return id;
        if (typeof t === 'string') return t;
        if (!code && typeof root._t === 'function') {
            try {
                var translated = root._t(t);
                if (translated) return translated;
            } catch (e) { /* fall through to the table below */ }
        }
        var l = String(code || lang()).toLowerCase();
        return t[l] || t.en || t.ro || id;
    }

    /** The credit line of a map (the registry's attribution). */
    function credit(id) {
        var def = defOf(id);
        return (def && def.attribution) || '';
    }

    /** The curated coverage of a map: the ISO-A2 codes it is offered for.
     *  COVERAGE above is the hand-curated list of the founding archive; the
     *  historical-world catalogue (js/layer-registry.js, HIST_WORLD_MAPS.md)
     *  carries its own per-map list, computed from the country picker's real
     *  polygons intersecting each map's real extent. Both are the same kind
     *  of answer — a curated ISO list, never the archive's bounding box —
     *  so the fallback reads the definition's own `countries`. */
    function countries(id) {
        if (COVERAGE[id]) return COVERAGE[id].slice();
        var def = defOf(id);
        return (def && Array.isArray(def.countries) ? def.countries : []).slice();
    }

    /** Is the map offered for this country? No country = the global view. */
    function availableFor(id, iso) {
        var code = String(iso || '').toUpperCase();
        if (!code || code === 'ALL') return true;
        return countries(id).indexOf(code) !== -1;
    }

    function mapInstance(map) {
        return map || root._dlMap || root.map || null;
    }

    function paneName(id) {
        return 'pane_histpm_' + String(id).replace(/[^a-z0-9]+/gi, '_');
    }

    /* ── the archive ─────────────────────────────────────────────────────── */

    /** The one PMTiles instance of a map. Created on first use, reused by the
     *  2D layer and by the row photo, so the header and the directories are
     *  fetched once. */
    function archive(id) {
        var def = defOf(id);
        if (!def || !def.url) throw new Error('Unknown historical PMTiles layer: ' + id);
        var e = entry(id);
        if (!e.archive || e.url !== def.url) {
            var lib = library();
            if (!lib) throw new Error('The pmtiles library (js/vendor/pmtiles.js) is not loaded.');
            e.url = def.url;
            e.archive = new lib.PMTiles(def.url);
            e.header = null;
            e.headerPromise = null;
            e.headerError = null;
            e.retryAt = 0;
        }
        return e.archive;
    }

    function withTimeout(promise, ms, message, onTimeout) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (typeof onTimeout === 'function') {
                    try { onTimeout(); } catch (e) { /* the timeout stands anyway */ }
                }
                reject(new Error(message));
            }, ms);
            Promise.resolve(promise).then(function (value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    /** [west, south, east, north] when the header carries a usable box. */
    function headerBox(h) {
        if (!h) return null;
        var b = [Number(h.minLon), Number(h.minLat), Number(h.maxLon), Number(h.maxLat)];
        var ok = b.every(function (v) { return isFinite(v); }) && b[0] < b[2] && b[1] < b[3];
        return ok ? b : null;
    }

    /** The image type the header declares (PMTiles tile type: 2 PNG, 3 JPEG,
     *  4 WebP, 5 AVIF). An unknown type leaves the Blob unlabelled. */
    function mimeOf(h) {
        var type = h && h.tileType;
        return type === 2 ? 'image/png' : type === 3 ? 'image/jpeg' : type === 4 ? 'image/webp' : type === 5 ? 'image/avif' : '';
    }

    /** The header: zoom range, extent and tile type, read at runtime. */
    function header(id) {
        var e = entry(id);
        if (e.header) return Promise.resolve(e.header);
        if (e.headerPromise) return e.headerPromise;
        if (e.headerError && Date.now() < e.retryAt) {
            return Promise.reject(new Error(e.headerError));
        }
        var a;
        try {
            a = archive(id);
        } catch (error) {
            e.headerError = describe(error);
            e.error = e.headerError;
            e.retryAt = Date.now() + HEADER_RETRY_MS;
            return Promise.reject(error);
        }
        e.headerPromise = withTimeout(Promise.resolve().then(function () { return a.getHeader(); }),
            HEADER_TIMEOUT_MS, 'the archive did not answer within ' + (HEADER_TIMEOUT_MS / 1000) + ' s')
            .then(function (h) {
                if (!h || typeof h.maxZoom !== 'number' || typeof h.minZoom !== 'number') {
                    throw new Error('the archive returned no PMTiles header');
                }
                if (h.tileType === 1) {
                    throw new Error('this archive holds vector tiles (MVT), not a raster map');
                }
                e.header = h;
                e.headerError = null;
                e.error = null;
                e.retryAt = 0;
                applyHeader(id, h);
                return h;
            })
            .then(function (h) {
                e.headerPromise = null;
                return h;
            }, function (error) {
                e.headerPromise = null;            /* the next toggle tries again */
                e.headerError = describe(error);
                e.error = e.headerError;
                e.retryAt = Date.now() + HEADER_RETRY_MS;
                throw error;
            });
        return e.headerPromise;
    }

    function tileX(lng, z) { return Math.floor((lng + 180) / 360 * Math.pow(2, z)); }

    function tileY(lat, z) {
        var rad = lat * Math.PI / 180;
        return Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * Math.pow(2, z));
    }

    function latAt(y, n) {
        return 180 / Math.PI * Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n)));
    }

    /** [west, south, east, north] of tile (z, x, y) in Web Mercator. */
    function tileBox(z, x, y) {
        var n = Math.pow(2, z);
        return [x / n * 360 - 180, latAt(y + 1, n), (x + 1) / n * 360 - 180, latAt(y, n)];
    }

    function boxesIntersect(a, b) {
        return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    }

    /**
     * Tile (z, x, y) of the archive as `{ blob, mime }`, or null when the
     * archive has no such tile — outside its zoom range, outside its extent,
     * or simply not there (the ragged edge of a mosaic).
     * `opts.signal` aborts the request; `opts.controller` is aborted when the
     * archive does not answer in time.
     */
    function tile(id, z, x, y, opts) {
        opts = opts || {};
        var signal = opts.signal;
        if (signal && signal.aborted) return Promise.resolve(null);
        return header(id).then(function (h) {
            if (signal && signal.aborted) return null;
            if (z < h.minZoom || z > h.maxZoom) return null;
            var box = headerBox(h);
            if (box && !boxesIntersect(tileBox(z, x, y), box)) return null;
            var request;
            try {
                request = archive(id).getZxy(z, x, y, signal);
            } catch (error) {
                return Promise.reject(error);
            }
            return withTimeout(Promise.resolve(request), TILE_TIMEOUT_MS,
                'the archive did not answer for tile ' + z + '/' + x + '/' + y + ' within ' + (TILE_TIMEOUT_MS / 1000) + ' s',
                function () {
                    if (opts.controller) {
                        try { opts.controller.abort(); } catch (e) { /* already aborted */ }
                    }
                })
                .then(function (found) {
                    if (!found || !found.data || !found.data.byteLength) return null;
                    var mime = mimeOf(h);
                    return { blob: new root.Blob([found.data], { type: mime }), mime: mime };
                });
        });
    }

    /* ── the row's status line ───────────────────────────────────────────── */

    function setStatus(id, kind, message) {
        var def = defOf(id) || {};
        var ui = def.ui || {};
        var doc = root.document;
        var el = doc && ui.status ? doc.getElementById(ui.status) : null;
        if (!el) return;
        if (kind === 'ok') {
            el.textContent = '';
            el.hidden = true;
            return;
        }
        el.textContent = kind === 'loading'
            ? text('hist_pmtiles_loading', 'Se citește arhiva PMTiles…', 'Reading the PMTiles archive…')
            : text('hist_pmtiles_error', 'Arhiva PMTiles nu poate fi citită: ', 'The PMTiles archive could not be read: ') + message;
        el.hidden = false;
    }

    function noteError(id, error) {
        var e = entry(id);
        e.error = describe(error);
        setStatus(id, 'error', e.error);
    }

    /* ── the 2D layer ────────────────────────────────────────────────────── */

    /** What the header says about the pyramid, applied to the live layer. */
    function applyHeader(id, h) {
        var layer = entry(id).layer;
        if (!layer || !layer.options) return;
        var L = root.L;
        var box = headerBox(h);
        var changed = false;
        /* The layer shows at every zoom: below the archive's first level
         * and above its last, createTileComposited draws the native
         * tiles into the map-zoom tile — the archive's own window is the
         * native range, not the layer's visibility range. (Leaflet's
         * native level scaling is disabled in leafletLayer: it mints
         * 4^gap tiles under the viewport and froze the tab.) */
        if (layer.options.minZoom !== 0) { layer.options.minZoom = 0; changed = true; }
        if (layer.options.minNativeZoom !== h.minZoom) { layer.options.minNativeZoom = h.minZoom; changed = true; }
        if (layer.options.maxNativeZoom !== h.maxZoom) { layer.options.maxNativeZoom = h.maxZoom; changed = true; }
        if (L && typeof L.latLngBounds === 'function' && box) {
            var next = L.latLngBounds([[box[1], box[0]], [box[3], box[2]]]);
            var current = layer.options.bounds;
            var same = current && typeof current.equals === 'function' && current.equals(next);
            if (!same) { layer.options.bounds = next; changed = true; }
        }
        /* Only when the archive disagrees with what the layer started with:
         * a redraw throws away tiles that are already on their way. */
        if (changed && typeof layer.redraw === 'function') {
            try { layer.redraw(); } catch (e) { /* not on a map yet */ }
        }
    }

    function release(request) {
        if (request.urls && request.urls.length) {
            /* composited tiles: several object URLs per element */
            var urls = request.urls.slice();
            request.urls.length = 0;
            setTimeout(function () {
                urls.forEach(function (u) { try { root.URL.revokeObjectURL(u); } catch (e) { /* already gone */ } });
            }, 0);
        }
        if (!request.url) return;
        var url = request.url;
        request.url = null;
        /* After the image has loaded the pixels are its own; the object URL
         * is freed on the next turn so nothing that reads the element in the
         * same tick (the 3D mirror) can still see a revoked source. */
        setTimeout(function () {
            try { root.URL.revokeObjectURL(url); } catch (e) { /* already gone */ }
        }, 0);
    }

    function cancelTile(id, element) {
        var e = entry(id);
        var request = e.pending.get(element);
        if (!request || request.settled) return;
        request.settled = true;
        e.pending.delete(element);
        if (request.controller) {
            try { request.controller.abort(); } catch (err) { /* already aborted */ }
        }
        release(request);
    }

    /**
     * One tile as an <img>: the archive's own bytes through an object URL, a
     * transparent pixel where the archive has none, and `done(error)` when
     * the archive itself fails. A tile Leaflet unloads is aborted, never
     * completed.
     */
    function createTile(id, coords, done) {
        var e = entry(id);
        var img = root.document.createElement('img');
        img.alt = '';
        var controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
        var request = { controller: controller, url: null, settled: false };
        e.pending.set(img, request);

        function finish(error) {
            if (request.settled) return;
            request.settled = true;
            e.pending.delete(img);
            release(request);
            if (typeof done === 'function') done(error || null, img);
        }
        function blank() {
            e.tiles.missing += 1;
            img.onload = function () { finish(null); };
            img.onerror = function () { finish(null); };
            img.src = TRANSPARENT;
        }

        var z = coords.z, x = coords.x, y = coords.y;
        tile(id, z, x, y, { signal: controller && controller.signal, controller: controller }).then(function (result) {
            if (request.settled) return;                 /* unloaded meanwhile */
            if (!result) { blank(); return; }
            e.tiles.loaded += 1;
            var url = root.URL.createObjectURL(result.blob);
            request.url = url;
            img.onload = function () { finish(null); };
            img.onerror = function () {
                finish(new Error('the archive tile ' + z + '/' + x + '/' + y + ' could not be decoded'));
            };
            img.src = url;
        }, function (error) {
            if (request.settled) return;
            e.tiles.failed += 1;
            noteError(id, error);
            finish(error);
        });
        return img;
    }

    /**
     * One MAP-zoom tile outside the archive's range, composited from the
     * native pyramid (the registry's plan): above it, the parent tile
     * cropped to this tile's quadrant; below it, the native tiles
     * covering it (sampled 8×8 when the gap is deep). Leaflet's own
     * level scaling mints every native tile under the viewport — 4^gap
     * tiles, which froze the tab when a z13 archive was enabled at map
     * zoom 5 (Königsberg). Here the tile count is the map zoom's, always.
     * Unloads go through the same pending registry as createTile
     * (cancelTile); the object URLs are released there.
     */
    function createTileComposited(id, coords, done, nMin, nMax) {
        var e = entry(id);
        var DL = root.DetectLabLayers;
        var doc = root.document;
        var canvas = doc.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        var request = { controller: null, url: null, urls: [], settled: false };
        e.pending.set(canvas, request);
        function finish() {
            if (request.settled) return;
            request.settled = true;
            e.pending.delete(canvas);
            release(request);
            if (typeof done === 'function') done(null, canvas);
        }
        if (!DL || typeof DL.nativeTilePlan !== 'function' || typeof DL.drawNativePlan !== 'function') {
            finish();   /* transparent: the registry always loads first */
            return canvas;
        }
        var reported = false;
        var plan = DL.nativeTilePlan(coords, nMin, nMax, TILE_SIZE);
        var loader = function (z, x, y) {
            return tile(id, z, x, y).then(function (result) {
                if (!result) { e.tiles.missing += 1; return null; }
                e.tiles.loaded += 1;
                var url = root.URL.createObjectURL(result.blob);
                request.urls.push(url);
                return new Promise(function (resolve) {
                    var img = doc.createElement('img');
                    img.onload = function () { resolve(img); };
                    img.onerror = function () { resolve(null); };
                    img.src = url;
                });
            }, function (error) {
                if (!reported) {
                    reported = true;
                    e.tiles.failed += 1;
                    noteError(id, error);
                }
                return null;
            });
        };
        DL.drawNativePlan(plan, loader, canvas).then(finish, finish);
        return canvas;
    }

    /** The Leaflet layer of a map (created on first use, then reused). */
    function leafletLayer(id, map) {
        var e = entry(id);
        if (e.layer) return e.layer;
        var L = root.L;
        var def = defOf(id);
        if (!L || typeof L.gridLayer !== 'function' || !def) return null;

        var name = paneName(id);
        var mapInst = mapInstance(map);
        if (mapInst && typeof mapInst.createPane === 'function' && !mapInst.getPane(name)) {
            var pane = mapInst.createPane(name);
            if (pane) {
                pane.style.zIndex = String(def.z == null ? 668 : def.z);
                pane.style.pointerEvents = 'none';
            }
        }

        var options = {
            pane: name,
            tileSize: def.tileSize || TILE_SIZE,
            minZoom: 0,
            minNativeZoom: def.minNativeZoom == null ? (def.minZoom == null ? 0 : def.minZoom) : def.minNativeZoom,
            maxZoom: def.maxZoom == null ? 20 : def.maxZoom,
            maxNativeZoom: def.maxNativeZoom == null ? 14 : def.maxNativeZoom,
            keepBuffer: 2,
            updateWhenIdle: false,
            opacity: e.opacity == null ? (def.opacity == null ? 0.8 : def.opacity) : e.opacity,
            attribution: def.attribution || '',
            /* the registry definition behind this layer (js/map3d-mirror.js,
             * js/hist-shift.js: both read options.dlDefId) */
            dlDefId: id
        };
        if (def.bounds && typeof L.latLngBounds === 'function') {
            options.bounds = L.latLngBounds(def.bounds);
        }

        var layer = L.gridLayer(options);
        /* Out-of-range zooms are composited at the MAP zoom (see
         * createTileComposited): Leaflet's own min/maxNativeZoom level
         * scaling mints 4^gap native tiles under the viewport — enabling
         * a z13 archive at map zoom 5 froze the tab (Königsberg). The
         * declared range in options stays for the 3D mirror; only the
         * tile-zoom clamp is neutralised, so _tileZoom follows the map
         * zoom and the tile count stays bounded at every zoom. */
        layer._clampZoom = function (z) { return z; };
        layer.createTile = function (coords, done) {
            var h = e.header;
            var nMin = h ? h.minZoom : options.minNativeZoom;
            var nMax = h ? h.maxZoom : options.maxNativeZoom;
            if (coords.z >= nMin && coords.z <= nMax) return createTile(id, coords, done);
            return createTileComposited(id, coords, done, nMin, nMax);
        };
        layer.on('tileunload', function (event) { cancelTile(id, event.tile); });
        layer.on('tileerror', function () { /* the reason is already on the status line */ });
        e.layer = layer;
        if (def.ui && def.ui.var2d) root[def.ui.var2d] = layer;
        if (e.header) applyHeader(id, e.header);
        return layer;
    }

    function isOn(id) {
        var layer = entry(id).layer;
        var map = mapInstance(null);
        return !!(layer && map && typeof map.hasLayer === 'function' && map.hasLayer(layer));
    }

    /** Switch a map on or off — the row's switch, and the parent group's. */
    function toggle(id, on) {
        var def = defOf(id);
        if (!def) return;
        var ui = def.ui || {};
        var doc = root.document;
        var map = mapInstance(null);
        var layer = leafletLayer(id, map);
        var checkbox = doc && ui.toggle ? doc.getElementById(ui.toggle) : null;
        if (checkbox && checkbox.checked !== !!on) checkbox.checked = !!on;
        if (!layer || !map) return;

        if (on) {
            var master = doc && ui.parent ? doc.getElementById(ui.parent) : null;
            if (master && !master.checked) {
                master.checked = true;
                if (typeof root.toggleHistPremiumLayer === 'function') root.toggleHistPremiumLayer(true);
            }
            if (!map.hasLayer(layer)) layer.addTo(map);
            setStatus(id, 'loading');
            header(id).then(function () {
                setStatus(id, 'ok');
                if (typeof root.updatePremiumMapCoverageVisibility === 'function') {
                    root.updatePremiumMapCoverageVisibility();
                }
            }, function (error) {
                noteError(id, error);
            });
        } else {
            if (map.hasLayer(layer)) map.removeLayer(layer);
            setStatus(id, 'ok');
        }
        if (typeof root.updatePremiumMapCoverageVisibility === 'function') {
            root.updatePremiumMapCoverageVisibility();
        }
    }

    /** The row's opacity slider: 0–100 (percent). */
    function setOpacity(id, value) {
        var pct = Number(value);
        if (!isFinite(pct)) return;
        pct = Math.max(0, Math.min(100, pct));
        var e = entry(id);
        e.opacity = pct / 100;
        var def = defOf(id) || {};
        var ui = def.ui || {};
        var doc = root.document;
        var shown = String(Math.round(pct));
        if (doc && ui.pct) {
            var label = doc.getElementById(ui.pct);
            if (label) label.textContent = shown + '%';
        }
        if (doc && ui.slider) {
            var slider = doc.getElementById(ui.slider);
            if (slider && slider.value !== shown) slider.value = shown;
        }
        if (e.layer && typeof e.layer.setOpacity === 'function') e.layer.setOpacity(e.opacity);
    }

    /* ── the row photo ───────────────────────────────────────────────────── */

    /**
     * Candidates for the row's tile photo (js/layer-panel-rows.js). A PMTiles
     * tile has no URL of its own, so a candidate is a function that reads the
     * tile and resolves to an object URL — or to null when the archive has no
     * such tile, so the next one is tried. `key` names the candidate for the
     * loader's "already loaded / already broken" bookkeeping.
     */
    function previewCandidates(id, centre, zoom) {
        var def = defOf(id);
        if (!def || !centre || typeof centre.lat !== 'number' || typeof centre.lng !== 'number') return [];
        var z = Math.max(0, Math.min(22, Math.round(zoom == null ? 13 : zoom)));
        var cx = tileX(centre.lng, z);
        var cy = tileY(centre.lat, z);
        var tiles = [];
        for (var dx = -1; dx <= 1; dx += 1) {
            for (var dy = -1; dy <= 1; dy += 1) {
                tiles.push({ x: cx + dx, y: cy + dy, distance: Math.abs(dx) + Math.abs(dy) });
            }
        }
        tiles.sort(function (a, b) { return a.distance - b.distance; });
        return tiles.map(function (t) {
            var cached = null;               /* this tile's object URL, once read */
            var candidate = function () {
                if (cached) return Promise.resolve(cached);
                return tile(id, z, t.x, t.y).then(function (result) {
                    if (!result) return null;
                    cached = root.URL.createObjectURL(result.blob);
                    return cached;
                });
            };
            candidate.key = 'dl-histpm:' + id + '/' + z + '/' + t.x + '/' + t.y;
            return candidate;
        });
    }

    /* ── the row's globals ───────────────────────────────────────────────── */

    function install() {
        Object.keys(COVERAGE).forEach(function (id) {
            var def = defOf(id);
            var ui = (def && def.ui) || {};
            if (ui.fn) root[ui.fn] = function (on) { toggle(id, on); };
            if (ui.opacityFn) root[ui.opacityFn] = function (value) { setOpacity(id, value); };
        });
    }

    function status(id) {
        var e = entry(id);
        var h = e.header;
        return {
            ready: !!h,
            error: e.headerError || e.error,
            on: isOn(id),
            opacity: e.opacity,
            tiles: { loaded: e.tiles.loaded, missing: e.tiles.missing, failed: e.tiles.failed },
            header: h ? {
                minzoom: h.minZoom,
                maxzoom: h.maxZoom,
                bounds: headerBox(h),
                tileType: h.tileType,
                mime: mimeOf(h),
                tiles: h.numTileEntries == null ? null : h.numTileEntries
            } : null
        };
    }

    var api = {
        VERSION: VERSION,
        COVERAGE: COVERAGE,
        ids: function () {
            /* The founding archive first (COVERAGE order), then every other
             * PMTiles definition the registry knows (the historical-world
             * catalogue). A registry without list() (a test stub) leaves the
             * curated list as the whole answer. */
            var out = Object.keys(COVERAGE);
            var r = registry();
            if (r && typeof r.list === 'function') {
                try {
                    r.list().forEach(function (def) {
                        if (def && def.kind === 'pmtiles' && out.indexOf(def.id) === -1) out.push(def.id);
                    });
                } catch (e) { /* the curated list stands */ }
            }
            return out;
        },
        countries: countries,
        availableFor: availableFor,
        title: title,
        credit: credit,
        def: defOf,
        header: header,
        tile: tile,
        leafletLayer: leafletLayer,
        paneName: paneName,
        toggle: toggle,
        setOpacity: setOpacity,
        isOn: isOn,
        previewCandidates: previewCandidates,
        status: status,
        _reset: function () { state = Object.create(null); }
    };

    root.DetectLabHistPmtiles = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
    install();
}(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this));
