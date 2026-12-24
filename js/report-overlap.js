/*!
 * DetectLab — modern building footprints + OSM roads for the archaeological
 * report's overlap exclusion (exclusion D in js/archeo-report.js).
 *
 * "A result must never sit on a building or a road." The three sources are
 * the very ones the map already draws (js/vector-basemap.js):
 *   • Overture buildings  — PMTiles, layers building + building_part
 *     (release resolved from the Overture STAC catalog, static fallback)
 *   • VIDA buildings      — PMTiles, layer goog_msft_osm_building_footprints
 *   • OSM roads           — OpenMapTiles "transportation" lines of the
 *     OpenFreeMap planet tiles that the Liberty basemap style renders
 *     (ferry routes excluded: they cross water, they are not roads to stand on)
 *
 * loadOverlap(bbox, opts) → Promise<{
 *   buildings: [{ rings: [[[lng, lat], ...], ...] }],   // closed rings
 *   roads:     [[[lng, lat], ...], ...],                // one polyline per part
 *   sources:   [{ id: 'overture'|'vida'|'osm-roads', features: n }, ...]
 * }>
 *
 * Tiles are read through the shared decoder (js/pmtiles-decode.js): archives
 * via readFeatures at a bounded zoom, planet .pbf tiles via decodeTile
 * directly. A tile that does not exist is empty (ocean, desert); a network
 * or HTTP failure rejects — the caller fails closed, because a report that
 * could not check must not claim clean results.
 *
 * opts: { lib (pmtiles library), decode (DetectLabPmtilesDecode),
 *         fetcher(url, options) → Promise<Response>, signal }
 */
(function (root, factory) {
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DetectLabReportOverlap = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var OVERTURE_STAC = 'https://stac.overturemaps.org/catalog.json';
    var OVERTURE_FALLBACK_RELEASE = '2026-11-18.0';
    var OVERTURE_TEMPLATE = 'https://tiles.overturemaps.org/{release}/buildings.pmtiles';
    var OVERTURE_LAYERS = ['building', 'building_part'];
    var VIDA_URL = 'https://data.source.coop/vida/google-microsoft-osm-open-buildings/pmtiles/goog_msft_osm.pmtiles';
    var VIDA_LAYER = 'goog_msft_osm_building_footprints';
    var ROAD_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
    var ROAD_LAYER = 'transportation';

    var MAX_TILES = 49;        // per source, whatever the bbox (10 km radius worst case)
    var MAX_ZOOM = 14;         // finest zoom any of the three sources serves well
    var MIN_ZOOM = 12;         // coarsest we accept for a point-level test
    var CONCURRENCY = 6;
    var ROAD_TILE_CACHE_MAX = 512;

    function defaultFetcher(url, options) { return root.fetch(url, options); }
    function fetcherFor(opts) { return (opts && opts.fetcher) || defaultFetcher; }
    function decodeFor(opts) { return (opts && opts.decode) || root.DetectLabPmtilesDecode; }
    function libFor(opts) { return (opts && opts.lib) || root.pmtiles; }
    function fetchOptions(opts) {
        return (opts && opts.signal) ? { signal: opts.signal } : undefined;
    }
    function abortedError() {
        var e = new Error('Aborted');
        e.name = 'AbortError';
        return e;
    }
    function throwIfAborted(opts) {
        if (opts && opts.signal && opts.signal.aborted) throw abortedError();
    }

    /* ── Overture release (STAC catalog, static fallback) ──────────────── */

    var overtureUrlJob = null;
    function overtureUrl(opts) {
        if (!overtureUrlJob) {
            var fetcher = fetcherFor(opts);
            overtureUrlJob = Promise.resolve()
                .then(function () { return fetcher(OVERTURE_STAC, fetchOptions(opts)); })
                .then(function (r) { return r && r.ok ? r.json() : null; })
                .then(function (j) {
                    return (j && typeof j.latest === 'string' && /^[\w.-]+$/.test(j.latest))
                        ? j.latest : OVERTURE_FALLBACK_RELEASE;
                })
                .catch(function () { return OVERTURE_FALLBACK_RELEASE; })
                .then(function (release) {
                    return OVERTURE_TEMPLATE.split('{release}').join(release);
                });
        }
        return overtureUrlJob;
    }

    /* ── OpenStreetMap roads (OpenFreeMap planet tiles) ────────────────── */

    var roadTemplateJob = null;
    function roadTemplate(opts) {
        if (!roadTemplateJob) {
            var fetcher = fetcherFor(opts);
            roadTemplateJob = Promise.resolve()
                .then(function () { return fetcher(ROAD_TILEJSON_URL, fetchOptions(opts)); })
                .then(function (r) {
                    if (!r || !r.ok) throw new Error('road tile index HTTP ' + (r && r.status));
                    return r.json();
                })
                .then(function (j) {
                    var tpl = j && j.tiles && j.tiles[0];
                    if (typeof tpl !== 'string' || tpl.indexOf('{z}') === -1) {
                        throw new Error('road tile index has no tile template');
                    }
                    return tpl;
                })
                .catch(function (err) { roadTemplateJob = null; throw err; });
        }
        return roadTemplateJob;
    }

    var roadTileCache = new Map();   /* template/z/x/y → Promise<features> */

    function roadTile(opts, decode, template, t) {
        var key = template + '/' + t.z + '/' + t.x + '/' + t.y;
        var hit = roadTileCache.get(key);
        if (hit) return hit;
        var url = template.split('{z}').join(t.z).split('{x}').join(t.x).split('{y}').join(t.y);
        var p = Promise.resolve()
            .then(function () { return fetcherFor(opts)(url, fetchOptions(opts)); })
            .then(function (r) {
                if (r && r.ok) return r.arrayBuffer();
                if (r && r.status === 404) return null;      /* no tile there = no roads there */
                throw new Error('road tile HTTP ' + (r && r.status) + ' (' + url + ')');
            })
            .then(function (buf) {
                if (!buf) return [];
                return decode.decodeTile(new Uint8Array(buf), t.z, t.x, t.y);
            });
        roadTileCache.set(key, p);
        if (roadTileCache.size > ROAD_TILE_CACHE_MAX) roadTileCache.delete(roadTileCache.keys().next().value);
        p.catch(function () { if (roadTileCache.get(key) === p) roadTileCache.delete(key); });
        return p;
    }

    function loadRoads(bbox, opts) {
        var decode = decodeFor(opts);
        if (!decode) return Promise.reject(new Error('pmtiles decoder unavailable'));
        return roadTemplate(opts).then(function (template) {
            throwIfAborted(opts);
            var z = decode.zoomForTileCount(bbox, MAX_ZOOM, MIN_ZOOM, MAX_TILES);
            var tiles = decode.tilesCoveringBBox(bbox, z);
            var lists = new Array(tiles.length);
            var next = 0;
            function worker() {
                throwIfAborted(opts);
                if (next >= tiles.length) return Promise.resolve();
                var i = next++;
                return roadTile(opts, decode, template, tiles[i]).then(function (feats) {
                    lists[i] = feats;
                    return worker();
                });
            }
            var runs = [];
            for (var w = 0; w < Math.min(CONCURRENCY, tiles.length); w++) runs.push(worker());
            return Promise.all(runs).then(function () {
                var lines = [];
                lists.forEach(function (feats) {
                    (feats || []).forEach(function (f) {
                        if (f.layer !== ROAD_LAYER || f.type !== 2) return;
                        if (f.properties && f.properties.class === 'ferry') return;
                        (f.coordinates || []).forEach(function (part) {
                            if (part && part.length > 1) lines.push(part);
                        });
                    });
                });
                return { roads: lines, zoom: z, tiles: tiles.length };
            });
        });
    }

    /* ── buildings (Overture + VIDA PMTiles) ───────────────────────────── */

    function buildingRings(features) {
        var out = [];
        (features || []).forEach(function (f) {
            if (f.type !== 3 || !f.coordinates || !f.coordinates.length) return;
            var rings = f.coordinates.filter(function (r) { return r && r.length > 2; });
            if (rings.length) out.push({ rings: rings });
        });
        return out;
    }

    function readArchive(opts, url, layers) {
        var decode = decodeFor(opts);
        var lib = libFor(opts);
        if (!decode || !lib) {
            return Promise.reject(new Error('pmtiles library unavailable'));
        }
        return decode.readFeatures(lib, url, bboxOf(opts), {
            layers: layers,
            maxTiles: MAX_TILES,
            maxZoomCap: MAX_ZOOM,
            minZoom: MIN_ZOOM,
            signal: opts && opts.signal
        });
    }

    /* readArchive needs the bbox; loadBuildings passes it via opts._bbox so
     * both archives share one resolved promise chain. */
    function bboxOf(opts) { return opts && opts._bbox; }

    function loadBuildings(bbox, opts) {
        opts = opts || {};
        var scoped = {};
        Object.keys(opts).forEach(function (k) { scoped[k] = opts[k]; });
        scoped._bbox = bbox;
        return Promise.all([
            overtureUrl(scoped).then(function (url) {
                return readArchive(scoped, url, OVERTURE_LAYERS);
            }),
            readArchive(scoped, VIDA_URL, [VIDA_LAYER])
        ]).then(function (res) {
            var overture = buildingRings(res[0].features);
            var vida = buildingRings(res[1].features);
            return {
                buildings: overture.concat(vida),
                sources: [
                    { id: 'overture', features: overture.length },
                    { id: 'vida', features: vida.length }
                ]
            };
        });
    }

    /* ── the whole check, one call ─────────────────────────────────────── */

    function loadOverlap(bbox, opts) {
        throwIfAborted(opts);
        return Promise.all([
            loadBuildings(bbox, opts),
            loadRoads(bbox, opts)
        ]).then(function (res) {
            return {
                buildings: res[0].buildings,
                roads: res[1].roads,
                sources: res[0].sources.concat([
                    { id: 'osm-roads', features: res[1].roads.length }
                ])
            };
        });
    }

    function clearCaches() {
        overtureUrlJob = null;
        roadTemplateJob = null;
        roadTileCache.clear();
        var decode = root.DetectLabPmtilesDecode;
        if (decode && typeof decode._clearCaches === 'function') decode._clearCaches();
    }

    return {
        loadOverlap: loadOverlap,
        loadBuildings: loadBuildings,
        loadRoads: loadRoads,
        _clearCaches: clearCaches,
        _test: {
            overtureUrl: overtureUrl,
            roadTemplate: roadTemplate,
            OVERTURE_FALLBACK_RELEASE: OVERTURE_FALLBACK_RELEASE,
            ROAD_LAYER: ROAD_LAYER
        }
    };
});
