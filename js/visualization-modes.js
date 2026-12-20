/* The same Leaflet layers feed the flat map and the 3D mirror. A mode's
 * settings are not in its row: they live in the Options fold after Sources,
 * one section per switched-on mode (js/terrain-options.js fills them). This
 * file owns the rows, the fold and the layers. */
window.initVisualizationModes = function (section, openLayers, optionsFold) {
    'use strict';
    const viewer = window.DetectLabMap3D;
    // The Hillshade row's own memory: '1' the user turned it on, '0' off,
    // absent when nobody has decided. The country dock used to keep this (as
    // its "World hillshade" flag); that flag is read once, so a choice made
    // there survives, and then dropped.
    const SHADE_KEY = 'dl.viz.shade';
    const LEGACY_SHADE_KEY = 'detectlab_world_hillshade_v1';
    function storedShade() {
        try {
            return localStorage.getItem(SHADE_KEY);
        } catch {
            return null;
        }
    }
    function rememberShade(on) {
        try {
            localStorage.setItem(SHADE_KEY, on ? '1' : '0');
        } catch {
            /* private mode: this session only */
        }
    }
    function adoptLegacyShade() {
        try {
            const legacy = localStorage.getItem(LEGACY_SHADE_KEY);
            if ((legacy === '0' || legacy === '1') && localStorage.getItem(SHADE_KEY) == null)
                localStorage.setItem(SHADE_KEY, legacy);
            localStorage.removeItem(LEGACY_SHADE_KEY);
        } catch {
            /* private mode */
        }
    }
    adoptLegacyShade();
    const rememberedShade = storedShade();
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
    // Sections whose sub-modes have an Advanced switch (on by default).
    const ADVANCED = ['relief', 'analysis', 'lighting'];
    // The reference's Basic/Advanced switch: an icon toggle whose pressed
    // state means "collapsed to basic".
    const ADV_ICON =
        '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5M7 9l5-5 5 5"/></svg>';
    const advancedOn = {};
    const paintAdv = {};
    const strings = {
        heading: ['Visualization Modes', 'Visualization Modes'],
        pin: ['Pin section', 'Fixează secțiunea'],
        layers: ['Map layers', 'Straturi hartă'],
        opacity: ['Opacity', 'Opacitate'],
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
        advanced: ['Expand to advanced (show sub-mode options)', 'Extinde la avansat (arată opțiunile sub-modurilor)'],
        go: ["Go to this mode's options", 'Mergi la opțiunile modului'],
        goOff: ['Turn the mode on to reach its options', 'Porniți modul pentru a ajunge la opțiuni'],
        off: ['Turn the mode on first', 'Porniți mai întâi modul'],
        offBody: [
            'Tick the checkbox to enable {name}, then jump to its options.',
            'Bifați caseta pentru a activa {name}, apoi mergeți la opțiunile sale.'
        ]
    };
    const t = (pair) => pair[window._currentLang?.() === 'ro' ? 1 : 0];
    const rows = {};
    const summary = section.querySelector('summary');
    const pin = summary.querySelector('.vm-pin');
    const layers = summary.querySelector('.vm-layers');
    const errors = new Map();
    const skySettings = new WeakMap();
    const backgrounds = new WeakMap();
    const pulses = new Map();
    const tints = ['hypsometry', 'relief', 'analysis'];
    let automaticShade = false;
    let rotateTimer;
    let observed,
        was3D = false,
        backgroundChanged = false,
        // A remembered '0' or '1' is the user's own decision: from then on the
        // row is never switched behind its back.
        shadeChanged = rememberedShade !== null;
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
                const { changed, tiles } = layer.relight(next);
                // The deck's copy of a repainted layer has to be asked for again,
                // whether or not the 2D map holds tiles of it right now.
                if (changed) layer._dlRev = (layer._dlRev | 0) + 1;
                moved ||= changed;
                redrawn += tiles;
            }
        }
        if (moved && viewer?.isOpen()) syncDeck();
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
    const glLayer = (map, mode, settings, keys, name, files, pass) =>
        window.DLTerrainGL?.layer?.(map, mode, settings, keys, name, files, pass) || null;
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
            // decision: an explicit tick or untick is remembered and survives
            // a reload. An automatic switch (a tint that needs relief) is not.
            if (!automatic) {
                shadeChanged = true;
                automaticShade = false;
                rememberShade(row.box.checked);
            }
        } else if (key === 'base') {
            for (const name of ['pane_satellite', 'pane_sat_hist']) {
                const pane = map.getPane(name);
                if (pane) pane.style.opacity = baseOpacity();
            }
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
            } else created.push(create(local ? 'local' : key, active));
            row.layer = created[0];
            row.extra = created.slice(1);
            for (const layer of created) {
                layer.on('tileerror', () => {
                    if (row.layer === created[0]) report(key, true);
                });
                layer.setOpacity(opacity(row)).addTo(map);
            }
        } catch {
            row.extra?.forEach((layer) => layer.remove());
            row.extra = [];
            row.layer?.remove();
            row.layer = null;
            setMode(key, false, true);
            if (key === 'shade') rememberShade(false);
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
        row.range.style.setProperty('--vm-value', row.range.title);
    }
    // The section of a mode exists only while the mode is on; the fold itself
    // only while it has a section to show.
    function syncSections() {
        let any = false;
        for (const [key, row] of Object.entries(rows)) {
            const home = key === 'base' ? baseFold : sections[key];
            home.hidden = !row.box.checked;
            if (row.box.checked && key !== 'base') any = true;
            const tip = t(row.box.checked ? strings.go : strings.goOff) + ' · ' + row.name;
            row.go.title = tip;
            row.go.setAttribute('aria-label', tip);
            row.go.setAttribute('aria-expanded', String(row.box.checked && home.open));
        }
        optionsFold.hidden = !any;
    }
    function setMode(key, on, quiet) {
        const row = rows[key];
        row.box.checked = on;
        updateRow(row);
        syncSections();
        // A section that just appeared breathes for three seconds.
        if (on && !quiet) {
            const home = sections[key];
            if (!home) return;
            home.classList.add('is-pulse');
            clearTimeout(pulses.get(key));
            pulses.set(key, setTimeout(() => home.classList.remove('is-pulse'), 3000));
        }
    }
    let toastEl, toastTimer;
    function toast(name) {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'vm-toast';
            toastEl.setAttribute('role', 'status');
            (section.closest('#terrainSheet') || document.body).append(toastEl);
        }
        toastEl.innerHTML = '<strong></strong><span></span>';
        toastEl.firstChild.textContent = t(strings.off);
        toastEl.lastChild.textContent = t(strings.offBody).replace('{name}', name);
        toastEl.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (toastEl.hidden = true), 4000);
    }
    // The arrow of a row: open the mode's section (and every fold it is buried
    // in), then scroll to it. With the mode off there is nothing to jump to.
    function reveal(key) {
        const row = rows[key];
        if (!row.box.checked) return toast(row.name);
        const home = key === 'base' ? baseFold : sections[key];
        for (let el = home; el && el !== section.parentNode; el = el.parentElement)
            if (el.tagName === 'DETAILS') el.open = true;
        // The section's own toggle event follows a task later; say so now.
        row.go.setAttribute('aria-expanded', 'true');
        setTimeout(() => {
            const body = section.closest('.ts-body');
            if (!body || !home.offsetParent) return;
            body.scrollTo({
                top: body.scrollTop + home.getBoundingClientRect().top - body.getBoundingClientRect().top - 6,
                behavior: 'smooth'
            });
            home.querySelector('summary').focus({ preventScroll: true });
        }, 120);
    }
    // The viewer starts with Hillshade enabled. Keep DetectLab's normal
    // basemap untouched until a tint needs relief. Never persist this temporary
    // layer or override an explicit decision in the sheet.
    function syncTintShade() {
        if (shadeChanged) return;
        const wanted = tints.some((id) => rows[id].box.checked && rows[id].layer);
        if (wanted === automaticShade) return;
        automaticShade = wanted;
        setMode('shade', wanted, true);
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
            <button class="vm-go" type="button" aria-expanded="false" aria-controls="${key === 'base' ? 'vm-base-fold' : 'vm-opt-' + key}">
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h13m-5-5 5 5-5 5m9-14v18"/></svg>
            </button>
            ${alpha == null ? '' : `<input type="range" min="0" max="100" value="${alpha}">`}
        </div><div role="status" class="vm-error"></div>`;
        section.append(el);
        const find = (selector) => el.querySelector(selector);
        const row = (rows[key] = {
            el,
            name,
            box: find('input'),
            range: find('[type=range]'),
            go: find('button'),
            error: find('.vm-error')
        });
        // Raster Basemap is on by default; Hillshade only when the user left
        // it on (the layer itself is created by sync() once the map exists).
        row.box.checked = key === 'base' || (key === 'shade' && rememberedShade === '1');
        row.box.onchange = () => {
            setMode(key, row.box.checked);
            commit(key);
        };
        if (row.range) {
            row.range.oninput = () => {
                updateRow(row);
                apply(key);
            };
            row.range.onchange = () => commit(key);
        }
        row.go.onclick = () => reveal(key);
        updateRow(row);
    }
    // Options: one section per mode, in the order of the rows (Raster Basemap
    // is a source, so its few settings stay with the others under Sources).
    const sections = {};
    const panels = {};
    for (const [key] of definitions) {
        if (key === 'base') continue;
        const opt = document.createElement('details');
        opt.className = 'vm-opt';
        opt.id = 'vm-opt-' + key;
        opt.dataset.mode = key;
        opt.hidden = true;
        opt.innerHTML = `<summary><span></span>${
            ADVANCED.includes(key) ? `<button type="button" class="vm-adv" aria-pressed="false">${ADV_ICON}</button>` : ''
        }</summary><div class="vm-options" id="vm-${key}"></div>`;
        optionsFold.append(opt);
        sections[key] = opt;
        panels[key] = opt.querySelector('.vm-options');
        // A button in the summary acts; it does not unfold the section.
        opt.querySelector('summary').addEventListener('click', (event) => {
            if (event.target.closest('button')) event.preventDefault();
        });
        const advanced = opt.querySelector('.vm-adv');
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
        opt.addEventListener('toggle', () => rows[key].go.setAttribute('aria-expanded', String(opt.open)));
    }
    const baseFold = document.createElement('details');
    baseFold.className = 'ts-src-sub vm-base-fold';
    baseFold.id = 'vm-base-fold';
    baseFold.hidden = true;
    baseFold.innerHTML = '<summary><span></span></summary><div class="vm-options" id="vm-base"></div>';
    panels.base = baseFold.querySelector('.vm-options');
    baseFold.addEventListener('toggle', () => rows.base.go.setAttribute('aria-expanded', String(baseFold.open)));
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
            row.range?.setAttribute('aria-label', t(strings.opacity) + ' · ' + name);
        }
        for (const [key, opt] of Object.entries(sections)) {
            opt.querySelector('summary span').textContent = rows[key].name;
            paintAdv[key]?.();
        }
        baseFold.querySelector('summary span').textContent = rows.base.name;
        syncSections();
        report('', false);
    }
    function sync() {
        const map = window._dlMap;
        for (const row of Object.values(rows)) row.box.disabled = !map;
        optionsFold.inert = baseFold.inert = !map;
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
                if (['pane_satellite', 'pane_sat_hist'].includes(event.layer.options?.pane)) queueMicrotask(sync);
            });
            // A remembered "on" becomes a layer the first time the map exists.
            if (rows.shade.box.checked && !rows.shade.layer) commit('shade', true);
        }
        syncSections();
    }
    // MapLibre has loaded for the 2D host (js/terrain-gl.js): every row the
    // Leaflet overlays were drawing is drawn again, by MapLibre.
    window.addEventListener('dl-terrain-gl-ready', () => {
        for (const [key, row] of Object.entries(rows))
            if (row.box.checked && row.layer && !row.layer._dlGl) commit(key, true);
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
                if (['pane_satellite', 'pane_sat_hist'].includes(entry.item?.pane) || entry.def?.base) {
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
        // The Raster Basemap section: js/terrain-sheet.js hands it to Sources.
        baseFold,
        settings: options.settings,
        light: options.light,
        setLight: options.setLight,
        sunToLight: options.sunToLight,
        applyLight: options.applyLight,
        onLightSync: options.onSync,
        isHillshadeOn: () => rows.shade.box.checked,
        // The view presets (js/terrain-sheet.js) switch the row through this.
        toggleHillshade(on, map) {
            setMode('shade', on, true);
            commit('shade', false, map);
        }
    };
};
