/* One worldwide, country-gated heritage renderer. Leaflet remains the 2D
 * basemap; MapLibre renders only the PMTiles vector points above its panes. */
(function (root, doc) {
    'use strict';
    var BASE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/';
    var EMPTY = ['==', 1, 0];
    var ISO3 = {
        AL:'ALB',AD:'AND',AM:'ARM',AT:'AUT',AZ:'AZE',BY:'BLR',BE:'BEL',BA:'BIH',BG:'BGR',
        HR:'HRV',CY:'CYP',CZ:'CZE',DK:'DNK',EE:'EST',FI:'FIN',FR:'FRA',GE:'GEO',DE:'DEU',
        GR:'GRC',HU:'HUN',IS:'ISL',IE:'IRL',IT:'ITA',XK:'XKX',LV:'LVA',LI:'LIE',LT:'LTU',
        LU:'LUX',MT:'MLT',MD:'MDA',MC:'MCO',ME:'MNE',NL:'NLD',MK:'MKD',NO:'NOR',PL:'POL',
        PT:'PRT',RO:'ROU',RU:'RUS',SM:'SMR',RS:'SRB',SK:'SVK',SI:'SVN',ES:'ESP',SE:'SWE',
        CH:'CHE',TR:'TUR',UA:'UKR',GB:'GBR',UK:'GBR',VA:'VAT'
    };
    // UNESCO World Heritage List and components (serial properties), from
    // the open-geodata catalog the terrain viewer reads (whc001 only): one
    // point per property, and every component point of every property,
    // pre-clustered at low zooms (point_count). Colors by category, red
    // when in danger — the terrain viewer's categories.
    var UNESCO_CREDIT = 'UNESCO World Heritage Centre, data.unesco.org whc001, CC BY-SA 4.0';
    function unescoColorExpression() {
        return ['match', ['to-string', ['coalesce', ['get', 'danger'], '']], 'true', '#dc2626',
            ['match', ['to-string', ['coalesce', ['get', 'category'], '']],
                'Cultural', '#f59e0b', 'Natural', '#16a34a', 'Mixed', '#7c3aed', '#0ea5e9']];
    }
    function unescoPaint(radius) {
        return { 'circle-color': unescoColorExpression(), 'circle-opacity': 0.92, 'circle-radius': radius,
            'circle-stroke-color': 'rgba(255,255,255,0.85)',
            'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 0, 10, 0.8] };
    }
    function unescoSitesRadius() {
        return ['interpolate', ['linear'], ['zoom'], 3, 2.5, 9, 4.5, 14, 6, 20, 8];
    }
    function unescoComponentsRadius() {
        var count = ['coalesce', ['to-number', ['get', 'point_count'], 1], 1];
        var zoomRadius = ['interpolate', ['linear'], ['zoom'], 0, 3.5, 5, 4.5, 9, 6, 14, 7.5];
        return ['min', 16, ['+', zoomRadius, ['*', 1.1, ['sqrt', ['max', 0, ['-', count, 1]]]]]];
    }
    var UNESCO_SITES_POPUP = {
        title: ['name_en', 'name_fr'], subtitle: ['states'], image: { field: 'main_image_url' },
        fields: [
            { field: 'name_fr', label: 'Name (French)' }, { field: 'category', label: 'Category' },
            { field: 'inscribed', label: 'Inscribed' }, { field: 'secondary_dates', label: 'Dates' },
            { field: 'danger', label: 'In danger' }, { field: 'danger_list', label: 'Danger list' },
            { field: 'criteria', label: 'Criteria' }, { field: 'region', label: 'Region' },
            { field: 'components_count', label: 'Components' }, { field: 'area_ha', label: 'Area', suffix: ' ha' },
            { field: 'transboundary', label: 'Transboundary' }, { field: 'short_description_en', label: 'About' },
        ],
        hide: ['property_id', 'iso_codes', 'url', 'main_image_url'], rest: false,
        links: [{ label: 'UNESCO', url: '{url}', field: 'url', pattern: 'https://whc\\.unesco\\.org/.+' }],
    };
    var UNESCO_COMPONENTS_POPUP = {
        title: ['name', 'site_name'], subtitle: ['site_name'],
        fields: [
            { field: 'site_name_fr', label: 'Property (French)' }, { field: 'ref', label: 'Reference' },
            { field: 'category', label: 'Category' }, { field: 'danger', label: 'In danger' },
            { field: 'point_count', label: 'Components merged here' },
        ],
        hide: ['property_id', 'clustered', 'sqrt_point_count', 'point_count_abbreviated'], rest: false,
        links: [{ label: 'UNESCO', url: 'https://whc.unesco.org/en/list/{property_id}', field: 'property_id', pattern: '[0-9]+' }],
    };
    var SOURCES = [
        { id:'inventories', title:'National and regional inventories', style:'inventory-snapshots.style.json', file:'sources-all.pmtiles', credit:'National and regional heritage registers (per record: institution, licence)' },
        { id:'wikidata', title:'Wikidata', style:'wikidata-heritage.style.json', file:'wikidata-heritage.pmtiles', credit:'© Wikidata contributors (CC0-1.0)' },
        { id:'damage', title:'OSM destroyed and damaged', style:'osm-damage-planet.style.json', file:'osm-damage-planet.pmtiles', credit:'© OpenStreetMap contributors (ODbL-1.0)' },
        { id:'osm', title:'OSM', style:'osm-heritage-planet.style.json', file:'osm-heritage-planet.pmtiles', credit:'© OpenStreetMap contributors (ODbL-1.0)' },
        { id:'unesco-wh', title:'UNESCO World Heritage', kind:'geojson', url:'https://terria-catalog.prod.heritagewatch.ai/exports/unesco-open-sites.geojson', credit:UNESCO_CREDIT, paint:unescoPaint(unescoSitesRadius()), popup:UNESCO_SITES_POPUP },
        { id:'unesco-components', title:'UNESCO Components', kind:'pmtiles', url:'https://terria-catalog.prod.heritagewatch.ai/exports/unesco-open-components.pmtiles', sourceLayer:'components', minzoom:0, maxzoom:9, credit:UNESCO_CREDIT, paint:unescoPaint(unescoComponentsRadius()), popup:UNESCO_COMPONENTS_POPUP }
    ];
    var leaflet = root._dlMap;
    if (!leaflet || !root.pmtiles || !doc.getElementById('globalHeritageRow')) return;
    var selected = root._detectlabSelectedCountry || null;
    var active = Object.create(null), map = null, container = null, ready = null;
    var protocolRegistered = false;
    var styles = Object.create(null);
    var shapeJobs = Object.create(null);
    var spatialCache = {feature:null, filter:EMPTY};
    var romaniaMount = doc.getElementById('heritageSubLayers');
    var globalMount = doc.getElementById('globalHeritageSubLayers');
    var mergedDanishBody = null;
    var rows = Object.create(null);
    var titles = Object.create(null);
    var inputs = Object.create(null);
    var i18n = root.DetectLabHeritageI18n;
    function language() {
        try { if (typeof root._currentLang === 'function') return root._currentLang(); } catch (e) {}
        return doc.documentElement && doc.documentElement.lang || 'en';
    }
    function label(id) {
        var translated = i18n ? i18n.label(id, language(), selected) : '';
        return translated ||
            (SOURCES.find(function (s) { return s.id === id; }) || {}).title || 'Heritage';
    }
    function refreshLabels() {
        var group = doc.getElementById('globalHeritageTitle');
        if (group) group.textContent = label('group');
        var expand = doc.getElementById('globalHeritageExpand');
        if (expand) expand.setAttribute('aria-label', label('group'));
        SOURCES.forEach(function (s) {
            var translated = label(s.id);
            if (titles[s.id]) titles[s.id].textContent = translated;
            if (inputs[s.id]) inputs[s.id].setAttribute('aria-label', translated);
        });
    }

    function status(s, text, error) {
        var node = rows[s.id] && rows[s.id].querySelector('.heritage-global-status');
        if (node) { node.textContent = text || ''; node.classList.toggle('is-error', !!error); }
    }
    function geometry() {
        var gate = root.DetectLabGlobeGate;
        return selected && gate && gate.getCountryFeature(selected);
    }
    function boundsOf(feature) {
        var b = [Infinity, Infinity, -Infinity, -Infinity];
        function scan(coordinates) {
            if (typeof coordinates[0] === 'number') {
                b[0] = Math.min(b[0], coordinates[0]); b[1] = Math.min(b[1], coordinates[1]);
                b[2] = Math.max(b[2], coordinates[0]); b[3] = Math.max(b[3], coordinates[1]);
            } else coordinates.forEach(scan);
        }
        scan(feature.geometry.coordinates);
        return b;
    }
    function countryFilter(s) {
        if (!selected || (s.id === 'inventories' && selected === 'RO')) return EMPTY;
        if (s.id === 'inventories') {
            // The points archive uses `iso3` (not `country`). Older snapshot
            // variants may use `country`; accept both, fail closed if missing.
            // Some codes have mixed case (e.g. DEu).
            return ISO3[selected] ? ['==', ['upcase', ['coalesce', ['get', 'iso3'], ['get', 'country'], '']], ISO3[selected]] : EMPTY;
        }
        var feature = geometry();
        if (!feature) return EMPTY; // Never substitute a bounding box for a border.
        if (spatialCache.feature === feature) return spatialCache.filter;
        var b = boundsOf(feature);
        if (!b.every(Number.isFinite)) return EMPTY;
        var box = {type:'Polygon', coordinates:[[[b[0],b[1]],[b[2],b[1]],[b[2],b[3]],[b[0],b[3]],[b[0],b[1]]]]};
        spatialCache = {feature:feature, filter:['all', ['within', box], ['within', feature]]};
        return spatialCache.filter;
    }
    function sync3D() {
        var viewer = root.DetectLabMap3D;
        if (viewer && viewer.isOpen && viewer.isOpen()) viewer.syncLayers();
    }
    function updateFilters() {
        if (!map) { sync3D(); return; }
        SOURCES.forEach(function (s) {
            var prefix = 'heritage-' + s.id;
            var filter = countryFilter(s);
            (map.getStyle().layers || []).forEach(function (l) {
                if (l.id !== prefix && l.id.indexOf(prefix + '-') !== 0) return;
                map.setFilter(l.id, filter);
                map.setLayoutProperty(l.id, 'visibility',
                    active[s.id] && selected && !(s.id === 'inventories' && selected === 'RO') ? 'visible' : 'none');
            });
        });
        sync3D();
    }
    // Leaflet animates tiles with CSS between zoom levels. Jumping the
    // independent MapLibre camera on every `zoom`/`move` event paints the
    // points at the destination before the tiles get there (the visible
    // slide-and-snap). Keep its last rendered frame frozen during that
    // animation and scale/translate the WHOLE overlay with Leaflet's camera.
    // Only render at the new camera after zoomend, then drop the CSS transform.
    var zoomAnimating = false, renderedZoom = null;
    function syncCamera() {
        if (!map || zoomAnimating || leaflet._animatingZoom ||
            (leaflet.touchZoom && leaflet.touchZoom._zooming)) return;
        var center = leaflet.getCenter();
        map.resize();
        map.jumpTo({center:[center.lng, center.lat], zoom:leaflet.getZoom() - 1, bearing:0, pitch:0});
        renderedZoom = leaflet.getZoom();
    }
    function animateCamera(center, zoom, pinch) {
        if (!map || !container || !center || !Number.isFinite(zoom) || renderedZoom == null) return;
        zoomAnimating = true;
        var size = leaflet.getSize();
        var scale = leaflet.getZoomScale(zoom, renderedZoom);
        // MapLibre's project() uses the *still frozen* base camera. A CSS
        // transform about the viewport centre gives the same target projection
        // as Leaflet's tile zoom (including zoom-around-cursor and pinch).
        var target = map.project([center.lng, center.lat]);
        var dx = (size.x / 2 - target.x) * scale;
        var dy = (size.y / 2 - target.y) * scale;
        // The overlay is a sibling of Leaflet's map-pane, not its child:
        // `.leaflet-zoom-anim .leaflet-zoom-animated` does NOT match it.
        // Apply the identical easing explicitly for wheel/double-click zoom.
        container.style.transition = pinch ? 'none' : 'transform 0.25s cubic-bezier(0,0,0.25,1)';
        container.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + scale + ')';
    }
    function settleCamera() {
        zoomAnimating = false;
        if (!map || !container) return;
        // Disable the *reverse* CSS animation when the MapLibre camera takes
        // over at the settled zoom. Otherwise the whole overlay slides back.
        container.style.transition = 'none';
        syncCamera();
        container.style.transform = '';
        (root.requestAnimationFrame || root.setTimeout)(function () {
            if (container) container.style.transition = '';
        });
    }
    function loadSDK() {
        if (root.maplibregl && root.maplibregl.Map) return Promise.resolve(root.maplibregl);
        if (root.DetectLabHeritageSDK) return root.DetectLabHeritageSDK;
        root.DetectLabHeritageSDK = new Promise(function (resolve, reject) {
            var script = doc.createElement('script');
            script.src = 'js/maplibre-gl.js?v=20261215-live-lighting';
            script.onload = function () { root.maplibregl && root.maplibregl.Map ? resolve(root.maplibregl) : reject(new Error('MapLibre unavailable')); };
            script.onerror = function () { reject(new Error('MapLibre unavailable')); };
            doc.head.appendChild(script);
        }).catch(function (e) { root.DetectLabHeritageSDK = null; throw e; });
        return root.DetectLabHeritageSDK;
    }
    function ensureMap() {
        if (ready) return ready;
        ready = loadSDK().then(function (gl) {
            if (!protocolRegistered) {
                /* One `pmtiles` registration for the whole page: the 3D view's
                 * LiDAR archive (js/lidar-source.js) registers the library's
                 * Protocol first when it is loaded, and this map then reads
                 * its own archives through that same instance. */
                var shared = root.DetectLabLidar && typeof root.DetectLabLidar.register === 'function' &&
                    root.DetectLabLidar.register(gl);
                if (!shared) {
                    var protocol = new root.pmtiles.Protocol();
                    gl.addProtocol('pmtiles', protocol.tile);
                }
                protocolRegistered = true;
            }
            container = doc.createElement('div');
            container.className = 'heritage-global-map leaflet-zoom-animated';
            leaflet.getContainer().appendChild(container);
            var c = leaflet.getCenter();
            map = new gl.Map({ container:container, style:{version:8, sources:{}, layers:[]},
                center:[c.lng,c.lat], zoom:leaflet.getZoom()-1, interactive:false,
                attributionControl:false, fadeDuration:0, renderWorldCopies:false });
            map.on('error', function (e) {
                var msg = e && e.error && e.error.message || 'Tile error';
                SOURCES.filter(function (s) { return active[s.id]; }).forEach(function (s) { status(s, msg, true); });
            });
            leaflet.on('move resize', syncCamera);
            leaflet.on('zoomstart', function () { zoomAnimating = true; });
            leaflet.on('zoomanim', function (e) { animateCamera(e.center,e.zoom,false); });
            leaflet.on('zoom', function (e) {
                if (e && e.pinch) animateCamera(leaflet.getCenter(),leaflet.getZoom(),true);
            });
            leaflet.on('zoomend', settleCamera);
            leaflet.on('moveend', syncCamera);
            if (root.DetectLabHeritagePopups) root.DetectLabHeritagePopups.attach(
                map, leaflet, SOURCES, active, function () {
                    var gate = root.DetectLabGlobeGate;
                    var choice = gate && gate.getSelection && gate.getSelection();
                    return selected ? {iso:selected, name:choice && choice.iso === selected ? choice.name : ''} : null;
                }, label);
            syncCamera();
            return new Promise(function (resolve) { map.once('load', resolve); });
        }).catch(function (e) { ready = null; SOURCES.filter(function (s) { return active[s.id]; }).forEach(function (s) { status(s, e.message, true); }); throw e; });
        return ready;
    }
    function addStyle(s, style) {
        if (!active[s.id] || !selected || (selected === 'RO' && s.id === 'inventories')) return;
        var src = style.sources && style.sources.data;
        if (!src || !Array.isArray(style.layers)) throw new Error('Invalid heritage style: ' + s.style);
        // Trust only paint/layout/source-layer from the downloaded style, never its
        // archive URL. Both the protocol and source attribution stay per file.
        var sourceId = 'heritage-source-' + s.id, layerId = 'heritage-' + s.id;
        if (!map.getSource(sourceId)) map.addSource(sourceId, {type:'vector', url:'pmtiles://' + BASE + s.file,
            attribution: s.credit + (src.attribution && src.attribution !== s.credit ? ' · ' + src.attribution : '')});
        style.layers.filter(function (l) { return l.type === 'circle' && l.source === 'data'; }).forEach(function (l, i) {
            var id = i ? layerId + '-' + i : layerId;
            if (map.getLayer(id)) return;
            var pointLayer = {id:id, type:l.type, source:sourceId, 'source-layer':l['source-layer'],
                paint:l.paint, layout:l.layout || {}, filter:countryFilter(s)};
            map.addLayer(pointLayer);
        });
        updateFilters();
    }
    // Read the actual vector-layer names from the PMTiles metadata before
    // installing any polygons. The damage archive reuses its points source;
    // OSM shapes live in a separate archive/source.
    function addShapes(s) {
        if (s.id !== 'osm' && s.id !== 'damage') return Promise.resolve();
        if (!shapeJobs[s.id]) {
            var file = s.id === 'osm' ? 'osm-heritage-planet-shapes.pmtiles' : s.file;
            shapeJobs[s.id] = new root.pmtiles.PMTiles(BASE + file).getMetadata().catch(function (error) {
                delete shapeJobs[s.id]; throw error;
            });
        }
        return shapeJobs[s.id].then(function (metadata) {
            if (!active[s.id] || !selected) return;
            var names = (metadata.vector_layers || []).map(function (layer) { return layer.id; }).filter(Boolean);
            var fillName = names.find(function (id) { return id === 'shapes'; }) ||
                names.find(function (id) { return /shape|polygon|outline/i.test(id); });
            if (!fillName) throw new Error('No polygon source-layer in ' + s.file);
            var sharpName = names.find(function (id) { return id === 'sharp'; }) || fillName;
            var sourceId = s.id === 'osm' ? 'heritage-source-osm-shapes' : 'heritage-source-damage';
            if (s.id === 'osm' && !map.getSource(sourceId)) map.addSource(sourceId, {
                type:'vector', url:'pmtiles://' + BASE + 'osm-heritage-planet-shapes.pmtiles', attribution:s.credit
            });
            var prefix = 'heritage-' + s.id + '-shape-';
            var color = s.id === 'osm' ? '#b45309' : '#b91c1c';
            [{id:prefix+'fill', type:'fill', sourceLayer:fillName,
                paint:{'fill-color':color,'fill-opacity':0.88}},
             {id:prefix+'line', type:'line', sourceLayer:sharpName,
                paint:{'line-color':color,'line-width':2}}].forEach(function (part) {
                if (map.getLayer(part.id)) return;
                map.addLayer({id:part.id, type:part.type, source:sourceId,
                    'source-layer':part.sourceLayer, minzoom:13, layout:{},
                    paint:part.paint, filter:countryFilter(s)});
            });
            updateFilters();
        });
    }
    // External sources (the UNESCO pair): absolute GeoJSON/PMTiles URLs
    // with their own paint, no downloaded style to mistrust. Same layer
    // ids, country filter and 3D snapshot shape as the bucket sources.
    function addExternal(s) {
        if (!active[s.id] || !selected) return;
        var sourceId = 'heritage-source-' + s.id, layerId = 'heritage-' + s.id;
        if (!map.getSource(sourceId)) {
            if (s.kind === 'geojson') {
                map.addSource(sourceId, { type: 'geojson', data: s.url, attribution: s.credit });
            } else {
                var spec = { type: 'vector', url: 'pmtiles://' + s.url, attribution: s.credit };
                if (s.minzoom != null) spec.minzoom = s.minzoom;
                if (s.maxzoom != null) spec.maxzoom = s.maxzoom;
                map.addSource(sourceId, spec);
            }
        }
        if (!map.getLayer(layerId)) {
            var layer = { id: layerId, type: 'circle', source: sourceId, paint: s.paint, layout: {}, filter: countryFilter(s) };
            if (s.sourceLayer) layer['source-layer'] = s.sourceLayer;
            map.addLayer(layer);
        }
        updateFilters();
    }
    function sourceSpec3D(s, layer, style) {
        var attribution = (style.sources[layer.source] || {}).attribution || s.credit;
        if (s.kind === 'geojson') return { type: 'geojson', data: s.url, attribution: attribution };
        if (s.url) {
            var spec = { type: 'vector', url: 'pmtiles://' + s.url, attribution: attribution };
            if (s.minzoom != null) spec.minzoom = s.minzoom;
            if (s.maxzoom != null) spec.maxzoom = s.maxzoom;
            return spec;
        }
        var shape = s.id === 'osm' && layer.source === 'heritage-source-osm-shapes';
        var file = shape ? 'osm-heritage-planet-shapes.pmtiles' : s.file;
        return { type: 'vector', url: 'pmtiles://' + BASE + file, attribution: attribution };
    }
    function toggle(id, on) {
        var s = SOURCES.find(function (item) { return item.id === id; });
        if (!s || (id === 'inventories' && selected === 'RO')) return;
        active[id] = !!on;
        rows[id].classList.toggle('is-active', !!on);
        var input = rows[id].querySelector('input');
        if (input) input.checked = !!on;
        status(s, on ? (selected ? 'Loading…' : 'Select a country') : '');
        updateFilters();
        updateCredits();
        if (!on || !selected) return;
        if (s.url) {
            ensureMap().then(function () {
                if (!active[id] || !selected || (id === 'inventories' && selected === 'RO')) return;
                addExternal(s);
                status(s, '');
            }).catch(function (e) { if (active[id]) status(s, e.message || 'Loading failed', true); });
            return;
        }
        if (!styles[id]) styles[id] = fetch(BASE + s.style).then(function (r) {
            if (!r.ok) throw new Error('Style HTTP ' + r.status);
            return r.json();
        }).catch(function (e) { delete styles[id]; throw e; });
        Promise.all([ensureMap(), styles[id]])
            .then(function (parts) {
                if (!active[id] || !selected || (id === 'inventories' && selected === 'RO')) return;
                addStyle(s, parts[1]);
                status(s, '');
                addShapes(s).catch(function (error) {
                    if (active[id]) status(s, 'Outlines unavailable: ' + error.message, true);
                });
            }).catch(function (e) { if (active[id]) status(s, e.message || 'Loading failed', true); });
    }
    function updateCredits() {
        var credits = SOURCES.filter(function (s) { return active[s.id] && selected && !(selected === 'RO' && s.id === 'inventories'); })
            .map(function (s) { return s.credit; });
        var el = doc.getElementById('heritageGlobalCredits');
        if (el) { el.textContent = credits.join(' · '); el.hidden = !credits.length; }
    }
    // Denmark already has official Kulturarv WFS/WMS rows with their own
    // switches and layer state. Move their existing DOM column under the
    // shared Heritage header, rather than copying rows or disabling data.
    // The Danish module rebuilds its panel on a language change, so reconcile
    // the body again afterwards (and discard the old, detached column).
    function mergeDanishHeritage() {
        var group = doc.getElementById('danishGroup_heritage');
        var body = doc.getElementById('danishHeritageSubLayers');
        if (mergedDanishBody && mergedDanishBody !== body && mergedDanishBody.parentNode === globalMount) {
            globalMount.removeChild(mergedDanishBody);
            mergedDanishBody = null;
        }
        if (selected === 'DK' && group && body) {
            group.classList.add('heritage-merged-away');
            group.setAttribute('aria-hidden', 'true');
            globalMount.appendChild(body);
            body.style.maxHeight = 'none';
            body.style.opacity = '1';
            body.style.marginTop = '0';
            body.setAttribute('aria-hidden', 'false');
            body.setAttribute('aria-labelledby', 'globalHeritageTitle');
            mergedDanishBody = body;
        } else {
            var wasMerged = !!mergedDanishBody;
            if (mergedDanishBody && mergedDanishBody.parentNode === globalMount) {
                if (group) {
                    group.appendChild(mergedDanishBody);
                    mergedDanishBody.setAttribute('aria-labelledby', 'danishGroupTitle_heritage');
                } else globalMount.removeChild(mergedDanishBody);
            }
            mergedDanishBody = null;
            if (group) {
                group.classList.remove('heritage-merged-away');
                var danish = root.DetectLabDanishLayers;
                if (wasMerged && danish && danish.setGroupExpanded && danish.state) {
                    var expanded = danish.state.expandedGroups && danish.state.expandedGroups.heritage;
                    danish.setGroupExpanded('heritage', expanded !== false);
                }
            }
        }
    }
    function mount() {
        var ro = selected === 'RO';
        doc.getElementById('globalHeritageRow').hidden = ro || !selected;
        if (romaniaMount) {
            SOURCES.forEach(function (s) { (ro && s.id !== 'inventories' ? romaniaMount : globalMount).appendChild(rows[s.id]); });
        }
        rows.inventories.hidden = ro;
        mergeDanishHeritage();
        if (ro && active.inventories) {
            active.inventories = false; // no inventories even if the user arrived with it enabled
            rows.inventories.querySelector('input').checked = false;
            rows.inventories.classList.remove('is-active');
            status(SOURCES[0], '');
        }
        updateCredits();
        refreshLabels();
    }
    function select(iso) {
        selected = String(iso || '').toUpperCase() || null;
        if (selected === 'ROU') selected = 'RO';
        if (selected === 'GBR') selected = 'GB';
        mount();
        updateFilters(); // synchronous: never render old country's points during switch
        SOURCES.forEach(function (s) {
            if (active[s.id] && selected && !map?.getLayer('heritage-' + s.id)) toggle(s.id, true);
        });
    }
    SOURCES.forEach(function (s) {
        var row = doc.createElement('div');
        row.id = 'heritageGlobal-' + s.id;
        row.className = 'dl-sublayer-row heritage-global-source';
        var labelNode = doc.createElement('label'); labelNode.className = 'heritage-global-label';
        var title = doc.createElement('span'); title.className = 'heritage-global-title';
        title.textContent = label(s.id); titles[s.id] = title;
        var switcher = doc.createElement('span'); switcher.className = 'apm-toggle-switch';
        var input = doc.createElement('input'); input.type = 'checkbox'; input.setAttribute('aria-label', label(s.id)); inputs[s.id] = input;
        input.addEventListener('change', function () { toggle(s.id, input.checked); });
        var track = doc.createElement('span'); track.className = 'apm-toggle-track';
        switcher.append(input, track); labelNode.append(title, switcher); row.appendChild(labelNode);
        var state = doc.createElement('div'); state.className = 'heritage-global-status'; state.setAttribute('role','status');
        row.appendChild(state); globalMount.appendChild(row); rows[s.id] = row;
    });
    var credits = doc.createElement('div'); credits.id = 'heritageGlobalCredits'; credits.className = 'heritage-global-credits';
    credits.hidden = true; leaflet.getContainer().appendChild(credits);
    doc.getElementById('globalHeritageExpand').addEventListener('click', function () {
        var body = globalMount; body.hidden = !body.hidden;
        this.setAttribute('aria-expanded', String(!body.hidden));
    });
    doc.addEventListener('detectlab:country-selected', function (e) { select(e.detail && e.detail.iso); });
    // DanishLayers rebuilds its DOM on locale changes; it registers its
    // listener before this module, so our mount picks up the new body.
    doc.addEventListener('detectlab:langchange', mount);
    doc.addEventListener('detectlab:danish-panel-built', mount);
    doc.addEventListener('DOMContentLoaded', mount);
    doc.addEventListener('detectlab:country-geometry-ready', updateFilters);
    doc.addEventListener('detectlab:country-lockchange', function (e) { if (!e.detail || !e.detail.locked) select(null); });
    doc.addEventListener('detectlab:country-cleared', function () { select(null); });
    // Also re-check after a restored selection has finished loading its atlas.
    mount();
    // The terrain canvas is a separate MapLibre map. Hand it only the live,
    // country-filtered vector layer specs, never screen-space pixels or the
    // untrusted source URL in a downloaded style. This also covers shape layers.
    function snapshot3D() {
        if (!map || !selected) return [];
        var style = map.getStyle();
        return SOURCES.filter(function (s) {
            return active[s.id] && !(selected === 'RO' && s.id === 'inventories');
        }).map(function (s) {
            var prefix = 'heritage-' + s.id;
            var layers = (style.layers || []).filter(function (layer) {
                return (layer.id === prefix || layer.id.indexOf(prefix + '-') === 0) &&
                    ['circle', 'fill', 'line'].indexOf(layer.type) !== -1 &&
                    (!layer.layout || layer.layout.visibility !== 'none');
            }).map(function (layer) {
                return {id:'m3d-' + layer.id, source:'m3d-' + layer.source,
                    sourceSpec:sourceSpec3D(s, layer, style),
                    type:layer.type, 'source-layer':layer['source-layer'],
                    paint:layer.paint, layout:layer.layout || {}, minzoom:layer.minzoom,
                    maxzoom:layer.maxzoom, filter:countryFilter(s)};
            });
            return {id:s.id, credit:s.credit, layers:layers};
        });
    }
    root.DetectLabHeritage = {toggle:toggle, select:select, getMap:function () { return map; },
        filter:countryFilter, snapshot3D:snapshot3D, sources:SOURCES, active:active};
})(window, document);
