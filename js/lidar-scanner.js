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
                /* Cross-validation singles (one model only) paint yellow in
                   3D too — the per-feature coalesce in the mirror reads
                   these properties; the green paints below stay the
                   fallback for consensus results. */
                var cvSingle = (p.probability === 0 && Array.isArray(p.cvEngines));
                var stroke3d = cvSingle ? '#ffd60a' : '#8cff66';
                var fill3d = cvSingle ? '#ffe45e' : '#39ff14';
                features.push(feature3d(
                    geometry,
                    {
                        kind: 'lidar-result', color: stroke3d, fillColor: fill3d,
                        fillOpacity: cvSingle ? 0.16 : 0.11, opacity: 0.98, weight: 2,
                        lat: centre.lat, lng: centre.lng, popup: popup
                    }
                ));
                features.push(feature3d(
                    { type: 'Point', coordinates: [centre.lng, centre.lat] },
                    {
                        kind: 'lidar-result-point', color: stroke3d, fillColor: fill3d,
                        fillOpacity: 0.95, opacity: 1, radius: 5,
                        lat: centre.lat, lng: centre.lng, label: String(p.category || ''), popup: popup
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
        /* ADAF results carry a segmented footprint traced from the relief
         * (a mound outline, a bank/ditch band with its hole): draw that
         * shape itself. Everything else (catalogue points, or a candidate
         * whose contour could not be traced) keeps the radius circle. */
        /* Cross-validation singles (one model only) draw yellow: they are
           candidates, not consensus — labelled '<50% șanse', never a %. */
        var cvSingle = (p.probability === 0 && Array.isArray(p.cvEngines));
        var resultStroke = cvSingle ? '#ffd60a' : '#8cff66';
        var resultFill = cvSingle ? '#ffe45e' : '#39ff14';
        var resultFillOpacity = cvSingle ? .16 : .11;
        var shape, centre = resultCentre(p);
        if (hasFootprint(p) && typeof L.polygon === 'function') {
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
        shape.bindTooltip('<span class="lidar-result-tag"><b>Category / Categoria</b><br>'+esc(p.category)+'</span>',assignPane({permanent:true,direction:'top',offset:RESULT_LABEL_OFFSET,className:'lidar-result-tooltip'}, PANE_TAGS));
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
    /* ── detector engines + cross-validation ────────────────────────────
     * The row's method select switches the Scan button between the CSV
     * catalogue points (default, unchanged) and the cross-validated
     * detector scan: ALL FOUR engines (ADAF, Tumulus, Prospector, Vilbig)
     * run over the disc, their cross-confirmed candidates are clustered
     * by place, and each agreed place is reported once — framed by the
     * intersection of the agreeing models' outlines, with a probability
     * (2/4 models = 50%, 3 = 75%, 4 = 100%; a single model = '<50% șanse',
     * yellow). Every engine reads BOTH public DEMs — World hillshade
     * terrarium and Esri World Elevation LERC — through the shared
     * DetectLabAdaf.detectDual plumbing, and the same heritage exclusion
     * and 3D bridge serve the results as catalogue results. */
    function scannerMode() {
        var sel = document.getElementById('lidarScannerMode');
        var v = sel && sel.value;
        /* 'cross' is the only detector method now (all four engines at
           once); a legacy per-engine value from an older cached shell
           maps onto it instead of silently degrading to the catalogue. */
        return (v === 'cross' || v === 'adaf' || v === 'tumulus' || v === 'prospector' || v === 'vilbig') ? 'cross' : 'catalog';
    }

    var ADAF_KIND_LABELS = {
        barrow: 'barrow (tumulus) / movilă tumulară',
        ringfort: 'ringfort / fort circular',
        enclosure: 'enclosure / incintă'
    };

    var DETECTOR_ENGINES = {
        adaf: {
            apiName: 'DetectLabAdaf', label: 'ADAF', tag: 'ADAF ✓ ',
            noun: 'ADAF candidate',
            credit: 'ADAF-style browser detection (Čož et al. 2026) — verify in the field'
        },
        tumulus: {
            apiName: 'DetectLabTumulus', label: 'Tumulus', tag: 'TUMULUS ✓ ',
            noun: 'tumulus candidate',
            credit: 'Tumulus morphometric detector (tumulus-lidar-detector, Chiper-Leferman Andrei, MIT/CC-BY; CNN channel omitted at DEM resolution) — verify in the field'
        },
        prospector: {
            apiName: 'DetectLabProspector', label: 'Prospector', tag: 'PROSPECTOR ✓ ',
            noun: 'Prospector candidate',
            credit: 'Prospector multi-channel detector (dried-cypress/lidar-prospector, GPL-3.0; browser adaptation) — verify in the field'
        },
        vilbig: {
            apiName: 'DetectLabVilbig', label: 'Vilbig', tag: 'VILBIG ✓ ',
            noun: 'Vilbig earthwork',
            credit: 'Vilbig et al. 2026 Cahokia earthwork isolation (EarthworkMorphologyDetection, GPL-3.0; browser adaptation) — verify in the field'
        }
    };

    var ENGINE_KIND_LABELS = {
        adaf: ADAF_KIND_LABELS,
        tumulus: { tumulus: 'tumulus (kurgan) / movilă tumulară (kurgan)' },
        prospector: {
            mound: 'mound / movilă',
            platform: 'raised platform / platformă înălțată',
            enclosure: 'enclosure / incintă',
            hillfort: 'hillfort / fort de deal',
            linear: 'linear earthwork (bank/ditch/terrace) / terasament liniar (val/șanț/terasă)'
        },
        vilbig: {
            earthwork: 'earthwork (LRM delineation) / terasament (delimitare LRM)',
            depression: 'depression / depresiune'
        }
    };

    /* ── cross-validation across the four detector engines ──────────────
     * Instead of picking one model, Scan runs ALL FOUR engines over the
     * same disc and keeps only the consensus: candidates that land on
     * the same place are clustered (the dual-DEM match tolerance the
     * engines themselves use: max(60 m, 0.6 · larger diameter)), and the
     * agreed place is reported ONCE, framed by the INTERSECTION of the
     * agreeing models' outlines. Probability is the vote share: 2 of 4
     * models = 50%, 3 = 75%, 4 = 100%. A place seen by a single model is
     * still shown — yellow, labelled only '<50% șanse', with no invented
     * percentage. Every engine's own dual-DEM confirmation and the
     * 200 m heritage guard apply exactly as for single-engine scans. */
    var CV_ENGINES = ['adaf', 'tumulus', 'prospector', 'vilbig'];
    var CV_PROBABILITY = { 4: 100, 3: 75, 2: 50, 1: 0 };

    function cvDistM(a, b) {
        var latRad = (a.lat + b.lat) / 2 * Math.PI / 180;
        var dx = (b.lng - a.lng) * 111320 * Math.cos(latRad);
        var dy = (b.lat - a.lat) * 111320;
        return Math.hypot(dx, dy);
    }

    function cvDiameter(cand) {
        var d = cand && +cand.diameterM;
        return isFinite(d) && d > 0 ? d : 40;
    }

    /* Union-find over the pooled candidates: two candidates are the same
       place when their centres sit within the dual-DEM tolerance. */
    function cvClusters(pool) {
        var parent = pool.map(function (_, i) { return i; });
        function find(i) {
            while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
            return i;
        }
        for (var i = 0; i < pool.length; i++) {
            for (var j = i + 1; j < pool.length; j++) {
                var a = pool[i].cand, b = pool[j].cand;
                var tol = Math.max(60, 0.6 * Math.max(cvDiameter(a), cvDiameter(b)));
                if (cvDistM(a, b) <= tol) {
                    var ra = find(i), rb = find(j);
                    if (ra !== rb) parent[rb] = ra;
                }
            }
        }
        var groups = {};
        pool.forEach(function (entry, idx) {
            var rootIdx = find(idx);
            (groups[rootIdx] = groups[rootIdx] || []).push(entry);
        });
        return Object.keys(groups).map(function (k) { return groups[k]; });
    }

    /* ── ring geometry ([lat, lng] rings over small areas) ─────────────── */

    function cvCircleRing(lat, lng, radiusM, segments) {
        var ring = [], n = segments || 48;
        var dLat = radiusM / 111320;
        var dLng = radiusM / Math.max(1, 111320 * Math.cos(lat * Math.PI / 180));
        for (var i = 0; i < n; i++) {
            var t = i / n * Math.PI * 2;
            ring.push([lat + dLat * Math.sin(t), lng + dLng * Math.cos(t)]);
        }
        return ring;
    }

    function cvSignedArea(ring) {
        var sum = 0;
        for (var i = 0; i < ring.length; i++) {
            var p = ring[i], q = ring[(i + 1) % ring.length];
            sum += p[1] * q[0] - q[1] * p[0];   /* x = lng, y = lat */
        }
        return sum / 2;
    }

    function cvIsConvex(ring) {
        var pos = false, neg = false;
        for (var i = 0; i < ring.length; i++) {
            var a = ring[i], b = ring[(i + 1) % ring.length], c = ring[(i + 2) % ring.length];
            var cross = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
            if (cross > 1e-18) pos = true;
            else if (cross < -1e-18) neg = true;
            if (pos && neg) return false;
        }
        return true;
    }

    /* Sutherland–Hodgman: subject clipped by a convex clip ring. */
    function cvClip(subject, clip) {
        var orient = cvSignedArea(clip) >= 0 ? 1 : -1;
        function edgeCross(p, a, b) {
            return orient * ((b[1] - a[1]) * (p[0] - a[0]) - (b[0] - a[0]) * (p[1] - a[1]));
        }
        function intersect(s, e, a, b) {
            var cs = edgeCross(s, a, b), ce = edgeCross(e, a, b);
            var t = (cs - ce) !== 0 ? cs / (cs - ce) : 0;
            return [s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t];
        }
        var out = subject.slice();
        for (var i = 0; i < clip.length && out.length; i++) {
            var a = clip[i], b = clip[(i + 1) % clip.length];
            var input = out;
            out = [];
            for (var j = 0; j < input.length; j++) {
                var cur = input[j], prev = input[(j + input.length - 1) % input.length];
                var curIn = edgeCross(cur, a, b) >= 0, prevIn = edgeCross(prev, a, b) >= 0;
                if (curIn && prevIn) out.push(cur);
                else if (prevIn && !curIn) out.push(intersect(prev, cur, a, b));
                else if (!prevIn && curIn) { out.push(intersect(prev, cur, a, b)); out.push(cur); }
            }
        }
        return out;
    }

    function cvRingCentroid(ring) {
        var area2 = 0, cx = 0, cy = 0;   /* x = lng, y = lat */
        for (var i = 0; i < ring.length; i++) {
            var p = ring[i], q = ring[(i + 1) % ring.length];
            var cross = p[1] * q[0] - q[1] * p[0];
            area2 += cross;
            cx += (p[1] + q[1]) * cross;
            cy += (p[0] + q[0]) * cross;
        }
        if (Math.abs(area2) < 1e-18) {
            var mx = 0, my = 0;
            ring.forEach(function (pt) { my += pt[0]; mx += pt[1]; });
            return [my / ring.length, mx / ring.length];
        }
        return [cy / (3 * area2), cx / (3 * area2)];
    }

    function cvAreaM2(ring) {
        var lat0 = 0;
        ring.forEach(function (pt) { lat0 += pt[0]; });
        lat0 /= ring.length;
        var kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 111320;
        var sum = 0;
        for (var i = 0; i < ring.length; i++) {
            var p = ring[i], q = ring[(i + 1) % ring.length];
            sum += (p[1] * kx) * (q[0] * ky) - (q[1] * kx) * (p[0] * ky);
        }
        return Math.abs(sum / 2);
    }

    function cvMemberShape(member) {
        var cand = member.cand;
        if (Array.isArray(cand.footprint) && cand.footprint.length >= 4) {
            var ring = cand.footprint.filter(function (pt) {
                return pt && isFinite(pt[0]) && isFinite(pt[1]);
            });
            /* Only a convex traced outline may clip the others reliably;
               a concave one (a bank band, say) lends its circle instead. */
            if (ring.length >= 4 && cvIsConvex(ring)) return ring;
        }
        return cvCircleRing(cand.lat, cand.lng, Math.max(10, cvDiameter(cand) / 2));
    }

    /* The framed consensus outline: successive intersection of the
       members' shapes (largest first as the subject). If the models only
       just touch and the overlap vanishes, the smallest member's circle
       at the shared centroid still frames the agreed place. */
    function cvFramedGeometry(members) {
        var shapes = members.map(cvMemberShape);
        shapes.sort(function (a, b) { return cvAreaM2(b) - cvAreaM2(a); });
        var ring = shapes[0];
        for (var i = 1; i < shapes.length && ring.length; i++) ring = cvClip(ring, shapes[i]);
        /* Models that agree on the place (within the clustering tolerance)
           can still leave only a sliver of geometric overlap when their
           centres sit a diameter apart — framing that sliver would hide
           the agreed earthwork. Below 2% of the smallest member outline
           the honest frame is that member's own circle on the shared
           centre, so the place stays visible at its agreed size. */
        var degenerate = !ring || ring.length < 3;
        if (!degenerate && shapes.length > 1) {
            var smallestArea = cvAreaM2(shapes[shapes.length - 1]);
            if (smallestArea > 0 && cvAreaM2(ring) < 0.02 * smallestArea) degenerate = true;
        }
        if (degenerate) {
            var cLat = 0, cLng = 0, minR = Infinity;
            members.forEach(function (m) {
                cLat += m.cand.lat;
                cLng += m.cand.lng;
                minR = Math.min(minR, cvDiameter(m.cand) / 2);
            });
            ring = cvCircleRing(cLat / members.length, cLng / members.length, Math.max(10, minR));
        }
        var centroid = cvRingCentroid(ring);
        return {
            footprint: ring,
            lat: centroid[0],
            lng: centroid[1],
            radiusM: Math.max(5, Math.sqrt(cvAreaM2(ring) / Math.PI))
        };
    }

    /* One scan result per cluster. Probability is the distinct-model vote:
       4→100%, 3→75%, 2→50%, 1→'<50% șanse' (no invented percentage). */
    function cvResultPoint(cluster) {
        var byEngine = {};
        cluster.forEach(function (entry) {
            var prev = byEngine[entry.engine];
            if (!prev || (entry.cand.score || 0) > (prev.cand.score || 0)) byEngine[entry.engine] = entry;
        });
        var members = CV_ENGINES.filter(function (id) { return byEngine[id]; })
            .map(function (id) { return byEngine[id]; });
        var votes = members.length;
        if (votes === 1) {
            var single = members[0], cfg1 = DETECTOR_ENGINES[single.engine];
            var kindLabels1 = ENGINE_KIND_LABELS[single.engine] || ADAF_KIND_LABELS;
            var cand1 = single.cand;
            return {
                lat: cand1.lat, lng: cand1.lng, lon: cand1.lng,
                category: '<50% șanse · ' + cfg1.label,
                name: 'Only ' + cfg1.label + ' sees it here / Doar ' + cfg1.label + ' îl vede aici · ' +
                    (kindLabels1[cand1.kind] || cand1.kind) +
                    ' · Ø ~' + Math.round(cvDiameter(cand1)) + ' m · relief ~' + (cand1.reliefM || 0).toFixed(1) + ' m' +
                    ' · confirmed on World hillshade + Esri LERC' +
                    (cand1.matchDistM != null ? ' (sources agree within ' + Math.round(cand1.matchDistM) + ' m)' : '') +
                    (cand1.footprint ? ' · outline segmented from the relief / contur segmentat din relief' : '') +
                    ' · ' + cfg1.credit,
                radiusM: Math.max(20, cvDiameter(cand1) / 2),
                footprint: (Array.isArray(cand1.footprint) && cand1.footprint.length >= 4) ? cand1.footprint : null,
                footprintHoles: Array.isArray(cand1.footprintHoles) ? cand1.footprintHoles : null,
                probability: 0,
                cvEngines: [single.engine]
            };
        }
        var prob = CV_PROBABILITY[votes] || 50;
        var labels = members.map(function (m) { return DETECTOR_ENGINES[m.engine].label; });
        var credits = members.map(function (m) { return DETECTOR_ENGINES[m.engine].credit; });
        var kinds = members.map(function (m) {
            var kl = ENGINE_KIND_LABELS[m.engine] || ADAF_KIND_LABELS;
            return DETECTOR_ENGINES[m.engine].label + ': ' + (kl[m.cand.kind] || m.cand.kind) +
                ' Ø ~' + Math.round(cvDiameter(m.cand)) + ' m';
        });
        var reliefSum = 0;
        members.forEach(function (m) { reliefSum += m.cand.reliefM || 0; });
        var framed = cvFramedGeometry(members);
        return {
            lat: framed.lat, lng: framed.lng, lon: framed.lng,
            category: prob + '% · ' + labels.join(' + '),
            name: votes + '/4 models agree / modele de acord · ' + kinds.join(' · ') +
                ' · relief ~' + (reliefSum / members.length).toFixed(1) + ' m' +
                ' · framed outline = common core of the models / conturul încadrat = nucleul comun al modelelor' +
                ' · ' + credits.join(' · '),
            radiusM: framed.radiusM,
            footprint: framed.footprint,
            footprintHoles: null,
            probability: prob,
            cvEngines: members.map(function (m) { return m.engine; })
        };
    }

    function runCrossValidation() {
        var overlay = document.getElementById('lidarScannerLoading');
        var radius = +document.getElementById('lidarScannerDistance').value * 1000;
        var pool = [];
        var engineCounts = {};
        var failedNotes = [];
        var unavailable = [];
        var coarseM = 0;

        function runEngine(id) {
            var cfg = DETECTOR_ENGINES[id];
            var engine = window[cfg.apiName];
            if (!engine || typeof engine.detectForPoint !== 'function') {
                unavailable.push(cfg.label);
                return Promise.resolve();
            }
            setStatus('Cross-validation · ' + cfg.label + ': reading the World hillshade DEM / Cross-validare · ' + cfg.label + ': se citește DEM-ul World hillshade…');
            return engine.detectForPoint(selected.lat, selected.lng, radius, {
                onStatus: function (sid) {
                    setStatus('Cross-validation · ' + cfg.label + ': reading the ' +
                        (sid === 'esri' ? 'Esri LERC' : 'World hillshade') + ' DEM / Cross-validare · ' + cfg.label +
                        ': se citește DEM-ul ' + (sid === 'esri' ? 'Esri LERC' : 'World hillshade') + '…');
                }
            }).then(function (result) {
                var bySource = result.bySource || {};
                var mp = bySource.mapterhorn || {}, es = bySource.esri || {};
                if (mp.error) failedNotes.push(cfg.label + '/World hillshade');
                if (es.error) failedNotes.push(cfg.label + '/Esri LERC');
                coarseM = Math.max(coarseM, mp.cellM || 0, es.cellM || 0);
                var confirmed = (result.confirmed || []).filter(function (cand) {
                    return !isNearHeritage(cand);
                });
                engineCounts[id] = confirmed.length;
                confirmed.forEach(function (cand) { pool.push({ engine: id, cand: cand }); });
            }).catch(function () {
                failedNotes.push(cfg.label);
            });
        }

        if (overlay) overlay.classList.add('visible');
        var chain = Promise.resolve();
        CV_ENGINES.forEach(function (id) {
            chain = chain.then(function () { return runEngine(id); });
        });
        chain.then(function () {
            if (unavailable.length === CV_ENGINES.length) {
                setStatus('No detector model is available / Niciun model detector nu este disponibil');
                if (overlay) overlay.classList.remove('visible');
                scanning = false;
                return;
            }
            var out = cvClusters(pool).map(cvResultPoint);
            /* Strongest consensus first: 100% places lead the list. */
            out.sort(function (a, b) { return (b.probability || 0) - (a.probability || 0); });
            return applyGlobalHeritageGuard(out, function (done, total) {
                setStatus('Cross-validation: checking heritage buffers (<200 m) / Cross-validare: se verifică zonele de patrimoniu (<200 m)… ' + done + '/' + total);
            }).then(function (guardRes) {
                out = guardRes.points;
                if (resultsLayer) resultsLayer.clearLayers();
                else resultsLayer = L.layerGroup();
                resultPoints = out.slice();
                attachResults3d(resultsLayer);
                out.forEach(function (point) { resultsLayer.addLayer(makeResult(point)); });
                resultsLayer.addTo(map);
                syncScanner3d();
                var tiers = { 100: 0, 75: 0, 50: 0, 0: 0 };
                out.forEach(function (p) { tiers[p.probability || 0] = (tiers[p.probability || 0] || 0) + 1; });
                var tierParts = [];
                if (tiers[100]) tierParts.push(tiers[100] + ' @100%');
                if (tiers[75]) tierParts.push(tiers[75] + ' @75%');
                if (tiers[50]) tierParts.push(tiers[50] + ' @50%');
                if (tiers[0]) tierParts.push(tiers[0] + ' <50% șanse (yellow, single model / galben, un singur model)');
                var summary = out.length
                    ? 'Cross-validation / Cross-validare: ' + tierParts.join(' · ')
                    : 'Cross-validation: no place confirmed by any model / Cross-validare: niciun loc confirmat de niciun model';
                var counts = CV_ENGINES.filter(function (id) { return engineCounts[id] != null; })
                    .map(function (id) { return DETECTOR_ENGINES[id].label + ' ' + engineCounts[id]; });
                if (counts.length) summary += ' (' + counts.join(', ') + ')';
                if (failedNotes.length) summary += ' · failed / eșuat: ' + failedNotes.join(', ');
                if (unavailable.length) summary += ' · unavailable / indisponibile: ' + unavailable.join(', ');
                if (coarseM > 12) summary += ' · coarse DEM cells ~' + Math.round(coarseM) + ' m / celule DEM grosiere';
                summary += heritageStatusSuffix(guardRes.excluded, guardRes.unavailable);
                setStatus(summary);
                if (out.length) {
                    var boundsPts = [];
                    out.forEach(function (point) {
                        boundsPts.push([point.lat, point.lon]);
                        if (point.footprint) point.footprint.forEach(function (pt) { boundsPts.push(pt); });
                    });
                    var bounds = L.latLngBounds(boundsPts);
                    map.fitBounds(bounds.pad(.18), { maxZoom: 14 });
                }
                if (overlay) overlay.classList.remove('visible');
                scanning = false;
            });
        }).catch(function (error) {
            if (overlay) overlay.classList.remove('visible');
            scanning = false;
            setStatus('Cross-validation failed / Cross-validarea a eșuat: ' + (error && error.message ? error.message : error));
        });
    }

    function run() {
        if (!selected || scanning) return;
        if (scannerMode() !== 'catalog') { scanning = true; runCrossValidation(); return; }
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
        document.getElementById('lidarScannerRun').addEventListener('click', run);
        var modeSelect = document.getElementById('lidarScannerMode');
        if (modeSelect && modeSelect.addEventListener) {
            modeSelect.addEventListener('change', function () {
                /* Switching method invalidates nothing drawn yet; it only
                   steers the next Scan. The status just restates the ask. */
                var modeNow = scannerMode();
                if (modeNow !== 'catalog') setStatus('Cross-validation (4 models): choose a point on the map, then Scan / Cross-validare (4 modele): alege un punct pe hartă, apoi Scanează');
                else setStatus('Choose a point on the map / Alege un punct pe harta');
            });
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
