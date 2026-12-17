/* ==========================================================================
 * DetectLab Tools — the Drawing fold of the terrain sheet.
 *
 * The engine is js/tools-drawing.js (layers, styling, import / export, the
 * Feature Iterator); this file is the controls only. Same shape as the other
 * folds of the sheet: the sheet hands over an empty <details> and gets
 * { sync, translate } back.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/TerraDrawSystem.tsx.
 * ========================================================================== */
window.initToolsDrawing = function (section, ctx) {
    'use strict';
    const UI = window.DetectLabToolsUI;
    const D = window.DetectLabToolsDrawing;
    const F = window.DetectLabToolsDrawingFormat;
    if (!UI || !D || !F) return { sync() {}, translate() {} };
    const icon = UI.icon;
    const { t, fmt } = UI.texts({
        title: ['Drawing', 'Desenare'],
        modes: ['Drawing mode', 'Mod de desenare'],
        select: ['Select', 'Selectează'], point: ['Point', 'Punct'], linestring: ['Line', 'Linie'],
        polygon: ['Polygon', 'Poligon'], rectangle: ['Rectangle', 'Dreptunghi'], circle: ['Circle', 'Cerc'],
        layers: ['Layers', 'Straturi'],
        addLayer: ['Add layer', 'Adaugă strat'],
        edit: ['Edit layer names, colors and width', 'Editează numele, culorile și lățimea straturilor'],
        multi: ['Multiple layers', 'Mai multe straturi'],
        showLayer: ['Show {name}', 'Arată {name}'], hideLayer: ['Hide {name}', 'Ascunde {name}'],
        zoomLayer: ['Zoom to layer', 'Apropie la strat'],
        iterate: ['Loop through the features of this layer', 'Parcurge entitățile acestui strat'],
        deleteLayer: ['Delete layer', 'Șterge stratul'],
        fill: ['Fill color', 'Culoare de umplere'], stroke: ['Stroke color', 'Culoare contur'], width: ['Stroke width', 'Lățime contur'],
        name: ['Layer name', 'Numele stratului'],
        noLayers: ['No layer yet. Add one to draw.', 'Niciun strat. Adăugați unul pentru a desena.'],
        features: ['Features: {n}', 'Entități: {n}'],
        show: ['Show drawings', 'Arată desenele'],
        opacity: ['Opacity', 'Opacitate'],
        import: ['Import', 'Importă'], fromFile: ['From a file…', 'Din fișier…'], fromUrl: ['From a URL…', 'Din URL…'],
        keep: ['Keep in the link', 'Păstrează în link'],
        urlPlaceholder: ['https://example.org/file.geojson', 'https://exemplu.ro/fisier.geojson'],
        go: ['Import', 'Importă'],
        export: ['Export', 'Exportă'],
        flat: ['Everything in one .geojson', 'Toate într-un .geojson'],
        perLayer: ['One file per layer (.zip)', 'Câte un fișier pe strat (.zip)'],
        active: ['The active layer only', 'Doar stratul activ'],
        iterator: ['Feature Iterator', 'Iterator de entități'],
        of: ['of {n}', 'din {n}'],
        previous: ['Previous feature', 'Entitatea anterioară'], next: ['Next feature', 'Entitatea următoare'],
        filter: ['Filter', 'Filtru'], all: ['All', 'Toate'],
        order: ['Order', 'Ordine'], fileOrder: ['File order', 'Ordinea din fișier'],
        highest: ['{key} — highest first', '{key} — descrescător'], lowest: ['{key} — lowest first', '{key} — crescător'],
        zoom: ['Zoom for points', 'Zoom pentru puncte'], auto: ['the map\'s', 'al hărții'],
        zoomTo: ['Zoom to the feature', 'Apropie la entitate'],
        deleteFeature: ['Delete the feature', 'Șterge entitatea'],
        loading: ['Loading {name}…', 'Se încarcă {name}…'],
        imported: ['Imported {n} feature(s) from {name}', 'S-au importat {n} entități din {name}'],
        noLayer: ['Add a layer first: drawings need a layer to go into.', 'Adăugați mai întâi un strat: desenele au nevoie de un strat.'],
        hidden: ['The drawings are hidden: show them to draw.', 'Desenele sunt ascunse: arătați-le pentru a desena.'],
        linked: ["This layer is linked to a URL and is fetched again on every visit, so it can't be drawn on or edited. Pick another layer to draw.", 'Acest strat este legat de un URL și este descărcat din nou la fiecare vizită, așa că nu poate fi desenat sau editat. Alegeți alt strat pentru a desena.'],
        linkedDelete: ["A linked layer can't be edited", 'Un strat legat nu poate fi editat'],
        failed: ['Import failed: {why}', 'Import eșuat: {why}'],
        saved: ['Saved {name} ({n} feature(s))', 'S-a salvat {name} ({n} entități)'],
        nothing: ['Nothing to export yet.', 'Nimic de exportat încă.'],
        notReady: ['The drawing tool could not start: {why}', 'Instrumentul de desen nu a putut porni: {why}']
    });

    const MODES = ['select', 'point', 'linestring', 'polygon', 'rectangle', 'circle'];
    const find = (selector) => section.querySelector(selector);
    let hold = false; // a slider or a field is being dragged: do not rebuild it under the pointer
    let statusText = '';
    let statusTone = '';

    section.innerHTML = `
        <summary><span data-tl="title"></span></summary>
        <div class="tl-modes" role="group" data-tl-aria="modes">
            ${MODES.map((mode) => `<button type="button" data-mode="${mode}" data-tl-title="${mode}">${icon(mode === 'select' ? 'select' : mode === 'point' ? 'target' : mode)}</button>`).join('')}
        </div>
        <p class="tl-hint" data-linked data-tl="linked" hidden></p>
        <div class="tl-status" role="status"></div>
        <div class="tl-head"><span data-tl="layers"></span>
            <span class="tl-head-actions">
                <button type="button" class="tl-icon" data-action="edit" aria-pressed="false" data-tl-title="edit">${icon('edit')}</button>
                <button type="button" class="tl-icon" data-action="multi" aria-pressed="true" data-tl-title="multi">${icon('layers')}</button>
                <button type="button" class="tl-icon" data-action="add" data-tl-title="addLayer">${icon('plus')}</button>
            </span>
        </div>
        <div class="tl-layers"></div>
        <div class="tl-iterator" hidden></div>
        <div class="tl-row"><span class="tl-count-line" data-count></span></div>
        <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="visible"><i></i><span data-tl="show"></span></label></div>
        <div class="tl-setting"><span class="tl-label" data-tl="opacity"></span><output></output>
            <input type="range" min="0" max="100" step="5" data-action="opacity" data-tl-title="opacity"></div>
        <div class="tl-row tl-io">
            <div class="tl-split">
                <button type="button" class="tl-split-main" data-action="import-file">${icon('upload')}<span data-tl="import"></span></button>
                <button type="button" class="tl-split-arrow" data-action="import-menu" aria-haspopup="menu" aria-expanded="false" data-tl-title="import">${icon('chevron')}</button>
                <div class="tl-menu" role="menu" hidden>
                    <button type="button" role="menuitem" data-action="import-file">${icon('upload')}<span data-tl="fromFile"></span></button>
                    <button type="button" role="menuitem" data-action="import-url">${icon('link')}<span data-tl="fromUrl"></span></button>
                </div>
            </div>
            <div class="tl-split">
                <button type="button" class="tl-split-main" data-action="export">${icon('download')}<span data-tl="export"></span></button>
                <button type="button" class="tl-split-arrow" data-action="export-menu" aria-haspopup="menu" aria-expanded="false" data-tl-title="export">${icon('chevron')}</button>
                <div class="tl-menu" role="menu" hidden>
                    <button type="button" role="menuitem" data-export="flat" data-tl="flat"></button>
                    <button type="button" role="menuitem" data-export="perLayer" data-tl="perLayer"></button>
                    <button type="button" role="menuitem" data-export="active" data-tl="active"></button>
                </div>
            </div>
        </div>
        <form class="tl-url" hidden>
            <input type="url" name="url" autocomplete="off" data-tl-placeholder="urlPlaceholder" required>
            <label class="tl-check"><input type="checkbox" name="keep"><span data-tl="keep"></span></label>
            <button type="submit" data-tl="go"></button>
        </form>
        <input type="file" hidden accept="${UI.esc(F.VECTOR_FILE_ACCEPT)}">`;

    const layersHost = find('.tl-layers');
    const linkedHint = find('[data-linked]');
    const iteratorHost = find('.tl-iterator');
    const statusHost = find('.tl-status');
    const fileInput = find('input[type=file]');
    const urlForm = find('.tl-url');

    function setStatus(text, tone) {
        statusText = text || '';
        statusTone = tone || '';
        statusHost.textContent = statusText;
        statusHost.dataset.tone = statusTone;
    }
    function closeMenus() {
        section.querySelectorAll('.tl-menu').forEach((menu) => { menu.hidden = true; });
        section.querySelectorAll('.tl-split-arrow').forEach((arrow) => arrow.setAttribute('aria-expanded', 'false'));
    }
    function toggleMenu(name) {
        const arrow = find(`[data-action="${name}"]`);
        const menu = arrow.parentElement.querySelector('.tl-menu');
        const open = menu.hidden;
        closeMenus();
        menu.hidden = !open;
        arrow.setAttribute('aria-expanded', String(open));
    }

    /* ── what is painted ────────────────────────────────────────────────── */

    function listed(layer) {
        // The untouched, empty "Layer 1" is not listed beside a linked layer: a
        // link that brings its own data should show that data only.
        const s = D.state;
        if (layer.id !== 'default-layer' || layer.name !== 'Layer 1' || layer.id === s.activeLayerId) return true;
        if (!s.layers.some((l) => l.sourceUrl) && !Object.keys(s.loading).length) return true;
        return D.featureCount(layer.id) > 0;
    }
    function renderModes() {
        const s = D.state;
        const active = s.layers.find((l) => l.id === s.activeLayerId);
        const blocked = !s.visible || !!(active && active.hidden);
        // A linked layer is fetched again on every visit: nothing drawn into
        // it would be kept, so the modes are off until another layer is picked.
        const linked = D.linkedActive();
        section.querySelectorAll('[data-mode]').forEach((button) => {
            button.setAttribute('aria-pressed', String(!linked && !s.idle && s.mode === button.dataset.mode));
            button.disabled = blocked || linked;
        });
        linkedHint.hidden = !linked;
    }
    function renderLayers() {
        const s = D.state;
        const rows = s.layers.filter(listed);
        if (!rows.length) {
            layersHost.innerHTML = `<p class="tl-hint">${UI.esc(t('noLayers'))}</p>`;
            return;
        }
        layersHost.innerHTML = rows.map((layer) => {
            const count = D.featureCount(layer.id);
            const fill = D.pure.splitHexAlpha(layer.fillColor).color;
            const stroke = D.pure.splitHexAlpha(layer.strokeColor).color;
            const show = layer.hidden ? fmt('showLayer', { name: layer.name }) : fmt('hideLayer', { name: layer.name });
            const linked = layer.sourceUrl && s.loading[layer.sourceUrl];
            return `<div class="tl-layer${layer.id === s.activeLayerId ? ' is-active' : ''}" data-layer="${UI.esc(layer.id)}">
                <label class="tl-check" title="${UI.esc(show)}"><input type="checkbox" data-action="layer-show" aria-label="${UI.esc(show)}"${layer.hidden ? '' : ' checked'}></label>
                ${s.edit
        ? `<input class="tl-layer-name" data-action="layer-rename" value="${UI.esc(layer.name)}" aria-label="${UI.esc(t('name'))}">`
        : `<button type="button" class="tl-layer-name" data-action="layer-pick">${UI.esc(layer.name)}</button>`}
                <span class="tl-count" title="${UI.esc(fmt('features', { n: count }))}">${count}</span>
                ${linked ? `<span class="tl-spin" aria-hidden="true">${icon('spinner')}</span>` : ''}
                <input type="color" class="tl-swatch" data-action="layer-fill" value="${UI.esc(fill)}" title="${UI.esc(t('fill'))}" aria-label="${UI.esc(t('fill'))}">
                ${s.edit ? `<input type="color" class="tl-swatch" data-action="layer-stroke" value="${UI.esc(stroke)}" title="${UI.esc(t('stroke'))}" aria-label="${UI.esc(t('stroke'))}">
                <input type="range" class="tl-width" data-action="layer-width" min="0.5" max="5" step="0.5" value="${layer.strokeWidth}" title="${UI.esc(t('width'))}" aria-label="${UI.esc(t('width'))}">` : ''}
                ${s.edit ? '' : `<button type="button" class="tl-icon" data-action="layer-zoom" title="${UI.esc(t('zoomLayer'))}" aria-label="${UI.esc(t('zoomLayer'))}"${count ? '' : ' disabled'}>${icon('zoom')}</button>
                <button type="button" class="tl-icon" data-action="layer-iterate" aria-pressed="${s.iterator.layerId === layer.id}" title="${UI.esc(t('iterate'))}" aria-label="${UI.esc(t('iterate'))}"${count ? '' : ' disabled'}>${icon('loop')}</button>`}
                <button type="button" class="tl-icon" data-action="layer-delete" title="${UI.esc(t('deleteLayer'))}" aria-label="${UI.esc(t('deleteLayer'))}">${icon('trash')}</button>
            </div>`;
        }).join('');
    }
    function renderIterator() {
        const it = D.state.iterator;
        const layer = D.state.layers.find((l) => l.id === it.layerId);
        if (!layer) {
            iteratorHost.hidden = true;
            iteratorHost.innerHTML = '';
            return;
        }
        const list = D.iteratorList();
        const readOnly = !!layer.sourceUrl;
        const own = D.layerFeatures(layer.id);
        const filters = D.pure.iteratorFilterOptions(own);
        const keys = D.pure.iteratorSortKeys(own);
        const sortValue = it.sort ? it.sort + (it.asc ? ':asc' : '') : '';
        iteratorHost.hidden = false;
        iteratorHost.innerHTML = `
            <div class="tl-head"><span>${UI.esc(t('iterator'))} — ${UI.esc(layer.name)}</span></div>
            <div class="tl-row tl-iter-nav">
                <button type="button" class="tl-icon" data-action="iter-prev" title="${UI.esc(t('previous'))}" aria-label="${UI.esc(t('previous'))}">${icon('prev')}</button>
                <span class="tl-iter-pos"><input type="number" min="1" max="${Math.max(1, list.length)}" step="1" value="${list.length ? it.index + 1 : ''}" data-action="iter-index" aria-label="${UI.esc(t('iterator'))}">
                    <span>${UI.esc(fmt('of', { n: list.length }))}</span></span>
                <button type="button" class="tl-icon" data-action="iter-next" title="${UI.esc(t('next'))}" aria-label="${UI.esc(t('next'))}">${icon('next')}</button>
                <button type="button" class="tl-icon" data-action="iter-zoom" title="${UI.esc(t('zoomTo'))}" aria-label="${UI.esc(t('zoomTo'))}"${list.length ? '' : ' disabled'}>${icon('zoom')}</button>
                <button type="button" class="tl-icon" data-action="iter-delete" title="${UI.esc(readOnly ? t('linkedDelete') : t('deleteFeature'))}" aria-label="${UI.esc(readOnly ? t('linkedDelete') : t('deleteFeature'))}"${list.length && !readOnly ? '' : ' disabled'}>${icon('trash')}</button>
            </div>
            <div class="tl-setting"><span class="tl-label">${UI.esc(t('filter'))}</span>
                <select data-action="iter-filter" aria-label="${UI.esc(t('filter'))}">
                    <option value="">${UI.esc(t('all'))}</option>
                    ${filters.map((o) => `<option value="${UI.esc(o.id)}"${it.filter === o.id ? ' selected' : ''}>${UI.esc(o.label)}</option>`).join('')}
                </select></div>
            <div class="tl-setting"><span class="tl-label">${UI.esc(t('order'))}</span>
                <select data-action="iter-sort" aria-label="${UI.esc(t('order'))}">
                    <option value="">${UI.esc(t('fileOrder'))}</option>
                    ${keys.map((key) => `<option value="${UI.esc(key)}"${sortValue === key ? ' selected' : ''}>${UI.esc(fmt('highest', { key }))}</option>
                    <option value="${UI.esc(key)}:asc"${sortValue === key + ':asc' ? ' selected' : ''}>${UI.esc(fmt('lowest', { key }))}</option>`).join('')}
                </select></div>
            <div class="tl-setting"><span class="tl-label">${UI.esc(t('zoom'))}</span>
                <input type="number" min="0" max="22" step="0.5" value="${it.zoom === null ? '' : it.zoom}" placeholder="${UI.esc(t('auto'))}" data-action="iter-zoom-level" aria-label="${UI.esc(t('zoom'))}"></div>`;
    }
    function renderFooter() {
        const s = D.state;
        find('[data-count]').textContent = fmt('features', { n: s.features.length });
        const visible = find('[data-action="visible"]');
        visible.checked = s.visible;
        const opacity = find('[data-action="opacity"]');
        opacity.value = Math.round(s.opacity * 100);
        opacity.disabled = !s.visible;
        opacity.previousElementSibling.textContent = Math.round(s.opacity * 100) + ' %';
        find('[data-action="edit"]').setAttribute('aria-pressed', String(s.edit));
        find('[data-action="multi"]').setAttribute('aria-pressed', String(s.multiLayer));
    }
    function renderStatus() {
        const s = D.state;
        const loading = Object.keys(s.loading);
        const failed = Object.keys(s.failed);
        if (failed.length) setStatus(fmt('failed', { why: s.failed[failed[0]] }), 'error');
        else if (loading.length) setStatus(fmt('loading', { name: F.nameFromUrl(loading[0]) }), '');
        else if (statusTone !== 'ok') setStatus('', '');
    }
    function render() {
        renderModes();
        renderLayers();
        renderIterator();
        renderFooter();
        renderStatus();
    }

    /* ── what the controls do ───────────────────────────────────────────── */

    function start() {
        D.ensure().then(() => {
            if (D.state.error) setStatus(fmt('notReady', { why: D.state.error }), 'error');
        });
    }
    function layerOf(target) {
        const row = target.closest('[data-layer]');
        return row ? D.state.layers.find((l) => l.id === row.dataset.layer) : null;
    }
    function exportScope(scope) {
        const out = D.exportBlob(scope);
        if (!out.count) {
            UI.toast(t('nothing'), 'error');
            return;
        }
        UI.download(out.blob, out.filename);
        UI.toast(fmt('saved', { name: out.filename, n: out.count }), 'ok');
    }
    async function importFile(file) {
        if (!file) return;
        setStatus(fmt('loading', { name: file.name }), '');
        try {
            const n = await D.importFile(file);
            setStatus(fmt('imported', { n, name: file.name }), 'ok');
        } catch (error) {
            const why = String(error && error.message ? error.message : error);
            setStatus(fmt('failed', { why }), 'error');
            UI.toast(fmt('failed', { why }), 'error');
        }
    }

    section.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target || !section.contains(target)) return;
        if (target.dataset.mode) {
            if (!D.state.layers.length) {
                UI.toast(t('noLayer'), 'error');
                return;
            }
            if (target.disabled) {
                UI.toast(D.linkedActive() ? t('linked') : t('hidden'), 'error');
                return;
            }
            D.setMode(target.dataset.mode);
            return;
        }
        if (target.dataset.export) {
            closeMenus();
            exportScope(target.dataset.export);
            return;
        }
        const action = target.dataset.action;
        const layer = layerOf(target);
        switch (action) {
            case 'add': D.addLayer(); break;
            case 'edit': D.setEdit(!D.state.edit); break;
            case 'multi': D.setMultiLayer(!D.state.multiLayer); break;
            case 'import-file': closeMenus(); fileInput.click(); break;
            case 'import-menu': toggleMenu('import-menu'); break;
            case 'export-menu': toggleMenu('export-menu'); break;
            case 'export': closeMenus(); exportScope('flat'); break;
            case 'import-url':
                closeMenus();
                urlForm.hidden = !urlForm.hidden;
                if (!urlForm.hidden) urlForm.elements.url.focus();
                break;
            case 'layer-pick':
                if (!layer) break;
                // Clicking a name makes it the layer new drawings go to; clicking the active one hides it.
                if (layer.hidden) { D.setLayerHidden(layer.id, false); D.setActiveLayer(layer.id); }
                else if (layer.id === D.state.activeLayerId) D.setLayerHidden(layer.id, true);
                else D.setActiveLayer(layer.id);
                break;
            case 'layer-zoom': if (layer) D.zoomToLayer(layer.id); break;
            case 'layer-iterate':
                if (!layer) break;
                if (D.state.iterator.layerId === layer.id) D.iteratorStop();
                else D.iteratorStart(layer.id);
                break;
            case 'layer-delete': if (layer) D.removeLayer(layer.id); break;
            case 'iter-prev': D.iteratorStep(-1); break;
            case 'iter-next': D.iteratorStep(1); break;
            case 'iter-zoom': D.iteratorSet(D.state.iterator.index); break;
            case 'iter-delete': D.iteratorDelete(); break;
            default: break;
        }
    });
    section.addEventListener('input', (event) => {
        const target = event.target;
        if (target.dataset.action === 'layer-width') {
            const layer = layerOf(target);
            if (!layer) return;
            hold = true; // the row is rebuilt on release, not under the thumb
            D.setLayerStrokeWidth(layer.id, target.value);
            hold = false;
        } else if (target.dataset.action === 'opacity') {
            find('[data-action="opacity"]').previousElementSibling.textContent = Math.round(target.value) + ' %';
        }
    });
    section.addEventListener('change', (event) => {
        const target = event.target;
        const action = target.dataset.action;
        const layer = layerOf(target);
        switch (action) {
            case 'visible': D.setVisible(target.checked); break;
            case 'opacity': D.setOpacity(Number(target.value) / 100); break;
            case 'layer-show': if (layer) D.setLayerHidden(layer.id, !target.checked); break;
            case 'layer-rename': if (layer) D.renameLayer(layer.id, target.value); break;
            case 'layer-fill': if (layer) D.setLayerColor(layer.id, 'fillColor', target.value); break;
            case 'layer-stroke': if (layer) D.setLayerColor(layer.id, 'strokeColor', target.value); break;
            case 'layer-width': if (layer) D.setLayerStrokeWidth(layer.id, target.value); break;
            case 'iter-index': D.iteratorSet(Number(target.value) - 1); break;
            case 'iter-filter': D.iteratorSetFilter(target.value || null); break;
            case 'iter-sort': {
                const [key, dir] = target.value.split(':');
                D.iteratorSetSort(key || null, dir === 'asc');
                break;
            }
            case 'iter-zoom-level': D.iteratorSetZoom(target.value === '' ? null : Number(target.value)); break;
            default: break;
        }
    });
    urlForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const url = urlForm.elements.url.value.trim();
        const keep = urlForm.elements.keep.checked;
        if (!url) return;
        setStatus(fmt('loading', { name: F.nameFromUrl(url) }), '');
        try {
            const n = await D.importUrl(url, keep);
            setStatus(fmt('imported', { n, name: F.nameFromUrl(url) }), 'ok');
            urlForm.hidden = true;
            urlForm.reset();
        } catch (error) {
            const why = String(error && error.message ? error.message : error);
            setStatus(fmt('failed', { why }), 'error');
            UI.toast(fmt('failed', { why }), 'error');
        }
    });
    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        fileInput.value = '';
        importFile(file);
    });
    section.addEventListener('toggle', () => {
        if (section.open) start();
    });
    document.addEventListener('click', (event) => {
        if (!section.contains(event.target)) closeMenus();
    });
    D.subscribe((reason) => {
        if (reason === 'link-iterator' && !section.open) {
            // A link that starts the iterator opens the fold it lives in.
            section.open = true;
        }
        if (hold) return;
        render();
    });

    function translate() {
        UI.labels(section, t);
        render();
    }
    function sync() {
        render();
        if (section.open && !D.isReady() && !D.state.pending) start();
    }
    translate();
    return { sync, translate, start };
};
