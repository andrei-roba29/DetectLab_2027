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
                    if (!isNum(v) || v < 0.9) continue;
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
                while (stack.length) {
                    var idx = stack.pop();
                    areaCells++;
                    var cx = idx % w, cy = (idx - cx) / w;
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

                /* Prominence against the ground just outside the mound. */
                var annR = (diameterM / 2 + Math.max(10, diameterM * 0.35)) / cellSizeM;
                var ann = circleSample(demS, w, h, p.x, p.y, annR, 16);
                var centre = demS[p.y * w + p.x];
                if (!isNum(ann.mean) || !isNum(centre)) continue;
                var prominence = centre - ann.mean;
                if (prominence < 1.0) continue;
                /* A hillside shoulder has a wild annulus; a mound does not. */
                if (isNum(ann.range) && ann.range > Math.max(14, prominence * 7)) continue;

                accepted.push({ x: p.x, y: p.y });
                out.push({
                    kind: 'barrow', col: p.x, row: p.y,
                    diameterM: diameterM, reliefM: prominence,
                    ringM: 0, mode: 'mound', score: prominence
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
                        if (ring.mean >= 0.55 && bank > bankScore[idx]) {
                            bankScore[idx] = bank; bankR[idx] = radiiM[ri];
                        }
                        var ditch = (-ring.mean) - 0.5 * ((-inner) + (-outer));
                        if (ring.mean <= -0.55 && ditch > ditchScore[idx]) {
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
                        if (!isFinite(v) || v < 0.65) continue;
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
                acceptedRings.push(f);
                var diameter = 2 * f.rM;
                out.push({
                    kind: diameter < 70 ? 'ringfort' : 'enclosure',
                    col: f.x, row: f.y, diameterM: diameter,
                    reliefM: f.score, ringM: f.rM, mode: f.mode, score: f.score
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
            out.push({
                lat: (p.a.lat + p.b.lat) / 2,
                lng: (p.a.lng + p.b.lng) / 2,
                kind: kind,
                diameterM: diameterM,
                reliefM: ((p.a.reliefM || 0) + (p.b.reliefM || 0)) / 2,
                score: Math.min(p.a.score || 0, p.b.score || 0),
                matchDistM: p.d,
                mode: p.a.mode,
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
            var candidates = [];
            found.forEach(function (f) {
                var px = range.x0 * TILE_PX + f.col * stride;
                var py = range.y0 * TILE_PX + f.row * stride;
                var ll = latLngFromPixel(px, py, z);
                if (distM(centre, ll) > radiusM * 1.05) return;
                candidates.push({
                    source: sourceId, kind: f.kind, lat: ll.lat, lng: ll.lng,
                    diameterM: f.diameterM, reliefM: f.reliefM, ringM: f.ringM,
                    mode: f.mode, score: f.score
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
        _prefixSums: prefixSums,
        _boxMean: boxMean,
        _bilinear: bilinear
    };

    root.DetectLabAdaf = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
