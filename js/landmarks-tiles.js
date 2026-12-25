/* Overture tiles rewritten for the 3D Buildings (Overture) layers, ported
 * from Iconem terrain-viewer's lib/landmarks-tiles.ts (MIT,
 * js/vendor/terrain-viewer-LICENSE.txt). Two rewrites, both decode → copy →
 * re-encode with the vendored MVT codec (js/vendor/landmarks/
 * mvt-codec.bundle.js: pbf + @mapbox/vector-tile + vt-pbf):
 *
 *   - Buildings with inferred roofs (Roofs: "Real + inferred"): the
 *     maplibre-landmarks RoofsLayer builds a roof only from a building's
 *     `roof_shape`, and Overture has one for few buildings. This copies each
 *     building tile with a `tv_roof_shape` field: the stated shape, else a
 *     guess from the building's class, floors and footprint
 *     (`tv_roof_inferred` true). The guess: houses, churches and farm
 *     buildings gabled; blocks of 4 to 9 floors mansard; lower buildings
 *     hipped; towers, industry, retail, transport and footprints over
 *     3000 m² flat. Building parts are left as mapped, and so is a building
 *     drawn by its parts.
 *
 *   - Overture's trees in Protomaps' names (keyless trees): the library's
 *     tree filters read a `kind` of `tree` (points of `pois`), `forest`,
 *     `wood` or `park` (polygons of `landuse`) and polygons of `water`.
 *     Overture's base theme has the same OpenStreetMap trees as `land`
 *     points of class `tree`, woods and forests as `land` polygons, parks
 *     in `land_use`, water in `water`. This copies those, renamed, into a
 *     small tile (mostly roads dropped).
 *
 * Geometry and feature ids are copied as they are.
 *
 * Exposes window.DetectLabLandmarkTiles:
 *   .ROOF_SHAPE_FIELD .ROOF_INFERRED_FIELD .inferRoofShape(p, areaM2)
 *   .footprintAreaM2(rings, extent, z, y)
 *   .buildingsWithInferredRoofs(data, z, y) .overtureTreesTile(data)
 *   .create(codec) — the factory the tests use with a Node-loaded codec
 * ========================================================================== */
(function (root) {
    'use strict';

    var ROOF_SHAPE_FIELD = 'tv_roof_shape';
    var ROOF_INFERRED_FIELD = 'tv_roof_inferred';

    // Overture's building classes (from OSM's building=*).
    var HOUSES = { house: 1, detached: 1, semidetached_house: 1, terrace: 1, bungalow: 1, cabin: 1, hut: 1, farm: 1, villa: 1, residential_house: 1, static_caravan: 1 };
    var BARNS = { barn: 1, farm_auxiliary: 1, shed: 1, stable: 1, cowshed: 1, sty: 1, garage: 1, garages: 1, boathouse: 1, allotment_house: 1 };
    var CHURCHES = { church: 1, chapel: 1, cathedral: 1, religious: 1, temple: 1, monastery: 1 };
    var FLAT_CLASSES = { industrial: 1, warehouse: 1, factory: 1, retail: 1, supermarket: 1, parking: 1, hangar: 1, manufacture: 1, train_station: 1, transportation: 1, stadium: 1, sports_hall: 1, grandstand: 1, greenhouse: 1, roof: 1, carport: 1, construction: 1, bunker: 1, storage_tank: 1, silo: 1, digester: 1, service: 1, kiosk: 1, toilets: 1, transformer_tower: 1, water_tower: 1 };
    var FLAT_SUBTYPES = { industrial: 1, transportation: 1, military: 1 };
    var MIN_AREA_M2 = 15;
    var MAX_AREA_M2 = 3000;

    function numberOf(v) {
        var n = (typeof v === 'string' && v.trim() !== '') ? Number(v) : v;
        return (typeof n === 'number' && Number.isFinite(n)) ? n : undefined;
    }
    function truthy(v) { return v === true || v === 'true' || v === 1; }

    /** A guessed roof shape for a building that states none, or null (flat). */
    function inferRoofShape(p, areaM2) {
        if (truthy(p.has_parts) || truthy(p.is_underground)) return null;
        var height = numberOf(p.height);
        var floors = numberOf(p.num_floors);
        if (floors === undefined && height !== undefined) floors = height / 3;
        // Neither: the library draws no roof on a building of unknown height anyway.
        if (floors === undefined || !(floors > 0)) return null;
        if (!(areaM2 >= MIN_AREA_M2) || areaM2 > MAX_AREA_M2) return null;
        var cls = String(p.class == null ? '' : p.class).toLowerCase();
        var subtype = String(p.subtype == null ? '' : p.subtype).toLowerCase();
        if (CHURCHES[cls]) return 'gabled';
        if (HOUSES[cls] || BARNS[cls] || subtype === 'agricultural' || subtype === 'outbuilding') return floors <= 4 ? 'gabled' : null;
        if (FLAT_CLASSES[cls] || FLAT_SUBTYPES[subtype]) return null;
        if (floors >= 10) return null;
        if (floors >= 4) return 'mansard';
        return 'hipped';
    }

    /** A footprint's area in m² from its tile geometry (rings in tile units). */
    function footprintAreaM2(rings, extent, z, y) {
        var lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
        var metresPerUnit = (40075016.686 * Math.cos(lat)) / 2 ** z / extent;
        var area = 0;
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                area += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
            }
        }
        return Math.abs(area / 2) * metresPerUnit * metresPerUnit;
    }

    function create(codec) {
        var Pbf = codec.Pbf, VectorTile = codec.VectorTile, vtpbf = codec.vtpbf;

        function outLayer(name, extent, features) {
            return {
                name: name, extent: extent, version: 2, length: features.length,
                feature: function (i) { return features[i]; },
            };
        }
        function copyOf(f, properties) {
            // Each feature captures ITS geometry (upstream: a `const` per
            // iteration). A shared `var` here would hand every feature the
            // last one's geometry when vt-pbf reads them during encode.
            return withGeometry(f, f.loadGeometry(), properties);
        }
        function withGeometry(f, geometry, properties) {
            return { id: f.id, type: f.type, properties: properties, loadGeometry: function () { return geometry; } };
        }
        function encode(layers) {
            var byName = {};
            for (var i = 0; i < layers.length; i++) if (layers[i].length) byName[layers[i].name] = layers[i];
            return vtpbf.fromVectorTileJs({ layers: byName });
        }
        function decode(data) {
            var bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
            return new VectorTile(new Pbf(bytes));
        }

        // Fields the Landmarks never read, dropped from the copy (the GERS
        // sources list alone is a long JSON string per building).
        var DROPPED = { sources: 1, names: 1, version: 1, source_tags: 1 };

        /** A building tile with `tv_roof_shape` on every building that has a stated or inferred roof. */
        function buildingsWithInferredRoofs(data, z, y) {
            var vt = decode(data);
            var layers = [];
            Object.keys(vt.layers).forEach(function (name) {
                var layer = vt.layers[name];
                var out = [];
                for (var i = 0; i < layer.length; i++) {
                    var f = layer.feature(i);
                    var props = {};
                    Object.keys(f.properties).forEach(function (k) { if (!DROPPED[k]) props[k] = f.properties[k]; });
                    var geometry = f.loadGeometry();
                    var stated = (typeof props.roof_shape === 'string' && props.roof_shape.trim() !== '') ? props.roof_shape : null;
                    if (stated) props[ROOF_SHAPE_FIELD] = stated;
                    else if (name === 'building' && f.type === 3) {
                        var guess = inferRoofShape(props, footprintAreaM2(geometry, layer.extent, z, y));
                        if (guess) { props[ROOF_SHAPE_FIELD] = guess; props[ROOF_INFERRED_FIELD] = true; }
                    }
                    out.push(withGeometry(f, geometry, props));
                }
                layers.push(outLayer(name, layer.extent, out));
            });
            return encode(layers);
        }

        // Overture base-theme kinds the library scatters trees in.
        var LAND_KINDS = { forest: 1, wood: 1 };
        var LAND_USE_PARKS = { park: 1, garden: 1, cemetery: 1 };

        /** A Protomaps-named tile of an Overture base tile: `pois` (trees), `landuse` (forest, wood, park), `water`. */
        function overtureTreesTile(data) {
            var vt = decode(data);
            var pois = [], landuse = [], water = [];
            var extent = 4096;
            var land = vt.layers.land;
            if (land) {
                extent = land.extent;
                for (var i = 0; i < land.length; i++) {
                    var f = land.feature(i);
                    var cls = String(f.properties.class == null ? '' : f.properties.class);
                    if (f.type === 1 && cls === 'tree') pois.push(copyOf(f, { kind: 'tree' }));
                    else if (f.type === 3 && LAND_KINDS[cls]) landuse.push(copyOf(f, { kind: cls }));
                }
            }
            var use = vt.layers.land_use;
            if (use) {
                for (var j = 0; j < use.length; j++) {
                    var uf = use.feature(j);
                    // Parks: Overture's `park` subtype (park, village green …), and public gardens and cemeteries.
                    var subtype = String(uf.properties.subtype == null ? '' : uf.properties.subtype);
                    var ucls = String(uf.properties.class == null ? '' : uf.properties.class);
                    if (uf.type === 3 && (subtype === 'park' || LAND_USE_PARKS[ucls]) && ucls !== 'dog_park') landuse.push(copyOf(uf, { kind: 'park' }));
                }
            }
            var wet = vt.layers.water;
            if (wet) {
                for (var k = 0; k < wet.length; k++) {
                    var wf = wet.feature(k);
                    if (wf.type === 3) water.push(copyOf(wf, { kind: String(wf.properties.class == null ? 'water' : wf.properties.class) }));
                }
            }
            return encode([
                outLayer('pois', land ? land.extent : extent, pois),
                outLayer('landuse', land ? land.extent : extent, landuse),
                outLayer('water', wet ? wet.extent : extent, water),
            ]);
        }

        return {
            buildingsWithInferredRoofs: buildingsWithInferredRoofs,
            overtureTreesTile: overtureTreesTile,
        };
    }

    var api = {
        ROOF_SHAPE_FIELD: ROOF_SHAPE_FIELD,
        ROOF_INFERRED_FIELD: ROOF_INFERRED_FIELD,
        inferRoofShape: inferRoofShape,
        footprintAreaM2: footprintAreaM2,
        create: create,
        _sets: { HOUSES: HOUSES, BARNS: BARNS, CHURCHES: CHURCHES, FLAT_CLASSES: FLAT_CLASSES, FLAT_SUBTYPES: FLAT_SUBTYPES },
    };
    if (root.DetectLabMVT) {
        var made = create(root.DetectLabMVT);
        api.buildingsWithInferredRoofs = made.buildingsWithInferredRoofs;
        api.overtureTreesTile = made.overtureTreesTile;
    }
    root.DetectLabLandmarkTiles = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
