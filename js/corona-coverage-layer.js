/*
 * corona-coverage-layer.js
 * ───────────────────────────────────────────────────────────────────────────
 * "Satellite imagery 60's" — COVERAGE OUTLINES.
 *
 * The CORONA archive published by CAST (corona.cast.uark.edu) does not cover
 * Europe uniformly: it is a set of satellite passes flown between 1963 and
 * 1972, so the imagery exists only inside long, narrow, strongly rotated
 * strips. Outside them the layer is legitimately empty — which, without a
 * hint on the map, reads as "the layer is broken".
 *
 * HOW THE ORIGINAL ATLAS DOES IT (corona.cast.uark.edu/atlas): every product
 * returned by /corona/get_raster_names carries its WGS84 footprint polygon,
 * and the atlas draws those same polygons as a vector layer so the user can
 * see at a glance where imagery exists before zooming in. The raster manager
 * then uses the very same polygons to decide which WMS layers to activate.
 *
 * This module does the same: the PRIMARY source of the outlines is the
 * product catalogue already loaded for the imagery itself
 * (js/corona-wms-layer.js → CoronaAtlas.loadCatalog()), so the outlines are
 * always in perfect sync with the tiles — a strip is drawn exactly where a
 * GetMap request can return imagery, for the whole of Europe.
 *
 * The buffered-union KML exported from the coverage shapefile
 * (corona2.kml on Supabase) is kept only as a FALLBACK for the unlikely case
 * where the catalogue cannot be loaded at all. That file is world-wide and
 * its union contains a degenerate ring that walks the antimeridian and spans
 * the entire planet; drawn as a polygon it fills the whole map with a
 * semi-transparent sheet. parseKml() therefore also drops any ring whose
 * bounding box is wider than a plausible CORONA footprint (MAX_RING_SPAN_DEG)
 * — a real pass strip spans a few degrees, never a continent.
 *
 * Design notes
 *   • lazy: loaded when the first country is selected to check panel
 *     availability (or when the outlines are first shown);
 *   • zero extra network in the normal path: the catalogue promise is shared
 *     with the imagery layer;
 *   • drawn on a canvas renderer in its own pane, non-interactive, so it
 *     never steals clicks from the map tools.
 *
 * Exposes:
 *   window.CoronaCoverage.load()            → Promise<rings>
 *   window.CoronaCoverage.show(map)         → Promise<L.LayerGroup>
 *   window.CoronaCoverage.hide()
 *   window.CoronaCoverage.isVisible()
 *   window.CoronaCoverage.parseKml(text, bbox)   (pure, used by the tests)
 *   window.CoronaCoverage.intersects(viewBounds, countryFeature) → boolean
 */
(function (root) {
    'use strict';

    var L = root.L;
    if (!L) {
        console.error('[CoronaCoverage] Leaflet is not loaded — corona-coverage-layer.js must load after leaflet.js');
        return;
    }

    var DEFAULT_KML_URL = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti/corona2.kml';

    // Same window as the imagery catalogue (js/corona-wms-layer.js).
    var DEFAULT_BBOX = (root.CoronaAtlas && root.CoronaAtlas.EUROPE_BBOX) || [-25, 34, 60, 72];

    // Collapse vertices closer than this (degrees ≈ 110 m) — the buffered
    // corners of the source shapefile.
    var SIMPLIFY_EPS = 0.001;

    // A single CORONA pass footprint spans a few degrees. Any ring wider than
    // this (in longitude or latitude) is a degenerate union artefact — the
    // corona2.kml union contains one that walks the antimeridian around the
    // whole planet, which used to render as a map-wide semi-transparent sheet.
    var MAX_RING_SPAN_DEG = 20;

    var STYLE = {
        color: '#ffc832',
        weight: 1.2,
        opacity: 0.95,
        fillColor: '#ffc832',
        fillOpacity: 0.07,
        interactive: false
    };

    function bboxIntersects(a, b) {
        return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
    }

    /**
     * KML → array of rings ([[lon,lat], …]) clipped to `bbox`.
     * Pure string/DOM work, no Leaflet — the test calls it directly.
     */
    function parseKml(text, bbox) {
        bbox = bbox || DEFAULT_BBOX;
        var rings = [];
        if (!text) return rings;

        // <coordinates> blocks are all we need: every Polygon /
        // LinearRing / MultiGeometry member carries exactly one.
        var re = /<coordinates[^>]*>([\s\S]*?)<\/coordinates>/gi;
        var match;
        while ((match = re.exec(text)) !== null) {
            var ring = parseCoordinateBlock(match[1]);
            if (ring.length < 4) continue;
            var ringBbox = ringBounds(ring);
            // Degenerate world/continent-spanning union rings are artefacts,
            // not footprints — see MAX_RING_SPAN_DEG above.
            if (ringBbox[2] - ringBbox[0] > MAX_RING_SPAN_DEG ||
                ringBbox[3] - ringBbox[1] > MAX_RING_SPAN_DEG) continue;
            if (!bboxIntersects(ringBbox, bbox)) continue;
            rings.push(simplifyRing(ring));
        }
        return rings;
    }

    function parseCoordinateBlock(block) {
        var out = [];
        var tokens = String(block).split(/\s+/);
        for (var i = 0; i < tokens.length; i++) {
            var token = tokens[i];
            if (!token) continue;
            var parts = token.split(',');
            if (parts.length < 2) continue;
            var lon = parseFloat(parts[0]);
            var lat = parseFloat(parts[1]);
            if (isNaN(lon) || isNaN(lat)) continue;
            // The source wraps slightly past the antimeridian (±180.01).
            if (lon < -180) lon = -180;
            if (lon > 180) lon = 180;
            out.push([lon, lat]);
        }
        return out;
    }

    function ringBounds(ring) {
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var i = 0; i < ring.length; i++) {
            var x = ring[i][0], y = ring[i][1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
        return [minX, minY, maxX, maxY];
    }

    function simplifyRing(ring) {
        var out = [ring[0]];
        var last = ring[0];
        for (var i = 1; i < ring.length - 1; i++) {
            var point = ring[i];
            if (Math.abs(point[0] - last[0]) < SIMPLIFY_EPS &&
                Math.abs(point[1] - last[1]) < SIMPLIFY_EPS) continue;
            out.push(point);
            last = point;
        }
        out.push(ring[ring.length - 1]);
        return out.length >= 4 ? out : ring;
    }

    /**
     * Catalogue → array of rings. The blocks are the pass mosaics returned by
     * CoronaAtlas.loadCatalog() — their `rings` are the same WGS84 footprint
     * polygons the original atlas receives from /corona/get_raster_names and
     * draws as its coverage vector layer.
     */
    function ringsFromCatalog(blocks, bbox) {
        bbox = bbox || DEFAULT_BBOX;
        var rings = [];
        if (!blocks || !blocks.length) return rings;
        for (var i = 0; i < blocks.length; i++) {
            var blockRings = blocks[i] && blocks[i].rings;
            if (!blockRings) continue;
            for (var j = 0; j < blockRings.length; j++) {
                var ring = blockRings[j];
                if (!ring || ring.length < 4) continue;
                var ringBbox = ringBounds(ring);
                if (ringBbox[2] - ringBbox[0] > MAX_RING_SPAN_DEG ||
                    ringBbox[3] - ringBbox[1] > MAX_RING_SPAN_DEG) continue;
                if (!bboxIntersects(ringBbox, bbox)) continue;
                rings.push(ring);
            }
        }
        return rings;
    }

    // Exact footprint/viewport/country intersection for layer-panel availability.
    // A footprint bbox alone covers empty land between narrow diagonal passes;
    // clipping the actual ring to the viewport before testing the country's
    // real polygon keeps both the country and viewport gates fail-closed.
    function inRing(point, ring) {
        var inside = false, x = point[0], y = point[1];
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            var a = ring[i], b = ring[j];
            if ((a[1] > y) !== (b[1] > y) &&
                x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1]) + a[0]) inside = !inside;
        }
        return inside;
    }
    function edgeCross(a,b,c,d) {
        var ab = (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
        var ab2 = (b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0]);
        var cd = (d[0]-c[0])*(a[1]-c[1])-(d[1]-c[1])*(a[0]-c[0]);
        var cd2 = (d[0]-c[0])*(b[1]-c[1])-(d[1]-c[1])*(b[0]-c[0]);
        return ab*ab2 < 0 && cd*cd2 < 0;
    }
    function clipRing(ring, bbox) {
        if (!bbox) return ring;
        var result = ring.slice();
        [[0,bbox[0],1],[0,bbox[2],-1],[1,bbox[1],1],[1,bbox[3],-1]].forEach(function (edge) {
            var input = result; result = [];
            if (!input.length) return;
            for (var i = 0; i < input.length; i++) {
                var a = input[i], b = input[(i+1)%input.length];
                var va = (a[edge[0]]-edge[1])*edge[2] >= 0;
                var vb = (b[edge[0]]-edge[1])*edge[2] >= 0;
                if (va) result.push(a);
                if (va !== vb && b[edge[0]] !== a[edge[0]]) {
                    var t = (edge[1]-a[edge[0]])/(b[edge[0]]-a[edge[0]]);
                    result.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);
                }
            }
        });
        return result;
    }
    function polygonOverlap(ring, polygon) {
        if (!polygon || !polygon.length) return false;
        var outer = polygon[0], holes = polygon.slice(1);
        function inCountry(p) { return inRing(p,outer) && !holes.some(function (hole) { return inRing(p,hole); }); }
        if (ring.some(inCountry) || outer.some(function (p) { return inRing(p,ring); })) return true;
        for (var i=0;i<ring.length;i++) for (var j=0;j<outer.length;j++) {
            if (edgeCross(ring[i],ring[(i+1)%ring.length],outer[j],outer[(j+1)%outer.length])) return true;
        }
        return false;
    }
    function intersects(bounds, feature, rings) {
        var geometry = feature && feature.geometry;
        var polygons = geometry && (geometry.type === 'Polygon' ? [geometry.coordinates] :
            geometry.type === 'MultiPolygon' ? geometry.coordinates : []);
        if (!polygons || !polygons.length) return false;
        var box = null;
        if (bounds) {
            function edge(name) {
                var method = 'get' + name.charAt(0).toUpperCase() + name.slice(1);
                return Number(typeof bounds[method] === 'function' ? bounds[method]() : bounds[name.toLowerCase()]);
            }
            box = [edge('West'),edge('South'),edge('East'),edge('North')];
            if (!box.every(isFinite) || box[0] >= box[2] || box[1] >= box[3]) return false;
        }
        return (rings || _rings || []).some(function (ring) {
            if (!ring || ring.length < 3) return false;
            if (box && !bboxIntersects(ringBounds(ring),box)) return false;
            var clipped = clipRing(ring,box);
            return clipped.length >= 3 && polygons.some(function (polygon) { return polygonOverlap(clipped,polygon); });
        });
    }

    /* ── Leaflet plumbing ─────────────────────────────────────────────────── */

    var _rings = null;
    var _promise = null;
    var _layer = null;
    var _map = null;
    var _renderer = null;
    var _source = null; // 'catalog' | 'kml' | null

    function kmlUrl() {
        return root.CORONA_COVERAGE_KML_URL || DEFAULT_KML_URL;
    }

    function loadFromKml(url, bbox) {
        return fetch(url, { credentials: 'omit' })
            .then(function (response) {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.text();
            })
            .then(function (text) {
                return parseKml(text, bbox);
            });
    }

    function load(options) {
        options = options || {};
        if (_rings && _rings.length && !options.force) return Promise.resolve(_rings);
        if (_promise && !options.force) return _promise;

        var bbox = options.bbox || DEFAULT_BBOX;

        // PRIMARY: the imagery catalogue — the same footprints the original
        // atlas draws, and the same promise the WMS layer already awaits.
        var primary;
        if (root.CoronaAtlas && typeof root.CoronaAtlas.loadCatalog === 'function') {
            primary = root.CoronaAtlas.loadCatalog({ bbox: bbox })
                .then(function (result) {
                    // The built-in emergency catalogue has rectangular guesses,
                    // not actual pass outlines. Never use those boxes to decide
                    // whether a country/viewport really has imagery.
                    var rings = result && result.source === 'fallback' ? [] :
                        ringsFromCatalog(result && result.blocks, bbox);
                    if (rings.length) _source = 'catalog';
                    return rings;
                })['catch'](function () { return []; });
        } else {
            primary = Promise.resolve([]);
        }

        _promise = primary
            .then(function (rings) {
                if (rings && rings.length) return rings;
                // FALLBACK: the buffered-union KML of the coverage shapefile.
                return loadFromKml(options.url || kmlUrl(), bbox)
                    .then(function (kmlRings) {
                        if (kmlRings.length) _source = 'kml';
                        return kmlRings;
                    });
            })
            .then(function (rings) {
                _rings = rings || [];
                console.info('[Corona] coverage outlines: ' + _rings.length +
                    ' footprints' + (_source ? ' (' + _source + ')' : ''));
                return _rings;
            })['catch'](function (err) {
                console.warn('[Corona] coverage outlines unavailable: ' + (err && err.message));
                _promise = null;
                _rings = [];
                return _rings;
            });

        return _promise;
    }

    function buildLayer(map, rings) {
        if (!map.getPane('pane_corona_coverage')) {
            map.createPane('pane_corona_coverage');
            // Above the Corona imagery pane (648), below markers.
            map.getPane('pane_corona_coverage').style.zIndex = 649;
            map.getPane('pane_corona_coverage').style.pointerEvents = 'none';
        }
        if (!_renderer) {
            // Canvas: thousands of vertices as SVG paths would stall mobile.
            _renderer = L.canvas({ pane: 'pane_corona_coverage', padding: 0.25 });
        }

        var polygons = [];
        for (var i = 0; i < rings.length; i++) {
            var latlngs = [];
            for (var j = 0; j < rings[i].length; j++) {
                latlngs.push([rings[i][j][1], rings[i][j][0]]);
            }
            polygons.push(L.polygon(latlngs, L.extend({
                pane: 'pane_corona_coverage',
                renderer: _renderer
            }, STYLE)));
        }
        return L.layerGroup(polygons);
    }

    function show(map, options) {
        _map = map || _map;
        if (!_map) return Promise.resolve(null);
        return load(options).then(function (rings) {
            if (!rings || !rings.length) return null;
            if (!_layer) _layer = buildLayer(_map, rings);
            if (!_map.hasLayer(_layer)) _layer.addTo(_map);
            return _layer;
        });
    }

    function hide() {
        if (_layer && _map && _map.hasLayer(_layer)) _map.removeLayer(_layer);
    }

    function isVisible() {
        return !!(_layer && _map && _map.hasLayer(_layer));
    }

    root.CoronaCoverage = {
        DEFAULT_KML_URL: DEFAULT_KML_URL,
        STYLE: STYLE,
        MAX_RING_SPAN_DEG: MAX_RING_SPAN_DEG,
        parseKml: parseKml,
        simplifyRing: simplifyRing,
        ringsFromCatalog: ringsFromCatalog,
        load: load,
        show: show,
        hide: hide,
        isVisible: isVisible,
        getLayer: function () { return _layer; },
        getRings: function () { return _rings; },
        intersects: intersects,
        getSource: function () { return _source; }
    };

})(window);
