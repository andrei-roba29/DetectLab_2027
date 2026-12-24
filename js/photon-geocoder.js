/* DetectLab — Photon place search (OSM geocoding for the LIDAR Scanner)
 *
 * The same location search Iconem's terrain-viewer uses
 * (https://github.com/jo-chemla/terrain-viewer, MIT — see
 * js/vendor/terrain-viewer-LICENSE.txt): Photon (photon.komoot.io), the
 * free, no-key, OSM-based geocoder.
 *
 *   · forward search — GET /api/?limit=5&q=<text>, labels joined as
 *     "name, city, state, country";
 *   · reverse label  — GET /reverse?lat=&lon= → "Country - Region"
 *     (+ reverseCountryCode → the ISO code alone)
 *     (region = city ?? name ?? state ?? county), for naming a picked
 *     point in the status line;
 *   · typed coordinates are parsed locally (DD / DMS / hemisphere
 *     letters / "x:"/"y:" axis labels / comma decimals) so a pasted
 *     "45.5, 25.3" or "35°47'58.86\"N 36°47'54.61\"E" never wastes a
 *     Photon request. When both orders are plausible both readings
 *     are offered, lat-first first.
 *
 * Usage is deliberately gentle with the public instance: the scanner
 * debounces keystrokes and asks for at most 5 results.
 */
(function (root) {
    'use strict';

    var API_BASE = 'https://photon.komoot.io';

    function fetchOf(opts) {
        var f = (opts && opts.fetch) || root.fetch;
        return typeof f === 'function' ? f : null;
    }

    /* ── forward search ──────────────────────────────────────────────── */

    function search(query, opts) {
        var q = String(query == null ? '' : query).trim();
        if (!q) return Promise.resolve([]);
        var f = fetchOf(opts);
        if (!f) return Promise.resolve([]);
        var url = API_BASE + '/api/?limit=5&q=' + encodeURIComponent(q);
        var init = opts && opts.signal ? { signal: opts.signal } : undefined;
        return Promise.resolve(f(url, init))
            .then(function (res) { return res.json(); })
            .then(function (geojson) {
                var out = [];
                var features = (geojson && geojson.features) || [];
                for (var i = 0; i < features.length; i++) {
                    var feat = features[i];
                    var coords = feat && feat.geometry && feat.geometry.coordinates;
                    if (!coords || !isFinite(coords[0]) || !isFinite(coords[1])) continue;
                    var p = feat.properties || {};
                    var label = [p.name, p.city, p.state, p.country].filter(Boolean).join(', ');
                    out.push({
                        lat: coords[1], lng: coords[0],
                        label: label || p.name || '?',
                        text: label || p.name || '?',
                        name: p.name || '', city: p.city || '',
                        state: p.state || '', country: p.country || '',
                        countryCode: p.countrycode ? String(p.countrycode).toUpperCase() : '',
                        properties: p, source: 'photon'
                    });
                }
                return out;
            })
            .catch(function () { return []; });
    }

    /* ── reverse label ("Country - Region") ──────────────────────────── */

    function reverseLabel(lat, lng, opts) {
        var f = fetchOf(opts);
        if (!f || !isFinite(lat) || !isFinite(lng)) return Promise.resolve(null);
        var url = API_BASE + '/reverse?lat=' + lat + '&lon=' + lng;
        var init = opts && opts.signal ? { signal: opts.signal } : undefined;
        return Promise.resolve(f(url, init))
            .then(function (res) { return res.json(); })
            .then(function (data) {
                var feats = data && data.features;
                var p = feats && feats[0] && feats[0].properties;
                if (!p) return null;
                /* `city` is only populated on finer-grained results (an
                 * address/POI pointing at its city); when the lookup
                 * resolves straight onto a city the name lives in `name`
                 * instead — checked before state/county so "France -
                 * Paris" beats "France - Île-de-France". */
                var region = p.city != null ? p.city : (p.name != null ? p.name : (p.state != null ? p.state : p.county));
                var country = p.country;
                if (country && region && country !== region) return country + ' - ' + region;
                return country != null ? country : (region != null ? region : null);
            })
            .catch(function () { return null; });
    }

    /* ISO country of one search result ('' when the geocoder did not say):
     * the normalised `countryCode` field, or Photon\'s raw `countrycode`
     * property on results built elsewhere. Typed coordinates carry
     * neither — those go through reverseCountryCode below. */
    function countryCodeOf(result) {
        if (!result) return '';
        var cc = result.countryCode || (result.properties && result.properties.countrycode);
        return cc ? String(cc).toUpperCase() : '';
    }

    /* ── reverse country (ISO alpha-2, '' when unknown) ──────────────────
     * The country half of reverseLabel, for callers that must compare a
     * picked point against the selected country (js/lidar-scanner.js,
     * js/map-app.js search). Failures resolve '' — never a rejection. */

    function reverseCountryCode(lat, lng, opts) {
        var f = fetchOf(opts);
        if (!f || !isFinite(lat) || !isFinite(lng)) return Promise.resolve('');
        var url = API_BASE + '/reverse?lat=' + lat + '&lon=' + lng;
        var init = opts && opts.signal ? { signal: opts.signal } : undefined;
        return Promise.resolve(f(url, init))
            .then(function (res) { return res.json(); })
            .then(function (data) {
                var feats = data && data.features;
                var p = feats && feats[0] && feats[0].properties;
                var cc = p && p.countrycode;
                return cc ? String(cc).toUpperCase() : '';
            })
            .catch(function () { return ''; });
    }

    /* ── typed coordinates (local parser, terrain-viewer recipe) ─────── */

    function formatLatLng(lat, lng) {
        var ns = lat < 0 ? 'S' : 'N';
        var ew = lng < 0 ? 'W' : 'E';
        var round6 = function (v) { return Math.round(Math.abs(v) * 1e6) / 1e6; };
        return round6(lat) + '°' + ns + ' ' + round6(lng) + '°' + ew;
    }

    /* A bare number token accepts either '.' or ',' as the decimal
     * separator ("45,5 25,3" works); the digit after the separator is
     * mandatory so the decimal comma and the pair separator can never
     * fight over the same digit run. */
    var NUM = '-?\\d+(?:[.,]\\d+)?';
    var COORD_TOKEN = '(?:Lat:\\s*|Lng:\\s*|([xXyY]):\\s*)?(' + NUM + ')\\s*°?\\s*(?:(' + NUM + ')\\s*[\'′]\\s*(?:(' + NUM + ')\\s*["″]\\s*)?)?([NSEWnsew])?';
    var COORDINATES_PATTERN = new RegExp('^[ ]*' + COORD_TOKEN + '[, ]+' + COORD_TOKEN + '[ ]*$', 'i');

    function toNum(str) { return Number(String(str).replace(',', '.')); }

    function dmsToDecimal(degStr, minStr, secStr) {
        var magnitude = Math.abs(toNum(degStr)) +
            (minStr ? toNum(minStr) / 60 : 0) +
            (secStr ? toNum(secStr) / 3600 : 0);
        return toNum(degStr) < 0 ? -magnitude : magnitude;
    }

    function roleOf(dir, axis) {
        if (dir === 'N' || dir === 'S') return 'lat';
        if (dir === 'E' || dir === 'W') return 'lng';
        if (axis === 'Y') return 'lat';
        if (axis === 'X') return 'lng';
        return undefined;
    }

    function coordinateResult(lng, lat) {
        var label = formatLatLng(lat, lng);
        return { lat: lat, lng: lng, label: label, text: label, source: 'coordinates' };
    }

    function parseCoordinates(query) {
        var matches = String(query == null ? '' : query).trim().match(COORDINATES_PATTERN);
        if (!matches) return [];
        var axis1 = matches[1], deg1 = matches[2], min1 = matches[3], sec1 = matches[4], dir1Raw = matches[5];
        var axis2 = matches[6], deg2 = matches[7], min2 = matches[8], sec2 = matches[9], dir2Raw = matches[10];
        var v1 = dmsToDecimal(deg1, min1, sec1);
        var v2 = dmsToDecimal(deg2, min2, sec2);
        var dir1 = dir1Raw ? dir1Raw.toUpperCase() : undefined;
        var dir2 = dir2Raw ? dir2Raw.toUpperCase() : undefined;
        var role1 = roleOf(dir1, axis1 ? axis1.toUpperCase() : undefined);
        var role2 = roleOf(dir2, axis2 ? axis2.toUpperCase() : undefined);

        if (role1 || role2) {
            /* A direction letter forces the sign (S/W negative); an x:/y:
             * label does not (cartesian values carry their own sign). */
            var withSign = function (v, dir) {
                if (dir === 'S' || dir === 'W') return -Math.abs(v);
                if (dir === 'N' || dir === 'E') return Math.abs(v);
                return v;
            };
            var token1IsLat = role1 === 'lat' || (role1 !== 'lng' && role2 !== 'lat');
            var lat = withSign(token1IsLat ? v1 : v2, token1IsLat ? dir1 : dir2);
            var lng = withSign(token1IsLat ? v2 : v1, token1IsLat ? dir2 : dir1);
            if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return [];
            return [coordinateResult(lng, lat)];
        }

        if (v1 < -90 || v1 > 90) {
            if (Math.abs(v2) > 90) return [];
            return [coordinateResult(v1, v2)];            /* v1 must be lng */
        }
        if (v2 < -90 || v2 > 90) return [coordinateResult(v2, v1)];   /* v2 must be lng */
        /* Either order fits ±90: offer both, lat-first first. */
        return [coordinateResult(v2, v1), coordinateResult(v1, v2)];
    }

    var api = {
        DetectLabPhoton: true,
        API_BASE: API_BASE,
        search: search,
        reverseLabel: reverseLabel,
        reverseCountryCode: reverseCountryCode,
        countryCodeOf: countryCodeOf,
        parseCoordinates: parseCoordinates,
        formatLatLng: formatLatLng
    };

    root.DetectLabPhoton = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
