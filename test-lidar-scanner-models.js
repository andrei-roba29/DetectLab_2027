/* Tumulus / Prospector / Vilbig engines inside the LIDAR Scanner
 * (v501): synthetic DEM probes of the three browser detector modules
 * — js/lidar-scanner-tumulus.js (kurgan morphometrics with the
 * 96-mound fingerprint), js/lidar-scanner-prospector.js
 * (multi-channel terrain patterns) and js/lidar-scanner-vilbig.js
 * (LRM k-means isolation) — plus the dual-DEM confirmation plumbing
 * through the shared DetectLabAdaf.detectDual and the scanner's
 * method dispatch / model-library wiring. */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function scene(W, H, fn) {
    const g = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = fn(x, y);
    return g;
}
const noise = (x, y) => 0.06 * Math.sin(x * 0.63) * Math.cos(y * 0.57);

/* ── 1. Tumulus engine: synthetic kurgans pass, ditches/flats fail ───── */
{
    require('./js/lidar-scanner-adaf.js');   /* browser loads ADAF first (shared helpers) */
    const T = require('./js/lidar-scanner-tumulus.js');

    /* Embedded fingerprint parses and is self-consistent. */
    assert.ok(T.FINGERPRINT && Array.isArray(T.FINGERPRINT.bins) && T.FINGERPRINT.bins.length === 21,
        'the RO fingerprint ships 21 radial bins');
    assert.equal(T.FINGERPRINT.cov_inv.length, 19, 'the inverse covariance is 19×19');
    assert.ok(Math.abs(T.FINGERPRINT.gate_T - 9.513824) < 1e-4, 'gate_T = 9.513824 (LOO p99 × 1.15)');
    const atMean = T._mahalOf(T.FINGERPRINT.mean);
    assert.ok(atMean < 1e-6, 'Mahalanobis at the fingerprint mean is 0 (got ' + atMean + ')');
    assert.ok(T.SHAPE_LOGIT && Array.isArray(T.SHAPE_LOGIT.w),
        'the v4 shape-logit fusion ships with the engine');

    /* 2 m dome: a planted 2.6 m kurgan is found with footprint. */
    let g = scene(240, 240, (x, y) => {
        const dx = x - 90, dy = y - 90;
        return 100 + 2.6 * Math.exp(-(dx * dx + dy * dy) / (2 * 81)) + noise(x, y);
    });
    let found = T.detectFeatures(g, 240, 240, 2, {});
    assert.ok(found.length >= 1, 'the 2.6 m dome is detected');
    assert.equal(found[0].kind, 'tumulus', '2 m dome reads as a tumulus');
    assert.ok(Math.hypot(found[0].col - 90, found[0].row - 90) * 2 <= 8,
        'the centre lands within 8 m of the dome (col ' + found[0].col + ', row ' + found[0].row + ')');
    assert.ok(found[0].diameterM > 20 && found[0].diameterM < 80,
        'diameter estimate is sane (Ø ' + found[0].diameterM.toFixed(0) + ' m)');
    assert.ok(found[0].footprintCells && found[0].footprintCells.length > 7,
        'the mound outline is traced (footprintCells)');

    /* The same dome stretched into a ridge (6:1) is rejected — the
     * radial fingerprint is a rotational test. (A mild 3:1 ellipse
     * still reads as a mound: its mean radial profile is dome-like.) */
    g = scene(240, 240, (x, y) => {
        const dx = x - 90, dy = y - 90;
        return 100 + 2.6 * Math.exp(-(dx * dx / (2 * 36 * 36) + dy * dy / (2 * 6 * 6))) + noise(x, y);
    });
    assert.equal(T.detectFeatures(g, 240, 240, 2, {}).length, 0,
        'a ridge (elongated dome) is rejected by the fingerprint gate');

    /* Flat field: silence. */
    g = scene(240, 240, (x, y) => 100 + noise(x, y));
    assert.equal(T.detectFeatures(g, 240, 240, 2, {}).length, 0, 'flat field stays silent');

    /* Coarse grids (45 m cells, the 50 km scan): the fingerprint is
     * skipped and the scale-free half-max blob + relative rings
     * carry the decision; the 2 m silhouette must not collapse. */
    g = scene(120, 120, (x, y) => {
        const dx = (x - 60) * 45, dy = (y - 60) * 45;
        return 100 + 3.0 * Math.exp(-(dx * dx + dy * dy) / (2 * 110 * 110)) +
            0.08 * Math.sin(x * 0.5) * Math.sin(y * 0.4);
    });
    found = T.detectFeatures(g, 120, 120, 45, {});
    assert.equal(found.length, 1, 'coarse dome found exactly once');
    assert.equal(found[0].kind, 'tumulus', 'coarse dome reads as a tumulus');
    assert.ok(found[0].diameterM > 200, 'coarse diameter is scale-free (Ø ' + found[0].diameterM.toFixed(0) + ' m)');
    g = scene(120, 120, (x, y) => {
        const dx = (x - 60) * 45, dy = (y - 60) * 45;
        return 100 + 2.5 * Math.exp(-(dx * dx / (2 * 600 * 600) + dy * dy / (2 * 150 * 150))) +
            0.08 * Math.sin(x * 0.5) * Math.sin(y * 0.4);
    });
    assert.equal(T.detectFeatures(g, 120, 120, 45, {}).length, 0,
        'coarse ridge rejected by the blob-closure gate');
    console.log('  ✓ Tumulus: fingerprint embedded & consistent; 2 m dome found (Ø, footprint), ridge/flat rejected, coarse branch scale-free');
}

/* ── 2. Prospector engine: mounds, rings, lines ──────────────────────── */
{
    const P = require('./js/lidar-scanner-prospector.js');

    /* Compact dome → mound (multi-scale persistence). */
    let g = scene(240, 240, (x, y) => {
        const dx = x - 90, dy = y - 90;
        return 100 + 2.6 * Math.exp(-(dx * dx + dy * dy) / (2 * 36)) + noise(x, y);
    });
    let found = P.detectFeatures(g, 240, 240, 2, {});
    assert.ok(found.length >= 1 && found[0].kind === 'mound',
        'dome reads as a mound (got ' + (found[0] ? found[0].kind : 'none') + ')');

    /* Small closed ring (Ø80 m) → enclosure with band footprint. */
    g = scene(300, 300, (x, y) => {
        const d = Math.hypot(x - 150, y - 150);
        let v = 100 + noise(x, y);
        v += 2.2 * Math.exp(-((d - 20) ** 2) / (2 * 4));
        return v;
    });
    found = P.detectFeatures(g, 300, 300, 2, {});
    const enc = found.find((c) => c.kind === 'enclosure');
    assert.ok(enc, 'the small ring reads as an enclosure (got ' + found.map((c) => c.kind).join(',') + ')');
    assert.ok(Math.hypot(enc.col - 150, enc.row - 150) * 2 <= 8, 'enclosure centred (col ' + enc.col + ', row ' + enc.row + ')');
    assert.ok(enc.footprintCells && enc.footprintHoleCells, 'enclosure carries the traced bank band + hole');

    /* Large ring (Ø240 m) → hillfort (ring channel, wide relief). */
    g = scene(300, 300, (x, y) => {
        const d = Math.hypot(x - 150, y - 150);
        let v = 100 + noise(x, y);
        if (d > 40 && d < 200) v += 2.0 * Math.exp(-((d - 60) ** 2) / (2 * 9));
        return v;
    });
    found = P.detectFeatures(g, 300, 300, 2, {});
    const hf = found.find((c) => c.kind === 'hillfort');
    assert.ok(hf, 'the big ring reads as a hillfort (got ' + found.map((c) => c.kind).join(',') + ')');
    assert.ok(!found.some((c) => c.kind === 'platform' || c.kind === 'mound'),
        'no bank-arc blob survives beside the ring');

    /* Coarse 45 m ring (Ø480 m) found via the wide-relief channel. */
    g = scene(120, 120, (x, y) => {
        const dx = (x - 60) * 45, dy = (y - 60) * 45, d = Math.hypot(dx, dy);
        return 100 + 2.5 * Math.exp(-((d - 240) ** 2) / (2 * 60 * 60)) +
            0.08 * Math.sin(x * 0.5) * Math.sin(y * 0.4);
    });
    found = P.detectFeatures(g, 120, 120, 45, {});
    assert.ok(found.some((c) => c.kind === 'hillfort'), 'coarse ring reads as a hillfort');
    assert.ok(found.some((c) => c.kind === 'hillfort' && c.footprintCells),
        'coarse ring carries a traced footprint');

    /* Straight scarp → linear earthwork (coherence channel). */
    g = scene(240, 240, (x, y) => 100 + (x < 120 ? 0 : 1.8 * Math.exp(-((x - 120) ** 2) / (2 * 25))) + noise(x, y));
    found = P.detectFeatures(g, 240, 240, 2, {});
    assert.ok(found.length >= 1 && found[0].kind === 'linear',
        'a straight bank reads as linear (got ' + found.map((c) => c.kind).join(',') + ')');

    /* Flat / tilted field: silence. */
    g = scene(240, 240, (x, y) => 100 + 0.02 * (x - 120) + noise(x, y));
    assert.equal(P.detectFeatures(g, 240, 240, 2, {}).length, 0, 'the tilted plane stays silent');
    console.log('  ✓ Prospector: mound + enclosure + hillfort (×2 scales, footprints) + linear detected; flat silent; no ring-duplicate blobs');
}

/* ── 3. Vilbig engine: LRM cluster isolation ─────────────────────────── */
{
    const V = require('./js/lidar-scanner-vilbig.js');
    const km = V._kmeans1d([0, 0.1, -0.1, 5, 5.2, -5, 4.8, -4.9, 0.05, 5.1], 3, 256);
    assert.ok(km && km.centres.length === 3, 'k-means returns 3 ranked centres');
    assert.ok(km.centres[0] < km.centres[1] && km.centres[1] < km.centres[2],
        'centres are ascending (rank 0 = lowest relief)');
    assert.equal(km.rankOfValue(-5), 0, 'the pit value ranks lowest');
    assert.equal(km.rankOfValue(5.1), 2, 'the earthwork value ranks highest');

    /* Plateau → earthwork with LRM delineation footprint. */
    let g = scene(240, 240, (x, y) => {
        const d = Math.hypot(x - 120, y - 120);
        return 100 + (d < 45 ? 2.0 : 0) + noise(x, y);
    });
    let found = V.detectFeatures(g, 240, 240, 2, {});
    assert.ok(found.length >= 1 && found[0].kind === 'earthwork',
        'the plateau reads as an earthwork (got ' + (found[0] ? found[0].kind : 'none') + ')');
    assert.ok(Math.hypot(found[0].col - 120, found[0].row - 120) * 2 <= 16,
        'the earthwork is centred (col ' + found[0].col + ', row ' + found[0].row + ')');

    /* Pit → depression; flat → silence. */
    g = scene(240, 240, (x, y) => {
        const d = Math.hypot(x - 120, y - 120);
        return 100 + (d < 40 ? -1.8 : 0) + noise(x, y);
    });
    found = V.detectFeatures(g, 240, 240, 2, {});
    assert.ok(found.some((c) => c.kind === 'depression'), 'the pit reads as a depression');
    g = scene(240, 240, (x, y) => 100 + 0.02 * (x - 120) + noise(x, y));
    assert.equal(V.detectFeatures(g, 240, 240, 2, {}).length, 0, 'the tilted plane stays silent');

    /* Coarse field: no trend-border artefact blobs (the false alarms
     * the 300 m trend leaves within half its window of the edge). */
    g = scene(120, 120, (x, y) => {
        const dx = (x - 60) * 45, dy = (y - 60) * 45;
        return 100 + 2.5 * Math.exp(-(dx * dx + dy * dy) / (2 * 200 * 200)) +
            0.08 * Math.sin(x * 0.5) * Math.sin(y * 0.4);
    });
    found = V.detectFeatures(g, 120, 120, 45, {});
    assert.ok(found.length >= 1 && found[0].kind === 'earthwork', 'the coarse dome is isolated');
    assert.ok(found.every((c) => c.col > 3 && c.row > 3 && c.col < 116 && c.row < 116),
        'no candidates hug the grid border: ' + found.map((c) => c.col + ',' + c.row).join(' '));
    console.log('  ✓ Vilbig: k-means ranks correct; plateau → earthwork, pit → depression, flat silent; no border artefacts at 45 m');
}

/* ── 4. Shared plumbing: dual-source confirmation ────────────────────── */
{
    const A = require('./js/lidar-scanner-adaf.js');
    assert.equal(typeof A.detectDual, 'function', 'the shared dual-source runner exists');
    assert.equal(typeof A.fetchGrid, 'function', 'the shared grid fetcher exists');
    assert.equal(typeof A.confirmGeneric, 'function', 'the generic confirmation exists');
    const T = require('./js/lidar-scanner-tumulus.js');
    const P = require('./js/lidar-scanner-prospector.js');
    const V = require('./js/lidar-scanner-vilbig.js');
    for (const [name, eng] of [['tumulus', T], ['prospector', P], ['vilbig', V]]) {
        assert.equal(typeof eng.detectFeatures, 'function', name + ' exposes detectFeatures');
        assert.equal(typeof eng.detectForPoint, 'function', name + ' exposes detectForPoint');
    }
    console.log('  ✓ plumbing: detectDual/fetchGrid/confirmGeneric shared; all three engines expose the scanner contract');
}

/* ── 5. Wiring: select options, model library, dispatch, precache ──── */
{
    const html = read('index.html');
    const sw = read('sw.js');
    const scanner = read('js/lidar-scanner.js');
    for (const v of ['tumulus', 'prospector', 'vilbig']) {
        assert.ok(!html.includes('<option value="' + v + '">'),
            'no single-model option remains for ' + v + ' (cross-validation replaces the pick-one model choice)');
        assert.ok(html.includes('js/lidar-scanner-' + v + '.js?v=20261223-scanner-models'),
            'index.html loads the ' + v + ' engine');
        assert.ok(sw.includes("'js/lidar-scanner-" + v + ".js?v=20261223-scanner-models'"),
            'sw.js precaches the ' + v + ' engine');
    }
    const at = (n) => html.indexOf('src="' + n);
    assert.ok(at('js/lidar-scanner-adaf.js') < at('js/lidar-scanner-tumulus.js') &&
        at('js/lidar-scanner-tumulus.js') < at('js/lidar-scanner-prospector.js') &&
        at('js/lidar-scanner-prospector.js') < at('js/lidar-scanner-vilbig.js') &&
        at('js/lidar-scanner-vilbig.js') < at('js/lidar-scanner.js'),
        'engine order: ADAF -> tumulus -> prospector -> vilbig -> scanner');
    assert.ok(html.includes('<option value="cross">'), 'the method select offers cross-validation over all four models');
    assert.ok(html.includes('<option value="catalog" selected>'), 'catalogue points stay the default method');
    assert.ok(html.includes('class="lidar-scanner-library"'), 'the model-library block exists');
    for (const repo of ['ObuObuHub/tumulus-lidar-detector', 'dried-cypress/lidar-prospector',
        'jvilbig/EarthworkMorphologyDetection', 'SanderSaska/Hillfort-detection-with-LiDAR-data',
        'juergenlandauer/FoundationModelsArchaeology', 'chrissotraidis/dighouse',
        'Nicodemox87/ALiS', 'archaeoscape-ai/archaeoscape']) {
        assert.ok(html.includes('https://github.com/' + repo), 'the library credits ' + repo);
    }
    assert.ok(scanner.includes("apiName: 'DetectLabTumulus'") &&
        scanner.includes("apiName: 'DetectLabProspector'") &&
        scanner.includes("apiName: 'DetectLabVilbig'"),
        'the scanner dispatches to all three engines');
    assert.ok(!scanner.includes('runAdaf'), 'the old single-engine entry point is gone');
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 501, 'the service-worker shell is bumped (v' + cache + ')');
    console.log('  ✓ wiring: cross-validation method, credited library (8 repos), engine order, precache, dispatch');
}

console.log('\nAll scanner-model checks passed.');
