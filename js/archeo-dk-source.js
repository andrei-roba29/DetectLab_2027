/* ═══════════════════════════════════════════════════════════════════════════
 * DetectLab — surse de patrimoniu pe regiuni (România / Danemarca)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Stratul „Zone cu potențial arheologic” are aceeași logică în toate
 * regiunile, dar sursa siturilor diferă:
 *
 *   RO     window._localLayerData[0|5|6]  — straturile RAN încărcate de hartă
 *   DK     WFS-ul Fund og Fortidsminder (CC0), doar cu REGION.OVERRIDE='DK'
 *   WORLD  arhiva PMTiles a inventarelor naționale și regionale
 *          (sources-all.pmtiles, același registru agregat pe care panoul
 *          Heritage îl randează) — peste tot în afara României
 *
 * Modulul de față NU calculează nimic: aduce siturile Danemarcei din WFS și
 * le livrează în exact aceeași formă pe care `buildGlobalSiteIndex()` din
 * js/archeo-potential.js o citește din `_localLayerData`:
 *
 *     { 0: FeatureCollection(puncte), 6: FeatureCollection(poligoane) }
 *
 * Fiecare feature are `id`, `geometry` (GeoJSON 4326) și `properties`; peste
 * atributele originale ale serviciului se adaugă `__dk: true`, ca bucata de
 * raport să știe că „frednr” nu e „cod RAN”.
 *
 * Endpoint-uri (aceleași ca js/danish-layers.config.js, deja folosite de hartă):
 *   direct : https://www.kulturarv.dk/ffgeoserver/public/wfs   (CORS deschis)
 *   proxy  : /api/geo/dk-heritage                              (fallback, areal)
 *
 * Limitări asumate, impuse de serviciu (vezi DENMARK_LAYERS.md):
 *   · fără filtre de atribute prin proxy; bbox + un plafon de features pe tip;
 *   · fără paginare — un strat e „truncated” când atinge plafonul, iar starea
 *     ajunge în UI, nu e ascunsă;
 *   · geometriile vin în EPSG:4326, fără reproiectare locală.
 *
 * Requesturi: kulturarv.dk (DK), same-origin (proxy DK) și arhiva PMTiles
 * de pe Supabase Storage (WORLD) — niciun alt host.
 * ═══════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./pmtiles-decode.js'));
    } else {
        root.DetectLabArcheoRegions = factory(root.DetectLabPmtilesDecode);
    }
}(typeof self !== 'undefined' ? self : this, function (decode) {
    'use strict';

    var DK_WFS = 'https://www.kulturarv.dk/ffgeoserver/public/wfs';
    var DK_PROXY = '/api/geo/dk-heritage';
    var FETCH_TIMEOUT_MS = 14000;
    var MAX_FEATURES_PER_TYPE = 1500;   // plafon per tip de geometrie / rulare
    var MAX_TOTAL_FEATURES = 4000;      // plafon dur pentru o rulare
    var CACHE_TTL_MS = 10 * 60 * 1000;  // aceeași zonă rulată de două ori nu re-descarcă

    /* ── Regiuni ───────────────────────────────────────────────────────────
     * `uat` spune dacă regiunea are un raster de intravilan care să excludă
     * ceva. Danemarca nu are UAT în aplicație, deci `false` înseamnă „fără
     * mască de intravilan”, nu „mască goală care respinge tot”.
     *
     * Razele de protecție: în RO vin din RAN (600 + 100 m). În DK monumentele
     * sunt protejate prin „beskyttelseslinje” de 100 m (naturbeskyttelsesloven
     * §18 pentru fortidsminder) — folosim 100 m + 25 m de siguranță, nu cifra
     * românească. Diferența e documentată în DENMARK_LAYERS.md.
     *
     * Restul lumii (WORLD) folosește razele implicite RO (600 + 100 m):
     * arhiva de inventare nu poartă o rază per sit. */
    var REGIONS = {
        RO: {
            id: 'RO',
            country: 'RO',
            names: { ro: 'România', en: 'Romania' },
            bounds: [[43.4, 20.0], [48.5, 29.9]],
            siteRadiusM: 600,
            siteBufferM: 100,
            uat: true,
            provider: 'RAN (CIMEC)',
            attribution: '© DetectLab 2026 · date RAN CIMEC'
        },
        DK: {
            id: 'DK',
            country: 'DK',
            names: { ro: 'Danemarca', en: 'Denmark' },
            bounds: [[54.3, 7.5], [58.0, 16.0]],
            siteRadiusM: 100,
            siteBufferM: 25,
            uat: false,
            provider: 'Fund og Fortidsminder',
            attribution: '© Slots- og Kulturstyrelsen · Fund og Fortidsminder (CC0 1.0)'
        },
        /* Restul lumii: regiunea de rezervă pentru orice punct din afara
         * dreptunghiurilor RO/DK de mai sus. Fără mască de intravilan (nu
         * există un raster UAT mondial) și cu razele implicite. */
        WORLD: {
            id: 'WORLD',
            country: null,
            names: { ro: 'Restul lumii', en: 'Worldwide' },
            bounds: null,
            siteRadiusM: 600,
            siteBufferM: 100,
            uat: false,
            provider: 'National and regional inventories',
            attribution: 'National and regional heritage registers (per record: institution, licence)'
        }
    };

    function inBounds(lat, lng, bounds) {
        if (!bounds) return false;
        var s = bounds[0], n = bounds[1];
        return lat >= s[0] && lat <= n[0] && lng >= s[1] && lng <= n[1];
    }

    /* The RO rectangle reaches into Moldova, Bulgaria, Serbia, Hungary and
     * Ukraine, where RAN has no records. Use the national outline
     * from js/romania-outline.js); the rectangle stands in if it is not loaded. */
    function insideRomania(lat, lng) {
        var ro = typeof module === 'object' && module.exports
            ? require('./romania-outline.js')
            : (typeof self !== 'undefined' ? self : globalThis).DetectLabRomaniaOutline;
        if (ro) return ro.contains(lat, lng);
        return inBounds(lat, lng, REGIONS.RO.bounds);
    }

    // Regiunea unui punct; `null` doar pentru coordonate invalide — orice
    // punct din afara României cade în regiunea WORLD (inventarele). Regiunea
    // DK nu mai e aleasă automat; rămâne pentru REGION.OVERRIDE din consolă.
    function regionFor(lat, lng) {
        lat = Number(lat); lng = Number(lng);
        if (!isFinite(lat) || !isFinite(lng)) return null;
        return insideRomania(lat, lng) ? REGIONS.RO : REGIONS.WORLD;
    }

    function regionById(id) {
        return REGIONS[String(id || '').toUpperCase()] || null;
    }

    function regionName(region, lang) {
        if (!region || !region.names) return '';
        return region.names[lang] || region.names.ro || '';
    }

    /* ── Tipurile Fund og Fortidsminder folosite ca situri ─────────────────
     * `layerId` respectă convenția stratului de potențial: 0 = puncte,
     * 6 = poligoane. Liniile (ex. „stenkreds” digitizate ca linii) contribuie
     * cu un punct la mijlocul geometriei — un perimetru de linie nu are sens
     * ca sit punctual, dar nici nu poate fi ignorat. */
    var DK_TYPES = [
        { typeName: 'public:fundogfortidsminder_punkt_fredet', layerId: 0, kind: 'point', label: 'punkt fredet' },
        { typeName: 'public:fundogfortidsminder_punkt_ikkefredet', layerId: 0, kind: 'point', label: 'punkt ikke-fredet' },
        { typeName: 'public:fundogfortidsminder_areal_fredet', layerId: 6, kind: 'polygon', label: 'areal fredet', proxy: true },
        { typeName: 'public:fundogfortidsminder_linje_fredet', layerId: 0, kind: 'line', label: 'linje fredet' }
    ];

    // Grad-pătrat care acoperă cercul de căutare (cu puțin adaos).
    function bboxFor(lat, lng, radiusM) {
        var r = Math.max(200, Number(radiusM) || 0);
        var dLat = r / 111320;
        var dLng = dLat / Math.max(0.05, Math.cos(lat * Math.PI / 180));
        return [lng - dLng, lat - dLat, lng + dLng, lat + dLat];
    }

    function wfsUrl(typeName, bbox, count) {
        // Aceeași construcție ca wfsDirectUrl() din js/danish-layers.js —
        // bbox în ordinea west,south,east,north + EPSG:4326 (cum o cere
        // serviciul, verificat pe hartă).
        return DK_WFS + '?service=WFS&version=2.0.0&request=GetFeature' +
            '&typeNames=' + encodeURIComponent(typeName) +
            '&outputFormat=application/json&srsName=EPSG:4326' +
            '&bbox=' + bbox.map(function (v) { return v.toFixed(6); }).join(',') + ',EPSG:4326' +
            '&count=' + Math.max(1, Math.min(3000, count || MAX_FEATURES_PER_TYPE));
    }

    function proxyUrl(bbox, count) {
        return DK_PROXY + '?bbox=' + bbox.map(function (v) { return v.toFixed(6); }).join(',') +
            '&layer=fortidsminder&maxFeatures=' + Math.max(1, Math.min(400, count || 200));
    }

    function fetchJson(url, opts) {
        opts = opts || {};
        if (typeof fetch !== 'function') return Promise.reject(new Error('fetch unavailable'));
        var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, opts.timeoutMs || FETCH_TIMEOUT_MS);
        var init = { method: 'GET', headers: { Accept: 'application/json' } };
        if (ctrl) init.signal = ctrl.signal;
        return fetch(url, init).then(function (res) {
            if (!res || !res.ok) {
                if (res && res.status === 400) throw new Error('HTTP 400 (bbox/typename respins)');
                throw new Error('HTTP ' + (res ? res.status : '?'));
            }
            return res.json();
        }).then(function (json) {
            clearTimeout(timer);
            return json;
        }, function (err) {
            clearTimeout(timer);
            throw err;
        });
    }

    function arrayDepth(a) {
        var d = 0, cur = a;
        while (Array.isArray(cur)) { d++; cur = cur[0]; }
        return d;
    }

    // Punct reprezentativ pentru o geometrie de linie: mijlocul lungimii.
    function lineMidpoint(coords) {
        if (!coords || !coords.length) return null;
        var pts = [];
        (function walk(a) {
            if (!Array.isArray(a)) return;
            if (typeof a[0] === 'number') { pts.push(a); return; }
            a.forEach(walk);
        })(coords);
        if (!pts.length) return null;
        if (pts.length === 1) return pts[0];
        var segs = [], total = 0;
        for (var i = 1; i < pts.length; i++) {
            var dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
            var len = Math.sqrt(dx * dx + dy * dy);
            segs.push(len); total += len;
        }
        var half = total / 2, acc = 0;
        for (var s = 0; s < segs.length; s++) {
            if (acc + segs[s] >= half && segs[s] > 0) {
                var t = (half - acc) / segs[s];
                return [pts[s][0] + (pts[s + 1][0] - pts[s][0]) * t,
                        pts[s][1] + (pts[s + 1][1] - pts[s][1]) * t];
            }
            acc += segs[s];
        }
        return pts[pts.length - 1];
    }

    function compactProps(raw) {
        var src = raw || {};
        var out = { __dk: true };
        // Doar atributele pe care le afișăm / le folosim. Restul (zeci de
        // coloane de registru) ar umfla fiecare rulare degeaba.
        ['anlaegstype', 'datering', 'frednr', 'stednr', 'url', 'betegnelse',
         'kommune', 'sogn', 'periode', 'kategori', 'areal_m2'].forEach(function (k) {
            if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
                out[k] = typeof src[k] === 'string' ? src[k].trim() : src[k];
            }
        });
        // Serviciul livrează uneori atributele cu majuscule.
        Object.keys(src).forEach(function (k) {
            var lk = String(k).toLowerCase();
            if (out[lk] === undefined && String(src[k] || '').trim() !== '' &&
                ['anlaegstype', 'datering', 'frednr', 'stednr', 'url', 'betegnelse'].indexOf(lk) !== -1) {
                out[lk] = src[k];
            }
        });
        return out;
    }

    // Un GeoJSON Feature → feature-ul din convenția `_localLayerData`.
    function adaptFeature(f, type, idx) {
        var g = f && f.geometry;
        if (!g || !g.coordinates) return null;
        var props = compactProps(f.properties);
        var id = (f.id !== undefined && f.id !== null) ? String(f.id)
            : (props.frednr ? 'fred-' + props.frednr : 'idx-' + idx);

        if (g.type === 'Point') {
            return { type: 'Feature', id: id,
                geometry: { type: 'Point', coordinates: g.coordinates },
                properties: props };
        }
        if (g.type === 'MultiPoint') {
            return { type: 'Feature', id: id,
                geometry: { type: 'Point', coordinates: g.coordinates[0] },
                properties: props };
        }
        if (g.type === 'LineString' || g.type === 'MultiLineString') {
            var mid = lineMidpoint(g.coordinates);
            if (!mid) return null;
            props.__dkLine = true;
            return { type: 'Feature', id: id, geometry: { type: 'Point', coordinates: mid }, properties: props };
        }
        if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
            return { type: 'Feature', id: id, geometry: g, properties: props };
        }
        return null;
    }

    var _cache = {};

    function cacheKey(bbox) {
        return bbox.map(function (v) { return v.toFixed(3); }).join(',');
    }

    function emptyCollection() {
        return { type: 'FeatureCollection', features: [] };
    }

    /* Încarcă siturile Danemarcei în jurul unui punct.
     * Rezolvă ÎNTOTDEAUNA (nu respinge) cu:
     *   { data: {0: FC, 6: FC}, meta: { region, sources[], points, polygons,
     *     truncated, failed, attribution, provider } }
     * `meta.failed === meta.sources.length` înseamnă „registrul nu a răspuns” —
     * stratul de potențial raportează starea, nu inventează situri. */
    function loadDanishSites(lat, lng, radiusM, opts) {
        opts = opts || {};
        var bbox = opts.bbox || bboxFor(lat, lng, radiusM);
        var key = cacheKey(bbox);
        var now = Date.now();
        if (!opts.force && _cache[key] && (now - _cache[key].at) < CACHE_TTL_MS) {
            return Promise.resolve(_cache[key].result);
        }

        var data = { 0: emptyCollection(), 6: emptyCollection() };
        var meta = {
            region: 'DK',
            provider: REGIONS.DK.provider,
            attribution: REGIONS.DK.attribution,
            bbox: bbox,
            radiusM: radiusM,
            sources: [],
            points: 0,
            polygons: 0,
            truncated: 0,
            failed: 0,
            lines: 0
        };

        var budget = { left: MAX_TOTAL_FEATURES };

        function record(type, json, err) {
            var entry = { typeName: type.typeName, label: type.label, count: 0, truncated: false };
            if (err) {
                entry.error = (err && err.message) ? err.message : String(err);
                meta.failed += 1;
                meta.sources.push(entry);
                return;
            }
            var feats = (json && json.features) || [];
            entry.truncated = !!(json && (json.exceededTransferLimit || json.truncated)) ||
                feats.length >= MAX_FEATURES_PER_TYPE;
            var used = 0;
            for (var i = 0; i < feats.length; i++) {
                if (budget.left <= 0) { entry.truncated = true; break; }
                var adapted = adaptFeature(feats[i], type, i);
                if (!adapted) continue;
                data[type.layerId].features.push(adapted);
                budget.left -= 1;
                used += 1;
                if (adapted.properties.__dkLine) meta.lines += 1;
                if (type.layerId === 6) meta.polygons += 1;
                else meta.points += 1;
            }
            entry.count = used;
            if (entry.truncated) meta.truncated += 1;
            meta.sources.push(entry);
        }

        var chain = Promise.resolve();
        DK_TYPES.forEach(function (type) {
            chain = chain.then(function () {
                if (opts.isCancelled && opts.isCancelled()) return null;
                if (budget.left <= 0) return null;
                var want = Math.min(MAX_FEATURES_PER_TYPE, budget.left);
                return fetchJson(wfsUrl(type.typeName, bbox, want)).then(function (json) {
                    record(type, json, null);
                }, function (err) {
                    // Arealul are și proxy same-origin; restul nu.
                    if (!type.proxy) { record(type, null, err); return; }
                    return fetchJson(proxyUrl(bbox, Math.min(400, want))).then(function (json) {
                        record(type, json, null);
                    }, function (proxyErr) {
                        record(type, null, err || proxyErr);
                    });
                });
            });
        });

        return chain.then(function () {
            var result = { data: data, meta: meta };
            /* Same rule as the inventories cache: never cache a run where
             * every type failed — the next run must retry, not replay. */
            if (meta.failed < meta.sources.length) _cache[key] = { at: Date.now(), result: result };
            // Cache-ul nu trebuie să crească la infinit într-o sesiune lungă.
            var keys = Object.keys(_cache);
            if (keys.length > 24) {
                keys.sort(function (a, b) { return _cache[a].at - _cache[b].at; });
                for (var i = 0; i < keys.length - 24; i++) delete _cache[keys[i]];
            }
            return result;
        });
    }

    /* ── WORLD: situri din inventarele naționale și regionale ─────────────
     * Aceeași arhivă PMTiles pe care panoul Heritage o randează
     * („National and regional inventories”, sources-all.pmtiles): registre
     * naționale/regionale agregate, worldwide. Citim punctele (și
     * poligoanele/liniile, dacă arhiva le are) din jurul punctului și le
     * livrăm în aceeași formă {0: puncte, 6: poligoane} ca sursa daneză.
     * Rezolvă ÎNTOTDEAUNA, cu meta.failed raportat — niciodată inventat. */
    var INVENTORIES_URL = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/sources-all.pmtiles';
    var _invCache = {};

    /* The inventories archive comes from the same export family as the
     * Wikidata one: fields may arrive packed in a `props` JSON string
     * (or object) instead of flat tile properties. Unwrap the same way
     * js/heritage-popup.js does, or name/kind/source/iso3 read empty
     * (geometry — and therefore triangulation — was unaffected). */
    function packedProps(properties) {
        var p = properties || {};
        if (typeof p.props === 'string') {
            try {
                var parsed = JSON.parse(p.props);
                if (parsed && typeof parsed === 'object') return Object.assign({}, p, parsed);
            } catch (e) { /* not packed: flat fields stand */ }
        }
        if (p.props && typeof p.props === 'object') return Object.assign({}, p, p.props);
        return p;
    }

    function inventoryProps(properties) {
        var src = packedProps(properties);
        var out = { __inv: true };
        ['name', 'id', 'rid', 'kind', 'designation', 'source', 'iso3', 'url', 'wikidata', 'licence_class'].forEach(function (k) {
            if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
                out[k] = typeof src[k] === 'string' ? src[k].trim() : src[k];
            }
        });
        if (!out.name) out.name = String(out.rid || out.id || '');
        return out;
    }

    function inventoryFeature(f, idx) {
        if (!f) return null;
        var props = inventoryProps(f.properties);
        var id = props.rid != null ? String(props.rid)
            : props.id != null ? String(props.id) : 'inv-' + idx;
        if (f.type === 1) {
            var pt = f.coordinates && f.coordinates[0] && f.coordinates[0][0];
            if (!pt) return null;
            return { layerId: 0, feature: { type: 'Feature', id: id, geometry: { type: 'Point', coordinates: pt }, properties: props } };
        }
        if (f.type === 3) {
            var rings = f.coordinates || [];
            if (!rings.length) return null;
            return { layerId: 6, feature: { type: 'Feature', id: id, geometry: { type: 'Polygon', coordinates: rings }, properties: props } };
        }
        if (f.type === 2) {
            var mid = lineMidpoint(f.coordinates);
            if (!mid) return null;
            props.__invLine = true;
            return { layerId: 0, feature: { type: 'Feature', id: id, geometry: { type: 'Point', coordinates: mid }, properties: props } };
        }
        return null;
    }

    function loadInventorySites(lat, lng, radiusM, opts) {
        opts = opts || {};
        var bbox = opts.bbox || bboxFor(lat, lng, radiusM);
        var key = cacheKey(bbox);
        var now = Date.now();
        if (!opts.force && _invCache[key] && (now - _invCache[key].at) < CACHE_TTL_MS) {
            return Promise.resolve(_invCache[key].result);
        }

        var data = { 0: emptyCollection(), 6: emptyCollection() };
        var meta = {
            region: 'WORLD',
            failedTiles: 0,
            provider: REGIONS.WORLD.provider,
            attribution: REGIONS.WORLD.attribution,
            bbox: bbox,
            radiusM: radiusM,
            sources: [],
            points: 0,
            polygons: 0,
            truncated: 0,
            failed: 0,
            lines: 0
        };

        function finish() {
            var result = { data: data, meta: meta };
            /* A total failure is never cached: the next run retries the
             * archive instead of replaying the error for the whole TTL. */
            if (!meta.failed) _invCache[key] = { at: Date.now(), result: result };
            var keys = Object.keys(_invCache);
            if (keys.length > 24) {
                keys.sort(function (a, b) { return _invCache[a].at - _invCache[b].at; });
                for (var i = 0; i < keys.length - 24; i++) delete _invCache[keys[i]];
            }
            return result;
        }

        var entry = { id: 'inventories', label: 'National and regional inventories', count: 0, truncated: false };
        function fail(err) {
            entry.error = (err && err.message) ? err.message : String(err);
            meta.failed += 1;
            meta.sources.push(entry);
            return finish();
        }

        var lib = opts.lib || null;
        if (!lib && typeof globalThis !== 'undefined') lib = globalThis.pmtiles || null;
        if (!lib || !decode || typeof decode.readFeatures !== 'function') {
            return Promise.resolve(fail(new Error('pmtiles library unavailable')));
        }
        if (opts.isCancelled && opts.isCancelled()) {
            return Promise.resolve(fail(new Error('cancelled')));
        }

        var box = { west: bbox[0], south: bbox[1], east: bbox[2], north: bbox[3] };
        return decode.readFeatures(lib, INVENTORIES_URL, box, {
            layers: null,
            maxTiles: 49
        }).then(function (read) {
            var budget = MAX_TOTAL_FEATURES;
            var feats = read.features || [];
            for (var i = 0; i < feats.length; i++) {
                if (opts.isCancelled && opts.isCancelled()) break;
                if (budget <= 0) { entry.truncated = true; break; }
                var adapted = inventoryFeature(feats[i], i);
                if (!adapted) continue;
                data[adapted.layerId].features.push(adapted.feature);
                budget -= 1;
                entry.count += 1;
                if (adapted.feature.properties.__invLine) meta.lines += 1;
                if (adapted.layerId === 6) meta.polygons += 1;
                else meta.points += 1;
            }
            if (entry.truncated) meta.truncated += 1;
            meta.failedTiles = read.failedTiles || 0;
            meta.sources.push(entry);
            return finish();
        }, function (err) {
            return fail(err);
        });
    }

    /* ── APM TRAIN: the report's known sites from detectlab_global ────────
     * Outside Romania, a report whose baseline is APM Next-Gen TRAIN reads
     * the same settlements the model learns from. Same {0: points,
     * 6: polygons} shape as the other sources; a failed query is reported in
     * meta.failed, never answered from another source. */
    function globalFeature(r) {
        var labels = [], year = null;
        (r.periods || []).forEach(function (p) {
            if (p.label && p.label !== 'undated' && labels.indexOf(p.label) === -1) labels.push(p.label);
            if (year === null && p.start != null && p.end != null) year = Math.round((p.start + p.end) / 2);
        });
        return { type: 'Feature', id: r.id, geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
            properties: { __global: true, __year: year, id: r.id, Name: r.name || r.id,
                Tip: (r.settlementTypes || []).join(', ') || 'settlement', PERIOADA: labels.join(', ') } };
    }

    function loadGlobalSites(lat, lng, radiusM, opts) {
        opts = opts || {};
        var data = { 0: emptyCollection(), 6: emptyCollection() };
        var entry = { id: 'detectlab-global', label: 'DetectLab global settlements', count: 0, truncated: false };
        var meta = {
            region: 'WORLD', source: 'global', provider: 'DetectLab global settlements', attribution: '',
            credits: [], bbox: bboxFor(lat, lng, radiusM), radiusM: radiusM, sources: [entry],
            points: 0, polygons: 0, lines: 0, truncated: 0, failed: 0, failedTiles: 0
        };
        function fail(err) {
            entry.error = (err && err.message) ? err.message : String(err);
            meta.failed = 1;
            return { data: data, meta: meta };
        }
        var api = opts.provider || (typeof globalThis !== 'undefined' && globalThis.DetectLabApmGlobalSites &&
            globalThis.DetectLabApmGlobalSites.createProvider());
        if (!api) return Promise.resolve(fail(new Error('global settlement source unavailable')));
        return api.getSites({ lat: lat, lon: lng }, radiusM / 1000).then(function (records) {
            records.forEach(function (r) { data[0].features.push(globalFeature(r)); });
            var info = records._meta || {};
            entry.count = meta.points = data[0].features.length;
            entry.truncated = !!info.truncated;
            meta.truncated = info.truncated ? 1 : 0;
            meta.credits = info.credits || [];
            meta.attribution = meta.credits.join('; ');
            return { data: data, meta: meta };
        }, fail);
    }

    function clearCache() { _cache = {}; _invCache = {}; }

    return {
        REGIONS: REGIONS,
        DK_TYPES: DK_TYPES,
        regionFor: regionFor,
        regionById: regionById,
        regionName: regionName,
        bboxFor: bboxFor,
        wfsUrl: wfsUrl,
        loadDanishSites: loadDanishSites,
        loadInventorySites: loadInventorySites,
        loadGlobalSites: loadGlobalSites,
        INVENTORIES_URL: INVENTORIES_URL,
        clearCache: clearCache,
        _test: {
            packedProps: packedProps,
            inventoryProps: inventoryProps,
            inventoryFeature: inventoryFeature
        },
        MAX_FEATURES_PER_TYPE: MAX_FEATURES_PER_TYPE,
        MAX_TOTAL_FEATURES: MAX_TOTAL_FEATURES
    };
}));
