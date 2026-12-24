'use strict';
const assert = require('node:assert/strict');
const { measure, render } = require('./js/terrain-kernels.js');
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
const run = (key, p = {}, other, job) =>
    measure(key, { radius: 5, azimuth: 90, altitude: 30, observer: 0, ...p }, grid, coords, halo, other, job);
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-5, `${actual} != ${expected}`);
// Planar ramp includes a continuation in neighboring tiles (the halo).
surface((x) => 100 + x);
for (const key of ['tpi', 'curvature', 'ratio', 'blobness', 'orientation', 'shape']) {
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
near(run('svf')[pixel], 100);
near(run('openness')[pixel], 0);
const pyramid = {
    3: { padded: new Float32Array(258 ** 2).fill(100), stride: 258, scale: 8, xOffsetTiles: 0, yOffsetTiles: 0 }
};
near(run('dominance', { inner: 8, radius: 8 }, null, { pyramid })[pixel], 0);
near(run('lrm', { radius: 8 }, null, { pyramid })[pixel], 0);
pyramid[3].padded.fill(95);
near(run('lrm', { radius: 8 }, null, { pyramid })[pixel], 5);
near(run('shade', { method: 'standard' })[pixel], 0.5);
surface((x) => (x === 3 ? 150 : 100));
near(run('shadow')[pixel], 1);
near(run('shadow', { azimuth: 270 })[pixel], 0);
assert(run('svf')[pixel] < 100);
surface((x, y) => 100 - (x * x + y * y));
near(
    run('dominance', { inner: 8, radius: 8 }, null, { pyramid })[pixel],
    (Math.atan(5 / (8 * m)) * 180) / Math.PI
);
assert(run('openness')[pixel] > 0 && run('openness', { negative: true })[pixel] < 0);
assert(run('blobness')[pixel] > 0);
/* LRM Metres (Gaussian): the radius is in metres, turned into pixels at the
   tile's ground resolution (m here) and blended between the pyramid levels
   bracketing it; beyond the fetched levels it clamps to the nearest. */
{
    const trend = {
        1: { padded: new Float32Array(258 ** 2).fill(100), stride: 258, scale: 2, xOffsetTiles: 0, yOffsetTiles: 0 },
        3: { padded: new Float32Array(258 ** 2).fill(95), stride: 258, scale: 8, xOffsetTiles: 0, yOffsetTiles: 0 }
    };
    surface(() => 100);
    // 8 px at this resolution lands exactly on level 3.
    near(run('lrm', { smoothingMode: 'metres', radius: 8 * m }, null, { pyramid: trend })[pixel], 5);
    // 4 px sits halfway (in log2) between levels 1 and 3: the blend.
    near(run('lrm', { smoothingMode: 'metres', radius: 4 * m }, null, { pyramid: trend })[pixel], 2.5);
    // Below the coarsest fetched level / above the finest: nearest level.
    near(run('lrm', { smoothingMode: 'metres', radius: m }, null, { pyramid: trend })[pixel], 0);
    near(run('lrm', { smoothingMode: 'metres', radius: 16 * m }, null, { pyramid: trend })[pixel], 5);
    // No mode at all defaults to Metres; Pixels keeps the single octave.
    near(run('lrm', { radius: 8 * m }, null, { pyramid: trend })[pixel], 5);
    near(run('lrm', { smoothingMode: 'pixels', radius: 8 }, null, { pyramid: trend })[pixel], 5);
    near(run('lrm', { smoothingMode: 'pixels', radius: 2 }, null, { pyramid: trend })[pixel], 0);
    surface((x, y) => 100 - (x * x + y * y)); // the tests below expect the dome
}
near(run('ratio')[pixel], 100);
near(run('shape')[pixel], -1);
near(run('curvature', { type: 'gaussian' })[pixel], 40000 / m ** 4);
for (const method of ['standard', 'combined', 'basic', 'duotone', 'igor', 'aspect']) {
    const a = run('shade', { method });
    assert(a.every(Number.isFinite), method);
    assert.notEqual(a[pixel - 1], a[pixel + 1], method);
}
near(run('curvature')[pixel], -400 / m ** 2);
near(run('blobness')[pixel], (100 * 4) / (3 * m * m));
function pixelColor(key, p, pass) {
    let rgba;
    render(
        {
            createImageData: () => ({ data: new Uint8ClampedArray(4 * 65536) }),
            putImageData: (img) => (rgba = Array.from(img.data.slice(4 * pixel, 4 * pixel + 4)))
        },
        { grid, coords, halo, pass, active: [key], settings: { [key]: p } }
    );
    return rgba;
}
surface(() => 100);
assert.deepEqual(pixelColor('slope', { min: 0, max: 55, ramp: 'slope' }), [0, 0, 0, 0]);
assert.deepEqual(pixelColor('tpi', { min: -20, max: 20, ramp: 'tpi' }), [0, 0, 0, 0]);
// Halfway from transparent zero to +5 m: only the opacity fades.
// Mixing straight RGB with transparent white used to turn this pale pink.
surface((x, y) => (x === 0 && y === 0 ? 102.5 : 100));
assert.deepEqual(pixelColor('tpi', { min: -20, max: 20, ramp: 'tpi' }), [253, 174, 97, 128]);
const shade = { method: 'combined', azimuth: 315, altitude: 45, exaggeration: 1 };
surface(() => 100);
assert.deepEqual(pixelColor('shade', shade), [0, 0, 0, 0]);
// Terrain Viewer prepare + combined passes, same eastward ramp at z14.
// 512px input uses z13 for its zoom gain and retains the same ground scale.
surface((x) => 100 + x);
for (const [tileSize, expected] of [
    [256, [153, 153, 153, 40]],
    [512, [157, 157, 157, 49]]
]) {
    const rgba = measure('shade', shade, grid, coords, halo, null, { tileSize }).colors;
    assert.deepEqual(Array.from(rgba.slice(4 * pixel, 4 * pixel + 4)), expected);
}
surface(() => 100);
const phong = {
    ambient: 0.35,
    diffuse: 0.8,
    specular: 0.2,
    gloss: 32,
    rim: 0,
    falloff: 3,
    azimuth: 315,
    altitude: 45
};
assert.deepEqual(pixelColor('phong', phong), [0, 0, 0, 17]);
assert.deepEqual(pixelColor('phong', { ...phong, live: true }, 'multiply'), [203, 203, 203, 255]);
assert.deepEqual(pixelColor('phong', { ...phong, live: true }, 'add'), [4, 4, 4, 255]);
assert.deepEqual(pixelColor('phong', { ...phong, altitude: 90 }), [255, 255, 255, 51]);
console.log('PASS: numerical terrain kernels, padded tile edges, plane, flat ground, ridge and summit');
