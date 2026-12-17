'use strict';
// The routing helpers (js/tools-routing.js): the two request URLs, the two
// answer formats, the polyline decoder and the resampling of a route.
const assert = require('assert');
const R = require('./js/tools-routing.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const A = { lng: 25.1, lat: 45.1 };
const B = { lng: 25.2, lat: 45.2 };

/** The encoder of Google's polyline algorithm, so the decoder can be checked both ways. */
function encodePolyline6(coords) {
    let lat = 0, lng = 0, out = '';
    const part = (value) => {
        let v = (value << 1) ^ (value >> 31);
        let chunk = '';
        while (v >= 0x20) { chunk += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>>= 5; }
        return chunk + String.fromCharCode(v + 63);
    };
    coords.forEach(([x, y]) => {
        const lat6 = Math.round(y * 1e6), lng6 = Math.round(x * 1e6);
        out += part(lat6 - lat) + part(lng6 - lng);
        lat = lat6; lng = lng6;
    });
    return out;
}

test('the polyline decoder: the documented example, and a round trip at precision 6', () => {
    // The example from the polyline documentation, written for precision 5:
    // (38.5, -120.2), (40.7, -120.95), (43.252, -126.453). Read at precision 6
    // every coordinate is a tenth of that.
    const decoded = R.decodePolyline6('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    assert.strictEqual(decoded.length, 3);
    near(decoded[0][0], -12.02, 1e-9, 'lng');
    near(decoded[0][1], 3.85, 1e-9, 'lat');
    near(decoded[2][0], -12.6453, 1e-9, 'lng');
    near(decoded[2][1], 4.3252, 1e-9, 'lat');
    near(decoded[1][0], -12.095, 1e-9, 'lng');
    near(decoded[1][1], 4.07, 1e-9, 'lat');

    const coords = [[25.1, 45.1], [25.123456, 45.2], [24.9, 45.05], [-0.1276, 51.5072], [0, 0], [25.1, 45.1]];
    const back = R.decodePolyline6(encodePolyline6(coords));
    assert.strictEqual(back.length, coords.length);
    coords.forEach(([x, y], i) => {
        near(back[i][0], x, 1e-6, 'lng ' + i);
        near(back[i][1], y, 1e-6, 'lat ' + i);
    });
    assert.deepStrictEqual(R.decodePolyline6(''), []);
});

test('the BRouter request: the two points, the profile of the travel mode', () => {
    const foot = R.routeUrl('brouter', 'foot', A, B);
    assert.strictEqual(foot, 'https://brouter.de/brouter?lonlats=25.1,45.1|25.2,45.2&profile=hiking-mountain&alternativeidx=0&format=geojson');
    assert.ok(R.routeUrl('brouter', 'bike', A, B).includes('profile=trekking'));
    assert.ok(R.routeUrl('brouter', 'car', A, B).includes('profile=car-fast'));
    assert.ok(R.routeUrl('brouter', 'hovercraft', A, B).includes('profile=hiking-mountain'), 'an unknown mode walks');
    assert.deepStrictEqual(R.BROUTER_PROFILE, { foot: 'hiking-mountain', bike: 'trekking', car: 'car-fast' });
});

test('the Valhalla request: its parameters on the query string of the numbered backend', () => {
    const url = R.routeUrl('valhalla', 'bike', A, B);
    assert.ok(url.startsWith('https://valhalla1.openstreetmap.de/route?json='), url);
    const body = JSON.parse(decodeURIComponent(url.split('?json=')[1]));
    assert.deepStrictEqual(body, {
        locations: [{ lat: 45.1, lon: 25.1 }, { lat: 45.2, lon: 25.2 }],
        costing: 'bicycle',
        directions_options: { units: 'kilometers' }
    });
    assert.strictEqual(JSON.parse(decodeURIComponent(R.routeUrl('valhalla', 'car', A, B).split('?json=')[1])).costing, 'auto');
    assert.strictEqual(JSON.parse(decodeURIComponent(R.routeUrl('valhalla', 'foot', A, B).split('?json=')[1])).costing, 'pedestrian');
    assert.deepStrictEqual(R.VALHALLA_COSTING, { foot: 'pedestrian', bike: 'bicycle', car: 'auto' });
});

test('a BRouter answer: the first feature\'s line and its track length', () => {
    const data = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', properties: { 'track-length': 1234.5 }, geometry: { type: 'LineString', coordinates: [[25.1, 45.1], [25.15, 45.13], [25.2, 45.2]] } },
            { type: 'Feature', properties: { 'track-length': 9999 }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }
        ]
    };
    const route = R.parseRoute('brouter', data);
    assert.deepStrictEqual(route.coords, [[25.1, 45.1], [25.15, 45.13], [25.2, 45.2]]);
    assert.strictEqual(route.distanceM, 1234.5);
    const noLength = R.parseRoute('brouter', { features: [{ properties: {}, geometry: { coordinates: [[1, 2], [3, 4]] } }] });
    assert.strictEqual(noLength.distanceM, null, 'a line without a length is still a route');
    assert.throws(() => R.parseRoute('brouter', { features: [] }), /no route between these points/);
    assert.throws(() => R.parseRoute('brouter', null), /no route between these points/);
});

test('a Valhalla answer: every leg\'s shape, and the summary length in metres', () => {
    const leg1 = encodePolyline6([[25.1, 45.1], [25.15, 45.15]]);
    const leg2 = encodePolyline6([[25.15, 45.15], [25.2, 45.2]]);
    const route = R.parseRoute('valhalla', { trip: { legs: [{ shape: leg1 }, { shape: leg2 }], summary: { length: 12.5 } } });
    assert.strictEqual(route.coords.length, 4);
    near(route.coords[0][0], 25.1, 1e-6, 'first lng');
    near(route.coords[3][1], 45.2, 1e-6, 'last lat');
    assert.strictEqual(route.distanceM, 12500);
    assert.strictEqual(R.parseRoute('valhalla', { trip: { legs: [{ shape: leg1 }] } }).distanceM, null);
    assert.throws(() => R.parseRoute('valhalla', { trip: { legs: [] } }), /no route between these points/);
    assert.throws(() => R.parseRoute('valhalla', {}), /no route between these points/);
});

test('fetchRoute: the request goes to the service, and a failure says which one', async () => {
    const calls = [];
    const real = globalThis.fetch;
    let fail = false;
    globalThis.fetch = async (url, options) => {
        calls.push([url, options]);
        if (fail) return { ok: false, status: 500 };
        return { ok: true, status: 200, json: async () => ({ features: [{ properties: { 'track-length': 10 }, geometry: { coordinates: [[1, 2], [3, 4]] } }] }) };
    };
    try {
        const controller = new AbortController();
        const route = await R.fetchRoute('brouter', 'foot', A, B, controller.signal);
        assert.deepStrictEqual(route.coords, [[1, 2], [3, 4]]);
        assert.strictEqual(route.distanceM, 10);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0][0], R.routeUrl('brouter', 'foot', A, B));
        assert.strictEqual(calls[0][1].signal, controller.signal);
        assert.strictEqual(calls[0][1].mode, 'cors');
        assert.strictEqual(calls[0][1].credentials, 'omit');
        fail = true;
        await assert.rejects(R.fetchRoute('brouter', 'foot', A, B, null), /BRouter routing failed \(500\)/);
        await assert.rejects(R.fetchRoute('valhalla', 'foot', A, B, null), /Valhalla routing failed \(500\)/);
        assert.strictEqual(calls.length, 3);
    } finally {
        globalThis.fetch = real;
    }
});

test('resamplePath: n points evenly spaced, the ends kept', () => {
    const line = [[0, 0], [1, 0], [1, 1]];
    const five = R.resamplePath(line, 5);
    assert.strictEqual(five.length, 5);
    assert.deepStrictEqual(five[0], [0, 0]);
    assert.deepStrictEqual(five[4], [1, 1]);
    near(five[1][0], 0.5, 1e-12, 'a quarter of the way');
    near(five[2][0], 1, 1e-12, 'the corner is at half the length');
    near(five[2][1], 0, 1e-12, 'the corner is at half the length');
    near(five[3][1], 0.5, 1e-12, 'three quarters of the way');
    assert.deepStrictEqual(R.resamplePath(line, 2), [[0, 0], [1, 1]]);
    assert.deepStrictEqual(R.resamplePath(line, 1), [[0, 0]], 'one point: the start');
    assert.deepStrictEqual(R.resamplePath([[5, 6]], 9), [[5, 6]], 'a single vertex stays');
    assert.deepStrictEqual(R.resamplePath([[5, 6], [5, 6]], 4), [[5, 6]], 'a path of no length is its start');
    // Evenly spaced along the path: every step is the same length, except
    // the one that straddles the corner, which cuts it.
    const many = R.resamplePath(line, 160);
    assert.strictEqual(many.length, 160);
    const steps = many.slice(1).map((p, i) => Math.hypot(p[0] - many[i][0], p[1] - many[i][1]));
    assert.strictEqual(steps.filter((d) => Math.abs(d - 2 / 159) < 1e-9).length, 158, 'equal steps along the two straight parts');
    assert.strictEqual(steps.filter((d) => d < 2 / 159 - 1e-9).length, 1, 'one step cuts the corner');
    assert.ok(steps.every((d) => d <= 2 / 159 + 1e-9), 'no step is longer than the spacing');
});

test('pathLength: haversine metres along the line', () => {
    near(R.pathLength([[0, 0], [1, 0]]), 111195.08, 0.01, 'one degree on the equator');
    near(R.pathLength([[0, 0], [1, 0], [2, 0]]), 222390.16, 0.02, 'two degrees');
    assert.strictEqual(R.pathLength([[1, 2]]), 0);
    assert.strictEqual(R.pathLength([]), 0);
    // the same line the other way round is the same length
    const line = [[25.1, 45.1], [25.15, 45.13], [25.2, 45.2]];
    near(R.pathLength(line), R.pathLength(line.slice().reverse()), 1e-6, 'reversed');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ok  ' + name);
        } catch (error) {
            failed++;
            console.log('FAIL  ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, 5).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
