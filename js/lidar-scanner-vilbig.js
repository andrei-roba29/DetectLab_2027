/* DetectLab — Vilbig-style earthwork isolation inside the LIDAR Scanner
 *
 * Browser adaptation of the DTM feature-identification workflow of
 * Vilbig et al. 2026 ("Finding the Features with LiDAR and SAR:
 * Automated detection of archaeological earthworks at Cahokia",
 * Remote Sensing; code at jvilbig/EarthworkMorphologyDetection,
 * GPL-3.0): the DTM is pre-smoothed, a large-window trend surface is
 * removed to form the Local Relief Model (LRM), the LRM values are
 * clustered (1-D k-means, k = 8), the top-ranked clusters are read as
 * positive earthworks and the bottom cluster as pits/depressions, and
 * the clusters are delineated into features (area-filtered connected
 * components, simplified contours).
 *
 * Adaptations for this PWA's coarse public DEMs (own implementation of
 * the published recipe; no notebook code copied):
 *   · Gaussian smoothing/trend become NaN-aware box blurs of the same
 *     metre scales (pre-smooth ~2-cell, trend σ ≈ 300 m window);
 *   · k-means runs on a 256-bin histogram of the LRM (Lloyd's
 *     algorithm, quantile initialisation) — identical 1-D result,
 *     no per-pixel iteration memory;
 *   · the notebook's top-4-of-8 "mound" clusters become top-2 here:
 *     at 40–100 m cells the upper half of the relief distribution is
 *     terrain, not features, and candidates must stay rankable.
 *     (opts.topClusters restores 4.)
 *   · delineation = connected components of the cluster masks with
 *     area/diameter guards; footprints are LRM level contours through
 *     the ADAF engine's tracer when loaded.
 * Results are labelled "VILBIG ✓" — verify in the field.
 *
 * Grid helpers mirror js/lidar-scanner-adaf.js; DEM fetching and
 * cross-source confirmation come from its detectDual.
 */
(function (root) {
    'use strict';

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function isNum(v) { return typeof v === 'number' && isFinite(v); }

    /* ── NaN-aware box statistics (mirror js/lidar-scanner-adaf.js) ──── */

    function prefixSums(grid, w, h) {
        var sw = w + 1;
        var sums = new Float64Array(sw * (h + 1));
        var counts = new Float64Array(sw * (h + 1));
        for (var y = 0; y < h; y++) {
            var rowSum = 0, rowCnt = 0;
            var src = y * w, dst = (y + 1) * sw, up = y * sw;
            for (var x = 0; x < w; x++) {
                var v = grid[src + x];
                if (isNum(v)) { rowSum += v; rowCnt++; }
                sums[dst + x + 1] = sums[up + x + 1] + rowSum;
                counts[dst + x + 1] = counts[up + x + 1] + rowCnt;
            }
        }
        return { sums: sums, counts: counts, w: w, h: h };
    }

    function boxMean(pref, cx, cy, r) {
        var w = pref.w, h = pref.h, sw = w + 1;
        var x0 = clamp(Math.round(cx - r), 0, w), x1 = clamp(Math.round(cx + r + 1), 0, w);
        var y0 = clamp(Math.round(cy - r), 0, h), y1 = clamp(Math.round(cy + r + 1), 0, h);
        if (x1 <= x0 || y1 <= y0) return NaN;
        var s = pref.sums, c = pref.counts;
        var cnt = c[y1 * sw + x1] - c[y0 * sw + x1] - c[y1 * sw + x0] + c[y0 * sw + x0];
        if (!cnt) return NaN;
        var sum = s[y1 * sw + x1] - s[y0 * sw + x1] - s[y1 * sw + x0] + s[y0 * sw + x0];
        return sum / cnt;
    }

    function boxBlur(grid, w, h, rCells) {
        var out = new Float32Array(w * h);
        var r = Math.round(rCells);
        if (!(r > 0)) { out.set(grid); return out; }
        var pref = prefixSums(grid, w, h);
        for (var y = 0; y < h; y++)
            for (var x = 0; x < w; x++)
                out[y * w + x] = boxMean(pref, x, y, r);
        return out;
    }

    function robustSigma(grid, w, h) {
        var vals = [];
        var step = Math.max(1, Math.floor((w * h) / 20000));
        for (var i = 0; i < w * h; i += step) {
            var v = grid[i];
            if (isNum(v)) vals.push(v);
        }
        if (vals.length < 32) return 0;
        vals.sort(function (a, b) { return a - b; });
        var med = vals[Math.floor(vals.length / 2)];
        var devs = vals.map(function (v) { return Math.abs(v - med); });
        devs.sort(function (a, b) { return a - b; });
        return 1.4826 * devs[Math.floor(devs.length / 2)];
    }

    function ringAreaAbs(ring) {
        var a = 0;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++)
            a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        return Math.abs(a / 2);
    }

    function pointInRing(px, py, ring) {
        var inside = false;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
            if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
                inside = !inside;
        }
        return inside;
    }

    function contourContaining(grid, w, h, cx, cy, level, extCells) {
        var adaf = root.DetectLabAdaf;
        if (!adaf || typeof adaf._contourRings !== 'function') return null;
        var rings = adaf._contourRings(grid, w, h, cx - extCells, cy - extCells,
            cx + extCells, cy + extCells, level);
        var best = null, bestArea = 0;
        for (var i = 0; i < rings.length; i++) {
            if (!pointInRing(cx, cy, rings[i])) continue;
            var a = ringAreaAbs(rings[i]);
            if (a > bestArea) { bestArea = a; best = rings[i]; }
        }
        return best ? { ring: best, areaCells: bestArea } : null;
    }

    /* 1-D k-means over a value histogram: returns {centres (sorted
     * asc), rankOfBin(binIndex)->rank, binOf(value)}. Deterministic
     * quantile initialisation, Lloyd iterations on bin weights. */
    function kmeans1d(values, k, nBins) {
        nBins = nBins || 256;
        var hist = new Float64Array(nBins);
        var lo = Infinity, hi = -Infinity;
        for (var i = 0; i < values.length; i++) {
            var v = values[i];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        if (!isFinite(lo) || !(hi > lo)) return null;
        var span = hi - lo;
        var binOf = function (v) {
            var b = Math.floor(((v - lo) / span) * nBins);
            return b < 0 ? 0 : (b >= nBins ? nBins - 1 : b);
        };
        for (var j = 0; j < values.length; j++) hist[binOf(values[j])]++;
        var binCentre = function (b) { return lo + ((b + 0.5) / nBins) * span; };
        /* quantile initialisation from the cumulative histogram */
        var centres = [];
        var total = values.length;
        var cum = 0, next = 1;
        var targets = [];
        for (var q = 0; q < k; q++) targets.push(((q + 0.5) / k) * total);
        var ti = 0;
        for (var b2 = 0; b2 < nBins && ti < k; b2++) {
            cum += hist[b2];
            while (ti < k && cum >= targets[ti]) { centres.push(binCentre(b2)); ti++; }
        }
        while (centres.length < k) centres.push(binCentre(nBins - 1));
        var assign = new Int32Array(nBins);
        for (var iter = 0; iter < 60; iter++) {
            var changed = false;
            for (var b3 = 0; b3 < nBins; b3++) {
                var bestC = 0, bestD = Infinity;
                for (var c3 = 0; c3 < k; c3++) {
                    var dd = Math.abs(binCentre(b3) - centres[c3]);
                    if (dd < bestD) { bestD = dd; bestC = c3; }
                }
                if (assign[b3] !== bestC) { assign[b3] = bestC; changed = true; }
            }
            var sums = new Float64Array(k), cnts = new Float64Array(k);
            for (var b4 = 0; b4 < nBins; b4++) {
                if (!hist[b4]) continue;
                sums[assign[b4]] += binCentre(b4) * hist[b4];
                cnts[assign[b4]] += hist[b4];
            }
            for (var c4 = 0; c4 < k; c4++) if (cnts[c4] > 0) centres[c4] = sums[c4] / cnts[c4];
            if (!changed) break;
        }
        var order = centres.map(function (c, idx) { return idx; })
            .sort(function (a, b) { return centres[a] - centres[b]; });
        var sortedCentres = order.map(function (idx) { return centres[idx]; });
        var rankOfCluster = new Int32Array(k);
        order.forEach(function (clusterIdx, rank) { rankOfCluster[clusterIdx] = rank; });
        return {
            centres: sortedCentres,
            rankOfValue: function (v) { return rankOfCluster[assign[binOf(v)]]; },
            lo: lo, hi: hi
        };
    }

    /* Connected components of a boolean mask (4-connectivity). */
    function components(mask, w, h) {
        var seen = new Uint8Array(w * h);
        var comps = [];
        for (var start = 0; start < w * h; start++) {
            if (!mask[start] || seen[start]) continue;
            var cells = [];
            var stack = [start];
            seen[start] = 1;
            while (stack.length) {
                var idx = stack.pop();
                cells.push(idx);
                var px = idx % w, py = (idx - px) / w;
                var nb = [idx - 1, idx + 1, idx - w, idx + w];
                for (var ni = 0; ni < 4; ni++) {
                    var qq = nb[ni];
                    var qx = qq % w, qy = (qq - qx) / w;
                    if (Math.abs(qx - px) + Math.abs(qy - py) !== 1) continue;
                    if (qq < 0 || qq >= w * h || seen[qq] || !mask[qq]) continue;
                    seen[qq] = 1;
                    stack.push(qq);
                }
            }
            comps.push(cells);
        }
        return comps;
    }

    /* ── the detector ────────────────────────────────────────────────── */

    function detectFeatures(dem, w, h, cellM, opts) {
        opts = opts || {};
        var maxCandidates = opts.maxCandidates || 24;
        var nClusters = opts.clusters || 8;
        var topClusters = opts.topClusters != null ? opts.topClusters : 2;
        if (!dem || w < 16 || h < 16 || !(cellM > 0)) return [];

        /* LRM: pre-smoothed DEM minus the large-window trend surface
         * (their Gaussian σ=300px at ~1 m, as a 300 m box trend). */
        var preR = clamp(Math.round(2 / cellM), 1, 3);
        var smooth = boxBlur(dem, w, h, preR);
        var trendR = clamp(Math.round(300 / cellM), 2, 200);
        var trend = boxBlur(smooth, w, h, trendR);
        var lrm = new Float32Array(w * h);
        var values = [];
        for (var i = 0; i < w * h; i++) {
            var v = isNum(smooth[i]) && isNum(trend[i]) ? smooth[i] - trend[i] : NaN;
            lrm[i] = v;
            if (isNum(v)) values.push(v);
        }
        var sigma = robustSigma(lrm, w, h);
        if (values.length < 256 || !(sigma > 0)) return [];

        var km = kmeans1d(values, nClusters, 256);
        if (!km || km.centres.length < 2) return [];
        var centres = km.centres;

        var gridAreaM2 = w * h * cellM * cellM;
        var minAreaM2 = Math.max(4 * cellM * cellM, 900);
        var maxAreaM2 = Math.min(0.20 * gridAreaM2, Math.PI * 1000 * 1000);
        var margin = Math.min(Math.ceil(60 / cellM) + 2, Math.floor(Math.min(w, h) / 2) - 1);
        if (margin < 2) return [];

        /* Rank mask: 0 = below bottom cluster, 1 = middle, 2 = pit
         * (bottom rank), 3 = earthwork (top ranks). Built per cell. */
        function maskFor(kind) {
            var mask = new Uint8Array(w * h);
            for (var i2 = 0; i2 < w * h; i2++) {
                var v2 = lrm[i2];
                if (!isNum(v2)) continue;
                var rank = km.rankOfValue(v2);
                if (kind === 'earthwork' && rank >= nClusters - topClusters) mask[i2] = 1;
                else if (kind === 'depression' && rank === 0) mask[i2] = 1;
            }
            return mask;
        }

        var out = [];
        ['earthwork', 'depression'].forEach(function (kind) {
            var mask = maskFor(kind);
            var comps = components(mask, w, h);
            comps.forEach(function (cells) {
                var areaM2 = cells.length * cellM * cellM;
                if (areaM2 < minAreaM2 || areaM2 > maxAreaM2) return;
                var diameterM = 2 * Math.sqrt(areaM2 / Math.PI);
                if (diameterM > 2000) return;
                var sw = 0, wsum = 0, wysum = 0, lrmSum = 0, lrmPeak = kind === 'earthwork' ? -Infinity : Infinity;
                var ranksSum = 0;
                var minX = w, maxX = -1, minY = h, maxY = -1;
                cells.forEach(function (idx) {
                    var px = idx % w, py = (idx - px) / w;
                    var lv = lrm[idx];
                    var wt = Math.abs(lv) + 1e-6;
                    sw += wt; wsum += wt * px; wysum += wt * py;
                    lrmSum += lv;
                    if (kind === 'earthwork' ? lv > lrmPeak : lv < lrmPeak) lrmPeak = lv;
                    ranksSum += km.rankOfValue(lv);
                    if (px < minX) minX = px; else if (px > maxX) maxX = px;
                    if (py < minY) minY = py; else if (py > maxY) maxY = py;
                });
                /* Components reaching into the trend edge band are
                 * border artefacts or truncated features — never
                 * candidates (the box trend is biased within ~half
                 * its window of the grid edge). */
                var edgeBand = clamp(Math.ceil(trendR / 2), 2, 12);
                if (minX < edgeBand || minY < edgeBand ||
                    maxX >= w - edgeBand || maxY >= h - edgeBand) return;
                var cx = Math.round(wsum / sw);
                var cy = Math.round(wysum / sw);
                if (cx < margin || cy < margin || cx >= w - margin || cy >= h - margin) return;
                var meanLrm = lrmSum / cells.length;
                var meanRank = ranksSum / cells.length;
                /* A delineated feature must stand off the mid-field.
                 * Absolute sub-metre floors included: on mosaic DEMs
                 * the top LRM cluster of a flat field is correlated
                 * noise blobs, and sub-metre wiggles are never
                 * earthworks at any cell size. */
                if (Math.abs(meanLrm) < Math.max(0.45, 2.2 * sigma)) return;
                if (Math.abs(lrmPeak) < Math.max(0.8, 5 * sigma)) return;

                /* Footprint: LRM contour at the boundary between the
                 * component's lowest cluster and the next one down. */
                var level;
                if (kind === 'earthwork') {
                    var lowestRank = Math.round(meanRank);
                    var loC = centres[Math.max(0, lowestRank - 1)];
                    var hiC = centres[Math.min(centres.length - 1, lowestRank)];
                    level = (loC + hiC) / 2;
                } else {
                    level = (centres[0] + centres[1]) / 2;
                }
                var ext = clamp(Math.ceil((Math.max(maxX - minX, maxY - minY) * cellM * 0.75) / cellM) + 3, 3,
                    Math.floor(Math.min(w, h) / 2) - 1);
                var fp = contourContaining(lrm, w, h, cx, cy, level, ext);
                var footprint = fp && fp.areaCells > 0 &&
                    fp.areaCells >= cells.length * 0.4 && fp.areaCells <= cells.length * 4 ?
                    fp.ring : null;

                out.push({
                    kind: kind, col: cx, row: cy, diameterM: diameterM,
                    reliefM: Math.abs(lrmPeak), ringM: 0,
                    mode: kind === 'earthwork' ? 'mound' : 'depression',
                    score: Math.abs(meanLrm) * (1 + 0.25 * meanRank),
                    footprintCells: footprint, footprintHoleCells: null,
                    noiseSigma: sigma,
                    vilbig: {
                        meanLrm: Math.round(meanLrm * 100) / 100,
                        peakLrm: Math.round(lrmPeak * 100) / 100,
                        meanRank: Math.round(meanRank * 10) / 10,
                        clusters: nClusters,
                        areaM2: Math.round(areaM2)
                    }
                });
            });
        });

        out.sort(function (a, b) { return b.score - a.score; });
        return out.slice(0, maxCandidates);
    }

    function detectForPoint(lat, lng, radiusM, env) {
        var adaf = ((env && env.root) || root).DetectLabAdaf || root.DetectLabAdaf;
        if (!adaf || typeof adaf.detectDual !== 'function')
            return Promise.reject(new Error('shared DEM engine (DetectLabAdaf) unavailable'));
        return adaf.detectDual(detectFeatures, lat, lng, radiusM, env);
    }

    var api = {
        DetectLabVilbig: true,
        detectFeatures: detectFeatures,
        detectForPoint: detectForPoint,
        _kmeans1d: kmeans1d,
        _components: components
    };

    root.DetectLabVilbig = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
