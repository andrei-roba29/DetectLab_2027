/* TRAIN settlements, worldwide: one Supabase RPC over detectlab_global, no fallback source. */
(function (root, factory) {
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DetectLabApmGlobalSites = api;
})(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : globalThis), function (root) {
    'use strict';
    // Credit lines required by the source licences (config/source_registry.json of the ETL).
    var CREDITS = {
        cyprus_settlements: 'Cyprus Settlement Database (Crawford & Vella), CC BY 4.0',
        south_levant_habitation: 'Villages to Empire (Titolo & Palmisano), CC BY 4.0',
        pleiades_gis: 'Pleiades (ISAW/NYU), CC BY 3.0',
        ghost_towns_wikidata: 'Ghost Towns of the World (Hotham), CC0 / CC BY 4.0',
        devill_metadata: 'DeVill / Thanados Network, CC BY 4.0'
    };
    function periodsOf(list) {
        var out = (Array.isArray(list) ? list : []).map(function (p) {
            return { label: p.label || 'undated', start: p.start == null ? null : Number(p.start),
                end: p.end == null ? null : Number(p.end), uri: null };
        });
        return out.length ? out : [{ label: 'undated', start: null, end: null, uri: null }];
    }
    function toRecord(row) {
        var lat = Number(row.lat), lon = Number(row.lon);
        if (row.lat == null || row.lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        return { id: String(row.id), name: row.name || '', lat: lat, lon: lon, type: 'settlement',
            settlementTypes: row.types || [], sourceIds: row.sources || [], periods: periodsOf(row.periods),
            positionAccuracy: null, positionAccepted: true, approximatePosition: false, source: 'detectlab-global' };
    }
    function createProvider(options) {
        options = options || {};
        return {
            id: 'detectlab-global', label: 'DetectLab global settlements',
            source: 'Supabase detectlab_global', available: true,
            getSites: async function (center, radiusKm, opts) {
                var wide = !!(opts && opts.wide);
                var radius = wide ? 200 : Math.min(50, Math.max(0, Number(radiusKm == null ? 50 : radiusKm)));
                if (!center || !Number.isFinite(center.lat) || !Number.isFinite(center.lon) || !Number.isFinite(radius)) throw new Error('Invalid training coordinates or radius');
                var sb = options.client || root.supabaseClient;
                if (!sb || typeof sb.rpc !== 'function') throw new Error('Supabase client unavailable. Upload CSV or retry.');
                var timer, res;
                try {
                    res = await Promise.race([
                        wide ? sb.rpc('apm_global_settlements_nearest', { p_lat: center.lat, p_lon: center.lon })
                            : sb.rpc('apm_global_settlements_within', { p_lat: center.lat, p_lon: center.lon, p_radius_km: radius }),
                        new Promise(function (_, reject) {
                            timer = setTimeout(function () { reject(new Error('Settlement database request timed out. Upload CSV or retry.')); }, options.timeoutMs || 20000);
                        })]);
                } finally { clearTimeout(timer); }
                if (res.error) throw new Error(res.error.message || 'Settlement database request failed');
                var payload = res.data;
                if (!payload || !Array.isArray(payload.rows)) throw new Error('Invalid settlement database response. Upload CSV or retry.');
                var records = payload.rows.map(toRecord).filter(Boolean);
                var seen = {}, credits = [];
                records.forEach(function (r) {
                    r.sourceIds.forEach(function (id) {
                        if (!seen[id]) { seen[id] = true; credits.push(CREDITS[id] || id); }
                    });
                });
                records._meta = { region: 'global', returned: records.length,
                    total: payload.total_in_area == null ? null : payload.total_in_area,
                    excludedLocation: payload.excluded_location || 0, truncated: !!payload.truncated,
                    unknownPeriod: records.filter(function (r) { return r.periods.every(function (p) { return p.start == null || p.end == null; }); }).length,
                    credits: credits.sort() };
                return records;
            }
        };
    }
    return { createProvider: createProvider, toRecord: toRecord, CREDITS: CREDITS };
});
