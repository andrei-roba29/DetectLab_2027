/* ============================================================================
 * lidar-hillshade.js — the Romanian LiDAR layers inside the Hillshade row
 * ----------------------------------------------------------------------------
 * WHAT IT IS
 *   The elevation select of the Hillshade row ("Elevation source · all modes")
 *   lists eight Romanian LiDAR layers at the end of its list: CS, România
 *   2–5 m, 5 m and 1 m, and the CS / DJ / GJ / MH sheets of LAKI III. The one
 *   that is chosen is drawn as the row's hillshade. Bihor, Arad, Alba and
 *   Hunedoara are deliberately not here. The layers themselves (URL, zoom
 *   range, name) come from the LiDAR catalogue of js/map-app.js
 *   (window._lidarSubLayers); this file adds what the catalogue does not
 *   carry — the extent each service publishes — and the paint.
 *
 * WHAT A TILE IS
 *   Every one of these services is a cache of hillshades the provider rendered
 *   (ArcGIS MapServer, TilesOnly): there is no elevation behind them and no
 *   exportImage either, so a tile cannot be lit again. A tile is one grey level
 *   per pixel: the shade.
 *
 * WHAT THE ROW'S SETTINGS DO TO IT
 *   · colours — the shade is read against the tile's own flat tone: below it
 *     the row's shadow colour, above it its highlight colour, the accent in
 *     between for the Standard method, and the mean of the palette for the two
 *     multi-directional presets. Flat ground stays transparent, as MapLibre's
 *     own hillshade leaves it.
 *   · exaggeration — scales that strength (0 = no relief, 1 = as published).
 *   · opacity — the alpha of the row's colours (the two presets carry their
 *     own colours and ignore it, as they do on the row's own hillshade).
 *   · light — NOT applied: direction and altitude are baked into the tiles.
 *     The row says so next to the layers.
 *   · „Default settings” ticked (settings.shade.lidarDefault) — the layer is
 *     drawn exactly as published on ArcGIS: the provider's grey hillshade
 *     tiles untouched (raw params: no recolouring, no exaggeration, no
 *     opacity), and the row adds no live shading over them (js/terrain-gl.js
 *     holds both the live hillshade and the archive hold-back back then).
 *
 * THE FLAT TONE
 *   A standard hillshade (315°, 45°) paints flat ground at 180/255, and that
 *   is what the row assumes until a layer's own tiles say otherwise: a tone
 *   that holds a quarter of the layer and sits at either end of the scale is
 *   its backdrop (white or black where there is no data — left transparent); a
 *   tone that holds a quarter of what is left, sharply, is its flat ground;
 *   relief that is almost all lighter than 180 is drawn dark on white, and its
 *   flat tone is its lightest end. Anything else keeps 180/255. Until a layer
 *   has been read (four tiles), white is taken for its backdrop.
 *
 * Exposes window.DLLidarHillshade:
 *   .KEYS .NAMES .BOUNDS .layer(key) .tileUrl(def, z, x, y) .params(shade, opacity)
 *   .lut(params, neutral, backdrop) .paint(frame, params, neutral, backdrop)
 *   .isBlank(frame) .frame(def, coords, signal) .neutral(key, def, coords, frame)
 *   .neutralOf(key) .backdropOf(key) .neutralVersion(key)   (backdrop: null = not read yet)
 *   .leafletLayer(map, settings, keys, name)
 * ========================================================================== */
(function (root) {
    'use strict';

    var VERSION = '2026-12-23-lidar-hillshade-v5';
    var SIZE = 256;
    var TIMEOUT_MS = 12000;
    var MAX_FRAMES = 128;
    /* The layers of the LiDAR catalogue this row draws, in the order they are
     * stacked. Everything else in the catalogue (the four counties left out,
     * the European countries) is not a hillshade of Romania. */
    var KEYS = ['cs', 'ro2m', 'ro5m', 'ro1m', 'cs917', 'dj917', 'gj917', 'mh917'];
    var NAMES = {
        cs: 'CS',
        ro2m: 'Romania 2-5m/pixel|România 2–5 m/pixel',
        ro5m: 'Romania 5m/pixel|România 5 m/pixel',
        ro1m: 'Romania 1m/pixel agregare|România 1 m/pixel agregare',
        cs917: 'CS - LAKI III',
        dj917: 'DJ - LAKI III',
        gj917: 'GJ - LAKI III',
        mh917: 'MH - LAKI III'
    };
    /* The extent each service publishes (MapServer fullExtent, EPSG:3857, read
     * 2026-12-22), as [west, south, east, north]. A tile outside it is not
     * asked for. The catalogue's own county boxes are for a coverage outline
     * and are far larger than the data. */
    var BOUNDS = {
        cs: [22.2807, 45.1918, 22.7215, 45.6752],
        ro2m: [21.7529, 43.4091, 29.2662, 47.8],
        ro5m: [19.6328, 43.3699, 30.3656, 48.1597],
        ro1m: [20.2706, 44.0416, 29.1015, 48.6006],
        cs917: [21.2281, 44.5249, 22.7891, 45.713],
        dj917: [22.7672, 43.6633, 24.2807, 44.7534],
        gj917: [22.5164, 44.532, 23.8829, 45.3768],
        mh917: [21.7349, 43.9122, 23.6728, 45.2896]
    };
    /* The top level of a service that does not name one in the catalogue
     * (CS_MDH_tif publishes 0–18). */
    var DEFAULT_MAXZOOM = 18;

    /* ── the layers ──────────────────────────────────────────────────────── */
    function catalog() {
        var c = root._lidarSubLayers;
        return c && typeof c === 'object' ? c : null;
    }
    /** One layer as the row draws it, or null when the catalogue has no such
     *  tile service (the European entries have factories, not URLs). */
    function layer(key) {
        if (KEYS.indexOf(key) < 0) return null;
        var cfg = (catalog() || {})[key];
        if (!cfg || typeof cfg.url !== 'string' || !/^https:\/\/\S+$/.test(cfg.url)) return null;
        return {
            key: key,
            label: NAMES[key].split('|')[0],
            url: cfg.url,
            minzoom: Number.isFinite(cfg.minZoom) ? cfg.minZoom : 0,
            maxzoom: Number.isFinite(cfg.maxNativeZoom) ? cfg.maxNativeZoom : DEFAULT_MAXZOOM,
            bounds: BOUNDS[key],
            attribution: '© LIDAR ' + (cfg.label || key)
        };
    }
    function tileUrl(def, z, x, y) {
        return def.url
            .split('{z}').join(String(z))
            .split('{y}').join(String(y))
            .split('{x}').join(String(x));
    }

    /* ── the paint ───────────────────────────────────────────────────────── */
    var clamp01 = function (v) { return Math.max(0, Math.min(1, v)); };
    var num = function (v, fallback) { return Number.isFinite(Number(v)) ? Number(v) : fallback; };
    function hexToRgb(hex, fallback) {
        var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})/i.exec(String(hex || ''));
        return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : fallback;
    }
    var mean = function (list) {
        return [0, 1, 2].map(function (i) {
            return Math.round(list.reduce(function (s, c) { return s + c[i]; }, 0) / list.length);
        });
    };
    /* The two multi-directional presets of the row (js/terrain-gl.js
     * hillshadePaint): several lights, each with its own colours. One baked
     * light cannot be split into several directions, so the palette's mean
     * shadow and mean highlight are what a tile can take. */
    var PRESETS = {
        aspect: {
            shadow: ['#00bfff', '#0000ff', '#bf00ff', '#FF0080'],
            highlight: ['#FF4000', '#FFFF00', '#40ff00', '#00FF80']
        },
        duotone: {
            shadow: ['#000000', '#B8692E'],
            highlight: ['#FFFFFF', '#4A90D9']
        }
    };
    /** What the row's Hillshade settings mean for a tile. `opacity` is the
     *  row's 0..1. The light is not part of it: it is in the tiles already.
     *  With the „Default settings” tick (shade.lidarDefault) the tile is taken
     *  exactly as published on ArcGIS: raw grey, full strength, whatever the
     *  row's colours, exaggeration and opacity say. */
    function params(shade, opacity) {
        var s = shade || {};
        if (s.lidarDefault) {
            return {
                method: 'raw',
                raw: true,
                shadow: [0, 0, 0],
                highlight: [255, 255, 255],
                accent: null,
                opacity: 1,
                exaggeration: 1
            };
        }
        var method = typeof s.method === 'string' ? s.method : 'combined';
        var exaggeration = clamp01(num(s.exaggeration, 1));
        if (PRESETS[method]) {
            return {
                method: method,
                shadow: mean(PRESETS[method].shadow.map(function (c) { return hexToRgb(c, [0, 0, 0]); })),
                highlight: mean(PRESETS[method].highlight.map(function (c) { return hexToRgb(c, [255, 255, 255]); })),
                accent: null,
                opacity: 1,
                exaggeration: exaggeration
            };
        }
        return {
            method: method,
            shadow: hexToRgb(s.shadow, [0, 0, 0]),
            highlight: hexToRgb(s.highlight, [255, 255, 255]),
            accent: hexToRgb(s.accent, [128, 128, 128]),
            opacity: clamp01(num(opacity, 1)),
            exaggeration: exaggeration
        };
    }
    /* Tones within this distance of the flat tone are flat: nothing is drawn
     * for them, so the noise of a compressed tile does not veil the map. */
    var DEAD = 0.03;
    /* What a layer is taken for before its tiles have been read: white is
     * where it has no data. */
    var DEFAULT_BACKDROP = [[253, 255]];
    /** The 256 grey levels of a tile as straight RGBA: the row's colours at
     *  the strength each level has. `neutral` is the tile's flat tone, 0..1;
     *  `backdrop` is [[lo, hi], …] of tones that are not data at all (null
     *  until the layer has been read, [] when it has none). */
    function lut(p, neutral, backdrop) {
        if (p && p.raw) {
            /* As published: every grey level is itself, fully opaque. */
            var rawOut = new Uint8ClampedArray(256 * 4);
            for (var ry = 0; ry < 256; ry++) {
                rawOut[ry * 4] = rawOut[ry * 4 + 1] = rawOut[ry * 4 + 2] = ry;
                rawOut[ry * 4 + 3] = 255;
            }
            return rawOut;
        }
        var n = Math.max(0.25, Math.min(0.97, num(neutral, 180 / 255)));
        var isBackdrop = new Uint8Array(256);
        (backdrop == null ? DEFAULT_BACKDROP : backdrop).forEach(function (range) {
            if (!Array.isArray(range)) return;
            for (var y = Math.max(0, range[0] | 0); y <= Math.min(255, range[1] | 0); y++) isBackdrop[y] = 1;
        });
        var out = new Uint8ClampedArray(256 * 4);
        var shadowSpan = Math.max(1e-6, n - DEAD);
        var highlightSpan = Math.max(1e-6, 1 - n - DEAD);
        for (var y = 0; y < 256; y++) {
            if (isBackdrop[y]) continue;
            var s = y / 255;
            var shadow = clamp01((n - DEAD - s) / shadowSpan);
            var highlight = clamp01((s - n - DEAD) / highlightSpan);
            /* −1 (deepest shadow) … 1 (brightest slope), scaled by the row's
             * exaggeration. */
            var t = (highlight - shadow) * p.exaggeration;
            var m = Math.abs(t);
            var u = (t + 1) / 2;
            var r, g, b, alpha;
            if (p.method === 'standard' && p.accent) {
                /* MapLibre's Standard: the accent colour eases in with the
                 * slope while the shade colour eases out, and a steep slope
                 * ends up as opaque as the accent colour is. */
                var a = 1 - Math.cos((m * Math.PI) / 2);
                var w = p.opacity * Math.sin((m * Math.PI) / 2);
                alpha = a * (1 - w) + w;
                if (alpha > 1e-6) {
                    r = (p.accent[0] * a * (1 - w) + (p.shadow[0] + (p.highlight[0] - p.shadow[0]) * u) * w) / alpha;
                    g = (p.accent[1] * a * (1 - w) + (p.shadow[1] + (p.highlight[1] - p.shadow[1]) * u) * w) / alpha;
                    b = (p.accent[2] * a * (1 - w) + (p.shadow[2] + (p.highlight[2] - p.shadow[2]) * u) * w) / alpha;
                } else {
                    r = g = b = 0;
                }
            } else {
                /* MapLibre's Combined / Igor / Basic / multi-directional
                 * methods: the shadow colour at the shadow's strength, the
                 * highlight colour at the highlight's. */
                var side = t < 0 ? p.shadow : p.highlight;
                r = side[0];
                g = side[1];
                b = side[2];
                alpha = p.opacity * m;
            }
            out[y * 4] = Math.round(r);
            out[y * 4 + 1] = Math.round(g);
            out[y * 4 + 2] = Math.round(b);
            out[y * 4 + 3] = Math.round(clamp01(alpha) * 255);
        }
        return out;
    }
    /** Paint one tile in place: `frame` is an ImageData (or its pixels), with
     *  the tile's own alpha kept — a transparent pixel stays transparent. */
    function paint(frame, p, neutral, backdrop) {
        var d = frame.data || frame;
        if (p && p.raw) {
            /* Exactly as published on ArcGIS: the grey levels stay, only a
             * fully transparent pixel is emptied (its RGB is not data). */
            for (var ri = 0; ri < d.length; ri += 4) {
                if (!d[ri + 3]) { d[ri] = d[ri + 1] = d[ri + 2] = d[ri + 3] = 0; }
            }
            return frame;
        }
        var table = lut(p, neutral, backdrop);
        for (var i = 0; i < d.length; i += 4) {
            var a = d[i + 3];
            if (!a) {
                d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
                continue;
            }
            var k = ((d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8) * 4;
            d[i] = table[k];
            d[i + 1] = table[k + 1];
            d[i + 2] = table[k + 2];
            d[i + 3] = ((table[k + 3] * a + 127) / 255) | 0;
        }
        return frame;
    }
    /** A tile with nothing in it: no opaque pixel, or one single tone (what a
     *  service answers where it has no data). */
    function isBlank(frame) {
        var d = frame.data || frame;
        var lo = 256, hi = -1;
        for (var i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 128) continue;
            var y = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
            if (y < lo) lo = y;
            if (y > hi) hi = y;
        }
        return hi < 0 || lo === hi;
    }

    /* ── the flat tone of a layer ────────────────────────────────────────── */
    var DEFAULT_NEUTRAL = 180 / 255;
    var SAMPLE_MIN_ZOOM = 9;
    var SAMPLE_MAX_TILES = 24;
    var SAMPLE_MIN_PIXELS = 4 * SIZE * SIZE;
    var BACKDROP_EDGE = 2;
    var BACKDROP_SHARE = 0.25;
    var SPIKE_RADIUS = 8;
    var SPIKE_SHARE = 0.25;
    var SPIKE_SHARPNESS = 0.5;
    var LIGHT_SHARE = 0.85;
    /** What the tones of a layer say about it: its backdrop (tones that are
     *  not data) and its flat tone. See THE FLAT TONE at the top. */
    function estimate(bins, total) {
        var lo = 0, hi = 255, count = total, backdrop = [], y, k, sum;
        for (var pass = 0; pass < 2 && hi - lo >= 100; pass++) {
            sum = 0;
            for (y = Math.max(0, hi - BACKDROP_EDGE); y <= hi; y++) sum += bins[y];
            if (sum / count >= BACKDROP_SHARE) {
                backdrop.push([Math.max(0, hi - BACKDROP_EDGE), hi]);
                count -= sum;
                hi -= BACKDROP_EDGE + 1;
                continue;
            }
            sum = 0;
            for (y = lo; y <= Math.min(255, lo + BACKDROP_EDGE); y++) sum += bins[y];
            if (sum / count >= BACKDROP_SHARE) {
                backdrop.push([lo, Math.min(255, lo + BACKDROP_EDGE)]);
                count -= sum;
                lo += BACKDROP_EDGE + 1;
                continue;
            }
            break;
        }
        if (count <= 0) return { neutral: DEFAULT_NEUTRAL, backdrop: backdrop };
        // A spike: flat ground is one tone, the slopes around it are many.
        var best = -1, bestSum = 0;
        for (y = lo; y <= hi; y++) {
            sum = 0;
            for (k = Math.max(lo, y - SPIKE_RADIUS); k <= Math.min(hi, y + SPIKE_RADIUS); k++) sum += bins[k];
            if (sum > bestSum) {
                bestSum = sum;
                best = y;
            }
        }
        var wide = 0, weighted = 0;
        for (k = Math.max(lo, best - 4 * SPIKE_RADIUS); k <= Math.min(hi, best + 4 * SPIKE_RADIUS); k++) wide += bins[k];
        for (k = Math.max(lo, best - SPIKE_RADIUS); k <= Math.min(hi, best + SPIKE_RADIUS); k++) weighted += k * bins[k];
        if (bestSum / count >= SPIKE_SHARE && bestSum / Math.max(1, wide) >= SPIKE_SHARPNESS)
            return { neutral: Math.round(weighted / bestSum) / 255, backdrop: backdrop };
        // Almost everything lighter than a standard hillshade's flat tone: the
        // relief is drawn dark on white, and the lightest end is its flat tone.
        var light = 0;
        for (y = Math.round(DEFAULT_NEUTRAL * 255) + 1; y <= hi; y++) light += bins[y];
        if (light / count >= LIGHT_SHARE) {
            var seen = 0;
            for (y = hi; y >= lo; y--) {
                seen += bins[y];
                if (seen >= count * 0.05) break;
            }
            return { neutral: Math.max(0.85, Math.min(0.97, y / 255)), backdrop: backdrop };
        }
        return { neutral: DEFAULT_NEUTRAL, backdrop: backdrop };
    }
    var stats = {};
    /** The flat tone of this layer, learning it from this tile if it has not
     *  seen it yet. Returns the tone; `neutralVersion(key)` says when the
     *  layer's reading (tone or backdrop) moved. */
    function neutral(key, def, coords, frame) {
        var st = stats[key] || (stats[key] = { bins: new Uint32Array(256), pixels: 0, tiles: 0, seen: {}, value: DEFAULT_NEUTRAL, backdrop: null, version: 0, frozen: false });
        if (st.frozen || coords.z < SAMPLE_MIN_ZOOM) return st.value;
        var id = coords.z + '/' + coords.x + '/' + coords.y;
        if (st.seen[id]) return st.value;
        st.seen[id] = true;
        var d = frame.data || frame;
        var count = 0;
        for (var i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 128) continue;
            st.bins[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8] += 1;
            count += 1;
        }
        st.pixels += count;
        st.tiles += 1;
        if (st.pixels < SAMPLE_MIN_PIXELS && st.tiles < SAMPLE_MAX_TILES) return st.value;
        var found = estimate(st.bins, st.pixels);
        var value = Math.max(0.25, Math.min(0.97, found.neutral));
        if (value !== st.value || JSON.stringify(found.backdrop) !== JSON.stringify(st.backdrop)) {
            st.value = value;
            st.backdrop = found.backdrop;
            st.version += 1;
        }
        if (st.tiles >= SAMPLE_MAX_TILES) st.frozen = true;
        return st.value;
    }
    function neutralOf(key) {
        return stats[key] ? stats[key].value : DEFAULT_NEUTRAL;
    }
    function backdropOf(key) {
        return stats[key] ? stats[key].backdrop : null;
    }
    function neutralVersion(key) {
        return stats[key] ? stats[key].version : 0;
    }

    /* ── one tile as pixels ──────────────────────────────────────────────── */
    var frames = new Map(); /* tile → Promise<frame | null>, least recently used first */
    function makeCanvas(w, h) {
        if (typeof root.OffscreenCanvas === 'function') return new root.OffscreenCanvas(w, h);
        var canvas = root.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        return canvas;
    }
    function toFrame(bitmap) {
        var canvas = makeCanvas(SIZE, SIZE);
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
        return ctx.getImageData(0, 0, SIZE, SIZE);
    }
    /** A MIXED cache also answers with LERC, which only
     *  js/vendor/lerc-3.min.js reads: one band of values and a mask. */
    function lercFrame(tile) {
        var band = tile && tile.pixels && tile.pixels[0];
        if (!band || !tile.width || !tile.height) throw new Error('unexpected LERC tile');
        var mask = (tile.bandMasks && tile.bandMasks[0]) || tile.mask || null;
        var nodata = tile.noDataValues && tile.noDataValues[0];
        var out = new Uint8ClampedArray(SIZE * SIZE * 4);
        for (var y = 0; y < SIZE; y++) {
            for (var x = 0; x < SIZE; x++) {
                var i = y * tile.width + x;
                if (x >= tile.width || y >= tile.height || i >= band.length) continue;
                var v = band[i];
                var valid = Number.isFinite(v) && v !== nodata && (!mask || mask[i] !== 0);
                var grey = valid ? Math.max(0, Math.min(255, Math.round(v))) : 0;
                var k = (y * SIZE + x) * 4;
                out[k] = out[k + 1] = out[k + 2] = grey;
                out[k + 3] = valid ? 255 : 0;
            }
        }
        return { data: out, width: SIZE, height: SIZE };
    }
    function decode(blob) {
        return root
            .createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
            .catch(function () {
                return root.createImageBitmap(blob);
            })
            .then(
                function (bitmap) {
                    try {
                        return toFrame(bitmap);
                    } finally {
                        if (bitmap.close) bitmap.close();
                    }
                },
                function (error) {
                    if (!root.Lerc || typeof root.Lerc.decode !== 'function') throw error;
                    return blob.arrayBuffer().then(function (buffer) {
                        return lercFrame(root.Lerc.decode(buffer));
                    });
                }
            );
    }
    function load(def, coords, signal) {
        if (signal && signal.aborted) return Promise.resolve(null);
        var controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
        var timer = controller ? setTimeout(function () { controller.abort(); }, TIMEOUT_MS) : 0;
        var init = { mode: 'cors', credentials: 'omit' };
        if (controller) {
            init.signal = controller.signal;
            if (signal && typeof signal.addEventListener === 'function')
                signal.addEventListener('abort', function () { controller.abort(); }, { once: true });
        }
        return root
            .fetch(tileUrl(def, coords.z, coords.x, coords.y), init)
            .then(function (response) {
                /* Nothing published there: an answer, not a failure. */
                if (response.status === 404) return null;
                if (!response.ok) throw new Error('LiDAR tile ' + response.status + ' (' + def.key + ')');
                return response.blob();
            })
            .then(function (blob) {
                clearTimeout(timer);
                if (!blob || (signal && signal.aborted)) return null;
                return decode(blob);
            })
            .then(
                function (frame) {
                    return frame && !isBlank(frame) ? frame : null;
                },
                function (error) {
                    clearTimeout(timer);
                    // The wait ran out (the tile is not aborted by its map).
                    if (controller && controller.signal.aborted && !(signal && signal.aborted))
                        throw new Error('LiDAR tile timeout (' + def.key + ')');
                    throw error;
                }
            );
    }
    /** The tile's pixels as published (ImageData), or null where the service
     *  has nothing. Kept for the layer's tiles on screen, so that a change of
     *  the row's settings repaints them instead of downloading them again. */
    function frame(def, coords, signal) {
        if (signal && signal.aborted) return Promise.resolve(null);
        var id = def.key + '/' + coords.z + '/' + coords.x + '/' + coords.y;
        var promise = frames.get(id);
        if (promise) {
            // Most recently asked for: the tiles on screen stay the longest.
            frames.delete(id);
            frames.set(id, promise);
            return promise;
        }
        promise = load(def, coords, signal).then(
            function (result) {
                // A tile nobody waits for any more is not kept as "nothing".
                if (result === null && signal && signal.aborted && frames.get(id) === promise) frames.delete(id);
                return result;
            },
            function (error) {
                if (frames.get(id) === promise) frames.delete(id);
                throw error;
            }
        );
        frames.set(id, promise);
        if (frames.size > MAX_FRAMES) frames.delete(frames.keys().next().value);
        return promise;
    }
    function copy(source) {
        if (typeof root.ImageData === 'function') return new root.ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
        return { data: new Uint8ClampedArray(source.data), width: source.width, height: source.height };
    }

    /* ── the coverage outline ──────────────────────────────────────────────
     * Where a layer's data actually is, derived from the tiles themselves:
     * the published extent is walked tile by tile at a low zoom (the same
     * frame() the map reads, so a tile the service answers with nothing —
     * 404 or one flat tone — counts as no data), and the boundary of the
     * tiles that have data is traced, collinear steps dropped and the ring
     * smoothed once. The services publish no footprint polygon (a MapServer
     * tile service names only its rectangular fullExtent, which BOUNDS
     * already is), so this is the finest contour they can be asked for.
     * Cached per layer; the BOUNDS rectangle when no tile answers at all.
     * Resolves to an array of closed rings ([[lon, lat], …], first point
     * repeated at the end), or null for an unknown layer. */
    var outlineCache = {};
    function lonOf(gx, z) {
        return (gx / Math.pow(2, z)) * 360 - 180;
    }
    function latOf(gy, z) {
        var n = Math.pow(2, z);
        return (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI;
    }
    function tileRange(bounds, z) {
        var n = Math.pow(2, z);
        var ty = function (lat) {
            var r = (lat * Math.PI) / 180;
            return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
        };
        return {
            x0: Math.max(0, Math.floor(((bounds[0] + 180) / 360) * n)),
            x1: Math.min(n - 1, Math.floor(((bounds[2] + 180) / 360) * n)),
            y0: Math.max(0, Math.floor(ty(bounds[3]))),
            y1: Math.min(n - 1, Math.floor(ty(bounds[1])))
        };
    }
    /* The finest zoom whose tile count over the extent stays modest. */
    function outlineZoom(def) {
        var count = function (zz) {
            var r = tileRange(def.bounds, zz);
            return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
        };
        var z = Math.max(def.minzoom || 0, 6);
        while (z < 12 && count(z + 1) <= 180) z++;
        return z;
    }
    function rectangleRing(bounds) {
        return [
            [bounds[0], bounds[1]],
            [bounds[2], bounds[1]],
            [bounds[2], bounds[3]],
            [bounds[0], bounds[3]],
            [bounds[0], bounds[1]]
        ];
    }
    /* The boundary of a set of grid cells, as lon/lat rings. */
    function traceRings(present, z) {
        var adj = new Map();
        var segKey = function (a, b) {
            return a < b ? a + '|' + b : b + '|' + a;
        };
        function addSeg(ax, ay, bx, by) {
            var ka = ax + ',' + ay,
                kb = bx + ',' + by;
            if (!adj.has(ka)) adj.set(ka, []);
            if (!adj.has(kb)) adj.set(kb, []);
            adj.get(ka).push({ x: bx, y: by, k: kb });
            adj.get(kb).push({ x: ax, y: ay, k: ka });
        }
        present.forEach(function (key) {
            var parts = key.split(','),
                x = +parts[0],
                y = +parts[1];
            if (!present.has(x + ',' + (y - 1))) addSeg(x, y, x + 1, y);
            if (!present.has(x + ',' + (y + 1))) addSeg(x, y + 1, x + 1, y + 1);
            if (!present.has(x - 1 + ',' + y)) addSeg(x, y, x, y + 1);
            if (!present.has(x + 1 + ',' + y)) addSeg(x + 1, y, x + 1, y + 1);
        });
        var used = new Set(),
            rings = [];
        adj.forEach(function (ns, startKey) {
            ns.forEach(function (first) {
                var s0 = segKey(startKey, first.k);
                if (used.has(s0)) return;
                var pts = [],
                    prevKey = null,
                    curKey = startKey,
                    cur = { x: +startKey.split(',')[0], y: +startKey.split(',')[1] },
                    guard = 0;
                while (guard++ < 100000) {
                    pts.push([cur.x, cur.y]);
                    var nextPt = null,
                        neighbors = adj.get(curKey) || [];
                    for (var i = 0; i < neighbors.length; i++) {
                        var cand = neighbors[i];
                        if (cand.k === prevKey) continue;
                        var sk = segKey(curKey, cand.k);
                        if (used.has(sk)) continue;
                        nextPt = cand;
                        used.add(sk);
                        break;
                    }
                    if (!nextPt) break;
                    prevKey = curKey;
                    curKey = nextPt.k;
                    cur = nextPt;
                    if (curKey === startKey) break;
                }
                if (pts.length >= 4) rings.push(pts);
            });
        });
        return rings
            .map(function (pts) {
                /* Collinear steps (a straight run of cells) carry no shape. */
                var clean = pts.filter(function (p, i) {
                    var a = pts[(i - 1 + pts.length) % pts.length],
                        b = p,
                        c = pts[(i + 1) % pts.length];
                    return (b[0] - a[0]) * (c[1] - b[1]) !== (b[1] - a[1]) * (c[0] - b[0]);
                });
                if (clean.length < 3) clean = pts;
                var geo = clean.map(function (p) {
                    return [lonOf(p[0], z), latOf(p[1], z)];
                });
                /* One Chaikin pass: tile corners are a staircase, the flown
                 * area is not. */
                var smooth = [];
                for (var i = 0; i < geo.length; i++) {
                    var p = geo[i],
                        q = geo[(i + 1) % geo.length];
                    smooth.push([0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]]);
                    smooth.push([0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]]);
                }
                smooth.push(smooth[0].slice());
                return smooth;
            })
            .filter(function (ring) {
                return ring.length >= 4;
            });
    }
    function outline(key) {
        var def = layer(key);
        if (!def) return Promise.resolve(null);
        var cached = outlineCache[key];
        if (cached) return cached;
        var z = outlineZoom(def),
            range = tileRange(def.bounds, z),
            cells = [],
            present = new Set();
        for (var y = range.y0; y <= range.y1; y++) for (var x = range.x0; x <= range.x1; x++) cells.push({ x: x, y: y });
        var at = 0;
        /* Through the exposed frame(), as the tile painters read it: one
         * place to stub, and the same cache. */
        var readFrame = function (coords) {
            var apiNow = root.DLLidarHillshade;
            return (apiNow && apiNow.frame ? apiNow.frame : frame)(def, coords);
        };
        var step = function () {
            var batch = cells.slice(at, at + 8);
            at += 8;
            if (!batch.length) return Promise.resolve();
            return Promise.all(
                batch.map(function (c) {
                    return readFrame({ z: z, x: c.x, y: c.y })
                        .then(function (f) {
                            if (f) present.add(c.x + ',' + c.y);
                        })
                        .catch(function () {});
                })
            ).then(step);
        };
        cached = step()
            .then(function () {
                if (!present.size) return [rectangleRing(def.bounds)];
                var rings = traceRings(present, z);
                return rings.length ? rings : [rectangleRing(def.bounds)];
            })
            .catch(function () {
                return [rectangleRing(def.bounds)];
            });
        outlineCache[key] = cached;
        return cached;
    }

    /* ── without MapLibre: the same tiles as a Leaflet overlay ───────────── */
    function leafletLayer(map, settings, keys, name) {
        var L = root.L;
        if (!L || typeof L.gridLayer !== 'function') return null;
        var pane = map.getPane('dl-viz-lidar') || map.createPane('dl-viz-lidar');
        pane.style.zIndex = '400';
        pane.style.pointerEvents = 'none';
        var group = L.layerGroup();
        var tiles = new Map(); /* canvas → { def, coords, turn, version } */
        var opacity = 1;
        var alive = true;
        function draw(canvas, entry) {
            var turn = (entry.turn = (entry.turn || 0) + 1);
            return frame(entry.def, entry.coords)
                .then(function (source) {
                    if (tiles.get(canvas) !== entry || entry.turn !== turn) return;
                    var ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!source) {
                        ctx.clearRect(0, 0, SIZE, SIZE);
                        return;
                    }
                    var before = neutralVersion(entry.def.key);
                    var tone = neutral(entry.def.key, entry.def, entry.coords, source);
                    var out = copy(source);
                    paint(out, params(settings.shade, opacity), tone, backdropOf(entry.def.key));
                    ctx.putImageData(out, 0, 0);
                    /* The tiles told the row what their flat tone is: the
                     * tiles painted before are painted again with it. */
                    if (neutralVersion(entry.def.key) !== before)
                        tiles.forEach(function (other, otherCanvas) {
                            if (other.def.key === entry.def.key && otherCanvas !== canvas) draw(otherCanvas, other);
                        });
                })
                .catch(function () {
                    /* A tile that is already on screen keeps what it shows. */
                });
        }
        (keys || []).forEach(function (key) {
            var def = layer(key);
            if (!def) return;
            var grid = L.gridLayer({
                pane: 'dl-viz-lidar',
                tileSize: SIZE,
                minZoom: 0,
                minNativeZoom: def.minzoom,
                maxNativeZoom: def.maxzoom,
                maxZoom: 20,
                keepBuffer: 1,
                updateWhenIdle: true,
                attribution: def.attribution
            });
            grid.createTile = function (coords, done) {
                var canvas = root.document.createElement('canvas');
                canvas.width = canvas.height = SIZE;
                var entry = { def: def, coords: coords, turn: 0 };
                tiles.set(canvas, entry);
                draw(canvas, entry).then(function () { done(null, canvas); });
                return canvas;
            };
            grid.on('tileunload', function (event) { tiles.delete(event.tile); });
            group.addLayer(grid);
            /* Where the layer's data is: the coverage outline, dashed over
             * the tiles once the low-zoom walk answers. */
            outline(key)
                .then(function (rings) {
                    if (!alive || !rings || typeof root.L.polyline !== 'function') return;
                    rings.forEach(function (ring) {
                        group.addLayer(
                            root.L.polyline(
                                ring.map(function (p) {
                                    return [p[1], p[0]];
                                }),
                                { color: '#ff5533', weight: 2, dashArray: '6 4', interactive: false }
                            )
                        );
                    });
                })
                .catch(function () {});
        });
        var api = {
            options: { name: name, pane: 'dl-viz-lidar', opacity: 1 },
            on: function (type, fn) {
                group.eachLayer(function (grid) { grid.on(type, fn); });
                return api;
            },
            addTo: function (target) {
                group.addTo(target);
                return api;
            },
            remove: function () {
                alive = false;
                group.clearLayers();
                tiles.clear();
                return api;
            },
            setOpacity: function (value) {
                opacity = value;
                tiles.forEach(function (entry, canvas) { draw(canvas, entry); });
                return api;
            },
            /* The light is in the tiles: nothing to turn. */
            relight: function () { return { changed: false, tiles: 0 }; }
        };
        return api;
    }

    var api = {
        VERSION: VERSION,
        KEYS: KEYS,
        NAMES: NAMES,
        BOUNDS: BOUNDS,
        SIZE: SIZE,
        layer: layer,
        tileUrl: tileUrl,
        params: params,
        lut: lut,
        paint: paint,
        isBlank: isBlank,
        frame: frame,
        neutral: neutral,
        neutralOf: neutralOf,
        backdropOf: backdropOf,
        neutralVersion: neutralVersion,
        outline: outline,
        leafletLayer: leafletLayer,
        _reset: function () {
            stats = {};
            frames.clear();
            outlineCache = {};
        }
    };
    root.DLLidarHillshade = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
