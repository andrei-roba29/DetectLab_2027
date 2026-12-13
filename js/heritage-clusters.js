/* Country-safe, viewport-limited clustering of the Heritage PMTiles points.
 * MapLibre cannot cluster vector tile sources. Aggregate only loaded features,
 * recheck their country, then display pixel-grid groups as count-bubble icons
 * and individual points as GeoJSON. This is the Romanian Patrimoniu pattern:
 * grouped at overview zooms, original individual points again at z11+.
 * Icons are rendered locally on canvas (no external glyph/tile requests). */
(function (root) {
    'use strict';
    var EMPTY = {type:'FeatureCollection',features:[]};
    var START_INDIVIDUAL = 11; // same Leaflet threshold as Romanian Patrimoniu
    var MAX_POINTS = 40000;
    function inRing(point, ring) {
        var inside = false, x = point[0], y = point[1];
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            var a = ring[i], b = ring[j];
            if (!a || !b) continue;
            var cross = (x-a[0])*(b[1]-a[1]) - (y-a[1])*(b[0]-a[0]);
            if (Math.abs(cross) < 1e-10 && x >= Math.min(a[0],b[0]) && x <= Math.max(a[0],b[0]) &&
                y >= Math.min(a[1],b[1]) && y <= Math.max(a[1],b[1])) return true;
            if ((a[1] > y) !== (b[1] > y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1]) + a[0]) inside = !inside;
        }
        return inside;
    }
    function inCountry(point, feature) {
        if (!feature || !feature.geometry) return false;
        var g = feature.geometry;
        var polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
        return polygons.some(function (rings) {
            return rings.length && inRing(point,rings[0]) &&
                !rings.slice(1).some(function (hole) { return inRing(point,hole); });
        });
    }
    function withinView(point, bounds) {
        if (!bounds || !bounds.getSouth) return true;
        var x = point[0];
        var west = bounds.getWest(), east = bounds.getEast();
        return point[1] >= bounds.getSouth() && point[1] <= bounds.getNorth() &&
            (west <= east ? x >= west && x <= east : x >= west || x <= east);
    }
    function matches(s, props, point, iso, feature) {
        if (!iso || !point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return false;
        if (s.id === 'inventories') return iso !== 'RO' && !!props &&
            String(props.iso3 || props.country || '').toUpperCase() === s.iso3;
        return inCountry(point,feature);
    }
    function collect(map, leaflet, s, iso, country) {
        if (!map.querySourceFeatures || !s.layer) return [];
        var tiles;
        try { tiles = map.querySourceFeatures('heritage-source-' + s.id,{sourceLayer:s.layer}); }
        catch (e) { return []; }
        var bounds = leaflet.getBounds && leaflet.getBounds();
        var seen = new Set(), out = [];
        for (var i = 0; i < tiles.length && out.length < MAX_POINTS; i++) {
            var f = tiles[i], point = f.geometry && f.geometry.type === 'Point' && f.geometry.coordinates;
            if (!point || !withinView(point,bounds) || !matches(s,f.properties,point,iso,country)) continue;
            var props = f.properties || {};
            var id = props.qid || props.rid || props.id || f.id || '';
            var key = id + ':' + point[0].toFixed(5) + ':' + point[1].toFixed(5);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({type:'Feature',geometry:{type:'Point',coordinates:point},properties:props});
        }
        return out;
    }
    function attach(map, leaflet, sources, active, getIso, getCountry, iso3Of) {
        var entries = Object.create(null), timer = null, refreshing = false;
        function lowZoom() { return leaflet.getZoom() < START_INDIVIDUAL; }
        function ensure(s, pointLayer) {
            if (entries[s.id]) return;
            var sourceId = 'heritage-cluster-' + s.id, prefix = 'heritage-' + s.id + '-cluster-';
            var color = pointLayer.paint && pointLayer.paint['circle-color'] || '#704bc0';
            s.layer = pointLayer['source-layer'];
            map.addSource(sourceId,{type:'geojson',data:EMPTY,cluster:true,clusterRadius:55,clusterMaxZoom:10});
            map.addLayer({id:prefix+'bubble',type:'circle',source:sourceId,filter:['has','point_count'],
                layout:{visibility:'none'},paint:{'circle-color':color,'circle-opacity':0.86,
                    'circle-stroke-color':'#fff','circle-stroke-width':2,
                    'circle-radius':['step',['get','point_count'],14,10,19,100,25,1000,31]}});
            map.addLayer({id:prefix+'single',type:'circle',source:sourceId,filter:['!',['has','point_count']],
                layout:{visibility:'none'},paint:Object.assign({},pointLayer.paint)});
            entries[s.id] = {sourceId:sourceId,prefix:prefix,pointId:pointLayer.id,
                paint:Object.assign({},pointLayer.paint), low:null, signature:null, hasData:false};
            sync();
        }
        function clear() {
            if (timer) { root.clearTimeout(timer); timer = null; }
            Object.keys(entries).forEach(function (id) {
                var e = entries[id], source = map.getSource(e.sourceId);
                if (source && e.signature !== '') source.setData(EMPTY);
                e.signature = ''; e.hasData = false;
            });
            sync();
        }
        function refresh() {
            if (!lowZoom()) return;
            refreshing = true;
            var iso = getIso(), country = getCountry();
            sources.forEach(function (s) {
                var e = entries[s.id], source = e && map.getSource(e.sourceId);
                if (!source || !active[s.id] || !iso) return;
                if (s.id !== 'inventories' && !country) return;
                if (s.id === 'inventories') s.iso3 = iso3Of(iso);
                var features = collect(map,leaflet,s,iso,country);
                // A changed viewport/tile set updates the clustered source;
                // the matching `idle` from setData itself does not loop.
                var signature = iso + ':' + features.map(function (f) {
                    var p = f.geometry.coordinates;
                    return (f.properties.qid || f.properties.rid || f.properties.id || '') + '@' + p.join(',');
                }).join('|');
                if (signature === e.signature) return;
                e.signature = signature;
                e.hasData = features.length > 0;
                sync();
                source.setData({type:'FeatureCollection',features:features});
            });
            refreshing = false;
        }
        function schedule() {
            if (timer) root.clearTimeout(timer);
            timer = root.setTimeout(function () { timer = null; refresh(); }, 80);
        }
        function sync() {
            var low = lowZoom(), iso = getIso();
            Object.keys(entries).forEach(function (id) {
                var e = entries[id], on = !!(active[id] && iso), group = low && on && e.hasData;
                ['bubble','single'].forEach(function (part) {
                    map.setLayoutProperty(e.prefix+part,'visibility',group ? 'visible' : 'none');
                });
                if (e.low !== group) {
                    e.low = group;
                    map.setPaintProperty(e.pointId,'circle-opacity',group ? 0 :
                        (e.paint['circle-opacity'] === undefined ? 1 : e.paint['circle-opacity']));
                    map.setPaintProperty(e.pointId,'circle-stroke-opacity',group ? 0 :
                        (e.paint['circle-stroke-opacity'] === undefined ? 1 : e.paint['circle-stroke-opacity']));
                }
                if ((!low || !on) && e.signature !== '') {
                    var source = map.getSource(e.sourceId);
                    if (source) source.setData(EMPTY);
                    e.signature = ''; e.hasData = false;
                }
            });
            if (low && iso && !refreshing) schedule();
        }
        // The Leaflet map owns pointer events (the MapLibre canvas is non-interactive).
        // A cluster click zooms in, revealing smaller groups then individual sites.
        leaflet.on('click', function (event) {
            if (!lowZoom() || !getIso() || !map.queryRenderedFeatures) return;
            var p = map.project([event.latlng.lng,event.latlng.lat]);
            var ids = Object.keys(entries).filter(function (id) { return active[id]; })
                .map(function (id) { return entries[id].prefix + 'bubble'; });
            if (!ids.length) return;
            var hits = map.queryRenderedFeatures(p,{layers:ids});
            if (!hits.length) hits = map.queryRenderedFeatures([[p.x-6,p.y-6],[p.x+6,p.y+6]],{layers:ids});
            if (hits.length) leaflet.setView(event.latlng, Math.min(11,leaflet.getZoom()+2));
        });
        map.on('idle',schedule);
        map.on('moveend',schedule);
        map.on('sourcedata',function (event) {
            if (event.sourceId && /^heritage-source-(inventories|wikidata|damage|osm)$/.test(event.sourceId)) schedule();
        });
        return {ensure:ensure,sync:sync,clear:clear,refresh:refresh,
            showing:function (id) { return !!(entries[id] && entries[id].low); }};
    }
    root.DetectLabHeritageClusters = {attach:attach,_test:{inCountry:inCountry,matches:matches,collect:collect}};
})(window);
