'use strict';
// The Tools' sun geometry and routing helpers (js/tools-solar.js,
// js/tools-routing.js): the closed-form astronomy, the clock conversions, the
// shadow solver in both directions, and the two routing clients' pure halves.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

globalThis.window = globalThis;
// The vendored tz-lookup is a plain browser script: it defines a global
// function rather than exporting one.
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'js/vendor/tz-lookup.js'), 'utf8'), { filename: 'tz-lookup.js' });
const S = require('./js/tools-solar.js');
const R = require('./js/tools-routing.js');

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('solar noon at the equinox: the sun is due south, as high as the latitude', () => {
    for (const lat of [-60, -23.45, 0, 15, 45, 66]) {
        const p = S.solarPosition(lat, 0, 80, 12); // day 80 ≈ March 21
        // Due south where the latitude is north of the sun's declination, due north where it is south of it.
        const declination = S.solarDeclination(80);
        near(p.azimuth, lat >= declination ? 180 : 0, 0.5, `azimuth at ${lat}°`);
        near(p.altitude, 90 - Math.abs(lat - declination), 0.3, `altitude at ${lat}°`);
    }
});

test('the June solstice at noon: 23.45° higher than the equinox, and overhead in the tropics', () => {
    near(S.solarDeclination(172), 23.45, 0.02, 'declination at the June solstice');
    near(S.solarDeclination(355), -23.45, 0.02, 'declination at the December solstice');
    near(S.solarPosition(45, 0, 172, 12).altitude, 68.45, 0.1, 'noon altitude at 45°N');
    near(S.solarPosition(23.45, 0, 172, 12).altitude, 90, 0.1, 'noon altitude on the tropic');
    near(S.solarPosition(45, 0, 172, 12).azimuth, 180, 1e-4, 'still due south at noon');
});

test('morning sun in the east, afternoon sun in the west, symmetric about noon', () => {
    const am = S.solarPosition(45, 0, 172, 8);
    const pm = S.solarPosition(45, 0, 172, 16);
    assert.ok(am.azimuth > 0 && am.azimuth < 180, `morning azimuth ${am.azimuth}`);
    assert.ok(pm.azimuth > 180 && pm.azimuth < 360, `afternoon azimuth ${pm.azimuth}`);
    near(am.azimuth + pm.azimuth, 360, 1e-9, 'azimuths mirror');
    near(am.altitude, pm.altitude, 1e-9, 'altitudes mirror');
    assert.ok(S.solarPosition(45, 0, 172, 0).altitude < 0, 'midnight is below the horizon');
});

test('inverseSunPosition inverts solarPosition (day, hour) for every latitude, day and hour', () => {
    let worstAltitude = 0, worstAzimuth = 0;
    for (const lat of [-70, -45, -10, 0, 23.45, 45, 60]) {
        for (const day of [1, 80, 172, 266, 355]) {
            for (const hour of [5, 8.5, 12, 15.25, 19]) {
                const sun = S.solarPosition(lat, 0, day, hour);
                if (sun.altitude <= 0) continue; // below the horizon: no light to solve for
                const back = S.inverseSunPosition(lat, sun.azimuth, sun.altitude, day);
                const again = S.solarPosition(lat, 0, back.dayOfYearExact, back.hourLocalSolar);
                worstAltitude = Math.max(worstAltitude, Math.abs(again.altitude - sun.altitude));
                // Near the zenith the azimuth is whatever a rounding error makes of it.
                if (sun.altitude < 85) worstAzimuth = Math.max(worstAzimuth, Math.abs(again.azimuth - sun.azimuth));
                near(back.hourLocalSolar, hour, 1e-6, `hour at ${lat}/${day}/${hour}`);
                // The same sun position is reached on two days a year; the
                // reference day only has to be one of them.
                assert.ok(Math.abs(back.dayOfYear - day) <= 1, `day ${back.dayOfYear} vs ${day}`);
            }
        }
    }
    assert.ok(worstAltitude < 1e-6, `altitude round trip error ${worstAltitude}`);
    assert.ok(worstAzimuth < 1e-4, `azimuth round trip error ${worstAzimuth}`);
});

test('inverseSunPosition: two candidate days, the nearer to the reference wins; none beyond the tropics', () => {
    // An altitude of 60° due south at 45°N implies a declination of 15°: May 1
    // on the way up, August 11 on the way down. The reference day decides.
    const may = S.inverseSunPosition(45, 180, 60, 130);
    const august = S.inverseSunPosition(45, 180, 60, 230);
    assert.notStrictEqual(may.dayOfYear, august.dayOfYear);
    near(may.dayOfYear, 121, 1, 'a reference in May gives May 1');
    near(august.dayOfYear, 223, 1, 'a reference in August gives August 11');
    // A reference exactly between the two is a tie: the first candidate wins.
    assert.strictEqual(S.inverseSunPosition(45, 180, 60, 172).dayOfYear, may.dayOfYear);
    // 80° up at 45°N implies a declination of 35°: the sun never gets there.
    const impossible = S.inverseSunPosition(45, 180, 80, 172);
    assert.strictEqual(impossible.impossible, true);
    assert.strictEqual(S.inverseSunPosition(45, 180, 68.45, 172).impossible, false);
});

test('dayLength: 12 h at the equinox, long days in June, polar day and night', () => {
    const equinox = S.dayLength(45, 80);
    near(equinox.sunrise, 6, 0.15, 'equinox sunrise');
    near(equinox.sunset, 18, 0.15, 'equinox sunset');
    const june = S.dayLength(45, 172);
    assert.ok(june.sunrise < 5 && june.sunset > 19, `June day ${june.sunrise}–${june.sunset}`);
    assert.strictEqual(S.dayLength(80, 172).polarDay, true);
    assert.strictEqual(S.dayLength(80, 355).polarNight, true);
    assert.strictEqual(S.dayLength(-80, 172).polarNight, true);
    assert.strictEqual(S.dayLength(0, 172).polarDay, false);
});

test('the reachable sky: the envelope and the single-point test agree', () => {
    const envelope = S.yearlySunEnvelope(45, 72, 90);
    // The sun is never due north at 45°N, so those azimuths have no entry.
    assert.ok(envelope.upper.length > 40 && envelope.upper.length < 73, `upper entries ${envelope.upper.length}`);
    assert.ok(!envelope.upper.some((p) => p.azimuth === 0), 'no sun due north at 45°N');
    const noon = envelope.upper.find((p) => Math.abs(p.azimuth - 180) < 1e-9);
    near(noon.elevation, 68.45, 0.6, 'highest sun due south');
    for (const p of envelope.upper) assert.strictEqual(S.isSunPositionReachable(45, p.azimuth, p.elevation, 0.01), true);
    // Every entry of the envelope is a boundary: one degree higher is out of reach.
    for (const p of envelope.upper) if (p.elevation < 89) assert.strictEqual(S.isSunPositionReachable(45, p.azimuth, p.elevation + 1.5), false);
    assert.strictEqual(S.isSunPositionReachable(45, 180, 68), true);
    assert.strictEqual(S.isSunPositionReachable(45, 180, 75), false);
    assert.strictEqual(S.isSunPositionReachable(45, 0, 10), false);
    assert.strictEqual(S.isSunPositionReachable(23.45, 0, 90), true, 'the zenith is reachable on the tropic');
    assert.strictEqual(S.isSunPositionReachable(30, 0, 90), false, 'and not at 30°N');
    assert.strictEqual(S.isSunPositionReachable(23.45, 0, 89), false, 'one degree off the zenith toward the north is not');
});

test('days and hours: formatting and conversion', () => {
    assert.strictEqual(S.formatDayOfYear(121), 'May 1');
    assert.strictEqual(S.formatDayOfYear(1), 'Jan 1');
    assert.strictEqual(S.formatDayOfYear(365), 'Dec 31');
    assert.strictEqual(S.dayOfYearFromDate(new Date(2026, 4, 1)), 121);
    assert.strictEqual(S.dayOfYearFromDate(new Date(2026, 11, 31)), 365);
    assert.strictEqual(S.formatHour(6.5), '06:30');
    assert.strictEqual(S.formatHour(23.999), '24:00');
    assert.strictEqual(S.formatHour(0), '00:00');
});

test('the clock: UTC and the real local clock both convert to solar time and back', () => {
    // Bucharest, 26.1°E: UTC+2 in winter, UTC+3 in summer.
    assert.strictEqual(S.timezoneAt(44.43, 26.1), 'Europe/Bucharest');
    near(S.utcOffsetHoursAt(44.43, 26.1, S.utcInstantForDayOfYear(15)), 2, 1e-9, 'January offset');
    near(S.utcOffsetHoursAt(44.43, 26.1, S.utcInstantForDayOfYear(200)), 3, 1e-9, 'July offset');
    near(S.utcOffsetHours('Asia/Kolkata', S.utcInstantForDayOfYear(200)), 5.5, 1e-9, 'half-hour offset');
    // Solar noon at 26.1°E is 12:00 − 26.1/15 h UTC = 10:16 UTC.
    near(S.solarHourFromClock(44.43, 26.1, 200, 10.26, 'utc'), 12, 0.01, 'solar noon in UTC');
    near(S.solarHourFromClock(44.43, 26.1, 200, 13.26, 'local'), 12, 0.01, 'solar noon on the July clock');
    near(S.solarHourFromClock(44.43, 26.1, 15, 12.26, 'local'), 12, 0.01, 'solar noon on the January clock');
    for (const mode of ['utc', 'local']) {
        for (const hour of [0, 6.25, 12, 18.75, 23.5]) {
            const solar = S.solarHourFromClock(44.43, 26.1, 200, hour, mode);
            near(S.clockHourFromSolar(44.43, 26.1, 200, solar, mode), hour, 1e-9, `${mode} round trip at ${hour}`);
        }
    }
    // The same sun at the same moment reads differently on the two clocks.
    const utc = S.solarHourFromClock(44.43, 26.1, 200, 9, 'utc');
    const local = S.solarHourFromClock(44.43, 26.1, 200, 12, 'local');
    near(utc, local, 1e-9, '09:00 UTC is 12:00 local in July');
});

test('forward shadow: height / tan(altitude), and no shadow once the sun is down', () => {
    near(S.forwardShadow(10, 45), 10, 1e-9, '45° sun');
    near(S.forwardShadow(10, 30), 17.320508, 1e-6, '30° sun');
    assert.strictEqual(S.forwardShadow(10, 0), null);
    assert.strictEqual(S.forwardShadow(10, -5), null);
    assert.strictEqual(S.forwardShadow(0, 30), 0);
});

test('the shadow points away from the sun, on the flat approximation', () => {
    const base = { lng: 26.1, lat: 44.43 };
    // Sun in the south-east (135°), 30° up: the shadow runs north-west, 17.32 m for a 10 m object.
    const tip = S.shadowTip(base, 135, 30, 10);
    const measured = S.distanceAndBearing(base, tip);
    near(measured.distanceM, 17.320508, 1e-3, 'shadow length');
    near(measured.bearingDeg, 315, 0.01, 'shadow bearing');
    assert.ok(tip.lat > base.lat && tip.lng < base.lng, 'north-west of the base');
    assert.strictEqual(S.shadowTip(base, 135, 0, 10), null);
});

test('reverse shadow: base, tip and height give back the sun, the day and the hour', () => {
    const base = { lng: 26.1, lat: 44.43 };
    const day = 172, hour = 9.5;
    const sun = S.solarPosition(base.lat, base.lng, day, hour);
    const tip = S.shadowTip(base, sun.azimuth, sun.altitude, 12);
    const solved = S.reverseShadow(base, tip, 12, day);
    near(solved.distanceM, S.forwardShadow(12, sun.altitude), 0.01, 'shadow length');
    near(solved.elevationDeg, sun.altitude, 0.01, 'sun altitude');
    near(solved.azimuthDeg, sun.azimuth, 0.01, 'sun azimuth');
    near(solved.hourLocalSolar, hour, 0.01, 'solar hour');
    assert.ok(Math.abs(solved.dayOfYear - day) <= 1, `day ${solved.dayOfYear}`);
    // The two clicked points must be a real shadow.
    assert.strictEqual(S.reverseShadow(base, base, 12, day), null);
    assert.strictEqual(S.reverseShadow(base, tip, 0, day), null);
    assert.strictEqual(S.reverseShadow(null, tip, 12, day), null);
});

test('routing: precision-6 polylines decode to what was encoded', () => {
    const encode = (coords) => {
        let prevLat = 0, prevLng = 0, out = '';
        const part = (value) => {
            let v = value < 0 ? ~(value << 1) : (value << 1), chunk = '';
            while (v >= 0x20) { chunk += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
            return chunk + String.fromCharCode(v + 63);
        };
        for (const [lng, lat] of coords) {
            const ilat = Math.round(lat * 1e6), ilng = Math.round(lng * 1e6);
            out += part(ilat - prevLat) + part(ilng - prevLng);
            prevLat = ilat; prevLng = ilng;
        }
        return out;
    };
    const coords = [[26.1025, 44.4268], [26.0987, 44.4301], [26.0912, 44.4355], [26.085, 44.44]];
    assert.deepStrictEqual(R.decodePolyline6(encode(coords)), coords);
    assert.deepStrictEqual(R.decodePolyline6(''), []);
});

test('routing: both services are asked the same way, and their answers parse', () => {
    const a = { lng: 26.1025, lat: 44.4268 }, b = { lng: 26.085, lat: 44.44 };
    const brouter = R.routeUrl('brouter', 'foot', a, b);
    assert.ok(brouter.startsWith('https://brouter.de/brouter?lonlats=26.1025,44.4268|26.085,44.44&profile=hiking-mountain'), brouter);
    assert.ok(brouter.endsWith('&alternativeidx=0&format=geojson'));
    assert.ok(R.routeUrl('brouter', 'bike', a, b).includes('profile=trekking'));
    assert.ok(R.routeUrl('brouter', 'car', a, b).includes('profile=car-fast'));
    const valhalla = R.routeUrl('valhalla', 'bike', a, b);
    assert.ok(valhalla.startsWith('https://valhalla1.openstreetmap.de/route?json='), valhalla);
    const body = JSON.parse(decodeURIComponent(valhalla.split('json=')[1]));
    assert.deepStrictEqual(body.locations, [{ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng }]);
    assert.strictEqual(body.costing, 'bicycle');
    assert.strictEqual(body.directions_options.units, 'kilometers');

    const brouterAnswer = { features: [{ geometry: { type: 'LineString', coordinates: [[26.1, 44.42], [26.09, 44.43]] }, properties: { 'track-length': 1234.5 } }] };
    assert.deepStrictEqual(R.parseRoute('brouter', brouterAnswer), { coords: [[26.1, 44.42], [26.09, 44.43]], distanceM: 1234.5 });
    const valhallaAnswer = { trip: { legs: [{ shape: '_p~iF~ps|U_ulLnnqC' }], summary: { length: 2.5 } } };
    const parsed = R.parseRoute('valhalla', valhallaAnswer);
    assert.strictEqual(parsed.coords.length, 2);
    // The well-known "_p~iF~ps|U_ulLnnqC" is 38.5, −120.2 at precision 5; at
    // precision 6 the same characters are a tenth of that.
    near(parsed.coords[0][0], -12.02, 1e-6, 'first longitude');
    near(parsed.coords[0][1], 3.85, 1e-6, 'first latitude');
    assert.strictEqual(parsed.distanceM, 2500);
    assert.throws(() => R.parseRoute('brouter', { features: [] }), /no route/);
    assert.throws(() => R.parseRoute('valhalla', { trip: { legs: [] } }), /no route/);
});

test('routing: a path is resampled evenly, and measured along the ground', () => {
    const line = [[0, 0], [1, 0]];
    const five = R.resamplePath(line, 5);
    assert.strictEqual(five.length, 5);
    assert.deepStrictEqual(five[0], [0, 0]);
    assert.deepStrictEqual(five[4], [1, 0]);
    near(five[2][0], 0.5, 1e-12, 'middle sample');
    // Corners are kept: a resampled L stays on the L.
    const corner = R.resamplePath([[0, 0], [1, 0], [1, 1]], 3);
    assert.deepStrictEqual(corner, [[0, 0], [1, 0], [1, 1]]);
    assert.deepStrictEqual(R.resamplePath([[5, 5]], 4), [[5, 5]]);
    assert.deepStrictEqual(R.resamplePath(line, 1), [[0, 0]]);
    // One degree of latitude is about 111.2 km.
    near(R.pathLength([[0, 0], [0, 1]]), 111195, 20, 'one degree of latitude');
    near(R.pathLength([[0, 0], [0, 0.5], [0, 1]]), R.pathLength([[0, 0], [0, 1]]), 1e-6, 'split in two');
});

let failed = 0;
for (const [name, fn] of tests) {
    try {
        fn();
        console.log('  ✓ ' + name);
    } catch (error) {
        failed++;
        console.log('  ✗ ' + name + '\n      ' + (error && error.message));
    }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
