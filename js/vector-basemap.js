/* Vector layers under the base map: Overture buildings, VIDA buildings and
 * OSM roads + labels (OpenFreeMap Liberty lines/symbols), plus the
 * Buildings (Overture) settings — roofs, facade colors, height when
 * unknown, trees, season, tree density and lights. Ported from Iconem
 * terrain-viewer's vector layers and Landmarks section (MIT,
 * js/vendor/terrain-viewer-LICENSE.txt); the 3D roofs/trees are drawn by
 * maplibre-landmarks (MIT, js/vendor/landmarks/), loaded on first use.
 *
 * DetectLab has two maps: the Leaflet 2D map gets its own pitch-0 MapLibre
 * overlay (the heritage-global technique) with flat fills, and the 3D
 * terrain map gets native layers: fill-extrusion walls, the library's
 * RoofsLayer/TreesLayer custom layers, draped VIDA fills and the Liberty
 * line/symbol layers. The tile rewrites the library needs (inferred roof
 * shapes, keyless Overture trees in Protomaps names) run on the main
 * thread through the `tvlandmarks://` protocol (js/landmarks-tiles.js);
 * upstream terrain-viewer does them in a worker — a z14 tile rewrite costs
 * a short task here, and the last 24 are cached like upstream.
 *
 * Lifecycle: upstream keeps ONE map alive and only mounts/unmounts these
 * layers (cleanup: styledata listener off, custom layers first — their
 * onRemove disposes the three.js renderer — then sources). The 3D view
 * now does the same: close() detaches (this cleanup), parks the map and
 * never destroys it; the parked map is reused on the next open with a
 * fresh style. Tearing down a canvas the library rendered on stalls the
 * page (the reported 3D crash), and the destroy/recreate cycle itself —
 * fresh GL context, fresh terrain render-to-texture, fresh protocol
 * state on every close — is avoided entirely, for VIDA and the Liberty
 * roads+labels exactly as for the Overture roofs/trees.
 *
 * Season "sun" is the season of today's date at the map centre's latitude,
 * through the library's seasonAt: DetectLab exposes no sun-date setting to
 * read a chosen light date from, so today stands in for it.
 *
 * Exposes window.DetectLabVectorBasemap:
 *   .mount(box) .apply() .state .SOURCES ._test
 * ========================================================================== */
(function (root, doc) {
    'use strict';

    var STORAGE_KEY = 'detectlab.vectorBasemap.v1';
    var OVERTURE_STAC = 'https://stac.overturemaps.org/catalog.json';
    var OVERTURE_FALLBACK_RELEASE = '2026-11-18.0';
    var OVERTURE_BUILDINGS_TEMPLATE = 'https://tiles.overturemaps.org/{release}/buildings.pmtiles';
    var VIDA_URL = 'https://data.source.coop/vida/google-microsoft-osm-open-buildings/pmtiles/goog_msft_osm.pmtiles';
    var VIDA_LAYER = 'goog_msft_osm_building_footprints';
    var LIBERTY_URL = 'https://tiles.openfreemap.org/styles/liberty';
    var LIBERTY_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
    var LIBERTY_SPRITE = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';
    var GLYPH_TEMPLATE = 'dlfonts://{fontstack}/{range}.pbf';
    var WALL_COLOR = '#d9d4ce';
    var NO_ROOF_FIELD = '__detectlab_flat_roofs__';
    var FLOOR_M = 3; // the landmarks library's storey height for the fallback expression
    var DEFAULT_HEIGHT_MAX_M = 20;
    var SDK_TAG = 'js/maplibre-gl.js?v=20261215-live-lighting';

    var OVERTURE_ATTRIBUTION = 'Overture Maps, © OpenStreetMap, ODbL';
    var VIDA_ATTRIBUTION = 'VIDA, Google, Microsoft, © OpenStreetMap, ODbL';
    var LIBERTY_ATTRIBUTION = 'OpenFreeMap, © OpenStreetMap, ODbL';
    var PROTOMAPS_ATTRIBUTION = 'Protomaps, © OpenStreetMap, ODbL';

    var SOURCES = [
        { id: 'overture', credit: OVERTURE_ATTRIBUTION },
        { id: 'vida', credit: VIDA_ATTRIBUTION },
        { id: 'osm', credit: LIBERTY_ATTRIBUTION },
    ];

    var ROOF_STYLES = {
        real: ['Real roof shapes', 'Forme reale de acoperiș'],
        inferred: ['Real + inferred (guessed)', 'Reale + inferate (ghicite)'],
        flat: ['Flat', 'Plat'],
    };
    var SEASONS = {
        sun: ['Season of the sun date', 'Sezonul datei soarelui'],
        today: ['Season of today', 'Sezonul de azi'],
        spring: ['Spring', 'Primăvară'],
        summer: ['Summer', 'Vară'],
        autumn: ['Autumn', 'Toamnă'],
        winter: ['Winter', 'Iarnă'],
    };
    var THEMES = {
        day: ['Day', 'Zi'],
        dawn: ['Dawn', 'Zor'],
        dusk: ['Dusk', 'Amurg'],
        night: ['Night', 'Noapte'],
    };

    function normaliseState(s) {
        s = (s && typeof s === 'object') ? s : {};
        var height = Number(s.defaultHeight);
        var density = Number(s.treeDensity);
        return {
            overture: !!s.overture,
            vida: !!s.vida,
            roads: !!s.roads,
            roofs: ROOF_STYLES[s.roofs] ? s.roofs : 'real',
            facades: !!s.facades,
            defaultHeight: Number.isFinite(height) ? Math.min(DEFAULT_HEIGHT_MAX_M, Math.max(0, Math.round(height))) : 4,
            trees: !!s.trees,
            season: SEASONS[s.season] ? s.season : 'sun',
            treeDensity: Number.isFinite(density) ? Math.min(1, Math.max(0, density)) : 1,
            theme: THEMES[s.theme] ? s.theme : 'day',
            protomapsKey: typeof s.protomapsKey === 'string' ? s.protomapsKey.trim() : '',
        };
    }
    function loadState() {
        try { return normaliseState(JSON.parse(root.localStorage.getItem(STORAGE_KEY) || 'null')); }
        catch (e) { return normaliseState(null); }
    }
    var state = loadState();
    function saveState() {
        try { root.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    }

    function lang() {
        var code = '';
        try { if (typeof root._currentLang === 'function') code = root._currentLang() || ''; } catch (e) {}
        if (!code) code = (doc.documentElement && doc.documentElement.lang) || 'en';
        return String(code).toLowerCase().indexOf('ro') === 0 ? 'ro' : 'en';
    }
    function t(pair) { return lang() === 'ro' ? pair[1] : pair[0]; }

    // ── status line (the UI box of the Basemaps fold) ─────────────────────
    var statusNode = null;
    function setStatus(text, isError) {
        if (statusNode) {
            statusNode.textContent = text || '';
            statusNode.classList.toggle('is-error', !!isError);
            statusNode.style.color = isError ? '' : '';
        }
        if (text) (isError ? console.warn : console.log)('[vector-basemap] ' + text);
    }

    // ── script loading ────────────────────────────────────────────────────
    var scriptJobs = Object.create(null);
    function loadScriptOnce(src) {
        if (scriptJobs[src]) return scriptJobs[src];
        var job = new Promise(function (resolve, reject) {
            var script = doc.createElement('script');
            script.src = src;
            script.onload = function () { resolve(); };
            script.onerror = function () { reject(new Error('Could not load ' + src)); };
            doc.head.appendChild(script);
        }).catch(function (e) { delete scriptJobs[src]; throw e; });
        scriptJobs[src] = job;
        return job;
    }
    var sdkPromise = null;
    function loadMapLibreSDK() {
        if (root.maplibregl && root.maplibregl.Map) return Promise.resolve(root.maplibregl);
        if (root.DetectLabHeritageSDK) return root.DetectLabHeritageSDK;
        if (sdkPromise) return sdkPromise;
        sdkPromise = loadScriptOnce(SDK_TAG).then(function () {
            if (root.maplibregl && root.maplibregl.Map) return root.maplibregl;
            throw new Error('MapLibre unavailable');
        }).catch(function (e) { sdkPromise = null; throw e; });
        return sdkPromise;
    }
    var codecPromise = null;
    function loadCodec() {
        if (codecPromise) return codecPromise;
        codecPromise = loadScriptOnce('js/vendor/landmarks/mvt-codec.bundle.js?v=20261224-vector-basemap').then(function () {
            if (root.DetectLabLandmarkTiles) return null;
            return loadScriptOnce('js/landmarks-tiles.js?v=20261224-vector-basemap');
        }).then(function () {
            if (!root.DetectLabMVT || !root.DetectLabLandmarkTiles) throw new Error('MVT codec unavailable');
            return root.DetectLabMVT;
        }).catch(function (e) { codecPromise = null; throw e; });
        return codecPromise;
    }
    var libPromise = null, libBroken = false;
    function loadLandmarksLib() {
        if (root.DetectLabLandmarksLib) return Promise.resolve(root.DetectLabLandmarksLib);
        if (libBroken) return Promise.resolve(null);
        if (libPromise) return libPromise;
        libPromise = loadScriptOnce('js/vendor/landmarks/maplibre-landmarks.bundle.js?v=20261224-vector-basemap').then(function () {
            if (!root.DetectLabLandmarksLib) throw new Error('maplibre-landmarks unavailable');
            return root.DetectLabLandmarksLib;
        }).catch(function (e) {
            libPromise = null; libBroken = true;
            console.warn('[vector-basemap] 3D roofs/trees library unavailable, native walls only:', e);
            return null;
        });
        return libPromise;
    }

    // ── Overture release (STAC catalog, static fallback) ──────────────────
    var overtureReleaseJob = null;
    function latestOvertureRelease(fetcher) {
        fetcher = fetcher || function (u) { return root.fetch(u); };
        if (!overtureReleaseJob) {
            overtureReleaseJob = Promise.resolve()
                .then(function () { return fetcher(OVERTURE_STAC); })
                .then(function (r) { return r && r.ok ? r.json() : null; })
                .then(function (j) {
                    return (j && typeof j.latest === 'string' && /^[\w.-]+$/.test(j.latest)) ? j.latest : null;
                })
                .catch(function () { return null; })
                .then(function (release) { if (!release) overtureReleaseJob = null; return release; });
        }
        return overtureReleaseJob;
    }
    var overtureUrlJob = null;
    function resolveOvertureUrl() {
        if (!overtureUrlJob) {
            overtureUrlJob = latestOvertureRelease().then(function (release) {
                var rel = release || OVERTURE_FALLBACK_RELEASE;
                return OVERTURE_BUILDINGS_TEMPLATE.split('{release}').join(rel);
            });
        }
        return overtureUrlJob;
    }
    function overtureBaseUrl(buildingsUrl) {
        return buildingsUrl.replace(/\/buildings\.pmtiles$/, '/base.pmtiles');
    }

    // ── tvlandmarks:// tile rewriting (inferred roofs / keyless trees) ────
    var tvCache = new Map();
    var tvReaders = new Map();
    var TV_URL_RE = /^tvlandmarks:\/\/(roofs|trees)\/(\d+)\/(\d+)\/(\d+)\?src=(.+)$/;
    function tvTileJob(kind, z, x, y, src) {
        return loadCodec().then(function (codec) {
            if (!root.pmtiles || !root.pmtiles.PMTiles) throw new Error('pmtiles library unavailable');
            var tiles = root.DetectLabLandmarkTiles.create(codec);
            var reader = tvReaders.get(src);
            if (!reader) { reader = new root.pmtiles.PMTiles(src); tvReaders.set(src, reader); }
            return Promise.resolve(reader.getZxy(z, x, y)).then(function (tile) {
                if (!tile || !tile.data) return new ArrayBuffer(0);
                var bytes = kind === 'roofs'
                    ? tiles.buildingsWithInferredRoofs(tile.data, z, y)
                    : tiles.overtureTreesTile(tile.data);
                var buf = (bytes.buffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
                    ? bytes.buffer : bytes.slice().buffer;
                return buf;
            }, function () { return new ArrayBuffer(0); });
        });
    }
    function tvlandmarksHandler(params) {
        var url = params && params.url || '';
        var hit = tvCache.get(url);
        if (hit) {
            tvCache.delete(url); tvCache.set(url, hit);
            return hit.then(function (buf) { return { data: buf.slice(0) }; });
        }
        var m = TV_URL_RE.exec(url);
        if (!m) return Promise.reject(new Error('tvlandmarks: bad address ' + url.slice(0, 120)));
        var job = tvTileJob(m[1], +m[2], +m[3], +m[4], decodeURIComponent(m[5]));
        tvCache.set(url, job);
        job.catch(function () { tvCache.delete(url); });
        while (tvCache.size > 24) tvCache.delete(tvCache.keys().next().value);
        return job.then(function (buf) { return { data: buf.slice(0) }; });
    }
    function tvlandmarksTemplate(kind, pmtilesUrl) {
        return 'tvlandmarks://' + kind + '/{z}/{x}/{y}?src=' + encodeURIComponent(pmtilesUrl);
    }

    // ── glyph router (dlfonts://) so Liberty labels and the 3D map's own ──
    //    labels (DARE, OSM places…) share one glyphs address.
    var glyphTemplates = new Map();
    function stackKey(stack) { return Array.isArray(stack) ? stack.join(',') : String(stack || ''); }
    function registerGlyphs(stacks, template) {
        (stacks || []).forEach(function (s) { if (s) glyphTemplates.set(stackKey(s), template); });
    }
    function collectStacks(layers) {
        var seen = {}, out = [];
        (layers || []).forEach(function (l) {
            var stack = l && l.layout && l.layout['text-font'];
            if (Array.isArray(stack) && stack.length && !seen[stackKey(stack)]) {
                seen[stackKey(stack)] = 1; out.push(stack);
            }
        });
        return out;
    }
    function glyphsHandler(params) {
        var url = params && params.url || '';
        var m = /^dlfonts:\/\/(.+)\/(\d+-\d+)\.pbf$/.exec(url);
        if (!m) return Promise.reject(new Error('dlfonts: bad address ' + url.slice(0, 120)));
        var stack = m[1];
        try { stack = decodeURIComponent(stack); } catch (e) {}
        var template = glyphTemplates.get(stack) || LIBERTY_GLYPHS;
        var glyphUrl = template.split('{fontstack}').join(encodeURIComponent(stack))
            .split('{range}').join(m[2]);
        return root.fetch(glyphUrl).then(function (r) {
            if (!r.ok) throw new Error('Glyphs HTTP ' + r.status);
            return r.arrayBuffer();
        }).then(function (data) { return { data: data }; });
    }
    function routeGlyphs(map, libertyLayers) {
        try {
            if (typeof map.getGlyphs !== 'function' || typeof map.setGlyphs !== 'function') return;
            var current = map.getGlyphs();
            if (current && current !== GLYPH_TEMPLATE) {
                var layers = (map.getStyle().layers || []).filter(function (l) { return l.type === 'symbol'; });
                registerGlyphs(collectStacks(layers), current);
            }
            registerGlyphs(collectStacks(libertyLayers), LIBERTY_GLYPHS);
            if (current !== GLYPH_TEMPLATE) map.setGlyphs(GLYPH_TEMPLATE);
        } catch (e) { console.warn('[vector-basemap] glyphs routing:', e); }
    }

    // ── protocols, registered once on the MapLibre namespace ──────────────
    var protocolsReady = false;
    function ensureProtocols(ns) {
        if (protocolsReady || !ns || typeof ns.addProtocol !== 'function') return;
        protocolsReady = true;
        try {
            var shared = root.DetectLabLidar && typeof root.DetectLabLidar.register === 'function'
                && root.DetectLabLidar.register(ns);
            if (!shared && root.pmtiles && typeof root.pmtiles.Protocol === 'function') {
                ns.addProtocol('pmtiles', new root.pmtiles.Protocol().tile);
            }
        } catch (e) { console.warn('[vector-basemap] pmtiles protocol:', e); }
        try { ns.addProtocol('tvlandmarks', tvlandmarksHandler); } catch (e) { /* already registered */ }
        try { ns.addProtocol('dlfonts', glyphsHandler); } catch (e) { /* already registered */ }
    }

    // ── sprites (upstream lib/style-overlay.ts, ported) ───────────────────
    // A style's sprite is added under an id (never setSprite: that would drop
    // sprites other features added under their own ids); image names are
    // prefixed with it (withSprite) unless it is the "default" sprite, whose
    // names stay unprefixed. Per map, how many times each sprite was acquired
    // here: removed with the last release; a sprite that was already on the
    // map (not ours to remove) counts as Infinity.
    var spriteUsers = typeof WeakMap === 'function' ? new WeakMap() : null;
    function acquireSprite(map, url, id) {
        if (!map || typeof map.getSprite !== 'function' || typeof map.addSprite !== 'function') return null;
        var users = spriteUsers && spriteUsers.get(map);
        if (!users) { users = new Map(); if (spriteUsers) spriteUsers.set(map, users); }
        var present = [];
        try { present = map.getSprite() || []; } catch (e) { return null; }
        var have = null;
        for (var i = 0; i < present.length; i++) if (present[i] && present[i].url === url) { have = present[i]; break; }
        if (have) {
            users.set(have.id, (users.get(have.id) || Infinity) + 1 === Infinity ? Infinity : (users.get(have.id) || 0) + 1);
            return have.id;
        }
        try { map.addSprite(id, url); } catch (e) { return null; }
        var now = [];
        try { now = map.getSprite() || []; } catch (e) { return null; }
        var ok = now.some(function (s) { return s.id === id && s.url === url; });
        if (!ok) return null;
        users.set(id, 1);
        return id;
    }
    function releaseSprite(map, id) {
        if (!map || !spriteUsers) return;
        var users = spriteUsers.get(map);
        var n = (users && users.get(id)) || 0;
        if (n > 1) { users.set(id, n - 1); return; }
        if (users) users.delete(id);
        if (n !== 1) return;
        try {
            if (typeof map.getSprite === 'function' && (map.getSprite() || []).some(function (s) { return s.id === id; })) map.removeSprite(id);
        } catch (e) { /* torn down */ }
    }
    function prefixImage(value, id) {
        function text(s) { return s.trim() === '' ? s : id + ':' + s; }
        if (typeof value === 'string') return text(value);
        if (Array.isArray(value)) {
            var op = value[0], args = value.slice(1);
            var each = function (keep) {
                return [op].concat(args.map(function (a, i) { return keep(i) ? prefixImage(a, id) : a; }));
            };
            switch (op) {
                case 'literal': return value;
                case 'image': return ['image', prefixImage(args[0], id)];
                case 'coalesce': return each(function () { return true; });
                case 'match': return each(function (i) { return i > 0 && (i % 2 === 0 || i === args.length - 1); });
                case 'case': return each(function (i) { return i % 2 === 1 || i === args.length - 1; });
                case 'step': return each(function (i) { return i > 0 && i % 2 === 1; });
                case 'let': return each(function (i) { return i === args.length - 1; });
                default: return ['concat', id + ':', value];
            }
        }
        if (value && typeof value === 'object') {
            var out = {};
            Object.keys(value).forEach(function (k) { out[k] = value[k]; });
            if (value.stops) out.stops = value.stops.map(function (s) { return [s[0], prefixImage(s[1], id)]; });
            if (value.default !== undefined) out.default = prefixImage(value.default, id);
            return out;
        }
        return value;
    }
    var IMAGE_LAYOUT = ['icon-image'];
    var IMAGE_PAINT = ['fill-pattern', 'line-pattern', 'fill-extrusion-pattern', 'background-pattern'];
    function withSprite(layer, id) {
        if (id === 'default') return layer;
        function patch(group, names) {
            if (!group || !names.some(function (n) { return group[n] !== undefined; })) return group;
            var out = {};
            Object.keys(group).forEach(function (k) { out[k] = group[k]; });
            names.forEach(function (n) { if (out[n] !== undefined) out[n] = prefixImage(out[n], id); });
            return out;
        }
        var layout = patch(layer.layout, IMAGE_LAYOUT), paint = patch(layer.paint, IMAGE_PAINT);
        if (layout === layer.layout && paint === layer.paint) return layer;
        var copy = {};
        Object.keys(layer).forEach(function (k) { copy[k] = layer[k]; });
        if (layout) copy.layout = layout;
        if (paint) copy.paint = paint;
        return copy;
    }

    // ── Liberty style (OSM roads + labels) ────────────────────────────────
    var libertyJob = null;
    function loadLiberty() {
        if (!libertyJob) {
            libertyJob = root.fetch(LIBERTY_URL).then(function (r) {
                if (!r.ok) throw new Error('Liberty style HTTP ' + r.status);
                return r.json();
            }).catch(function (e) { libertyJob = null; throw e; });
        }
        return libertyJob;
    }
    function libertyVectorSourceId(style) {
        var sources = (style && style.sources) || {};
        var ids = Object.keys(sources).filter(function (id) { return sources[id].type === 'vector'; });
        return ids[0] || null;
    }
    function libertySourceSpec(style) {
        var src = style.sources[libertyVectorSourceId(style)] || {};
        var spec = { type: 'vector', attribution: LIBERTY_ATTRIBUTION };
        if (src.url) spec.url = src.url;
        if (src.tiles) spec.tiles = src.tiles;
        return spec;
    }
    function libertyLayers(style, prefix, sourceId) {
        var vectorId = libertyVectorSourceId(style);
        return (style.layers || [])
            .filter(function (l) { return (l.type === 'line' || l.type === 'symbol') && l.source === vectorId; })
            .map(function (l) {
                var copy = JSON.parse(JSON.stringify(l));
                copy.id = prefix + l.id;
                copy.source = sourceId;
                return copy;
            });
    }

    // ── shared expressions ────────────────────────────────────────────────
    function fallbackHeightExpression(fallback) {
        var height = ['to-number', ['get', 'height'], -1];
        var floors = ['to-number', ['get', 'num_floors'], -1];
        return ['case', ['>', height, 0], height,
            ['>', floors, 0], ['*', ['to-number', ['get', 'num_floors'], 0], FLOOR_M],
            fallback];
    }
    function fallbackBaseExpression() {
        return ['max', 0, ['to-number', ['get', 'min_height'], 0]];
    }
    function facadeColorExpression() {
        return ['case', ['has', 'facade_color'], ['to-color', ['get', 'facade_color'], WALL_COLOR], WALL_COLOR];
    }
    function vidaColorExpression() {
        return ['match', ['to-string', ['get', 'bf_source']],
            'osm', '#7ebc6f', 'google', '#4285f4', 'microsoft', '#f25022', '#b8b2a7'];
    }
    function knownHeightFilter() {
        return ['any', ['has', 'height'], ['>', ['to-number', ['get', 'num_floors'], 0], 0]];
    }
    function seasonForSetting(setting, dayOfYear, lat, seasonAt) {
        if (setting === 'today') return 'auto';
        if (setting !== 'sun') return setting;
        var year = new Date().getUTCFullYear();
        return seasonAt(new Date(Date.UTC(year, 0, Math.round(dayOfYear))), lat);
    }
    function seasonFor(lib, map) {
        var lat = 0;
        try { lat = map.getCenter().lat; } catch (e) {}
        var now = new Date();
        var start = Date.UTC(now.getUTCFullYear(), 0, 0);
        var dayOfYear = Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - start) / 86400000);
        return seasonForSetting(state.season, dayOfYear, lat, lib.seasonAt);
    }

    function firstSymbolBeforeId(map) {
        try {
            var layers = (map.getStyle() || {}).layers || [];
            for (var i = 0; i < layers.length; i++) if (layers[i].type === 'symbol') return layers[i].id;
        } catch (e) {}
        return undefined;
    }
    var lastPaint = new WeakMap();
    function setPaintIfChanged(map, layerId, prop, value) {
        var key = JSON.stringify(value);
        var cache = lastPaint.get(map);
        if (!cache) { cache = Object.create(null); lastPaint.set(map, cache); }
        var k = layerId + '|' + prop;
        if (cache[k] === key) return;
        cache[k] = key;
        try { map.setPaintProperty(layerId, prop, value); } catch (e) {}
    }

    // ══ 2D overlay map (flat fills under the Leaflet camera) ═════════════
    var map2d = null, map2dReady = null, container2d = null;
    var zoomAnimating2d = false, renderedZoom2d = null;
    function syncCamera2d() {
        var leaflet = root._dlMap;
        if (!map2d || !leaflet || zoomAnimating2d || leaflet._animatingZoom ||
            (leaflet.touchZoom && leaflet.touchZoom._zooming)) return;
        var c = leaflet.getCenter();
        map2d.resize();
        map2d.jumpTo({ center: [c.lng, c.lat], zoom: leaflet.getZoom() - 1, bearing: 0, pitch: 0 });
        renderedZoom2d = leaflet.getZoom();
    }
    function animateCamera2d(center, zoom, pinch) {
        var leaflet = root._dlMap;
        if (!map2d || !container2d || !leaflet || !center || !Number.isFinite(zoom) || renderedZoom2d == null) return;
        zoomAnimating2d = true;
        var size = leaflet.getSize();
        var scale = leaflet.getZoomScale(zoom, renderedZoom2d);
        var target = map2d.project([center.lng, center.lat]);
        var dx = (size.x / 2 - target.x) * scale;
        var dy = (size.y / 2 - target.y) * scale;
        container2d.style.transition = pinch ? 'none' : 'transform 0.25s cubic-bezier(0,0,0.25,1)';
        container2d.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + scale + ')';
    }
    function settleCamera2d() {
        var leaflet = root._dlMap;
        zoomAnimating2d = false;
        if (!map2d || !container2d || !leaflet) return;
        container2d.style.transition = 'none';
        syncCamera2d();
        container2d.style.transform = '';
        (root.requestAnimationFrame || root.setTimeout)(function () {
            if (container2d) container2d.style.transition = '';
        }, 0);
    }
    function ensure2D() {
        if (map2dReady) return map2dReady;
        var leaflet = root._dlMap;
        if (!leaflet) return Promise.reject(new Error('Map not ready'));
        map2dReady = loadMapLibreSDK().then(function (ns) {
            ensureProtocols(ns);
            container2d = doc.createElement('div');
            container2d.className = 'vector-basemap-map leaflet-zoom-animated';
            leaflet.getContainer().appendChild(container2d);
            var c = leaflet.getCenter();
            map2d = new ns.Map({
                container: container2d,
                style: { version: 8, glyphs: LIBERTY_GLYPHS, sprite: LIBERTY_SPRITE, sources: {}, layers: [] },
                center: [c.lng, c.lat], zoom: leaflet.getZoom() - 1, interactive: false,
                attributionControl: false, fadeDuration: 0, renderWorldCopies: false,
            });
            map2d.on('error', function (e) {
                setStatus((e && e.error && e.error.message) || 'Tile error', true);
            });
            leaflet.on('move resize', syncCamera2d);
            leaflet.on('zoomanim', function (e) { animateCamera2d(e.center, e.zoom, false); });
            leaflet.on('zoom', function (e) {
                if (e && e.pinch) animateCamera2d(leaflet.getCenter(), leaflet.getZoom(), true);
            });
            leaflet.on('zoomstart', function () { zoomAnimating2d = true; });
            leaflet.on('zoomend', settleCamera2d);
            leaflet.on('moveend', syncCamera2d);
            syncCamera2d();
            return new Promise(function (resolve) { map2d.once('load', resolve); });
        }).then(function () { sync2D(); return map2d; })
            .catch(function (e) { map2dReady = null; throw e; });
        return map2dReady;
    }
    function removeLayerIf(map, id) { try { if (map.getLayer(id)) map.removeLayer(id); } catch (e) {} }
    function removeSourceIf(map, id) { try { if (map.getSource(id)) map.removeSource(id); } catch (e) {} }

    var overtureUrl = null;
    function overtureUrlReady() {
        if (overtureUrl) return Promise.resolve(overtureUrl);
        return resolveOvertureUrl().then(function (url) { overtureUrl = url; return url; });
    }
    function syncOverture2D() {
        if (!map2d) return;
        if (!state.overture) {
            ['vb2d-overture-building-line', 'vb2d-overture-building-fill', 'vb2d-overture-part-fill']
                .forEach(function (id) { removeLayerIf(map2d, id); });
            removeSourceIf(map2d, 'vb2d-overture');
            return;
        }
        overtureUrlReady().then(function (url) {
            if (!map2d || !state.overture) return;
            var before = firstSymbolBeforeId(map2d);
            if (!map2d.getSource('vb2d-overture')) {
                map2d.addSource('vb2d-overture', {
                    type: 'vector', tiles: ['pmtiles://' + url + '/{z}/{x}/{y}'],
                    minzoom: 5, maxzoom: 14, attribution: OVERTURE_ATTRIBUTION,
                });
            }
            if (!map2d.getLayer('vb2d-overture-building-fill')) {
                map2d.addLayer({
                    id: 'vb2d-overture-building-fill', type: 'fill', source: 'vb2d-overture',
                    'source-layer': 'building', minzoom: 13,
                    filter: ['!=', ['get', 'has_parts'], true],
                    paint: { 'fill-color': WALL_COLOR, 'fill-opacity': 0.88 },
                }, before);
            }
            if (!map2d.getLayer('vb2d-overture-part-fill')) {
                map2d.addLayer({
                    id: 'vb2d-overture-part-fill', type: 'fill', source: 'vb2d-overture',
                    'source-layer': 'building_part', minzoom: 13,
                    paint: { 'fill-color': WALL_COLOR, 'fill-opacity': 0.88 },
                }, before);
            }
            if (!map2d.getLayer('vb2d-overture-building-line')) {
                map2d.addLayer({
                    id: 'vb2d-overture-building-line', type: 'line', source: 'vb2d-overture',
                    'source-layer': 'building', minzoom: 13,
                    filter: ['!=', ['get', 'has_parts'], true],
                    paint: {
                        'line-color': 'rgba(60,55,50,0.35)', 'line-opacity': 0.7,
                        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.4, 17, 1.4],
                    },
                }, before);
            }
        }).catch(function (e) { setStatus(e.message || 'Overture unavailable', true); });
    }
    function syncVida2D() {
        if (!map2d) return;
        if (!state.vida) {
            removeLayerIf(map2d, 'vb2d-vida-fill');
            removeSourceIf(map2d, 'vb2d-vida');
            return;
        }
        var before = firstSymbolBeforeId(map2d);
        if (!map2d.getSource('vb2d-vida')) {
            map2d.addSource('vb2d-vida', {
                type: 'vector', tiles: ['pmtiles://' + VIDA_URL + '/{z}/{x}/{y}'],
                minzoom: 0, maxzoom: 15, attribution: VIDA_ATTRIBUTION,
            });
        }
        if (!map2d.getLayer('vb2d-vida-fill')) {
            map2d.addLayer({
                id: 'vb2d-vida-fill', type: 'fill', source: 'vb2d-vida',
                'source-layer': VIDA_LAYER, minzoom: 11,
                paint: { 'fill-color': vidaColorExpression(), 'fill-opacity': 0.8 },
            }, before);
        }
    }
    function syncRoads2D() {
        if (!map2d) return;
        if (!state.roads) {
            try {
                (map2d.getStyle().layers || [])
                    .filter(function (l) { return l.id.indexOf('vb2d-osm-') === 0; })
                    .forEach(function (l) { removeLayerIf(map2d, l.id); });
            } catch (e) {}
            removeSourceIf(map2d, 'vb2d-osm');
            return;
        }
        loadLiberty().then(function (style) {
            if (!map2d || !state.roads) return;
            if (!map2d.getSource('vb2d-osm')) map2d.addSource('vb2d-osm', libertySourceSpec(style));
            libertyLayers(style, 'vb2d-osm-', 'vb2d-osm').forEach(function (layer) {
                if (!map2d.getLayer(layer.id)) map2d.addLayer(layer);
            });
        }).catch(function (e) { setStatus('OSM roads + labels: ' + (e.message || e), true); });
    }
    function sync2D() {
        if (!map2d) return;
        syncOverture2D();
        syncVida2D();
        syncRoads2D();
    }

    // ══ 3D terrain map (extrusions, roofs, trees, Liberty) ═══════════════
    var hookedMaps = typeof WeakSet === 'function' ? new WeakSet() : null;
    var hookedList = [];
    var treesLayer3D = null;
    var roofsKey3D = '';
    var treeSourceKey3D = '';
    var overtureUrl3D = null;
    var libertyStyle3D = null;      /* the fetched Liberty style, cached for sync3D */
    var libertyJob3D = null;        /* its one in-flight install job */

    function removeOvertureLayers3D(map) {
        removeLayerIf(map, 'dl3d-roofs');
        removeLayerIf(map, 'dl3d-wall-parts');
        removeLayerIf(map, 'dl3d-wall-buildings');
        removeSourceIf(map, 'dl3d-overture');
        roofsKey3D = '';
    }
    function removeTrees3D(map) {
        ['dl3d-trees', 'dl3d-trees-keep-water', 'dl3d-trees-keep-pois', 'dl3d-trees-keep']
            .forEach(function (id) { removeLayerIf(map, id); });
        removeSourceIf(map, 'dl3d-overture-trees');
        removeSourceIf(map, 'dl3d-protomaps');
        treesLayer3D = null;
        treeSourceKey3D = '';
    }
    function removeVida3D(map) {
        removeLayerIf(map, 'dl3d-vida-fill');
        removeSourceIf(map, 'dl3d-vida');
    }
    var roadsSprite3D = null; // { map, id } acquired for the Liberty layers
    function removeRoads3D(map) {
        try {
            (map.getStyle().layers || [])
                .filter(function (l) { return l.id.indexOf('dl3d-osm-') === 0; })
                .forEach(function (l) { removeLayerIf(map, l.id); });
        } catch (e) {}
        removeSourceIf(map, 'dl3d-osm');
        if (roadsSprite3D && roadsSprite3D.map === map) {
            releaseSprite(map, roadsSprite3D.id);
            roadsSprite3D = null;
        }
    }

    function buildOverture3D(map, url) {
        var lib = root.DetectLabLandmarksLib || null;
        var sourceId = 'dl3d-overture';
        var tiles = state.roofs === 'inferred'
            ? [tvlandmarksTemplate('roofs', url)]
            : ['pmtiles://' + url + '/{z}/{x}/{y}'];
        var existing = null;
        try { existing = map.getSource(sourceId); } catch (e) {}
        if (existing && existing.tiles && existing.tiles[0] !== tiles[0]) {
            removeOvertureLayers3D(map);
            existing = null;
        }
        if (!existing) {
            map.addSource(sourceId, {
                type: 'vector', tiles: tiles, minzoom: 5, maxzoom: 14,
                attribution: OVERTURE_ATTRIBUTION,
            });
        }
        var dh = Math.max(0, state.defaultHeight);
        var height = lib ? lib.buildingHeight(undefined, dh) : fallbackHeightExpression(dh);
        var base = lib ? lib.buildingBase() : fallbackBaseExpression();
        var color = (state.facades && !lib) ? facadeColorExpression() : WALL_COLOR;
        var known = dh > 0 ? null : knownHeightFilter();
        var paint = {
            'fill-extrusion-color': color,
            'fill-extrusion-height': height,
            'fill-extrusion-base': base,
        };
        var before = firstSymbolBeforeId(map);
        function ensureWall(id, sourceLayer, filter) {
            if (!map.getLayer(id)) {
                var spec = {
                    id: id, type: 'fill-extrusion', source: sourceId,
                    'source-layer': sourceLayer, minzoom: 14, paint: paint,
                };
                if (filter) spec.filter = filter;
                map.addLayer(spec, before);
            } else {
                Object.keys(paint).forEach(function (prop) {
                    setPaintIfChanged(map, id, prop, paint[prop]);
                });
                var currentFilter = null;
                try { currentFilter = map.getFilter(id) || null; } catch (e) {}
                // `undefined` and `null` both mean "no filter" (getFilter
                // returns undefined for one): comparing them raw would call
                // setFilter on every styledata, each firing the next one.
                if (JSON.stringify(currentFilter) !== JSON.stringify(filter || null)) {
                    try { map.setFilter(id, filter || null); } catch (e) {}
                }
            }
        }
        ensureWall('dl3d-wall-buildings', 'building',
            known ? ['all', ['!=', ['get', 'has_parts'], true], known] : ['!=', ['get', 'has_parts'], true]);
        ensureWall('dl3d-wall-parts', 'building_part', known);

        if (!lib) { roofsKey3D = ''; return; }
        var key = state.roofs + '|' + (state.facades ? 1 : 0);
        if (map.getLayer('dl3d-roofs') && roofsKey3D === key) return;
        removeLayerIf(map, 'dl3d-roofs');
        try {
            var options = {
                id: 'dl3d-roofs', source: sourceId,
                extrusionLayer: ['dl3d-wall-buildings', 'dl3d-wall-parts'],
                wallColors: !!state.facades, gableColor: WALL_COLOR,
                farCutoff: false,
                onError: function (err) { console.warn('[vector-basemap] roofs', err); },
            };
            if (state.roofs === 'flat') options.fields = { roof_shape: NO_ROOF_FIELD };
            else if (state.roofs === 'inferred') options.fields = { roof_shape: 'tv_roof_shape' };
            map.addLayer(new lib.RoofsLayer(options), before);
            markThreeUsed(map);
            roofsKey3D = key;
        } catch (e) {
            console.warn('[vector-basemap] roofs layer:', e);
            roofsKey3D = '';
        }
    }

    function buildTrees3D(map, buildingsUrl) {
        var lib = root.DetectLabLandmarksLib || null;
        if (!lib || !state.trees) {
            if (map.getLayer('dl3d-trees')) removeTrees3D(map);
            return;
        }
        var key = state.protomapsKey ? 'protomaps:' + state.protomapsKey : 'overture';
        var sourceId = state.protomapsKey ? 'dl3d-protomaps' : 'dl3d-overture-trees';
        if (treeSourceKey3D && treeSourceKey3D !== key) removeTrees3D(map);
        var before = firstSymbolBeforeId(map);
        try {
            if (state.protomapsKey) {
                if (!map.getSource(sourceId)) {
                    map.addSource(sourceId, {
                        type: 'vector',
                        url: 'https://api.protomaps.com/tiles/v4.json?key=' + encodeURIComponent(state.protomapsKey),
                        attribution: PROTOMAPS_ATTRIBUTION,
                    });
                }
            } else if (!map.getSource(sourceId)) {
                map.addSource(sourceId, {
                    type: 'vector',
                    tiles: [tvlandmarksTemplate('trees', overtureBaseUrl(buildingsUrl))],
                    minzoom: 13, maxzoom: 13, attribution: OVERTURE_ATTRIBUTION,
                });
            }
            // Keep-layers: MapLibre loads a source's tiles only while a layer
            // uses them, and past the source maxzoom keeps only the source
            // layers a style layer uses — these invisible layers keep pois
            // and water loaded alongside landuse (upstream LandmarksLayers).
            if (!map.getLayer('dl3d-trees-keep')) {
                map.addLayer({ id: 'dl3d-trees-keep', type: 'fill', source: sourceId, 'source-layer': 'landuse', minzoom: 14, paint: { 'fill-opacity': 0 } }, before);
            }
            if (!map.getLayer('dl3d-trees-keep-pois')) {
                map.addLayer({ id: 'dl3d-trees-keep-pois', type: 'circle', source: sourceId, 'source-layer': 'pois', minzoom: 14, filter: ['==', ['get', 'kind'], 'tree'], paint: { 'circle-opacity': 0, 'circle-radius': 0 } }, before);
            }
            if (!map.getLayer('dl3d-trees-keep-water')) {
                map.addLayer({ id: 'dl3d-trees-keep-water', type: 'fill', source: sourceId, 'source-layer': 'water', minzoom: 14, paint: { 'fill-opacity': 0 } }, before);
            }
            if (!map.getLayer('dl3d-trees')) {
                treesLayer3D = new lib.TreesLayer({
                    id: 'dl3d-trees', source: sourceId, density: state.treeDensity,
                    farCutoff: false, wind: { strength: 0 },
                    season: seasonFor(lib, map),
                    onError: function (err) { console.warn('[vector-basemap] trees', err); },
                });
                map.addLayer(treesLayer3D, before);
                markThreeUsed(map);
            }
            treeSourceKey3D = key;
        } catch (e) {
            console.warn('[vector-basemap] trees:', e);
            setStatus('Trees: ' + (e && e.message || e), true);
        }
    }

    function buildVida3D(map) {
        if (!map.getSource('dl3d-vida')) {
            map.addSource('dl3d-vida', {
                type: 'vector', tiles: ['pmtiles://' + VIDA_URL + '/{z}/{x}/{y}'],
                minzoom: 0, maxzoom: 15, attribution: VIDA_ATTRIBUTION,
            });
        }
        if (!map.getLayer('dl3d-vida-fill')) {
            map.addLayer({
                id: 'dl3d-vida-fill', type: 'fill', source: 'dl3d-vida',
                'source-layer': VIDA_LAYER, minzoom: 11,
                paint: { 'fill-color': vidaColorExpression(), 'fill-opacity': 0.8 },
            }, firstSymbolBeforeId(map));
        }
    }

    function buildRoads3D(map, style) {
        if (!map.getSource('dl3d-osm')) map.addSource('dl3d-osm', libertySourceSpec(style));
        // Liberty's sprite as the "default" sprite (image names unprefixed);
        // when the map already reads that sprite under another id, Liberty's
        // names are prefixed with it (upstream VectorBasemapLayer).
        var spriteId = typeof style.sprite === 'string' ? acquireSprite(map, style.sprite, 'default') : null;
        if (spriteId && (!roadsSprite3D || roadsSprite3D.map !== map || roadsSprite3D.id !== spriteId)) {
            roadsSprite3D = { map: map, id: spriteId };
        }
        var layers = libertyLayers(style, 'dl3d-osm-', 'dl3d-osm')
            .map(function (l) { return spriteId ? withSprite(l, spriteId) : l; });
        routeGlyphs(map, layers);
        layers.forEach(function (layer) {
            if (!map.getLayer(layer.id)) map.addLayer(layer);
        });
    }

    /* Resolve the Overture address once for the 3D map (buildings and the
     * keyless trees read the same release), then resync whatever map is
     * current. Shared by the buildings and trees branches below. */
    var overtureUrlJob3D = null;
    function ensureOvertureUrl3D() {
        if (overtureUrl3D) return;
        if (!overtureUrlJob3D) {
            overtureUrlJob3D = overtureUrlReady().then(function (url) {
                overtureUrl3D = url;
                overtureUrlJob3D = null;
                var viewer = root.DetectLabMap3D;
                var current = viewer && viewer.getMap && viewer.getMap();
                if (current) sync3D(current);
            }, function (e) {
                overtureUrlJob3D = null;
                setStatus((e && e.message) || 'Overture unavailable', true);
            });
        }
    }

    /* Maps whose three.js renderer (roofs/trees) has ever drawn on their
     * canvas. The 3D view parks such a map instead of destroying it (see
     * detach3D): destroying a canvas the library rendered on stalls the
     * teardown — upstream never destroys its map at all, it only unmounts
     * these layers. */
    var threeUsedMaps = typeof WeakSet === 'function' ? new WeakSet() : null;
    var threeUsedList = [];
    function markThreeUsed(map) {
        if (threeUsedMaps) threeUsedMaps.add(map);
        else if (threeUsedList.indexOf(map) < 0) threeUsedList.push(map);
    }
    function usedThreeOn(map) {
        if (!map) return false;
        return threeUsedMaps ? threeUsedMaps.has(map) : threeUsedList.indexOf(map) >= 0;
    }

    /* Live theme/season/density on the library (no rebuild) — upstream's
     * separate effects: setTheme on theme change, setSeason on season
     * change, setDensity on density change. NOT run from sync3D: styledata
     * fires for every style mutation, and the library must not be poked
     * from inside its own stylespan. */
    var liveCache3D = typeof WeakMap === 'function' ? new WeakMap() : null;
    function liveUpdate3D(map) {
        var lib = root.DetectLabLandmarksLib || null;
        if (!lib || !map || !liveCache3D) return;
        var cache = liveCache3D.get(map);
        if (!cache) { cache = {}; liveCache3D.set(map, cache); }
        if (cache.theme !== state.theme) {
            try { lib.setTheme(map, state.theme); } catch (e) {}
            cache.theme = state.theme;
        }
        if (treesLayer3D && map.getLayer('dl3d-trees')) {
            if (cache.density !== state.treeDensity) {
                try { treesLayer3D.setDensity(state.treeDensity); } catch (e) {}
                cache.density = state.treeDensity;
            }
            var seasonKey = state.season + '|' + seasonFor(lib, map);
            if (cache.seasonKey !== seasonKey) {
                try { treesLayer3D.setSeason(seasonFor(lib, map)); } catch (e) {}
                cache.seasonKey = seasonKey;
            }
        }
    }

    function sync3D(map) {
        if (!map || !map.getStyle) return;
        try { if (!map.style || map._removed) return; } catch (e) { return; }
        try {
            if (state.overture) {
                if (!overtureUrl3D) ensureOvertureUrl3D();
                else buildOverture3D(map, overtureUrl3D);
            } else if (map.getLayer('dl3d-wall-buildings') || map.getLayer('dl3d-roofs')) {
                removeOvertureLayers3D(map);
            }
            // Trees are their own toggle (upstream treeSource depends on the
            // Trees switch and the Protomaps key, not on the roofs switch);
            // keyless, they still read Overture's base theme of the release.
            if (state.trees && root.DetectLabLandmarksLib) {
                if (!overtureUrl3D) ensureOvertureUrl3D();
                else buildTrees3D(map, overtureUrl3D);
            } else if (map.getLayer('dl3d-trees')) {
                removeTrees3D(map);
            }
            if (state.vida) buildVida3D(map);
            else if (map.getLayer('dl3d-vida-fill')) removeVida3D(map);
            if (state.roads) {
                /* Once per style generation, not once per styledata:
                 * sync3D runs on every styledata event, and re-running the
                 * Liberty install (sprite acquire, glyph routing, ~110
                 * layer specs) from a fresh promise callback each time is
                 * churn piled on the map's busiest moments. The style
                 * itself is fetched once (loadLiberty caches its promise);
                 * buildRoads3D is idempotent, so rebuild only while this
                 * map's dl3d-osm source is missing (first install, or a
                 * fresh style after a reopen). */
                if (!map.getSource('dl3d-osm')) {
                    if (libertyStyle3D) {
                        buildRoads3D(map, libertyStyle3D);
                    } else if (!libertyJob3D) {
                        libertyJob3D = loadLiberty().then(function (style) {
                            libertyStyle3D = style;
                            libertyJob3D = null;
                            var viewer = root.DetectLabMap3D;
                            var current = viewer && viewer.getMap && viewer.getMap();
                            if (current && state.roads && !current.getSource('dl3d-osm')) buildRoads3D(current, style);
                        }).catch(function (e) {
                            libertyJob3D = null;
                            setStatus('OSM roads + labels: ' + (e.message || e), true);
                        });
                    }
                }
            } else {
                var has = (map.getStyle().layers || []).some(function (l) { return l.id.indexOf('dl3d-osm-') === 0; });
                if (has) removeRoads3D(map);
            }
        } catch (e) {
            console.warn('[vector-basemap] 3D sync:', e);
        }
    }

    /* Hook the styledata resync once per map, with a named handler detach3D
     * can take off again (upstream's effect cleanup does map.off first). */
    var styledataHandlers = typeof WeakMap === 'function' ? new WeakMap() : null;
    function hook3D(map) {
        var hooked = hookedMaps ? hookedMaps.has(map) : hookedList.indexOf(map) >= 0;
        if (hooked) return;
        if (hookedMaps) hookedMaps.add(map); else hookedList.push(map);
        var handler = function () { sync3D(map); };
        if (styledataHandlers) styledataHandlers.set(map, handler);
        map.on('styledata', handler);
    }

    /* Upstream unmount cleanup, for when the 3D map goes away: off first,
     * then the custom layers (removing them runs the library's onRemove —
     * the last one disposes the three.js renderer and its canvas listeners
     * while the map is still healthy), then the rest, then the sources. */
    function detach3D(map) {
        if (!map) return;
        try {
            var handler = styledataHandlers && styledataHandlers.get(map);
            if (handler && typeof map.off === 'function') map.off('styledata', handler);
            if (styledataHandlers) styledataHandlers.delete(map);
            if (hookedMaps) hookedMaps.delete(map);
            var at = hookedList.indexOf(map);
            if (at >= 0) hookedList.splice(at, 1);
            removeTrees3D(map);
            removeOvertureLayers3D(map);
            removeVida3D(map);
            removeRoads3D(map);
        } catch (e) {
            console.warn('[vector-basemap] detach 3D:', e);
        }
    }

    function apply3D() {
        var viewer = root.DetectLabMap3D;
        if (!viewer || !viewer.isOpen || !viewer.isOpen()) return;
        var map = viewer.getMap && viewer.getMap();
        if (!map) return;
        ensureProtocols(root.maplibregl);
        hook3D(map);
        sync3D(map);
        liveUpdate3D(map);
        if ((state.overture || state.trees) && !root.DetectLabLandmarksLib) {
            // Roofs, facades and trees want the library; walls work without it.
            loadLandmarksLib().then(function (lib) {
                if (lib) { sync3D(map); liveUpdate3D(map); }
            });
        }
    }

    function applyAll() {
        saveState();
        if (state.overture || state.vida || state.roads) {
            ensure2D().catch(function (e) { setStatus(e.message || 'Vector layers unavailable', true); });
        }
        if (map2d) sync2D();
        apply3D();
        updateCredits();
    }

    // ══ UI (Basemaps fold of the terrain sheet) ══════════════════════════
    var uiBox = null, creditsNode = null;
    function el(tag, props, children) {
        var node = doc.createElement(tag);
        if (props) Object.keys(props).forEach(function (k) {
            if (props[k] === null || props[k] === undefined) return;
            if (k === 'text') node.textContent = props[k];
            else if (k === 'class') node.className = props[k];
            else node.setAttribute(k, props[k]);
        });
        (children || []).forEach(function (c) { if (c) node.appendChild(c); });
        return node;
    }
    function updateCredits() {
        if (!creditsNode) return;
        var credits = SOURCES.filter(function (s) { return state[s.id]; })
            .map(function (s) { return s.credit; });
        creditsNode.textContent = credits.join(' · ');
        creditsNode.hidden = !credits.length;
    }
    function settingsBox() {
        var box = el('div', {});
        box.style.cssText = 'padding-left:14px;border-left:2px solid rgba(127,127,127,.25);margin:2px 4px 8px 6px';
        return box;
    }
    function checkRow(id, labelPair, titlePair, checked, onChange) {
        var input = el('input', { type: 'checkbox', id: id, 'aria-label': t(labelPair) });
        input.checked = !!checked;
        input.addEventListener('change', function () { onChange(input.checked); });
        var row = el('div', { class: 'ts-src-row' }, [
            input,
            el('span', { class: 'ts-src-name', text: t(labelPair), title: titlePair ? t(titlePair) : null }),
        ]);
        return { row: row, input: input };
    }
    function labelledSelect(labelPair, value, options, onChange) {
        var select = el('select', { class: 'ts-src-select', 'aria-label': t(labelPair) });
        Object.keys(options).forEach(function (key) {
            var opt = el('option', { value: key, text: t(options[key]) });
            select.appendChild(opt);
        });
        select.value = value;
        select.addEventListener('change', function () { onChange(select.value); });
        var row = el('div', { class: 'ts-src-row vb-field' }, [
            el('span', { class: 'ts-src-name', text: t(labelPair) }),
            select,
        ]);
        return row;
    }
    function labelledRange(labelPair, value, attrs, format, onInput) {
        // Callers pass either a [en, ro] pair or a function returning the
        // already-resolved string (the height/density labels change with
        // state). t() on a function read pair[1] off it and rendered an
        // EMPTY label — the blank slider captions in the panel photos.
        // Normalise both shapes through one resolver.
        function resolveLabel() {
            var v = typeof labelPair === 'function' ? labelPair() : labelPair;
            return Array.isArray(v) ? t(v) : v;
        }
        var range = el('input', Object.assign({ type: 'range', 'aria-label': resolveLabel() }, attrs));
        range.value = value;
        var out = el('span', { class: 'ts-src-name', text: format(value) });
        out.style.minWidth = '52px';
        out.style.textAlign = 'right';
        var labelNode = el('span', { class: 'ts-src-name', text: resolveLabel() });
        range.addEventListener('input', function () {
            var v = Number(range.value);
            labelNode.textContent = resolveLabel();
            out.textContent = format(v);
            onInput(v);
        });
        var row = el('div', { class: 'ts-src-row vb-field' }, [labelNode, range, out]);
        return row;
    }
    var heightTimer = null;
    function renderUI(box) {
        box.replaceChildren();
        statusNode = el('p', { class: 'ts-src-note', role: 'status' });
        creditsNode = el('p', { class: 'ts-src-note' });

        // Buildings (Overture), with its settings.
        var overtureSettings = settingsBox();
        var treesSettings = settingsBox();
        // Roofs
        var roofsRow = labelledSelect(['Roofs', 'Acoperișuri'], state.roofs, ROOF_STYLES, function (v) {
            state.roofs = v; applyAll(); refreshOvertureSettings();
        });
        var inferredNote = el('p', {
            class: 'ts-src-note',
            text: t(['Inferred roofs are guessed from each building\'s class, floors and footprint, not mapped: right for a Paris block or a house, wrong often enough elsewhere.',
                'Acoperișurile inferate sunt ghicite după clasa, etajele și amprenta fiecărei clădiri, nu cartate: potrivite pentru un bloc parizian sau o casă, greșite destul de des în altă parte.']),
        });
        overtureSettings.appendChild(roofsRow);
        overtureSettings.appendChild(inferredNote);
        // Facade colors
        var facades = checkRow('vb-facades', ['Facade colors', 'Culori de fațadă'],
            ['Paint the walls in Overture\'s facade color or material, toned down.',
             'Colorează pereții în culoarea de fațadă sau materialul Overture, atenuat.'],
            state.facades, function (on) { state.facades = on; applyAll(); });
        overtureSettings.appendChild(facades.row);
        // Height when unknown
        var heightRow = labelledRange(
            function () { return state.defaultHeight > 0 ? ['Height when unknown', 'Înălțime când e necunoscută'] : ['Height when unknown: hidden', 'Înălțime când e necunoscută: ascunse'];[lang() === 'ro' ? 1 : 0]; },
            state.defaultHeight, { min: 0, max: DEFAULT_HEIGHT_MAX_M, step: 1 },
            function (v) { return v > 0 ? v + ' m' : '0 m'; },
            function (v) {
                state.defaultHeight = v;
                saveState();
                clearTimeout(heightTimer);
                heightTimer = setTimeout(applyAll, 300);
            });
        overtureSettings.appendChild(heightRow);
        // Trees + season + density
        var trees = checkRow('vb-trees', ['Trees', 'Copaci'],
            ['Trees mapped in OpenStreetMap, plus trees scattered in parks and woods. Drawn in the 3D view.',
             'Copaci cartati în OpenStreetMap, plus copaci împrăștiați în parcuri și păduri. Desenați în vizualizarea 3D.'],
            state.trees, function (on) { state.trees = on; applyAll(); refreshOvertureSettings(); });
        overtureSettings.appendChild(trees.row);
        var keyInput = el('input', {
            type: 'password', class: 'ts-src-select',
            placeholder: t(['Paste key here', 'Lipiți cheia aici']),
            'aria-label': t(['Protomaps API key (optional)', 'Cheie API Protomaps (opțional)']),
        });
        keyInput.value = state.protomapsKey;
        keyInput.style.width = '100%';
        keyInput.addEventListener('change', function () {
            state.protomapsKey = keyInput.value.trim();
            treeSourceKey3D = '';
            applyAll();
        });
        treesSettings.appendChild(el('div', { class: 'ts-src-row vb-field' }, [
            el('span', { class: 'ts-src-name', text: t(['Protomaps API key (optional)', 'Cheie API Protomaps (opțional)']) }),
        ]));
        treesSettings.appendChild(el('div', { class: 'ts-src-row' }, [keyInput]));
        treesSettings.appendChild(el('p', {
            class: 'ts-src-note',
            text: t(['Without a key the trees come from Overture\'s tiles (keyless, heavier). With one, from Protomaps\' lighter tiles. A free key is at protomaps.com/account; it stays in this browser.',
                'Fără cheie, copacii vin din plăcile Overture (fără cheie, mai grele). Cu una, din plăcile mai ușoare Protomaps. O cheie gratuită e la protomaps.com/account; rămâne în acest browser.']),
        }));
        treesSettings.appendChild(labelledSelect(['Season', 'Sezon'], state.season, SEASONS, function (v) {
            state.season = v; applyAll();
        }));
        treesSettings.appendChild(labelledRange(
            function () { return ['Tree density', 'Densitatea copacilor'][lang() === 'ro' ? 1 : 0]; },
            state.treeDensity, { min: 0, max: 1, step: 0.05 },
            function (v) { return Number(v).toFixed(2); },
            function (v) { state.treeDensity = v; saveState(); apply3D(); }));
        overtureSettings.appendChild(treesSettings);
        // Lights
        overtureSettings.appendChild(labelledSelect(['Lights', 'Lumini'], state.theme, THEMES, function (v) {
            state.theme = v; applyAll();
        }));

        function refreshOvertureSettings() {
            overtureSettings.hidden = !state.overture;
            treesSettings.hidden = !state.trees;
            inferredNote.hidden = state.roofs !== 'inferred';
        }
        var overture = checkRow('vb-overture', ['Buildings (Overture)', 'Clădiri (Overture)'],
            ['Overture building footprints with heights and many roof shapes, worldwide. In 3D: extruded buildings with the settings here. From zoom 15.',
             'Amprente de clădiri Overture cu înălțimi și multe forme de acoperiș, în toată lumea. În 3D: clădiri extrudate cu setările de aici. De la zoom 15.'],
            state.overture, function (on) { state.overture = on; applyAll(); refreshOvertureSettings(); });
        refreshOvertureSettings();

        var vida = checkRow('vb-vida', ['VIDA buildings', 'Clădiri VIDA'],
            ['VIDA Google + Microsoft + OSM open buildings: 2.7 billion footprints, the widest coverage of Africa, South Asia and Latin America. No heights.',
             'Clădiri deschise VIDA Google + Microsoft + OSM: 2,7 miliarde de amprente, cea mai largă acoperire în Africa, Asia de Sud și America Latină. Fără înălțimi.'],
            state.vida, function (on) { state.vida = on; applyAll(); });
        var roads = checkRow('vb-roads', ['OSM roads + labels', 'Drumuri + etichete OSM'],
            ['The lines and labels of OpenFreeMap\'s Liberty style — roads, railways, waterways, boundaries, place and street names — over any basemap.',
             'Liniile și etichetele stilului Liberty de la OpenFreeMap — drumuri, căi ferate, cursuri de apă, granițe, nume de locuri și străzi — peste orice hartă de bază.'],
            state.roads, function (on) { state.roads = on; applyAll(); });

        box.appendChild(overture.row);
        box.appendChild(overtureSettings);
        box.appendChild(vida.row);
        box.appendChild(roads.row);
        box.appendChild(el('p', {
            class: 'ts-src-note',
            text: t(['Vector footprints are drawn from zoom 15 (buildings) — zoom in, and tilt the map to see them in 3D.',
                'Amprentele vectoriale se desenează de la zoom 15 (clădiri) — apropiați și înclinați harta pentru a le vedea în 3D.']),
        }));
        box.appendChild(creditsNode);
        box.appendChild(statusNode);
        updateCredits();
    }
    function mount(box) {
        if (!box || box.dataset && box.dataset.vbMounted) return;
        if (box.dataset) box.dataset.vbMounted = '1';
        uiBox = box;
        renderUI(box);
        doc.addEventListener('detectlab:langchange', function () { if (uiBox) renderUI(uiBox); });
    }

    // ── boot: restore the saved toggles; watch for the 3D map opening ─────
    var booted = false;
    function boot() {
        if (booted) return;
        booted = true;
        if (state.overture || state.vida || state.roads) applyAll();
    }
    function paletteWatch() {
        var viewer = root.DetectLabMap3D;
        if (viewer && viewer.isOpen && viewer.isOpen()) {
            var map = viewer.getMap && viewer.getMap();
            if (map && !(hookedMaps ? hookedMaps.has(map) : hookedList.indexOf(map) >= 0)) apply3D();
        }
    }
    if (typeof setInterval === 'function') setInterval(paletteWatch, 1200);
    if (root._dlMap) boot();
    else {
        var tries = 0;
        var timer = setInterval(function () {
            tries++;
            if (root._dlMap || tries > 60) { clearInterval(timer); boot(); }
        }, 250);
    }
    root.DetectLabVectorBasemap = {
        mount: mount,
        apply: applyAll,
        /* Upstream unmount cleanup for the 3D map (off, custom layers, then
         * sources) and whether the landmarks three.js renderer ever drew on
         * this map's canvas (such a map is parked, never destroyed). */
        detach3D: detach3D,
        usedThreeOn: usedThreeOn,
        state: state,
        SOURCES: SOURCES,
        _test: {
            normaliseState: normaliseState,
            fallbackHeightExpression: fallbackHeightExpression,
            fallbackBaseExpression: fallbackBaseExpression,
            facadeColorExpression: facadeColorExpression,
            vidaColorExpression: vidaColorExpression,
            knownHeightFilter: knownHeightFilter,
            seasonForSetting: seasonForSetting,
            stackKey: stackKey,
            collectStacks: collectStacks,
            resetOvertureRelease: function () { overtureReleaseJob = null; overtureUrlJob = null; overtureUrl = null; overtureUrl3D = null; },
            latestOvertureRelease: latestOvertureRelease,
            tvlandmarksTemplate: tvlandmarksTemplate,
            overtureBaseUrl: overtureBaseUrl,
            libertyLayers: libertyLayers,
            libertyVectorSourceId: libertyVectorSourceId,
            prefixImage: prefixImage,
            withSprite: withSprite,
            acquireSprite: acquireSprite,
            releaseSprite: releaseSprite,
            markThreeUsed: markThreeUsed,
        },
    };
})(window, document);
