// Regression suite for the live GL lighting layers (js/map3d-live-lighting.js).
//
// The invariants this file protects:
//   1. the draw path never reads the GL state back. MapLibre marks its cached
//      state dirty after every custom-layer call and at the start of every
//      frame, so a layer that saved and restored the state with getParameter
//      stalled the main thread on a synchronous GPU round trip — four of them
//      per terrain tile per frame, which is what made turning the camera with
//      the light on crawl.
//   2. a DEM tile the provider does not serve (past the real coverage of the
//      pyramid, a hole in a sparse one) is stood in for by the nearest
//      ancestor that does exist — for the Matcap/Phong textures and for the
//      shadow mosaics alike — so the light is drawn at every zoom the terrain
//      is, instead of nothing at all.
//   3. a tile with no data anywhere is remembered, not asked for again on
//      every frame.
//
// Usage: node test-map3d-live-lighting.js
'use strict';

const assert = require('assert');
const path = require('path');

console.log('[Test] live GL lighting — no state read-back, ancestor stand-ins...');

/* ── the browser bits the module reaches for ────────────────────────────── */

/** One elevation per tile: the tests can then tell which tile a grid came from. */
function elevationOf(tile) {
    return 500 + tile.z * 10 + (tile.x % 5) + (tile.y % 3);
}

class FakeCanvas {
    constructor(width, height) {
        this.width = width;
        this.height = height;
        this.image = null;
    }
    getContext(kind) {
        if (kind !== '2d') return null;
        const canvas = this;
        return {
            imageSmoothingEnabled: true,
            drawImage(image) { canvas.image = image; },
            getImageData(x, y, w, h) { return { data: canvas.image.pixels, width: w, height: h }; }
        };
    }
}

/** A DEM host: `serve(z, x, y)` says whether a tile exists; every request is logged. */
function makeServer(size, serve) {
    const log = [];
    const fetch = async (url) => {
        const text = String(url);
        log.push(text);
        const m = /https:\/\/dem\.test\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(text);
        if (m) {
            const tile = { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
            if (serve && !serve(tile.z, tile.x, tile.y)) return { status: 404, ok: false };
            return { status: 200, ok: true, blob: async () => ({ tile: tile, size: size }) };
        }
        if (/images\/terrain\//.test(text)) return { status: 200, ok: true, blob: async () => ({ image: true }) };
        return { status: 404, ok: false };
    };
    return { fetch: fetch, log: log };
}

globalThis.OffscreenCanvas = FakeCanvas;
globalThis.document = { baseURI: 'https://app.test/' };
globalThis.createImageBitmap = async (blob) => {
    if (blob.image) {
        return { width: 8, height: 8, pixels: new Uint8ClampedArray(8 * 8 * 4).fill(200), close() {} };
    }
    const n = blob.size;
    const pixels = new Uint8ClampedArray(n * n * 4);
    const t = Math.round((elevationOf(blob.tile) + 32768) * 256);
    for (let i = 0; i < n * n; i++) {
        pixels[i * 4] = (t >> 16) & 255;
        pixels[i * 4 + 1] = (t >> 8) & 255;
        pixels[i * 4 + 2] = t & 255;
        pixels[i * 4 + 3] = 255;
    }
    return { width: n, height: n, pixels: pixels, close() {} };
};

/* ── a WebGL2 context that records what it is asked ─────────────────────── */
function makeGl() {
    const gl = { calls: [], draws: [], getParameterCalls: 0 };
    const counters = gl;
    const constants = new Map();
    let next = 0x1000;
    let programs = 0;
    /* A uniform location is logged by its name, everything else as it is. */
    const label = (a) => (a && a.name !== undefined && a.program !== undefined ? a.name : a);
    const named = function (loc, args) {
        return [label(loc)].concat(args.map(label));
    };
    const base = {
        get calls() { return counters.calls; },
        get draws() { return counters.draws; },
        get getParameterCalls() { return counters.getParameterCalls; },
        getParameter(p) { counters.getParameterCalls++; return p === gl.MAX_TEXTURE_SIZE ? 8192 : 0; },
        getShaderParameter() { return true; },
        getProgramParameter() { return true; },
        createShader(type) { return { shader: type }; },
        createProgram() { return { program: ++programs }; },
        createTexture() { return { texture: gl.calls.length }; },
        createVertexArray() { return { vao: true }; },
        createBuffer() { return { buffer: true }; },
        getUniformLocation(program, name) { return { program: program, name: name }; },
        uniform1i(loc, a) { gl.calls.push(['uniform1i', named(loc, [a])]); },
        uniform1f(loc, a) { gl.calls.push(['uniform1f', named(loc, [a])]); },
        uniform2f(loc, a, b) { gl.calls.push(['uniform2f', named(loc, [a, b])]); },
        uniform3f(loc, a, b, c) { gl.calls.push(['uniform3f', named(loc, [a, b, c])]); },
        uniform4f(loc, a, b, c, d) { gl.calls.push(['uniform4f', named(loc, [a, b, c, d])]); },
        uniform3fv(loc, v) { gl.calls.push(['uniform3fv', named(loc, [Array.from(v)])]); },
        uniform4fv(loc, v) { gl.calls.push(['uniform4fv', named(loc, [Array.from(v)])]); },
        uniformMatrix4fv(loc, t, v) { gl.calls.push(['uniformMatrix4fv', named(loc, [Array.from(v)])]); },
        drawArrays(mode, first, count) { gl.draws.push(count); gl.calls.push(['drawArrays', [mode, first, count]]); },
        drawElements(mode, count) { gl.draws.push(count); gl.calls.push(['drawElements', [mode, count]]); },
        texImage2D() { gl.calls.push(['texImage2D', Array.from(arguments)]); },
        texSubImage2D() { gl.calls.push(['texSubImage2D', Array.from(arguments)]); }
    };
    return new Proxy(base, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (typeof prop !== 'string') return undefined;
            if (/^[A-Z][A-Z0-9_]*$/.test(prop)) {
                if (!constants.has(prop)) constants.set(prop, ++next);
                return constants.get(prop);
            }
            return function () { gl.calls.push([prop, Array.from(arguments)]); };
        }
    });
}

function makeMap(gl, options) {
    const layers = new Map();
    const listeners = {};
    const map = {
        layers: layers,
        repaints: 0,
        added: [],
        removed: [],
        /* A style that is still loading refuses addLayer, as MapLibre does. */
        refuse: null,
        getCanvas() { return { getContext(kind) { return kind === 'webgl2' ? gl : null; } }; },
        getLayer(id) { return layers.get(id) || null; },
        addLayer(layer) {
            if (map.refuse) throw new Error('Style is not done loading');
            if (layers.has(layer.id)) throw new Error('Layer with id "' + layer.id + '" already exists on this map');
            layers.set(layer.id, { layer: layer, visibility: 'visible' });
            map.added.push(layer.id);
            layer.onAdd(map, gl);
        },
        removeLayer(id) {
            const entry = layers.get(id);
            if (!entry) return;
            layers.delete(id);
            map.removed.push(id);
            entry.layer.onRemove(map, gl);
        },
        on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        off(type, fn) { listeners[type] = (listeners[type] || []).filter((each) => each !== fn); },
        fire(type) { (listeners[type] || []).slice().forEach((fn) => fn()); },
        getLayoutProperty(id) { return layers.get(id) ? layers.get(id).visibility : undefined; },
        setLayoutProperty(id, name, value) { layers.get(id).visibility = value; },
        triggerRepaint() { map.repaints++; },
        terrain: {
            qualityFactor: 2,
            tileManager: {
                tileSize: 256,
                getRenderableTiles() { return options.tiles.map((c) => ({ tileID: { canonical: c } })); }
            }
        },
        getBearing() { return options.bearing || 0; },
        getPitch() { return options.pitch || 0; },
        getZoom() { return options.zoom; },
        getCenter() { return { lng: options.center[0], lat: options.center[1] }; },
        getBounds() {
            const b = options.bounds;
            return { getWest() { return b[0]; }, getSouth() { return b[1]; }, getEast() { return b[2]; }, getNorth() { return b[3]; } };
        },
        coveringTiles() { return options.flat.map((c) => ({ canonical: c, wrap: 0 })); }
    };
    return map;
}

const maplibre = {
    createTileMesh() {
        return { vertices: new Int16Array(8), indices: new Uint16Array(6), uses32bitIndices: false };
    }
};

const renderArgs = {
    shaderData: { variantName: 'mercator', vertexShaderPrelude: '', define: '' },
    getProjectionData() {
        return {
            mainMatrix: new Float32Array(16),
            tileMercatorCoords: [0, 0, 1, 1],
            clippingPlane: [0, 0, 0, 0],
            projectionTransition: 0,
            fallbackMatrix: new Float32Array(16)
        };
    }
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs frames (prerender on every visible layer, as MapLibre does, then the
 *  microtasks) until `done()`. */
async function frames(map, api, gl, done, max) {
    for (let i = 0; i < max; i++) {
        if (done()) return true;
        ['matcap', 'phong', 'shadow'].forEach((name) => {
            const layer = api.layers[name];
            if (layer && map.getLayer(layer.id)) layer.prerender(gl);
        });
        await flush();
    }
    return done();
}

const lighting = require(path.join(__dirname, 'js/map3d-live-lighting.js'));

const ALL = {
    enabled: true,
    master: 1,
    matcap: { enabled: true, material: 'clay_studio', camera: true, opacity: 100 },
    phong: { enabled: true, azimuth: 315, altitude: 45, camera: true, opacity: 100 },
    shadow: { enabled: true, azimuth: 315, altitude: 20, opacity: 60, soft: true, color: '#000000' }
};
const only = (name) => {
    const out = { enabled: true, master: 1, matcap: { enabled: false }, phong: { enabled: false }, shadow: { enabled: false } };
    out[name] = ALL[name];
    return out;
};
const dem = (name) => ({
    template: 'https://dem.test/' + name + '/{z}/{x}/{y}.png',
    encoding: 'terrarium',
    tileSize: 256,
    minzoom: 0,
    maxzoom: 14
});

async function main() {
    /* The layers warn about every tile the DEM does not serve; that is the
     * case under test, so the warnings are collected instead of printed. */
    const warnings = [];
    const warn = console.warn;
    console.warn = function () { warnings.push(Array.prototype.join.call(arguments, ' ')); };

    /* ══════════════════════════════════════════════════════════════════════
     * 1. Drawing reads no GL state back
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const tile = { z: 12, x: 2338, y: 1464 };
        const map = makeMap(gl, { zoom: 12, tiles: [tile], flat: [tile], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('a'), imagesBase: 'images/terrain/' });
        api.apply(ALL);
        /* The only query left is the texture-size limit, read once when the shadow layer is added. */
        assert.strictEqual(gl.getParameterCalls, 1, 'the only GL state read is the texture-size limit, once, at mount');
        const settled = await frames(map, api, gl, () => {
            const s = api.stats();
            const shadow = api.layers.shadow;
            return s.pending === 0 && s.textures > 0 && shadow.pending.size === 0 && !!shadow.view.layout &&
                shadow.view.uploaded.every(Boolean) && shadow.far.uploaded.every(Boolean);
        }, 200);
        assert(settled, 'the three layers load their DEM tiles');
        assert.strictEqual(api.stats().errors, undefined);
        const before = gl.getParameterCalls;
        const drawsBefore = gl.draws.length;
        ['matcap', 'phong', 'shadow'].forEach((name) => {
            const layer = api.layers[name];
            layer.prerender(gl);
            layer.renderToTerrainTile(gl, { tileID: { canonical: tile, wrap: 0 }, width: 512, height: 512 });
            layer.render(gl, renderArgs);
        });
        assert(gl.draws.length > drawsBefore, 'every layer drew');
        assert.strictEqual(gl.getParameterCalls, before,
            'no GL state is read back while drawing (terrain tile, flat map, mosaic upload)');
        console.log('  ✓ the three layers draw without reading the GL state back');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 2. A tile the DEM does not serve: the nearest ancestor stands in
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, (z) => z <= 12);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const tile = { z: 14, x: 9352, y: 5861 };
        const map = makeMap(gl, { zoom: 14, tiles: [tile], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('b'), imagesBase: 'images/terrain/' });
        api.apply(only('phong'));
        const phong = api.layers.phong;
        const settled = await frames(map, api, gl, () => phong.store.pending.size === 0 && phong.store.entries.size > 0, 60);
        assert(settled, 'the ancestor arrives');
        assert.deepStrictEqual(Array.from(phong.store.entries.keys()), ['12/2338/1465'],
            'the z12 ancestor of the z14 tile is the texture that was loaded');
        const asked = {};
        server.log.filter((u) => u.indexOf('dem.test/b/') !== -1).forEach((u) => {
            const m = /\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(u);
            const key = m[1] + '/' + m[2] + '/' + m[3];
            asked[key] = (asked[key] || 0) + 1;
        });
        assert.strictEqual(asked['14/9352/5861'], 1, 'a tile that does not exist is asked for once, not once per frame');
        assert.strictEqual(asked['13/4676/2930'], 1, 'nor is the first ancestor that does not exist either');
        assert.strictEqual(asked['12/2338/1465'], 1, 'the ancestor is fetched once');

        gl.calls.length = 0;
        const draws = gl.draws.length;
        phong.renderToTerrainTile(gl, { tileID: { canonical: tile, wrap: 0 }, width: 512, height: 512 });
        assert(gl.draws.length > draws, 'the tile is shaded');
        const uv = gl.calls.filter((c) => c[0] === 'uniform4fv' && c[1][0] === 'u_uvRect').pop();
        const rect = gl.calls.filter((c) => c[0] === 'uniform4fv' && c[1][0] === 'u_rect').pop();
        assert.deepStrictEqual(rect[1][1], [-1, 1, 1, -1], 'over the whole terrain tile');
        assert.deepStrictEqual(uv[1][1], [0, 0.25, 0.25, 0.5], 'from the ancestor\'s own quarter of it');

        const quiet = server.log.length;
        phong.prerender(gl);
        await flush();
        assert.strictEqual(server.log.length, quiet, 'a later frame asks for nothing again');
        console.log('  ✓ Matcap/Phong shade from the nearest ancestor the DEM does serve');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 3. The shadow mosaics do the same, resampled to the mosaic's own grid
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, (z) => z <= 12);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 14, tiles: [{ z: 14, x: 9352, y: 5861 }], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('c'), imagesBase: 'images/terrain/' });
        api.apply(only('shadow'));
        const shadow = api.layers.shadow;
        const settled = await frames(map, api, gl, () => {
            return shadow.pending.size === 0 && !!shadow.view.layout && shadow.view.uploaded.every(Boolean) &&
                shadow.far.uploaded.every(Boolean);
        }, 200);
        assert(settled, 'both mosaics fill up');
        const layout = shadow.view.layout;
        assert(layout.z > 12, 'the view mosaic is laid out at a zoom this DEM does not serve');
        assert.strictEqual(shadow.absent.size, 0, 'nothing is written off');
        assert(shadow.grids.size >= layout.nx * layout.ny, 'every view slot has a grid');
        shadow.grids.forEach((grid, key) => {
            const parts = key.split('/').map(Number);
            const up = Math.max(0, parts[0] - 12);
            const source = { z: parts[0] - up, x: parts[1] >> up, y: parts[2] >> up };
            assert.strictEqual(grid.data.length, 256 * 256, 'a grid is the mosaic\'s own tile size');
            assert.strictEqual(grid.max, elevationOf(source), key + ' holds the elevation of the tile it could get');
        });
        const before = gl.getParameterCalls;
        const draws = gl.draws.length;
        shadow.renderToTerrainTile(gl, { tileID: { canonical: { z: 14, x: 9352, y: 5861 }, wrap: 0 }, width: 512, height: 512 });
        assert(gl.draws.length > draws, 'the shadows are drawn');
        assert.strictEqual(gl.getParameterCalls, before, 'without reading the GL state back');
        console.log('  ✓ the shadow mosaics fall back to the nearest ancestor the DEM serves');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 4. No data anywhere: remembered, not asked for again on every frame
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, () => false);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 14, tiles: [{ z: 14, x: 9352, y: 5861 }], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('d'), imagesBase: 'images/terrain/' });
        api.apply(only('shadow'));
        const shadow = api.layers.shadow;
        const settled = await frames(map, api, gl, () => shadow.pending.size === 0 && shadow.absent.size > 0, 200);
        assert(settled, 'the empty slots are written off');
        assert.strictEqual(shadow.grids.size, 0, 'there is no data to draw');
        const quiet = server.log.length;
        shadow.prerender(gl);
        await flush();
        assert.strictEqual(server.log.length, quiet, 'a later frame asks for nothing again');
        console.log('  ✓ a slot with no data anywhere is remembered, not re-requested every frame');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 5. The map is idle when the answer comes: the frame that asks for the
     *    ancestor is scheduled by the layer, not waited for
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, (z) => z <= 12);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const tile = { z: 14, x: 9352, y: 5861 };
        const map = makeMap(gl, { zoom: 14, tiles: [tile], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('e'), imagesBase: 'images/terrain/' });
        api.apply(only('phong'));
        const phong = api.layers.phong;
        const askedFor = (z) => server.log.some((u) => u.indexOf('dem.test/e/' + z + '/') !== -1);

        /* The one frame the row was switched on in; then the map goes idle. */
        const idle = map.repaints;
        phong.prerender(gl);
        await flush();
        assert.strictEqual(phong.store.entries.size, 0, 'the tile this DEM does not serve did not arrive');
        assert(askedFor(14), 'the tile itself was asked for');
        assert(!askedFor(13), 'and nothing below it yet: that takes a frame');
        assert(map.repaints > idle, 'the tile that did not arrive scheduled a frame — the map is idle, so nothing else would');

        /* The frames MapLibre renders because it was asked to, one level each. */
        phong.prerender(gl);
        await flush();
        assert(askedFor(13) && !askedFor(12), 'the scheduled frame asks for the next ancestor');
        assert(map.repaints > idle + 1, 'and its failure schedules the frame after it');
        phong.prerender(gl);
        await flush();
        assert.deepStrictEqual(Array.from(phong.store.entries.keys()), ['12/2338/1465'],
            'the third frame asks for the ancestor the DEM serves, which arrives and stands in');
        console.log('  ✓ a tile that does not arrive schedules the frame that asks for its ancestor');
    }

    console.warn = warn;
    const unexpected = warnings.filter((w) => !/unavailable/.test(w));
    assert.deepStrictEqual(unexpected, [], 'nothing but "tile unavailable" was reported');
    assert(warnings.length > 0, 'the missing tiles were reported');
    const errors = [];
    const error = console.error;
    console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
    try {

    /* ══════════════════════════════════════════════════════════════════════
     * 6. A layer exists only while its effect is on
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 12, tiles: [], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('f'), imagesBase: 'images/terrain/' });
        assert.strictEqual(api.mounted(), '', 'nothing is mounted before an effect is on');
        api.apply({ enabled: true, master: 1, matcap: { enabled: false }, phong: { enabled: false }, shadow: { enabled: false } });
        assert.deepStrictEqual([...map.layers.keys()], [], 'an effect that is off is not added to the map at all');
        api.apply(only('phong'));
        assert.deepStrictEqual([...map.layers.keys()], ['m3d-live-phong'], 'only the effect that is on is');
        const phong = api.layers.phong;
        api.apply(only('shadow'));
        assert.deepStrictEqual([...map.layers.keys()], ['m3d-live-shadow'], 'the one that was switched off is removed again');
        assert.strictEqual(phong.disposed, true, 'and gave its GL objects back');
        assert.strictEqual(phong.store.layers.indexOf(phong), -1, 'the texture store no longer tells it about textures');
        assert.deepStrictEqual(map.removed, ['m3d-live-phong']);
        api.apply(ALL);
        /* In whatever order they were switched on: the 3D deck puts them in its
         * own order (liveLighting.ids()) after every sync. */
        assert.deepStrictEqual([...map.layers.keys()].sort(), ['m3d-live-matcap', 'm3d-live-phong', 'm3d-live-shadow'],
            'a fresh layer is mounted for an effect that comes back');
        assert.notStrictEqual(api.layers.phong, phong, 'and it is a new layer, as the reference mounts one per effect');
        api.apply({ enabled: false, master: 1, matcap: ALL.matcap, phong: ALL.phong, shadow: ALL.shadow });
        assert.deepStrictEqual([...map.layers.keys()], [], 'the row switched off removes every layer');
        assert.strictEqual(api.mounted(), '');
        /* Tiles (CPU) is the other renderer of the panel: no live shadow layer. */
        api.apply({ enabled: true, master: 1, matcap: { enabled: false }, phong: { enabled: false }, shadow: { ...ALL.shadow, renderer: 'tiles' } });
        assert.deepStrictEqual([...map.layers.keys()], [], 'the shadow on Tiles (CPU) is not mounted');
        /* A style reload that dropped a layer: it is put back, with what it was told. */
        api.apply(only('phong'));
        const dropped = api.layers.phong;
        map.layers.delete('m3d-live-phong');
        map.fire('styledata');
        assert(map.getLayer('m3d-live-phong'), 'a style reload that dropped the layer gets it back');
        assert.notStrictEqual(api.layers.phong, dropped, 'as a new layer');
        assert.strictEqual(api.layers.phong.options.lightAlt, 45, 'told what it was told');
        api.dispose();
        assert.deepStrictEqual([...map.layers.keys()], [], 'dispose() removes every layer');
        assert.strictEqual(map.fire('styledata') || true, true);
        console.log('  ✓ a layer is mounted while its effect is on and removed when it is off');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 7. A style that is not ready yet: retried on the next frame
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 12, tiles: [], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const framesAsked = [];
        globalThis.requestAnimationFrame = (fn) => { framesAsked.push(fn); return framesAsked.length; };
        globalThis.cancelAnimationFrame = () => {};
        const api = lighting.create(maplibre, map, { dem: dem('g'), imagesBase: 'images/terrain/' });
        map.refuse = true;
        api.apply(only('phong'));
        assert.deepStrictEqual([...map.layers.keys()], [], 'a style that is still loading takes no layer');
        assert.strictEqual(api.fallback().phong, false, 'and that is not a renderer that is not supported');
        assert.strictEqual(framesAsked.length, 1, 'a frame is booked to try again');
        map.refuse = false;
        framesAsked.shift()();
        assert(map.getLayer('m3d-live-phong'), 'the next frame adds it');
        api.dispose();
        delete globalThis.requestAnimationFrame;
        delete globalThis.cancelAnimationFrame;
        console.log('  ✓ a style that is not ready yet is retried on the next frame');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 8. A renderer this GPU cannot run: reported once, the tiles draw it
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        gl.getShaderParameter = () => false;
        gl.getShaderInfoLog = () => 'precision';
        const map = makeMap(gl, { zoom: 12, tiles: [], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const reported = [];
        const api = lighting.create(maplibre, map, {
            dem: dem('h'),
            imagesBase: 'images/terrain/',
            onUnsupported: (name, reason) => reported.push([name, reason])
        });
        api.apply(ALL);
        assert.deepStrictEqual([...map.layers.keys()], [], 'no layer a GPU refused is left on the map');
        assert.deepStrictEqual(reported.map((r) => r[0]), ['matcap', 'phong', 'shadow'], 'every effect that could not be drawn is reported');
        assert.deepStrictEqual(api.fallback(), { matcap: true, phong: true, shadow: true });
        assert(errors.some((line) => /not supported|falling back/.test(line)), 'and the reason is in the console');
        api.apply(ALL);
        assert.strictEqual(reported.length, 3, 'reported once, not on every pass');
        api.dispose();
        console.log('  ✓ a renderer this GPU cannot run is reported once and left to the tiles');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 9. The decoded tiles are bounded in bytes, not in tiles
     * ══════════════════════════════════════════════════════════════════════ */
    {
        /* 512 px tiles (the LiDAR archive) are 1 MB each: a bound of 400 tiles
         * was 400 MB of heap. Twelve tiles with a 4 MB budget keep four. */
        const server = makeServer(512, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 12, tiles: [], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const api = lighting.create(maplibre, map, { dem: dem('i'), imagesBase: 'images/terrain/', decodedBytes: 4 * 1024 * 1024 });
        const asked = [];
        for (let x = 0; x < 12; x++) asked.push(lighting._dem.fetchDecoded({ template: 'https://dem.test/i/{z}/{x}/{y}.png', encoding: 'terrarium', tileSize: 512 }, 5, x, 7, null));
        const tiles = await Promise.all(asked);
        assert(tiles.every(Boolean), 'every tile asked for is delivered');
        const kept = lighting._dem.decoded.size;
        const bytes = lighting._dem.decodedBytes;
        assert(kept >= 4 && kept < 12, 'the cache holds what its budget allows, not every tile (' + kept + ' tiles)');
        assert(bytes <= 4 * 1024 * 1024, 'and never more bytes than the budget (' + bytes + ')');
        assert.strictEqual(bytes, kept * 512 * 512 * 4, 'the accounting is the tiles that are kept');
        const again = await lighting._dem.fetchDecoded({ template: 'https://dem.test/i/{z}/{x}/{y}.png', encoding: 'terrarium', tileSize: 512 }, 5, 11, 7, null);
        assert(again, 'a tile that was dropped is asked for again');
        api.dispose();
        console.log('  ✓ the decoded tiles are bounded in bytes, not in tiles');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 10. The caller is told when — and only when — the mounted set changes
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const server = makeServer(256, null);
        globalThis.fetch = server.fetch;
        const gl = makeGl();
        const map = makeMap(gl, { zoom: 12, tiles: [], flat: [], center: [25.5, 45.5], bounds: [25.45, 45.45, 25.55, 45.55] });
        const told = [];
        const api = lighting.create(maplibre, map, { dem: dem('j'), imagesBase: 'images/terrain/', onChange: (m) => told.push(m) });
        const none = { enabled: true, master: 1, matcap: { enabled: false }, phong: { enabled: false }, shadow: { enabled: false } };
        api.apply(none);
        assert.deepStrictEqual(told, [], 'nothing mounted: nothing to tell');
        api.apply(only('phong'));
        assert.deepStrictEqual(told, ['phong'], 'an effect switched on is told once');
        api.apply(only('phong'));
        assert.deepStrictEqual(told, ['phong'], 'the same pass again says nothing');
        api.apply({ ...only('phong'), phong: { ...only('phong').phong, azimuth: 10, altitude: 20 } });
        assert.deepStrictEqual(told, ['phong'], 'and neither does a parameter change (the light slider moves 20 times a second)');
        api.apply(ALL);
        assert.strictEqual(told[told.length - 1], 'matcap,phong,shadow', 'every effect that is on is told');
        assert.strictEqual(new Set(told).size, told.length, 'never the same set twice');
        api.apply({ ...ALL, enabled: false });
        assert.strictEqual(told[told.length - 1], '', 'and the row switched off');
        assert.strictEqual(new Set(told).size, told.length, 'never the same set twice');
        api.apply(only('shadow'));
        assert.strictEqual(told[told.length - 1], 'shadow');
        /* A style reload dropped a layer that is still wanted: it is put back
         * at the top of the map — the same name, another place in the order —
         * and that is told. */
        const before = told.length;
        map.layers.delete('m3d-live-shadow');
        map.fire('styledata');
        assert(map.getLayer('m3d-live-shadow'), 'put back');
        assert.strictEqual(told.length, before + 1, 'and told once');
        assert.strictEqual(told[told.length - 1], 'shadow');
        map.fire('styledata');
        assert.strictEqual(told.length, before + 1, 'a style event that dropped nothing says nothing');
        /* A listener that throws never blocks the layers. */
        const api2 = lighting.create(maplibre, map, {
            dem: dem('k'),
            imagesBase: 'images/terrain/',
            onChange: () => { throw Error('a listener that throws'); }
        });
        api2.apply(only('matcap'));
        assert(map.getLayer('m3d-live-matcap'), 'a listener that throws never blocks the layers');
        api2.dispose();
        api.dispose();
        console.log('  ✓ the caller is told when, and only when, the mounted set changes');
    }

    } finally {
        /* a failure from here on is reported by the caller, not collected */
        console.error = error;
    }

    console.log('\n✅ test-map3d-live-lighting.js passed all checks successfully.');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
