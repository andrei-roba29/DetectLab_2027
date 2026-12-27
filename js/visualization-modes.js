/* The same Leaflet layers feed the flat map and the 3D mirror. The modes live
 * in the layers window (#vizPanel): one card per mode, with its switch, and
 * while it is on, its opacity and its settings right under it
 * (js/terrain-options.js fills the settings). This file owns the cards and the
 * layers. */
window.initVisualizationModes = function (host) {
    'use strict';
    const viewer = window.DetectLabMap3D;
    /* The Hillshade row used to remember its switch in localStorage
     * ('dl.viz.shade', adopted once from the country dock's old
     * "World hillshade" flag) and came back on with it. Every layer now starts
     * off when the site opens (2026-12-21), so nothing is read or written
     * here any more: the row starts off, and a tick is a decision for this
     * visit only. The two stale keys are dropped once, so storage does not
     * keep claiming the hillshade is on. */
    try {
        localStorage.removeItem('dl.viz.shade');
        localStorage.removeItem('detectlab_world_hillshade_v1');
    } catch {
        /* private mode */
    }
    // key, English name, default opacity, Romanian name, description (en, ro).
    // The raster basemap comes first: it is what the old Satellite row was.
    const definitions = [
        ['base', 'Raster Basemap', 100, 'Hartă de bază', 'Satellite and street maps', 'Hărți satelitare și stradale'],
        ['shade', 'LiDAR/Hillshade', 100, 'LiDAR/Hillshade', 'Shaded relief from one light', 'Relief umbrit de o singură lumină'],
        ['hypsometry', 'Elevation Hypso', 35, 'Hipsometrie', 'Colours by altitude', 'Culori după altitudine'],
        ['contours', 'Contours + GeoGrid', null, 'Curbe de nivel și grid', 'Contour lines and a coordinate grid', 'Curbe de nivel și grid de coordonate'],
        ['analysis', 'Terrain Analysis', 100, 'Analiza terenului', 'Slope, aspect, curvature', 'Pantă, orientare, curbură'],
        ['relief', 'Relief Visualization', 100, 'Vizualizare relief', 'Brings out subtle earthworks', 'Scoate în evidență forme fine de teren'],
        ['lighting', 'Lighting Effects', 100, 'Efecte de lumină', 'Shadows and materials', 'Umbre și materiale'],
        ['background', 'Background + Fog/Sky', null, 'Fundal, ceață și cer', 'Sky and haze in the 3D view', 'Cer și ceață în vederea 3D']
    ];
    // Sections whose sub-modes have an Advanced switch (on by default).
    const ADVANCED = ['relief', 'analysis', 'lighting'];
    // The reference's Basic/Advanced switch: an icon toggle whose pressed
    // state means "collapsed to basic".
    const ADV_ICON =
        '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5M7 9l5-5 5 5"/></svg>';
    // The ⓘ of the attribution buttons elsewhere (index.html): a circled i.
    const INFO_ICON =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2" /><circle cx="12" cy="7.5" r="1.3" fill="currentColor" /><rect x="10.8" y="10.5" width="2.4" height="7" rx="1.2" fill="currentColor" /></svg>';
    const advancedOn = {};
    const paintAdv = {};
    const strings = {
        heading: ['Visualization Modes', 'Moduri de vizualizare'],
        settings: ['Settings', 'Setări'],
        opacity: ['Opacity', 'Opacitate'],
        historical: ['Historical images', 'Imagini istorice'],
        historicalAbout: [
            'Years with an image at the map centre, on a bar under the map',
            'Anii cu imagine în centrul hărții, pe o bară sub hartă'
        ],
        buildings: ['Choose a GeoJSON building file.', 'Selectează un fișier GeoJSON cu clădiri.'],
        local: [
            'Choose a local XYZ folder first (z/x/y.png).',
            'Selectează mai întâi un director XYZ local (z/x/y.png).'
        ],
        error: [
            'Elevation tiles unavailable. Toggle the layer to retry.',
            'Date de elevație indisponibile. Reactivează stratul pentru a reîncerca.'
        ],
        basic: ['Collapse to basic (hide sub-mode options)', 'Restrânge la bază (ascunde opțiunile sub-modurilor)'],
        advanced: ['Expand to advanced (show sub-mode options)', 'Extinde la avansat (arată opțiunile sub-modurilor)']
    };
    const t = (pair) => pair[window._currentLang?.() === 'ro' ? 1 : 0];
    const rows = {};
    const errors = new Map();
    const skySettings = new WeakMap();
    const backgrounds = new WeakMap();
    const tints = ['hypsometry', 'relief', 'analysis'];
    let automaticShade = false;
    let rotateTimer;
    let observed,
        was3D = false,
        backgroundChanged = false,
        // Once the visitor has ticked or unticked the row themselves it is
        // never switched behind their back again.
        shadeChanged = false;
    function report(key, failed) {
        if (failed) errors.set(key, strings[failed] ? failed : 'error');
        else errors.delete(key);
        for (const [id, row] of Object.entries(rows))
            row.error.textContent = errors.has(id) ? t(strings[errors.get(id)]) : '';
    }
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
        // The live GL layers of js/terrain-gl.js read the camera on every frame.
        if (rows.lighting.layer?._dlGl) return;
        const { phong, matcap } = options.settings;
        if (!rows.lighting.box.checked || !((phong.enabled && phong.camera) || (matcap.enabled && matcap.camera)))
            return;
        clearTimeout(rotateTimer);
        rotateTimer = setTimeout(() => commit('lighting', true), 150);
    }
    // The settings the lit overlays are drawn from: the settings as they are,
    // with the camera folded into the ones that are anchored to it.
    function litSettings(map = window._dlMap) {
        const snapshot = options.resolveRamps(JSON.parse(JSON.stringify(options.settings)));
        const bearing = viewer?.isOpen() ? viewer.getMap?.()?.getBearing?.() : -(map?.getBearing?.() || 0);
        snapshot.phong.bearing = bearing || 0;
        snapshot.phong.pitch = viewer?.isOpen() ? viewer.getMap?.()?.getPitch?.() || 0 : 0;
        if (snapshot.matcap.camera) snapshot.matcap.azimuth += bearing || 0;
        return snapshot;
    }
    // The shared light turned. Nothing is rebuilt: every lit overlay repaints
    // the tiles it already has (js/terrain-tiles.js relight), so the shading
    // follows the light instead of landing once it has stopped.
    const DECK_INTERVAL = 250;
    let deckTimer, deckDrawn = 0;
    // The deck reads the 2D overlays tile by tile and asks for a whole view
    // again on every change, so it follows at its own pace: the first at once,
    // the last always.
    function syncDeck() {
        clearTimeout(deckTimer);
        const run = () => {
            deckDrawn = performance.now();
            viewer.syncLayers?.();
        };
        const wait = deckDrawn + DECK_INTERVAL - performance.now();
        if (wait > 0) deckTimer = setTimeout(run, wait);
        else run();
    }
    function relight(automatic) {
        if (!automatic && rows.shade.box.checked) {
            shadeChanged = true;
            automaticShade = false;
        }
        // 3D: Matcap / Phong / terrain shadows are live GL layers: they take
        // the new light as it is.
        if (threeD() && rows.lighting.box.checked) report('lighting', viewer.applyLighting?.(lighting3D()) === false);
        const next = litSettings();
        let redrawn = 0,
            moved = false;
        for (const key of ['shade', 'lighting']) {
            const row = rows[key];
            if (!row.box.checked) continue;
            for (const layer of [row.layer, ...(row.extra || [])]) {
                if (!layer?.relight) continue;
                const { changed, tiles, deck } = layer.relight(next);
                // The deck's copy of a repainted layer has to be asked for again,
                // whether or not the 2D map holds tiles of it right now.
                if (changed) layer._dlRev = (layer._dlRev | 0) + 1;
                moved ||= changed && deck !== false;
                redrawn += tiles;
            }
        }
        if (moved && viewer?.isOpen()) syncDeck();
    }
    // What the live GL layers on the 3D map need: which effects are on, how
    // strong, and the lighting settings as they are (the camera is NOT baked
    // in — the shaders read it themselves).
    /* The rows the mobile 3D view draws inside a 1 km area only
       (js/viz-area-3d.js). */
    const RESTRICTED = ['shade', 'relief', 'lighting'];
    const restrictedRows = () => RESTRICTED.filter((key) => rows[key]?.box.checked);
    function lighting3D() {
        const s = options.settings;
        const area = window.DLVizArea?.current() || null;
        return {
            area: area && !area.pending ? area : null,
            enabled: rows.lighting.box.checked && !area?.pending,
            master: opacity(rows.lighting),
            matcap: s.matcap,
            phong: s.phong,
            shadow: s.shadow
        };
    }
    const glLayer = (map, mode, settings, keys, name, files, pass) =>
        window.DLTerrainGL?.layer?.(map, mode, settings, keys, name, files, pass) || null;
    // The Romanian LiDAR layer the elevation select has chosen for the
    // hillshade (js/terrain-options.js), or '' when it has chosen an
    // elevation source. Nothing is remembered: the choice is for this visit,
    // like the row's own switch.
    const lidarKey = () => {
        const H = window.DLLidarHillshade;
        const key = options.settings.shade.lidar;
        return H && typeof key === 'string' && H.layer(key) ? key : '';
    };
    /* Installed-app (PWA) rule for LiDAR hillshade in 3D
       (js/lidar-3d-focus.js): since v528 EVERY 3D entry over LiDAR
       hillshade prepares just the chosen 1 km disc — with or without
       effects (v519 forced it only with lighting/relief/analysis on, and
       hillshade alone opened whole, which kept crashing the installed
       app). The live check below remains as a safety net for effects
       switched on over a whole layer already in 3D. This module only
       reports the combination and turns the effect rows off on request. */
    /* The Hillshade row's own LiDAR overlay, when it is the row's source:
       the 3D focus (js/lidar-3d-focus.js) treats it as a LiDAR layer in the
       installed app, so the gate can prepare/clip it like the registry
       layers. Null in every other case. */
    function lidarShade() {
        const key = lidarKey();
        if (!key || !rows.shade.box.checked || !rows.shade.layer) return null;
        const H = window.DLLidarHillshade;
        return { key, label: (H && H.NAMES && H.NAMES[key]) || key, layer: rows.shade.layer };
    }
    function lidarComboState() {
        return {
            hillshade: !!lidarKey(),
            effects: ['relief', 'analysis', 'lighting'].filter(
                (key) => rows[key].box.checked && (options.groups[key] || []).some((id) => options.settings[id]?.enabled)
            )
        };
    }
    let comboWarnedFor = '',
        comboWarnSuppressed = false;
    function checkComboWarning() {
        if (comboWarnSuppressed || !threeD()) return;
        const focus3d = window.DetectLabLidar3D;
        if (!focus3d?.standalonePWA || !focus3d.warnComboEffects || !focus3d.standalonePWA()) return;
        const signature = lidarComboState().effects.join('+');
        if (!signature) {
            comboWarnedFor = '';
            return;
        }
        if (signature === comboWarnedFor) return;
        const focus = viewer.getLidarFocus?.();
        if (focus && focus.scope === 'disc') return;
        if (!focus3d.activeLayers().length) return;
        comboWarnedFor = signature;
        focus3d.warnComboEffects(lidarComboState().effects).then((choice) => {
            /* "Continue without effects": the rows go off in 3D and 2D alike;
               a disc (or a cancelled area choice) leaves the settings as they
               are — in 2D they keep applying over the whole surface. */
            if (choice === 'none') disableEffects(lidarComboState().effects);
        });
    }
    function disableEffects(keys) {
        comboWarnSuppressed = true;
        for (const key of keys || [])
            if (rows[key]?.box.checked) {
                setMode(key, false);
                commit(key);
            }
        comboWarnSuppressed = false;
    }
    function apply(key, rebuild = false, map = window._dlMap, automatic = false) {
        const row = rows[key];
        if (!map) return;
        const { settings, groups, files } = options;
        const local = key === 'base' && settings.base.source === 'local';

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
                        const snapshot = options.resolveRamps(JSON.parse(JSON.stringify(settings)));
                        const layer =
                            glLayer(map, 'buildings', snapshot, ['buildings'], row.name, files[key]) ||
                            window.createTerrainOverlay(map, 'materials', snapshot, ['buildings'], row.name, files[key]);
                        layer.restrict3d = true;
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
            // The row is the only hillshade there is, so its own state is the
            // decision: an explicit tick or untick holds for this visit. An
            // automatic switch (a tint that needs relief) is not a decision.
            if (!automatic) {
                shadeChanged = true;
                automaticShade = false;
            }
        } else if (key === 'base') {
            /* The base map's own pane only. The pane of the „Historical images”
             * bar (js/historical-imagery.js) shows a picture the user picked
             * and stays opaque whatever the base map's opacity or source is. */
            const pane = map.getPane('pane_satellite');
            if (pane) pane.style.opacity = baseOpacity();
        } else if (key === 'background') {
            backgroundChanged = true;
            return;
        }
        if (rebuild || !row.box.checked || (key === 'base' && !local)) {
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            report(key, false);
        }
        if (!row.box.checked || (key === 'base' && !local) || !active.length) return;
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
            const snapshot = litSettings(map);
            const created = [];
            /* MapLibre is there (js/terrain-gl.js): the row's layers are the
             * viewer's own — a native hillshade / colour relief, raster layers
             * over the tiles the kernels draw, live GL layers for the light —
             * on the 2D host or on the 3D map. Without it, the Leaflet
             * overlays below draw the same modes. */
            const gl = window.DLTerrainGL?.isEnabled?.() ? window.DLTerrainGL : null;
            /* Lighting Effects as live GL layers: only over a DEM the live
             * layers can take, on a host that has WebGL2 (js/terrain-gl.js
             * canLight). Over any other source the row is the Leaflet
             * overlays it always was, which read every kind of source. */
            const lit = !!gl && (typeof gl.canLight !== 'function' || !!gl.canLight(settings, map));
            const create = (mode, keys, pass, raw) =>
                (gl && gl.layer(map, mode, raw || snapshot, keys, row.name, files[key], pass)) ||
                window.createTerrainOverlay(map, mode, snapshot, keys, row.name, files[key], pass);
            if (key === 'analysis' || key === 'relief') {
                // Apply master opacity to each effect, not a flattened bitmap.
                // Independent slots also let LRM sit between TPI and roughness.
                for (const effect of active) {
                    const slot = effect === 'slope' || effect === 'lrm' ? key : effect;
                    created.push(create(slot, [effect]));
                }
            } else if (key === 'lighting' && lit) {
                // The live layers take the settings as they are: the shaders
                // read the camera themselves, nothing is baked into a tile.
                created.push(create('lighting', active.filter((id) => id !== 'buildings'), undefined, settings));
                if (active.includes('buildings')) created.push(create('buildings', ['buildings']));
            } else if (key === 'lighting') {
                // The whole row as Leaflet overlays: Matcap, Phong (multiply
                // and add, so it shades the basemap), the terrain shadows.
                const overlay = (mode, keys, pass) =>
                    window.createTerrainOverlay(map, mode, snapshot, keys, row.name, files[key], pass);
                if (active.includes('matcap')) created.push(overlay('matcap', ['matcap']));
                if (active.includes('phong')) {
                    if (snapshot.phong.live && !viewer?.isOpen())
                        created.push(overlay('lighting', ['phong'], 'multiply'), overlay('highlights', ['phong'], 'add'));
                    else created.push(overlay('lighting', ['phong']));
                }
                const shadows = active.filter((id) => id === 'shadow' || id === 'buildings');
                if (shadows.length) created.push(overlay('materials', shadows));
            } else if (key === 'shade' && lidarKey()) {
                /* The elevation select chose a Romanian LiDAR layer: it is the
                 * hillshade (js/lidar-hillshade.js), in the row's colours, with
                 * its exaggeration and opacity. Separate from the LiDAR panel's
                 * own switches, which keep drawing their tiles as they did. */
                const H = window.DLLidarHillshade;
                const picked = [lidarKey()];
                const lidar = (gl && gl.layer(map, 'lidar', snapshot, picked, row.name)) || H.leafletLayer(map, snapshot, picked, row.name);
                created.push(lidar || create(key, active));
            } else created.push(create(local ? 'local' : key, active));
            if (RESTRICTED.includes(key)) for (const layer of created) layer.restrict3d = true;
            row.layer = created[0];
            row.extra = created.slice(1);
            for (const layer of created) {
                layer.on('tileerror', () => {
                    if (row.layer !== created[0]) return;
                    /* The live GL layers cannot draw what the row asked for on
                     * this GPU (js/terrain-gl.js): the row is drawn again by
                     * the overlays that drew it before — what the reference
                     * does when a live layer is not supported. */
                    if (key === 'lighting' && layer._dlGl && gl && typeof gl.canLight === 'function' && !gl.canLight(settings, map)) {
                        queueMicrotask(() => {
                            if (row.layer === created[0]) apply(key, true, map, automatic);
                        });
                        return;
                    }
                    report(key, true);
                });
                /* One sparse tile failing at the first paint is not the row
                 * failing: a tile that arrives clears the message again
                 * (the GL layers never fire this, so they are unaffected). */
                if (typeof layer.on === 'function')
                    layer.on('tileload', () => {
                        if (row.layer === created[0]) report(key, false);
                    });
                layer.setOpacity(opacity(row)).addTo(map);
            }
        } catch {
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            setMode(key, false);
            report(key, true);
        }
    }
    function baseOpacity() {
        const source = options.settings.base.source;
        if (source === 'local' && !options.files.base?.size) return opacity(rows.base);
        /* None has no layer to fade, and a local XYZ folder replaces the
         * default basemap while it is on. Every other source — OpenStreetMap
         * included, now a default basemap like the rest — fades in its pane. */
        return ['none', 'local'].includes(source) ? 0 : opacity(rows.base);
    }
    function updateRow(row) {
        if (!row.range) return;
        row.range.disabled = !row.box.checked;
        row.range.title = row.range.value + '%';
        row.range.setAttribute('aria-valuetext', row.range.title);
        row.value.textContent = row.range.title;
        row.range.style.setProperty('--vm-value', row.range.title);
    }
    // A mode's opacity and settings show only while it is on.
    function syncSections() {
        for (const row of Object.values(rows)) {
            row.body.hidden = !row.box.checked;
            row.el.classList.toggle('is-on', row.box.checked);
        }
    }
    function setMode(key, on) {
        rows[key].box.checked = on;
        updateRow(rows[key]);
        syncSections();
    }
    // The viewer starts with Hillshade enabled. Keep DetectLab's normal
    // basemap untouched until a tint needs relief. Never persist this temporary
    // layer or override an explicit decision in the sheet.
    function syncTintShade() {
        if (shadeChanged) return;
        const wanted = tints.some((id) => rows[id].box.checked && rows[id].layer);
        if (wanted === automaticShade) return;
        automaticShade = wanted;
        setMode('shade', wanted);
        apply('shade', false, window._dlMap, true);
    }
    // The light terrain canvas is white, not DetectLab's navy loading screen.
    // This matters at every partially transparent pixel when imagery is faded.
    // "Map Background Layer" off leaves the map's own background alone.
    function canvasColor() {
        if (backgroundChanged && rows.background.box.checked && !options.settings.background.layer) return '';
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
    function commit(key, rebuild, map = window._dlMap, automatic = false) {
        updateRow(rows[key]);
        lightingOverlaysChanged = false;
        apply(key, rebuild, map, automatic);
        if (tints.includes(key)) syncTintShade();
        syncCanvas(map);
        if (RESTRICTED.includes(key)) checkVizArea();
        if (key === 'base') options.update();
        // Lighting in 3D is live GL layers, not mirrored overlays: the deck
        // only has to re-read the mirror when a 2D overlay really changed.
        if (viewer?.isOpen() && (key !== 'lighting' || lightingOverlaysChanged)) viewer.syncLayers?.();
        checkComboWarning();
    }
    /* A restricted row switched on in a mobile 3D view that has no area yet:
       ask for it. Cancelling switches the restricted rows off. */
    let askingArea = false;
    function checkVizArea() {
        const area = window.DLVizArea;
        if (askingArea || !threeD() || !area?.needsChoice()) return;
        askingArea = true;
        area.choose().then((picked) => {
            askingArea = false;
            if (!picked && threeD()) disableEffects(restrictedRows());
        });
    }
    const list = document.createElement('div');
    list.innerHTML = '<div class="vm-heading"></div>';
    host.append(list);
    const sections = {};
    const panels = {};
    for (const [key, name, alpha, roName, about, roAbout] of definitions) {
        const el = document.createElement('div');
        el.className = 'vm-mode';
        el.dataset.mode = key;
        el.innerHTML = `<div class="vm-line">
            <label class="vm-text" for="vm-on-${key}"><span class="vm-name"></span><small></small></label>
            ${key === 'shade' ? `<button type="button" class="layer-info-btn vm-info" title="Layer info" aria-label="Layer info">${INFO_ICON}</button>` : ''}
            <label class="apm-toggle-switch"><input type="checkbox" id="vm-on-${key}"><span class="apm-toggle-track"></span></label>
        </div>
        <div class="vm-body" hidden>
            ${
                alpha == null
                    ? ''
                    : `<div class="vm-opacity"><span></span><input type="range" min="0" max="100" value="${alpha}"><output></output></div>`
            }
            <details class="vm-opt vm-settings" id="${key === 'base' ? 'vm-base-fold' : 'vm-opt-' + key}" data-mode="${key}">
                <summary><span></span>${
                    ADVANCED.includes(key) ? `<button type="button" class="vm-adv" aria-pressed="false">${ADV_ICON}</button>` : ''
                }</summary>
                <div class="vm-options" id="vm-${key}"></div>
            </details>
        </div>
        <div role="status" class="vm-error"></div>`;
        list.append(el);
        const find = (selector) => el.querySelector(selector);
        const row = (rows[key] = {
            el,
            name,
            label: [name, roName],
            about: [about, roAbout],
            box: find('.vm-line input'),
            body: find('.vm-body'),
            range: find('.vm-opacity input'),
            value: find('.vm-opacity output'),
            error: find('.vm-error')
        });
        const opt = find('.vm-opt');
        sections[key] = opt;
        panels[key] = find('.vm-options');
        // Raster Basemap is on by default — it is the base map, not a layer.
        // Every other row, Hillshade included, starts off when the site opens
        // (the layer itself is created by sync() once the map exists).
        row.box.checked = key === 'base';
        row.box.onchange = () => {
            setMode(key, row.box.checked);
            commit(key);
        };
        if (key === 'shade') {
            // The ⓘ next to the on/off switch opens the layer info window, as
            // the attribution buttons elsewhere do. The window itself reveals
            // the World hillshade coverage map (index.html), redrawn dark.
            const infoBtn = find('.vm-info');
            if (infoBtn) infoBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (typeof window.showLayerInfo === 'function')
                    window.showLayerInfo('LiDAR/Hillshade', '© World hillshade · mapterhorn.com', t(row.about));
            });
        }
        if (row.range) {
            row.range.oninput = () => {
                updateRow(row);
                apply(key);
            };
            row.range.onchange = () => commit(key);
        }
        // A button in the summary acts; it does not unfold the section.
        find('summary').addEventListener('click', (event) => {
            if (event.target.closest('button')) event.preventDefault();
        });
        const advanced = find('.vm-adv');
        if (advanced) {
            const paint = () => {
                const on = advancedOn[key] !== false;
                const tip = t(on ? strings.basic : strings.advanced);
                advanced.setAttribute('aria-pressed', String(!on));
                advanced.title = tip;
                advanced.setAttribute('aria-label', tip);
            };
            advanced.onclick = () => {
                advancedOn[key] = advancedOn[key] === false;
                options.setAdvanced(key, advancedOn[key]);
                paint();
            };
            paintAdv[key] = paint;
            paint();
        }
        updateRow(row);
    }
    /* "Historical images": the switch that turns the year bar under the map
     * on (js/historical-imagery-ui.js wires it to js/historical-imagery.js
     * and keeps it in step with the engine). The card only builds it. */
    const historical = document.createElement('div');
    historical.className = 'vm-line vm-hist';
    historical.innerHTML = `<label class="vm-text" for="vm-historical"><span class="vm-name"></span><small></small></label>
        <label class="apm-toggle-switch"><input type="checkbox" id="vm-historical"><span class="apm-toggle-track"></span></label>`;
    rows.base.body.insertBefore(historical, sections.base);
    const options = window.buildTerrainOptions(
        rows,
        panels,
        // A setting changed. The light is shared, so the builder refreshes
        // hillshade and lighting itself; the elevation source feeds every
        // terrain layer; the iso-line may read the mode that changed.
        (key, param, target, automatic) => {
            // The light is shared: the builder says so once, and every lit
            // overlay follows it.
            if (param === 'light') return relight(automatic);
            if (key === 'base' && param === 'opacity') return commit('base');
            if (key === 'shade' && param === 'source') {
                for (const id of ['hypsometry', 'relief', 'analysis', 'lighting', 'contours'])
                    if (rows[id].box.checked) commit(id, true);
            }
            if (rows[key]?.box.checked) commit(key, true, window._dlMap, automatic);
            const contours = options.settings.contours;
            if (
                key !== 'contours' &&
                rows.contours.box.checked &&
                ((contours.reference === 'lrm' && key === 'relief') ||
                    options.groups[key]?.includes(contours.metric))
            ) {
                commit('contours', true);
            }
        }
    );
    function translate() {
        options.translate();
        list.querySelector('.vm-heading').textContent = t(strings.heading);
        for (const [key, row] of Object.entries(rows)) {
            const label = t(row.label);
            row.el.querySelector('.vm-name').textContent = label;
            row.el.querySelector('.vm-text small').textContent = t(row.about);
            row.range?.setAttribute('aria-label', t(strings.opacity) + ' · ' + label);
            if (row.range) row.el.querySelector('.vm-opacity span').textContent = t(strings.opacity);
            sections[key].querySelector('summary span').textContent = t(strings.settings);
            paintAdv[key]?.();
        }
        historical.querySelector('.vm-name').textContent = t(strings.historical);
        historical.querySelector('small').textContent = t(strings.historicalAbout);
        syncSections();
        report('', false);
    }
    function sync() {
        const map = window._dlMap;
        for (const row of Object.values(rows)) row.box.disabled = !map;
        list.inert = !map;
        const gl = viewer?.isOpen() && viewer.getMap?.();
        if (was3D !== !!viewer?.isOpen()) {
            was3D = !!viewer?.isOpen();
            if (rows.lighting.box.checked) commit('lighting', true);
        }
        if (!backgroundChanged) rows.background.box.checked = !!(gl && gl.getSky?.());
        /* The fold shows the basemap the map is on (the sheet's rows, the
         * 2D layers and the 3D view all read the same key). "Historical
         * Imagery" is one option here for the three dated sources. */
        const base = options.settings.base;
        /* "None" is left alone: it is the user's choice, and the Sources sheet
         * sets it for as long as a raster basemap of your own is on (the
         * default basemap is hidden under it, not replaced). */
        if (base.source !== 'local' && base.source !== 'none') {
            const BM = window.DetectLabBasemaps;
            const key = window.getArcgisBasemap?.() || (BM ? BM.DEFAULT : 'esri');
            base.source = BM ? BM.foldValue(key) : key;
        }
        updateRow(rows.shade);
        options.update();
        if (map && map !== observed) {
            observed = map;
            // The 2D host: MapLibre, glued to this map, for the terrain layers.
            window.DLTerrainGL?.enable?.(map);
            map.on('rotate', followCamera);
            map.on('layeradd layerremove', (event) => {
                if (event.layer.options?.pane === 'pane_satellite') queueMicrotask(sync);
            });
            // A remembered "on" becomes a layer the first time the map exists.
            if (rows.shade.box.checked && !rows.shade.layer) commit('shade', true);
        }
        syncSections();
    }
    // MapLibre has loaded for the 2D host (js/terrain-gl.js): every row the
    // Leaflet overlays were drawing is drawn again, by MapLibre.
    window.addEventListener('dl-terrain-gl-ready', () => {
        for (const [key, row] of Object.entries(rows)) if (row.box.checked && row.layer && !row.layer._dlGl) commit(key, true);
    });
    // A new 1 km area: the restricted rows are drawn again over it.
    window.addEventListener('detectlab:vizarea', () => {
        if (!viewer?.isOpen()) return;
        if (rows.lighting.box.checked) commit('lighting', true);
        retarget();
    });
    // 2D ⇄ 3D: the MapLibre layers move to the map that is showing.
    function retarget() {
        for (const row of Object.values(rows))
            for (const layer of [row.layer, ...(row.extra || [])]) if (layer?._dlGl) layer.retarget();
    }
    window.addEventListener('detectlab:3d-closed', () => {
        retarget();
        // The live layers of 3D are the 3D map's own: the row's layers are the
        // 2D host's again.
        if (rows.lighting.box.checked) commit('lighting', true);
    });
    // The deck is up: hand it the lighting state (the sheet's body-class
    // watcher runs before the 3D map exists, so the first pass had no map).
    // The viewer announces it on window (js/map3d-terrain.js announce(), like
    // detectlab:3d-closed): a listener on document never hears it, and the
    // lighting then stayed off in 3D until something else changed it.
    window.addEventListener('detectlab:3d-ready', () => {
        if (rows.lighting.box.checked) commit('lighting', true);
        retarget();
    });
    // Reapply after a deck refresh, including desktop registry basemaps.
    function style3D(map, entries, config) {
        const alpha = baseOpacity();
        if (alpha !== 1 || rows.base.edited) {
            rows.base.edited = true;
            for (const entry of entries) {
                /* The base's own mirror only: the mirrored picture of the
                 * „Historical images” bar stays opaque here as on the 2D map. */
                if (entry.item?.pane === 'pane_satellite' || entry.def?.base) {
                    if (map.getLayer(entry.id)) map.setPaintProperty(entry.id, 'raster-opacity', alpha);
                }
            }
        }
        const ground = canvasColor();
        if (ground || backgrounds.has(map)) {
            map.setPaintProperty('m3d-background', 'background-color', ground || '#0a1526');
            if (ground) backgrounds.set(map, true);
            else backgrounds.delete(map);
        }
        // Background + Fog/Sky: the deck's own sky until the user takes it
        // over. "Match Theme Colors" keeps DetectLab's colours and only lets
        // the fog blend move; otherwise every colour and blend is theirs.
        if (!backgroundChanged) return;
        const b = options.settings.background;
        const theme = config.sky?.paint || {};
        const sky = !rows.background.box.checked
            ? null
            : b.match
              ? { ...theme, 'fog-ground-blend': b.fogBlend / 100 }
              : {
                    'sky-color': b.sky,
                    'sky-horizon-blend': b.skyBlend / 100,
                    'horizon-color': b.horizon,
                    'horizon-fog-blend': b.horizonBlend / 100,
                    'fog-color': b.fog,
                    'fog-ground-blend': b.fogBlend / 100,
                    'atmosphere-blend': theme['atmosphere-blend'] ?? 1
                };
        const stamp = JSON.stringify(sky);
        if (skySettings.get(map) === stamp) return;
        map.setSky?.(sky || undefined);
        skySettings.set(map, stamp);
    }
    return {
        sync,
        translate,
        style3D,
        settings: options.settings,
        light: options.light,
        setLight: options.setLight,
        sunToLight: options.sunToLight,
        applyLight: options.applyLight,
        onLightSync: options.onSync,
        isHillshadeOn: () => rows.shade.box.checked,
        lidarCombo: lidarComboState,
        lidarShade,
        restrictedRows,
        disableEffects,
        // The view presets (js/terrain-sheet.js) switch the row through this.
        toggleHillshade(on, map) {
            setMode('shade', on);
            commit('shade', false, map);
        }
    };
};
