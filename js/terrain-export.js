/* ==========================================================================
 * DetectLab — Download and Snapshot: the engine behind the sheet's export fold.
 *
 *   window.DetectLabTerrainExport
 *     captureView()      → the map as it is on screen (2D Leaflet or 3D
 *                          MapLibre), plus the affine that georeferences it
 *     exportElevation()  → float32 elevations of the view, read from the
 *                          Terrarium / Terrain-RGB tile pyramid in the browser
 *     encodeFloat32GeoTiff(), worldFileFor(), crsWkt(), embedImageMetadata()
 *     copyToClipboard(), saveBlob()
 *
 * Nothing here talks to a server of our own: the DEM is mosaicked from the
 * same public tiles the 3D view drapes, and the snapshot is composed in the
 * page. The GeoTIFF writer is here because geotiff.js's own encoder writes one
 * byte per sample whatever BitsPerSample says (every float DEM it produced was
 * unreadable in GDAL).
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * lib/output-crs.ts (affine fit + world file + WKT), lib/float-geotiff.ts (TIFF
 * writer), lib/image-metadata.ts (EXIF / PNG text chunks), lib/tile-mosaic.ts and
 * lib/client-export.ts (tile mosaic, resampling), lib/elevation-encoding.ts
 * (Terrarium / Terrain-RGB), lib/controls-utils.tsx (clipboard hand-over).
 * The Leaflet capture is DetectLab's own: terrain-viewer composites MapLibre
 * canvases, DetectLab's 2D map is DOM (tiles, canvases, SVG, HTML markers).
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabTerrainExport = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var R = 6378137;
    var DEG = Math.PI / 180;
    var MAX_LAT = 85.05112877980659;
    var RESIDUAL_WARNING_PX = 20;
    var MAX_EXPORT_EDGE = 8192;
    /* 16 megapixels: 67 MB of float32 per raster, twice while it is encoded. */
    var MAX_EXPORT_PIXELS = 16777216;
    var MOSAIC_CONCURRENCY = 6;
    var MAX_MOSAIC_TILES = 640;
    var XLINK = 'http://www.w3.org/1999/xlink';

    /* ── projections ─────────────────────────────────────────────────────── */

    function toMercator(lon, lat) {
        return [R * lon * DEG, R * Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2))];
    }
    function fromMercator(x, y) {
        return [(x / R) / DEG, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / DEG];
    }

    function utmZone(lon) {
        return Math.min(60, Math.max(1, Math.floor(((((lon + 180) % 360) + 360) % 360) / 6) + 1));
    }
    /** The UTM zone that holds a point: 326xx north of the equator, 327xx south. */
    function suggestUtmEpsg(lon, lat) {
        return (lat >= 0 ? 32600 : 32700) + utmZone(lon);
    }
    function utmZoneOf(epsg) {
        if (epsg > 32600 && epsg <= 32660) return { zone: epsg - 32600, south: false };
        if (epsg > 32700 && epsg <= 32760) return { zone: epsg - 32700, south: true };
        return null;
    }
    /** WGS 84 lon/lat → UTM easting/northing (Krüger's series, n³: sub-millimetre). */
    function toUtm(lon, lat, zone, south) {
        var f = 1 / 298.257223563;
        var n = f / (2 - f), n2 = n * n, n3 = n2 * n, n4 = n3 * n;
        var A = (R / (1 + n)) * (1 + n2 / 4 + n4 / 64);
        var alpha = [n / 2 - (2 * n2) / 3 + (5 * n3) / 16, (13 * n2) / 48 - (3 * n3) / 5, (61 * n3) / 240];
        var e = Math.sqrt(f * (2 - f));
        var sinPhi = Math.sin(lat * DEG);
        var t = Math.sinh(Math.atanh(sinPhi) - e * Math.atanh(e * sinPhi));
        var dLon = (lon - (-183 + 6 * zone)) * DEG;
        var xi0 = Math.atan2(t, Math.cos(dLon));
        var eta0 = Math.atanh(Math.sin(dLon) / Math.sqrt(1 + t * t));
        var xi = xi0, eta = eta0;
        for (var j = 1; j <= 3; j++) {
            xi += alpha[j - 1] * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0);
            eta += alpha[j - 1] * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0);
        }
        return [500000 + 0.9996 * A * eta, 0.9996 * A * xi + (south ? 10000000 : 0)];
    }
    function isGeographic(epsg) { return epsg === 4326; }
    function projectTo(epsg, lon, lat) {
        if (epsg === 3857) return toMercator(lon, lat);
        if (epsg === 4326) return [lon, lat];
        var zone = utmZoneOf(epsg);
        return toUtm(lon, lat, zone.zone, zone.south);
    }
    function crsLabel(epsg) {
        if (epsg === 3857) return 'EPSG:3857 (Web Mercator)';
        if (epsg === 4326) return 'EPSG:4326 (WGS 84)';
        var utm = utmZoneOf(epsg);
        return utm ? 'EPSG:' + epsg + ' (UTM ' + utm.zone + (utm.south ? 'S' : 'N') + ')' : 'EPSG:' + epsg;
    }
    /** The stored CRS setting: '3857' | '4326' | 'utm' (the zone of the export's own centre). */
    function parseCrsSetting(value) {
        if (value === 'utm') return { kind: 'utm' };
        return { kind: 'epsg', epsg: parseInt(value, 10) === 4326 ? 4326 : 3857 };
    }
    function resolveCrs(choice, lon, lat) {
        if (choice && choice.kind === 'utm') return suggestUtmEpsg(lon, lat);
        var epsg = choice && choice.epsg;
        return epsg === 4326 || utmZoneOf(epsg) ? epsg : 3857;
    }

    /* ── georeferencing ──────────────────────────────────────────────────── */
    /* Every export's pixels are a Web Mercator grid (the tiles' and the map's
     * own). What changes with the chosen CRS is the georeferencing only: the
     * grid's corners are projected into the target CRS and an affine is fitted
     * through them. In EPSG:3857 that is exact; elsewhere the Mercator grid is
     * not an affine image of the target grid, so the residual is measured at
     * the corners and the centre and reported, never hidden. */

    function makeGeoref(geoTransform, epsg, maxResidualPx) {
        var a = geoTransform[1], b = geoTransform[2], d = geoTransform[4], e = geoTransform[5];
        return {
            epsg: epsg,
            geographic: isGeographic(epsg),
            /* GDAL convention: X = x0 + a·col + b·row, Y = y0 + d·col + e·row. */
            geoTransform: geoTransform,
            /* Rotation or shear: the GeoTIFF needs ModelTransformation rather
             * than ModelPixelScale + ModelTiepoint. */
            rotated: Math.abs(b) > 1e-9 * Math.abs(a) || Math.abs(d) > 1e-9 * Math.abs(e),
            maxResidualPx: maxResidualPx || 0
        };
    }
    function georefFromBbox(bbox, epsg, width, height) {
        return makeGeoref(
            [bbox.west, (bbox.east - bbox.west) / width, 0, bbox.north, 0, -(bbox.north - bbox.south) / height],
            epsg, 0);
    }
    /** Least squares v = v0 + a·c + b·r through (c, r) → v samples; the 3×3
     *  normal equations solved by Cramer's rule. */
    function fitAffine(samples) {
        var n = 0, sc = 0, sr = 0, scc = 0, scr = 0, srr = 0, sv = 0, scv = 0, srv = 0;
        samples.forEach(function (s) {
            n++; sc += s.c; sr += s.r; scc += s.c * s.c; scr += s.c * s.r; srr += s.r * s.r;
            sv += s.v; scv += s.c * s.v; srv += s.r * s.v;
        });
        var det3 = function (m) {
            return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
        };
        var dA = det3([n, sc, sr, sc, scc, scr, sr, scr, srr]);
        if (!dA) throw new Error('The export grid is degenerate (zero width or height).');
        return [
            det3([sv, sc, sr, scv, scc, scr, srv, scr, srr]) / dA,
            det3([n, sv, sr, sc, scv, scr, sr, srv, srr]) / dA,
            det3([n, sc, sv, sc, scc, scv, sr, scr, srv]) / dA
        ];
    }
    /** Georeferencing of a pixel grid in a target CRS. `project(col, row)`
     *  returns the CRS coordinates of the pixel's top-left corner. */
    function georefFromProjector(project, width, height, epsg) {
        if (epsg === 3857) {
            /* The grid IS the Web Mercator plane: three corners give the
             * affine exactly, with clean zeros where there is no rotation. */
            var p0 = project(0, 0), p1 = project(width, 0), p2 = project(0, height);
            return makeGeoref([p0[0], (p1[0] - p0[0]) / width, (p2[0] - p0[0]) / height,
                p0[1], (p1[1] - p0[1]) / width, (p2[1] - p0[1]) / height], epsg, 0);
        }
        var pts = [[0, 0], [width, 0], [0, height], [width, height], [width / 2, height / 2]];
        var samples = pts.map(function (p) {
            var xy = project(p[0], p[1]);
            return { c: p[0], r: p[1], X: xy[0], Y: xy[1] };
        });
        var fx = fitAffine(samples.map(function (s) { return { c: s.c, r: s.r, v: s.X }; }));
        var fy = fitAffine(samples.map(function (s) { return { c: s.c, r: s.r, v: s.Y }; }));
        var gt = [fx[0], fx[1], fx[2], fy[0], fy[1], fy[2]];
        var det = gt[1] * gt[5] - gt[2] * gt[4];
        var maxResidualPx = 0;
        samples.forEach(function (s) {
            var dx = s.X - gt[0], dy = s.Y - gt[3];
            var col = (gt[5] * dx - gt[2] * dy) / det;
            var row = (-gt[4] * dx + gt[1] * dy) / det;
            maxResidualPx = Math.max(maxResidualPx, Math.hypot(col - s.c, row - s.r));
        });
        /* A rotation-free grid in its own CRS is exact to rounding: do not
         * report 1e-9 px as a residual. */
        return makeGeoref(gt, epsg, maxResidualPx < 1e-6 ? 0 : maxResidualPx);
    }
    /** A lon/lat bbox as Web Mercator metres. */
    function toMercatorBbox(b) {
        var sw = toMercator(b.west, b.south), ne = toMercator(b.east, b.north);
        return { west: sw[0], south: sw[1], east: ne[0], north: ne[1] };
    }
    function fromMercatorBbox(b) {
        var sw = fromMercator(b.west, b.south), ne = fromMercator(b.east, b.north);
        return { west: sw[0], south: sw[1], east: ne[0], north: ne[1] };
    }
    /** An axis-aligned Web Mercator grid (bbox in metres) in the chosen CRS. */
    function georefForMercatorGrid(mercBbox, width, height, choice) {
        var bbox = fromMercatorBbox(mercBbox);
        var epsg = resolveCrs(choice, (bbox.west + bbox.east) / 2, (bbox.south + bbox.north) / 2);
        var pxW = (mercBbox.east - mercBbox.west) / width;
        var pxH = (mercBbox.north - mercBbox.south) / height;
        return georefFromProjector(function (c, r) {
            var ll = fromMercator(mercBbox.west + c * pxW, mercBbox.north - r * pxH);
            return projectTo(epsg, ll[0], ll[1]);
        }, width, height, epsg);
    }
    /** A Web Mercator pixel grid with rotation (a snapshot of a turned view):
     *  `mercAffine` is [x0, a, b, y0, d, e] in EPSG:3857 metres per pixel. */
    function georefFromMercatorAffine(mercAffine, width, height, choice) {
        var mid = fromMercator(
            mercAffine[0] + mercAffine[1] * width / 2 + mercAffine[2] * height / 2,
            mercAffine[3] + mercAffine[4] * width / 2 + mercAffine[5] * height / 2);
        var epsg = resolveCrs(choice, mid[0], mid[1]);
        return georefFromProjector(function (c, r) {
            var ll = fromMercator(
                mercAffine[0] + mercAffine[1] * c + mercAffine[2] * r,
                mercAffine[3] + mercAffine[4] * c + mercAffine[5] * r);
            return projectTo(epsg, ll[0], ll[1]);
        }, width, height, epsg);
    }
    /** The six lines of an ESRI world file (.jgw/.pgw): x scale, y skew, x
     *  skew, y scale, then the CENTRE of the top-left pixel. */
    function worldFileFor(g) {
        var t = g.geoTransform;
        return [t[1], t[4], t[2], t[5], t[0] + t[1] / 2 + t[2] / 2, t[3] + t[4] / 2 + t[5] / 2]
            .map(function (v) { return v.toFixed(12); }).join('\n') + '\n';
    }
    /** ModelTransformation (tag 34264): the affine as a 4×4 row-major matrix. */
    function modelTransformationFor(g) {
        var t = g.geoTransform;
        return [t[1], t[2], 0, t[0], t[4], t[5], 0, t[3], 0, 0, 0, 0, 0, 0, 0, 1];
    }
    /** The GeoKeyDirectory entry (tag 34735): pixel-is-area, projected or
     *  geographic, with the EPSG code. */
    function geoKeyDirectoryFor(epsg, geographic) {
        return geographic
            ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg]
            : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg];
    }
    /** The warning for a residual past the threshold, else null. */
    function residualWarning(epsg, maxResidualPx, smaller) {
        if (maxResidualPx <= RESIDUAL_WARNING_PX) return null;
        return 'Footprint too large for an unwarped export in EPSG:' + epsg + ': up to ' +
            maxResidualPx.toFixed(1) + ' px off at the corners. Use EPSG:3857 or a smaller ' + (smaller || 'area') + '.';
    }

    var WKT_4326 = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
    var WKT_3857 = 'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1],EXTENSION["PROJ4","+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs"],AUTHORITY["EPSG","3857"]]';
    /** WKT1 of a CRS for a .prj file: 4326, 3857 and every UTM zone. */
    function crsWkt(epsg) {
        if (epsg === 4326) return WKT_4326;
        if (epsg === 3857) return WKT_3857;
        var utm = utmZoneOf(epsg);
        if (!utm) return '';
        return 'PROJCS["WGS 84 / UTM zone ' + utm.zone + (utm.south ? 'S' : 'N') +
            '",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",' +
            (utm.zone * 6 - 183) + '],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",' +
            (utm.south ? 10000000 : 0) + '],UNIT["metre",1],AUTHORITY["EPSG","' + epsg + '"]]';
    }

    /* ── GeoTIFF ─────────────────────────────────────────────────────────── */

    var TIFF = { ASCII: 2, SHORT: 3, LONG: 4, DOUBLE: 12 };
    var TYPE_SIZE = { 2: 1, 3: 2, 4: 4, 12: 8 };
    var LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

    function asciiEntry(tag, text) {
        return { tag: tag, type: TIFF.ASCII, bytes: new TextEncoder().encode(String(text) + '\0') };
    }
    function byteLengthOf(entry) {
        return entry.type === TIFF.ASCII ? entry.bytes.length : entry.values.length * TYPE_SIZE[entry.type];
    }
    function countOf(entry) {
        return entry.type === TIFF.ASCII ? entry.bytes.length : entry.values.length;
    }
    /** Lays out header, one IFD, out-of-line tag values, then the pixel
     *  bytes. Entries need not be sorted; StripOffsets (273) is filled in. */
    function writeTiff(entries, pixels) {
        entries = entries.slice().sort(function (p, q) { return p.tag - q.tag; });
        var ifdOffset = 8;
        var ifdSize = 2 + entries.length * 12 + 4;
        var cursor = ifdOffset + ifdSize;
        var outOfLine = new Map();
        entries.forEach(function (e) {
            if (byteLengthOf(e) > 4) {
                cursor += cursor % 2;
                outOfLine.set(e, cursor);
                cursor += byteLengthOf(e);
            }
        });
        cursor += (4 - (cursor % 4)) % 4;
        var pixelOffset = cursor;
        entries.forEach(function (e) { if (e.tag === 273) e.values = [pixelOffset]; });

        var buffer = new ArrayBuffer(pixelOffset + pixels.byteLength);
        var view = new DataView(buffer);
        view.setUint8(0, 0x49); view.setUint8(1, 0x49);       /* "II": little-endian */
        view.setUint16(2, 42, true);
        view.setUint32(4, ifdOffset, true);
        var writeValues = function (e, at) {
            if (e.type === TIFF.ASCII) { new Uint8Array(buffer, at, e.bytes.length).set(e.bytes); return; }
            e.values.forEach(function (v, i) {
                if (e.type === TIFF.SHORT) view.setUint16(at + i * 2, v, true);
                else if (e.type === TIFF.LONG) view.setUint32(at + i * 4, v, true);
                else view.setFloat64(at + i * 8, v, true);
            });
        };
        view.setUint16(ifdOffset, entries.length, true);
        entries.forEach(function (e, i) {
            var at = ifdOffset + 2 + i * 12;
            view.setUint16(at, e.tag, true);
            view.setUint16(at + 2, e.type, true);
            view.setUint32(at + 4, countOf(e), true);
            var offset = outOfLine.get(e);
            if (offset != null) { view.setUint32(at + 8, offset, true); writeValues(e, offset); }
            else writeValues(e, at + 8);
        });
        view.setUint32(ifdOffset + 2 + entries.length * 12, 0, true);   /* no next IFD */
        new Uint8Array(buffer, pixelOffset, pixels.byteLength).set(pixels);
        return buffer;
    }
    /** The georeferencing tags of a grid: ModelPixelScale + ModelTiepoint for
     *  an axis-aligned grid, ModelTransformation when the affine has rotation
     *  or shear, then the GeoKeyDirectory for the CRS. */
    function georefTags(g) {
        var t = g.geoTransform;
        var placement = g.rotated
            ? [{ tag: 34264, type: TIFF.DOUBLE, values: modelTransformationFor(g) }]
            : [
                { tag: 33550, type: TIFF.DOUBLE, values: [t[1], -t[5], 0] },            /* ModelPixelScale */
                { tag: 33922, type: TIFF.DOUBLE, values: [0, 0, 0, t[0], t[3], 0] }     /* ModelTiepoint */
            ];
        return placement.concat([{ tag: 34735, type: TIFF.SHORT, values: geoKeyDirectoryFor(g.epsg, g.geographic) }]);
    }
    /** Single band float32, NaN = nodata, uncompressed, one strip. */
    function encodeFloat32GeoTiff(data, width, height, georef, meta) {
        if (data.length !== width * height) {
            throw new Error('encodeFloat32GeoTiff: ' + data.length + ' values for ' + width + '×' + height);
        }
        var pixels;
        if (LITTLE_ENDIAN) pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        else {
            pixels = new Uint8Array(width * height * 4);
            var dv = new DataView(pixels.buffer);
            for (var i = 0; i < data.length; i++) dv.setFloat32(i * 4, data[i], true);
        }
        var entries = [
            { tag: 256, type: TIFF.LONG, values: [width] },               /* ImageWidth */
            { tag: 257, type: TIFF.LONG, values: [height] },              /* ImageLength */
            { tag: 258, type: TIFF.SHORT, values: [32] },                 /* BitsPerSample */
            { tag: 259, type: TIFF.SHORT, values: [1] },                  /* Compression: none */
            { tag: 262, type: TIFF.SHORT, values: [1] },                  /* Photometric: BlackIsZero */
            { tag: 273, type: TIFF.LONG, values: [0] },                   /* StripOffsets */
            { tag: 277, type: TIFF.SHORT, values: [1] },                  /* SamplesPerPixel */
            { tag: 278, type: TIFF.LONG, values: [height] },              /* RowsPerStrip: one strip */
            { tag: 279, type: TIFF.LONG, values: [width * height * 4] },  /* StripByteCounts */
            { tag: 284, type: TIFF.SHORT, values: [1] },                  /* PlanarConfiguration */
            { tag: 339, type: TIFF.SHORT, values: [3] }                   /* SampleFormat: IEEE float */
        ];
        if (meta && meta.description) entries.push(asciiEntry(270, meta.description));
        if (meta && meta.software) entries.push(asciiEntry(305, meta.software));
        if (meta && meta.copyright) entries.push(asciiEntry(33432, meta.copyright));
        entries = entries.concat(georefTags(georef));
        entries.push(asciiEntry(42113, 'nan'));                          /* GDAL_NODATA */
        return writeTiff(entries, pixels);
    }

    /* ── image metadata ──────────────────────────────────────────────────── */
    /* Where a saved picture comes from, written into the file itself: the
     * link that reopens the view, the data credits, the software. EXIF for a
     * JPEG, text chunks for a PNG. No pixel is touched. */

    function asciiOnly(s) {
        return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/©/g, '(c)')
            .replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/[^\x20-\x7e]/g, '?');
    }
    function bytesOf(s) {
        var out = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
        return out;
    }
    function exifSegment(meta) {
        var now = new Date();
        var p = function (n) { return String(n).padStart(2, '0'); };
        var dateTime = now.getFullYear() + ':' + p(now.getMonth() + 1) + ':' + p(now.getDate()) + ' ' +
            p(now.getHours()) + ':' + p(now.getMinutes()) + ':' + p(now.getSeconds());
        /* Tag order is ascending, as TIFF asks. All ASCII (type 2), NUL-ended. */
        var tags = [
            [0x010e, asciiOnly(meta.description || meta.url).slice(0, 20000)],
            [0x0131, asciiOnly(meta.software || 'DetectLab')],
            [0x0132, dateTime]
        ];
        if (meta.copyright) tags.push([0x8298, asciiOnly(meta.copyright).slice(0, 6000)]);
        var values = tags.map(function (t) { return bytesOf(t[1] + '\0'); });
        var ifdSize = 2 + tags.length * 12 + 4;
        var dataSize = values.reduce(function (n, v) { return n + v.length + (v.length & 1); }, 0);
        var tiff = new Uint8Array(8 + ifdSize + dataSize);
        var dv = new DataView(tiff.buffer);
        tiff.set(bytesOf('MM'), 0); dv.setUint16(2, 42); dv.setUint32(4, 8);
        dv.setUint16(8, tags.length);
        var dataAt = 8 + ifdSize;
        tags.forEach(function (tag, i) {
            var at = 10 + i * 12, v = values[i];
            dv.setUint16(at, tag[0]); dv.setUint16(at + 2, 2); dv.setUint32(at + 4, v.length);
            if (v.length <= 4) tiff.set(v, at + 8);
            else { dv.setUint32(at + 8, dataAt); tiff.set(v, dataAt); dataAt += v.length + (v.length & 1); }
        });
        var head = bytesOf('Exif\0\0');
        var seg = new Uint8Array(4 + head.length + tiff.length);
        var sv = new DataView(seg.buffer);
        sv.setUint16(0, 0xffe1); sv.setUint16(2, 2 + head.length + tiff.length);
        seg.set(head, 4); seg.set(tiff, 4 + head.length);
        return seg;
    }
    var crcTable = null;
    function crc32(data) {
        if (!crcTable) {
            crcTable = new Uint32Array(256);
            for (var n = 0; n < 256; n++) {
                var c = n;
                for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                crcTable[n] = c >>> 0;
            }
        }
        var crc = 0xffffffff;
        for (var i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
    }
    function pngTextChunk(keyword, text) {
        /* tEXt holds Latin-1 only: anything else goes in an iTXt chunk (UTF-8). */
        var latin1 = /^[\x00-\xff]*$/.test(text);
        var body = latin1
            ? Uint8Array.from([].concat(Array.from(bytesOf(keyword)), [0], Array.from(bytesOf(text))))
            /* keyword NUL, compression flag, compression method, empty
             * language tag NUL, empty translated keyword NUL, then the text. */
            : Uint8Array.from([].concat(Array.from(bytesOf(keyword)), [0, 0, 0, 0, 0], Array.from(new TextEncoder().encode(text))));
        var type = bytesOf(latin1 ? 'tEXt' : 'iTXt');
        var chunk = new Uint8Array(12 + body.length);
        var dv = new DataView(chunk.buffer);
        dv.setUint32(0, body.length); chunk.set(type, 4); chunk.set(body, 8);
        var crcInput = new Uint8Array(4 + body.length);
        crcInput.set(type, 0); crcInput.set(body, 4);
        dv.setUint32(8 + body.length, crc32(crcInput));
        return chunk;
    }
    /** The same picture with its origin written in. Returns the blob unchanged
     *  when it is neither a JPEG nor a PNG, or on any surprise in its bytes. */
    function embedImageMetadata(blob, meta) {
        return blob.arrayBuffer().then(function (buffer) {
            var bytes = new Uint8Array(buffer);
            var dv = new DataView(buffer);
            if (bytes[0] === 0xff && bytes[1] === 0xd8) {
                /* After the JFIF header (APP0) when there is one, else right after SOI. */
                var at = 2;
                if (bytes[2] === 0xff && bytes[3] === 0xe0) at = 4 + dv.getUint16(4);
                var seg = exifSegment(meta);
                if (seg.length > 65535) return blob;
                return new Blob([bytes.subarray(0, at), seg, bytes.subarray(at)], { type: blob.type || 'image/jpeg' });
            }
            if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
                /* After IHDR, always the first chunk. */
                var start = 8 + 12 + dv.getUint32(8);
                var chunks = [
                    pngTextChunk('Description', meta.description || meta.url),
                    pngTextChunk('Source', meta.url)
                ];
                if (meta.copyright) chunks.push(pngTextChunk('Copyright', meta.copyright));
                chunks.push(pngTextChunk('Software', meta.software || 'DetectLab'));
                return new Blob([bytes.subarray(0, start)].concat(chunks, [bytes.subarray(start)]), { type: blob.type || 'image/png' });
            }
            return blob;
        }).catch(function (error) {
            console.warn('[export] picture metadata not written:', error);
            return blob;
        });
    }

    /* ── elevation: tile mosaic → float32 grid ───────────────────────────── */

    function terrariumToElevation(r, g, b) { return r * 256 + g + b / 256 - 32768; }
    function terrainrgbToElevation(r, g, b) { return -10000 + (r * 256 * 256 + g * 256 + b) * 0.1; }

    function lonLatToTileXY(lon, lat, z) {
        var n = Math.pow(2, z);
        var clamped = Math.max(Math.min(lat, MAX_LAT), -MAX_LAT);
        var rad = clamped * DEG;
        return [
            ((lon + 180) / 360) * n,
            ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n
        ];
    }
    function tileXYToLonLat(x, y, z) {
        var n = Math.pow(2, z);
        return [
            (x / n) * 360 - 180,
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / DEG)
        ];
    }
    /** The smallest zoom level (up to maxZoom) whose tile grid resolution meets
     *  or exceeds the requested output size for the bbox. */
    function pickZoom(bbox, targetWidth, targetHeight, tileSize, maxZoom) {
        for (var z = 0; z <= maxZoom; z++) {
            var a = lonLatToTileXY(bbox[0], bbox[3], z), b = lonLatToTileXY(bbox[2], bbox[1], z);
            if (Math.abs(b[0] - a[0]) * tileSize >= targetWidth && Math.abs(b[1] - a[1]) * tileSize >= targetHeight) return z;
        }
        return maxZoom;
    }
    /** The output size for a view of `width` × `height` CSS pixels at a
     *  requested longest edge, capped at MAX_EXPORT_EDGE and 16 megapixels. */
    function exportOutputSize(width, height, longestEdge) {
        var n = Math.max(64, Math.min(MAX_EXPORT_EDGE, Math.round(longestEdge) || 2048));
        var w = width >= height ? n : Math.max(1, Math.round((n * width) / height));
        var h = width >= height ? Math.max(1, Math.round((n * height) / width)) : n;
        if (w * h > MAX_EXPORT_PIXELS) {
            var k = Math.sqrt(MAX_EXPORT_PIXELS / (w * h));
            w = Math.max(1, Math.floor(w * k));
            h = Math.max(1, Math.floor(h * k));
        }
        return { width: w, height: h };
    }

    function tileUrl(source, z, x, y) {
        if (typeof source.urlFor === 'function') return source.urlFor(z, x, y);
        return String(source.tiles[0]).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    }
    function abortError() {
        return typeof DOMException === 'function' ? new DOMException('Export cancelled', 'AbortError') : new Error('Export cancelled');
    }
    function throwIfAborted(signal) {
        if (signal && signal.aborted) throw abortError();
    }
    /** One RGB-encoded tile as elevations (NaN = nodata), or null when the
     *  source has no tile at that zoom. */
    async function fetchRgbTile(source, z, x, y, signal, decodePixel, scratch) {
        var canvas = scratch.canvas, ctx = scratch.ctx;
        var url = tileUrl(source, z, x, y);
        var response = await fetch(url, { signal: signal, mode: 'cors', credentials: 'omit' });
        if (response.status === 404) return null;                 /* no tile at this zoom */
        if (!response.ok) throw new Error('Tile fetch failed (' + response.status + ')');
        var blob = await response.blob();
        var bitmap = null;
        try {
            /* No colour conversion and no premultiplication: the bytes ARE
             * the elevation. */
            bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        } catch (e) {
            try { bitmap = await createImageBitmap(blob); } catch (e2) { bitmap = null; }
        }
        if (!bitmap) throw new Error('A tile could not be decoded.');
        /* Decode the tile at its own size, drawn 1:1. It is never scaled
         * on the canvas: scaling interpolates the three encoded channels in
         * 8 bits, and decoding that gives elevations off by up to half a
         * red step (128 m). Any resampling happens on the decoded
         * elevations below. */
        var bw = bitmap.width, bh = bitmap.height;
        if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
        ctx.clearRect(0, 0, bw, bh);
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        var px = ctx.getImageData(0, 0, bw, bh).data;
        var data = new Float32Array(bw * bh);
        for (var p = 0, k = 0; p < data.length; p++, k += 4) {
            data[p] = decodePixel(px[k], px[k + 1], px[k + 2], px[k + 3]);
        }
        return { data: data, width: bw, height: bh };
    }
    /** One tile as elevations from a source that hands them over itself
     *  (`loadTile`: the protocol sources of the terrain sheet) or as LERC
     *  bytes. Null when the source has no such tile. */
    async function fetchFloatTile(source, z, x, y, signal) {
        if (typeof source.loadTile === 'function') {
            var tile = await source.loadTile(z, x, y, signal);
            if (!tile) return null;
            var side = Math.round(Math.sqrt(tile.length));
            if (side * side !== tile.length) throw new Error('Invalid elevation grid');
            return { data: tile, width: side, height: side };
        }
        var url = tileUrl(source, z, x, y);
        var response = await fetch(url, { signal: signal, mode: 'cors', credentials: 'omit' });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('Tile fetch failed (' + response.status + ')');
        var decoded = root.Lerc.decode(await response.arrayBuffer());
        var width = decoded.width, pixels = decoded.pixels && decoded.pixels[0];
        if (!pixels || width !== decoded.height || (width !== 256 && width !== 257)) throw new Error('Invalid elevation grid');
        var mask = (decoded.bandMasks && decoded.bandMasks[0]) || decoded.mask;
        var noData = decoded.noDataValues && decoded.noDataValues[0];
        var size = source.tileSize;
        var data = new Float32Array(size * size), valid = 0;
        /* TopoBathy3D includes the next tile's boundary vertices (257×257). */
        for (var i = 0; i < data.length; i++) {
            var index = Math.floor(i / size) * width + (i % size);
            var value = pixels[index];
            if ((mask && mask[index] === 0) || !Number.isFinite(value) || value === noData) data[i] = NaN;
            else { data[i] = value; valid++; }
        }
        /* An empty tile is no tile: the parent may have data. */
        return valid ? { data: data, width: size, height: size } : null;
    }
    /** A tile (or the ancestor standing in for it) resampled onto the tile's
     *  own grid. The outermost pixels lie up to half a source pixel beyond
     *  the source's outermost samples (still inside their footprints): there
     *  the two nearest samples are continued in a straight line instead of
     *  being held flat. */
    function resampleTile(tile, x, y, up, tileSize) {
        var bw = tile.width, bh = tile.height, ancestor = tile.data;
        var scale = 1 << up;
        var data = new Float32Array(tileSize * tileSize);
        var left = ((x % scale) * bw) / scale, top = ((y % scale) * bh) / scale;
        var stepX = bw / (scale * tileSize), stepY = bh / (scale * tileSize);
        for (var j = 0; j < tileSize; j++) {
            var v = top + (j + 0.5) * stepY - 0.5;
            var y0 = Math.max(0, Math.min(bh - 2, Math.floor(v))), y1 = y0 + 1;
            var ty = v - y0;
            for (var i = 0; i < tileSize; i++) {
                var u = left + (i + 0.5) * stepX - 0.5;
                var x0 = Math.max(0, Math.min(bw - 2, Math.floor(u))), x1 = x0 + 1;
                var tx = u - x0;
                var a = ancestor[y0 * bw + x0], b = ancestor[y0 * bw + x1];
                var c = ancestor[y1 * bw + x0], d = ancestor[y1 * bw + x1];
                data[j * tileSize + i] = Number.isNaN(a + b + c + d)
                    ? ancestor[(ty < 0.5 ? y0 : y1) * bw + (tx < 0.5 ? x0 : x1)]
                    : (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
            }
        }
        return data;
    }
    /** One tile as elevations, NaN = nodata. A zoom level a source does not
     *  cover answers 404 (World hillshade is sparse at the low zooms): the parent
     *  tile stands in for it, exactly as MapLibre does on the map. Null when
     *  no ancestor has data either. */
    async function fetchTileGrid(source, z, x, y, signal, decodePixel, scratch) {
        var tileSize = source.tileSize;
        var minzoom = Math.max(0, Math.floor(Number(source.minzoom) || 0));
        var failure = null;
        var floats = source.encoding === 'lerc' || typeof source.loadTile === 'function';
        for (var up = 0; up <= 6 && z - up >= minzoom; up++) {
            var tile = null;
            try {
                tile = floats
                    ? await fetchFloatTile(source, z - up, x >> up, y >> up, signal)
                    : await fetchRgbTile(source, z - up, x >> up, y >> up, signal, decodePixel, scratch);
            } catch (error) {
                if (signal && signal.aborted) throw abortError();
                /* A network or CORS failure at the requested zoom is a real
                 * error (kept, and thrown when nothing stands in); the same
                 * failure on an ancestor only means "no data there either". */
                if (up === 0) failure = error;
                continue;
            }
            if (!tile) continue;
            if (up === 0 && tile.width === tileSize && tile.height === tileSize) return { data: tile.data, filled: false };
            /* An ancestor stands in for the tile (or the source's tiles are
             * not the declared size): what was decoded is resampled onto the
             * tile's own grid. */
            return { data: resampleTile(tile, x, y, up, tileSize), filled: up > 0 };
        }
        if (failure) throw failure;
        return null;
    }
    /** Samples a Web Mercator tile mosaic onto a regular EPSG:3857 grid of
     *  exactly width × height over bbox, bilinearly. A pixel whose four
     *  neighbours include nodata takes the nearest one instead, so holes keep
     *  hard edges rather than bleeding NaN or averaging into the data. */
    function resampleMosaic(mosaic, bbox, width, height) {
        var mw = mosaic.width, mh = mosaic.height;
        var yTop = toMercator(0, mosaic.bbox[3])[1], ySpan = yTop - toMercator(0, mosaic.bbox[1])[1];
        var out = new Float32Array(width * height);
        var oTop = toMercator(0, bbox[3])[1], oSpan = oTop - toMercator(0, bbox[1])[1];
        var colX = new Float32Array(width);
        for (var i = 0; i < width; i++) {
            colX[i] = ((bbox[0] + ((i + 0.5) * (bbox[2] - bbox[0])) / width - mosaic.bbox[0]) / (mosaic.bbox[2] - mosaic.bbox[0])) * mw - 0.5;
        }
        for (var j = 0; j < height; j++) {
            var my = oTop - ((j + 0.5) * oSpan) / height;
            var y = ((yTop - my) / ySpan) * mh - 0.5;
            /* A pixel centre can fall up to half a mosaic pixel outside the
             * outermost samples (when the view's edge is a tile's edge): the
             * two nearest samples are continued in a straight line there. */
            var y0 = Math.max(0, Math.min(mh - 2, Math.floor(y))), y1 = y0 + 1;
            var fy = y - y0;
            for (var x = 0; x < width; x++) {
                var cx = colX[x];
                var x0 = Math.max(0, Math.min(mw - 2, Math.floor(cx))), x1 = x0 + 1;
                var fx = cx - x0;
                var a = mosaic.data[y0 * mw + x0], b = mosaic.data[y0 * mw + x1];
                var c = mosaic.data[y1 * mw + x0], d = mosaic.data[y1 * mw + x1];
                /* Next to a hole (any of the four is NaN) the nearest sample
                 * stands alone, so a hole never bleeds into its neighbours. */
                out[j * width + x] = Number.isNaN(a + b + c + d)
                    ? mosaic.data[(fy < 0.5 ? y0 : y1) * mw + (fx < 0.5 ? x0 : x1)]
                    : (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
            }
        }
        return out;
    }
    /**
     * The elevation of a lon/lat bbox as a float32 grid on the tiles' own Web
     * Mercator grid, exactly `size` pixels, NaN = nodata.
     *
     * @param {{tiles: string[], encoding: 'terrarium'|'mapbox', tileSize: number, maxzoom: number, urlFor?: Function}} source
     * @param {[number, number, number, number]} bbox  [west, south, east, north] in degrees
     * @param {{width: number, height: number}} size
     * @param {number} [zoom]  read at this zoom instead of the smallest one that
     *                         covers `size` pixels (the Tools read the tiles
     *                         that are on screen; a whole-pixel bbox then gives
     *                         the tiles' own values). Clamped to the source.
     * @returns {Promise<{data: Float32Array, width: number, height: number, bbox: number[], zoom: number,
     *                    resolutionLimited: boolean, filled: number, missing: number}>}
     */
    function exportElevation(params) {
        var source = params.source, bbox = params.bbox, signal = params.signal, onProgress = params.onProgress;
        var tileSize = Number(source.tileSize) || 256;
        var maxzoom = Number.isFinite(source.maxzoom) ? source.maxzoom : 20;
        var width = Math.max(1, Math.round(params.size.width)), height = Math.max(1, Math.round(params.size.height));
        var decodeRgb = source.encoding === 'mapbox' ? terrainrgbToElevation : terrariumToElevation;
        /* A pixel that is not fully opaque is nodata (some sources write holes
         * with alpha 0 or 254). */
        var decodePixel = function (r, g, b, a) { return a < 255 ? NaN : decodeRgb(r, g, b); };
        var minzoom = Math.max(0, Math.floor(Number(source.minzoom) || 0));
        var wanted = params.zoom === undefined || params.zoom === null
            ? pickZoom(bbox, width, height, tileSize, maxzoom)
            : Math.floor(params.zoom);
        var zoom = Math.max(minzoom, Math.min(maxzoom, wanted));
        var a = lonLatToTileXY(bbox[0], bbox[3], zoom), b = lonLatToTileXY(bbox[2], bbox[1], zoom);
        var xMin = Math.floor(a[0]), yMin = Math.floor(a[1]);
        var xMax = Math.max(xMin, Math.ceil(b[0]) - 1), yMax = Math.max(yMin, Math.ceil(b[1]) - 1);
        var cols = xMax - xMin + 1, rows = yMax - yMin + 1;
        if (cols * rows > MAX_MOSAIC_TILES) {
            return Promise.reject(new Error('The view is too large for one export (' + cols * rows + ' tiles). Zoom in, or lower the maximum resolution.'));
        }
        var mosaicWidth = cols * tileSize, mosaicHeight = rows * tileSize;
        var mosaic = new Float32Array(mosaicWidth * mosaicHeight);
        var canvas = root.document.createElement('canvas');
        canvas.width = canvas.height = tileSize;
        var scratch = { canvas: canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
        var queue = [];
        for (var ty = yMin; ty <= yMax; ty++) for (var tx = xMin; tx <= xMax; tx++) queue.push([tx, ty]);
        var total = queue.length, done = 0, filled = 0, missing = 0;
        var failed = null;
        var worker = function () {
            if (!queue.length || failed) return Promise.resolve();
            var job = queue.shift();
            return fetchTileGrid(source, zoom, job[0], job[1], signal, decodePixel, scratch).then(function (tile) {
                /* Each tile writes its own block; no overlap. A tile the
                 * source has nowhere is nodata (NaN), never sea level. */
                for (var py = 0; py < tileSize; py++) {
                    var at = (job[1] - yMin) * tileSize * mosaicWidth + py * mosaicWidth + (job[0] - xMin) * tileSize;
                    if (tile) mosaic.set(tile.data.subarray(py * tileSize, (py + 1) * tileSize), at);
                    else mosaic.fill(NaN, at, at + tileSize);
                }
                if (!tile) missing++;
                else if (tile.filled) filled++;
                done++;
                if (onProgress) onProgress(done / total);
                return worker();
            }).catch(function (error) {
                if (!failed) failed = error;
            });
        };
        var workers = [];
        for (var w = 0; w < Math.min(MOSAIC_CONCURRENCY, total); w++) workers.push(worker());
        return Promise.all(workers).then(function () {
            if (failed) throw failed;
            throwIfAborted(signal);
            var nw = tileXYToLonLat(xMin, yMin, zoom), se = tileXYToLonLat(xMax + 1, yMax + 1, zoom);
            var mosaicBbox = [nw[0], se[1], se[0], nw[1]];
            var data = resampleMosaic({ data: mosaic, width: mosaicWidth, height: mosaicHeight, bbox: mosaicBbox }, bbox, width, height);
            throwIfAborted(signal);
            /* The pyramid ran out of zoom before the bbox could be covered at
             * the requested detail. */
            var lonSpan = ((bbox[2] - bbox[0]) / (mosaicBbox[2] - mosaicBbox[0])) * mosaicWidth;
            return {
                data: data, width: width, height: height, bbox: bbox, zoom: zoom,
                resolutionLimited: lonSpan < width * 0.99, filled: filled, missing: missing
            };
        });
    }
    /** The DEM the 3D view drapes (its resolved source, fallback included),
     *  or null when there is none that can be read tile by tile. */
    function demSource() {
        var viewer = root && root.DetectLabMap3D;
        var source = null;
        try {
            if (viewer && typeof viewer.getTerrainSource === 'function') source = viewer.getTerrainSource();
        } catch (e) { source = null; }
        if (!source && root && root.DetectLabLayers && typeof root.DetectLabLayers.terrainSource === 'function') {
            try { source = root.DetectLabLayers.terrainSource(); } catch (e) { source = null; }
        }
        if (!source || source.missingKey || !Array.isArray(source.tiles) || !source.tiles.length) return null;
        if (source.encoding !== 'terrarium' && source.encoding !== 'mapbox') return null;
        return {
            tiles: source.tiles.slice(),
            encoding: source.encoding,
            tileSize: Number(source.tileSize) || 256,
            maxzoom: Number.isFinite(source.maxzoom) ? source.maxzoom : 20,
            attribution: source.attribution || '',
            label: source.label || source.provider || 'DEM'
        };
    }

    /* ── snapshot: shared helpers ────────────────────────────────────────── */

    function canvasToBlob(canvas, type, quality) {
        return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
                if (blob) resolve(blob);
                else reject(new Error('The picture could not be encoded.'));
            }, type, quality);
        });
    }
    function saveBlob(blob, name) {
        var url = URL.createObjectURL(blob);
        var link = root.document.createElement('a');
        link.href = url;
        link.download = name;
        link.rel = 'noopener';
        link.style.display = 'none';
        root.document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    }
    /**
     * Copies the link of the view, then the picture, to the clipboard: two
     * writes, so a clipboard history holds both and a plain paste gives the
     * picture. The link goes first because a picture copied by a browser is
     * re-encoded and loses the link written in the file. Both writes start
     * before anything is awaited: Safari refuses a clipboard write that comes
     * after an await (WebKit bug 222262), so the picture is handed over as a
     * promise the browser waits for.
     */
    function copyToClipboard(blobPromise, link) {
        var clipboard = root.navigator && root.navigator.clipboard;
        if (!clipboard || typeof clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
            return Promise.reject(new Error('This browser cannot copy pictures to the clipboard.'));
        }
        var linkWrite = link ? clipboard.writeText(link).catch(function () {}) : Promise.resolve();
        var picture = Promise.resolve(blobPromise).then(function (blob) {
            if (!blob) throw new Error('The map could not be captured.');
            return blob;
        });
        picture.catch(function () {});
        var write;
        try {
            write = clipboard.write([new ClipboardItem({ 'image/png': picture })]);
        } catch (error) {
            write = picture.then(function (blob) { return clipboard.write([new ClipboardItem({ 'image/png': blob })]); });
        }
        return linkWrite.then(function () { return write; }).then(function () { return true; });
    }
    /** Local date and time to the minute: 2026-12-08-14-30. */
    function exportStamp(d) {
        d = d || new Date();
        var p = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + '-' + p(d.getMinutes());
    }
    function defaultExportName(d) { return 'DetectLab_' + exportStamp(d); }

    function wrapText(ctx, text, maxWidth) {
        var words = String(text).split(' ');
        var lines = [], line = '';
        words.forEach(function (word) {
            var next = line ? line + ' ' + word : word;
            if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; }
            else line = next;
        });
        if (line) lines.push(line);
        return lines.length ? lines : [''];
    }
    function paintOf(value) {
        if (!value || value === 'none' || value === 'transparent' || value === 'rgba(0, 0, 0, 0)') return null;
        if (/^url\(/.test(value)) return null;          /* gradients / patterns are not drawn */
        return value;
    }
    function alphaOf(color) {
        var m = /^rgba?\(([^)]+)\)$/.exec(color || '');
        if (!m) return 1;
        var parts = m[1].split(/[\s,/]+/).filter(Boolean);
        return parts.length > 3 ? Math.max(0, Math.min(1, parseFloat(parts[3]))) : 1;
    }
    function fontOf(cs) {
        return (cs.fontStyle && cs.fontStyle !== 'normal' ? cs.fontStyle + ' ' : '') +
            (cs.fontWeight || '400') + ' ' + (cs.fontSize || '14px') + ' ' + (cs.fontFamily || 'sans-serif');
    }
    function roundedPath(x, y, w, h, radius) {
        var p = new Path2D();
        if (radius > 0 && typeof p.roundRect === 'function') p.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
        else p.rect(x, y, w, h);
        return p;
    }
    /** The data credits a map shows, each once, in reading order. */
    function creditsOf(text) {
        var seen = {}, out = [];
        String(text || '').replace(/<[^>]*>/g, ' ').split(/\s*\|\s*/).forEach(function (part) {
            var t = part.replace(/\s+/g, ' ').trim();
            if (t && !seen[t]) { seen[t] = true; out.push(t); }
        });
        return out.join(' | ');
    }
    /** The credit strip every saved picture carries, bottom right: the
     *  licences of the imagery ask for attribution in the picture, and
     *  DetectLab's own 2D label does not name the sources. */
    function drawCredits(ctx, text, width, height, scale) {
        text = creditsOf(text);
        if (!text) return;
        ctx.save();
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
        var lines = wrapText(ctx, text, Math.max(160, width - 20)).slice(0, 3);
        var lineHeight = 14, padX = 6, padY = 2;
        var boxWidth = Math.max.apply(null, lines.map(function (l) { return ctx.measureText(l).width; })) + padX * 2;
        var boxHeight = lines.length * lineHeight + padY * 2;
        var x = Math.max(4, width - boxWidth - 6), y = Math.max(4, height - boxHeight - 4);
        ctx.fillStyle = 'rgba(255,255,255,0.74)';
        ctx.fill(roundedPath(x, y, boxWidth, boxHeight, 3));
        ctx.fillStyle = 'rgba(0,0,0,0.78)';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        lines.forEach(function (line, i) { ctx.fillText(line, x + padX, y + padY + lineHeight * (i + 0.5)); });
        ctx.restore();
    }
    /** The affine (EPSG:3857 metres per pixel) of a canvas whose pixel
     *  (col, row) is the geographic point `project(col, row)` returns. */
    function affineFromProjector(project, width, height) {
        var p0 = project(0, 0), p1 = project(width, 0), p2 = project(0, height);
        return [p0[0], (p1[0] - p0[0]) / width, (p2[0] - p0[0]) / height, p0[1], (p1[1] - p0[1]) / width, (p2[1] - p0[1]) / height];
    }
    function sameOrigin(url) {
        if (/^(data|blob):/i.test(url)) return true;
        try { return new URL(url, root.location.href).origin === root.location.origin; } catch (e) { return false; }
    }
    function hostOf(url) {
        try { return new URL(url, root.location.href).host || 'this page'; } catch (e) { return 'a tile server'; }
    }
    function fetchBitmap(url) {
        return fetch(url, { mode: 'cors', credentials: 'omit' }).then(function (response) {
            return response.ok ? response.blob() : null;
        }).then(function (blob) {
            return blob ? createImageBitmap(blob) : null;
        }).catch(function () { return null; });
    }
    function isTainted(canvas) {
        try {
            var c2 = canvas.getContext('2d');
            if (c2) c2.getImageData(0, 0, 1, 1);
            return false;
        } catch (e) { return true; }
    }

    /* ── snapshot: the 2D map ────────────────────────────────────────────── */
    /* Leaflet draws the 2D map as DOM: tile <img>s, per-tile <canvas>es (the
     * visualization overlays), SVG paths, HTML markers. The picture is
     * composed by walking the map pane in paint order and drawing each
     * element where it is. A tile server that does not allow cross-origin
     * reads cannot be drawn into a canvas at all: those tiles are fetched
     * again with CORS, and when that fails too the picture says what is
     * missing instead of silently dropping it.
     *
     * The map pane may be turned (js/map-rotate.js): every element is then
     * placed in un-rotated container coordinates and the canvas itself
     * carries the rotation, so the picture is the turned view. */

    function waitForLeaflet(map, timeout) {
        return new Promise(function (resolve) {
            var started = Date.now();
            var pane = map.getPane('mapPane');
            var poll = function () {
                var busy = false;
                map.eachLayer(function (layer) {
                    if (busy || !layer || typeof layer._noTilesToLoad !== 'function') return;
                    try { if (!layer._noTilesToLoad()) busy = true; } catch (e) { /* not on the map */ }
                });
                if (!busy && pane) {
                    var imgs = pane.querySelectorAll('img');
                    for (var i = 0; i < imgs.length; i++) if (!imgs[i].complete) { busy = true; break; }
                }
                if (!busy || Date.now() - started > timeout) { resolve(!busy); return; }
                setTimeout(poll, 120);
            };
            if (map._animatingZoom) map.once('zoomend', function () { setTimeout(poll, 0); });
            else poll();
        });
    }

    function captureLeaflet(map, options) {
        var doc = root.document;
        return waitForLeaflet(map, options.timeout || 4000).then(function (settled) {
            var container = map.getContainer();
            var cRect = container.getBoundingClientRect();
            var size = map.getSize();
            var scale = options.scale > 0 ? options.scale : root.devicePixelRatio || 1;
            var bearing = (typeof map.getBearing === 'function' && map.getBearing()) || 0;
            var rad = bearing * DEG, cos = Math.cos(rad), sin = Math.sin(rad);
            var px = size.x / 2, py = size.y / 2;
            var W = cRect.width, H = cRect.height;
            var canvas = doc.createElement('canvas');
            canvas.width = Math.max(1, Math.round(W * scale));
            canvas.height = Math.max(1, Math.round(H * scale));
            var ctx = canvas.getContext('2d');
            var background = root.getComputedStyle(container).backgroundColor;
            ctx.fillStyle = paintOf(background) || '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            /* un-rotated container coordinates → canvas pixels */
            var LOCAL = [scale * cos, scale * sin, -scale * sin, scale * cos,
                scale * (px - cos * px + sin * py), scale * (py - sin * px - cos * py)];
            /* screen → un-rotated container coordinates */
            var UNROT = [cos, -sin, sin, cos,
                -cos * (cRect.left + px) - sin * (cRect.top + py) + px,
                sin * (cRect.left + px) - cos * (cRect.top + py) + py];
            var useLocal = function () { ctx.setTransform(LOCAL[0], LOCAL[1], LOCAL[2], LOCAL[3], LOCAL[4], LOCAL[5]); };
            var toLocal = function (sx, sy) {
                var x = sx - cRect.left - px, y = sy - cRect.top - py;
                return [x * cos + y * sin + px, -x * sin + y * cos + py];
            };
            /* An element's box in un-rotated coordinates. A turned element's
             * bounding rect is its axis-aligned hull, so its centre is taken
             * from there and its size from the layout. */
            var rectOf = function (el) {
                var r = el.getBoundingClientRect();
                if (!(r.width > 0) && !(r.height > 0)) return null;
                if (!bearing) return { x: r.left - cRect.left, y: r.top - cRect.top, w: r.width, h: r.height };
                var c = toLocal(r.left + r.width / 2, r.top + r.height / 2);
                var w = el.offsetWidth || r.width, h = el.offsetHeight || r.height;
                return { x: c[0] - w / 2, y: c[1] - h / 2, w: w, h: h };
            };
            var onCanvas = function (r) { return !!r && r.x < W && r.y < H && r.x + r.w > 0 && r.y + r.h > 0; };

            var skipped = {};
            var noteSkipped = function (key) { skipped[key] = (skipped[key] || 0) + 1; };
            var pending = new Map();
            var slots = 0, waiting = [];
            var withSlot = function (job) {
                return new Promise(function (resolve) {
                    var run = function () {
                        slots++;
                        job().then(resolve, function () { resolve(null); }).then(function () {
                            slots--;
                            if (waiting.length) waiting.shift()();
                        });
                    };
                    if (slots < 8) run(); else waiting.push(run);
                });
            };
            var startFetch = function (src) {
                if (!pending.has(src)) {
                    pending.set(src, withSlot(function () { return fetchBitmap(src); }).then(function (bmp) {
                        if (!bmp) noteSkipped(hostOf(src));
                        return bmp;
                    }));
                }
                return pending.get(src);
            };
            var srcOf = function (el) {
                return el.currentSrc || el.getAttribute('src') || el.getAttribute('href') || el.getAttributeNS(XLINK, 'href') || '';
            };
            var readable = function (el, src) {
                if (el.tagName.toLowerCase() === 'img' && !(el.complete && el.naturalWidth > 0)) return false;
                return (el.crossOrigin != null && el.crossOrigin !== '') || sameOrigin(src);
            };

            var paint = function (source, r, alpha, blend, filter) {
                ctx.save();
                useLocal();
                ctx.globalAlpha = alpha;
                ctx.globalCompositeOperation = blend;
                if (filter) { try { ctx.filter = filter; } catch (e) { /* unsupported */ } }
                try { ctx.drawImage(source, r.x, r.y, r.w, r.h); } catch (e) { /* not decodable yet */ }
                ctx.restore();
            };
            var drawMedia = function (el, cs, r, alpha, blend) {
                if (!onCanvas(r)) return Promise.resolve();
                var tag = el.tagName.toLowerCase();
                var filter = cs.filter && cs.filter !== 'none' ? cs.filter : '';
                if (tag === 'canvas') {
                    if (!el.width || !el.height) return Promise.resolve();
                    if (isTainted(el)) { noteSkipped('canvas'); return Promise.resolve(); }
                    paint(el, r, alpha, blend, filter);
                    return Promise.resolve();
                }
                if (tag === 'video') { paint(el, r, alpha, blend, filter); return Promise.resolve(); }
                var src = srcOf(el);
                if (!src) return Promise.resolve();
                if (readable(el, src)) { paint(el, r, alpha, blend, filter); return Promise.resolve(); }
                return startFetch(src).then(function (bmp) { if (bmp) paint(bmp, r, alpha, blend, filter); });
            };

            var svgBase = new DOMMatrix(LOCAL).multiply(new DOMMatrix(UNROT));
            var drawShape = function (shape, alpha, blend, base) {
                var cs = root.getComputedStyle(shape);
                if (cs.display === 'none' || cs.visibility === 'hidden') return Promise.resolve();
                var tag = shape.tagName.toLowerCase();
                if (tag === 'use') {
                    var ref = srcOf(shape);
                    var target = ref && ref.charAt(0) === '#' ? doc.getElementById(ref.slice(1)) : null;
                    if (!target || target === shape) return Promise.resolve();
                    return drawShape(target, alpha, blend, base.translate(parseFloat(shape.getAttribute('x')) || 0, parseFloat(shape.getAttribute('y')) || 0));
                }
                var m = shape.getScreenCTM();
                if (!m) return Promise.resolve();
                var matrix = base.multiply(m);
                var num = function (name, fallback) {
                    var v = parseFloat(shape.getAttribute(name));
                    return Number.isFinite(v) ? v : fallback;
                };
                var path = null;
                if (tag === 'path') {
                    var d = shape.getAttribute('d');
                    if (!d) return Promise.resolve();
                    path = new Path2D(d);
                } else if (tag === 'circle') {
                    if (!(num('r', 0) > 0)) return Promise.resolve();
                    path = new Path2D();
                    path.arc(num('cx', 0), num('cy', 0), num('r', 0), 0, Math.PI * 2);
                } else if (tag === 'ellipse') {
                    if (!(num('rx', 0) > 0) || !(num('ry', 0) > 0)) return Promise.resolve();
                    path = new Path2D();
                    path.ellipse(num('cx', 0), num('cy', 0), num('rx', 0), num('ry', 0), 0, 0, Math.PI * 2);
                } else if (tag === 'rect') {
                    if (!(num('width', 0) > 0) || !(num('height', 0) > 0)) return Promise.resolve();
                    path = roundedPath(num('x', 0), num('y', 0), num('width', 0), num('height', 0), num('rx', 0));
                } else if (tag === 'line') {
                    path = new Path2D();
                    path.moveTo(num('x1', 0), num('y1', 0));
                    path.lineTo(num('x2', 0), num('y2', 0));
                } else if (tag === 'polyline' || tag === 'polygon') {
                    var pts = (shape.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
                    if (pts.length < 4) return Promise.resolve();
                    path = new Path2D();
                    path.moveTo(pts[0], pts[1]);
                    for (var k = 2; k + 1 < pts.length; k += 2) path.lineTo(pts[k], pts[k + 1]);
                    if (tag === 'polygon') path.closePath();
                } else if (tag === 'text') {
                    var label = (shape.textContent || '').trim();
                    var ink = paintOf(cs.fill);
                    if (!label || !ink) return Promise.resolve();
                    ctx.save();
                    ctx.setTransform(matrix);
                    ctx.globalAlpha = alpha * alphaOf(ink);
                    ctx.globalCompositeOperation = blend;
                    ctx.fillStyle = ink;
                    ctx.font = fontOf(cs);
                    ctx.textBaseline = 'middle';
                    ctx.textAlign = { start: 'left', middle: 'center', end: 'right' }[cs.textAnchor] || 'left';
                    ctx.fillText(label, num('x', 0), num('y', 0));
                    ctx.restore();
                    return Promise.resolve();
                } else if (tag === 'image') {
                    var href = srcOf(shape);
                    var box = { x: num('x', 0), y: num('y', 0), w: num('width', 0), h: num('height', 0) };
                    if (!href || !(box.w > 0) || !(box.h > 0)) return Promise.resolve();
                    var put = function (source) {
                        ctx.save();
                        ctx.setTransform(matrix);
                        ctx.globalAlpha = alpha;
                        ctx.globalCompositeOperation = blend;
                        try { ctx.drawImage(source, box.x, box.y, box.w, box.h); } catch (e) { /* not decodable */ }
                        ctx.restore();
                    };
                    if (sameOrigin(href)) { put(shape); return Promise.resolve(); }
                    return startFetch(href).then(function (bmp) { if (bmp) put(bmp); });
                } else return Promise.resolve();

                ctx.save();
                ctx.setTransform(matrix);
                ctx.globalCompositeOperation = blend;
                var fill = paintOf(cs.fill);
                if (fill) {
                    ctx.globalAlpha = alpha * alphaOf(fill) * (parseFloat(cs.fillOpacity) || 0);
                    ctx.fillStyle = fill;
                    ctx.fill(path, cs.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
                }
                var stroke = paintOf(cs.stroke), width = parseFloat(cs.strokeWidth) || 0;
                if (stroke && width > 0) {
                    ctx.globalAlpha = alpha * alphaOf(stroke) * (parseFloat(cs.strokeOpacity) || 0);
                    ctx.strokeStyle = stroke;
                    ctx.lineWidth = width;
                    ctx.lineCap = cs.strokeLinecap || 'butt';
                    ctx.lineJoin = cs.strokeLinejoin || 'miter';
                    if (cs.strokeDasharray && cs.strokeDasharray !== 'none') {
                        ctx.setLineDash(cs.strokeDasharray.split(/[\s,]+/).map(Number).filter(Number.isFinite));
                    }
                    ctx.stroke(path);
                }
                ctx.restore();
                return Promise.resolve();
            };
            var drawSvg = function (svg, alpha, blend) {
                var shapes = svg.querySelectorAll('path,circle,rect,ellipse,line,polyline,polygon,text,image,use');
                var chain = Promise.resolve();
                Array.prototype.forEach.call(shapes, function (shape) {
                    chain = chain.then(function () { return drawShape(shape, alpha, blend, svgBase); });
                });
                return chain;
            };

            var drawBox = function (cs, r, alpha, blend) {
                var fill = paintOf(cs.backgroundColor);
                var sides = ['Top', 'Right', 'Bottom', 'Left'];
                var widths = sides.map(function (s) { return parseFloat(cs['border' + s + 'Width']) || 0; });
                var border = paintOf(cs.borderTopColor);
                var stroked = !!border && widths.some(function (w, i) { return w > 0 && cs['border' + sides[i] + 'Style'] !== 'none'; });
                if (!fill && !stroked) return;
                ctx.save();
                useLocal();
                ctx.globalCompositeOperation = blend;
                var path = roundedPath(r.x, r.y, r.w, r.h, parseFloat(cs.borderTopLeftRadius) || 0);
                if (fill) { ctx.globalAlpha = alpha * alphaOf(fill); ctx.fillStyle = fill; ctx.fill(path); }
                if (stroked) {
                    ctx.globalAlpha = alpha * alphaOf(border);
                    ctx.strokeStyle = border;
                    ctx.lineWidth = Math.max.apply(null, widths);
                    ctx.stroke(path);
                }
                ctx.restore();
            };
            var drawText = function (node, cs, alpha, blend) {
                var text = node.nodeValue.replace(/\s+/g, ' ').trim();
                if (!text) return;
                if (cs.textTransform === 'uppercase') text = text.toUpperCase();
                else if (cs.textTransform === 'lowercase') text = text.toLowerCase();
                else if (cs.textTransform === 'capitalize') text = text.replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); });
                var range = doc.createRange();
                range.selectNodeContents(node);
                var rects = range.getClientRects();
                if (!rects.length) return;
                var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
                for (var i = 0; i < rects.length; i++) {
                    left = Math.min(left, rects[i].left); top = Math.min(top, rects[i].top);
                    right = Math.max(right, rects[i].right); bottom = Math.max(bottom, rects[i].bottom);
                }
                var fontSize = parseFloat(cs.fontSize) || 14;
                var lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.2;
                var c = toLocal((left + right) / 2, (top + bottom) / 2);
                var boxW = right - left, boxH = bottom - top;
                if (bearing) {
                    /* The hull of turned text is wider than the text: take the
                     * text's own width back out of it. */
                    var ac = Math.abs(cos), as = Math.abs(sin);
                    if (ac >= as) boxW = Math.max(1, (boxW - lineHeight * as) / ac);
                    else boxW = Math.max(1, (boxH - lineHeight * ac) / as);
                    boxH = Math.min(boxH, lineHeight * rects.length + 2);
                }
                var ink = paintOf(cs.color);
                if (!ink) return;
                ctx.save();
                useLocal();
                ctx.globalCompositeOperation = blend;
                ctx.globalAlpha = alpha * alphaOf(ink);
                ctx.fillStyle = ink;
                ctx.font = fontOf(cs);
                ctx.textBaseline = 'middle';
                var rtl = cs.direction === 'rtl';
                ctx.textAlign = rtl ? 'right' : 'left';
                var lines = wrapText(ctx, text, boxW);
                var x = rtl ? c[0] + boxW / 2 : c[0] - boxW / 2;
                var y = c[1] - (lines.length * lineHeight) / 2 + lineHeight / 2;
                lines.forEach(function (line, n) { ctx.fillText(line, x, y + n * lineHeight); });
                if ((cs.textDecorationLine || '').indexOf('underline') !== -1) {
                    ctx.fillRect(x, y + (lines.length - 0.5) * lineHeight + 1, boxW, Math.max(1, fontSize / 14));
                }
                ctx.restore();
            };
            /* An icon font draws its glyph from a pseudo-element (Font Awesome
             * `content: "\f002"`): the character, at the element's own box. */
            var drawPseudo = function (el, cs, which, alpha, blend) {
                var ps;
                try { ps = root.getComputedStyle(el, which); } catch (e) { return; }
                var content = ps.content;
                if (!/^"[^"]*"$/.test(content || '')) return;
                var glyph = content.replace(/^"|"$/g, '').replace(/\\([0-9a-fA-F]{1,6})\s?/g, function (_, hex) {
                    return String.fromCodePoint(parseInt(hex, 16));
                }).replace(/\\(.)/g, '$1');
                if (!glyph) return;
                var r = rectOf(el);
                if (!onCanvas(r)) return;
                var ink = paintOf(ps.color) || paintOf(cs.color);
                if (!ink) return;
                ctx.save();
                useLocal();
                ctx.globalCompositeOperation = blend;
                ctx.globalAlpha = alpha * alphaOf(ink);
                ctx.fillStyle = ink;
                ctx.font = fontOf(ps);
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                ctx.fillText(glyph, r.x, r.y + r.h / 2);
                ctx.restore();
            };
            var zIndexOf = function (el) {
                var cs = root.getComputedStyle(el);
                return cs.position !== 'static' && cs.zIndex !== 'auto' ? parseInt(cs.zIndex, 10) || 0 : 0;
            };
            /* Paint order: DOM order, with positioned z-indexed siblings lifted
             * above the rest (Leaflet's panes, the layer stacks inside them). */
            var paintOrder = function (el) {
                var kids = Array.prototype.slice.call(el.children);
                if (kids.length > 1) {
                    var z = new Map();
                    kids.forEach(function (kid) { z.set(kid, zIndexOf(kid)); });
                    kids = kids.map(function (kid, i) { return [kid, i, z.get(kid)]; })
                        .sort(function (p, q) { return p[2] - q[2] || p[1] - q[1]; })
                        .map(function (entry) { return entry[0]; });
                }
                return kids;
            };
            var walk = function (el, alpha, blend) {
                var cs = root.getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') return Promise.resolve();
                var opacity = parseFloat(cs.opacity);
                var a = alpha * (Number.isFinite(opacity) ? opacity : 1);
                if (!(a > 0)) return Promise.resolve();
                /* A blended pane blends everything in it; its tiles do not
                 * overlap, so blending each tile on its own is the same. */
                var op = cs.mixBlendMode && cs.mixBlendMode !== 'normal' ? cs.mixBlendMode : blend;
                var tag = el.tagName.toLowerCase();
                var r = rectOf(el);
                if (tag === 'img' || tag === 'canvas' || tag === 'video') return drawMedia(el, cs, r, a, op);
                if (tag === 'svg') return drawSvg(el, a, op);
                if (onCanvas(r)) {
                    drawBox(cs, r, a, op);
                    drawPseudo(el, cs, '::before', a, op);
                    for (var node = el.firstChild; node; node = node.nextSibling) {
                        if (node.nodeType === 3) drawText(node, cs, a, op);
                    }
                }
                var chain = Promise.resolve();
                paintOrder(el).forEach(function (kid) {
                    chain = chain.then(function () { return walk(kid, a, op); });
                });
                return chain.then(function () {
                    if (onCanvas(r)) drawPseudo(el, cs, '::after', a, op);
                });
            };

            var pane = map.getPane('mapPane') || container;
            /* Start the cross-origin fetches first, in parallel, so the walk
             * itself never waits on the network one tile at a time. */
            Array.prototype.forEach.call(pane.querySelectorAll('img, image'), function (el) {
                var src = srcOf(el);
                if (src && !readable(el, src) && onCanvas(rectOf(el))) startFetch(src);
            });
            return walk(pane, 1, 'source-over').then(function () {
                return Promise.all(Array.from(pending.values()));
            }).then(function () {
                var control = container.querySelector('.leaflet-control-attribution');
                var credits = control ? control.textContent : '';
                if (!creditsOf(credits)) {
                    var parts = [];
                    map.eachLayer(function (layer) {
                        var attribution = layer && layer.options && layer.options.attribution;
                        if (attribution) parts.push(typeof attribution === 'string' ? attribution : attribution.value || '');
                    });
                    credits = parts.join(' | ');
                }
                drawCredits(ctx, credits, W, H, scale);
                /* What the picture could not show, as facts for the caller to
                 * word: a cross-origin server cannot be drawn into a canvas. */
                var notes = [];
                Object.keys(skipped).forEach(function (key) {
                    notes.push(key === 'canvas' ? { kind: 'canvas', count: skipped[key] } : { kind: 'images', host: key, count: skipped[key] });
                });
                if (!settled) notes.push({ kind: 'loading' });
                return {
                    canvas: canvas,
                    width: canvas.width,
                    height: canvas.height,
                    mercAffine: affineFromProjector(function (cx, cy) {
                        var ll = map.containerPointToLatLng([cx / scale, cy / scale]);
                        return toMercator(ll.lng, ll.lat);
                    }, canvas.width, canvas.height),
                    notes: notes,
                    credits: creditsOf(credits),
                    view: '2d'
                };
            });
        });
    }

    /* ── snapshot: the 3D view ───────────────────────────────────────────── */

    function waitForMapLibre(map, timeout) {
        return new Promise(function (resolve) {
            var timer = setTimeout(done, timeout);
            function done() {
                clearTimeout(timer);
                if (typeof map.off === 'function') map.off('idle', done);
                resolve();
            }
            try {
                if (map.loaded() && (typeof map.areTilesLoaded !== 'function' || map.areTilesLoaded())) { done(); return; }
            } catch (e) { /* keep waiting */ }
            map.on('idle', done);
        });
    }
    function captureMapLibre(map, options) {
        var doc = root.document;
        return waitForMapLibre(map, options.timeout || 4000).then(function () {
            var source = map.getCanvas();
            /* The drawing buffer is only readable inside the frame that drew
             * it (preserveDrawingBuffer is off): read it in the render event. */
            return new Promise(function (resolve, reject) {
                var timer = setTimeout(function () {
                    map.off('render', onRender);
                    reject(new Error('The 3D view did not draw a frame that could be captured.'));
                }, 4000);
                function onRender() {
                    clearTimeout(timer);
                    map.off('render', onRender);
                    resolve();
                }
                map.on('render', onRender);
                map.triggerRepaint();
            }).then(function () {
                var canvas = doc.createElement('canvas');
                canvas.width = source.width;
                canvas.height = source.height;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(source, 0, 0);
                var cRect = source.getBoundingClientRect();
                var k = cRect.width ? canvas.width / cRect.width : 1;
                /* The scale bar is on screen in 3D, so it belongs in the picture. */
                var bar = map.getContainer().querySelector('.maplibregl-ctrl-scale');
                if (bar) {
                    var b = bar.getBoundingClientRect();
                    var label = (bar.textContent || '').trim();
                    if (b.width > 1 && label) {
                        var x = (b.left - cRect.left) * k, y = (b.top - cRect.top) * k, w = b.width * k, h = b.height * k;
                        var unit = Math.max(1, Math.round(h * 0.08));
                        ctx.save();
                        ctx.fillStyle = 'rgba(255,255,255,0.74)';
                        ctx.fillRect(x, y, w, h);
                        ctx.strokeStyle = '#333';
                        ctx.lineWidth = unit;
                        ctx.strokeRect(x + unit / 2, y + unit / 2, w - unit, h - unit);
                        ctx.fillStyle = '#333';
                        ctx.font = Math.round(h * 0.62) + 'px system-ui, sans-serif';
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(label, x + w / 2, y + h / 2);
                        ctx.restore();
                    }
                }
                var creditsEl = doc.getElementById('map3d-sources');
                var credits = creditsEl ? creditsEl.textContent.replace(/^\s*(Surse|Sources)\s*:\s*/i, '') : '';
                /* The on-map line is a one-line summary when a source's full
                 * credits are long (the LiDAR archive lists 151 datasets);
                 * MapLibre's control holds every source's complete text, so
                 * the picture gets whichever says more. */
                var inner = map.getContainer().querySelector('.maplibregl-ctrl-attrib-inner');
                var full = inner ? inner.textContent : '';
                if (!creditsOf(credits) || creditsOf(full).length > creditsOf(credits).length) credits = full;
                drawCredits(ctx, credits, canvas.width / k, canvas.height / k, k);
                /* A tilted view is a perspective picture, not a map
                 * projection: no affine can georeference it. */
                var tilted = (map.getPitch() || 0) > 0.5;
                return {
                    canvas: canvas,
                    width: canvas.width,
                    height: canvas.height,
                    mercAffine: tilted ? null : affineFromProjector(function (cx, cy) {
                        var ll = map.unproject([cx / k, cy / k]);
                        return toMercator(ll.lng, ll.lat);
                    }, canvas.width, canvas.height),
                    notes: [],
                    credits: creditsOf(credits),
                    view: '3d'
                };
            });
        });
    }

    /**
     * The map as it is on screen.
     * @returns {Promise<{canvas: HTMLCanvasElement, width: number, height: number,
     *   mercAffine: number[]|null, notes: {kind: 'images'|'canvas'|'loading', host?: string, count?: number}[],
     *   credits: string, view: '2d'|'3d'}>}
     *   `mercAffine` is the EPSG:3857 affine of the pixels, or null when the
     *   view cannot be georeferenced (a tilted 3D view). `notes` says what the
     *   picture could not include.
     */
    function captureView(options) {
        options = options || {};
        if (!root || !root.document) return Promise.reject(new Error('captureView needs a browser.'));
        var viewer = root.DetectLabMap3D;
        var map3d = null;
        try { if (viewer && viewer.isOpen && viewer.isOpen()) map3d = viewer.getMap(); } catch (e) { map3d = null; }
        if (map3d && typeof map3d.getCanvas === 'function') return captureMapLibre(map3d, options);
        if (!root._dlMap) return Promise.reject(new Error('There is no map to capture.'));
        return captureLeaflet(root._dlMap, options);
    }

    /** The view's footprint for the elevation export: the lon/lat bbox of the
     *  four screen corners and the view's size in CSS pixels. `tilted` is set
     *  when the footprint is not a rectangle on the ground — a pitched 3D view
     *  (`reason: 'pitch'`, a trapezoid) or a turned 2D map (`reason:
     *  'bearing'`, a rotated rectangle whose bbox would add ground the view
     *  never shows). There is no honest bbox to export until the view is flat. */
    function viewFootprint() {
        var viewer = root && root.DetectLabMap3D;
        var map3d = null;
        try { if (viewer && viewer.isOpen && viewer.isOpen()) map3d = viewer.getMap(); } catch (e) { map3d = null; }
        var bounds, width, height;
        if (map3d) {
            if ((map3d.getPitch() || 0) > 0.5) return { tilted: true, reason: 'pitch' };
            bounds = map3d.getBounds();
            var canvas = map3d.getCanvas();
            width = canvas.clientWidth || canvas.width;
            height = canvas.clientHeight || canvas.height;
        } else if (root && root._dlMap) {
            var map = root._dlMap;
            if (typeof map.getBearing === 'function' && Math.abs(map.getBearing() || 0) >= 0.5) {
                return { tilted: true, reason: 'bearing' };
            }
            bounds = map.getBounds();
            var size = map.getSize();
            width = size.x;
            height = size.y;
        } else return null;
        var bbox = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
        var clamped = false;
        if (bbox[0] < -180 || bbox[2] > 180) {
            bbox[0] = Math.max(-180, bbox[0]);
            bbox[2] = Math.min(180, bbox[2]);
            clamped = true;
        }
        if (bbox[1] < -MAX_LAT || bbox[3] > MAX_LAT) {
            bbox[1] = Math.max(-MAX_LAT, bbox[1]);
            bbox[3] = Math.min(MAX_LAT, bbox[3]);
            clamped = true;
        }
        if (!(bbox[2] > bbox[0]) || !(bbox[3] > bbox[1]) || !(width > 0) || !(height > 0)) return null;
        return { bbox: bbox, width: width, height: height, clamped: clamped, tilted: false };
    }

    /* ── every layer: catalogue, routes, exports ───────────────────────────
     * DetectLab draws its layers in four places, and the export covers all
     * four, so a layer added to any of them shows up here with no edit:
     *   • the live 2D map, read through the mirror (js/map3d-mirror.js) —
     *     runtime layers, canvas tiles, vectors, markers, clusters, heatmaps
     *     and image overlays the registry never describes;
     *   • the shared registry (js/layer-registry.js) — every service, whether
     *     it is on the map or not;
     *   • the elevation sources of the sheet (js/terrain-tiles.js) and of the
     *     3D terrain (TERRAIN_PROVIDERS);
     *   • the Global Heritage overlay (js/heritage-global.js), a MapLibre map
     *     of its own that Leaflet never sees.
     * A route says HOW an entry is read: through the live layer (the layer
     * builds its own tile URL, or draws its own tile), through the registry
     * (its tile template, its per-tile builder, its bbox query, its GeoJSON
     * file), or through an elevation source. An entry with no route says why
     * (coverageProblems() lists the kinds and encodings nothing can read). */

    var relayDenied = {};     /* hosts the tile relay does not carry */

    function registry() { return (root && root.DetectLabLayers) || null; }
    function mirror() { return (root && root.DetectLabMirror) || null; }
    function pageUrl() { return (root && root.location && root.location.href) || ''; }
    function pageLang() {
        try {
            if (typeof root._currentLang === 'function') {
                var value = root._currentLang();
                if (typeof value === 'string' && value) return value.slice(0, 2).toLowerCase();
            }
        } catch (e) { /* fall through */ }
        try {
            var doc = root.document;
            if (doc && doc.documentElement && doc.documentElement.lang) return String(doc.documentElement.lang).slice(0, 2).toLowerCase();
        } catch (e) { /* fall through */ }
        return 'en';
    }
    function titleOf(def, lang) {
        if (!def) return '';
        if (typeof def.title === 'string') return def.title;
        return (def.title && (def.title[lang] || def.title.en || def.title.ro)) || def.id || '';
    }
    function plainText(value) {
        return String(value || '')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&copy;/g, '©').replace(/&amp;/g, '&').replace(/&mdash;/g, '—').replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ').trim();
    }
    function textBlob(text) { return new Blob([text], { type: 'text/plain' }); }
    /** A file name stem: ASCII letters, digits and dashes only. */
    function slug(text) {
        var value = String(text || '');
        if (value.normalize) value = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
        value = value.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
        return (value || 'layer').slice(0, 80);
    }

    /* ── transport: the 3D view's rule, for one tile ─────────────────────── */

    function proxyBase() {
        var reg = registry();
        if (!reg || typeof reg.config !== 'function') return '';
        try {
            var proxy = (reg.config() || {}).proxy;
            return proxy && proxy.enabled !== false && proxy.base ? String(proxy.base) : '';
        } catch (e) { return ''; }
    }
    function hostPolicy(host) {
        var reg = registry();
        if (!reg || typeof reg.hostPolicy !== 'function') return 'unknown';
        try { return (reg.hostPolicy() || {})[host] || 'unknown'; } catch (e) { return 'unknown'; }
    }
    function hostOfUrl(url) {
        var match = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''));
        return match ? match[1].toLowerCase() : '';
    }
    /**
     * The bytes behind a URL: straight from the service when its host allows a
     * cross-origin read, through the same-origin relay
     * (`/api/map3d/tile?u=…`, host allow-listed) when it does not — the rule
     * js/map3d-terrain.js follows for its own tiles.
     *
     * Nothing is remembered about a host except a relay's refusal: one host
     * can serve tiles that allow a cross-origin read and pictures that do
     * not, so each request is decided on its own.
     *
     * Resolves `{ data }`, or `{ missing: true }` for a tile the service does
     * not have (404, or the proxy's blank).
     */
    async function fetchBytes(url, signal, opts) {
        opts = opts || {};
        var base = proxyBase();
        var host = hostOfUrl(url);
        var policy = host ? hostPolicy(host) : 'never';
        var relay = base && host && !relayDenied[host]
            ? base + (base.indexOf('?') === -1 ? '?' : '&') + 'u=' + encodeURIComponent(url)
            : '';
        var useProxy = !!relay && (opts.preferProxy === true || policy === 'always');
        var init = { mode: 'cors', credentials: 'omit', signal: signal };
        var response;
        try {
            response = await fetch(useProxy ? relay : url, init);
        } catch (error) {
            if (signal && signal.aborted) throw abortError();
            if (useProxy || !relay || policy === 'never') throw error;
            /* A host that sends no CORS header fails exactly like this. */
            response = await fetch(relay, init);
        }
        if (response.status === 403 && useProxy) {
            /* The relay only carries hosts on its allow-list; the service
             * itself may still answer a direct request. */
            relayDenied[host] = true;
            try { response = await fetch(url, init); } catch (error) {
                if (signal && signal.aborted) throw abortError();
                throw new Error('The tile proxy refused ' + host + ' and the service did not answer directly.');
            }
        }
        if (response.status === 404) return { missing: true };
        if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
        if (response.headers && response.headers.get('X-Map3D-Tile') === 'blank') return { missing: true };
        return { data: await response.arrayBuffer() };
    }

    function imageTypeOf(bytes) {
        var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes);
        if (b.length > 3 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
        if (b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
        if (b.length > 11 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
            b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
        if (b.length > 3 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
        return 'image/png';
    }
    async function decodeBitmap(bytes) {
        var blob = new Blob([bytes], { type: imageTypeOf(bytes) });
        try {
            return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        } catch (e) {
            return await createImageBitmap(blob);
        }
    }

    /* ── a layer's tiles, mosaicked onto the view ────────────────────────── */

    /** The tiles that cover a lon/lat bbox at a zoom, inside the world. */
    function tileRange(bbox, zoom) {
        var a = lonLatToTileXY(bbox[0], bbox[3], zoom), b = lonLatToTileXY(bbox[2], bbox[1], zoom);
        var n = Math.pow(2, zoom);
        var xMin = Math.max(0, Math.floor(a[0])), yMin = Math.max(0, Math.floor(a[1]));
        var xMax = Math.min(n - 1, Math.max(xMin, Math.ceil(b[0]) - 1));
        var yMax = Math.min(n - 1, Math.max(yMin, Math.ceil(b[1]) - 1));
        return { xMin: xMin, yMin: yMin, xMax: xMax, yMax: yMax, cols: xMax - xMin + 1, rows: yMax - yMin + 1 };
    }
    /** Does a tile touch a [west, south, east, north] box? */
    function tileTouches(z, x, y, box) {
        var nw = tileXYToLonLat(x, y, z), se = tileXYToLonLat(x + 1, y + 1, z);
        return nw[0] < box[2] && se[0] > box[0] && nw[1] > box[1] && se[1] < box[3];
    }
    /**
     * A raster layer over a lon/lat bbox as one picture on the tiles' own Web
     * Mercator grid, exactly `size` pixels.
     *
     * @param {{tile: Function, ancestors?: boolean, tileSize: number, minzoom?: number, maxzoom?: number,
     *          bounds?: number[]|null, bbox: number[], size: {width: number, height: number}, signal?: AbortSignal,
     *          onProgress?: Function, maxMosaicPixels?: number, background?: string}} params
     *   `tile(z, x, y, signal)` resolves `{ data }` (image bytes) or null when
     *   the service has no such tile, and throws when it cannot be read at
     *   all. With `ancestors`, a tile the service lacks is stood in for by its
     *   parent, exactly as MapLibre does on the map.
     * @returns {Promise<{canvas: HTMLCanvasElement, width: number, height: number, bbox: number[], zoom: number,
     *                    tiles: number, missing: number, filled: number, outside: number, resolutionLimited: boolean}>}
     */
    async function exportRaster(params) {
        var bbox = params.bbox, signal = params.signal;
        var tileSize = Math.max(1, Math.round(Number(params.tileSize) || 256));
        var minzoom = Math.max(0, Math.floor(Number(params.minzoom) || 0));
        var maxzoom = Number.isFinite(Number(params.maxzoom)) ? Math.max(minzoom, Math.floor(Number(params.maxzoom))) : 22;
        var width = Math.max(1, Math.round(params.size.width)), height = Math.max(1, Math.round(params.size.height));
        var cap = params.maxMosaicPixels > 0 ? params.maxMosaicPixels : MAX_MOSAIC_TILES * tileSize * tileSize;
        var bounds = params.bounds || null;
        var zoom = Math.min(maxzoom, Math.max(minzoom, pickZoom(bbox, width, height, tileSize, maxzoom)));
        var range = tileRange(bbox, zoom);
        /* Whole tiles: a mosaic past the cap drops a zoom level rather than
         * asking for a canvas no phone will allocate. */
        while (zoom > minzoom && (range.cols * range.rows > MAX_MOSAIC_TILES || range.cols * range.rows * tileSize * tileSize > cap)) {
            zoom -= 1;
            range = tileRange(bbox, zoom);
        }
        if (range.cols * range.rows > MAX_MOSAIC_TILES) {
            throw new Error('The view is too large for one export (' + (range.cols * range.rows) + ' tiles). Zoom in, or lower the maximum resolution.');
        }
        var doc = root.document;
        var mosaic = doc.createElement('canvas');
        mosaic.width = range.cols * tileSize;
        mosaic.height = range.rows * tileSize;
        var mctx = mosaic.getContext('2d');
        var queue = [];
        for (var ty = range.yMin; ty <= range.yMax; ty++) for (var tx = range.xMin; tx <= range.xMax; tx++) queue.push([tx, ty]);
        var total = queue.length, done = 0, missing = 0, filled = 0, outside = 0, failed = null;

        var draw = function (bitmap, tx, ty, up) {
            var dx = (tx - range.xMin) * tileSize, dy = (ty - range.yMin) * tileSize;
            if (!up) { mctx.drawImage(bitmap, dx, dy, tileSize, tileSize); return; }
            var scale = 1 << up;
            mctx.drawImage(bitmap,
                ((tx % scale) * bitmap.width) / scale, ((ty % scale) * bitmap.height) / scale,
                bitmap.width / scale, bitmap.height / scale,
                dx, dy, tileSize, tileSize);
        };
        var one = async function (tx, ty) {
            if (bounds && !tileTouches(zoom, tx, ty, bounds)) { outside += 1; return; }
            var failure = null;
            for (var up = 0; up <= 6 && zoom - up >= minzoom; up++) {
                var az = zoom - up, ax = tx >> up, ay = ty >> up;
                if (bounds && !tileTouches(az, ax, ay, bounds)) break;
                var got = null;
                try { got = await params.tile(az, ax, ay, signal); }
                catch (error) {
                    if (signal && signal.aborted) throw abortError();
                    /* A failure at the requested zoom is a real error (kept,
                     * and thrown when nothing stands in); the same failure on
                     * an ancestor only means "no data there either". */
                    if (up === 0) failure = error;
                    continue;
                }
                if (!got || !got.data || !got.data.byteLength) {
                    if (up === 0 && !params.ancestors) break;
                    continue;
                }
                var bitmap = null;
                try { bitmap = await decodeBitmap(got.data); }
                catch (error) {
                    if (up === 0 && !failure) failure = new Error('A tile could not be decoded.');
                    continue;
                }
                draw(bitmap, tx, ty, up);
                if (bitmap.close) bitmap.close();
                if (up > 0) filled += 1;
                return;
            }
            if (failure) throw failure;
            missing += 1;
        };
        var worker = async function () {
            while (queue.length && !failed) {
                var job = queue.shift();
                try { await one(job[0], job[1]); }
                catch (error) { if (!failed) failed = error; }
                done += 1;
                if (params.onProgress) params.onProgress(done / total);
            }
        };
        var workers = [];
        for (var w = 0; w < Math.min(MOSAIC_CONCURRENCY, total); w++) workers.push(worker());
        await Promise.all(workers);
        if (failed) throw failed;
        throwIfAborted(signal);
        if (missing + outside >= total) throw new Error('This layer has no data over the view.');

        var nw = tileXYToLonLat(range.xMin, range.yMin, zoom), se = tileXYToLonLat(range.xMax + 1, range.yMax + 1, zoom);
        var mosaicBbox = [nw[0], se[1], se[0], nw[1]];
        var top = toMercator(0, mosaicBbox[3])[1], bottom = toMercator(0, mosaicBbox[1])[1];
        var spanX = mosaicBbox[2] - mosaicBbox[0], spanY = top - bottom;
        var canvas = doc.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        var ctx = canvas.getContext('2d');
        if (params.background) {
            ctx.fillStyle = params.background;
            ctx.fillRect(0, 0, width, height);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        /* Web Mercator on both sides: the view's window in the mosaic is a
         * rectangle, and the output grid is that window. */
        var north = toMercator(0, bbox[3])[1], south = toMercator(0, bbox[1])[1];
        ctx.drawImage(mosaic,
            ((bbox[0] - mosaicBbox[0]) / spanX) * mosaic.width,
            ((top - north) / spanY) * mosaic.height,
            ((bbox[2] - bbox[0]) / spanX) * mosaic.width,
            ((north - south) / spanY) * mosaic.height,
            0, 0, width, height);
        mosaic.width = mosaic.height = 0;
        /* The pyramid ran out of zoom before the bbox could be covered at the
         * requested detail. */
        var lonSpan = ((bbox[2] - bbox[0]) / spanX) * (range.cols * tileSize);
        return {
            canvas: canvas, width: width, height: height, bbox: bbox, zoom: zoom, tiles: total,
            missing: missing, filled: filled, outside: outside, resolutionLimited: lonSpan < width * 0.99
        };
    }

    /* ── routes ──────────────────────────────────────────────────────────── */

    /** A registry template with its placeholders filled for one tile. With
     *  `flip` the source is a TMS pyramid: its y counts from the south. */
    function fillTemplate(template, z, x, y, reg, flip) {
        var n = Math.pow(2, z);
        var box = reg && typeof reg.tileBounds3857At === 'function' ? reg.tileBounds3857At(z, x, y).join(',') : '';
        return String(template)
            .replace(/\{-y\}/g, String(flip ? y : n - 1 - y))
            .replace(/\{z\}/g, String(z))
            .replace(/\{x\}/g, String(x))
            .replace(/\{y\}/g, String(flip ? n - 1 - y : y))
            .replace(/\{bbox-epsg-3857\}/g, box);
    }
    var PROBE_BBOX = [0, 0, 0.01, 0.01];
    /** How a registry definition is read when its own layer is not on the map. */
    function registryRoute(def) {
        var reg = registry();
        if (!reg || !def) return { route: 'none', reason: 'unknown' };
        var kind = def.kind;
        /* A definition whose URLs the module that owns the layer builds: its
         * bbox query (GeoJSON) or its per-tile image. Both are declared on the
         * definition, so a new row of such a module needs no change here. */
        if (def.query && typeof reg.vectorUrlAt === 'function') {
            var query = '';
            try { query = reg.vectorUrlAt(def, PROBE_BBOX, {}) || ''; } catch (e) { query = ''; }
            if (query) return { route: 'registry', format: 'vector', via: 'query' };
        }
        if (def.tileBuilder && typeof reg.moduleTileUrlAt === 'function') {
            var built = '';
            try { built = reg.moduleTileUrlAt(def, 0, 0, 0, {}) || ''; } catch (e) { built = ''; }
            if (built) return { route: 'registry', format: 'raster', via: 'module' };
        }
        /* A vector PMTiles archive (Legendarium points): its module decodes
         * the features and draws them (js/historical-bukowina1856.js), like
         * the Finland MVT sheets — exported from the live map, never through
         * a tile template. Named here so the kind is a known, readable one. */
        if (kind === 'pmtiles-vector') {
            return { route: 'none', reason: 'module' };
        }
        /* A PMTiles archive is one file, not a tile service: the pmtiles
         * library reads it with range requests (js/historical-pmtiles.js), so
         * there is no URL to fill in — the module reads the tile. */
        if (kind === 'pmtiles') {
            var hist = (root && root.DetectLabHistPmtiles) || null;
            if (!hist || typeof hist.tile !== 'function') return { route: 'none', reason: 'module' };
            return { route: 'registry', format: 'raster', via: 'pmtiles' };
        }
        if (['xyz', 'wms', 'wmts', 'arcgis-image', 'tile', 'dynamic'].indexOf(kind) === -1) {
            return { route: 'none', reason: kind === 'wfs' ? 'module' : 'kind' };
        }
        /* One product per request (CORONA): only the live layer knows which. */
        if (/<[^>]+>/.test(String(def.layer || ''))) return { route: 'none', reason: 'product' };
        var templates = [];
        try { templates = reg.map3dTiles(def, {}) || []; } catch (e) { templates = []; }
        var template = templates[0] || '';
        if (!template) return { route: 'none', reason: kind === 'dynamic' ? 'module' : 'url' };
        if (/^dl3d:\/\//.test(template)) return { route: 'registry', format: 'raster', via: 'dl3d' };
        if (!/\{z\}|\{x\}|\{y\}|\{bbox-epsg-3857\}/.test(template)) {
            /* Not a tile template. A GeoJSON file is data all the same. */
            if (/\.(geo)?json(\?|$)/i.test(template)) return { route: 'registry', format: 'vector', via: 'file', url: template };
            return { route: 'none', reason: 'module' };
        }
        /* A template with placeholders no Web Mercator tile can fill ({row}
         * and {col} of a national grid): only the module's own 2D layer
         * builds those, so the layer is read from the live map. */
        if (/\{[^}]*\}/.test(template.replace(/\{-y\}|\{z\}|\{x\}|\{y\}|\{bbox-epsg-3857\}/g, ''))) {
            return { route: 'none', reason: 'module' };
        }
        return { route: 'registry', format: 'raster', via: 'tiles', template: template };
    }
    var LIVE_KINDS = ['raster', 'vector', 'markers', 'cluster', 'heat', 'image', 'video'];
    /** How a layer the mirror found on the live 2D map is read. */
    function liveRoute(item) {
        if (!item) return { route: 'none', reason: 'unknown' };
        /* The mirror's own verdict: a layer it cannot describe at all. */
        if (item.kind === 'unsupported') return { route: 'none', reason: 'unsupported', detail: item.reason || '' };
        if (LIVE_KINDS.indexOf(item.kind) === -1) return { route: 'none', reason: 'kind' };
        if (item.kind === 'raster') {
            if (item.render === 'none') return { route: 'none', reason: 'unsupported', detail: item.reason || '' };
            return { route: 'live', format: 'raster' };
        }
        if (item.kind === 'vector' || item.kind === 'markers' || item.kind === 'cluster' || item.kind === 'heat') {
            return item.geojson ? { route: 'live', format: 'vector' } : { route: 'none', reason: 'unsupported', detail: item.reason || '' };
        }
        if (item.kind === 'image') return { route: 'live', format: 'image' };
        return { route: 'live', format: 'frame' };
    }
    /** One registry terrain provider with the page's overrides applied. */
    function resolveProvider(id) {
        var reg = registry();
        var preset = reg && reg.TERRAIN_PROVIDERS && reg.TERRAIN_PROVIDERS[id];
        if (!preset) return null;
        var cfg = {};
        try { cfg = (reg.config() || {}).terrain || {}; } catch (e) { cfg = {}; }
        var on = (cfg.provider || 'aws-terrarium') === id;
        var tiles = (on && cfg.tiles && cfg.tiles.length ? cfg.tiles : preset.tiles) || [];
        var key = cfg.key || cfg.maptilerKey || '';
        return {
            id: id, key: id, provider: id, label: preset.label || id,
            tiles: tiles.map(function (t) { return String(t).replace(/\{key\}/g, encodeURIComponent(key)); }),
            encoding: (on && cfg.encoding) || preset.encoding,
            tileSize: (on && cfg.tileSize) || preset.tileSize || 256,
            minzoom: preset.minzoom || 0,
            maxzoom: preset.maxzoom,
            attribution: (on && cfg.attribution) || preset.attribution || '',
            missingKey: !!(preset.requiresKey && !key)
        };
    }
    function elevationRoute(source) {
        if (!source) return { route: 'none', reason: 'unknown' };
        if (source.missingKey) return { route: 'none', reason: 'key' };
        /* A protocol source hands the elevations over itself. */
        if (typeof source.load === 'function') return { route: 'elevation', format: 'dem', via: 'load' };
        if (!Array.isArray(source.tiles) || !source.tiles.length) return { route: 'none', reason: 'url' };
        /* No declared encoding is Terrarium, as the sheet's own decoder has it. */
        var encoding = source.encoding || 'terrarium';
        if (encoding === 'terrarium' || encoding === 'mapbox') return { route: 'elevation', format: 'dem', via: 'tiles' };
        if (encoding === 'lerc') {
            return root && root.Lerc && typeof root.Lerc.decode === 'function'
                ? { route: 'elevation', format: 'dem', via: 'lerc' }
                : { route: 'none', reason: 'lerc' };
        }
        return { route: 'none', reason: 'encoding' };
    }
    /** Every elevation source the app offers: the sheet's own list, the
     *  registry's terrain providers, and the resolved 3D source — deduplicated
     *  by what they read. */
    function elevationSources() {
        var reg = registry();
        if (!reg) return [];
        var out = [], seen = {};
        var keyOf = function (s) {
            if (s.tiles && s.tiles[0]) return s.tiles[0];
            if (s.protocol) return 'protocol:' + s.protocol;
            if (typeof s.load === 'function') return 'load:' + (s.label || '');
            return '';
        };
        var add = function (id, spec) {
            if (!spec) return;
            var k = keyOf(spec);
            if (!k || seen[k]) return;
            seen[k] = true;
            out.push(Object.assign({}, spec, { key: id, id: spec.id || id }));
        };
        var sheet = null;
        try { if (typeof root.terrainRasterSources === 'function') sheet = root.terrainRasterSources(); } catch (e) { sheet = null; }
        Object.keys(sheet || {}).forEach(function (k) { add(k, sheet[k]); });
        Object.keys(reg.TERRAIN_PROVIDERS || {}).forEach(function (k) { add(k, resolveProvider(k)); });
        try { add('configured', reg.terrainSource()); } catch (e) { /* not configured yet */ }
        return out;
    }
    /** The map that draws a Global Heritage source right now, and its layer
     *  ids: the overlay above the 2D map, or the 3D view. */
    function heritageLayers(spec) {
        var maps = [];
        try {
            var h = root.DetectLabHeritage;
            if (h && typeof h.getMap === 'function') maps.push(h.getMap());
        } catch (e) { /* not created yet */ }
        try {
            var viewer = root.DetectLabMap3D;
            if (viewer && viewer.isOpen && viewer.isOpen()) maps.push(viewer.getMap());
        } catch (e) { /* no 3D view */ }
        for (var i = 0; i < maps.length; i++) {
            var map = maps[i];
            if (!map || typeof map.getStyle !== 'function' || typeof map.queryRenderedFeatures !== 'function') continue;
            var prefix = 'heritage-' + spec.id;
            var layers = (((map.getStyle() || {}).layers) || []).filter(function (layer) {
                var id = String(layer.id || '');
                var mine = id === prefix || id.indexOf(prefix + '-') === 0 || id === 'm3d-' + prefix || id.indexOf('m3d-' + prefix + '-') === 0;
                return mine && !(layer.layout && layer.layout.visibility === 'none');
            }).map(function (layer) { return layer.id; });
            if (layers.length) return { map: map, layers: layers };
        }
        return null;
    }
    function heritageEntries() {
        var h = root && root.DetectLabHeritage;
        if (!h || !Array.isArray(h.sources)) return [];
        return h.sources.map(function (spec) {
            var on = !!(h.active && h.active[spec.id]);
            var where = on ? heritageLayers(spec) : null;
            return {
                key: 'heritage:' + spec.id, title: spec.title || spec.id, group: 'heritage', groupTitle: '',
                branch: on ? 'map' : 'off', format: 'vector', route: where ? 'heritage' : 'none',
                reason: where ? null : (on ? 'loading' : 'off'), detail: '',
                attribution: spec.credit || '', bounds: null,
                source: { heritage: h, spec: spec, map: where && where.map, layers: where ? where.layers : [] }
            };
        });
    }
    /** Leaflet bounds ([[south, west], [north, east]]) or a mirror's
     *  [west, south, east, north] → [west, south, east, north]. */
    function normalizeBounds(b) {
        if (!b) return null;
        if (Array.isArray(b[0])) return [b[0][1], b[0][0], b[1][1], b[1][0]];
        return b.length === 4 ? b.slice() : null;
    }
    function groupTitleOf(reg, def, lang) {
        var group = def && reg && reg.GROUPS && reg.GROUPS[def.group];
        return group ? titleOf({ title: group.label }, lang) : '';
    }

    /** The view an export covers, as [west, south, east, north] in degrees: the
     *  footprint of the 3D view when it is open and flat, else the bounds of
     *  the 2D map — the map the mirrored layers are drawn on. Null when there
     *  is no map to read. */
    function viewBbox() {
        var view = null;
        try { view = viewFootprint(); } catch (e) { view = null; }
        if (view && view.bbox) return view.bbox;
        var map = root && root._dlMap;
        try {
            if (map && typeof map.getBounds === 'function') {
                var b = map.getBounds();
                return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
            }
        } catch (e) { /* no bounds to read */ }
        return null;
    }
    /** Does a collection hold a feature the view shows? The test the export
     *  clips with (vectorCollection), so a listed row always yields something. */
    function collectionInView(collection, view) {
        if (!view) return true;
        var features = collection && collection.type === 'Feature' ? [collection] : ((collection && collection.features) || []);
        return features.some(function (feature) {
            if (!feature || !feature.geometry) return false;
            var box = featureBbox(feature.geometry);
            return !box || boxesIntersect(box, view);
        });
    }
    /** Does a layer the mirror found on the 2D map draw anything in the view?
     *   - a tile layer: the map's zoom is one it draws at, and the extent it
     *     declares (its own `bounds`, else its registry row's) meets the view;
     *     a layer that declares no extent is taken to cover the view;
     *   - a vector layer: one of its features meets the view;
     *   - an image or video overlay: its corners meet the view.
     *  A layer the mirror could not describe has no extent to test: it is
     *  taken to be in the view. */
    function itemInView(item, def, view, zoom) {
        if (!item) return false;
        if (item.kind === 'raster') {
            var options = (item.layer && item.layer.options) || {};
            if (zoom != null) {
                if (options.minZoom != null && zoom < Number(options.minZoom)) return false;
                if (options.maxZoom != null && zoom > Number(options.maxZoom)) return false;
            }
        }
        if (item.geojson) return collectionInView(item.geojson, view);
        var frame = item.kind === 'video';
        var corners = item.kind === 'image' || frame ? overlayCorners(item, frame) : null;
        var box = corners ? featureBbox({ coordinates: corners }) : normalizeBounds(item.bounds || (def && def.bounds));
        return !view || !box || boxesIntersect(box, view);
    }
    /** A Global Heritage source that is switched on draws something in its own
     *  map's view; one whose layers are not on the map yet is kept, so the
     *  panel can say that it is still loading. */
    function heritageInView(entry) {
        if (!entry || entry.branch !== 'map') return false;
        var where = entry.source;
        if (!where || !where.map || !where.layers.length) return true;
        try { return ((where.map.queryRenderedFeatures({ layers: where.layers }) || []).length > 0); }
        catch (e) { return true; }
    }

    /**
     * Everything DetectLab can draw, as export entries. Built from the live
     * map, the registry, the elevation sources and the heritage overlay on
     * every call: a layer added to any of them is listed with no edit here.
     *
     * @param {{inView?: boolean}} [options]  `inView` lists only the layers
     *   that are switched on and draw something in the current view — what the
     *   Layers panel offers. Without it every layer and source is listed.
     * @returns {{entries: Array, unsupported: string[], problems: Array}}
     *   An entry: `{ key, title, group, groupTitle, branch: 'map'|'off'|'elevation',
     *   format: 'raster'|'vector'|'image'|'frame'|'dem'|null, route, reason, detail,
     *   attribution, bounds, source }`. `route` is 'none' when nothing can read
     *   it right now; `reason` says why.
     */
    function layerCatalog(options) {
        options = options || {};
        var inView = !!options.inView;
        var reg = registry(), mir = mirror(), map = root && root._dlMap;
        var lang = pageLang();
        var entries = [], covered = {}, problems = [];
        var view = null, zoom = null;
        if (inView) {
            view = viewBbox();
            try { zoom = map && typeof map.getZoom === 'function' ? map.getZoom() : null; } catch (e) { zoom = null; }
        }
        var collected = { items: [], unsupported: [] };
        if (mir && map && typeof mir.collect === 'function') {
            try {
                /* The 3D deck's item budget does not apply to an export: every
                 * layer on the map has to be listed. */
                collected = mir.collect(map, { maxItems: Infinity, maxBundlesPerGroup: Infinity }) || collected;
            } catch (error) {
                problems.push({ key: 'mirror', why: String((error && error.message) || error) });
            }
        }
        (collected.items || []).forEach(function (item) {
            var route = liveRoute(item);
            var def = item.defId && reg && typeof reg.get === 'function' ? reg.get(item.defId) : null;
            if (inView && !itemInView(item, def, view, zoom)) return;
            var available = route.route !== 'none';
            if (def && available) covered[def.id] = true;
            entries.push({
                key: 'live:' + item.key,
                title: String(item.label || titleOf(def, lang) || item.key),
                group: def ? def.group : 'live',
                groupTitle: groupTitleOf(reg, def, lang),
                branch: 'map', format: route.format || null, route: route.route,
                reason: route.reason || null, detail: route.detail || '',
                attribution: item.attribution || (def && def.attribution) || '',
                bounds: normalizeBounds(item.bounds || (def && def.bounds)),
                source: { item: item, def: def }
            });
        });
        if (inView) {
            heritageEntries().forEach(function (entry) {
                if (heritageInView(entry)) entries.push(entry);
            });
            return { entries: entries, unsupported: collected.unsupported || [], problems: problems };
        }
        if (reg && typeof reg.list === 'function') {
            reg.list().forEach(function (def) {
                /* A placeholder for layers the 2D app creates at runtime: the
                 * mirror lists those, one by one, when they are on the map. */
                if (!def || def.stub || def.runtimeOverlays || covered[def.id]) return;
                var route = registryRoute(def);
                entries.push({
                    key: 'registry:' + def.id,
                    title: titleOf(def, lang),
                    group: def.group,
                    groupTitle: groupTitleOf(reg, def, lang),
                    branch: 'off', format: route.format || null, route: route.route,
                    reason: route.reason || null, detail: '',
                    attribution: def.attribution || '',
                    bounds: normalizeBounds(def.bounds),
                    source: { def: def, route: route }
                });
            });
        }
        heritageEntries().forEach(function (entry) { entries.push(entry); });
        elevationSources().forEach(function (source) {
            var route = elevationRoute(source);
            entries.push({
                key: 'elevation:' + source.key,
                title: source.label || source.key,
                group: 'elevation', groupTitle: '',
                branch: 'elevation', format: route.format || null, route: route.route,
                reason: route.reason || null, detail: '',
                attribution: source.attribution || '', bounds: null,
                source: { elevation: source, route: route }
            });
        });
        return { entries: entries, unsupported: collected.unsupported || [], problems: problems };
    }
    /** Layers of a kind or an elevation encoding nothing here can read. Empty
     *  for today's registry, mirror and sources: a new kind of layer, or a new
     *  elevation encoding, appears here until the export learns it. */
    function coverageProblems(catalog) {
        return ((catalog && catalog.entries) || []).filter(function (entry) {
            return entry.reason === 'kind' || entry.reason === 'encoding';
        }).map(function (entry) {
            return { key: entry.key, title: entry.title, reason: entry.reason };
        });
    }

    /* ── one entry → files ──────────────────────────────────────────────── */

    /** The tile reader of a layer that is on the 2D map: the layer builds its
     *  own URL (WMS bbox, ArcGIS exportImage, WMTS KVP…), or draws its own
     *  tile; a sheet the user moved is composed from the neighbours its offset
     *  covers, and a CSS-blended layer is repainted — as the 3D view does. */
    function liveTilePlan(entry) {
        var mir = mirror();
        var item = entry.source.item;
        var layer = item.layer || (mir.layerByKey ? mir.layerByKey(item.key) : null);
        var size = Number(item.tileSize) || 256;
        var shift = mir.shiftForPane ? mir.shiftForPane(item.pane) : { x: 0, y: 0 };
        var shifted = !!(mir.hasShift && mir.hasShift(shift));
        var isWms = function (url) {
            var o = (layer && layer.options) || {};
            return !!(o.layers || o.layer) || /[?&](service=wms|request=getmap)/i.test(url);
        };
        var raw = async function (z, x, y, signal) {
            var url = mir.tileUrlFor(layer, z, x, y);
            if (url) {
                var got = await fetchBytes(url, signal, { preferProxy: isWms(url) });
                if (!got || got.missing) return null;
                var blend = mir.blendOf ? mir.blendOf(layer) : null;
                if (blend && typeof mir.retintTile === 'function') return await mir.retintTile(got.data, size, blend);
                return got.data;
            }
            /* No URL: the layer draws its own tiles. A tile it cannot draw is
             * a hole, not a failed export. */
            if (typeof mir.renderTile !== 'function') return null;
            try { return await mir.renderTile(layer, z, x, y); } catch (error) { return null; }
        };
        var plan = { ancestors: !shifted, tileSize: size, minzoom: item.minzoom, maxzoom: item.maxzoom };
        if (!shifted) {
            plan.tile = async function (z, x, y, signal) {
                var data = await raw(z, x, y, signal);
                return data && data.byteLength ? { data: data } : null;
            };
            return plan;
        }
        plan.tile = async function (z, x, y, signal) {
            var px = mir.shiftPixels(shift, z, size);
            var parts = await Promise.all(mir.shiftMosaic(px, z, x, y, size).tiles.map(async function (part) {
                try {
                    var data = await raw(part.z, part.x, part.y, signal);
                    return data && data.byteLength ? { data: data, dx: part.dx, dy: part.dy, size: part.size, srcSize: size } : null;
                } catch (error) {
                    if (signal && signal.aborted) throw error;
                    return null;
                }
            }));
            var usable = parts.filter(Boolean);
            if (!usable.length) return null;
            var bytes = await mir.composeShiftedTile(usable, size);
            return bytes && bytes.byteLength ? { data: bytes } : null;
        };
        return plan;
    }
    /** The tile reader of a registry definition that is not on the map. */
    function registryTilePlan(entry) {
        var reg = registry();
        var def = entry.source.def, info = entry.source.route;
        var maxzoom = def.maxNativeZoom != null ? def.maxNativeZoom : (def.maxZoom != null ? def.maxZoom : 22);
        return {
            ancestors: true,
            tileSize: Number(def.tileSize) || 256,
            minzoom: def.minZoom || 0,
            maxzoom: Math.min(22, maxzoom),
            tile: async function (z, x, y, signal) {
                if (info.via === 'pmtiles') {
                    /* The archive's own bytes for this tile, or null where it
                     * has none (an ancestor tile stands in, as for any sparse
                     * pyramid). A failure of the archive itself rejects. */
                    var hist = (root && root.DetectLabHistPmtiles) || null;
                    if (!hist || typeof hist.tile !== 'function') return null;
                    var found = await hist.tile(def.id, z, x, y, { signal: signal });
                    if (!found || !found.blob) return null;
                    var bytes = await found.blob.arrayBuffer();
                    return bytes && bytes.byteLength ? { data: bytes } : null;
                }
                var url = info.via === 'dl3d' ? reg.tileUrlAt(def, z, x, y, {})
                    : info.via === 'module' ? reg.moduleTileUrlAt(def, z, x, y, {})
                        : fillTemplate(info.template, z, x, y, reg, def.scheme === 'tms');
                if (!url) return null;
                var got = await fetchBytes(url, signal, {});
                return got && !got.missing && got.data && got.data.byteLength ? { data: got.data } : null;
            }
        };
    }
    /** The features of a registry vector service over the view: the query the
     *  registry builds, directly first and through the module's own proxy
     *  second, as its 2D layer does. */
    async function registryCollection(entry, bbox, signal) {
        var reg = registry();
        var def = entry.source.def;
        var urls = [];
        [{}, { proxy: true }].forEach(function (opts) {
            var url = '';
            try { url = reg.vectorUrlAt(def, bbox, opts) || ''; } catch (e) { url = ''; }
            if (url && urls.indexOf(url) === -1) urls.push(url);
        });
        if (!urls.length) throw new Error('This layer cannot be read right now.');
        var failure = null;
        for (var i = 0; i < urls.length; i++) {
            try {
                var got = await fetchBytes(urls[i], signal, {});
                if (!got || got.missing) { failure = new Error('The service has no data over this view.'); continue; }
                var json = JSON.parse(new TextDecoder().decode(got.data));
                if (!json || json.error || json.type !== 'FeatureCollection' || !Array.isArray(json.features)) {
                    throw new Error('The service did not answer with GeoJSON.');
                }
                /* A service that caps its answer says so (Danish WFS), or stops
                 * at the cap that was asked for. */
                var cap = /[?&]maxFeatures=(\d+)/.exec(urls[i]);
                return {
                    collection: json,
                    truncated: json.truncated === true || !!(cap && json.features.length >= Number(cap[1]))
                };
            } catch (error) {
                if (signal && signal.aborted) throw abortError();
                failure = error;
            }
        }
        throw failure;
    }
    /** A registry definition that is a GeoJSON file. */
    async function registryFile(entry, signal) {
        var got = await fetchBytes(entry.source.route.url, signal, {});
        if (!got || got.missing) throw new Error('The file is not available.');
        var json = JSON.parse(new TextDecoder().decode(got.data));
        if (!json || json.type !== 'FeatureCollection' || !Array.isArray(json.features)) throw new Error('The file is not GeoJSON.');
        return json;
    }
    /** What a Global Heritage source shows right now, as GeoJSON. */
    function heritageCollection(entry) {
        var where = entry.source;
        var features = where.map.queryRenderedFeatures({ layers: where.layers }) || [];
        var seen = {}, out = [];
        features.forEach(function (feature) {
            if (!feature || !feature.geometry) return;
            /* A point on a tile boundary is in both tiles: once is enough. */
            var key = (feature.id != null ? 'id:' + feature.id + ':' : '') + JSON.stringify(feature.geometry);
            if (seen[key]) return;
            seen[key] = true;
            var clean = { type: 'Feature', geometry: feature.geometry, properties: Object.assign({}, feature.properties) };
            if (feature.id != null) clean.id = feature.id;
            out.push(clean);
        });
        return { type: 'FeatureCollection', features: out };
    }
    function featureBbox(geometry) {
        var box = [Infinity, Infinity, -Infinity, -Infinity];
        var scan = function (coordinates) {
            if (!Array.isArray(coordinates) || !coordinates.length) return;
            if (typeof coordinates[0] === 'number') {
                if (coordinates.length < 2) return;
                box[0] = Math.min(box[0], coordinates[0]);
                box[2] = Math.max(box[2], coordinates[0]);
                box[1] = Math.min(box[1], coordinates[1]);
                box[3] = Math.max(box[3], coordinates[1]);
                return;
            }
            coordinates.forEach(scan);
        };
        if (!geometry) return null;
        scan(geometry.coordinates);
        return box[0] <= box[2] && box[1] <= box[3] ? box : null;
    }
    function boxesIntersect(a, b) {
        return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    }
    /* What the mirror adds for the 3D view (popup HTML, icon ids): not data. */
    var RENDER_HINTS = ['popup', 'tooltip', 'iconId', 'noDot'];
    /** The features of a collection that intersect the view, as a GeoJSON
     *  FeatureCollection with a `metadata` member. */
    function vectorCollection(collection, bbox, entry, url) {
        var features = collection && collection.type === 'Feature' ? [collection] : ((collection && collection.features) || []);
        var kept = [];
        features.forEach(function (feature) {
            if (!feature || !feature.geometry) return;
            var box = featureBbox(feature.geometry);
            if (bbox && box && !boxesIntersect(box, bbox)) return;
            var properties = {};
            Object.keys(feature.properties || {}).forEach(function (name) {
                if (RENDER_HINTS.indexOf(name) === -1) properties[name] = feature.properties[name];
            });
            var clean = { type: 'Feature', geometry: feature.geometry, properties: properties };
            if (feature.id != null) clean.id = feature.id;
            kept.push(clean);
        });
        return {
            type: 'FeatureCollection',
            name: entry.title,
            metadata: {
                source: 'DetectLab',
                url: url || '',
                attribution: plainText(entry.attribution),
                bbox: bbox || null,
                exportedAt: new Date().toISOString(),
                totalCount: features.length,
                featureCount: kept.length
            },
            features: kept
        };
    }
    /** One feature per line: readable in a text editor, no wasted bytes. */
    function stringifyCollection(collection) {
        return '{"type":"FeatureCollection","name":' + JSON.stringify(collection.name || '') +
            ',"metadata":' + JSON.stringify(collection.metadata || {}) +
            ',"features":[\n' + collection.features.map(function (f) { return JSON.stringify(f); }).join(',\n') +
            '\n]}\n';
    }
    function axisAligned(coords) {
        var nw = coords[0], ne = coords[1], se = coords[2], sw = coords[3], eps = 1e-9;
        if (Math.abs(nw[1] - ne[1]) > eps || Math.abs(nw[0] - sw[0]) > eps ||
            Math.abs(ne[0] - se[0]) > eps || Math.abs(sw[1] - se[1]) > eps) return null;
        return { center: [(nw[0] + se[0]) / 2, (nw[1] + se[1]) / 2] };
    }
    /** Pixel (col, row) of an axis-aligned overlay → coordinates in `epsg`.
     *  The overlay is stretched over its bounds in Web Mercator, so the
     *  mapping is linear there, not in degrees. */
    function imageProjector(coords, width, height, epsg) {
        var nw = toMercator(coords[0][0], coords[0][1]), ne = toMercator(coords[1][0], coords[1][1]), sw = toMercator(coords[3][0], coords[3][1]);
        return function (c, r) {
            var ll = fromMercator(nw[0] + ((ne[0] - nw[0]) * c) / width, nw[1] + ((sw[1] - nw[1]) * r) / height);
            return projectTo(epsg, ll[0], ll[1]);
        };
    }
    function boundsCorners(layer) {
        var b = layer && layer.getBounds ? layer.getBounds() : null;
        if (!b) return null;
        return [[b.getWest(), b.getNorth()], [b.getEast(), b.getNorth()], [b.getEast(), b.getSouth()], [b.getWest(), b.getSouth()]];
    }
    /** The four corners ([lng, lat]: NW, NE, SE, SW) of an image or video
     *  overlay, where the export puts it: a sheet the user moved is drawn
     *  shifted in its pane, and exported where it is drawn. Null when the
     *  overlay has none. */
    function overlayCorners(item, frame) {
        var mir = mirror();
        var layer = item.layer || (mir && mir.layerByKey ? mir.layerByKey(item.key) : null);
        var coords = frame ? boundsCorners(layer) : item.coordinates;
        if (!coords || coords.length < 4) return null;
        var shift = mir && mir.shiftForPane ? mir.shiftForPane(item.pane) : null;
        if (shift && mir.hasShift && mir.hasShift(shift) && typeof mir.shiftCoordinates === 'function') {
            coords = mir.shiftCoordinates(coords, shift);
        }
        return coords;
    }
    function footprint(coords, file, entry) {
        return {
            type: 'FeatureCollection',
            name: entry.title + ' — footprint',
            features: [{
                type: 'Feature',
                properties: { image: file, title: entry.title, attribution: plainText(entry.attribution) },
                /* Counter-clockwise, as RFC 7946 asks of an exterior ring. */
                geometry: { type: 'Polygon', coordinates: [coords.slice().reverse().concat([coords[3]])] }
            }]
        };
    }
    async function imageBytes(url, signal) {
        var text = String(url || '');
        if (/^data:/i.test(text)) {
            var binary = root.atob(text.slice(text.indexOf(',') + 1));
            var out = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
            return out;
        }
        if (/^blob:/i.test(text)) {
            var local = await fetch(text, { signal: signal });
            if (!local.ok) throw new Error('The picture is no longer available.');
            return new Uint8Array(await local.arrayBuffer());
        }
        var got;
        try { got = await fetchBytes(text, signal, {}); }
        catch (error) {
            if (signal && signal.aborted) throw error;
            throw new Error('The server does not allow this picture to be read from the page (cross-origin).');
        }
        if (!got || got.missing) throw new Error('The picture is no longer available.');
        return new Uint8Array(got.data);
    }
    /** The elevation of a view as a float32 GeoTIFF file. */
    function demFile(result, source, crsChoice, stem, url) {
        var mercator = toMercatorBbox({ west: result.bbox[0], south: result.bbox[1], east: result.bbox[2], north: result.bbox[3] });
        var georef = georefForMercatorGrid(mercator, result.width, result.height, parseCrsSetting(crsChoice));
        var blob = new Blob([encodeFloat32GeoTiff(result.data, result.width, result.height, georef, {
            description: 'DetectLab elevation export: ' + (url || ''),
            software: 'DetectLab',
            copyright: source.attribution || ''
        })], { type: 'image/tiff' });
        return { files: [{ name: stem + '.tif', blob: blob }], georef: georef };
    }

    /**
     * One catalogue entry as files.
     *
     * @param entry  a `layerCatalog()` entry with a route
     * @param {{bbox: number[], size: {width: number, height: number}, crs?: string|number, name?: string,
     *          imageFormat?: 'png'|'jpeg', signal?: AbortSignal, onProgress?: Function, maxMosaicPixels?: number}} options
     * @returns {Promise<{files: {name: string, blob: Blob}[], notes: {key: string, params?: object}[], name: string}>}
     *   `notes` are keys the fold knows how to word (limited, filled, nodata…).
     */
    async function exportLayer(entry, options) {
        options = options || {};
        /* A row that has gone (the panel was refreshed while its download was
         * being queued, say) fails with a sentence, not a TypeError. */
        if (!entry || typeof entry !== 'object') throw new Error('There is no layer to export.');
        var signal = options.signal, bbox = options.bbox, size = options.size;
        var crs = options.crs == null ? '3857' : options.crs;
        var stem = options.name || (defaultExportName() + '_' + slug(entry.title || entry.key));
        var url = pageUrl();
        var files = [], notes = [];
        var approximate = function (georef) {
            if (georef.maxResidualPx > RESIDUAL_WARNING_PX) {
                notes.push({ key: 'approx', params: { px: georef.maxResidualPx.toFixed(1), epsg: georef.epsg } });
            }
        };
        throwIfAborted(signal);
        if (entry.format === 'raster') {
            var plan = entry.route === 'live' ? liveTilePlan(entry) : registryTilePlan(entry);
            var jpeg = options.imageFormat === 'jpeg';
            var shot = await exportRaster({
                tile: plan.tile, ancestors: plan.ancestors, tileSize: plan.tileSize, minzoom: plan.minzoom, maxzoom: plan.maxzoom,
                bounds: entry.bounds, bbox: bbox, size: size, signal: signal, onProgress: options.onProgress,
                maxMosaicPixels: options.maxMosaicPixels, background: jpeg ? '#ffffff' : ''
            });
            throwIfAborted(signal);
            var picture = await canvasToBlob(shot.canvas, jpeg ? 'image/jpeg' : 'image/png', 0.92);
            picture = await embedImageMetadata(picture, {
                url: url, description: 'DetectLab layer export: ' + entry.title + ' — ' + url,
                software: 'DetectLab', copyright: plainText(entry.attribution)
            });
            files.push({ name: stem + (jpeg ? '.jpg' : '.png'), blob: picture });
            var mercator = toMercatorBbox({ west: bbox[0], south: bbox[1], east: bbox[2], north: bbox[3] });
            var georef = georefForMercatorGrid(mercator, shot.width, shot.height, parseCrsSetting(crs));
            files.push({ name: stem + (jpeg ? '.jgw' : '.pgw'), blob: textBlob(worldFileFor(georef)) });
            var wkt = crsWkt(georef.epsg);
            if (wkt) files.push({ name: stem + '.prj', blob: textBlob(wkt) });
            if (shot.resolutionLimited) notes.push({ key: 'limited' });
            if (shot.filled) notes.push({ key: 'filled', params: { n: shot.filled } });
            if (shot.missing) notes.push({ key: 'nodata', params: { n: shot.missing } });
            if (shot.outside) notes.push({ key: 'outsideTiles', params: { n: shot.outside } });
            approximate(georef);
        } else if (entry.format === 'vector') {
            var collection, truncated = false;
            if (entry.route === 'live') collection = entry.source.item.geojson;
            else if (entry.route === 'heritage') collection = heritageCollection(entry);
            else if (entry.source.route.via === 'file') collection = await registryFile(entry, signal);
            else {
                var fetched = await registryCollection(entry, bbox, signal);
                collection = fetched.collection;
                truncated = fetched.truncated;
            }
            var out = vectorCollection(collection, bbox, entry, url);
            if (!out.features.length) throw new Error('This layer has no features in the view.');
            files.push({ name: stem + '.geojson', blob: new Blob([stringifyCollection(out)], { type: 'application/geo+json' }) });
            var left = out.metadata.totalCount - out.metadata.featureCount;
            if (left > 0) notes.push({ key: 'clipped', params: { n: left } });
            if (truncated) notes.push({ key: 'capped', params: { n: out.metadata.totalCount } });
        } else if (entry.format === 'image' || entry.format === 'frame') {
            var item = entry.source.item;
            var mir = mirror();
            var layer = item.layer || (mir && mir.layerByKey ? mir.layerByKey(item.key) : null);
            var coords = overlayCorners(item, entry.format === 'frame');
            if (!coords || coords.length < 4) throw new Error('The overlay has no corner coordinates.');
            var blob, width, height;
            if (entry.format === 'frame') {
                var video = layer && layer.getElement ? layer.getElement() : null;
                if (!video || !(video.readyState >= 2)) throw new Error('The video has no frame to export yet.');
                width = video.videoWidth;
                height = video.videoHeight;
                var frame = root.document.createElement('canvas');
                frame.width = width;
                frame.height = height;
                frame.getContext('2d').drawImage(video, 0, 0, width, height);
                blob = await canvasToBlob(frame, 'image/png');
            } else {
                var bytes = await imageBytes(item.url, signal);
                var bitmap = await decodeBitmap(bytes);
                width = bitmap.width;
                height = bitmap.height;
                if (bitmap.close) bitmap.close();
                blob = new Blob([bytes], { type: imageTypeOf(bytes) });
            }
            var extension = blob.type === 'image/jpeg' ? 'jpg' : 'png';
            var file = stem + '.' + extension;
            files.push({ name: file, blob: blob });
            var aligned = axisAligned(coords);
            if (aligned) {
                var epsg = resolveCrs(parseCrsSetting(crs), aligned.center[0], aligned.center[1]);
                var imageGeoref = georefFromProjector(imageProjector(coords, width, height, epsg), width, height, epsg);
                files.push({ name: stem + '.' + (extension === 'jpg' ? 'jgw' : 'pgw'), blob: textBlob(worldFileFor(imageGeoref)) });
                var imageWkt = crsWkt(epsg);
                if (imageWkt) files.push({ name: stem + '.prj', blob: textBlob(imageWkt) });
                approximate(imageGeoref);
            } else {
                /* A turned picture has no world file: its footprint does. */
                files.push({
                    name: stem + '_footprint.geojson',
                    blob: new Blob([JSON.stringify(footprint(coords, file, entry), null, 1) + '\n'], { type: 'application/geo+json' })
                });
                notes.push({ key: 'footprint' });
            }
        } else if (entry.format === 'dem') {
            var source = entry.source.elevation;
            if (entry.source.route.via === 'load') {
                /* A protocol source hands the elevations over itself. */
                var load = source.load;
                source = Object.assign({}, source, {
                    encoding: 'float', tileSize: 256,
                    loadTile: function (z, x, y, tileSignal) {
                        var pending = Promise.resolve(load({ x: x, y: y, z: z }));
                        if (!tileSignal) return pending;
                        return Promise.race([pending, new Promise(function (resolve, reject) {
                            if (tileSignal.aborted) { reject(abortError()); return; }
                            tileSignal.addEventListener('abort', function () { reject(abortError()); }, { once: true });
                        })]);
                    }
                });
            }
            var result = await exportElevation({ source: source, bbox: bbox, size: size, signal: signal, onProgress: options.onProgress });
            var dem = demFile(result, source, crs, stem, url);
            files.push(dem.files[0]);
            if (result.resolutionLimited) notes.push({ key: 'limited' });
            if (result.filled) notes.push({ key: 'filled', params: { n: result.filled } });
            if (result.missing) notes.push({ key: 'nodata', params: { n: result.missing } });
            approximate(dem.georef);
        } else {
            throw new Error('This layer has no export path.');
        }
        throwIfAborted(signal);
        return { files: files, notes: notes, name: stem };
    }

    /**
     * Files in one ZIP archive (stored: pictures and GeoTIFFs are already
     * compressed). Each file is `{ name, blob }`; the blobs are never held in
     * memory together — only their CRC is read, one at a time.
     */
    async function zipStore(files) {
        var encoder = new TextEncoder();
        var now = new Date();
        var time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
        var date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
        var parts = [], directory = [], offset = 0;
        for (var i = 0; i < files.length; i++) {
            var file = files[i];
            var blob = file.blob;
            var bytes = new Uint8Array(await blob.arrayBuffer());
            var name = encoder.encode(String(file.name));
            var crc = crc32(bytes);
            var head = new Uint8Array(30 + name.length);
            var hv = new DataView(head.buffer);
            hv.setUint32(0, 0x04034b50, true);
            hv.setUint16(4, 20, true);
            hv.setUint16(6, 0x0800, true);          /* UTF-8 names */
            hv.setUint16(8, 0, true);               /* stored */
            hv.setUint16(10, time, true);
            hv.setUint16(12, date, true);
            hv.setUint32(14, crc, true);
            hv.setUint32(18, bytes.length, true);
            hv.setUint32(22, bytes.length, true);
            hv.setUint16(26, name.length, true);
            hv.setUint16(28, 0, true);
            head.set(name, 30);
            var entry = new Uint8Array(46 + name.length);
            var ev = new DataView(entry.buffer);
            ev.setUint32(0, 0x02014b50, true);
            ev.setUint16(4, 20, true);
            ev.setUint16(6, 20, true);
            ev.setUint16(8, 0x0800, true);
            ev.setUint16(10, 0, true);
            ev.setUint16(12, time, true);
            ev.setUint16(14, date, true);
            ev.setUint32(16, crc, true);
            ev.setUint32(20, bytes.length, true);
            ev.setUint32(24, bytes.length, true);
            ev.setUint16(28, name.length, true);
            ev.setUint16(30, 0, true);
            ev.setUint16(32, 0, true);
            ev.setUint16(34, 0, true);
            ev.setUint16(36, 0, true);
            ev.setUint32(38, 0, true);
            ev.setUint32(42, offset, true);
            entry.set(name, 46);
            parts.push(head, blob);
            directory.push(entry);
            offset += head.length + bytes.length;
            if (offset > 0xffffffff) throw new Error('The archive is too large (over 4 GB).');
        }
        var size = directory.reduce(function (n, entry) { return n + entry.length; }, 0);
        var end = new Uint8Array(22);
        var dv = new DataView(end.buffer);
        dv.setUint32(0, 0x06054b50, true);
        dv.setUint16(4, 0, true);
        dv.setUint16(6, 0, true);
        dv.setUint16(8, files.length, true);
        dv.setUint16(10, files.length, true);
        dv.setUint32(12, size, true);
        dv.setUint32(16, offset, true);
        dv.setUint16(20, 0, true);
        return new Blob(parts.concat(directory, [end]), { type: 'application/zip' });
    }

    return {
        R: R,
        MAX_LAT: MAX_LAT,
        RESIDUAL_WARNING_PX: RESIDUAL_WARNING_PX,
        MAX_EXPORT_EDGE: MAX_EXPORT_EDGE,
        MAX_EXPORT_PIXELS: MAX_EXPORT_PIXELS,
        WKT_3857: WKT_3857,
        WKT_4326: WKT_4326,
        /* projections + CRS */
        toMercator: toMercator,
        fromMercator: fromMercator,
        toMercatorBbox: toMercatorBbox,
        fromMercatorBbox: fromMercatorBbox,
        toUtm: toUtm,
        suggestUtmEpsg: suggestUtmEpsg,
        utmZoneOf: utmZoneOf,
        projectTo: projectTo,
        crsLabel: crsLabel,
        parseCrsSetting: parseCrsSetting,
        resolveCrs: resolveCrs,
        /* georeferencing */
        makeGeoref: makeGeoref,
        georefFromBbox: georefFromBbox,
        georefFromProjector: georefFromProjector,
        georefForMercatorGrid: georefForMercatorGrid,
        georefFromMercatorAffine: georefFromMercatorAffine,
        worldFileFor: worldFileFor,
        modelTransformationFor: modelTransformationFor,
        geoKeyDirectoryFor: geoKeyDirectoryFor,
        crsWkt: crsWkt,
        residualWarning: residualWarning,
        /* writers */
        writeTiff: writeTiff,
        encodeFloat32GeoTiff: encodeFloat32GeoTiff,
        embedImageMetadata: embedImageMetadata,
        /* elevation */
        terrariumToElevation: terrariumToElevation,
        terrainrgbToElevation: terrainrgbToElevation,
        lonLatToTileXY: lonLatToTileXY,
        tileXYToLonLat: tileXYToLonLat,
        pickZoom: pickZoom,
        exportOutputSize: exportOutputSize,
        resampleMosaic: resampleMosaic,
        exportElevation: exportElevation,
        demSource: demSource,
        viewFootprint: viewFootprint,
        /* snapshot */
        captureView: captureView,
        canvasToBlob: canvasToBlob,
        copyToClipboard: copyToClipboard,
        saveBlob: saveBlob,
        exportStamp: exportStamp,
        defaultExportName: defaultExportName,
        /* every layer */
        layerCatalog: layerCatalog,
        coverageProblems: coverageProblems,
        /* The tile reader of one catalogue entry — what exportLayer uses. */
        tilePlan: function (entry) { return entry.route === 'live' ? liveTilePlan(entry) : registryTilePlan(entry); },
        exportRaster: exportRaster,
        exportLayer: exportLayer,
        zipStore: zipStore,
        fillTemplate: fillTemplate,
        vectorCollection: vectorCollection,
        stringifyCollection: stringifyCollection,
        imageProjector: imageProjector,
        fetchBytes: fetchBytes,
        slug: slug
    };
});
