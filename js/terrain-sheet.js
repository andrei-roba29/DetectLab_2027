/* Map controls only. The existing map, country dock and 3D entry gate own the data. */
(() => {
    'use strict';
    const sheet = document.getElementById('terrainSheet');
    if (!sheet) return;
    const paths = {
        switch: 'M3 7h18l-4-4M21 17H3l4 4',
        fold: 'M7 4l5 5 5-5M7 20l5-5 5 5',
        unfold: 'M7 9l5-5 5 5M7 15l5 5 5-5',
        pin: 'M9 3h6l-1 7 4 4v2H6v-2l4-4zM12 16v6M7 3h10',
        layers: 'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
        guide: 'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15',
        settings: 'M10 2h4l.7 2.5 2 .9 2.3-1.1 2.4 3.8-1.8 2 .1 3.5 1.7 2.2-2.4 3.8-2.4-1-2 .9L14 22h-4l-.7-2.5-2-.9-2.4 1-2.3-3.8 1.8-2.2v-3.3L2.6 8.1 5 4.3l2.3 1.1 2-.9zM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0',
        toggle: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M3 15h18M9 11l3-3 3 3',
        globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
        home: 'M3 10l9-8 9 8v11h-6v-7H9v7H3z',
        reset: 'M3 4v6h6M3 10a9 9 0 1 1 2 8'
    };
    const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
    const button = (action, content = icon(action), cls = '') =>
        `<button type="button" data-action="${action}" class="${cls}">${content}</button>`;
    const labels = {
        switch: ['Switch view mode', 'Schimbă modul de vizualizare'],
        fold: ['Fold all sections', 'Restrânge toate secțiunile'],
        unfold: ['Expand all sections', 'Extinde toate secțiunile'],
        layers: ['Map layers', 'Straturi hartă'], guide: ['Quick guide', 'Ghid rapid'],
        settings: ['General settings', 'Setări generale'], options: ['Options', 'Opțiuni'],
        expand: ['Expand panel', 'Extinde panoul'], collapse: ['Collapse panel', 'Restrânge panoul'],
        mode: ['View mode', 'Mod de vizualizare'], globe: ['Choose country on globe', 'Alege țara pe glob'],
        home: ['Reset view', 'Resetează vizualizarea'], reset: ['Reset to 1×', 'Resetează la 1×'],
        terrain: ['Terrain exaggeration', 'Exagerare relief'],
        view: ['2D map view', 'Vizualizare hartă 2D'], save: ['Export view', 'Exportă vizualizarea'],
        load: ['Import view', 'Importă vizualizarea'],
        bad: ['Choose a DetectLab view for the current country.', 'Alege o vizualizare DetectLab pentru țara curentă.'],
        premium: ['3D requires Premium.', 'Modul 3D necesită Premium.'],
        toolDrawing: ['Drawing', 'Desenare'],
        toolElevation: ['Elevation Picker', 'Selector de elevație'],
        toolSun: ['Sun Shadow Calculator', 'Calculator de umbre solare'],
        toolAnimation: ['Animation', 'Animație']
    };
    const text = key => labels[key][window._currentLang?.() === 'ro' ? 1 : 0];
    sheet.innerHTML = `
        ${button('grip', '', 'ts-grip')}
        <header>${button('switch', 'DetectLab' + icon('switch'), 'ts-title')}
            ${['fold','layers','guide','settings','toggle'].map(key => button(key)).join('')}
        </header>
        <div class="ts-body" id="terrainSettings" hidden>
            <details open><summary data-label="settings"></summary>
                <div class="ts-row"><span data-label="mode"></span>
                    <div class="ts-modes">${button('flat','2D')}${button('globe')}${button('three','3D')}</div>
                </div>
                <div class="ts-row"><span data-label="home"></span>${button('home')}</div>
                <div class="ts-height" hidden>
                    <div class="ts-row"><label for="tsHeight" data-label="terrain"></label><output for="tsHeight"></output>${button('reset')}</div>
                    <input id="tsHeight" type="range" min="0.5" max="4" step="0.1">
                </div>
            </details>
            <details open class="vm-section">
                <summary><span></span>
                    <button type="button" class="vm-layers">${icon('layers')}</button>
                    <button type="button" class="vm-pin">${icon('pin')}</button>
                </summary>
            </details>
            <details class="ts-sources"></details>
            <details class="ts-options"><summary data-label="options"></summary></details>
            <details class="ts-export"></details>
            <details class="ts-flat"><summary data-label="view"></summary>
                <div class="ts-row ts-files">${button('load','')}${button('save','')}</div>
                <input type="file" accept=".json,application/json" hidden>
                <div role="status"></div>
            </details>
            <!-- Tools (js/tools.js): the folds fill themselves in when one is
                 first opened. Order as in terrain-viewer's Tools group. -->
            <details class="ts-tools" id="tsToolsDrawing"><summary data-label="toolDrawing"></summary></details>
            <details class="ts-tools" id="tsToolsElevation"><summary data-label="toolElevation"></summary></details>
            <details class="ts-tools" id="tsToolsSun"><summary data-label="toolSun"></summary></details>
            <details class="ts-tools" id="tsToolsAnimation"><summary data-label="toolAnimation"></summary></details>
        </div>`;
    const find = selector => sheet.querySelector(selector);
    const action = name => find(`[data-action="${name}"]`);
    const body = find('.ts-body');
    const sections = Array.from(body.querySelectorAll(':scope > details'));
    // Options: one section per switched-on mode, built after the rows. The
    // Raster Basemap's own few settings are a source: they go to Sources.
    const modes = window.initVisualizationModes(find('.vm-section'), action('layers'), find('.ts-options'));
    find('.ts-sources').append(modes.baseFold);
    window.DetectLabVisualization = modes;
    /* Download and Snapshot: builds its own fold, like the modes above. */
    const exports = window.initTerrainExport(find('.ts-export'));
    /* Sources: Terrain, Basemaps and Overlays, Sources Coverage. */
    // An installed shell can hold the new sheet before the section's own file.
    const sources = window.initTerrainSources ? window.initTerrainSources(find('.ts-sources')) : { sync() {}, translate() {} };
    /* Tools: Drawing, Elevation Picker, Sun Shadow Calculator, Animation. Their
     * files load when one of the folds is first opened. */
    const tools = window.initDetectLabTools ? window.initDetectLabTools(body) : { sync() {}, translate() {} };
    const height = find('#tsHeight');
    const file = find('.ts-flat [type=file]');
    const status = find('.ts-flat [role=status]');
    const viewer = window.DetectLabMap3D;
    const dock = window.DetectLabCountryDock;
    const in3D = () => !!viewer?.isOpen();
    const nameButton = (key, label = key) => {
        const btn = action(key);
        btn.title = text(label);
        btn.setAttribute('aria-label', btn.title);
    };
    const allFolded = () => sections.every(section => section.hidden || !section.open || section.classList.contains('vm-pinned'));
    function syncFold() {
        const folded = allFolded();
        nameButton('fold', folded ? 'unfold' : 'fold');
        action('fold').setAttribute('aria-expanded', String(!folded));
        action('fold').querySelector('path').setAttribute('d', paths[folded ? 'unfold' : 'fold']);
    }
    function showHeight(value) {
        height.value = value;
        find('.ts-height output').value = Number(value).toFixed(1) + '×';
    }
    function sync() {
        const three = in3D();
        action('three').disabled = !three && (!viewer || !window._dlIsPremium?.());
        action('three').title = action('three').disabled ? text('premium') : '3D';
        action('three').setAttribute('aria-label', action('three').title);
        action('home').disabled = !three && !window._dlMap;
        action('load').disabled = action('save').disabled = !window._dlMap;
        action('three').setAttribute('aria-pressed', String(three));
        action('flat').setAttribute('aria-pressed', String(!three));
        find('.ts-height').hidden = !three;
        find('.ts-flat').hidden = three;
        if (three) showHeight(viewer.getExaggeration());
        modes.sync();
        exports.sync();
        sources.sync();
        tools.sync();
        syncFold();
    }
    function expand(open) {
        body.hidden = !open;
        status.textContent = '';
        for (const key of ['grip', 'toggle']) {
            nameButton(key, open ? 'collapse' : 'expand');
            action(key).setAttribute('aria-expanded', String(open));
            action(key).setAttribute('aria-controls', body.id);
        }
        sync();
    }
    function translate() {
        modes.translate();
        exports.translate();
        sources.translate();
        tools.translate();
        sheet.setAttribute('aria-label', 'DetectLab · ' + text('settings'));
        sheet.querySelectorAll('[data-label]').forEach(el => el.textContent = text(el.dataset.label));
        ['switch','layers','guide','settings','globe','reset','home'].forEach(key => nameButton(key));
        for (const key of ['save','load']) action(key).textContent = text(key);
        expand(!body.hidden);
    }

    // A view file is a small local camera preset, not an arbitrary layer/source configuration.
    function saveView() {
        const map = window._dlMap;
        const {lat, lng} = map.getCenter();
        const preset = {format: 'DetectLab-view-1', country: window._detectlabSelectedCountry,
            lat, lng, zoom: map.getZoom(), bearing: map.getBearing?.() || 0, hillshade: dock.isHillshadeOn()};
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(preset)], {type: 'application/json'}));
        link.download = 'DetectLab-view.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }
    file.onchange = async () => {
        const selected = file.files[0];
        file.value = '';
        if (!selected) return;
        try {
            if (selected.size > 8192) throw Error();
            const p = JSON.parse(await selected.text());
            if (in3D() || p.format !== 'DetectLab-view-1' || p.country !== window._detectlabSelectedCountry ||
                ![p.lat,p.lng,p.zoom,p.bearing].every(Number.isFinite) || Math.abs(p.lat)>90 || Math.abs(p.lng)>180 ||
                p.zoom<2 || p.zoom>20 || Math.abs(p.bearing)>360 || typeof p.hillshade !== 'boolean') throw Error();
            window._dlMap.setView([p.lat,p.lng], p.zoom);
            window._dlMap.setBearing?.(p.bearing);
            dock.toggleHillshade(p.hillshade);
            expand(false);
        } catch { status.textContent = text('bad'); }
    };
    function home() {
        if (in3D()) viewer.resetView();
        else {
            const map = window._dlMap;
            const box = window._detectlabCountryBounds;
            map.setBearing?.(0);
            if (box) map.fitBounds([[box[1],box[0]], [box[3],box[2]]]);
            else map.setView([51,12], 3);
        }
        expand(false);
    }
    action('home').onclick = home;
    action('save').onclick = saveView;
    action('load').onclick = () => file.click();
    height.oninput = () => find('.ts-height output').value = Number(height.value).toFixed(1) + '×';
    // Commit once on release, not a terrain rebuild on every pointer movement.
    height.onchange = () => showHeight(viewer.setExaggeration(height.value));
    action('reset').onclick = () => showHeight(viewer.setExaggeration(1));
    action('flat').onclick = () => { if (in3D()) viewer.close(); expand(false); };
    action('three').onclick = () => { expand(false); if (!in3D()) viewer.open(); };
    action('globe').onclick = () => {
        expand(false);
        if (in3D()) viewer.close();
        window.DetectLabGlobeGate.open();
    };
    action('layers').onclick = event => {
        event.stopPropagation(); // do not immediately trigger the panel's outside-click listener
        expand(false);
        document.getElementById('transpTab').click();
    };
    action('guide').onclick = () => { expand(false); window.openMapTutorial(); };
    action('switch').onclick = () => {
        sections[0].open = true;
        expand(true);
        body.scrollTop = 0;
        action(in3D() ? 'three' : 'flat').focus({preventScroll: true});
    };
    action('settings').onclick = () => {
        sections[0].open = true;
        expand(true);
        body.scrollTop = 0;
        action('settings').classList.remove('ts-new');
        try { localStorage.setItem('dl.sheet.seen','1'); } catch { /* private browsing */ }
    };
    action('fold').onclick = () => {
        const open = body.hidden || allFolded();
        // Fold all takes the inner folds with it (Options, the export settings,
        // Sources) — but only the ones on show: a section that is hidden keeps
        // the folds it comes with.
        const onShow = el => !el.closest('[hidden]') && !el.parentElement.closest('details:not([open])');
        if (!open) body.querySelectorAll('details[open]').forEach(group => { if (onShow(group)) group.open = false; });
        sections.forEach(section => section.open = open || section.classList.contains('vm-pinned'));
        expand(true);
    };
    sections.forEach(section => section.ontoggle = syncFold);
    find('.vm-pin').addEventListener('click', () => queueMicrotask(syncFold));
    const grip = action('grip');
    let startY, dragged = false;
    grip.onpointerdown = event => {
        if (!event.isPrimary) return;
        startY = event.clientY;
        dragged = false;
        grip.setPointerCapture(event.pointerId);
    };
    grip.onpointerup = event => {
        if (!event.isPrimary) return;
        dragged = Math.abs(startY - event.clientY) > 10;
        if (dragged) expand(event.clientY < startY);
    };
    grip.onclick = event => { if (!dragged || !event.detail) expand(body.hidden); };
    action('toggle').onclick = () => expand(body.hidden);
    sheet.onkeydown = event => {
        if (event.key === 'Escape' && !body.hidden) {
            event.stopPropagation();
            expand(false);
            grip.focus();
        }
    };
    document.addEventListener('detectlab:langchange', translate);
    document.addEventListener('detectlab:country-selected', () => expand(false));
    window.addEventListener('detectlab:authchange', sync);
    // Body also changes on every map gesture. Only react to actual view transitions.
    new MutationObserver(() => {
        if (find('.ts-flat').hidden !== in3D()) sync();
    }).observe(document.body, {attributes: true, attributeFilter: ['class']});
    try { action('settings').classList.toggle('ts-new', !localStorage.getItem('dl.sheet.seen')); } catch { /* optional hint */ }
    translate();
    sheet.hidden = false;
})();
