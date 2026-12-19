/* =====================================================================
 * basemap-sources.js — the default basemaps of the terrain sheet.
 *
 * The same list, in the same order and with the same settings, as the
 * "Default Basemaps" of Iconem's terrain-viewer (MIT): Historical Imagery
 * (Esri Wayback, NASA HLS, Google Earth Historical — each with its own
 * date), Google Hybrid, Bing Aerial, ESRI World Imagery, Google Satellite,
 * OpenStreetMap (OpenFreeMap Liberty) and None. Mapbox, MapTiler and HERE
 * are not offered: they need an API key.
 *
 * One key names the basemap everywhere: the Sources sheet, the Raster
 * Basemap fold and the 3D view all read and write it through
 * window.getArcgisBasemap() / window.setArcgisBasemap() (js/map-app.js),
 * which owns the 2D layers. This file builds those layers and knows how
 * each source answers a tile:
 *
 *   • a fixed tile address (Google, Esri) — a plain L.TileLayer;
 *   • Bing — a quadkey, so the layer builds its own tile URL;
 *   • HLS — a ±15-day window around the chosen date;
 *   • Wayback — the release whose REAL capture date at the map centre is
 *     nearest the chosen date (a release is a whole pyramid; the date is
 *     not part of its address);
 *   • Google Earth Historical — every tile has its own list of captures
 *     (js/basemap-ge-historical.js);
 *   • OpenFreeMap Liberty — a vector style, drawn by a hidden MapLibre map
 *     into the tile canvas of a GridLayer.
 * ===================================================================== */
(function (root, factory) {
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabBasemaps = api;
}(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
    'use strict';

    var BLANK_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
    var BLANK_DATA_URI = 'data:image/png;base64,' + BLANK_PNG_BASE64;
    var BLANK_TEMPLATE = 'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{release}/{z}/{y}/{x}';
    var LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
    /* The hidden MapLibre map that draws Liberty for the 2D map is this big:
     * the tile plus a margin all round, so a label cut by the tile edge is
     * placed the same way in both tiles that share the edge. */
    var LIBERTY_VIEW = 512;
    var LIBERTY_TIMEOUT_MS = 20000;

    var ESRI_ATTRIBUTION = 'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
    var ESRI_LICENSE = 'Esri Master License Agreement and terms of use';
    var ESRI_LICENSE_URL = 'https://goto.arcgis.com/termsofuse/viewsummary';
    var GOOGLE_ATTRIBUTION = 'Map data: Google';
    var GOOGLE_NOTE = ['Add the imagery providers Google names for your view, as in "Map data: Google, Maxar Technologies".', 'Adăugați furnizorii de imagini pe care îi numește Google pentru vizualizarea dvs., ca în „Map data: Google, Maxar Technologies”.'];
    var GOOGLE_LICENSE = 'Google geo guidelines (limits on commercial use)';
    var GOOGLE_LICENSE_URL = 'https://about.google/brand-resource-center/products-and-services/geo-guidelines/';
    var BING_ATTRIBUTION = '© Microsoft Corporation, Earthstar Geographics SIO';

    /* ── the sources (viewer order) ─────────────────────────────────────── */
    var SOURCES = [
        {
            key: 'wayback', historical: true, dated: true, name: ['Esri World Imagery Wayback', 'Esri World Imagery Wayback'], short: 'Wayback',
            maxzoom: 19, tileSize: 256, minDate: '2014-01-01',
            description: ['Every archived release of Esri World Imagery since 2014; the dates are the real capture dates per tile, one per distinct capture.', 'Fiecare lansare arhivată a Esri World Imagery din 2014; datele sunt datele reale de captură pentru fiecare placă, una pentru fiecare captură distinctă.'],
            provider: 'Esri', attribution: ESRI_ATTRIBUTION,
            licenseName: ESRI_LICENSE, licenseUrl: ESRI_LICENSE_URL, infoUrl: 'https://livingatlas.arcgis.com/wayback/',
            tileRows: [{ label: 'Tile URL', value: BLANK_TEMPLATE }]
        },
        {
            key: 'hls', historical: true, dated: true, name: ['NASA Harmonized Landsat Sentinel-2', 'NASA Harmonized Landsat Sentinel-2'], short: 'HLS',
            maxzoom: 16, tileSize: 256, minDate: '2016-01-01',
            description: ['Monthly true-colour mosaics of HLS, each the granules of a 30-day window around the date (titiler-cmr). The dates are a monthly cadence, not captures found at the place.', 'Mozaicuri lunare în culori reale ale HLS, fiecare granulele unei ferestre de 30 de zile în jurul datei (titiler-cmr). Datele sunt o cadență lunară, nu capturi găsite în acel loc.'],
            provider: 'NASA / USGS', attribution: 'NASA/USGS Harmonized Landsat Sentinel-2 (HLS)',
            licenseName: 'NASA open data (no restrictions)', licenseUrl: 'https://earthdata.nasa.gov/engage/open-data-services-software-policies',
            infoUrl: 'https://hls.gsfc.nasa.gov/',
            tileRows: [{ label: 'Tile URL', value: 'https://openveda.cloud/api/titiler-cmr/rasterio/tiles/WebMercatorQuad/{z}/{x}/{y}?collection_concept_id=C2021957295-LPCLOUD&temporal={date − 15 days}/{date + 15 days}&assets=B04&assets=B03&assets=B02&rescale=0,3000' }]
        },
        {
            key: 'ge', historical: true, dated: true, name: ['Google Earth Historical', 'Google Earth Historical'], short: 'GE Historical',
            maxzoom: 23, tileSize: 256, minDate: '1970-01-01',
            description: ['Every dated capture Google Earth holds at the place, read from its own quadtree packets.', 'Fiecare captură datată pe care Google Earth o are în acel loc, citită din propriile pachete quadtree.'],
            provider: 'Google', attribution: 'Google Earth',
            attributionNote: ['Add the imagery provider shown under Source Info for your view and date, as in "Google Earth, Maxar Technologies".', 'Adăugați furnizorul de imagini afișat la Informații sursă pentru vizualizarea și data dvs., ca în „Google Earth, Maxar Technologies”.'],
            licenseName: GOOGLE_LICENSE, licenseUrl: GOOGLE_LICENSE_URL, infoUrl: 'https://earth.google.com/',
            tileRows: [{ label: 'Tile URL', value: 'https://khmdb.google.com/flatfile?db=tm&f1-{keyhole path}-i.{epoch}-{date}' }]
        },
        {
            key: 'google', name: ['Google Hybrid', 'Google Hybrid'], short: 'Google',
            url: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', maxzoom: 21, tileSize: 256,
            description: ['Google Maps with the satellite imagery and the labels of the road map on top.', 'Google Maps cu imaginile satelitare și etichetele hărții rutiere deasupra.'],
            provider: 'Google', attribution: GOOGLE_ATTRIBUTION, attributionNote: GOOGLE_NOTE,
            licenseName: GOOGLE_LICENSE, licenseUrl: GOOGLE_LICENSE_URL, infoUrl: 'https://developers.google.com/maps/documentation/tile'
        },
        {
            key: 'bing', name: ['Bing Aerial', 'Bing Aerial'], short: 'Bing',
            url: 'https://t.ssl.ak.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=14603&n=z&prx=1', maxzoom: 21, tileSize: 256,
            description: ["Bing's one current mosaic; its capture date at the place is read from the tile's own headers.", 'Singurul mozaic curent Bing; data capturii în acel loc se citește din antetele plăcii.'],
            provider: 'Microsoft', attribution: BING_ATTRIBUTION,
            licenseName: 'Bing Maps terms of use and print rights', licenseUrl: 'https://www.microsoft.com/en-us/maps/bing-maps/product/print-rights',
            infoUrl: 'https://www.bing.com/maps'
        },
        {
            key: 'esri', name: ['ESRI World Imagery', 'ESRI World Imagery'], short: 'ESRI',
            url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}.jpg?blankTile=false', maxzoom: 19, tileSize: 256,
            description: ['Esri World Imagery: satellite and aerial photography of the world, the base map DetectLab opens with.', 'Esri World Imagery: imagini satelitare și aeriene ale lumii, harta de bază cu care pornește DetectLab.'],
            provider: 'Esri', attribution: ESRI_ATTRIBUTION,
            licenseName: ESRI_LICENSE, licenseUrl: ESRI_LICENSE_URL, infoUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer'
        },
        {
            key: 'googlesat', name: ['Google Satellite', 'Google Satellite'], short: 'Google Sat',
            url: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', maxzoom: 21, tileSize: 256,
            description: ['Google Maps satellite imagery without labels.', 'Imaginile satelitare Google Maps fără etichete.'],
            provider: 'Google', attribution: GOOGLE_ATTRIBUTION, attributionNote: GOOGLE_NOTE,
            licenseName: GOOGLE_LICENSE, licenseUrl: GOOGLE_LICENSE_URL, infoUrl: 'https://developers.google.com/maps/documentation/tile'
        },
        {
            key: 'osm', vector: true, name: ['OpenStreetMap (OpenFreeMap Liberty)', 'OpenStreetMap (OpenFreeMap Liberty)'], short: 'OSM',
            maxzoom: 19, tileSize: 256,
            description: ['The OpenStreetMap data drawn in the Liberty style by OpenFreeMap: a vector map, not a picture.', 'Datele OpenStreetMap desenate în stilul Liberty de OpenFreeMap: o hartă vectorială, nu o imagine.'],
            provider: 'OpenStreetMap contributors', attribution: '© OpenStreetMap contributors, © OpenMapTiles, OpenFreeMap (Liberty)',
            licenseName: 'Open Data Commons Open Database Licence (ODbL) 1.0', licenseUrl: 'https://www.openstreetmap.org/copyright',
            infoUrl: 'https://openfreemap.org/'
        },
        {
            key: 'none', name: ['None', 'Fără hartă'], short: 'None', maxzoom: 0, tileSize: 256,
            description: ['No basemap imagery at all: just the terrain and whatever is stacked on top.', 'Nicio imagine de bază: doar terenul și ce este suprapus peste el.']
        }
    ];
    var BY_KEY = {};
    SOURCES.forEach(function (s) { BY_KEY[s.key] = s; });
    var HISTORICAL = ['wayback', 'hls', 'ge'];
    var DEFAULT = 'esri';

    /* The seven rows of the sheet. Historical Imagery is one row whose
     * sources are picked under it. */
    var ROWS = [
        { key: 'historical', name: ['Historical Imagery', 'Imagini istorice'], sources: HISTORICAL },
        { key: 'google', name: ['Google Hybrid', 'Google Hybrid'] },
        { key: 'bing', name: ['Bing Aerial', 'Bing Aerial'] },
        { key: 'esri', name: ['ESRI World Imagery', 'ESRI World Imagery'] },
        { key: 'googlesat', name: ['Google Satellite', 'Google Satellite'] },
        { key: 'osm', name: ['OpenStreetMap (OpenFreeMap Liberty)', 'OpenStreetMap (OpenFreeMap Liberty)'] },
        { key: 'none', name: ['None', 'Fără hartă'] }
    ];

    function source(key) { return BY_KEY[key] || null; }
    function isHistorical(key) { return HISTORICAL.indexOf(key) !== -1; }
    /** The value the Raster Basemap fold's select shows for a key. */
    function foldValue(key) { return isHistorical(key) ? 'historical' : key; }
    /** A stored key → one of today's keys (the old stack's names included). */
    function normalizeKey(stored) {
        if (BY_KEY[stored]) return stored;
        if (stored === 'imagery') return 'esri';
        return DEFAULT;
    }

    /* ── which source "Historical Imagery" means ───────────────────────────
     * One row in the sheet, one option in the fold's select; the source under
     * it is the one that was picked last (Wayback until told otherwise, as in
     * the terrain viewer). */
    var LAST_HISTORICAL_KEY = 'dl.basemap.historical.v1';
    var lastHistorical = HISTORICAL[0];
    try {
        var storedHistorical = storage().getItem(LAST_HISTORICAL_KEY);
        if (isHistorical(storedHistorical)) lastHistorical = storedHistorical;
    } catch (e) { /* session only */ }
    function getLastHistorical() { return lastHistorical; }
    function setLastHistorical(key) {
        if (!isHistorical(key)) return lastHistorical;
        lastHistorical = key;
        try { storage().setItem(LAST_HISTORICAL_KEY, key); } catch (e) { /* session only */ }
        return lastHistorical;
    }

    /* ── small helpers ──────────────────────────────────────────────────── */
    var doFetch = root && typeof root.fetch === 'function' ? root.fetch.bind(root) : null;
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function storage() {
        try { return (root && root.localStorage) || null; } catch (e) { return null; }
    }
    function isoDate(ms) { return new Date(ms).toISOString().slice(0, 10); }
    function todayMs() {
        var d = new Date();
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    }
    function todayStr() { return isoDate(todayMs()); }
    function withTimeout(promise, ms) {
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
            promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
        });
    }
    function fetchJson(url, timeoutMs) {
        if (typeof doFetch !== 'function') return Promise.reject(new Error('no fetch'));
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs || 30000) : null;
        return doFetch(url, { mode: 'cors', credentials: 'omit', signal: controller ? controller.signal : undefined })
            .then(function (res) {
                if (!res || !res.ok) throw new Error('HTTP ' + ((res && res.status) || 0) + ' for ' + url);
                return res.json();
            })
            .finally(function () { if (timer) clearTimeout(timer); });
    }
    function lngLatToTile(lng, lat, zoom) {
        var n = Math.pow(2, zoom);
        var x = Math.floor(((lng + 180) / 360) * n);
        var latRad = lat * Math.PI / 180;
        var y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
        return { x: clamp(x, 0, n - 1), y: clamp(y, 0, n - 1) };
    }

    /* ── tile addresses ─────────────────────────────────────────────────── */
    /** Bing's quadkey: one digit per level, from the top. */
    function quadkey(x, y, z) {
        var key = '';
        for (var i = z; i > 0; i -= 1) {
            var digit = 0;
            var mask = 1 << (i - 1);
            if ((x & mask) !== 0) digit += 1;
            if ((y & mask) !== 0) digit += 2;
            key += String(digit);
        }
        return key;
    }

    /** The tile of a fixed-address source (Google, Esri, Bing). */
    function staticTileUrl(key, z, x, y) {
        var def = source(key);
        if (!def || !def.url) return '';
        var n = Math.pow(2, z);
        return def.url
            .replace('{quadkey}', quadkey(((x % n) + n) % n, y, z))
            .replace('{z}', String(z))
            .replace('{x}', String(x))
            .replace('{y}', String(y));
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  NASA HLS — a ±15-day window around the date, composited on the fly
     * ═══════════════════════════════════════════════════════════════════ */
    var HLS_BASE = 'https://openveda.cloud/api/titiler-cmr';
    var HLS_COLLECTION = 'C2021957295-LPCLOUD';
    var HLS_WINDOW_DAYS = 15;
    var HLS_START_MS = Date.parse('2016-01-01T00:00:00Z');
    var hlsCache = { ms: null, url: '' };

    function hlsTileUrl(centerDateMs) {
        if (hlsCache.ms === centerDateMs) return hlsCache.url;
        var start = new Date(centerDateMs - HLS_WINDOW_DAYS * 86400000).toISOString();
        var end = new Date(centerDateMs + HLS_WINDOW_DAYS * 86400000).toISOString();
        var params = new URLSearchParams({
            collection_concept_id: HLS_COLLECTION,
            temporal: start + '/' + end,
            assets_regex: 'B0[2-4]',
            color_formula: 'Gamma RGB 1.3 Saturation 1.5 Sigmoidal RGB 8 0.35'
        });
        params.append('assets', 'B04');
        params.append('assets', 'B03');
        params.append('assets', 'B02');
        /* Surface reflectance is stored as scaled int16: without a rescale the
         * display range is the whole int16 domain and the image is near-black. */
        params.append('rescale', '0,3000');
        params.append('rescale', '0,3000');
        params.append('rescale', '0,3000');
        hlsCache = { ms: centerDateMs, url: HLS_BASE + '/rasterio/tiles/WebMercatorQuad/{z}/{x}/{y}?' + params.toString() };
        return hlsCache.url;
    }

    /** Monthly ticks on day 3 from 2016-01: a cadence to pick from, not real
     *  captures (HLS has no per-place catalogue). */
    function hlsListDates() {
        var now = Date.now();
        var ticks = [];
        var d = new Date(HLS_START_MS);
        d.setUTCDate(3);
        while (d.getTime() <= now) {
            ticks.push({ dateMs: d.getTime(), label: d.toISOString().slice(0, 7) });
            d.setUTCMonth(d.getUTCMonth() + 1);
        }
        return ticks;
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  ESRI WORLD IMAGERY WAYBACK — releases, walks, real capture dates
     *  (the logic of @esri/wayback-core and Iconem's lib/wayback.ts)
     * ═══════════════════════════════════════════════════════════════════ */
    var WB = {
        configUrl: 'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json',
        service: 'https://{sub}.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer',
        subs: ['wayback', 'wayback-a', 'wayback-b'],
        storeKey: 'dl.basemap.wayback.v1',
        chains: 4,
        metaConcurrency: 4
    };
    var wbCatalogPromise = null;
    var wbWalks = new Map();
    var wbSub = 0;
    var wbStore = (function () {
        var data = { walks: {}, dates: {} };
        try {
            var raw = JSON.parse(storage().getItem(WB.storeKey) || 'null');
            if (raw && typeof raw === 'object') {
                if (raw.walks && typeof raw.walks === 'object') data.walks = raw.walks;
                if (raw.dates && typeof raw.dates === 'object') data.dates = raw.dates;
            }
        } catch (e) { /* private mode or a damaged entry: start clean */ }
        return data;
    })();
    var wbSaveTimer = null;
    function wbSaveSoon() {
        if (wbSaveTimer) return;
        wbSaveTimer = setTimeout(function () {
            wbSaveTimer = null;
            try { storage().setItem(WB.storeKey, JSON.stringify(wbStore)); } catch (e) { /* session only */ }
        }, 400);
    }
    function wbCap(obj) {
        var keys = Object.keys(obj);
        while (keys.length > 300) delete obj[keys.shift()];
    }

    /** The release catalogue, newest first. Fetched once per session. */
    function wbCatalog() {
        if (!wbCatalogPromise) {
            wbCatalogPromise = fetchJson(WB.configUrl).then(function (cfg) {
                var items = [];
                Object.keys(cfg || {}).forEach(function (key) {
                    var releaseNum = Number(key);
                    var raw = cfg[key];
                    if (!raw || typeof raw.itemTitle !== 'string' || typeof raw.itemURL !== 'string' || typeof raw.metadataLayerUrl !== 'string') return;
                    var m = raw.itemTitle.match(/\d{4}-\d{2}-\d{2}/);
                    if (!m) return;
                    var releaseDatetime = Date.parse(m[0] + 'T00:00:00Z');
                    if (!releaseDatetime) return;
                    items.push({
                        releaseNum: releaseNum, releaseDateLabel: m[0], releaseDatetime: releaseDatetime,
                        itemTitle: raw.itemTitle, itemURL: raw.itemURL, metadataLayerUrl: raw.metadataLayerUrl
                    });
                });
                items.sort(function (a, b) { return b.releaseDatetime - a.releaseDatetime; });
                if (!items.length) throw new Error('wayback: empty catalogue');
                return items;
            }).catch(function (error) {
                wbCatalogPromise = null;                         /* asked again */
                throw error;
            });
        }
        return wbCatalogPromise;
    }

    function wbTileUrl(item, z, x, y) {
        return String(item.itemURL)
            .replace('{level}', String(z))
            .replace('{row}', String(y))
            .replace('{col}', String(x));
    }

    /* Consecutive releases with a tile of the same size count as one image,
     * kept at its oldest. Up to z11 every release is kept, as the SDK does. */
    function wbDistinct(found, level) {
        if (level <= 11) return found.map(function (f) { return f.releaseNum; });
        var releases = [];
        found.forEach(function (f, i) {
            if (i > 0 && f.size === found[i - 1].size) releases[releases.length - 1] = f.releaseNum;
            else releases.push(f.releaseNum);
        });
        return releases;
    }

    /**
     * The releases whose imagery at one tile really changed, newest first.
     * Every release is a whole pyramid; `tilemap/{release}/{z}/{row}/{col}`
     * answers which release holds the imagery the asked one shows here, so a
     * walk from the newest release down visits one request per change.
     */
    function wbWalk(lat, lng, zoom) {
        var level = clamp(Math.round(zoom), 0, 19);
        var tile = lngLatToTile(lng, lat, level);
        var tileKey = level + '/' + tile.x + '/' + tile.y;
        var existing = wbWalks.get(tileKey);
        if (existing && !(existing.done && !existing.items.length)) return existing;
        var walk = { items: [], done: false, promise: null, listeners: [], key: tileKey };
        var report = function () { walk.listeners.slice().forEach(function (fn) { try { fn(walk); } catch (e) { /* a listener never breaks the walk */ } }); };
        walk.promise = (async function () {
            var catalog = await wbCatalog();
            var byRelease = new Map(catalog.map(function (it) { return [it.releaseNum, it]; }));
            var newest = catalog[0].releaseNum;
            var stored = wbStore.walks[tileKey];
            if (stored && stored[0] === newest && stored.length > 1) {
                walk.items = stored.slice(1).map(function (n) { return byRelease.get(n); }).filter(Boolean);
            } else {
                var indexOf = new Map(catalog.map(function (it, i) { return [it.releaseNum, i]; }));
                var answers = new Map();
                var asked = new Set();
                var found = new Map();
                var toItems = function (releases) {
                    return releases.map(function (n) { return byRelease.get(n); }).filter(Boolean);
                };
                /* A release the catalogue does not list ends a chain. */
                var chainFromNewest = function () {
                    var chain = [];
                    for (var i = 0; i < catalog.length;) {
                        var answer = answers.get(catalog[i].releaseNum);
                        if (!answer) break;
                        chain.push(answer);
                        var at = indexOf.get(answer.releaseNum);
                        if (at === undefined || at < i) break;
                        i = at + 1;
                    }
                    return chain;
                };
                /* A release only gets a tick once the next older one has
                 * answered with another size or with no tile at all. */
                var isFinal = function (f) {
                    if (level <= 11) return true;
                    var at = indexOf.get(f.releaseNum);
                    if (at === undefined) return false;
                    if (at + 1 >= catalog.length) return true;
                    var older = answers.get(catalog[at + 1].releaseNum);
                    return older === null || (older !== undefined && older.size !== f.size);
                };
                var walkFrom = async function (start) {
                    for (var i = start; i < catalog.length;) {
                        var asking = catalog[i].releaseNum;
                        if (asked.has(asking)) return;
                        asked.add(asking);
                        var url = WB.service.replace('{sub}', WB.subs[wbSub % WB.subs.length]) +
                            '/tilemap/' + asking + '/' + level + '/' + tile.y + '/' + tile.x;
                        wbSub += 1;
                        var j = await fetchJson(url);
                        var answer = (j && j.data && j.data[0])
                            ? { releaseNum: (j.select && j.select[0]) ? +j.select[0] : asking, size: (j.size && j.size[0]) || 0 }
                            : null;
                        answers.set(asking, answer);
                        var reached = !!answer && found.has(answer.releaseNum);
                        if (answer) found.set(answer.releaseNum, answer);
                        var newestFirst = Array.from(found.values()).sort(function (a, b) {
                            return (indexOf.get(a.releaseNum) || 0) - (indexOf.get(b.releaseNum) || 0);
                        });
                        walk.items = toItems(newestFirst.filter(isFinal).map(function (f) { return f.releaseNum; }));
                        report();
                        var at = answer ? indexOf.get(answer.releaseNum) : undefined;
                        if (reached || at === undefined || at < i) return;
                        i = at + 1;
                    }
                };
                var chains = Math.min(WB.chains, catalog.length);
                await Promise.all(Array.from({ length: chains }, function (_, n) {
                    return walkFrom(Math.floor((n * catalog.length) / chains));
                }));
                walk.items = toItems(wbDistinct(chainFromNewest(), level));
                wbStore.walks[tileKey] = [newest].concat(walk.items.map(function (it) { return it.releaseNum; }));
                wbCap(wbStore.walks);
                wbSaveSoon();
            }
            walk.done = true;
            report();
            return walk.items;
        })();
        wbWalks.set(tileKey, walk);
        /* A failure is never cached: a network blip must not poison the tile. */
        walk.promise.catch(function () { wbWalks.delete(tileKey); walk.done = true; report(); });
        return walk;
    }

    /* Imagery metadata at a place cannot change within a fraction of a tile:
     * snap the inputs to a quarter-tile grid, so a small pan asks nothing. */
    function wbQuantize(lat, lng, zoom) {
        var qZoom = Math.round(zoom);
        var step = 360 / Math.pow(2, qZoom) / 4;
        return {
            latitude: Math.round(lat / step) * step,
            longitude: Math.round(lng / step) * step,
            zoom: qZoom
        };
    }
    function wbPlaceKey(lat, lng, zoom) {
        return lat.toFixed(3) + ':' + lng.toFixed(3) + ':' + Math.round(zoom);
    }

    /* The metadata service answers one query in 5 s on a good day and 35–50 s
     * on a bad one: four at a time, the ones the view is waiting for first. */
    var wbMeta = { cache: new Map(), inflight: new Map(), high: [], low: [], running: 0 };
    function wbPumpMeta() {
        while (wbMeta.running < WB.metaConcurrency) {
            var job = wbMeta.high.shift() || wbMeta.low.shift();
            if (!job) return;
            wbMeta.running += 1;
            Promise.resolve().then(job.run).finally(function () {
                wbMeta.running -= 1;
                wbPumpMeta();
            });
        }
    }
    function wbPromoteMeta(key) {
        var i = wbMeta.low.findIndex(function (j) { return j.key === key; });
        if (i >= 0) wbMeta.high.push.apply(wbMeta.high, wbMeta.low.splice(i, 1));
    }

    function wbQueryMetadata(item, lat, lng, level) {
        /* The metadata layers stop at z10 (layer 13) and start at z23 (layer 0). */
        var layerId = clamp(23 - level, 0, 13);
        var params = new URLSearchParams({
            f: 'json',
            where: '1=1',
            outFields: 'SRC_DATE2,NICE_DESC,SRC_DESC,SAMP_RES,SRC_ACC',
            geometry: JSON.stringify({ spatialReference: { wkid: 4326 }, x: lng, y: lat }),
            returnGeometry: 'false',
            geometryType: 'esriGeometryPoint',
            spatialRel: 'esriSpatialRelIntersects'
        });
        return fetchJson(item.metadataLayerUrl + '/' + layerId + '/query?' + params.toString(), 60000).then(function (data) {
            if (data && data.error) throw new Error('wayback metadata: ' + ((data.error && data.error.message) || 'error'));
            var feature = data && data.features && data.features[0];
            if (!feature) return null;
            var a = feature.attributes || {};
            return { date: a.SRC_DATE2, provider: a.NICE_DESC, source: a.SRC_DESC, resolution: a.SAMP_RES, accuracy: a.SRC_ACC };
        });
    }

    /** The REAL capture date of one release at one place, or null. */
    function wbCaptureMeta(lat, lng, zoom, releaseNum, priority) {
        var place = wbPlaceKey(lat, lng, zoom);
        var stored = wbStore.dates[place] && wbStore.dates[place][releaseNum];
        if (stored) return Promise.resolve({ date: stored, provider: null, source: null, resolution: null, accuracy: null });
        var key = releaseNum + ':' + place;
        if (wbMeta.cache.has(key)) return Promise.resolve(wbMeta.cache.get(key));
        if (wbMeta.inflight.has(key)) {
            var pending = wbMeta.inflight.get(key);
            if (priority) wbPromoteMeta(key);
            return pending;
        }
        var p = new Promise(function (resolve) {
            var job = {
                key: key,
                run: function () {
                    resolve((async function () {
                        try {
                            var catalog = await wbCatalog();
                            var item = catalog.find(function (it) { return it.releaseNum === releaseNum; });
                            if (!item) return null;
                            /* The layers have holes: ask up to three levels
                             * finer, the nearest thing Esri says. */
                            var meta = null;
                            var seen = {};
                            for (var up = 0; up <= 3; up += 1) {
                                var level = clamp(Math.round(zoom) + up, 10, 23);
                                if (seen[level]) continue;
                                seen[level] = true;
                                var answer = await withTimeout(wbQueryMetadata(item, lat, lng, level), 60000);
                                meta = (answer && answer.date) ? answer : (meta || answer);
                                if (answer && answer.date) break;
                            }
                            wbMeta.cache.set(key, meta);
                            if (meta && meta.date) {
                                var dates = wbStore.dates[place] || {};
                                delete wbStore.dates[place];
                                dates[releaseNum] = meta.date;
                                wbStore.dates[place] = dates;
                                wbCap(wbStore.dates);
                                wbSaveSoon();
                            }
                            return meta;
                        } catch (e) {
                            /* Not cached: a transient failure must not pin this
                             * release to "no real date" for the whole session. */
                            return null;
                        }
                    })());
                }
            };
            (priority ? wbMeta.high : wbMeta.low).push(job);
            wbPumpMeta();
        }).finally(function () { wbMeta.inflight.delete(key); });
        wbMeta.inflight.set(key, p);
        return p;
    }

    function wbCaptureDate(lat, lng, zoom, releaseNum, priority) {
        return wbCaptureMeta(lat, lng, zoom, releaseNum, priority).then(function (meta) {
            if (!meta || !meta.date) return null;
            return { dateMs: meta.date, label: isoDate(meta.date) };
        });
    }

    /**
     * A date → the release whose REAL capture date at this place is nearest
     * it. The pick is held stable while the real dates stream in (every
     * newly-arrived date could otherwise flip it and swap the imagery under
     * the user), unless a candidate is three months closer; once the dates
     * settle — or after 12 s — the nearest one wins.
     *
     * No date (null) → the newest release at the place, which is what the live
     * "ESRI World Imagery" sheet shows: one date is resolved for it, not the
     * dozens a scrubbable timeline needs.
     *
     * onUpdate(item) is called for every new pick; the returned promise
     * resolves with the final one. cancel() stops both.
     */
    function wbResolve(lat, lng, zoom, targetDateMs, onUpdate) {
        var q = wbQuantize(lat, lng, zoom);
        var state = { held: null, last: undefined, waitedLong: false, settled: false, cancelled: false, resolved: {}, pending: 0 };
        var walk = null;
        var waitTimer = targetDateMs == null ? null : setTimeout(function () { state.waitedLong = true; pick(); }, 12000);
        function dateOf(it) {
            var real = state.resolved[it.releaseNum];
            if (real != null) return real;
            /* Guessing from the release date picks the wrong imagery, so while
             * the real dates are still coming only dated releases qualify. */
            return (!state.settled && !state.waitedLong) ? null : it.releaseDatetime;
        }
        function report(item) {
            if (item === state.last) return;
            state.last = item;
            if (onUpdate) { try { onUpdate(item); } catch (e) { /* a listener never breaks the resolve */ } }
        }
        function pick() {
            if (state.cancelled || !walk) return;
            var items = walk.items;
            if (!items.length) return;
            if (targetDateMs == null) {
                state.held = { item: items[0], target: null };
                report(items[0]);
                return;
            }
            var best = null;
            var bestDist = Infinity;
            items.forEach(function (it) {
                var d = dateOf(it);
                if (d == null) return;
                var dist = Math.abs(d - targetDateMs);
                if (dist < bestDist) { bestDist = dist; best = it; }
            });
            var held = state.held;
            if (!best) {
                if (held && items.indexOf(held.item) !== -1) report(held.item);
                return;
            }
            if (!state.settled && held && held.target === targetDateMs && items.indexOf(held.item) !== -1) {
                var heldDate = dateOf(held.item);
                var heldDist = heldDate == null ? Infinity : Math.abs(heldDate - targetDateMs);
                if (bestDist >= heldDist - 90 * 86400000) { report(held.item); return; }
            }
            state.held = { item: best, target: targetDateMs };
            report(best);
        }
        function whenSettled() {
            return new Promise(function (resolve) {
                (function wait() {
                    if (state.settled || state.cancelled) resolve();
                    else setTimeout(wait, 100);
                })();
            });
        }
        var promise = wbWalk(q.latitude, q.longitude, q.zoom).promise.then(function (items) {
            if (state.cancelled) return null;
            if (targetDateMs == null) {
                pick();
                if (items.length) wbCaptureDate(q.latitude, q.longitude, q.zoom, items[0].releaseNum, true).catch(function () { /* the info panel simply has no date */ });
                return state.held ? state.held.item : null;
            }
            /* The releases that can hold the asked date go first: imagery is
             * never newer than its release. */
            var asc = items.slice().sort(function (a, b) { return a.releaseDatetime - b.releaseDatetime; });
            var firstAfter = asc.findIndex(function (it) { return it.releaseDatetime >= targetDateMs; });
            var from = firstAfter < 0 ? asc.length - 1 : firstAfter;
            var high = asc.slice(Math.max(0, from - 1), from + 3);
            var order = high.concat(items.filter(function (it) { return high.indexOf(it) === -1; }));
            state.pending = order.length;
            if (!order.length) {
                state.settled = true;
                pick();
                return state.held ? state.held.item : null;
            }
            order.forEach(function (it, i) {
                wbCaptureDate(q.latitude, q.longitude, q.zoom, it.releaseNum, i < high.length).then(function (meta) {
                    if (meta) state.resolved[it.releaseNum] = meta.dateMs;
                }).catch(function () { /* stays undated */ }).then(function () {
                    state.pending -= 1;
                    if (state.pending <= 0) state.settled = true;
                    pick();
                });
            });
            return whenSettled().then(function () { return state.held ? state.held.item : null; });
        });
        return {
            promise: promise,
            cancel: function () { state.cancelled = true; if (waitTimer) clearTimeout(waitTimer); }
        };
    }

    /** One tick per capture date at a place, oldest first (the newest release
     *  of each date — the one still being served). */
    function wbListDates(lat, lng, zoom) {
        var q = wbQuantize(lat, lng, zoom);
        return wbWalk(q.latitude, q.longitude, q.zoom).promise.then(function (items) {
            var next = 0;
            var metas = new Array(items.length);
            return Promise.all(Array.from({ length: Math.min(6, items.length) }, async function () {
                while (next < items.length) {
                    var i = next;
                    next += 1;
                    metas[i] = await wbCaptureDate(q.latitude, q.longitude, q.zoom, items[i].releaseNum, false);
                }
            })).then(function () {
                var byDate = new Map();
                items.forEach(function (item, i) {
                    var dateMs = metas[i] ? metas[i].dateMs : item.releaseDatetime;
                    var prev = byDate.get(dateMs);
                    if (!prev || item.releaseNum > prev.item.releaseNum) {
                        byDate.set(dateMs, { dateMs: dateMs, label: metas[i] ? metas[i].label : item.releaseDateLabel, item: item });
                    }
                });
                return Array.from(byDate.values()).sort(function (a, b) { return a.dateMs - b.dateMs; });
            });
        });
    }

    /** The live "ESRI World Imagery" sheet is the newest Wayback release at
     *  the place: its real capture date, read the same way. */
    function esriCaptureDate(lat, lng, zoom) {
        var q = wbQuantize(lat, lng, zoom);
        return wbWalk(q.latitude, q.longitude, q.zoom).promise.then(function (items) {
            if (!items.length) return null;
            return wbCaptureDate(q.latitude, q.longitude, q.zoom, items[0].releaseNum, true);
        });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  BING — the capture range is a header on the tile itself
     * ═══════════════════════════════════════════════════════════════════ */
    function bingCaptureDate(lat, lng, zoom) {
        if (typeof doFetch !== 'function') return Promise.resolve({ label: null, dateMs: null });
        var z = clamp(Math.round(zoom), 1, 21);
        var tile = lngLatToTile(lng, lat, z);
        return doFetch(staticTileUrl('bing', z, tile.x, tile.y), { mode: 'cors', credentials: 'omit' })
            .then(function (res) {
                var range = res && res.headers && typeof res.headers.get === 'function'
                    ? res.headers.get('X-Ve-Tilemeta-Capturedatesrange')
                    : null;
                /* Only the headers were wanted: do not download the tile. */
                try { if (res && res.body && typeof res.body.cancel === 'function') res.body.cancel(); } catch (e) { /* already read */ }
                if (!range) return { label: null, dateMs: null };
                var to = String(range).split('-')[1];
                var d = to ? new Date(to) : null;
                if (d && !isNaN(d.getTime())) return { label: d.toISOString().slice(0, 10), dateMs: d.getTime() };
                return { label: String(range), dateMs: null };
            })
            .catch(function () { return { label: null, dateMs: null }; });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  OPENFREEMAP LIBERTY — a vector style
     * ═══════════════════════════════════════════════════════════════════ */
    var liberty = { stylePromise: null, mapPromise: null, map: null, queue: [], running: 0 };

    /** The Liberty style, fetched once per session, with every relative
     *  address (sprite, glyphs, TileJSON) made absolute. */
    function libertyStyle() {
        if (!liberty.stylePromise) {
            liberty.stylePromise = fetchJson(LIBERTY_STYLE_URL).then(function (style) {
                if (!style || typeof style !== 'object') throw new Error('liberty: empty style');
                var abs = function (url) {
                    try { return new URL(String(url), LIBERTY_STYLE_URL).href; } catch (e) { return url; }
                };
                if (style.sprite) style.sprite = abs(style.sprite);
                if (style.glyphs) style.glyphs = abs(style.glyphs);
                Object.keys(style.sources || {}).forEach(function (id) {
                    var src = style.sources[id];
                    if (src.url) src.url = abs(src.url);
                    if (Array.isArray(src.tiles)) src.tiles = src.tiles.map(abs);
                });
                return style;
            }).catch(function (error) {
                liberty.stylePromise = null;
                throw error;
            });
        }
        return liberty.stylePromise;
    }

    /** The vendored MapLibre SDK — the 3D viewer's own loader when it is
     *  there, the same script otherwise. */
    function loadMapLibre() {
        var viewer = root && root.DetectLabMap3D;
        if (viewer && typeof viewer.loadMapLibre === 'function') return viewer.loadMapLibre();
        if (root && root.maplibregl && typeof root.maplibregl.Map === 'function') return Promise.resolve(root.maplibregl);
        var cfg = (root && root.DETECTLAB_MAP3D && root.DETECTLAB_MAP3D.maplibre) || {};
        return new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            script.src = cfg.js || 'js/maplibre-gl.js';
            script.async = true;
            script.onload = function () {
                if (root.maplibregl && typeof root.maplibregl.Map === 'function') resolve(root.maplibregl);
                else reject(new Error('MapLibre GL did not expose maplibregl.Map'));
            };
            script.onerror = function () { reject(new Error('MapLibre GL could not be loaded')); };
            (document.head || document.documentElement).appendChild(script);
        });
    }

    function libertyMap() {
        if (liberty.mapPromise) return liberty.mapPromise;
        liberty.mapPromise = Promise.all([loadMapLibre(), libertyStyle()]).then(function (parts) {
            var ns = parts[0];
            var style = parts[1];
            var holder = document.createElement('div');
            holder.className = 'dl-liberty-renderer';
            holder.setAttribute('aria-hidden', 'true');
            holder.style.cssText = 'position:fixed;left:-20000px;top:-20000px;width:' + LIBERTY_VIEW + 'px;height:' +
                LIBERTY_VIEW + 'px;pointer-events:none;overflow:hidden;';
            document.body.appendChild(holder);
            var map = new ns.Map({
                container: holder,
                style: style,
                interactive: false,
                attributionControl: false,
                fadeDuration: 0,
                trackResize: false,
                renderWorldCopies: true,
                center: [0, 0],
                zoom: 0,
                maxZoom: 22,
                /* The tile canvas is copied out of the WebGL canvas after the
                 * frame is drawn: the buffer has to survive the frame. */
                canvasContextAttributes: { preserveDrawingBuffer: true },
                preserveDrawingBuffer: true
            });
            liberty.map = map;
            return map;
        }).catch(function (error) {
            liberty.mapPromise = null;
            throw error;
        });
        return liberty.mapPromise;
    }

    function tileLat(y, n) {
        return Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    }

    function libertyDraw(map, job) {
        return new Promise(function (resolve, reject) {
            var n = Math.pow(2, job.z);
            var settled = false;
            var timer = setTimeout(function () {
                finish(new Error('liberty: tile ' + job.z + '/' + job.x + '/' + job.y + ' did not settle'));
            }, LIBERTY_TIMEOUT_MS);
            function finish(error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                map.off('render', onRender);
                map.off('idle', onIdle);
                if (error) reject(error); else resolve(map.getCanvas());
            }
            function onRender() {
                /* Every tile of the view is in: one more frame paints it. */
                if (!map.areTilesLoaded || map.areTilesLoaded()) {
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { finish(); });
                    else finish();
                }
            }
            function onIdle() { finish(); }
            map.on('render', onRender);
            map.on('idle', onIdle);
            try {
                map.jumpTo({
                    center: [((job.x + 0.5) / n) * 360 - 180, tileLat(job.y + 0.5, n)],
                    zoom: job.z,
                    bearing: 0,
                    pitch: 0
                });
            } catch (e) {
                finish(e);
                return;
            }
            /* An already-idle map renders once more and says so. */
            if (typeof map.triggerRepaint === 'function') map.triggerRepaint();
        });
    }

    function libertyPump() {
        while (liberty.running < 1 && liberty.queue.length) {
            var job = liberty.queue.shift();
            if (job.token && job.token.cancelled) { job.resolve(null); continue; }
            liberty.running += 1;
            libertyMap().then(function (map) { return libertyDraw(map, job); }).then(job.resolve, job.reject).then(function () {
                liberty.running -= 1;
                libertyPump();
            });
        }
    }

    /** The hidden map, moved onto tile z/x/y and drawn: its canvas. */
    function libertyRender(z, x, y, token) {
        return new Promise(function (resolve, reject) {
            liberty.queue.push({ z: z, x: x, y: y, token: token, resolve: resolve, reject: reject });
            libertyPump();
        });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  THE 2D LAYERS
     * ═══════════════════════════════════════════════════════════════════ */
    var layers = {};
    var listeners = [];
    function emit(key) {
        listeners.slice().forEach(function (fn) { try { fn(key); } catch (e) { /* a listener never breaks the map */ } });
    }
    function onChange(fn) {
        listeners.push(fn);
        return function () { var i = listeners.indexOf(fn); if (i !== -1) listeners.splice(i, 1); };
    }

    /* ── the chosen date of a dated source ──────────────────────────────── */
    var DATE_KEY = 'dl.basemap.dates.v1';
    var dateState = (function () {
        try {
            var raw = JSON.parse(storage().getItem(DATE_KEY) || 'null');
            return raw && typeof raw === 'object' ? raw : {};
        } catch (e) { return {}; }
    })();
    /** '' = newest (today). */
    function getDate(key) {
        var v = dateState[key];
        return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '';
    }
    function dateMsOf(key) {
        var v = getDate(key);
        return v ? Date.parse(v + 'T00:00:00Z') : todayMs();
    }
    function setDate(key, value) {
        if (!BY_KEY[key] || !BY_KEY[key].dated) return '';
        value = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : '';
        if (value && isNaN(Date.parse(value + 'T00:00:00Z'))) value = '';
        if (value) dateState[key] = value; else delete dateState[key];
        try { storage().setItem(DATE_KEY, JSON.stringify(dateState)); } catch (e) { /* session only */ }
        var ms = dateMsOf(key);
        (layers[key] || []).slice().forEach(function (layer) {
            try { layer._dlApplyDate(ms); } catch (e) { /* one layer must not stop the others */ }
        });
        emit(key);
        return value;
    }

    function tileOptions(def, opts) {
        var maxZoom = opts.maxZoom == null ? 20 : opts.maxZoom;
        return {
            pane: opts.pane || 'pane_satellite',
            opacity: opts.opacity == null ? 1 : opts.opacity,
            attribution: opts.attribution || def.attribution || '',
            minZoom: opts.minZoom == null ? 1 : opts.minZoom,
            maxZoom: maxZoom,
            maxNativeZoom: opts.maxNativeZoom != null ? opts.maxNativeZoom : Math.min(def.maxzoom, maxZoom),
            name: def.name[0]
        };
    }

    function tileZoom(layer, coords) {
        return coords && coords.z != null ? coords.z : layer._getZoomForUrl();
    }

    function bingLayer(Leaflet, def, o) {
        var Layer = Leaflet.TileLayer.extend({
            /* Bing names a tile by its quadkey, not by x/y. The 3D mirror
             * asks this very method for the URL, so 2D and 3D cannot drift. */
            getTileUrl: function (coords) {
                var z = tileZoom(this, coords);
                var n = Math.pow(2, z);
                return this._url.replace('{quadkey}', quadkey(((coords.x % n) + n) % n, coords.y, z));
            }
        });
        return new Layer(def.url, o);
    }

    function hlsLayer(Leaflet, def, o) {
        var Layer = Leaflet.TileLayer.extend({
            getTileUrl: function (coords) {
                var z = tileZoom(this, coords);
                return hlsTileUrl(this._dlDateMs)
                    .replace('{z}', String(z))
                    .replace('{x}', String(coords.x))
                    .replace('{y}', String(coords.y));
            },
            _dlApplyDate: function (ms) {
                this._dlDateMs = ms;
                this._dlRev = (this._dlRev | 0) + 1;
                if (this._map) this.redraw();
            }
        });
        var layer = new Layer(def.url, o);
        layer._dlDateMs = todayMs();
        return layer;
    }

    /* ESRI World Imagery, asked the way the terrain viewer asks for it
     * (`blankTile=false`): Esri answers 404 for a tile it has no imagery for
     * instead of a "Map data not yet available" picture. MapLibre then draws
     * the nearest parent tile, scaled up; Leaflet would leave a hole, so the
     * layer draws its tiles itself and does the same. The 3D view asks this
     * very renderer for its tiles, so both views show the same pixels. */
    var ESRI_PARENT_STEPS = 8;
    function esriLayer(Leaflet, def, o) {
        var Layer = Leaflet.GridLayer.extend({
            createTile: function (coords, done) {
                var owner = this._dlSelf || this;
                var size = this.getTileSize();
                var canvas = document.createElement('canvas');
                canvas.width = size.x;
                canvas.height = size.y;
                var ctx = canvas.getContext('2d');
                var job = { cancelled: false };
                this._dlJobs[coords.z + '/' + coords.x + '/' + coords.y] = job;
                var draw = function (z, x, y, depth) {
                    if (job.cancelled) return;
                    var img = new Image();
                    img.crossOrigin = 'anonymous';
                    img.onload = function () {
                        if (job.cancelled) return;
                        /* This tile's quadrant of its ancestor. */
                        var steps = coords.z - z;
                        var span = size.x / Math.pow(2, steps);
                        try {
                            ctx.drawImage(img, (coords.x - (x << steps)) * span, (coords.y - (y << steps)) * span, span, span, 0, 0, size.x, size.y);
                        } catch (e) { /* a tile that will not draw is a hole */ }
                        done(null, canvas);
                    };
                    img.onerror = function () {
                        if (job.cancelled) return;
                        if (z <= 0 || depth >= ESRI_PARENT_STEPS) {
                            try { owner.fire('tileerror', { error: new Error('no imagery for ' + coords.z + '/' + coords.x + '/' + coords.y), coords: coords, tile: canvas }); } catch (e) { /* nobody listens */ }
                            done(new Error('no imagery for ' + coords.z + '/' + coords.x + '/' + coords.y), canvas);
                            return;
                        }
                        draw(z - 1, x >> 1, y >> 1, depth + 1);
                    };
                    img.src = staticTileUrl('esri', z, x, y);
                };
                draw(coords.z, coords.x, coords.y, 0);
                return canvas;
            }
        });
        var layer = new Layer(o);
        layer._dlSelf = layer;
        unloadJobs(layer);
        return layer;
    }

    function waybackLayer(Leaflet, def, o) {
        var Layer = Leaflet.TileLayer.extend({
            getTileUrl: function (coords) {
                var item = this._dlItem;
                /* Until a release is known there is no address: a blank tile,
                 * never the wrong imagery. */
                if (!item) return BLANK_DATA_URI;
                return wbTileUrl(item, tileZoom(this, coords), coords.x, coords.y);
            },
            onAdd: function (map) {
                Leaflet.TileLayer.prototype.onAdd.call(this, map);
                this._dlResolve();
                map.on('moveend', this._dlOnMove, this);
                this._dlWatch3D();
            },
            onRemove: function (map) {
                map.off('moveend', this._dlOnMove, this);
                this._dlCancel();
                this._dlUnwatch3D();
                Leaflet.TileLayer.prototype.onRemove.call(this, map);
            },
            _dlOnMove: function () {
                var self = this;
                clearTimeout(this._dlMoveTimer);
                this._dlMoveTimer = setTimeout(function () { self._dlResolve(); }, 400);
            },
            /* The 3D view does not move the 2D map: follow its camera too, so
             * the release on screen is the one nearest the date at the centre
             * the user is looking at. */
            _dlWatch3D: function () {
                var self = this;
                if (this._dl3dBound || !root || typeof root.addEventListener !== 'function') return;
                this._dl3dBound = true;
                this._dlOn3DReady = function () {
                    var map3d = root.DetectLabMap3D && typeof root.DetectLabMap3D.getMap === 'function' ? root.DetectLabMap3D.getMap() : null;
                    if (!map3d || typeof map3d.on !== 'function') return;
                    self._dlMap3d = map3d;
                    map3d.on('moveend', self._dlOnMove3D = function () { self._dlResolve(); });
                    self._dlResolve();
                };
                this._dlOn3DClosed = function () {
                    if (self._dlMap3d && self._dlOnMove3D) self._dlMap3d.off('moveend', self._dlOnMove3D);
                    self._dlMap3d = null;
                };
                root.addEventListener('detectlab:3d-ready', this._dlOn3DReady);
                root.addEventListener('detectlab:3d-closed', this._dlOn3DClosed);
            },
            _dlUnwatch3D: function () {
                if (!this._dl3dBound) return;
                this._dl3dBound = false;
                this._dlOn3DClosed();
                root.removeEventListener('detectlab:3d-ready', this._dlOn3DReady);
                root.removeEventListener('detectlab:3d-closed', this._dlOn3DClosed);
            },
            _dlCancel: function () {
                clearTimeout(this._dlMoveTimer);
                if (this._dlJob) { this._dlJob.cancel(); this._dlJob = null; }
            },
            _dlCentre: function () {
                /* 3D first: while it is open the hidden 2D map is not where the
                 * user is looking. */
                var viewer = root && root.DetectLabMap3D;
                var map3d = viewer && typeof viewer.isOpen === 'function' && viewer.isOpen() && typeof viewer.getMap === 'function' ? viewer.getMap() : null;
                if (map3d && typeof map3d.getCenter === 'function' && typeof map3d.getZoom === 'function') {
                    var p = map3d.getCenter();
                    return { lat: p.lat, lng: p.lng, zoom: map3d.getZoom() };
                }
                var map = this._map;
                if (map) {
                    var c = map.getCenter();
                    return { lat: c.lat, lng: c.lng, zoom: map.getZoom() };
                }
                return null;
            },
            _dlResolve: function () {
                var at = this._dlCentre();
                if (!at) return;
                this._dlCancel();
                var self = this;
                var job = wbResolve(at.lat, at.lng, at.zoom, this._dlDateMs, function (item) {
                    if (self._dlJob !== job) return;
                    if (self._dlItem !== item) {
                        self._dlItem = item;
                        self._dlRev = (self._dlRev | 0) + 1;
                        if (self._map) self.redraw();
                    }
                    emit('wayback');
                });
                this._dlJob = job;
            },
            _dlApplyDate: function (ms) {
                this._dlDateMs = ms == null ? null : ms;
                this._dlResolve();
            }
        });
        var layer = new Layer(BLANK_TEMPLATE, o);
        layer._dlDateMs = null;
        return layer;
    }

    /* A tile the layer is still drawing when Leaflet (or the 3D mirror) drops
     * it: cancelled, so a long queue does not keep working for nothing. */
    function unloadJobs(layer) {
        layer._dlJobs = Object.create(null);
        layer.on('tileunload', function (event) {
            var c = event && event.coords;
            if (!c) return;
            var key = c.z + '/' + c.x + '/' + c.y;
            var job = layer._dlJobs[key];
            if (!job) return;
            job.cancelled = true;
            if (job.controller) { try { job.controller.abort(); } catch (e) { /* already gone */ } }
            delete layer._dlJobs[key];
        });
    }

    function geLayer(Leaflet, def, o) {
        o.tileSize = 256;
        o.keepBuffer = 1;
        var Layer = Leaflet.GridLayer.extend({
            createTile: function (coords, done) {
                var size = this.getTileSize();
                var canvas = document.createElement('canvas');
                canvas.width = size.x;
                canvas.height = size.y;
                var job = { cancelled: false, controller: typeof AbortController === 'function' ? new AbortController() : null };
                this._dlJobs[coords.z + '/' + coords.x + '/' + coords.y] = job;
                var owner = this._dlSelf || this;
                var src = geSource();
                if (!src) { done(null, canvas); return canvas; }
                src.getMercatorTile(coords.z, coords.x, coords.y, job.controller ? job.controller.signal : null, this._dlHd)
                    .then(function (picture) {
                        if (job.cancelled) return;            /* nobody is waiting */
                        if (picture) {
                            try { canvas.getContext('2d').drawImage(picture, 0, 0, size.x, size.y); } catch (e) { /* blank tile */ }
                        }
                        done(null, canvas);
                    }, function (error) {
                        if (job.cancelled) return;
                        try { owner.fire('tileerror', { error: error, coords: coords, tile: canvas }); } catch (e) { /* nobody listens */ }
                        done(null, canvas);
                    });
                return canvas;
            }
        });
        var layer = new Layer(o);
        layer._dlSelf = layer;
        unloadJobs(layer);
        /* The 512 px build (Keyhole level z + 1) is what a HiDPI screen can
         * show; a 1× screen gains nothing from four times the requests. */
        layer._dlHd = !!(root && root.devicePixelRatio > 1.25);
        /* The date lives here, not on the instance: the 3D mirror asks for a
         * tile through a prototype shim, which must not get a source of its
         * own (or a date of its own). */
        layer._dlApplyDate = function (ms) {
            var src = geSource();
            if (src) src.setDate(ms);
            layer._dlRev = (layer._dlRev | 0) + 1;
            if (layer._map) layer.redraw();
        };
        return layer;
    }

    function libertyLayer(Leaflet, def, o) {
        o.tileSize = 256;
        var Layer = Leaflet.GridLayer.extend({
            createTile: function (coords, done) {
                var size = this.getTileSize();
                var canvas = document.createElement('canvas');
                canvas.width = size.x;
                canvas.height = size.y;
                var token = { cancelled: false };
                this._dlJobs[coords.z + '/' + coords.x + '/' + coords.y] = token;
                libertyRender(coords.z, coords.x, coords.y, token).then(function (picture) {
                    if (token.cancelled) return;
                    if (picture) {
                        /* The hidden map is LIBERTY_VIEW wide and centred on
                         * the tile: copy its middle 256 px. */
                        var scale = picture.width / LIBERTY_VIEW;
                        var margin = (LIBERTY_VIEW - 256) / 2;
                        try {
                            canvas.getContext('2d').drawImage(picture, margin * scale, margin * scale, 256 * scale, 256 * scale, 0, 0, size.x, size.y);
                        } catch (e) { /* blank tile */ }
                    }
                    done(null, canvas);
                }, function () {
                    if (token.cancelled) return;
                    done(null, canvas);
                });
                return canvas;
            }
        });
        var layer = new Layer(o);
        layer._dlSelf = layer;
        unloadJobs(layer);
        /* The 3D view installs Liberty's vector sources and layers in its own
         * MapLibre style: a raster copy of the same map would only be a second,
         * blurrier drawing of it. */
        layer._dl3dSkip = true;
        return layer;
    }

    /**
     * The Leaflet layer of a basemap key ('none' has none). opts: pane,
     * opacity, minZoom, maxZoom, maxNativeZoom, attribution.
     */
    function createLayer(key, opts) {
        var Leaflet = root && root.L;
        var def = source(key);
        if (!Leaflet || !def || key === 'none') return null;
        var o = tileOptions(def, opts || {});
        var layer;
        if (key === 'bing') layer = bingLayer(Leaflet, def, o);
        else if (key === 'hls') layer = hlsLayer(Leaflet, def, o);
        else if (key === 'esri') layer = esriLayer(Leaflet, def, o);
        else if (key === 'wayback') layer = waybackLayer(Leaflet, def, o);
        else if (key === 'ge') layer = geLayer(Leaflet, def, o);
        else if (key === 'osm') layer = libertyLayer(Leaflet, def, o);
        else layer = Leaflet.tileLayer(def.url, o);
        /* The mirror's revision: bumped whenever what a tile URL means
         * changes (a date), so the 3D deck asks for the tiles again. */
        layer._dlBasemapKey = key;
        layer._dlRev = 0;
        (layers[key] = layers[key] || []).push(layer);
        if (def.dated) {
            /* No date = newest. Wayback resolves that to the newest release at
             * the place; the others take today as the target. */
            var ms = (key === 'wayback' && !getDate(key)) ? null : dateMsOf(key);
            if (typeof layer._dlApplyDate === 'function') layer._dlApplyDate(ms);
        }
        return layer;
    }

    /* ── Google Earth Historical: one shared source for the date lists ──── */
    var geShared = null;
    function geSource() {
        if (!geShared) {
            var api = root && root.DetectLabGEHistorical;
            geShared = api ? api.create({}) : null;
        }
        return geShared;
    }
    function geListDates(lng, lat, zoom) {
        var src = geSource();
        if (!src) return Promise.resolve([]);
        return src.listDates(lng, lat, zoom).catch(function () { return []; });
    }

    return {
        SOURCES: SOURCES,
        ROWS: ROWS,
        HISTORICAL: HISTORICAL,
        KEYS: SOURCES.map(function (s) { return s.key; }),
        DEFAULT: DEFAULT,
        source: source,
        isHistorical: isHistorical,
        foldValue: foldValue,
        normalizeKey: normalizeKey,
        lastHistorical: getLastHistorical,
        setLastHistorical: setLastHistorical,
        quadkey: quadkey,
        staticTileUrl: staticTileUrl,
        createLayer: createLayer,
        getDate: getDate,
        setDate: setDate,
        dateMsOf: dateMsOf,
        today: todayStr,
        onChange: onChange,
        wayback: {
            catalog: wbCatalog,
            walk: wbWalk,
            captureMeta: wbCaptureMeta,
            captureDate: wbCaptureDate,
            resolve: wbResolve,
            listDates: wbListDates,
            tileUrl: wbTileUrl,
            /* The release the live layer is serving at the map centre. */
            current: function () {
                var list = layers.wayback || [];
                var layer = null;
                for (var i = list.length - 1; i >= 0; i -= 1) {
                    if (list[i]._map) { layer = list[i]; break; }
                }
                if (!layer) layer = list[list.length - 1] || null;
                return layer ? { item: layer._dlItem || null, pending: !!layer._dlJob, target: layer._dlDateMs == null ? null : layer._dlDateMs } : null;
            }
        },
        hls: { tileUrl: hlsTileUrl, listDates: hlsListDates },
        ge: { source: geSource, listDates: geListDates },
        bing: { captureDate: bingCaptureDate },
        esri: { captureDate: esriCaptureDate },
        liberty: { STYLE_URL: LIBERTY_STYLE_URL, style: libertyStyle, loadMapLibre: loadMapLibre },
        /* The suite swaps the network out. */
        _setFetch: function (fn) { doFetch = fn; }
    };
}));
