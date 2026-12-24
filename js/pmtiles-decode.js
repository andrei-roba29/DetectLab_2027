/*!
 * DetectLab — minimal PMTiles / MVT reader shared by the modules that query
 * vector archives by bounding box (APM Next-Gen's Wikidata settlements,
 * js/apm-next/apm-wikidata-sites.js; worldwide inventory sites for the
 * archaeological potential layer and report, js/archeo-dk-source.js).
 *
 * The app already loads the `pmtiles` library (js/vendor/pmtiles.js) for
 * tile fetching; this module adds what that library does not expose: reading
 * the decoded features (geometry + properties) out of a tile, and choosing a
 * tile zoom for an arbitrary bounding box.
 *
 * decodeTile(bytes) → [{ layer, type, properties, coordinates }]
 *   type 1 (Point):      coordinates = [[lng, lat], ...]
 *   type 2 (LineString): coordinates = [[[lng, lat], ...], ...]   (parts)
 *   type 3 (Polygon):    coordinates = [[[lng, lat], ...], ...]   (rings,
 *                        explicitly closed)
 *
 * readFeatures(lib, url, bbox, opts) fetches every tile covering
 * bbox {west, south, east, north} at a zoom chosen so the tile count stays
 * bounded (opts.maxTiles, default 49), starting from the archive's own
 * finest zoom (capped by opts.maxZoomCap, default 14, never below
 * opts.minZoom, default 8), and resolves with all features of the requested
 * layers (opts.layers; null = every layer).
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DetectLabPmtilesDecode = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ── protobuf reader (generic field walk; unknown fields skipped) ──── */

    function Reader(bytes) { this.b = bytes; this.p = 0; this.n = bytes.length; }
    Reader.prototype.eof = function () { return this.p >= this.n; };
    Reader.prototype.varint = function () {
        var result = 0, mult = 1, byte;
        do {
            if (this.p >= this.n) throw new Error('MVT: varint past end');
            byte = this.b[this.p++];
            result += (byte & 127) * mult;
            mult *= 128;
        } while (byte >= 128);
        return result;
    };
    Reader.prototype.tag = function () {
        var v = this.varint();
        return { field: Math.floor(v / 8), wire: v % 8 };
    };
    Reader.prototype.bytes = function (len) {
        var out = this.b.subarray(this.p, this.p + len);
        this.p += len;
        return out;
    };
    Reader.prototype.skip = function (wire) {
        if (wire === 0) { this.varint(); }
        else if (wire === 1) { this.p += 8; }
        else if (wire === 5) { this.p += 4; }
        else if (wire === 2) { this.p += this.varint(); }
        else { throw new Error('MVT: unsupported wire type ' + wire); }
        if (this.p > this.n) throw new Error('MVT: field past end');
    };

    var UTF8_DECODER = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8') : null;

    function utf8(bytes) {
        if (UTF8_DECODER) return UTF8_DECODER.decode(bytes);
        var s = '';
        for (var i = 0; i < bytes.length; i++) {
            var c = bytes[i];
            if (c < 128) { s += String.fromCharCode(c); continue; }
            var need = c >= 240 ? 3 : c >= 224 ? 2 : 1;
            var cp = need === 3 ? c & 7 : need === 2 ? c & 15 : c & 31;
            var valid = true;
            for (var j = 0; j < need; j++) {
                var cc = bytes[++i];
                if (cc === undefined || (cc & 192) !== 128) { valid = false; break; }
                cp = (cp << 6) | (cc & 63);
            }
            s += valid ? String.fromCodePoint(cp) : '\uFFFD';
        }
        return s;
    }

    function zigzag(v) { return v % 2 === 0 ? v / 2 : -(v + 1) / 2; }

    /* ── Value messages ────────────────────────────────────────────────── */

    function decodeValue(bytes) {
        var r = new Reader(bytes), v = null;
        while (!r.eof()) {
            var t = r.tag();
            if (t.field === 1 && t.wire === 2) v = utf8(r.bytes(r.varint()));
            else if (t.field === 2 && t.wire === 5) {
                var f = r.bytes(4);
                v = new DataView(f.buffer, f.byteOffset, 4).getFloat32(0, true);
            } else if (t.field === 3 && t.wire === 1) {
                var d = r.bytes(8);
                v = new DataView(d.buffer, d.byteOffset, 8).getFloat64(0, true);
            } else if (t.field === 4 && t.wire === 0) { v = r.varint(); }
            else if (t.field === 5 && t.wire === 0) { v = r.varint(); }
            else if (t.field === 6 && t.wire === 0) { v = zigzag(r.varint()); }
            else if (t.field === 7 && t.wire === 0) { v = r.varint() !== 0; }
            else r.skip(t.wire);
        }
        return v;
    }

    /* ── geometry (command stream → lng/lat parts) ─────────────────────── */

    function geometryParts(cmds, toLngLat) {
        var parts = [], current = null, ringStart = null;
        var x = 0, y = 0, i = 0;
        while (i < cmds.length) {
            var cmd = cmds[i++] & 7;
            var count = Math.floor(cmds[i - 1] / 8);
            if (cmd === 1) {                       // MoveTo
                current = [];
                parts.push(current);
                for (var k = 0; k < count; k++) {
                    x += zigzag(cmds[i++]); y += zigzag(cmds[i++]);
                    var p = toLngLat(x, y);
                    current.push(p);
                    if (k === 0) ringStart = p;
                }
            } else if (cmd === 2) {                // LineTo
                if (!current) { current = []; parts.push(current); }
                for (var m = 0; m < count; m++) {
                    x += zigzag(cmds[i++]); y += zigzag(cmds[i++]);
                    current.push(toLngLat(x, y));
                }
            } else if (cmd === 7) {                // ClosePath
                if (current && ringStart &&
                    (current[current.length - 1][0] !== ringStart[0] ||
                     current[current.length - 1][1] !== ringStart[1])) {
                    current.push([ringStart[0], ringStart[1]]);
                }
                ringStart = null;
            } else {
                throw new Error('MVT: bad geometry command ' + cmd);
            }
        }
        return parts.filter(function (part) { return part.length > 0; });
    }

    /* ── one tile → features ───────────────────────────────────────────── */

    function decodeTile(bytes, z, tx, ty) {
        var features = [];
        var tiles = Math.pow(2, z);
        var root2 = new Reader(bytes);
        while (!root2.eof()) {
            var lt = root2.tag();
            if (lt.field !== 3 || lt.wire !== 2) { root2.skip(lt.wire); continue; }
            var layerBytes = root2.bytes(root2.varint());
            features = features.concat(decodeLayer(layerBytes, z, tx, ty, tiles));
        }
        return features;
    }

    function decodeLayer(bytes, z, tx, ty, tiles) {
        var r = new Reader(bytes);
        var name = '', extent = 4096, keys = [], values = [], rawFeatures = [];
        while (!r.eof()) {
            var t = r.tag();
            if (t.field === 15 && t.wire === 0) { r.varint(); }
            else if (t.field === 1 && t.wire === 2) { name = utf8(r.bytes(r.varint())); }
            else if (t.field === 2 && t.wire === 2) { rawFeatures.push(r.bytes(r.varint())); }
            else if (t.field === 3 && t.wire === 2) { keys.push(utf8(r.bytes(r.varint()))); }
            else if (t.field === 4 && t.wire === 2) { values.push(decodeValue(r.bytes(r.varint()))); }
            else if (t.field === 5 && t.wire === 0) { extent = r.varint(); }
            else r.skip(t.wire);
        }
        function toLngLat(px, py) {
            var lng = (tx + px / extent) / tiles * 360 - 180;
            var latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + py / extent) / tiles)));
            return [lng, latRad * 180 / Math.PI];
        }
        return rawFeatures.map(function (raw) {
            var fr = new Reader(raw);
            var type = 0, tags = [], geom = [], id = null;
            while (!fr.eof()) {
                var ft = fr.tag();
                if (ft.field === 1 && ft.wire === 0) { type = fr.varint(); }
                else if (ft.field === 2 && ft.wire === 2) {
                    var tr = new Reader(fr.bytes(fr.varint()));
                    while (!tr.eof()) tags.push(tr.varint());
                } else if (ft.field === 3 && ft.wire === 2) {
                    var gr = new Reader(fr.bytes(fr.varint()));
                    while (!gr.eof()) geom.push(gr.varint());
                } else if (ft.field === 4 && ft.wire === 0) { id = fr.varint(); }
                else fr.skip(ft.wire);
            }
            var properties = {};
            for (var i = 0; i + 1 < tags.length; i += 2) {
                var key = keys[tags[i]], value = values[tags[i + 1]];
                if (key !== undefined) properties[key] = value;
            }
            return {
                layer: name, type: type, id: id, properties: properties,
                coordinates: geometryParts(geom, toLngLat)
            };
        });
    }

    /* ── slippy tile math ──────────────────────────────────────────────── */

    function tileForLatLon(lat, lon, z) {
        var n = Math.pow(2, z);
        var latRad = Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180;
        var x = Math.floor((lon + 180) / 360 * n);
        var y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
        return {
            z: z,
            x: Math.max(0, Math.min(n - 1, x)),
            y: Math.max(0, Math.min(n - 1, y))
        };
    }

    function tilesCoveringBBox(bbox, z) {
        var nw = tileForLatLon(bbox.north, bbox.west, z);
        var se = tileForLatLon(bbox.south, bbox.east, z);
        var out = [];
        for (var x = nw.x; x <= se.x; x++) {
            for (var y = nw.y; y <= se.y; y++) out.push({ z: z, x: x, y: y });
        }
        return out;
    }

    /* The finest zoom (from maxZoom down) whose tile count for this bbox
     * stays within the budget; never below minZoom. */
    function zoomForTileCount(bbox, maxZoom, minZoom, maxTiles) {
        var z = maxZoom;
        while (z > minZoom && tilesCoveringBBox(bbox, z).length > maxTiles) z--;
        return z;
    }

    /* ── archive access (pmtiles library, loaded by the app) ──────────── */

    var archives = new Map();       /* url -> PMTiles instance */
    var headers = new Map();        /* url -> Promise<header> */
    var tileCache = new Map();      /* url/z/x/y -> Promise<features> */
    var TILE_CACHE_MAX = 900;

    function archiveFor(lib, url) {
        if (!archives.has(url)) archives.set(url, new lib.PMTiles(url));
        return archives.get(url);
    }

    function headerFor(lib, url) {
        if (!headers.has(url)) {
            var p = archiveFor(lib, url).getHeader().then(function (h) {
                return {
                    minZoom: (h && h.minZoom) != null ? h.minZoom : 0,
                    maxZoom: (h && h.maxZoom) != null ? h.maxZoom : 14
                };
            });
            headers.set(url, p);
            /* A rejected header must not poison the session: drop both
             * cache entries so the next read starts from a fresh archive
             * (the library's own cache may remember the failure too). */
            p.catch(function () {
                if (headers.get(url) === p) headers.delete(url);
                archives.delete(url);
            });
        }
        return headers.get(url);
    }

    function tileFeatures(lib, url, t) {
        var key = url + '/' + t.z + '/' + t.x + '/' + t.y;
        var hit = tileCache.get(key);
        if (hit) return hit;
        var p = archiveFor(lib, url).getZxy(t.z, t.x, t.y).then(function (res) {
            if (!res || !res.data) return [];       /* absent tile = no features there */
            var bytes = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
            return decodeTile(bytes, t.z, t.x, t.y);
        });
        /* Same rule as the header cache: a failed tile is evicted at once,
         * so one hiccup cannot fail every later read of this tile. */
        p.catch(function () {
            if (tileCache.get(key) === p) tileCache.delete(key);
        });
        tileCache.set(key, p);
        if (tileCache.size > TILE_CACHE_MAX) tileCache.delete(tileCache.keys().next().value);
        return p;
    }

    function abortedError() {
        var e = new Error('Aborted');
        e.name = 'AbortError';
        return e;
    }

    /**
     * Features of `url`'s archive inside bbox {west, south, east, north}.
     * opts: { layers: [names]|null, maxTiles=49, maxZoomCap=14, minZoom=8,
     *         lib (required via first arg), signal, concurrency=6 }
     */
    function readFeatures(lib, url, bbox, opts) {
        opts = opts || {};
        if (!lib || typeof lib.PMTiles !== 'function') {
            return Promise.reject(new Error('pmtiles library unavailable'));
        }
        var maxTiles = opts.maxTiles > 0 ? opts.maxTiles : 49;
        var maxZoomCap = opts.maxZoomCap != null ? opts.maxZoomCap : 14;
        var minZoom = opts.minZoom != null ? opts.minZoom : 8;
        var layers = opts.layers || null;
        var concurrency = opts.concurrency > 0 ? opts.concurrency : 6;
        return headerFor(lib, url).then(function (h) {
            var top = Math.min(h.maxZoom, maxZoomCap);
            var z = zoomForTileCount(bbox, top, Math.max(minZoom, h.minZoom), maxTiles);
            var tiles = tilesCoveringBBox(bbox, z);
            var lists = new Array(tiles.length);
            var next = 0;
            var failedTiles = 0;
            function worker() {
                if (opts.signal && opts.signal.aborted) return Promise.reject(abortedError());
                if (next >= tiles.length) return Promise.resolve();
                var i = next++;
                return tileFeatures(lib, url, tiles[i]).then(function (feats) {
                    lists[i] = feats;
                    return worker();
                }, function (err) {
                    /* One bad tile must not sink the whole read: its area
                     * simply contributes nothing, and the failure is counted
                     * (failedTiles) so callers can name the partial read.
                     * An abort still rejects — that is the caller stopping. */
                    if (opts.signal && opts.signal.aborted) throw err;
                    failedTiles += 1;
                    lists[i] = [];
                    return worker();
                });
            }
            var runs = [];
            for (var w = 0; w < Math.min(concurrency, tiles.length); w++) runs.push(worker());
            return Promise.all(runs).then(function () {
                if (failedTiles && failedTiles >= tiles.length) {
                    /* Nothing at all could be read: that is a failed source,
                     * not an empty one — callers fail closed on it. */
                    throw new Error('pmtiles: all ' + tiles.length + ' tile(s) failed to read');
                }
                var out = [];
                lists.forEach(function (feats) {
                    (feats || []).forEach(function (f) {
                        if (!layers || layers.indexOf(f.layer) !== -1) out.push(f);
                    });
                });
                return { features: out, zoom: z, tiles: tiles.length, failedTiles: failedTiles, minZoom: h.minZoom, maxZoom: h.maxZoom };
            });
        });
    }

    function clearCaches() {
        archives.clear();
        headers.clear();
        tileCache.clear();
    }

    return {
        decodeTile: decodeTile,
        tileForLatLon: tileForLatLon,
        tilesCoveringBBox: tilesCoveringBBox,
        zoomForTileCount: zoomForTileCount,
        readFeatures: readFeatures,
        _archives: archives,
        _headers: headers,
        _tileCache: tileCache,
        _clearCaches: clearCaches
    };
});
