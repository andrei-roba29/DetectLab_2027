/* ==========================================================================
 * DetectLab Tools — the Drawing tool's vector formats.
 *
 *   window.DetectLabToolsDrawingFormat
 *     formatFromName(name) / sniffFormat(bytes, contentType) / nameFromUrl(url)
 *     parse(format, data)        → Promise<FeatureCollection>
 *         geojson · kml · gpx · csv (points) · fgb (FlatGeobuf) · shp (Shapefile)
 *     readShapefile(shp, dbf, prj)
 *     normalize(input, layerId, newId)   → { features, bbox }
 *     featuresBbox(features) / chunked(items, size)
 *     toGeoJSON(features) / zipStore(files)
 *
 * Pure: no DOM, so it runs in a worker, in the page and in the node tests.
 * KML and GPX are read with a small XML reader of the handful of elements
 * those formats are made of; FlatGeobuf through js/vendor/flatgeobuf.min.js.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * lib/drawing-normalize.ts (normalize, chunked, featuresBbox) and
 * lib/remote-vector.ts (format detection, the CSV of points).
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsDrawingFormat = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var MODE = { Point: 'point', LineString: 'linestring', Polygon: 'polygon' };
    var FACTOR = 1e6;
    var round = function (v) { return Math.round(v * FACTOR) / FACTOR; };
    /* Terra Draw's own property names (it refuses to update them, and reads
     * some of them as guidance features) — dropped from any imported file. */
    var RESERVED = [
        'mode', 'selected', 'midPoint', 'selectionPoint', 'selectionPointFeatureId', 'currentlyDrawing', 'edited',
        'closingPoint', 'snappingPoint', 'coordinatePoint', 'coordinatePointFeatureId', 'coordinatePointIds',
        'provisionalCoordinateCount', 'committedCoordinateCount', 'marker', 'layerId'
    ];
    var EXT_FORMAT = { geojson: 'geojson', json: 'geojson', kml: 'kml', gpx: 'gpx', fgb: 'fgb', shp: 'shp', csv: 'csv', tsv: 'csv' };
    var VECTOR_FILE_ACCEPT = '.geojson,.json,.kml,.gpx,.fgb,.csv';

    function toBytes(data) {
        if (typeof data === 'string') return new TextEncoder().encode(data);
        if (data instanceof Uint8Array) return data;
        if (data instanceof ArrayBuffer) return new Uint8Array(data);
        if (data && data.buffer instanceof ArrayBuffer) return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
        throw new Error('vector data expected (text, Uint8Array or ArrayBuffer)');
    }
    function toText(data) {
        if (typeof data === 'string') return data;
        return new TextDecoder('utf-8').decode(toBytes(data));
    }
    function collection(features) {
        return { type: 'FeatureCollection', features: features };
    }

    /* ── which format ───────────────────────────────────────────────────── */

    function formatFromName(name) {
        var clean = String(name || '').split(/[?#]/)[0];
        var ext = clean.indexOf('.') === -1 ? '' : clean.split('.').pop().toLowerCase();
        return EXT_FORMAT[ext] || null;
    }
    /** No usable extension (an API endpoint, a signed URL): look at the bytes. */
    function sniffFormat(data, contentType) {
        var bytes = toBytes(data).subarray(0, 512);
        if (bytes[0] === 0x66 && bytes[1] === 0x67 && bytes[2] === 0x62) return 'fgb'; // "fgb" magic
        var text = new TextDecoder('utf-8').decode(bytes).trimStart();
        var type = String(contentType || '');
        if (text.charAt(0) === '{' || text.charAt(0) === '[' || /json/i.test(type)) return 'geojson';
        if (/<gpx[\s>]/i.test(text)) return 'gpx';
        if (/<kml[\s>]/i.test(text) || (text.charAt(0) === '<' && /kml/i.test(type))) return 'kml';
        if (/csv/i.test(type) || csvPointColumns(splitCsvLine(text.split(/\r?\n/)[0] || '', csvDelimiter(text)))) return 'csv';
        return null;
    }
    function nameFromUrl(url) {
        try {
            var parsed = new URL(url);
            var last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
            return last.replace(/\.[^./]+$/, '') || parsed.hostname;
        } catch (e) {
            return String(url);
        }
    }

    /* ── GeoJSON ────────────────────────────────────────────────────────── */

    function asCollection(value) {
        if (!value || typeof value !== 'object') throw new Error("doesn't look like GeoJSON (expected a Feature or FeatureCollection)");
        if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value;
        if (value.type === 'Feature') return collection([value]);
        if (Array.isArray(value.features)) return collection(value.features);
        if (Array.isArray(value)) return collection(value);
        // A bare geometry is a feature without properties.
        if (typeof value.type === 'string' && value.coordinates !== undefined) return collection([{ type: 'Feature', properties: {}, geometry: value }]);
        throw new Error("doesn't look like GeoJSON (expected a Feature or FeatureCollection)");
    }
    function parseGeoJSON(data) {
        var text = toText(data).replace(/^\uFEFF/, '').trim();
        var value;
        try { value = JSON.parse(text); } catch (e) { throw new Error("doesn't look like GeoJSON (the file is not valid JSON)"); }
        return asCollection(value);
    }

    /* ── CSV of points ──────────────────────────────────────────────────── */
    /* A header row with a latitude and a longitude column (lat / latitude / y,
     * lon / lng / long / longitude / x), one point per row, every other column
     * kept as a property (numbers as numbers). */
    var LAT_NAMES = ['lat', 'latitude', 'y'], LON_NAMES = ['lon', 'lng', 'long', 'longitude', 'x'];
    function csvDelimiter(text) {
        var head = text.split(/\r?\n/)[0] || '';
        return head.indexOf('\t') !== -1 ? '\t' : head.split(';').length > head.split(',').length ? ';' : ',';
    }
    function splitCsvLine(line, d) {
        if (line.indexOf('"') === -1) return line.split(d);
        var out = [], cur = '', quoted = false;
        for (var i = 0; i < line.length; i++) {
            var c = line[i];
            if (quoted) {
                if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += c;
            } else if (c === '"') quoted = true;
            else if (c === d) { out.push(cur); cur = ''; }
            else cur += c;
        }
        out.push(cur);
        return out;
    }
    function csvPointColumns(header) {
        var names = header.map(function (h) { return h.trim().toLowerCase(); });
        var find = function (wanted) {
            for (var w = 0; w < wanted.length; w++) { var i = names.indexOf(wanted[w]); if (i >= 0) return i; }
            return -1;
        };
        var lat = find(LAT_NAMES), lon = find(LON_NAMES);
        return lat >= 0 && lon >= 0 ? { lat: lat, lon: lon } : null;
    }
    function parseCsv(data) {
        var text = toText(data).replace(/^\uFEFF/, '');
        var d = csvDelimiter(text);
        var lines = text.split(/\r?\n/);
        var header = splitCsvLine(lines[0] || '', d).map(function (h) { return h.trim(); });
        var cols = csvPointColumns(header);
        if (!cols) throw new Error('CSV has no latitude and longitude columns (lat / latitude / y and lon / lng / longitude / x expected in the header row)');
        var features = [];
        for (var r = 1; r < lines.length; r++) {
            if (!lines[r].trim()) continue;
            var cells = splitCsvLine(lines[r], d);
            var lat = parseFloat(cells[cols.lat]), lon = parseFloat(cells[cols.lon]);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) continue;
            var properties = {};
            header.forEach(function (h, i) {
                if (i === cols.lat || i === cols.lon || !h) return;
                var v = (cells[i] === undefined ? '' : cells[i]).trim();
                properties[h] = v !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
            });
            features.push({ type: 'Feature', properties: properties, geometry: { type: 'Point', coordinates: [lon, lat] } });
        }
        return collection(features);
    }

    /* ── a small XML reader (KML, GPX) ──────────────────────────────────── */

    function decodeEntities(text) {
        return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (all, body) {
            if (body.charAt(0) === '#') {
                var code = body.charAt(1) === 'x' || body.charAt(1) === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
                return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
            }
            return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[body] || all;
        });
    }
    function localName(name) {
        var colon = name.indexOf(':');
        return colon === -1 ? name : name.slice(colon + 1);
    }
    /** The end of a tag that starts at `from`, outside of quoted attributes. */
    function tagEnd(text, from) {
        var quote = '';
        for (var i = from + 1; i < text.length; i++) {
            var c = text[i];
            if (quote) { if (c === quote) quote = ''; }
            else if (c === '"' || c === "'") quote = c;
            else if (c === '>') return i;
        }
        return -1;
    }
    function parseAttributes(body) {
        var attrs = {};
        var re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
        var m;
        while ((m = re.exec(body))) attrs[localName(m[1])] = decodeEntities(m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5]);
        return attrs;
    }
    /** Text → { name, attrs, children, text } tree; names keep no namespace. */
    function parseXml(text) {
        var doc = { name: '#document', attrs: {}, children: [], text: '' };
        var stack = [doc];
        var i = 0, len = text.length;
        while (i < len) {
            var lt = text.indexOf('<', i);
            if (lt === -1) { stack[stack.length - 1].text += decodeEntities(text.slice(i)); break; }
            if (lt > i) stack[stack.length - 1].text += decodeEntities(text.slice(i, lt));
            if (text.substr(lt, 4) === '<!--') {
                var commentEnd = text.indexOf('-->', lt);
                i = commentEnd === -1 ? len : commentEnd + 3;
                continue;
            }
            if (text.substr(lt, 9) === '<![CDATA[') {
                var cdataEnd = text.indexOf(']]>', lt);
                stack[stack.length - 1].text += text.slice(lt + 9, cdataEnd === -1 ? len : cdataEnd);
                i = cdataEnd === -1 ? len : cdataEnd + 3;
                continue;
            }
            if (text.substr(lt, 2) === '<?' || text.substr(lt, 2) === '<!') {
                var declEnd = text.indexOf('>', lt);
                i = declEnd === -1 ? len : declEnd + 1;
                continue;
            }
            var gt = tagEnd(text, lt);
            if (gt === -1) break;
            var raw = text.slice(lt + 1, gt);
            i = gt + 1;
            if (raw.charAt(0) === '/') { if (stack.length > 1) stack.pop(); continue; }
            var selfClosing = raw.charAt(raw.length - 1) === '/';
            var body = selfClosing ? raw.slice(0, -1) : raw;
            var name = /^([^\s/>]+)/.exec(body);
            if (!name) continue;
            var node = { name: localName(name[1]), attrs: parseAttributes(body.slice(name[1].length)), children: [], text: '' };
            stack[stack.length - 1].children.push(node);
            if (!selfClosing) stack.push(node);
        }
        return doc;
    }
    function findAll(node, name) {
        var out = [];
        var wanted = name.toLowerCase();
        var walk = function (n) {
            for (var k = 0; k < n.children.length; k++) {
                var c = n.children[k];
                if (c.name.toLowerCase() === wanted) out.push(c);
                walk(c);
            }
        };
        walk(node);
        return out;
    }
    function child(node, name) {
        var wanted = name.toLowerCase();
        for (var k = 0; k < node.children.length; k++) if (node.children[k].name.toLowerCase() === wanted) return node.children[k];
        return null;
    }
    function textOf(node) {
        return node ? node.text.trim() : '';
    }
    /** "12.5,41.9,30 12.6,42.0" → [[12.5, 41.9], [12.6, 42.0]] */
    function coordinateList(text) {
        var out = [];
        var tuples = String(text || '').trim().split(/\s+/);
        for (var t = 0; t < tuples.length; t++) {
            if (!tuples[t]) continue;
            var parts = tuples[t].split(',');
            var x = Number(parts[0]), y = Number(parts[1]);
            if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
        }
        return out;
    }
    function typed(value) {
        var text = String(value === null || value === undefined ? '' : value).trim();
        return text !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
    }

    function parseKml(data) {
        var doc = parseXml(toText(data).replace(/^\uFEFF/, ''));
        var features = [];
        var placemarks = findAll(doc, 'placemark');
        var ringOf = function (boundary) {
            var ring = boundary && child(boundary, 'linearring');
            return coordinateList(textOf(ring && child(ring, 'coordinates')));
        };
        var geometriesOf = function (node) {
            var out = [];
            for (var k = 0; k < node.children.length; k++) {
                var c = node.children[k];
                var name = c.name.toLowerCase();
                if (name === 'point') {
                    var p = coordinateList(textOf(child(c, 'coordinates')))[0];
                    if (p) out.push({ type: 'Point', coordinates: p });
                } else if (name === 'linestring') {
                    var line = coordinateList(textOf(child(c, 'coordinates')));
                    if (line.length > 1) out.push({ type: 'LineString', coordinates: line });
                } else if (name === 'polygon') {
                    var rings = [];
                    var outer = ringOf(child(c, 'outerboundaryis'));
                    if (outer.length > 2) rings.push(outer);
                    for (var h = 0; h < c.children.length; h++) {
                        if (c.children[h].name.toLowerCase() !== 'innerboundaryis') continue;
                        var hole = ringOf(c.children[h]);
                        if (hole.length > 2) rings.push(hole);
                    }
                    if (rings.length) out.push({ type: 'Polygon', coordinates: rings });
                } else if (name === 'multigeometry') {
                    out = out.concat(geometriesOf(c));
                }
            }
            return out;
        };
        for (var i = 0; i < placemarks.length; i++) {
            var placemark = placemarks[i];
            var properties = {};
            var name = textOf(child(placemark, 'name'));
            if (name) properties.name = name;
            var description = textOf(child(placemark, 'description'));
            if (description) properties.description = description;
            var datas = findAll(placemark, 'data');
            for (var d = 0; d < datas.length; d++) {
                var key = datas[d].attrs.name;
                if (key) properties[key] = typed(textOf(child(datas[d], 'value')));
            }
            var simple = findAll(placemark, 'simpledata');
            for (var s = 0; s < simple.length; s++) {
                if (simple[s].attrs.name) properties[simple[s].attrs.name] = typed(textOf(simple[s]));
            }
            var geometries = geometriesOf(placemark);
            for (var g = 0; g < geometries.length; g++) {
                features.push({ type: 'Feature', properties: Object.assign({}, properties), geometry: geometries[g] });
            }
        }
        return collection(features);
    }

    function parseGpx(data) {
        var doc = parseXml(toText(data).replace(/^\uFEFF/, ''));
        var features = [];
        var propsOf = function (node) {
            var p = {};
            var name = textOf(child(node, 'name'));
            if (name) p.name = name;
            var desc = textOf(child(node, 'desc'));
            if (desc) p.desc = desc;
            var ele = textOf(child(node, 'ele'));
            if (ele !== '' && Number.isFinite(Number(ele))) p.ele = Number(ele);
            var time = textOf(child(node, 'time'));
            if (time) p.time = time;
            var sym = textOf(child(node, 'sym'));
            if (sym) p.sym = sym;
            var type = textOf(child(node, 'type'));
            if (type) p.type = type;
            return p;
        };
        var latLng = function (node) {
            var lat = Number(node.attrs.lat), lon = Number(node.attrs.lon);
            return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 ? [lon, lat] : null;
        };
        var line = function (points, node) {
            var coords = points.map(latLng).filter(Boolean);
            if (coords.length > 1) features.push({ type: 'Feature', properties: propsOf(node), geometry: { type: 'LineString', coordinates: coords } });
        };
        findAll(doc, 'wpt').forEach(function (wpt) {
            var c = latLng(wpt);
            if (c) features.push({ type: 'Feature', properties: propsOf(wpt), geometry: { type: 'Point', coordinates: c } });
        });
        findAll(doc, 'rte').forEach(function (rte) { line(findAll(rte, 'rtept'), rte); });
        findAll(doc, 'trk').forEach(function (trk) {
            findAll(trk, 'trkseg').forEach(function (seg) { line(findAll(seg, 'trkpt'), trk); });
        });
        return collection(features);
    }

    /* ── Shapefile (.shp geometry + .dbf attributes, WGS 84) ────────────── */

    function view32(bytes, at, little) {
        if (at < 0 || at + 4 > bytes.length) throw new Error('the shapefile is truncated');
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(at, !!little);
    }
    function view16(bytes, at) {
        if (at < 0 || at + 2 > bytes.length) throw new Error('the shapefile is truncated');
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(at, true);
    }
    function viewDouble(bytes, at) {
        if (at < 0 || at + 8 > bytes.length) throw new Error('the shapefile is truncated');
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(at, true);
    }
    /** Shoelace area of a ring: positive when it runs counter-clockwise. */
    function ringArea(ring) {
        var sum = 0;
        for (var i = 0; i + 1 < ring.length; i++) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
        return sum / 2;
    }
    function closed(ring) {
        var out = ring.slice();
        var first = out[0], last = out[out.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
        return out;
    }
    /** Shapefile rings (outer clockwise, holes counter-clockwise) → GeoJSON
     *  polygons (outer counter-clockwise, holes clockwise, RFC 7946). */
    function polygonsOf(rings) {
        var polygons = [];
        rings.forEach(function (ring) {
            var c = closed(ring);
            if (c.length < 4) return;
            var area = ringArea(c);
            if (area === 0) return;
            if (area < 0 || !polygons.length) polygons.push([c]);
            else polygons[polygons.length - 1].push(c);
        });
        polygons.forEach(function (polygon) {
            if (ringArea(polygon[0]) < 0) polygon[0].reverse();
            for (var h = 1; h < polygon.length; h++) if (ringArea(polygon[h]) > 0) polygon[h].reverse();
        });
        return polygons;
    }
    function readShape(bytes, start, length) {
        var type = view32(bytes, start, true);
        var p = start + 4;
        var end = start + length;
        if (type === 0) return null;
        if (type === 1 || type === 11 || type === 21) return { type: 'Point', coordinates: [viewDouble(bytes, p), viewDouble(bytes, p + 8)] };
        if (type === 8 || type === 18 || type === 28) {
            var count = view32(bytes, p + 32, true);
            if (p + 36 + count * 16 > end) throw new Error('the shapefile is truncated');
            var points = [];
            for (var i = 0; i < count; i++) points.push([viewDouble(bytes, p + 36 + i * 16), viewDouble(bytes, p + 44 + i * 16)]);
            return { type: 'MultiPoint', coordinates: points };
        }
        if (type === 3 || type === 13 || type === 23 || type === 5 || type === 15 || type === 25) {
            var numParts = view32(bytes, p + 32, true);
            var numPoints = view32(bytes, p + 36, true);
            var partsAt = p + 40;
            var pointsAt = partsAt + numParts * 4;
            if (numParts < 0 || numPoints < 0 || pointsAt + numPoints * 16 > end) throw new Error('the shapefile is truncated');
            var parts = [];
            for (var k = 0; k < numParts; k++) parts.push(view32(bytes, partsAt + k * 4, true));
            var rings = parts.map(function (from, index) {
                var to = index + 1 < numParts ? parts[index + 1] : numPoints;
                var ring = [];
                for (var q = from; q < to; q++) ring.push([viewDouble(bytes, pointsAt + q * 16), viewDouble(bytes, pointsAt + q * 16 + 8)]);
                return ring;
            });
            if (type === 3 || type === 13 || type === 23) {
                return rings.length === 1 ? { type: 'LineString', coordinates: rings[0] } : { type: 'MultiLineString', coordinates: rings };
            }
            var polygons = polygonsOf(rings);
            if (!polygons.length) return null;
            return polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
        }
        return null; // a shape this reader does not know (MultiPatch, …)
    }
    function dbfValue(field, raw, decoder) {
        if (field.type === 'I') return raw.length >= 4 ? view32(raw, 0, true) : null;
        if (field.type === 'B') return raw.length >= 8 ? viewDouble(raw, 0) : null;
        var text = decoder.decode(raw).trim();
        if (field.type === 'N' || field.type === 'F') {
            if (text === '' || text === '*') return null;
            var n = Number(text);
            return Number.isFinite(n) ? n : text;
        }
        if (field.type === 'L') return text === '' ? null : /^[YyTt]$/.test(text);
        if (field.type === 'D') return /^\d{8}$/.test(text) ? text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6) : (text || null);
        return text;
    }
    function readDbf(bytes) {
        if (bytes.length < 32) throw new Error('the .dbf attribute table is truncated');
        var count = view32(bytes, 4, true);
        var headerLength = view16(bytes, 8);
        var recordLength = view16(bytes, 10);
        var fields = [];
        for (var at = 32; at + 32 <= headerLength && bytes[at] !== 0x0d; at += 32) {
            var name = '';
            for (var i = 0; i < 11 && bytes[at + i]; i++) name += String.fromCharCode(bytes[at + i]);
            fields.push({ name: name, type: String.fromCharCode(bytes[at + 11]), length: bytes[at + 16] });
        }
        var decoder = new TextDecoder('utf-8', { fatal: true });
        try { decoder.decode(bytes); } catch (e) { decoder = new TextDecoder('windows-1252'); }
        var rows = [];
        for (var r = 0; r < count; r++) {
            var rowAt = headerLength + r * recordLength;
            if (rowAt + recordLength > bytes.length) break;
            if (bytes[rowAt] === 0x2a) { rows.push(null); continue; } // deleted
            var row = {}, p = rowAt + 1;
            for (var f = 0; f < fields.length; f++) {
                var raw = bytes.subarray(p, p + fields[f].length);
                p += fields[f].length;
                row[fields[f].name] = dbfValue(fields[f], raw, decoder);
            }
            rows.push(row);
        }
        return rows;
    }
    /** A shapefile's features. `prj` (optional) must declare WGS 84. */
    function readShapefile(shp, dbf, prj) {
        var bytes = toBytes(shp);
        if (bytes.length < 100 || view32(bytes, 0, false) !== 9994) throw new Error('not a .shp file (bad file code)');
        if (prj && !/WGS[_\s]?1984|GCS_WGS|EPSG\s*:\s*4326|4326/i.test(String(prj))) {
            throw new Error('only WGS 84 (EPSG:4326) shapefiles are read; this one declares another coordinate system');
        }
        var geometries = [];
        var offset = 100;
        while (offset + 8 <= bytes.length) {
            var length = view32(bytes, offset + 4, false) * 2;
            var start = offset + 8;
            if (length < 4 || start + length > bytes.length) throw new Error('the shapefile is truncated');
            geometries.push(readShape(bytes, start, length));
            offset = start + length;
        }
        var rows = dbf ? readDbf(toBytes(dbf)) : [];
        var features = [];
        geometries.forEach(function (geometry, i) {
            if (geometry) features.push({ type: 'Feature', properties: rows[i] || {}, geometry: geometry });
        });
        return collection(features);
    }

    /* ── FlatGeobuf ─────────────────────────────────────────────────────── */

    async function parseFlatGeobuf(data) {
        var fg = root && root.flatgeobuf;
        if (!fg || typeof fg.deserialize !== 'function') throw new Error('The FlatGeobuf reader (js/vendor/flatgeobuf.min.js) is not loaded.');
        var features = [];
        for await (var feature of fg.deserialize(toBytes(data))) features.push(feature);
        return collection(features);
    }

    /** Bytes or text → a FeatureCollection, whatever the format. */
    async function parse(format, data) {
        switch (format) {
            case 'geojson': return parseGeoJSON(data);
            case 'csv': return parseCsv(data);
            case 'kml': return parseKml(data);
            case 'gpx': return parseGpx(data);
            case 'fgb': return parseFlatGeobuf(data);
            case 'shp': return readShapefile(data.shp, data.dbf, data.prj);
            default: throw new Error('unsupported format (GeoJSON, KML, GPX, FlatGeobuf, Shapefile or a CSV of points expected)');
        }
    }

    /* ── what Terra Draw holds ──────────────────────────────────────────── */

    function safeProperties(properties) {
        var out = {};
        if (!properties || typeof properties !== 'object') return out;
        Object.keys(properties).forEach(function (key) {
            if (RESERVED.indexOf(key) !== -1) return;
            var value = properties[key];
            if (typeof value === 'number') out[key] = Number.isFinite(value) ? value : String(value);
            else if (value === null || value === undefined) out[key] = null;
            else if (typeof value === 'string' || typeof value === 'boolean') out[key] = value;
            else {
                try { out[key] = JSON.stringify(value).slice(0, 2000); } catch (e) { out[key] = String(value); }
            }
        });
        return out;
    }
    /**
     * Normalizes `input` for the layer `layerId`; `newId` gives each kept
     * feature its id. Multi-part geometries are split (Terra Draw holds only
     * points, lines and polygons), coordinates are cut to 2D and rounded to 6
     * decimals (about 0.1 m), the file's own `layerId` is dropped and the
     * Terra Draw `mode` set from the geometry. Throws when `input` is not a
     * Feature or FeatureCollection.
     */
    function normalize(input, layerId, newId) {
        if (!input || (input.type !== 'FeatureCollection' && input.type !== 'Feature')) {
            throw new Error("doesn't look like GeoJSON (expected a Feature or FeatureCollection)");
        }
        var raw = input.type === 'FeatureCollection' ? input.features : [input];
        var out = [];
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        var id = newId || function () { return 'f' + out.length + '-' + Math.random().toString(36).slice(2, 10); };
        var pos = function (c) {
            if (!c || typeof c !== 'object') return null;
            var x = round(Number(c[0])), y = round(Number(c[1]));
            if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90 || Math.abs(x) > 360) return null;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            return [x, y];
        };
        var line = function (cs) {
            var r = [];
            if (!Array.isArray(cs)) return r;
            for (var i = 0; i < cs.length; i++) { var p = pos(cs[i]); if (p) r.push(p); }
            return r;
        };
        var ring = function (cs) {
            var r = line(cs);
            if (r.length > 2) {
                var first = r[0], last = r[r.length - 1];
                if (first[0] !== last[0] || first[1] !== last[1]) r.push([first[0], first[1]]);
            }
            return r.length >= 4 ? r : null;
        };
        var emit = function (props, type, coordinates) {
            var properties = safeProperties(props);
            properties.layerId = layerId;
            properties.mode = MODE[type];
            out.push({ type: 'Feature', id: id(), geometry: { type: type, coordinates: coordinates }, properties: properties });
        };
        var visit = function (g, props) {
            if (!g || typeof g.type !== 'string') return;
            switch (g.type) {
                case 'Point': { var p = pos(g.coordinates); if (p) emit(props, 'Point', p); break; }
                case 'LineString': { var l = line(g.coordinates); if (l.length >= 2) emit(props, 'LineString', l); break; }
                case 'Polygon': {
                    if (!Array.isArray(g.coordinates)) break;
                    var outer = ring(g.coordinates[0]);
                    if (!outer) break;
                    var rings = [outer];
                    for (var i = 1; i < g.coordinates.length; i++) { var hole = ring(g.coordinates[i]); if (hole) rings.push(hole); }
                    emit(props, 'Polygon', rings);
                    break;
                }
                case 'MultiPoint': {
                    if (!Array.isArray(g.coordinates)) break;
                    g.coordinates.forEach(function (c) { var q = pos(c); if (q) emit(props, 'Point', q); });
                    break;
                }
                case 'MultiLineString': {
                    if (!Array.isArray(g.coordinates)) break;
                    g.coordinates.forEach(function (c) { var m = line(c); if (m.length >= 2) emit(props, 'LineString', m); });
                    break;
                }
                case 'MultiPolygon': {
                    if (!Array.isArray(g.coordinates)) break;
                    g.coordinates.forEach(function (c) {
                        if (!Array.isArray(c)) return;
                        var o = ring(c[0]);
                        if (!o) return;
                        var rs = [o];
                        for (var k = 1; k < c.length; k++) { var h = ring(c[k]); if (h) rs.push(h); }
                        emit(props, 'Polygon', rs);
                    });
                    break;
                }
                case 'GeometryCollection': {
                    if (!Array.isArray(g.geometries)) break;
                    g.geometries.forEach(function (m) { visit(m, props); });
                    break;
                }
                default: break; // an unknown type: skipped
            }
        };
        for (var f = 0; f < raw.length; f++) {
            var feature = raw[f];
            if (!feature || !feature.geometry) continue;
            visit(feature.geometry, feature.properties);
        }
        return { features: out, bbox: out.length && Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null };
    }
    /** `items` cut into runs of `size`, in order. */
    function chunked(items, size) {
        var out = [];
        for (var i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
        return out;
    }
    /** The bounding box of features already normalized (a stored layer). */
    function featuresBbox(features) {
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        var walk = function (c) {
            if (!Array.isArray(c)) return;
            if (typeof c[0] === 'number') {
                var x = c[0], y = c[1];
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                return;
            }
            for (var m = 0; m < c.length; m++) walk(c[m]);
        };
        for (var f = 0; f < features.length; f++) walk(features[f].geometry && features[f].geometry.coordinates);
        return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
    }

    /* ── out ────────────────────────────────────────────────────────────── */

    function toGeoJSON(features) {
        return JSON.stringify({ type: 'FeatureCollection', features: features }, null, 2);
    }
    var CRC_TABLE = (function () {
        var table = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
            var c = n;
            for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c >>> 0;
        }
        return table;
    })();
    function crc32(bytes) {
        var c = 0xffffffff;
        for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    }
    /** A .zip of stored (uncompressed) files: [{ name, data: Uint8Array }]. */
    function zipStore(files, when) {
        var encoder = new TextEncoder();
        var now = when instanceof Date ? when : new Date();
        var year = Math.max(1980, now.getFullYear());
        var time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
        var date = (((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
        var locals = [], central = [], offset = 0;
        files.forEach(function (file) {
            var name = encoder.encode(file.name);
            var data = toBytes(file.data);
            var crc = crc32(data);
            var local = new Uint8Array(30 + name.length);
            var lv = new DataView(local.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true); // UTF-8 names
            lv.setUint16(8, 0, true); // stored
            lv.setUint16(10, time, true);
            lv.setUint16(12, date, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, data.length, true);
            lv.setUint32(22, data.length, true);
            lv.setUint16(26, name.length, true);
            lv.setUint16(28, 0, true);
            local.set(name, 30);
            var header = new Uint8Array(46 + name.length);
            var cv = new DataView(header.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, time, true);
            cv.setUint16(14, date, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, data.length, true);
            cv.setUint32(24, data.length, true);
            cv.setUint16(28, name.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            header.set(name, 46);
            locals.push(local, data);
            central.push(header);
            offset += local.length + data.length;
        });
        var centralSize = central.reduce(function (n, c) { return n + c.length; }, 0);
        var end = new Uint8Array(22);
        var ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, files.length, true);
        ev.setUint16(10, files.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);
        var out = new Uint8Array(offset + centralSize + 22);
        var p = 0;
        locals.forEach(function (part) { out.set(part, p); p += part.length; });
        central.forEach(function (part) { out.set(part, p); p += part.length; });
        out.set(end, p);
        return out;
    }
    /** Filesystem-safe stem from a layer name (it names a file in the .zip). */
    function slugify(name) {
        var stem = String(name || '').trim().replace(/[^\w\- ]+/g, '-').replace(/\s+/g, '_').replace(/^[-_]+|[-_]+$/g, '');
        return stem || 'layer';
    }

    return {
        VECTOR_FILE_ACCEPT: VECTOR_FILE_ACCEPT,
        RESERVED: RESERVED,
        formatFromName: formatFromName,
        sniffFormat: sniffFormat,
        nameFromUrl: nameFromUrl,
        parse: parse,
        parseGeoJSON: parseGeoJSON,
        parseCsv: parseCsv,
        parseKml: parseKml,
        parseGpx: parseGpx,
        parseFlatGeobuf: parseFlatGeobuf,
        readShapefile: readShapefile,
        normalize: normalize,
        chunked: chunked,
        featuresBbox: featuresBbox,
        toGeoJSON: toGeoJSON,
        zipStore: zipStore,
        slugify: slugify,
        crc32: crc32
    };
});
