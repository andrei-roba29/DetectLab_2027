'use strict';
// The Tools' terrain reader (js/tools-elevation.js): the point measures on a
// DEM window, the profile maths (distance, line of sight, slope bands), the
// Plane Slicer's pixels, and the window / path / LRM samplers — the last ones
// through the real mosaic of js/terrain-export.js, fed by a synthetic DEM.
const assert = require('assert');
globalThis.window = globalThis;
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) };
const E = require('./js/tools-elevation.js');
require('./js/terrain-reference.js');
require('./js/terrain-export.js');

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const DEG = Math.PI / 180;

/** A (2r+1)² window from f(col, row), row 0 north, 1 m cells. */
function makeWindow(radius, f, res = 1) {
    const side = 2 * radius + 1;
    const data = new Float32Array(side * side);
    for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) data[row * side + col] = f(col - radius, row - radius);
    return { data, radius, resXM: res, resYM: res };
}
const plane = (dzdx, dzdy, z0 = 100) => (x, y) => z0 + dzdx * x + dzdy * y;

test('Horn slope and aspect: a tilted plane reads its own gradient, facing downhill', () => {
    const steep = Math.atan(0.5) / DEG;
    // Rising 0.5 m per metre toward the east: 26.57°, facing west.
    const east = E.hornSlopeAspect(E.window3(makeWindow(2, plane(0.5, 0)), 2, 2));
    near(east.slopeDeg, steep, 1e-9, 'slope');
    near(east.aspectDeg, 270, 1e-9, 'aspect (west)');
    // Falling 0.5 m per metre toward the south: facing south.
    const south = E.hornSlopeAspect(E.window3(makeWindow(2, plane(0, -0.5)), 2, 2));
    near(south.slopeDeg, steep, 1e-9, 'slope');
    near(south.aspectDeg, 180, 1e-9, 'aspect (south)');
    // Rows run south: a plane rising toward the east and the south rises toward
    // the south-east, so it faces north-west.
    const se = E.hornSlopeAspect(E.window3(makeWindow(2, plane(0.3, 0.3)), 2, 2));
    near(se.aspectDeg, 315, 1e-9, 'aspect (north-west)');
    near(se.slopeDeg, Math.atan(Math.hypot(0.3, 0.3)) / DEG, 1e-3, 'slope (float32 window)');
    // Rising toward the east and the north: facing south-west.
    const ne = E.hornSlopeAspect(E.window3(makeWindow(2, plane(0.3, -0.3)), 2, 2));
    near(ne.aspectDeg, 225, 1e-9, 'aspect (south-west)');
    near(ne.slopeDeg, Math.atan(Math.hypot(0.3, 0.3)) / DEG, 1e-3, 'slope (float32 window)');
    // A 45° slope facing due north, and one facing due east.
    near(E.hornSlopeAspect(E.window3(makeWindow(2, plane(0, 1)), 2, 2)).aspectDeg, 0, 1e-9, 'aspect (north)');
    near(E.hornSlopeAspect(E.window3(makeWindow(2, plane(-1, 0)), 2, 2)).aspectDeg, 90, 1e-9, 'aspect (east)');
    near(E.hornSlopeAspect(E.window3(makeWindow(2, plane(0, 1)), 2, 2)).slopeDeg, 45, 1e-9, 'slope 45°');
    // Flat ground has no direction.
    const flat = E.hornSlopeAspect(E.window3(makeWindow(2, plane(0, 0)), 2, 2));
    assert.strictEqual(flat.slopeDeg, 0);
    assert.strictEqual(flat.aspectDeg, null);
    // The cell size scales the gradient: the same plane read on 2 m cells is half as steep.
    near(E.hornSlopeAspect(E.window3(makeWindow(2, plane(0.5, 0), 2), 2, 2)).slopeDeg, Math.atan(0.25) / DEG, 1e-9, 'slope on 2 m cells');
    // A slope under a hundredth of a degree has no direction either.
    assert.strictEqual(E.hornSlopeAspect(E.window3(makeWindow(2, plane(1e-4, 0)), 2, 2)).aspectDeg, null);
});

test('the 3×3 measures: TPI, roughness, ruggedness, curvature', () => {
    const w = makeWindow(2, (x, y) => 50 + 10 * (x * x + y * y)); // a bowl, 1 m cells
    const win = E.window3(w, 2, 2);
    near(win.a4, 50, 1e-12, 'centre');
    // Four neighbours at 60, four at 70: the mean is 65.
    near(E.tpiValue(win), -15, 1e-9, 'TPI of a pit');
    near(E.roughnessValue(win), 20, 1e-9, 'roughness (70 − 50)');
    near(E.triValue(win), Math.sqrt(4 * 100 + 4 * 400), 1e-9, 'TRI');
    // Laplacian of (x² + y²)·10 is 40; × 100 per the mode.
    near(E.computeCombined(win), 4000, 1e-6, 'combined curvature');
    // At the exact centre the gradient is zero: profile and plan have no direction.
    assert.deepStrictEqual(E.computeProfileAndPlan(win), { profile: 0, plan: 0 });
    // A bowl with a tilt (the gradient is 2 m per metre east): concave down the
    // slope and across it. profile = 100·r/(1 + p²)^1.5, plan = 100·t/|p|.
    const pp = E.computeProfileAndPlan(E.window3(makeWindow(2, (x, y) => 50 + 10 * (x * x + y * y) + 2 * x), 2, 2));
    near(pp.profile, (100 * 20) / Math.pow(1 + 4, 1.5), 1e-9, 'profile curvature of a bowl');
    near(pp.plan, (100 * 20) / 2, 1e-9, 'plan curvature of a bowl');
    // A mound with the same tilt is convex in both.
    const mp = E.computeProfileAndPlan(E.window3(makeWindow(2, (x, y) => 50 - 10 * (x * x + y * y) + 2 * x), 2, 2));
    near(mp.profile, -(100 * 20) / Math.pow(1 + 4, 1.5), 1e-9, 'profile curvature of a mound');
    near(mp.plan, -(100 * 20) / 2, 1e-9, 'plan curvature of a mound');
    assert.deepStrictEqual(E.computeProfileAndPlan(E.window3(makeWindow(2, plane(0.4, 0)), 2, 2)), { profile: 0, plan: 0 }, 'a plane has no curvature');
    assert.strictEqual(E.window3(makeWindow(1, () => NaN), 1, 1), null, 'a hole in the window has no measures');
    assert.strictEqual(E.window3(makeWindow(1, plane(0, 0)), 0, 0), null, 'the edge of the window has none either');
});

test('sky view and openness on a plain, in a pit, on a tower and on a cone', () => {
    const plain = E.computePointMetrics(makeWindow(8, plane(0, 0)));
    near(plain.svfPct, 100, 1e-9, 'sky view on a plain');
    near(plain.opennessPosDeg, 90, 1e-9, 'positive openness on a plain');
    near(plain.opennessNegDeg, 90, 1e-9, 'negative openness on a plain');
    // A 20 m deep, 10 m wide pit with a flat floor: the sky is mostly hidden, the
    // horizon is high (positive openness low) and nothing is lower than the floor.
    const pit = E.computePointMetrics(makeWindow(8, (x, y) => (Math.abs(x) <= 5 && Math.abs(y) <= 5 ? -20 : 0)), { svfRadiusPx: 8, opennessRadiusPx: 8 });
    assert.ok(pit.svfPct < 10, `sky view in a pit: ${pit.svfPct}`);
    near(pit.opennessPosDeg, 90 - (4 * Math.atan(20 / 6) + 4 * Math.atan(20 / (6 * Math.SQRT2))) / 8 / DEG, 1.5, 'positive openness in a pit');
    near(pit.opennessNegDeg, 90, 1e-9, 'negative openness in a pit (flat floor)');
    // A 20 m high tower with a flat top: the whole sky is visible, the horizon is level.
    const tower = E.computePointMetrics(makeWindow(8, (x, y) => (Math.abs(x) <= 5 && Math.abs(y) <= 5 ? 20 : 0)), { svfRadiusPx: 8, opennessRadiusPx: 8 });
    near(tower.svfPct, 100, 1e-9, 'sky view on a tower');
    near(tower.opennessPosDeg, 90, 1e-9, 'positive openness on a tower (flat top)');
    near(tower.opennessNegDeg, 90 - (4 * Math.atan(20 / 6) + 4 * Math.atan(20 / (6 * Math.SQRT2))) / 8 / DEG, 1.5, 'negative openness on a tower');
    // A cone falling 4 m per metre: the horizon is 76° below the horizontal all round.
    const cone = E.computePointMetrics(makeWindow(8, (x, y) => 20 - 4 * Math.hypot(x, y)), { svfRadiusPx: 8, opennessRadiusPx: 8 });
    near(cone.svfPct, 100, 1e-9, 'sky view on a cone');
    near(cone.opennessPosDeg, 90 + Math.atan(4) / DEG, 2, 'positive openness on a cone');
    near(cone.opennessNegDeg, 90 - Math.atan(4) / DEG, 2, 'negative openness on a cone');
    // The search radius is the kernel's: a wall 6 px away is outside a 4 px search.
    const far = E.computePointMetrics(makeWindow(8, (x, y) => (Math.abs(x) <= 5 && Math.abs(y) <= 5 ? -20 : 0)), { svfRadiusPx: 4, opennessRadiusPx: 4 });
    near(far.svfPct, 100, 1e-9, 'sky view with a short search radius');
});

test('sunlight at a point: lit, facing away, in cast shadow, sun down', () => {
    // A slope rising toward the south (it faces north), 30° steep.
    const northFacing = makeWindow(16, (x, y) => Math.tan(30 * DEG) * y);
    const facing = E.computePointMetrics(northFacing, { sun: { azimuthDeg: 180, altitudeDeg: 20 } }).sun;
    assert.strictEqual(facing.state, 'self', 'a north-facing 30° slope turns its back on a 20° southern sun');
    assert.strictEqual(facing.illumination, 0);
    assert.ok(facing.incidenceDeg > 90, `incidence past the horizon: ${facing.incidenceDeg}`);
    const lit = E.computePointMetrics(northFacing, { sun: { azimuthDeg: 0, altitudeDeg: 45 } }).sun;
    assert.strictEqual(lit.state, 'lit');
    near(lit.incidenceDeg, 15, 1e-6, 'incidence (sun 45° up, slope 30° toward it)');
    near(lit.illumination, Math.cos(15 * DEG), 1e-6, 'Lambert term');
    // The same slope, the sun square on to it: 0°.
    near(E.computePointMetrics(northFacing, { sun: { azimuthDeg: 0, altitudeDeg: 60 } }).sun.incidenceDeg, 0, 1e-6, 'incidence at the normal');
    // A flat floor with a 10 m wall 5 m to the south: a low southern sun is blocked.
    const walled = makeWindow(16, (x, y) => (y >= 5 && y <= 6 ? 10 : 0));
    assert.strictEqual(E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: 30 }, shadowRadiusPx: 16 }).sun.state, 'cast');
    assert.strictEqual(E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: 80 }, shadowRadiusPx: 16 }).sun.state, 'lit', 'a high sun clears the wall');
    assert.strictEqual(E.computePointMetrics(walled, { sun: { azimuthDeg: 0, altitudeDeg: 30 }, shadowRadiusPx: 16 }).sun.state, 'lit', 'the wall is on the other side');
    assert.strictEqual(E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: 30 }, shadowRadiusPx: 3 }).sun.state, 'lit', 'the wall is outside a 3 px search radius');
    near(E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: 45 }, shadowRadiusPx: 16 }).sun.incidenceDeg, 45, 1e-6, 'flat ground, 45° sun');
    const down = E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: -5 } }).sun;
    assert.strictEqual(down.state, 'below-horizon');
    assert.strictEqual(down.illumination, 0);
    assert.strictEqual(E.computePointMetrics(walled, { sun: { azimuthDeg: 180, altitudeDeg: 0 } }).sun.state, 'below-horizon', 'the horizon itself');
    assert.strictEqual(E.computePointMetrics(walled, {}).sun, null, 'no light given, no sunlight row');
    // No data at the centre: no elevation, no measures.
    const hole = makeWindow(4, (x, y) => (x === 0 && y === 0 ? NaN : 5));
    const none = E.computePointMetrics(hole, { sun: { azimuthDeg: 180, altitudeDeg: 45 } });
    assert.strictEqual(none.elevation, null);
    assert.strictEqual(none.slopeDeg, null);
    assert.strictEqual(none.svfPct, null);
    assert.strictEqual(none.sun, null);
});

test('the cast-shadow march follows the kernel convention: azimuth 0 steps north', () => {
    const w = makeWindow(16, (x, y) => (y <= -5 && y >= -6 ? 10 : 0)); // a wall 5 m to the north
    assert.strictEqual(E.castShadow(w, 16, 0, 30), true, 'sun due north, low: blocked by the northern wall');
    assert.strictEqual(E.castShadow(w, 16, 180, 30), false, 'sun due south: nothing toward it');
    assert.strictEqual(E.castShadow(w, 16, 0, 90), false, 'sun at the zenith');
    assert.strictEqual(E.castShadow(w, 2, 0, 30), false, 'the wall is outside a 2 px search radius');
    // East and west are mirrored correctly: a wall to the east blocks a morning sun.
    const east = makeWindow(16, (x, y) => (x >= 5 && x <= 6 ? 10 : 0));
    assert.strictEqual(E.castShadow(east, 16, 90, 30), true);
    assert.strictEqual(E.castShadow(east, 16, 270, 30), false);
    // A sun below the horizon: everything is in shadow.
    assert.strictEqual(E.castShadow(east, 16, 90, -1), true);
});

test('compass names', () => {
    assert.strictEqual(E.cardinalOf(0), 'N');
    assert.strictEqual(E.cardinalOf(90), 'E');
    assert.strictEqual(E.cardinalOf(180), 'S');
    assert.strictEqual(E.cardinalOf(270), 'W');
    assert.strictEqual(E.cardinalOf(45), 'NE');
    assert.strictEqual(E.cardinalOf(359), 'N');
    assert.strictEqual(E.cardinalOf(-90), 'W');
    assert.strictEqual(E.cardinalOf(720 + 22.5), 'NNE');
    assert.strictEqual(E.cardinalOf(11.24), 'N');
    assert.strictEqual(E.cardinalOf(11.26), 'NNE');
});

test('a profile: evenly spaced samples, cumulative distance, elevations', () => {
    const a = { lng: 26.1, lat: 44.43 }, b = { lng: 26.11, lat: 44.44 };
    const path = E.straightPath(a, b, 5);
    assert.strictEqual(path.length, 5);
    assert.deepStrictEqual(path[0], [26.1, 44.43]);
    assert.deepStrictEqual(path[4], [26.11, 44.44]);
    near(path[2][0], 26.105, 1e-12, 'middle longitude');
    const pts = E.profilePoints(path, [100, 110, null, 130, 140]);
    assert.deepStrictEqual(pts.map((p) => p.elevation), [100, 110, null, 130, 140]);
    assert.strictEqual(pts[0].distanceM, 0);
    const total = E.haversine([26.1, 44.43], [26.11, 44.44]);
    near(total, 1366.32, 0.01, 'the great-circle length of the segment');
    near(pts[4].distanceM, total, 1e-5, 'the last sample carries the whole length');
    near(pts[2].distanceM, E.haversine(path[0], path[2]), 1e-5, 'the middle sample carries the distance to it');
    near(pts[2].distanceM, total / 2, 0.02, 'a straight line is half way at its middle sample, to the centimetre');
    for (let i = 1; i < pts.length; i++) assert.ok(pts[i].distanceM > pts[i - 1].distanceM, 'distance only grows');
    assert.strictEqual(E.PROFILE_SAMPLES, 160);
    assert.strictEqual(E.straightPath(a, b).length, 160);
    assert.deepStrictEqual(E.profilePoints(path, [NaN, 1, 2, 3, 4])[0].elevation, null, 'NaN is no elevation');
    assert.deepStrictEqual(E.profilePoints(path).map((p) => p.elevation), [null, null, null, null, null], 'no elevations at all');
});

test('line of sight: clear, blocked, and raised by the mast', () => {
    const line = (elevs) => E.profilePoints(E.straightPath({ lng: 0, lat: 0 }, { lng: 0.01, lat: 0 }, elevs.length), elevs);
    const flat = line([10, 10, 10, 10, 10]);
    assert.deepStrictEqual(E.computeLineOfSight(flat, 0), { clear: true, maxIntrusionM: 0, totalDistanceM: flat[4].distanceM });
    // A 30 m ridge in the middle of a 10 m plain blocks the view by 30 m…
    const ridge = line([10, 10, 40, 10, 10]);
    const blocked = E.computeLineOfSight(ridge, 0);
    assert.strictEqual(blocked.clear, false);
    near(blocked.maxIntrusionM, 30, 1e-9, 'intrusion');
    // …and a 30 m mast at each end clears it.
    assert.strictEqual(E.computeLineOfSight(ridge, 30).clear, true);
    assert.strictEqual(E.computeLineOfSight(ridge, 29).clear, false);
    // The ends are the observers: a tall end point never blocks itself.
    assert.strictEqual(E.computeLineOfSight(line([10, 5, 5, 5, 100]), 0).clear, true);
    // A hollow under the line is clear; a dome over it is not.
    const hollow = E.computeLineOfSight(line([0, 5, 15, 25, 40]), 0);
    assert.strictEqual(hollow.clear, true);
    assert.strictEqual(hollow.maxIntrusionM, 0, 'nothing rises above the line');
    const dome = E.computeLineOfSight(line([0, 40, 60, 40, 0]), 0);
    assert.strictEqual(dome.clear, false);
    near(dome.maxIntrusionM, 60, 1e-9, 'the dome rises 60 m over the line');
    // A steady ramp is exactly on the line.
    near(E.computeLineOfSight(line([0, 10, 20, 30, 40]), 0).maxIntrusionM, 0, 1e-9, 'a ramp');
    // The mast lifts both ends: a slope between two ends at the same height is blocked.
    assert.strictEqual(E.computeLineOfSight(line([10, 20, 25, 20, 10]), 0).clear, false);
    assert.strictEqual(E.computeLineOfSight(line([10, 20, 25, 20, 10]), 15).clear, true);
    // Only the two ends are known: nothing between them can block the view.
    const ends = E.computeLineOfSight(line([10, null, null, null, 10]), 0);
    assert.strictEqual(ends.clear, true);
    assert.strictEqual(ends.maxIntrusionM, 0);
    // A gap between two known stretches is read as no terrain there.
    const gap = E.computeLineOfSight(line([10, 20, null, 20, 10]), 0);
    assert.strictEqual(gap.clear, false);
    near(gap.maxIntrusionM, 10, 1e-9, 'the known ridge still blocks it');
    assert.strictEqual(E.computeLineOfSight(line([10, null, null]), 0), null, 'one known point: nothing to say');
    assert.strictEqual(E.computeLineOfSight(line([null, null]), 0), null);
    assert.strictEqual(E.computeLineOfSight(line([10, 10, 10]), 0).clear, true, 'the ends only');
});

test('slope along a profile: the grade of a steady climb, in bands', () => {
    // 101 samples, climbing 10 m over the whole line.
    const climb = (sign) => E.profilePoints(E.straightPath({ lng: 0, lat: 0 }, { lng: 0.001, lat: 0 }, 101), Array.from({ length: 101 }, (_, i) => sign * i * 0.1));
    const pts = climb(1);
    const length = pts[100].distanceM;
    const expected = (10 / length) * 100;
    const slopes = E.profileSlopes(pts);
    for (const g of slopes.grades) near(g, expected, 1e-6, 'grade');
    near(slopes.spacingM, length / 100, 1e-6, 'sample spacing');
    near(slopes.windowM, 3 * slopes.spacingM, 1e-6, 'three samples of window on a DEM finer than the sampling');
    const segs = E.slopeSegments(pts, slopes.grades, E.SLOPE_CLASSES);
    assert.strictEqual(segs.length, 100);
    assert.ok(segs.every((s) => s.band === E.slopeClassIndex(expected)), 'one band all along');
    // Downhill reads the same band as uphill.
    const down = E.profileSlopes(climb(-1)).grades;
    for (const g of down) near(g, -expected, 1e-6, 'grade downhill');
    // The middle of a symmetric hill is flat at the top and steep on the flanks.
    const hill = E.profilePoints(E.straightPath({ lng: 0, lat: 0 }, { lng: 0.01, lat: 0 }, 101), Array.from({ length: 101 }, (_, i) => 100 - Math.abs(i - 50) * 2));
    const hs = E.profileSlopes(hill).grades;
    near(hs[50], 0, 1e-6, 'the summit');
    assert.ok(hs[10] > 5 && hs[90] < -5, `flanks ${hs[10]} / ${hs[90]}`);
    near(hs[10], -hs[90], 1e-9, 'the flanks are mirror images');
    assert.deepStrictEqual(E.profileSlopes(E.profilePoints([[0, 0], [0, 1]], [5, 5])).grades, [0, 0], 'a flat pair');
    assert.deepStrictEqual(E.profileSlopes(E.profilePoints([[0, 0], [0, 1]], [5, null])).grades, [null, null], 'one sample is no slope');
    // A DEM read by nearest pixel: runs of equal elevation make the cell the window is sized to.
    const stairs = E.profilePoints(E.straightPath({ lng: 0, lat: 0 }, { lng: 0.001, lat: 0 }, 100), Array.from({ length: 100 }, (_, i) => Math.floor(i / 5) * 5));
    const st = E.profileSlopes(stairs);
    near(st.cellM, st.spacingM * 5, 1e-6, 'the DEM cell is the mean run of equal samples');
    near(st.windowM, 10 * st.spacingM, 1e-6, 'two cells of window');
    // The first and last samples read a half window: one whole cell of rise.
    near(st.grades[0], 5 / st.cellM * 100, 1e-6, 'the first sample');
    near(st.grades[99], st.grades[0], 1e-9, 'the last sample, the same climb');
    // The window is two runs wide: sample 50 reads from the start of its own
    // run to the start of the next one.
    near(st.grades[50], ((55 - 45) / (stairs[55].distanceM - stairs[45].distanceM)) * 100, 1e-6, 'two steps over the window');
    // A DEM finer than the sampling (every sample different) gets three samples of window.
    near(E.profileSlopes(pts).windowM, 3 * slopes.spacingM, 1e-6, 'three samples');
    // One run too long at the end: the mean run is shorter than the last one.
    const ragged = E.profilePoints(E.straightPath({ lng: 0, lat: 0 }, { lng: 0.001, lat: 0 }, 101), Array.from({ length: 101 }, (_, i) => Math.floor(i / 5) * 5));
    near(E.profileSlopes(ragged).cellM, (E.profileSlopes(ragged).spacingM * 101) / 21, 1e-6, '101 samples in 21 runs');
});

test('the four slope schemes, their bands and their units', () => {
    assert.deepStrictEqual(E.SLOPE_SCHEMES.map((s) => s.id), ['default', 'hiking', 'road', 'avalanche']);
    assert.strictEqual(E.slopeScheme('hiking').classes.length, 6);
    assert.strictEqual(E.slopeScheme('nope'), E.SLOPE_SCHEMES[0]);
    assert.strictEqual(E.slopeClassIndex(0), 0);
    assert.strictEqual(E.slopeClassIndex(4.99), 0);
    assert.strictEqual(E.slopeClassIndex(5), 1);
    assert.strictEqual(E.slopeClassIndex(-20), 3);
    assert.strictEqual(E.slopeClassIndex(100, E.slopeScheme('hiking').classes), 5);
    assert.strictEqual(E.slopeClassIndex(39.9, E.slopeScheme('hiking').classes), 4);
    assert.strictEqual(E.slopeClassIndex(40, E.slopeScheme('hiking').classes), 5);
    // The avalanche scheme is read in degrees: 30° is 57.7 % grade.
    const av = E.slopeScheme('avalanche');
    assert.strictEqual(av.unit, '°');
    near(av.classes[1].min, 100 * Math.tan(25 * DEG), 1e-9, 'the 25° band');
    assert.strictEqual(E.slopeClassIndex(58, av.classes), 2, '30° is the 30–35° band');
    assert.strictEqual(E.slopeClassIndex(57, av.classes), 1, '29.7° is the 25–30° band');
    assert.strictEqual(av.classes[0].label, '< 25');
    assert.strictEqual(av.classes[5].label, '> 45');
    assert.strictEqual(E.slopeScheme('road').classes[1].label, '3–6');
    assert.strictEqual(E.formatGrade(10, '%'), '+10.0 %');
    assert.strictEqual(E.formatGrade(-10, '%'), '-10.0 %');
    assert.strictEqual(E.formatGrade(100, '°'), '+45.0°');
    assert.strictEqual(E.formatGrade(0, '%'), '0.0 %');
});

test('the draped line is coloured along the magma ramp, between its own ends', () => {
    const pts = E.profilePoints([[0, 0], [0, 0.5], [0, 1]], [100, null, 200]);
    const colors = E.elevationColors(pts);
    assert.strictEqual(colors[0], 'rgb(0,0,4)');
    assert.strictEqual(colors[1], null);
    assert.strictEqual(colors[2], 'rgb(252,253,191)');
    assert.strictEqual(E.elevationColor(0.5), 'rgb(183,55,121)');
    assert.strictEqual(E.elevationColor(0.25), 'rgb(81,18,124)');
    assert.strictEqual(E.elevationColor(-1), 'rgb(0,0,4)');
    assert.strictEqual(E.elevationColor(2), 'rgb(252,253,191)');
    // The ramp is stretched over the line's own range: 150 is the middle of 100–200.
    assert.strictEqual(E.elevationColors(E.profilePoints([[0, 0], [0, 1]], [100, 200]))[1], 'rgb(252,253,191)');
    assert.strictEqual(E.elevationColors(E.profilePoints([[0, 0], [0, 1]], [1000, 1100]))[1], 'rgb(252,253,191)');
    assert.deepStrictEqual(E.elevationColors(E.profilePoints([[0, 0]], [5])), ['rgb(0,0,4)'], 'one elevation: the low end');
    assert.deepStrictEqual(E.elevationColors(E.profilePoints([[0, 0], [0, 1]], [null, null])), [null, null], 'no elevation, no colour');
});

test('the Plane Slicer paints one side of a level', () => {
    const values = Float32Array.from([0, 10, 20, 30, 40, 50, 60, 70, 80]); // 3×3, row 0 north
    const above = E.slicerPixels(values, 3, { value: 50, side: 'above', color: [255, 0, 0], opacity: 0.5 });
    assert.deepStrictEqual(Array.from(above.subarray(0, 4)), [0, 0, 0, 0], 'the first cell is transparent');
    assert.deepStrictEqual(Array.from(above.subarray(4 * 4, 4 * 4 + 4)), [0, 0, 0, 0], 'the 40 m cell is not');
    assert.deepStrictEqual(Array.from(above.subarray(4 * 5, 4 * 5 + 4)), [255, 0, 0, 128], 'the 50 m cell is painted at half opacity');
    assert.deepStrictEqual(Array.from(above.subarray(4 * 8, 4 * 8 + 4)), [255, 0, 0, 128], 'and so is the 80 m cell');
    const below = E.slicerPixels(values, 3, { value: 50, side: 'below', color: [0, 0, 255], opacity: 1 });
    assert.deepStrictEqual(Array.from(below.subarray(0, 4)), [0, 0, 255, 255]);
    assert.deepStrictEqual(Array.from(below.subarray(4 * 5, 4 * 5 + 4)), [0, 0, 255, 255], 'the level itself counts as below');
    assert.deepStrictEqual(Array.from(below.subarray(4 * 6, 4 * 6 + 4)), [0, 0, 0, 0], 'the 60 m cell is not');
    // No data stays empty; the default opacity is 60 %.
    const hole = E.slicerPixels(Float32Array.from([NaN, 10, 20, 30]), 2, { value: 0, side: 'above', color: [1, 2, 3] });
    assert.deepStrictEqual(Array.from(hole.subarray(0, 4)), [0, 0, 0, 0]);
    assert.deepStrictEqual(Array.from(hole.subarray(4, 8)), [1, 2, 3, 153]);
    assert.strictEqual(E.slicerPixels(values, 3, { value: -1e9, side: 'above', color: [1, 2, 3] }).length, 36);
    assert.strictEqual(E.slicerPixels(values, 3, { value: 1e9, side: 'below', color: [1, 2, 3], opacity: 2 })[3], 255, 'opacity is clamped');
});

test('the zooms the tiles on screen are read at', () => {
    // MapLibre: floor of the zoom, plus the 512 px tile offset.
    assert.strictEqual(E.viewTileZoom(12.7, 512), 12);
    assert.strictEqual(E.viewTileZoom(12.7, 256), 13);
    assert.strictEqual(E.viewTileZoom(12, 512), 12);
    assert.strictEqual(E.viewTileZoom(0.2, 512), 0);
    // Leaflet: 256 px tiles at the snapped zoom; a 512 px source is read one level up.
    assert.strictEqual(E.leafletTileZoom(12.7, 256), 13);
    assert.strictEqual(E.leafletTileZoom(12.4, 256), 12);
    assert.strictEqual(E.leafletTileZoom(12.4, 512), 11);
    assert.strictEqual(E.leafletTileZoom(12.6, 256, 0.25), 12);
    assert.strictEqual(E.leafletTileZoom(12.26, 256, 0.25), 12);
    assert.strictEqual(E.leafletTileZoom(12.13, 256, 0.25), 12);
    assert.strictEqual(E.leafletTileZoom(0.4, 512), 0);
    assert.strictEqual(E.lrmLevel(16), 4);
    assert.strictEqual(E.lrmLevel(20), 4);
    assert.strictEqual(E.lrmLevel(24), 5);
    assert.strictEqual(E.lrmLevel(1), 1);
    assert.strictEqual(E.lrmLevel(0.2), 1);
    assert.strictEqual(E.lrmLevel(256), 6);
    assert.strictEqual(E.lrmLevel(4096), 6);
});

/* ── the samplers, through the real mosaic of js/terrain-export.js ─────── */

/** A DEM source the exporter can read: f(gx, gy, z) is the elevation of the
 *  world pixel (gx, gy) at zoom z. Records every tile asked for. */
function makeSource({ tileSize = 256, maxzoom = 14, minzoom = 0, f, fail }) {
    const fetched = [];
    const tile = (z, x, y) => {
        const data = new Float32Array(tileSize * tileSize);
        for (let j = 0; j < tileSize; j++) for (let i = 0; i < tileSize; i++) data[j * tileSize + i] = f(x * tileSize + i, y * tileSize + j, z);
        return data;
    };
    return {
        fetched,
        tile,
        source: {
            tiles: ['https://example.invalid/{z}/{x}/{y}'],
            encoding: 'terrarium',
            tileSize,
            minzoom,
            maxzoom,
            loadTile: async (z, x, y) => {
                fetched.push([z, x, y]);
                if (fail && fail(z, x, y)) throw new Error('Tile fetch failed (503)');
                return tile(z, x, y);
            }
        }
    };
}
/* Integers, so float32 holds them exactly up to zoom 12. */
const pixelPlane = (gx, gy) => gx + 10 * gy;
/** A deterministic sequence of pseudo-random numbers in [0, 1). */
function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/** The tiles a box of world pixels touches. */
function tilesOf(x0, y0, x1, y1, tileSize) {
    const out = new Set();
    for (let y = Math.floor(y0 / tileSize); y <= Math.floor((y1 - 1) / tileSize); y++) {
        for (let x = Math.floor(x0 / tileSize); x <= Math.floor((x1 - 1) / tileSize); x++) out.add(`${x},${y}`);
    }
    return out;
}

test('sampleWindow: the tiles\' own cells around the point, at the zoom asked for', async () => {
    const { source, fetched } = makeSource({ f: pixelPlane });
    const random = rng(20261217);
    for (let n = 0; n < 60; n++) {
        const z = 4 + Math.floor(random() * 9); // 4…12
        const r = 1 + Math.floor(random() * 24);
        const world = 256 * 2 ** z;
        const lng = -170 + random() * 340, lat = -70 + random() * 140;
        const p = E.worldPixel(lng, lat, world);
        const px = Math.floor(p[0]), py = Math.floor(p[1]);
        fetched.length = 0;
        const result = await E.sampleWindow(source, lng, lat, r, z);
        assert.strictEqual(result.zoom, z, `zoom ${z}`);
        assert.strictEqual(result.resolutionLimited, false);
        assert.strictEqual(result.window.radius, r);
        assert.strictEqual(result.window.data.length, (2 * r + 1) ** 2);
        const side = 2 * r + 1;
        for (let row = 0; row < side; row++) {
            for (let col = 0; col < side; col++) {
                const gx = px - r + col, gy = py - r + row;
                const expected = gx < 0 || gy < 0 || gx >= world || gy >= world ? NaN : pixelPlane(gx, gy);
                const got = result.window.data[row * side + col];
                if (Number.isNaN(expected)) assert.ok(Number.isNaN(got), `cell ${col},${row} beyond the world`);
                else near(got, expected, 1e-3, `cell ${col},${row} at zoom ${z}`);
            }
        }
        near(result.window.resXM, (2 * Math.PI * 6378137 * Math.cos(lat * DEG)) / world, 1e-9, 'cell size');
        assert.strictEqual(result.window.resYM, result.window.resXM);
        // Only the tiles the window touches, each once.
        const touched = tilesOf(px - r, py - r, px + r + 1, py + r + 1, 256);
        assert.ok(touched.size >= 1 && touched.size <= 4, `${touched.size} tiles`);
        const asked = new Set(fetched.map(([tz, tx, ty]) => `${tx},${ty}`));
        assert.strictEqual(fetched.length, asked.size, 'no tile twice');
        assert.deepStrictEqual([...asked].sort(), [...touched].sort(), `tiles fetched at zoom ${z}`);
        assert.ok(fetched.every(([tz]) => tz === z));
    }
});

test('sampleWindow and samplePoint: zoom range, no data, the edge of the world', async () => {
    const hole = (gx, gy) => (gx >= 400 && gx < 420 && gy >= 400 && gy < 420 ? NaN : pixelPlane(gx, gy));
    const { source } = makeSource({ maxzoom: 12, f: hole });
    // A zoom past the pyramid's end is read at its deepest level.
    const deep = await E.sampleWindow(source, 26.1, 44.43, 3, 18);
    assert.strictEqual(deep.zoom, 12);
    assert.strictEqual(deep.resolutionLimited, false);
    // No zoom given: the source's deepest.
    assert.strictEqual((await E.sampleWindow(source, 26.1, 44.43, 3)).zoom, 12);
    // A hole is NaN in the window, and the 3×3 measures have nothing to read.
    const z = 6, world = 256 * 2 ** z;
    const at = (gx, gy) => [(gx / world) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (gy + 0.5)) / world))) * 180) / Math.PI];
    const inside = at(410, 410);
    const w = await E.sampleWindow(source, inside[0], inside[1], 8, z);
    assert.ok(w.window.data.every((v) => Number.isNaN(v)), 'the whole window is inside the hole');
    const m = E.computePointMetrics(w.window);
    assert.strictEqual(m.elevation, null);
    assert.strictEqual(m.slopeDeg, null);
    assert.strictEqual(await E.samplePoint(source, inside[0], inside[1], z), null);
    const edge = await E.sampleWindow(source, inside[0], inside[1], 16, z);
    assert.ok(edge.window.data.some((v) => Number.isNaN(v)) && edge.window.data.some(Number.isFinite), 'the hole\'s rim');
    // Two cells west of the hole: the window reaches into it, the 3×3 under the point does not.
    const rimAt = at(398, 410);
    const rim = E.computePointMetrics((await E.sampleWindow(source, rimAt[0], rimAt[1], 16, z)).window);
    assert.ok(Number.isFinite(rim.elevation) && Number.isFinite(rim.slopeDeg) && rim.slopeDeg > 0, 'a slope on the rim');
    const beside = at(399, 410);
    const inHole = E.computePointMetrics((await E.sampleWindow(source, beside[0], beside[1], 4, z)).window);
    assert.strictEqual(inHole.elevation, 399 + 4100, 'the cell itself is read');
    assert.strictEqual(inHole.slopeDeg, null, 'next to the hole the 3×3 is incomplete');
    // The window is clipped at the antimeridian: cells beyond it are NaN.
    const east = await E.sampleWindow(source, 179.999, 0, 8, z);
    assert.ok(Number.isNaN(east.window.data[8 * 17 + 16]), 'the cell east of the world');
    assert.ok(Number.isFinite(east.window.data[8 * 17 + 8]), 'the cell under the point');
    assert.strictEqual(await E.samplePoint(source, 26.1, 44.43, z), pixelPlane(...E.worldPixel(26.1, 44.43, world).map(Math.floor)));
    // A source with a minimum zoom is read there.
    const shallow = makeSource({ minzoom: 6, maxzoom: 12, f: pixelPlane });
    assert.strictEqual((await E.sampleWindow(shallow.source, 26.1, 44.43, 2, 3)).zoom, 6);
    assert.strictEqual(await E.samplePoint(shallow.source, 26.1, 44.43, 3) === await E.samplePoint(shallow.source, 26.1, 44.43, 6), true, 'read at the shallowest zoom either way');
});

test('samplePath: one mosaic for the whole line, aligned with its samples', async () => {
    const { source, fetched } = makeSource({ f: pixelPlane });
    const z = 12, world = 256 * 2 ** z;
    const coords = E.straightPath({ lng: 26.1, lat: 44.43 }, { lng: 26.11, lat: 44.44 }, 160);
    const values = await E.samplePath(source, coords, z);
    assert.strictEqual(values.length, 160);
    assert.strictEqual(fetched.length, new Set(fetched.map(String)).size, 'no tile twice');
    assert.ok(fetched.length <= 4, `${fetched.length} tiles`);
    coords.forEach((c, i) => {
        const p = E.worldPixel(c[0], c[1], world);
        near(values[i], pixelPlane(Math.floor(p[0]), Math.floor(p[1])), 1e-3, `sample ${i}`);
    });
    assert.deepStrictEqual(await E.samplePath(source, [], z), []);
    // A single point, and a line along a parallel (no height to speak of).
    assert.strictEqual((await E.samplePath(source, [[26.1, 44.43]], z)).length, 1);
    const flat = await E.samplePath(source, E.straightPath({ lng: 26.1, lat: 44.43 }, { lng: 26.2, lat: 44.43 }, 50), z);
    assert.ok(flat.every((v) => Number.isFinite(v)));
    // No data is null.
    const hole = makeSource({ f: () => NaN });
    assert.deepStrictEqual(await E.samplePath(hole.source, coords, z), coords.map(() => null));
});

test('samplePath picks its zoom, lowers it for a long line, and walks down on failure', async () => {
    // No zoom given: the deepest zoom that gives the path a few hundred pixels.
    const auto = makeSource({ maxzoom: 14, f: pixelPlane });
    const short = E.straightPath({ lng: 26.1, lat: 44.43 }, { lng: 26.1005, lat: 44.4305 }, 40);
    await E.samplePath(auto.source, short);
    assert.deepStrictEqual([...new Set(auto.fetched.map(([z]) => z))], [14], 'a short line is read at the source\'s deepest zoom');
    auto.fetched.length = 0;
    const long = E.straightPath({ lng: 20, lat: 44 }, { lng: 40, lat: 46 }, 160);
    await E.samplePath(auto.source, long);
    const zooms = [...new Set(auto.fetched.map(([z]) => z))];
    assert.strictEqual(zooms.length, 1);
    const z = zooms[0];
    const world = 256 * 2 ** z;
    const span = ((40 - 20) / 360) * world;
    assert.ok(span >= 640 && span < 1280, `the box is ${span} px at zoom ${z}`);
    assert.ok(span <= E.MAX_PATH_PX);
    // A forced zoom is lowered only while the box would pass 4096 px a side.
    const forced = makeSource({ maxzoom: 14, f: pixelPlane });
    const values = await E.samplePath(forced.source, long, 14);
    const zf = [...new Set(forced.fetched.map(([fz]) => fz))][0];
    assert.strictEqual(zf, 8);
    const wf = 256 * 2 ** zf;
    long.forEach((c, i) => {
        const p = E.worldPixel(c[0], c[1], wf);
        near(values[i], pixelPlane(Math.floor(p[0]), Math.floor(p[1])), 1e-3, `sample ${i}`);
    });
    // The first zoom cannot be read: the next one down stands in.
    const flaky = makeSource({ maxzoom: 14, f: pixelPlane, fail: (z) => z === 12 });
    const fallback = await E.samplePath(flaky.source, E.straightPath({ lng: 26.1, lat: 44.43 }, { lng: 26.11, lat: 44.44 }, 20), 12);
    assert.deepStrictEqual([...new Set(flaky.fetched.map(([z]) => z))], [12, 11]);
    assert.ok(fallback.every((v) => Number.isFinite(v)));
    // Nothing can be read at all: no elevations, no throw.
    const dead = makeSource({ f: pixelPlane, fail: () => true });
    assert.deepStrictEqual(await E.samplePath(dead.source, [[26.1, 44.43], [26.11, 44.44]], 12), [null, null]);
});

/** The LRM kernel of js/terrain-kernels.js, written out here independently:
 *  the ancestor tile `level` zooms up, padded by one pixel from its
 *  neighbours, sampled bilinearly at the cell. */
function kernelLrm(dem, z, x, y, level) {
    const N = dem.source.tileSize, scale = 2 ** level, stride = N + 2;
    const P = new Float32Array(stride * stride);
    for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
            const t = dem.tile(z - level, (x >> level) + dx, (y >> level) + dy);
            const left = dx < 0 ? N - 1 : 0, right = dx > 0 ? 1 : N;
            const top = dy < 0 ? N - 1 : 0, bottom = dy > 0 ? 1 : N;
            for (let row = top; row < bottom; row++) P.set(t.subarray(row * N + left, row * N + right), (1 + dy * N + row) * stride + 1 + dx * N + left);
        }
    }
    const own = dem.tile(z, x, y), xOff = x % scale, yOff = y % scale;
    const out = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
            const u = (xOff * N + i + 0.5) / scale + 0.5, v = (yOff * N + j + 0.5) / scale + 0.5;
            const a = Math.floor(u), b = Math.floor(v), fx = u - a, fy = v - b, k = b * stride + a;
            const anc = (P[k] * (1 - fx) + P[k + 1] * fx) * (1 - fy) + (P[k + stride] * (1 - fx) + P[k + stride + 1] * fx) * fy;
            out[j * N + i] = own[j * N + i] - anc;
        }
    }
    return out;
}

test('localRelief: the LRM mode\'s own values, cell for cell', async () => {
    const dem = makeSource({ f: pixelPlane });
    const N = 256;
    const random = rng(7);
    for (let n = 0; n < 12; n++) {
        const z = 6 + Math.floor(random() * 7); // 6…12
        const level = 1 + Math.floor(random() * 6); // 1…6
        const x = 3 + Math.floor(random() * (2 ** z - 6)), y = 3 + Math.floor(random() * (2 ** z - 6));
        const expected = kernelLrm(dem, z, x, y, level);
        dem.fetched.length = 0;
        const got = await E.localRelief(dem.source, z, [x * N, y * N, (x + 1) * N, (y + 1) * N], N, N, level);
        assert.strictEqual(got.length, N * N);
        let worst = 0;
        for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - expected[i]));
        assert.ok(worst < 0.02, `tile ${z}/${x}/${y} level ${level}: worst difference ${worst}`);
        // The tile itself, and ancestor tiles no further than the halo.
        assert.ok(dem.fetched.some(([fz, fx, fy]) => fz === z && fx === x && fy === y), 'the tile');
        const ancestors = dem.fetched.filter(([fz]) => fz === z - level);
        assert.ok(ancestors.length >= 1 && ancestors.length <= 4, `${ancestors.length} ancestor tiles`);
    }
    // Flat ground has no relief; a plane in world space has none either (the
    // ancestor of a plane is the same plane).
    const flat = makeSource({ f: () => 500 });
    assert.ok((await E.localRelief(flat.source, 8, [256, 256, 512, 512], 256, 256, 4)).every((v) => v === 0));
    const worldPlane = makeSource({ f: (gx, gy, z) => 100 + (3000 * (gx + 0.5)) / (256 * 2 ** z) + (9000 * (gy + 0.5)) / (256 * 2 ** z) });
    const planeLrm = await E.localRelief(worldPlane.source, 9, [700, 900, 956, 1156], 256, 256, 3);
    assert.ok(planeLrm.every((v) => Math.abs(v) < 0.01), 'a plane has no local relief');
    // The level is limited by the source's shallowest zoom: there, no relief.
    const shallow = makeSource({ minzoom: 8, maxzoom: 12, f: pixelPlane });
    assert.ok((await E.localRelief(shallow.source, 8, [256, 256, 512, 512], 256, 256, 4)).every((v) => v === 0));
    // No data stays NaN.
    const hole = makeSource({ f: (gx, gy) => (gx >= 300 && gx < 310 ? NaN : 100) });
    const withHole = await E.localRelief(hole.source, 8, [256, 256, 512, 512], 256, 256, 2);
    assert.ok(withHole.some(Number.isNaN) && withHole.some((v) => v === 0), 'NaN in the hole, zero outside it');
});

test('lrmAt: the height against the local mean under a point', async () => {
    const spike = makeSource({ f: (gx, gy, z) => (z === 10 && gx === 1500 && gy === 1300 ? 60 : 0) });
    const z = 10, world = 256 * 2 ** z;
    const at = (gx, gy) => [(gx / world) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (gy + 0.5)) / world))) * 180) / Math.PI];
    const p = at(1500, 1300);
    const expected = kernelLrm(spike, z, 1500 >> 8, 1300 >> 8, 3)[(1300 % 256) * 256 + (1500 % 256)];
    near(await E.lrmAt(spike.source, p[0], p[1], 8, z), expected, 0.02, 'the tower stands over its neighbourhood');
    assert.strictEqual(expected, 60, '60 m above flat ground');
    // A pit: the same cell 60 m below.
    const pit = makeSource({ f: (gx, gy, z) => (z === 10 && gx === 1500 && gy === 1300 ? -60 : 0) });
    near(await E.lrmAt(pit.source, p[0], p[1], 8, z), -60, 0.02, 'a pit');
    // One pixel east of the tower: the ancestor cell that holds the tower is 1/8 of the way in.
    const beside = at(1501, 1300);
    near(await E.lrmAt(spike.source, beside[0], beside[1], 8, z), kernelLrm(spike, z, 1500 >> 8, 1300 >> 8, 3)[(1300 % 256) * 256 + (1501 % 256)], 0.02, 'next to the tower');
    const plain = at(1600, 1400);
    near(await E.lrmAt(spike.source, plain[0], plain[1], 8, z), kernelLrm(spike, z, 1600 >> 8, 1400 >> 8, 3)[(1400 % 256) * 256 + (1600 % 256)], 0.02, 'flat ground');
    assert.strictEqual(await E.lrmAt(spike.source, plain[0], plain[1], 8, z), 0);
    assert.strictEqual(await E.lrmAt(makeSource({ f: () => NaN }).source, p[0], p[1], 8, z), null);
});

test('slicerTile: absolute and LRM references, overzoom, the edge of the world', async () => {
    // Steps: columns 0–63 and 128–191 of every tile are 100 m, the rest 0 m.
    const high = (i) => (i % 128 < 64 ? 100 : 0);
    const stepped = makeSource({ maxzoom: 8, f: (gx) => high(gx % 256) });
    const above = await E.slicerTile(stepped.source, 5, 9, 12, { value: 50, side: 'above', color: [10, 20, 30], opacity: 1, reference: 'absolute' });
    assert.strictEqual(above.width, 256);
    assert.strictEqual(above.height, 256);
    assert.strictEqual(above.zoom, 5);
    for (let i = 0; i < 256; i++) {
        const cell = Array.from(above.data.subarray(i * 4, i * 4 + 4));
        assert.deepStrictEqual(cell, high(i) === 100 ? [10, 20, 30, 255] : [0, 0, 0, 0], `column ${i}`);
    }
    const below = await E.slicerTile(stepped.source, 5, 9, 12, { value: 50, side: 'below', color: [0, 0, 255], opacity: 0.6, reference: 'absolute' });
    assert.deepStrictEqual(Array.from(below.data.subarray(0, 4)), [0, 0, 0, 0]);
    assert.deepStrictEqual(Array.from(below.data.subarray(4 * 100, 4 * 100 + 4)), [0, 0, 255, 153]);
    assert.deepStrictEqual(Array.from(below.data.subarray(4 * 150, 4 * 150 + 4)), [0, 0, 0, 0]);
    assert.strictEqual(stepped.fetched.length, 2, 'one tile per read');
    // Past the pyramid's end the ancestor stands in, stretched over the tile.
    stepped.fetched.length = 0;
    const over = await E.slicerTile(stepped.source, 9, 19, 25, { value: 50, side: 'above', color: [1, 1, 1], opacity: 1, reference: 'absolute' });
    assert.strictEqual(over.zoom, 8);
    assert.strictEqual(over.width, 256);
    assert.ok(stepped.fetched.every(([z]) => z === 8));
    // The tile is the east half of a zoom-8 tile, stretched twice: its columns
    // 0–127 are the high band, 128–255 the low one.
    assert.deepStrictEqual(Array.from(over.data.subarray(4 * 100, 4 * 100 + 4)), [1, 1, 1, 255]);
    assert.deepStrictEqual(Array.from(over.data.subarray(4 * 200, 4 * 200 + 4)), [0, 0, 0, 0]);
    // Outside the world there is no tile.
    assert.strictEqual(await E.slicerTile(stepped.source, 5, -1, 12, { value: 0, side: 'above', color: [1, 1, 1], opacity: 1, reference: 'absolute' }), null);
    assert.strictEqual(await E.slicerTile(stepped.source, 5, 32, 12, { value: 0, side: 'above', color: [1, 1, 1], opacity: 1, reference: 'absolute' }), null);
    assert.strictEqual(await E.slicerTile(stepped.source, 5, 9, 32, { value: 0, side: 'above', color: [1, 1, 1], opacity: 1, reference: 'absolute' }), null);

    // The LRM reference: the painted cells are the kernel's own.
    const wavy = (gx, gy) => 100 * Math.sin(gx / 23) + 100 * Math.cos(gy / 31);
    const dem = makeSource({ f: wavy });
    const lrm = await E.slicerTile(dem.source, 9, 77, 130, { value: 0, side: 'above', color: [9, 8, 7], opacity: 1, reference: 'lrm', lrmRadius: 16 });
    const expected = kernelLrm(dem, 9, 77, 130, 4);
    let overMean = 0;
    for (let i = 0; i < expected.length; i++) {
        const painted = lrm.data[i * 4 + 3] === 255;
        assert.strictEqual(painted, expected[i] >= 0, `cell ${i}: ${expected[i]}`);
        if (painted) { overMean++; assert.deepStrictEqual(Array.from(lrm.data.subarray(i * 4, i * 4 + 3)), [9, 8, 7]); }
    }
    assert.ok(overMean > 1000 && overMean < expected.length - 1000, `${overMean} of ${expected.length} cells above the local mean`);
    assert.ok(dem.fetched.some(([z]) => z === 9) && dem.fetched.some(([z]) => z === 5), 'the tile and its ancestor 4 levels up');
    // 512 px tiles: the same cells, on the source's own grid.
    const big = makeSource({ tileSize: 512, f: wavy });
    const bigLrm = await E.slicerTile(big.source, 8, 40, 60, { value: 0, side: 'above', color: [1, 1, 1], opacity: 1, reference: 'lrm', lrmRadius: 8 });
    assert.strictEqual(bigLrm.width, 512);
    const bigExpected = kernelLrm(big, 8, 40, 60, 3);
    let painted = 0;
    for (let i = 0; i < bigExpected.length; i++) {
        assert.strictEqual(bigLrm.data[i * 4 + 3] === 255, bigExpected[i] >= 0, `512 px cell ${i}`);
        if (bigExpected[i] >= 0) painted++;
    }
    assert.ok(painted > 0 && painted < bigExpected.length);
});

test('demSource: the source whose shading is on screen, else the DEM of the 3D view', async () => {
    const aws = { id: 'detectlab-dem', provider: 'aws-terrarium', label: 'AWS', tiles: ['https://a/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, minzoom: 0, maxzoom: 15, attribution: 'AWS' };
    globalThis.DetectLabLayers = { terrainSource: () => aws };
    globalThis.terrainRasterSources = () => ({
        mapterhorn: { sparse: true, tiles: ['https://m/{z}/{x}/{y}.webp'], encoding: 'terrarium', tileSize: 512, maxzoom: 18 },
        esri: { tiles: ['https://e/{z}/{y}/{x}'], encoding: 'lerc', tileSize: 256, maxzoom: 16 },
        gem15: { protocol: 'gem15', minzoom: 7, maxzoom: 13, load: async (coords) => new Float32Array(65536).fill(coords.z) },
        keyed: { tiles: ['https://k/{z}/{x}/{y}'], encoding: 'mapbox', missingKey: true },
        empty: { tiles: [], encoding: 'terrarium' }
    });
    const m = E.demSource('mapterhorn');
    assert.strictEqual(m.id, 'mapterhorn');
    assert.strictEqual(m.tileSize, 512);
    assert.strictEqual(m.maxzoom, 18);
    assert.strictEqual(m.minzoom, 0);
    assert.strictEqual(m.encoding, 'terrarium');
    assert.strictEqual(E.demSource('esri').encoding, 'lerc');
    const gem = E.demSource('gem15');
    assert.strictEqual(typeof gem.loadTile, 'function');
    assert.strictEqual((await gem.loadTile(9, 1, 2))[0], 9, 'a source that loads its own tiles is read through loadTile');
    assert.strictEqual(gem.minzoom, 7);
    // Unreadable or unknown ids fall back to the DEM the 3D view drapes.
    for (const id of ['keyed', 'empty', 'nope', undefined]) {
        const s = E.demSource(id);
        assert.strictEqual(s.id, 'detectlab-dem');
        assert.strictEqual(s.tiles[0], 'https://a/{z}/{x}/{y}.png');
        assert.strictEqual(s.label, 'AWS');
        assert.strictEqual(s.attribution, 'AWS');
    }
    // A 3D DEM that needs a key nobody set: nothing to read.
    globalThis.DetectLabLayers = { terrainSource: () => ({ ...aws, missingKey: true }) };
    assert.strictEqual(E.demSource(), null);
    delete globalThis.DetectLabLayers;
    delete globalThis.terrainRasterSources;
    assert.strictEqual(E.demSource(), null);
    assert.strictEqual(E.demSource('mapterhorn'), null);
    // The returned source is a copy: editing it does not touch the registry's.
    globalThis.DetectLabLayers = { terrainSource: () => aws };
    const copy = E.demSource();
    copy.tiles.push('x');
    assert.strictEqual(aws.tiles.length, 1);
    delete globalThis.DetectLabLayers;
});

test('reading without an exporter, or without a source, says so', async () => {
    const saved = globalThis.DetectLabTerrainExport;
    delete globalThis.DetectLabTerrainExport;
    try {
        await assert.rejects(E.samplePoint({ tileSize: 256, maxzoom: 5 }, 0, 0, 3), /terrain-export/);
        await assert.rejects(E.sampleWindow({ tileSize: 256, maxzoom: 5 }, 0, 0, 2, 3), /terrain-export/);
        await assert.rejects(E.lrmAt({ tileSize: 256, maxzoom: 5 }, 0, 0, 8, 3), /terrain-export/);
        await assert.rejects(E.slicerTile({ tileSize: 256, maxzoom: 5 }, 3, 1, 1, { value: 0, side: 'above' }), /terrain-export/);
    } finally { globalThis.DetectLabTerrainExport = saved; }
    await assert.rejects(E.sampleWindow(null, 0, 0, 2, 3), /No elevation source/);
    await assert.rejects(E.samplePath(null, [[0, 0], [1, 1]], 3), /No elevation source/);
    await assert.rejects(E.slicerTile(null, 3, 1, 1, { value: 0, side: 'above' }), /No elevation source/);
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ✓ ' + name);
        } catch (error) {
            failed++;
            console.log('  ✗ ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, 5).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
