/* DetectLab — premium LIDAR Scanner (worldwide)
 * Reads data/lidar_scanner_points.csv as WGS 84 / EPSG:4326 latitude and
 * longitude. English and Romanian CSV headers are normalized while loading;
 * legacy EPSG:4936 ECEF X/Y/Z files remain supported by lidar-geo.js.
 * The DEM detector engines (ADAF / Tumulus / Prospector / Vilbig) work in
 * every country, and every result — catalogue or detected — must pass the
 * 200 m heritage guard: Romanian inventory layers locally, plus the
 * worldwide inventories / Wikidata / OSM archives through
 * js/lidar-scanner-heritage.js.
 */
(function () {
    'use strict';
    var DATA_URL = 'data/lidar_scanner_points.csv?v=20261104-remove-fortification-45-90249';
    /* Heritage guard distance: nothing is ever identified within this
       radius of a known heritage feature — the Romanian inventory
       layers below, or (via js/lidar-scanner-heritage.js) the worldwide
       inventories / Wikidata / OSM archives. */
    var HERITAGE_RADIUS_M = 200;

    /* Coordonate retrase explicit din catalogul LIDAR Scanner. Filtrul rămâne
       lângă pipeline-ul de încărcare chiar dacă rândurile nu mai există în CSV:
       astfel nici o copie veche/cache-uită sau o regenerare ulterioară a
       fișierului nu le poate readuce pe hartă. Toleranța acoperă precizia de
       cinci zecimale cu care au fost raportate punctele (~1 m). */
    var REMOVED_SCANNER_POINTS = [
        [46.09811, 23.55539],
        [46.09201, 23.54846],
        [46.09234, 23.54366],
        [46.12036, 23.52000],
        [46.01570, 23.49656],
        // Fortificația de la 45.90249, 23.56876 (rândul 94 din CSV), retrasă
        // la cererea utilizatorului. Rămâne în blacklist și după ștergerea
        // rândului, ca o regenerare a CSV-ului să nu o readucă pe hartă.
        [45.90249, 23.56876]
    ];
    var REMOVED_POINT_TOLERANCE_DEG = 0.00001;

    function isRemovedScannerPoint(record) {
        if (!record || !isFinite(record.lat) || !isFinite(record.lon)) return false;
        for (var i = 0; i < REMOVED_SCANNER_POINTS.length; i++) {
            var removed = REMOVED_SCANNER_POINTS[i];
            if (Math.abs(record.lat - removed[0]) <= REMOVED_POINT_TOLERANCE_DEG &&
                Math.abs(record.lon - removed[1]) <= REMOVED_POINT_TOLERANCE_DEG) {
                return true;
            }
        }
        return false;
    }
    var map = null, resultsLayer = null, selectedMarker = null, selectionCircle = null;
    var points = [], selected = null, active = false, scanning = false, pointsPromise = null;
    /* The points of the last completed scan, in the order they were drawn.
       This is the data the 3D bridge below hands to the mirror: the 2D
       result rings are L.circle objects, whose toGeoJSON() is only the
       centre point, so without the bridge the 3D view drew every result
       as a 100-PIXEL dot (the metre radius read as screen pixels) and the
       search circle as a disc thousands of pixels wide. */
    var resultPoints = [];

    // ── Selection circle styling ──────────────────────────────────────────
    // Two styles, because redrawing the search circle is the single most
    // expensive thing this layer does on a phone. At high zoom a 50 km radius
    // is over a million CSS pixels across, so every repaint has to rasterize a
    // giant dashed arc AND composite a translucent fill over the whole map —
    // and in the installed PWA that fill also sits under the layer panel's
    // backdrop-filter, forcing the blur to be recomputed as well. While the
    // user is dragging the distance slider we therefore draw the circle as a
    // plain outline (no dash pattern, no fill) and only restore the full
    // decoration once the drag ends.
    var CIRCLE_STYLE_IDLE = {
        color: '#8cff66', weight: 1.8, dashArray: '5 6',
        fill: true, fillColor: '#39ff14', fillOpacity: 0.05, opacity: 0.85
    };
    var CIRCLE_STYLE_DRAG = {
        color: '#8cff66', weight: 2, dashArray: null,
        fill: false, fillColor: '#39ff14', fillOpacity: 0, opacity: 0.95
    };

    // ── Scanner panes: everything the scanner draws sits above the LIDAR ──
    // The LIDAR imagery lives on `pane_lidar` (z-index 610, created in
    // map-app.js). Leaflet's stock panes are all *below* that: overlays (where
    // circles are drawn) are 400 and markers are 600, so with a LIDAR sub-layer
    // switched on, the search pin and the scan results were painted underneath
    // the terrain tiles and effectively disappeared — exactly what the operator
    // needs to see while reading a hillshade.
    //
    // Three dedicated panes are used instead, stacked above every LIDAR layer
    // (and above the other historical rasters at 615-651) but still below the
    // measurement pane (700) and the iOS overlay (1000):
    //
    //   655  circles  — search radius + result rings
    //   660  pin      — the search point marker
    //   665  tags     — permanent category labels and the pin's own tooltip
    //
    // Labels sit above the pin so a tag is never clipped by the pulsing dot.
    var PANE_CIRCLES = 'pane_lidar_scanner_shapes';
    var PANE_PIN = 'pane_lidar_search_pin';
    var PANE_TAGS = 'pane_lidar_scanner_tags';

    // pointerEvents is deliberate on the circles pane. Its canvas renderer is a
    // single element the size of the viewport, and Leaflet's stylesheet only
    // neutralises pointer events for `.leaflet-pane > svg path`, never for
    // `.leaflet-pane > canvas`. Sitting at 655 the canvas would therefore
    // intercept every click over the whole map and starve the interactive
    // layers underneath it (pane_patrimoniu 620, pane_uat 402, the markers at
    // 600 …) — the same reason map-app.js sets pointerEvents='none' on its own
    // raster panes. The interactive result rings are unaffected: pointer-events
    // is re-enabled per element, and Leaflet's stylesheet already does that for
    // `.leaflet-pane > svg path.leaflet-interactive`, which is exactly why
    // makeResult keeps the rings on the SVG renderer. The pin and tag panes
    // keep normal pointer handling: they are small DOM elements, not
    // full-viewport surfaces.
    var SCANNER_PANES = [
        [PANE_CIRCLES, 655, 'none'],
        [PANE_PIN, 660, ''],
        [PANE_TAGS, 665, '']
    ];

    function ensureScannerPanes() {
        if (!map || !map.createPane) return false;
        for (var i = 0; i < SCANNER_PANES.length; i++) {
            var name = SCANNER_PANES[i][0];
            if (!map.getPane(name)) map.createPane(name);
            var pane = map.getPane(name);
            if (pane && pane.style) {
                pane.style.zIndex = SCANNER_PANES[i][1];
                pane.style.pointerEvents = SCANNER_PANES[i][2];
            }
        }
        return true;
    }

    // Returns a pane name only when the pane really exists, so a failure to
    // create one degrades to Leaflet's default pane instead of throwing.
    function paneOption(name) {
        return ensureScannerPanes() && map.getPane(name) ? name : undefined;
    }

    function assignPane(options, name) {
        var pane = paneOption(name);
        if (pane) options.pane = pane;
        return options;
    }

    // A canvas renderer for the search circle. Leaflet's default SVG renderer
    // mutates a DOM path on every setRadius() call, which forces style/layout
    // work in the page on each frame of the drag; canvas just repaints pixels.
    // The renderer is pinned to the scanner's own pane so the canvas itself is
    // composited above the LIDAR tiles.
    var circleRenderer = null;
    function circleRendererOption() {
        if (!circleRenderer && typeof L !== 'undefined' && L.canvas) {
            circleRenderer = L.canvas(assignPane({ padding: 0.3 }, PANE_CIRCLES));
        }
        return circleRenderer;
    }

    var raf = (typeof window !== 'undefined' && window.requestAnimationFrame &&
        window.requestAnimationFrame.bind(window)) || function (fn) { return setTimeout(fn, 16); };
    function distance(a, b) {
        var R = 6371000, p = Math.PI / 180, dLat = (b.lat-a.lat)*p, dLng = (b.lng-a.lng)*p;
        var x = Math.sin(dLat/2) ** 2 + Math.cos(a.lat*p)*Math.cos(b.lat*p)*Math.sin(dLng/2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1-x));
    }
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
    function normalizeHeader(value) {
        var key = String(value == null ? '' : value).replace(/^\uFEFF/, '').trim().toLowerCase();
        if (key.normalize) key = key.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        var aliases = {
            lat: 'lat', latitude: 'lat', latitudine: 'lat',
            lon: 'lon', lng: 'lon', longitude: 'lon', longitudine: 'lon',
            category: 'category', categorie: 'category', categoria: 'category',
            descriere: 'category', description: 'category',
            name: 'name', nume: 'name', denumire: 'name',
            id: 'id', fid: 'id', x: 'X', y: 'Y', z: 'Z'
        };
        return aliases[key] || String(value == null ? '' : value).trim();
    }
    function csvNumber(value) {
        return parseFloat(String(value == null ? '' : value).trim().replace(',', '.'));
    }
    function parseCsv(text) {
        var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(function (line) {
            return line.trim();
        });
        if (!lines.length) return [];

        var sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
        function row(line) {
            var out = [], current = '', quoted = false;
            for (var i = 0; i < line.length; i++) {
                var character = line[i];
                if (character === '"') {
                    if (quoted && line[i + 1] === '"') {
                        current += '"';
                        i++;
                    } else {
                        quoted = !quoted;
                    }
                } else if (character === sep && !quoted) {
                    out.push(current.trim());
                    current = '';
                } else {
                    current += character;
                }
            }
            out.push(current.trim());
            return out;
        }

        var headers = row(lines[0]).map(normalizeHeader);
        return lines.slice(1).map(function (line, index) {
            var values = row(line);
            var record = {};
            headers.forEach(function (header, column) {
                record[header] = values[column] == null ? '' : values[column];
            });
            record.category = record.category || 'Uncategorized';
            record.name = record.name || '';
            record.id = record.id || String(index + 1);
            ['lat', 'lon', 'X', 'Y', 'Z'].forEach(function (key) {
                if (record[key] !== undefined) record[key] = csvNumber(record[key]);
            });
            return record;
        });
    }
    // ── Heritage exclusion index ──────────────────────────────────────────
    // Scan results are filtered against every known heritage geometry (layers
    // 0/5/6 — tens of thousands of features nationwide). The original code
    // rebuilt that whole flat geometry list *inside* the per-result filter and
    // then walked every ring of every feature, so the cost was
    // results × features × vertices. At a 10 km radius that is slow but
    // survivable; at 50 km the result count grows roughly with the square of
    // the distance, and on a phone the main thread simply stopped responding.
    //
    // Instead the geometries are flattened once, given a bounding box padded
    // by the exclusion radius, and dropped into a coarse lat/lng grid. A
    // result then only tests the handful of geometries in its own cell.
    var GRID_DEG = 0.05; // ~5.5 km cells — comfortably larger than HERITAGE_RADIUS_M
    var heritageIndex = null;

    function cellKey(lat, lng) {
        return Math.floor(lat / GRID_DEG) + ':' + Math.floor(lng / GRID_DEG);
    }

    function eachCoordinate(geometry, visit) {
        var coords = geometry.coordinates;
        if (!coords) return;
        if (geometry.type === 'Point') { visit(coords); return; }
        if (geometry.type === 'MultiPoint' || geometry.type === 'LineString') { coords.forEach(visit); return; }
        if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString') {
            coords.forEach(function (ring) { (ring || []).forEach(visit); });
            return;
        }
        if (geometry.type === 'MultiPolygon') {
            coords.forEach(function (polygon) {
                (polygon || []).forEach(function (ring) { (ring || []).forEach(visit); });
            });
        }
    }

    function heritageEntry(geometry) {
        var minLat = Infinity, minLng = Infinity, maxLat = -Infinity, maxLng = -Infinity, count = 0;
        eachCoordinate(geometry, function (c) {
            if (!c || !isFinite(c[0]) || !isFinite(c[1])) return;
            count++;
            if (c[1] < minLat) minLat = c[1];
            if (c[1] > maxLat) maxLat = c[1];
            if (c[0] < minLng) minLng = c[0];
            if (c[0] > maxLng) maxLng = c[0];
        });
        if (!count) return null;

        // Rings, pre-flattened once so the point-in-polygon test never has to
        // rebuild them per candidate result.
        var rings = [];
        if (geometry.type === 'Polygon') rings = geometry.coordinates || [];
        else if (geometry.type === 'MultiPolygon') {
            (geometry.coordinates || []).forEach(function (polygon) {
                rings = rings.concat(polygon || []);
            });
        }
        return {
            type: geometry.type,
            coordinates: geometry.coordinates,
            rings: rings,
            minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng
        };
    }

    function buildHeritageIndex() {
        var data = window._localLayerData || {};
        // Rebuild only when the underlying layer objects change (they are
        // replaced wholesale when map-app.js finishes loading them).
        if (heritageIndex && heritageIndex.refs[0] === data[0] &&
            heritageIndex.refs[5] === data[5] && heritageIndex.refs[6] === data[6]) {
            return heritageIndex;
        }

        var cells = Object.create(null);
        // Pad the bbox by the exclusion radius so a result just outside a
        // geometry still lands in a cell that contains it.
        var padLat = HERITAGE_RADIUS_M / 111320 + 1e-9;

        [0, 5, 6].forEach(function (id) {
            var features = (data[id] && data[id].features) || [];
            for (var i = 0; i < features.length; i++) {
                var geometry = features[i] && features[i].geometry;
                if (!geometry) continue;
                var entry = heritageEntry(geometry);
                if (!entry) continue;

                var padLng = padLat / Math.max(Math.cos(((entry.minLat + entry.maxLat) / 2) * Math.PI / 180), 0.2);
                var latFrom = Math.floor((entry.minLat - padLat) / GRID_DEG);
                var latTo = Math.floor((entry.maxLat + padLat) / GRID_DEG);
                var lngFrom = Math.floor((entry.minLng - padLng) / GRID_DEG);
                var lngTo = Math.floor((entry.maxLng + padLng) / GRID_DEG);

                // Guard against a malformed nationwide geometry carpeting the
                // whole grid; such a feature is kept in a global bucket.
                if ((latTo - latFrom + 1) * (lngTo - lngFrom + 1) > 4096) {
                    (cells['*'] || (cells['*'] = [])).push(entry);
                    continue;
                }
                for (var la = latFrom; la <= latTo; la++) {
                    for (var ln = lngFrom; ln <= lngTo; ln++) {
                        var key = la + ':' + ln;
                        (cells[key] || (cells[key] = [])).push(entry);
                    }
                }
            }
        });

        heritageIndex = { cells: cells, refs: { 0: data[0], 5: data[5], 6: data[6] } };
        return heritageIndex;
    }

    function pointInRing(p, ring) { var inside=false; for(var i=0,j=ring.length-1;i<ring.length;j=i++){var a=ring[i],b=ring[j], yi=a[1],yj=b[1], xi=a[0],xj=b[0]; if(((yi>p.lat)!==(yj>p.lat))&&p.lng<(xj-xi)*(p.lat-yi)/(yj-yi)+xi)inside=!inside;} return inside; }

    function entryExcludes(p, entry) {
        // Cheap bbox reject before any trigonometry.
        var padLat = HERITAGE_RADIUS_M / 111320;
        var padLng = padLat / Math.max(Math.cos(p.lat * Math.PI / 180), 0.2);
        if (p.lat < entry.minLat - padLat || p.lat > entry.maxLat + padLat ||
            p.lng < entry.minLng - padLng || p.lng > entry.maxLng + padLng) {
            return false;
        }
        if (entry.type === 'Point') {
            var c = entry.coordinates;
            return distance(p, { lat: c[1], lng: c[0] }) <= HERITAGE_RADIUS_M;
        }
        if (entry.type === 'MultiPoint') {
            return (entry.coordinates || []).some(function (mc) {
                return distance(p, { lat: mc[1], lng: mc[0] }) <= HERITAGE_RADIUS_M;
            });
        }
        var rings = entry.rings;
        for (var i = 0; i < rings.length; i++) {
            if (pointInRing(p, rings[i])) return true;
        }
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r] || [];
            for (var v = 0; v < ring.length; v++) {
                if (distance(p, { lat: ring[v][1], lng: ring[v][0] }) <= HERITAGE_RADIUS_M) return true;
            }
        }
        return false;
    }

    function isNearHeritage(p) {
        var index = buildHeritageIndex();
        var candidates = index.cells[cellKey(p.lat, p.lng)];
        if (candidates) {
            for (var i = 0; i < candidates.length; i++) {
                if (entryExcludes(p, candidates[i])) return true;
            }
        }
        var global = index.cells['*'];
        if (global) {
            for (var g = 0; g < global.length; g++) {
                if (entryExcludes(p, global[g])) return true;
            }
        }
        return false;
    }

    /* ── Worldwide heritage guard (js/lidar-scanner-heritage.js) ─────────
     * The index above is synchronous and covers only the Romanian
     * inventory layers (0/5/6). The same 200 m rule is re-checked
     * asynchronously against the global heritage PMTiles — national and
     * regional inventories, Wikidata, OSM destroyed/damaged, OSM — so
     * the scanner is safe to run in every country. Fail-open: when the
     * guard module, the pmtiles library or an archive is unavailable,
     * the locally-filtered list stands and `unavailable` is set so the
     * status line can say the check could not run. */
    function applyGlobalHeritageGuard(list, onProgress) {
        var guard = window.DetectLabHeritageExclusion;
        if (!guard || typeof guard.filterPoints !== 'function') {
            return Promise.resolve({ points: list, excluded: 0, unavailable: false });
        }
        return guard.filterPoints(list, {
            radiusM: HERITAGE_RADIUS_M,
            onProgress: onProgress
        }).then(function (res) {
            return {
                points: res.points,
                excluded: res.excluded || 0,
                unavailable: !res.ok || (res.failedSources && res.failedSources.length > 0)
            };
        }).catch(function () {
            return { points: list, excluded: 0, unavailable: true };
        });
    }

    function heritageStatusSuffix(excluded, unavailable) {
        var suffix = '';
        if (excluded > 0)
            suffix += ' · ' + excluded + ' excluded near heritage (<200 m) / eliminați lângă patrimoniu (<200 m)';
        if (unavailable)
            suffix += ' · heritage check unavailable / verificarea de patrimoniu indisponibilă';
        return suffix;
    }
    // Result label offset, in pixels above the site.
    //
    // This MUST stay small and constant. A tooltip offset is measured in screen
    // pixels, while the result circle is measured in metres, so the two scale
    // differently: the circle doubles on screen with every zoom level, a pixel
    // offset never changes. The old -98 px offset therefore drifted against the
    // site it labels — at z12 it floated ~2.6 km (94 px) above the circle, and
    // past z17 it sank inside it. Anchoring the label a few pixels above the
    // centre keeps it locked onto its site at every zoom level.
    var RESULT_RADIUS_M = 100;
    var RESULT_LABEL_OFFSET = [0, -14];

    /* ── 3D bridge (js/map3d-mirror.js → js/map3d-terrain.js) ──────────────
     * Same pattern as the Archeological Report: the scanner's groups offer
     * their geometry as ground shapes through `_dl3dFeatures()` and their
     * 2D children are marked `_dl3dSkip`, so the mirror carries each result
     * exactly once, as a 100 m ground ring (32-segment polygon, the same
     * construction the other analysis layers use) plus a centre point
     * carrying the label and the popup. The search selection gets the same
     * treatment: a ground polygon for the chosen radius plus the centre
     * point, instead of a pixel disc that covered the whole 3D view. */
    var CIRCLE_SEGMENTS_3D = 32;

    function groundRing3d(lat, lng, radiusM) {
        var ring = [];
        var latRad = lat * Math.PI / 180;
        var dLat = radiusM / 111320;
        var dLng = radiusM / (111320 * Math.max(Math.abs(Math.cos(latRad)), 0.2));
        for (var i = 0; i < CIRCLE_SEGMENTS_3D; i++) {
            var a = (i / CIRCLE_SEGMENTS_3D) * Math.PI * 2;
            ring.push([lng + Math.sin(a) * dLng, lat + Math.cos(a) * dLat]);
        }
        ring.push(ring[0].slice());
        return ring;
    }

    /* ADAF segmentation footprints arrive as [lat, lng] rings (outer ring
     * plus optional holes) traced from the relief itself. They cross into
     * 3D as GeoJSON rings ([lng, lat], closed); a result without a usable
     * footprint keeps the old ground-circle geometry. */
    /* Detector responses cross a JSON/API boundary.  They may contain
     * numeric coordinates as strings; Leaflet accepts those in a
     * polygon, but calling toFixed()/using them in GeoJSON does not.  Keep
     * the bridge total: normalise valid numbers and reject malformed rings
     * instead of allowing one bad vertex to take the whole 3D result away. */
    function finiteNumber(value) {
        if (typeof value !== 'number' && typeof value !== 'string') return null;
        if (typeof value === 'string' && !value.trim()) return null;
        var number = Number(value);
        return isFinite(number) ? number : null;
    }

    function resultCentre(p) {
        if (!p) return null;
        var lat = finiteNumber(p.lat);
        var lng = finiteNumber(p.lng);
        if (lng === null) lng = finiteNumber(p.lon);
        if (lat === null || lng === null) return null;
        return { lat: lat, lng: lng };
    }

    function normaliseFootprintRing(ring) {
        if (!Array.isArray(ring)) return [];
        var out = [];
        for (var i = 0; i < ring.length; i++) {
            var pt = ring[i];
            if (!Array.isArray(pt) || pt.length < 2) continue;
            var lat = finiteNumber(pt[0]), lng = finiteNumber(pt[1]);
            if (lat === null || lng === null) continue;
            out.push([lat, lng]);
        }
        return out;
    }

    function hasFootprint(p) {
        return !!(p && Array.isArray(p.footprint) && normaliseFootprintRing(p.footprint).length >= 4);
    }

    function footprintRing3d(ring) {
        var points = normaliseFootprintRing(ring), out = [];
        for (var i = 0; i < points.length; i++) {
            out.push([points[i][1], points[i][0]]);
        }
        if (out.length >= 3) {
            var first = out[0], last = out[out.length - 1];
            if (first[0] !== last[0] || first[1] !== last[1]) out.push(first.slice());
        }
        return out;
    }

    function resultGeometry3d(p) {
        var centre = resultCentre(p);
        if (!centre) return null;
        if (p.lines) {
            return { type: 'MultiLineString', coordinates: p.lines.map(function (l) {
                return l.map(function (q) { return [q[1], q[0]]; });
            }) };
        }
        if (hasFootprint(p)) {
            var coords = [footprintRing3d(p.footprint)];
            if (coords[0].length >= 4 && Array.isArray(p.footprintHoles)) {
                p.footprintHoles.forEach(function (hole) {
                    var r = footprintRing3d(hole);
                    if (r.length >= 4) coords.push(r);
                });
            }
            if (coords[0].length >= 4) return { type: 'Polygon', coordinates: coords };
        }
        return { type: 'Polygon', coordinates: [groundRing3d(centre.lat, centre.lng, p.radiusM > 0 ? p.radiusM : RESULT_RADIUS_M)] };
    }

    function feature3d(geometry, properties) {
        return { type: 'Feature', properties: properties, geometry: geometry };
    }

    function resultPopupHtml(p, centreLat, centreLng) {
        // Traseu Google Maps: destinația e ÎNTOTDEAUNA centrul inelului de
        // rezultat (p.lat/p.lng), nu marginea lui — cererea „în cadrul
        // razelor mai mari, traseul va fi către centrul lor”.
        var centre = resultCentre(p);
        var lat = finiteNumber(centreLat === undefined ? (centre && centre.lat) : centreLat);
        var lng = finiteNumber(centreLng === undefined ? (centre && centre.lng) : centreLng);
        var validCentre = lat !== null && lng !== null;
        var gmapsBtn = validCentre && (window.DetectLabDirections && window.DetectLabDirections.buttonHtml)
            ? window.DetectLabDirections.buttonHtml(lat, lng)
            : '';
        var coordinates = validCentre ? lat.toFixed(5) + ', ' + lng.toFixed(5) : 'Coordonate indisponibile';
        return '<strong>' + esc(p && p.category) + '</strong>' + (p && p.name ? '<br>' + esc(p.name) : '') +
            '<br><small>' + coordinates + '</small>' +
            (gmapsBtn ? '<div style="margin-top:4px">' + gmapsBtn + '</div>' : '');
    }

    function syncScanner3d() {
        try {
            var m3d = window.DetectLabMap3D;
            if (m3d && typeof m3d.isOpen === 'function' && m3d.isOpen() && typeof m3d.syncLayers === 'function') {
                m3d.syncLayers();
            }
        } catch (e) { /* ignore */ }
    }

    /* Stamp-cached bridge result, so the 1.5 s mirror poll re-uploads the
       GeoJSON only when the drawn geometry actually changed. */
    function cachedBridge(cache, stamp, build) {
        if (cache.stamp === stamp && cache.value) return cache.value;
        var value = build();
        cache.stamp = stamp;
        cache.value = value;
        return value;
    }

    var _results3dCache = { stamp: '', value: null };
    function scannerResultsFeatures3d() {
        if (!resultPoints.length) return null;
        var stamp = 'lidar-scanner-results|' + resultPoints.map(function (p) {
            var centre = resultCentre(p), fp = '';
            if (hasFootprint(p)) {
                var ring = normaliseFootprintRing(p.footprint), f0 = ring[0];
                fp = '|fp' + ring.length + '@' + f0[0].toFixed(6) + ',' + f0[1].toFixed(6);
            }
            if (p && p.lines) fp = '|ln' + p.lines[0].length + '@' + p.lines[0][0].join(',');
            return (centre ? centre.lat.toFixed(6) : 'invalid') + ',' +
                (centre ? centre.lng.toFixed(6) : 'invalid') + ',' + ((p && p.category) || '') + ',' +
                (p && p.radiusM > 0 ? p.radiusM : RESULT_RADIUS_M) + fp;
        }).join(';');
        return cachedBridge(_results3dCache, stamp, function () {
            var features = [];
            resultPoints.forEach(function (p) {
                var centre = resultCentre(p), geometry = resultGeometry3d(p);
                if (!centre || !geometry) return;
                var popup = resultPopupHtml(p, centre.lat, centre.lng);
                var stroke3d = p.color || '#8cff66';
                var fill3d = p.color || '#39ff14';
                features.push(feature3d(
                    geometry,
                    {
                        kind: 'lidar-result', color: stroke3d, fillColor: fill3d,
                        fillOpacity: 0.11, opacity: 0.98, weight: 2,
                        lat: centre.lat, lng: centre.lng, popup: popup
                    }
                ));
                features.push(feature3d(
                    { type: 'Point', coordinates: [centre.lng, centre.lat] },
                    {
                        kind: 'lidar-result-point', color: stroke3d, fillColor: fill3d,
                        fillOpacity: 0.95, opacity: 1, radius: 5,
                        lat: centre.lat, lng: centre.lng, label: p.relief ? '' : String(p.category || ''), popup: popup
                    }
                ));
            });
            if (!features.length) return null;
            return {
                geojson: { type: 'FeatureCollection', features: features },
                paints: {
                    line: { 'line-color': '#8cff66', 'line-width': 2, 'line-opacity': 0.98, 'line-dasharray': [1, 2] },
                    fill: { 'fill-color': '#39ff14', 'fill-opacity': 0.11 },
                    circle: {
                        'circle-radius': 5, 'circle-color': '#39ff14',
                        'circle-stroke-color': '#8cff66', 'circle-stroke-width': 1.5,
                        'circle-stroke-opacity': 0.98, 'circle-opacity': 0.95
                    },
                    layout: {}
                },
                stamp: stamp,
                label: 'LiDAR Scanner'
            };
        });
    }

    var _selection3dCache = { stamp: '', value: null };
    function scannerSelectionFeatures3d() {
        var centre = resultCentre(selected);
        if (!centre) return null;
        var radiusM = NaN;
        if (selectionCircle && typeof selectionCircle.getRadius === 'function') {
            try { radiusM = Number(selectionCircle.getRadius()); } catch (e) { radiusM = NaN; }
        }
        if (!(radiusM > 0)) {
            var slider = document.getElementById('lidarScannerDistance');
            radiusM = slider ? parseInt(slider.value, 10) * 1000 : NaN;
        }
        if (!(radiusM > 0)) return null;
        var stamp = 'lidar-scanner-selection|' + centre.lat.toFixed(6) + '|' + centre.lng.toFixed(6) + '|' + radiusM;
        return cachedBridge(_selection3dCache, stamp, function () {
            var features = [
                feature3d(
                    { type: 'Polygon', coordinates: [groundRing3d(centre.lat, centre.lng, radiusM)] },
                    {
                        kind: 'radius', color: CIRCLE_STYLE_IDLE.color,
                        fillColor: CIRCLE_STYLE_IDLE.fillColor,
                        fillOpacity: CIRCLE_STYLE_IDLE.fillOpacity,
                        opacity: CIRCLE_STYLE_IDLE.opacity, weight: CIRCLE_STYLE_IDLE.weight
                    }
                ),
                feature3d(
                    { type: 'Point', coordinates: [centre.lng, centre.lat] },
                    {
                        kind: 'lidar-search-point', color: '#ffffff', fillColor: '#39ff14',
                        fillOpacity: 0.95, opacity: 1, radius: 6,
                        label: centre.lat.toFixed(4) + ', ' + centre.lng.toFixed(4)
                    }
                )
            ];
            return {
                geojson: { type: 'FeatureCollection', features: features },
                paints: {
                    line: {
                        'line-color': CIRCLE_STYLE_IDLE.color,
                        'line-width': CIRCLE_STYLE_IDLE.weight,
                        'line-opacity': CIRCLE_STYLE_IDLE.opacity,
                        'line-dasharray': [2, 2]
                    },
                    fill: { 'fill-color': CIRCLE_STYLE_IDLE.fillColor, 'fill-opacity': CIRCLE_STYLE_IDLE.fillOpacity },
                    circle: {
                        'circle-radius': 6, 'circle-color': '#39ff14',
                        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5,
                        'circle-stroke-opacity': 1, 'circle-opacity': 0.95
                    },
                    layout: {}
                },
                stamp: stamp,
                label: 'LiDAR Scanner'
            };
        });
    }

    function attachResults3d(group) {
        if (!group || group._dl3dFeatures) return;
        group.options = group.options || {};
        group.options.name = 'LiDAR Scanner';
        group._dl3dFeatures = scannerResultsFeatures3d;
    }

    function makeResult(p) {
        // Result rings stay on Leaflet's SVG renderer on purpose. They are
        // clickable (they carry a popup), and the circles pane is
        // pointer-events:none so its full-viewport canvas cannot steal clicks
        // from the layers below. Leaflet's own stylesheet re-enables hits for
        // `.leaflet-pane > svg path.leaflet-interactive`, so an SVG ring is
        // still clickable inside that pane while a canvas-drawn one would not
        // be — canvas has no such rule and cannot opt back in per shape.
        // A scan returns at most a few dozen rings, so the DOM cost is small;
        // the perf-critical shape is the search circle resized on every frame
        // of the distance drag, and that one keeps the canvas renderer.
        /* Relief-scan results carry their own outline (a polygon, or lines for
         * banks and ditches) and colour; catalogue points keep the circle. */
        var resultStroke = p.color || '#8cff66';
        var resultFill = p.color || '#39ff14';
        var resultFillOpacity = .11;
        var shape, centre = resultCentre(p);
        if (p.lines && typeof L.polyline === 'function') {
            shape = L.polyline(p.lines, assignPane({color:resultStroke,weight:3,opacity:.98,interactive:true}, PANE_CIRCLES));
        } else if (hasFootprint(p) && typeof L.polygon === 'function') {
            var rings = [normaliseFootprintRing(p.footprint)];
            if (Array.isArray(p.footprintHoles)) {
                p.footprintHoles.forEach(function (hole) {
                    var ring = normaliseFootprintRing(hole);
                    if (ring.length >= 4) rings.push(ring);
                });
            }
            var polyOptions = assignPane({color:resultStroke,weight:2,dashArray:'3 6',fillColor:resultFill,fillOpacity:resultFillOpacity,opacity:.98,interactive:true}, PANE_CIRCLES);
            shape = L.polygon(rings, polyOptions);
        } else {
            var resultOptions = assignPane({radius:(p.radiusM > 0 ? p.radiusM : RESULT_RADIUS_M),color:resultStroke,weight:2,dashArray:'3 6',fillColor:resultFill,fillOpacity:resultFillOpacity,opacity:.98,interactive:true}, PANE_CIRCLES);
            shape = L.circle(centre ? [centre.lat,centre.lng] : [p.lat,p.lng],resultOptions);
        }
        /* The ring reaches 3D only through the results group's ground
           bridge (scannerResultsFeatures3d): mirrored on its own, an
           L.circle is just its centre point with the metre radius read as
           pixels, and Leaflet also lists group children individually, so
           the ring would be carried twice. */
        shape._dl3dSkip = true;
        /* Catalogue results keep their label on screen; a Relief-scan returns
           far too many shapes for that, so its labels appear on hover/tap. */
        shape.bindTooltip('<span class="lidar-result-tag"><b>Category / Categoria</b><br>'+esc(p.category)+'</span>',assignPane({permanent:!p.relief,direction:'top',offset:RESULT_LABEL_OFFSET,className:'lidar-result-tooltip'}, PANE_TAGS));
        shape.bindPopup(resultPopupHtml(p)); return shape;
    }
    function setStatus(s) { var e=document.getElementById('lidarScannerStatus'); if(e)e.textContent=s; }
    function updateRunButtonVisibility(show) {
        if (show === undefined) show = !!selected;
        var btn = document.getElementById('lidarScannerRun');
        if (btn) {
            if (btn.style) btn.style.display = show ? '' : 'none';
            if (btn.classList && typeof btn.classList.toggle === 'function') {
                btn.classList.toggle('is-hidden', !show);
            }
        }
        try {
            if (window.DetectLabVerticalOpacity && typeof window.DetectLabVerticalOpacity.refreshDock === 'function') {
                window.DetectLabVerticalOpacity.refreshDock();
            }
        } catch (e) {}
    }
    function drawSelection(ll) {
        selected = ll;
        try { window._dlSearchAreaPin = { lat: ll.lat, lng: ll.lng }; } catch (e) {}
        updateRunButtonVisibility(true);
        if (selectedMarker) map.removeLayer(selectedMarker);
        if (selectionCircle) map.removeLayer(selectionCircle);
        var searchIcon = L.divIcon({
            className: 'lidar-search-marker-wrapper',
            html: '<div class="lidar-search-marker" title="Search Point / Punct Căutare"><div class="lidar-search-pulse"></div><div class="lidar-search-dot"></div></div>',
            iconSize: [26, 26],
            iconAnchor: [13, 13]
        });
        selectedMarker = L.marker(ll, assignPane({
            icon: searchIcon,
            zIndexOffset: 2000,
            interactive: true
        }, PANE_PIN)).addTo(map);
        /* The pulsing pin is HTML with no SVG glyph: mirrored on its own it
           degrades to a text label with no dot. The selection circle's 3D
           bridge already carries the centre point, so the marker itself
           stays 2D-only. */
        selectedMarker._dl3dSkip = true;
        selectedMarker.bindTooltip('<span class="lidar-result-tag"><b>Search Point / Punct căutare</b><br>' + ll.lat.toFixed(4) + ', ' + ll.lng.toFixed(4) + '</span>', assignPane({
            direction: 'top',
            offset: [0, -14],
            className: 'lidar-result-tooltip'
        }, PANE_TAGS));
        var circleOptions = {
            radius: parseInt(document.getElementById('lidarScannerDistance').value, 10) * 1000,
            color: CIRCLE_STYLE_IDLE.color,
            weight: CIRCLE_STYLE_IDLE.weight,
            dashArray: CIRCLE_STYLE_IDLE.dashArray,
            fill: CIRCLE_STYLE_IDLE.fill,
            fillColor: CIRCLE_STYLE_IDLE.fillColor,
            fillOpacity: CIRCLE_STYLE_IDLE.fillOpacity,
            opacity: CIRCLE_STYLE_IDLE.opacity,
            interactive: false
        };
        assignPane(circleOptions, PANE_CIRCLES);
        var renderer = circleRendererOption();
        if (renderer) circleOptions.renderer = renderer;
        selectionCircle = L.circle(ll, circleOptions).addTo(map);
        /* 3D: the selection reaches MapLibre as a ground polygon of the
           chosen radius plus its centre point (scannerSelectionFeatures3d),
           never as the raw L.circle — that mirrored as a point with a
           several-thousand-pixel radius and painted over everything. */
        selectionCircle._dl3dFeatures = scannerSelectionFeatures3d;
        if (selectionCircle.options) selectionCircle.options.name = 'LiDAR Scanner';
        setStatus(ll.lat.toFixed(4) + ', ' + ll.lng.toFixed(4));
        /* Photon reverse label ("România - Brașov" — terrain-viewer style):
           appended when it resolves, only while this exact point is still
           the selection. Absent module/library ⇒ status stays numeric. */
        var photonGeo = photonApi();
        if (photonGeo && typeof photonGeo.reverseLabel === 'function') {
            var pickedLat = ll.lat, pickedLng = ll.lng;
            photonGeo.reverseLabel(pickedLat, pickedLng).then(function (label) {
                if (!label || !selected || selected.lat !== pickedLat || selected.lng !== pickedLng) return;
                setStatus(pickedLat.toFixed(4) + ', ' + pickedLng.toFixed(4) + ' · ' + label);
            }).catch(function () { /* status stays numeric */ });
        }
        syncScanner3d();
    }
    /* ── Relief-scan method ─────────────────────────────────────────────
     * The row's method select switches the Scan button between the CSV
     * catalogue points (default) and Relief-scan (js/lidar-scanner-relief.js):
     * terrain shapes detected inside the same circular radius, rated 1–5
     * stars. Shapes near buildings or recorded heritage are dropped (the
     * detector's own exclusions, then the scanner's 200 m heritage guard) and
     * are never shown. */
    function scannerMode() {
        var sel = document.getElementById('lidarScannerMode');
        var v = sel && sel.value;
        /* 'cross' is what an older cached shell offered instead of Relief-scan. */
        return (v === 'relief' || v === 'cross') ? 'relief' : 'catalog';
    }

    /* Search distance limits per method, in km. */
    var DISTANCE_LIMITS = { catalog: { min: 10, max: 50, start: 10 }, relief: { min: 1, max: 20, start: 3 } };
    var distanceByMode = {}, distanceMode = 'catalog';
    function applyDistanceLimits(mode) {
        var slider = document.getElementById('lidarScannerDistance');
        if (!slider || mode === distanceMode) return;
        var lim = DISTANCE_LIMITS[mode];
        distanceByMode[distanceMode] = +slider.value;
        distanceMode = mode;
        var value = Math.min(lim.max, Math.max(lim.min, distanceByMode[mode] || lim.start));
        slider.min = String(lim.min);
        slider.max = String(lim.max);
        slider.value = String(value);
        if (slider.setAttribute) slider.setAttribute('aria-label', 'Search distance from ' + lim.min + ' to ' + lim.max + ' kilometres');
        var label = document.getElementById('lidarScannerDistanceValue');
        if (label) label.textContent = value + ' km';
        if (selected && selectionCircle) selectionCircle.setRadius(value * 1000);
        syncScanner3d();
    }

    var relief = null;          /* last Relief-scan: {all, result, centre, radiusM, force, excluded} */
    var reliefAbort = null;
    var reliefOpen = null;      /* key of the result whose details are open */
    var RELIEF_MARKS_KEY = 'dl.relief.marks';
    var reliefMarks = null;

    function marks() {
        if (!reliefMarks) {
            try { reliefMarks = JSON.parse(window.localStorage.getItem(RELIEF_MARKS_KEY)) || {}; } catch (e) { reliefMarks = {}; }
        }
        return reliefMarks;
    }
    function saveMarks() { try { window.localStorage.setItem(RELIEF_MARKS_KEY, JSON.stringify(marks())); } catch (e) {} }
    function reliefKey(m) { return m.type + m.lat.toFixed(4) + m.lon.toFixed(4); }
    function starText(n) { return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n); }
    var WHERE = { both: 'both sources / ambele surse', file: 'first source only / doar prima sursă', esri: 'Esri only / doar Esri' };

    /* A detected shape as a scanner result: popup, map outline and 3D bridge. */
    function reliefPoint(m) {
        var api = window.DetectLabReliefScan;
        var f = m.by.file || m.by.esri;
        var lines = f.lines.map(function (l) { return l.map(function (q) { return [q[1], q[0]]; }); });
        var closed = !(f.path || f.line || f.multi);
        var p = {
            lat: m.lat, lng: m.lon, lon: m.lon,
            category: api.name(m) + ' · ' + starText(m.stars),
            name: api.sizeText(m) + ' · ' + m.relief.toFixed(1) + ' m ' + (m.sign < 0 ? 'deep' : 'high') + ' · ' + WHERE[m.where] + ' · verify in the field',
            radiusM: Math.max(10, m.size / 2),
            color: m.sign < 0 ? '#59b7ff' : m.sign > 0 ? '#ff9a4d' : '#8cff66',
            relief: m, key: reliefKey(m)
        };
        if (closed) p.footprint = lines[0]; else p.lines = lines;
        return p;
    }

    function reliefHeld() { return !!relief && relief.result.failed.length > 0 && !relief.force; }

    function reliefVisible() {
        if (!relief || reliefHeld()) return [];
        var stars = +((document.getElementById('lidarReliefStars') || {}).value || 3);
        var type = (document.getElementById('lidarReliefType') || {}).value || '';
        return relief.all.filter(function (p) {
            var m = p.relief;
            if (type === 'check') return (marks()[p.key] || {}).s === 'check';
            if (m.stars < stars) return false;
            if (type === 'both') return m.where === 'both';
            if (type === 'enc') return /ring|rect|outline/.test(m.type);
            if (type === 'blob') return /mound|hollow/.test(m.type);
            if (type === 'line') return /bank|ditch|series/.test(m.type);
            return true;
        });
    }

    function drawReliefResults() {
        if (!resultsLayer) resultsLayer = L.layerGroup();
        resultsLayer.clearLayers();
        attachResults3d(resultsLayer);
        var shown = reliefVisible().filter(function (p) { return (marks()[p.key] || {}).s !== 'no'; });
        resultPoints = shown.slice();
        shown.forEach(function (p) {
            var shape = makeResult(p);
            p.shape = shape;
            resultsLayer.addLayer(shape);
        });
        resultsLayer.addTo(map);
        syncScanner3d();
    }

    function hideReliefPanel() {
        relief = null;
        reliefOpen = null;
        var panel = document.getElementById('lidarReliefPanel');
        if (panel) panel.hidden = true;
        var list = document.getElementById('lidarReliefList');
        if (list) list.innerHTML = '';
        showReliefPill(0);
    }

    /* The layers panel is usually closed while scanning (the Scan button sits
       on the map), so the results are announced on the map itself. */
    var reliefPill = null;
    function showReliefPill(count) {
        var host = map && map.getContainer && map.getContainer();
        if (!count) {
            if (reliefPill && reliefPill.parentNode) reliefPill.parentNode.removeChild(reliefPill);
            reliefPill = null;
            return;
        }
        if (!host || !host.appendChild) return;
        if (!reliefPill) {
            reliefPill = document.createElement('button');
            reliefPill.type = 'button';
            reliefPill.className = 'lidar-relief-pill';
            L.DomEvent.disableClickPropagation(reliefPill);
            reliefPill.addEventListener('click', function (e) {
                e.stopPropagation();
                openReliefResults();
            });
            host.appendChild(reliefPill);
        }
        reliefPill.textContent = 'Relief-scan: ' + count + ' results / rezultate';
    }
    function openReliefResults() {
        var layerWindows = window.DetectLabLayerWindows;
        if (layerWindows && layerWindows.show('lidarScannerDistance')) {
            var inWindow = document.getElementById('lidarReliefPanel');
            if (inWindow && inWindow.scrollIntoView) inWindow.scrollIntoView({ block: 'nearest' });
            return;
        }
        var panel = document.getElementById('transpPanel');
        if (panel && !panel.classList.contains('open') && window.toggleTranspPanel) window.toggleTranspPanel();
        if (window.switchLayerTab) window.switchLayerTab('premium');
        setTimeout(function () {
            var el = document.getElementById('lidarReliefPanel');
            if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
        }, 350);
    }

    function reliefDetail(p) {
        var m = p.relief, mark = marks()[p.key] || {};
        var api = window.DetectLabReliefScan;
        var sources = ['file', 'esri'].map(function (id) {
            var st = relief.result.stats[id], f = m.by[id];
            return '<div><b>' + esc(st ? st.short : id) + '</b><br>' + (!st || !st.ok ? 'Not scanned / Nescanat' : !f ? 'Not found / Negăsit' :
                starText(f.stars) + '<br>' + esc(api.sizeText(f)) + '<br>' + f.relief.toFixed(1) + ' m') + '</div>';
        }).join('');
        var why = [];
        why.push(relief.result.failed.length
            ? ['-', 'Not checked against: ' + relief.result.failed.map(function (f) { return f.name; }).join(', ')]
            : ['+', 'Clear of mapped buildings and recorded heritage']);
        if (m.where === 'both') why.push(['+', 'Found separately in both sources, though both may use the same survey']);
        else why.push(['-', 'Only found in ' + (relief.result.stats[m.where] || {}).short]);
        why = why.concat((m.by.file || m.by.esri).why || []);
        var centre = m.lat.toFixed(5) + ', ' + m.lon.toFixed(5);
        var directions = window.DetectLabDirections && window.DetectLabDirections.buttonHtml ? window.DetectLabDirections.buttonHtml(m.lat, m.lon) : '';
        return '<div class="lidar-relief-detail">' +
            '<div class="lidar-relief-sources">' + sources + '</div>' +
            '<div class="lidar-relief-coords">' + centre + '</div>' + directions +
            ((m.by.file || m.by.esri).profile || '') +
            '<ul>' + why.map(function (w) { return '<li class="' + (w[0] === '-' ? 'is-con' : 'is-pro') + '">' + esc(w[1]) + '</li>'; }).join('') + '</ul>' +
            '<div class="lidar-relief-actions">' +
            '<button type="button" data-mark="check" aria-pressed="' + (mark.s === 'check') + '">Check it / De verificat</button>' +
            '<button type="button" data-mark="no" aria-pressed="' + (mark.s === 'no') + '">Dismiss / Respinge</button></div>' +
            '<textarea rows="2" placeholder="Notes / Notițe" aria-label="Notes">' + esc(mark.t || '') + '</textarea></div>';
    }

    function renderReliefList() {
        var panel = document.getElementById('lidarReliefPanel');
        var list = document.getElementById('lidarReliefList');
        if (!panel || !list || !relief) return;
        panel.hidden = false;
        if (reliefHeld()) {
            list.innerHTML = '<div class="lidar-relief-empty">These results could not be checked against ' +
                esc(relief.result.failed.map(function (f) { return f.name; }).join(', ')) +
                ', so they are held back. / Rezultatele nu au putut fi verificate, deci sunt reținute.' +
                '<div class="lidar-relief-actions"><button type="button" data-held="again">Check again / Verifică iar</button>' +
                '<button type="button" data-held="force">Show unchecked / Arată neverificate</button></div></div>';
            return;
        }
        var shown = reliefVisible();
        if (!shown.length) {
            list.innerHTML = '<div class="lidar-relief-empty">Nothing matches these filters. / Nimic nu corespunde filtrelor.</div>';
            return;
        }
        var api = window.DetectLabReliefScan;
        list.innerHTML = shown.map(function (p, i) {
            var m = p.relief, mark = (marks()[p.key] || {}).s, open = reliefOpen === p.key;
            return '<div class="lidar-relief-entry' + (mark === 'no' ? ' is-dismissed' : '') + '">' +
                '<button type="button" class="lidar-relief-item" data-i="' + i + '" aria-expanded="' + open + '">' +
                '<i style="background:' + p.color + '"></i>' +
                '<span><b>' + esc(api.name(m)) + '</b><small>' + esc(api.sizeText(m)) + ' · ' + esc(WHERE[m.where]) + (mark === 'check' ? ' · to check' : '') + '</small></span>' +
                '<em aria-label="' + m.stars + ' of 5 stars">' + starText(m.stars) + '</em></button>' +
                (open ? reliefDetail(p) : '') + '</div>';
        }).join('');
    }

    function reliefSummary() {
        var res = relief.result;
        var parts = [];
        if (reliefHeld()) parts.push('Results held back / Rezultate reținute');
        else parts.push(relief.all.length + ' shape' + (relief.all.length === 1 ? '' : 's') + ' (3★+) / forme');
        if (relief.excluded) parts.push(relief.excluded + ' excluded near buildings or heritage / eliminate lângă clădiri sau patrimoniu');
        if (relief.guardUnavailable) parts.push('heritage check unavailable / verificarea de patrimoniu indisponibilă');
        setStatus(parts.join(' · '));
        var note = document.getElementById('lidarReliefNote');
        if (note) note.textContent = res.notes.join(' · ') + ' · These are shapes in the ground, not confirmed archaeology.';
    }

    /* Drop the excluded shapes, apply the 200 m heritage guard, draw. */
    function publishRelief(result, centre, radiusM, force, signal) {
        var excluded = 0;
        var points = [];
        result.candidates.forEach(function (m, i) {
            if (result.near[i] && result.near[i].length) { excluded++; return; }
            points.push(reliefPoint(m));
        });
        var local = points.filter(function (p) { return !isNearHeritage(p); });
        excluded += points.length - local.length;
        return applyGlobalHeritageGuard(local, function (done, total) {
            setStatus('Checking heritage buffers (<200 m) / Se verifică zonele de patrimoniu (<200 m)… ' + done + '/' + total);
        }).then(function (guardRes) {
            if ((signal && signal.aborted) || !active) return;
            relief = {
                all: guardRes.points, result: result, centre: centre, radiusM: radiusM, force: !!force,
                excluded: excluded + guardRes.excluded, guardUnavailable: guardRes.unavailable
            };
            drawReliefResults();
            renderReliefList();
            reliefSummary();
            showReliefPill(reliefHeld() ? relief.all.length : reliefVisible().length);
        });
    }

    function setRunLabel(running) {
        var btn = document.getElementById('lidarScannerRun');
        if (btn) btn.textContent = running ? 'Stop / Oprește' : 'Scan / Scanează';
    }
    function stopRelief() { if (reliefAbort) reliefAbort.abort(); }
    function reliefFinished() {
        var overlay = document.getElementById('lidarScannerLoading');
        if (overlay) overlay.classList.remove('visible');
        reliefAbort = null;
        scanning = false;
        setRunLabel(false);
    }

    function runRelief() {
        var api = window.DetectLabReliefScan;
        if (!api) { setStatus('Relief-scan is not loaded / Relief-scan nu este încărcat'); return; }
        scanning = true;
        setRunLabel(true);
        var controller = reliefAbort = new AbortController();
        var overlay = document.getElementById('lidarScannerLoading');
        if (overlay) overlay.classList.add('visible');
        var centre = { lat: selected.lat, lng: selected.lng };
        var radiusM = +document.getElementById('lidarScannerDistance').value * 1000;
        hideReliefPanel();
        if (resultsLayer) resultsLayer.clearLayers();
        resultPoints = [];
        syncScanner3d();
        setStatus('Relief-scan: starting / pornire…');
        if (map.fitBounds && selectionCircle && selectionCircle.getBounds) map.fitBounds(selectionCircle.getBounds(), { maxZoom: 15 });
        /* Stop must answer at once, even during a step that cannot be interrupted. */
        var stopped = new Promise(function (resolve) { controller.signal.addEventListener('abort', function () { resolve(null); }, { once: true }); });
        var say = function (text) { if (!controller.signal.aborted) setStatus(text); };
        Promise.race([stopped, api.scan({ lat: centre.lat, lng: centre.lng, radiusM: radiusM, signal: controller.signal, say: say })]).then(function (result) {
            if (controller.signal.aborted) return;
            return publishRelief(result, centre, radiusM, false, controller.signal);
        }).then(function () {
            if (controller.signal.aborted && active) setStatus('Scan stopped / Scanare oprită');
            reliefFinished();
        }).catch(function (error) {
            if (active) setStatus(error && error.cancelled ? 'Scan stopped / Scanare oprită' : 'Relief-scan failed / Relief-scan a eșuat: ' + (error && error.message ? error.message : error));
            reliefFinished();
        });
    }

    function recheckRelief() {
        var current = relief;
        if (!current || scanning) return;
        scanning = true;
        window.DetectLabReliefScan.check(current.result, setStatus).then(function (result) {
            return publishRelief(result, current.centre, current.radiusM, false);
        }).catch(function (error) {
            setStatus('Check failed / Verificarea a eșuat: ' + (error && error.message ? error.message : error));
        }).then(function () { scanning = false; });
    }

    function saveFile(fileName, text, type) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: type }));
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    }

    function reliefExport(kind) {
        var api = window.DetectLabReliefScan;
        var shown = reliefVisible().filter(function (p) { return (marks()[p.key] || {}).s !== 'no'; });
        if (!shown.length) { setStatus('There is nothing to export with these filters / Nimic de exportat'); return; }
        var rows = shown.map(function (p) {
            var m = p.relief, mark = marks()[p.key] || {};
            return {
                name: api.name(m), stars: m.stars, score: m.score, size_m: +m.size.toFixed(1), relief_m: +m.relief.toFixed(2),
                lat: +m.lat.toFixed(6), lon: +m.lon.toFixed(6), found_in: m.where, status: mark.s || '', notes: mark.t || '',
                not_checked: relief.result.failed.map(function (f) { return f.name; }).join('; ')
            };
        });
        if (kind === 'geojson') {
            saveFile('relief-scan.geojson', JSON.stringify({ type: 'FeatureCollection', features: shown.map(function (p, i) {
                var f = p.relief.by.file || p.relief.by.esri;
                return { type: 'Feature', properties: rows[i], geometry: p.lines ? { type: 'MultiLineString', coordinates: f.lines } : { type: 'Polygon', coordinates: f.lines } };
            }) }), 'application/geo+json');
        } else if (kind === 'gpx') {
            saveFile('relief-scan.gpx', '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="DetectLab" xmlns="http://www.topografix.com/GPX/1/1">\n' +
                rows.map(function (r) { return '<wpt lat="' + r.lat + '" lon="' + r.lon + '"><name>' + esc(r.name) + ' ' + r.stars + '*</name><desc>' + esc(r.size_m + ' m. ' + r.notes) + '</desc></wpt>'; }).join('\n') +
                '\n</gpx>', 'application/gpx+xml');
        } else {
            var head = Object.keys(rows[0]);
            var cell = function (v) {
                if (typeof v === 'number') return v;
                var s = String(v);
                if (/^[=+\-@]/.test(s)) s = "'" + s;
                return '"' + s.replace(/"/g, '""') + '"';
            };
            saveFile('relief-scan.csv', '\ufeff' + [head.join(',')].concat(rows.map(function (r) { return head.map(function (h) { return cell(r[h]); }).join(','); })).join('\r\n'), 'text/csv');
        }
    }

    function wireReliefPanel() {
        var panel = document.getElementById('lidarReliefPanel');
        if (!panel || !panel.addEventListener) return;
        panel.addEventListener('click', function (e) {
            var btn = e.target.closest && e.target.closest('button');
            if (!btn || !relief) return;
            /* The list is re-rendered below: a click on a detached button must
               not reach the "outside the panel" closer. */
            e.stopPropagation();
            var kind = btn.getAttribute('data-export');
            if (kind) { reliefExport(kind); return; }
            var held = btn.getAttribute('data-held');
            if (held === 'again') { recheckRelief(); return; }
            if (held === 'force') { relief.force = true; drawReliefResults(); renderReliefList(); reliefSummary(); return; }
            var mark = btn.getAttribute('data-mark');
            if (mark) {
                var entry = marks()[reliefOpen] || (marks()[reliefOpen] = {});
                entry.s = entry.s === mark ? '' : mark;
                saveMarks();
                drawReliefResults();
                renderReliefList();
                return;
            }
            if (btn.getAttribute('data-i') !== null) {
                var p = reliefVisible()[+btn.getAttribute('data-i')];
                if (!p) return;
                reliefOpen = reliefOpen === p.key ? null : p.key;
                renderReliefList();
                if (reliefOpen && p.shape && map.setView) {
                    map.setView([p.lat, p.lng], Math.max(16, map.getZoom()));
                    if (p.shape.openPopup && resultsLayer.hasLayer(p.shape)) p.shape.openPopup();
                }
            }
        });
        panel.addEventListener('input', function (e) {
            if (e.target.tagName !== 'TEXTAREA' || !reliefOpen) return;
            var entry = marks()[reliefOpen] || (marks()[reliefOpen] = {});
            entry.t = e.target.value;
            saveMarks();
        });
        panel.addEventListener('change', function (e) {
            if (e.target.tagName !== 'SELECT' || !relief) return;
            reliefOpen = null;
            drawReliefResults();
            renderReliefList();
        });
    }

    function run() {
        if (!selected || scanning) return;
        if (scannerMode() === 'relief') { runRelief(); return; }
        hideReliefPanel();
        scanning = true;
        var overlay = document.getElementById('lidarScannerLoading');
        if (overlay) overlay.classList.add('visible');
        var radius = +document.getElementById('lidarScannerDistance').value * 1000;

        // Wait for the CSV before scanning. This also covers a quick click on
        // Scan immediately after the layer has been enabled.
        load().then(function () {
            setTimeout(function () {
                var localOut = LidarGeo.scan(points, selected.lat, selected.lng, radius).filter(function (point) {
                    return !isNearHeritage(point);
                });
                applyGlobalHeritageGuard(localOut, function (done, total) {
                    setStatus('Checking heritage buffers (<200 m) / Se verifică zonele de patrimoniu (<200 m)… ' + done + '/' + total);
                }).then(function (guardRes) {
                var out = guardRes.points;
                if (resultsLayer) resultsLayer.clearLayers();
                else resultsLayer = L.layerGroup();
                resultPoints = out.slice();
                attachResults3d(resultsLayer);
                out.forEach(function (point) { resultsLayer.addLayer(makeResult(point)); });
                resultsLayer.addTo(map);
                syncScanner3d();
                if (out.length) {
                    var bounds = L.latLngBounds(out.map(function (point) { return [point.lat, point.lon]; }));
                    map.fitBounds(bounds.pad(.18), { maxZoom: 14 });
                    setStatus(out.length + ' result' + (out.length === 1 ? '' : 's') + ' / rezultate' + heritageStatusSuffix(guardRes.excluded, guardRes.unavailable));
                } else {
                    setStatus('No results / Niciun rezultat' + heritageStatusSuffix(guardRes.excluded, guardRes.unavailable));
                }
                if (overlay) overlay.classList.remove('visible');
                scanning = false;
                });
            }, 5000);
        }).catch(function () {
            if (overlay) overlay.classList.remove('visible');
            scanning = false;
        });
    }
    /* Oglinda verticală a sliderului de distanță + dock-ul de acțiune centrat
       jos sunt gestionate de vertical-opacity-control.js; aici doar le spunem
       când stratul pornește/se oprește PROGRAMATIC (din catalog, din gating-ul
       de abonament etc.), caz în care evenimentul „change” al comutatorului nu
       se declanșează. */
    function notifyDistanceMirror(on) {
        try {
            var api = window.DetectLabVerticalOpacity;
            if (!api) return;
            if (on) { if (!api.isActiveFor('lidarScannerDistance')) api.select('lidarScannerDistance'); }
            /* La oprire se închide DOAR oglinda acestui strat (closeFor):
               api.close() le închide pe TOATE, deci un slider LIDAR adăugat al
               doilea pe ecran și apoi închis stinge și sliderul stratului
               alăturat + stratul său. Fallback-ul păstrează vechiul
               comportament dacă controalele verticale vin dintr-un shell mai
               vechi, fără closeFor. */
            else if (typeof api.closeFor === 'function') api.closeFor('lidarScannerDistance');
            else if (api.isActiveFor('lidarScannerDistance')) api.close();
        } catch (e) {}
    }

    function setActive(on) {
        active = on;
        if (!map) return;
        var row = document.getElementById('lidarScannerRow');
        if (row) row.classList.toggle('is-on', on);
        if (!on) {
            if (selectedMarker) map.removeLayer(selectedMarker);
            if (selectionCircle) map.removeLayer(selectionCircle);
            if (resultsLayer) resultsLayer.clearLayers();
            resultPoints = [];
            stopRelief();
            hideReliefPanel();
            selected = null;
            map.off('click', onMapClick);
            setStatus('Choose a point on the map / Alege un punct pe harta');
            updateRunButtonVisibility(false);
        } else {
            map.on('click', onMapClick);
            updateRunButtonVisibility(!!selected);
            // load() reports the useful status and warning itself. Consume the
            // rejection here so an invalid file does not become an uncaught
            // promise in the browser console.
            load().catch(function () {});
        }
        notifyDistanceMirror(on);
    }
    /* Unghiul de desenare al hărții offline are prioritate: în acel mod un tap
       nu trebuie să lase și un pin cu cerc de rază pe hartă (vezi
       js/offline-maps.js → window._dlOfflineDrawActive). Același lucru pentru
       alegerea centrului zonei LiDAR de 3D (js/lidar-3d-focus.js →
       window._dlLidarFocusPicking): acolo tap-ul aparține dialogului. */
    function offlineDrawing(){ try { return !!window._dlOfflineDrawActive; } catch (e) { return false; } }
    function lidarFocusPicking(){ try { return !!window._dlLidarFocusPicking; } catch (e) { return false; } }
    function onMapClick(e){ if(window.dlApmPicking) return; if(active&&!scanning&&!offlineDrawing()&&!lidarFocusPicking())drawSelection(e.latlng); }
    function load() {
        if (pointsPromise) return pointsPromise;
        setStatus('Loading points / Se încarcă punctele…');
        pointsPromise = fetch(DATA_URL, { cache: 'no-cache' }).then(function (response) {
            if (!response.ok) throw Error('CSV HTTP ' + response.status);
            return response.text();
        }).then(function (text) {
            var records = parseCsv(text).filter(function (record) {
                return !isRemovedScannerPoint(record);
            });
            points = LidarGeo.load_points(records);
            setStatus(points.length + ' points loaded / puncte încărcate — choose a point on the map');
            return points;
        }).catch(function (error) {
            pointsPromise = null;
            console.warn('[LIDAR Scanner]', error);
            setStatus('Could not load scanner CSV / CSV-ul scannerului nu a putut fi încărcat');
            throw error;
        });
        return pointsPromise;
    }
    // ── Distance slider ───────────────────────────────────────────────────
    // A range input fires `input` on every touch move — up to ~120 times a
    // second on a modern phone. The old handler did a synchronous DOM text
    // write plus a full circle redraw inside each of those events, so on the
    // installed PWA (where the map, the frosted layer panel and the circle all
    // composite together) the events queued up faster than the device could
    // paint and the slider crawled behind the finger.
    //
    // Now every `input` only records the new value; the actual DOM/map work is
    // coalesced into a single requestAnimationFrame callback, so at most one
    // update happens per displayed frame no matter how fast the events arrive.
    // The heavy dashed-and-filled circle style is swapped for a cheap outline
    // for the duration of the drag and restored on release.

    // Marks the document while the distance slider is being dragged so CSS can
    // drop the layer panel's backdrop blur and other per-frame effects.
    function setDragClass(on) {
        var body = (typeof document !== 'undefined') && document.body;
        if (body && body.classList) body.classList.toggle('lidar-distance-dragging', !!on);
    }

    function wireDistanceSlider(slider, valueLabel) {
        var pendingValue = null;
        var frameHandle = null;
        var frameScheduled = false;
        var dragging = false;
        var releaseTimer = null;

        function paint() {
            frameScheduled = false;
            frameHandle = null;
            var value = pendingValue;
            pendingValue = null;
            if (value == null) return;
            if (valueLabel) valueLabel.textContent = value + ' km';
            if (selected && selectionCircle) selectionCircle.setRadius(value * 1000);
        }

        function schedule() {
            if (frameScheduled) return;
            frameScheduled = true;
            frameHandle = raf(paint);
        }

        function beginDrag() {
            if (dragging) return;
            dragging = true;
            setDragClass(true);
            if (selected && selectionCircle) selectionCircle.setStyle(CIRCLE_STYLE_DRAG);
        }

        function cancelFrame() {
            if (!frameScheduled) return;
            if (typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(frameHandle);
            else clearTimeout(frameHandle);
            frameScheduled = false;
            frameHandle = null;
        }

        function endDrag() {
            if (!dragging) return;
            dragging = false;
            // Flush the last value first so the restored circle uses the
            // distance the user actually released on.
            if (pendingValue !== null) {
                cancelFrame();
                paint();
            }
            if (selected && selectionCircle) selectionCircle.setStyle(CIRCLE_STYLE_IDLE);
            setDragClass(false);
            /* The 3D selection polygon is sized by stamp (centre + radius):
               tell an open 3D view once, at the end of the drag, instead of
               on every coalesced repaint. */
            syncScanner3d();
        }

        slider.addEventListener('input', function () {
            pendingValue = +this.value;
            beginDrag();
            schedule();
            // Safety net: `change`/`pointerup` are the normal way out of a
            // drag, but a cancelled touch (notification, call, palm reject)
            // can swallow them. Restoring after a short idle period means the
            // circle can never get stuck in its stripped-down drag style.
            clearTimeout(releaseTimer);
            releaseTimer = setTimeout(endDrag, 220);
        });
        ['change', 'pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup', 'blur'].forEach(function (type) {
            slider.addEventListener(type, function () {
                clearTimeout(releaseTimer);
                endDrag();
            });
        });
    }

    /* ── Place search (Photon/OSM — the terrain-viewer recipe) ──────────
     * Type a place name, or paste coordinates: typed coordinates parse
     * locally on the spot (js/photon-geocoder.js), names go to Photon
     * (photon.komoot.io, free OSM geocoder, no key). Picking a result
     * flies the map there and makes it the scanner's search point —
     * the same drawSelection() a map click runs, so Scan works at once
     * in every country. Ctrl/Cmd+K focuses the box while the scanner
     * is on (never stealing the keystroke from another field).
     * A result abroad switches the selected country first (see
     * pickSearchPoint), so the point always lands inside the lock. */
    var placeSearchTimer = null;
    var placeSearchSeq = 0;

    function photonApi() {
        var g = window.DetectLabPhoton;
        return g && typeof g.search === 'function' ? g : null;
    }

    /* A result in another country than the selected one switches the
       country first (dock helper), so the scanner never works outside the
       locked view. The switch fits the map to the new country, so the
       flight to the point runs only after it resolves. */
    function pickSearchPoint(lat, lng, countryCode) {
        if (!isFinite(lat) || !isFinite(lng)) return;
        var ll = { lat: lat, lng: lng };
        var finish = function () {
            try {
                var zoom = Math.max(map && typeof map.getZoom === 'function' ? map.getZoom() : 13, 13);
                if (typeof map.flyTo === 'function') map.flyTo(ll, zoom, { duration: 1.2 });
                else if (typeof map.setView === 'function') map.setView(ll, zoom);
            } catch (e) { /* the selection below still lands */ }
            drawSelection(ll);
        };
        var dock = window.DetectLabCountryDock;
        if (dock && typeof dock.selectCountryForSearch === 'function' &&
                typeof countryCode === 'string' && countryCode) {
            Promise.resolve(dock.selectCountryForSearch(countryCode)).then(
                function () { finish(); }, function () { finish(); });
        } else {
            finish();
        }
    }

    function renderPlaceResults(box, list) {
        if (!box) return;
        while (box.firstChild) box.removeChild(box.firstChild);
        if (!list || !list.length) { box.hidden = true; return; }
        box.hidden = false;
        list.forEach(function (r) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'lidar-scanner-search-item';
            btn.textContent = r.label || r.text || '';
            btn.addEventListener('click', function () {
                box.hidden = true;
                pickSearchPoint(r.lat, r.lng,
                    photonApi() ? photonApi().countryCodeOf(r) : '');
            });
            box.appendChild(btn);
        });
    }

    function runPlaceSearch() {
        var input = document.getElementById('lidarScannerPlace');
        var box = document.getElementById('lidarScannerPlaceResults');
        var geoApi = photonApi();
        if (!input || !box || !geoApi) return;
        var q = (input.value || '').trim();
        var seq = ++placeSearchSeq;
        if (q.length < 3) { renderPlaceResults(box, []); return; }
        var local = [];
        try { local = typeof geoApi.parseCoordinates === 'function' ? geoApi.parseCoordinates(q) : []; }
        catch (e) { local = []; }
        if (local.length) renderPlaceResults(box, local);
        geoApi.search(q).then(function (remote) {
            if (seq !== placeSearchSeq) return;   /* a newer keystroke superseded us */
            renderPlaceResults(box, local.concat(remote || []));
        });
    }

    function wirePlaceSearch() {
        var input = document.getElementById('lidarScannerPlace');
        if (!input || !photonApi()) return;
        input.addEventListener('input', function () {
            if (placeSearchTimer) clearTimeout(placeSearchTimer);
            placeSearchTimer = setTimeout(runPlaceSearch, 350);
        });
        input.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
                var box = document.getElementById('lidarScannerPlaceResults');
                if (box) box.hidden = true;
            } else if (e.key === 'Enter') {
                e.preventDefault();
                var box2 = document.getElementById('lidarScannerPlaceResults');
                var first = box2 && box2.querySelector ? box2.querySelector('button') : null;
                if (first) first.click();
            }
        });
        document.addEventListener('keydown', function (e) {
            if (!(e.ctrlKey || e.metaKey)) return;
            if ((e.key || '').toLowerCase() !== 'k') return;
            if (!active) return;
            var t = e.target;
            if (t && t !== input && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')) return;
            e.preventDefault();
            input.focus();
            if (typeof input.select === 'function') input.select();
        }, true);
    }

    function wire() {
        map = window._dlMap;
        if (!map) { setTimeout(wire, 200); return; }
        document.getElementById('lidarScannerToggle').addEventListener('change', function () { setActive(this.checked); });
        wireDistanceSlider(
            document.getElementById('lidarScannerDistance'),
            document.getElementById('lidarScannerDistanceValue')
        );
        document.getElementById('lidarScannerRun').addEventListener('click', function () {
            if (reliefAbort) stopRelief(); else run();
        });
        wireReliefPanel();
        var modeSelect = document.getElementById('lidarScannerMode');
        if (modeSelect && modeSelect.addEventListener) {
            modeSelect.addEventListener('change', function () {
                /* The method sets the distance limits and steers the next
                   Scan; a running Relief-scan is stopped. */
                stopRelief();
                var modeNow = scannerMode();
                applyDistanceLimits(modeNow);
                if (modeNow === 'relief') setStatus('Relief-scan: choose a point on the map, then Scan / alege un punct pe hartă, apoi Scanează');
                else setStatus('Choose a point on the map / Alege un punct pe harta');
            });
            applyDistanceLimits(scannerMode());
        }
        wirePlaceSearch();
        updateRunButtonVisibility(!!selected);
        setStatus('Choose a point on the map / Alege un punct pe harta');
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',wire);else wire();
    window.toggleLidarScannerLayer=setActive;

    // ── Public API for the other premium features ────────────────────────
    // js/archeo-report.js ("Raport arheologic") reads the very same annotation
    // set the scanner works with, so "adnotat pe LIDAR Scanner" means exactly
    // the same thing in both features (one CSV, one loader, one cache).
    // `ensureLoaded()` reuses the scanner's own promise cache, so a report
    // never triggers a second CSV download.
    window._lidarScannerApi = {
        getPoints: function () { return points; },
        /* The drawn results of the last scan (the 3D bridge's data). */
        getResultPoints: function () { return resultPoints.slice(); },
        resultsFeatures3d: scannerResultsFeatures3d,
        selectionFeatures3d: scannerSelectionFeatures3d,
        // Same heritage exclusions as run(); never expose hidden annotations
        // as automatic report results. Re-evaluate as heritage data loads.
        getEligiblePoints: function () { return points.filter(function (p) { return !isNearHeritage(p); }); },
        /* Async twin of getEligiblePoints: local index PLUS the worldwide
           PMTiles guard (national/regional inventories, Wikidata, OSM
           destroyed/damaged, OSM), so reports never identify a point
           within 200 m of heritage anywhere on Earth. */
        getEligiblePointsAsync: function () {
            return load().then(function () {
                var local = points.filter(function (p) { return !isNearHeritage(p); });
                return applyGlobalHeritageGuard(local).then(function (res) { return res.points; });
            });
        },
        resultRadiusM: RESULT_RADIUS_M,
        /* Current row method: 'catalog' (CSV points) or 'cross' (all four
           detector engines cross-validated over World hillshade + Esri). */
        getMode: scannerMode,
        ensureLoaded: function () { return load(); },
        isActive: function () { return active; },
        getSelected: function () { return selected; },
        updateRunButtonVisibility: updateRunButtonVisibility
    };
})();
