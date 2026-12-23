/* ════════════════════════════════════════════════════════════════════════
   DetectLab — Historical images: the engine behind the year bar
   ────────────────────────────────────────────────────────────────────────
   The "Historical images" checkbox of the Raster Basemap row (js/
   visualization-modes.js) switches this module on. While it is on, the bottom
   bar of the main map (js/historical-imagery-ui.js) lists the years that have
   an image at the map centre; picking one shows that image INSTEAD of the
   base satellite layer — never on top of it.

   The sources are the timeline root "Mapping agencies national catalogs" of
   Iconem's terrain-viewer (https://github.com/jo-chemla/terrain-viewer, MIT):
   IGN France, swisstopo's SWISSIMAGE and map series, Kartverket's county
   maps, and every entry of lib/national-historical.ts — one source per
   mapping agency, one layer per flight year or period (data/
   historical-imagery-catalog.js, built by tools/build-historical-imagery-
   catalog.mjs), plus the rule-based global series (Google Earth Timelapse,
   Microsoft Planetary Computer's Landsat and Sentinel-2 mosaics). DetectLab's
   own Copernicus VHR mosaics (2012 / 2018 / 2021, the layers the retired
   "Imagery year" slider used to overlay) are listed as one more European
   source. MERRA-2 is in the catalog too, but it is climate data, not imagery,
   and stays out of the bar.

   Which years exist at a place is decided the cheapest way each source
   allows, exactly as upstream does it:

     • a source whose agency publishes a flight index (NRW, Bavaria, Tyrol)
       is asked once, with a GetFeatureInfo at the centre: the flights that
       cover the point, with their real dates;
     • a gap-filled global mosaic lists every year;
     • anything else is probed: one small tile per layer at the centre,
       dropped when it is missing or one flat colour, and the same picture
       under several layers counts once (the earliest layer showing it);
     • IGN's WMTS capabilities are read once per session and a zoom-14 tile
       at the centre says which of its dated layers reach that spot;
     • swisstopo's identify service lists the editions covering the point.

   Everything is cached for the session (per tile URL / per place), a pass is
   aborted when the map moves on, and the bar fills in as the answers land.

   No request is made and no layer is created while the checkbox is off: the
   base satellite image is the only imagery on the map then.

   Ported from terrain-viewer (MIT, js/vendor/terrain-viewer-LICENSE.txt):
   lib/timeline-catalogs.ts (nationalTicks, ignTicks, swisstopoTicks,
   kartverketTicks), lib/google-timelapse.ts and lib/pc-mosaic.ts.
   ════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabHistoricalImagery = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var PANE = 'pane_sat_hist';          /* just above the base (pane_satellite, 398) */
    /* Every pane a base image can be drawn in; all of them are hidden while a
       historical image is on the map. */
    var HIDDEN_PANES = ['pane_satellite', 'offlineBase', 'dl-viz-local'];
    var EARTH = 20037508.34;             /* half the Web-Mercator world, metres */
    var WORKERS = 6;                     /* tile probes in flight */
    var DAY = 86400000;
    var MOVE_DEBOUNCE_MS = 350;
    var PUBLISH_MS = 150;
    var EVENT_TIMEOUT_MS = 30000;

    /* ── the code-defined catalogs of the group ─────────────────────────── */

    /* IGN Géoplateforme (France). */
    var IGN_WMTS = 'https://data.geopf.fr/wmts';
    var IGN_UNDATED = { CASSINI: [1756, '1756-1815'] };
    var IGN_SOURCE = {
        id: 'cat-ign', label: 'IGN France (Géoplateforme)', short: 'IGN', region: 'France',
        bbox: [-5.5, 41.2, 9.8, 51.2],
        note: 'IGN Géoplateforme: annual orthophotos since 2000, the 1950-1995 historical aerial mosaics, SPOT and Pléiades years, Cassini, État-major and the regional archives.',
        infoUrl: 'https://remonterletemps.ign.fr/', licence: 'IGN Géoplateforme (open data)', attribution: 'IGN Géoplateforme'
    };

    /* swisstopo (Switzerland): the time-travel WMTS layers take a time value
       per edition; the identify service lists the editions covering a point. */
    var CH_BBOX = [5.9, 45.8, 10.5, 47.85];
    var SWISSIMAGE_SOURCE = {
        id: 'cat-swissimage', label: 'SWISSIMAGE (swisstopo)', short: 'SWISSIMAGE', region: 'Switzerland',
        bbox: CH_BBOX, note: 'swisstopo SWISSIMAGE Zeitreise: the orthophoto mosaics flown since 1926, one per flight year at the map centre.',
        infoUrl: 'https://map.geo.admin.ch/?layers=ch.swisstopo.swissimage-product', licence: 'swisstopo free geodata (OGD)', attribution: '© swisstopo'
    };
    var SWISS_MAPS_SOURCE = {
        id: 'cat-swiss-maps', label: 'swisstopo map series (Zeitreise)', short: 'swisstopo maps', region: 'Switzerland',
        bbox: CH_BBOX, note: 'swisstopo Zeitreise: the Dufour and Siegfried editions (1844-1953) and the national map sheets since 1954.',
        infoUrl: 'https://map.geo.admin.ch/?layers=ch.swisstopo.zeitreihen', licence: 'swisstopo free geodata (OGD)', attribution: '© swisstopo'
    };

    /* Kartverket (Norway): the county maps (amtskart, 1826-1916). */
    var NO_BBOX = [4.0, 57.9, 31.2, 71.3];
    var KARTVERKET_SOURCE = {
        id: 'cat-kartverket', label: 'Kartverket (Norway)', short: 'Kartverket', region: 'Norway',
        bbox: NO_BBOX, note: 'Kartverket historical county maps (amtskart), the first regular map series of Norway, 1826-1916.',
        infoUrl: 'https://data.norge.no/en/datasets/41e7c19b-d3c0-37b1-b773-ebb1c852e19a/historiske-kart', licence: 'Kartverket open data', attribution: '© Kartverket'
    };
    var KARTVERKET_URL = 'https://wms.geonorge.no/skwms1/wms.historiskekart?service=WMS&version=1.3.0&request=GetMap&layers=amt1&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true';

    /* DetectLab's own: the Copernicus VHR mosaics of the retired "Imagery
       year" slider. Pan-European, so they are one more regional source. */
    var VHR_SOURCE = {
        id: 'dl-copernicus-vhr', label: 'Copernicus VHR mosaics (EEA)', short: 'Copernicus VHR', region: 'Europe',
        bbox: [-32, 27, 45, 72],
        note: 'Copernicus Land Monitoring Service very high resolution mosaics: 2012 (2.5 m), 2018 and 2021 (2 m).',
        infoUrl: 'https://land.copernicus.eu/', licence: 'Copernicus Land Monitoring Service',
        attribution: '&copy; European Union\'s Copernicus Land Monitoring Service information',
        layers: [
            { key: '2012', year: 2012, label: 'VHR 2012 (2.5 m)', registryId: 'sat.vhr-2012' },
            { key: '2018', year: 2018, label: 'VHR 2018 (2 m)', registryId: 'sat.vhr-2018' },
            { key: '2021', year: 2021, label: 'VHR 2021 (2 m)', registryId: 'sat.vhr-2021' }
        ]
    };

    /* Google Earth Timelapse: one VP9 WebM per tile, 512 px, 5 frames a
       second, one frame per year from 1984. The bucket layout is the viewer's
       own, not a documented endpoint, and may move. */
    var TL_ROOT = 'https://storage.googleapis.com/earthengine-timelapse/2023/earth/20230206';
    var TL_FIRST_YEAR = 1984;
    var TL_VIDEO_MAXZOOM = 12;
    var TL_FPS = 5;
    var TL_FRAME = 512;
    var TL_BUDGET_BYTES = 96 * 1024 * 1024;
    var TL_MAX_FRAMES = 48;
    var TL_POOL = 3;

    /* Microsoft Planetary Computer: a STAC search mosaicked on the fly. */
    var PC_API = 'https://planetarycomputer.microsoft.com/api/data/v1';
    var PC_CLOUD_STRICT = 10;
    var PC_CLOUD_LOOSE = 60;
    var PC_LANDSAT_START = Date.UTC(1982, 7, 22);

    /* ── small helpers ──────────────────────────────────────────────────── */

    function containsPt(b, lng, lat) {
        return !!b && lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
    }
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function isoDay(ms) { return new Date(ms).toISOString().slice(0, 10); }
    function abortError() {
        try { return new DOMException('aborted', 'AbortError'); } catch (e) { var err = new Error('aborted'); err.name = 'AbortError'; return err; }
    }
    function isAbort(e) { return !!e && e.name === 'AbortError'; }
    function areaOf(b) { return b ? Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) : 0; }
    /** Resolve on an element's event; reject on its error, on the signal, or
     *  when nothing happens at all (a decoder left in a dead state). */
    function once(el, type, signal) {
        return new Promise(function (resolve, reject) {
            var timer = null;
            function cleanup() {
                el.removeEventListener(type, onOk);
                el.removeEventListener('error', onErr);
                if (signal) signal.removeEventListener('abort', onAbort);
                if (timer) clearTimeout(timer);
            }
            function onOk() { cleanup(); resolve(); }
            function onErr() { cleanup(); reject(new Error('Timelapse video ' + type + ' failed')); }
            function onAbort() { cleanup(); reject(abortError()); }
            function onTimeout() { cleanup(); reject(new Error('Timelapse video ' + type + ' timed out')); }
            el.addEventListener(type, onOk);
            el.addEventListener('error', onErr);
            if (signal) {
                if (signal.aborted) { onAbort(); return; }
                signal.addEventListener('abort', onAbort);
            }
            timer = setTimeout(onTimeout, EVENT_TIMEOUT_MS);
        });
    }

    /** The Web-Mercator bounds of a tile as [minX, minY, maxX, maxY]. */
    function tileBbox(z, x, y) {
        var n = Math.pow(2, z);
        var size = (EARTH * 2) / n;
        var minX = -EARTH + x * size;
        var maxY = EARTH - y * size;
        return [minX, maxY - size, minX + size, maxY];
    }
    function tileX(lng, z) { return Math.floor(((lng + 180) / 360) * Math.pow(2, z)); }
    function tileY(lat, z) {
        var r = (lat * Math.PI) / 180;
        return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Math.pow(2, z));
    }

    /** The tile URL that says whether a layer has a picture at a place. */
    function natTileAt(entry, lng, lat) {
        /* A tile at zoom z covers 1/2^z of the world whatever its pixel size
           (a 512 px service is numbered like the 256 px one), so the zoom is
           the same for every layer. */
        var z = Math.min(entry.maxzoom || 18, 15);
        var x = tileX(lng, z);
        var y = tileY(lat, z);
        if (entry.type === 'wms') {
            /* The tile as drawn: a smaller image would ask for a smaller
               scale, and scale-limited WMS layers answer those blank. */
            return entry.url.replace('{bbox-epsg-3857}', tileBbox(z, x, y).join(','));
        }
        return entry.url
            .replace('{z}', String(z))
            .replace('{x}', String(x))
            .replace('{y}', String(y));
    }

    /** A 16×16 picture, summarised: null when it is missing or one flat
     *  colour, '' when it is there but its pixels cannot be read (a
     *  cross-origin picture), else a fingerprint — two layers giving the same
     *  one show the same image. */
    function readPicture(canvas) {
        var d;
        try { d = canvas.getContext('2d').getImageData(0, 0, 16, 16).data; } catch (e) { return ''; }
        /* Sums of three channels, so 0..765. */
        var lo = 765, hi = 0, opaque = 0, sum = 0;
        for (var i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 8) continue;
            opaque += 1;
            var v = d[i] + d[i + 1] + d[i + 2];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        if (opaque <= 8 || hi - lo <= 6) return null;
        for (var j = 0; j < d.length; j++) sum = (sum * 31 + d[j]) >>> 0;
        return opaque + ':' + sum;
    }

    /** A source's priority among the images of one year (lower is better):
     *  the local agency first, the global mosaics after it. */
    function rankOf(src) {
        if (src.id === 'cat-ign' || src.id === 'cat-swissimage') return 0;
        if (src.id === 'cat-swiss-maps' || src.id === 'cat-kartverket') return 1;
        if (src.id === VHR_SOURCE.id) return 2;
        if (src.kind === 'timelapse') return 10;
        if (src.id === 'cat-nat-mspc-s2') return 11;
        if (src.id === 'cat-nat-mspc-landsat') return 12;
        if (src.id === 'cat-nat-weld') return 13;
        return 0;
    }

    function create(env) {
        env = env || {};
        var win = env.window || root || {};
        var doc = env.document || win.document || null;
        var L = env.L || win.L || null;
        var catalog = env.catalog || win.DETECTLAB_HISTORICAL_IMAGERY || { sources: [] };
        var fetchFn = env.fetch || (typeof win.fetch === 'function' ? win.fetch.bind(win) : null);
        var nowFn = env.now || function () { return Date.now(); };
        function registry() { return env.registry || win.DetectLabLayers || null; }
        function getMap() { return env.map || win._dlMap || null; }
        function makeCanvas(w, h) {
            if (typeof env.canvas === 'function') return env.canvas(w, h);
            if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
            if (doc) { var c = doc.createElement('canvas'); c.width = w; c.height = h; return c; }
            throw new Error('no canvas');
        }

        var listeners = [];
        var state = {
            enabled: false,
            loading: false,
            stale: false,         /* the list still describes the previous centre */
            progress: null,       /* { done, total } sources answered */
            error: '',
            centre: null,
            entries: [],          /* every layer found at the centre, sorted */
            years: [],            /* [{ year, entries }] ascending */
            selected: null,       /* the entry on the map, null = the base */
            pending: null,        /* a year asked for before its answer landed */
            layerError: ''
        };
        var pass = null;
        var layer = null;
        var mapRef = null;
        var moveTimer = null;
        var notifyQueued = false;
        var tileErrors = 0;
        var tileLoads = 0;
        var baseParked = false;     /* the engine took the base layer off the map */

        /* ── state → listeners ──────────────────────────────────────────── */

        function getState() {
            return {
                enabled: state.enabled, loading: state.loading, stale: state.stale, progress: state.progress,
                error: state.error, centre: state.centre, entries: state.entries, years: state.years,
                selected: state.selected, pending: state.pending, layerError: state.layerError
            };
        }
        function emit() {
            if (notifyQueued) return;
            notifyQueued = true;
            Promise.resolve().then(function () {
                notifyQueued = false;
                var snapshot = getState();
                listeners.slice().forEach(function (fn) {
                    try { fn(snapshot); } catch (e) { if (win.console && win.console.error) win.console.error('[historical] a listener failed:', e); }
                });
            });
        }
        function on(fn) { if (typeof fn === 'function') listeners.push(fn); return function () { off(fn); }; }
        function off(fn) { var i = listeners.indexOf(fn); if (i !== -1) listeners.splice(i, 1); }

        /* ── entries ────────────────────────────────────────────────────── */

        function makeEntry(src, l) {
            var dateMs = l.dateMs != null ? l.dateMs : Date.UTC(l.year, 0, 1);
            var year = l.year;
            var flown = l.flown || null;
            if (flown) {
                var t = Date.parse(flown);
                if (!isNaN(t)) { dateMs = t; year = new Date(t).getUTCFullYear(); }
            }
            var when = l.when || (flown && !/^\d{4}-01-01$/.test(flown) ? flown : l.endYear ? l.year + '-' + l.endYear : String(l.year));
            return {
                id: src.id + '::' + l.key,
                source: src.id, sourceLabel: src.label, sourceShort: src.short, region: src.region,
                key: l.key, label: l.label, year: year, dateMs: dateMs, when: when, flown: flown,
                url: l.url || '', type: l.type || 'tms',
                maxzoom: l.maxzoom, minzoom: l.minzoom, tileSize: l.tileSize, bbox: l.bbox || src.bbox,
                attribution: src.attribution || (src.label + (src.licence ? ', ' + src.licence : '')),
                licence: src.licence || '', licenceUrl: src.licenceUrl || '', infoUrl: src.infoUrl || '', note: src.note || '',
                rank: rankOf(src), area: areaOf(src.bbox),
                registryId: l.registryId || null,
                collection: src.collection || null, render: src.render || null
            };
        }
        function compareEntries(a, b) {
            return (a.year - b.year) || (a.rank - b.rank) || (a.area - b.area) ||
                (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) || (a.dateMs - b.dateMs) ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        }
        function groupYears(entries) {
            var out = [];
            var current = null;
            entries.forEach(function (e) {
                if (!current || current.year !== e.year) { current = { year: e.year, entries: [] }; out.push(current); }
                current.entries.push(e);
            });
            return out;
        }
        function yearGroup(year) {
            for (var i = 0; i < state.years.length; i++) if (state.years[i].year === year) return state.years[i];
            return null;
        }
        /** The image a year chip shows first: the best source's layer nearest
         *  the middle of the year (a quarter or a month of a series). */
        function defaultIndex(group) {
            var best = group.entries[0];
            var mid = Date.UTC(group.year, 6, 1);
            var pick = 0;
            var bestDist = Infinity;
            for (var i = 0; i < group.entries.length; i++) {
                var e = group.entries[i];
                if (e.source !== best.source) break;
                var d = Math.abs(e.dateMs - mid);
                if (d < bestDist) { bestDist = d; pick = i; }
            }
            return pick;
        }

        /* ── tile probes ────────────────────────────────────────────────── */

        function decode(blob) {
            if (typeof win.createImageBitmap === 'function') return win.createImageBitmap(blob);
            return new Promise(function (resolve, reject) {
                var url = URL.createObjectURL(blob);
                var img = new Image();
                img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
                img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('image')); };
                img.src = url;
            });
        }
        /** The tile's picture through fetch: the way upstream reads it. */
        function fetchPicture(url, signal) {
            if (!fetchFn) return Promise.reject(new Error('no fetch'));
            return Promise.resolve().then(function () { return fetchFn(url, { signal: signal }); }).then(function (res) {
                if (!res.ok) return null;
                return res.blob();
            }).then(function (blob) {
                if (!blob || !blob.type || blob.type.indexOf('image/') !== 0 || blob.size < 200) return null;
                return decode(blob).then(function (bmp) {
                    var canvas = makeCanvas(16, 16);
                    canvas.getContext('2d').drawImage(bmp, 0, 0, 16, 16);
                    var read = readPicture(canvas);
                    return read === null ? null : (read === '' ? 'img:' + url : 'px:' + blob.size + ':' + read);
                });
            });
        }
        function loadImage(url, cors, signal) {
            return new Promise(function (resolve, reject) {
                var img = new Image();
                var settled = false;
                function cleanup() {
                    img.onload = img.onerror = null;
                    if (signal) signal.removeEventListener('abort', onAbort);
                }
                function onAbort() { if (settled) return; settled = true; cleanup(); reject(abortError()); }
                img.onload = function () { if (settled) return; settled = true; cleanup(); resolve(img); };
                img.onerror = function () { if (settled) return; settled = true; cleanup(); reject(new Error('image')); };
                if (signal) {
                    if (signal.aborted) { onAbort(); return; }
                    signal.addEventListener('abort', onAbort);
                }
                if (cors) img.crossOrigin = 'anonymous';
                img.src = url;
            });
        }
        /** The same tile as an <img>, for a host that sends no CORS header:
         *  a cross-origin picture still draws on the map, it just cannot be
         *  read back, so a picture found this way is never deduplicated by
         *  its content (only by its URL). */
        function imagePicture(url, signal) {
            return loadImage(url, true, signal).then(function (img) {
                var canvas = makeCanvas(16, 16);
                canvas.getContext('2d').drawImage(img, 0, 0, 16, 16);
                var read = readPicture(canvas);
                return read === null ? null : (read === '' ? 'img:' + url : 'px:img:' + read);
            }, function (e) {
                if (isAbort(e)) throw e;
                return loadImage(url, false, signal).then(function () { return 'img:' + url; }, function (e2) {
                    if (isAbort(e2)) throw e2;
                    return null;
                });
            });
        }
        var probeCache = {};
        /** null when the tile holds no picture, else a fingerprint. */
        function probeTile(url, signal) {
            if (Object.prototype.hasOwnProperty.call(probeCache, url)) return probeCache[url];
            var p;
            if (typeof env.picture === 'function') {
                p = Promise.resolve().then(function () { return env.picture(url, signal); });
            } else {
                p = fetchPicture(url, signal).catch(function (e) {
                    if (isAbort(e)) throw e;
                    return imagePicture(url, signal);
                });
            }
            probeCache[url] = p;
            p.catch(function () { if (probeCache[url] === p) delete probeCache[url]; });
            return p;
        }

        /* Probed in year order, six at a time. The same picture under several
           layers is one capture (a map sheet that did not change between
           editions, or a time-enabled WMS showing the latest flight up to the
           year asked): only the earliest layer showing it is kept. */
        function probeEntries(src, candidates, mine) {
            var byYear = candidates.slice().sort(function (a, b) { return (a.year - b.year) || (a.dateMs - b.dateMs); });
            var picture = {};
            var prefix = 0;
            function keptOf(list) {
                var firstOf = {};
                return list.filter(function (e) {
                    var f = picture[e.id];
                    if (!f || firstOf[f]) return false;
                    firstOf[f] = true;
                    return true;
                });
            }
            function flush() { mine.set(src.id, keptOf(byYear.slice(0, prefix))); }
            var queue = byYear.slice();
            function next() {
                var e = queue.shift();
                if (!e || mine.aborted()) return Promise.resolve();
                return probeTile(natTileAt(e, mine.lng, mine.lat), mine.signal).then(function (f) {
                    picture[e.id] = f || null;
                    while (prefix < byYear.length && Object.prototype.hasOwnProperty.call(picture, byYear[prefix].id)) prefix += 1;
                    flush();
                }, function () { /* aborted: the next pass asks again */ }).then(next);
            }
            var workers = [];
            for (var w = 0; w < WORKERS; w++) workers.push(next());
            return Promise.all(workers).then(function () { return keptOf(byYear); });
        }

        /* ── the agencies' flight indexes (NRW, Bavaria, Tyrol) ─────────── */

        function featureInfo(base, layers, lng, lat, signal) {
            var x = (lng * EARTH) / 180;
            var y = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * EARTH;
            var q = layers.join(',');
            var url = base + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=' + q + '&QUERY_LAYERS=' + q +
                '&CRS=EPSG:3857&BBOX=' + [x - 50, y - 50, x + 50, y + 50].join(',') +
                '&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=text/plain&FEATURE_COUNT=200';
            return Promise.resolve().then(function () { return fetchFn(url, { signal: signal }); }).then(function (res) {
                if (!res.ok) throw new Error('GetFeatureInfo ' + res.status);
                return res.text();
            }).then(function (text) {
                /* "Layer 'name'" blocks … */
                var out = {};
                var m;
                var blocks = /Layer '([^']+)'([\s\S]*?)(?=Layer '|$)/g;
                while ((m = blocks.exec(text))) out[m[1]] = m[2];
                /* … or, from an ArcGIS server, "@layer header; values;" on one line. */
                var lines = /@(\S+)\s+([^@]*)/g;
                while ((m = lines.exec(text))) out[m[1]] = m[2];
                return out;
            });
        }
        function isoOf(d) {
            var m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(d);
            return m ? m[3] + '-' + m[2] + '-' + m[1] : d;
        }
        function flightDates(fi, lng, lat, signal) {
            return featureInfo(fi.base, fi.layers, lng, lat, signal).then(function (info) {
                var out = {};
                var m;
                if (fi.kind === 'nrw') {
                    var re = /Bildflugdatum = '(\d{4})-(\d{2})-(\d{2})'/g;
                    var text = info[fi.layers[0]] || '';
                    while ((m = re.exec(text))) {
                        var key = 'nw_hist_dop_' + m[1];
                        (out[key] = out[key] || []).push(m[1] + '-' + m[2] + '-' + m[3]);
                    }
                } else if (fi.kind === 'bayern') {
                    Object.keys(info).forEach(function (name) {
                        var d = /ua = '([^']+)'/.exec(info[name]);
                        if (d) out[name.replace(/_info$/, '')] = [isoOf(d[1])];
                    });
                } else if (fi.kind === 'tirol') {
                    Object.keys(info).forEach(function (name) {
                        var row = info[name];
                        var y = /;(1[89]\d\d|20\d\d)(?:-\d{4})?;/.exec(row);
                        if (!y) y = /\b(1[89]\d\d|20\d\d)\b/.exec(row.split(' ').slice(1).join(' '));
                        if (y) out[name.replace(/^Flugjahr_/, 'Image_')] = [y[1] + '-01-01'];
                    });
                }
                return out;
            });
        }

        /* ── one source at the centre ───────────────────────────────────── */

        function staticLayers(src) {
            return (src.layers || []).map(function (row) {
                return {
                    key: row[0], year: row[1], endYear: row[2] || undefined, label: row[3],
                    url: (src.pre || '') + row[4] + (src.suf || ''),
                    type: row[5] ? 'wms' : 'tms',
                    maxzoom: row[6] || undefined, minzoom: row[7] || undefined, tileSize: row[8] || undefined,
                    bbox: row[9] || undefined
                };
            });
        }
        function runStatic(src, mine) {
            var layers = src.layers && src.layers.length && Array.isArray(src.layers[0]) ? staticLayers(src) : (src.layers || []);
            var cands = layers.filter(function (l) { return !l.bbox || containsPt(l.bbox, mine.lng, mine.lat); });
            if (!cands.length) return Promise.resolve([]);
            var candidates = cands.map(function (l) { return makeEntry(src, l); });
            if (src.fi && fetchFn) {
                /* The flight index is the answer when it answers at all: a
                   layer it does not list was not flown here. */
                return flightDates(src.fi, mine.lng, mine.lat, mine.signal).then(function (dates) {
                    return cands.filter(function (l) { return dates[l.key] && dates[l.key].length; }).map(function (l) {
                        var copy = {};
                        Object.keys(l).forEach(function (k) { copy[k] = l[k]; });
                        copy.flown = dates[l.key][0];
                        return makeEntry(src, copy);
                    });
                }, function (e) {
                    if (isAbort(e) || mine.aborted()) return [];
                    return probeEntries(src, candidates, mine);
                });
            }
            if (src.complete) return Promise.resolve(candidates);
            return probeEntries(src, candidates, mine);
        }

        function runTimelapse(src) {
            var out = [];
            for (var y = src.firstYear; y <= src.lastYear; y++) {
                out.push(makeEntry(src, {
                    key: 'gtl-' + y, year: y, label: 'Timelapse ' + y,
                    url: 'gtimelapse://{z}/{x}/{y}?year=' + y, type: 'timelapse', maxzoom: src.maxzoom
                }));
            }
            return Promise.resolve(out);
        }
        function runPc(src) {
            var now = nowFn();
            var quarter = src.granularity === 'quarter';
            var steps = quarter ? 4 : 12;
            var name = /sentinel/i.test(src.collection) ? 'Sentinel-2' : 'Landsat';
            var prefix = quarter ? 'ls-' : 's2-';
            var out = [];
            for (var y = src.startYear; ; y++) {
                for (var i = 0; i < steps; i++) {
                    var fromMs = quarter ? Date.UTC(y, i * 3, 1) : Date.UTC(y, i, 1);
                    var toMs = quarter ? Date.UTC(y, i * 3 + 3, 0) : Date.UTC(y, i + 1, 0);
                    if (fromMs > now) return Promise.resolve(out);
                    if (src.collection === 'landsat-c2-l2' && toMs < PC_LANDSAT_START) continue;
                    var label = quarter ? y + ' Q' + (i + 1) : y + '-' + pad2(i + 1);
                    out.push(makeEntry(src, {
                        key: prefix + label.replace(' ', ''), year: y, dateMs: fromMs + (quarter ? 4 : 5) * DAY,
                        label: name + ' ' + label,
                        url: 'pcmosaic://' + src.collection + '/{z}/{x}/{y}?from=' + isoDay(fromMs) + '&to=' + isoDay(toMs),
                        type: 'pc', minzoom: src.minzoom, maxzoom: src.maxzoom
                    }));
                }
            }
        }

        /* IGN: the capabilities list every dated layer (read once per session,
           ~250 KB gzipped); a layer must cover the centre, and the yearly
           orthophotos span France but each year flies a third of the
           departments, so one zoom-14 tile at the centre is asked for. */
        var ignIndex = null;
        function textOf(el, tag) {
            var found = el.getElementsByTagName(tag)[0];
            return found && found.textContent != null ? found.textContent : '';
        }
        function loadIgnIndex() {
            if (ignIndex) return ignIndex;
            ignIndex = Promise.resolve().then(function () {
                return fetchFn(IGN_WMTS + '?SERVICE=WMTS&REQUEST=GetCapabilities');
            }).then(function (res) {
                if (!res.ok) throw new Error('IGN ' + res.status);
                return res.text();
            }).then(function (text) {
                var Parser = env.DOMParser || win.DOMParser;
                var xml = new Parser().parseFromString(text, 'application/xml');
                var out = [];
                var now = new Date(nowFn()).getUTCFullYear();
                var layers = xml.getElementsByTagName('Layer');
                for (var i = 0; i < layers.length; i++) {
                    var el = layers[i];
                    var id = textOf(el, 'ows:Identifier');
                    /* Imagery and historical maps only: no infrared, admin, cadastre, topo. */
                    if (!/^(ORTHOIMAGERY\.ORTHO|orthophoto_|POC_ORTHOS|GEOGRAPHICALGRIDSYSTEMS\.)|CASSINI/.test(id) ||
                        /IRC|PLANIGN|\.MAPS$|MAPS\.(BDUNI|OVERVIEW)|SCAN-EXPRESS|SCAN(25|100|OACI|REG)/i.test(id)) continue;
                    var title = textOf(el, 'ows:Title') || id;
                    var m = /\b(1[5-9]\d\d|20\d\d)(?:\s*[-–]\s*(1[5-9]\d\d|20\d\d))?/.exec(title + ' ' + id);
                    var undated = null;
                    Object.keys(IGN_UNDATED).forEach(function (k) { if (id.indexOf(k) !== -1) undated = IGN_UNDATED[k]; });
                    var year = m ? Number(m[1]) : (undated ? undated[0] : 0);
                    if (!year || year > now) continue;
                    var span = m ? (m[2] ? m[1] + '-' + m[2] : m[1]) : undated[1];
                    var lo = textOf(el, 'ows:LowerCorner').split(/\s+/).map(Number);
                    var hi = textOf(el, 'ows:UpperCorner').split(/\s+/).map(Number);
                    if (!lo.length || !hi.length || isNaN(lo[0]) || isNaN(hi[0])) continue;
                    var tms = textOf(el, 'TileMatrixSet') || 'PM';
                    var z = /_(\d+)_(\d+)$/.exec(tms);
                    var styleEl = el.getElementsByTagName('Style')[0];
                    var style = styleEl ? (textOf(styleEl, 'ows:Identifier') || 'normal') : 'normal';
                    out.push({
                        id: id, title: title, year: year, span: span, bbox: [lo[0], lo[1], hi[0], hi[1]],
                        format: textOf(el, 'Format') || 'image/jpeg', style: style, tms: tms,
                        minzoom: z ? Number(z[1]) : 0, maxzoom: z ? Number(z[2]) : 19
                    });
                }
                return out;
            }).catch(function (e) { ignIndex = null; throw e; });
            return ignIndex;
        }
        function ignTileUrl(l) {
            return IGN_WMTS + '?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=' + encodeURIComponent(l.id) +
                '&STYLE=' + encodeURIComponent(l.style) + '&FORMAT=' + encodeURIComponent(l.format) +
                '&TILEMATRIXSET=' + encodeURIComponent(l.tms) + '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
        }
        function ignEntry(l) {
            return makeEntry(IGN_SOURCE, {
                key: l.id, year: l.year, label: l.title, when: l.span, url: ignTileUrl(l),
                type: 'tms', minzoom: l.minzoom, maxzoom: l.maxzoom, bbox: l.bbox
            });
        }
        function runIgn(mine) {
            if (!fetchFn) return Promise.resolve([]);
            return loadIgnIndex().then(function (index) {
                var cx = mine.lng, cy = mine.lat;
                var candidates = index.filter(function (l) { return containsPt(l.bbox, cx, cy); });
                var z = 14, tx = tileX(cx, z), ty = tileY(cy, z);
                var covered = {};
                function flush() {
                    mine.set(IGN_SOURCE.id, candidates.filter(function (l) { return covered[l.id]; }).map(ignEntry));
                }
                var queue = candidates.slice();
                function next() {
                    var l = queue.shift();
                    if (!l || mine.aborted()) return Promise.resolve();
                    if (z < l.minzoom || z > l.maxzoom) { covered[l.id] = true; flush(); return next(); }
                    var url = ignTileUrl(l).replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty));
                    return probeTile(url, mine.signal).then(function (f) {
                        covered[l.id] = !!f;
                        flush();
                    }, function () { /* aborted */ }).then(next);
                }
                var workers = [];
                for (var w = 0; w < WORKERS; w++) workers.push(next());
                return Promise.all(workers).then(function () {
                    return candidates.filter(function (l) { return covered[l.id]; }).map(ignEntry);
                });
            }, function (e) { if (isAbort(e)) return []; throw e; });
        }

        /* swisstopo: the editions covering the point, one tick per edition,
           drawn at the first time value that shows it. */
        function runSwisstopo(id, mine) {
            if (!fetchFn || !containsPt(CH_BBOX, mine.lng, mine.lat)) return Promise.resolve([]);
            var isImage = id === 'cat-swissimage';
            var src = isImage ? SWISSIMAGE_SOURCE : SWISS_MAPS_SOURCE;
            var layerName = isImage ? 'ch.swisstopo.swissimage-product.metadata' : 'ch.swisstopo.zeitreihen';
            function identify(timeInstant) {
                var url = 'https://api3.geo.admin.ch/rest/services/all/MapServer/identify?layers=all:' + layerName +
                    '&geometry=' + mine.lng.toFixed(5) + ',' + mine.lat.toFixed(5) +
                    '&geometryType=esriGeometryPoint&sr=4326&returnGeometry=false&tolerance=0&limit=500' +
                    (timeInstant ? '&timeInstant=' + timeInstant : '');
                return Promise.resolve().then(function () { return fetchFn(url, { signal: mine.signal }); }).then(function (res) {
                    if (!res.ok) throw new Error('swisstopo ' + res.status);
                    return res.json();
                }).then(function (json) { return (json && json.results) || []; });
            }
            /* Without a time the map series answers from 1954 on only: the
               Dufour and Siegfried editions (1844-1953) are asked for every
               sixth year, one after the other (a burst of parallel calls is
               queued server-side). */
            var eras = isImage ? [] : Array.from({ length: 19 }, function (_, i) { return 1845 + i * 6; });
            var results = [];
            function build() {
                /* Several time values show the same edition (a sheet stays
                   current for years; a flight year feeds several yearly
                   mosaics): one entry per edition. */
                var editions = {};
                results.forEach(function (r) {
                    var p = r.properties || r.attributes || {};
                    var edition = Number(isImage ? p.flightyear : (p.release_year || p.years));
                    var time = Number(isImage ? p.bgdi_flugjahr : p.years);
                    if (!edition || !time) return;
                    var e = editions[edition] || { time: time, props: p, products: {} };
                    if (time < e.time) { e.time = time; e.props = p; }
                    if (p.produkt) {
                        var product = String(p.produkt).replace(/^lk/i, 'LK ').replace(/^ta/i, 'Siegfried 1:').replace(/^tk/i, 'Dufour 1:').replace(/1:(\d+)$/, function (_m, n) { return "1:" + n + "'000"; });
                        e.products[product] = true;
                    }
                    editions[edition] = e;
                });
                var out = [];
                Object.keys(editions).forEach(function (yearKey) {
                    var year = Number(yearKey);
                    var e = editions[yearKey];
                    var p = e.props;
                    if (isImage) {
                        out.push(makeEntry(src, {
                            key: String(year), year: year, label: 'SWISSIMAGE ' + year + (p.colormode ? ' · ' + p.colormode : '') + (p.gsd ? ' · ' + p.gsd : ''),
                            when: 'flown ' + year,
                            url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage-product/default/' + e.time + '/3857/{z}/{x}/{y}.jpeg',
                            type: 'tms', maxzoom: 20
                        }));
                    } else {
                        var series = Object.keys(e.products).sort().join(' / ');
                        out.push(makeEntry(src, {
                            key: String(year), year: year, label: (series || 'Map series') + (p.kbbez ? ' · ' + p.kbbez : ''),
                            when: 'edition ' + year,
                            url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.zeitreihen/default/' + e.time + '1231/3857/{z}/{x}/{y}.png',
                            type: 'tms', maxzoom: 18
                        }));
                    }
                });
                return out;
            }
            return identify().then(function (first) {
                results = results.concat(first);
                mine.set(id, build());
                return eras.reduce(function (chain, y) {
                    return chain.then(function () {
                        if (mine.aborted()) return;
                        return identify(y).catch(function () { return []; }).then(function (more) {
                            results = results.concat(more);
                            mine.set(id, build());
                        });
                    });
                }, Promise.resolve());
            }).then(function () { return build(); }, function (e) { if (isAbort(e) || mine.aborted()) return []; throw e; });
        }

        function runKartverket(mine) {
            if (!containsPt(NO_BBOX, mine.lng, mine.lat)) return Promise.resolve([]);
            return Promise.resolve([makeEntry(KARTVERKET_SOURCE, {
                key: 'amt1', year: 1826, endYear: 1916, label: 'Amtskart (county maps)', url: KARTVERKET_URL, type: 'wms'
            })]);
        }

        function runVhr(mine) {
            var DL = registry();
            if (!DL || typeof DL.get !== 'function' || !containsPt(VHR_SOURCE.bbox, mine.lng, mine.lat)) return Promise.resolve([]);
            var candidates = [];
            VHR_SOURCE.layers.forEach(function (l) {
                var def = DL.get(l.registryId);
                if (!def) return;
                var url = DL.url2d(l.registryId) + '?SERVICE=WMS&REQUEST=GetMap&LAYERS=' + encodeURIComponent(def.layer || def.layers) +
                    '&STYLES=&FORMAT=' + encodeURIComponent(def.format || 'image/jpeg') + '&TRANSPARENT=FALSE&VERSION=' +
                    (def.version || '1.1.1') + '&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}';
                candidates.push(makeEntry(VHR_SOURCE, {
                    key: l.key, year: l.year, label: l.label, url: url, type: 'wms', maxzoom: def.maxNativeZoom || 17, registryId: l.registryId
                }));
            });
            if (!candidates.length) return Promise.resolve([]);
            return probeEntries(VHR_SOURCE, candidates, mine);
        }

        function runSource(src, mine) {
            if (mine.aborted()) return Promise.resolve([]);
            try {
                if (src.kind === 'timelapse') return runTimelapse(src);
                if (src.kind === 'pc') return runPc(src);
                if (src.id === IGN_SOURCE.id) return runIgn(mine);
                if (src.id === SWISSIMAGE_SOURCE.id) return runSwisstopo(SWISSIMAGE_SOURCE.id, mine);
                if (src.id === SWISS_MAPS_SOURCE.id) return runSwisstopo(SWISS_MAPS_SOURCE.id, mine);
                if (src.id === KARTVERKET_SOURCE.id) return runKartverket(mine);
                if (src.id === VHR_SOURCE.id) return runVhr(mine);
                return runStatic(src, mine);
            } catch (e) {
                return Promise.reject(e);
            }
        }

        /* ── a pass: everything that covers the centre ──────────────────── */

        function activeSources(lat, lng) {
            var out = [];
            (catalog.sources || []).forEach(function (src) {
                /* MERRA-2 is a reanalysis (temperature, wind, dust…): not an image. */
                if (src.kind === 'merra2') return;
                if (containsPt(src.bbox, lng, lat)) out.push(src);
            });
            [IGN_SOURCE, SWISSIMAGE_SOURCE, SWISS_MAPS_SOURCE, KARTVERKET_SOURCE, VHR_SOURCE].forEach(function (src) {
                if (containsPt(src.bbox, lng, lat)) out.push(src);
            });
            return out;
        }
        function replaceList(mine) {
            var all = [];
            Object.keys(mine.bySource).forEach(function (id) { all = all.concat(mine.bySource[id]); });
            all.sort(compareEntries);
            state.entries = all;
            state.years = groupYears(all);
        }
        function publish(mine) {
            if (pass !== mine) return;
            /* A pass over a list that is already on the bar (the map moved)
               replaces it once, at the end: no flicker while it is rebuilt.
               The first pass has nothing to lose and fills in as it goes. */
            if (mine.fresh || !state.loading) {
                replaceList(mine);
                applyPending();
                emit();
            }
        }
        function startPass(lat, lng) {
            if (pass) { try { if (pass.controller) pass.controller.abort(); } catch (e) { /* already gone */ } }
            var controller = typeof AbortController === 'function' ? new AbortController() : null;
            var mine = {
                controller: controller, signal: controller ? controller.signal : undefined,
                lat: lat, lng: lng, bySource: {}, done: 0, total: 0, timer: null, dirty: false,
                fresh: !state.years.length,
                aborted: function () { return pass !== mine || !!(mine.signal && mine.signal.aborted); },
                set: function (id, list) {
                    if (pass !== mine) return;
                    mine.bySource[id] = list;
                    mine.dirty = true;
                    if (!mine.timer) {
                        mine.timer = setTimeout(function () {
                            mine.timer = null;
                            if (mine.dirty) { mine.dirty = false; publish(mine); }
                        }, PUBLISH_MS);
                    }
                }
            };
            pass = mine;
            state.loading = true;
            state.stale = !mine.fresh;
            state.error = '';
            state.centre = { lat: lat, lng: lng };
            var sources = activeSources(lat, lng);
            mine.total = sources.length;
            state.progress = { done: 0, total: sources.length };
            emit();
            return Promise.all(sources.map(function (src) {
                return runSource(src, mine).then(function (list) {
                    mine.set(src.id, list || []);
                }, function (e) {
                    mine.set(src.id, []);
                    if (!isAbort(e) && win.console && win.console.warn) win.console.warn('[historical] ' + src.id + ' could not be read:', e);
                }).then(function () {
                    mine.done += 1;
                    if (pass === mine) { state.progress = { done: mine.done, total: mine.total }; emit(); }
                });
            })).then(function () { finishPass(mine); });
        }
        function finishPass(mine) {
            if (pass !== mine) return;
            if (mine.timer) { clearTimeout(mine.timer); mine.timer = null; }
            mine.dirty = false;
            state.loading = false;
            state.stale = false;
            publish(mine);
            /* The image on the map belongs to the place it was picked at: when
               the map has moved somewhere it does not cover, the base comes back. */
            var selected = state.selected;
            if (selected) {
                var still = null;
                for (var i = 0; i < state.entries.length; i++) if (state.entries[i].id === selected.id) { still = state.entries[i]; break; }
                if (still) state.selected = still;
                else select(null);
            }
            if (state.pending) { state.pending = null; state.layerError = 'missing'; }
            emit();
        }
        function refresh() {
            var map = watchMap();
            if (!map) { state.error = 'map'; emit(); return Promise.resolve(); }
            var c = map.getCenter();
            return startPass(c.lat, c.lng);
        }

        /* ── the map ────────────────────────────────────────────────────── */

        function ensurePane(map) {
            if (!map.getPane(PANE)) {
                map.createPane(PANE);
                var pane = map.getPane(PANE);
                pane.style.zIndex = '400';
                pane.style.pointerEvents = 'none';
            }
            return PANE;
        }
        function onMoveEnd() {
            if (!state.enabled) return;
            if (moveTimer) clearTimeout(moveTimer);
            moveTimer = setTimeout(function () { moveTimer = null; if (state.enabled) refresh(); }, MOVE_DEBOUNCE_MS);
        }
        /* One satellite image at a time: a base layer that arrives while a
           historical image is shown (a basemap the user picked, the offline
           module putting the online layer back) is that choice taking over —
           the present comes back instead of a second image under the old one. */
        function onLayerAdd(e) {
            var added = e && e.layer;
            if (!layer || !added || added === layer) return;
            if (!added.options || HIDDEN_PANES.indexOf(added.options.pane) === -1) return;
            Promise.resolve().then(function () { if (layer) select(null); });
        }
        function watchMap() {
            var map = getMap();
            if (!map || map === mapRef) return map;
            mapRef = map;
            map.on('moveend', onMoveEnd);
            map.on('layeradd', onLayerAdd);
            return map;
        }
        function parkBase() {
            var map = getMap();
            if (!map) return false;
            /* The base layer itself comes off the map, so it stops asking for
               tiles and the 3D mirror stops carrying it. */
            var base = win._satLayer;
            var parked = false;
            if (base && map.hasLayer(base)) { map.removeLayer(base); parked = true; }
            /* Remembered across images: switching from one year to another
               parks a base that is already off the map. */
            if (parked) baseParked = true;
            /* Anything else that draws a base image — the offline module's
               cached satellite tiles, a local XYZ folder — keeps its place in
               the layer tree and is only hidden, pane and all, so nothing it
               does meanwhile can leave a stale layer behind. */
            HIDDEN_PANES.forEach(function (name) {
                var pane = map.getPane ? map.getPane(name) : null;
                if (!pane || !pane.style || pane.style.display === 'none') return;
                pane.style.display = 'none';
                pane._dlHistHidden = true;
            });
            if (typeof map.eachLayer === 'function') {
                map.eachLayer(function (other) {
                    if (!other || other === layer || !other.options) return;
                    if (HIDDEN_PANES.indexOf(other.options.pane) === -1) return;
                    if (other._dl3dSkip) return;
                    other._dl3dSkip = true;         /* not mirrored while hidden */
                    other._dlHistSkipped = true;
                });
            }
            return parked;
        }
        function restoreBase() {
            var map = getMap();
            if (!map) return;
            HIDDEN_PANES.forEach(function (name) {
                var pane = map.getPane ? map.getPane(name) : null;
                if (!pane || !pane._dlHistHidden) return;
                pane.style.display = '';
                pane._dlHistHidden = false;
            });
            if (typeof map.eachLayer === 'function') {
                map.eachLayer(function (other) {
                    if (!other || !other._dlHistSkipped) return;
                    other._dl3dSkip = false;
                    other._dlHistSkipped = false;
                });
            }
            /* Only what the engine parked comes back. A base that was already
               off the map stays off: the offline module's cached tiles or a
               local folder had replaced it, and putting the online image back
               underneath would be a second satellite image over theirs. */
            if (!baseParked) return;
            baseParked = false;
            var base = win._satLayer;
            if (!base || map.hasLayer(base)) return;
            if (typeof win.getArcgisBasemap === 'function' && win.getArcgisBasemap() === 'none') return;
            base.addTo(map);
        }
        /* The 3D view mirrors the 2D map's layers: tell it at once. */
        function sync3D() {
            var viewer = win.DetectLabMap3D;
            try {
                if (viewer && typeof viewer.syncLayers === 'function' && viewer.isOpen && viewer.isOpen()) viewer.syncLayers();
            } catch (e) { /* the deck's own poll picks it up */ }
        }

        /* ── layers ─────────────────────────────────────────────────────── */

        var classes = null;
        function layerClasses() {
            if (classes) return classes;
            if (!L || !L.TileLayer || !L.GridLayer) return null;

            /* A WMS GetMap / ArcGIS export template: the tile's own bbox in
               EPSG:3857 replaces {bbox-epsg-3857}. Same maths as
               L.TileLayer.WMS, so the 3D mirror can ask for any tile. */
            function BboxTileLayer(url, options) { L.TileLayer.call(this, url, options); }
            BboxTileLayer.prototype = Object.create(L.TileLayer.prototype);
            BboxTileLayer.prototype.onAdd = function (map) {
                this._crs = map.options.crs;
                L.TileLayer.prototype.onAdd.call(this, map);
            };
            BboxTileLayer.prototype.getTileUrl = function (coords) {
                var nwSe = this._tileCoordsToNwSe(coords);
                var crs = this._crs || L.CRS.EPSG3857;
                var nw = crs.project(nwSe[0]);
                var se = crs.project(nwSe[1]);
                var bbox = [Math.min(nw.x, se.x), Math.min(nw.y, se.y), Math.max(nw.x, se.x), Math.max(nw.y, se.y)].join(',');
                return this._url.replace('{bbox-epsg-3857}', bbox);
            };

            /* A canvas tile a job fills in when its picture is ready. */
            function canvasTile(self, coords, done, fill) {
                var size = self.getTileSize();
                var tile = doc.createElement('canvas');
                tile.width = size.x;
                tile.height = size.y;
                var key = coords.z + '/' + coords.x + '/' + coords.y;
                var job = { cancelled: false, controller: typeof AbortController === 'function' ? new AbortController() : null };
                self._dlJobs[key] = job;
                Promise.resolve().then(function () { return fill(coords, size, job, self); }).then(function (picture) {
                    if (job.cancelled) return;
                    if (picture) {
                        try { tile.getContext('2d').drawImage(picture, 0, 0, size.x, size.y); } catch (e) { /* a blank tile */ }
                    }
                    done(null, tile);
                }, function (error) {
                    if (job.cancelled) return;
                    done(error, tile);
                });
                return tile;
            }
            function jobLayer(fill) {
                return L.GridLayer.extend({
                    createTile: function (coords, done) { return canvasTile(this, coords, done, fill); },
                    onAdd: function (map) {
                        this._dlJobs = Object.create(null);
                        this.on('tileunload', function (event) {
                            var c = event && event.coords;
                            if (!c) return;
                            var key = c.z + '/' + c.x + '/' + c.y;
                            var job = this._dlJobs[key];
                            if (!job) return;
                            job.cancelled = true;
                            if (job.controller) { try { job.controller.abort(); } catch (e) { /* already gone */ } }
                            delete this._dlJobs[key];
                        }, this);
                        L.GridLayer.prototype.onAdd.call(this, map);
                    }
                });
            }

            /* Google Earth Timelapse: a 256 px tile at zoom z is one quadrant
               of the 512 px video frame at zoom z - 1 (the zoom-0 tile is the
               zoom-0 frame halved; deeper zooms read the zoom-12 frame). */
            var TimelapseLayer = jobLayer(function (coords, size, job, owner) {
                var z = coords.z, x = coords.x, y = coords.y;
                var vz = z === 0 ? 0 : Math.min(z - 1, TL_VIDEO_MAXZOOM);
                var shift = z - vz;
                var vx = x >> shift, vy = y >> shift;
                var span = TL_FRAME >> shift;
                var sx = (x - (vx << shift)) * span;
                var sy = (y - (vy << shift)) * span;
                var signal = job.controller ? job.controller.signal : undefined;
                return tlFetchVideo(vz, vx, vy, signal).then(function (video) {
                    if (!video) throw new Error('Google Earth Timelapse has no tile at ' + vz + '/' + vx + '/' + vy);
                    var key = vz + '/' + vx + '/' + vy;
                    return tlFrameOf(key, video, owner.year, signal).catch(function (e) {
                        /* The decode runs on the signal of the tile that asked
                           first: when that tile was cancelled and this one was
                           not, decode again on this signal. */
                        if (signal && signal.aborted) throw e;
                        return tlFrameOf(key, video, owner.year, signal);
                    });
                }).then(function (frame) {
                    var out = doc.createElement('canvas');
                    out.width = size.x;
                    out.height = size.y;
                    var ctx = out.getContext('2d');
                    ctx.imageSmoothingEnabled = shift !== 1;
                    ctx.drawImage(frame, sx, sy, span, span, 0, 0, size.x, size.y);
                    return out;
                });
            });

            /* Planetary Computer: the window's search is registered once, then
               the tile is read as PNG bytes (null where no scene covers it). */
            var PcMosaicLayer = jobLayer(function (coords, size, job, owner) {
                var url = owner.url
                    .replace('{z}', String(coords.z))
                    .replace('{x}', String(coords.x))
                    .replace('{y}', String(coords.y));
                return pcTile(url, job.controller ? job.controller.signal : undefined).then(function (bytes) {
                    if (!bytes) return null;
                    var blob = new Blob([bytes], { type: 'image/png' });
                    return decode(blob);
                });
            });

            classes = { BboxTileLayer: BboxTileLayer, TimelapseLayer: TimelapseLayer, PcMosaicLayer: PcMosaicLayer };
            return classes;
        }

        /** The extent a layer is asked for, so a regional service is never
         *  asked for the whole world. */
        function boundsOf(entry) {
            var b = entry.bbox;
            if (!b || !L || typeof L.latLngBounds !== 'function') return null;
            try { return L.latLngBounds([[b[1], b[0]], [b[3], b[2]]]); } catch (e) { return null; }
        }

        /* The Copernicus VHR layers are the registry's own (the 3D view reads
           them through the same-origin proxy): one Leaflet layer per year,
           kept in window._satHistPeriods. */
        function vhrLayer(entry) {
            var DL = registry();
            if (!DL || !L || !L.tileLayer || !L.tileLayer.wms) return null;
            var periods = win._satHistPeriods = win._satHistPeriods || {};
            if (!periods[entry.key]) {
                var extra = { pane: PANE, maxNativeZoom: entry.maxzoom || 17, transparent: false };
                var extent = boundsOf(entry);
                if (extent) extra.bounds = extent;
                periods[entry.key] = L.tileLayer.wms(DL.url2d(entry.registryId), DL.wms2dOptions(entry.registryId, extra));
            }
            return periods[entry.key];
        }

        /* Out-of-range zooms composite at the map zoom (registry helper):
         * Leaflet's native level scaling mints 4^gap tiles and froze the
         * tab when a deep-native source was enabled from a far zoom-out. */
        function patchNativeRange(layer, loaderKind) {
            var DL = registry();
            if (DL && DL.patchHistoricalTileLayer) {
                try { DL.patchHistoricalTileLayer(layer, loaderKind); } catch (err) { /* keep Leaflet's own rendering */ }
            }
        }

        function buildLayer(entry) {
            var map = getMap();
            if (!map || !L) return null;
            ensurePane(map);
            if (entry.registryId) return vhrLayer(entry);
            var C = layerClasses();
            if (!C) return null;
            /* No minZoom / maxZoom: the layer must never narrow the map's own
               zoom range — it overzooms its deepest tiles instead. */
            var options = { pane: PANE, opacity: 1, maxNativeZoom: entry.maxzoom || 20, keepBuffer: 2, attribution: entry.attribution };
            if (entry.minzoom) options.minNativeZoom = entry.minzoom;
            if (entry.tileSize) options.tileSize = entry.tileSize;
            var extent = boundsOf(entry);
            if (extent) options.bounds = extent;
            if (entry.type === 'tms') {
                var tmsLayer = L.tileLayer(entry.url, options);
                patchNativeRange(tmsLayer);
                return tmsLayer;
            }
            if (entry.type === 'wms') {
                var wmsLayer = new C.BboxTileLayer(entry.url, options);
                patchNativeRange(wmsLayer, 'getTileUrl');
                return wmsLayer;
            }
            if (entry.type === 'timelapse') {
                var tl = new C.TimelapseLayer(options);
                tl.year = Number(entry.key.replace(/^gtl-/, ''));
                tl._dl3dSkip = true;        /* the deck cannot read a video frame as a tile URL */
                return tl;
            }
            if (entry.type === 'pc') {
                var pc = new C.PcMosaicLayer(options);
                pc.url = entry.url;
                pc._dl3dSkip = true;
                return pc;
            }
            return null;
        }

        function onTileError() {
            tileErrors += 1;
            if (tileErrors >= 4 && !tileLoads && !state.layerError) { state.layerError = 'load'; emit(); }
        }
        function onTileLoad() {
            tileLoads += 1;
            if (state.layerError === 'load') { state.layerError = ''; emit(); }
        }
        function clearLayer() {
            var map = getMap();
            if (layer) {
                layer.off('tileerror', onTileError);
                layer.off('tileload', onTileLoad);
                if (map && map.hasLayer(layer)) map.removeLayer(layer);
            }
            layer = null;
        }

        /** Show an entry's image instead of the base (null = the present). */
        function select(entry) {
            var map = watchMap();
            if (!map) return false;
            if (!entry) {
                clearLayer();
                restoreBase();
                state.selected = null;
                state.layerError = '';
                afterChange();
                return true;
            }
            var next = buildLayer(entry);
            if (!next) return false;
            clearLayer();
            parkBase();
            layer = next;
            tileErrors = 0;
            tileLoads = 0;
            layer.on('tileerror', onTileError);
            layer.on('tileload', onTileLoad);
            layer.addTo(map);
            state.selected = entry;
            state.layerError = '';
            afterChange();
            return true;
        }
        function afterChange() {
            emit();
            sync3D();
        }
        function applyPending() {
            var pending = state.pending;
            if (!pending) return;
            var group = yearGroup(pending.year);
            if (!group) return;
            state.pending = null;
            selectYear(pending.year, pending.index);
        }
        function selectYear(year, index) {
            if (!state.enabled) return false;
            year = Number(year);
            var group = yearGroup(year);
            if (!group) {
                /* Asked for before the pass that would list it has answered. */
                state.pending = { year: year, index: index == null ? null : index };
                emit();
                return false;
            }
            state.pending = null;
            var i = index == null ? defaultIndex(group) : Math.max(0, Math.min(group.entries.length - 1, Math.round(index)));
            return select(group.entries[i]);
        }
        function selectEntry(id) {
            for (var i = 0; i < state.entries.length; i++) if (state.entries[i].id === id) return select(state.entries[i]);
            return false;
        }
        function selectPresent() { state.pending = null; return select(null); }
        /** The next / previous image of the selected year (wraps around). */
        function step(delta) {
            var selected = state.selected;
            if (!selected) return false;
            var group = yearGroup(selected.year);
            if (!group) return false;
            var at = -1;
            for (var i = 0; i < group.entries.length; i++) if (group.entries[i].id === selected.id) { at = i; break; }
            if (at === -1) return false;
            var n = group.entries.length;
            return select(group.entries[(((at + delta) % n) + n) % n]);
        }
        function selectedIndex() {
            var selected = state.selected;
            var group = selected && yearGroup(selected.year);
            if (!group) return -1;
            for (var i = 0; i < group.entries.length; i++) if (group.entries[i].id === selected.id) return i;
            return -1;
        }

        function setEnabled(on) {
            on = !!on;
            if (on === state.enabled) return state.enabled;
            state.enabled = on;
            if (!on) {
                if (pass) { try { if (pass.controller) pass.controller.abort(); } catch (e) { /* already gone */ } pass = null; }
                if (moveTimer) { clearTimeout(moveTimer); moveTimer = null; }
                state.loading = false;
                state.stale = false;
                state.entries = [];
                state.years = [];
                state.progress = null;
                state.error = '';
                state.pending = null;
                select(null);
                emit();                 /* select() emits on its own when there is a map */
                return state.enabled;
            }
            watchMap();
            emit();
            refresh();
            return state.enabled;
        }
        function isEnabled() { return state.enabled; }

        /* ── Google Earth Timelapse: videos and frames ──────────────────── */

        var tlVideos = new Map();
        var tlSizes = new Map();
        var tlBytes = 0;
        var tlFrames = new Map();
        var tlIdle = [];
        var tlMade = 0;
        var tlWaiting = [];

        function tlFetchVideo(z, x, y, signal) {
            var key = z + '/' + x + '/' + y;
            var hit = tlVideos.get(key);
            if (hit) { tlVideos.delete(key); tlVideos.set(key, hit); return hit; }
            var p = Promise.resolve().then(function () {
                if (!fetchFn) throw new Error('no fetch');
                return fetchFn(TL_ROOT + '/' + key + '.webm', { signal: signal });
            }).then(function (res) {
                if (!res.ok) return null;
                return res.blob();
            }).then(function (blob) {
                if (!blob) return null;
                tlSizes.set(key, blob.size);
                tlBytes += blob.size;
                return { blob: blob, url: URL.createObjectURL(blob) };
            });
            /* A failed or aborted fetch must not poison the cache. */
            p.then(function (v) { if (!v) tlVideos.delete(key); }, function () { tlVideos.delete(key); });
            tlVideos.set(key, p);
            p.then(function () {
                tlVideos.forEach(function (old, k) {
                    if (tlBytes <= TL_BUDGET_BYTES || k === key) return;
                    tlVideos.delete(k);
                    tlBytes -= tlSizes.get(k) || 0;
                    tlSizes.delete(k);
                    old.then(function (v) { if (v) URL.revokeObjectURL(v.url); }, function () {});
                });
            }, function () {});
            return p;
        }
        function Decoder() {
            this.el = doc.createElement('video');
            this.el.muted = true;
            this.el.playsInline = true;
            this.el.preload = 'auto';
            this.loaded = null;
        }
        /* Leaves the element on the frame of `year`, ready to be drawn. */
        Decoder.prototype.seek = function (video, year, signal) {
            var el = this.el;
            var self = this;
            var chain = Promise.resolve();
            if (this.loaded !== video.url || el.error) {
                this.loaded = null;
                el.src = video.url;
                chain = once(el, 'loadedmetadata', signal).then(function () { self.loaded = video.url; });
            }
            return chain.then(function () {
                /* Frame i spans [i, i + 1) / FPS: aim at its middle. */
                var t = (year - TL_FIRST_YEAR + 0.5) / TL_FPS;
                if (Math.abs(el.currentTime - t) < 1e-3) return null;
                el.currentTime = t;
                return once(el, 'seeked', signal);
            });
        };
        function tlAcquire() {
            var d = tlIdle.pop();
            if (d) return Promise.resolve(d);
            if (tlMade < TL_POOL) { tlMade += 1; return Promise.resolve(new Decoder()); }
            return new Promise(function (resolve) { tlWaiting.push(resolve); });
        }
        function tlRelease(d) {
            var next = tlWaiting.shift();
            if (next) next(d); else tlIdle.push(d);
        }
        /* One video frame serves 4 map tiles at the video's own zoom (16 or 64
           past its deepest): the whole frame of a (video, year) is decoded once
           and kept, most recently used last, and every tile crops from it. */
        function tlFrameOf(key, video, year, signal) {
            var k = key + '|' + year;
            var hit = tlFrames.get(k);
            if (hit) { tlFrames.delete(k); tlFrames.set(k, hit); return hit; }
            var p = tlAcquire().then(function (d) {
                return d.seek(video, year, signal).then(function () {
                    var frame = doc.createElement('canvas');
                    frame.width = TL_FRAME;
                    frame.height = TL_FRAME;
                    frame.getContext('2d').drawImage(d.el, 0, 0, TL_FRAME, TL_FRAME);
                    return frame;
                }).then(function (frame) { tlRelease(d); return frame; }, function (e) { tlRelease(d); throw e; });
            });
            p.catch(function () { if (tlFrames.get(k) === p) tlFrames.delete(k); });
            tlFrames.set(k, p);
            tlFrames.forEach(function (_v, old) { if (tlFrames.size <= TL_MAX_FRAMES) return; tlFrames.delete(old); });
            return p;
        }

        /* ── Planetary Computer: mosaic searches and tiles ──────────────── */

        var pcSearches = new Map();
        function pcRegister(collection, from, to, maxCloud) {
            var key = collection + '|' + from + '|' + to + '|' + maxCloud;
            var hit = pcSearches.get(key);
            if (hit) return hit;
            var p = Promise.resolve().then(function () {
                if (!fetchFn) throw new Error('no fetch');
                return fetchFn(PC_API + '/mosaic/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        collections: [collection],
                        datetime: from + 'T00:00:00Z/' + to + 'T23:59:59Z',
                        'filter-lang': 'cql2-json',
                        filter: { op: '<=', args: [{ property: 'eo:cloud_cover' }, maxCloud] },
                        sortby: [{ field: 'eo:cloud_cover', direction: 'asc' }]
                    })
                });
            }).then(function (res) {
                if (!res.ok) throw new Error('Planetary Computer mosaic register ' + res.status);
                return res.json();
            }).then(function (json) {
                var id = json && (json.searchid || json.id);
                if (!id) throw new Error('Planetary Computer mosaic register: no search id');
                return id;
            });
            p.catch(function () { pcSearches.delete(key); });
            pcSearches.set(key, p);
            return p;
        }
        var PC_URL_RE = /^pcmosaic:\/\/([a-z0-9-]+)\/(\d+)\/(\d+)\/(\d+)\?from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})$/;
        /** One tile as PNG bytes; null when no scene of the window covers it
         *  at either cloud threshold. Two searches are kept per window: at most
         *  10 % cloud first, then 60 % so an overcast quarter still draws. */
        function pcTile(url, signal) {
            var m = PC_URL_RE.exec(url);
            if (!m) return Promise.reject(new Error('Invalid pcmosaic URL: ' + url));
            var collection = m[1], z = m[2], x = m[3], y = m[4], from = m[5], to = m[6];
            var src = (catalog.sources || []).filter(function (s) { return s.collection === collection; })[0];
            if (!src) return Promise.reject(new Error('pcmosaic: unknown collection ' + collection));
            if (src.minzoom && Number(z) < src.minzoom) return Promise.resolve(null);
            var chain = Promise.resolve(null);
            [PC_CLOUD_STRICT, PC_CLOUD_LOOSE].forEach(function (maxCloud) {
                chain = chain.then(function (bytes) {
                    if (bytes) return bytes;
                    return pcRegister(collection, from, to, maxCloud).then(function (searchId) {
                        return fetchFn(PC_API + '/mosaic/' + searchId + '/tiles/WebMercatorQuad/' + z + '/' + x + '/' + y + '@1x.png?' + (src.render || ''), { signal: signal });
                    }).then(function (res) {
                        if (res.status === 204 || res.status === 404) return null;
                        if (!res.ok) throw new Error('Planetary Computer tile ' + res.status);
                        return res.arrayBuffer();
                    }).then(function (buf) { return buf ? new Uint8Array(buf) : null; });
                });
            });
            return chain;
        }

        return {
            create: create,
            setEnabled: setEnabled,
            isEnabled: isEnabled,
            refresh: refresh,
            selectYear: selectYear,
            selectEntry: selectEntry,
            selectPresent: selectPresent,
            step: step,
            selectedIndex: selectedIndex,
            getState: getState,
            on: on,
            off: off,
            sources: function () { return (catalog.sources || []).slice(); },
            codeSources: function () { return [IGN_SOURCE, SWISSIMAGE_SOURCE, SWISS_MAPS_SOURCE, KARTVERKET_SOURCE, VHR_SOURCE]; },
            _internals: {
                containsPt: containsPt, tileBbox: tileBbox, natTileAt: natTileAt, rankOf: rankOf, readPicture: readPicture,
                compareEntries: compareEntries, groupYears: groupYears, makeEntry: makeEntry,
                defaultIndex: defaultIndex, activeSources: activeSources, runSource: runSource, probeEntries: probeEntries
            }
        };
    }

    return create(root);
});
