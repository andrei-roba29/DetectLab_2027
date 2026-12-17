'use strict';
// The Drawing tool's vector formats (js/tools-drawing-format.js): format
// detection, the readers (GeoJSON, CSV of points, KML, GPX, Shapefile,
// FlatGeobuf through the vendored reader), the normalization into what Terra
// Draw holds, and the GeoJSON / .zip writers.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

globalThis.window = globalThis;
const F = require('./js/tools-drawing-format.js');
// The UMD build of FlatGeobuf attaches itself to the global when it is run
// outside a module wrapper.
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'js/vendor/flatgeobuf-geojson.min.js'), 'utf8'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tolerance ${tol})`);
const fc = (features) => ({ type: 'FeatureCollection', features });
const point = (x, y, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [x, y] } });

/* ── a Shapefile writer, only for these tests ────────────────────────────── */
function shpRecord(number, shapeType, body) {
    const content = Buffer.alloc(4 + body.length);
    content.writeInt32LE(shapeType, 0);
    body.copy(content, 4);
    const header = Buffer.alloc(8);
    header.writeInt32BE(number, 0);
    header.writeInt32BE(content.length / 2, 4);
    return Buffer.concat([header, content]);
}
function shpFile(records) {
    const body = Buffer.concat(records);
    const header = Buffer.alloc(100);
    header.writeInt32BE(9994, 0);
    header.writeInt32BE((100 + body.length) / 2, 24);
    header.writeInt32LE(1000, 28);
    header.writeInt32LE(5, 32);
    return Buffer.concat([header, body]);
}
function partsBody(parts) {
    const numPoints = parts.reduce((n, p) => n + p.length, 0);
    const body = Buffer.alloc(32 + 4 + 4 + parts.length * 4 + numPoints * 16);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    parts.forEach((p) => p.forEach(([x, y]) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }));
    body.writeDoubleLE(minX, 0); body.writeDoubleLE(minY, 8); body.writeDoubleLE(maxX, 16); body.writeDoubleLE(maxY, 24);
    body.writeInt32LE(parts.length, 32);
    body.writeInt32LE(numPoints, 36);
    let at = 40, first = 0;
    parts.forEach((p) => { body.writeInt32LE(first, at); at += 4; first += p.length; });
    parts.forEach((p) => p.forEach(([x, y]) => { body.writeDoubleLE(x, at); body.writeDoubleLE(y, at + 8); at += 16; }));
    return body;
}
function pointBody(x, y) {
    const body = Buffer.alloc(16);
    body.writeDoubleLE(x, 0); body.writeDoubleLE(y, 8);
    return body;
}
function dbfFile(fields, rows) {
    const headerLength = 32 + fields.length * 32 + 1;
    const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
    const header = Buffer.alloc(headerLength, 0);
    header.writeUInt32LE(rows.length, 4);
    header.writeUInt16LE(headerLength, 8);
    header.writeUInt16LE(recordLength, 10);
    fields.forEach((f, i) => {
        const at = 32 + i * 32;
        header.write(f.name, at, 'latin1');
        header.write(f.type, at + 11, 'latin1');
        header.writeUInt8(f.length, at + 16);
    });
    header.writeUInt8(0x0d, headerLength - 1);
    const body = Buffer.concat(rows.map((row) => {
        const record = Buffer.alloc(recordLength, 0x20);
        let at = 1;
        fields.forEach((f) => {
            const value = row[f.name];
            if (value !== null && value !== undefined) record.write(String(value), at, f.length, 'latin1');
            else record.fill(0x20, at, at + f.length);
            at += f.length;
        });
        if (row.__deleted) record.writeUInt8(0x2a, 0);
        return record;
    }));
    return Buffer.concat([header, body]);
}

/* ── detection ───────────────────────────────────────────────────────────── */

test('formatFromName reads the extension, query strings and all', () => {
    assert.strictEqual(F.formatFromName('a.geojson'), 'geojson');
    assert.strictEqual(F.formatFromName('https://h/x/a.GeoJSON?token=1.2'), 'geojson');
    assert.strictEqual(F.formatFromName('a.json'), 'geojson');
    assert.strictEqual(F.formatFromName('a.kml'), 'kml');
    assert.strictEqual(F.formatFromName('a.gpx'), 'gpx');
    assert.strictEqual(F.formatFromName('a.fgb'), 'fgb');
    assert.strictEqual(F.formatFromName('a.shp'), 'shp');
    assert.strictEqual(F.formatFromName('a.tsv'), 'csv');
    assert.strictEqual(F.formatFromName('https://api.example/features'), null);
    assert.strictEqual(F.formatFromName('a.txt'), null);
});
test('sniffFormat looks at the bytes when there is no extension', () => {
    assert.strictEqual(F.sniffFormat('{"type":"Feature"}', ''), 'geojson');
    assert.strictEqual(F.sniffFormat('[{"type":"Feature"}]', ''), 'geojson');
    assert.strictEqual(F.sniffFormat('<gpx version="1.1">', ''), 'gpx');
    assert.strictEqual(F.sniffFormat('<?xml version="1.0"?><kml xmlns="x">', ''), 'kml');
    assert.strictEqual(F.sniffFormat('name,lat,lon\na,1,2', ''), 'csv');
    assert.strictEqual(F.sniffFormat('anything', 'application/json'), 'geojson');
    assert.strictEqual(F.sniffFormat(new Uint8Array([0x66, 0x67, 0x62, 3])), 'fgb');
    assert.strictEqual(F.sniffFormat('nothing here', 'text/plain'), null);
});
test('nameFromUrl is the last path segment without its extension', () => {
    assert.strictEqual(F.nameFromUrl('https://h/a/b/roads%20A.geojson'), 'roads A');
    assert.strictEqual(F.nameFromUrl('https://h/'), 'h');
    assert.strictEqual(F.nameFromUrl('not a url'), 'not a url');
});

/* ── normalize ───────────────────────────────────────────────────────────── */

test('normalize: multi-part geometries are split, 2D, rounded to 6 decimals, with a fresh id and a mode', () => {
    let n = 0;
    const input = fc([
        { type: 'Feature', id: 'from-file', properties: { name: 'a', layerId: 'other-session', mode: 'nonsense' }, geometry: { type: 'MultiPoint', coordinates: [[25.12345678, 45.1, 300], [26, 46]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: [[[25, 45], [25.5, 45.5]], [[26, 46], [26.5, 46.5], [27, 47]]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [[[[25, 45], [26, 45], [26, 46], [25, 45]]], [[[27, 47], [28, 47], [28, 48], [27, 47]]]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[3, 4], [5, 6]] }] } }
    ]);
    const { features, bbox } = F.normalize(input, 'layer-1', () => 'id-' + ++n);
    assert.deepStrictEqual(features.map((f) => f.geometry.type), ['Point', 'Point', 'LineString', 'LineString', 'Polygon', 'Polygon', 'Point', 'LineString']);
    assert.deepStrictEqual(features.map((f) => f.id), ['id-1', 'id-2', 'id-3', 'id-4', 'id-5', 'id-6', 'id-7', 'id-8']);
    assert.deepStrictEqual(features[0].geometry.coordinates, [25.123457, 45.1]);
    assert.strictEqual(features[0].properties.name, 'a');
    assert.strictEqual(features[0].properties.layerId, 'layer-1');
    assert.strictEqual(features[0].properties.mode, 'point');
    assert.deepStrictEqual(features.map((f) => f.properties.mode), ['point', 'point', 'linestring', 'linestring', 'polygon', 'polygon', 'point', 'linestring']);
    assert.deepStrictEqual(bbox, [1, 2, 28, 48]);
});
test('normalize: a single Feature is accepted, anything else is refused', () => {
    assert.strictEqual(F.normalize(point(1, 2), 'l').features.length, 1);
    assert.throws(() => F.normalize({ type: 'Topology' }, 'l'), /doesn't look like GeoJSON/);
    assert.throws(() => F.normalize(null, 'l'), /doesn't look like GeoJSON/);
});
test('normalize: degenerate and unknown geometries are skipped, rings are closed', () => {
    const input = fc([
        { type: 'Feature', properties: {}, geometry: null },
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[1, 2]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[1, 2], [3, 4]]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Sphere' } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: ['x', 2] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 95] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]], [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3]]] } }
    ]);
    const { features } = F.normalize(input, 'l');
    assert.strictEqual(features.length, 1);
    assert.deepStrictEqual(features[0].geometry.coordinates, [[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3], [0.2, 0.2]]]);
});
test('normalize: Terra Draw\'s own property names never come in from a file', () => {
    const { features } = F.normalize(fc([point(1, 2, { selected: true, midPoint: true, closingPoint: 1, mode: 'x', marker: 'm', ok: 1, bad: NaN, nested: { a: 1 } })]), 'l');
    const p = features[0].properties;
    assert.deepStrictEqual(Object.keys(p).sort(), ['bad', 'layerId', 'mode', 'nested', 'ok']);
    assert.strictEqual(p.bad, 'NaN');
    assert.strictEqual(p.nested, '{"a":1}');
    assert.strictEqual(p.mode, 'point');
});
test('featuresBbox and chunked', () => {
    const features = F.normalize(fc([point(1, 2), { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[3, 4], [-5, 9]] } }]), 'l').features;
    assert.deepStrictEqual(F.featuresBbox(features), [-5, 2, 3, 9]);
    assert.strictEqual(F.featuresBbox([]), null);
    assert.deepStrictEqual(F.chunked([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepStrictEqual(F.chunked([], 2), []);
});

/* ── GeoJSON ─────────────────────────────────────────────────────────────── */

test('GeoJSON: a collection, a feature, an array and a bare geometry are read', async () => {
    assert.strictEqual((await F.parse('geojson', JSON.stringify(fc([point(1, 2)])))).features.length, 1);
    assert.strictEqual((await F.parse('geojson', JSON.stringify(point(1, 2)))).features.length, 1);
    assert.strictEqual((await F.parse('geojson', JSON.stringify([point(1, 2), point(3, 4)]))).features.length, 2);
    assert.strictEqual((await F.parse('geojson', JSON.stringify({ type: 'Point', coordinates: [1, 2] }))).features.length, 1);
    assert.strictEqual((await F.parse('geojson', new TextEncoder().encode('\uFEFF {"type":"FeatureCollection","features":[]}'))).features.length, 0);
    await assert.rejects(() => F.parse('geojson', 'not json'), /not valid JSON/);
    await assert.rejects(() => F.parse('geojson', '{"type":"Topology"}'), /doesn't look like GeoJSON/);
});
test('GeoJSON out and in again keeps every feature', () => {
    const { features } = F.normalize(fc([point(25.1, 45.2, { name: 'x' }), { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[25, 45], [26, 45], [26, 46], [25, 45]]] } }]), 'l');
    const back = F.normalize(F.parseGeoJSON(F.toGeoJSON(features)), 'l').features;
    assert.deepStrictEqual(back.map((f) => f.geometry), features.map((f) => f.geometry));
    assert.strictEqual(back[0].properties.name, 'x');
    assert.strictEqual(back[1].properties.mode, 'polygon');
});

/* ── CSV ─────────────────────────────────────────────────────────────────── */

test('CSV: latitude and longitude columns, every other column a property', () => {
    const text = 'id,name,latitude,longitude,count\n1,"Doe, John",45.1,25.2,3\n2,Ada,46.2,26.3,\n\n3,,bad,26.4,1\n4,Out,95,26.5,1\n';
    const { features } = F.parseCsv(text);
    assert.strictEqual(features.length, 2);
    assert.deepStrictEqual(features[0].geometry.coordinates, [25.2, 45.1]);
    assert.deepStrictEqual(features[0].properties, { id: 1, name: 'Doe, John', count: 3 });
    assert.deepStrictEqual(features[1].properties, { id: 2, name: 'Ada', count: '' });
});
test('CSV: x/y, lng/lat, semicolons, tabs, a BOM and a missing column', () => {
    assert.strictEqual(F.parseCsv('x;y;n\n1;2;a\n').features[0].geometry.coordinates[0], 1);
    assert.strictEqual(F.parseCsv('lng\tlat\n1\t2\n').features.length, 1);
    assert.strictEqual(F.parseCsv('\uFEFFlat,lon\n1,2').features.length, 1);
    assert.throws(() => F.parseCsv('name,value\na,1'), /no latitude and longitude columns/);
    // An escaped quote inside a quoted field.
    assert.strictEqual(F.parseCsv('lat,lon,name\n1,2,"say ""hi"""').features[0].properties.name, 'say "hi"');
});

/* ── KML ─────────────────────────────────────────────────────────────────── */

test('KML: points, lines, polygons with holes, MultiGeometry and ExtendedData', () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <!-- a comment with <Placemark> inside -->
  <Folder><name>Folder &amp; co</name>
    <Placemark><name>A &amp; B</name><description><![CDATA[<b>bold</b>]]></description>
      <ExtendedData><Data name="height"><value>12.5</value></Data><SchemaData><SimpleData name="kind">tower</SimpleData></SchemaData></ExtendedData>
      <Point><coordinates>25.1,45.2,300</coordinates></Point></Placemark>
    <Placemark><name>Line</name><LineString><coordinates>
        25,45,10 25.5,45.5,11  26,46
      </coordinates></LineString></Placemark>
    <Placemark><name>Area</name><Polygon>
        <outerBoundaryIs><LinearRing><coordinates>25,45 26,45 26,46 25,46 25,45</coordinates></LinearRing></outerBoundaryIs>
        <innerBoundaryIs><LinearRing><coordinates>25.2,45.2 25.3,45.2 25.3,45.3 25.2,45.2</coordinates></LinearRing></innerBoundaryIs>
      </Polygon></Placemark>
    <Placemark><name>Both</name><MultiGeometry>
        <Point><coordinates>1,2</coordinates></Point>
        <LineString><coordinates>3,4 5,6</coordinates></LineString>
      </MultiGeometry></Placemark>
    <Placemark><name>Empty</name><Point><coordinates></coordinates></Point></Placemark>
  </Folder>
</Document></kml>`;
    const { features } = F.parseKml(kml);
    assert.strictEqual(features.length, 5);
    assert.deepStrictEqual(features[0].geometry, { type: 'Point', coordinates: [25.1, 45.2] });
    assert.strictEqual(features[0].properties.name, 'A & B');
    assert.strictEqual(features[0].properties.description, '<b>bold</b>');
    assert.strictEqual(features[0].properties.height, 12.5);
    assert.strictEqual(features[0].properties.kind, 'tower');
    assert.deepStrictEqual(features[1].geometry.coordinates, [[25, 45], [25.5, 45.5], [26, 46]]);
    assert.strictEqual(features[2].geometry.type, 'Polygon');
    assert.strictEqual(features[2].geometry.coordinates.length, 2);
    assert.deepStrictEqual(features[3].geometry, { type: 'Point', coordinates: [1, 2] });
    assert.deepStrictEqual(features[4].geometry, { type: 'LineString', coordinates: [[3, 4], [5, 6]] });
    assert.strictEqual(features[3].properties.name, 'Both');
});
test('KML: a file with no Placemark is an empty collection, not an error', () => {
    assert.deepStrictEqual(F.parseKml('<kml><Document/></kml>').features, []);
});

/* ── GPX ─────────────────────────────────────────────────────────────────── */

test('GPX: waypoints, routes and tracks (one line per segment)', () => {
    const gpx = `<?xml version="1.0"?>
<gpx version="1.1" creator="test">
  <wpt lat="45.2" lon="25.1"><ele>310.5</ele><name>Peak</name><desc>the top</desc><time>2026-06-01T10:00:00Z</time></wpt>
  <wpt lat="999" lon="25.1"><name>Bad</name></wpt>
  <rte><name>Route</name><rtept lat="45" lon="25"/><rtept lat="45.1" lon="25.1"/></rte>
  <trk><name>Track</name>
    <trkseg><trkpt lat="46" lon="26"/><trkpt lat="46.1" lon="26.1"/><trkpt lat="46.2" lon="26.2"/></trkseg>
    <trkseg><trkpt lat="47" lon="27"/></trkseg>
  </trk>
</gpx>`;
    // The waypoint beyond the pole and the one-point segment are left out.
    const { features } = F.parseGpx(gpx);
    assert.strictEqual(features.length, 3);
    assert.deepStrictEqual(features[0].geometry, { type: 'Point', coordinates: [25.1, 45.2] });
    assert.deepStrictEqual(features[0].properties, { name: 'Peak', desc: 'the top', ele: 310.5, time: '2026-06-01T10:00:00Z' });
    assert.deepStrictEqual(features[1].geometry.coordinates, [[25, 45], [25.1, 45.1]]);
    assert.strictEqual(features[1].properties.name, 'Route');
    assert.strictEqual(features[2].geometry.coordinates.length, 3);
    assert.strictEqual(features[2].properties.name, 'Track');
});

/* ── Shapefile ───────────────────────────────────────────────────────────── */

test('Shapefile: points, multi-part lines, polygons with holes and their attributes', () => {
    // Outer ring clockwise, hole counter-clockwise (the Shapefile convention).
    const outer = [[25, 45], [25, 46], [26, 46], [26, 45], [25, 45]];
    const hole = [[25.2, 45.2], [25.3, 45.2], [25.3, 45.3], [25.2, 45.3], [25.2, 45.2]];
    const shp = shpFile([
        shpRecord(1, 1, pointBody(25.1, 45.2)),
        shpRecord(2, 3, partsBody([[[25, 45], [25.5, 45.5]], [[26, 46], [26.5, 46.5], [27, 47]]])),
        shpRecord(3, 5, partsBody([outer, hole])),
        shpRecord(4, 0, Buffer.alloc(0)),
        shpRecord(5, 1, pointBody(1, 2))
    ]);
    const dbf = dbfFile(
        [{ name: 'NAME', type: 'C', length: 10 }, { name: 'HEIGHT', type: 'N', length: 8 }, { name: 'OK', type: 'L', length: 1 }, { name: 'WHEN', type: 'D', length: 8 }],
        [
            { NAME: 'A', HEIGHT: '12.5', OK: 'T', WHEN: '20260601' },
            { NAME: 'B', HEIGHT: '', OK: 'F', WHEN: '' },
            { NAME: 'C', HEIGHT: '-3', OK: 'Y', WHEN: '20260602' },
            { NAME: 'Null shape', HEIGHT: '0', OK: 'N', WHEN: '' },
            { __deleted: true, NAME: 'Deleted', HEIGHT: '0', OK: 'N', WHEN: '' }
        ]
    );
    const { features } = F.readShapefile(shp, dbf, 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984"]]');
    assert.strictEqual(features.length, 4);
    assert.deepStrictEqual(features[0].geometry, { type: 'Point', coordinates: [25.1, 45.2] });
    assert.deepStrictEqual(features[0].properties, { NAME: 'A', HEIGHT: 12.5, OK: true, WHEN: '2026-06-01' });
    assert.deepStrictEqual(features[1].geometry, { type: 'MultiLineString', coordinates: [[[25, 45], [25.5, 45.5]], [[26, 46], [26.5, 46.5], [27, 47]]] });
    assert.deepStrictEqual(features[1].properties, { NAME: 'B', HEIGHT: null, OK: false, WHEN: null });
    const polygon = features[2].geometry;
    assert.strictEqual(polygon.type, 'Polygon');
    assert.strictEqual(polygon.coordinates.length, 2);
    // GeoJSON: the outer ring counter-clockwise, the hole clockwise.
    assert.deepStrictEqual(polygon.coordinates[0].slice(0, 2), [[25, 45], [26, 45]], 'the outer ring was reversed');
    const area = (ring) => ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
    assert.ok(area(polygon.coordinates[0]) > 0, 'outer ring is counter-clockwise');
    assert.ok(area(polygon.coordinates[1]) < 0, 'hole is clockwise');
    // The record of a row flagged deleted in the .dbf keeps its geometry, without attributes.
    assert.deepStrictEqual(features[3].properties, {});
});
test('Shapefile: a single-part line stays a LineString; no .dbf is fine', () => {
    const shp = shpFile([shpRecord(1, 3, partsBody([[[25, 45], [25.5, 45.5]]]))]);
    const { features } = F.readShapefile(shp, null, null);
    assert.strictEqual(features[0].geometry.type, 'LineString');
    assert.deepStrictEqual(features[0].properties, {});
});
test('Shapefile: another coordinate system, a bad file code and a cut file are refused', () => {
    const shp = shpFile([shpRecord(1, 1, pointBody(25.1, 45.2))]);
    assert.throws(() => F.readShapefile(shp, null, 'PROJCS["Pulkovo_1947_GK_Zone_4"]'), /another coordinate system/);
    assert.throws(() => F.readShapefile(Buffer.alloc(120), null, null), /bad file code/);
    assert.throws(() => F.readShapefile(shp.subarray(0, 110), null, null), /truncated/);
    assert.throws(() => F.readShapefile(shp, Buffer.alloc(10), null), /\.dbf attribute table is truncated/);
});

/* ── FlatGeobuf ──────────────────────────────────────────────────────────── */

test('FlatGeobuf: the vendored reader turns a buffer back into features', async () => {
    assert.strictEqual(typeof globalThis.flatgeobuf.serialize, 'function');
    const bytes = globalThis.flatgeobuf.serialize(fc([
        point(25.1, 45.2, { name: 'a', n: 3 }),
        { type: 'Feature', properties: { name: 'b' }, geometry: { type: 'LineString', coordinates: [[25, 45], [26, 46]] } }
    ]));
    const { features } = await F.parse('fgb', bytes);
    assert.strictEqual(features.length, 2);
    const normalized = F.normalize(fc(features), 'l').features;
    assert.deepStrictEqual(normalized[0].geometry, { type: 'Point', coordinates: [25.1, 45.2] });
    assert.strictEqual(normalized[0].properties.name, 'a');
    assert.strictEqual(normalized[0].properties.n, 3);
    assert.strictEqual(normalized[1].geometry.type, 'LineString');
});
test('an unknown format is refused', async () => {
    await assert.rejects(() => F.parse('dxf', 'x'), /unsupported format/);
});

/* ── .zip ────────────────────────────────────────────────────────────────── */

test('zipStore: the archive opens with a standard reader and holds the files', () => {
    const files = [
        { name: 'Layer_1.geojson', data: new TextEncoder().encode('{"type":"FeatureCollection","features":[]}') },
        { name: 'ünïcode name.geojson', data: new Uint8Array(3000).fill(65) }
    ];
    const bytes = F.zipStore(files, new Date(2026, 5, 1, 12, 30, 15));
    assert.strictEqual(F.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    let python = null;
    try { python = execFileSync('python3', ['-c', 'import zipfile,sys; print(zipfile.__name__)'], { encoding: 'utf8' }); } catch (e) { python = null; }
    if (!python) { console.log('   (python3 not available: the archive is only checked by its own bytes)'); return; }
    const file = path.join(require('os').tmpdir(), 'detectlab-tools-zip-test.zip');
    fs.writeFileSync(file, bytes);
    const script = [
        'import zipfile, json, sys',
        'z = zipfile.ZipFile(sys.argv[1])',
        'assert z.testzip() is None, "bad CRC"',
        'names = z.namelist()',
        'print(json.dumps({"names": names, "first": z.read(names[0]).decode(), "second": len(z.read(names[1])), "date": list(z.getinfo(names[0]).date_time)}))'
    ].join('\n');
    const got = JSON.parse(execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }));
    fs.unlinkSync(file);
    assert.deepStrictEqual(got.names, ['Layer_1.geojson', 'ünïcode name.geojson']);
    assert.strictEqual(got.first, '{"type":"FeatureCollection","features":[]}');
    assert.strictEqual(got.second, 3000);
    assert.deepStrictEqual(got.date, [2026, 6, 1, 12, 30, 14]);
});
test('slugify makes a layer name a file name', () => {
    assert.strictEqual(F.slugify('Site A/B'), 'Site_A-B');
    assert.strictEqual(F.slugify('  '), 'layer');
    assert.strictEqual(F.slugify('ünï'), 'n');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ok  ' + name);
        } catch (error) {
            failed++;
            console.log('FAIL  ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
