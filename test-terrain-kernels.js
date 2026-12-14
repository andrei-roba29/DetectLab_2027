'use strict';
const assert = require('node:assert/strict');
const { measure } = require('./js/terrain-kernels.js');
const halo = 8,
    n = 256 + 2 * halo;
const grid = new Float32Array(n * n);
const coords = { z: 14, x: 8192, y: 8192 };
const pixel = 128 * 256 + 128;
const world = 256 * 2 ** coords.z;
const m = 40075016.686 / world / Math.cosh(Math.PI * (1 - (2 * (coords.y * 256 + 128.5)) / world));
function surface(fn) {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) grid[y * n + x] = fn(x - halo - 128, y - halo - 128);
}
const run = (key, p = {}, other) =>
    measure(key, { radius: 5, azimuth: 90, altitude: 30, observer: 0, ...p }, grid, coords, halo, other);
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-5, `${actual} != ${expected}`);
// Planar ramp includes a continuation in neighboring tiles (the halo).
surface((x) => 100 + x);
for (const key of ['lrm', 'tpi', 'curvature', 'ratio', 'blobness', 'orientation', 'shape']) {
    const tile = run(key);
    for (const i of [0, 255, pixel, 65535]) near(tile[i], 0);
}
near(run('slope')[pixel], (Math.atan(1 / m) * 180) / Math.PI);
near(run('aspect')[pixel], 270);
near(run('tri')[pixel], Math.sqrt(6));
near(run('roughness')[pixel], 2);
near(run('difference', {}, new Float32Array(65536).fill(92))[pixel], 8);
near(run('difference', { reverse: true }, new Float32Array(65536).fill(92))[pixel], -8);
surface(() => 100);
near(run('svf')[pixel], 1);
near(run('openness')[pixel], 90);
near(run('dominance')[pixel], 0);
near(run('shade', { method: 'standard' })[pixel], 0.5);
surface((x) => (x === 3 ? 150 : 100));
near(run('shadow')[pixel], 1);
near(run('shadow', { azimuth: 270 })[pixel], 0);
assert(run('svf')[pixel] < 1);
surface((x, y) => 100 - (x * x + y * y));
assert(run('dominance')[pixel] > 0);
assert(run('openness')[pixel] > 90 && run('openness', { negative: true })[pixel] < 90);
assert(run('blobness')[pixel] > 0);
near(run('ratio')[pixel], 100);
near(run('shape')[pixel], 1);
near(run('curvature', { type: 'gaussian' })[pixel], 4 / m ** 4);
for (const method of ['standard', 'combined', 'basic', 'duotone', 'igor', 'aspect']) {
    const a = run('shade', { method });
    assert(a.every(Number.isFinite), method);
    assert.notEqual(a[pixel - 1], a[pixel + 1], method);
}
console.log('PASS: numerical terrain kernels, padded tile edges, plane, flat ground, ridge and summit');
