/* ============================================================================
 * lidar-source.js — the LiDAR elevation archive of the 3D view
 * ----------------------------------------------------------------------------
 * WHAT IT IS
 *   One PMTiles archive (planet.pmtiles, WebP Terrarium tiles, 512 px) on
 *   Supabase Storage, read by the browser itself with HTTP byte-range
 *   requests. No tile server, no proxy, no custom fetch layer: the signed URL
 *   from the environment goes into a `pmtiles://` tile template and MapLibre
 *   decodes the tiles.
 *
 *     window.DETECTLAB_LIDAR_SOURCE = { url: '<signed URL>' }
 *
 *   is written by tools/build-lidar-source.mjs from SUPABASE_PMTILES_URL
 *   (js/lidar-source.generated.js, git-ignored). The token stays in the URL;
 *   it is never logged and never committed.
 *
 * WHAT IT GUARANTEES
 *   • the `pmtiles` protocol is registered on MapLibre ONCE, with the
 *     library's own Protocol class (js/vendor/pmtiles.js);
 *   • ONE PMTiles instance is added to that protocol (protocol.add), so every
 *     source that reads the archive — the 3D terrain, the hillshade, a contour
 *     source — shares one header and one set of directories;
 *   • a tile the archive does not have REJECTS instead of returning empty
 *     data, so MapLibre stands in with the parent tile (checked in a real
 *     browser: both the terrain and the hillshade keep drawing);
 *   • zoom range and bounds come from the archive header at runtime. Nothing
 *     about the pyramid is hard-coded;
 *   • an error is never swallowed: a storage backend that answers 200 with the
 *     whole file makes the library throw “Server returned no content-length
 *     header or content-length exceeding request…”, and that message reaches
 *     the caller unchanged.
 *
 * Exposes window.DetectLabLidar:
 *   .isConfigured()  .register(maplibre)  .header()  .sourceSpec()
 *   .terrainSource() .attribution()  .decodeTile(z, x, y, signal)  .status()
 *   .covers(z, x, y, signal)           — has the archive elevation for a 256 px tile
 * ========================================================================== */
(function (root) {
    'use strict';

    var VERSION = '2026-12-23-lidar-source-v2';
    var ATTRIBUTION_URL = 'data/lidar-attribution.json';
    var ATTRIBUTION_FALLBACK = 'LiDAR elevation (PMTiles)';
    var HEADER_TIMEOUT_MS = 20000;

    var state = {
        url: null,            /* the signed URL the archive instance was built for */
        protocol: null,       /* pmtiles.Protocol — one for the whole page        */
        archive: null,        /* pmtiles.PMTiles — the ONE shared instance        */
        header: null,         /* resolved header (zoom range, bounds, tile type)  */
        headerPromise: null,
        attribution: '',
        attributionEntries: 0,
        attributionPromise: null,
        registered: false,
        error: null,          /* the last header error, verbatim                  */
        missingTiles: 0       /* tiles the archive does not have (parent stands in) */
    };

    function describe(error) {
        return String((error && error.message) || error || 'unknown error');
    }

    /** The signed URL, or '' when the generated file is missing / not a URL. */
    function configuredUrl() {
        var source = root.DETECTLAB_LIDAR_SOURCE;
        var url = source && typeof source === 'object' && typeof source.url === 'string' ? source.url.trim() : '';
        return /^https?:\/\/\S+$/.test(url) ? url : '';
    }
    function isConfigured() { return !!configuredUrl(); }

    function library() {
        var lib = root.pmtiles;
        return lib && typeof lib.Protocol === 'function' && typeof lib.PMTiles === 'function' ? lib : null;
    }

    /** The one PMTiles instance. Created on first use, reused by every source. */
    function archive() {
        var url = configuredUrl();
        if (!url) throw new Error('The LiDAR source is not configured (SUPABASE_PMTILES_URL).');
        if (!state.archive || state.url !== url) {
            var lib = library();
            if (!lib) throw new Error('The pmtiles library (js/vendor/pmtiles.js) is not loaded.');
            state.url = url;
            state.archive = new lib.PMTiles(url);
            state.header = null;
            state.headerPromise = null;
            raw.clear();
            coverHeader = null;
        }
        return state.archive;
    }

    function protocol() {
        if (!state.protocol) {
            var lib = library();
            if (!lib) return null;
            state.protocol = new lib.Protocol();
        }
        return state.protocol;
    }

    /* ── the protocol handler ─────────────────────────────────────────────── */
    /**
     * Every `pmtiles://` request of the page.
     *
     * Other archives (Global Heritage) keep the library's own behaviour. For
     * the LiDAR archive a tile that is not there rejects: MapLibre then uses
     * the parent tile, where an empty tile would have been drawn as a hole.
     */
    function tile(params, abortController) {
        var p = state.protocol;
        if (!p) return Promise.reject(new Error('The pmtiles protocol is not registered.'));
        var url = String((params && params.url) || '');
        var base = configuredUrl();
        /* A tile request for THIS archive: pmtiles://<signed URL>/z/x/y. */
        var match = base ? /^\/(\d+)\/(\d+)\/(\d+)$/.exec(url.slice(('pmtiles://' + base).length)) : null;
        var mine = !!base && url.indexOf('pmtiles://' + base) === 0 && !!match;
        if (mine && p.tiles && typeof p.tiles.get === 'function' && !p.tiles.get(base)) p.add(archive());
        /* The archive's tiles come from tileBytes(): one request per tile
         * however many readers there are — the terrain, the hillshade, the
         * live lighting layers and the coverage question of the 2D row all
         * read the same tile. Everything else (TileJSON, other archives)
         * keeps the library's own behaviour. */
        var result = mine
            ? tileBytes(Number(match[1]), Number(match[2]), Number(match[3]), abortController && abortController.signal)
            : p.tile(params, abortController);
        if (!mine) return result;
        return Promise.resolve(result).then(function (res) {
            var data = res && res.data;
            if (data == null || data.length === 0) {
                state.missingTiles += 1;
                var error = new Error('LiDAR tile not found in the archive: ' + match[1] + '/' + match[2] + '/' + match[3]);
                /* A sparse archive is normal — the parent tile stands in. The
                 * 3D view counts these instead of reporting each one. */
                error.lidarMissingTile = true;
                error.lidarTile = true;
                throw error;
            }
            return res;
        }, function (error) {
            /* A real failure of the archive (a 403 from an expired token, a
             * backend that cannot serve ranges): marked, never swallowed. A
             * cancelled request stays what it is. */
            if (error && typeof error === 'object') {
                if (error.name !== 'AbortError') error.lidarTile = true;
                throw error;
            }
            var wrapped = new Error(String(error));
            wrapped.lidarTile = true;
            throw wrapped;
        });
    }

    /**
     * Register `pmtiles` on a MapLibre namespace. Idempotent, and safe to call
     * from anywhere (the 3D view, Global Heritage): whoever comes first
     * registers, everyone else reuses the same Protocol.
     */
    function register(maplibre) {
        if (state.registered) return true;
        if (!maplibre || typeof maplibre.addProtocol !== 'function') return false;
        var p = protocol();
        if (!p) return false;
        if (isConfigured()) p.add(archive());
        maplibre.addProtocol('pmtiles', tile);
        state.registered = true;
        return true;
    }

    /* ── the header: zoom range and bounds, read at runtime ───────────────── */
    function header() {
        if (state.header) return Promise.resolve(state.header);
        if (state.headerPromise) return state.headerPromise;
        var a;
        try {
            a = archive();
        } catch (error) {
            state.error = describe(error);
            return Promise.reject(error);
        }
        state.headerPromise = new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                state.error = 'The LiDAR archive did not answer within ' + (HEADER_TIMEOUT_MS / 1000) + ' s.';
                reject(new Error(state.error));
            }, HEADER_TIMEOUT_MS);
            a.getHeader().then(function (h) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (!h || typeof h.maxZoom !== 'number' || typeof h.minZoom !== 'number') {
                    state.error = 'The LiDAR archive returned no PMTiles header.';
                    reject(new Error(state.error));
                    return;
                }
                state.header = h;
                state.error = null;
                resolve(h);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                /* The library's message, unchanged — “Server returned no
                 * content-length header or content-length exceeding request…”
                 * is the one the user has to see. */
                state.error = describe(error);
                reject(error);
            });
        }).then(function (h) {
            state.headerPromise = null;
            return h;
        }, function (error) {
            state.headerPromise = null;      /* the next open() tries again */
            throw error;
        });
        return state.headerPromise;
    }

    /** [west, south, east, north] when the header carries a usable box. */
    function boundsOf(h) {
        if (!h) return null;
        var b = [Number(h.minLon), Number(h.minLat), Number(h.maxLon), Number(h.maxLat)];
        var ok = b.every(function (v) { return isFinite(v); }) && b[0] < b[2] && b[1] < b[3];
        return ok ? b : null;
    }

    /** The tile template MapLibre asks for: the signed URL, token and all. */
    function template() {
        return 'pmtiles://' + configuredUrl() + '/{z}/{x}/{y}';
    }

    /**
     * A `raster-dem` source for MapLibre, built from the header.
     * Call after header() has resolved. The 3D view adds it once: the terrain
     * drapes on it and the hillshade layer reads the same tiles.
     */
    function sourceSpec() {
        var h = state.header;
        if (!h) throw new Error('The LiDAR archive header has not been read yet.');
        var spec = {
            type: 'raster-dem',
            tiles: [template()],
            encoding: 'terrarium',
            tileSize: 512,
            minzoom: h.minZoom,
            maxzoom: h.maxZoom,
            attribution: state.attribution || ATTRIBUTION_FALLBACK
        };
        var bounds = boundsOf(h);
        if (bounds) spec.bounds = bounds;
        return spec;
    }

    /** The same archive as the 3D view's DEM provider descriptor. */
    function terrainSource() {
        var h = state.header;
        if (!h) {
            return {
                id: 'm3d-lidar-dem', provider: 'lidar-pmtiles', label: 'LiDAR PMTiles',
                tiles: [], encoding: 'terrarium', tileSize: 512,
                minzoom: 0, maxzoom: 0, attribution: '', requiresKey: null, missingKey: false,
                unavailable: true
            };
        }
        return {
            id: 'm3d-lidar-dem',
            provider: 'lidar-pmtiles',
            label: 'LiDAR PMTiles',
            tiles: [template()],
            encoding: 'terrarium',
            tileSize: 512,
            minzoom: h.minZoom,
            maxzoom: h.maxZoom,
            bounds: boundsOf(h),
            attribution: state.attribution || ATTRIBUTION_FALLBACK,
            requiresKey: null,
            missingKey: false
        };
    }

    /* ── attribution ──────────────────────────────────────────────────────── */
    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /**
     * The source list (data/lidar-attribution.json: source, name, license,
     * producer, resolution, access_year) as one attribution string for
     * MapLibre's control. Entries that share a producer and a licence are
     * grouped, so every producer and every licence is named once and no
     * dataset disappears. All text is escaped: MapLibre injects this as HTML.
     */
    function renderAttribution(list) {
        if (!Array.isArray(list) || !list.length) return ATTRIBUTION_FALLBACK;
        var groups = [];
        var index = {};
        var rendered = 0;
        list.forEach(function (entry) {
            if (!entry || typeof entry !== 'object') return;
            var producer = String(entry.producer == null ? '' : entry.producer).trim();
            var license = String(entry.license == null ? '' : entry.license).trim();
            var name = String(entry.name == null ? '' : entry.name).trim();
            if (!producer && !name) return;
            rendered += 1;
            var key = producer + '\u0000' + license;
            var group = index[key];
            if (!group) {
                group = index[key] = { producer: producer, license: license, names: [] };
                groups.push(group);
            }
            if (name && group.names.indexOf(name) < 0) group.names.push(name);
        });
        if (!groups.length) return ATTRIBUTION_FALLBACK;
        state.attributionEntries = rendered;      /* entries actually credited */
        var parts = groups.map(function (group) {
            var head = escapeHtml(group.producer) + (group.license ? ' (' + escapeHtml(group.license) + ')' : '');
            return '<b>' + head + '</b>' + (group.names.length ? ': ' + group.names.map(escapeHtml).join('; ') : '');
        });
        return '<span class="dl-lidar-credits">LiDAR elevation — ' + parts.join(' · ') + '</span>';
    }

    /** The attribution string; the JSON is fetched once per page. */
    function attribution() {
        if (state.attributionPromise) return state.attributionPromise;
        var fetchFn = typeof root.fetch === 'function' ? root.fetch : null;
        if (!fetchFn) {
            state.attribution = ATTRIBUTION_FALLBACK;
            return Promise.resolve(state.attribution);
        }
        state.attributionPromise = fetchFn.call(root, ATTRIBUTION_URL, { credentials: 'same-origin' })
            .then(function (response) {
                if (!response || !response.ok) throw new Error('HTTP ' + ((response && response.status) || 0));
                return response.json();
            })
            .then(function (list) {
                state.attribution = renderAttribution(list);
                return state.attribution;
            })
            .catch(function (error) {
                console.warn('[Lidar] the attribution list could not be read: ' + describe(error));
                state.attribution = ATTRIBUTION_FALLBACK;
                return state.attribution;
            });
        return state.attributionPromise;
    }

    /* ── one tile as bytes, kept for the next reader ─────────────────────── */
    var RAW_MAX = 64;
    var raw = new Map(); /* 'z/x/y' → { promise, controller, waiters }, least recently used first */
    var coverHeader = null;

    function abortError() {
        var error = new Error('The operation was aborted');
        error.name = 'AbortError';
        return error;
    }

    /**
     * The bytes of tile (z, x, y) as the archive has them, or null when it
     * has no such tile. ONE request per tile however many readers there are
     * (the 3D terrain, the hillshade, the live lighting layers, the coverage
     * question of the 2D row). A reader that gives up takes its hand off the
     * request; the request is cancelled only when the last one does, so one
     * consumer's abort never cancels another's tile. A failed request is not
     * kept.
     */
    function tileBytes(z, x, y, signal) {
        var key = z + '/' + x + '/' + y;
        var entry = raw.get(key);
        if (entry) {
            raw.delete(key);
            raw.set(key, entry);
        } else {
            var a;
            try {
                a = archive();
            } catch (error) {
                return Promise.reject(error);
            }
            var controller = typeof AbortController === 'function' ? new AbortController() : null;
            entry = { promise: null, controller: controller, waiters: 0 };
            entry.promise = a.getHeader().then(function (header) {
                return a.getZxy(z, x, y, controller ? controller.signal : undefined).then(function (tile) {
                    return tile && tile.data ? { data: tile.data, type: header && header.tileType } : null;
                });
            });
            entry.promise.catch(function () {
                if (raw.get(key) === entry) raw.delete(key);
            });
            raw.set(key, entry);
            if (raw.size > RAW_MAX) raw.delete(raw.keys().next().value);
        }
        if (!signal) return entry.promise;
        entry.waiters += 1;
        return new Promise(function (resolve, reject) {
            var settled = false;
            function leave() {
                if (settled) return false;
                settled = true;
                entry.waiters -= 1;
                if (signal.removeEventListener) signal.removeEventListener('abort', onAbort);
                return true;
            }
            function onAbort() {
                if (!leave()) return;
                if (entry.waiters <= 0 && entry.controller) {
                    try { entry.controller.abort(); } catch (e) { /* already finished */ }
                }
                reject(abortError());
            }
            if (signal.aborted) return onAbort();
            if (signal.addEventListener) signal.addEventListener('abort', onAbort);
            entry.promise.then(
                function (tile) { if (leave()) resolve(tile); },
                function (error) { if (leave()) reject(error); }
            );
        });
    }

    /** The header for the coverage question: asked once per page. A header
     *  that cannot be read stays unread (the caller then keeps the tiles it
     *  has) instead of being asked for again on every tile. */
    function headerForCoverage() {
        if (state.header) return Promise.resolve(state.header);
        if (!coverHeader) {
            coverHeader = header().catch(function () {
                return null;
            });
        }
        return coverHeader;
    }

    /**
     * Has the archive elevation for the ground a 256 px tile (z, x, y) covers?
     * A 256 px tile at z is a quarter of a 512 px archive tile at z − 1; past
     * the archive's last level the tile at that level stands in, exactly as
     * MapLibre overzooms it. A tile the archive does not have is not a hole
     * on the map: the parent tile stands in, so an ancestor answers for it.
     */
    function covers(z, x, y, signal) {
        if (!isConfigured()) return Promise.resolve(false);
        return headerForCoverage()
            .then(function (h) {
                if (!h) return false;
                var min = Number(h.minZoom) || 0;
                var max = Number(h.maxZoom) || 0;
                var level = Math.min(z - 1, max);
                if (level < min) return false;
                var shift = z - 1 - level;
                var ax = x >> shift;
                var ay = y >> shift;
                function step() {
                    return tileBytes(level, ax, ay, signal).then(function (tile) {
                        if (tile) return true;
                        level -= 1;
                        ax >>= 1;
                        ay >>= 1;
                        return level < min ? false : step();
                    });
                }
                return step();
            })
            .catch(function () {
                /* The archive could not be read: the caller keeps what it has. */
                return false;
            });
    }

    /* ── one tile as elevations (the live lighting layers of the 3D view) ── */
    function makeCanvas(w, h) {
        if (typeof root.OffscreenCanvas === 'function') return new root.OffscreenCanvas(w, h);
        var canvas = root.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        return canvas;
    }

    /** The image type the header declares (PMTiles tile type: 2 PNG, 3 JPEG, 4 WebP, 5 AVIF). */
    function tileMime(h) {
        var type = h && h.tileType;
        return type === 2 ? 'image/png' : type === 3 ? 'image/jpeg' : type === 5 ? 'image/avif' : 'image/webp';
    }

    /**
     * Tile (z, x, y) of the archive as `{ data, width, height, valid }` —
     * heights in metres, `valid` marking texels the tile leaves empty — or
     * null when the archive has no such tile. The same shared instance, so
     * the header and the directories are not fetched again.
     */
    function decodeTile(z, x, y, signal) {
        /* The header first (cached on the shared instance): it says which
         * image type the tiles are, so the Blob handed to createImageBitmap
         * is never mislabelled. */
        return tileBytes(z, x, y, signal).then(function (tile) {
            if (!tile) return null;
            var blob = new Blob([new Uint8Array(tile.data)], { type: tileMime({ tileType: tile.type }) });
            return root.createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
                .then(function (bitmap) {
                    try {
                        var w = bitmap.width;
                        var h = bitmap.height;
                        var ctx = makeCanvas(w, h).getContext('2d', { willReadFrequently: true });
                        ctx.imageSmoothingEnabled = false;
                        ctx.drawImage(bitmap, 0, 0);
                        var px = ctx.getImageData(0, 0, w, h).data;
                        var data = new Float32Array(w * h);
                        var valid = null;
                        for (var i = 0, j = 0; i < w * h; i++, j += 4) {
                            /* Terrarium: R·256 + G + B/256 − 32768 */
                            data[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
                            if (px[j + 3] < 255) {
                                if (!valid) valid = new Uint8Array(w * h).fill(1);
                                valid[i] = 0;
                            }
                        }
                        return { data: data, width: w, height: h, valid: valid };
                    } finally {
                        if (bitmap.close) bitmap.close();
                    }
                });
        });
    }

    function status() {
        var h = state.header;
        return {
            configured: isConfigured(),
            registered: state.registered,
            ready: !!h,
            error: state.error,
            missingTiles: state.missingTiles,
            attributionEntries: state.attributionEntries,
            header: h ? {
                minzoom: h.minZoom,
                maxzoom: h.maxZoom,
                bounds: boundsOf(h),
                tileType: h.tileType
            } : null
        };
    }

    var api = {
        VERSION: VERSION,
        isConfigured: isConfigured,
        register: register,
        tile: tile,
        header: header,
        sourceSpec: sourceSpec,
        terrainSource: terrainSource,
        attribution: attribution,
        renderAttribution: renderAttribution,
        decodeTile: decodeTile,
        covers: covers,
        status: status,
        /* the shared objects, for the tests and for a support session */
        _archive: function () { return state.archive; },
        _protocol: function () { return state.protocol; },
        _reset: function () {
            raw.clear();
            coverHeader = null;
            state.url = null;
            state.protocol = null;
            state.archive = null;
            state.header = null;
            state.headerPromise = null;
            state.attribution = '';
            state.attributionEntries = 0;
            state.attributionPromise = null;
            state.registered = false;
            state.error = null;
            state.missingTiles = 0;
        }
    };

    root.DetectLabLidar = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
