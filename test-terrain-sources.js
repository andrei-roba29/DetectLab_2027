'use strict';
// Offline provider fixtures. Exercise the actual GridLayer input, including
// native tile sizes, coordinate ordering, validity masks and mesh rasterisation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const requests = [];
let job;
const providers = {
    'aws-terrarium': { tiles: ['aws/{z}/{x}/{y}'], maxzoom: 15 },
    maptiler: { tiles: ['tiler/{z}/{x}/{y}?key={key}'], tileSize: 512, encoding: 'mapbox', maxzoom: 12 }
};
const terrain = {};
const map = { getPane: () => ({ style: {}, parentNode: { append() {} } }) };
const window = {
    DetectLabLayers: {
        TERRAIN_PROVIDERS: providers,
        terrainSource: () => ({ provider: 'aws-terrarium' }),
        config: () => ({ terrain })
    },
    Lerc: {
        decode() {
            const z = Float32Array.from({ length: 257 ** 2 }, (_, i) => i);
            const mask = new Uint8Array(z.length).fill(1);
            mask[1] = 0;
            return { width: 257, height: 257, pixels: [z], mask };
        }
    },
    renderTerrainPixels(ctx, data) {
        job = data;
    }
};
const sandbox = {
    window,
    AbortSignal,
    clearTimeout,
    setTimeout,
    URL,
    Math,
    document: {
        createElement: () => ({
            getContext: () => ({
                clearRect() {},
                drawImage() {},
                getImageData(x, y, n) {
                    const data = new Uint8ClampedArray(n * n * 4);
                    for (let i = 0; i < n * n; i++)
                        data.set([128, 1 + Number(i % n >= 256) + 2 * Number(i / n >= 256), 0, 255], 4 * i);
                    return { data };
                }
            })
        })
    },
    Image: class {
        async decode() {
            requests.push(this.src);
            if (this.src.includes('/13/')) throw Error('missing tile');
        }
    },
    L: {
        Util: { template: (url, c) => url.replace(/\{([xyz])\}/g, (_, key) => c[key]) },
        gridLayer: (options) => ({ options, on() {} })
    },
    fetch: async (url, opts) => {
        requests.push(url);
        if (url.includes('cesium.com')) {
            assert.equal(opts.headers.Authorization, 'Bearer account');
            return { ok: true, json: async () => ({ url: 'mesh/', accessToken: 'session' }) };
        }
        if (url.startsWith('mesh/')) {
            assert.equal(opts.headers.Authorization, 'Bearer session');
            // A constant 112m quad, split into two triangles.
            const buf = new ArrayBuffer(132),
                v = new DataView(buf);
            v.setFloat32(24, 112, true);
            v.setFloat32(28, 112, true);
            v.setUint32(88, 4, true);
            new Uint16Array(buf, 92, 12).set([0, 65534, 0, 65533, 0, 0, 65534, 0, 0, 0, 0, 0]);
            v.setUint32(116, 2, true);
            new Uint16Array(buf, 120).set([0, 0, 0, 3, 1, 0]);
            return { ok: true, arrayBuffer: async () => buf };
        }
        if (url.includes('googleapis.com'))
            return {
                ok: true,
                json: async () => ({
                    prefixes: [],
                    assets: {
                        dtm: { href: 'test.tif', 'proj:epsg': 32631, 'proj:transform': [15, 0, 0, 0, -15, 0] }
                    }
                })
            };
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
    }
};
const context = vm.createContext(sandbox);
for (const file of ['terrain-global', 'terrain-tiles'])
    vm.runInContext(fs.readFileSync(`js/${file}.js`, 'utf8'), context);
async function tile(source, coords) {
    const layer = window.createTerrainOverlay(map, 'hypsometry', { shade: { source } }, ['elevation'], 'test');
    await new Promise((resolve, reject) =>
        layer.createTile(coords, (error) => (error ? reject(error) : resolve()))
    );
    return job.grid;
}
(async () => {
    assert.deepEqual(Object.keys(window.terrainRasterSources()), ['mapterhorn', 'esri', 'aws', 'gem15']);
    Object.assign(terrain, { maptilerKey: 'test', mapboxKey: 'test', cesiumIonKey: 'account' });
    const sources = window.terrainRasterSources();
    assert(sources.cesium && sources.maptiler && sources.mapbox);
    for (let q = 0; q < 4; q++) {
        const grid = await tile('mapterhorn', { x: 200 + (q % 2), y: 100 + (q >> 1), z: 10 });
        assert.equal(grid[0], q + 1);
        assert.equal(grid[65535], q + 1);
    }
    assert.deepEqual(requests, ['https://tiles.mapterhorn.com/9/100/50.webp']);
    const parent = await tile('mapterhorn', { x: 400, y: 200, z: 14 });
    assert.equal(parent[100 * 256 + 100], 1);
    assert(requests.some((url) => url.endsWith('12/100/50.webp')));
    const esri = await tile('esri', { x: 20, y: 30, z: 7 });
    assert(requests.at(-1).endsWith('/tile/7/30/20'));
    assert(Number.isNaN(esri[1]));
    assert.equal(esri[256], 257);
    assert.equal(esri[65535], 255 * 258);
    const ion = await tile('cesium', { x: 512, y: 512, z: 10 });
    assert(ion.every((v) => v === 112));
    assert(!requests.some((url) => url.includes('account') || url.includes('session')));
    const image = { getWidth: () => 256, getHeight: () => 256, readRasters: async () => [[94]] };
    window.GeoTIFF = { fromUrl: async () => ({ getImage: async () => image, getImageCount: async () => 1 }) };
    window.proj4 = () => ({ forward: () => [0, 0] });
    const gem = await tile('gem15', { x: 512, y: 512, z: 10 });
    assert.equal(gem[0], 94);
    assert(
        requests.some((url) =>
            decodeURIComponent(url).includes('gem-15_v1.1.0/stac/gem-15/m10_p0/w0sm1/w0sm1.json')
        )
    );
    console.log('PASS: worldwide DEM catalog, parent fallback, XYZ, LERC edge/mask, ion mesh and GEM-15 routing');
})().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
