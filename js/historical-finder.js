/* „Alte hărți / Other maps” — the Historical Map Finder sub-layer.
 *
 * Switch it on → pick a point and a radius on the map → a window lists every
 * map available there (engine: js/historical-finder-sources.js). Any map can be
 * starred; starred maps show up as sub-layers in the layers panel whenever the
 * map view overlaps the area they cover. See HISTORICAL_FINDER.md. */
(function (root, document) {
    'use strict';

    var ASSETS = {
        engine: 'js/historical-finder-sources.js?v=20261230-hist-finder',
        warped: 'js/vendor/allmaps-leaflet-1.0.0-beta.55.min.js',
        maps: 'data/historical-finder-maps.json?v=20261230-hist-finder',
        services: 'data/historical-finder-services.json?v=20261230-hist-finder'
    };
    var FAV_KEY = 'dl_hf_favorites_v1';
    var AGOL_KEY = 'dl_hf_arcgis_items';
    var FAV_MAX = 200;
    var PANE = 'pane_hist_finder';

    var TEXT = {
        ro: {
            title: 'Alte hărți', pick: 'Atinge harta ca să alegi zona.', picked: 'Zonă aleasă. Atinge din nou ca s-o muți.',
            radius: 'Rază', search: 'Caută hărți', cancel: 'Renunță', close: 'Închide', area: 'Altă zonă', open: 'Lista de hărți',
            choose: 'Alege zona', maps: 'Hărți', terrainGroup: 'Seturi de teren', terrainMissed: '{n} nu au răspuns', services: 'Servicii web', favs: 'Favorite', filter: 'Filtrează după titlu sau an',
            show: 'Arată pe hartă', hide: 'Ascunde', loading: 'Se încarcă…', star: 'Adaugă la favorite', unstar: 'Scoate din favorite',
            info: 'Detalii', whole: 'Toată harta', wholeBusy: 'Caut foile…', wholeDone: '{n} foi', allShow: 'Arată toate (regionale)',
            none: 'Ascunde tot', save: 'Salvează lista', searching: 'Caut… {a} din {b} surse, {n} hărți până acum', found: '{n} hărți găsite în zonă',
            empty: 'Nu am găsit hărți aici. Mărește raza sau alege altă zonă.', noFavs: 'Apasă steluța de lângă o hartă ca s-o păstrezi aici.',
            world: 'Hărți mondiale și continentale', unavailable: 'indisponibil', loadFail: 'Nu am putut încărca căutarea de hărți. Verifică internetul și încearcă din nou.',
            drawFail: 'Harta nu poate fi afișată: serverul ei nu răspunde.', agol: 'Hărțile mele ArcGIS', agolHint: 'Lipește linkuri sau ID-uri ArcGIS, unul pe rând',
            q: 'Caută după nume (opțional)', all: 'Tiles și WMS', tms: 'Doar tiles', wms: 'Doar WMS', kinds: 'Toate tipurile', qms: 'Întreabă și NextGIS QMS',
            findServices: 'Caută servicii', foundServices: '{n} servicii au răspuns în zonă', servicesHint: 'Ortofotoplanuri și alte hărți web care acoperă zona aleasă.',
            favGone: 'Lista de favorite e plină.', minimise: 'Restrânge', expand: 'Extinde'
        },
        en: {
            title: 'Other maps', pick: 'Tap the map to choose the area.', picked: 'Area chosen. Tap again to move it.',
            radius: 'Radius', search: 'Find maps', cancel: 'Cancel', close: 'Close', area: 'New area', open: 'Map list',
            choose: 'Choose area', maps: 'Maps', terrainGroup: 'Terrain datasets', terrainMissed: '{n} did not answer', services: 'Web services', favs: 'Favourites', filter: 'Filter by title or year',
            show: 'Show on map', hide: 'Hide', loading: 'Loading…', star: 'Add to favourites', unstar: 'Remove from favourites',
            info: 'Details', whole: 'Whole map', wholeBusy: 'Finding sheets…', wholeDone: '{n} sheets', allShow: 'Show all (regional)',
            none: 'Hide all', save: 'Save list', searching: 'Searching… {a} of {b} sources, {n} maps so far', found: '{n} maps found in this area',
            empty: 'No maps found here. Try a larger radius or another area.', noFavs: 'Tap the star next to a map to keep it here.',
            world: 'World and continental maps', unavailable: 'unavailable', loadFail: 'Could not load the map search. Check your connection and try again.',
            drawFail: 'This map cannot be drawn: its server does not answer.', agol: 'My ArcGIS maps', agolHint: 'Paste ArcGIS item links or IDs, one per line',
            q: 'Search names (optional)', all: 'Tiles and WMS', tms: 'Tiles only', wms: 'WMS only', kinds: 'All kinds', qms: 'Also ask NextGIS QMS',
            findServices: 'Find services', foundServices: '{n} services answered in this area', servicesHint: 'Orthophotos and other web maps covering the chosen area.',
            favGone: 'The favourites list is full.', minimise: 'Collapse', expand: 'Expand'
        }
    };
    function t(key, vars) {
        var lang = root._currentLang && root._currentLang() === 'ro' ? 'ro' : 'en';
        return String(TEXT[lang][key]).replace(/\{(\w+)\}/g, function (_, k) { return vars[k]; });
    }

    var S = {
        on: false, run: 0, serviceRun: 0, point: null, km: 5, opacity: 0.8,
        items: [], services: [], overlays: new Map(), warped: null, favorites: [],
        engine: null, data: null, serviceData: null, loading: null,
        win: null, bar: null, shape: null, tab: 'maps', filter: ''
    };

    function lmap() { return root._dlMap || null; }
    function el(tag, className, textContent) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (textContent != null) node.textContent = textContent;
        return node;
    }
    function button(label, onclick, className) {
        var node = el('button', className || 'hf-btn', label);
        node.type = 'button';
        node.onclick = onclick;
        return node;
    }
    function safeUrl(url) { return /^https?:\/\//i.test(String(url || '')) ? String(url) : ''; }
    function keyOf(m) { return m.url || (m.spec && m.spec.url) || m.title; }

    // ── favourites ──
    function loadFavorites() {
        try {
            var list = JSON.parse(root.localStorage.getItem(FAV_KEY) || '[]');
            return Array.isArray(list) ? list.filter(validFavorite).slice(0, FAV_MAX) : [];
        } catch (e) { return []; }
    }
    function validFavorite(f) {
        if (!f || typeof f.title !== 'string' || !Array.isArray(f.bbox) || f.bbox.length !== 4 || !f.bbox.every(Number.isFinite)) return false;
        if (f.kind === 'terrain') return !!(f.spec && typeof f.spec.terrainId === 'string' && safeUrl(f.spec.url));
        return f.kind === 'allmaps' ? !!safeUrl(f.url) : f.kind === 'tiles' && !!(f.spec && safeUrl(f.spec.url));
    }
    function saveFavorites() {
        try { root.localStorage.setItem(FAV_KEY, JSON.stringify(S.favorites)); } catch (e) { /* kept for this visit only */ }
    }
    function isFavorite(m) { var k = keyOf(m); return S.favorites.some(function (f) { return keyOf(f) === k; }); }
    /** Only what is needed to list and draw the map again later. */
    function snapshot(m) {
        var c = S.point, bbox = m.bbox || (m.geom && geomBox(m.geom)) || (c ? areaBox(c, S.km) : null);
        return {
            kind: m.kind, url: m.url, spec: m.spec, title: m.title, year: m.year, sourceName: m.sourceName,
            geom: m.geom || null, bbox: bbox, thumb: m.thumb, infoUrl: m.infoUrl
        };
    }
    function toggleFavorite(m) {
        var k = keyOf(m);
        if (isFavorite(m)) S.favorites = S.favorites.filter(function (f) { return keyOf(f) !== k; });
        else if (S.favorites.length >= FAV_MAX) { status(t('favGone')); return; }
        else {
            var snap = snapshot(m);
            if (!validFavorite(snap)) return;
            S.favorites.push(snap);
        }
        saveFavorites();
        paintStars();
        renderFavorites();
        renderSublayers();
    }
    function geomBox(geom) {
        var b = root.L.geoJSON(geom).getBounds();
        return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    }
    function areaBox(c, km) {
        var dy = km / 110.57, dx = km / (111.32 * Math.cos(c.lat * Math.PI / 180));
        return [c.lng - dx, c.lat - dy, c.lng + dx, c.lat + dy];
    }
    /** Favourites whose footprint overlaps a [west, south, east, north] view. */
    function favoritesInView(favorites, view) {
        return favorites.filter(function (f) {
            var b = f.bbox;
            return b[0] <= view[2] && b[2] >= view[0] && b[1] <= view[3] && b[3] >= view[1];
        });
    }

    // ── lazy assets ──
    var scripts = {};
    function loadScript(src) {
        return scripts[src] || (scripts[src] = new Promise(function (resolve, reject) {
            var node = document.createElement('script');
            node.src = src;
            node.onload = resolve;
            node.onerror = function () { delete scripts[src]; node.remove(); reject(new Error(src)); };
            document.head.appendChild(node);
        }));
    }
    function getJson(url) {
        return root.fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status + ''); return r.json(); });
    }
    function ensureEngine() {
        if (S.engine) return Promise.resolve(S.engine);
        if (S.loading) return S.loading;
        S.loading = Promise.all([loadScript(ASSETS.engine), getJson(ASSETS.maps)]).then(function (loaded) {
            S.data = loaded[1];
            S.engine = root.DLFinderEngine({
                data: S.data, pane: PANE,
                run: function () { return S.run; },
                opacity: function () { return S.opacity; },
                agolText: function () { try { return root.localStorage.getItem(AGOL_KEY) || ''; } catch (e) { return ''; } }
            });
            return S.engine;
        }).finally(function () { S.loading = null; });
        return S.loading;
    }
    function ensurePane(map) {
        if (map.getPane(PANE)) return;
        map.createPane(PANE);
        // Above every base map (the satellite pane sits at 398), below markers and sites.
        map.getPane(PANE).style.zIndex = 599;
    }

    // ── terrain datasets (the „Biblioteca de seturi de teren”) ──
    /* Elevation tiles are numbers, not pictures: each tile is drawn here as
     * relief (height tint + hillshade) so it can be shown like any other map. */
    var WORLD = [-180, -85, 180, 85];
    var RAMP = [[-6000, 18, 40, 92], [-200, 62, 122, 180], [-1, 150, 196, 222], [0, 112, 150, 104], [250, 158, 178, 112],
        [800, 206, 187, 128], [1800, 165, 122, 86], [3200, 148, 142, 140], [5000, 245, 245, 245]];

    function terrainLibrary() {
        var lib = root.DETECTLAB_SOURCE_LIBRARY;
        return (lib && lib.terrain) || [];
    }
    function terrainSource(entry) {
        return {
            tiles: [entry.url], encoding: entry.type === 'terrainrgb' ? 'mapbox' : 'terrarium', tileSize: entry.tileSize || 256,
            minzoom: entry.minzoom || 0, maxzoom: entry.maxzoom || 15, sparse: false
        };
    }
    function elevationGrid(entry, coords) {
        if (!root.DLTerrainTiles) return Promise.reject(new Error('no elevation reader'));
        return root.DLTerrainTiles.elevation(terrainSource(entry), coords);
    }
    /** Datasets whose declared bounds meet the area; no bounds means worldwide. */
    function terrainsFor(entries, box) {
        return entries.filter(function (e) {
            var b = e.bounds;
            return !b || (b[0] <= box[2] && b[2] >= box[0] && b[1] <= box[3] && b[3] >= box[1]);
        });
    }
    function tint(h) {
        var i = 1;
        while (i < RAMP.length - 1 && h > RAMP[i][0]) i++;
        var a = RAMP[i - 1], b = RAMP[i], f = Math.max(0, Math.min(1, (h - a[0]) / (b[0] - a[0])));
        return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
    }
    function drawRelief(canvas, grid, coords) {
        var n = 256, ctx = canvas.getContext('2d'), image = ctx.createImageData(n, n);
        var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (coords.y + 0.5) / Math.pow(2, coords.z))));
        var cell = 40075016 * Math.cos(lat) / (n * Math.pow(2, coords.z));
        for (var y = 0; y < n; y++) {
            for (var x = 0; x < n; x++) {
                var i = y * n + x, h = grid[i];
                if (h !== h) continue; // no data: stays transparent
                var l = x ? i - 1 : i, r = x < n - 1 ? i + 1 : i, u = y ? i - n : i, d = y < n - 1 ? i + n : i;
                var dx = ((grid[r] - grid[l]) || 0) / (cell * ((r - l) || 1)) * 2;
                var dy = ((grid[d] - grid[u]) || 0) / (cell * (((d - u) / n) || 1)) * 2;
                // Light from the north-west, 45° up; 2x vertical exaggeration.
                var shade = Math.max(0, (dx * 0.5 + dy * 0.5 + 0.707) / Math.sqrt(1 + dx * dx + dy * dy));
                var c = tint(h), k = 0.35 + 0.92 * shade, p = i * 4;
                image.data[p] = c[0] * k;
                image.data[p + 1] = c[1] * k;
                image.data[p + 2] = c[2] * k;
                image.data[p + 3] = 255;
            }
        }
        ctx.putImageData(image, 0, 0);
    }
    function terrainLayer(entry) {
        var layer = root.L.gridLayer({
            pane: PANE, opacity: S.opacity, maxZoom: 22, maxNativeZoom: entry.maxzoom || 15, attribution: entry.attribution || '',
            bounds: entry.bounds ? [[entry.bounds[1], entry.bounds[0]], [entry.bounds[3], entry.bounds[2]]] : undefined
        });
        layer.createTile = function (coords, done) {
            var canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            elevationGrid(entry, coords).then(function (grid) {
                drawRelief(canvas, grid, coords);
                done(null, canvas);
            }).catch(function (err) { done(err, canvas); });
            return canvas;
        };
        return layer;
    }
    /** The tile about as large as the chosen area, around its centre. */
    function areaTile(c, km, maxzoom) {
        var z = Math.round(Math.log2(40075 * Math.cos(c.lat * Math.PI / 180) / (2 * km)));
        z = Math.max(0, Math.min(z, 12, maxzoom));
        var n = Math.pow(2, z), rad = c.lat * Math.PI / 180;
        return {
            z: z, x: Math.floor((c.lng + 180) / 360 * n),
            y: Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n)
        };
    }
    /** Real heights here? Empty tiles are flat; bathymetry needs ground below sea level. */
    function hasRelief(grid, entry) {
        var min = Infinity, max = -Infinity;
        for (var i = 0; i < grid.length; i++) {
            var h = grid[i];
            if (h === h) { if (h < min) min = h; if (h > max) max = h; }
        }
        return max - min > 0.5 && (!/bathymetr/i.test(entry.name) || min < -1);
    }
    /* A dataset is listed only when it has data around the chosen point. */
    async function searchTerrains(c, km, id, add) {
        var missed = 0;
        await Promise.all(terrainsFor(terrainLibrary(), areaBox(c, km)).map(async function (entry) {
            var coords = areaTile(c, km, entry.maxzoom || 15), grid;
            try { grid = await elevationGrid(entry, coords); } catch (e) { missed++; return; }
            if (id !== S.run || !hasRelief(grid, entry)) return;
            var full = document.createElement('canvas'), small = document.createElement('canvas');
            full.width = full.height = 256; small.width = small.height = 96;
            drawRelief(full, grid, coords);
            small.getContext('2d').drawImage(full, 0, 0, 96, 96);
            var bbox = entry.bounds || WORLD;
            add({
                kind: 'terrain', spec: { url: entry.url, terrainId: entry.id }, title: entry.name, thumb: small.toDataURL('image/jpeg', 0.8),
                sort: entry.resolutionM || 1000, // finest grid first
                year: ['relief', entry.resolutionM ? entry.resolutionM + ' m' : ''].filter(Boolean).join(' · '),
                bbox: bbox, geom: S.engine.boxGeom(bbox), infoUrl: entry.infoUrl
            });
        }));
        return missed ? t('terrainMissed', { n: missed }) : '';
    }

    // ── overlays ──
    function isShown(m) { return S.overlays.has(keyOf(m)); }
    async function warpedLayer() {
        await loadScript(ASSETS.warped);
        if (!S.warped) {
            var map = lmap();
            ensurePane(map);
            S.warped = new root.DLWarpedMapLayer(null, { pane: PANE });
            S.warped.addTo(map);
            S.warped.setOpacity(S.opacity);
        }
        return S.warped;
    }
    async function addAnnotation(annotation) {
        var layer = await warpedLayer();
        var result = [await layer.addGeoreferenceAnnotation(annotation)].flat();
        var failed = result.find(function (r) { return r instanceof Error; });
        if (failed) throw failed;
        if (layer._update) layer._update();
    }
    /* The warped layer is rebuilt from what is still switched on. */
    async function rebuildWarped() {
        if (S.warped) { S.warped.remove(); S.warped = null; }
        var left = Array.from(S.overlays.values()).filter(function (o) { return o.annotation; });
        for (var i = 0; i < left.length; i++) await addAnnotation(left[i].annotation);
    }
    function tileOverlay(entry, spec, isFallback) {
        var map = lmap(), ok = 0, failed = 0;
        var layer = S.engine.makeTileLayer(spec);
        layer.on('tileload', function () { ok++; });
        layer.on('tileerror', function () { failed++; });
        layer.on('load', function () {
            if (ok || !failed || !spec.slow || entry.layer !== layer) return;
            // Map Warper: the tiles fail, so try the same map through its image service.
            setTimeout(function () {
                if (entry.layer !== layer) return;
                layer.remove();
                if (!isFallback && spec.fallback) tileOverlay(entry, spec.fallback, true);
                else { S.overlays.delete(entry.key); status(t('drawFail')); paintButtons(); renderSublayers(); }
            });
        });
        entry.layer = layer;
        layer.addTo(map);
    }
    /** Switch one map on or off. Resolves false when it could not be drawn. */
    async function setShown(m, on) {
        var k = keyOf(m), map = lmap();
        if (!map) return false;
        try {
            var current = S.overlays.get(k);
            if (!on) {
                if (current) {
                    S.overlays.delete(k);
                    if (current.layer) current.layer.remove();
                    else await rebuildWarped();
                }
            } else if (!current) {
                await ensureEngine();
                ensurePane(map);
                var entry = { key: k };
                S.overlays.set(k, entry);
                if (m.kind === 'tiles') tileOverlay(entry, m.spec, false);
                else if (m.kind === 'terrain') {
                    // Only the library's own address is read, never a stored one.
                    var dataset = terrainLibrary().find(function (e) { return e.id === m.spec.terrainId; });
                    if (!dataset) throw new Error('terrain dataset is gone');
                    entry.layer = terrainLayer(dataset).addTo(map);
                }
                else {
                    var annotation = m.annotation || await getJson(m.url);
                    if (S.overlays.get(k) !== entry) return true; // switched off meanwhile
                    entry.annotation = m.annotation = annotation;
                    await addAnnotation(annotation);
                }
            }
            paintButtons();
            renderSublayers();
            return true;
        } catch (err) {
            console.warn('[historical finder]', err);
            S.overlays.delete(k);
            status(t('drawFail'));
            paintButtons();
            renderSublayers();
            return false;
        }
    }
    function hideAll() {
        S.overlays.forEach(function (o) { if (o.layer) o.layer.remove(); });
        S.overlays.clear();
        if (S.warped) { S.warped.remove(); S.warped = null; }
        paintButtons();
        renderSublayers();
    }
    function setOpacity(value) {
        S.opacity = Math.max(0, Math.min(100, Number(value) || 0)) / 100;
        var pct = document.getElementById('otherMapsPct');
        if (pct) pct.textContent = Math.round(S.opacity * 100) + '%';
        S.overlays.forEach(function (o) { if (o.layer) o.layer.setOpacity(S.opacity); });
        if (S.warped) S.warped.setOpacity(S.opacity);
    }
    function zoomTo(m) {
        var map = lmap(), b = m.bbox || (m.geom && geomBox(m.geom));
        if (!map || !b) return;
        var wide = root.innerWidth > 700;
        map.fitBounds([[b[1], b[0]], [b[3], b[2]]], {
            paddingTopLeft: [20, 20],
            paddingBottomRight: wide ? [S.win ? 420 : 20, 20] : [20, S.win ? Math.round(root.innerHeight * 0.55) : 20]
        });
    }

    // ── area picking ──
    function clearShape() {
        if (S.shape) { S.shape.remove(); S.shape = null; }
    }
    function drawShape() {
        var map = lmap();
        clearShape();
        if (!map || !S.point) return;
        var L = root.L;
        var circle = L.circle(S.point, { radius: S.km * 1000, color: '#ffe9b8', weight: 1.5, fillColor: '#c8a96e', fillOpacity: 0.06, interactive: false });
        var dot = L.circleMarker(S.point, { radius: 5, color: '#ffe9b8', weight: 2, fillColor: '#c8a96e', fillOpacity: 1, interactive: false });
        circle._dl3dSkip = dot._dl3dSkip = true;
        S.shape = L.layerGroup([circle, dot]).addTo(map);
    }
    function stopPicking() {
        if (!S.bar) return;
        if (S.bar.map3d) S.bar.map3d.off('click', S.bar.onTap);
        else if (root.DetectLabLidar3D) root.DetectLabLidar3D.endPick({ silent: true });
        S.bar.node.remove();
        S.bar = null;
    }
    function closePanel() {
        var panel = document.getElementById('transpPanel');
        if (panel && panel.classList.contains('open') && root.toggleTranspPanel) root.toggleTranspPanel();
    }
    function startPicking() {
        stopPicking();
        closeWindow();
        closePanel();
        var node = el('div', 'hf-pick'), text = el('p', 'hf-pick-text', t(S.point ? 'picked' : 'pick'));
        node.setAttribute('role', 'status');
        var label = el('label', 'hf-pick-radius'), value = el('span', null, S.km + ' km'), range = el('input');
        range.type = 'range'; range.min = 1; range.max = 25; range.value = S.km;
        range.setAttribute('aria-label', t('radius'));
        label.append(el('span', null, t('radius')), range, value);
        var go = button(t('search'), function () { stopPicking(); openWindow('maps'); search(); }, 'hf-btn hf-primary');
        go.disabled = !S.point;
        range.oninput = function () { S.km = Number(range.value); value.textContent = S.km + ' km'; if (S.point) drawShape(); };
        var row = el('div', 'hf-row');
        row.append(button(t('cancel'), function () {
            stopPicking();
            if (!S.items.length) { clearShape(); setToggle(false); S.on = false; renderRow(); }
        }), go);
        node.append(text, label, row);
        document.body.appendChild(node);

        var propose = function (lat, lng) {
            S.point = root.L.latLng(lat, lng).wrap();
            drawShape();
            text.textContent = t('picked');
            go.disabled = false;
        };
        var viewer = root.DetectLabMap3D;
        var map3d = viewer && viewer.isOpen && viewer.isOpen() ? viewer.getMap() : null;
        S.bar = { node: node, map3d: map3d, onTap: function (e) { propose(e.lngLat.lat, e.lngLat.lng); } };
        if (map3d) map3d.on('click', S.bar.onTap);
        else if (root.DetectLabLidar3D) {
            root.DetectLabLidar3D.beginPick({
                radiusKm: S.km, keep: true,
                onPick: function (p) { propose(p.lat, p.lng); },
                onCancel: stopPicking
            });
        }
        if (S.point) drawShape();
    }

    // ── searching ──
    function status(message) {
        var node = S.win && S.win.querySelector('.hf-status');
        if (node) node.textContent = message || '';
    }
    async function search() {
        var id = ++S.run;
        S.items = [];
        status(t('loading'));
        var E;
        try { E = await ensureEngine(); } catch (e) { status(t('loadFail')); return; }
        if (id !== S.run || !S.point) return;
        var c = S.point, km = S.km, cbox = E.areaBox(c, km);
        var sources = E.SOURCES.filter(function (s) { return !s.bbox || E.boxesMeet(s.bbox, cbox); });
        S.done = 0; S.total = sources.length; S.notes = {};
        // The terrain library goes first: its group heads the list.
        sources.unshift({ id: 'terrain', name: t('terrainGroup'), run: searchTerrains });
        S.total = sources.length;
        S.sources = sources;
        renderMaps();
        var probes = 0, queue = [];
        var pump = function () {
            while (probes < 6 && queue.length) {
                var job = queue.shift(); probes++;
                E.probe(job.url).then(function (job2, ok) { probes--; job2.done(ok); pump(); }.bind(null, job));
            }
        };
        await Promise.all(sources.map(async function (source) {
            var pending = 0;
            var add = function (m) {
                if (id !== S.run) return;
                m.sourceName = source.id === 'allmaps' ? (E.HOST_NAMES[m.domain] || '') : source.name.split(':')[0].split(' (')[0];
                m.group = m.wide ? 'world' : source.id === 'allmaps' && E.HOST_NAMES[m.domain] ? E.HOST_NAMES[m.domain] : source.name;
                if (m.kind === 'tiles' && !m.thumb) m.thumb = E.tilePreview(m.spec, c, km);
                if (!m.bbox && m.geom) m.bbox = E.geomBox(m.geom);
                var place = function () { if (id !== S.run) return; S.items.push(m); queueRender(); };
                if (!m.probe) { place(); return; }
                pending++;
                queue.push({ url: m.thumb, done: function (ok) { pending--; if (ok) place(); } });
                pump();
            };
            try {
                var note = await source.run(c, km, id, add);
                if (note) S.notes[source.name] = note;
            } catch (err) { S.notes[source.name] = t('unavailable') + ' (' + err.message + ')'; }
            while (pending > 0 && id === S.run) await new Promise(function (r) { setTimeout(r, 150); });
            if (id === S.run) { S.done++; queueRender(); }
        }));
    }
    async function searchServices(options) {
        var id = ++S.serviceRun, run = ++S.run;
        S.services = []; S.done = S.total = 0;
        renderServices();
        status(t('loading'));
        try {
            var E = await ensureEngine();
            S.serviceData = S.serviceData || await getJson(ASSETS.services);
            if (id !== S.serviceRun || !S.point) return;
            var note = await E.searchServices(Object.assign({ services: S.serviceData.svc, c: S.point, km: S.km }, options), run, function (m, group) {
                if (id !== S.serviceRun) return;
                m.group = group === 'qms' ? 'NextGIS QMS' : E.CATS[group] || E.CATS.other;
                S.services.push(m);
                queueServices();
            });
            if (id === S.serviceRun) { renderServices(); status([t('foundServices', { n: S.services.length }), note].filter(Boolean).join(' · ')); }
        } catch (e) { if (id === S.serviceRun) status(t('loadFail')); }
    }

    // ── cards ──
    var watcher = null;
    function card(m) {
        var node = el('article', 'hf-card');
        node.dataset.key = keyOf(m);
        var img = el('img');
        img.loading = 'lazy'; img.alt = ''; img.referrerPolicy = 'no-referrer';
        if (safeUrl(m.thumb) || /^data:image\//.test(m.thumb || '')) { img.src = m.thumb; img.onerror = function () { img.classList.add('hf-none'); }; }
        else img.className = 'hf-none';
        img.onclick = function () { zoomTo(m); };
        var info = el('div', 'hf-info');
        var name = button(m.title, function () { zoomTo(m); }, 'hf-name');
        info.append(name, el('div', 'hf-meta', [m.year, m.sourceName].filter(Boolean).join(' · ')));
        var actions = el('div', 'hf-actions');
        var toggle = button('', async function () {
            var on = !isShown(m);
            // Relief covers whole countries: keep the view the user is looking at.
            if (on && m.kind !== 'terrain') zoomTo(m);
            toggle.disabled = true; toggle.textContent = t('loading');
            await setShown(m, on);
            toggle.disabled = false;
            paintButtons();
        }, 'hf-btn hf-toggle');
        toggle._hfItem = m;
        var star = button('', function () { toggleFavorite(m); }, 'hf-btn hf-star');
        star._hfItem = m;
        actions.append(toggle, star);
        if (safeUrl(m.infoUrl)) {
            var link = el('a', 'hf-btn', t('info'));
            link.href = m.infoUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
            actions.append(link);
        }
        info.append(actions);
        node.append(img, info);
        paintToggle(toggle);
        paintStar(star);
        if (m.kind === 'allmaps' && !m.sheet && !m.wide && watcher && (m.manifestUri || (m.scale && m.area && m.domain))) {
            node._hfItem = m;
            watcher.observe(node);
        }
        return node;
    }
    function paintToggle(node) {
        var on = isShown(node._hfItem);
        node.textContent = t(on ? 'hide' : 'show');
        node.classList.toggle('hf-on', on);
    }
    function paintStar(node) {
        var on = isFavorite(node._hfItem);
        node.textContent = on ? '★' : '☆';
        node.classList.toggle('hf-on', on);
        node.setAttribute('aria-pressed', String(on));
        node.setAttribute('aria-label', t(on ? 'unstar' : 'star'));
        node.title = t(on ? 'unstar' : 'star');
    }
    function paintButtons() {
        if (S.win) S.win.querySelectorAll('.hf-toggle:not(:disabled)').forEach(paintToggle);
    }
    function paintStars() {
        if (S.win) S.win.querySelectorAll('.hf-star').forEach(paintStar);
    }
    /** “Whole map”: offered once a card scrolls into view and has more sheets. */
    async function offerWhole(node) {
        var m = node._hfItem, E = S.engine;
        var kind = m.manifestUri && await E.isAtlas(m.manifestUri) ? 'atlas' : m.scale && m.area && m.domain && await E.hasNeighbours(m) ? 'series' : null;
        if (!kind || !node.isConnected) return;
        var whole = button(t('whole'), async function () {
            var id = S.run;
            whole.disabled = true; whole.textContent = t('wholeBusy');
            try {
                var sheets = kind === 'atlas' ? await E.atlasSheets(m) : await E.seriesSheets(m, id);
                if (id !== S.run) return;
                var group = el('details', 'hf-group'), body = el('div');
                group.open = true;
                group.append(el('summary', null, m.title + ' (' + t('wholeDone', { n: sheets.length }) + ')'));
                group.append(button(t('allShow'), function () { showMany(sheets); }), body);
                sheets.forEach(function (x) { x.sheet = true; body.append(card(x)); });
                node.after(group);
                whole.textContent = t('wholeDone', { n: sheets.length });
            } catch (err) {
                console.warn('[historical finder] whole map', err);
                whole.disabled = false; whole.textContent = t('whole');
            }
        });
        node.querySelector('.hf-actions').append(whole);
    }
    async function showMany(list) {
        var id = S.run;
        for (var i = 0; i < list.length && id === S.run && S.on; i++) {
            if (list[i].kind === 'allmaps') await setShown(list[i], true);
        }
    }

    // ── window ──
    var pendingRender = 0, pendingServices = 0;
    function queueRender() {
        if (!pendingRender) pendingRender = setTimeout(function () { pendingRender = 0; renderMaps(); }, 120);
    }
    function queueServices() {
        if (!pendingServices) pendingServices = setTimeout(function () { pendingServices = 0; renderServices(); }, 120);
    }
    /* Cards are kept between renders so open groups, scroll position and busy
       buttons survive while results keep arriving. */
    function fillGroups(box, items, order) {
        var groups = box._hfGroups || (box._hfGroups = new Map());
        var seen = box._hfSeen || (box._hfSeen = new Set());
        items.forEach(function (m) {
            var group = groups.get(m.group);
            if (!group) {
                group = el('details', 'hf-group');
                group.open = m.group !== 'world';
                group._title = el('summary');
                group._body = el('div');
                group.append(group._title, group._body);
                group._order = m.group === 'world' ? 1e6 : order(m.group);
                groups.set(m.group, group);
                var next = Array.from(box.children).find(function (other) { return other._order > group._order; });
                box.insertBefore(group, next || null);
            }
            if (seen.has(keyOf(m))) return;
            seen.add(keyOf(m));
            var node = card(m);
            node.dataset.sort = m.sort || 0;
            node.dataset.text = (m.title + ' ' + (m.year || '')).toLowerCase();
            var after = Array.from(group._body.children).find(function (other) { return Number(other.dataset.sort) > (m.sort || 0); });
            group._body.insertBefore(node, after || null);
        });
        groups.forEach(function (group, name) {
            var cards = group._body.querySelectorAll(':scope > .hf-card');
            var visible = 0;
            cards.forEach(function (c) { c.hidden = !!S.filter && c.dataset.text.indexOf(S.filter) < 0; if (!c.hidden) visible++; });
            group._title.textContent = (name === 'world' ? t('world') : name) + ' (' + visible + ')';
            group.hidden = !visible;
        });
    }
    function renderMaps() {
        if (!S.win) return;
        var box = S.win.querySelector('.hf-list-maps');
        if (box._hfRun !== S.run && S.tab === 'maps') { box.replaceChildren(); box._hfGroups = null; box._hfSeen = null; box._hfRun = S.run; }
        var names = (S.sources || []).map(function (s) { return s.name; });
        fillGroups(box, S.items, function (name) { var i = names.indexOf(name); return i < 0 ? 0.5 : i; });
        if (S.tab !== 'maps') return;
        if (S.total && S.done < S.total) status(t('searching', { a: S.done, b: S.total, n: S.items.length }));
        else if (S.total) {
            var notes = Object.keys(S.notes).map(function (name) { return name.split(':')[0] + ': ' + S.notes[name]; });
            status([S.items.length ? t('found', { n: S.items.length }) : t('empty')].concat(notes).join(' · '));
        }
    }
    function renderServices() {
        if (!S.win) return;
        var box = S.win.querySelector('.hf-list-services');
        if (box._hfRun !== S.serviceRun) { box.replaceChildren(); box._hfGroups = null; box._hfSeen = null; box._hfRun = S.serviceRun; }
        var filter = S.filter;
        S.filter = '';
        fillGroups(box, S.services, function () { return 1; });
        S.filter = filter;
        if (S.tab === 'services' && S.services.length) status(t('foundServices', { n: S.services.length }));
    }
    function renderFavorites() {
        if (!S.win) return;
        var box = S.win.querySelector('.hf-list-favs');
        box.replaceChildren();
        if (!S.favorites.length) box.append(el('p', 'hf-empty', t('noFavs')));
        S.favorites.forEach(function (f) { box.append(card(Object.assign({ sheet: true }, f))); });
    }
    function setTab(name) {
        S.tab = name;
        if (!S.win) return;
        S.win.querySelectorAll('[data-tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
        S.win.querySelectorAll('[data-pane]').forEach(function (p) { p.hidden = p.dataset.pane !== name; });
        status('');
        if (name === 'maps') renderMaps();
        if (name === 'services') renderServices();
        if (name === 'favs') renderFavorites();
    }
    function saveList() {
        var data = { type: 'FeatureCollection', features: S.items.filter(function (m) { return m.geom; }).map(function (m) {
            return { type: 'Feature', geometry: m.geom, properties: { title: m.title, year: m.year, source: m.sourceName || 'Allmaps', url: m.url || (m.spec && m.spec.url) } };
        }) };
        var a = el('a');
        a.download = 'historical-maps.geojson';
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/geo+json' }));
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }
    function select(options) {
        var node = el('select', 'hf-input');
        options.forEach(function (o) { var opt = el('option', null, o[1]); opt.value = o[0]; node.append(opt); });
        return node;
    }
    function closeWindow() {
        if (watcher) { watcher.disconnect(); watcher = null; }
        if (S.win) { S.win.remove(); S.win = null; }
        if (!S.bar) clearShape();
    }
    function openWindow(tab) {
        if (S.win) { setTab(tab || S.tab); return; }
        closePanel();
        var win = el('section', 'hf-window');
        win.id = 'hfWindow';
        win.setAttribute('role', 'dialog');
        win.setAttribute('aria-label', t('title'));
        // Clicks inside must not reach the map or close other panels.
        if (root.L && root.L.DomEvent) { root.L.DomEvent.disableClickPropagation(win); root.L.DomEvent.disableScrollPropagation(win); }

        var head = el('header', 'hf-head');
        var fold = button('⌄', function () {
            var folded = win.classList.toggle('hf-folded');
            fold.textContent = folded ? '⌃' : '⌄';
            fold.setAttribute('aria-label', t(folded ? 'expand' : 'minimise'));
        }, 'hf-btn hf-icon hf-fold');
        fold.setAttribute('aria-label', t('minimise'));
        var x = button('✕', closeWindow, 'hf-btn hf-icon');
        x.setAttribute('aria-label', t('close'));
        head.append(el('h2', null, t('title')), button(t('area'), startPicking), fold, x);

        var tabs = el('div', 'hf-tabs');
        tabs.setAttribute('role', 'tablist');
        ['maps', 'services', 'favs'].forEach(function (name) {
            var b = button(t(name), function () { setTab(name); }, 'hf-tab');
            b.dataset.tab = name;
            b.setAttribute('role', 'tab');
            tabs.append(b);
        });

        var body = el('div', 'hf-body');

        var maps = el('div');
        maps.dataset.pane = 'maps';
        var filter = el('input', 'hf-input');
        filter.type = 'search'; filter.placeholder = t('filter'); filter.setAttribute('aria-label', t('filter'));
        filter.oninput = function () { S.filter = filter.value.trim().toLowerCase(); renderMaps(); };
        S.filter = '';
        var bulk = el('div', 'hf-row');
        bulk.append(
            button(t('allShow'), function () { showMany(S.items.filter(function (m) { return !m.wide; })); }),
            button(t('none'), hideAll),
            button(t('save'), saveList));
        var agol = el('details', 'hf-agol'), area = el('textarea', 'hf-input');
        area.rows = 2; area.placeholder = t('agolHint');
        try { area.value = root.localStorage.getItem(AGOL_KEY) || ''; } catch (e) { /* private mode */ }
        area.oninput = function () { try { root.localStorage.setItem(AGOL_KEY, area.value); } catch (e) { /* private mode */ } };
        agol.append(el('summary', null, t('agol')), area);
        maps.append(filter, bulk, agol, el('div', 'hf-list-maps'));

        var services = el('div');
        services.dataset.pane = 'services';
        var q = el('input', 'hf-input');
        q.type = 'search'; q.placeholder = t('q'); q.setAttribute('aria-label', t('q'));
        var type = select([['all', t('all')], ['tms', t('tms')], ['wms', t('wms')]]);
        var cat = select([['all', t('kinds')], ['photo', 'Orthophotos'], ['historicphoto', 'Historic aerial photos'], ['map', 'Maps'], ['osmbasedmap', 'OSM'], ['elevation', 'Elevation'], ['other', 'Other']]);
        var selects = el('div', 'hf-row');
        selects.append(type, cat);
        var qms = el('input');
        qms.type = 'checkbox'; qms.checked = true;
        var qmsLabel = el('label', 'hf-check');
        qmsLabel.append(qms, el('span', null, t('qms')));
        var find = button(t('findServices'), function () {
            searchServices({ q: q.value.trim().toLowerCase(), type: type.value, cat: cat.value, useQms: qms.checked });
        }, 'hf-btn hf-primary');
        services.append(el('p', 'hf-empty', t('servicesHint')), q, selects, qmsLabel, find, el('div', 'hf-list-services'));

        var favs = el('div');
        favs.dataset.pane = 'favs';
        favs.append(el('div', 'hf-list-favs'));

        body.append(maps, services, favs);
        var note = el('p', 'hf-status');
        note.setAttribute('aria-live', 'polite');
        win.append(head, tabs, note, body);
        document.body.appendChild(win);
        S.win = win;
        if (root.IntersectionObserver) {
            watcher = new root.IntersectionObserver(function (entries) {
                entries.forEach(function (e) {
                    if (!e.isIntersecting) return;
                    watcher.unobserve(e.target);
                    offerWhole(e.target).catch(function (err) { console.warn('[historical finder]', err); });
                });
            }, { root: body });
        }
        if (S.point) drawShape();
        setTab(tab || 'maps');
    }

    // ── layers panel row ──
    function setToggle(on) {
        var node = document.getElementById('otherMapsToggle');
        if (node) node.checked = on;
    }
    function renderRow() {
        var actions = document.getElementById('hfRowActions');
        if (!actions) return;
        actions.replaceChildren();
        if (!S.on) return;
        actions.append(button(t('choose'), startPicking, 'hf-btn'));
        if (S.items.length || S.services.length) actions.append(button(t('open'), function () { closePanel(); openWindow(); }, 'hf-btn'));
    }
    var sublayerState = '';
    /** Starred maps covering the current view, as sub-layers under the row. */
    function renderSublayers() {
        var box = document.getElementById('hfSublayers'), map = lmap();
        if (!box) return;
        var list = [];
        if (map && S.favorites.length) {
            var b = map.getBounds();
            list = favoritesInView(S.favorites, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
            // A map that is switched on stays listed, so it can always be switched off.
            S.favorites.forEach(function (f) { if (isShown(f) && list.indexOf(f) < 0) list.push(f); });
        }
        var state = JSON.stringify(list.map(function (f) { return [keyOf(f), isShown(f)]; }));
        if (state === sublayerState) return;
        sublayerState = state;
        box.replaceChildren();
        list.forEach(function (f) {
            var row = el('div', 'hf-sub');
            var star = el('span', 'hf-sub-star', '★');
            var name = button(f.title, function () { zoomTo(f); }, 'hf-sub-name');
            name.title = [f.title, f.year, f.sourceName].filter(Boolean).join(' · ');
            var label = el('label', 'apm-toggle-switch'), input = el('input');
            input.type = 'checkbox'; input.checked = isShown(f);
            input.setAttribute('aria-label', f.title);
            input.onchange = function () { setShown(f, input.checked); };
            label.append(input, el('span', 'apm-toggle-track'));
            row.append(star, name, label);
            box.append(row);
        });
    }

    // ── layer toggle (window.toggleOtherMaps is also called by “switch all off”) ──
    function toggle(on) {
        S.on = !!on;
        setToggle(S.on);
        if (S.on) {
            if (!lmap()) { S.on = false; setToggle(false); return; }
            if (S.items.length) { closePanel(); openWindow(); }
            else startPicking();
        } else {
            stopPicking();
            closeWindow();
            clearShape();
            hideAll();
        }
        renderRow();
    }

    var watched = null;
    function watchMap() {
        var map = lmap();
        if (map && map !== watched) {
            watched = map;
            map.on('moveend', renderSublayers);
            renderSublayers();
        }
    }
    root.toggleOtherMaps = toggle;
    root.setOtherMapsOpacity = setOpacity;
    root.DLHistoricalFinder = { state: S, favoritesInView: favoritesInView, terrainsFor: terrainsFor, areaTile: areaTile, hasRelief: hasRelief, validFavorite: validFavorite, keyOf: keyOf, toggle: toggle };

    if (document) {
        S.favorites = loadFavorites();
        var boot = setInterval(function () { watchMap(); if (watched) clearInterval(boot); }, 500);
        root.addEventListener('detectlab:3d-closed', stopPicking);
    }
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : null);
