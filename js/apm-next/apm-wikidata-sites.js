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
 * names are reported in the meta stats for diagnosis. Properties may
 * arrive packed in a `props` JSON string (the Heritage popup unwraps the
 * same way); both shapes are read, and the drop reasons are counted in
 * the meta stats. The settlement class list is QID-based (language-
 * independent) and verified per country against the archive's own class
 * census (wikidata-all-classes.json).
 */
(function (root, factory) {
    var node = typeof module === 'object' && module.exports;
    var api = factory(
        node ? require('./apm-romania-sites.js') : root.DetectLabRomaniaApmSites,
        node ? require('../pmtiles-decode.js') : root.DetectLabPmtilesDecode
    );
    if (node) module.exports = api;
    else root.DetectLabApmWikidataSites = api;
})(typeof self !== 'undefined' ? self : this, function (romania, decode) {
    'use strict';

    var CONFIG = {
        // The app's Supabase mirror of the Terria Wikidata export (same
        // archive js/lidar-scanner-heritage.js guards with, same layer the
        // Heritage style paints). Served with CORS from Storage.
        url: 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/wikidata-heritage.pmtiles',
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
        Q744099: 'hillfort',
        /* Verified against the live wikidata-all-classes.json snapshot
         * (the archive's own class census): populated-place classes that
         * were missing, so whole countries answered with zero training
         * settlements. Labels are the snapshot's; the criterion stays
         * QID-based, which is language-independent — the local terms are
         * noted where the class is a country's own word for a settlement
         * (mahalle, buurtschap, freguesia, tätort-area, apylinkė, douar…). */
        Q3257686: 'locality',
        Q123705: 'neighborhood',
        Q2983893: 'quarter',
        Q17051044: 'mahalle',
        Q5327369: 'chōchō',
        Q1761572: 'barrio',
        Q490329: 'dong of South Korea',
        Q424857: 'ōaza',
        Q51049922: 'village',
        Q1549591: 'big city',
        Q902814: 'border city',
        Q74047: 'ghost town',
        Q21507948: 'former village',
        Q15661340: 'ancient city',
        Q4632675: 'dwelling place',
        Q11939023: 'populated place nucleus',
        Q15284: 'municipality',
        Q3910694: 'civil parish',
        Q378636: 'village with a church',
        Q22580836: 'village in Latvia',
        Q16352482: 'dispersed settlement in Latvia',
        Q16363214: 'small village in Latvia',
        Q15630849: 'village of Bulgaria',
        Q14839548: 'minor locality in Sweden',
        Q12813115: 'urban area in Sweden',
        Q11722303: 'rural municipality of Sweden and Finland',
        Q1484611: 'buurtschap',
        Q1852859: 'cadastral populated place in the Netherlands',
        Q1131296: 'freguesia of Portugal',
        Q56046844: 'former freguesia of Portugal',
        Q12397176: 'civil parish of Galicia',
        Q24036024: 'apylinkė',
        Q6784672: 'municipality of Slovakia',
        Q2590631: 'municipality of Hungary',
        Q667509: 'municipality of Austria',
        Q1952852: 'municipality of Mexico',
        Q42744322: 'urban municipality in Germany',
        Q814648: 'parish of Denmark',
        Q751708: 'village in the United States',
        Q28111: 'township in the United States',
        Q5951278: 'urban area of the United States',
        Q23012917: 'village of Burkina Faso',
        Q16127605: 'populated place in Syria',
        Q23925393: 'douar in Morocco',
        Q21039427: 'boma',
        Q3192808: 'commune of Madagascar',
        Q2989398: 'commune of Algeria',
        Q5154047: 'quarter/commune of Cambodia',
        Q687188: 'ward of Vietnam',
        Q12225020: 'uzlah',
        Q103910453: 'village or neighbourhood',
        Q104841013: 'hromada',
        Q21869758: 'delegated commune',
        Q1479822: 'urban unit',
        Q1669338: 'Ortslage',
        Q5756064: 'casería',
        /* Archaeological settlement classes: deserted/prehistoric places
         * are training positives for prediction, not noise. */
        Q106505070: 'settlement of protohistoric times',
        Q106492558: 'settlement of prehistoric times',
        Q106491339: 'Neolithic settlement'
    };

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

    /**
     * The feature's real fields. The Heritage panel reads the same archive
     * through js/heritage-popup.js's fields(): some exports pack every
     * field into a `props` JSON string (or object) instead of flat tile
     * properties. Reading the raw properties directly then finds no `cls`
     * at all — zero settlements in every country, however good the class
     * list is. Unwrap the same way, merged over the top-level properties.
     */
    function featureProps(properties) {
        var p = properties || {};
        if (typeof p.props === 'string') {
            try {
                var parsed = JSON.parse(p.props);
                if (parsed && typeof parsed === 'object') return Object.assign({}, p, parsed);
            } catch (e) { /* not packed after all: the flat fields stand */ }
        }
        if (p.props && typeof p.props === 'object') return Object.assign({}, p, p.props);
        return p;
    }

    function qidOf(value) {
        var m = String(value == null ? '' : value).trim().match(/(?:^|\/)(Q\d+)$/i);
        return m ? m[1].toUpperCase() : null;
    }

    /**
     * The feature's Wikidata class ids. The archive joins them with commas,
     * but tolerate other separators, full Wikidata URLs, array values and
     * the alternate property names other exports use (class/classes/types)
     * — a token the parser rejects is a settlement silently dropped.
     */
    function classIdsOf(properties) {
        var p = featureProps(properties);
        var raw = null;
        var names = ['cls', 'class', 'classes', 'types'];
        for (var i = 0; i < names.length; i++) {
            if (p[names[i]] != null && String(p[names[i]]).trim() !== '') { raw = p[names[i]]; break; }
        }
        if (raw == null) return [];
        var list = Array.isArray(raw) ? raw : String(raw).split(/[,;|]/);
        return list.map(qidOf).filter(Boolean);
    }

    function settlementClassOf(properties) {
        var ids = classIdsOf(properties);
        for (var i = 0; i < ids.length; i++) {
            if (SETTLEMENT_QIDS[ids[i]]) return ids[i];
        }
        return null;
    }

    function isSettlement(properties) { return settlementClassOf(properties) !== null; }

    /**
     * One decoded PMTiles feature → TRAIN record, or null when the feature
     * is not a settlement point. `feature` is a pmtiles-decode feature:
     * { type:1, properties:{...}, coordinates:[[[lng,lat],...]] }.
     */
    function wikidataRecord(feature) {
        if (!feature || feature.type !== 1) return null;
        var properties = featureProps(feature.properties);
        var cls = settlementClassOf(properties);
        if (!cls) return null;
        var parts = feature.coordinates && feature.coordinates[0];
        var point = parts && parts[0];
        if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
        var qid = qidOf(properties.qid) || qidOf(properties.wikidata) || qidOf(properties.id);
        if (!qid && properties.id != null && String(properties.id).trim() !== '') qid = 'wd:' + properties.id;
        if (!qid) {
            qid = feature.id != null ? 'wd:' + feature.id : null;
        }
        if (!qid) return null;
        var labelText = properties.label != null && String(properties.label)
            ? String(properties.label)
            : (properties.name != null && String(properties.name) ? String(properties.name)
                : (properties.title != null && String(properties.title) ? String(properties.title) : ''));
        return {
            id: qid,
            name: labelText || qid,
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
                    features: 0, droppedGeometry: 0, droppedClass: 0, droppedNoId: 0 };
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
                    stats.features = (read.features || []).length;
                    var maxM = radiusKm * 1000 * config.radiusSlack;
                    var seen = new Map();
                    (read.features || []).forEach(function (feature) {
                        /* Why a feature was dropped is named in the meta, so
                         * "zero settlements" is diagnosable from the run
                         * itself (geometry / class list / missing id). */
                        if (!feature || feature.type !== 1) { stats.droppedGeometry++; return; }
                        if (!settlementClassOf(feature.properties)) { stats.droppedClass++; return; }
                        var record = wikidataRecord(feature);
                        if (!record) { stats.droppedNoId++; return; }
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
        featureProps: featureProps,
        qidOf: qidOf,
        classIdsOf: classIdsOf,
        settlementClassOf: settlementClassOf,
        isSettlement: isSettlement,
        wikidataRecord: wikidataRecord,
        bboxFor: bboxFor,
        haversineM: haversineM
    };
});
