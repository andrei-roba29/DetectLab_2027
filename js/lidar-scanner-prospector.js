/* DetectLab — Prospector-style detection inside the LIDAR Scanner
 *
 * Browser adaptation of the Prospector detector stack
 * (dried-cypress/lidar-prospector — "Prospector", GPL-3.0): a
 * transparent multi-channel terrain-pattern detector over a numeric
 * DTM. The channels ported here follow the repository's published
 * design ("Detection model" in its README):
 *   · multi-scale local relief (SLRM at 75 m and 200 m windows) with a
 *     robust z-score anomaly field;
 *   · cross-scale persistence — the minimum of the two scales'
 *     z-scores, so a single extreme scale cannot win alone;
 *   · annular/ring response (bank and ditch) for enclosures, hillforts
 *     and barrows, with angular-consistency verification;
 *   · ridge/valley response from the smoothed DEM's Hessian;
 *   · linear coherence from the gradient structure tensor (banks,
 *     ditches, scarps, hollow ways);
 *   · morphology scoring of the resulting candidates (compact dome ->
 *     mound/platform; closed large ring -> hillfort; smaller closed
 *     ring -> enclosure; elongated coherent line -> linear earthwork).
 *
 * Deliberate differences (honesty): Prospector's supervised
 * RandomForest is trained per-study-area on Historic England reference
 * features and its IsolationForest novelty model on the AOI's own
 * feature stack; neither can be reproduced from a public DEM in a
 * browser tab, and neither is claimed here. What runs is the
 * unsupervised channel stack with noise-adaptive floors (multiples of
 * the scene's robust relief σ, as in the ADAF engine) and exposed
 * per-candidate channel scores. A large closed ring (radius ≥ 85 m)
 * is reported as a hillfort — the morphological counterpart of the
 * hillfort targets of SanderSaska's PointNet project and of the
 * SAM-based experiments in FoundationModelsArchaeology (CC0); those
 * point-cloud / foundation-model pipelines themselves are NOT ported
 * (see the model library in the scanner row). Results are labelled
 * "PROSPECTOR ✓" — verify in the field.
 *
 * Implementation: own JS written from the published channel
 * descriptions (no code copied; the Python original is GPL-3.0).
 * Grid helpers mirror js/lidar-scanner-adaf.js; DEM fetching and
 * cross-source confirmation come from its detectDual. Segmentation
 * (contours, ring bands) reuses the ADAF engine's tracer when loaded.
 */
(function (root) {
    'use strict';

    var RINGHOOD_RADII_M = [30, 45, 60, 90, 130, 180, 240];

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
        var r = clamp(Math.round((radiusM || 75) / cellSizeM), 1, 400);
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

    function circleMean(grid, w, h, cx, cy, rCells, samples) {
        var sum = 0, ok = 0;
        for (var k = 0; k < samples; k++) {
            var a = (k / samples) * Math.PI * 2;
            var v = bilinear(grid, w, h, cx + Math.cos(a) * rCells, cy + Math.sin(a) * rCells);
            if (!isNum(v)) continue;
            sum += v; ok++;
        }
        return ok ? sum / ok : NaN;
    }

    /* ── segmentation helpers (ADAF tracer when loaded) ──────────────── */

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

    function ringBand(grid, w, h, cx, cy, rM, cellM, mode) {
        var adaf = root.DetectLabAdaf;
        if (!adaf || typeof adaf._traceRingBand !== 'function') return null;
        var band = adaf._traceRingBand(grid, w, h, cx, cy, rM, cellM, mode);
        return band && band.coverage >= 0.55 ? band : null;
    }

    /* Flood the ≥level cells from a centre inside a bounded box.
     * Returns {areaCells,bboxW,bboxHCells,touched} — the morphology
     * facts the compact/linear classification needs. */
    function floodBlob(grid, w, h, cx, cy, level, boundCells) {
        var x0 = Math.max(0, cx - boundCells), x1 = Math.min(w - 1, cx + boundCells);
        var y0 = Math.max(0, cy - boundCells), y1 = Math.min(h - 1, cy + boundCells);
        var ww = x1 - x0 + 1;
        var seen = new Uint8Array(ww * (y1 - y0 + 1));
        var stack = [cy * w + cx];
        seen[(cy - y0) * ww + (cx - x0)] = 1;
        var area = 0, touched = false;
        var minX = cx, maxX = cx, minY = cy, maxY = cy;
        while (stack.length) {
            var idx = stack.pop();
            area++;
            var px = idx % w, py = (idx - px) / w;
            if (px < minX) minX = px; else if (px > maxX) maxX = px;
            if (py < minY) minY = py; else if (py > maxY) maxY = py;
            if (px === x0 || px === x1 || py === y0 || py === y1) touched = true;
            var nb = [idx - 1, idx + 1, idx - w, idx + w];
            for (var ni = 0; ni < 4; ni++) {
                var q = nb[ni];
                var qx = q % w, qy = (q - qx) / w;
                if (Math.abs(qx - px) + Math.abs(qy - py) !== 1) continue;
                if (qx < x0 || qx > x1 || qy < y0 || qy > y1) continue;
                var si = (qy - y0) * ww + (qx - x0);
                if (seen[si]) continue;
                var v = grid[q];
                if (!isNum(v) || v < level) continue;
                seen[si] = 1;
                stack.push(q);
            }
        }
        return {
            areaCells: area, touched: touched,
            bwCells: maxX - minX + 1, bhCells: maxY - minY + 1
        };
    }

    function localMaxima(field, w, h, margin, winR, floor) {
        var peaks = [];
        for (var y = margin; y < h - margin; y++) {
            for (var x = margin; x < w - margin; x++) {
                var v = field[y * w + x];
                if (!isNum(v) || v < floor) continue;
                var isMax = true;
                for (var dy = -winR; dy <= winR && isMax; dy++) {
                    var row = (y + dy) * w;
                    for (var dx = -winR; dx <= winR; dx++) {
                        if (!dx && !dy) continue;
                        var nv = field[row + x + dx];
                        if (isNum(nv) && nv > v) { isMax = false; break; }
                    }
                }
                if (isMax) peaks.push({ x: x, y: y, v: v });
            }
        }
        peaks.sort(function (a, b) { return b.v - a.v; });
        return peaks;
    }

    /* ── the detector ────────────────────────────────────────────────── */

    function detectFeatures(dem, w, h, cellM, opts) {
        opts = opts || {};
        var maxCandidates = opts.maxCandidates || 24;
        if (!dem || w < 16 || h < 16 || !(cellM > 0)) return [];

        var smR = clamp(Math.round(6 / cellM), 1, 4);
        var relief75 = boxBlur(slrm(dem, w, h, cellM, 75), w, h, smR);
        var relief200 = boxBlur(slrm(dem, w, h, cellM, 200), w, h, smR);
        var demS = boxBlur(dem, w, h, smR);
        var pref75 = prefixSums(relief75, w, h);
        /* Wide-window relief for the large-ring channel: at coarse
         * cells a 75 m SLRM window crushes a 240 m ring's bank to
         * ~0.5 m, while a 600 m window leaves it almost intact. Small
         * radii keep the 75 m relief (regional undulation control). */
        var reliefBig = boxBlur(slrm(dem, w, h, cellM, 600), w, h, smR);
        var prefBig = prefixSums(reliefBig, w, h);
        function ringFieldFor(rM) { return rM >= 130 ? reliefBig : relief75; }
        function ringPrefFor(rM) { return rM >= 130 ? prefBig : pref75; }

        var sigma75 = robustSigma(relief75, w, h);
        var sigma200 = robustSigma(relief200, w, h);
        var s75 = Math.max(sigma75, 0.05), s200 = Math.max(sigma200, 0.05);

        /* Cross-scale persistence field (min of the two z-scores). */
        var persist = new Float32Array(w * h);
        for (var i = 0; i < w * h; i++) {
            var a = relief75[i], b = relief200[i];
            persist[i] = isNum(a) && isNum(b) ? Math.min(a / s75, b / s200) : NaN;
        }

        /* Gradients + Hessian of the smoothed DEM (ridge/valley), and
         * the structure-tensor coherence (linear response). */
        var gx = new Float32Array(w * h), gy = new Float32Array(w * h);
        var gxx = new Float32Array(w * h), gyy = new Float32Array(w * h),
            gxy = new Float32Array(w * h);
        function at(grid, x, y) {
            x = clamp(x, 0, w - 1); y = clamp(y, 0, h - 1);
            var v = grid[y * w + x];
            return isNum(v) ? v : 0;
        }
        for (var yy = 1; yy < h - 1; yy++) {
            for (var xx = 1; xx < w - 1; xx++) {
                var idx = yy * w + xx;
                gx[idx] = (at(demS, xx + 1, yy) - at(demS, xx - 1, yy)) / (2 * cellM);
                gy[idx] = (at(demS, xx, yy + 1) - at(demS, xx, yy - 1)) / (2 * cellM);
            }
        }
        for (var hy = 1; hy < h - 1; hy++) {
            for (var hx = 1; hx < w - 1; hx++) {
                var hi2 = hy * w + hx;
                gxx[hi2] = (at(gx, hx + 1, hy) - at(gx, hx - 1, hy)) / (2 * cellM);
                gyy[hi2] = (at(gy, hx, hy + 1) - at(gy, hx, hy - 1)) / (2 * cellM);
                gxy[hi2] = (at(gx, hx, hy + 1) - at(gx, hx, hy - 1)) / (2 * cellM);
            }
        }
        var cohR = clamp(Math.round(30 / cellM), 1, 6);
        var gx2 = new Float32Array(w * h), gy2 = new Float32Array(w * h), gxy2 = new Float32Array(w * h);
        for (var gi = 0; gi < w * h; gi++) {
            gx2[gi] = gx[gi] * gx[gi];
            gy2[gi] = gy[gi] * gy[gi];
            gxy2[gi] = gx[gi] * gy[gi];
        }
        var prefX2 = prefixSums(gx2, w, h), prefY2 = prefixSums(gy2, w, h),
            prefXY = prefixSums(gxy2, w, h);
        var linResp = new Float32Array(w * h).fill(NaN);
        var ridgeResp = new Float32Array(w * h).fill(NaN);
        for (var ci = 0; ci < w * h; ci++) {
            var sxx = boxMean(prefX2, ci % w, Math.floor(ci / w), cohR);
            var syy = boxMean(prefY2, ci % w, Math.floor(ci / w), cohR);
            var sxy = boxMean(prefXY, ci % w, Math.floor(ci / w), cohR);
            if (isNum(sxx) && isNum(syy) && isNum(sxy)) {
                var tr = sxx + syy, discT = Math.sqrt(Math.max(0, ((sxx - syy) / 2) * ((sxx - syy) / 2) + sxy * sxy));
                var l1 = tr / 2 + discT, l2v = tr / 2 - discT;
                var coh = (l1 + l2v) > 0 ? (l1 - l2v) / (l1 + l2v) : 0;
                var gradMag = Math.hypot(gx[ci], gy[ci]);
                linResp[ci] = coh * gradMag * 30;   /* metres of drop over a 30 m window (resolution-independent), coherence-weighted */
            }
            var meanH = (gxx[ci] + gyy[ci]) / 2;
            var discH = Math.sqrt(Math.max(0, ((gxx[ci] - gyy[ci]) / 2) * ((gxx[ci] - gyy[ci]) / 2) + gxy[ci] * gxy[ci]));
            ridgeResp[ci] = -(meanH - discH) * cellM * cellM;  /* crest convexity, metres-ish */
        }
        var sigmaL = Math.max(robustSigma(linResp, w, h), 0.02);

        /* Noise-adaptive floors (ADAF-style caps). */
        var peakFloor = Math.max(0.9, Math.min(4.0, 3.5 * sigma75));
        var ringFloor = Math.max(0.55, Math.min(2.6, 2.2 * sigma75));
        var persistFloor = 2.4;
        var linFloor = Math.max(0.7, Math.min(3.0, 3.0 * sigmaL));

        var radii = RINGHOOD_RADII_M.filter(function (r) { return r / cellM >= 1.7; });
        var maxRingR = radii.length ? radii[radii.length - 1] : 120;
        var halfMin = Math.floor(Math.min(w, h) / 2) - 1;
        /* Ring centres need the widest ring inside the grid; compact
         * and linear peaks only their own neighbourhood (ADAF-like). */
        var marginR = Math.min(Math.ceil((maxRingR + 20) / cellM) + 2, halfMin);
        var margin = Math.min(Math.ceil(150 / cellM) + 2, halfMin);
        if (margin < 2) return [];

        var out = [];
        var accepted = [];   /* {x,y,diamM} for suppression */
        function suppressed(x, y, diamM) {
            for (var i = 0; i < accepted.length; i++) {
                var a = accepted[i];
                var d = Math.hypot(x - a.x, y - a.y) * cellM;
                if (d < Math.max(50, 0.5 * Math.max(diamM || 0, a.diamM || 0))) return true;
                /* A compact blob sitting on an accepted ring's bank is
                 * the ring itself, not a second feature. */
                if (a.ringM && d >= 0.5 * a.ringM && d <= 1.5 * a.ringM) return true;
            }
            return false;
        }

        /* ── ring candidates: annular response field over all centres ──
         * (A ring's own persist peaks sit ON its bank, never at its
         * centre — rings are found by scanning centres, as in ADAF,
         * then verified with 36-sample angular consistency.) */
        if (radii.length) {
            var bankScore = new Float32Array(w * h).fill(-Infinity);
            var bankR = new Float32Array(w * h);
            var ditchScore = new Float32Array(w * h).fill(-Infinity);
            var ditchR = new Float32Array(w * h);
            for (var ry2 = marginR; ry2 < h - marginR; ry2++) {
                for (var rx2 = marginR; rx2 < w - marginR; rx2++) {
                    for (var ri2 = 0; ri2 < radii.length; ri2++) {
                        var rM2 = radii[ri2], rC2 = rM2 / cellM;
                        var ring16 = ringStats(ringFieldFor(rM2), w, h, rx2, ry2, rC2, 16);
                        if (ring16.ok < 12 || !isNum(ring16.mean)) continue;
                        var inner2 = boxMean(ringPrefFor(rM2), rx2, ry2, rC2 * 0.55);
                        var outer2 = boxMean(ringPrefFor(rM2), rx2, ry2, rC2 * 1.55);
                        if (!isNum(inner2) || !isNum(outer2)) continue;
                        var idx2 = ry2 * w + rx2;
                        var bank2 = ring16.mean - 0.5 * (inner2 + outer2);
                        if (ring16.mean >= ringFloor && bank2 > bankScore[idx2]) {
                            bankScore[idx2] = bank2; bankR[idx2] = rM2;
                        }
                        var ditch2 = (-ring16.mean) - 0.5 * ((-inner2) + (-outer2));
                        if (ring16.mean <= -ringFloor && ditch2 > ditchScore[idx2]) {
                            ditchScore[idx2] = ditch2; ditchR[idx2] = rM2;
                        }
                    }
                }
            }
            var ringScoreFloor = Math.max(0.65, Math.min(3.2, 2.8 * sigma75));
            var ringPeaks = [];
            function harvestRings(scoreF, rF, mode) {
                for (var hy2 = marginR; hy2 < h - marginR; hy2++) {
                    for (var hx2 = marginR; hx2 < w - marginR; hx2++) {
                        var v2 = scoreF[hy2 * w + hx2];
                        if (!isFinite(v2) || v2 < ringScoreFloor) continue;
                        var isMax2 = true;
                        for (var dyy = -1; dyy <= 1 && isMax2; dyy++)
                            for (var dxx = -1; dxx <= 1; dxx++) {
                                if (!dxx && !dyy) continue;
                                if (scoreF[(hy2 + dyy) * w + hx2 + dxx] > v2) { isMax2 = false; break; }
                            }
                        if (isMax2) ringPeaks.push({ x: hx2, y: hy2, score: v2, rM: rF[hy2 * w + hx2], mode: mode });
                    }
                }
            }
            harvestRings(bankScore, bankR, 'bank');
            harvestRings(ditchScore, ditchR, 'ditch');
            ringPeaks.sort(function (a, b) { return b.score - a.score; });
            var acceptedRingsP = [];
            for (var rpi = 0; rpi < ringPeaks.length && out.length < maxCandidates; rpi++) {
                var rp = ringPeaks[rpi];
                if (!(rp.rM > 0)) continue;
                var supR = false;
                for (var ag = 0; ag < acceptedRingsP.length; ag++) {
                    var gg = acceptedRingsP[ag];
                    var sepR2 = Math.hypot(rp.x - gg.x, rp.y - gg.y) * cellM;
                    if (sepR2 < 0.8 * Math.max(rp.rM, gg.rM)) { supR = true; break; }
                }
                if (supR || suppressed(rp.x, rp.y, 2 * rp.rM)) continue;
                var cs2 = ringStats(ringFieldFor(rp.rM), w, h, rp.x, rp.y, rp.rM / cellM, 36);
                if (rp.mode === 'bank') { if (cs2.pos < 0.62 || !(cs2.mean >= ringFloor)) continue; }
                else { if (cs2.neg < 0.62 || !(cs2.mean <= -ringFloor)) continue; }
                var bandR = ringBand(ringFieldFor(rp.rM), w, h, rp.x, rp.y, rp.rM, cellM, rp.mode);
                acceptedRingsP.push(rp);
                accepted.push({ x: rp.x, y: rp.y, diamM: 2 * rp.rM, ringM: rp.rM });
                out.push({
                    kind: rp.rM >= 85 ? 'hillfort' : 'enclosure',
                    col: rp.x, row: rp.y, diameterM: 2 * rp.rM,
                    reliefM: Math.abs(cs2.mean), ringM: rp.rM, mode: rp.mode,
                    score: rp.score / s75,
                    footprintCells: bandR ? bandR.outer : null,
                    footprintHoleCells: bandR ? bandR.inner : null,
                    noiseSigma: sigma75,
                    prospector: {
                        persist: Math.round((persist[rp.y * w + rp.x] || 0) * 10) / 10,
                        ringScore: Math.round(rp.score * 100) / 100,
                        ringFrac: Math.round((rp.mode === 'bank' ? cs2.pos : cs2.neg) * 100) / 100,
                        channel: 'ring'
                    }
                });
            }
        }

        /* ── compact candidates from persistence peaks ── */
        var winR = clamp(Math.round(14 / cellM), 1, 10);
        var peaks = localMaxima(persist, w, h, margin, winR, persistFloor);
        for (var pi = 0; pi < peaks.length && out.length < maxCandidates; pi++) {
            var p = peaks[pi];
            var peakV = relief75[p.y * w + p.x];
            if (!isNum(peakV)) continue;
            var cand = null;
            if (peakV >= peakFloor) {
                /* compact dome/platform: half-max blob morphology */
                var bound = clamp(Math.ceil(220 / cellM), 3, Math.floor(Math.min(w, h) / 2) - 1);
                var blob = floodBlob(relief75, w, h, p.x, p.y, peakV * 0.5, bound);
                if (blob.touched || blob.areaCells < 2) continue;
                var diam = 2 * Math.sqrt((blob.areaCells * cellM * cellM) / Math.PI) * 2;
                if (diam < 12 || diam > 1500) continue;
                var aspect = Math.max(blob.bwCells, blob.bhCells) / Math.max(1, Math.min(blob.bwCells, blob.bhCells));
                if (aspect > 2.3) continue;   /* ridge, not a mound — linear pass may take it */
                var annR = (diam / 2 + Math.max(10, diam * 0.35)) / cellM;
                var ann = circleMean(demS, w, h, p.x, p.y, annR, 16);
                var centreDem = demS[p.y * w + p.x];
                if (!isNum(ann) || !isNum(centreDem)) continue;
                var prom = centreDem - ann;
                if (prom < Math.max(1.0, Math.min(4.5, 3.8 * sigma75))) continue;
                var ext = clamp(Math.ceil((diam * 0.75) / cellM) + 3, 3,
                    Math.floor(Math.min(w, h) / 2) - 1);
                var fp = contourContaining(relief75, w, h, p.x, p.y, peakV * 0.3, ext);
                cand = {
                    kind: diam >= 150 ? 'platform' : 'mound',
                    col: p.x, row: p.y, diameterM: diam,
                    reliefM: prom, ringM: 0, mode: 'mound',
                    score: p.v,
                    footprintCells: fp ? fp.ring : null, footprintHoleCells: null,
                    noiseSigma: sigma75,
                    prospector: {
                        persist: Math.round(p.v * 10) / 10,
                        ridge: Math.round((ridgeResp[p.y * w + p.x] || 0) * 100) / 100,
                        channel: 'relief'
                    }
                };
            }
            if (!cand) continue;
            if (suppressed(cand.col, cand.row, cand.diameterM)) continue;
            accepted.push({ x: cand.col, y: cand.row, diamM: cand.diameterM });
            out.push(cand);
        }

        /* ── linear candidates from coherence peaks ── */
        var linPeaks = localMaxima(linResp, w, h, margin, winR, linFloor);
        for (var li = 0; li < linPeaks.length && out.length < maxCandidates; li++) {
            var lp = linPeaks[li];
            if (!(persist[lp.y * w + lp.x] >= 1.2)) continue;
            if (suppressed(lp.x, lp.y, 120)) continue;
            var boundL = clamp(Math.ceil(260 / cellM), 3, Math.floor(Math.min(w, h) / 2) - 1);
            var blobL = floodBlob(linResp, w, h, lp.x, lp.y, lp.v * 0.5, boundL);
            /* A long bank/ditch runs to the bound by nature — touching
             * it does not disqualify a line (aspect + area still gate). */
            if (blobL.areaCells < 3) continue;
            var aspectL = Math.max(blobL.bwCells, blobL.bhCells) /
                Math.max(1, Math.min(blobL.bwCells, blobL.bhCells));
            if (aspectL < 2.0) continue;   /* compact: the relief pass owns it */
            var diamL = 2 * Math.sqrt((blobL.areaCells * cellM * cellM) / Math.PI);
            if (diamL < 30) continue;
            var extL = clamp(Math.ceil((Math.max(blobL.bwCells, blobL.bhCells) * cellM * 0.75) / cellM) + 3, 3,
                Math.floor(Math.min(w, h) / 2) - 1);
            var fpL = contourContaining(linResp, w, h, lp.x, lp.y, lp.v * 0.5, extL);
            out.push({
                kind: 'linear', col: lp.x, row: lp.y, diameterM: diamL,
                reliefM: lp.v, ringM: 0, mode: 'linear',
                score: lp.v / sigmaL,
                footprintCells: fpL ? fpL.ring : null, footprintHoleCells: null,
                noiseSigma: sigma75,
                prospector: {
                    persist: Math.round(persist[lp.y * w + lp.x] * 10) / 10,
                    coherenceResp: Math.round(lp.v * 100) / 100, channel: 'linear'
                }
            });
            accepted.push({ x: lp.x, y: lp.y, diamM: diamL });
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
        DetectLabProspector: true,
        detectFeatures: detectFeatures,
        detectForPoint: detectForPoint,
        _ringRadii: RINGHOOD_RADII_M
    };

    root.DetectLabProspector = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
