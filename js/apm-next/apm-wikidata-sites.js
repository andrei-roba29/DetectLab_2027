/*!
 * DetectLab — Next-Gen APM · Wikidata settlement source (everywhere except
 * Romania).
 *
 * The settlement training source outside Romania. Reads the app's own
 * worldwide Wikidata gazetteer archive (wikidata-heritage.pmtiles on the
 * app's Supabase Storage — the same archive the Heritage panel renders) and
 * keeps the features whose Wikidata classes mark them as settlements.
 *
 * Romania never answers from here: the national repertory (RAN via
 * apm-romania-sites.js) is denser and period-aware, and this provider says
 * so in its meta instead of returning places. The centre check and a
 * per-point check both apply, so a training disc that crosses the border
 * still contributes no Romanian settlement.
 *
 * Provider contract (same shape as apm-outside-sites.js returns):
 *   getSites(centre, radiusKm, opts) → records[] with
 *   records._meta = { category:'outside-sites', region:'outside-romania',
 *                     outsideRomania:false, sources:{ wikidata:{...} }, ... }
 * Records use the canonical TRAIN shape (see apm-sites.js):
 *   { id, name, lat, lon, type:'settlement', positionAccuracy,
 *     approximatePosition, positionAccepted, source, sourceIds,
 *     periods:[], periodSource:'unknown' }
 * Wikidata items carry no occupation period in this archive, so every
 * record is undated: TRAIN outside Romania trains on all settlements in
 * the area, exactly as it did with the undated DARE records.
 *
 * Former and abandoned settlements are kept: a deserted village is still a
 * settlement location, and for archaeological prediction it is among the
 * most informative positives there are.
 *
 * The read is deliberately layer-agnostic: the archive's vector layer name
 * belongs to the external export (js/heritage-global.js discovers it from
 * the downloaded style at runtime), so filtering on an assumed name would
 * silently return zero records if the export ever renames it. Selection is
 * by point geometry + settlement class + QID instead; the observed layer
 * names are reported in the meta stats for diagnosis.
 */
(function (root, factory) {
    var node = typeof module === 'object' && module.exports;
    var api = factory(
        node ? require('./apm-romania-sites.js') : root.DetectLabRomaniaApmSites,
        node ? require('../pmtiles-decode.js') : root.DetectLabPmtilesDecode,
        node
    );
    if (node) module.exports = api;
    else root.DetectLabApmWikidataSites = api;
})(typeof self !== 'undefined' ? self : this, function (romania, decode, isNode) {
    'use strict';

    var CONFIG = {
        // The app's Supabase mirror of the Terria Wikidata export (same
        // archive js/lidar-scanner-heritage.js guards with, same layer the
        // Heritage style paints). Served with CORS from Storage.
        url: 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/wikidata-heritage.pmtiles',
        // The archive's class index (QID → English label, the same file the
        // Heritage popup reads). Settlement classes are ALSO derived from
        // these labels at runtime — see isSettlementLabel below — so each
        // country's own settlement names ("commune of France",
        // "municipality of Spain", "village of Ukraine", "locality of
        // Mexico", "town of China"…) select their settlements without a
        // hand-curated QID list per country. Browser-only; Node tests pass
        // rows through opts.classIndex instead.
        classIndexUrl: 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/wikidata-all-classes.json',
        positionAccuracyM: 50,
        maxTiles: 49,          // tile budget per training disc (see pmtiles-decode)
        maxZoomCap: 14,
        minZoom: 8,
        maxRecords: 5000,      // hard budget; the overflow is reported, not hidden
        radiusSlack: 1.05      // keep a small apron; the pipeline re-filters by circle
    };

    /* Settlement classes, curated from the app's wikidata-all-classes.json
     * snapshot (every class with ~5,000+ items whose label denotes a
     * populated place). A feature is a settlement when its `cls` list —
     * comma-separated Wikidata class ids, see js/heritage-popup.js —
     * contains any of these. */
    var SETTLEMENT_QIDS = {
        Q486972: 'human settlement',
        Q532: 'village',
        Q5084: 'hamlet',
        Q515: 'city',
        Q3957: 'town',
        Q1138414: 'isolated settlement',
        Q634099: 'rural settlement in Russia',
        Q22674925: 'former settlement',
        Q350895: 'abandoned village',
        Q253019: 'Ortsteil',
        Q1134686: 'frazione',
        Q11183787: 'Ortschaft',
        Q2151232: 'townland',
        Q484170: 'commune of France',
        Q2389082: 'commune of Vietnam',
        Q747074: 'comune of Italy',
        Q2074737: 'municipality of Spain',
        Q5153359: 'municipality of the Czech Republic',
        Q3184121: 'municipality of Brazil',
        Q116457956: 'municipality without town privileges in Germany',
        Q121289819: 'municipality capital',
        Q3558970: 'village of Poland',
        Q21672098: 'village of Ukraine',
        Q56436498: 'village in India',
        Q65661087: 'village in Belarus',
        Q1529096: 'village of Turkey',
        Q7930614: 'village of Taiwan',
        Q130212458: 'village of Kazakhstan',
        Q126723715: 'village of Cameroon',
        Q26211545: 'desa',
        Q12488913: 'kampung of Papua',
        Q4287745: 'gampong of Aceh Province',
        Q965568: 'kelurahan',
        Q20202352: 'locality of Mexico',
        Q20541692: 'settlement in Galicia',
        Q4845841: 'settlement in Croatia',
        Q17343829: 'unincorporated community',
        Q2514025: 'posyolok',
        Q15303838: 'municipality seat',
        Q3055118: 'single entity of population',
        Q735428: 'town of China',
        Q1500350: 'township of China',
        Q498162: 'census-designated place in the United States',
        Q1093829: 'city in the United States',
        Q15127012: 'town in the United States',
        Q479053: 'gromada',
        Q61089180: 'municipal part of the Czech Republic',
        Q188509: 'suburb',
        Q5890494: 'homestead',
        Q2023000: 'khutor',
        Q744099: 'hillfort'
    };

    /* Country-specific settlement names. Wikidata classes for populated
     * places are mostly named per country — "commune of France",
     * "municipality of Spain", "village of Poland", "town of China",
     * "locality of Mexico", "settlement in Croatia"… — so a fixed QID
     * whitelist curated from the biggest classes misses every country
     * whose settlement class is smaller or differently named, and whole
     * regions then answer "no usable settlement". The class index
     * (CONFIG.classIndexUrl, QID → label) lets the selection follow the
     * NAMES: generic settlement nouns plus the "<noun> of/in <country>"
     * pattern cover those country-specific classes without a per-country
     * QID table. The static SETTLEMENT_QIDS above remain the fallback
     * when the index cannot be loaded. */
    var SETTLEMENT_LABEL_EXACT = {
        'human settlement': 1, 'village': 1, 'hamlet': 1, 'city': 1, 'town': 1,
        'locality': 1, 'populated place': 1, 'former settlement': 1,
        'abandoned village': 1, 'abandoned town': 1, 'deserted village': 1,
        'deserted town': 1, 'ghost town': 1, 'rural settlement': 1,
        'isolated settlement': 1, 'single entity of population': 1,
        'unincorporated community': 1, 'municipality seat': 1,
        'municipality capital': 1, 'census-designated place': 1,
        'census designated place': 1, 'civil parish': 1,
        // Local-language settlement names as they appear in the index.
        'townland': 1, 'ortsteil': 1, 'ortschaft': 1, 'frazione': 1,
        'desa': 1, 'kelurahan': 1, 'gampong': 1, 'posyolok': 1, 'khutor': 1,
        'gromada': 1, 'masia': 1, 'sołectwo': 1
    };
    var SETTLEMENT_LABEL_PATTERNS = [
        // Country-specific forms: commune of France, municipality of
        // Spain, village of Ukraine, town in the United States,
        // settlement in Croatia, locality of Mexico…
        /^(municipality|commune|town|city|village|settlement|locality|borough) (of|in) /,
        /^(former|abandoned|deserted|ghost|ancient) (settlement|village|town|city|hamlet)$/,
        /(human settlement|populated place|ghost town)$/,
        /(^| )(village|hamlet|settlement)$/
    ];
    // Buildings/features that merely mention a settlement noun
    // ("village church", "city wall") are never settlements.
    var SETTLEMENT_LABEL_REJECT = /\b(church|school|station|building|monastery|mosque|temple|castle|museum|bridge|tower|palace|cathedral|chapel|wall|gate|monument|memorial)\b/;

    /** Is this Wikidata class LABEL (English, as in the class index) a settlement class? */
    function isSettlementLabel(label) {
        if (label == null) return false;
        var text = String(label).trim().toLowerCase();
        if (!text) return false;
        if (SETTLEMENT_LABEL_EXACT[text]) return true;
        if (SETTLEMENT_LABEL_REJECT.test(text)) return false;
        return SETTLEMENT_LABEL_PATTERNS.some(function (re) { return re.test(text); });
    }

    /** Index rows ({q, label}) → { QID: label } for the settlement classes among them. */
    function settlementQidsFromIndex(rows) {
        var out = {};
        if (!Array.isArray(rows)) return out;
        rows.forEach(function (row) {
            if (!row || row.q == null || !isSettlementLabel(row.label)) return;
            var m = String(row.q).trim().match(/(?:^|\/)(Q\d+)$/i);
            if (m) out[m[1].toUpperCase()] = String(row.label);
        });
        return out;
    }

    /* The archive's export packs the full feature properties into a
     * `props` JSON string (or object) next to a few flat columns — the
     * Heritage popup (js/heritage-popup.js fields()) merges it back the
     * same way. Reading cls/qid/label flat off such a feature finds
     * nothing at all, which presented as "no settlement anywhere". */
    function mergedProps(properties) {
        var p = properties || {};
        if (typeof p.props === 'string') {
            try {
                var parsed = JSON.parse(p.props);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return Object.assign({}, p, parsed);
            } catch (e) { /* fall through to the flat properties */ }
        } else if (p.props && typeof p.props === 'object' && !Array.isArray(p.props)) {
            return Object.assign({}, p, p.props);
        }
        return p;
    }

    /* Class-index fetch, cached for the page lifetime; null on any failure
     * (the static QID list then applies). Browser only — in Node the index
     * arrives through opts.classIndex so tests never touch the network. */
    var classIndexCache = null;
    function loadClassIndexQids(url) {
        if (classIndexCache) return classIndexCache;
        classIndexCache = (async function () {
            try {
                var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
                var res = await fetch(url, { signal: ctl ? ctl.signal : undefined });
                if (timer) clearTimeout(timer);
                if (!res.ok) return null;
                var rows = await res.json();
                return Array.isArray(rows) ? settlementQidsFromIndex(rows) : null;
            } catch (e) { return null; }
        })();
        return classIndexCache;
    }

    function insideRomania(lat, lon) {
        return romania && typeof romania.insideRomania === 'function' ? romania.insideRomania(lat, lon) : false;
    }

    function haversineM(lat1, lon1, lat2, lon2) {
        var p = Math.PI / 180;
        var dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
        var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLon / 2) ** 2;
        return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
    }

    /** The feature's Wikidata class ids (the archive stores them comma-joined). */
    function classIdsOf(properties) {
        var raw = properties && properties.cls != null ? String(properties.cls) : '';
        if (!raw) return [];
        return raw.split(',').map(function (v) {
            var m = String(v).trim().match(/^Q\d+$/);
            return m ? m[0] : null;
        }).filter(Boolean);
    }

    function settlementClassOf(properties, qidMap) {
        var map = qidMap || SETTLEMENT_QIDS;
        var ids = classIdsOf(mergedProps(properties));
        for (var i = 0; i < ids.length; i++) {
            if (map[ids[i]]) return ids[i];
        }
        return null;
    }

    function isSettlement(properties, qidMap) { return settlementClassOf(properties, qidMap) !== null; }

    /**
     * One decoded PMTiles feature → TRAIN record, or null when the feature
     * is not a settlement point. `feature` is a pmtiles-decode feature:
     * { type:1, properties:{...}, coordinates:[[[lng,lat],...]] }.
     */
    function wikidataRecord(feature, qidMap) {
        if (!feature || feature.type !== 1) return null;
        var properties = mergedProps(feature.properties || {});
        var cls = settlementClassOf(properties, qidMap);
        if (!cls) return null;
        var parts = feature.coordinates && feature.coordinates[0];
        var point = parts && parts[0];
        if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
        var qid = null;
        if (properties.qid != null) {
            var qidMatch = String(properties.qid).match(/(?:^|\/)(Q\d+)$/i);
            if (qidMatch) qid = qidMatch[1].toUpperCase();
        }
        if (!qid) {
            qid = feature.id != null ? 'wd:' + feature.id : null;
        }
        if (!qid) return null;
        return {
            id: qid,
            name: properties.label != null && String(properties.label) ? String(properties.label) : qid,
            ancientName: null,
            lat: point[1],
            lon: point[0],
            type: 'settlement',
            positionAccuracy: CONFIG.positionAccuracyM,
            approximatePosition: false,
            positionAccepted: true,
            source: 'wikidata',
            sourceIds: { wikidata: qid },
            pleiadesId: null,
            wikidataClass: cls,
            periods: [],
            periodSource: 'unknown'
        };
    }

    function bboxFor(centre, radiusKm) {
        var dLat = radiusKm / 111.32;
        var dLon = radiusKm / (111.32 * Math.max(0.05, Math.cos(centre.lat * Math.PI / 180)));
        return {
            west: Math.max(-180, centre.lon - dLon),
            east: Math.min(180, centre.lon + dLon),
            south: Math.max(-85, centre.lat - dLat),
            north: Math.min(85, centre.lat + dLat)
        };
    }

    function createProvider(options) {
        options = options || {};
        var config = Object.assign({}, CONFIG, options.config || {});

        return {
            id: 'outside-romania',
            label: 'Wikidata settlements',
            source: 'wikidata',
            getSites: async function (centre, radiusKm, opts) {
                opts = opts || {};
                var none = [];
                if (insideRomania(centre.lat, centre.lon)) {
                    none._meta = {
                        category: 'outside-sites', region: 'romania', outsideRomania: false,
                        sources: { wikidata: { ok: false, records: 0, error: null } },
                        returned: 0,
                        message: 'Romania uses the national repertory, not Wikidata settlements.'
                    };
                    return none;
                }
                var stats = { ok: false, records: 0, received: 0, repeated: 0, droppedOverBudget: 0, failedTiles: 0, error: null,
                    classIndex: 'static', settlementClasses: Object.keys(SETTLEMENT_QIDS).length, classIndexExtra: 0 };
                var records = [];
                try {
                    /* The pmtiles library is a page global; in Node tests it
                     * arrives through opts.lib. */
                    var lib = opts.lib ||
                        (typeof globalThis !== 'undefined' ? globalThis.pmtiles : null) || null;
                    if (!lib) throw new Error('pmtiles library unavailable');
                    if (!decode || typeof decode.readFeatures !== 'function') throw new Error('pmtiles-decode unavailable');
                    var bbox = bboxFor(centre, radiusKm);
                    var read = await decode.readFeatures(lib, config.url, bbox, {
                        // No layer filter: the archive's layer name is owned by
                        // the external export (see the header) — settlements are
                        // selected by class + QID + point geometry below.
                        maxTiles: config.maxTiles,
                        maxZoomCap: config.maxZoomCap,
                        minZoom: config.minZoom,
                        signal: opts.signal || null
                    });
                    stats.zoom = read.zoom;
                    stats.tiles = read.tiles;
                    stats.failedTiles = read.failedTiles || 0;
                    stats.layers = Array.from(new Set((read.features || []).map(function (f) {
                        return f.layer || '';
                    }).filter(Boolean))).sort();
                    // Settlement classes: the static list, widened by the
                    // country-specific settlement NAMES from the class
                    // index when it loads (commune of France, municipality
                    // of Spain, village of Ukraine, locality of Mexico…).
                    // opts.classIndex (rows) injects the index in tests.
                    var classQids = SETTLEMENT_QIDS;
                    var fromIndex = null;
                    if (Array.isArray(opts.classIndex)) fromIndex = settlementQidsFromIndex(opts.classIndex);
                    else if (!isNode && config.classIndexUrl && typeof fetch === 'function') fromIndex = await loadClassIndexQids(config.classIndexUrl);
                    if (fromIndex) {
                        classQids = Object.assign({}, SETTLEMENT_QIDS, fromIndex);
                        stats.classIndex = 'index';
                        stats.classIndexExtra = Object.keys(classQids).length - Object.keys(SETTLEMENT_QIDS).length;
                        stats.settlementClasses = Object.keys(classQids).length;
                    }
                    var maxM = radiusKm * 1000 * config.radiusSlack;
                    var seen = new Map();
                    (read.features || []).forEach(function (feature) {
                        var record = wikidataRecord(feature, classQids);
                        if (!record) return;
                        stats.received++;
                        if (seen.has(record.id)) { stats.repeated++; return; }
                        if (insideRomania(record.lat, record.lon)) return;
                        if (haversineM(centre.lat, centre.lon, record.lat, record.lon) > maxM) return;
                        seen.set(record.id, record);
                        records.push(record);
                    });
                    if (records.length > config.maxRecords) {
                        stats.droppedOverBudget = records.length - config.maxRecords;
                        records = records.slice(0, config.maxRecords);
                    }
                    stats.ok = true;
                    stats.records = records.length;
                } catch (error) {
                    stats.ok = false;
                    stats.error = String(error && error.message || error);
                    records = [];
                }
                records._meta = {
                    category: 'outside-sites',
                    region: 'outside-romania',
                    outsideRomania: false,          // a real catalogue answered here
                    sources: { wikidata: stats },
                    merged: 0,
                    attestedByBoth: 0,
                    overlaps: [],
                    attestedBy: { wikidata: records.length },
                    returned: records.length,
                    truncated: stats.droppedOverBudget > 0,
                    // A source that failed is named; the records shown are still real.
                    incomplete: !stats.ok || stats.droppedOverBudget > 0 || stats.failedTiles > 0,
                    periodSource: 'unknown'
                };
                return records;
            }
        };
    }

    return {
        CONFIG: CONFIG,
        SETTLEMENT_QIDS: SETTLEMENT_QIDS,
        createProvider: createProvider,
        classIdsOf: classIdsOf,
        settlementClassOf: settlementClassOf,
        isSettlement: isSettlement,
        isSettlementLabel: isSettlementLabel,
        settlementQidsFromIndex: settlementQidsFromIndex,
        mergedProps: mergedProps,
        wikidataRecord: wikidataRecord,
        bboxFor: bboxFor,
        haversineM: haversineM
    };
});
