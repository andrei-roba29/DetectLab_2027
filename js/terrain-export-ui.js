/* The Download and Snapshot fold of the terrain sheet: Snapshot (download or
 * clipboard), Elevation DEM, the Layers panel (every layer and data source
 * DetectLab can draw, as files), and the export settings they share.
 *
 * The engine is js/terrain-export.js; this file is the controls and their
 * state only. Same shape as js/visualization-modes.js: the sheet hands over an
 * empty <details> and gets { sync, translate } back. */
window.initTerrainExport = function (section) {
    'use strict';
    const engine = window.DetectLabTerrainExport;
    const viewer = window.DetectLabMap3D;
    const paths = {
        camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
        copy: 'M9 9h11v11H9zM5 15V4h11',
        download: 'M12 3v12m-5-5 5 5 5-5M4 20h16',
        chevron: 'M6 9l6 6 6-6',
        close: 'M6 6l12 12M18 6 6 18',
        flat: 'M3 20h18M6 17l6-10 6 10z',
        north: 'M12 3l5 17-5-4-5 4z',
        layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
        refresh: 'M4 12a8 8 0 0 1 14-5M20 12a8 8 0 0 1-14 5M18 3v4h-4M6 21v-4h4'
    };
    const icon = key =>
        `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
    const strings = {
        title: ['Download and Snapshot', 'Descărcare și instantaneu'],
        snapshot: ['Snapshot', 'Instantaneu'],
        snapDownload: ['Download snapshot', 'Descarcă instantaneul'],
        snapClipboard: ['Copy snapshot to clipboard', 'Copiază instantaneul în clipboard'],
        snapMenu: ['Snapshot action', 'Acțiune pentru instantaneu'],
        snapTitle: ['Download a snapshot of the current view', 'Descarcă o captură a vederii curente'],
        copyTitle: ['Copy a snapshot of the current view to the clipboard', 'Copiază în clipboard o captură a vederii curente'],
        dem: ['Elevation DEM', 'Elevație DEM'],
        demTitle: ['Export the elevation of the current view as a float32 GeoTIFF (.tif)', 'Exportă elevația vederii curente ca GeoTIFF float32 (.tif)'],
        exporting: ['Exporting…', 'Se exportă…'],
        cancel: ['Cancel', 'Anulează'],
        flatten: ['Make the view flat', 'Aplatizează vederea'],
        toNorth: ['Turn the map to north', 'Întoarce harta spre nord'],
        settings: ['Export settings', 'Setări de export'],
        maxRes: ['Max download resolution (px)', 'Rezoluție maximă la descărcare (px)'],
        crs: ['Output CRS', 'CRS de ieșire'],
        crs3857: ['Web Mercator (EPSG:3857)', 'Web Mercator (EPSG:3857)'],
        crs4326: ['WGS 84 (EPSG:4326)', 'WGS 84 (EPSG:4326)'],
        crsUtm: ['UTM zone of the view', 'Zona UTM a vederii'],
        savedSnap: ['Saved {name}.jpg', 'S-a salvat {name}.jpg'],
        savedGeo: ['Saved {name}.jpg + {name}.jgw + {name}.prj ({crs})', 'S-au salvat {name}.jpg + {name}.jgw + {name}.prj ({crs})'],
        savedDem: ['Saved {name}.tif — {w}×{h} px, {crs}', 'S-a salvat {name}.tif — {w}×{h} px, {crs}'],
        copied: ['Snapshot copied to the clipboard.', 'Instantaneul a fost copiat în clipboard.'],
        noWorld: ['No world file: a tilted view is not a flat map.', 'Fără fișier world: o vedere înclinată nu este o hartă plană.'],
        tilted: ['Tilt the 3D view flat to export the elevation of the view.', 'Aplatizați vederea 3D pentru a exporta elevația vederii.'],
        turned: ['Turn the map back to north to export the elevation of the view.', 'Întoarceți harta spre nord pentru a exporta elevația vederii.'],
        noMap: ['There is no map to capture yet.', 'Nu există încă o hartă de capturat.'],
        noDem: [
            'The elevation source cannot be exported (only Terrarium and Terrain-RGB tile pyramids can).',
            'Sursa de elevație nu poate fi exportată (doar piramidele de tile-uri Terrarium și Terrain-RGB pot).'
        ],
        copyFailed: ['Copy failed: the browser refused the clipboard write.', 'Copiere eșuată: browserul a refuzat scrierea în clipboard.'],
        failed: ['Export failed: {why}', 'Export eșuat: {why}'],
        limited: [
            'Exported below the maximum resolution: the source has no deeper data over this area.',
            'Export sub rezoluția maximă: sursa nu are date mai detaliate în această zonă.'
        ],
        filled: ['{n} tile(s) stood in for missing data at this zoom.', '{n} tile-uri au înlocuit date lipsă la acest zoom.'],
        nodata: ['{n} tile(s) have no data over this area.', '{n} tile-uri nu au date în această zonă.'],
        clamped: ['The view reaches past the edge of the world: the export was trimmed to it.', 'Vederea depășește marginea lumii: exportul a fost trunchiat.'],
        cancelled: ['Export cancelled.', 'Export anulat.'],
        approx: [
            'Georeferencing is approximate: up to {px} px off at the corners in EPSG:{epsg}. Use EPSG:3857 or a smaller view.',
            'Georeferențiere aproximativă: până la {px} px deplasare la colțuri în EPSG:{epsg}. Folosiți EPSG:3857 sau o vedere mai mică.'
        ],
        noteImages: [
            '{n} image(s) from {host} could not be included: the server does not allow cross-origin reads.',
            '{n} imagini din {host} nu au putut fi incluse: serverul nu permite citirea cross-origin.'
        ],
        noteCanvas: [
            '{n} canvas tile(s) could not be included: they were drawn from a server that does not allow cross-origin reads.',
            '{n} tile-uri canvas nu au putut fi incluse: au fost desenate de pe un server care nu permite citirea cross-origin.'
        ],
        noteLoading: ['Some tiles were still loading when the picture was taken.', 'Unele tile-uri se încărcau încă atunci când a fost făcută captura.'],
        layers: ['Layers…', 'Straturi…'],
        layersTitle: ['Export any layer or data source over the current view', 'Exportă orice strat sau sursă de date peste vederea curentă'],
        onMap: ['On the map', 'Pe hartă'],
        offMap: ['Not on the map', 'Nu sunt pe hartă'],
        elevationGroup: ['Elevation', 'Elevație'],
        filter: ['Filter layers', 'Filtrează straturile'],
        refresh: ['Refresh the list', 'Reîmprospătează lista'],
        selectAll: ['Select all', 'Selectează tot'],
        clearSelection: ['Clear', 'Șterge'],
        downloadSelected: ['Download selected ({n})', 'Descarcă selecția ({n})'],
        noneSelected: ['Select at least one layer to export.', 'Selectați cel puțin un strat pentru export.'],
        noLayers: ['No layers were found.', 'Nu a fost găsit niciun strat.'],
        noMatches: ['No layer matches the filter.', 'Niciun strat nu corespunde filtrului.'],
        noPath: ['{n} layer(s) have no export path.', '{n} straturi nu au cale de export.'],
        imageFormat: ['Layer image format', 'Formatul imaginilor de strat'],
        formatPng: ['PNG (keeps transparency)', 'PNG (păstrează transparența)'],
        formatJpeg: ['JPEG (smaller, white background)', 'JPEG (mai mic, fundal alb)'],
        savedZip: ['Saved {name} — {n} file(s)', 'S-a salvat {name} — {n} fișiere'],
        savedFile: ['Saved {name}', 'S-a salvat {name}'],
        nothingSaved: ['Nothing was saved: every selected layer failed.', 'Nu s-a salvat nimic: toate straturile selectate au eșuat.'],
        layerFailed: ['{title}: {why}', '{title}: {why}'],
        layerNote: ['{title}: {text}', '{title}: {text}'],
        outsideTiles: ['{n} tile(s) lie outside the coverage of this layer.', '{n} tile-uri sunt în afara acoperirii acestui strat.'],
        clipped: ['{n} feature(s) outside the view were left out.', '{n} entități din afara vederii au fost lăsate pe dinafară.'],
        capped: ['The service returns at most {n} features per request: the file may be incomplete. Zoom in for the rest.', 'Serviciul returnează cel mult {n} entități per cerere: fișierul poate fi incomplet. Apropiați-vă pentru restul.'],
        footprint: ['The picture is turned: its footprint is in the GeoJSON file.', 'Imaginea este rotită: amprenta sa se află în fișierul GeoJSON.'],
        kind_raster: ['raster', 'raster'],
        kind_vector: ['vector', 'vector'],
        kind_image: ['picture', 'imagine'],
        kind_frame: ['video frame', 'cadru video'],
        kind_dem: ['elevation', 'elevație'],
        why_module: ['Built by its module: switch it on in the map to export it.', 'Construit de modulul său: activați-l pe hartă pentru a-l exporta.'],
        why_product: ['One product per request: switch it on in the map to export it.', 'Un produs per cerere: activați-l pe hartă pentru a-l exporta.'],
        why_url: ['No tile URL is configured for this layer.', 'Nu este configurat niciun URL de tile-uri pentru acest strat.'],
        why_key: ['An API key is needed for this source.', 'Această sursă necesită o cheie API.'],
        why_lerc: ['The LERC decoder is not loaded.', 'Decodorul LERC nu este încărcat.'],
        why_encoding: ['This elevation encoding cannot be read.', 'Această codare a elevației nu poate fi citită.'],
        why_kind: ['No export path for this kind of layer.', 'Nu există cale de export pentru acest tip de strat.'],
        why_unsupported: ['Not exportable: {detail}', 'Nu se poate exporta: {detail}'],
        why_loading: ['Still loading…', 'Încă se încarcă…'],
        why_off: ['Switched off.', 'Dezactivat.'],
        why_unknown: ['No export path.', 'Fără cale de export.']
    };
    const t = key => strings[key][window._currentLang?.() === 'ro' ? 1 : 0];
    const fmt = (key, params) => t(key).replace(/\{(\w+)\}/g, (_, name) => (params && params[name] != null ? params[name] : ''));
    const store = {
        get(key, fallback) {
            try {
                const value = localStorage.getItem('dl.export.' + key);
                return value == null ? fallback : value;
            } catch {
                return fallback;
            }
        },
        set(key, value) {
            try { localStorage.setItem('dl.export.' + key, value); } catch { /* private browsing */ }
        }
    };
    const phone = () => !!window.matchMedia?.('(max-width: 720px)').matches;
    const clampResolution = value => Math.max(256, Math.min(8192, Math.round(value) || 4096));
    const CRS = ['3857', '4326', 'utm'];
    let snapshotAction = store.get('snapshot', 'download') === 'clipboard' ? 'clipboard' : 'download';
    let maxResolution = clampResolution(parseInt(store.get('max', phone() ? 2048 : 4096), 10));
    let crs = CRS.includes(store.get('crs', '3857')) ? store.get('crs', '3857') : '3857';
    let imageFormat = store.get('imageFormat', 'png') === 'jpeg' ? 'jpeg' : 'png';
    let catalog = null;        // the last engine.layerCatalog() result
    let selected = new Set();  // the keys ticked in the layers panel
    let filter = '';
    let messages = [];
    let busy = false;      // a snapshot is being taken
    let job = null;        // the elevation export in flight: { controller, canCancel }
    let blocked = null;    // why the last DEM export could not start: 'tilted' | 'turned'

    section.innerHTML = `
        <summary><span data-export-label="title"></span>
            <button type="button" class="ts-snap" data-action="snap"></button>
        </summary>
        <div class="ts-row ts-export-row">
            <div class="ts-split">
                <button type="button" class="ts-split-main" data-action="snapshot"></button>
                <button type="button" class="ts-split-arrow" data-action="snapshot-menu" aria-haspopup="menu" aria-expanded="false">${icon('chevron')}</button>
                <div class="ts-menu" role="menu" hidden>
                    <button type="button" role="menuitemradio" data-snap="download">${icon('camera')}<span data-export-label="snapDownload"></span></button>
                    <button type="button" role="menuitemradio" data-snap="clipboard">${icon('copy')}<span data-export-label="snapClipboard"></span></button>
                </div>
            </div>
            <button type="button" class="ts-dem" data-action="dem">${icon('download')}<span data-export-label="dem"></span></button>
        </div>
        <div class="ts-row ts-export-row">
            <button type="button" class="ts-layers-button" data-action="layers" aria-expanded="false" aria-controls="tsLayersPanel">${icon('layers')}<span data-export-label="layers"></span></button>
        </div>
        <div class="ts-layers" id="tsLayersPanel" hidden>
            <div class="ts-layers-bar">
                <input type="search" class="ts-layers-filter" autocomplete="off">
                <button type="button" data-action="layers-refresh" data-export-title="refresh">${icon('refresh')}</button>
            </div>
            <div class="ts-layers-list"></div>
            <div class="ts-row ts-layers-foot">
                <button type="button" data-action="layers-all" data-export-label="selectAll"></button>
                <button type="button" data-action="layers-none" data-export-label="clearSelection"></button>
                <button type="button" class="ts-layers-go" data-action="layers-download"></button>
            </div>
        </div>
        <div class="ts-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" hidden><div></div></div>
        <div class="ts-row ts-export-busy" hidden>
            <span data-export-label="exporting"></span>
            <button type="button" data-action="cancel">${icon('close')}<span data-export-label="cancel"></span></button>
        </div>
        <div class="ts-row ts-export-tilt" hidden>${button('flatten', '')}</div>
        <div class="ts-export-status" role="status" aria-live="polite"></div>
        <details class="vm-sub ts-export-settings"><summary data-export-label="settings"></summary>
            <label class="vm-setting"><span data-export-label="maxRes"></span>
                <input type="number" min="256" max="8192" step="256" inputmode="numeric"></label>
            <label class="vm-setting"><span data-export-label="crs"></span>
                <select class="ts-export-crs">
                    <option value="3857" data-export-label="crs3857"></option>
                    <option value="4326" data-export-label="crs4326"></option>
                    <option value="utm" data-export-label="crsUtm"></option>
                </select></label>
            <label class="vm-setting"><span data-export-label="imageFormat"></span>
                <select class="ts-export-format">
                    <option value="png" data-export-label="formatPng"></option>
                    <option value="jpeg" data-export-label="formatJpeg"></option>
                </select></label>
        </details>`;
    function button(action, content) {
        return `<button type="button" data-action="${action}">${content}</button>`;
    }
    const find = selector => section.querySelector(selector);
    const action = name => find(`[data-action="${name}"]`);
    const menu = find('.ts-menu');
    const statusEl = find('.ts-export-status');
    const bar = find('.ts-progress');
    const maxInput = find('input[type=number]');
    const crsSelect = find('select.ts-export-crs');
    const formatSelect = find('select.ts-export-format');
    const panel = find('.ts-layers');
    const listEl = find('.ts-layers-list');
    const filterInput = find('.ts-layers-filter');
    const in3D = () => !!viewer?.isOpen();
    const hasMap = () => in3D() || !!window._dlMap;

    function render() {
        statusEl.replaceChildren(
            ...messages.map(message => {
                const line = document.createElement('div');
                line.className = 'ts-' + message.tone;
                line.textContent = fmt(message.key, message.params);
                return line;
            })
        );
    }
    function say(key, params, tone) {
        messages.push({ key, params, tone: tone || 'ok' });
        render();
    }
    function note(item) {
        if (item.kind === 'images') say('noteImages', { n: item.count, host: item.host }, 'warn');
        else if (item.kind === 'canvas') say('noteCanvas', { n: item.count }, 'warn');
        else say('noteLoading', null, 'warn');
    }
    function sayApproximate(georef) {
        if (georef.maxResidualPx > engine.RESIDUAL_WARNING_PX) {
            say('approx', { px: georef.maxResidualPx.toFixed(1), epsg: georef.epsg }, 'warn');
        }
    }
    function progress(fraction) {
        bar.hidden = fraction == null;
        if (fraction != null) {
            find('.ts-progress > div').style.width = Math.round(fraction * 100) + '%';
            bar.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
        }
    }
    function closeMenu(focus) {
        if (menu.hidden) return;
        menu.hidden = true;
        action('snapshot-menu').setAttribute('aria-expanded', 'false');
        if (focus) action('snapshot-menu').focus({ preventScroll: true });
    }
    function labelButton(el, title) {
        el.title = title;
        el.setAttribute('aria-label', title);
    }

    /* ── Snapshot ─────────────────────────────────────────────────────────
     * One button for both actions: it runs the remembered one, the arrow
     * picks between saving to disk and copying to the clipboard (and runs
     * the pick). The fold's camera icon follows it. */
    async function snapshot(mode) {
        if (busy || job) return;
        if (!engine) return say('failed', { why: 'engine missing' }, 'error');
        if (!hasMap()) return say('noMap', null, 'error');
        messages = [];
        render();
        busy = true;
        sync();
        const name = engine.defaultExportName() + '_snapshot';
        const meta = shot => ({
            url: location.href,
            description: 'DetectLab view: ' + location.href,
            software: 'DetectLab',
            copyright: shot.credits ? 'Map data: ' + shot.credits : 'Map data: see the sources of the linked view.'
        });
        try {
            if (mode === 'clipboard') {
                /* The clipboard write has to start inside the click (Safari
                 * refuses one that comes after an await), so the picture is
                 * handed over as a promise the browser waits for. */
                let shot = null;
                const picture = (async () => {
                    shot = await engine.captureView();
                    return engine.embedImageMetadata(await engine.canvasToBlob(shot.canvas, 'image/png'), meta(shot));
                })();
                await engine.copyToClipboard(picture, location.href);
                say('copied');
                shot?.notes.forEach(note);
            } else {
                const shot = await engine.captureView();
                const blob = await engine.embedImageMetadata(await engine.canvasToBlob(shot.canvas, 'image/jpeg', 0.92), meta(shot));
                engine.saveBlob(blob, name + '.jpg');
                if (shot.mercAffine) {
                    /* A world file for the picture: its pixels are the map's
                     * own Web Mercator grid, at the picture's own pixel size,
                     * turned with the view when the map is. */
                    const georef = engine.georefFromMercatorAffine(shot.mercAffine, shot.width, shot.height, engine.parseCrsSetting(crs));
                    engine.saveBlob(new Blob([engine.worldFileFor(georef)], { type: 'text/plain' }), name + '.jgw');
                    const wkt = engine.crsWkt(georef.epsg);
                    if (wkt) engine.saveBlob(new Blob([wkt], { type: 'text/plain' }), name + '.prj');
                    say('savedGeo', { name, crs: engine.crsLabel(georef.epsg) });
                    sayApproximate(georef);
                } else {
                    say('savedSnap', { name });
                    say('noWorld', null, 'warn');
                }
                shot.notes.forEach(note);
            }
        } catch (error) {
            console.error('[export] snapshot failed:', error);
            if (mode === 'clipboard') say('copyFailed', null, 'error');
            else say('failed', { why: (error && error.message) || String(error) }, 'error');
        } finally {
            busy = false;
            sync();
        }
    }

    /* ── Elevation DEM ──────────────────────────────────────────────────── */
    async function elevation() {
        if (busy || job) return;
        if (!engine) return say('failed', { why: 'engine missing' }, 'error');
        const source = engine.demSource();
        if (!source) return say('noDem', null, 'error');
        const view = engine.viewFootprint();
        messages = [];
        render();
        if (!view) return say('noMap', null, 'error');
        if (view.tilted) {
            /* A tilted or turned view's footprint is not a rectangle on the
             * ground: there is no honest bbox to export until it is flat. */
            blocked = view.reason === 'bearing' ? 'turned' : 'tilted';
            say(blocked, null, 'error');
            sync();
            return;
        }
        blocked = null;
        const size = engine.exportOutputSize(view.width, view.height, maxResolution);
        const controller = new AbortController();
        job = { controller, canCancel: false };
        progress(0);
        sync();
        /* Most exports finish in well under a second; a Cancel that flashes in
         * and out is noise, so it only appears once one has run for a while. */
        const cancelTimer = setTimeout(() => {
            if (!job) return;
            job.canCancel = true;
            sync();
        }, 1500);
        try {
            const result = await engine.exportElevation({
                source, bbox: view.bbox, size, signal: controller.signal, onProgress: progress
            });
            const mercator = engine.toMercatorBbox({
                west: result.bbox[0], south: result.bbox[1], east: result.bbox[2], north: result.bbox[3]
            });
            const georef = engine.georefForMercatorGrid(mercator, result.width, result.height, engine.parseCrsSetting(crs));
            const name = engine.defaultExportName() + '_dem';
            const blob = new Blob([engine.encodeFloat32GeoTiff(result.data, result.width, result.height, georef, {
                description: 'DetectLab elevation export: ' + location.href,
                software: 'DetectLab',
                copyright: source.attribution
            })], { type: 'image/tiff' });
            engine.saveBlob(blob, name + '.tif');
            say('savedDem', { name, w: result.width, h: result.height, crs: engine.crsLabel(georef.epsg) });
            if (view.clamped) say('clamped', null, 'warn');
            if (result.resolutionLimited) say('limited', null, 'warn');
            if (result.filled) say('filled', { n: result.filled }, 'warn');
            if (result.missing) say('nodata', { n: result.missing }, 'warn');
            sayApproximate(georef);
        } catch (error) {
            if (error && error.name === 'AbortError') say('cancelled', null, 'warn');
            else {
                console.error('[export] elevation export failed:', error);
                say('failed', { why: (error && error.message) || String(error) }, 'error');
            }
        } finally {
            clearTimeout(cancelTimer);
            job = null;
            progress(null);
            sync();
        }
    }

    /* ── Layers ───────────────────────────────────────────────────────────
     * The list is the engine's catalogue, rebuilt from the live map and the
     * registries every time it is opened or refreshed: a layer added to
     * DetectLab is in the list with no change here. */
    const exportable = entry => entry.route !== 'none';
    const visibleEntries = () => {
        if (!catalog) return [];
        const needle = filter.trim().toLowerCase();
        return catalog.entries.filter(entry =>
            !needle || entry.title.toLowerCase().includes(needle) || entry.key.toLowerCase().includes(needle));
    };
    function whyOf(entry) {
        const key = 'why_' + (entry.reason || 'unknown');
        return strings[key] ? fmt(key, { detail: entry.detail }) : fmt('why_unknown');
    }
    function collectLayers() {
        if (!engine || !engine.layerCatalog) return;
        catalog = engine.layerCatalog();
        const present = new Set(catalog.entries.map(entry => entry.key));
        selected = new Set([...selected].filter(key => present.has(key)));
    }
    function renderLayers() {
        const fragment = document.createDocumentFragment();
        if (!catalog || !catalog.entries.length) {
            const empty = document.createElement('div');
            empty.className = 'ts-layers-empty';
            empty.textContent = t('noLayers');
            fragment.append(empty);
        } else {
            const shown = visibleEntries();
            const problems = engine.coverageProblems ? engine.coverageProblems(catalog) : [];
            if (problems.length) {
                const line = document.createElement('div');
                line.className = 'ts-layers-problem';
                line.textContent = fmt('noPath', { n: problems.length });
                fragment.append(line);
            }
            if (!shown.length) {
                const empty = document.createElement('div');
                empty.className = 'ts-layers-empty';
                empty.textContent = t('noMatches');
                fragment.append(empty);
            }
            [['map', 'onMap'], ['off', 'offMap'], ['elevation', 'elevationGroup']].forEach(([branch, label]) => {
                const entries = shown.filter(entry => entry.branch === branch);
                if (!entries.length) return;
                /* Off the map: by panel group, then by name. On the map: the
                 * order they are drawn in. */
                if (branch === 'off') entries.sort((a, b) =>
                    (a.groupTitle || '').localeCompare(b.groupTitle || '') || a.title.localeCompare(b.title));
                const group = document.createElement('fieldset');
                group.className = 'ts-layers-group';
                const legend = document.createElement('legend');
                legend.textContent = `${t(label)} (${entries.length})`;
                group.append(legend);
                let heading = null;
                entries.forEach(entry => {
                    if (branch === 'off' && entry.groupTitle && entry.groupTitle !== heading) {
                        heading = entry.groupTitle;
                        const sub = document.createElement('div');
                        sub.className = 'ts-layers-sub';
                        sub.textContent = heading;
                        group.append(sub);
                    }
                    const row = document.createElement('label');
                    row.className = 'ts-layer' + (exportable(entry) ? '' : ' is-off');
                    const box = document.createElement('input');
                    box.type = 'checkbox';
                    box.dataset.key = entry.key;
                    box.disabled = !exportable(entry);
                    box.checked = selected.has(entry.key);
                    box.onchange = () => {
                        if (box.checked) selected.add(entry.key);
                        else selected.delete(entry.key);
                        sync();
                    };
                    const text = document.createElement('span');
                    text.className = 'ts-layer-title';
                    text.textContent = entry.title;
                    if (!exportable(entry)) {
                        const why = document.createElement('small');
                        why.className = 'ts-layer-why';
                        why.textContent = whyOf(entry);
                        text.append(why);
                    }
                    row.append(box, text);
                    if (entry.format) {
                        const kind = document.createElement('span');
                        kind.className = 'ts-layer-kind';
                        kind.textContent = t('kind_' + entry.format);
                        row.append(kind);
                    }
                    group.append(row);
                });
                fragment.append(group);
            });
        }
        listEl.replaceChildren(fragment);
    }
    function toggleLayers(open) {
        const show = open == null ? panel.hidden : open;
        if (show && !catalog) collectLayers();
        panel.hidden = !show;
        if (show) renderLayers();
        sync();
    }
    /** Two layers can share a name: the second file gets a number. */
    function uniqueStem(stem, used) {
        let name = stem;
        for (let n = 2; used.has(name); n++) name = `${stem}-${n}`;
        used.add(name);
        return name;
    }
    async function downloadLayers() {
        if (busy || job) return;
        if (!engine) return say('failed', { why: 'engine missing' }, 'error');
        const chosen = (catalog ? catalog.entries : []).filter(entry => selected.has(entry.key) && exportable(entry));
        messages = [];
        render();
        if (!chosen.length) return say('noneSelected', null, 'error');
        const view = engine.viewFootprint();
        if (!view) return say('noMap', null, 'error');
        if (view.tilted) {
            /* A tilted or turned view's footprint is not a rectangle on the
             * ground: there is no honest bbox to export until it is flat. */
            blocked = view.reason === 'bearing' ? 'turned' : 'tilted';
            say(blocked, null, 'error');
            sync();
            return;
        }
        blocked = null;
        const size = engine.exportOutputSize(view.width, view.height, maxResolution);
        const controller = new AbortController();
        job = { controller, canCancel: false };
        progress(0);
        sync();
        const cancelTimer = setTimeout(() => {
            if (!job) return;
            job.canCancel = true;
            sync();
        }, 1500);
        const stamp = engine.defaultExportName();
        const used = new Set();
        const files = [];
        try {
            for (let index = 0; index < chosen.length; index++) {
                const entry = chosen[index];
                try {
                    const result = await engine.exportLayer(entry, {
                        bbox: view.bbox, size, crs,
                        name: uniqueStem(`${stamp}_${engine.slug(entry.title || entry.key)}`, used),
                        imageFormat, signal: controller.signal,
                        maxMosaicPixels: engine.MAX_EXPORT_PIXELS,
                        onProgress: fraction => progress((index + fraction) / chosen.length)
                    });
                    result.files.forEach(file => files.push(file));
                    result.notes.forEach(note => {
                        const text = fmt(note.key, note.params);
                        say(chosen.length > 1 ? 'layerNote' : note.key, { title: entry.title, text, ...note.params }, 'warn');
                    });
                } catch (error) {
                    /* One layer that fails must not cost the others. */
                    if (error && error.name === 'AbortError') throw error;
                    console.warn('[export] layer failed:', entry.key, error);
                    say('layerFailed', { title: entry.title, why: (error && error.message) || String(error) }, 'error');
                }
                progress((index + 1) / chosen.length);
            }
            if (!files.length) say('nothingSaved', null, 'error');
            else if (files.length === 1) {
                engine.saveBlob(files[0].blob, files[0].name);
                say('savedFile', { name: files[0].name });
            } else {
                const name = `${stamp}_layers.zip`;
                engine.saveBlob(await engine.zipStore(files), name);
                say('savedZip', { name, n: files.length });
            }
            if (view.clamped) say('clamped', null, 'warn');
        } catch (error) {
            if (error && error.name === 'AbortError') say('cancelled', null, 'warn');
            else {
                console.error('[export] layers export failed:', error);
                say('failed', { why: (error && error.message) || String(error) }, 'error');
            }
        } finally {
            clearTimeout(cancelTimer);
            job = null;
            progress(null);
            sync();
        }
    }

    function sync() {
        const idle = !busy && !job;
        const available = !!engine && hasMap();
        const clipboard = snapshotAction === 'clipboard';
        action('snapshot').disabled = action('snap').disabled = !idle || !available;
        action('dem').disabled = !idle || !available || !engine.demSource();
        action('snapshot-menu').disabled = !idle || !available;
        const layersButton = action('layers');
        layersButton.disabled = !idle || !available || !engine.layerCatalog;
        layersButton.setAttribute('aria-expanded', String(!panel.hidden));
        labelButton(layersButton, t('layersTitle'));
        const chosen = catalog ? catalog.entries.filter(entry => selected.has(entry.key) && exportable(entry)).length : 0;
        action('layers-download').textContent = fmt('downloadSelected', { n: chosen });
        action('layers-download').disabled = !idle || !chosen;
        action('layers-all').disabled = action('layers-none').disabled = action('layers-refresh').disabled = !idle;
        action('snapshot').innerHTML = icon(clipboard ? 'copy' : 'camera') + `<span>${t('snapshot')}</span>`;
        action('snap').innerHTML = icon(clipboard ? 'copy' : 'camera');
        labelButton(action('snapshot'), clipboard ? t('copyTitle') : t('snapTitle'));
        labelButton(action('snap'), clipboard ? t('copyTitle') : t('snapTitle'));
        labelButton(action('snapshot-menu'), t('snapMenu'));
        labelButton(action('dem'), t('demTitle'));
        labelButton(action('cancel'), t('cancel'));
        const turned = blocked === 'turned';
        action('flatten').innerHTML = icon(turned ? 'north' : 'flat') + `<span>${t(turned ? 'toNorth' : 'flatten')}</span>`;
        labelButton(action('flatten'), t(turned ? 'toNorth' : 'flatten'));
        menu.querySelectorAll('[data-snap]').forEach(item => {
            item.setAttribute('aria-checked', String(item.dataset.snap === snapshotAction));
            item.setAttribute('role', 'menuitemradio');
        });
        find('.ts-export-busy').hidden = !job;
        action('cancel').hidden = !job || !job.canCancel;
        find('.ts-export-tilt').hidden = !blocked;
        if (document.activeElement !== maxInput) maxInput.value = String(maxResolution);
        if (document.activeElement !== crsSelect) crsSelect.value = crs;
        if (document.activeElement !== formatSelect) formatSelect.value = imageFormat;
    }
    function translate() {
        section.querySelectorAll('[data-export-label]').forEach(el => { el.textContent = t(el.dataset.exportLabel); });
        section.querySelectorAll('[data-export-title]').forEach(el => labelButton(el, t(el.dataset.exportTitle)));
        filterInput.placeholder = t('filter');
        filterInput.setAttribute('aria-label', t('filter'));
        /* The catalogue reads its titles in the current language. */
        if (!panel.hidden) {
            collectLayers();
            renderLayers();
        }
        render();
        sync();
    }

    action('snapshot').onclick = () => snapshot(snapshotAction);
    /* The fold's camera: a shortcut for the one action people come back to,
     * not a replacement for the full button below it. */
    action('snap').onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        snapshot(snapshotAction);
    };
    action('snapshot-menu').onclick = event => {
        event.stopPropagation();
        if (!menu.hidden) return closeMenu(true);
        menu.hidden = false;
        action('snapshot-menu').setAttribute('aria-expanded', 'true');
        menu.querySelector(`[data-snap="${snapshotAction}"]`).focus({ preventScroll: true });
    };
    menu.querySelectorAll('[data-snap]').forEach(item => {
        item.onclick = () => {
            snapshotAction = item.dataset.snap;
            store.set('snapshot', snapshotAction);
            closeMenu(true);
            snapshot(snapshotAction);
        };
    });
    section.onkeydown = event => {
        if (event.key !== 'Escape') return;
        if (!menu.hidden) {
            event.stopPropagation();
            closeMenu(true);
        } else if (!panel.hidden) {
            event.stopPropagation();
            toggleLayers(false);
            action('layers').focus({ preventScroll: true });
        }
    };
    document.addEventListener('click', event => {
        if (!menu.hidden && !event.target.closest?.('.ts-split')) closeMenu(false);
    });
    action('dem').onclick = elevation;
    action('layers').onclick = () => toggleLayers();
    action('layers-refresh').onclick = () => {
        collectLayers();
        renderLayers();
        sync();
    };
    action('layers-all').onclick = () => {
        visibleEntries().filter(exportable).forEach(entry => selected.add(entry.key));
        renderLayers();
        sync();
    };
    action('layers-none').onclick = () => {
        selected.clear();
        renderLayers();
        sync();
    };
    action('layers-download').onclick = downloadLayers;
    filterInput.oninput = () => {
        filter = filterInput.value;
        renderLayers();
    };
    action('cancel').onclick = () => job?.controller.abort();
    action('flatten').onclick = () => {
        const turned = blocked === 'turned';
        blocked = null;
        sync();
        try {
            if (turned) window._dlMap?.setBearing?.(0);
            else viewer?.getMap()?.easeTo({ pitch: 0, duration: 400 });
        } catch (error) { console.warn('[export] could not flatten the view:', error); }
        /* Drop the message once the view really is flat (the 3D ease takes a
         * moment), so the next press of the DEM button starts clean. */
        setTimeout(() => {
            if (engine.viewFootprint()?.tilted) return;
            messages = [];
            render();
        }, 700);
    };
    maxInput.onchange = () => {
        maxResolution = clampResolution(Number(maxInput.value));
        maxInput.value = String(maxResolution);
        store.set('max', String(maxResolution));
    };
    crsSelect.onchange = () => {
        if (!CRS.includes(crsSelect.value)) return;
        crs = crsSelect.value;
        store.set('crs', crs);
    };
    formatSelect.onchange = () => {
        imageFormat = formatSelect.value === 'jpeg' ? 'jpeg' : 'png';
        store.set('imageFormat', imageFormat);
    };

    translate();
    return { sync, translate };
};
