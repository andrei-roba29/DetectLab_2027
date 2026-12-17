/* ==========================================================================
 * DetectLab Tools — where the sun is, and the shadow it casts.
 *
 *   window.DetectLabToolsSolar
 *     solarPosition(lat, lng, dayOfYear, hourLocalSolar) → { azimuth, altitude }
 *     inverseSunPosition(lat, azimuth, elevation, referenceDay) → { dayOfYear, hourLocalSolar }
 *     dayLength(lat, dayOfYear) → { sunrise, sunset, polarDay, polarNight }
 *     yearlySunEnvelope(lat) / isSunPositionReachable(lat, azimuth, elevation)
 *     solarHourFromClock() / clockHourFromSolar()   (UTC or the real local clock)
 *     forwardShadow() / reverseShadow() / shadowTip()
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * lib/solar-position.ts, lib/timezone.ts, and the solver of
 * components/TerrainControlPanel/sun-shadow-calculator-section.tsx.
 *
 * Deliberately simple, not an ephemeris: Cooper's declination and the standard
 * elevation / azimuth identities, in LOCAL SOLAR time (solar noon = 12:00). No
 * refraction, no equation of time. The clock conversions are the other half:
 * they turn a UTC or a real civil clock hour into solar time, so the tool can
 * say "14:30 local" and still place the sun where it is.
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsSolar = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var DEG = Math.PI / 180;
    var RAD = 180 / Math.PI;
    var MAX_DECLINATION = 23.45;
    var METERS_PER_DEGREE = 111320;

    function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }
    function wrap24(h) { return ((h % 24) + 24) % 24; }
    /** Onto (0, 365] — the 1–365 convention used everywhere here. */
    function wrapDayOfYear(n) { var d = n % 365; if (d <= 0) d += 365; return d; }
    function circularDayDistance(a, b) { var diff = Math.abs(a - b) % 365; return Math.min(diff, 365 - diff); }

    /** Solar declination in degrees for a day of year, Cooper's formula. */
    function solarDeclination(dayOfYear) {
        return MAX_DECLINATION * Math.sin(DEG * (360 * (284 + dayOfYear)) / 365);
    }

    /**
     * Sun position for a latitude, a day of the year and a local-solar hour
     * (0–24). Azimuth is the compass bearing of the sun, clockwise from north;
     * altitude is degrees above the horizon (negative = below). The longitude
     * is accepted for symmetry with the rest of the API and unused: local
     * solar time already folds it out.
     */
    function solarPosition(latDeg, lngDeg, dayOfYear, hourLocalSolar) {
        var phi = latDeg * DEG;
        var delta = solarDeclination(dayOfYear) * DEG;
        /* Hour angle: 0 at solar noon, +15°/h in the afternoon, −15°/h in the morning. */
        var H = (hourLocalSolar - 12) * 15 * DEG;
        var sinAlt = Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(H);
        var altitude = Math.asin(clamp(sinAlt, -1, 1));
        var cosAz = (Math.sin(delta) - Math.sin(altitude) * Math.sin(phi)) / (Math.cos(altitude) * Math.cos(phi) || 1e-6);
        var az0 = Math.acos(clamp(cosAz, -1, 1)) * RAD;
        /* Morning (H < 0): the sun is in the east, 0–180°. Afternoon: mirrored to the west. */
        return { azimuth: H > 0 ? 360 - az0 : az0, altitude: altitude * RAD };
    }

    /**
     * Every (azimuth, elevation) the sun can reach on SOME day of the year at
     * this latitude: the exact identity |sin φ sin el + cos φ cos el cos az| ≤
     * sin(23.45°), scanned per azimuth. Computed once per latitude.
     */
    function yearlySunEnvelope(latDeg, azimuthSteps, elevationSteps) {
        var stepsAz = azimuthSteps || 72, stepsEl = elevationSteps || 90;
        var phi = latDeg * DEG;
        var k = Math.sin(MAX_DECLINATION * DEG);
        var upper = [], lower = [];
        for (var i = 0; i <= stepsAz; i++) {
            var azimuth = (i / stepsAz) * 360;
            var cosAz = Math.cos(azimuth * DEG);
            var maxEl = null, minEl = null;
            for (var j = 0; j <= stepsEl; j++) {
                var elevation = (j / stepsEl) * 90;
                var f = Math.sin(phi) * Math.sin(elevation * DEG) + Math.cos(phi) * cosAz * Math.cos(elevation * DEG);
                if (Math.abs(f) <= k + 1e-9) {
                    if (maxEl === null || elevation > maxEl) maxEl = elevation;
                    if (minEl === null || elevation < minEl) minEl = elevation;
                }
            }
            if (maxEl !== null) upper.push({ azimuth: azimuth, elevation: maxEl });
            if (minEl !== null) lower.push({ azimuth: azimuth, elevation: minEl });
        }
        return { upper: upper, lower: lower };
    }

    /** The same membership test for one (azimuth, elevation) pair. */
    function isSunPositionReachable(latDeg, azimuthDeg, elevationDeg, toleranceDeg) {
        var phi = latDeg * DEG;
        var f = Math.sin(phi) * Math.sin(elevationDeg * DEG) +
            Math.cos(phi) * Math.cos(azimuthDeg * DEG) * Math.cos(elevationDeg * DEG);
        return Math.abs(f) <= Math.sin((MAX_DECLINATION + (toleranceDeg || 0)) * DEG) + 1e-9;
    }

    /**
     * The inverse of solarPosition(): the day of the year and the local-solar
     * hour that put the sun at (azimuth, elevation) over this latitude. The
     * declination is a sine over the year, so there are generically TWO days;
     * the one nearer the reference day is picked. Exactly one exists at a
     * solstice, none when the implied declination is beyond ±23.45°.
     */
    function inverseSunPosition(latDeg, azimuthDeg, elevationDeg, referenceDayOfYear) {
        var phi = latDeg * DEG, az = azimuthDeg * DEG, el = elevationDeg * DEG;
        var sinDelta = Math.sin(phi) * Math.sin(el) + Math.cos(phi) * Math.cos(el) * Math.cos(az);
        var delta = Math.asin(clamp(sinDelta, -1, 1)) * RAD;
        var cosPhi = Math.cos(phi);
        var H = Math.abs(cosPhi) < 1e-9
            ? 0 /* degenerate exactly at the poles; arbitrary but harmless */
            : Math.atan2(Math.sin(az), Math.cos(az) * Math.sin(phi) - Math.tan(el) * cosPhi) * RAD + 180;
        while (H > 180) H -= 360;
        while (H <= -180) H += 360;
        var asinTerm = Math.asin(clamp(delta / MAX_DECLINATION, -1, 1)) * RAD;
        var n1 = wrapDayOfYear((365 / 360) * asinTerm - 284);
        var n2 = wrapDayOfYear((365 / 360) * (180 - asinTerm) - 284);
        var ref = Number.isFinite(referenceDayOfYear) ? referenceDayOfYear : 1;
        var dayOfYear = circularDayDistance(n1, ref) <= circularDayDistance(n2, ref) ? n1 : n2;
        /* The day is reported rounded (a calendar day); the unrounded one is
         * kept for callers that need the sun back at the very same place. */
        return {
            dayOfYear: Math.round(dayOfYear),
            dayOfYearExact: dayOfYear,
            hourLocalSolar: wrap24(12 + H / 15),
            impossible: Math.abs(delta) > MAX_DECLINATION + 1e-9
        };
    }

    /** Sunrise and sunset in local solar time for a latitude and a day of the year. */
    function dayLength(latDeg, dayOfYear) {
        var phi = latDeg * DEG;
        var delta = solarDeclination(dayOfYear) * DEG;
        var cosH0 = -Math.tan(phi) * Math.tan(delta);
        if (cosH0 <= -1) return { sunrise: 0, sunset: 24, polarDay: true, polarNight: false };
        if (cosH0 >= 1) return { sunrise: 12, sunset: 12, polarDay: false, polarNight: true };
        var H0 = Math.acos(cosH0) * RAD;
        return { sunrise: 12 - H0 / 15, sunset: 12 + H0 / 15, polarDay: false, polarNight: false };
    }

    /** Day of year (1–365) → a calendar date in the given (non-leap) year. */
    function dayOfYearToDate(dayOfYear, year) {
        var d = new Date(year || 2026, 0, 1);
        d.setDate(d.getDate() + (Math.round(dayOfYear) - 1));
        return d;
    }
    /** Day of year → "May 1" (no year: a day of year has none). */
    function formatDayOfYear(dayOfYear, year) {
        return dayOfYearToDate(dayOfYear, year).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    /** Date → day of year (1–365); the year is ignored. */
    function dayOfYearFromDate(date, year) {
        var y = year || 2026;
        var jan1 = new Date(y, 0, 1);
        var doy = Math.round((new Date(y, date.getMonth(), date.getDate()).getTime() - jan1.getTime()) / 86400000) + 1;
        return Math.min(365, Math.max(1, doy));
    }
    /** Fractional hour (6.5) → "06:30". */
    function formatHour(hour) {
        var clamped = clamp(hour, 0, 24);
        var h = Math.floor(clamped);
        var m = Math.round((clamped - h) * 60);
        if (m === 60) { h += 1; m = 0; }
        return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
    }

    /* ── the clock: UTC or the real civil clock at the place ───────────────
     * tz-lookup answers the IANA zone of a place offline (js/vendor/tz-lookup.js);
     * Intl then resolves that zone's actual offset on a date, which is the only
     * reliable way to follow a country's own daylight-saving rules. */

    function timezoneAt(latDeg, lngDeg) {
        try {
            var lookup = root && root.tzlookup;
            if (typeof lookup === 'function') return lookup(latDeg, lngDeg) || 'UTC';
        } catch (e) { /* open ocean, or no tz-lookup loaded */ }
        return 'UTC';
    }
    /** UTC offset in hours (5.5 for India) in effect in a zone at an instant. */
    function utcOffsetHours(timeZone, date) {
        try {
            var parts = new Intl.DateTimeFormat('en-US', {
                timeZone: timeZone, hourCycle: 'h23',
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            }).formatToParts(date);
            var get = function (type) {
                for (var i = 0; i < parts.length; i++) if (parts[i].type === type) return Number(parts[i].value) || 0;
                return 0;
            };
            var asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
            return (asUtc - date.getTime()) / 3600000;
        } catch (e) { return 0; }
    }
    function utcOffsetHoursAt(latDeg, lngDeg, date) {
        return utcOffsetHours(timezoneAt(latDeg, lngDeg), date);
    }
    /** Noon UTC on that calendar date: the same instant on every machine. */
    function utcInstantForDayOfYear(dayOfYear, year) {
        return new Date(Date.UTC(year || 2026, 0, 1, 12) + (Math.round(dayOfYear) - 1) * 86400000);
    }
    /** The clock hour the tool shows → the local-solar hour the formulas want. */
    function solarHourFromClock(latDeg, lngDeg, dayOfYear, clockHour, mode) {
        if (mode === 'utc') return wrap24(clockHour + lngDeg / 15);
        var offsetH = utcOffsetHoursAt(latDeg, lngDeg, utcInstantForDayOfYear(dayOfYear));
        return wrap24(clockHour - offsetH + lngDeg / 15);
    }
    /** The local-solar hour → the clock hour the tool shows. */
    function clockHourFromSolar(latDeg, lngDeg, dayOfYear, solarHour, mode) {
        if (mode === 'utc') return wrap24(solarHour - lngDeg / 15);
        var offsetH = utcOffsetHoursAt(latDeg, lngDeg, utcInstantForDayOfYear(dayOfYear));
        return wrap24(solarHour - lngDeg / 15 + offsetH);
    }

    /* ── the shadow calculator ─────────────────────────────────────────────
     * Flat equirectangular ground, the same approximation in both directions,
     * so a forward solve read back as a reverse solve agrees with itself. */

    function distanceAndBearing(from, to) {
        var latRad = from.lat * DEG;
        var dLatM = (to.lat - from.lat) * METERS_PER_DEGREE;
        var dLngM = (to.lng - from.lng) * METERS_PER_DEGREE * Math.cos(latRad);
        return {
            distanceM: Math.sqrt(dLatM * dLatM + dLngM * dLngM),
            bearingDeg: ((Math.atan2(dLngM, dLatM) * RAD) + 360) % 360
        };
    }
    /** Forward: an object of `height` metres under a sun at `altitudeDeg`
     *  casts a shadow this long, or null when the sun is on the horizon. */
    function forwardShadow(height, altitudeDeg) {
        return altitudeDeg > 0.05 ? height / Math.tan(altitudeDeg * DEG) : null;
    }
    /** The point `distanceM` away from `from` along a compass bearing. */
    function destination(from, bearingDeg, distanceM) {
        var bearing = bearingDeg * DEG;
        return {
            lat: from.lat + (distanceM * Math.cos(bearing)) / METERS_PER_DEGREE,
            lng: from.lng + (distanceM * Math.sin(bearing)) / (METERS_PER_DEGREE * Math.cos(from.lat * DEG))
        };
    }
    /** The tip of the shadow an object at `base` casts under this sun. */
    function shadowTip(base, azimuthDeg, altitudeDeg, height) {
        var length = forwardShadow(height, altitudeDeg);
        if (length === null) return null;
        return destination(base, (azimuthDeg + 180) % 360, length);
    }
    /**
     * Reverse: the base of an object, the tip of its real shadow and the
     * object's height give the light (the sun is on the far side of the
     * shadow; its altitude is atan(height / length)), and the day and solar
     * hour that come closest to it. Null when the two points are the same.
     */
    function reverseShadow(base, tip, height, referenceDayOfYear) {
        if (!base || !tip || !(height > 0)) return null;
        var measured = distanceAndBearing(base, tip);
        if (measured.distanceM < 0.5) return null;
        var elevationDeg = Math.atan2(height, measured.distanceM) * RAD;
        var azimuthDeg = (measured.bearingDeg + 180) % 360;
        var inverse = inverseSunPosition(base.lat, azimuthDeg, elevationDeg, referenceDayOfYear);
        return {
            distanceM: measured.distanceM,
            azimuthDeg: azimuthDeg,
            elevationDeg: elevationDeg,
            dayOfYear: inverse.dayOfYear,
            dayOfYearExact: inverse.dayOfYearExact,
            hourLocalSolar: inverse.hourLocalSolar,
            impossible: inverse.impossible
        };
    }

    return {
        MAX_DECLINATION: MAX_DECLINATION,
        METERS_PER_DEGREE: METERS_PER_DEGREE,
        solarDeclination: solarDeclination,
        solarPosition: solarPosition,
        yearlySunEnvelope: yearlySunEnvelope,
        isSunPositionReachable: isSunPositionReachable,
        inverseSunPosition: inverseSunPosition,
        dayLength: dayLength,
        dayOfYearToDate: dayOfYearToDate,
        dayOfYearFromDate: dayOfYearFromDate,
        formatDayOfYear: formatDayOfYear,
        formatHour: formatHour,
        timezoneAt: timezoneAt,
        utcOffsetHours: utcOffsetHours,
        utcOffsetHoursAt: utcOffsetHoursAt,
        utcInstantForDayOfYear: utcInstantForDayOfYear,
        solarHourFromClock: solarHourFromClock,
        clockHourFromSolar: clockHourFromSolar,
        distanceAndBearing: distanceAndBearing,
        destination: destination,
        forwardShadow: forwardShadow,
        shadowTip: shadowTip,
        reverseShadow: reverseShadow
    };
});
