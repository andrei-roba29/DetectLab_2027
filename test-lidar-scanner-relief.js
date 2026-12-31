'use strict';
/* LiDAR Scanner "Relief-scan" method: replaces cross-validation, keeps a
   circular radius (20 km max, catalogue points stay at 50 km). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const api = require('./js/lidar-scanner-relief.js');

/* circle → blocks: every block touches the circle, none is wider than asked */
const C = 40075016.686, RAD = Math.PI / 180;
const small = api.blocksFor(45, 25, 3000, 10000);
assert.strictEqual(small.length, 1);
assert.strictEqual(small[0].side, 6000);
const big = api.blocksFor(45, 25, 20000, 10000);
assert.strictEqual(big.length, 16, '40 km square in 10 km blocks, all touching the circle');
assert.ok(big.every(b => Math.abs((b.x1 - b.x0) * C * Math.cos(45 * RAD) - 10000) < 1));
assert.ok(api.blocksFor(45, 25, 20000, 5000).length < 64, 'corner blocks outside the circle are skipped');

/* the two sources are merged into one result */
const S = id => ({ id, res: 3, ll: (x, y) => [25 + x * 1e-5, 45 - y * 1e-5] });
const mound = (id, lat, score) => ({ type: 'mound', size: 30, score, stars: 4, lat, lon: 25, S: S(id), sign: 1 });
const merged = api.merge([mound('file', 45, 80), mound('esri', 45.00002, 70), mound('esri', 45.01, 60)]);
assert.strictEqual(merged.length, 2);
assert.strictEqual(merged[0].where, 'both');
assert.strictEqual(merged[1].where, 'esri');
assert.ok(/Movilă/.test(api.name(merged[0])));

const html = read('index.html'), scanner = read('js/lidar-scanner.js'), sw = read('sw.js');
assert.ok(/<option value="relief">Relief-scan<\/option>/.test(html));
assert.ok(!/value="cross"/.test(html));
assert.ok(/catalog: \{ min: 10, max: 50/.test(scanner));
assert.ok(/relief: \{ min: 1, max: 20/.test(scanner));
assert.ok(/applyGlobalHeritageGuard\(local/.test(scanner), 'relief results pass the 200 m heritage guard');
assert.ok(html.includes('js/lidar-scanner.js?v=20261231-layer-windows'));
['js/vendor/site-filter.js', 'js/lidar-scanner-relief.js'].forEach(f => {
    assert.ok(html.includes(f + '?v=20261231-relief-scan'), f);
});
assert.ok(sw.includes("'js/lidar-scanner-relief-worker.js?v=20261231-relief-scan'"));
assert.ok(read('js/lidar-scanner-relief.js').includes('lidar-scanner-relief-worker.js?v=20261231-relief-scan'));
assert.ok(!/token=eyJ/.test(read('js/lidar-scanner-relief.js')), 'no signed archive link in the repository');
console.log('PASS test-lidar-scanner-relief');
