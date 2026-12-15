/* The same Leaflet layers feed the flat map and the 3D mirror. */
window.initVisualizationModes = function (section, openLayers) {
    'use strict';
    const dock = window.DetectLabCountryDock;
    const viewer = window.DetectLabMap3D;
    const definitions = [
        ['contours', 'Contours + GeoGrid', null],
        ['shade', 'Hillshade', 100],
        ['base', 'Raster Basemap', 100],
        ['hypsometry', 'Elevation Hypso', 35],
        ['relief', 'Relief Visualization', 100],
        ['analysis', 'Terrain Analysis', 100],
        ['lighting', 'Lighting Effects', 100],
        ['background', 'Background + Fog/Sky', null]
    ];
    const strings = {
        heading: ['Visualization Modes', 'Visualization Modes'],
        pin: ['Pin section', 'Fixează secțiunea'],
        layers: ['Map layers', 'Straturi hartă'],
        opacity: ['Opacity', 'Opacitate'],
        grid: ['Geographic grid', 'Grilă geografică'],
        buildings: ['Choose a GeoJSON building file.', 'Selectează un fișier GeoJSON cu clădiri.'],
        local: [
            'Choose a local XYZ folder first (z/x/y.png).',
            'Selectează mai întâi un director XYZ local (z/x/y.png).'
        ],
        error: [
            'Elevation tiles unavailable. Toggle the layer to retry.',
            'Date de elevație indisponibile. Reactivează stratul pentru a reîncerca.'
        ],
        settings: ['Options', 'Opțiuni']
    };
    const t = (pair) => pair[window._currentLang?.() === 'ro' ? 1 : 0];
    const rows = {};
    const summary = section.querySelector('summary');
    const pin = summary.querySelector('.vm-pin');
    const layers = summary.querySelector('.vm-layers');
    const errors = new Map();
    const skySettings = new WeakMap();
    const backgrounds = new WeakMap();
    const tints = ['hypsometry', 'relief', 'analysis'];
    let automaticShade = false;
    let rotateTimer;
    let observed,
        was3D = false,
        backgroundChanged = false,
        shadeChanged = !!dock?.hillshadeDisabled?.();
    function report(key, failed) {
        if (failed) errors.set(key, strings[failed] ? failed : 'error');
        else errors.delete(key);
        for (const [id, row] of Object.entries(rows))
            row.error.textContent = errors.has(id) ? t(strings[errors.get(id)]) : '';
    }
    function setPinned(value) {
        pin.setAttribute('aria-pressed', String(value));
        section.classList.toggle('vm-pinned', value);
        if (value) section.open = true;
    }
    try {
        setPinned(localStorage.getItem('dl.viz.pin') === '1');
    } catch {
        setPinned(false);
    }
    summary.onclick = (event) => {
        const target = event.target.closest('button');
        if (target || section.classList.contains('vm-pinned')) event.preventDefault();
        if (target === layers) {
            event.stopPropagation();
            openLayers.click();
        }
        if (target === pin) {
            setPinned(!section.classList.contains('vm-pinned'));
            try {
                localStorage.setItem('dl.viz.pin', section.classList.contains('vm-pinned') ? '1' : '0');
            } catch {
                /* session only */
            }
        }
    };
    const opacity = (row) => (!row.box.checked ? 0 : row.range ? Number(row.range.value) / 100 : 1);
    const threeD = () => !!viewer?.isOpen();
    // Set by apply('lighting') when the 2D overlays it owns were created or
    // removed, so commit() knows whether the 3D deck has to re-read the mirror.
    let lightingOverlaysChanged = false;
    function followCamera() {
        // 3D: Matcap / Phong / terrain shadows are live GL layers that read the
        // camera on every frame (js/map3d-live-lighting.js). Nothing is rebuilt,
        // so nothing in the deck is re-stacked. This is the 2D path only.
        if (threeD()) return;
        const { phong, matcap } = options.settings;
        if (!rows.lighting.box.checked || !((phong.enabled && phong.camera) || (matcap.enabled && matcap.camera)))
            return;
        clearTimeout(rotateTimer);
        rotateTimer = setTimeout(() => commit('lighting', true), 150);
    }
    // What the live GL layers on the 3D map need: which effects are on, how
    // strong, and the lighting settings as they are (the camera is NOT baked
    // in — the shaders read it themselves).
    function lighting3D() {
        const s = options.settings;
        return {
            enabled: rows.lighting.box.checked,
            master: opacity(rows.lighting),
            matcap: s.matcap,
            phong: s.phong,
            shadow: s.shadow
        };
    }
    function apply(key, rebuild = false, map = window._dlMap, automatic = false) {
        const row = rows[key];
        if (!map) return;
        const { settings, groups, files } = options;
        const local = key === 'base' && settings.base.source === 'local';
        const osm = key === 'base' && settings.base.source === 'osm';

        const sub = groups[key];
        const active = sub.length
            ? sub.filter((id) => settings[id].enabled)
            : [key === 'hypsometry' ? 'elevation' : key];
        if (key === 'lighting' && threeD()) {
            // 3D: Matcap / Phong / terrain shadows are live GL layers on the
            // terrain map. The canvas overlays this row owns in 2D would be
            // mirrored into the deck as raster tiles and rebuilt on every
            // rotate / pitch, so they are taken off the 2D map while 3D is open.
            const had = !!(row.layer || (row.extra && row.extra.length));
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            report(key, viewer.applyLighting?.(lighting3D()) === false);
            let made = false;
            // Building shadows are vector footprints, not terrain: still an overlay.
            if (row.box.checked && active.includes('buildings')) {
                if (settings.buildings.source === 'local' && !files.lighting) report(key, 'buildings');
                else {
                    try {
                        const snapshot = JSON.parse(JSON.stringify(settings));
                        const layer = window.createTerrainOverlay(
                            map,
                            'materials',
                            snapshot,
                            ['buildings'],
                            row.name,
                            files[key]
                        );
                        layer.on('tileerror', () => {
                            if (row.layer === layer) report(key, true);
                        });
                        layer.setOpacity(opacity(row)).addTo(map);
                        row.layer = layer;
                        made = true;
                    } catch {
                        row.layer = null;
                        report(key, true);
                    }
                }
            }
            lightingOverlaysChanged = had || made;
            return;
        }
        if (key === 'shade') {
            if (!automatic) {
                shadeChanged = true;
                automaticShade = false;
            }
            if (row.box.checked !== dock.isHillshadeOn())
                dock.toggleHillshade(row.box.checked, { fromSheet: true, persist: !automatic });
        } else if (key === 'base') {
            for (const name of ['pane_satellite', 'pane_sat_hist']) {
                const pane = map.getPane(name);
                if (pane) pane.style.opacity = baseOpacity();
            }
        } else if (key === 'background') {
            backgroundChanged = true;
            return;
        }
        if (rebuild || !row.box.checked || (key === 'base' && !local && !osm)) {
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            report(key, false);
        }
        if (!row.box.checked || (key === 'base' && !local && !osm) || !active.length) return;
        if (
            (local || (active.includes('difference') && settings.difference.source === 'local')) &&
            !files[key]?.size
        ) {
            report(key, 'local');
            if (local) return;
            active.splice(active.indexOf('difference'), 1);
            if (!active.length) return;
        }
        if (active.includes('buildings') && settings.buildings.source === 'local' && !files.lighting) {
            report(key, 'buildings');
            active.splice(active.indexOf('buildings'), 1);
            if (!active.length) return;
        }
        if (row.layer) {
            row.extra?.forEach((layer) => layer.setOpacity(opacity(row)));
            row.layer.setOpacity(opacity(row));
            return;
        }
        try {
            const snapshot = JSON.parse(JSON.stringify(settings));
            const bearing = viewer?.isOpen() ? viewer.getMap?.()?.getBearing?.() : -map.getBearing?.();
            snapshot.phong.bearing = bearing || 0;
            snapshot.phong.pitch = viewer?.isOpen() ? viewer.getMap?.()?.getPitch?.() || 0 : 0;
            if (snapshot.matcap.camera) snapshot.matcap.azimuth += bearing || 0;
            const layers = [];
            const create = (mode, keys, pass) =>
                window.createTerrainOverlay(map, mode, snapshot, keys, row.name, files[key], pass);
            if (osm) layers.push(osmLayer(map));
            else if (key === 'analysis' || key === 'relief') {
                // Apply master opacity to each effect, not a flattened bitmap.
                // Independent slots also let LRM sit between TPI and roughness.
                for (const effect of active) {
                    const slot = effect === 'slope' || effect === 'lrm' ? key : effect;
                    layers.push(create(slot, [effect]));
                }
            } else if (key === 'lighting') {
                if (active.includes('matcap')) layers.push(create('matcap', ['matcap']));
                if (active.includes('phong')) {
                    if (snapshot.phong.live && !viewer?.isOpen())
                        layers.push(
                            create('lighting', ['phong'], 'multiply'),
                            create('highlights', ['phong'], 'add')
                        );
                    else layers.push(create('lighting', ['phong']));
                }
                const shadows = active.filter((id) => id === 'shadow' || id === 'buildings');
                if (shadows.length) layers.push(create('materials', shadows));
            } else layers.push(create(local ? 'local' : key, active));
            row.layer = layers[0];
            row.extra = layers.slice(1);
            for (const layer of layers) {
                layer.on('tileerror', () => {
                    if (row.layer === layers[0]) report(key, true);
                });
                layer.setOpacity(opacity(row)).addTo(map);
            }
        } catch {
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            row.box.checked = false;
            if (key === 'shade') dock.toggleHillshade(false, { fromSheet: true });
            updateRow(row);
            report(key, true);
        }
    }
    function osmLayer(map) {
        // The existing catalogue uses global OSM XYZ tiles, not a new service.
        const def = window.DANISH_LAYERS_CONFIG.byId('osm');
        const pane = 'dl-viz-osm';
        const host = map.getPane(pane) || map.createPane(pane);
        host.style.zIndex = 399;
        host.style.pointerEvents = 'none';
        return L.tileLayer(def.url, {
            pane,
            attribution: def.attribution,
            maxNativeZoom: def.maxNativeZoom,
            maxZoom: 20,
            updateWhenIdle: true,
            keepBuffer: 1,
            name: 'OpenStreetMap'
        });
    }
    function baseOpacity() {
        const source = options.settings.base.source;
        if (source === 'local' && !options.files.base?.size) return opacity(rows.base);
        return ['none', 'local', 'osm'].includes(source) ? 0 : opacity(rows.base);
    }
    function updateRow(row) {
        if (!row.range) return;
        row.range.disabled = !row.box.checked;
        row.range.title = row.range.value + '%';
        row.range.setAttribute('aria-valuetext', row.range.title);
        row.range.style.setProperty('--vm-value', row.range.title);
        row.value.textContent = row.range.title;
    }
    // The viewer starts with Hillshade enabled. Keep DetectLab's normal
    // basemap untouched until a tint needs relief. Never persist this temporary
    // layer or override an explicit decision in the sheet or country dock.
    function syncTintShade() {
        if (shadeChanged || (!automaticShade && dock.isHillshadeOn())) return;
        const wanted = tints.some((id) => rows[id].box.checked && rows[id].layer);
        if (wanted === automaticShade) return;
        automaticShade = wanted;
        rows.shade.box.checked = wanted;
        updateRow(rows.shade);
        apply('shade', false, window._dlMap, true);
    }
    // The light terrain canvas is white, not DetectLab's navy loading screen.
    // This matters at every partially transparent pixel when imagery is faded.
    function canvasColor() {
        if (backgroundChanged && rows.background.box.checked) return options.settings.background.color;
        return rows.shade.layer || tints.some((id) => rows[id].layer) ? '#ffffff' : '';
    }
    function syncCanvas(map) {
        if (!map) return;
        const style = map.getContainer().style;
        const color = canvasColor();
        if (color) {
            if (!backgrounds.has(map))
                backgrounds.set(map, [style.backgroundColor, style.getPropertyPriority('background-color')]);
            style.setProperty('background-color', color, 'important');
        } else if (backgrounds.has(map)) {
            style.setProperty('background-color', ...backgrounds.get(map));
            backgrounds.delete(map);
        }
    }
    function commit(key, rebuild, map = window._dlMap) {
        updateRow(rows[key]);
        lightingOverlaysChanged = false;
        apply(key, rebuild, map);
        if (tints.includes(key)) syncTintShade();
        syncCanvas(map);
        if (key === 'base') options.update();
        // Lighting in 3D is live GL layers, not mirrored overlays: the deck
        // only has to re-read the mirror when a 2D overlay really changed.
        if (viewer?.isOpen() && (key !== 'lighting' || lightingOverlaysChanged)) viewer.syncLayers?.();
    }
    for (const [key, name, alpha] of definitions) {
        const el = document.createElement('div');
        el.className = 'vm-mode';
        el.dataset.mode = key;
        el.innerHTML = `<div class="vm-line">
            <label><input type="checkbox"><span></span></label>
            <button class="vm-go" type="button" aria-expanded="false" aria-controls="vm-${key}">
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h13m-5-5 5 5-5 5m9-14v18"/></svg>
            </button>
            ${alpha == null ? '' : `<input type="range" min="0" max="100" value="${alpha}">`}
        </div><div role="status" class="vm-error"></div><div class="vm-options" id="vm-${key}" hidden>
            ${alpha == null ? '' : '<output></output>'}
        </div>`;
        section.append(el);
        const find = (selector) => el.querySelector(selector);
        const row = (rows[key] = {
            el,
            name,
            box: find('input'),
            range: find('[type=range]'),
            go: find('button'),
            error: find('.vm-error'),
            value: find('output')
        });
        row.box.checked = key === 'base';
        row.box.onchange = () => commit(key);
        if (row.range) {
            row.range.oninput = () => {
                updateRow(row);
                apply(key);
            };
            row.range.onchange = () => commit(key);
        }
        row.go.onclick = () => {
            const panel = find('.vm-options');
            panel.hidden = !panel.hidden;
            row.go.setAttribute('aria-expanded', String(!panel.hidden));
            if (!panel.hidden) {
                for (const other of Object.values(rows))
                    if (other !== row) {
                        other.el.querySelector('.vm-options').hidden = true;
                        other.go.setAttribute('aria-expanded', 'false');
                    }
                const body = section.closest('.ts-body');
                body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 6;
            }
        };
        updateRow(row);
    }
    const options = window.buildTerrainOptions(
        rows,
        (key, param, target) => {
            if (['azimuth', 'altitude'].includes(param) && target !== 'matcap') {
                const related = key === 'shade' ? 'lighting' : 'shade';
                if (rows[related].box.checked) commit(related, true);
            }
            if (key === 'shade' && param === 'source') {
                for (const id of ['hypsometry', 'relief', 'analysis', 'lighting', 'contours'])
                    if (rows[id].box.checked) commit(id, true);
            }
            const row = rows[key];
            row.box.checked = true;
            commit(key, true);
            const contours = options.settings.contours;
            if (
                key !== 'contours' &&
                rows.contours.box.checked &&
                ((contours.reference === 'lrm' && key === 'relief') ||
                    options.groups[key].includes(contours.metric))
            ) {
                commit('contours', true);
            }
        },
        openLayers
    );
    function translate() {
        options.translate();
        summary.querySelector('span').textContent = t(strings.heading);
        pin.title = t(strings.pin);
        layers.title = t(strings.layers);
        for (const row of Object.values(rows)) {
            const name = row.name;
            row.el.querySelector('.vm-line span').textContent = name;
            row.go.title = t(strings.settings) + ' · ' + name;
            row.go.setAttribute('aria-label', row.go.title);
            row.range?.setAttribute('aria-label', t(strings.opacity) + ' · ' + name);
        }
        report('', false);
    }
    function sync() {
        const map = window._dlMap;
        for (const row of Object.values(rows)) {
            row.box.disabled = !map;
            row.el.querySelectorAll('.vm-options input, .vm-options select').forEach((el) => (el.disabled = !map));
        }
        const gl = viewer?.isOpen() && viewer.getMap?.();
        if (was3D !== !!viewer?.isOpen()) {
            was3D = !!viewer?.isOpen();
            if (rows.lighting.box.checked) commit('lighting', true);
        }
        if (!shadeChanged)
            rows.shade.box.checked = !!dock?.isHillshadeOn() || !!(gl && gl.getLayer('m3d-hillshade'));
        if (!backgroundChanged) rows.background.box.checked = !!(gl && gl.getSky?.());
        updateRow(rows.shade);
        const base = options.settings.base;
        if (!['local', 'none', 'osm'].includes(base.source)) {
            base.source =
                window._satPeriod && window._satPeriod !== 'prezent'
                    ? window._satPeriod
                    : window.getArcgisBasemap?.() || 'imagery';
        }
        options.update();
        if (map && map !== observed) {
            observed = map;
            map.on('rotate', followCamera);
            map.on('layeradd layerremove', (event) => {
                if (['pane_satellite', 'pane_sat_hist'].includes(event.layer.options?.pane)) queueMicrotask(sync);
            });
            if (dock.isHillshadeOn() && !rows.shade.layer) commit('shade', true);
        }
    }
    // The deck is up: hand it the lighting state (the sheet's body-class
    // watcher runs before the 3D map exists, so the first pass had no map).
    document.addEventListener('detectlab:3d-ready', () => {
        if (rows.lighting.box.checked) commit('lighting', true);
    });
    // Reapply after a deck refresh, including desktop registry basemaps.
    function style3D(map, entries, config) {
        const alpha = baseOpacity();
        if (alpha !== 1 || rows.base.edited) {
            rows.base.edited = true;
            for (const entry of entries) {
                if (
                    ['pane_satellite', 'pane_sat_hist'].includes(entry.item?.pane) ||
                    (entry.def?.base && entry.id !== 'base.hillshade')
                ) {
                    if (map.getLayer(entry.id)) map.setPaintProperty(entry.id, 'raster-opacity', alpha);
                }
            }
        }
        // Once the user controls the mirrored shade, avoid a second native hillshade.
        if (map.getLayer('m3d-hillshade')) {
            if (shadeChanged || dock?.isHillshadeOn())
                map.setLayoutProperty('m3d-hillshade', 'visibility', 'none');
            else {
                if (map.getLayoutProperty?.('m3d-hillshade', 'visibility') === 'none')
                    map.setLayoutProperty('m3d-hillshade', 'visibility', 'visible');
                rows.shade.box.checked = true;
                updateRow(rows.shade);
            }
        }
        const ground = canvasColor();
        if (ground || backgrounds.has(map)) {
            map.setPaintProperty('m3d-background', 'background-color', ground || '#0a1526');
            if (ground) backgrounds.set(map, true);
            else backgrounds.delete(map);
        }
        if (!backgroundChanged) return;
        const color = rows.background.box.checked ? options.settings.background.color : '';
        if (skySettings.get(map) === color) return;
        map.setSky?.(color ? { ...config.sky?.paint, 'sky-color': color, 'fog-color': color } : undefined);
        skySettings.set(map, color);
    }
    return {
        sync,
        translate,
        style3D,
        hillshadeCredit: () => window.terrainRasterSources()[options.settings.shade.source].attribution,
        // The dock restores its flag before map-app publishes _dlMap.
        toggleHillshade(on, map) {
            rows.shade.box.checked = on;
            commit('shade', false, map);
        }
    };
};
