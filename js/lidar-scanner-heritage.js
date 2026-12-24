/* DetectLab — worldwide heritage guard for the LIDAR Scanner
 *
 * Enforces the scanner's 200 m heritage rule everywhere on Earth, not
 * just inside Romania. The scanner's built-in index (js/lidar-scanner.js)
 * covers the Romanian inventory GeoJSON layers (backend layers 0/5/6);
 * this module covers the same four heritage families the app renders
 * under "Patrimoniu / Heritage" (js/heritage-global.js), read straight
 * from their PMTiles archives on the app's Supabase storage:
 *
 *   · inventories — national and regional heritage registers
 *   · wikidata    — Wikidata heritage items (CC0)
 *   · damage      — OSM destroyed and damaged objects
 *   · osm         — OSM heritage features (+ their outline shapes)
 *
 * A candidate is excluded when any feature of any archive lies within
 * the guard radius: point features by haversine distance, polygons by
 * containment or edge distance, lines by edge distance. Only geometry
 * is decoded (no properties), tiles are fetched once per candidate
 * neighbourhood and cached for the session.
 *
 * Failure policy: fail open, but report it. If the pmtiles library or
 * an archive is unreachable, filterPoints resolves with ok=false /
 * failedSources set and the caller decides how loudly to warn — the
 * scanner appends "heritage check unavailable" to its status line
 * instead of silently identifying unchecked locations.
 */
(function (root) {
    'use strict';

    var BASE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/';
    var SOURCES = [
        { id: 'inventories', file: 'sources-all.pmtiles' },
        { id: 'wikidata', file: 'wikidata-heritage.pmtiles' },
        { id: 'damage', file: 'osm-damage-planet.pmtiles' },
        { id: 'osm', file: 'osm-heritage-planet.pmtiles' },
        { id: 'osm-shapes', file: 'osm-heritage-planet-shapes.pmtiles' }
    ];
    var DEFAULT_RADIUS_M = 200;
    /* Fetch tiles covering the candidate expanded by this margin too:
     * MVT generators clip geometries at tile borders with only a small
     * buffer, so a heritage polygon whose nearest edge sits just
     * inside the neighbouring tile must still be seen. */
    var TILE_MARGIN_M = 300;
    var TILE_CACHE_MAX = 600;
    var EARTH_R = 6371000;
    var M_PER_DEG = Math.PI / 180 * EARTH_R;

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

    function haversineM(lat1, lng1, lat2, lng2) {
        var p = Math.PI / 180;
        var dLat = (lat2 - lat1) * p, dLng = (lng2 - lng1) * p;
        var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * EARTH_R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    /* ── minimal MVT (Mapbox Vector Tile) decoder ──────────────────────
     * Geometry only: layers -> features -> paths of [lng, lat]. The
     * protobuf wire format is read generically; unknown fields are
     * skipped by wire type, properties (tags/keys/values) are ignored.
     */

    function Reader(bytes) { this.b = bytes; this.p = 0; this.n = bytes.length; }
    Reader.prototype.varint = function () {
        var result = 0, mult = 1, byte;
        do {
            if (this.p >= this.n) throw new Error('MVT: varint past end');
            byte = this.b[this.p++];
            result += (byte & 127) * mult;
            mult *= 128;
        } while (byte & 128);
        return result;
    };
    Reader.prototype.skip = function (wireType) {
        if (wireType === 0) { this.varint(); }
        else if (wireType === 1) { this.p += 8; }
        else if (wireType === 2) { var len = this.varint(); this.p += len; }
        else if (wireType === 5) { this.p += 4; }
        else throw new Error('MVT: bad wire type ' + wireType);
        if (this.p > this.n) throw new Error('MVT: field past end');
    };
    Reader.prototype.bytes = function () {
        var len = this.varint();
        if (this.p + len > this.n) throw new Error('MVT: bytes past end');
        var out = this.b.subarray(this.p, this.p + len);
        this.p += len;
        return out;
    };

    function zigzag(v) { return (v >>> 1) ^ -(v & 1); }

    function tilePointToLngLat(tx, ty, z, x, y, extent) {
        var n = Math.pow(2, z);
        var fx = (x + tx / extent) / n;
        var fy = (y + ty / extent) / n;
        var lng = fx * 360 - 180;
        var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180 / Math.PI;
        return [lng, lat];
    }

    function decodeGeometry(cmds, z, x, y, extent, feature) {
        var cx = 0, cy = 0, cur = null, i = 0;
        function pushPt() {
            var ll = tilePointToLngLat(cx, cy, z, x, y, extent);
            cur.push(ll);
            if (ll[1] < feature.minLat) feature.minLat = ll[1];
            if (ll[1] > feature.maxLat) feature.maxLat = ll[1];
            if (ll[0] < feature.minLng) feature.minLng = ll[0];
            if (ll[0] > feature.maxLng) feature.maxLng = ll[0];
        }
        while (i < cmds.length) {
            var v = cmds[i++];
            var cmd = v & 7, count = v >>> 3;
            if (cmd === 1 || cmd === 2) {
                if (cmd === 1) { cur = []; feature.paths.push(cur); }
                else if (!cur) { cur = []; feature.paths.push(cur); }
                for (var k = 0; k < count; k++) {
                    if (i + 1 >= cmds.length) throw new Error('MVT: geometry past end');
                    cx += zigzag(cmds[i++]);
                    cy += zigzag(cmds[i++]);
                    pushPt();
                }
            } else if (cmd === 7) {
                /* ClosePath: ring closure is implicit in the tests. */
            } else {
                throw new Error('MVT: unknown geometry command ' + cmd);
            }
        }
    }

    function parseFeature(bytes, z, x, y, extent, out) {
        var r = new Reader(bytes);
        var type = 0, geom = null;
        while (r.p < r.n) {
            var tag = r.varint();
            var field = tag >>> 3, wt = tag & 7;
            if (field === 1 && wt === 0) type = r.varint();
            else if (field === 4 && wt === 2) {
                var sub = r.bytes();
                var gr = new Reader(sub);
                geom = [];
                while (gr.p < gr.n) geom.push(gr.varint());
            } else if (field === 4 && wt === 0) {
                if (!geom) geom = [];
                geom.push(r.varint());
            } else r.skip(wt);
        }
        if (!geom || !type) return;
        var feature = {
            type: type, paths: [],
            minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity
        };
        decodeGeometry(geom, z, x, y, extent, feature);
        if (feature.paths.length) out.push(feature);
    }

    function parseLayer(bytes, z, x, y, out) {
        var r = new Reader(bytes);
        var extent = 4096, parts = [];
        while (r.p < r.n) {
            var tag = r.varint();
            var field = tag >>> 3, wt = tag & 7;
            if (field === 5 && wt === 0) extent = r.varint();
            else if (field === 2 && wt === 2) parts.push(r.bytes());
            else r.skip(wt);
        }
        for (var i = 0; i < parts.length; i++) parseFeature(parts[i], z, x, y, extent, out);
    }

    function decodeTile(bytes, z, x, y) {
        var out = [];
        if (!bytes || !bytes.length) return out;
        var r = new Reader(bytes);
        while (r.p < r.n) {
            var tag = r.varint();
            var field = tag >>> 3, wt = tag & 7;
            if (field === 3 && wt === 2) parseLayer(r.bytes(), z, x, y, out);
            else r.skip(wt);
        }
        return out;
    }

    /* ── is the candidate within radius of a decoded feature? ────────── */

    function segDistM(plat, plng, a, b) {
        /* a/b are [lng, lat]; project around the candidate point. */
        var kx = M_PER_DEG * Math.max(Math.cos(plat * Math.PI / 180), 0.05);
        var ax = (a[0] - plng) * kx, ay = (a[1] - plat) * M_PER_DEG;
        var bx = (b[0] - plng) * kx, by = (b[1] - plat) * M_PER_DEG;
        var dx = bx - ax, dy = by - ay;
        var len2 = dx * dx + dy * dy;
        var t = len2 > 0 ? clamp(-(ax * dx + ay * dy) / len2, 0, 1) : 0;
        var px = ax + t * dx, py = ay + t * dy;
        return Math.sqrt(px * px + py * py);
    }

    function pointInRings(lat, lng, paths) {
        /* Even-odd over every ring of the feature: polygon holes are
         * wound oppositely in MVT, and even-odd handles them (and any
         * winding convention) without orientation bookkeeping. */
        var inside = false;
        for (var i = 0; i < paths.length; i++) {
            var ring = paths[i];
            for (var j = 0, k = ring.length - 1; j < ring.length; k = j++) {
                var xi = ring[j][0], yi = ring[j][1], xj = ring[k][0], yj = ring[k][1];
                if ((yi > lat) !== (yj > lat) &&
                    lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
            }
        }
        return inside;
    }

    function featureNear(lat, lng, f, radiusM) {
        var padLat = radiusM / M_PER_DEG;
        var padLng = padLat / Math.max(Math.cos(lat * Math.PI / 180), 0.2);
        if (lat < f.minLat - padLat || lat > f.maxLat + padLat ||
            lng < f.minLng - padLng || lng > f.maxLng + padLng) return false;
        if (f.type === 1) {
            for (var i = 0; i < f.paths.length; i++) {
                var pts = f.paths[i];
                for (var j = 0; j < pts.length; j++) {
                    if (haversineM(lat, lng, pts[j][1], pts[j][0]) <= radiusM) return true;
                }
            }
            return false;
        }
        if (f.type === 3 && pointInRings(lat, lng, f.paths)) return true;
        for (var i2 = 0; i2 < f.paths.length; i2++) {
            var path = f.paths[i2];
            var n = path.length;
            var segCount = f.type === 3 ? n : n - 1;   /* rings close implicitly */
            for (var s = 0; s < segCount; s++) {
                if (segDistM(lat, lng, path[s], path[(s + 1) % n]) <= radiusM) return true;
            }
        }
        return false;
    }

    /* ── tile addressing ─────────────────────────────────────────────── */

    function lngLatToTile(lng, lat, z) {
        var n = Math.pow(2, z);
        var x = Math.floor(((lng + 180) / 360) * n);
        var latRad = clamp(lat * Math.PI / 180, -1.4844, 1.4844);
        var y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
        return { x: clamp(x, 0, n - 1), y: clamp(y, 0, n - 1) };
    }

    function tilesCovering(lat, lng, z, marginM) {
        var dLat = marginM / M_PER_DEG;
        var dLng = dLat / Math.max(Math.cos(lat * Math.PI / 180), 0.2);
        var a = lngLatToTile(lng - dLng, lat + dLat, z);
        var b = lngLatToTile(lng + dLng, lat - dLat, z);
        var tiles = [];
        for (var y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++)
            for (var x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
                tiles.push({ z: z, x: x, y: y });
        return tiles;
    }

    /* ── archive access (pmtiles library, loaded by the app) ─────────── */

    var archives = Object.create(null);    /* source id -> PMTiles instance */
    var headers = Object.create(null);     /* source id -> Promise<header> */
    var tileCache = new Map();             /* "id/z/x/y" -> Promise<features> */

    function pmtilesLib(opts) {
        if (opts && opts.lib) return opts.lib;
        return root.pmtiles && typeof root.pmtiles.PMTiles === 'function' ? root.pmtiles : null;
    }

    function archiveFor(src, lib) {
        if (!archives[src.id]) archives[src.id] = new lib.PMTiles(BASE + src.file);
        return archives[src.id];
    }

    function headerFor(src, lib) {
        if (!headers[src.id]) {
            headers[src.id] = archiveFor(src, lib).getHeader().then(function (h) {
                return {
                    minZoom: (h && h.minZoom) != null ? h.minZoom : 0,
                    maxZoom: (h && h.maxZoom) != null ? h.maxZoom : 14
                };
            });
        }
        return headers[src.id];
    }

    function tileFeatures(src, lib, z, x, y) {
        var key = src.id + '/' + z + '/' + x + '/' + y;
        var hit = tileCache.get(key);
        if (hit) return hit;
        var p = archiveFor(src, lib).getZxy(z, x, y).then(function (res) {
            if (!res || !res.data) return [];   /* absent tile = no features there */
            var bytes = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
            return decodeTile(bytes, z, x, y);
        });
        tileCache.set(key, p);
        if (tileCache.size > TILE_CACHE_MAX) {
            var oldest = tileCache.keys().next().value;
            tileCache.delete(oldest);
        }
        return p;
    }

    function sourceNear(src, lib, lat, lng, radiusM) {
        return headerFor(src, lib).then(function (h) {
            /* The archive's own finest zoom holds every feature at full
             * detail; cap it so a planet archive generated to z22 does
             * not explode the tile count (its z14 tiles still carry the
             * points). Never below z8. */
            var z = clamp(h.maxZoom || 14, 8, 14);
            var tiles = tilesCovering(lat, lng, z, radiusM + TILE_MARGIN_M);
            return Promise.all(tiles.map(function (t) {
                return tileFeatures(src, lib, t.z, t.x, t.y);
            })).then(function (lists) {
                for (var i = 0; i < lists.length; i++) {
                    var feats = lists[i];
                    for (var j = 0; j < feats.length; j++)
                        if (featureNear(lat, lng, feats[j], radiusM)) return true;
                }
                return false;
            });
        });
    }

    /* ── public filter ───────────────────────────────────────────────── */

    async function filterPoints(points, opts) {
        opts = opts || {};
        var radiusM = opts.radiusM > 0 ? opts.radiusM : DEFAULT_RADIUS_M;
        var sources = opts.sources || SOURCES;
        var lib = pmtilesLib(opts);
        var kept = [], excluded = 0;
        var failedSources = [];
        if (!lib) {
            return {
                points: (points || []).slice(), excluded: 0, ok: false,
                failedSources: sources.map(function (s) { return s.id; })
            };
        }
        var list = points || [];
        for (var i = 0; i < list.length; i++) {
            var p = list[i];
            var lat = p.lat;
            var lng = p.lng !== undefined ? p.lng : p.lon;
            var near = false;
            if (isFinite(lat) && isFinite(lng)) {
                for (var si = 0; si < sources.length && !near; si++) {
                    var src = sources[si];
                    try {
                        near = await sourceNear(src, lib, lat, lng, radiusM);
                    } catch (e) {
                        if (failedSources.indexOf(src.id) < 0) failedSources.push(src.id);
                        /* evict the poisoned cache entries for this source */
                        headers[src.id] = null;
                        delete headers[src.id];
                        tileCache.forEach(function (_v, key) {
                            if (key.indexOf(src.id + '/') === 0) tileCache.delete(key);
                        });
                    }
                }
            }
            if (near) excluded++;
            else kept.push(p);
            if (typeof opts.onProgress === 'function') opts.onProgress(i + 1, list.length);
        }
        return { points: kept, excluded: excluded, ok: failedSources.length === 0, failedSources: failedSources };
    }

    function resetCaches() {
        archives = Object.create(null);
        headers = Object.create(null);
        tileCache = new Map();
    }

    var api = {
        DetectLabHeritageExclusion: true,
        SOURCES: SOURCES,
        BASE: BASE,
        DEFAULT_RADIUS_M: DEFAULT_RADIUS_M,
        filterPoints: filterPoints,
        _decodeTile: decodeTile,
        _featureNear: featureNear,
        _tilesCovering: tilesCovering,
        _lngLatToTile: lngLatToTile,
        _resetCaches: resetCaches
    };

    root.DetectLabHeritageExclusion = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
