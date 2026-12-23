/* DetectLab — ADAF-style detection inside the LIDAR Scanner
 *
 * Browser-native adaptation of the ADAF workflow (Automatic Detection of
 * Archaeological Features, EarthObservation/adaf): a DEM is turned into the
 * Simple Local Relief Model (SLRM — the RVT visualisation ADAF feeds its
 * models), and the ADAF classes — barrow, ringfort, enclosure — are looked
 * for in that relief signal.
 *
 * This is deliberately NOT the official ADAF neural network: ADAF's HRNet /
 * Faster R-CNN weights are ~5 GB of PyTorch checkpoints (Zenodo) meant for
 * the Python desktop app, and they cannot run inside this PWA. The detector
 * here is a geometric one over the same SLRM signal and the same classes,
 * with ADAF-like post-processing (size windows, roundness-by-construction,
 * score ordering). Results are labelled "ADAF candidate" so nobody mistakes
 * them for the network's output; the paper is Čož et al. 2026,
 * doi:10.1016/j.jasrep.2026.105733.
 *
 * Detection thresholds adapt to the scene's own relief noise (robust σ of
 * the SLRM field), and every accepted candidate is segmented: the mound's
 * footprint is contoured at a low relief level and a bank/ditch band is
 * traced ray by ray, so downstream drawing outlines the feature itself
 * instead of a disc around its centre.
 *
 * Both DEMs, separately, then cross-checked: the detector runs once on the
 * World hillshade terrarium tiles and once on the Esri World Elevation LERC
 * tiles (the tile engine of js/terrain-tiles.js decodes both), and only
 * candidates both sources agree on are drawn. The zoom follows the scanner
 * radius slider, widening so the tile count stays computable; the reported
 * cell size tells the operator how coarse the evidence is.
 */
(function (root) {
    'use strict';

    var TILE_PX = 256;
    var MAX_DIM = 448;            /* working-grid cap, cells per side */
    var MAX_TILES_ACROSS = 7;
    var EARTH_C = 40075016.686;   /* metres, equatorial circumference */

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function isNum(v) { return typeof v === 'number' && isFinite(v); }

    /* ── NaN-aware box statistics over a Float32Array grid ──────────────── */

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

    /* Box blur that ignores NaN cells (returns NaN only where the whole
     * window is void). */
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

    /* The SLRM of RVT/ADAF: the DEM minus its local mean. `radiusM` is the
     * local-relief window in metres (converted with the cell size). */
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

    function circleSample(grid, w, h, cx, cy, rCells, samples) {
        var sum = 0, ok = 0, lo = Infinity, hi = -Infinity;
        for (var k = 0; k < samples; k++) {
            var a = (k / samples) * Math.PI * 2;
            var v = bilinear(grid, w, h, cx + Math.cos(a) * rCells, cy + Math.sin(a) * rCells);
            if (!isNum(v)) continue;
            sum += v; ok++;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        return { mean: ok ? sum / ok : NaN, ok: ok, range: ok ? hi - lo : NaN };
    }

    /* Ring sampling with angular consistency: a real bank or ditch stands
     * off the relief all the way around; noise on flat ground does not.
     * `pos`/`neg` are the shares of samples above/below zero. */
    function ringStats(grid, w, h, cx, cy, rCells, samples) {
        var sum = 0, ok = 0, pos = 0, neg = 0;
        for (var k = 0; k < samples; k++) {
            var a = (k / samples) * Math.PI * 2;
            var v = bilinear(grid, w, h, cx + Math.cos(a) * rCells, cy + Math.sin(a) * rCells);
            if (!isNum(v)) continue;
            sum += v; ok++;
            if (v > 0) pos++; else if (v < 0) neg++;
        }
        return {
            mean: ok ? sum / ok : NaN, ok: ok,
            pos: ok ? pos / ok : 0, neg: ok ? neg / ok : 0
        };
    }

    /* Robust relief-noise scale (MAD-based σ of the SLRM field). Detection
     * thresholds are floored at multiples of this, so a noisy mosaic DEM
     * raises the bar instead of producing candidates on flat ground — the
     * absolute thresholds were calibrated on LiDAR-grade relief, and these
     * DEMs (30 m-class, mosaicked) carry ~1 m of structured noise. */
    function robustSigma(grid, w, h) {
        var step = Math.max(1, Math.floor((w * h) / 20000));
        var vals = [];
        for (var i = 0; i < w * h; i += step) if (isNum(grid[i])) vals.push(grid[i]);
        if (vals.length < 32) return 0;
        vals.sort(function (a, b) { return a - b; });
        var med = vals[Math.floor(vals.length / 2)];
        var devs = vals.map(function (v) { return Math.abs(v - med); });
        devs.sort(function (a, b) { return a - b; });
        return 1.4826 * devs[Math.floor(devs.length / 2)];
    }

    /* ── segmentation: level-set contours of the relief field ────────────
     * Marching squares over the SLRM grid (values at cell centres,
     * crossings linearly interpolated, so boundaries sit between cells).
     * Segments are joined end to end — a shared edge's crossing is computed
     * identically from both neighbouring cells, so rounded endpoint keys
     * meet exactly — and open chains that run off the region of interest
     * are dropped. This is the semantic-segmentation step: instead of a
     * disc of the estimated diameter, the feature's own footprint (a
     * mound's ground, a ditch's band) is contoured from the relief. */

    var MS_PAIRS = {
        1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]], 6: [[0, 2]],
        7: [[0, 3]], 8: [[0, 3]], 9: [[0, 2]], 11: [[0, 1]], 12: [[3, 1]],
        13: [[2, 1]], 14: [[3, 2]]
    };
    function contourRings(grid, w, h, x0, y0, x1, y1, level) {
        var segs = [];
        function cross(ax, ay, av, bx, by, bv) {
            var t = bv === av ? 0.5 : clamp((level - av) / (bv - av), 0, 1);
            return [ax + (bx - ax) * t, ay + (by - ay) * t];
        }
        x0 = Math.max(0, x0); y0 = Math.max(0, y0);
        x1 = Math.min(w - 1, x1); y1 = Math.min(h - 1, y1);
        for (var y = y0; y < y1; y++) {
            for (var x = x0; x < x1; x++) {
                var tl = grid[y * w + x], tr = grid[y * w + x + 1];
                var br = grid[(y + 1) * w + x + 1], bl = grid[(y + 1) * w + x];
                if (!isNum(tl) || !isNum(tr) || !isNum(br) || !isNum(bl)) continue;
                var idx = (tl > level ? 8 : 0) | (tr > level ? 4 : 0) | (br > level ? 2 : 0) | (bl > level ? 1 : 0);
                if (idx === 0 || idx === 15) continue;
                var edges = [
                    (tl > level) !== (tr > level) ? cross(x, y, tl, x + 1, y, tr) : null,
                    (tr > level) !== (br > level) ? cross(x + 1, y, tr, x + 1, y + 1, br) : null,
                    (bl > level) !== (br > level) ? cross(x, y + 1, bl, x + 1, y + 1, br) : null,
                    (tl > level) !== (bl > level) ? cross(x, y, tl, x, y + 1, bl) : null
                ];
                var pairs;
                if (idx === 5 || idx === 10) {
                    var joined = (tl + tr + br + bl) / 4 > level;
                    pairs = (idx === 5) === joined ? [[0, 3], [1, 2]] : [[0, 1], [2, 3]];
                } else pairs = MS_PAIRS[idx];
                if (!pairs) continue;
                for (var pi = 0; pi < pairs.length; pi++) {
                    var a = edges[pairs[pi][0]], b = edges[pairs[pi][1]];
                    if (a && b) segs.push([a, b]);
                }
            }
        }
        function key(p) { return Math.round(p[0] * 4096) + ',' + Math.round(p[1] * 4096); }
        var byKey = new Map();
        segs.forEach(function (s, i) {
            [s[0], s[1]].forEach(function (p) {
                var k = key(p);
                if (!byKey.has(k)) byKey.set(k, []);
                byKey.get(k).push(i);
            });
        });
        var used = new Uint8Array(segs.length);
        var rings = [];
        for (var si = 0; si < segs.length; si++) {
            if (used[si]) continue;
            used[si] = 1;
            var ring = [segs[si][0], segs[si][1]];
            var closed = false;
            var guard = 0;
            while (guard++ <= segs.length + 1) {
                var head = ring[ring.length - 1];
                if (ring.length > 2 && key(head) === key(ring[0])) { ring.pop(); closed = true; break; }
                var cands = byKey.get(key(head)) || [];
                var nxt = -1;
                for (var ci = 0; ci < cands.length; ci++) if (!used[cands[ci]]) { nxt = cands[ci]; break; }
                if (nxt < 0) break;
                used[nxt] = 1;
                var s2 = segs[nxt];
                ring.push(key(s2[0]) === key(head) ? s2[1] : s2[0]);
            }
            if (!closed && ring.length > 2 && key(ring[ring.length - 1]) === key(ring[0])) {
                ring.pop(); closed = true;
            }
            if (closed && ring.length >= 4) rings.push(ring);
        }
        return rings;
    }

    function ringAreaAbs(ring) {
        var a = 0;
        for (var i = 0; i < ring.length; i++) {
            var p = ring[i], q = ring[(i + 1) % ring.length];
            a += p[0] * q[1] - q[0] * p[1];
        }
        return Math.abs(a) / 2;
    }

    function pointInRing(px, py, ring) {
        var inside = false;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
            if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    /* Douglas–Peucker on a closed ring (run open from the first point). */
    function simplifyClosed(ring, epsilon) {
        if (ring.length < 8) return ring;
        var pts = ring.concat([ring[0]]);
        var keep = new Uint8Array(pts.length);
        keep[0] = keep[pts.length - 1] = 1;
        var stack = [[0, pts.length - 1]];
        while (stack.length) {
            var span = stack.pop();
            var a = pts[span[0]], b = pts[span[1]];
            var dx = b[0] - a[0], dy = b[1] - a[1];
            var len = Math.hypot(dx, dy) || 1;
            var maxD = -1, maxI = -1;
            for (var i = span[0] + 1; i < span[1]; i++) {
                var d = Math.abs((pts[i][0] - a[0]) * dy - (pts[i][1] - a[1]) * dx) / len;
                if (d > maxD) { maxD = d; maxI = i; }
            }
            if (maxD > epsilon && maxI > 0) {
                keep[maxI] = 1;
                stack.push([span[0], maxI], [maxI, span[1]]);
            }
        }
        var out = [];
        for (var k = 0; k < pts.length - 1; k++) if (keep[k]) out.push(pts[k]);
        return out.length >= 4 ? out : ring;
    }

    /* Trace a bank/ditch band around a ring centre: on each ray from the
     * centre, find the strongest relief extremum in the expected direction
     * near the nominal radius (that is the feature's own centreline, which
     * may wander well away from a perfect circle), then walk outward and
     * inward along the ray to where the relief falls to half the extremum.
     * Returns { outer, inner, coverage } in cell coordinates, or null when
     * the band cannot be traced on most rays. */
    function traceRingBand(grid, w, h, cx, cy, rM, cellSizeM, mode) {
        var bank = mode === 'bank';
        var rCells = rM / cellSizeM;
        var STEPS = 72;
        var STEP = 0.75;                       /* radial sampling, cells */
        var lo = rCells * 0.55, hi = rCells * 1.45;
        var capCells = clamp(clamp(rM * 0.22, 6, 14) / cellSizeM, 1.5, 9);
        var centres = new Array(STEPS).fill(NaN);
        var extrema = new Array(STEPS).fill(NaN);
        var strong = 0;
        for (var k = 0; k < STEPS; k++) {
            var a = (k / STEPS) * Math.PI * 2;
            var ca = Math.cos(a), sa = Math.sin(a);
            var bestR = NaN, bestV = bank ? -Infinity : Infinity;
            for (var r = lo; r <= hi; r += STEP) {
                var v = bilinear(grid, w, h, cx + ca * r, cy + sa * r);
                if (!isNum(v)) continue;
                if (bank ? v > bestV : v < bestV) { bestV = v; bestR = r; }
            }
            if (isNum(bestR)) { centres[k] = bestR; extrema[k] = bestV; }
        }
        var found = centres.filter(isNum).length;
        if (found < STEPS * 0.7) return null;
        /* Fill missing rays from their nearest found neighbours, then take
         * a circular median so single-ray spikes cannot kink the band. */
        for (var m = 0; m < STEPS; m++) {
            if (isNum(centres[m])) continue;
            for (var d = 1; d < STEPS; d++) {
                var pa = centres[(m - d + STEPS) % STEPS], pb = centres[(m + d) % STEPS];
                if (isNum(pa) || isNum(pb)) {
                    centres[m] = isNum(pa) && isNum(pb) ? (pa + pb) / 2 : (isNum(pa) ? pa : pb);
                    extrema[m] = NaN;
                    break;
                }
            }
        }
        var smoothed = centres.slice();
        for (var s = 0; s < STEPS; s++) {
            var win = [];
            for (var e = -2; e <= 2; e++) win.push(centres[(s + e + STEPS) % STEPS]);
            win.sort(function (p, q) { return p - q; });
            smoothed[s] = win[2];
        }
        centres = smoothed;

        function edgeRadius(ca, sa, centreR, dir, halfLevel) {
            var edgeR = centreR, prevR = centreR;
            var prevV = bilinear(grid, w, h, cx + ca * centreR, cy + sa * centreR);
            for (var d = STEP; d <= capCells + STEP; d += STEP) {
                var rr = centreR + dir * d;
                var v = bilinear(grid, w, h, cx + ca * rr, cy + sa * rr);
                if (!isNum(v)) break;
                var inside = bank ? v >= halfLevel : v <= halfLevel;
                if (!inside) {
                    if (isNum(prevV) && v !== prevV) {
                        var t = clamp((halfLevel - prevV) / (v - prevV), 0, 1);
                        edgeR = prevR + (rr - prevR) * t;
                    } else edgeR = prevR;
                    return edgeR;
                }
                edgeR = rr; prevR = rr; prevV = v;
                if (d >= capCells) break;
            }
            return edgeR;
        }

        var outer = [], inner = [];
        for (var k2 = 0; k2 < STEPS; k2++) {
            var a2 = (k2 / STEPS) * Math.PI * 2;
            var ca2 = Math.cos(a2), sa2 = Math.sin(a2);
            var cR = centres[k2];
            var ex = extrema[k2];
            if (!isNum(ex)) {
                var nn = bilinear(grid, w, h, cx + ca2 * cR, cy + sa2 * cR);
                ex = isNum(nn) ? nn : (bank ? 1 : -1);
            }
            if (Math.abs(ex) >= 0.4) strong++;
            var halfLevel = ex * 0.5;
            var oR = edgeRadius(ca2, sa2, cR, 1, halfLevel);
            var iR = edgeRadius(ca2, sa2, cR, -1, halfLevel);
            if (iR >= oR) { iR = cR - STEP; oR = cR + STEP; }
            outer.push([cx + ca2 * oR, cy + sa2 * oR]);
            inner.push([cx + ca2 * iR, cy + sa2 * iR]);
        }
        return {
            outer: simplifyClosed(outer, 0.6),
            inner: simplifyClosed(inner, 0.6),
            coverage: strong / STEPS
        };
    }

    /* ── the detector (one DEM grid in, ADAF-class candidates out) ────── */

    function detectFeatures(dem, w, h, cellSizeM, opts) {
        opts = opts || {};
        var maxBarrows = opts.maxBarrows || 24;
        var maxRings = opts.maxRings || 20;
        if (!dem || w < 16 || h < 16 || !(cellSizeM > 0)) return [];

        var relief = slrm(dem, w, h, cellSizeM, 75);
        var smR = clamp(Math.round(6 / cellSizeM), 1, 4);
        var reliefS = boxBlur(relief, w, h, smR);       /* filled + smoothed */
        var demS = boxBlur(dem, w, h, smR);
        var pref = prefixSums(reliefS, w, h);

        /* Noise-adaptive floors. The absolute thresholds below were set for
         * LiDAR-grade relief, but these DEMs carry ~1 m of structured
         * mosaic/posting noise, so on flat noisy ground they fired on
         * nothing at all. Every floor is therefore also raised to a
         * multiple of the scene's own robust relief σ — the noisier the
         * DEM, the bigger a feature must be to be believed. On clean
         * relief σ ≈ 0 and the historical absolute floors apply unchanged. */
        var sigma = robustSigma(reliefS, w, h);
        var peakFloor = Math.max(0.9, Math.min(4.0, 3.5 * sigma));
        var promFloor = Math.max(1.0, Math.min(4.5, 3.8 * sigma));
        var ringFloor = Math.max(0.55, Math.min(2.6, 2.2 * sigma));
        var scoreFloor = Math.max(0.65, Math.min(3.2, 2.8 * sigma));
        /* The caps keep the detector alive in genuinely rough terrain
         * (where an uncapped multiple would silence it entirely); the
         * cross-source confirmation remains the outer guard there. */

        /* Candidates need their full feature neighbourhood inside the grid
         * (the widest ring looked for is 120 m in radius). */
        var margin = Math.min(Math.ceil(135 / cellSizeM) + 2, Math.floor(Math.min(w, h) / 2) - 1);
        if (margin < 2) return [];

        var out = [];

        /* Barrows: compact local-relief domes. */
        (function findBarrows() {
            var winR = clamp(Math.round(14 / cellSizeM), 1, 10);
            var peaks = [];
            for (var y = margin; y < h - margin; y++) {
                for (var x = margin; x < w - margin; x++) {
                    var v = reliefS[y * w + x];
                    if (!isNum(v) || v < peakFloor) continue;
                    var isMax = true;
                    for (var dy = -winR; dy <= winR && isMax; dy++) {
                        var row = (y + dy) * w;
                        for (var dx = -winR; dx <= winR; dx++) {
                            if (!dx && !dy) continue;
                            var nv = reliefS[row + x + dx];
                            if (isNum(nv) && nv > v) { isMax = false; break; }
                        }
                    }
                    if (isMax) peaks.push({ x: x, y: y, v: v });
                }
            }
            peaks.sort(function (a, b) { return b.v - a.v; });

            var minSepCells = Math.max(2, 24 / cellSizeM);
            var accepted = [];
            for (var pi = 0; pi < peaks.length && accepted.length < maxBarrows; pi++) {
                var p = peaks[pi];
                var dup = false;
                for (var ai = 0; ai < accepted.length; ai++) {
                    var dx = p.x - accepted[ai].x, dy = p.y - accepted[ai].y;
                    if (dx * dx + dy * dy < minSepCells * minSepCells) { dup = true; break; }
                }
                if (dup) continue;

                /* Equivalent diameter from the half-prominence footprint. */
                var bound = Math.ceil(95 / cellSizeM);
                var half = p.v * 0.5;
                var seen = new Uint8Array(w * h);
                var stack = [p.y * w + p.x];
                seen[p.y * w + p.x] = 1;
                var areaCells = 0, touched = false;
                var minX = p.x, maxX = p.x, minY = p.y, maxY = p.y;
                while (stack.length) {
                    var idx = stack.pop();
                    areaCells++;
                    var cx = idx % w, cy = (idx - cx) / w;
                    if (cx < minX) minX = cx; else if (cx > maxX) maxX = cx;
                    if (cy < minY) minY = cy; else if (cy > maxY) maxY = cy;
                    if (Math.abs(cx - p.x) >= bound || Math.abs(cy - p.y) >= bound) touched = true;
                    var nb = [idx - 1, idx + 1, idx - w, idx + w];
                    for (var ni = 0; ni < 4; ni++) {
                        var q = nb[ni];
                        if (q < 0 || q >= w * h || seen[q]) continue;
                        var qx = q % w, qy = (q - qx) / w;
                        if (Math.abs(qx - cx) + Math.abs(qy - cy) !== 1) continue;
                        if (!isNum(reliefS[q]) || reliefS[q] <= half) continue;
                        seen[q] = 1;
                        stack.push(q);
                    }
                }
                if (touched) continue;
                var diameterM = 2 * Math.sqrt((areaCells * cellSizeM * cellSizeM) / Math.PI);
                if (diameterM < 8 || diameterM > 95) continue;
                /* A barrow is a compact dome: an elongated footprint is a
                 * ridge, a ditch bank edge or a terrace lip, not a mound. */
                var bwCells = Math.max(1, maxX - minX + 1), bhCells = Math.max(1, maxY - minY + 1);
                if (Math.max(bwCells, bhCells) / Math.min(bwCells, bhCells) > 2.3) continue;

                /* Prominence against the ground just outside the mound. */
                var annR = (diameterM / 2 + Math.max(10, diameterM * 0.35)) / cellSizeM;
                var ann = circleSample(demS, w, h, p.x, p.y, annR, 16);
                var centre = demS[p.y * w + p.x];
                if (!isNum(ann.mean) || !isNum(centre)) continue;
                var prominence = centre - ann.mean;
                if (prominence < promFloor) continue;
                /* A hillside shoulder has a wild annulus; a mound does not. */
                if (isNum(ann.range) && ann.range > Math.max(10, prominence * 5.5)) continue;

                /* Radial fall-off: strong part-way up the mound, back near
                 * the ordinary relief just outside it. A broad plateau or
                 * a noise dome keeps its height at the outer ring. */
                var inStats = ringStats(reliefS, w, h, p.x, p.y, Math.max(1.5, (diameterM * 0.25) / cellSizeM), 24);
                var outStats = ringStats(reliefS, w, h, p.x, p.y, Math.max(2, (diameterM * 0.8) / cellSizeM), 24);
                if (!isNum(inStats.mean) || !isNum(outStats.mean)) continue;
                if (inStats.mean < 0.38 * p.v) continue;
                if (outStats.mean > 0.45 * p.v) continue;

                /* Segmentation: contour the mound's own footprint at a low
                 * relief level (near its ground line), not a disc. */
                var footprintCells = null;
                (function contourMound() {
                    var level = p.v * 0.3;
                    var ext = Math.ceil((diameterM * 1.05) / cellSizeM) + 4;
                    var rings = contourRings(reliefS, w, h,
                        p.x - ext, p.y - ext, p.x + ext, p.y + ext, level);
                    var best = null, bestArea = 0;
                    for (var ri2 = 0; ri2 < rings.length; ri2++) {
                        if (!pointInRing(p.x, p.y, rings[ri2])) continue;
                        var a2 = ringAreaAbs(rings[ri2]);
                        if (a2 > bestArea) { bestArea = a2; best = rings[ri2]; }
                    }
                    if (!best) return;
                    if (bestArea < areaCells * 0.45 || bestArea > areaCells * 4.5) return;
                    footprintCells = simplifyClosed(best, 0.75);
                }());

                accepted.push({ x: p.x, y: p.y });
                out.push({
                    kind: 'barrow', col: p.x, row: p.y,
                    diameterM: diameterM, reliefM: prominence,
                    ringM: 0, mode: 'mound', score: prominence,
                    footprintCells: footprintCells, footprintHoleCells: null,
                    noiseSigma: sigma
                });
            }
        }());

        /* Ringforts / enclosures: a raised bank ring (or a ditched ring)
         * standing off the relief inside and outside it. */
        (function findRings() {
            var radiiM = [16, 22, 30, 42, 60, 85, 120].filter(function (r) {
                return r / cellSizeM >= 1.7;
            });
            if (!radiiM.length) return;
            var SAMPLES = 16;
            var bankScore = new Float32Array(w * h).fill(-Infinity);
            var bankR = new Float32Array(w * h);
            var ditchScore = new Float32Array(w * h).fill(-Infinity);
            var ditchR = new Float32Array(w * h);

            for (var y = margin; y < h - margin; y++) {
                for (var x = margin; x < w - margin; x++) {
                    for (var ri = 0; ri < radiiM.length; ri++) {
                        var rCells = radiiM[ri] / cellSizeM;
                        var ring = circleSample(reliefS, w, h, x, y, rCells, SAMPLES);
                        if (ring.ok < SAMPLES * 0.75 || !isNum(ring.mean)) continue;
                        var inner = boxMean(pref, x, y, rCells * 0.55);
                        var outer = boxMean(pref, x, y, rCells * 1.55);
                        if (!isNum(inner) || !isNum(outer)) continue;
                        var idx = y * w + x;
                        var bank = ring.mean - 0.5 * (inner + outer);
                        if (ring.mean >= ringFloor && bank > bankScore[idx]) {
                            bankScore[idx] = bank; bankR[idx] = radiiM[ri];
                        }
                        var ditch = (-ring.mean) - 0.5 * ((-inner) + (-outer));
                        if (ring.mean <= -ringFloor && ditch > ditchScore[idx]) {
                            ditchScore[idx] = ditch; ditchR[idx] = radiiM[ri];
                        }
                    }
                }
            }

            var found = [];
            function harvest(score, rGrid, mode) {
                for (var y = margin; y < h - margin; y++) {
                    for (var x = margin; x < w - margin; x++) {
                        var v = score[y * w + x];
                        if (!isFinite(v) || v < scoreFloor) continue;
                        var isMax = true;
                        for (var dy = -1; dy <= 1 && isMax; dy++)
                            for (var dx = -1; dx <= 1; dx++) {
                                if (!dx && !dy) continue;
                                if (score[(y + dy) * w + x + dx] > v) { isMax = false; break; }
                            }
                        if (isMax) found.push({ x: x, y: y, score: v, rM: rGrid[y * w + x], mode: mode });
                    }
                }
            }
            harvest(bankScore, bankR, 'bank');
            harvest(ditchScore, ditchR, 'ditch');
            found.sort(function (a, b) { return b.score - a.score; });

            var acceptedRings = [];
            for (var fi = 0; fi < found.length && acceptedRings.length < maxRings; fi++) {
                var f = found[fi];
                var suppressed = false;
                for (var gi = 0; gi < acceptedRings.length; gi++) {
                    var g = acceptedRings[gi];
                    var sep = Math.hypot(f.x - g.x, f.y - g.y) * cellSizeM;
                    if (sep < 0.8 * Math.max(f.rM, g.rM)) { suppressed = true; break; }
                }
                if (suppressed) continue;

                /* Angular consistency: a real bank/ditch stands off the
                 * relief most of the way around. On flat noisy ground a
                 * chance ring mean is carried by a few sectors only. */
                var cs = ringStats(reliefS, w, h, f.x, f.y, f.rM / cellSizeM, 36);
                if (f.mode === 'bank') {
                    if (cs.pos < 0.62 || !(cs.mean >= ringFloor)) continue;
                } else {
                    if (cs.neg < 0.62 || !(cs.mean <= -ringFloor)) continue;
                }

                /* Segmentation: trace the band itself — outer and inner
                 * edges of the bank/ditch as it actually runs. */
                var band = traceRingBand(reliefS, w, h, f.x, f.y, f.rM, cellSizeM, f.mode);
                if (band && band.coverage < 0.55) continue;

                acceptedRings.push(f);
                var diameter = 2 * f.rM;
                out.push({
                    kind: diameter < 70 ? 'ringfort' : 'enclosure',
                    col: f.x, row: f.y, diameterM: diameter,
                    reliefM: f.score, ringM: f.rM, mode: f.mode, score: f.score,
                    footprintCells: band ? band.outer : null,
                    footprintHoleCells: band ? band.inner : null,
                    noiseSigma: sigma
                });
            }
        }());

        return out;
    }

    /* ── cross-source confirmation ──────────────────────────────────────── */

    function distM(a, b) {
        var latRad = (a.lat + b.lat) / 2 * Math.PI / 180;
        var dx = (b.lng - a.lng) * 111320 * Math.cos(latRad);
        var dy = (b.lat - a.lat) * 111320;
        return Math.hypot(dx, dy);
    }

    function compatible(a, b) {
        var aRing = a.kind === 'ringfort' || a.kind === 'enclosure';
        var bRing = b.kind === 'ringfort' || b.kind === 'enclosure';
        if (a.kind === 'barrow' && b.kind === 'barrow') return true;
        if (aRing && bRing) {
            var ratio = Math.max(a.diameterM, b.diameterM) / Math.max(1, Math.min(a.diameterM, b.diameterM));
            return ratio <= 2.2;
        }
        return false;
    }

    function confirmCandidates(listA, listB) {
        var pairs = [];
        (listA || []).forEach(function (a, ai) {
            (listB || []).forEach(function (b, bi) {
                if (!compatible(a, b)) return;
                var tol = Math.max(60, 0.6 * Math.max(a.diameterM || 0, b.diameterM || 0));
                var d = distM(a, b);
                if (d <= tol) pairs.push({ d: d, ai: ai, bi: bi, a: a, b: b });
            });
        });
        pairs.sort(function (p, q) { return p.d - q.d; });
        var usedA = new Set(), usedB = new Set(), out = [];
        pairs.forEach(function (p) {
            if (usedA.has(p.ai) || usedB.has(p.bi)) return;
            usedA.add(p.ai); usedB.add(p.bi);
            var diameterM = ((p.a.diameterM || 0) + (p.b.diameterM || 0)) / 2;
            var kind;
            if (p.a.kind === 'barrow' && p.b.kind === 'barrow') kind = 'barrow';
            else kind = diameterM < 70 ? 'ringfort' : 'enclosure';
            var lat = (p.a.lat + p.b.lat) / 2;
            var lng = (p.a.lng + p.b.lng) / 2;
            /* Carry one source's segmented footprint (the stronger
             * detection's), translated onto the confirmed midpoint so the
             * outline sits on the reported centre. */
            var chosen = (p.a.footprint && p.a.footprint.length >= 4) ? p.a :
                (p.b.footprint && p.b.footprint.length >= 4) ? p.b : null;
            var footprint = null, footprintHoles = null;
            if (chosen) {
                var dLat = lat - chosen.lat, dLng = lng - chosen.lng;
                var shift = function (ring) {
                    return ring.map(function (pt) { return [pt[0] + dLat, pt[1] + dLng]; });
                };
                footprint = shift(chosen.footprint);
                footprintHoles = (chosen.footprintHoles && chosen.footprintHoles.length)
                    ? chosen.footprintHoles.map(shift) : null;
            }
            out.push({
                lat: lat,
                lng: lng,
                kind: kind,
                diameterM: diameterM,
                reliefM: ((p.a.reliefM || 0) + (p.b.reliefM || 0)) / 2,
                score: Math.min(p.a.score || 0, p.b.score || 0),
                matchDistM: p.d,
                mode: p.a.mode,
                footprint: footprint,
                footprintHoles: footprintHoles,
                a: p.a, b: p.b
            });
        });
        out.sort(function (x, y) { return y.score - x.score; });
        return out;
    }

    /* ── tile geography ─────────────────────────────────────────────────── */

    function zoomForRadius(radiusM, lat) {
        var cosLat = Math.max(Math.cos(clamp(lat, -85, 85) * Math.PI / 180), 0.05);
        for (var z = 16; z >= 9; z--) {
            var tileM = EARTH_C * cosLat / Math.pow(2, z);
            var across = Math.ceil((2 * radiusM) / tileM) + 1;
            if (across <= MAX_TILES_ACROSS) return z;
        }
        return 9;
    }

    function tileGroundM(z, lat) {
        var cosLat = Math.max(Math.cos(clamp(lat, -85, 85) * Math.PI / 180), 0.05);
        return EARTH_C * cosLat / Math.pow(2, z);
    }

    function project(lat, lng, z) {
        var n = Math.pow(2, z);
        var latRad = clamp(lat, -85.0511, 85.0511) * Math.PI / 180;
        return {
            x: Math.floor(((lng + 180) / 360) * n),
            y: Math.floor(((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n),
            n: n
        };
    }

    function latLngFromPixel(px, py, z) {
        var n = Math.pow(2, z);
        return {
            lng: (px / (TILE_PX * n)) * 360 - 180,
            lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / (TILE_PX * n)))) * 180 / Math.PI
        };
    }

    function tileRange(lat, lng, radiusM, z) {
        var cosLat = Math.max(Math.cos(clamp(lat, -85, 85) * Math.PI / 180), 0.05);
        var dLat = radiusM / 110574;
        var dLng = radiusM / (111320 * cosLat);
        var nw = project(lat + dLat, lng - dLng, z);
        var se = project(lat - dLat, lng + dLng, z);
        var n = nw.n;
        var x0 = clamp(Math.min(nw.x, se.x), 0, n - 1), x1 = clamp(Math.max(nw.x, se.x), 0, n - 1);
        var y0 = clamp(Math.min(nw.y, se.y), 0, n - 1), y1 = clamp(Math.max(nw.y, se.y), 0, n - 1);
        return { x0: x0, x1: x1, y0: y0, y1: y1, z: z };
    }

    /* ── one DEM source: tiles → grid → SLRM detection → lat/lng ───────── */

    function fetchSourceGrid(sourceId, def, lat, lng, radiusM, env) {
        var elevation = env.elevation;
        var z = zoomForRadius(radiusM, lat);
        var range = tileRange(lat, lng, radiusM, z);
        var tilesX = range.x1 - range.x0 + 1;
        var tilesY = range.y1 - range.y0 + 1;
        var wF = tilesX * TILE_PX, hF = tilesY * TILE_PX;

        var jobs = [];
        for (var ty = range.y0; ty <= range.y1; ty++) {
            for (var tx = range.x0; tx <= range.x1; tx++) {
                (function (tx, ty) {
                    jobs.push(Promise.resolve()
                        .then(function () { return elevation(def, { x: tx, y: ty, z: z }); })
                        .then(function (tile) { return { tx: tx, ty: ty, tile: tile }; })
                        .catch(function () { return { tx: tx, ty: ty, tile: null }; }));
                })(tx, ty);
            }
        }

        return Promise.all(jobs).then(function (results) {
            var full = new Float32Array(wF * hF).fill(NaN);
            var okTiles = 0;
            results.forEach(function (r) {
                if (!r.tile || r.tile.length !== TILE_PX * TILE_PX) return;
                okTiles++;
                var ox = (r.tx - range.x0) * TILE_PX;
                var oy = (r.ty - range.y0) * TILE_PX;
                for (var yy = 0; yy < TILE_PX; yy++)
                    full.set(r.tile.subarray(yy * TILE_PX, yy * TILE_PX + TILE_PX), (oy + yy) * wF + ox);
            });

            var stride = Math.max(1, Math.ceil(Math.max(wF, hF) / MAX_DIM));
            var w = Math.ceil(wF / stride), h = Math.ceil(hF / stride);
            var grid = new Float32Array(w * h);
            var valid = 0;
            for (var gy = 0; gy < h; gy++) {
                for (var gx = 0; gx < w; gx++) {
                    var v = full[Math.min(gy * stride, hF - 1) * wF + Math.min(gx * stride, wF - 1)];
                    grid[gy * w + gx] = v;
                    if (isNum(v)) valid++;
                }
            }
            var cellM = (tileGroundM(z, lat) / TILE_PX) * stride;
            var found = detectFeatures(grid, w, h, cellM, {});
            var centre = { lat: lat, lng: lng };
            /* Segmented footprint cells -> [lat, lng] rings on the same
             * pixel geography as the candidate centre. */
            function cellsToLatLng(ring) {
                if (!ring || ring.length < 4) return null;
                return ring.map(function (pt) {
                    var ll2 = latLngFromPixel(range.x0 * TILE_PX + pt[0] * stride,
                        range.y0 * TILE_PX + pt[1] * stride, z);
                    return [ll2.lat, ll2.lng];
                });
            }
            var candidates = [];
            found.forEach(function (f) {
                var px = range.x0 * TILE_PX + f.col * stride;
                var py = range.y0 * TILE_PX + f.row * stride;
                var ll = latLngFromPixel(px, py, z);
                if (distM(centre, ll) > radiusM * 1.05) return;
                var footprint = cellsToLatLng(f.footprintCells);
                var hole = cellsToLatLng(f.footprintHoleCells);
                candidates.push({
                    source: sourceId, kind: f.kind, lat: ll.lat, lng: ll.lng,
                    diameterM: f.diameterM, reliefM: f.reliefM, ringM: f.ringM,
                    mode: f.mode, score: f.score,
                    footprint: footprint,
                    footprintHoles: hole ? [hole] : null,
                    noiseSigma: f.noiseSigma
                });
            });

            return {
                source: sourceId, def: def, z: z, cellM: cellM,
                tilesX: tilesX, tilesY: tilesY, tilesOk: okTiles,
                tilesFailed: tilesX * tilesY - okTiles,
                width: w, height: h,
                validFraction: grid.length ? valid / grid.length : 0,
                candidates: candidates,
                attribution: (def && def.attribution) || ''
            };
        });
    }

    /* Full ADAF-style scan: both DEMs separately, confirmed candidates back. */
    function detectForPoint(lat, lng, radiusM, env) {
        env = env || {};
        var rootRef = env.root || root;
        var tilesApi = env.tilesApi || rootRef.DLTerrainTiles;
        var elevation = env.elevation || (tilesApi && tilesApi.elevation);
        var sources = null;
        if (env.sources) sources = typeof env.sources === 'function' ? env.sources() : env.sources;
        else if (rootRef.terrainRasterSources) sources = rootRef.terrainRasterSources();
        if (!elevation) return Promise.reject(new Error('DEM tile engine unavailable'));
        if (!sources || !sources.mapterhorn || !sources.esri)
            return Promise.reject(new Error('World hillshade / Esri DEM sources unavailable'));
        var runEnv = { elevation: elevation };

        var bySource = {};
        var chain = Promise.resolve();
        ['mapterhorn', 'esri'].forEach(function (id) {
            chain = chain.then(function () {
                if (typeof env.onStatus === 'function') env.onStatus(id);
                var tick = function () { return new Promise(function (res) { setTimeout(res, 0); }); };
                return tick()
                    .then(function () { return fetchSourceGrid(id, sources[id], lat, lng, radiusM, runEnv); })
                    .then(function (res) { bySource[id] = res; })
                    .catch(function (err) {
                        bySource[id] = { source: id, error: String(err && err.message || err), candidates: [] };
                    });
            });
        });

        return chain.then(function () {
            var a = bySource.mapterhorn, b = bySource.esri;
            var confirmed = [];
            if (a && !a.error && b && !b.error)
                confirmed = confirmCandidates(a.candidates, b.candidates);
            return {
                confirmed: confirmed,
                bySource: bySource,
                radiusM: radiusM,
                centre: { lat: lat, lng: lng },
                attributions: [a && a.attribution, b && b.attribution].filter(Boolean)
            };
        });
    }

    /* ── shared DEM fetch for the scanner's other engines ─────────────
     * fetchGrid is the fetch/stitch/downsample half of fetchSourceGrid,
     * split out so the Tumulus / Prospector / Vilbig engines
     * (js/lidar-scanner-tumulus.js, js/lidar-scanner-prospector.js,
     * js/lidar-scanner-vilbig.js) run their own detectFeatures(dem, w, h,
     * cellM) over exactly the same grids. fetchSourceGrid above is left
     * untouched; candidatesFromFound mirrors its candidate-mapping loop,
     * and detectDual mirrors detectForPoint with a generic confirmation. */

    function fetchGrid(sourceId, def, lat, lng, radiusM, env) {
        var elevation = env.elevation;
        var z = zoomForRadius(radiusM, lat);
        var range = tileRange(lat, lng, radiusM, z);
        var tilesX = range.x1 - range.x0 + 1;
        var tilesY = range.y1 - range.y0 + 1;
        var wF = tilesX * TILE_PX, hF = tilesY * TILE_PX;

        var jobs = [];
        for (var ty = range.y0; ty <= range.y1; ty++) {
            for (var tx = range.x0; tx <= range.x1; tx++) {
                (function (tx, ty) {
                    jobs.push(Promise.resolve()
                        .then(function () { return elevation(def, { x: tx, y: ty, z: z }); })
                        .then(function (tile) { return { tx: tx, ty: ty, tile: tile }; })
                        .catch(function () { return { tx: tx, ty: ty, tile: null }; }));
                })(tx, ty);
            }
        }

        return Promise.all(jobs).then(function (results) {
            var full = new Float32Array(wF * hF).fill(NaN);
            var okTiles = 0;
            results.forEach(function (r) {
                if (!r.tile || r.tile.length !== TILE_PX * TILE_PX) return;
                okTiles++;
                var ox = (r.tx - range.x0) * TILE_PX;
                var oy = (r.ty - range.y0) * TILE_PX;
                for (var yy = 0; yy < TILE_PX; yy++)
                    full.set(r.tile.subarray(yy * TILE_PX, yy * TILE_PX + TILE_PX), (oy + yy) * wF + ox);
            });

            var stride = Math.max(1, Math.ceil(Math.max(wF, hF) / MAX_DIM));
            var w = Math.ceil(wF / stride), h = Math.ceil(hF / stride);
            var grid = new Float32Array(w * h);
            var valid = 0;
            for (var gy = 0; gy < h; gy++) {
                for (var gx = 0; gx < w; gx++) {
                    var v = full[Math.min(gy * stride, hF - 1) * wF + Math.min(gx * stride, wF - 1)];
                    grid[gy * w + gx] = v;
                    if (isNum(v)) valid++;
                }
            }
            var cellM = (tileGroundM(z, lat) / TILE_PX) * stride;
            var gr = {
                source: sourceId, def: def, z: z, cellM: cellM, stride: stride,
                range: range, tilesX: tilesX, tilesY: tilesY, tilesOk: okTiles,
                tilesFailed: tilesX * tilesY - okTiles,
                width: w, height: h,
                validFraction: grid.length ? valid / grid.length : 0,
                grid: grid,
                attribution: (def && def.attribution) || ''
            };
            gr.toLatLng = function (col, row) {
                return latLngFromPixel(range.x0 * TILE_PX + col * stride,
                    range.y0 * TILE_PX + row * stride, z);
            };
            gr.ringToLatLng = function (ring) {
                if (!ring || ring.length < 4) return null;
                return ring.map(function (pt) {
                    var ll = gr.toLatLng(pt[0], pt[1]);
                    return [ll.lat, ll.lng];
                });
            };
            return gr;
        });
    }

    /* detectFeatures() rows ({col,row,kind,diameterM,reliefM,score,
     * footprintCells,...}) -> lat/lng candidates on a fetched grid.
     * Engine extras pass through untouched (source is reset per grid). */
    function candidatesFromFound(gr, found, centre, radiusM) {
        var out = [];
        (found || []).forEach(function (f) {
            var ll = gr.toLatLng(f.col, f.row);
            if (distM(centre, ll) > radiusM * 1.05) return;
            var cand = {
                source: gr.source, kind: f.kind, lat: ll.lat, lng: ll.lng,
                diameterM: f.diameterM, reliefM: f.reliefM, ringM: f.ringM,
                mode: f.mode, score: f.score,
                footprint: gr.ringToLatLng(f.footprintCells),
                footprintHoles: null,
                noiseSigma: f.noiseSigma
            };
            var hole = gr.ringToLatLng(f.footprintHoleCells);
            if (hole) cand.footprintHoles = [hole];
            Object.keys(f).forEach(function (k) {
                if (!(k in cand) && k !== 'col' && k !== 'row' &&
                    k !== 'footprintCells' && k !== 'footprintHoleCells') cand[k] = f[k];
            });
            cand.source = gr.source;
            out.push(cand);
        });
        return out;
    }

    /* Engine-agnostic cross-source confirmation (the other engines):
     * same kind on both DEMs, centres within tolerance, diameters
     * within a 2.2 ratio; midpoint centre, stronger footprint kept. */
    function confirmGeneric(listA, listB) {
        var pairs = [];
        (listA || []).forEach(function (a, ai) {
            (listB || []).forEach(function (b, bi) {
                if (!a.kind || a.kind !== b.kind) return;
                var da = a.diameterM || 0, db = b.diameterM || 0;
                if (da > 0 && db > 0 && Math.max(da, db) / Math.min(da, db) > 2.2) return;
                var tol = Math.max(60, 0.6 * Math.max(da, db));
                var d = distM(a, b);
                if (d <= tol) pairs.push({ d: d, ai: ai, bi: bi, a: a, b: b });
            });
        });
        pairs.sort(function (p, q) { return p.d - q.d; });
        var usedA = new Set(), usedB = new Set(), out = [];
        pairs.forEach(function (p) {
            if (usedA.has(p.ai) || usedB.has(p.bi)) return;
            usedA.add(p.ai); usedB.add(p.bi);
            var lat = (p.a.lat + p.b.lat) / 2;
            var lng = (p.a.lng + p.b.lng) / 2;
            var chosen = (p.a.footprint && p.a.footprint.length >= 4) ? p.a :
                (p.b.footprint && p.b.footprint.length >= 4) ? p.b : null;
            var footprint = null, footprintHoles = null;
            if (chosen) {
                var dLat = lat - chosen.lat, dLng = lng - chosen.lng;
                var shift = function (ring) {
                    return ring.map(function (pt) { return [pt[0] + dLat, pt[1] + dLng]; });
                };
                footprint = shift(chosen.footprint);
                footprintHoles = (chosen.footprintHoles && chosen.footprintHoles.length)
                    ? chosen.footprintHoles.map(shift) : null;
            }
            var merged = {
                lat: lat, lng: lng, kind: p.a.kind,
                diameterM: ((p.a.diameterM || 0) + (p.b.diameterM || 0)) / 2,
                reliefM: ((p.a.reliefM || 0) + (p.b.reliefM || 0)) / 2,
                ringM: ((p.a.ringM || 0) + (p.b.ringM || 0)) / 2,
                score: Math.min(p.a.score || 0, p.b.score || 0),
                matchDistM: p.d,
                mode: p.a.mode,
                footprint: footprint, footprintHoles: footprintHoles,
                noiseSigma: p.a.noiseSigma,
                a: p.a, b: p.b
            };
            /* Engine extras (channel scores, gates): the stronger side's. */
            var strong = (p.a.score || 0) >= (p.b.score || 0) ? p.a : p.b;
            Object.keys(strong).forEach(function (k) {
                if (!(k in merged)) merged[k] = strong[k];
            });
            merged.a = p.a;
            merged.b = p.b;
            out.push(merged);
        });
        out.sort(function (x, y) { return y.score - x.score; });
        return out;
    }

    /* Dual-source scan for another engine's detectFeatures(dem, w, h,
     * cellM, opts): same sources/status contract as detectForPoint,
     * generic confirmation. Used by the Tumulus / Prospector / Vilbig
     * engines through DetectLabAdaf.detectDual. */
    function detectDual(detectFeaturesFn, lat, lng, radiusM, env) {
        env = env || {};
        var rootRef = env.root || root;
        var tilesApi = env.tilesApi || rootRef.DLTerrainTiles;
        var elevation = env.elevation || (tilesApi && tilesApi.elevation);
        var sources = null;
        if (env.sources) sources = typeof env.sources === 'function' ? env.sources() : env.sources;
        else if (rootRef.terrainRasterSources) sources = rootRef.terrainRasterSources();
        if (!elevation) return Promise.reject(new Error('DEM tile engine unavailable'));
        if (!sources || !sources.mapterhorn || !sources.esri)
            return Promise.reject(new Error('World hillshade / Esri DEM sources unavailable'));
        var runEnv = { elevation: elevation };
        var centre = { lat: lat, lng: lng };
        var bySource = {};
        var chain = Promise.resolve();
        ['mapterhorn', 'esri'].forEach(function (id) {
            chain = chain.then(function () {
                if (typeof env.onStatus === 'function') env.onStatus(id);
                var tick = function () { return new Promise(function (res) { setTimeout(res, 0); }); };
                return tick()
                    .then(function () { return fetchGrid(id, sources[id], lat, lng, radiusM, runEnv); })
                    .then(function (gr) {
                        var found = detectFeaturesFn(gr.grid, gr.width, gr.height, gr.cellM, {});
                        bySource[id] = {
                            source: id, def: gr.def, z: gr.z, cellM: gr.cellM,
                            tilesX: gr.tilesX, tilesY: gr.tilesY,
                            tilesOk: gr.tilesOk, tilesFailed: gr.tilesFailed,
                            width: gr.width, height: gr.height,
                            validFraction: gr.validFraction,
                            candidates: candidatesFromFound(gr, found, centre, radiusM),
                            attribution: gr.attribution
                        };
                    })
                    .catch(function (err) {
                        bySource[id] = { source: id, error: String(err && err.message || err), candidates: [] };
                    });
            });
        });
        return chain.then(function () {
            var a = bySource.mapterhorn, b = bySource.esri;
            var confirmed = [];
            if (a && !a.error && b && !b.error)
                confirmed = confirmGeneric(a.candidates, b.candidates);
            return {
                confirmed: confirmed,
                bySource: bySource,
                radiusM: radiusM,
                centre: centre,
                attributions: [a && a.attribution, b && b.attribution].filter(Boolean)
            };
        });
    }

    var api = {
        DetectLabAdaf: true,
        ADAF_DOI: '10.1016/j.jasrep.2026.105733',
        SOURCE_IDS: ['mapterhorn', 'esri'],
        boxBlur: boxBlur,
        slrm: slrm,
        detectFeatures: detectFeatures,
        confirmCandidates: confirmCandidates,
        zoomForRadius: zoomForRadius,
        tileGroundM: tileGroundM,
        tileRange: tileRange,
        latLngFromPixel: latLngFromPixel,
        detectForPoint: detectForPoint,
        fetchGrid: fetchGrid,
        candidatesFromFound: candidatesFromFound,
        confirmGeneric: confirmGeneric,
        detectDual: detectDual,
        _prefixSums: prefixSums,
        _boxMean: boxMean,
        _bilinear: bilinear,
        _robustSigma: robustSigma,
        _ringStats: ringStats,
        _contourRings: contourRings,
        _traceRingBand: traceRingBand
    };

    root.DetectLabAdaf = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
