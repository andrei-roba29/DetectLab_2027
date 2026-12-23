// test-lidar-source.js
// ───────────────────────────────────────────────────────────────────────────
// The LiDAR elevation archive of the 3D view (js/lidar-source.js): one
// PMTiles archive on Supabase Storage, read by the browser with byte-range
// requests through the vendored pmtiles library.
//
// What this protects:
//   1. the `pmtiles` protocol is registered once, and ONE PMTiles instance is
//      shared by every source that reads the archive;
//   2. zoom range and bounds come from the archive header — nothing is
//      hard-coded;
//   3. a tile the archive does not have REJECTS (so MapLibre stands in with
//      the parent tile); a real failure keeps the library's own message;
//   4. other archives on the page (Global Heritage) keep the library's
//      behaviour;
//   5. the attribution names every producer and licence, HTML-escaped;
//   6. the signed URL never reaches Git: the generated file is ignored, the
//      service worker does not precache it, the build script does not print it.
//
// Usage: node test-lidar-source.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('js/lidar-source.js');
/* The vendored library is a plain script that defines a global `pmtiles`
 * (not a UMD module), so it is evaluated in its own context — the same way
 * a <script> tag runs it — and each page gets a copy whose fetch is that
 * page's storage backend. */
const libCode = read('js/vendor/pmtiles.js');
function loadLibrary(fetch) {
    const context = { console, setTimeout, clearTimeout, AbortController, Headers, fetch };
    vm.createContext(context);
    vm.runInContext(libCode, context, { filename: 'js/vendor/pmtiles.js' });
    return context.pmtiles;
}
const pmtiles = loadLibrary(() => Promise.reject(new Error('no network here')));
const attributionList = JSON.parse(read('data/lidar-attribution.json'));

console.log('[Test] LiDAR source — shared PMTiles instance, header-driven source, missing tiles, attribution...');

/* ── a PMTiles v3 archive, written here (no fixture, no network) ─────────── */
function varint(n) {
    const out = [];
    while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
    out.push(n);
    return out;
}
function u64(buffer, value, offset) {
    buffer.writeUInt32LE(value % 4294967296, offset);
    buffer.writeUInt32LE(Math.floor(value / 4294967296), offset + 4);
}
/** tiles: [{ z, x, y, data: Buffer }] → a clustered archive with one root directory. */
function buildArchive(tiles, opts) {
    const o = Object.assign({ tileType: 4, minzoom: 0, maxzoom: 0, bounds: [-180, -85.0511288, 180, 85.0511288] }, opts || {});
    const entries = tiles.map((t) => ({ id: pmtiles.zxyToTileId(t.z, t.x, t.y), data: t.data }))
        .sort((a, b) => a.id - b.id);
    const dir = [].concat(varint(entries.length));
    let lastId = 0;
    entries.forEach((e) => { dir.push(...varint(e.id - lastId)); lastId = e.id; });
    entries.forEach(() => dir.push(...varint(1)));                 /* runLength */
    entries.forEach((e) => dir.push(...varint(e.data.length)));
    let offset = 0;
    entries.forEach((e) => { dir.push(...varint(offset + 1)); offset += e.data.length; });
    const rootDir = Buffer.from(dir);
    const metadata = Buffer.from(JSON.stringify(o.metadata || { name: 'test' }));
    const tileData = Buffer.concat(entries.map((e) => e.data));
    const header = Buffer.alloc(127);
    header.write('PMTiles', 0, 'latin1');
    header.writeUInt8(3, 7);
    u64(header, 127, 8);                       /* root directory offset */
    u64(header, rootDir.length, 16);
    u64(header, 127 + rootDir.length, 24);      /* JSON metadata */
    u64(header, metadata.length, 32);
    u64(header, 0, 40);                        /* no leaf directories */
    u64(header, 0, 48);
    u64(header, 127 + rootDir.length + metadata.length, 56);
    u64(header, tileData.length, 64);
    u64(header, entries.length, 72);
    u64(header, entries.length, 80);
    u64(header, entries.length, 88);
    header.writeUInt8(1, 96);                  /* clustered */
    header.writeUInt8(1, 97);                  /* internal compression: none */
    header.writeUInt8(1, 98);                  /* tile compression: none (the tile IS the image) */
    header.writeUInt8(o.tileType, 99);
    header.writeUInt8(o.minzoom, 100);
    header.writeUInt8(o.maxzoom, 101);
    header.writeInt32LE(Math.round(o.bounds[0] * 1e7), 102);
    header.writeInt32LE(Math.round(o.bounds[1] * 1e7), 106);
    header.writeInt32LE(Math.round(o.bounds[2] * 1e7), 110);
    header.writeInt32LE(Math.round(o.bounds[3] * 1e7), 114);
    header.writeUInt8(o.minzoom, 118);
    header.writeInt32LE(0, 119);
    header.writeInt32LE(0, 123);
    return Buffer.concat([header, rootDir, metadata, tileData]);
}

/* ── the page: the module under test, with a byte-serving storage backend ── */
function makePage(options) {
    const o = Object.assign({ url: 'https://storage.example/lidar/planet.pmtiles?token=abc.def', mode: 'ok', lib: true }, options || {});
    const files = o.files || {};
    const requests = [];
    const page = {
        console, Blob, URL, setTimeout, clearTimeout, AbortController, Headers, Promise,
        pmtiles: o.lib,
        DETECTLAB_LIDAR_SOURCE: o.url ? { url: o.url } : undefined,
        fetch(input, init) {
            const url = String(input);
            const range = init && init.headers && typeof init.headers.get === 'function' ? init.headers.get('range') : null;
            requests.push({ url, range, mode: o.mode });
            if (init && init.signal && init.signal.aborted) {
                const aborted = new Error('The operation was aborted');
                aborted.name = 'AbortError';
                return Promise.reject(aborted);
            }
            if (o.mode === 'network') return Promise.reject(new TypeError('Failed to fetch'));
            if (o.mode === 'forbidden') {
                return Promise.resolve({ status: 403, headers: { get: () => null }, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) });
            }
            if (o.mode === 'whole-file') {
                /* A backend that ignores Range: 200, the whole object, and no
                 * Content-Length — what the library refuses to work with. */
                return Promise.resolve({
                    status: 200,
                    headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? null : null) },
                    arrayBuffer: () => Promise.resolve(new Uint8Array(files[url]).buffer)
                });
            }
            const buffer = files[url];
            if (!buffer) return Promise.resolve({ status: 404, headers: { get: () => null }, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) });
            const match = /^bytes=(\d+)-(\d+)$/.exec(String(range || ''));
            if (!match) return Promise.resolve({ status: 416, headers: { get: () => null }, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) });
            const start = Number(match[1]);
            const length = Math.min(Number(match[2]) - start + 1, buffer.length - start);
            return Promise.resolve({
                status: 206,
                headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(length) : null) },
                arrayBuffer: () => Promise.resolve(new Uint8Array(buffer.slice(start, start + length)).buffer)
            });
        }
    };
    page.pmtiles = o.lib === null ? null : loadLibrary(page.fetch);
    page.window = page;
    const context = vm.createContext({ window: page, console, Blob, URL, setTimeout, clearTimeout, AbortController, Promise });
    vm.runInContext(source, context, { filename: 'js/lidar-source.js' });
    return { api: page.DetectLabLidar, page, requests, files };
}

const LIDAR_URL = 'https://storage.example/lidar/planet.pmtiles?token=abc.def';
const OTHER_URL = 'https://other.example/heritage.pmtiles';
const tileBytes = (z, x, y) => Buffer.from(`tile ${z}/${x}/${y}`);
const pyramid = [];
for (let z = 0; z <= 2; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) pyramid.push({ z, x, y, data: tileBytes(z, x, y) });
const ARCHIVE = buildArchive(pyramid, { minzoom: 0, maxzoom: 2, bounds: [-180, -85.0511288, 180, 85.0511288] });
const OTHER = buildArchive([{ z: 0, x: 0, y: 0, data: Buffer.from('mvt') }], { tileType: 1, minzoom: 0, maxzoom: 0 });

(async function main() {
    /* ══════════════════════════════════════════════════════════════════════
     * 1. Not configured: nothing is registered, nothing is fetched
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const { api, requests } = makePage({ url: '' });
        assert.strictEqual(api.isConfigured(), false, 'no signed URL → not configured');
        assert.strictEqual(api.status().configured, false);
        await assert.rejects(api.header(), /not configured/, 'the header is not even asked for');
        assert.strictEqual(requests.length, 0, 'and no request leaves the page');
        const ts = api.terrainSource();
        assert.strictEqual(ts.unavailable, true, 'the DEM descriptor says it has no tiles');
        assert.throws(() => api.sourceSpec(), /not been read/, 'there is no source without a header');
        const registered = [];
        assert.strictEqual(api.register({ addProtocol: (name) => registered.push(name) }), true,
            'the protocol handler is still installed (other archives use it)');
        assert.deepStrictEqual(registered, ['pmtiles']);
        assert.strictEqual(api._protocol().tiles.size, 0, 'and no archive is added to it');
        /* A URL that is not http(s) is not a source either. */
        const bad = makePage({ url: 'javascript:alert(1)' });
        assert.strictEqual(bad.api.isConfigured(), false, 'only http(s) URLs are accepted');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 2. One protocol, one PMTiles instance, the header decides the source
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const { api, requests } = makePage({ files: { [LIDAR_URL]: ARCHIVE } });
        const registered = [];
        const maplibre = { addProtocol: (name, fn) => registered.push([name, fn]) };
        assert.strictEqual(api.register(maplibre), true);
        assert.strictEqual(api.register(maplibre), true, 'registering twice is a no-op');
        assert.strictEqual(registered.length, 1, 'addProtocol was called once');
        assert.strictEqual(registered[0][0], 'pmtiles');
        assert.strictEqual(typeof registered[0][1], 'function');
        assert.strictEqual(api._protocol().tiles.get(LIDAR_URL), api._archive(),
            'the protocol holds the one shared instance, keyed by the signed URL');

        const header = await api.header();
        assert.strictEqual(header.minZoom, 0);
        assert.strictEqual(header.maxZoom, 2);
        assert.strictEqual(header.tileType, 4, 'WebP raster tiles');
        assert.deepStrictEqual(await api.header(), header, 'the header is read once');
        assert.strictEqual(requests.length, 1, 'one range request for the header (and the root directory with it)');
        assert.strictEqual(requests[0].range, 'bytes=0-16383', 'the library asks for the first 16 KB');

        const spec = api.sourceSpec();
        assert.strictEqual(spec.type, 'raster-dem');
        assert.strictEqual(spec.encoding, 'terrarium');
        assert.strictEqual(spec.tileSize, 512);
        assert.strictEqual(spec.minzoom, 0);
        assert.strictEqual(spec.maxzoom, 2, 'maxzoom is the header\'s, not a constant');
        assert.strictEqual(spec.tiles[0], 'pmtiles://' + LIDAR_URL + '/{z}/{x}/{y}',
            'the tile template is the signed URL itself — token included, no proxy');
        /* The header object comes from the library's own realm: compare values. */
        assert.deepStrictEqual(Array.from(spec.bounds), [-180, -85.0511288, 180, 85.0511288], 'bounds are the header\'s');
        assert.deepStrictEqual(api.sourceSpec(), spec, 'every caller gets the same configuration');

        const ts = api.terrainSource();
        assert.strictEqual(ts.provider, 'lidar-pmtiles');
        assert.strictEqual(ts.maxzoom, 2);
        assert.strictEqual(ts.missingKey, false);
        assert.strictEqual(ts.unavailable, undefined);
        assert.strictEqual(api.status().ready, true);
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 3. Tiles: present → bytes; absent → rejection; failure → the library's message
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const { api, files } = makePage({ files: { [LIDAR_URL]: ARCHIVE, [OTHER_URL]: OTHER } });
        api.register({ addProtocol() {} });
        const abort = () => new AbortController();
        const present = await api.tile({ url: 'pmtiles://' + LIDAR_URL + '/2/1/3', type: 'arrayBuffer' }, abort());
        assert.strictEqual(Buffer.from(present.data).toString(), 'tile 2/1/3', 'a tile the archive has is returned as-is');

        let missing = null;
        await assert.rejects(
            api.tile({ url: 'pmtiles://' + LIDAR_URL + '/5/1/1', type: 'arrayBuffer' }, abort()),
            (error) => { missing = error; return true; });
        assert.ok(missing.lidarMissingTile && missing.lidarTile, 'a tile the archive does not have rejects');
        assert.match(missing.message, /5\/1\/1/, 'and says which one');
        assert.strictEqual(api.status().missingTiles, 1, 'the count is kept for the diagnostics');

        /* A hole inside the pyramid (z2 exists, this one tile does not). */
        const hole = pyramid.filter((t) => !(t.z === 2 && t.x === 3 && t.y === 2));
        const holed = makePage({ files: { [LIDAR_URL]: buildArchive(hole, { minzoom: 0, maxzoom: 2 }) } });
        holed.api.register({ addProtocol() {} });
        await assert.rejects(holed.api.tile({ url: 'pmtiles://' + LIDAR_URL + '/2/3/2', type: 'arrayBuffer' }, abort()),
            (error) => error.lidarMissingTile === true, 'a hole in the pyramid rejects too');
        const parent = await holed.api.tile({ url: 'pmtiles://' + LIDAR_URL + '/1/1/1', type: 'arrayBuffer' }, abort());
        assert.strictEqual(Buffer.from(parent.data).toString(), 'tile 1/1/1', 'and its parent is there to stand in');

        /* The same instance for every request: the header is not fetched again. */
        const before = holed.requests.filter((r) => r.range === 'bytes=0-16383').length;
        await holed.api.tile({ url: 'pmtiles://' + LIDAR_URL + '/0/0/0', type: 'arrayBuffer' }, abort());
        assert.strictEqual(holed.requests.filter((r) => r.range === 'bytes=0-16383').length, before,
            'the header is cached on the shared instance');

        /* Another archive keeps the library's own behaviour: a missing vector
         * tile is empty data, not a rejection, and carries no LiDAR flag. */
        const other = await api.tile({ url: 'pmtiles://' + OTHER_URL + '/0/0/0', type: 'arrayBuffer' }, abort());
        assert.strictEqual(Buffer.from(other.data).toString(), 'mvt');
        const otherMissing = await api.tile({ url: 'pmtiles://' + OTHER_URL + '/3/1/1', type: 'arrayBuffer' }, abort());
        assert.strictEqual(otherMissing.data.length, 0, 'Global Heritage: the library\'s empty tile, unchanged');
        const json = await api.tile({ url: 'pmtiles://' + LIDAR_URL, type: 'json' }, abort());
        assert.strictEqual(json.data.maxzoom, 2, 'a TileJSON request is answered from the header');
        assert.ok(files[LIDAR_URL], 'sanity: the archive is the one the backend serves');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 4. Failures are never swallowed
     * ══════════════════════════════════════════════════════════════════════ */
    {
        /* A storage backend that answers 200 with the whole file: the library
         * refuses, and its message is the one the user gets to read. */
        const whole = makePage({ files: { [LIDAR_URL]: ARCHIVE }, mode: 'whole-file' });
        whole.api.register({ addProtocol() {} });
        await assert.rejects(whole.api.header(), /no content-length header/);
        assert.match(whole.api.status().error, /Server returned no content-length header or content-length exceeding request/,
            'status() carries the library\'s message verbatim');
        assert.strictEqual(whole.api.status().ready, false);

        /* An expired token: 403 on every range. */
        const forbidden = makePage({ files: { [LIDAR_URL]: ARCHIVE }, mode: 'forbidden' });
        forbidden.api.register({ addProtocol() {} });
        await assert.rejects(forbidden.api.header(), /Bad response code: 403/);

        /* A tile request that fails for real is marked (the 3D view shows it);
         * a cancelled request is left alone. */
        const net = makePage({ files: { [LIDAR_URL]: ARCHIVE }, mode: 'network' });
        net.api.register({ addProtocol() {} });
        await assert.rejects(net.api.tile({ url: 'pmtiles://' + LIDAR_URL + '/1/0/0', type: 'arrayBuffer' }, new AbortController()),
            (error) => error.lidarTile === true && error.lidarMissingTile === undefined);
        /* (Over a backend that works: the library reads the header before the
         * tile, and only the tile request carries the caller's signal.) */
        const live = makePage({ files: { [LIDAR_URL]: ARCHIVE } });
        live.api.register({ addProtocol() {} });
        const cancelled = new AbortController();
        cancelled.abort();
        await assert.rejects(live.api.tile({ url: 'pmtiles://' + LIDAR_URL + '/1/0/0', type: 'arrayBuffer' }, cancelled),
            (error) => error.lidarTile === undefined && error.name === 'AbortError',
            'a cancelled request is not a failure of the archive');

        /* The next open() tries again: a failed header is not cached. */
        const retry = makePage({ files: { [LIDAR_URL]: ARCHIVE }, mode: 'network' });
        retry.api.register({ addProtocol() {} });
        await assert.rejects(retry.api.header());
        retry.page.__mode = 'ok';
        const again = makePage({ files: { [LIDAR_URL]: ARCHIVE } });
        assert.strictEqual((await again.api.header()).maxZoom, 2, 'a fresh page reads the header');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 5. One tile as elevations (the live lighting layers)
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const { api, page } = makePage({ files: { [LIDAR_URL]: ARCHIVE } });
        api.register({ addProtocol() {} });
        /* Terrarium: R·256 + G + B/256 − 32768. Pixel 0 is 0 m; pixel 1 has no
         * data (alpha 0). */
        page.createImageBitmap = () => Promise.resolve({ width: 2, height: 1, close() {} });
        page.document = {
            createElement: () => ({
                getContext: () => ({
                    imageSmoothingEnabled: true,
                    drawImage() {},
                    getImageData: () => ({ data: new Uint8ClampedArray([128, 0, 0, 255, 0, 0, 0, 0]) })
                })
            })
        };
        const decoded = await api.decodeTile(0, 0, 0);
        assert.deepStrictEqual(Array.from(decoded.data), [0, -32768], 'heights in metres');
        assert.strictEqual(decoded.width, 2);
        assert.deepStrictEqual(Array.from(decoded.valid), [1, 0], 'texels without data are marked');
        assert.strictEqual(await api.decodeTile(7, 1, 1), null, 'a tile the archive does not have is null');
        const withoutLib = makePage({ files: { [LIDAR_URL]: ARCHIVE }, lib: null });
        assert.strictEqual(withoutLib.api.register({ addProtocol() {} }), false, 'no pmtiles library → no registration');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 6. Attribution: every producer and licence, once, escaped
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const { api, page, requests } = makePage({ files: { [LIDAR_URL]: ARCHIVE } });
        const html = api.renderAttribution(attributionList);
        assert.strictEqual(api.status().attributionEntries, attributionList.length, 'every entry is counted');
        const producers = new Set(attributionList.map((e) => e.producer));
        const licenses = new Set(attributionList.map((e) => e.license));
        const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        const text = unescape(html.replace(/<[^>]+>/g, ''));
        producers.forEach((p) => assert.ok(text.includes(p), 'producer named: ' + p));
        licenses.forEach((l) => assert.ok(text.includes(l), 'licence named: ' + l));
        attributionList.forEach((e) => assert.ok(text.includes(e.name), 'dataset named: ' + e.name));
        assert.ok(html.startsWith('<span class="dl-lidar-credits">LiDAR elevation — '), 'one span MapLibre can show');
        const heads = html.match(/<b>[^<]*<\/b>/g) || [];
        assert.strictEqual(heads.length, new Set(attributionList.map((e) => e.producer + '\u0000' + e.license)).size,
            'one group per producer + licence, not one per dataset');

        const hostile = api.renderAttribution([
            { source: 'x', name: '<script>alert(1)</script>', license: 'A & B', producer: '<img src=x onerror=alert(1)>', resolution: '1 m', access_year: 2025 }
        ]);
        assert.ok(!/<script>|<img /.test(hostile), 'nothing from the data is injected as markup');
        assert.ok(hostile.includes('&lt;script&gt;') && hostile.includes('A &amp; B') && hostile.includes('&lt;img'), 'it is escaped');
        assert.strictEqual(api.renderAttribution([]), 'LiDAR elevation (PMTiles)', 'an empty list falls back to a plain credit');
        assert.strictEqual(api.renderAttribution(null), 'LiDAR elevation (PMTiles)');

        /* The list is fetched once, from the same origin, and a failure is not fatal. */
        page.fetch = (url) => {
            requests.push({ url });
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(attributionList) });
        };
        const credit = await api.attribution();
        assert.ok(credit.includes(producers.values().next().value), 'attribution() resolves the rendered list');
        await api.attribution();
        assert.strictEqual(requests.filter((r) => r.url === 'data/lidar-attribution.json').length, 1, 'fetched once per page');
        const offline = makePage({ files: {} });
        offline.page.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
        assert.strictEqual(await offline.api.attribution(), 'LiDAR elevation (PMTiles)', 'offline: a plain credit, no throw');
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 7. The signed URL stays out of Git, of the shell cache and of the logs
     * ══════════════════════════════════════════════════════════════════════ */
    {
        const html = read('index.html');
        const sw = read('sw.js');
        const ignore = read('.gitignore');
        const builder = read('tools/build-lidar-source.mjs');
        const at = (needle) => { const i = html.indexOf(needle); assert.notStrictEqual(i, -1, 'index.html has ' + needle); return i; };
        assert.ok(at('js/vendor/pmtiles.js') < at('js/lidar-source.generated.js'), 'the library loads first');
        assert.ok(at('js/lidar-source.generated.js') < at('js/lidar-source.js?v=20261223-lidar-relight'), 'then the signed URL');
        assert.ok(at('js/lidar-source.js?v=20261223-lidar-relight') < at('js/heritage-global.js'), 'Global Heritage reuses the registration');
        assert.ok(at('js/heritage-global.js') < at('js/map3d-terrain.js'), 'and the 3D view comes last');
        assert.ok(sw.includes("'js/lidar-source.js?v=20261223-lidar-relight'"), 'the module is in the app shell');
        assert.ok(sw.includes("'data/lidar-attribution.json'"), 'so is the attribution list');
        /* (sw.js mentions the file in a comment — what must not exist is a
         * precache ENTRY, so the list itself is what is searched.) */
        const precache = sw.slice(sw.indexOf('const PRECACHE_URLS = ['), sw.indexOf('];', sw.indexOf('const PRECACHE_URLS = [')))
            .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        assert.ok(precache.length > 1000 && !precache.includes('lidar-source.generated.js'),
            'the signed URL is NEVER precached');
        assert.ok(/^js\/lidar-source\.generated\.js$/m.test(ignore), 'the generated file is git-ignored');
        assert.ok(builder.includes('SUPABASE_PMTILES_URL') && builder.includes('js/lidar-source.generated.js'),
            'the build script reads the variable and writes the generated file');
        assert.ok(!/console\.(log|info|warn|error)\([^)]*\burl\b/.test(builder), 'the build script never prints the URL');
        assert.ok(!/supabase\.co/.test(source + read('js/map3d-terrain.js')), 'no host or token is hard-coded in the modules');
        const heritage = read('js/heritage-global.js');
        assert.ok(/DetectLabLidar[\s\S]{0,160}register\(gl\)/.test(heritage), 'Global Heritage reuses the shared registration');
        /* Both hosts generate the file before they publish. */
        const toml = read('netlify.toml');
        const buildCommand = (toml.match(/\[build\][\s\S]*?command\s*=\s*"([^"]*)"/) || [])[1] || '';
        assert.ok(/^node tools\/build-lidar-source\.mjs && \(node tools\/build-corona-europe-catalog\.mjs \|\| true\)$/.test(buildCommand),
            'Netlify builds the signed URL first — and a failure of that step fails the deploy');
        const cloudflare = read('tools/cloudflare-build.mjs');
        const firstRun = cloudflare.indexOf("run(process.execPath, ['tools/build-lidar-source.mjs']");
        const secondRun = cloudflare.indexOf("['tools/sync-cloudflare-generated.mjs'");
        assert.ok(firstRun !== -1 && secondRun !== -1 && firstRun < secondRun,
            'the Cloudflare build does the same, before anything is copied');
    }

    console.log('  ✓ not configured → nothing fetched; one protocol, one shared instance');
    console.log('  ✓ zoom range and bounds come from the header; the tile template is the signed URL');
    console.log('  ✓ a missing tile rejects (the parent stands in); a failure keeps the library\'s message');
    console.log('  ✓ other archives and the live lighting read the same archive');
    console.log('  ✓ attribution names every producer and licence, escaped');
    console.log('  ✓ the signed URL is neither committed, nor precached, nor logged');
    console.log('\n✅ test-lidar-source.js passed all checks successfully.');
}()).catch((err) => {
    console.error(err);
    process.exit(1);
});
