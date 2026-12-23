/* =====================================================================
 * terrain-sources.js — the engine of the Sources section (Terrain,
 * Basemaps and Overlays, Sources Coverage).
 * ---------------------------------------------------------------------
 * No DOM and no Leaflet in here: the browser hands the functions the
 * environment they need (`env.fetch`, `env.fetchBytes`, `env.mvtDecode`,
 * `env.terrainRasterSources`), and the Node test drives the same code
 * with stand-ins. The UI (js/terrain-sources-ui.js) owns the sheet, the
 * map layers and what is stored in the browser.
 *
 * The section follows Iconem's terrain-viewer (MIT): the same three
 * parts, the same switches, the same vocabulary. What is specific to
 * DetectLab is named as such in the comments.
 * ===================================================================== */
(function (root) {
    'use strict';

    var LIB = (root && root.DETECTLAB_SOURCE_LIBRARY) ||
        (typeof require === 'function' ? require('./terrain-sources-library.js') : null) ||
        { terrain: [], basemap: [], mapterhornBest: {} };

    var EARTH = 40075016.686;
    var rad = function (deg) { return (deg * Math.PI) / 180; };
    var clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
    var isNum = function (v) { return typeof v === 'number' && isFinite(v); };

    /* ═══════════════════════════════════════════════════════════════════
     *  GROUND RESOLUTION — declared, else one pixel at the max zoom
     * ═══════════════════════════════════════════════════════════════════ */
    function gsdFromZoom(maxzoom, latDeg, tileSize) {
        return (EARTH * Math.cos(rad(latDeg || 0))) / ((tileSize || 256) * Math.pow(2, maxzoom));
    }
    /** {m, estimated, zoom} or null when the source says neither. */
    function sourceGsd(s, latDeg) {
        if (!s) return null;
        if (isNum(s.resolutionM) && s.resolutionM > 0) return { m: s.resolutionM, estimated: false };
        if (isNum(s.maxzoom) && s.maxzoom > 0) return { m: gsdFromZoom(s.maxzoom, latDeg || 0, s.tileSize || 256), estimated: true, zoom: s.maxzoom };
        return null;
    }
    function gsdLabel(g) { return g < 1 ? Math.round(g * 100) + ' cm' : g < 10 ? (+g.toFixed(1)) + ' m' : Math.round(g) + ' m'; }
    /** "~1.2 m/px (zoom 17)" for an estimate, "50 cm/px" for a declared grid. */
    function gsdText(e) { return e ? (e.estimated ? '~' + gsdLabel(e.m) + '/px (zoom ' + e.zoom + ')' : gsdLabel(e.m) + '/px') : ''; }
    /** Metres per pixel for ordering (finest first): declared grid, else a pixel at the max zoom. */
    function coverageGsdMeters(p, lat) {
        if (!p) return Infinity;
        if (isNum(p.resolutionM)) return p.resolutionM;
        if (!isNum(p.maxzoom)) return Infinity;
        return gsdFromZoom(p.maxzoom, lat || 0, p.tileSize || 256);
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  TERRAIN CATALOG
     * ═══════════════════════════════════════════════════════════════════ */
    var SERVED_AS = {
        'terrarium': 'Terrarium RGB tiles',
        'terrainrgb': 'Terrain-RGB tiles',
        'lerc': 'LERC float tiles',
        'quantized-mesh': 'Quantized mesh (Cesium ion)',
        'gem15': '15 m COG cells (GEM-15)',
        'tilejson': 'TileJSON'
    };
    /* What the built-in elevation sources are, beyond what
     * window.terrainRasterSources() says (tiles, zoom, attribution). */
    var BUILTIN_TERRAIN = {
        mapterhorn: {
            name: 'World hillshade - Terrarium',
            infoUrl: 'https://mapterhorn.com/',
            attribution: '© World hillshade',
            attributionNote: 'World hillshade is made of open national DEMs: its attribution page lists the line of each, name the ones under your view.',
            licenseName: "Each source's own open licence",
            licenseUrl: 'https://mapterhorn.com/attribution/',
            description: 'World hillshade terrain tiles with Terrarium encoding: a worldwide pyramid on 512 px tiles (Copernicus GLO-30 with national LiDAR swaps). Sparse at the low zooms: a tile it does not have answers 404 and the parent stands in.'
        },
        esri: {
            name: 'Esri World Elevation - LERC',
            infoUrl: 'https://www.arcgis.com/home/item.html?id=0c69ba5a5d254118841d43f03aa3e97d',
            attribution: 'Sources: Vantor, Airbus DS, USGS, NGA, NASA, CGIAR, GEBCO, N Robinson, NCEAS, NLS, OS, NMA, Geodatastyrelsen and the GIS User Community',
            licenseName: 'Esri Master License Agreement and terms of use',
            licenseUrl: 'https://goto.arcgis.com/termsofuse/viewsummary',
            description: "Esri's global best-available blend, TopoBathy variant: land AND seafloor as one continuous surface. Served as LERC, Esri's own float raster codec, decoded in the browser. Orthometric, keyless; check Esri's Terms of Use before publishing with it."
        },
        aws: {
            name: 'AWS Terrain - Terrarium Mapzen',
            infoUrl: 'https://registry.opendata.aws/terrain-tiles/',
            attribution: 'Terrain Tiles (Mapzen, AWS Open Data): SRTM, GMTED, ETOPO1, NED, EDNA, EU-DEM, ArcticDEM and the national sources Tilezen Joerd lists',
            licenseName: "Each source's own open terms",
            licenseUrl: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
            citation: 'Mapzen, a Linux Foundation project (2018). Terrain Tiles (Version 1.0) [Dataset]. Registry of Open Data on AWS. https://doi.org/10.60489/RODA.6W7PSW',
            doi: '10.60489/RODA.6W7PSW',
            description: 'AWS Terrain Tiles - Open Data Registry (Mapzen Terrarium encoding), 256 px tiles to z15, bathymetry included.'
        },
        mapbox: {
            name: 'Mapbox - TerrainRGB',
            infoUrl: 'https://docs.mapbox.com/data/tilesets/reference/mapbox-terrain-dem-v1/',
            attribution: '© Mapbox © OpenStreetMap',
            licenseName: 'Mapbox Terms of Service (logo and text credit required)',
            licenseUrl: 'https://docs.mapbox.com/help/dive-deeper/attribution/',
            description: 'Mapbox Terrain DEM v1 with TerrainRGB encoding. Needs a Mapbox key (window.DETECTLAB_MAP3D.terrain.mapboxKey).'
        },
        maptiler: {
            name: 'MapTiler - TerrainRGB',
            infoUrl: 'https://www.maptiler.com/terrain/',
            attribution: '© MapTiler © OpenStreetMap contributors',
            licenseName: 'MapTiler terms (credit always visible)',
            licenseUrl: 'https://www.maptiler.com/copyright/',
            description: 'MapTiler terrain tiles with TerrainRGB encoding. Needs a MapTiler key (window.DETECTLAB_MAP3D.terrain.key).'
        },
        cesium: {
            name: 'Cesium World Terrain - quantized mesh',
            infoUrl: 'https://cesium.com/platform/cesium-ion/content/cesium-world-terrain/',
            attribution: 'Cesium World Terrain, Cesium ion',
            attributionNote: 'Show the Cesium ion logo, and the data credits Cesium lists for the view.',
            licenseName: 'Cesium ion Terms of Service (logo and data credits required)',
            licenseUrl: 'https://cesium.com/learn/ion/content-usage-and-attribution-guide/',
            description: 'Cesium ion asset 1, rasterised per tile in the browser. Heights are ELLIPSOIDAL, not orthometric. Needs a Cesium ion token (window.DETECTLAB_MAP3D.terrain.cesiumIonKey).'
        },
        gem15: {
            name: 'Google GEM-15 DTM',
            infoUrl: 'https://github.com/google-research/google-research/tree/master/gem',
            attribution: 'Google Research · GEM-15 DTM (experimental), CC BY 4.0',
            licenseName: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            description: 'Google Research GEM-15: a 15 m digital terrain model from z7 to z13, read as 15 m COG cells in the browser.'
        },
        configured: {
            name: 'The 3D view\'s own DEM',
            description: 'Whatever window.DETECTLAB_MAP3D.terrain.tiles names: the provider the 3D view was configured with.'
        }
    };

    /** The built-in elevation sources, as catalog entries. */
    function builtinTerrains(env) {
        var sources = env && typeof env.terrainRasterSources === 'function' ? env.terrainRasterSources() : {};
        return Object.keys(sources).map(function (id) {
            var s = sources[id] || {}, info = BUILTIN_TERRAIN[id] || {};
            var type = s.encoding === 'mapbox' ? 'terrainrgb' : s.encoding === 'lerc' ? 'lerc'
                : s.protocol === 'cesium' ? 'quantized-mesh' : s.protocol === 'gem15' ? 'gem15' : 'terrarium';
            return {
                id: id, builtin: true, name: info.name || s.label || id, type: type, servedAs: SERVED_AS[type] || type,
                url: (s.tiles && s.tiles[0]) || '', tileSize: s.tileSize || 256, minzoom: s.minzoom || 0, maxzoom: s.maxzoom,
                bounds: null, attribution: info.attribution || s.attribution || '', attributionNote: info.attributionNote || '',
                licenseName: info.licenseName || '', licenseUrl: info.licenseUrl || '', infoUrl: info.infoUrl || '',
                description: info.description || '', citation: info.citation || '', doi: info.doi || '',
                sparse: !!s.sparse, missingKey: !!s.missingKey, protocol: s.protocol || null
            };
        });
    }

    /** What js/terrain-tiles.js needs to read a catalog entry as elevation. */
    function engineSource(entry) {
        if (!entry || !entry.url) return { label: (entry && entry.name) || '', tiles: [], maxzoom: 0, minzoom: 0, attribution: '' };
        return {
            label: entry.name, tiles: [entry.url], tileSize: entry.tileSize || 256,
            encoding: entry.type === 'terrainrgb' ? 'mapbox' : 'terrarium',
            minzoom: entry.minzoom || 0, maxzoom: entry.maxzoom, attribution: entry.attribution || '',
            sparse: false, missingKey: false
        };
    }

    var BOUNDS_RE = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;
    /** "w,s,e,n" → [w,s,e,n] or null. */
    function parseBounds(text) {
        var m = BOUNDS_RE.exec(String(text == null ? '' : text));
        if (!m) return null;
        var b = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
        if (!(b[0] < b[2] && b[1] < b[3]) || Math.abs(b[0]) > 180 || Math.abs(b[2]) > 180 || Math.abs(b[1]) > 90 || Math.abs(b[3]) > 90) return null;
        return b;
    }
    function cleanBounds(b) {
        if (!Array.isArray(b) || b.length !== 4 || !b.every(isNum)) return null;
        if (!(b[0] < b[2] && b[1] < b[3])) return null;
        return [clamp(b[0], -180, 180), clamp(b[1], -90, 90), clamp(b[2], -180, 180), clamp(b[3], -90, 90)];
    }
    function httpUrl(u) { return /^https?:\/\/[^\s]+$/.test(String(u || '')); }
    function xyzTemplate(u) { return httpUrl(u) && /\{z\}/.test(u) && /\{x\}/.test(u) && /\{y\}/.test(u); }
    /** As xyzTemplate, and a bottom-left origin ({-y}) too: the tile client flips those rows itself. */
    function rasterTemplate(u) { return httpUrl(u) && /\{z\}/.test(u) && /\{x\}/.test(u) && /\{-?y\}/.test(u); }
    function text(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 400); }

    /** Validate a terrain source of the user's own. `errors` names the fields. */
    function normalizeTerrainSource(input) {
        var s = input || {}, errors = {};
        var type = ['terrarium', 'terrainrgb', 'tilejson'].indexOf(s.type) >= 0 ? s.type : '';
        if (!text(s.name, 120)) errors.name = 'Name is required.';
        if (!type) errors.type = 'Choose Terrarium, Terrain-RGB or TileJSON.';
        var url = text(s.url, 600);
        if (type === 'tilejson' ? !httpUrl(url) : !xyzTemplate(url)) errors.url = type === 'tilejson' ? 'A TileJSON address (https://…).' : 'An XYZ template with {z}, {x} and {y}.';
        var tileSize = Number(s.tileSize) === 512 ? 512 : 256;
        var maxzoom = s.maxzoom === '' || s.maxzoom == null ? null : Math.round(Number(s.maxzoom));
        if (maxzoom != null && !(isNum(maxzoom) && maxzoom >= 0 && maxzoom <= 22)) errors.maxzoom = 'A zoom between 0 and 22.';
        var minzoom = s.minzoom === '' || s.minzoom == null ? 0 : Math.round(Number(s.minzoom));
        if (!isNum(minzoom) || minzoom < 0 || minzoom > 22) errors.minzoom = 'A zoom between 0 and 22.';
        var bounds = s.bounds === '' || s.bounds == null ? null : (Array.isArray(s.bounds) ? cleanBounds(s.bounds) : parseBounds(s.bounds));
        if (bounds === null && s.bounds !== '' && s.bounds != null && !(Array.isArray(s.bounds) && s.bounds.length === 0)) errors.bounds = 'West, south, east, north — or leave empty for worldwide.';
        var resolutionM = s.resolutionM === '' || s.resolutionM == null ? null : Number(s.resolutionM);
        if (resolutionM != null && !(isNum(resolutionM) && resolutionM > 0)) errors.resolutionM = 'The grid in metres, or leave empty.';
        if (s.infoUrl && !httpUrl(s.infoUrl)) errors.infoUrl = 'An http(s) address, or leave empty.';
        if (Object.keys(errors).length) return { ok: false, errors: errors };
        return {
            ok: true,
            source: {
                id: text(s.id, 80) || 'custom-' + Date.now().toString(36), name: text(s.name, 120), type: type, url: url,
                tileSize: tileSize, minzoom: minzoom, maxzoom: maxzoom, bounds: bounds, resolutionM: resolutionM,
                attribution: text(s.attribution, 400), infoUrl: text(s.infoUrl, 400), licenseName: text(s.licenseName, 200),
                licenseUrl: text(s.licenseUrl, 400), citation: text(s.citation, 400), doi: text(s.doi, 120),
                description: text(s.description, 1200), resolved: s.resolved || null
            }
        };
    }

    /** Validate a raster basemap or overlay of the user's own. */
    function normalizeRasterSource(input) {
        var s = input || {}, errors = {};
        var role = s.role === 'basemap' ? 'basemap' : 'overlay';
        var type = s.type === 'wms' ? 'wms' : 'xyz';
        if (!text(s.name, 120)) errors.name = 'Name is required.';
        var url = text(s.url, 800);
        var wms = type === 'wms' ? wmsParams(url) : null;
        var base = wms ? wms.base : url;
        if (type === 'xyz' && !rasterTemplate(url)) errors.url = 'An XYZ template with {z}, {x} and {y}.';
        if (type === 'wms' && !httpUrl(base)) errors.url = 'A WMS GetMap address (https://…).';
        var layers = text(s.layers, 300) || (wms && wms.layers) || '';
        if (type === 'wms' && !layers) errors.layers = 'The WMS layer name(s).';
        var maxzoom = s.maxzoom === '' || s.maxzoom == null ? null : Math.round(Number(s.maxzoom));
        if (maxzoom != null && !(isNum(maxzoom) && maxzoom >= 0 && maxzoom <= 22)) errors.maxzoom = 'A zoom between 0 and 22.';
        var minzoom = s.minzoom === '' || s.minzoom == null ? 0 : Math.round(Number(s.minzoom));
        if (!isNum(minzoom) || minzoom < 0 || minzoom > 22) errors.minzoom = 'A zoom between 0 and 22.';
        var opacity = s.opacity === '' || s.opacity == null ? 100 : Math.round(Number(s.opacity));
        if (!isNum(opacity) || opacity < 0 || opacity > 100) errors.opacity = '0 to 100 %.';
        var alphaMode = ['served', 'opaque', 'multiply', 'screen'].indexOf(s.alphaMode) >= 0 ? s.alphaMode : 'served';
        var bounds = s.bounds === '' || s.bounds == null ? null : (Array.isArray(s.bounds) ? cleanBounds(s.bounds) : parseBounds(s.bounds));
        if (bounds === null && s.bounds !== '' && s.bounds != null && !(Array.isArray(s.bounds) && s.bounds.length === 0)) errors.bounds = 'West, south, east, north — or leave empty for worldwide.';
        if (s.infoUrl && !httpUrl(s.infoUrl)) errors.infoUrl = 'An http(s) address, or leave empty.';
        if (Object.keys(errors).length) return { ok: false, errors: errors };
        return {
            ok: true,
            source: {
                id: text(s.id, 80) || 'raster-' + Date.now().toString(36), name: text(s.name, 120), role: role, type: type, url: base, tms: !!s.tms,
                layers: type === 'wms' ? layers : '', format: text(s.format, 80) || (wms && wms.format) || 'image/png',
                transparent: s.transparent == null ? (wms ? wms.transparent : role === 'overlay') : !!s.transparent,
                version: (wms && wms.version) || '1.1.1', srs: (wms && wms.srs) || 'EPSG:3857', styles: (wms && wms.styles) || '',
                extra: (wms && wms.extra) || {},
                minzoom: minzoom, maxzoom: maxzoom, opacity: opacity, alphaMode: alphaMode, bounds: bounds,
                attribution: text(s.attribution, 400), infoUrl: text(s.infoUrl, 400), licenseName: text(s.licenseName, 200),
                licenseUrl: text(s.licenseUrl, 400), citation: text(s.citation, 400), doi: text(s.doi, 120),
                description: text(s.description, 1200), libraryGroup: text(s.libraryGroup, 60), provider: text(s.provider, 40)
            }
        };
    }

    /** A WMS GetMap template → what L.tileLayer.wms needs. */
    function wmsParams(template) {
        var out = { base: '', layers: '', format: 'image/png', transparent: true, version: '1.1.1', srs: 'EPSG:3857', styles: '', extra: {} };
        var q = String(template || '').indexOf('?');
        if (q < 0) { out.base = String(template || ''); return out; }
        out.base = template.slice(0, q);
        template.slice(q + 1).split('&').forEach(function (pair) {
            if (!pair) return;
            var eq = pair.indexOf('='), key = decodeURIComponent((eq < 0 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '));
            var value = eq < 0 ? '' : decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
            var k = key.toLowerCase();
            if (k === 'layers') out.layers = value;
            else if (k === 'format') out.format = value;
            else if (k === 'transparent') out.transparent = /^(1|true|yes)$/i.test(value);
            else if (k === 'version') out.version = value;
            else if (k === 'srs' || k === 'crs') out.srs = value;
            else if (k === 'styles') out.styles = value;
            else if (k !== 'service' && k !== 'request' && k !== 'bbox' && k !== 'width' && k !== 'height') out.extra[key] = value;
        });
        return out;
    }

    /** A TileJSON address → { tiles, minzoom, maxzoom, bounds, attribution }. */
    function resolveTileJson(url, env) {
        var doFetch = env && env.fetch;
        if (typeof doFetch !== 'function') return Promise.reject(new Error('No fetch available.'));
        return doFetch(url).then(function (res) {
            if (!res.ok) throw new Error('TileJSON ' + res.status);
            return res.json();
        }).then(function (data) {
            if (!data || !Array.isArray(data.tiles) || !data.tiles.length || !xyzTemplate(data.tiles[0])) throw new Error('This TileJSON names no XYZ tiles.');
            return {
                url: data.tiles[0], minzoom: data.minzoom || 0, maxzoom: isNum(data.maxzoom) ? data.maxzoom : null,
                bounds: cleanBounds(data.bounds), attribution: text(data.attribution, 400)
            };
        });
    }

    /* ── how a source compares with World hillshade (terrain-viewer's verdicts) ── */
    var GLO30 = (LIB.mapterhornBest && LIB.mapterhornBest.GLOBAL) || 30;
    var ISO_RE = /^([A-Z]{3}) - /;
    function compareWithMapterhorn(source, metric) {
        var ours = source && (metric === 'bulk' ? (source.bulkResolutionM != null ? source.bulkResolutionM : source.resolutionM) : source.resolutionM);
        if (!isNum(ours)) return null;
        var name = String((source && source.name) || '');
        if (/^ART - /.test(name)) return null;
        if (/bathymetr/i.test(name)) return { verdict: 'new', ours: ours, theirs: GLO30 };
        if (/bare-earth DTM from the GLO-30/i.test(name)) return { verdict: 'bareearth', ours: ours, theirs: GLO30 };
        var iso = name.indexOf('Global - ') === 0 ? 'GLOBAL' : (ISO_RE.exec(name) || [])[1];
        var national = iso ? LIB.mapterhornBest[iso] : undefined;
        if (national === undefined || national >= GLO30) {
            if (ours < GLO30) return { verdict: 'new', ours: ours, theirs: GLO30 };
            return { verdict: ours > GLO30 ? 'coarser' : 'same', ours: ours, theirs: GLO30 };
        }
        if (ours < national) return { verdict: 'finer', ours: ours, theirs: national };
        if (ours > national) return { verdict: 'coarser', ours: ours, theirs: national };
        return { verdict: 'same', ours: ours, theirs: national };
    }
    function formatRes(m) { return (m < 1 ? String(m) : String(Math.round(m))) + ' m'; }

    /* ═══════════════════════════════════════════════════════════════════
     *  TEXT SEARCH — separators do not count; typos only when nothing matched
     * ═══════════════════════════════════════════════════════════════════ */
    function fold(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
    function squash(s) { return s.replace(/[^a-z0-9]+/g, ''); }
    function queryWords(query) { return fold(query).split(/\s+/).map(squash).filter(Boolean); }
    function prepare(textValue) {
        var words = fold(textValue).split(/[^a-z0-9]+/).filter(Boolean);
        return { squashed: words.join(''), words: words };
    }
    function editDistance(a, b, max) {
        if (Math.abs(a.length - b.length) > max) return max + 1;
        var prev2 = [], prev = [], j;
        for (j = 0; j <= b.length; j++) prev.push(j);
        for (var i = 1; i <= a.length; i++) {
            var row = [i], best = i;
            for (j = 1; j <= b.length; j++) {
                var cost = a[i - 1] === b[j - 1] ? 0 : 1;
                var v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
                row.push(v);
                if (v < best) best = v;
            }
            if (best > max) return max + 1;
            prev2 = prev;
            prev = row;
        }
        return prev[b.length];
    }
    function fuzzyWord(word, row) {
        if (row.squashed.indexOf(word) >= 0) return true;
        if (word.length < 4) return false;
        var max = word.length >= 8 ? 2 : 1;
        for (var i = 0; i < row.words.length; i++) {
            if (editDistance(word, row.words[i], max) <= max) return true;
            if (i + 1 < row.words.length && editDistance(word, row.words[i] + row.words[i + 1], max) <= max) return true;
        }
        return false;
    }
    /** The rows whose text holds every word of the query; near misses only when nothing matched. */
    function searchLibrary(rows, textOf, query) {
        var words = queryWords(query);
        if (!words.length) return rows.slice();
        var prepared = rows.map(function (r) { return prepare(textOf(r)); });
        var exact = rows.filter(function (r, i) { return words.every(function (w) { return prepared[i].squashed.indexOf(w) >= 0; }); });
        if (exact.length) return exact;
        return rows.filter(function (r, i) { return words.every(function (w) { return fuzzyWord(w, prepared[i]); }); });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  QUERY CACHE — one answer per catalog, rounded view and window
     * ═══════════════════════════════════════════════════════════════════ */
    /** The view's extent as a key: each side snapped to about 1/64 of the larger side. */
    function bboxKey(bbox) {
        var span = Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1], 1e-9);
        var step = Math.pow(2, Math.floor(Math.log2(span / 64)));
        var r = function (v) { return Math.round(v / step); };
        return step + ':' + r(bbox[0]) + ',' + r(bbox[1]) + ',' + r(bbox[2]) + ',' + r(bbox[3]);
    }
    function abortError() { var e = new Error('Aborted'); e.name = 'AbortError'; return e; }
    function createQueryCache(options) {
        var ttlMs = (options && options.ttlMs) || 10 * 60 * 1000, max = (options && options.max) || 300;
        var now = (options && options.now) || function () { return Date.now(); };
        var entries = new Map(), values = new Map();
        var fresh = function (e) { return e.at === undefined || now() - e.at < ttlMs; };
        function trim() {
            while (entries.size > max) {
                var k = entries.keys().next().value;
                entries.delete(k);
                values.delete(k);
            }
        }
        return {
            get: function (key, run, signal) {
                if (signal && signal.aborted) return Promise.reject(abortError());
                var e = entries.get(key);
                if (e && !fresh(e)) { entries.delete(key); values.delete(key); e = undefined; }
                if (e) { entries.delete(key); entries.set(key, e); }
                else {
                    var ctrl = typeof AbortController === 'function' ? new AbortController() : { abort: function () {}, signal: null };
                    var entry = { ctrl: ctrl, waiting: 0, at: undefined, promise: null };
                    var started;
                    try { started = run(ctrl.signal); } catch (error) { started = Promise.reject(error); }
                    entry.promise = Promise.resolve(started).then(function (v) {
                        entry.at = now();
                        if (entries.get(key) === entry) values.set(key, v);
                        return v;
                    }, function (err) {
                        if (entries.get(key) === entry) { entries.delete(key); values.delete(key); }
                        throw err;
                    });
                    entry.promise.catch(function () {});
                    entries.set(key, entry);
                    trim();
                    e = entry;
                }
                var current = e;
                if (current.at !== undefined) return current.promise;
                current.waiting++;
                if (!signal) return current.promise;
                return new Promise(function (resolve, reject) {
                    var done = false;
                    var leave = function () {
                        if (done) return;
                        done = true;
                        current.waiting--;
                        reject(abortError());
                        if (current.waiting <= 0 && current.at === undefined) {
                            current.ctrl.abort();
                            if (entries.get(key) === current) entries.delete(key);
                        }
                    };
                    signal.addEventListener('abort', leave, { once: true });
                    current.promise.then(function (v) {
                        if (done) return;
                        done = true;
                        current.waiting--;
                        signal.removeEventListener('abort', leave);
                        resolve(v);
                    }, function (err) {
                        if (done) return;
                        done = true;
                        current.waiting--;
                        signal.removeEventListener('abort', leave);
                        reject(err);
                    });
                });
            },
            peek: function (key) {
                var e = entries.get(key);
                return e && e.at !== undefined && fresh(e) ? values.get(key) : undefined;
            },
            clear: function () { entries.clear(); values.clear(); },
            get size() { return entries.size; }
        };
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  OVERLAP WITH THE VIEW — the ranking key of the search results
     * ═══════════════════════════════════════════════════════════════════ */
    function polygonRings(geometry) {
        if (!geometry) return null;
        if (geometry.type === 'Polygon') return [geometry.coordinates];
        if (geometry.type === 'MultiPolygon') return geometry.coordinates;
        return null;
    }
    function ringArea(ring) {
        var a = 0;
        for (var i = 1; i < ring.length; i++) a += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
        return a / 2;
    }
    function pointInRing(p, ring) {
        var inside = false;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            var a = ring[i], b = ring[j];
            if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        return inside;
    }
    function pointInPolygon(p, rings) {
        if (!rings.length || !pointInRing(p, rings[0])) return false;
        for (var i = 1; i < rings.length; i++) if (pointInRing(p, rings[i])) return false;
        return true;
    }
    /** Sutherland–Hodgman: the part of a ring inside the view rectangle. */
    function clipRing(ring, view) {
        var w = view[0], s = view[1], e = view[2], n = view[3];
        var inside = [
            function (p) { return p[0] >= w; }, function (p) { return p[0] <= e; },
            function (p) { return p[1] >= s; }, function (p) { return p[1] <= n; }
        ];
        var cut = [
            function (a, b) { var t = (w - a[0]) / (b[0] - a[0]); return [w, a[1] + t * (b[1] - a[1])]; },
            function (a, b) { var t = (e - a[0]) / (b[0] - a[0]); return [e, a[1] + t * (b[1] - a[1])]; },
            function (a, b) { var t = (s - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), s]; },
            function (a, b) { var t = (n - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), n]; }
        ];
        var out = ring;
        for (var k = 0; k < 4 && out.length; k++) {
            var input = out;
            out = [];
            for (var i = 0; i < input.length; i++) {
                var a = input[i], b = input[(i + 1) % input.length];
                var ain = inside[k](a), bin = inside[k](b);
                if (ain) out.push(a);
                if (ain !== bin) out.push(cut[k](a, b));
            }
        }
        return out;
    }
    /** { cover, inView, iou, atCentre } of a footprint against the view, or null. */
    function overlapStats(geometry, view, centre) {
        var polys = polygonRings(geometry);
        if (!polys) return null;
        var total = 0, inter = 0, atCentre = false;
        polys.forEach(function (rings) {
            var outer = rings[0];
            if (!outer || outer.length < 3) return;
            var a = Math.abs(ringArea(outer));
            if (!(a > 0)) return;
            total += a;
            var clipped = clipRing(outer, view);
            if (clipped.length >= 3) inter += Math.abs(ringArea(clipped));
            if (centre && pointInPolygon(centre, rings)) atCentre = true;
        });
        var viewArea = Math.max(0, view[2] - view[0]) * Math.max(0, view[3] - view[1]);
        if (!(total > 0) || !(viewArea > 0)) return null;
        inter = Math.min(inter, total, viewArea);
        return {
            cover: Math.min(1, inter / viewArea), inView: Math.min(1, inter / total),
            iou: inter / (total + viewArea - inter), atCentre: atCentre && inter > 0
        };
    }
    var NOT_IN_VIEW = { cover: 0, inView: 0, iou: 0, atCentre: false };
    /** By the footprint when there is one, else by the bounds; the bounds also tell which side of the antimeridian. */
    function itemOverlapStats(bounds, footprint, view, centre) {
        var k = [0, -360, 360].find(function (shift) {
            return bounds[0] <= view[2] + shift && bounds[2] >= view[0] + shift && bounds[1] <= view[3] && bounds[3] >= view[1];
        });
        if (k === undefined) return NOT_IN_VIEW;
        var geometry = footprint || rect(bounds);
        return overlapStats(geometry, [view[0] + k, view[1], view[2] + k, view[3] + k], centre ? [centre[0] + k, centre[1]] : null) || NOT_IN_VIEW;
    }
    function overlapPct(v) { return v >= 0.995 ? '100%' : v <= 0 ? '0%' : v < 0.01 ? '<1%' : Math.round(v * 100) + '%'; }
    function overlapLabel(s) {
        return 'IoU ' + overlapPct(s.iou) + ' · ' + (s.cover >= s.inView
            ? 'covers ' + overlapPct(s.cover) + ' of the view'
            : overlapPct(s.inView) + ' of it in view, ' + overlapPct(s.cover) + ' of the view');
    }
    /** Highest overlap first; resolution breaks ties, finest first. */
    function byOverlap(a, b) {
        return ((b.stats && b.stats.iou) || -1) - ((a.stats && a.stats.iou) || -1) || (a.gsdM === b.gsdM ? 0 : a.gsdM - b.gsdM);
    }
    function geometryBounds(geometry) {
        var b = [Infinity, Infinity, -Infinity, -Infinity];
        var walk = function (c) {
            if (!Array.isArray(c)) return;
            if (isNum(c[0]) && isNum(c[1])) {
                if (c[0] < b[0]) b[0] = c[0];
                if (c[1] < b[1]) b[1] = c[1];
                if (c[0] > b[2]) b[2] = c[0];
                if (c[1] > b[3]) b[3] = c[1];
            } else c.forEach(walk);
        };
        if (geometry) walk(geometry.coordinates);
        return b.every(isNum) ? b : null;
    }
    function rect(b) {
        return { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] };
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  COVERAGE — the tree of footprints, and what they hold for the view
     * ═══════════════════════════════════════════════════════════════════ */
    var OVERLAY_COLORS = {
        mapterhorn: '#8b5cf6', national: '#2563eb', library: '#10b981', yourTerrain: '#ec4899',
        yourBasemaps: '#ef4444', basemapLibrary: '#f59e0b', layers: '#0ea5e9', histLayers: '#a855f7',
        qms: '#0891b2', allmaps: '#d946ef'
    };
    /* One colour per registry group, so the layer groups read apart on the map. */
    var GROUP_COLORS = ['#0ea5e9', '#f97316', '#14b8a6', '#eab308', '#6366f1', '#ec4899', '#84cc16', '#f43f5e', '#a855f7', '#0d9488', '#d97706', '#7c3aed'];
    var HISTORICAL_GROUPS = { 'hist-free': 1, 'hist-premium': 1, 'sat-hist': 1 };
    var VIEW_LEAVES = { mapterhorn: 1, qmsAll: 1, allmapsAll: 1, allmapsRumsey: 1 };

    /** A registry definition's extent as [w, s, e, n] (the registry keeps Leaflet's [[s, w], [n, e]]). */
    function defBbox(def) {
        var b = def && def.bounds;
        if (!Array.isArray(b) || !b.length) return null;
        if (b.length === 4 && b.every(isNum)) return cleanBounds(b);
        if (b.length === 2 && Array.isArray(b[0]) && Array.isArray(b[1]) && b[0].length >= 2 && b[1].length >= 2) {
            return cleanBounds([b[0][1], b[0][0], b[1][1], b[1][0]]);
        }
        return null;
    }
    function defTitle(def, lang) {
        var t = def && def.title;
        if (t && typeof t === 'object') return t[lang] || t.en || t.ro || String(Object.keys(t)[0] ? t[Object.keys(t)[0]] : def.id);
        return String(t || (def && def.id) || '');
    }
    /** A year written in a title ("Valahia 1855", "Satellite 2012"), not after this year. */
    function yearInText(value, now) {
        var re = /(?:^|[^\d.])(1[4-9]\d\d|20\d\d)(?![\d.])/g, m;
        var textValue = String(value || '');
        while ((m = re.exec(textValue))) {
            var y = Number(m[1]);
            if (y >= 1000 && y <= (now || new Date().getUTCFullYear())) return y;
        }
        return null;
    }
    function isHistorical(def) { return !!(HISTORICAL_GROUPS[def.group] || def.panelGroup === 'historical'); }

    /**
     * The tree. ctx: { terrains, rasters, defs, groupLabel(def), lang }.
     * Sections: Terrain, Basemaps · Static, Basemaps · Historical.
     */
    function coverageGroups(ctx) {
        var lang = ctx.lang || 'en', defs = ctx.defs || [];
        var groups = [];
        var add = function (g) { groups.push(g); return g; };
        var terrainLib = (LIB.terrain || []).filter(function (s) { return s.bounds; });
        var basemapLib = (LIB.basemap || []).filter(function (s) { return s.bounds; });

        add({
            section: 'Terrain', key: 'mapterhorn', label: 'World hillshade', color: OVERLAY_COLORS.mapterhorn,
            note: "World hillshade's own coverage tiles: which national source covers each area, where it falls back to Copernicus GLO-30.",
            leaves: [{ id: 'mapterhorn', label: 'World hillshade coverage', color: OVERLAY_COLORS.mapterhorn, url: 'https://mapterhorn.com/', view: true }]
        });
        var lidar = defs.filter(function (d) { return d.group === 'lidar' && defBbox(d); });
        add({
            section: 'Terrain', key: 'national', label: 'National elevation datasets', color: OVERLAY_COLORS.national,
            note: 'The national LiDAR and elevation services DetectLab draws, each at its declared extent. Switch one on to put it on the map.',
            leaves: lidar.map(function (d) { return registryLeaf(d, lang, OVERLAY_COLORS.national, 'terrain'); })
        });
        add({
            section: 'Terrain', key: 'library', label: 'Terrain library', color: OVERLAY_COLORS.library,
            note: 'Declared bounds of every terrain dataset in the library, added to your sources or not.',
            leaves: terrainLib.map(function (s) {
                return {
                    id: 'lib:' + s.id, label: s.name, color: OVERLAY_COLORS.library, url: s.infoUrl || '', bounds: s.bounds,
                    detail: [servedDetail(s), s.resolutionM ? s.resolutionM + ' m' : null].filter(Boolean).join(' · '),
                    useAs: 'terrain', useId: s.id, resolutionM: s.resolutionM, maxzoom: s.maxzoom, tileSize: s.tileSize
                };
            })
        });
        add({
            section: 'Terrain', key: 'yourTerrain', label: 'Your terrain sources', color: OVERLAY_COLORS.yourTerrain,
            note: 'Every terrain source of your own that declares bounds.',
            leaves: (ctx.terrains || []).filter(function (t) { return t.bounds; }).map(function (t) {
                return {
                    id: 'terrain:' + t.id, label: t.name, color: OVERLAY_COLORS.yourTerrain, url: t.infoUrl || '', bounds: t.bounds,
                    detail: [servedDetail(t), t.resolutionM ? t.resolutionM + ' m' : null].filter(Boolean).join(' · '),
                    useAs: 'terrain', useId: t.id, resolutionM: t.resolutionM, maxzoom: t.maxzoom, tileSize: t.tileSize
                };
            })
        });

        add({
            section: 'Static', key: 'yourBasemaps', label: 'Your basemaps and overlays', color: OVERLAY_COLORS.yourBasemaps,
            note: 'Every raster of your own that declares bounds.',
            leaves: (ctx.rasters || []).filter(function (r) { return r.bounds; }).map(function (r) {
                return {
                    id: 'raster:' + r.id, label: r.name, color: OVERLAY_COLORS.yourBasemaps, url: r.infoUrl || '', bounds: r.bounds,
                    detail: [r.role === 'overlay' ? 'Overlay' : 'Basemap', r.type === 'wms' ? 'WMS' : 'XYZ'].join(' · '),
                    useAs: r.role === 'overlay' ? 'overlay' : 'basemap', useId: r.id, maxzoom: r.maxzoom
                };
            })
        });
        add({
            section: 'Static', key: 'basemapLibrary', label: 'Basemap library', color: OVERLAY_COLORS.basemapLibrary,
            note: 'Declared bounds of every raster basemap and overlay in the library, added to your sources or not.',
            leaves: basemapLib.map(function (s) {
                return {
                    id: 'blib:' + s.id, label: s.name, color: OVERLAY_COLORS.basemapLibrary, url: s.infoUrl || '', bounds: s.bounds,
                    detail: [s.role === 'overlay' ? 'Overlay' : 'Basemap', s.type === 'wms' ? 'WMS' : 'XYZ'].join(' · '),
                    useAs: s.role === 'overlay' ? 'overlay' : 'basemap', useId: s.id, maxzoom: s.maxzoom
                };
            })
        });

        /* DetectLab's own layers, one group per registry group. */
        var byGroup = {};
        defs.forEach(function (d) {
            if (d.group === 'lidar' || d.group === 'base' || d.group === 'danish-base' || !defBbox(d)) return;
            (byGroup[d.group] = byGroup[d.group] || []).push(d);
        });
        var layerRoot = add({
            section: 'Static', key: 'layers', label: 'DetectLab layers', color: OVERLAY_COLORS.layers,
            note: 'Every layer of the catalogue that declares an extent, one group per panel section.',
            leaves: []
        });
        var histRoot = add({
            section: 'Historical', key: 'histLayers', label: 'Historical maps and imagery', color: OVERLAY_COLORS.histLayers,
            note: 'The catalogue\'s historical sheets and satellite mosaics, with the year in their title when they carry one.',
            leaves: []
        });
        Object.keys(byGroup).sort().forEach(function (name, i) {
            var list = byGroup[name];
            var historical = list.every(isHistorical);
            var parent = historical ? histRoot : layerRoot;
            groups.push({
                section: parent.section, key: (historical ? 'hist:' : 'reg:') + name, parent: parent.key,
                label: ctx.groupLabel ? ctx.groupLabel(list[0]) : name, color: GROUP_COLORS[i % GROUP_COLORS.length],
                leaves: list.map(function (d) { return registryLeaf(d, lang, GROUP_COLORS[i % GROUP_COLORS.length], historical ? 'historical' : 'layer'); })
            });
        });

        add({
            section: 'Historical', key: 'qms', label: 'NextGIS QMS', color: OVERLAY_COLORS.qms,
            note: 'Services from NextGIS Quick Map Services whose declared extent touches the view (working TMS and WMS only), sized to the zoom.',
            leaves: [{ id: 'qmsAll', label: 'QMS services in view', color: OVERLAY_COLORS.qms, detail: 'TMS and WMS, sized to the zoom', url: 'https://qms.nextgis.com/', view: true }]
        });
        add({
            section: 'Historical', key: 'allmaps', label: 'Old maps (Allmaps)', color: OVERLAY_COLORS.allmaps,
            note: 'Georeferenced historical maps from the Allmaps annotations API: every map whose outline touches the view, up to 250, sized to the zoom. David Rumsey\'s collection is in there too.',
            leaves: [
                { id: 'allmapsAll', label: 'All georeferenced maps', color: OVERLAY_COLORS.allmaps, detail: 'every collection, per view', url: 'https://allmaps.org/', view: true },
                { id: 'allmapsRumsey', label: 'David Rumsey Map Collection', color: OVERLAY_COLORS.allmaps, detail: 'its maps in Allmaps', url: 'https://www.davidrumsey.com/', view: true }
            ]
        });
        return groups;
    }
    function servedDetail(s) { return s.type === 'terrainrgb' ? 'Terrain-RGB' : s.type === 'wms' ? 'WMS' : s.type === 'tms' ? 'XYZ' : 'Terrarium'; }
    function registryLeaf(def, lang, color, role) {
        var year = yearInText(defTitle(def, lang));
        var zoom = def.maxNativeZoom != null ? def.maxNativeZoom : def.maxZoom;
        return {
            id: 'reg:' + def.id, label: defTitle(def, lang), color: color, url: def.infoUrl || '', bounds: defBbox(def),
            detail: [def.kind, isNum(zoom) ? 'z' + zoom : null, year].filter(Boolean).join(' · '),
            useAs: 'layer', useId: def.id, maxzoom: isNum(zoom) ? zoom : null, tileSize: def.tileSize, year: year, role: role
        };
    }
    /** Every leaf under a group, its child groups included. */
    function groupLeaves(groups, key) {
        var own = (groups.find(function (g) { return g.key === key; }) || { leaves: [] }).leaves;
        return groups.filter(function (g) { return g.parent === key; }).reduce(function (all, child) {
            return all.concat(groupLeaves(groups, child.key));
        }, own.slice());
    }
    function findLeaf(groups, id) {
        for (var i = 0; i < groups.length; i++) {
            for (var j = 0; j < groups[i].leaves.length; j++) if (groups[i].leaves[j].id === id) return groups[i].leaves[j];
        }
        return null;
    }
    /** A group and its ancestors, nearest first. */
    function groupLineage(groups, key) {
        var line = [], seen = {};
        for (var g = groups.find(function (x) { return x.key === key; }); g && !seen[g.key]; g = groups.find(function (x) { return x.key === g.parent; })) {
            seen[g.key] = true;
            line.push(g);
        }
        return line;
    }
    /** The group a leaf belongs to, with the top group it sits under. */
    function coverageGroupOfLeaf(groups, leafId) {
        for (var i = 0; i < groups.length; i++) {
            if (groups[i].leaves.some(function (l) { return l.id === leafId; })) {
                var line = groupLineage(groups, groups[i].key), top = line[line.length - 1];
                return { key: groups[i].key, label: groups[i].label, color: groups[i].color, root: top.key, section: top.section };
            }
        }
        return { key: 'other', label: 'Other sources', color: '#888', root: 'other', section: 'Static' };
    }
    function coverageSourcePrefix(leafId, label) {
        var p = leafId === 'mapterhorn' ? 'World hillshade' : leafId.indexOf('lib:') === 0 ? 'Terrain library'
            : leafId.indexOf('blib:') === 0 ? 'Basemap library' : leafId.indexOf('terrain:') === 0 ? 'Your terrain'
            : leafId.indexOf('raster:') === 0 ? 'Your sources' : leafId.indexOf('qms:') === 0 || leafId === 'qmsAll' ? 'QMS'
            : leafId.indexOf('allmaps:') === 0 ? 'Allmaps' : '';
        return p && String(label).toLowerCase().indexOf(p.toLowerCase()) !== 0 ? p + ' · ' : '';
    }

    /* ── footprints of one leaf ── */
    var featureCache = new Map();
    function oneFeature(id, bounds, props) {
        return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: rect(bounds), properties: Object.assign({ overlay: id, hollow: false }, props) }] };
    }
    function leafFeatureProps(leaf, extra) {
        return Object.assign({
            label: leaf.label, detail: leaf.detail || '', color: leaf.color, url: leaf.url || '',
            useAs: leaf.useAs || null, useId: leaf.useId || null, resolutionM: leaf.resolutionM, maxzoom: leaf.maxzoom,
            tileSize: leaf.tileSize, year: leaf.year || null
        }, extra || {});
    }
    /** The footprints of a leaf drawn from declared bounds. Per-view catalogs answer with their own loaders. */
    function loadCoverageFeatures(id, groups) {
        var leaf = findLeaf(groups, id);
        if (!leaf || !leaf.bounds) return Promise.resolve({ type: 'FeatureCollection', features: [] });
        var key = id + ':' + leaf.bounds.join(',');
        if (!featureCache.has(key)) featureCache.set(key, oneFeature(id, leaf.bounds, leafFeatureProps(leaf)));
        return Promise.resolve(featureCache.get(key));
    }

    /**
     * The rows one drawn leaf contributes for a view: one per footprint that
     * touches it. `view` is [w, s, e, n], `centre` is [lng, lat] or null.
     */
    function coverageItems(entry, groups, view, centre) {
        var group = coverageGroupOfLeaf(groups, entry.leaf), items = [];
        (entry.features || []).forEach(function (f) {
            var p = f.properties || {};
            var stats = overlapStats(f.geometry, view, centre);
            if (!stats || stats.cover <= 0) return;
            var year = p.year != null ? Number(p.year) : yearInText(p.label);
            items.push({
                leaf: entry.leaf, overlay: p.overlay || entry.leaf, label: p.label || entry.leaf, detail: p.detail || '', url: p.url || '',
                useAs: p.useAs || null, useId: p.useId || null, provider: p.provider || '', needsKey: !!p.needsKey, thumb: p.thumb || '', preview: p.preview || '',
                gsdM: coverageGsdMeters({ resolutionM: p.resolutionM, maxzoom: p.maxzoom, tileSize: p.tileSize }, centre ? centre[1] : 0),
                stats: stats, bounds: geometryBounds(f.geometry),
                year: isNum(year) ? year : null, dateMs: isNum(year) ? Date.UTC(year, 0, 1) : null, dateApprox: !p.year,
                group: group, geometry: f.geometry
            });
        });
        return items;
    }
    /** What the drawn footprints hold for the view, best match first. */
    function coverageInView(drawn, groups, view, centre) {
        var items = [];
        (drawn || []).forEach(function (entry) { items = items.concat(coverageItems(entry, groups, view, centre)); });
        return items.sort(byOverlap);
    }

    /* ── the selection, as it travels in a link ── */
    function parseSelection(value, groups) {
        var out = [];
        String(value || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean).forEach(function (token) {
            var leaves = groupLeaves(groups, token);
            (leaves.length ? leaves.map(function (l) { return l.id; }) : [token]).forEach(function (id) {
                if (out.indexOf(id) < 0) out.push(id);
            });
        });
        return out;
    }
    function serializeSelection(ids, groups) {
        var have = new Set(ids), folded = new Map();
        /* Parents before children, so a wholly selected parent wins. */
        groups.slice().sort(function (a, b) { return (a.parent ? 1 : 0) - (b.parent ? 1 : 0); }).forEach(function (g) {
            var leaves = groupLeaves(groups, g.key).map(function (l) { return l.id; });
            if (leaves.length && leaves.every(function (id) { return have.has(id); })) leaves.forEach(function (id) { if (!folded.has(id)) folded.set(id, g.key); });
        });
        var out = [];
        ids.forEach(function (id) {
            var key = folded.get(id);
            if (!key) out.push(id);
            else if (out.indexOf(key) < 0) out.push(key);
        });
        return out.join(',');
    }

    /* ── item counts of the tree headers ── */
    function aggregateItems(leaves) {
        var any = false, loading = false, done = 0, total = 0, open = false;
        Array.from(leaves || []).forEach(function (l) {
            if (!l) return;
            any = true;
            var d = Math.max(0, l.done || 0);
            if (!l.loading) { done += d; total += d; return; }
            loading = true;
            if (l.total != null && l.total > 0) { done += Math.min(d, l.total); total += l.total; }
            else { done += d; total += d; open = true; }
        });
        return any ? { done: done, total: total, open: open, loading: loading } : null;
    }
    function formatItemCount(c) { return !c ? '' : c.loading ? c.done + '/' + c.total + (c.open ? '+' : '') : String(c.total); }
    function footprintLeafItems(on, loading, count) {
        if (!on) return null;
        if (loading) return { loading: true, done: 0, total: 0, open: true };
        return count == null ? null : { loading: false, done: count, total: count };
    }

    /* ── the list under the cursor: filters and orders ── */
    var COVERAGE_SORTS = {
        match: 'Best match for the view', cover: 'Covers most of the view', inView: 'Most of it in the view',
        'date-asc': 'Oldest first', 'date-desc': 'Newest first', gsd: 'Finest resolution', name: 'Name (A-Z)'
    };
    var OVERLAP_STEPS = [0, 0.05, 0.25, 0.5, 0.9];
    var OLD_MAP_GROUPS = { allmaps: 1, histLayers: 1 };
    var TERRAIN_GROUPS = { mapterhorn: 1, library: 1, yourTerrain: 1, national: 1 };
    function isOldMapHit(h) { return !!OLD_MAP_GROUPS[h.group.root]; }
    function isTerrainHit(h) { return h.useAs === 'terrain' || !!TERRAIN_GROUPS[h.group.root]; }
    function coverageResultsKind(hits) {
        if (!hits.length) return 'other';
        var half = hits.length / 2;
        if (hits.filter(isOldMapHit).length > half) return 'oldMaps';
        if (hits.filter(isTerrainHit).length > half) return 'terrain';
        return 'other';
    }
    function coverageResultsDefaults(kind, session, stored, pictured) {
        var pick = (pictured ? session.pictured : session.plain) || {};
        return {
            view: pick.view || (pictured ? 'grid' : 'list'), large: pick.large == null ? pictured : pick.large,
            sort: session.sort || (kind === 'oldMaps' ? 'date-asc' : kind === 'terrain' ? 'gsd' : stored.sort)
        };
    }
    function hasPicture(h) { return !!h.thumb; }
    function filterCoverage(hits, f) {
        var words = String(f.text || '').toLowerCase().split(/\s+/).filter(Boolean);
        var inGroups = f.groups && f.groups.length ? new Set(f.groups) : null;
        return hits.filter(function (h) {
            if (inGroups && !inGroups.has(h.group.key)) return false;
            if (f.dated && h.dateMs == null) return false;
            if (f.withPicture && !hasPicture(h)) return false;
            if (f.usable && !(h.useAs && h.useId && !h.needsKey)) return false;
            if (h.stats && f.minCover > 0 && !(h.stats.cover >= f.minCover)) return false;
            if (h.stats && f.minInView > 0 && !(h.stats.inView >= f.minInView)) return false;
            if (!words.length) return true;
            var value = (h.label + ' ' + h.detail + ' ' + h.group.label).toLowerCase();
            return words.every(function (w) { return value.indexOf(w) >= 0; });
        });
    }
    function sortCoverage(hits, sort) {
        var out = hits.slice();
        var num = function (v, dir) { return v == null || !isFinite(v) ? Infinity : dir * v; };
        switch (sort) {
            case 'cover': return out.sort(function (a, b) { return ((b.stats && b.stats.cover) || -1) - ((a.stats && a.stats.cover) || -1) || byOverlap(a, b); });
            case 'inView': return out.sort(function (a, b) { return ((b.stats && b.stats.inView) || -1) - ((a.stats && a.stats.inView) || -1) || byOverlap(a, b); });
            case 'date-asc': return out.sort(function (a, b) { return num(a.dateMs, 1) - num(b.dateMs, 1) || byOverlap(a, b); });
            case 'date-desc': return out.sort(function (a, b) { return num(a.dateMs, -1) - num(b.dateMs, -1) || byOverlap(a, b); });
            case 'gsd': return out.sort(function (a, b) { return num(a.gsdM, 1) - num(b.gsdM, 1) || byOverlap(a, b); });
            case 'name': return out.sort(function (a, b) { return String(a.label).localeCompare(String(b.label), undefined, { numeric: true, sensitivity: 'base' }); });
            default: return out.sort(byOverlap);
        }
    }
    function hitGroups(hits) {
        var out = new Map();
        hits.forEach(function (h) {
            var g = out.get(h.group.key);
            if (g) g.count++;
            else out.set(h.group.key, { key: h.group.key, label: h.group.label, color: h.group.color, count: 1 });
        });
        return Array.from(out.values());
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  MAPTAPERHORN COVERAGE TILES — vector tiles, decoded in the browser
     * ═══════════════════════════════════════════════════════════════════ */
    var MAPTERHORN_COVERAGE_TILES = 'https://single-archive-tiles.mapterhorn.com/coverage/{z}/{x}/{y}.mvt';
    var MAPTERHORN_COVERAGE_LAYER = 'coverage';
    var MAPTERHORN_ATTRIBUTION = 'https://download.mapterhorn.com/attribution.json';
    var MAX_COVERAGE_ZOOM = 12, MAX_VIEW_TILES = 48;

    function lngLatToTile(lng, lat, z) {
        var n = Math.pow(2, z), c = clamp(lat, -85.05112878, 85.05112878);
        return {
            z: z,
            x: clamp(Math.floor(((lng + 180) / 360) * n), 0, n - 1),
            y: clamp(Math.floor(((1 - Math.log(Math.tan(rad(c)) + 1 / Math.cos(rad(c))) / Math.PI) / 2) * n), 0, n - 1)
        };
    }
    /** The tiles of a view at a zoom, capped so a world view stays cheap. */
    function viewTiles(view, z) {
        var a = lngLatToTile(view[0], view[3], z), b = lngLatToTile(view[2], view[1], z);
        var out = [];
        for (var y = a.y; y <= b.y; y++) for (var x = a.x; x <= b.x; x++) out.push({ z: z, x: x, y: y });
        return out;
    }
    /** Tile-unit rings → lon/lat polygons. Outer rings are found by area, whatever winding the encoder used. */
    function mvtFeatures(buffer, z, tx, ty, decode) {
        var tile = decode(buffer), out = [], n = Math.pow(2, z);
        var latOf = function (v) { return (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI; };
        (tile.layers || []).forEach(function (layer) {
            var ext = layer.extent || 4096;
            (layer.features || []).forEach(function (f) {
                if (f.type !== 3 || !f.parts || !f.parts.length) return;
                var rings = f.parts.filter(function (r) { return r.length >= 3; }).map(function (ring) {
                    return clipRing(ring, [0, 0, ext, ext]);
                }).filter(function (ring) { return ring.length >= 3; }).map(function (ring) {
                    return {
                        tile: ring,
                        ll: ring.map(function (p) { return [(tx + p[0] / ext) / n * 360 - 180, latOf((ty + p[1] / ext) / n)]; })
                    };
                });
                if (!rings.length) return;
                var biggest = rings.reduce(function (m, r) { return Math.abs(ringArea(r.tile)) > Math.abs(ringArea(m.tile)) ? r : m; }, rings[0]);
                var outerSign = Math.sign(ringArea(biggest.tile)) || 1;
                var polys = [], current = null;
                rings.forEach(function (r) {
                    if (Math.sign(ringArea(r.tile)) === outerSign || !current) { current = [r.ll]; polys.push(current); }
                    else current.push(r.ll);
                });
                out.push({
                    type: 'Feature', properties: Object.assign({}, f.tags),
                    geometry: polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys }
                });
            });
        });
        return out;
    }
    var attributionTable = null;
    function mapterhornAttribution(env) {
        if (!attributionTable) {
            attributionTable = env.fetch(MAPTERHORN_ATTRIBUTION).then(function (res) {
                if (!res.ok) throw new Error('World hillshade attribution ' + res.status);
                return res.json();
            }).then(function (rows) {
                var by = {};
                (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r && r.source) by[r.source] = r; });
                return by;
            }).catch(function (err) { attributionTable = null; throw err; });
        }
        return attributionTable;
    }
    function fetchBytes(env, url, signal) {
        if (env && typeof env.fetchBytes === 'function') return env.fetchBytes(url, signal, { preferProxy: false });
        return env.fetch(url, { signal: signal }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.arrayBuffer();
        }).then(function (buf) { return { data: buf }; });
    }
    /** The coverage tile at a point, stepping down while the pyramid has none at that zoom. */
    function fetchCoverageTile(env, tile, signal) {
        var url = MAPTERHORN_COVERAGE_TILES.replace('{z}', tile.z).replace('{x}', tile.x).replace('{y}', tile.y);
        return fetchBytes(env, url, signal).then(function (got) {
            if (got && got.missing) throw new Error('missing');
            return got.data;
        });
    }
    /**
     * World hillshade's coverage for a view: one feature per national source
     * area, `source` naming it; `glo30` is the Copernicus fallback.
     */
    function loadMapterhornCoverage(view, options) {
        var env = options.env, signal = options.signal, want = options.zoom == null ? 6 : options.zoom;
        if (!env || typeof env.mvtDecode !== 'function') return Promise.reject(new Error('No vector tile decoder in this browser.'));
        var box = [Math.max(-180, view[0]), clamp(view[1], -85.0511, 85.0511), Math.min(180, view[2]), clamp(view[3], -85.0511, 85.0511)];
        if (!(box[2] > box[0])) { box[0] = -180; box[2] = 180; }
        var z = clamp(Math.floor(want), 0, MAX_COVERAGE_ZOOM);
        var tiles = viewTiles(box, z);
        while (tiles.length > MAX_VIEW_TILES && z > 0) { z--; tiles = viewTiles(box, z); }
        var attempt = function (level, left) {
            var missing = 0;
            return Promise.all(tiles.map(function (t) {
                return fetchCoverageTile(env, t, signal).then(function (buf) {
                    return mvtFeatures(buf, t.z, t.x, t.y, env.mvtDecode);
                }).catch(function (err) {
                    if (signal && signal.aborted) throw err;
                    missing++;
                    return [];
                });
            })).then(function (lists) {
                if (missing === tiles.length && left > 0 && level > 0) {
                    z = level - 1;
                    tiles = viewTiles(box, z);
                    return attempt(level - 1, left - 1);
                }
                return lists;
            });
        };
        return Promise.all([mapterhornAttribution(env).catch(function () { return {}; }), attempt(z, 6)]).then(function (both) {
            var table = both[0], seen = new Set(), features = [];
            both[1].forEach(function (list) {
                list.forEach(function (f) {
                    var code = String(f.properties.source || '');
                    if (!code) return;
                    var key = code + ':' + JSON.stringify(f.geometry.coordinates);
                    if (seen.has(key)) return;
                    seen.add(key);
                    var meta = table[code];
                    features.push({
                        type: 'Feature', geometry: f.geometry,
                        properties: {
                            overlay: 'mapterhorn', label: (meta && meta.name) || code, color: OVERLAY_COLORS.mapterhorn,
                            detail: [meta && meta.producer, meta && meta.license, meta && meta.resolution != null ? meta.resolution + ' m' : null,
                                code === 'glo30' ? 'Copernicus GLO-30 fallback' : null].filter(Boolean).join(' · ') || 'World hillshade coverage',
                            url: (meta && meta.website) || 'https://mapterhorn.com/attribution/', hollow: code === 'glo30', opacity: 0.12,
                            resolutionM: meta && meta.resolution != null ? Number(meta.resolution) : null, source: code,
                            useAs: 'terrain', useId: 'mapterhorn'
                        }
                    });
                });
            });
            return { type: 'FeatureCollection', features: features };
        });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  PER-VIEW CATALOGS — NextGIS QMS and Allmaps
     * ═══════════════════════════════════════════════════════════════════ */
    var QMS_API = 'https://qms.nextgis.com/api/v1/geoservices/';
    var QMS_TYPES = { tms: 1, wms: 1 };
    function areaM2(w, s, e, n) {
        return Math.abs((e - w) * 111320 * Math.cos(rad((s + n) / 2)) * (n - s) * 110540);
    }
    /** "SRID=4326;POLYGON((…))" / MULTIPOLYGON → rings per polygon, or null. */
    function parseQmsExtent(ewkt) {
        if (!ewkt) return null;
        var wkt = String(ewkt).replace(/^SRID=\d+;/, '').trim();
        var rings = function (body) {
            return body.split(/\)\s*,\s*\(/).map(function (ring) {
                return ring.replace(/[()]/g, '').split(',').map(function (pt) {
                    return pt.trim().split(/\s+/).map(Number);
                }).filter(function (c) { return c.length >= 2 && c.every(isNum); });
            }).filter(function (r) { return r.length >= 3; });
        };
        if (/^POLYGON/i.test(wkt)) return [rings(wkt.replace(/^POLYGON\s*\(/i, '').replace(/\)\s*$/, ''))];
        if (/^MULTIPOLYGON/i.test(wkt)) {
            return wkt.replace(/^MULTIPOLYGON\s*\(/i, '').replace(/\)\s*$/, '')
                .split(/\)\s*\)\s*,\s*\(\s*\(/).map(function (poly) { return rings(poly.replace(/^\(+/, '').replace(/\)+$/, '')); });
        }
        return null;
    }
    function loadQmsCoverage(view, options) {
        var env = options.env, signal = options.signal;
        var w = Math.max(-180, view[0]), e = Math.min(180, view[2]), s = Math.max(-85, view[1]), n = Math.min(85, view[3]);
        var viewArea = areaM2(w, s, e, n), minM2 = viewArea / 2000, maxM2 = Math.max(viewArea * 50, 2e12);
        var poly = 'POLYGON((' + w + ' ' + s + ',' + e + ' ' + s + ',' + e + ' ' + n + ',' + w + ' ' + n + ',' + w + ' ' + s + '))';
        var features = [];
        var page = function (url, left) {
            if (!url || left <= 0) return Promise.resolve(features);
            return env.fetch(url, { signal: signal }).then(function (res) {
                if (!res.ok) throw new Error('QMS ' + res.status);
                return res.json();
            }).then(function (data) {
                (data.results || []).forEach(function (r) {
                    if (!QMS_TYPES[r.type]) return;
                    var polys = parseQmsExtent(r.extent);
                    if (!polys || !polys.length) return;
                    var xs = [], ys = [];
                    polys.forEach(function (rings) { rings.forEach(function (ring) { ring.forEach(function (c) { xs.push(c[0]); ys.push(c[1]); }); }); });
                    if (!xs.length) return;
                    var a = areaM2(Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys));
                    if (a < minM2 || a > maxM2) return;
                    var km2 = a / 1e6;
                    features.push({
                        type: 'Feature',
                        geometry: polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys },
                        properties: {
                            overlay: 'qms:' + r.id, leaf: 'qmsAll', color: OVERLAY_COLORS.qms, hollow: true, noFill: true, lineWidth: 1, lineOpacity: 0.6,
                            label: r.name, detail: r.type.toUpperCase() + ' · ' + (km2 >= 100 ? Math.round(km2).toLocaleString('en-US') : km2.toFixed(1)) + ' km² · NextGIS QMS',
                            url: 'https://qms.nextgis.com/geoservices/' + r.id + '/', useAs: 'basemap', useId: String(r.id), provider: 'qms'
                        }
                    });
                });
                return page(data.next || null, left - 1);
            });
        };
        return page(QMS_API + '?intersects_extent=' + encodeURIComponent(poly) + '&cumulative_status=works&limit=100', 3)
            .then(function (list) { return { type: 'FeatureCollection', features: list }; });
    }
    /** A QMS service's own record: its tile address and zoom window. */
    function loadQmsDetail(id, options) {
        return options.env.fetch(QMS_API + encodeURIComponent(id) + '/', { signal: options.signal }).then(function (res) {
            if (!res.ok) throw new Error('QMS ' + res.status);
            return res.json();
        }).then(function (d) {
            var url = String(d.url || '').replace(/\{q\}/g, '{quadkey}').replace(/\{s\}/g, 'a').replace(/\{-y\}/g, '{y}');
            if (d.type === 'wms') url = url.replace(/^wms:\/\//i, 'https://').replace(/^tms:\/\//i, 'https://');
            return {
                id: String(d.id), name: d.name, type: d.type === 'wms' ? 'wms' : 'xyz', url: url, layers: d.type === 'wms' ? (d.layers || d.name || '') : '',
                minzoom: d.z_min, maxzoom: d.z_max, tms: d.y_origin_top === false,
                attribution: d.copyright_text || '', licenseName: d.license_name || '', licenseUrl: d.license_url || d.terms_of_use_url || d.copyright_url || '',
                infoUrl: 'https://qms.nextgis.com/geoservices/' + d.id + '/', description: [d.copyright_text, d.desc].filter(Boolean).join(' — '), provider: 'qms'
            };
        });
    }

    var ALLMAPS_API = 'https://annotations.allmaps.org';
    var ALLMAPS_PAGE_CAP = 50;
    var ALLMAPS_VIEW_LEAVES = { allmapsAll: {}, allmapsRumsey: { domain: 'www.davidrumsey.com' } };
    var RUMSEY_IIIF_RE = /davidrumsey\.com\/luna\/servlet\/iiif\/([^/]+)/;
    var allmapsMeta = new Map();
    function allmapsLikeOf(p) {
        var id = String(p.id == null ? '' : p.id).split('/').pop() || '';
        var resource = (p.resource && p.resource.id) || '';
        var segs = resource.split('/').filter(Boolean);
        var last = segs.length ? decodeURIComponent(segs.pop()) : id;
        var imageName = last.length <= 4 && segs.length ? decodeURIComponent(segs.pop()) + '/' + last : last;
        var provider = p.resource && p.resource.provider && p.resource.provider[0];
        var providerLabel = provider && provider.label ? (Array.isArray(provider.label) ? provider.label[0] : Object.values(provider.label)[0]) : '';
        var canvas = p.resource && p.resource.partOf && p.resource.partOf[0];
        var title = canvas && canvas.label ? (Array.isArray(canvas.label) ? canvas.label[0] : Object.values(canvas.label)[0]) : '';
        var areaKm2 = Number(p._allmaps && p._allmaps.area) / 1e6;
        var area = isNum(areaKm2) ? (areaKm2 >= 100 ? Math.round(areaKm2).toLocaleString('en-US') : areaKm2.toFixed(1)) + ' km²' : '';
        var annotationUrl = ALLMAPS_API + '/maps/' + id;
        var rumsey = resource.match(RUMSEY_IIIF_RE);
        var scale = Number(p._allmaps && p._allmaps.scale);
        return {
            id: id, label: title ? (providerLabel ? providerLabel + ' · ' + title : title) : (providerLabel ? providerLabel + ' · ' + imageName : imageName),
            detail: [area, p.modified || p.created ? 'georeferenced ' + String(p.modified || p.created).slice(0, 10) : ''].filter(Boolean).join(' · '),
            annotationUrl: annotationUrl,
            pageUrl: rumsey ? 'https://www.davidrumsey.com/luna/servlet/detail/' + rumsey[1] : 'https://viewer.allmaps.org/?url=' + encodeURIComponent(annotationUrl),
            gsd: scale > 0 ? 1 / scale : null, year: yearInText(title),
            thumb: resource ? resource.replace(/\/info\.json$/, '').replace(/\/+$/, '') + '/full/!256,256/0/default.jpg' : ''
        };
    }
    /** Every map outline in the view (the API gives 50 a call: the view, then its quarters). */
    function loadAllmapsCoverage(leafId, view, options) {
        var env = options.env, signal = options.signal;
        var w = Math.max(-180, view[0]), e = Math.min(180, view[2]), s = Math.max(-85, view[1]), n = Math.min(85, view[3]);
        var viewArea = areaM2(w, s, e, n);
        var domain = (ALLMAPS_VIEW_LEAVES[leafId] || {}).domain;
        var ask = function (box) {
            var q = new URLSearchParams({
                intersects: box.map(function (v) { return v.toFixed(4); }).join(','), limit: String(ALLMAPS_PAGE_CAP),
                minArea: String(Math.round(viewArea / 500)), maxArea: String(Math.round(Math.max(viewArea * 200, 2e9)))
            });
            if (domain) q.set('imageServiceDomain', domain);
            return env.fetch(ALLMAPS_API + '/maps.geojson?' + q, { signal: signal }).then(function (res) {
                if (!res.ok) throw new Error('Allmaps ' + res.status);
                return res.json();
            }).then(function (fc) { return (fc && fc.features) || []; });
        };
        return ask([s, w, n, e]).then(function (found) {
            if (found.length < ALLMAPS_PAGE_CAP) return found;
            var ms = (s + n) / 2, mw = (w + e) / 2;
            return Promise.all([[s, w, ms, mw], [s, mw, ms, e], [ms, w, n, mw], [ms, mw, n, e]].map(function (b) {
                return ask(b).catch(function (err) { if (signal && signal.aborted) throw err; return []; });
            })).then(function (quarters) { return found.concat.apply(found, quarters); });
        }).then(function (found) {
            var features = [], seen = new Set();
            found.forEach(function (f) {
                var meta = allmapsLikeOf(f.properties || {});
                if (!meta.id || !f.geometry || seen.has(meta.id)) return;
                seen.add(meta.id);
                var bounds = geometryBounds(f.geometry);
                allmapsMeta.set(meta.id, meta);
                features.push({
                    type: 'Feature', geometry: f.geometry,
                    properties: {
                        overlay: 'allmaps:' + meta.id, leaf: leafId, color: OVERLAY_COLORS.allmaps, hollow: true, noFill: true, lineWidth: 1, lineOpacity: 0.45,
                        label: meta.label, detail: [meta.detail, 'Allmaps'].filter(Boolean).join(' · '), url: meta.pageUrl,
                        useAs: 'overlay', useId: meta.id, provider: 'allmaps', thumb: meta.thumb, year: meta.year, resolutionM: meta.gsd,
                        annotationUrl: meta.annotationUrl, bounds: bounds
                    }
                });
            });
            return { type: 'FeatureCollection', features: features };
        });
    }
    /** The tile address that draws an Allmaps annotation. */
    function allmapsTileUrl(annotationUrl) { return 'https://allmaps.xyz/{z}/{x}/{y}.png?url=' + encodeURIComponent(annotationUrl); }

    /* ═══════════════════════════════════════════════════════════════════
     *  DATA PROVENANCE AT A POINT — AWS header, World hillshade coverage tile
     * ═══════════════════════════════════════════════════════════════════ */
    var AWS_SOURCE_PREFIXES = {
        srtm: { name: 'SRTM', resolutionM: 30 }, eudem: { name: 'EU-DEM (Europe)', resolutionM: 30 },
        ned13: { name: 'USGS 3DEP / NED (USA)', resolutionM: 10 }, ned_topobathy: { name: 'USGS NED Topobathy (USA coastal)', resolutionM: 3 },
        uk_lidar: { name: 'UK Environment Agency LIDAR Composite DTM', resolutionM: 2 }, austria: { name: 'Austria DGM (data.gv.at)', resolutionM: 10 },
        kartverket: { name: 'Norway Digital Terrain Model (Kartverket)', resolutionM: 10 }, nzlinz: { name: 'New Zealand DEM (LINZ)', resolutionM: 8 },
        geoscience_au: { name: 'Geoscience Australia DEM (coastal)', resolutionM: 5 }, pgdc_5m: { name: 'ArcticDEM (Polar Geospatial Center)', resolutionM: 5 },
        mx_lidar: { name: 'Mexico LIDAR (INEGI)', resolutionM: null }, etopo1: { name: 'ETOPO1 (global bathymetry)', resolutionM: 1850 }
    };
    var GMTED_ARCSEC = { '075': 231, '150': 463, '300': 926 };
    function classifyAwsFile(file) {
        var parts = String(file).split('/'), prefix = parts[0] || '', key = prefix.toLowerCase();
        if (key === 'gmted') {
            var m = /mea(\d{3})/i.exec(parts[1] || '');
            return { name: 'GMTED2010 (coarse, low-zoom global fill)', resolutionM: m ? (GMTED_ARCSEC[m[1]] != null ? GMTED_ARCSEC[m[1]] : null) : null };
        }
        return AWS_SOURCE_PREFIXES[key] || { name: prefix, resolutionM: null };
    }
    function byResolutionAscending(a, b) {
        if (a.resolutionM == null) return b.resolutionM == null ? 0 : 1;
        if (b.resolutionM == null) return -1;
        return a.resolutionM - b.resolutionM;
    }
    function withZoomFallback(lng, lat, startZoom, buildUrl, env) {
        var last = 0;
        var step = function (n) {
            var z = Math.max(startZoom - n, 0), tile = lngLatToTile(lng, lat, z);
            return env.fetch(buildUrl(tile), { credentials: 'omit' }).then(function (res) {
                if (res.ok) return { tile: tile, res: res };
                last = res.status;
                if (z === 0 || n >= 8) throw new Error('No tile available down to zoom 0 (last status ' + last + ')');
                return step(n + 1);
            });
        };
        return step(0);
    }
    /** kind: 'aws' | 'mapterhorn'. */
    function fetchProvenance(kind, lng, lat, zoom, env) {
        if (kind === 'aws') {
            return withZoomFallback(lng, lat, zoom, function (t) {
                return 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + t.z + '/' + t.x + '/' + t.y + '.png';
            }, env).then(function (got) {
                try { if (got.res.body && typeof got.res.body.cancel === 'function') got.res.body.cancel(); } catch (e) { /* status only */ }
                var header = got.res.headers.get('x-amz-meta-x-imagery-sources');
                var byName = new Map();
                String(header || '').split(',').map(function (v) { return v.trim(); }).filter(Boolean).forEach(function (file) {
                    var entry = classifyAwsFile(file);
                    if (!byName.has(entry.name)) byName.set(entry.name, entry);
                });
                return { kind: 'aws', tile: got.tile, sources: Array.from(byName.values()).sort(byResolutionAscending) };
            });
        }
        if (kind === 'mapterhorn') {
            if (!env || typeof env.mvtDecode !== 'function') return Promise.reject(new Error('No vector tile decoder in this browser.'));
            return Promise.all([
                withZoomFallback(lng, lat, zoom, function (t) {
                    return MAPTERHORN_COVERAGE_TILES.replace('{z}', t.z).replace('{x}', t.x).replace('{y}', t.y);
                }, env),
                mapterhornAttribution(env)
            ]).then(function (both) {
                var got = both[0], table = both[1];
                return got.res.arrayBuffer().then(function (buf) {
                    var tile = env.mvtDecode(buf), codes = new Set();
                    (tile.layers || []).forEach(function (layer) {
                        if (layer.name && layer.name !== MAPTERHORN_COVERAGE_LAYER) return;
                        (layer.features || []).forEach(function (f) {
                            if (f.tags && typeof f.tags.source === 'string') codes.add(f.tags.source);
                        });
                    });
                    return {
                        kind: 'mapterhorn', tile: got.tile,
                        sources: Array.from(codes).map(function (code) { return { code: code, attribution: table[code] }; }).sort(function (a, b) {
                            return byResolutionAscending({ resolutionM: a.attribution ? a.attribution.resolution : null }, { resolutionM: b.attribution ? b.attribution.resolution : null });
                        })
                    };
                });
            });
        }
        return Promise.reject(new Error('This source publishes no per-location lookup.'));
    }
    /** Which built-in terrain ids answer a provenance lookup. */
    function provenanceKind(entry) {
        if (!entry) return null;
        if (entry.id === 'aws') return 'aws';
        if (entry.id === 'mapterhorn') return 'mapterhorn';
        return null;
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  SOURCE INFO — tile addresses, GDAL access, the credit line
     * ═══════════════════════════════════════════════════════════════════ */
    function attributionText(html) {
        return String(html || '')
            .replace(/<[^>]*>/g, '')
            .replace(/&copy;/gi, '©').replace(/&amp;/gi, '&').replace(/&mdash;/gi, '—').replace(/&ndash;/gi, '–')
            .replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
            .replace(/\s+/g, ' ').trim();
    }
    /** The XML GDAL's TMS driver reads an XYZ pyramid through. */
    function gdalWmsXml(entry) {
        if (!entry || !rasterTemplate(entry.url)) return '';
        var size = entry.tileSize || 256;
        return [
            '<GDAL_WMS>',
            '  <Service name="TMS">',
            '    <ServerUrl>' + entry.url.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</ServerUrl>',
            '  </Service>',
            '  <DataWindow>',
            '    <UpperLeftX>-20037508.34</UpperLeftX>',
            '    <UpperLeftY>20037508.34</UpperLeftY>',
            '    <LowerRightX>20037508.34</LowerRightX>',
            '    <LowerRightY>-20037508.34</LowerRightY>',
            '    <TileLevel>' + (isNum(entry.maxzoom) ? entry.maxzoom : 18) + '</TileLevel>',
            '    <TileCountX>1</TileCountX>',
            '    <TileCountY>1</TileCountY>',
            '    <YOrigin>' + (entry.tms ? 'bottom' : 'top') + '</YOrigin>',
            '  </DataWindow>',
            '  <Projection>EPSG:3857</Projection>',
            '  <BlockSizeX>' + size + '</BlockSizeX>',
            '  <BlockSizeY>' + size + '</BlockSizeY>',
            '  <BandsCount>3</BandsCount>',
            '  <Cache/>',
            '</GDAL_WMS>'
        ].join('\n');
    }
    /** gdal_translate for the view, plus the decode step GDAL has no driver for. */
    function gdalCommand(entry, view) {
        var b = view || [-180, -85, 180, 85];
        if (entry && entry.type === 'wms') {
            if (!entry.url || !entry.layers) return '';
            var a = mercator(b[0], b[1]), c = mercator(b[2], b[3]);
            var address = 'WMS:' + entry.url + (entry.url.indexOf('?') >= 0 ? '&' : '?') +
                ['SERVICE=WMS', 'VERSION=' + (entry.version || '1.1.1'), 'REQUEST=GetMap', 'LAYERS=' + entry.layers,
                    'STYLES=' + (entry.styles || ''), 'SRS=EPSG:3857', 'FORMAT=' + (entry.format || 'image/png'),
                    'BBOX=' + [a[0], a[1], c[0], c[1]].map(function (v) { return v.toFixed(3); }).join(',')].join('&');
            return 'gdal_translate -of GTiff -projwin ' + [b[0], b[3], b[2], b[1]].map(function (v) { return +v.toFixed(6); }).join(' ') +
                ' -projwin_srs EPSG:4326 "' + address + '" output.tif';
        }
        var xml = gdalWmsXml(entry);
        if (!xml) return '';
        var width = Math.max(256, Math.min(8192, Math.round((Math.abs(b[2] - b[0]) / Math.max(1e-9, Math.abs(b[3] - b[1]))) * 2048)));
        var lines = ['gdal_translate -outsize ' + width + ' 0 -projwin ' + [b[0], b[3], b[2], b[1]].map(function (v) { return +v.toFixed(6); }).join(' ') +
            ' -projwin_srs EPSG:4326 "' + xml.replace(/\n\s*/g, '') + '" output.tif'];
        var decode = entry.type === 'terrainrgb' ? '(A*256+B+C/256)*0.1-10000' : entry.type === 'terrarium' ? '(A*256+B+C/256)-32768' : '';
        if (decode) {
            lines.push('', '# GDAL has no native ' + (entry.type === 'terrainrgb' ? 'Terrain-RGB' : 'Terrarium') + ' decoder — decode raw elevation (Float32 metres):',
                'gdal_calc.py -A output.tif --A_band=1 -B output.tif --B_band=2 -C output.tif --C_band=3 \\',
                '  --calc="' + decode + '" --outfile=output_dem.tif --type=Float32 --NoDataValue=-32768');
        }
        return lines.join('\n');
    }
    /** A WMS source as the GetMap template a tile client pastes. */
    function wmsTemplate(entry) {
        if (!entry || entry.type !== 'wms' || !entry.url) return '';
        var q = ['service=WMS', 'request=GetMap', 'layers=' + (entry.layers || ''), 'styles=' + (entry.styles || ''),
            'format=' + (entry.format || 'image/png'), 'transparent=' + (entry.transparent ? 'true' : 'false'),
            'version=' + (entry.version || '1.1.1'), 'width=256', 'height=256', 'srs=EPSG:3857', 'bbox={bbox-epsg-3857}'];
        Object.keys(entry.extra || {}).forEach(function (k) { q.push(k + '=' + (entry.extra[k] || '')); });
        return entry.url + (entry.url.indexOf('?') >= 0 ? '&' : '?') + q.join('&');
    }
    function mercator(lng, lat) {
        return [lng * 20037508.34 / 180, Math.log(Math.tan(Math.PI / 4 + rad(clamp(lat, -85.0511, 85.0511)) / 2)) * 20037508.34 / Math.PI];
    }
    /** The rows of a source's addresses: its own tiles, and the tile service GDAL reads them through. */
    function tileUrlRows(entry) {
        var rows = [];
        if (!entry || !entry.url) return rows;
        if (entry.type === 'wms') { rows.push({ id: 'own', label: 'Tile URL', value: wmsTemplate(entry) }); return rows; }
        if (/\{z\}/.test(entry.url)) rows.push({ id: 'own', label: 'Tile URL', value: entry.url });
        var xml = gdalWmsXml(entry);
        if (xml) rows.push({ id: 'gdal', label: 'Tile service (GDAL WMS XML)', value: xml });
        return rows;
    }

    var api = {
        gsdFromZoom: gsdFromZoom, sourceGsd: sourceGsd, gsdLabel: gsdLabel, gsdText: gsdText, coverageGsdMeters: coverageGsdMeters,
        SERVED_AS: SERVED_AS, BUILTIN_TERRAIN: BUILTIN_TERRAIN, builtinTerrains: builtinTerrains, engineSource: engineSource,
        parseBounds: parseBounds, cleanBounds: cleanBounds, xyzTemplate: xyzTemplate, rasterTemplate: rasterTemplate,
        normalizeTerrainSource: normalizeTerrainSource, normalizeRasterSource: normalizeRasterSource, wmsParams: wmsParams, resolveTileJson: resolveTileJson,
        compareWithMapterhorn: compareWithMapterhorn, formatRes: formatRes,
        queryWords: queryWords, searchLibrary: searchLibrary,
        bboxKey: bboxKey, createQueryCache: createQueryCache,
        overlapStats: overlapStats, itemOverlapStats: itemOverlapStats, overlapPct: overlapPct, overlapLabel: overlapLabel, byOverlap: byOverlap,
        geometryBounds: geometryBounds, pointInPolygon: pointInPolygon, rect: rect, viewTiles: viewTiles,
        OVERLAY_COLORS: OVERLAY_COLORS, coverageGroups: coverageGroups, groupLeaves: groupLeaves, findLeaf: findLeaf,
        coverageGroupOfLeaf: coverageGroupOfLeaf, groupLineage: groupLineage, coverageSourcePrefix: coverageSourcePrefix,
        loadCoverageFeatures: loadCoverageFeatures, coverageItems: coverageItems, coverageInView: coverageInView,
        parseSelection: parseSelection, serializeSelection: serializeSelection,
        aggregateItems: aggregateItems, formatItemCount: formatItemCount, footprintLeafItems: footprintLeafItems,
        COVERAGE_SORTS: COVERAGE_SORTS, OVERLAP_STEPS: OVERLAP_STEPS,
        coverageResultsKind: coverageResultsKind, coverageResultsDefaults: coverageResultsDefaults,
        filterCoverage: filterCoverage, sortCoverage: sortCoverage, hitGroups: hitGroups,
        defBbox: defBbox, defTitle: defTitle, yearInText: yearInText, isHistorical: isHistorical,
        lngLatToTile: lngLatToTile, mvtFeatures: mvtFeatures,
        MAPTERHORN_COVERAGE_TILES: MAPTERHORN_COVERAGE_TILES, loadMapterhornCoverage: loadMapterhornCoverage,
        loadQmsCoverage: loadQmsCoverage, loadQmsDetail: loadQmsDetail, parseQmsExtent: parseQmsExtent,
        loadAllmapsCoverage: loadAllmapsCoverage, allmapsTileUrl: allmapsTileUrl, allmapsMeta: allmapsMeta,
        fetchProvenance: fetchProvenance, provenanceKind: provenanceKind,
        attributionText: attributionText, gdalWmsXml: gdalWmsXml, gdalCommand: gdalCommand, tileUrlRows: tileUrlRows, wmsTemplate: wmsTemplate,
        library: LIB
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.DetectLabSources = api;
}(typeof window !== 'undefined' ? window : globalThis));
