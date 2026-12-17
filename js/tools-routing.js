/* ==========================================================================
 * DetectLab Tools — a real path between two picked points.
 *
 *   window.DetectLabToolsRouting
 *     fetchRoute(engine, profile, a, b, signal) → { coords, distanceM }
 *     resamplePath(coords, n)                    → n points, evenly spaced
 *
 * Two free public OSM routing services, no key:
 *   BRouter  (brouter.de)                — elevation-aware trails, GeoJSON out
 *   Valhalla (valhalla1.openstreetmap.de) — pedestrian / bicycle / auto
 * Only the geometry is taken: the profile is sampled on the active DEM by the
 * Elevation Picker, so it agrees with the rest of the app instead of with each
 * service's own elevation model.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * lib/routing.ts.
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsRouting = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var BROUTER_PROFILE = { foot: 'hiking-mountain', bike: 'trekking', car: 'car-fast' };
    var VALHALLA_COSTING = { foot: 'pedestrian', bike: 'bicycle', car: 'auto' };
    var BROUTER_URL = 'https://brouter.de/brouter';
    /* The bare valhalla.openstreetmap.de host sends no CORS headers; the
     * numbered backend does. */
    var VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';

    /** Google-style encoded polyline at precision 6 (Valhalla's shape). */
    function decodePolyline6(text) {
        var index = 0, lat = 0, lng = 0, coords = [];
        var factor = 1e6;
        while (index < text.length) {
            var shift = 0, result = 0, byte = 0;
            do {
                byte = text.charCodeAt(index++) - 63;
                result |= (byte & 0x1f) << shift;
                shift += 5;
            } while (byte >= 0x20);
            lat += (result & 1) ? ~(result >> 1) : (result >> 1);
            shift = 0; result = 0; byte = 0;
            do {
                byte = text.charCodeAt(index++) - 63;
                result |= (byte & 0x1f) << shift;
                shift += 5;
            } while (byte >= 0x20);
            lng += (result & 1) ? ~(result >> 1) : (result >> 1);
            coords.push([lng / factor, lat / factor]);
        }
        return coords;
    }

    /** The request URL for an engine: both take their parameters on the query
     *  string, so a blocked or failed request can be read in the console. */
    function routeUrl(engine, profile, a, b) {
        if (engine === 'brouter') {
            return BROUTER_URL + '?lonlats=' + a.lng + ',' + a.lat + '|' + b.lng + ',' + b.lat +
                '&profile=' + (BROUTER_PROFILE[profile] || BROUTER_PROFILE.foot) + '&alternativeidx=0&format=geojson';
        }
        var body = {
            locations: [{ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng }],
            costing: VALHALLA_COSTING[profile] || VALHALLA_COSTING.foot,
            directions_options: { units: 'kilometers' }
        };
        return VALHALLA_URL + '?json=' + encodeURIComponent(JSON.stringify(body));
    }

    /** The service's answer → { coords: [[lng, lat], …], distanceM }. */
    function parseRoute(engine, data) {
        var coords = [], distanceM = null;
        if (engine === 'brouter') {
            var feature = data && data.features && data.features[0];
            var raw = (feature && feature.geometry && feature.geometry.coordinates) || [];
            for (var i = 0; i < raw.length; i++) coords.push([raw[i][0], raw[i][1]]);
            var length = feature && feature.properties && feature.properties['track-length'];
            if (length != null && isFinite(Number(length))) distanceM = Number(length);
        } else {
            var legs = (data && data.trip && data.trip.legs) || [];
            for (var l = 0; l < legs.length; l++) {
                if (typeof legs[l].shape === 'string') coords = coords.concat(decodePolyline6(legs[l].shape));
            }
            var km = data && data.trip && data.trip.summary && data.trip.summary.length;
            if (km != null && isFinite(Number(km))) distanceM = Number(km) * 1000;
        }
        if (!coords.length) throw new Error('The routing service returned no route between these points.');
        return { coords: coords, distanceM: distanceM };
    }

    /** The route between two points. The two points leave the browser: they
     *  are sent to the chosen public service, and to nobody else. */
    async function fetchRoute(engine, profile, a, b, signal) {
        var name = engine === 'brouter' ? 'BRouter' : 'Valhalla';
        var response = await fetch(routeUrl(engine, profile, a, b), { signal: signal, mode: 'cors', credentials: 'omit' });
        if (!response.ok) throw new Error(name + ' routing failed (' + response.status + ')');
        return parseRoute(engine, await response.json());
    }

    /** A polyline → `n` points evenly spaced by arc length (planar, fine at
     *  the scale of a picked route). Keeps the profile bounded and smooth
     *  however many vertices the router returned. */
    function resamplePath(coords, n) {
        if (coords.length <= 1 || n <= 1) return coords.slice(0, Math.max(1, n));
        var cum = [0];
        for (var i = 1; i < coords.length; i++) {
            cum.push(cum[i - 1] + Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]));
        }
        var total = cum[cum.length - 1];
        if (total === 0) return [coords[0]];
        var out = [], seg = 0;
        for (var k = 0; k < n; k++) {
            var target = (total * k) / (n - 1);
            while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
            var segLen = cum[seg + 1] - cum[seg] || 1;
            var t = (target - cum[seg]) / segLen;
            out.push([
                coords[seg][0] + (coords[seg + 1][0] - coords[seg][0]) * t,
                coords[seg][1] + (coords[seg + 1][1] - coords[seg][1]) * t
            ]);
        }
        return out;
    }

    /** Length of a polyline in metres (haversine, per segment). */
    function pathLength(coords) {
        var R = 6371008.8, total = 0;
        for (var i = 1; i < coords.length; i++) {
            var lat1 = coords[i - 1][1] * Math.PI / 180, lat2 = coords[i][1] * Math.PI / 180;
            var dLat = lat2 - lat1, dLng = (coords[i][0] - coords[i - 1][0]) * Math.PI / 180;
            var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
            total += 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
        }
        return total;
    }

    return {
        BROUTER_PROFILE: BROUTER_PROFILE,
        VALHALLA_COSTING: VALHALLA_COSTING,
        decodePolyline6: decodePolyline6,
        routeUrl: routeUrl,
        parseRoute: parseRoute,
        fetchRoute: fetchRoute,
        resamplePath: resamplePath,
        pathLength: pathLength
    };
});
