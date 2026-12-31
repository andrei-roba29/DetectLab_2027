'use strict';
// The pure half of Download and Snapshot (js/terrain-export.js): projections,
// georeferencing, the GeoTIFF writer, picture metadata, tile maths, and the
// catalogue of every layer. The browser half (capture, DEM mosaic, layer
// export) is test-terrain-export-browser.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
// The engine reads the page's globals (registry, mirror, modules) from its
// root: in Node that is the global object, so the real registry can be loaded.
globalThis.window = globalThis;
const E = require('./js/terrain-export.js');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const TAGS = { ASCII: 2, SHORT: 3, LONG: 4, DOUBLE: 12 };
const TYPE_SIZE = { 2: 1, 3: 2, 4: 4, 12: 8 };

/** A minimal TIFF reader: enough to prove what the writer put where. */
function readTiff(buffer) {
    const dv = new DataView(buffer);
    assert.strictEqual(dv.getUint8(0), 0x49, 'little-endian byte order mark');
    assert.strictEqual(dv.getUint8(1), 0x49);
    assert.strictEqual(dv.getUint16(2, true), 42, 'TIFF magic');
    const ifd = dv.getUint32(4, true);
    const count = dv.getUint16(ifd, true);
    const tags = new Map();
    const order = [];
    for (let i = 0; i < count; i++) {
        const at = ifd + 2 + i * 12;
        const tag = dv.getUint16(at, true), type = dv.getUint16(at + 2, true), n = dv.getUint32(at + 4, true);
        const bytes = n * TYPE_SIZE[type];
        const offset = bytes > 4 ? dv.getUint32(at + 8, true) : at + 8;
        let values;
        if (type === TAGS.ASCII) values = new Uint8Array(buffer, offset, n);
        else {
            values = [];
            for (let k = 0; k < n; k++) {
                values.push(type === TAGS.SHORT ? dv.getUint16(offset + k * 2, true)
                    : type === TAGS.LONG ? dv.getUint32(offset + k * 4, true)
                    : dv.getFloat64(offset + k * 8, true));
            }
        }
        tags.set(tag, { type, count: n, values, offset });
        order.push(tag);
    }
    return { ifd, count, tags, order, next: dv.getUint32(ifd + 2 + count * 12, true), view: dv };
}
function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function readPngChunks(bytes) {
    assert.deepStrictEqual(Array.from(bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const chunks = [];
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 8; at + 8 <= bytes.length;) {
        const length = dv.getUint32(at);
        const type = Buffer.from(bytes.subarray(at + 4, at + 8)).toString('latin1');
        const body = bytes.subarray(at + 8, at + 8 + length);
        const crc = dv.getUint32(at + 8 + length);
        assert.strictEqual(crc32(bytes.subarray(at + 4, at + 8 + length)), crc, `CRC of ${type}`);
        chunks.push({ type, body });
        at += 12 + length;
    }
    return chunks;
}

// ── projections ────────────────────────────────────────────────────────────
for (const [lon, lat] of [[0, 0], [21, 46], [-122.4194, 37.7749], [24.9415, 60.171], [-43.1729, -22.9068]]) {
    const [x, y] = E.toMercator(lon, lat);
    const back = E.fromMercator(x, y);
    near(back[0], lon, 1e-9, `lon round trip ${lon}`);
    near(back[1], lat, 1e-9, `lat round trip ${lat}`);
}
near(E.toMercator(180, E.MAX_LAT)[0], 20037508.342789244, 1e-6, 'Web Mercator half circumference');
near(E.toMercator(0, E.MAX_LAT)[1], 20037508.342789244, 1e-3, 'Web Mercator at the latitude limit');
near(E.toMercator(0, 0)[0], 0, 1e-9, 'origin x');
near(E.toMercator(0, 0)[1], 0, 1e-6, 'origin y');

// Krüger series against proj4 (EPSG:4326 → UTM), to the millimetre.
for (const [lon, lat, zone, south, east, north] of [
    [21, 46, 34, false, 500000.000, 5094047.492],
    [-0.1276, 51.5072, 30, false, 699330.984, 5710142.067],
    [24.9415, 60.171, 35, false, 385787.103, 6672235.482],
    [26.1025, 44.4268, 35, false, 428561.493, 4919670.032],
    [-43.1729, -22.9068, 23, true, 687394.593, 7465634.128],
    [179.9, -80, 60, true, 556196.057, 1117013.304]
]) {
    const [e, n] = E.toUtm(lon, lat, zone, south);
    near(e, east, 2e-3, `UTM ${zone}${south ? 'S' : 'N'} easting at ${lon},${lat}`);
    near(n, north, 2e-3, `UTM ${zone}${south ? 'S' : 'N'} northing at ${lon},${lat}`);
}
assert.strictEqual(E.suggestUtmEpsg(21, 46), 32634);
assert.strictEqual(E.suggestUtmEpsg(-43.1729, -22.9068), 32723);
assert.strictEqual(E.suggestUtmEpsg(0.1, 0.1), 32631);
assert.strictEqual(E.suggestUtmEpsg(179.9, -80), 32760);
assert.strictEqual(E.suggestUtmEpsg(-180, 10), 32601);
assert.deepStrictEqual(E.utmZoneOf(32635), { zone: 35, south: false });
assert.deepStrictEqual(E.utmZoneOf(32723), { zone: 23, south: true });
assert.strictEqual(E.utmZoneOf(3857), null);
assert.strictEqual(E.crsLabel(3857), 'EPSG:3857 (Web Mercator)');
assert.strictEqual(E.crsLabel(4326), 'EPSG:4326 (WGS 84)');
assert.strictEqual(E.crsLabel(32723), 'EPSG:32723 (UTM 23S)');

// ── the CRS setting ────────────────────────────────────────────────────────
assert.deepStrictEqual(E.parseCrsSetting('3857'), { kind: 'epsg', epsg: 3857 });
assert.deepStrictEqual(E.parseCrsSetting('4326'), { kind: 'epsg', epsg: 4326 });
assert.deepStrictEqual(E.parseCrsSetting('utm'), { kind: 'utm' });
assert.deepStrictEqual(E.parseCrsSetting('nonsense'), { kind: 'epsg', epsg: 3857 });
assert.strictEqual(E.resolveCrs({ kind: 'utm' }, 21, 46), 32634);
assert.strictEqual(E.resolveCrs({ kind: 'epsg', epsg: 4326 }, 21, 46), 4326);
assert.strictEqual(E.resolveCrs({ kind: 'epsg', epsg: 9999 }, 21, 46), 3857, 'an unsupported code falls back to Web Mercator');
assert.strictEqual(E.resolveCrs(undefined, 21, 46), 3857);

// ── georeferencing ─────────────────────────────────────────────────────────
const merc = E.toMercatorBbox({ west: 26.0, south: 44.4, east: 26.02, north: 44.42 });
const W = 400, H = 300;
const g3857 = E.georefForMercatorGrid(merc, W, H, { kind: 'epsg', epsg: 3857 });
assert.strictEqual(g3857.epsg, 3857);
assert.strictEqual(g3857.geographic, false);
assert.strictEqual(g3857.rotated, false);
assert.strictEqual(g3857.maxResidualPx, 0, 'the Mercator grid is exact in EPSG:3857');
near(g3857.geoTransform[0], merc.west, 1e-6, 'origin x');
near(g3857.geoTransform[3], merc.north, 1e-6, 'origin y');
near(g3857.geoTransform[1], (merc.east - merc.west) / W, 1e-9, 'pixel width');
near(g3857.geoTransform[5], -(merc.north - merc.south) / H, 1e-9, 'pixel height (north-up: negative)');
assert.strictEqual(g3857.geoTransform[2], 0);
assert.strictEqual(g3857.geoTransform[4], 0);

const g4326 = E.georefForMercatorGrid(merc, W, H, { kind: 'epsg', epsg: 4326 });
assert.strictEqual(g4326.geographic, true);
assert.strictEqual(g4326.rotated, false);
assert.ok(g4326.maxResidualPx < 0.05, `a 2 km view is affine in degrees to a twentieth of a pixel (${g4326.maxResidualPx})`);
near(g4326.geoTransform[0], 26.0, 1e-4, 'degrees origin x');
near(g4326.geoTransform[3], 44.42, 1e-4, 'degrees origin y');
assert.strictEqual(E.residualWarning(4326, g4326.maxResidualPx), null);

const gutm = E.georefForMercatorGrid(merc, W, H, { kind: 'utm' });
assert.strictEqual(gutm.epsg, 32635, 'Bucharest is in UTM zone 35N');
assert.strictEqual(gutm.geographic, false);
assert.strictEqual(gutm.rotated, true, 'grid convergence rotates the UTM grid');
assert.ok(gutm.maxResidualPx < 0.05, `a 2 km view is affine in UTM to a twentieth of a pixel (${gutm.maxResidualPx})`);

const continent = E.toMercatorBbox({ west: -10, south: 35, east: 30, north: 60 });
const wide = E.georefForMercatorGrid(continent, 2000, 1400, { kind: 'epsg', epsg: 4326 });
assert.ok(wide.maxResidualPx > E.RESIDUAL_WARNING_PX, `a continent in degrees is far from affine (${wide.maxResidualPx} px)`);
assert.match(E.residualWarning(4326, wide.maxResidualPx, 'view'), /EPSG:4326.*px off at the corners/);
assert.strictEqual(E.residualWarning(3857, 0), null);
assert.strictEqual(E.georefForMercatorGrid(continent, 2000, 1400, { kind: 'epsg', epsg: 3857 }).maxResidualPx, 0);

// A snapshot of a turned view: the pixel grid is the Mercator plane rotated
// with the map. In EPSG:3857 the affine is the rotation itself.
const turned = [merc.west + 500, 0.3, 0.4, merc.north - 300, 0.4, -0.3];
const t3857 = E.georefFromMercatorAffine(turned, W, H, { kind: 'epsg', epsg: 3857 });
assert.strictEqual(t3857.rotated, true);
assert.strictEqual(t3857.maxResidualPx, 0);
for (let i = 0; i < 6; i++) near(t3857.geoTransform[i], turned[i], 1e-6, `rotated affine coefficient ${i}`);
const t4326 = E.georefFromMercatorAffine(turned, W, H, { kind: 'epsg', epsg: 4326 });
assert.strictEqual(t4326.rotated, true);
assert.ok(t4326.maxResidualPx < 0.05, `a turned 2 km view is affine in degrees to a twentieth of a pixel (${t4326.maxResidualPx})`);

const axis = E.georefFromBbox({ west: 0, south: 0, east: 40, north: 30 }, 4326, 4, 3);
assert.deepStrictEqual(axis.geoTransform, [0, 10, 0, 30, 0, -10]);
assert.strictEqual(axis.geographic, true);
assert.strictEqual(axis.rotated, false);

const world = E.worldFileFor(g3857).trim().split('\n').map(Number);
assert.strictEqual(world.length, 6, 'six lines');
near(world[0], g3857.geoTransform[1], 1e-9, 'x scale');
near(world[3], g3857.geoTransform[5], 1e-9, 'y scale');
near(world[4], g3857.geoTransform[0] + g3857.geoTransform[1] / 2, 1e-6, 'centre of the top-left pixel (x)');
near(world[5], g3857.geoTransform[3] + g3857.geoTransform[5] / 2, 1e-6, 'centre of the top-left pixel (y)');
const turnedWorld = E.worldFileFor(t3857).trim().split('\n').map(Number);
near(turnedWorld[1], 0.4, 1e-9, 'y skew of a turned view');
near(turnedWorld[2], 0.4, 1e-9, 'x skew of a turned view');
assert.deepStrictEqual(E.modelTransformationFor(axis),
    [10, 0, 0, 0, 0, -10, 0, 30, 0, 0, 0, 0, 0, 0, 0, 1]);
assert.deepStrictEqual(E.geoKeyDirectoryFor(4326, true), [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326]);
assert.deepStrictEqual(E.geoKeyDirectoryFor(32635, false), [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32635]);
assert.ok(E.crsWkt(4326).startsWith('GEOGCS["WGS 84"') && E.crsWkt(4326).includes('AUTHORITY["EPSG","4326"]'));
assert.ok(E.crsWkt(3857).startsWith('PROJCS["WGS 84 / Pseudo-Mercator"') && E.crsWkt(3857).includes('AUTHORITY["EPSG","3857"]'));
assert.ok(E.crsWkt(32635).includes('UTM zone 35N') && E.crsWkt(32635).includes('PARAMETER["central_meridian",27]'));
assert.ok(E.crsWkt(32723).includes('UTM zone 23S') && E.crsWkt(32723).includes('PARAMETER["false_northing",10000000]'));
assert.strictEqual(E.crsWkt(9999), '');

// ── the GeoTIFF writer ─────────────────────────────────────────────────────
const values = new Float32Array([1.5, -2.25, 0, 123456.789, NaN, 3.4028235e38]);
const buffer = E.encodeFloat32GeoTiff(values, 3, 2, g3857, {
    description: 'DetectLab elevation export', software: 'DetectLab', copyright: '© World hillshade · mapterhorn.com'
});
const tiff = readTiff(buffer);
assert.strictEqual(tiff.ifd, 8);
assert.strictEqual(tiff.next, 0, 'one IFD, no next');
assert.deepStrictEqual(tiff.order, [...tiff.order].sort((a, b) => a - b), 'tags in ascending order');
const tag = (id, type, count) => {
    const entry = tiff.tags.get(id);
    assert.ok(entry, `tag ${id} is present`);
    assert.strictEqual(entry.type, type, `tag ${id} type`);
    assert.strictEqual(entry.count, count, `tag ${id} count`);
    return entry.values;
};
assert.deepStrictEqual(tag(256, TAGS.LONG, 1), [3]);
assert.deepStrictEqual(tag(257, TAGS.LONG, 1), [2]);
assert.deepStrictEqual(tag(258, TAGS.SHORT, 1), [32], '32 bits per sample');
assert.deepStrictEqual(tag(259, TAGS.SHORT, 1), [1], 'uncompressed');
assert.deepStrictEqual(tag(262, TAGS.SHORT, 1), [1]);
assert.deepStrictEqual(tag(277, TAGS.SHORT, 1), [1], 'one band');
assert.deepStrictEqual(tag(278, TAGS.LONG, 1), [2], 'one strip');
assert.deepStrictEqual(tag(279, TAGS.LONG, 1), [24]);
assert.deepStrictEqual(tag(284, TAGS.SHORT, 1), [1]);
assert.deepStrictEqual(tag(339, TAGS.SHORT, 1), [3], 'IEEE float samples');
const strip = tag(273, TAGS.LONG, 1)[0];
assert.strictEqual(strip % 2, 0, 'pixel data starts on a word boundary');
assert.strictEqual(buffer.byteLength, strip + 24, 'nothing after the pixels');
const scale = tag(33550, TAGS.DOUBLE, 3);
near(scale[0], g3857.geoTransform[1], 1e-12, 'ModelPixelScale x');
near(scale[1], -g3857.geoTransform[5], 1e-12, 'ModelPixelScale y');
assert.strictEqual(scale[2], 0);
const tie = tag(33922, TAGS.DOUBLE, 6);
assert.deepStrictEqual(tie.slice(0, 3), [0, 0, 0]);
near(tie[3], g3857.geoTransform[0], 1e-9, 'ModelTiepoint x');
near(tie[4], g3857.geoTransform[3], 1e-9, 'ModelTiepoint y');
assert.deepStrictEqual(tag(34735, TAGS.SHORT, 16), E.geoKeyDirectoryFor(3857, false));
assert.strictEqual(Buffer.from(tag(42113, TAGS.ASCII, 4)).toString('latin1'), 'nan\0', 'GDAL_NODATA');
assert.strictEqual(Buffer.from(tag(270, TAGS.ASCII, 27)).toString('latin1'), 'DetectLab elevation export\0');
assert.strictEqual(Buffer.from(tag(305, TAGS.ASCII, 10)).toString('latin1'), 'DetectLab\0');
assert.strictEqual(Buffer.from(tag(33432, TAGS.ASCII, 37)).toString('utf8'), '© World hillshade · mapterhorn.com\0', 'ASCII tags carry UTF-8');
const pixels = new Float32Array(buffer.slice(strip, strip + 24));
for (let i = 0; i < values.length; i++) {
    if (Number.isNaN(values[i])) assert.ok(Number.isNaN(pixels[i]), `sample ${i} stays NaN`);
    else assert.strictEqual(pixels[i], values[i], `sample ${i} is the float32 that went in`);
}

// A turned grid (UTM, or a snapshot) is written as ModelTransformation.
const rotated = E.encodeFloat32GeoTiff(values, 3, 2, gutm);
const r = readTiff(rotated);
assert.ok(r.tags.has(34264) && !r.tags.has(33550) && !r.tags.has(33922), 'ModelTransformation replaces scale + tiepoint');
assert.deepStrictEqual(r.tags.get(34264).values, E.modelTransformationFor(gutm));
assert.deepStrictEqual(r.tags.get(34735).values, E.geoKeyDirectoryFor(32635, false));
assert.ok(!r.tags.has(270) && !r.tags.has(33432), 'no description or copyright unless one is given');
assert.throws(() => E.encodeFloat32GeoTiff(values, 4, 2, g3857), /values for 4×2/);

// ── picture metadata ───────────────────────────────────────────────────────
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const meta = { url: 'https://detectlab.example/#12/46/21', description: 'DetectLab view', software: 'DetectLab', copyright: 'Map data: © World hillshade' };
E.embedImageMetadata(new Blob([jpeg], { type: 'image/jpeg' }), meta).then(async out => {
    const bytes = new Uint8Array(await out.arrayBuffer());
    assert.strictEqual(bytes[0], 0xff); assert.strictEqual(bytes[1], 0xd8);
    const dv = new DataView(bytes.buffer);
    const app1 = 4 + dv.getUint16(4);          // right after the 16-byte JFIF APP0
    assert.strictEqual(bytes[app1], 0xff); assert.strictEqual(bytes[app1 + 1], 0xe1, 'APP1 after the JFIF header');
    assert.strictEqual(Buffer.from(bytes.subarray(app1 + 4, app1 + 10)).toString('latin1'), 'Exif\0\0');
    const tiffAt = app1 + 10;
    assert.strictEqual(bytes[tiffAt], 0x4d); assert.strictEqual(bytes[tiffAt + 1], 0x4d, 'big-endian TIFF');
    assert.strictEqual(dv.getUint16(tiffAt + 2), 42);
    const ifd = tiffAt + dv.getUint32(tiffAt + 4);
    const count = dv.getUint16(ifd);
    const exif = {};
    for (let i = 0; i < count; i++) {
        const at = ifd + 2 + i * 12;
        const id = dv.getUint16(at), n = dv.getUint32(at + 4);
        const offset = n > 4 ? tiffAt + dv.getUint32(at + 8) : at + 8;   // relative to the TIFF header
        exif[id] = Buffer.from(bytes.subarray(offset, offset + n)).toString('latin1').replace(/\0$/, '');
    }
    assert.strictEqual(exif[0x010e], 'DetectLab view');
    assert.strictEqual(exif[0x0131], 'DetectLab');
    assert.strictEqual(exif[0x8298], 'Map data: (c) World hillshade', 'EXIF is 7-bit ASCII');
    assert.match(exif[0x0132], /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.strictEqual(bytes[bytes.length - 2], 0xff); assert.strictEqual(bytes[bytes.length - 1], 0xd9, 'the picture itself is untouched');

    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
        0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    const withText = new Uint8Array(await (await E.embedImageMetadata(new Blob([png], { type: 'image/png' }), meta)).arrayBuffer());
    const chunks = readPngChunks(withText);
    assert.deepStrictEqual(chunks.map(c => c.type), ['IHDR', 'tEXt', 'tEXt', 'tEXt', 'tEXt', 'IEND']);
    const text = chunks.slice(1, 5).map(c => {
        const split = c.body.indexOf(0);
        const key = Buffer.from(c.body.subarray(0, split)).toString('latin1');
        /* tEXt is Latin-1, iTXt is UTF-8 after its five flag bytes. */
        const value = Buffer.from(c.body.subarray(split + (c.type === 'iTXt' ? 5 : 1))).toString(c.type === 'iTXt' ? 'utf8' : 'latin1');
        return [key, c.type, value];
    });
    assert.deepStrictEqual(text[0], ['Description', 'tEXt', 'DetectLab view']);
    assert.deepStrictEqual(text[1], ['Source', 'tEXt', meta.url]);
    assert.deepStrictEqual(text[2], ['Copyright', 'tEXt', 'Map data: © World hillshade'], 'Latin-1 text goes in a tEXt chunk');
    assert.deepStrictEqual(text[3], ['Software', 'tEXt', 'DetectLab']);

    const unicode = await (await E.embedImageMetadata(new Blob([png], { type: 'image/png' }), { ...meta, copyright: 'Sursă: World hillshade' })).arrayBuffer();
    const itxt = readPngChunks(new Uint8Array(unicode)).filter(c => c.type === 'iTXt');
    assert.strictEqual(itxt.length, 1, 'text outside Latin-1 goes in an iTXt chunk');
    assert.strictEqual(Buffer.from(itxt[0].body.subarray(14)).toString('utf8'), 'Sursă: World hillshade');

    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    const same = await (await E.embedImageMetadata(new Blob([gif], { type: 'image/gif' }), meta)).arrayBuffer();
    assert.deepStrictEqual(new Uint8Array(same), gif, 'an unknown format is returned unchanged');

    // ── tile maths, sizes, encodings ──────────────────────────────────────
    assert.deepStrictEqual(E.lonLatToTileXY(-180, E.MAX_LAT, 0).map(Math.floor), [0, 0]);
    const xy = E.lonLatToTileXY(26.1, 44.43, 12);
    const ll = E.tileXYToLonLat(xy[0], xy[1], 12);
    near(ll[0], 26.1, 1e-9, 'tile x round trip');
    near(ll[1], 44.43, 1e-9, 'tile y round trip');
    assert.ok(E.pickZoom([26.0, 44.4, 26.02, 44.42], 4096, 4096, 512, 18) <= 18);
    assert.ok(E.pickZoom([26.0, 44.4, 26.02, 44.42], 4096, 4096, 512, 18) >= 13, '4 km at 4096 px is about 6 m per pixel');
    assert.strictEqual(E.pickZoom([26.0, 44.4, 26.001, 44.401], 4096, 4096, 256, 12), 12, 'never past the source maximum');
    assert.deepStrictEqual(E.exportOutputSize(1200, 800, 4096), { width: 4096, height: 2731 });
    assert.deepStrictEqual(E.exportOutputSize(390, 800, 4096), { width: 1997, height: 4096 });
    assert.deepStrictEqual(E.exportOutputSize(1000, 1000, 8192), { width: 4096, height: 4096 }, 'capped at 16 megapixels');
    assert.ok(E.exportOutputSize(1200, 800, 1).width >= 64, 'a floor, so a typed 0 cannot make a 0-pixel raster');
    // ── the mosaic: which window of the tiles becomes the picture ─────────
    const draws = [];
    globalThis.document = { createElement: () => ({
        width: 0, height: 0,
        getContext: () => ({ drawImage: (...args) => draws.push(args), fillRect() {}, imageSmoothingEnabled: true, imageSmoothingQuality: '' })
    }) };
    globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
    const viewBox = [25.88825225830078, 44.31549660977703, 26.107978820800785, 44.4136738372583];
    const asked = [];
    const shot = await E.exportRaster({
        tile: async (z, x, y) => { asked.push([z, x, y]); return { data: new Uint8Array([1]) }; },
        ancestors: false, tileSize: 256, minzoom: 0, maxzoom: 18, bbox: viewBox, size: { width: 640, height: 400 }
    });
    delete globalThis.document;
    delete globalThis.createImageBitmap;
    const nw = E.lonLatToTileXY(viewBox[0], viewBox[3], shot.zoom), se = E.lonLatToTileXY(viewBox[2], viewBox[1], shot.zoom);
    const x0 = Math.floor(nw[0]), y0 = Math.floor(nw[1]);
    assert.strictEqual(shot.zoom, 12, 'the view is read at the zoom whose tiles are at least as fine as the picture');
    assert.strictEqual(asked.length, (Math.ceil(se[0]) - x0) * (Math.ceil(se[1]) - y0), 'every tile that touches the view is asked for, once');
    const crop = draws[draws.length - 1];
    assert.strictEqual(crop.length, 9, 'the last draw is the mosaic cropped into the picture');
    near(crop[1], (nw[0] - x0) * 256, 1e-6, 'the window starts at the west edge of the view');
    near(crop[2], (nw[1] - y0) * 256, 1e-6, 'and at its north edge');
    near(crop[3], (se[0] - nw[0]) * 256, 1e-6, 'it is as wide as the view');
    near(crop[4], (se[1] - nw[1]) * 256, 1e-6, 'and as tall as the view: a picture stretched past it would not be georeferenced');
    assert.deepStrictEqual(crop.slice(5), [0, 0, 640, 400], 'and it fills the picture');
    assert.strictEqual(shot.resolutionLimited, false);

    assert.strictEqual(E.terrariumToElevation(128, 0, 0), 0);
    assert.strictEqual(E.terrariumToElevation(128, 1, 0), 1);
    assert.strictEqual(E.terrariumToElevation(129, 0, 0), 256);
    assert.strictEqual(E.terrariumToElevation(128, 0, 128), 0.5);
    assert.strictEqual(E.terrainrgbToElevation(0, 0, 0), -10000);
    near(E.terrainrgbToElevation(1, 0, 0), -3446.4, 1e-9, 'Terrain-RGB red step');
    near(E.terrainrgbToElevation(0, 0, 1), -9999.9, 1e-9, 'Terrain-RGB blue step');

    // ── resampling ────────────────────────────────────────────────────────
    const source = new Float32Array(16);
    for (let i = 0; i < 16; i++) source[i] = i;
    const bbox = [26, 44, 26.04, 44.04];
    const sameGrid = E.resampleMosaic({ data: source, width: 4, height: 4, bbox }, bbox, 4, 4);
    for (let i = 0; i < 16; i++) near(sameGrid[i], source[i], 1e-4, `identity resample ${i}`);
    const half = E.resampleMosaic({ data: source, width: 4, height: 4, bbox }, bbox, 2, 2);
    near(half[0], 2.5, 1e-4, 'a 2× downsample averages the four neighbours');
    near(half[3], 12.5, 1e-4, 'bottom-right output pixel (cols 2–3, rows 2–3)');
    const holed = new Float32Array([1, NaN, 3, 4]);
    const hole = E.resampleMosaic({ data: holed, width: 2, height: 2, bbox: [0, 0, 2, 2] }, [0, 0, 2, 2], 2, 2);
    assert.ok(!Number.isNaN(hole[0]) && !Number.isNaN(hole[3]), 'a hole does not bleed NaN into its neighbours');
    assert.strictEqual(hole[0], 1);
    // A raster that ends on the mosaic's edge: its outermost pixel centres lie
    // beyond the outermost samples, and a plane must still come out as a plane
    // (holding the edge sample flat would be off by a quarter of a pixel).
    // The plane is linear in Mercator, sampled where the mosaic's pixels are.
    const [originX, originY] = E.toMercator(26, 44), [eastX, northY] = E.toMercator(26.04, 44.04);
    const plane = (mx, my) => 5 * (mx - originX) + 3 * (my - originY);
    const sloped = new Float32Array(16);
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
        sloped[row * 4 + col] = plane(originX + ((col + 0.5) * (eastX - originX)) / 4, northY - ((row + 0.5) * (northY - originY)) / 4);
    }
    const corner = E.resampleMosaic({ data: sloped, width: 4, height: 4, bbox }, [26, 44, 26.02, 44.02], 4, 4);
    const [midX, midY] = E.toMercator(26.02, 44.02);
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
        const expected = plane(originX + ((col + 0.5) * (midX - originX)) / 4, midY - ((row + 0.5) * (midY - originY)) / 4);
        near(corner[row * 4 + col], expected, 0.02, `plane at the mosaic's west and south edges (${col},${row})`);
    }
    // A one-pixel mosaic has no second sample to continue from: it is held.
    const single = E.resampleMosaic({ data: new Float32Array([7]), width: 1, height: 1, bbox: [0, 0, 1, 1] }, [0, 0, 1, 1], 3, 3);
    assert.deepStrictEqual(Array.from(single), [7, 7, 7, 7, 7, 7, 7, 7, 7]);

    // ── names ─────────────────────────────────────────────────────────────
    assert.strictEqual(E.exportStamp(new Date(2026, 11, 8, 14, 5)), '2026-12-08-14-05');
    assert.strictEqual(E.defaultExportName(new Date(2026, 0, 2, 3, 4)), 'DetectLab_2026-01-02-03-04');
    assert.match(E.defaultExportName(), /^DetectLab_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/);

    // ── every layer ─────────────────────────────────────────────────────
    // The catalogue is built from the registry, the live map and the elevation
    // sources on every call: a layer added to DetectLab has to be exportable
    // with no change to the export. These checks run against the real
    // registry. The modules that build their own URLs need Leaflet (a DOM), so
    // they are stood in by their contract — the real ones are exercised by the
    // browser test.
    require('./js/finland-layers.config.js');
    const reg = require('./js/layer-registry.js');
    /* The page's PMTiles reader (Austro-Ungaria sec XIX): its tiles have no
     * URL, so the catalogue reads them through this module. */
    require('./js/historical-pmtiles.js');
    globalThis.FinlandLayers = {
        CONFIG: globalThis.FINLAND_LAYERS_CONFIG,
        urlBuilders: {
            wfsUrl: (layer, bbox, proxied) => (proxied ? '/api/geo/finland?src=museo-wfs&id=' : 'https://kartta.museoverkko.fi/action?action_route=GetWFSFeatures&id=') + layer.wfsId + '&srs=EPSG:4326&bbox=' + bbox.join(','),
            alandTileUrl: (layer, bbox, size) => 'https://kartor.regeringen.ax/arcgis/rest/services/' + layer.restService + '/export?bbox=' + bbox.join(',') + '&size=' + size + ',' + size
        }
    };
    const lidar = reg.list().filter(def => def.kind === 'dynamic' && def.builder);
    lidar.forEach(def => {
        globalThis[def.builder.module] = {
            [def.builder.fn]: (...args) => 'https://example.test/' + def.id + '/' + args.slice(1).join('/'),
            modeKeys: () => ['default'],
            MODES: { default: { label: 'Default' } }
        };
    });
    const catalog = E.layerCatalog();
    const off = catalog.entries.filter(entry => entry.branch === 'off');
    const byId = Object.fromEntries(off.map(entry => [entry.source.def.id, entry]));
    const unlisted = reg.list().filter(def => !byId[def.id]).map(def => def.id);
    assert.deepStrictEqual(unlisted, ['overlay.image-overlays'],
        'every registry row is a row of the export, except the placeholder for overlays the 2D app creates at runtime');
    /* The only rows without an off-map route are the ones whose module draws
     * them: they are exported from the live map (see the browser test). A new
     * row without a route fails here until it gets one — or is named here. */
    const NO_OFF_MAP_ROUTE = {
        'sat.corona-60s': 'product',          // one product per request: the live layer knows which
        'finland.hkp-rajat': 'module',        // MVT on the TM35FIN grid, drawn by js/finland-layers.js
        'finland.hkp-tunnukset': 'module',
        'finland.mml-hillshade': 'module',    // WMTS on the TM35FIN grid
        'finland.maastokartta': 'module',
        'premium.legendarium-volkssagen': 'module' // vector folklore points, decoded by js/historical-bukowina1856.js
    };
    const without = off.filter(entry => entry.route === 'none');
    assert.deepStrictEqual(Object.fromEntries(without.map(entry => [entry.source.def.id, entry.reason])), NO_OFF_MAP_ROUTE);
    assert.deepStrictEqual(E.coverageProblems(catalog), [], 'no kind of layer and no elevation encoding is left unreadable');
    assert.strictEqual(off.length - without.length, reg.list().length - 1 - Object.keys(NO_OFF_MAP_ROUTE).length,
        'every other row has a route');
    // How each family is read.
    const via = {};
    off.forEach(entry => { if (entry.route === 'registry') via[entry.source.route.via] = (via[entry.source.route.via] || 0) + 1; });
    assert.strictEqual(via.query, reg.list().filter(def => def.query).length, 'every vector service is queried by bbox');
    assert.strictEqual(via.module, reg.list().filter(def => def.tileBuilder).length, 'every module-built tile row is read through its module');
    assert.strictEqual(via.file, reg.list().filter(def => def.kind === 'dynamic' && /\.(geo)?json(\?|$)/i.test(String(def.url))).length, 'every GeoJSON file row is a file');
    assert.strictEqual(via.pmtiles, reg.list().filter(def => def.kind === 'pmtiles').length, 'every PMTiles archive is read through the pmtiles module');
    assert.strictEqual(byId['premium.austro-hungary-19'].source.route.via, 'pmtiles');
    assert.ok(via.tiles >= 140 && via.dl3d === lidar.filter(def => def.builder.kind === 'bbox' && def.proxy !== 'always').length,
        'tile templates, and the per-tile builders of the LiDAR modules');
    lidar.forEach(def => assert.notStrictEqual(byId[def.id].route, 'none', def.id + ' is exportable once its module is loaded'));
    assert.strictEqual(byId['danish.fortidsminder'].format, 'vector');
    assert.strictEqual(byId['finland.mj-kiinteat-pisteet'].format, 'vector');
    assert.strictEqual(byId['finland.aland-fornminnen'].format, 'raster');
    assert.ok(/^\/api\/geo\/dk-heritage\?bbox=12\.5,55\.6,12\.6,55\.7&layer=fortidsminder&maxFeatures=\d+$/.test(reg.vectorUrlAt(reg.get('danish.fortidsminder'), [12.5, 55.6, 12.6, 55.7], {})),
        'the Danish WFS is queried through the same-origin service, with its cap');
    assert.ok(/^https:\/\/kartta\.museoverkko\.fi\/action\?action_route=GetWFSFeatures&id=\d+&srs=EPSG:4326&bbox=24\.9,60\.1,25,60\.2$/.test(reg.vectorUrlAt(reg.get('finland.mj-kiinteat-pisteet'), [24.9, 60.1, 25, 60.2], {})));
    assert.ok(/^\/api\/geo\/finland\?src=museo-wfs&id=\d+&srs=EPSG:4326&bbox=/.test(reg.vectorUrlAt(reg.get('finland.mj-kiinteat-pisteet'), [24.9, 60.1, 25, 60.2], { proxy: true })));
    assert.strictEqual(reg.vectorUrlAt(reg.get('finland.mj-kiinteat-pisteet'), [24.9, 60.1], {}), '', 'a malformed bbox asks for nothing');
    // Elevation sources: readable, or named as needing a key / a decoder.
    const elevation = catalog.entries.filter(entry => entry.branch === 'elevation');
    assert.ok(elevation.length >= 2);
    elevation.forEach(entry => assert.ok(entry.route === 'elevation' || ['key', 'lerc'].includes(entry.reason), entry.key + ': ' + entry.reason));
    // A kind of layer the export does not know is listed, and reported.
    reg.register({ id: 'test.quantum', group: 'finland-vector', z: 1, kind: 'quantum', title: { en: 'Quantum layer' }, url: 'https://example.test/' });
    const stranger = E.layerCatalog().entries.find(entry => entry.key === 'registry:test.quantum');
    assert.strictEqual(stranger.route, 'none');
    assert.strictEqual(stranger.reason, 'kind');
    assert.deepStrictEqual(E.coverageProblems(E.layerCatalog()).map(problem => problem.key), ['registry:test.quantum']);

    // ── only what is switched on and in view ────────────────────────────
    // The Layers panel asks for the catalogue of the view: the layers the
    // mirror finds on the map that draw something inside the map's bounds.
    const VIEW = { west: 26, south: 44.3, east: 26.1, north: 44.4 };
    globalThis._dlMap = {
        getBounds: () => ({ getWest: () => VIEW.west, getSouth: () => VIEW.south, getEast: () => VIEW.east, getNorth: () => VIEW.north }),
        getSize: () => ({ x: 640, y: 400 }),
        getZoom: () => 12
    };
    reg.register({ id: 'test.far', group: 'finland-raster', z: 1, kind: 'xyz', title: { en: 'Far by registry' }, url: 'https://example.test/{z}/{x}/{y}.png', bounds: [[50, 10], [51, 11]] });
    const point = (lon, lat) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {} });
    const collection = (...features) => ({ type: 'FeatureCollection', features });
    const boxCorners = (w, s, e, n) => [[w, n], [e, n], [e, s], [w, s]];
    const items = [
        { key: 'tiles', kind: 'raster', label: 'Tiles, no extent', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', layer: { options: {} } },
        { key: 'tiles-near', kind: 'raster', label: 'Tiles over the view', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', bounds: [26.05, 44.35, 26.2, 44.45], layer: { options: {} } },
        { key: 'tiles-far', kind: 'raster', label: 'Tiles elsewhere', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', bounds: [10, 50, 11, 51], layer: { options: {} } },
        { key: 'tiles-far-def', kind: 'raster', label: 'Far by registry', defId: 'test.far', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', layer: { options: {} } },
        { key: 'tiles-deep', kind: 'raster', label: 'Tiles from zoom 14', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', layer: { options: { minZoom: 14 } } },
        { key: 'tiles-shallow', kind: 'raster', label: 'Tiles up to zoom 10', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', layer: { options: { maxZoom: 10 } } },
        { key: 'tiles-native', kind: 'raster', label: 'Tiles with a native zoom', render: 'url', template: 'https://example.test/{z}/{x}/{y}.png', layer: { options: { minNativeZoom: 14, maxNativeZoom: 16 } } },
        { key: 'vector-near', kind: 'vector', label: 'Vector in the view', geojson: collection(point(10, 50), point(26.02, 44.32)) },
        { key: 'vector-far', kind: 'vector', label: 'Vector elsewhere', geojson: collection(point(10, 50), point(11, 51)) },
        { key: 'vector-empty', kind: 'vector', label: 'Vector with no features', geojson: collection() },
        { key: 'image-near', kind: 'image', label: 'Overlay in the view', url: 'https://example.test/a.png', coordinates: boxCorners(26.02, 44.37, 26.04, 44.39) },
        { key: 'image-far', kind: 'image', label: 'Overlay elsewhere', url: 'https://example.test/b.png', coordinates: boxCorners(10, 50, 11, 51) },
        { key: 'unknown', kind: 'unsupported', label: 'Not described', reason: 'no 3D equivalent' }
    ];
    let rendered = [];
    globalThis.DetectLabHeritage = {
        sources: [{ id: 'alpha', title: 'Heritage alpha' }, { id: 'beta', title: 'Heritage beta' }],
        active: { alpha: true, beta: false },
        getMap: () => ({ getStyle: () => ({ layers: [{ id: 'heritage-alpha' }] }), queryRenderedFeatures: () => rendered })
    };
    globalThis.DetectLabMirror = { collect: () => ({ items, unsupported: [] }) };
    const inView = E.layerCatalog({ inView: true }).entries;
    assert.deepStrictEqual(inView.map(entry => entry.title), [
        'Tiles, no extent', 'Tiles over the view', 'Tiles with a native zoom', 'Vector in the view', 'Overlay in the view', 'Not described'
    ], 'only the layers that are switched on and draw something in the view');
    assert.ok(inView.every(entry => entry.branch === 'map' && entry.key.startsWith('live:')), 'and they are all layers of the live map');
    assert.strictEqual(E.layerCatalog().entries.filter(entry => entry.key.startsWith('live:')).length, items.length,
        'the full catalogue still lists every layer of the map');
    rendered = [point(26.05, 44.35)];
    assert.deepStrictEqual(E.layerCatalog({ inView: true }).entries.map(entry => entry.title).slice(-1), ['Heritage alpha'],
        'a Global Heritage source is listed once it draws something in the view');
    delete globalThis._dlMap;
    delete globalThis.DetectLabMirror;
    delete globalThis.DetectLabHeritage;

    // ── templates ───────────────────────────────────────────────────────
    const wms = reg.list().find(def => def.kind === 'wms' && reg.map3dTiles(def, {})[0]);
    const wmsUrl = E.fillTemplate(reg.map3dTiles(wms, {})[0], 12, 2200, 1100, reg, false);
    assert.ok(!/\{[^}]*\}/.test(wmsUrl), 'every placeholder is filled: ' + wmsUrl);
    assert.ok(wmsUrl.includes('bbox=' + reg.tileBounds3857At(12, 2200, 1100).join(',')));
    assert.strictEqual(E.fillTemplate('https://t/{z}/{x}/{y}.png', 3, 1, 2, reg, false), 'https://t/3/1/2.png');
    assert.strictEqual(E.fillTemplate('https://t/{z}/{x}/{-y}.png', 3, 1, 2, reg, false), 'https://t/3/1/5.png');
    assert.strictEqual(E.fillTemplate('https://t/{z}/{x}/{y}.png', 3, 1, 2, reg, true), 'https://t/3/1/5.png', 'a TMS pyramid counts y from the south');

    // ── vectors ─────────────────────────────────────────────────────────
    const features = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', id: 7, properties: { name: 'inside', popup: '<b>x</b>', iconId: 'pin', noDot: 1 }, geometry: { type: 'Point', coordinates: [26.01, 44.41] } },
            { type: 'Feature', properties: { name: 'outside' }, geometry: { type: 'Point', coordinates: [30, 50] } },
            { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[25.99, 44.39], [26.02, 44.42]] } }
        ]
    };
    const clipped = E.vectorCollection(features, [26, 44.4, 26.02, 44.42], { title: 'Test layer', attribution: '© <b>Someone</b> &amp; Co' }, 'https://example.test/');
    assert.strictEqual(clipped.features.length, 2, 'only the features that touch the view');
    assert.deepStrictEqual(clipped.features[0].properties, { name: 'inside' }, 'rendering hints are not data');
    assert.strictEqual(clipped.features[0].id, 7, 'a feature keeps its id');
    assert.strictEqual(clipped.metadata.totalCount, 3);
    assert.strictEqual(clipped.metadata.featureCount, 2);
    assert.strictEqual(clipped.metadata.attribution, '© Someone & Co');
    assert.deepStrictEqual(clipped.metadata.bbox, [26, 44.4, 26.02, 44.42]);
    const geojsonText = E.stringifyCollection(clipped);
    assert.strictEqual(geojsonText.split('\n').length, 5, 'one feature per line');
    assert.deepStrictEqual(JSON.parse(geojsonText), clipped, 'and it is the same JSON');
    assert.strictEqual(E.vectorCollection({ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: {} }, null, { title: 'One' }, '').features.length, 1);

    // ── names ───────────────────────────────────────────────────────────
    assert.strictEqual(E.slug('Finland · cadastral boundaries (Åland)'), 'finland-cadastral-boundaries-aland');
    assert.strictEqual(E.slug('   '), 'layer');
    assert.strictEqual(E.slug('x'.repeat(200)).length, 80);

    // ── an image overlay's georeference ─────────────────────────────────
    const corners = [[26, 44.42], [26.02, 44.42], [26.02, 44.4], [26, 44.4]];      // NW, NE, SE, SW
    const flat = E.georefFromProjector(E.imageProjector(corners, 200, 100, 3857), 200, 100, 3857);
    assert.strictEqual(flat.rotated, false);
    assert.deepStrictEqual([flat.geoTransform[0], flat.geoTransform[3]], E.toMercator(26, 44.42));
    assert.deepStrictEqual([flat.geoTransform[1], flat.geoTransform[5]],
        [(E.toMercator(26.02, 44.42)[0] - E.toMercator(26, 44.42)[0]) / 200, (E.toMercator(26, 44.4)[1] - E.toMercator(26, 44.42)[1]) / 100]);
    const utm = E.suggestUtmEpsg(26.01, 44.41);
    const fitted = E.georefFromProjector(E.imageProjector(corners, 200, 100, utm), 200, 100, utm);
    assert.ok(fitted.maxResidualPx < 0.05, 'a 2 km overlay in its own UTM zone is a grid to within a twentieth of a pixel: ' + fitted.maxResidualPx);

    // ── ZIP ─────────────────────────────────────────────────────────────
    const parts = [{ name: 'a.txt', blob: new Blob(['hello']) }, { name: 'dir/b.bin', blob: new Blob([new Uint8Array([1, 2, 3, 4, 5])]) }];
    const zip = new Uint8Array(await E.zipStore(parts).then(blob => blob.arrayBuffer()));
    const zv = new DataView(zip.buffer);
    const end = zip.length - 22;
    assert.strictEqual(zv.getUint32(end, true), 0x06054b50, 'end of central directory');
    assert.strictEqual(zv.getUint16(end + 10, true), 2);
    const directory = zv.getUint32(end + 16, true);
    const decoder = new TextDecoder();
    const seen = [];
    let at = directory;
    for (let i = 0; i < 2; i++) {
        assert.strictEqual(zv.getUint32(at, true), 0x02014b50, 'central directory entry');
        const nameLength = zv.getUint16(at + 28, true);
        const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
        const local = zv.getUint32(at + 42, true);
        assert.strictEqual(zv.getUint32(local, true), 0x04034b50, 'local header');
        assert.strictEqual(zv.getUint16(local + 8, true), 0, 'stored');
        const start = local + 30 + zv.getUint16(local + 26, true) + zv.getUint16(local + 28, true);
        const size = zv.getUint32(local + 18, true);
        const body = zip.subarray(start, start + size);
        assert.strictEqual(zv.getUint32(at + 16, true), crc32(body), 'CRC of ' + name);
        seen.push([name, decoder.decode(body)]);
        at += 46 + nameLength + zv.getUint16(at + 30, true) + zv.getUint16(at + 32, true);
    }
    assert.strictEqual(at, directory + zv.getUint32(end + 12, true), 'the directory is exactly as long as it says');
    assert.deepStrictEqual(seen, [['a.txt', 'hello'], ['dir/b.bin', '\u0001\u0002\u0003\u0004\u0005']]);

    // -- a row that is no longer there ------------------------------------
    await assert.rejects(() => E.exportLayer(undefined, { bbox: [26, 44, 26.1, 44.4], size: { width: 64, height: 64 } }),
        /no layer to export/i, 'exportLayer without an entry says so');

    // ── wiring ────────────────────────────────────────────────────────────
    const html = read('index.html');
    const sw = read('sw.js');
    for (const asset of ['js/terrain-export.js?v=5', 'js/terrain-export-ui.js?v=2', 'js/terrain-sheet.js?v=20261231-no-sheet', 'css/terrain-sheet.css?v=15',
        'js/layer-registry.js?v=20261226-bukowina1856-premium', 'js/map3d-mirror.js?v=20261223-hist-zoom-clamp']) {
        assert.ok(html.includes(asset) && sw.includes(asset), `${asset} is tagged in index.html and precached`);
    }
    assert.ok(html.indexOf('js/terrain-export.js') < html.indexOf('js/terrain-sheet.js'), 'the engine loads before the sheet');
    assert.ok(html.indexOf('js/terrain-export-ui.js') < html.indexOf('js/terrain-sheet.js'), 'the fold loads before the sheet');
    /* The shell cache is bumped whenever a precached asset changes; this
     * suite only needs to know that the Tools shell (v471) or a later one is
     * in place, so the exact name is not pinned here. */
    const shellCache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1]);
    assert.ok(shellCache >= 471, 'installed PWAs refetch the shell');
    for (const asset of ['js/terrain-sources-library.js?v=1', 'js/terrain-sources.js?v=1', 'js/terrain-sources-ui.js?v=20261224-zoom-clamp', 'js/terrain-kernels.js?v=6',
        'js/vendor/tz-lookup.js?v=1', 'js/terrain-ramps-library.js?v=1', 'js/terrain-ramps.js?v=1', 'js/lidar-hillshade.js?v=4', 'js/terrain-options.js?v=19', 'js/terrain-tiles.js?v=13', 'js/terrain-gl.js?v=20261227-mobile-viz-area', 'js/visualization-modes.js?v=20261227-mobile-viz-area']) {
        assert.ok(html.includes(asset) && sw.includes(asset), `${asset} is tagged in index.html and precached`);
    }
    // Options reads the ramp library and the time-zone lookup as it builds.
    for (const before of ['js/vendor/tz-lookup.js', 'js/terrain-ramps-library.js', 'js/terrain-ramps.js', 'js/terrain-kernels.js'])
        assert.ok(html.indexOf(before) < html.indexOf('js/terrain-options.js'), `${before} loads before the Options builder`);
    assert.ok(html.indexOf('js/terrain-sources.js') < html.indexOf('js/terrain-sources-ui.js') && html.indexOf('js/terrain-sources-ui.js') < html.indexOf('js/terrain-sheet.js'), 'the Sources engine and section load before the sheet');
    assert.ok(sw.includes("'js/terrain-export.js?v=1'") && sw.includes("'js/terrain-export-ui.js?v=1'"), 'the previous tags stay precached for installed shells');
    assert.ok(read('js/terrain-sheet.js').includes('window.initTerrainExport(find(\'.ts-export\'))'), 'the sheet builds the fold');
    console.log('Download and Snapshot engine: projections, georeferencing, GeoTIFF writer, picture metadata, tile maths, every layer — all checks passed.');
}).catch(error => {
    console.error(error);
    process.exit(1);
});
