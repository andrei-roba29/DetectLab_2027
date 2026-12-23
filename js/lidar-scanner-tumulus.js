/* DetectLab — Tumulus detection inside the LIDAR Scanner
 *
 * Browser port of the morphometric core of tumulus-lidar-detector
 * (ObuObuHub/tumulus-lidar-detector, Chiper-Leferman Andrei): burial
 * mounds (kurgans) are proposed on the ditch-masked SLRM, then verified
 * the way lib_tumul.py's verdict() does — a radial profile matched
 * against the confirmed-mound fingerprint (Mahalanobis distance, gate
 * from the fingerprint), centre-vs-field and amplitude floors, and the
 * half-max contour-closure topology test (a mound's blob closes; a
 * ridge's does not). Candidates are ranked by the repository's
 * shape-channel logistic (fuse_formula_v4.json, "shape" channel) over
 * [zlog, scale, mahal, amp, cf, closed, asym, border].
 *
 * Deliberate differences from the original (resolution!): the original
 * runs on 0.5–2 m LiDAR — its STUDY.md warns precision collapses at
 * ≥2–5 m — while this scanner reads ~10–100 m DEM cells. So:
 *   · the CNN channel of the noisy-OR fusion is OMITTED (it needs the
 *     2 m six-channel patches; nothing here can feed it honestly);
 *   · the fingerprint Mahalanobis gate and the matched-filter features
 *     (zlog/scale) are only trusted when cellM ≤ 6 m; on coarser grids
 *     those features are imputed at their training means and the
 *     verdict rests on the scale-free gates (amp, cf, closure, shape);
 *   · all metre thresholds are raised to noise-adaptive floors
 *     (multiples of the scene's robust relief σ), as in the ADAF engine.
 * Results are labelled "TUMULUS ✓" and carry the cell size in the
 * summary, so nobody mistakes coarse-DEM output for the 0.5 m chain.
 *
 * Fingerprint constants (bins, mean profile, mu, cov_inv, gate_T) are
 * the shape statistics of assets/fingerprint_ro_v2.npz (96 confirmed
 * mounds, no coordinates), embedded below. Licence: code MIT,
 * weights/data CC-BY-4.0 — attribution: Chiper-Leferman Andrei,
 * tumulus-lidar-detector. Grid helpers mirror js/lidar-scanner-adaf.js;
 * DEM fetching and cross-source confirmation come from its
 * detectDual (js/lidar-scanner-adaf.js).
 */
(function (root) {
    'use strict';

    /* fingerprint_ro_v2.npz — 2 m radial bins 0–40 m, mean normalised
     * profile (peak 1, background 0), mu/cov_inv over bins[1:], and the
     * leave-one-out p99×1.15 Mahalanobis gate. */
    var FINGERPRINT = {"bins": [0.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0, 16.0, 18.0, 20.0, 22.0, 24.0, 26.0, 28.0, 30.0, 32.0, 34.0, 36.0, 38.0, 40.0], "mean": [1.0, 0.944046, 0.858464, 0.775797, 0.695801, 0.597635, 0.51074, 0.425386, 0.340428, 0.267478, 0.20687, 0.1578, 0.113993, 0.077856, 0.049518, 0.029636, 0.016202, 0.006094, 0.00099, -0.007084], "mu": [0.944046, 0.858464, 0.775797, 0.695801, 0.597635, 0.51074, 0.425386, 0.340428, 0.267478, 0.20687, 0.1578, 0.113993, 0.077856, 0.049518, 0.029636, 0.016202, 0.006094, 0.00099, -0.007084], "cov_inv": [[680.158836, -111.464808, -19.777797, -74.207194, -25.187878, 3.120325, 12.937697, 3.744691, -13.057379, 6.446031, 4.465674, 16.808441, 2.479566, -5.980443, -16.054884, -19.216408, -3.880447, -3.25123, 7.131677], [-111.464808, 574.867016, -289.092476, -140.501485, -40.635156, -3.692401, 41.664126, 37.098314, 22.986779, 20.162818, -8.381911, 5.582866, -21.758741, -18.728337, -9.77401, -4.735877, 3.789873, -6.255716, 2.465842], [-19.777797, -289.092476, 557.348545, -263.508143, -83.580116, -7.725859, 8.235867, 54.498917, 6.6387, 2.944931, -0.301964, -26.573112, 13.619373, 3.311561, 6.009858, 23.543079, 7.200462, -4.582706, -2.617756], [-74.207194, -140.501485, -263.508143, 649.859768, -203.051717, -50.598318, -14.323352, -21.007142, -30.738427, 9.053142, 22.199587, 10.537016, 18.683883, 4.787337, 0.924376, 0.341029, -5.686171, -6.200711, 11.886883], [-25.187878, -40.635156, -83.580116, -203.051717, 688.510129, -203.580756, -112.996481, -112.671378, -43.944288, -0.853803, 46.856755, 39.719876, 18.264253, 17.34342, 6.092041, -1.910342, -5.299375, 12.289631, -6.990257], [3.120325, -3.692401, -7.725859, -50.598318, -203.580756, 663.598815, -284.3998, -135.318593, -18.403989, -14.920937, 0.788067, 26.403075, 17.11188, 22.640858, 12.953572, -1.074504, 0.998763, -7.542104, 6.543341], [12.937697, 41.664126, 8.235867, -14.323352, -112.996481, -284.3998, 668.902726, -158.723731, -64.244208, -54.130387, -34.144499, -12.172232, -0.087412, -2.522727, -6.996857, -4.206411, -0.323417, 0.563086, -0.23967], [3.744691, 37.098314, 54.498917, -21.007142, -112.671378, -135.318593, -158.723731, 747.00375, -217.199783, -127.392051, -74.499506, -9.442111, -13.375121, 2.272655, 7.810195, -6.037287, -3.516145, -2.135672, 5.651817], [-13.057379, 22.986779, 6.6387, -30.738427, -43.944288, -18.403989, -64.244208, -217.199783, 712.932916, -196.244444, -132.004169, -68.614155, -31.852902, -9.771208, 5.716586, 2.472193, -0.081634, -2.174507, 2.256141], [6.446031, 20.162818, 2.944931, 9.053142, -0.853803, -14.920937, -54.130387, -127.392051, -196.244444, 779.144776, -192.295645, -161.39377, -90.60359, -42.164782, -8.769574, 12.941906, 18.364732, 8.788549, -27.153281], [4.465674, -8.381911, -0.301964, 22.199587, 46.856755, 0.788067, -34.144499, -74.499506, -132.004169, -192.295645, 756.488169, -207.867936, -139.881316, -67.793903, -15.5306, 14.876864, 22.618617, -7.166965, -15.451652], [16.808441, 5.582866, -26.573112, 10.537016, 39.719876, 26.403075, -12.172232, -9.442111, -68.614155, -161.39377, -207.867936, 740.794037, -174.602564, -116.825152, -53.573023, 10.752016, 16.849281, 28.539082, -45.388364], [2.479566, -21.758741, 13.619373, 18.683883, 18.264253, 17.11188, -0.087412, -13.375121, -31.852902, -90.60359, -139.881316, -174.602564, 809.300168, -166.957208, -126.381704, -74.585633, -29.161664, 9.980995, 19.180669], [-5.980443, -18.728337, 3.311561, 4.787337, 17.34342, 22.640858, -2.522727, 2.272655, -9.771208, -42.164782, -67.793903, -116.825152, -166.957208, 798.795225, -184.837038, -135.676059, -73.786444, 10.320733, 63.465711], [-16.054884, -9.77401, 6.009858, 0.924376, 6.092041, 12.953572, -6.996857, 7.810195, 5.716586, -8.769574, -15.5306, -53.573023, -126.381704, -184.837038, 791.364575, -177.519226, -101.4271, 12.917332, 88.509768], [-19.216408, -4.735877, 23.543079, 0.341029, -1.910342, -1.074504, -4.206411, -6.037287, 2.472193, 12.941906, 14.876864, 10.752016, -74.585633, -135.676059, -177.519226, 809.986104, -116.429042, -24.982551, 141.411593], [-3.880447, 3.789873, 7.200462, -5.686171, -5.299375, 0.998763, -0.323417, -3.516145, -0.081634, 18.364732, 22.618617, 16.849281, -29.161664, -73.786444, -101.4271, -116.429042, 906.908661, -36.825658, 129.916996], [-3.25123, -6.255716, -4.582706, -6.200711, 12.289631, -7.542104, 0.563086, -2.135672, -2.174507, 8.788549, -7.166965, 28.539082, 9.980995, 10.320733, 12.917332, -24.982551, -36.825658, 878.986801, 157.838857], [7.131677, 2.465842, -2.617756, 11.886883, -6.990257, 6.543341, -0.23967, 5.651817, 2.256141, -27.153281, -15.451652, -45.388364, 19.180669, 63.465711, 88.509768, 141.411593, 129.916996, 157.838857, 712.244146]], "gate_T": 9.513824};

    /* fuse_formula_v4.json — the "shape" logistic channel (the CNN
     * channel is not ported, see header). Feature order:
     * [zlog, scale, mahal, amp, cf, closed, asym, border]. */
    var SHAPE_LOGIT = {
        mu: [1.5538489584271387, 1.3280440935418625, 4.761245179063361,
            1.1538842975206614, 0.8680716253443527, 0.5537190082644629,
            0.5438110192837465, 4.524143250688705],
        sd: [0.3000759486487632, 0.35093151647708615, 6.463527297778112,
            1.0645926598666018, 0.9578034599330894, 0.4971058932916551,
            0.41834150027579076, 1.7577401672008908],
        w: [1.6071487396532798, -0.9040505901214476, -0.8303681298655802,
            -0.5807911715749454, -0.5930139008482274, -3.7013808594458095,
            -3.598423500159805, -1.1181363822890238],
        b: -3.3095145889547544
    };

    var MF_SCALES = [0.6, 1.0, 1.6];     /* lib_tumul MF_SCALES */
    var FINE_CELL_MAX = 6;               /* m: fingerprint features trusted at/below this */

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

    function slrm(grid, w, h, cellSizeM, radiusM) {
        var r = clamp(Math.round((radiusM || 75) / cellSizeM), 1, 48);
        var smooth = boxBlur(grid, w, h, r);
        var out = new Float32Array(w * h);
        for (var i = 0; i < out.length; i++)
            out[i] = isNum(grid[i]) && isNum(smooth[i]) ? grid[i] - smooth[i] : NaN;
        return out;
    }

    function bilinear(grid, w, h, x, y) {
        if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return NaN;
        var x0 = Math.floor(x), y0 = Math.floor(y);
        var x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
        var fx = x - x0, fy = y - y0;
        var a = grid[y0 * w + x0], b = grid[y0 * w + x1];
        var c = grid[y1 * w + x0], d = grid[y1 * w + x1];
        if (!isNum(a) || !isNum(b) || !isNum(c) || !isNum(d)) return NaN;
        return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    }

    function robustSigma(grid, w, h) {
        var vals = [];
        var step = Math.max(1, Math.floor((w * h) / 200000));
        for (var i = 0; i < w * h; i += step) {
            var v = grid[i];
            if (isNum(v)) vals.push(v);
        }
        if (vals.length < 16) return 0;
        vals.sort(function (a, b) { return a - b; });
        var med = vals[vals.length >> 1];
        var devs = vals.map(function (v) { return Math.abs(v - med); });
        devs.sort(function (a, b) { return a - b; });
        return devs[devs.length >> 1] * 1.4826;
    }

    /* ── fingerprint helpers ─────────────────────────────────────────── */

    function fpProfileAt(rM) {
        /* Mean normalised profile interpolated at radius rM (metres):
         * bin centres 1,3,…,39; 1.0 at the peak, 0 beyond 40 m. */
        var mean = FINGERPRINT.mean, bins = FINGERPRINT.bins;
        if (rM <= 0) return mean[0];
        for (var k = 0; k < mean.length; k++) {
            var c = (bins[k] + bins[k + 1]) / 2;
            if (rM <= c) {
                var c0 = k === 0 ? 0 : (bins[k - 1] + bins[k]) / 2;
                var v0 = k === 0 ? mean[0] : mean[k - 1];
                var t = c === c0 ? 0 : (rM - c0) / (c - c0);
                return v0 + (mean[k] - v0) * clamp(t, 0, 1);
            }
        }
        return 0;
    }

    function mahalOf(profileNorm) {
        /* Mahalanobis distance of bins[1:] against the fingerprint. */
        var mu = FINGERPRINT.mu, ci = FINGERPRINT.cov_inv, n = mu.length;
        var d = new Float64Array(n);
        for (var i = 0; i < n; i++) d[i] = profileNorm[i + 1] - mu[i];
        var acc = 0;
        for (var r = 0; r < n; r++) {
            var row = ci[r], s = 0;
            for (var c = 0; c < n; c++) s += row[c] * d[c];
            acc += d[r] * s;
        }
        return Math.sqrt(Math.max(0, acc));
    }

    function ringMean(grid, w, h, cx, cy, rM, cellM, samples) {
        var rC = rM / cellM;
        if (rC < 0.6) {
            var v = bilinear(grid, w, h, cx, cy);
            return isNum(v) ? { mean: v, ok: samples } : { mean: NaN, ok: 0 };
        }
        var sum = 0, ok = 0;
        for (var k = 0; k < samples; k++) {
            var a = (k / samples) * Math.PI * 2;
            var v2 = bilinear(grid, w, h, cx + Math.cos(a) * rC, cy + Math.sin(a) * rC);
            if (isNum(v2)) { sum += v2; ok++; }
        }
        return { mean: ok ? sum / ok : NaN, ok: ok };
    }

    /* Matched-filter response at one centre (lib_tumul _templates +
     * detect, evaluated at a point instead of the whole field): the
     * zero-mean unit-norm mean-profile template at MF_SCALES,
     * correlated with the ditch-masked SLRM, noise-normalised. */
    function templateResponse(Sm, w, h, cx, cy, cellM, noise) {
        var best = { z: -Infinity, scale: 1.0 };
        for (var si = 0; si < MF_SCALES.length; si++) {
            var sc = MF_SCALES[si];
            var Rm = 40 * sc;
            var R = Math.max(1, Math.ceil(Rm / cellM));
            var sum = 0, norm2 = 0, resp = 0, cnt = 0;
            var templ = [];
            for (var dy = -R; dy <= R; dy++) {
                for (var dx = -R; dx <= R; dx++) {
                    var rM = Math.hypot(dx, dy) * cellM;
                    if (rM > Rm) continue;
                    var t = fpProfileAt(rM / sc);
                    templ.push([dx, dy, t]);
                    sum += t; norm2 += t * t; cnt++;
                }
            }
            if (!cnt) continue;
            var mean = sum / cnt;
            var norm = 0;
            for (var ti = 0; ti < templ.length; ti++) {
                templ[ti][2] -= mean;
                norm += templ[ti][2] * templ[ti][2];
            }
            norm = Math.sqrt(norm);
            if (!(norm > 0)) continue;
            for (var tj = 0; tj < templ.length; tj++) {
                var gx = cx + templ[tj][0], gy = cy + templ[tj][1];
                if (gx < 0 || gy < 0 || gx >= w || gy >= h) continue;
                var v = Sm[gy * w + gx];
                if (isNum(v)) resp += v * templ[tj][2] / norm;
            }
            var z = resp / Math.max(noise, 1e-9);
            if (z > best.z) best = { z: z, scale: sc };
        }
        return best;
    }

    /* Half-max blob topology (lib_tumul blob_closed, scaled): flood the
     * ≥ half-amplitude cells from the centre inside a bounded window;
     * a mound's blob closes inside the window, a ridge's runs out of it.
     * Returns closure, reflection-style asymmetry (quadrant imbalance)
     * and border irregularity P²/(4πA). */
    function blobTopology(grid, w, h, cx, cy, ref, amp, winCells) {
        var level = ref + 0.5 * amp;
        var x0 = Math.max(0, cx - winCells), x1 = Math.min(w - 1, cx + winCells);
        var y0 = Math.max(0, cy - winCells), y1 = Math.min(h - 1, cy + winCells);
        var seen = new Uint8Array((x1 - x0 + 1) * (y1 - y0 + 1) || 0);
        var ww = x1 - x0 + 1;
        var stack = [cy * w + cx];
        var touched = false;
        var area = 0, per = 0;
        var qTL = 0, qTR = 0, qBL = 0, qBR = 0;
        var ext = winCells * 2 + 1;
        seen[(cy - y0) * ww + (cx - x0)] = 1;
        while (stack.length) {
            var idx = stack.pop();
            var px = idx % w, py = (idx - px) / w;
            area++;
            if (px === cx) { if (py <= cy) { qTL++; qBR++; } else { qBL++; qTR++; } }
            else if (py === cy) { if (px < cx) { qTL++; qBL++; } else { qTR++; qBR++; } }
            else if (px < cx && py < cy) qTL++;
            else if (px > cx && py < cy) qTR++;
            else if (px < cx) qBL++;
            else qBR++;
            var nb = [idx - 1, idx + 1, idx - w, idx + w];
            for (var ni = 0; ni < 4; ni++) {
                var q = nb[ni];
                var qx = q % w, qy = (q - qx) / w;
                if (Math.abs(qx - px) + Math.abs(qy - py) !== 1) { per++; continue; }
                if (qx < x0 || qx > x1 || qy < y0 || qy > y1) { touched = true; per++; continue; }
                var si = (qy - y0) * ww + (qx - x0);
                if (seen[si]) continue;
                var v = grid[q];
                if (!isNum(v) || v < level) { per++; continue; }
                seen[si] = 1;
                stack.push(q);
            }
            if (px === x0 || px === x1 || py === y0 || py === y1) touched = true;
            if (area > ext * ext) break;
        }
        var closed = !touched && area >= 3;
        var lr = Math.abs((qTL + qBL) - (qTR + qBR)) / Math.max(1, area);
        var tb = Math.abs((qTL + qTR) - (qBL + qBR)) / Math.max(1, area);
        return {
            closed: closed,
            asym: clamp((lr + tb) / 2, 0, 1),
            border: area > 0 ? (per * per) / (4 * Math.PI * area) : Infinity,
            areaCells: area
        };
    }

    function ringAreaAbs(ring) {
        var a = 0;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        }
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

    /* Segmented footprint at a low relief level through the ADAF
     * engine's contour tracer (when loaded); null otherwise — the
     * scanner then draws the radius circle. */
    function contourFootprint(grid, w, h, cx, cy, level, extCells, refArea) {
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
        if (!best) return null;
        if (refArea > 0 && (bestArea < refArea * 0.8 || bestArea > refArea * 9)) return null;
        return { ring: best, areaCells: bestArea };
    }

    function shapeLogit(f) {
        var s = SHAPE_LOGIT.b;
        for (var i = 0; i < f.length; i++)
            s += SHAPE_LOGIT.w[i] * (f[i] - SHAPE_LOGIT.mu[i]) / SHAPE_LOGIT.sd[i];
        return s;
    }

    /* ── the detector ────────────────────────────────────────────────── */

    function detectFeatures(dem, w, h, cellM, opts) {
        opts = opts || {};
        var maxCandidates = opts.maxCandidates || 24;
        if (!dem || w < 16 || h < 16 || !(cellM > 0) || !FINGERPRINT) return [];

        var relief = slrm(dem, w, h, cellM, 75);
        var smR = clamp(Math.round(6 / cellM), 1, 4);
        var reliefS = boxBlur(relief, w, h, smR);
        var sigma = robustSigma(reliefS, w, h);

        /* Noise-adaptive floors (metre constants from lib_tumul, raised
         * by the scene's own σ exactly as in the ADAF engine). */
        var peakFloor = Math.max(0.35, 2.2 * sigma);
        var ampFloor = Math.max(0.15, 1.2 * sigma);
        var cfFloor = Math.max(0.30, 1.2 * sigma);
        var ditchLvl = Math.max(0.25, 0.8 * sigma);

        var bins = FINGERPRINT.bins, nBins = bins.length - 1;
        var fine = cellM <= FINE_CELL_MAX;

        var margin = Math.min(Math.ceil(50 / cellM) + 2, Math.floor(Math.min(w, h) / 2) - 1);
        if (margin < 2) return [];

        /* Ditch-masked field (lib_tumul detect): deep negatives -> 0,
         * so a surrounding ring ditch cannot pose as mound relief. */
        var Sm = new Float32Array(w * h);
        for (var i0 = 0; i0 < w * h; i0++) {
            var v0 = reliefS[i0];
            Sm[i0] = isNum(v0) && v0 >= -ditchLvl ? v0 : 0;
        }

        /* Proposals: local maxima of the masked SLRM, ≥40 m apart. */
        var sepR = clamp(Math.round(20 / cellM), 1, 10);
        var proposals = [];
        for (var y = margin; y < h - margin; y++) {
            for (var x = margin; x < w - margin; x++) {
                var v = Sm[y * w + x];
                if (!isNum(v) || v < peakFloor) continue;
                var isMax = true;
                for (var dy = -sepR; dy <= sepR && isMax; dy++) {
                    var row = (y + dy) * w;
                    for (var dx = -sepR; dx <= sepR; dx++) {
                        if (!dx && !dy) continue;
                        if (Sm[row + x + dx] > v) { isMax = false; break; }
                    }
                }
                if (isMax) proposals.push({ x: x, y: y, v: v });
            }
        }
        proposals.sort(function (a, b) { return b.v - a.v; });

        var minSepCells = Math.max(2, 40 / cellM);
        var processed = [];
        var out = [];

        for (var pi = 0; pi < proposals.length && out.length < maxCandidates; pi++) {
            var p = proposals[pi];
            var dup = false;
            for (var qi = 0; qi < processed.length; qi++) {
                var ddx = p.x - processed[qi].x, ddy = p.y - processed[qi].y;
                if (ddx * ddx + ddy * ddy < minSepCells * minSepCells) { dup = true; break; }
            }
            if (dup) continue;
            processed.push({ x: p.x, y: p.y });

            /* Recentre on the local maximum (lib_tumul profile()). */
            var recR = clamp(Math.round(20 / cellM), 1, 12);
            var cx = p.x, cy = p.y, cv = Sm[p.y * w + p.x];
            for (var ry = Math.max(margin, p.y - recR); ry <= Math.min(h - margin - 1, p.y + recR); ry++) {
                for (var rx = Math.max(margin, p.x - recR); rx <= Math.min(w - margin - 1, p.x + recR); rx++) {
                    var vv = reliefS[ry * w + rx];
                    if (isNum(vv) && vv > cv) { cv = vv; cx = rx; cy = ry; }
                }
            }

            /* Radial profile. Fine grids (≤6 m cells) use the
             * fingerprint's 2 m bins 0–40 m exactly; coarser grids use a
             * scale-free relative profile around the half-max blob
             * radius (the 2 m bins would all sit inside one coarse cell
             * and the amplitude would collapse to ~0). */
            var ref, amp, cf, r50, rZero, mahal = NaN;
            if (fine) {
                var prof = [], profOk = true;
                for (var k = 0; k < nBins; k++) {
                    var rM = (bins[k] + bins[k + 1]) / 2;
                    var rm = ringMean(reliefS, w, h, cx, cy, rM, cellM, 24);
                    if (rm.ok < 12 || !isNum(rm.mean)) { profOk = false; break; }
                    prof.push(rm.mean);
                }
                if (!profOk) continue;
                ref = (prof[nBins - 3] + prof[nBins - 2] + prof[nBins - 1]) / 3;
                amp = prof[0] - ref;
                cf = (prof[0] + prof[1] + prof[2] + prof[3]) / 4 - ref;
                if (!(amp > 0)) continue;
                var profN = prof.map(function (pv) { return (pv - ref) / amp; });
                mahal = mahalOf(profN);
                if (mahal > FINGERPRINT.gate_T) continue;
                /* R50 / Rzero: radii where the profile crosses 0.5 / 0.1. */
                r50 = NaN; rZero = 40;
                for (var k2 = 1; k2 < nBins; k2++) {
                    if (!isNum(r50) && profN[k2] < 0.5) {
                        var rA = (bins[k2 - 1] + bins[k2]) / 2, rB = (bins[k2] + bins[k2 + 1]) / 2;
                        var t = (profN[k2 - 1] - 0.5) / Math.max(1e-9, profN[k2 - 1] - profN[k2]);
                        r50 = rA + (rB - rA) * clamp(t, 0, 1);
                    }
                    if (rZero === 40 && profN[k2] < 0.1) {
                        var rA3 = (bins[k2 - 1] + bins[k2]) / 2, rB3 = (bins[k2] + bins[k2 + 1]) / 2;
                        var t3 = (profN[k2 - 1] - 0.1) / Math.max(1e-9, profN[k2 - 1] - profN[k2]);
                        rZero = rA3 + (rB3 - rA3) * clamp(t3, 0, 1);
                    }
                }
            } else {
                /* Half-max blob -> R_half; relative rings around it. */
                var peakV = reliefS[cy * w + cx];
                if (!isNum(peakV) || !(peakV > 0)) continue;
                var halfLvl = peakV * 0.5;
                var bwH = clamp(Math.ceil(200 / cellM), 2, Math.floor(Math.min(w, h) / 2) - 1);
                if (bwH < 2) continue;
                var wwH = 2 * bwH + 1;
                var seenH = new Uint8Array(wwH * wwH);
                var stackH = [cy * w + cx];
                seenH[bwH * wwH + bwH] = 1;
                var areaHalf = 0;
                while (stackH.length) {
                    var idxH = stackH.pop();
                    areaHalf++;
                    var pxH = idxH % w, pyH = (idxH - pxH) / w;
                    var nbH = [idxH - 1, idxH + 1, idxH - w, idxH + w];
                    for (var niH = 0; niH < 4; niH++) {
                        var qH = nbH[niH];
                        var qxH = qH % w, qyH = (qH - qxH) / w;
                        if (Math.abs(qxH - pxH) + Math.abs(qyH - pyH) !== 1) continue;
                        if (qxH < cx - bwH || qxH > cx + bwH || qyH < cy - bwH || qyH > cy + bwH) continue;
                        var siH = (qyH - (cy - bwH)) * wwH + (qxH - (cx - bwH));
                        if (seenH[siH]) continue;
                        var vH = reliefS[qH];
                        if (!isNum(vH) || vH < halfLvl) continue;
                        seenH[siH] = 1;
                        stackH.push(qH);
                    }
                }
                if (areaHalf < 2) continue;
                var rHalf = Math.sqrt((areaHalf * cellM * cellM) / Math.PI);
                var frRel = [0.25, 0.75, 1.25, 1.75, 2.4];
                var rel = [], relOk = true;
                for (var fi = 0; fi < frRel.length; fi++) {
                    var rr = ringMean(reliefS, w, h, cx, cy,
                        Math.max(frRel[fi] * rHalf, cellM * 0.6), cellM, 24);
                    if (rr.ok < 10 || !isNum(rr.mean)) { relOk = false; break; }
                    rel.push(rr.mean);
                }
                if (!relOk) continue;
                ref = rel[4];
                amp = rel[0] - ref;
                cf = (rel[0] + rel[1]) / 2 - ref;
                /* Dome fall-off: a plateau or ridge keeps ~its full
                 * height at these rings; a Gaussian dome is at ~0.50
                 * (1.25·R_half) and ~0.21 (1.75·R_half) of amp, so the
                 * gates sit above the dome values with margin. */
                if (rel[2] - ref > 0.65 * amp || rel[3] - ref > 0.40 * amp) continue;
                r50 = rHalf;
                rZero = 2.1 * rHalf;
            }
            if (!(amp >= ampFloor) || !(cf >= cfFloor)) continue;
            if (!isNum(r50)) continue;   /* plateau/ridge: never falls to half */

            var winCells = clamp(Math.ceil(Math.max(50, 2.8 * r50) / cellM), 2,
                Math.floor(Math.min(w, h) / 2) - 1);
            if (winCells < 2) continue;
            var topo = blobTopology(reliefS, w, h, cx, cy, ref, amp, winCells);
            if (!topo.closed) continue;
            /* Quadrant balance of the half-amp blob: a dome fills all
             * four quadrants; a cliff-rim crescent (plateau edge,
             * scarp crest) leaves the inward quadrants empty. The
             * fine branch carries asym in its logistic instead. */
            if (!fine && topo.asym > 0.4) continue;

            /* Score. Fine grids (the logit’s calibration domain) use
             * the v4 shape logistic over measured features. Coarse
             * grids do NOT: amplitudes shrink with cell size, which
             * throws the trained weights far off their distribution
             * (a closed 3 m dome at 45 m cells scored ~0.002), so
             * coarse candidates rest on the morphometric gates above
             * and are ranked by amplitude in metres. */
            var tmpl = fine ? templateResponse(Sm, w, h, cx, cy, cellM, sigma)
                : { z: 0, scale: 0 };
            var score;
            if (fine) {
                var feats = [
                    Math.log10(Math.max(tmpl.z, 1)), tmpl.scale,
                    Math.min(mahal, 40), Math.min(amp, 6), cf,
                    topo.closed ? 1 : 0, topo.asym, topo.border
                ];
                score = 1 / (1 + Math.exp(-shapeLogit(feats)));
                if (score < 0.5) continue;
            } else {
                score = amp;
            }

            /* Diameter/footprint at the 0.25-amplitude contour. */
            var extCells = clamp(Math.ceil((2.2 * r50 + 15) / cellM), 3,
                Math.floor(Math.min(w, h) / 2) - 1);
            var fp = contourFootprint(reliefS, w, h, cx, cy, ref + 0.25 * amp,
                extCells, topo.areaCells);
            var diameterM;
            if (fp) diameterM = 2 * Math.sqrt((fp.areaCells * cellM * cellM) / Math.PI);
            else diameterM = 2 * rZero;
            if (!(diameterM >= 8) || diameterM > 400) continue;

            out.push({
                kind: 'tumulus', col: cx, row: cy,
                diameterM: diameterM, reliefM: cf, ringM: r50, mode: 'mound',
                score: score,
                footprintCells: fp ? fp.ring : null, footprintHoleCells: null,
                noiseSigma: sigma,
                tumulus: {
                    mahal: isNum(mahal) ? Math.round(mahal * 100) / 100 : null,
                    gate: fine ? FINGERPRINT.gate_T : null,
                    cf: Math.round(cf * 100) / 100,
                    amp: Math.round(amp * 100) / 100,
                    closed: topo.closed, asym: Math.round(topo.asym * 100) / 100,
                    border: Math.round(topo.border * 100) / 100,
                    zMf: fine ? Math.round(tmpl.z * 10) / 10 : null,
                    scale: fine ? tmpl.scale : null,
                    fine: fine
                }
            });
        }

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
        DetectLabTumulus: true,
        FINGERPRINT: FINGERPRINT,
        SHAPE_LOGIT: SHAPE_LOGIT,
        detectFeatures: detectFeatures,
        detectForPoint: detectForPoint,
        _mahalOf: mahalOf,
        _fpProfileAt: fpProfileAt,
        _templateResponse: templateResponse
    };

    root.DetectLabTumulus = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
