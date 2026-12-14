/* The same Leaflet layers feed the flat map and the 3D mirror. */
window.initVisualizationModes = function (section, openLayers) {
    'use strict';
    const dock = window.DetectLabCountryDock;
    const viewer = window.DetectLabMap3D;
    const definitions = [
        ['contours', ['Contours + GeoGrid','Curbe de nivel + grilă'], null, ['Interval','Echidistanță'], [10,25,50,100,250], 50, ' m'],
        ['shade', ['Hillshade','Relief umbrit'], 50],
        ['base', ['Raster Basemap','Hartă de bază raster'], 100, ['Basemap','Hartă de bază'], ['imagery','topographic','terrain'], 'imagery'],
        ['hypsometry', ['Elevation Hypso','Hipsometrie'], 35, ['Elevation range','Interval altitudine'], [500,1000,2500,5000], 2500, ' m'],
        ['relief', ['Relief Visualization','Vizualizare relief'], 100, ['Relative height · radius','Înălțime relativă · rază'], [1,3,5,9], 3, ' px'],
        ['analysis', ['Terrain Analysis','Analiza terenului'], 100, ['Slope range','Interval pantă'], [15,30,45,60,90], 45, '°'],
        ['lighting', ['Lighting Effects','Efecte de iluminare'], 30, ['Sun azimuth','Azimut solar'], [0,45,90,135,180,225,270,315], 315, '°'],
        ['background', ['Background + Fog/Sky','Fundal + ceață/cer'], null, ['Background · sky in 3D','Fundal · cer în 3D'], ['#e3edf7','#fafafa','#0a1526'], '#e3edf7']
    ];
    const strings = {
        heading:['Visualization Modes','Moduri de vizualizare'], pin:['Pin section','Fixează secțiunea'],
        layers:['Map layers','Straturi hartă'], opacity:['Opacity','Opacitate'], grid:['Geographic grid','Grilă geografică'],
        imagery:['Imagery','Satelit'], topographic:['Topographic','Topografică'], terrain:['Terrain','Relief'],
        '#fafafa':['White','Alb'], '#0a1526':['Night','Noapte'], '#e3edf7':['Day','Zi'],
        error:['Elevation tiles unavailable. Toggle the layer to retry.','Date de elevație indisponibile. Reactivează stratul pentru a reîncerca.'],
        settings:['Options','Opțiuni']
    };
    const t = pair => pair[window._currentLang?.() === 'ro' ? 1 : 0];
    const rows = {};
    const summary = section.querySelector('summary');
    const pin = summary.querySelector('.vm-pin');
    const layers = summary.querySelector('.vm-layers');
    const message = section.querySelector('.vm-error');
    const errors = new Set();
    const skySettings = new WeakMap();
    let observed, shadeLayer, backgroundChanged = false, shadeChanged = false;
    function report(key, failed) {
        if (failed) errors.add(key); else errors.delete(key);
        message.textContent = errors.size ? t(strings.error) : '';
    }
    function setPinned(value) {
        pin.setAttribute('aria-pressed', String(value));
        section.classList.toggle('vm-pinned', value);
        if (value) section.open = true;
    }
    try { setPinned(localStorage.getItem('dl.viz.pin') === '1'); } catch { setPinned(false); }
    summary.onclick = event => {
        const target = event.target.closest('button');
        if (target || section.classList.contains('vm-pinned')) event.preventDefault();
        if (target === layers) {
            event.stopPropagation();
            openLayers.click();
        }
        if (target === pin) {
            setPinned(!section.classList.contains('vm-pinned'));
            try { localStorage.setItem('dl.viz.pin', section.classList.contains('vm-pinned') ? '1':'0'); } catch { /* session only */ }
        }
    };
    const opacity = row => !row.box.checked ? 0 : row.range ? Number(row.range.value)/100 : 1;
    function setShadeOpacity() {
        shadeLayer?.setOpacity(Number(rows.shade.range.value)/100);
    }
    function apply(key, rebuild = false) {
        const map = window._dlMap;
        const row = rows[key];
        if (!map) return;
        if (key === 'shade') {
            shadeChanged = true;
            if (row.box.checked !== dock.isHillshadeOn()) dock.toggleHillshade(row.box.checked);
            setShadeOpacity();
        } else if (key === 'base') {
            const pane = map.getPane('pane_satellite');
            if (pane) pane.style.opacity = opacity(row);
        } else if (key === 'background') {
            backgroundChanged = true;
            const style = map.getContainer().style;
            if (row.box.checked) style.setProperty('background-color', row.select.value, 'important');
            else style.removeProperty('background-color');
        } else {
            if (rebuild || !row.box.checked) {
                row.layer?.remove();
                row.layer = null;
                report(key, false);
            }
            if (!row.box.checked) return;
            if (!row.layer) {
                report(key, false);
                try {
                    const layer = window.createTerrainOverlay(map, key, row.select.value, rows.contours.grid.checked, t(row.name));
                    layer.on('tileerror', () => { if (layer === row.layer) report(key, true); });
                    row.layer = layer;
                    layer.setOpacity(opacity(row)).addTo(map);
                } catch {
                    row.layer?.remove();
                    row.layer = null;
                    row.box.checked = false;
                    updateRow(row);
                    report(key, true);
                }
            } else row.layer.setOpacity(opacity(row));
        }
    }
    function updateRow(row) {
        if (!row.range) return;
        row.range.disabled = !row.box.checked;
        row.range.title = row.range.value + '%';
        row.range.setAttribute('aria-valuetext', row.range.title);
        row.range.style.setProperty('--vm-value', row.range.title);
        row.value.textContent = row.range.title;
    }
    function commit(key, rebuild) {
        updateRow(rows[key]);
        apply(key, rebuild);
        if (viewer?.isOpen()) viewer.syncLayers?.();
    }
    for (const [key, name, alpha, setting, options, initial, unit] of definitions) {
        const el = document.createElement('div');
        el.className = 'vm-mode';
        el.dataset.mode = key;
        el.innerHTML = `<div class="vm-line">
            <label><input type="checkbox"><span></span></label>
            <button class="vm-go" type="button" aria-expanded="false" aria-controls="vm-${key}">
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h13m-5-5 5 5-5 5m9-14v18"/></svg>
            </button>
            ${alpha == null ? '' : `<input type="range" min="0" max="100" value="${alpha}">`}
        </div><div class="vm-options" id="vm-${key}" hidden>
            ${options ? '<label><span></span><select></select></label>' : '<span>Esri World Hillshade · 30 m</span>'}
            ${key === 'contours' ? '<label><span></span><input type="checkbox" checked></label>' : ''}
            ${alpha == null ? '' : '<output></output>'}
        </div>`;
        section.insertBefore(el, message);
        const find = selector => el.querySelector(selector);
        const row = rows[key] = {el, name, setting, options, unit, box:find('input'), range:find('[type=range]'),
            select:find('select'), grid:find('.vm-options input'), go:find('button'), value:find('output')};
        row.box.checked = key === 'base';
        row.box.onchange = () => commit(key);
        if (row.range) {
            row.range.oninput = () => { updateRow(row); apply(key); };
            row.range.onchange = () => commit(key);
        }
        if (row.select) {
            for (const value of options) row.select.add(new Option('', value));
            row.select.value = initial;
            row.select.onchange = () => {
                if (key === 'base') window.setArcgisBasemap(row.select.value);
                row.box.checked = true;
                commit(key, true);
            };
        }
        if (row.grid) row.grid.onchange = () => commit(key, true);
        row.go.onclick = () => {
            const panel = find('.vm-options');
            panel.hidden = !panel.hidden;
            row.go.setAttribute('aria-expanded', String(!panel.hidden));
            if (!panel.hidden) panel.scrollIntoView({block:'nearest'});
        };
        updateRow(row);
    }
    function translate() {
        summary.querySelector('span').textContent = t(strings.heading);
        pin.title = t(strings.pin);
        layers.title = t(strings.layers);
        for (const row of Object.values(rows)) {
            const name = t(row.name);
            row.el.querySelector('.vm-line span').textContent = name;
            row.go.title = t(strings.settings) + ' · ' + name;
            row.go.setAttribute('aria-label', row.go.title);
            row.range?.setAttribute('aria-label', t(strings.opacity) + ' · ' + name);
            if (row.select) {
                row.select.previousElementSibling.textContent = t(row.setting);
                for (const option of row.select.options) {
                    option.text = row.unit ? (['analysis','hypsometry'].includes(row.el.dataset.mode) ? '0–' : '') + option.value + row.unit : t(strings[option.value]);
                }
            }
            if (row.grid) row.grid.previousElementSibling.textContent = t(strings.grid);
        }
        if (errors.size) message.textContent = t(strings.error);
    }
    function sync() {
        const map = window._dlMap;
        for (const row of Object.values(rows)) {
            row.box.disabled = !map;
            if (row.select) row.select.disabled = !map;
        }
        const gl = viewer?.isOpen() && viewer.getMap?.();
        rows.shade.box.checked = !!dock?.isHillshadeOn() || !!(!shadeChanged && gl && gl.getLayer('m3d-hillshade'));
        if (!backgroundChanged) rows.background.box.checked = !!(gl && gl.getSky?.());
        updateRow(rows.shade);
        rows.base.select.value = window.getArcgisBasemap?.() || 'imagery';
        if (map && map !== observed) {
            observed = map;
            map.eachLayer(layer => {
                if (layer.options?.pane === 'pane_world_hillshade') shadeLayer = layer;
            });
            map.on?.('layeradd layerremove', event => {
                const pane = event.layer.options?.pane;
                if (pane === 'pane_world_hillshade') {
                    shadeChanged = true;
                    shadeLayer = event.type === 'layeradd' ? event.layer : null;
                    setShadeOpacity();
                    sync();
                } else if (pane === 'pane_satellite') queueMicrotask(sync);
            });
        }
    }
    // Reapply after a deck refresh, including desktop registry basemaps.
    function style3D(map, entries, config) {
        const alpha = opacity(rows.base);
        if (alpha !== 1 || rows.base.edited) {
            rows.base.edited = true;
            for (const entry of entries) {
                if (entry.item?.pane === 'pane_satellite' || (entry.def?.base && entry.id !== 'base.hillshade')) {
                    if (map.getLayer(entry.id)) map.setPaintProperty(entry.id, 'raster-opacity', alpha);
                }
            }
        }
        // Once the user controls the mirrored shade, avoid a second native hillshade.
        if (map.getLayer('m3d-hillshade')) {
            if (shadeChanged || dock?.isHillshadeOn()) map.setLayoutProperty('m3d-hillshade','visibility','none');
            else {
                rows.shade.box.checked = true;
                updateRow(rows.shade);
            }
        }
        if (!backgroundChanged) return;
        const color = rows.background.box.checked ? rows.background.select.value : '';
        if (skySettings.get(map) === color) return;
        map.setPaintProperty('m3d-background','background-color', color || '#0a1526');
        map.setSky?.(color ? {...config.sky?.paint, 'sky-color':color, 'fog-color':color} : undefined);
        skySettings.set(map, color);
    }
    return {sync, translate, style3D};
};
