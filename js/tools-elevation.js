/* ==========================================================================
 * DetectLab Tools — reading the terrain.
 *
 *   window.DetectLabToolsElevation
 *     computePointMetrics(window, options)   the Elevation Picker's table
 *     sampleWindow() / samplePoint() / lrmAt() / samplePath()   the DEM under a point / line
 *     straightPath() / profilePoints() / computeLineOfSight() / profileSlopes()
 *     SLOPE_SCHEMES / slopeScheme() / slopeClassIndex() / slopeSegments()
 *     slicerPixels() / slicerTile()          the Plane Slicer
 *
 * The measures are computed on a small window of the DEM around the point with
 * the same kernels the visualization modes draw with (js/terrain-reference.js,
 * js/terrain-kernels.js), so a value here is the value of the shading under
 * the click. The DEM is read from the active source's tiles, on the tiles'
 * own Web Mercator grid, through the mosaic js/terrain-export.js already
 * builds for the GeoTIFF export — nothing is fetched twice over.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * lib/point-metrics.ts, lib/elevation-query.ts (the window and path samplers),
 * lib/profile-slope.ts, lib/shadow-kernel.ts (the reference ray march),
 * components/TerrainControlPanel/elevation-profile-chart.tsx (line of sight) and
 * ElevationPickerSection.tsx (the elevation ramp of the draped line). The LRM
 * reference is DetectLab's own LRM kernel (js/terrain-kernels.js), read on the
 * main thread.
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsElevation = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var DEG = Math.PI / 180;
    var RAD = 180 / Math.PI;
    var EARTH_RADIUS_M = 6378137;
    var MAX_LAT = 85.05112877980659;
    var PROFILE_SAMPLES = 160;
    /* A path read at a forced zoom keeps its mosaic under this many pixels a
     * side (64 tiles of 512 px at most). */
    var MAX_PATH_PX = 4096;
    /* A box of whole pixels is asked for a hair smaller than it is, so a box
     * that ends on a tile's edge never reaches into the next tile (see readBox). */
    var EDGE_PX = 1e-6;

    function reference() {
        if (root && root.DLTerrainReference) return root.DLTerrainReference;
        if (typeof require === 'function') {
            try { return require('./terrain-reference.js'); } catch (e) { return null; }
        }
        return null;
    }
    function exporter() { return (root && root.DetectLabTerrainExport) || null; }

    /* ── one point ────────────────────────────────────────────────────────
     * A window is a square grid of elevations centred on the point:
     * (2 radius + 1) cells a side, row 0 to the north, NaN where there is no
     * data. resXM / resYM are the ground size of a cell in metres. */

    /** The 3×3 window of a cell, or null when any of it is missing. */
    function window3(w, row, col) {
        var side = 2 * w.radius + 1;
        if (row < 1 || col < 1 || row > side - 2 || col > side - 2) return null;
        var d = w.data;
        var at = function (r, c) { return d[r * side + c]; };
        var win = {
            a0: at(row - 1, col - 1), a1: at(row - 1, col), a2: at(row - 1, col + 1),
            a3: at(row, col - 1), a4: at(row, col), a5: at(row, col + 1),
            a6: at(row + 1, col - 1), a7: at(row + 1, col), a8: at(row + 1, col + 1),
            invEwresXscale: 1 / w.resXM,
            invNsresYscale: 1 / w.resYM,
            groundResolutionM: (w.resXM + w.resYM) / 2
        };
        var keys = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
        for (var k = 0; k < keys.length; k++) if (!Number.isFinite(win[keys[k]])) return null;
        return win;
    }

    /**
     * Compass bearing (0–360, clockwise from north) the slope faces, from the
     * Horn gradient: dx = west column minus east, dy = south row minus north
     * (both per metre). Flat ground: 0.
     */
    function aspectCompassDeg(dx, dy) {
        if (dx === 0 && dy === 0) return 0;
        var mathDeg = Math.atan2(dy, dx) * RAD;
        var compassDeg = 90 - mathDeg;
        if (compassDeg < 0) compassDeg += 360;
        if (compassDeg >= 360) compassDeg -= 360;
        return compassDeg;
    }

    /** Horn's 3×3 gradient: the steepest angle of the ground and its aspect. */
    function hornSlopeAspect(win) {
        var dx = (win.a0 + win.a3 + win.a3 + win.a6 - (win.a2 + win.a5 + win.a5 + win.a8)) * win.invEwresXscale;
        var dy = (win.a6 + win.a7 + win.a7 + win.a8 - (win.a0 + win.a1 + win.a1 + win.a2)) * win.invNsresYscale;
        var slopeDeg = Math.atan(Math.sqrt(dx * dx + dy * dy) * (1 / 8)) * RAD;
        /* Below a hundredth of a degree the direction is noise (Terrarium's 1/256 m). */
        return { slopeDeg: slopeDeg, aspectDeg: slopeDeg < 0.01 ? null : aspectCompassDeg(dx, dy) };
    }

    /** The discrete Laplacian × 100 (the Curvature mode's "combined"). */
    function computeCombined(win) {
        return ((win.a1 + win.a3 + win.a5 + win.a7 - 4 * win.a4) / (win.groundResolutionM * win.groundResolutionM)) * 100;
    }
    function secondDerivatives(win) {
        var L = win.groundResolutionM;
        return {
            p: (win.a5 - win.a3) / (2 * L), /* dz/dx */
            q: (win.a7 - win.a1) / (2 * L), /* dz/dy */
            r: (win.a5 - 2 * win.a4 + win.a3) / (L * L), /* d²z/dx² */
            t: (win.a7 - 2 * win.a4 + win.a1) / (L * L), /* d²z/dy² */
            s: (win.a2 - win.a0 - win.a8 + win.a6) / (4 * L * L) /* d²z/dxdy */
        };
    }
    /** Profile and plan curvature (× 100, per metre): negative convex, positive concave. */
    function computeProfileAndPlan(win) {
        var d = secondDerivatives(win);
        var gradSq = d.p * d.p + d.q * d.q;
        if (gradSq < 1e-12) return { profile: 0, plan: 0 }; /* flat ground: direction undefined */
        return {
            profile: (100 * (d.r * d.p * d.p + 2 * d.s * d.p * d.q + d.t * d.q * d.q)) / (gradSq * Math.pow(1 + gradSq, 1.5)),
            plan: (100 * (d.r * d.q * d.q - 2 * d.s * d.p * d.q + d.t * d.p * d.p)) / Math.pow(gradSq, 1.5)
        };
    }
    /** Topographic Position Index: the cell's height against its 8 neighbours' mean. */
    function tpiValue(win) {
        return win.a4 - (win.a0 + win.a1 + win.a2 + win.a3 + win.a5 + win.a6 + win.a7 + win.a8) / 8;
    }
    /** Highest minus lowest elevation of the 3×3 window. */
    function roughnessValue(win) {
        return Math.max(win.a0, win.a1, win.a2, win.a3, win.a4, win.a5, win.a6, win.a7, win.a8) -
            Math.min(win.a0, win.a1, win.a2, win.a3, win.a4, win.a5, win.a6, win.a7, win.a8);
    }
    /** Terrain Ruggedness Index: root of the summed squared differences to the 8 neighbours. */
    function triValue(win) {
        var d0 = win.a0 - win.a4, d1 = win.a1 - win.a4, d2 = win.a2 - win.a4;
        var d3 = win.a3 - win.a4, d5 = win.a5 - win.a4;
        var d6 = win.a6 - win.a4, d7 = win.a7 - win.a4, d8 = win.a8 - win.a4;
        return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d5 * d5 + d6 * d6 + d7 * d7 + d8 * d8);
    }

    /** The centred sub-window of `radius` cells (the kernels want their halo
     *  to be exactly their radius). */
    function subWindow(w, radius) {
        var side = 2 * w.radius + 1;
        var r = Math.max(0, Math.min(w.radius, Math.floor(radius)));
        var stride = 2 * r + 1;
        var padded = new Float32Array(stride * stride);
        var off = w.radius - r;
        for (var row = 0; row < stride; row++) {
            padded.set(w.data.subarray((row + off) * side + off, (row + off) * side + off + stride), row * stride);
        }
        return { padded: padded, stride: stride };
    }

    /** Sky view factor (percent) or openness (degrees, re-centred on 0) at the
     *  window's centre, 8 directions at the mode's search radius. */
    function horizonValue(w, radiusPx, aggregate, sign) {
        var r = Math.min(w.radius, Math.floor(radiusPx));
        var ref = reference();
        if (r < 1 || !ref || typeof ref.computeHorizonRows !== 'function') return null;
        var sub = subWindow(w, r);
        var out = new Float32Array(1);
        ref.computeHorizonRows({
            padded: sub.padded, stride: sub.stride, n: 1, nearRadiusPx: r,
            groundResolutionM: (w.resXM + w.resYM) / 2, sign: sign, fast: false,
            aggregate: aggregate, farRings: []
        }, 0, 1, out);
        return out[0];
    }

    /**
     * Is the centre in the cast shadow of terrain toward the sun? The
     * reference ray march of Hard Shadows: nearest-pixel samples along the
     * sun's direction, up to the search radius, stopping at the first
     * obstruction or once the line to the sun is above the window's highest
     * point. Azimuth 0 (north) steps toward row − 1.
     */
    function castShadow(w, radiusPx, azimuthDeg, altitudeDeg) {
        var r = Math.min(w.radius, Math.floor(radiusPx));
        if (r < 1) return false;
        var sub = subWindow(w, r);
        var padded = sub.padded, stride = sub.stride;
        var az = azimuthDeg * DEG;
        var dRow = -Math.cos(az), dCol = Math.sin(az);
        var groundResM = (w.resXM + w.resYM) / 2;
        var altitudeRad = altitudeDeg * DEG;
        var tanAltitude = altitudeRad >= Math.PI / 2 ? Infinity : Math.tan(altitudeRad);
        var base = r * stride + r;
        var centre = padded[base];
        /* With the sun above the horizon the march stops once the line to it
         * is above everything around; below it, nothing stops it. */
        var top = Infinity;
        if (tanAltitude > 0) {
            top = -Infinity;
            for (var i = 0; i < padded.length; i++) if (padded[i] > top) top = padded[i];
        }
        for (var s = 1; s <= r; s++) {
            var rr = Math.round(s * dRow), rc = Math.round(s * dCol);
            var dist = Math.sqrt(rr * rr + rc * rc) * groundResM;
            if (dist === 0) continue;
            var line = centre + dist * tanAltitude;
            if (line >= top) break;
            if (padded[base + rr * stride + rc] > line) return true;
        }
        return false;
    }

    /**
     * The Elevation Picker's table for the window's centre.
     *
     * @param {{data: Float32Array, radius: number, resXM: number, resYM: number}} w
     * @param {{svfRadiusPx?: number, opennessRadiusPx?: number, shadowRadiusPx?: number,
     *          sun?: {azimuthDeg: number, altitudeDeg: number}}} [options]
     */
    function computePointMetrics(w, options) {
        var opts = options || {};
        var c = w.radius;
        var side = 2 * c + 1;
        var centre = w.data[c * side + c];
        var win = window3(w, c, c);
        var elevation = Number.isFinite(centre) ? centre : null;
        var sa = win ? hornSlopeAspect(win) : null;
        var curv = null;
        if (win) {
            var pp = computeProfileAndPlan(win);
            curv = { combined: computeCombined(win), profile: pp.profile, plan: pp.plan };
        }

        var sun = null;
        if (opts.sun && sa) {
            var alt = opts.sun.altitudeDeg * DEG;
            var s = sa.slopeDeg * DEG;
            var rel = (opts.sun.azimuthDeg - (sa.aspectDeg || 0)) * DEG;
            var cosI = Math.sin(alt) * Math.cos(s) + Math.cos(alt) * Math.sin(s) * Math.cos(rel);
            var incidenceDeg = Math.acos(Math.max(-1, Math.min(1, cosI))) * RAD;
            var state;
            if (opts.sun.altitudeDeg <= 0) state = 'below-horizon';
            else if (cosI <= 0) state = 'self';
            else if (castShadow(w, opts.shadowRadiusPx != null ? opts.shadowRadiusPx : w.radius, opts.sun.azimuthDeg, opts.sun.altitudeDeg)) state = 'cast';
            else state = 'lit';
            sun = { incidenceDeg: incidenceDeg, illumination: state === 'lit' ? Math.max(0, cosI) : 0, state: state };
        }

        var opennessR = opts.opennessRadiusPx != null ? opts.opennessRadiusPx : 8;
        var pos = elevation === null ? null : horizonValue(w, opennessR, 'openness', 1);
        var neg = elevation === null ? null : horizonValue(w, opennessR, 'openness', -1);
        return {
            elevation: elevation,
            slopeDeg: sa ? sa.slopeDeg : null,
            aspectDeg: sa ? sa.aspectDeg : null,
            curvature: curv,
            tpiM: win ? tpiValue(win) : null,
            roughnessM: win ? roughnessValue(win) : null,
            triM: win ? triValue(win) : null,
            /* 0–100 %, 100 = the whole sky visible. */
            svfPct: elevation === null ? null : horizonValue(w, opts.svfRadiusPx != null ? opts.svfRadiusPx : 8, 'svf', 1),
            /* Degrees, 90 on a plain: the kernel bakes openness re-centred on 0. */
            opennessPosDeg: pos === null ? null : 90 + pos,
            opennessNegDeg: neg === null ? null : 90 + neg,
            sun: sun
        };
    }

    var CARDINALS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    /** The 16-point compass name of a bearing. */
    function cardinalOf(deg) {
        return CARDINALS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
    }

    /* ── a profile between two points ───────────────────────────────────── */

    /** Great-circle distance in metres. */
    function haversine(a, b) {
        var lat1 = a[1] * DEG, lat2 = b[1] * DEG;
        var dLat = lat2 - lat1, dLng = (b[0] - a[0]) * DEG;
        var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * 6371008.8 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    /** The straight segment a→b as `n` evenly spaced [lng, lat] pairs. */
    function straightPath(a, b, n) {
        var count = n || PROFILE_SAMPLES;
        var out = [];
        for (var i = 0; i < count; i++) {
            var t = i / (count - 1);
            out.push([a.lng + (b.lng - a.lng) * t, a.lat + (b.lat - a.lat) * t]);
        }
        return out;
    }

    /** Coordinates + elevations → profile points with cumulative distance. */
    function profilePoints(coords, elevations) {
        var cum = 0;
        return coords.map(function (c, i) {
            if (i > 0) cum += haversine(coords[i - 1], c);
            var e = elevations ? elevations[i] : null;
            return { lng: c[0], lat: c[1], elevation: e === null || e === undefined || !Number.isFinite(e) ? null : e, distanceM: cum };
        });
    }

    /**
     * The straight sight line between the two ends (each raised by the mast
     * height): is the view clear, or by how much does the terrain rise above it?
     */
    function computeLineOfSight(points, mastHeightM) {
        var valid = points.filter(function (p) { return p.elevation !== null; });
        if (valid.length < 2) return null;
        var first = valid[0], last = valid[valid.length - 1];
        var total = last.distanceM;
        var mast = mastHeightM || 0;
        var startElev = first.elevation + mast, endElev = last.elevation + mast;
        var maxIntrusionM = 0;
        /* The ends are the observers themselves: only the terrain strictly
         * between them can block the path. */
        for (var i = 0; i < valid.length; i++) {
            var p = valid[i];
            if (p === first || p === last) continue;
            var t = total > 0 ? p.distanceM / total : 0;
            maxIntrusionM = Math.max(maxIntrusionM, p.elevation - (startElev + (endElev - startElev) * t));
        }
        return { clear: maxIntrusionM <= 0, maxIntrusionM: maxIntrusionM, totalDistanceM: total };
    }

    /* ── slope along a profile ────────────────────────────────────────────
     * The grade at each sample is read over a window centred on it, chosen
     * from the samples alone: max(3 × sample spacing, 2 × DEM cell), at most
     * a quarter of the profile. The DEM cell is estimated from the samples
     * themselves (a DEM read by nearest pixel gives the same value to every
     * sample in one cell, so the mean run length × spacing is the cell). */

    function pctOfDeg(deg) { return Math.tan(deg * DEG) * 100; }
    function bands(bounds, colors, unit) {
        return colors.map(function (color, i) {
            return {
                min: i === 0 ? 0 : unit === '°' ? pctOfDeg(bounds[i - 1]) : bounds[i - 1],
                color: color,
                label: i === 0 ? '< ' + bounds[0] : i === colors.length - 1 ? '> ' + bounds[i - 1] : bounds[i - 1] + '–' + bounds[i]
            };
        });
    }
    var SLOPE_CLASSES = [
        { min: 0, color: '#22c55e', label: '0–5' },
        { min: 5, color: '#eab308', label: '5–10' },
        { min: 10, color: '#f97316', label: '10–15' },
        { min: 15, color: '#b91c1c', label: '> 15' }
    ];
    var SLOPE_SCHEMES = [
        { id: 'default', name: 'Default (5 % bands)', unit: '%', classes: SLOPE_CLASSES, basis: "gpx.studio's slope coloring: bands of 5 % grade" },
        { id: 'hiking', name: 'Hiking (trail grades)', unit: '%',
            classes: bands([5, 10, 15, 25, 40], ['#22c55e', '#84cc16', '#eab308', '#f97316', '#dc2626', '#7f1d1d'], '%'),
            basis: 'US Forest Service trail design grades: 5 % accessible, 10 % sustainable average, 15, 25 and 40 % short-pitch maximums of trail classes 4, 3 and 1' },
        { id: 'road', name: 'Road / cycling (3 % steps)', unit: '%',
            classes: bands([3, 6, 9, 12, 15], ['#22c55e', '#a3e635', '#eab308', '#f97316', '#dc2626', '#111827'], '%'),
            basis: 'Road grades in 3 % steps: freeways held to 3–6 % (AASHTO), bicycle paths limit 9 % and steeper grades to short lengths' },
        { id: 'avalanche', name: 'Ski / avalanche (degrees)', unit: '°',
            classes: bands([25, 30, 35, 40, 45], ['#22c55e', '#facc15', '#f97316', '#dc2626', '#a21caf', '#1e1b4b'], '°'),
            basis: "Slope angle in degrees: SLF's steep (30°), very steep (35°) and extremely steep (40°) terrain, where slab avalanches start" }
    ];
    /** The scheme of an id; the default for anything else. */
    function slopeScheme(id) {
        for (var i = 0; i < SLOPE_SCHEMES.length; i++) if (SLOPE_SCHEMES[i].id === id) return SLOPE_SCHEMES[i];
        return SLOPE_SCHEMES[0];
    }
    /** The band of a grade (%), uphill or downhill alike. */
    function slopeClassIndex(gradePct, classes) {
        var list = classes || SLOPE_CLASSES;
        var g = Math.abs(gradePct);
        for (var i = list.length - 1; i > 0; i--) if (g >= list[i].min) return i;
        return 0;
    }
    /** A grade (%) in a scheme's unit, signed, for the hover readout. */
    function formatGrade(gradePct, unit) {
        var v = unit === '°' ? Math.atan(gradePct / 100) * RAD : gradePct;
        return (v > 0 ? '+' : '') + v.toFixed(1) + (unit === '°' ? '°' : ' %');
    }

    function profileSlopes(points) {
        var grades = points.map(function () { return null; });
        var idx = [];
        for (var i = 0; i < points.length; i++) if (points[i].elevation !== null) idx.push(i);
        if (idx.length < 2) return { grades: grades, spacingM: 0, cellM: 0, windowM: 0 };
        var d = idx.map(function (k) { return points[k].distanceM; });
        var e = idx.map(function (k) { return points[k].elevation; });
        var steps = [];
        for (var s = 1; s < d.length; s++) if (d[s] > d[s - 1]) steps.push(d[s] - d[s - 1]);
        steps.sort(function (a, b) { return a - b; });
        var spacingM = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
        var lengthM = d[d.length - 1] - d[0];
        if (!(spacingM > 0) || !(lengthM > 0)) {
            for (var z = 0; z < idx.length; z++) grades[idx[z]] = 0;
            return { grades: grades, spacingM: spacingM, cellM: 0, windowM: 0 };
        }
        var runs = 1;
        for (var r = 1; r < e.length; r++) if (e[r] !== e[r - 1]) runs++;
        var cellM = Math.max(spacingM, (spacingM * e.length) / runs);
        var windowM = Math.min(Math.max(3 * spacingM, 2 * cellM), lengthM / 4);
        /* Elevation at a distance, linear between valid samples (j: a search hint). */
        var j = 0;
        var elevAt = function (x) {
            if (x <= d[0]) return e[0];
            if (x >= d[d.length - 1]) return e[e.length - 1];
            while (j > 0 && d[j] > x) j--;
            while (j < d.length - 2 && d[j + 1] < x) j++;
            var span = d[j + 1] - d[j];
            return span > 0 ? e[j] + ((e[j + 1] - e[j]) * (x - d[j])) / span : e[j];
        };
        var half = windowM / 2;
        for (var k = 0; k < idx.length; k++) {
            /* Clipped at the ends: the first and last samples read a half window. */
            var a = Math.max(d[0], d[k] - half), b = Math.min(d[d.length - 1], d[k] + half);
            grades[idx[k]] = b > a ? ((elevAt(b) - elevAt(a)) / (b - a)) * 100 : 0;
        }
        return { grades: grades, spacingM: spacingM, cellM: cellM, windowM: windowM };
    }

    /** The slope band of each segment between consecutive samples that have an
     *  elevation: the band of the mean grade of its two ends. */
    function slopeSegments(points, grades, classes) {
        var g = grades || profileSlopes(points).grades;
        var out = [];
        var prev = -1;
        for (var i = 0; i < points.length; i++) {
            if (points[i].elevation === null) continue;
            if (prev >= 0) out.push({ from: prev, to: i, band: slopeClassIndex((g[prev] + g[i]) / 2, classes) });
            prev = i;
        }
        return out;
    }

    /** The perceptual (magma) ramp the draped line is coloured by, normalised
     *  to the line's own lowest and highest point. */
    var ELEV_RAMP = [
        [0.0, [0, 0, 4]],
        [0.25, [81, 18, 124]],
        [0.5, [183, 55, 121]],
        [0.75, [252, 137, 97]],
        [1.0, [252, 253, 191]]
    ];
    function elevationColor(t) {
        var x = Math.min(1, Math.max(0, t));
        for (var i = 1; i < ELEV_RAMP.length; i++) {
            if (x <= ELEV_RAMP[i][0]) {
                var t0 = ELEV_RAMP[i - 1][0], c0 = ELEV_RAMP[i - 1][1];
                var t1 = ELEV_RAMP[i][0], c1 = ELEV_RAMP[i][1];
                var f = (x - t0) / (t1 - t0);
                var mix = function (j) { return Math.round(c0[j] + (c1[j] - c0[j]) * f); };
                return 'rgb(' + mix(0) + ',' + mix(1) + ',' + mix(2) + ')';
            }
        }
        var last = ELEV_RAMP[ELEV_RAMP.length - 1][1];
        return 'rgb(' + last[0] + ',' + last[1] + ',' + last[2] + ')';
    }
    /** The colour of every sample of a profile along that ramp: an array
     *  parallel to `points` (null where the sample has no elevation; the low
     *  end of the ramp when the line has a single elevation). */
    function elevationColors(points) {
        var lo = Infinity, hi = -Infinity;
        for (var i = 0; i < points.length; i++) {
            var e = points[i].elevation;
            if (e === null) continue;
            if (e < lo) lo = e;
            if (e > hi) hi = e;
        }
        if (!Number.isFinite(lo)) return points.map(function () { return null; });
        var span = hi - lo || 1;
        return points.map(function (p) { return p.elevation === null ? null : elevationColor((p.elevation - lo) / span); });
    }

    /* ── reading the DEM ────────────────────────────────────────────────── */

    function sourceTileSize(source) { return Number(source && source.tileSize) || 256; }
    function sourceMaxZoom(source) { return Number.isFinite(source && source.maxzoom) ? source.maxzoom : 20; }
    function sourceMinZoom(source) { return Math.max(0, Math.floor(Number(source && source.minzoom) || 0)); }
    /** The zoom to read at: the one asked for, inside the source's pyramid;
     *  the source's deepest when none is given. */
    function clampZoom(source, zoom) {
        var z = zoom === null || zoom === undefined ? sourceMaxZoom(source) : Math.floor(zoom);
        return Math.max(sourceMinZoom(source), Math.min(sourceMaxZoom(source), z));
    }

    /** Can the exporter read this source tile by tile? */
    function readable(source) {
        if (!source || source.missingKey) return false;
        if (source.encoding === 'terrarium' || source.encoding === 'mapbox' || source.encoding === 'lerc') {
            return Array.isArray(source.tiles) && source.tiles.length > 0;
        }
        return typeof source.load === 'function';
    }

    /**
     * The elevation source to read, or null when there is none that can be
     * read tile by tile. `id` names one of the terrain sheet's raster sources
     * (window.terrainRasterSources()) — the one whose shading is on screen;
     * anything unreadable falls back to the DEM the 3D view drapes.
     */
    function demSource(id) {
        var candidate = null;
        var named = false;
        var all = id && root && typeof root.terrainRasterSources === 'function' ? root.terrainRasterSources() : null;
        try { if (all && all[id]) { candidate = all[id]; named = readable(candidate); } } catch (e) { candidate = null; }
        if (!readable(candidate)) {
            var layers = root && root.DetectLabLayers;
            try { candidate = layers && typeof layers.terrainSource === 'function' ? layers.terrainSource() : null; } catch (e2) { candidate = null; }
        }
        var ex = exporter();
        if (!readable(candidate) && ex && typeof ex.demSource === 'function') {
            try { candidate = ex.demSource(); } catch (e3) { candidate = null; }
        }
        if (!readable(candidate)) return null;
        var out = {
            id: candidate.id || (named ? id : null) || candidate.provider || 'dem',
            tiles: Array.isArray(candidate.tiles) ? candidate.tiles.slice() : [],
            encoding: candidate.encoding || 'terrarium',
            tileSize: sourceTileSize(candidate),
            minzoom: sourceMinZoom(candidate),
            maxzoom: sourceMaxZoom(candidate),
            attribution: candidate.attribution || '',
            label: candidate.label || candidate.provider || 'DEM'
        };
        /* A source that hands its tiles over itself (js/terrain-tiles.js's
         * `load`), in the exporter's shape. */
        if (typeof candidate.load === 'function') {
            out.loadTile = function (z, x, y, signal) { return candidate.load({ x: x, y: y, z: z }, signal); };
        }
        return out;
    }

    /** The zoom MapLibre draws a raster source of this tile size at, for the
     *  map's current zoom (floor of the zoom plus the 512 px tile offset). */
    function viewTileZoom(zoom, tileSize) {
        return Math.max(0, Math.floor(zoom + Math.log2(512 / (tileSize || 256))));
    }
    /** The same for the 2D map's overlays: Leaflet draws 256 px tiles at the
     *  snapped zoom, and js/terrain-tiles.js takes the quadrant of a 512 px
     *  source's tile one level up for each of them. */
    function leafletTileZoom(zoom, tileSize, zoomSnap) {
        var snap = zoomSnap === null || zoomSnap === undefined ? 1 : zoomSnap;
        // A map that does not snap (zoomSnap: 0 — the DetectLab map, see
        // js/zoom-fluid.js) still draws its 256 px tiles at Math.round(zoom),
        // exactly like Leaflet's own GridLayer._setView().
        var z = snap ? Math.round(zoom / snap) * snap : Math.round(zoom);
        return Math.max(0, Math.floor(z + 1e-9 + Math.log2(256 / (tileSize || 256))));
    }

    function clampLat(lat) { return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)); }
    /** World pixel of a place at a zoom (the tiles' own Web Mercator grid). */
    function worldPixel(lng, lat, world) {
        var rad = clampLat(lat) * DEG;
        return [
            ((lng + 180) / 360) * world,
            ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * world
        ];
    }
    function worldXToLng(x, world) { return (x / world) * 360 - 180; }
    function worldYToLat(y, world) { return Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * RAD; }

    function requireExporter() {
        var ex = exporter();
        if (!ex || typeof ex.exportElevation !== 'function') throw new Error('The elevation reader (js/terrain-export.js) is not loaded.');
        return ex;
    }

    /**
     * A box of world pixels at `zoom` (the source's own grid) as float32
     * elevations, exactly width × height samples over it, NaN = no data. The
     * zoom is passed to the exporter, so a box of whole pixels gives the
     * tiles' own values.
     *
     * The exporter takes the tiles from floor(west) to ceil(east) − 1, and a
     * rounding error in the degrees round trip could tip a box that ends on a
     * tile's edge over into the next tile. So the box is asked for a hair
     * smaller than it is on every side: the samples stay on their own pixels
     * to within a millionth of a pixel, and no neighbour is ever fetched.
     */
    async function readBox(source, zoom, x0, y0, x1, y1, width, height, signal) {
        var ex = requireExporter();
        if (!source) throw new Error('No elevation source to read.');
        var world = sourceTileSize(source) * Math.pow(2, zoom);
        var e = Math.min(EDGE_PX, (x1 - x0) / 4, (y1 - y0) / 4);
        return ex.exportElevation({
            source: source,
            zoom: zoom,
            bbox: [worldXToLng(x0 + e, world), worldYToLat(y1 - e, world), worldXToLng(x1 - e, world), worldYToLat(y0 + e, world)],
            size: { width: width, height: height },
            signal: signal
        });
    }

    /**
     * A square window of (2 radius + 1) cells around the cell under the point,
     * read at `zoom` (the view's tile zoom: the modes' radii are in pixels of
     * the tiles on screen, so the numbers match the shading). The source's
     * own zoom range applies. Cells beyond the edge of the world are NaN.
     */
    async function sampleWindow(source, lng, lat, radiusPx, zoom) {
        var r = Math.max(1, Math.floor(radiusPx));
        var z = clampZoom(source, zoom);
        var tileSize = sourceTileSize(source);
        var world = tileSize * Math.pow(2, z);
        var p = worldPixel(lng, lat, world);
        var px = Math.floor(p[0]), py = Math.floor(p[1]);
        var side = 2 * r + 1;
        var data = new Float32Array(side * side).fill(NaN);
        var x0 = Math.max(0, px - r), y0 = Math.max(0, py - r);
        var x1 = Math.min(world, px + r + 1), y1 = Math.min(world, py + r + 1);
        var limited = false;
        var grid = null;
        if (x1 > x0 && y1 > y0) {
            grid = await readBox(source, z, x0, y0, x1, y1, x1 - x0, y1 - y0);
            /* The zoom read decides the ground size of a cell. */
            if (grid.zoom !== z) { z = grid.zoom; limited = true; }
            var gw = x1 - x0;
            for (var row = y0; row < y1; row++) {
                var to = (row - (py - r)) * side + (x0 - (px - r));
                data.set(grid.data.subarray((row - y0) * gw, (row - y0) * gw + gw), to);
            }
        }
        /* Ground size of a cell at this latitude: Web Mercator is conformal. */
        var res = (2 * Math.PI * EARTH_RADIUS_M * Math.cos(clampLat(lat) * DEG)) / (tileSize * Math.pow(2, z));
        return { window: { data: data, radius: r, resXM: res, resYM: res }, zoom: z, resolutionLimited: limited || !!(grid && grid.resolutionLimited) };
    }

    /** The elevation of the cell under a point, or null. */
    async function samplePoint(source, lng, lat, zoom) {
        var z = clampZoom(source, zoom);
        var world = sourceTileSize(source) * Math.pow(2, z);
        var p = worldPixel(lng, lat, world);
        var px = Math.floor(p[0]), py = Math.floor(p[1]);
        if (px < 0 || py < 0 || px >= world || py >= world) return null;
        var grid = await readBox(source, z, px, py, px + 1, py + 1, 1, 1);
        var v = grid.data[0];
        return Number.isFinite(v) ? v : null;
    }

    /** The longer side, in pixels at `zoom`, of a lng/lat box. */
    function boxPixels(bbox, zoom, tileSize) {
        var world = tileSize * Math.pow(2, zoom);
        var row = function (lat) { return worldPixel(0, lat, world)[1]; };
        return Math.max(((bbox[2] - bbox[0]) / 360) * world, row(bbox[1]) - row(bbox[3]));
    }

    /**
     * Elevations along a polyline, aligned with `coords` ([lng, lat] pairs).
     * One mosaic covers the whole path's box: read at the view's zoom when
     * one is given (lowered only while the box would pass MAX_PATH_PX a
     * side), else at the deepest zoom that still gives the path a few
     * hundred pixels. Walks down the pyramid when a zoom cannot be read.
     */
    async function samplePath(source, coords, zoom) {
        if (!source) throw new Error('No elevation source to read.');
        if (!coords.length) return [];
        var tileSize = sourceTileSize(source);
        var maxzoom = sourceMaxZoom(source);
        var eps = 1e-9;
        var west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
        for (var i = 0; i < coords.length; i++) {
            west = Math.min(west, coords[i][0]); east = Math.max(east, coords[i][0]);
            south = Math.min(south, coords[i][1]); north = Math.max(north, coords[i][1]);
        }
        var bbox = [west - eps, south - eps, east + eps, north + eps];
        var targetPx = Math.max(128, Math.min(2048, coords.length * 4));
        var startZoom = 0;
        while (startZoom < maxzoom && boxPixels(bbox, startZoom, tileSize) < targetPx) startZoom++;
        if (zoom !== null && zoom !== undefined) {
            startZoom = clampZoom(source, zoom);
            while (startZoom > 0 && boxPixels(bbox, startZoom, tileSize) > MAX_PATH_PX) startZoom--;
        }
        for (var z = startZoom; z >= Math.max(0, startZoom - 6); z--) {
            var world = tileSize * Math.pow(2, z);
            /* The box snapped to whole pixels, so the grid is the tiles' own. */
            var a = worldPixel(bbox[0], bbox[3], world), b = worldPixel(bbox[2], bbox[1], world);
            var x0 = Math.max(0, Math.floor(a[0])), y0 = Math.max(0, Math.floor(a[1]));
            var x1 = Math.min(world, Math.max(x0 + 1, Math.ceil(b[0]))), y1 = Math.min(world, Math.max(y0 + 1, Math.ceil(b[1])));
            if (x1 <= x0 || y1 <= y0) continue;
            var width = x1 - x0, height = y1 - y0;
            var grid;
            try {
                grid = await readBox(source, z, x0, y0, x1, y1, width, height);
            } catch (error) {
                if (error && error.name === 'AbortError') throw error;
                continue;
            }
            return coords.map(function (c) {
                var p = worldPixel(c[0], c[1], world);
                var col = Math.min(width - 1, Math.max(0, Math.floor(p[0]) - x0));
                var row = Math.min(height - 1, Math.max(0, Math.floor(p[1]) - y0));
                var v = grid.data[row * width + col];
                return Number.isFinite(v) ? v : null;
            });
        }
        return coords.map(function () { return null; });
    }

    /* ── the Local Relief Model ───────────────────────────────────────────
     * Height above (+) or below (−) the mean of the neighbourhood: the LRM
     * mode's own definition (js/terrain-kernels.js). The neighbourhood is the
     * ancestor tile `level` zooms up, sampled bilinearly at the cell — the
     * same cells the mode reads, so the Elevation Picker's "Height vs local
     * mean" and the Plane Slicer's LRM reference are the colours of the LRM
     * shading. */

    /** The ancestor level a radius in pixels asks for (1–6). */
    function lrmLevel(radiusPx) {
        return Math.min(6, Math.max(1, Math.round(Math.log2(Math.max(1, radiusPx || 16)))));
    }

    /**
     * Heights against the local mean over a box of world pixels at `zoom`,
     * exactly width × height samples, NaN where there is no data.
     *
     * @param {object} source
     * @param {number} zoom   the source's own zoom the box is read at
     * @param {number[]} box  [x0, y0, x1, y1] in world pixels at `zoom`
     * @param {number} level  ancestor levels up (0 = the source's shallowest:
     *                        no coarser data, so every height is 0)
     */
    async function localRelief(source, zoom, box, width, height, level, signal) {
        var tileSize = sourceTileSize(source);
        var grid = await readBox(source, zoom, box[0], box[1], box[2], box[3], width, height, signal);
        var out = new Float32Array(width * height);
        var l = Math.max(0, Math.min(Math.floor(level) || 0, zoom - sourceMinZoom(source)));
        if (!l) {
            for (var i = 0; i < out.length; i++) out[i] = Number.isFinite(grid.data[i]) ? 0 : NaN;
            return out;
        }
        var scale = Math.pow(2, l);
        var az = zoom - l;
        var aworld = tileSize * Math.pow(2, az);
        var stepX = (box[2] - box[0]) / width, stepY = (box[3] - box[1]) / height;
        /* The kernel's sample: half an ancestor pixel up and left of the
         * cell's centre. The ancestor cells it needs, as whole pixels. */
        var ax0 = Math.max(0, Math.floor((box[0] + 0.5 * stepX) / scale - 0.5));
        var ay0 = Math.max(0, Math.floor((box[1] + 0.5 * stepY) / scale - 0.5));
        var ax1 = Math.min(aworld - 1, Math.floor((box[0] + (width - 0.5) * stepX) / scale - 0.5) + 1);
        var ay1 = Math.min(aworld - 1, Math.floor((box[1] + (height - 0.5) * stepY) / scale - 0.5) + 1);
        if (ax1 < ax0 || ay1 < ay0) return out.fill(NaN);
        var aw = ax1 - ax0 + 1, ah = ay1 - ay0 + 1;
        var anc = await readBox(source, az, ax0, ay0, ax1 + 1, ay1 + 1, aw, ah, signal);
        var data = anc.data;
        for (var j = 0; j < height; j++) {
            var v = Math.max(0, Math.min(ah - 1, (box[1] + (j + 0.5) * stepY) / scale - 0.5 - ay0));
            var iy = Math.max(0, Math.min(ah - 2, Math.floor(v))), fy = v - iy;
            for (var k = 0; k < width; k++) {
                var h = grid.data[j * width + k];
                if (!Number.isFinite(h)) { out[j * width + k] = NaN; continue; }
                var u = Math.max(0, Math.min(aw - 1, (box[0] + (k + 0.5) * stepX) / scale - 0.5 - ax0));
                var ix = Math.max(0, Math.min(aw - 2, Math.floor(u))), fx = u - ix;
                var p = iy * aw + ix;
                var top = data[p] + (data[p + 1] - data[p]) * fx;
                var bottom = data[p + aw] + (data[p + aw + 1] - data[p + aw]) * fx;
                out[j * width + k] = h - (top + (bottom - top) * fy);
            }
        }
        return out;
    }

    /** Height above (+) or below (−) the local mean at a point, or null. */
    async function lrmAt(source, lng, lat, radiusPx, zoom) {
        if (!source) throw new Error('No elevation source to read.');
        var z = clampZoom(source, zoom);
        var world = sourceTileSize(source) * Math.pow(2, z);
        var p = worldPixel(lng, lat, world);
        var px = Math.floor(p[0]), py = Math.floor(p[1]);
        if (px < 0 || py < 0 || px >= world || py >= world) return null;
        var values = await localRelief(source, z, [px, py, px + 1, py + 1], 1, 1, lrmLevel(radiusPx));
        return Number.isFinite(values[0]) ? values[0] : null;
    }

    /* ── the Plane Slicer ─────────────────────────────────────────────────
     * Paints everything above or below a chosen altitude (or a chosen height
     * against the local mean, the LRM reference) in one colour. */

    /**
     * The slicer's pixels for a grid of the values it compares.
     *
     * @param {Float32Array} values  `size` × `size`, row 0 north
     * @param {number} size
     * @param {{value: number, side: 'above'|'below', color: number[], opacity: number}} params
     * @returns {Uint8ClampedArray} RGBA
     */
    function slicerPixels(values, size, params) {
        var out = new Uint8ClampedArray(size * size * 4);
        var color = params.color || [255, 0, 0];
        var opacity = params.opacity === null || params.opacity === undefined ? 0.6 : params.opacity;
        var alpha = Math.round(255 * Math.min(1, Math.max(0, opacity)));
        var above = params.side !== 'below';
        for (var i = 0; i < values.length; i++) {
            var v = values[i];
            if (!Number.isFinite(v)) continue;
            if (above ? v >= params.value : v <= params.value) {
                var k = i * 4;
                out[k] = color[0]; out[k + 1] = color[1]; out[k + 2] = color[2]; out[k + 3] = alpha;
            }
        }
        return out;
    }

    /**
     * The values the slicer compares for a box of world pixels at `zoom`,
     * `size` × `size` samples: the elevations, or the heights against the
     * local mean (the LRM reference). Cached by the caller when a slider is
     * being dragged: only the comparison below changes then.
     *
     * @param {object} source
     * @param {number} zoom
     * @param {number[]} box  [x0, y0, x1, y1] in world pixels at `zoom`
     * @param {number} size
     * @param {{reference: 'absolute'|'lrm', lrmRadius: number}} params
     */
    async function slicerValues(source, zoom, box, size, params, signal) {
        if (!source) throw new Error('No elevation source to read.');
        var values = params.reference === 'lrm'
            ? await localRelief(source, zoom, box, size, size, lrmLevel(params.lrmRadius), signal)
            : (await readBox(source, zoom, box[0], box[1], box[2], box[3], size, size, signal)).data;
        return { values: values, size: size, zoom: zoom };
    }

    /**
     * The slicer's pixels for a box of world pixels at `zoom`:
     * { data: RGBA, width, height, zoom }.
     */
    async function slicerBox(source, zoom, box, size, params, signal) {
        var read = await slicerValues(source, zoom, box, size, params, signal);
        return { data: slicerPixels(read.values, size, params), width: size, height: size, zoom: read.zoom };
    }

    /**
     * One tile of the slicer, on the source's own tile grid: { data: RGBA,
     * width, height, zoom } — `zoom` is the zoom it was read at (a tile past
     * the pyramid's deepest level is its ancestor, stretched). Null outside
     * the world. The LRM reference reads the ancestor level its radius asks
     * for, so its edges agree with the tiles next to it.
     *
     * @param {object} source
     * @param {number} z
     * @param {number} x
     * @param {number} y
     * @param {{value: number, side: 'above'|'below', color: number[], opacity: number,
     *          reference: 'absolute'|'lrm', lrmRadius: number}} params
     */
    async function slicerTile(source, z, x, y, params, signal) {
        if (!source) throw new Error('No elevation source to read.');
        var tileSize = sourceTileSize(source);
        var tiles = Math.pow(2, z);
        if (!(z >= 0) || x < 0 || y < 0 || x >= tiles || y >= tiles) return null;
        var zoom = clampZoom(source, z);
        /* The tile's box at the zoom read: whole pixels, unless it is past the
         * pyramid's end and its ancestor stands in. */
        var span = tileSize * Math.pow(2, zoom - z);
        return slicerBox(source, zoom, [x * span, y * span, (x + 1) * span, (y + 1) * span], tileSize, params, signal);
    }

    return {
        PROFILE_SAMPLES: PROFILE_SAMPLES,
        MAX_PATH_PX: MAX_PATH_PX,
        window3: window3,
        aspectCompassDeg: aspectCompassDeg,
        hornSlopeAspect: hornSlopeAspect,
        computeCombined: computeCombined,
        computeProfileAndPlan: computeProfileAndPlan,
        tpiValue: tpiValue,
        roughnessValue: roughnessValue,
        triValue: triValue,
        horizonValue: horizonValue,
        castShadow: castShadow,
        computePointMetrics: computePointMetrics,
        cardinalOf: cardinalOf,
        haversine: haversine,
        straightPath: straightPath,
        profilePoints: profilePoints,
        computeLineOfSight: computeLineOfSight,
        SLOPE_CLASSES: SLOPE_CLASSES,
        SLOPE_SCHEMES: SLOPE_SCHEMES,
        slopeScheme: slopeScheme,
        slopeClassIndex: slopeClassIndex,
        formatGrade: formatGrade,
        profileSlopes: profileSlopes,
        slopeSegments: slopeSegments,
        elevationColor: elevationColor,
        elevationColors: elevationColors,
        demSource: demSource,
        viewTileZoom: viewTileZoom,
        leafletTileZoom: leafletTileZoom,
        lrmLevel: lrmLevel,
        worldPixel: worldPixel,
        readBox: readBox,
        sampleWindow: sampleWindow,
        samplePoint: samplePoint,
        samplePath: samplePath,
        localRelief: localRelief,
        lrmAt: lrmAt,
        slicerPixels: slicerPixels,
        slicerValues: slicerValues,
        slicerBox: slicerBox,
        slicerTile: slicerTile
    };
});
