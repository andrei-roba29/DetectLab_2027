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
    var SOURCES = [
        { id:'inventories', title:'National and regional inventories', style:'inventory-snapshots.style.json', file:'sources-all.pmtiles', credit:'National and regional heritage registers (per record: institution, licence)' },
        { id:'wikidata', title:'Wikidata', style:'wikidata-heritage.style.json', file:'wikidata-heritage.pmtiles', credit:'© Wikidata contributors (CC0-1.0)' },
        { id:'damage', title:'OSM destroyed and damaged', style:'osm-damage-planet.style.json', file:'osm-damage-planet.pmtiles', credit:'© OpenStreetMap contributors (ODbL-1.0)' },
        { id:'osm', title:'OSM', style:'osm-heritage-planet.style.json', file:'osm-heritage-planet.pmtiles', credit:'© OpenStreetMap contributors (ODbL-1.0)' }
    ];
    var leaflet = root._dlMap;
    if (!leaflet || !root.pmtiles || !doc.getElementById('globalHeritageRow')) return;
    var selected = root._detectlabSelectedCountry || null;
    var active = Object.create(null), map = null, container = null, ready = null;
    var protocolRegistered = false;
    var styles = Object.create(null);
    var spatialCache = {feature:null, filter:EMPTY};
    var romaniaMount = doc.getElementById('heritageSubLayers');
    var globalMount = doc.getElementById('globalHeritageSubLayers');
    var rows = Object.create(null);
    var titles = Object.create(null);
    var nativeHints = Object.create(null);
    var inputs = Object.create(null);
    var i18n = root.DetectLabHeritageI18n;
    function language() {
        try { if (typeof root._currentLang === 'function') return root._currentLang(); } catch (e) {}
        return doc.documentElement && doc.documentElement.lang || 'en';
    }
    function label(id) {
        return i18n ? i18n.label(id, language(), selected) :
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
            // Some picker languages (e.g. Albanian, Armenian, Georgian) are not
            // in the site's UI menu. Keep their native names visibly available
            // beside the UI translation, including when the UI is English.
            var hint = nativeHints[s.id];
            if (hint && i18n && selected && s.id !== 'osm') {
                var nativeLang = i18n.nativeLocales[selected];
                var native = nativeLang && i18n.label(s.id, nativeLang, selected);
                hint.textContent = native && native !== translated ? native : '';
                hint.hidden = !hint.textContent;
                if (!hint.hidden) hint.setAttribute('lang', nativeLang);
            } else if (hint) { hint.textContent = ''; hint.hidden = true; }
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
            // The archive can contain mixed-case codes (e.g. DEu).
            return ISO3[selected] ? ['==', ['upcase', ['get', 'country']], ISO3[selected]] : EMPTY;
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
    function updateFilters() {
        if (!map) return;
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
    }
    function syncCamera() {
        if (!map) return;
        var center = leaflet.getCenter();
        map.resize();
        // Leaflet's 256px zoom is one higher than MapLibre's 512px zoom.
        map.jumpTo({center:[center.lng, center.lat], zoom:leaflet.getZoom() - 1, bearing:0, pitch:0});
    }
    function loadSDK() {
        if (root.maplibregl && root.maplibregl.Map) return Promise.resolve(root.maplibregl);
        if (root.DetectLabHeritageSDK) return root.DetectLabHeritageSDK;
        root.DetectLabHeritageSDK = new Promise(function (resolve, reject) {
            var script = doc.createElement('script');
            script.src = 'js/maplibre-gl.js?v=20261019-tile-order';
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
                var protocol = new root.pmtiles.Protocol();
                gl.addProtocol('pmtiles', protocol.tile);
                protocolRegistered = true;
            }
            container = doc.createElement('div');
            container.className = 'heritage-global-map';
            leaflet.getContainer().appendChild(container);
            var c = leaflet.getCenter();
            map = new gl.Map({ container:container, style:{version:8, sources:{}, layers:[]},
                center:[c.lng,c.lat], zoom:leaflet.getZoom()-1, interactive:false,
                attributionControl:false, fadeDuration:0, renderWorldCopies:false });
            map.on('error', function (e) {
                var msg = e && e.error && e.error.message || 'Tile error';
                SOURCES.filter(function (s) { return active[s.id]; }).forEach(function (s) { status(s, msg, true); });
            });
            leaflet.on('move zoom resize', syncCamera);
            leaflet.on('click', function (e) {
                if (!selected || !map) return;
                var point = map.project([e.latlng.lng, e.latlng.lat]);
                var ids = SOURCES.filter(function (s) { return active[s.id]; })
                    .map(function (s) { return 'heritage-' + s.id; })
                    .filter(function (id) { return !!map.getLayer(id); });
                if (!ids.length) return;
                var hits = map.queryRenderedFeatures(point, {layers:ids});
                if (!hits.length) return;
                var hit = hits[0], props = hit.properties || {};
                if (typeof props.props === 'string') {
                    try { props = Object.assign({}, props, JSON.parse(props.props)); } catch (ignore) {}
                } else if (props.props && typeof props.props === 'object') {
                    props = Object.assign({}, props, props.props);
                }
                var source = SOURCES.find(function (s) { return hit.layer.id === 'heritage-' + s.id; });
                if (!source) return;
                var escape = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
                    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c];
                }); };
                var fields = source.id === 'inventories'
                    ? ['name','title','institution','licence','licence_class','country']
                    : ['name','title','description','historic','heritage','wikidata'];
                var html = '<strong>' + escape(label(source.id)) + '</strong>' + fields.filter(function (key) {
                    return props[key] != null && props[key] !== '';
                }).map(function (key) { return '<div><b>' + escape(key) + ':</b> ' + escape(props[key]) + '</div>'; }).join('');
                root.L.popup().setLatLng(e.latlng).setContent(html).openOn(leaflet);
            });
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
            map.addLayer({id:id, type:l.type, source:sourceId, 'source-layer':l['source-layer'],
                paint:l.paint, layout:l.layout || {}, filter:countryFilter(s)});
        });
        updateFilters();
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
        if (!styles[id]) styles[id] = fetch(BASE + s.style).then(function (r) {
            if (!r.ok) throw new Error('Style HTTP ' + r.status);
            return r.json();
        }).catch(function (e) { delete styles[id]; throw e; });
        Promise.all([ensureMap(), styles[id]])
            .then(function (parts) {
                if (!active[id] || !selected || (id === 'inventories' && selected === 'RO')) return;
                addStyle(s, parts[1]);
                status(s, '');
            }).catch(function (e) { if (active[id]) status(s, e.message || 'Loading failed', true); });
    }
    function updateCredits() {
        var credits = SOURCES.filter(function (s) { return active[s.id] && selected && !(selected === 'RO' && s.id === 'inventories'); })
            .map(function (s) { return s.credit; });
        var el = doc.getElementById('heritageGlobalCredits');
        if (el) { el.textContent = credits.join(' · '); el.hidden = !credits.length; }
    }
    function mount() {
        var ro = selected === 'RO';
        doc.getElementById('globalHeritageRow').hidden = ro || !selected;
        if (romaniaMount) {
            SOURCES.forEach(function (s) { (ro && s.id !== 'inventories' ? romaniaMount : globalMount).appendChild(rows[s.id]); });
        }
        rows.inventories.hidden = ro;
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
        var titleWrap = doc.createElement('span'); titleWrap.className = 'heritage-global-title-wrap';
        var title = doc.createElement('span'); title.textContent = label(s.id); titles[s.id] = title;
        var nativeHint = doc.createElement('small'); nativeHint.className = 'heritage-global-native';
        nativeHint.hidden = true; nativeHints[s.id] = nativeHint;
        titleWrap.append(title, nativeHint);
        var switcher = doc.createElement('span'); switcher.className = 'apm-toggle-switch';
        var input = doc.createElement('input'); input.type = 'checkbox'; input.setAttribute('aria-label', label(s.id)); inputs[s.id] = input;
        input.addEventListener('change', function () { toggle(s.id, input.checked); });
        var track = doc.createElement('span'); track.className = 'apm-toggle-track';
        switcher.append(input, track); labelNode.append(titleWrap, switcher); row.appendChild(labelNode);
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
    doc.addEventListener('detectlab:langchange', refreshLabels);
    doc.addEventListener('detectlab:country-geometry-ready', updateFilters);
    doc.addEventListener('detectlab:country-lockchange', function (e) { if (!e.detail || !e.detail.locked) select(null); });
    doc.addEventListener('detectlab:country-cleared', function () { select(null); });
    // Also re-check after a restored selection has finished loading its atlas.
    mount();
    root.DetectLabHeritage = {toggle:toggle, select:select, getMap:function () { return map; },
        filter:countryFilter, sources:SOURCES, active:active};
})(window, document);
