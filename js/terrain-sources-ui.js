/* =====================================================================
 * terrain-sources-ui.js — the Sources section of the sheet: Terrain,
 * Basemaps and Overlays, Sources Coverage. The engine is in
 * js/terrain-sources.js; this file owns the sheet, the map layers and
 * what is stored in the browser.
 *
 * The layout follows Iconem's terrain-viewer (MIT). DetectLab has one map
 * and one terrain mesh, so these parts of the reference have no
 * counterpart here and are left out: the split-view grid of basemaps,
 * OSM 3D buildings, the nDSM/comparison source group. See the notes in
 * the fold for the user.
 * ===================================================================== */
/* The tile plan for one map tile against a raster source's native zoom
 * range [nMin, nMax] (tile-zoom terms; urlZ = mapZ + urlOffset, the offset
 * being -1 for 512 px services): which native tiles to draw into the screen
 * tile's canvas and where (fractions of the tile). In range: the tile
 * itself. Above the range: the covering native tile, cropped. Below it: the
 * covering native tiles, stride-sampled so one screen tile never draws more
 * than 16×16 — past that the drawing IS the minified map at that zoom.
 * Pure math; unit-tested in test-raster-zoom-clamp.js. */
function xyzBoundaryPlan(mapZ, x, y, urlOffset, nMin, nMax) {
    const urlZ = mapZ + urlOffset;
    const zN = Math.min(Math.max(urlZ, nMin), nMax);
    if (zN === urlZ) return { z: zN, draws: [{ x, y, dx: 0, dy: 0, dw: 1, dh: 1, sx: 0, sy: 0, sw: 1, sh: 1 }] };
    if (urlZ > zN) {
        const div = Math.pow(2, urlZ - zN);
        const bx = Math.floor(x / div);
        const by = Math.floor(y / div);
        return { z: zN, draws: [{ x: bx, y: by, dx: 0, dy: 0, dw: 1, dh: 1, sx: (x - bx * div) / div, sy: (y - by * div) / div, sw: 1 / div, sh: 1 / div }] };
    }
    const span = Math.pow(2, zN - urlZ);
    const step = Math.pow(2, Math.max(0, zN - urlZ - 4));
    const m = span / step;
    const bx0 = x * span;
    const by0 = y * span;
    const draws = [];
    for (let by = by0; by < by0 + span; by += step) {
        for (let bx = bx0; bx < bx0 + span; bx += step) {
            draws.push({ x: bx, y: by, dx: (bx - bx0) / step / m, dy: (by - by0) / step / m, dw: 1 / m, dh: 1 / m, sx: 0, sy: 0, sw: 1, sh: 1 });
        }
    }
    return { z: zN, draws };
}

window.initTerrainSources = function (section) {
    'use strict';
    const S = window.DetectLabSources;
    if (!S || !section) return { sync() {}, translate() {} };
    const LIB = S.library;
    const sheet = section.closest('#terrainSheet');
    const ro = () => window._currentLang?.() === 'ro';
    const t = (pair) => pair[ro() ? 1 : 0];
    const lang = () => (ro() ? 'ro' : 'en');
    const map = () => window._dlMap;
    const registry = () => window.DetectLabLayers;
    const BM = window.DetectLabBasemaps || null;
    const STORE = 'dl.sources.v1';

    /* ── small DOM helpers ─────────────────────────────────────────────── */
    function h(tag, props, ...kids) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k === 'html') el.innerHTML = v;
            else if (k === 'style') el.style.cssText = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (['checked', 'disabled', 'hidden', 'selected', 'indeterminate', 'open', 'value'].includes(k)) el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const kid of kids.flat()) {
            if (kid == null || kid === false) continue;
            el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
        }
        return el;
    }
    const ICON = {
        info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5',
        pin: 'M9 3h6l-1 7 4 4v2H6v-2l4-4zM12 16v6',
        close: 'M6 6l12 12M18 6 6 18',
        up: 'M6 15l6-6 6 6',
        down: 'M6 9l6 6 6-6',
        trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
        link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
        copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
        help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.5-1.2 1-1.2 1.9M12 16.8v.2'
    };
    const icon = (name) => h('span', { class: 'ts-src-icon', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON[name]}"/></svg>` });
    const iconButton = (name, label, onclick, cls = '') => h('button', { type: 'button', class: 'ts-src-iconbtn ' + cls, title: label, 'aria-label': label, onclick }, icon(name));
    const captions = [];
    const cap = (el, pair) => { captions.push([el, pair]); return el; };
    const labels = [];
    const aria = (el, pair) => { labels.push([el, pair]); el.setAttribute('aria-label', t(pair)); return el; };
    const text = (pair) => cap(h('span', { text: t(pair) }), pair);
    const button = (pair, onclick, cls = '') => h('button', { type: 'button', class: 'ts-src-btn ' + cls, onclick }, text(pair));
    const link = (label, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label });
    const shortUrl = (u) => String(u).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').slice(0, 60);

    /* ── state ─────────────────────────────────────────────────────────── */
    const defaults = () => ({
        terrains: [], rasters: [], terrain: '', visible: {}, globalOpacity: 100,
        base: { key: 'esri' },
        coverage: { on: false, picks: [], outlines: false, join: false, extents: false, width: 2, follow: true, centreOnly: false, filter: '' }
    });
    function load() {
        const state = defaults();
        try {
            const raw = JSON.parse(localStorage.getItem(STORE) || 'null');
            if (!raw || typeof raw !== 'object') return state;
            if (Array.isArray(raw.terrains)) state.terrains = raw.terrains.map((s) => S.normalizeTerrainSource(s)).filter((r) => r.ok).map((r) => r.source);
            if (Array.isArray(raw.rasters)) state.rasters = raw.rasters.map((s) => S.normalizeRasterSource(s)).filter((r) => r.ok).map((r) => r.source);
            if (typeof raw.terrain === 'string') state.terrain = raw.terrain;
            /* Every raster starts hidden (2026-12-21): a saved `visible` used to
             * put a sheet back over the basemap the moment the site opened.
             * The sources themselves, their opacity and their stacking order are
             * kept — only the on/off state is not restored. */
            if (Number.isFinite(raw.globalOpacity)) state.globalOpacity = Math.max(0, Math.min(100, raw.globalOpacity));
            // A copy of the basemap choice (the map itself reads its own key).
            if (raw.base && typeof raw.base.key === 'string') state.base = { key: BM ? BM.normalizeKey(raw.base.key) : raw.base.key };
            /* Coverage outlines are a layer too: its switch starts off, every
             * other coverage setting (the picked sources, the style) is kept. */
            if (raw.coverage && typeof raw.coverage === 'object')
                state.coverage = Object.assign(state.coverage, raw.coverage, { on: false, picks: Array.isArray(raw.coverage.picks) ? raw.coverage.picks.filter((x) => typeof x === 'string') : [] });
        } catch (e) { /* private mode or a damaged entry: start clean */ }
        return state;
    }
    const state = load();
    const coverage = state.coverage;
    const save = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* session only */ } };

    /* ── the engine's environment ──────────────────────────────────────── */
    const env = {
        fetch: (url, init) => fetch(url, init),
        fetchBytes: (url, signal, opts) => {
            const exporter = window.DetectLabTerrainExport;
            if (exporter && typeof exporter.fetchBytes === 'function') return exporter.fetchBytes(url, signal, opts);
            return fetch(url, { signal, mode: 'cors', credentials: 'omit' }).then((res) => {
                if (res.status === 404) return { missing: true };
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return res.arrayBuffer().then((data) => ({ data }));
            });
        },
        mvtDecode: (buffer) => window.FinlandTM35.mvtDecode(buffer)
    };

    /* ── elevation sources ─────────────────────────────────────────────── */
    // What the tile engine reads for the sources of your own.
    window.terrainCustomSources = () => Object.fromEntries(state.terrains.map((s) => ['custom:' + s.id, S.engineSource(s)]));
    const builtinSources = () => {
        const all = window.terrainRasterSources ? window.terrainRasterSources() : {};
        return Object.fromEntries(Object.entries(all).filter(([id]) => !id.startsWith('custom:')));
    };
    const builtinTerrains = () => S.builtinTerrains({ terrainRasterSources: builtinSources });
    // A source of your own is listed under the id the elevation selects use.
    const terrainEntries = () => builtinTerrains().concat(state.terrains.map((s) => Object.assign({}, s, { id: 'custom:' + s.id, custom: true, servedAs: S.SERVED_AS[s.type] || s.type })));
    const shadeSelect = () => document.querySelector('#vm-shade [data-param="source"]');
    const baseSelect = () => document.querySelector('#vm-base [data-param="source"]');
    const baseRange = () => document.querySelector('.vm-mode[data-mode="base"] input[type=range]');
    const leafBounds = (b) => L.latLngBounds([[b[1], b[0]], [b[3], b[2]]]);
    const viewBbox = () => { const m = map(); if (!m) return null; const b = m.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; };
    const viewCentre = () => { const m = map(); if (!m) return null; const c = m.getCenter(); return [c.lng, c.lat]; };
    const centreLat = () => { const c = viewCentre(); return c ? c[1] : 0; };

    function selectTerrain(id, fly = true) {
        const select = shadeSelect();
        if (select) {
            if (!Array.from(select.options).some((o) => o.value === id)) {
                setStatus(t(['That source is not in the elevation list.', 'Această sursă nu este în lista de elevație.']));
                return false;
            }
            if (select.value !== id) {
                select.value = id;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        state.terrain = id;
        save();
        const entry = terrainEntries().find((e) => e.id === id);
        if (fly && entry && entry.bounds && map() && !map().getBounds().intersects(leafBounds(entry.bounds))) map().fitBounds(leafBounds(entry.bounds));
        renderTerrain();
        renderInfo();
        if (coverage.on && coverage.extents) refreshCoverage();
        return true;
    }
    const currentTerrain = () => {
        const select = shadeSelect();
        const id = select ? select.value : state.terrain;
        return terrainEntries().find((e) => e.id === id) || null;
    };

    /* ── basemaps ──────────────────────────────────────────────────────── */
    /* The default basemaps are the terrain viewer's own (js/basemap-sources.js),
     * in its order and with its settings. One key names the basemap on the
     * map, in the Raster Basemap fold and in 3D: the sheet, the fold and the
     * 2D layers all read and write it through window.getArcgisBasemap() /
     * window.setArcgisBasemap(). */
    /* The rows that carry a source record (the viewer's (i)): not Historical
     * Imagery, OpenStreetMap or None. */
    const INFO_ROWS = ['google', 'bing', 'esri', 'googlesat'];
    function currentBase() {
        // The fold's own list is the only place that knows "local".
        if (baseSelect() && baseSelect().value === 'local') return 'local';
        return window.getArcgisBasemap?.() || BM?.DEFAULT || 'esri';
    }
    const customBasemapOn = () => state.rasters.some((r) => r.role === 'basemap' && state.visible[r.id]);
    const foldValueOf = (key) => (key === 'local' || !BM ? key : BM.foldValue(key));
    // A raster basemap of your own replaces the default one while it is on: the
    // Visualization fold is set to "none" for as long as it is, and put back to
    // what it had when the raster is switched off again.
    let hiddenBase = '';
    function showInFold(key) {
        const select = baseSelect();
        const shown = foldValueOf(key);
        if (!select) return;
        // Under a raster basemap of your own the fold stays on "none": another
        // default basemap is only remembered, to come back with the raster off.
        if (customBasemapOn()) { if (shown !== 'none') hiddenBase = shown; return; }
        if (select.value === shown || !Array.from(select.options).some((o) => o.value === shown)) return;
        select.value = shown;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function setBase(value) {
        // "Historical Imagery" is one row: it means the dated source picked last.
        const key = value === 'historical' && BM ? BM.lastHistorical() : value;
        state.base = { key };
        save();
        if (key !== 'local') window.setArcgisBasemap?.(key);
        hiddenBase = '';                    /* a choice made now supersedes the remembered one */
        showInFold(key);
        renderBasemaps();
        renderInfo();
        scheduleDates();
    }
    function applyBaseVisibility() {
        const select = baseSelect();
        if (!select) return;
        const set = (value) => {
            if (select.value === value || !Array.from(select.options).some((o) => o.value === value)) return;
            select.value = value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        };
        if (customBasemapOn()) {
            if (select.value !== 'none') { hiddenBase = select.value; set('none'); }
            return;
        }
        const wanted = hiddenBase || foldValueOf(currentBase());
        hiddenBase = '';
        set(wanted);
    }
    function basemapEntry(key) {
        const def = BM && BM.source(key);
        if (!def) return null;
        const zoom = def.maxzoom;
        return {
            id: 'base.' + def.key, name: t(def.name), kindLabel: t(['Basemap', 'Hartă de bază']), description: t(def.description),
            provider: def.provider || def.attribution || '', attribution: def.attribution || '', attributionNote: def.attributionNote ? t(def.attributionNote) : '',
            licenseName: def.licenseName || '', licenseUrl: def.licenseUrl || '',
            resolution: S.gsdText(S.sourceGsd({ maxzoom: zoom, tileSize: def.tileSize || 256 }, centreLat())),
            infoUrl: def.infoUrl || '', url: def.url || '', type: 'xyz', tileSize: def.tileSize || 256,
            maxzoom: zoom, gdal: false,
            // The dated sources have no {z}/{x}/{y} address to print: they bring their own rows.
            tileRows: def.tileRows || (def.url ? [{ label: 'Tile URL', value: def.url }] : [])
        };
    }

    /* ── what the map centre was captured on (Bing, Esri) ─────────────── */
    const capture = { bing: { at: '', label: '' }, esri: { at: '', label: '', loading: false } };
    let datesTimer = 0;
    const centreAt = () => { const c = viewCentre(), m = map(); return c && m ? { lat: c[1], lng: c[0], zoom: Math.round(m.getZoom()) } : null; };
    function centreKey() {
        const at = centreAt();
        if (!at) return '';
        // A quarter-tile grid: a small pan asks nothing (the viewer's quantizeLocation).
        const step = 360 / Math.pow(2, at.zoom) / 4;
        return [Math.round(at.lat / step) * step, Math.round(at.lng / step) * step, at.zoom].map((v) => v.toFixed(6)).join(',');
    }
    /* Esri's date is resolved on its own only while the Wayback walk is warm
     * anyway: the basemap is Esri and the historical source is Wayback (the
     * viewer's "timeline's Wayback pill on"). Otherwise the "?" resolves it
     * once, for the centre at the click; map moves do not refetch it. */
    const esriAuto = () => !!BM && currentBase() === 'esri' && BM.lastHistorical() === 'wayback';
    function refreshCaptureDates() {
        if (!BM || !basemapFoldOpen()) return;
        const at = centreAt();
        const key = centreKey();
        if (!at || !key) return;
        if (capture.bing.at !== key) {
            capture.bing.at = key;
            BM.bing.captureDate(at.lat, at.lng, at.zoom).then((result) => {
                if (capture.bing.at !== key) return;
                const label = (result && result.label) || '';
                if (capture.bing.label !== label) { capture.bing.label = label; renderBasemaps(); }
            });
        }
        if (esriAuto() && capture.esri.at !== key && !capture.esri.loading) {
            capture.esri = { at: key, label: '', loading: true };
            BM.esri.captureDate(at.lat, at.lng, at.zoom).then((result) => {
                if (capture.esri.at !== key) return;
                capture.esri = { at: key, label: (result && result.label) || '', loading: false };
                renderBasemaps();
            }, () => {
                if (capture.esri.at !== key) return;
                capture.esri = { at: key, label: '', loading: false };
                renderBasemaps();
            });
        }
    }
    function resolveEsriDate() {
        const at = centreAt();
        const key = centreKey();
        if (!BM || !at || capture.esri.loading) return;
        capture.esri = { at: key, label: capture.esri.label, loading: true };
        renderBasemaps();
        const done = (label) => { capture.esri = { at: key, label, loading: false }; renderBasemaps(); };
        BM.esri.captureDate(at.lat, at.lng, at.zoom).then((result) => done((result && result.label) || 'unknown'), () => done('unknown'));
    }

    /* ── the dates a historical source has at the map centre ──────────── */
    const hist = { at: '', key: '', items: null, error: '', token: 0 };
    let histListEl = null;
    let histStatusEl = null;
    function refreshHistoricalDates() {
        if (!BM || !basemapFoldOpen() || !BM.isHistorical(currentBase())) return;
        const at = centreAt();
        const key = BM.lastHistorical();
        if (!at) return;
        const stamp = key + '@' + centreKey();
        if (stamp === hist.at) return;
        hist.at = stamp;
        hist.key = key;
        hist.items = null;
        hist.error = '';
        fillHistoricalDates();
        const token = ++hist.token;
        const done = (items) => { if (token === hist.token) { hist.items = items || []; fillHistoricalDates(); } };
        const fail = (error) => { if (token === hist.token) { hist.error = (error && error.message) || String(error); fillHistoricalDates(); } };
        if (key === 'wayback') BM.wayback.listDates(at.lat, at.lng, at.zoom).then(done, fail);
        else if (key === 'hls') done(BM.hls.listDates());
        else BM.ge.listDates(at.lng, at.lat, at.zoom).then(done, fail);
    }
    function scheduleDates() {
        clearTimeout(datesTimer);
        datesTimer = setTimeout(() => { refreshCaptureDates(); refreshHistoricalDates(); }, 600);
    }
    function fillHistoricalDates() {
        const list = histListEl;
        if (!BM || !list || !list.isConnected) return;
        const active = BM.lastHistorical();
        const chosen = BM.getDate(active);
        // The list on screen belongs to the source it was asked for: the dates
        // of another one are never shown under this picker.
        const mine = hist.key === active;
        const error = mine ? hist.error : '';
        const items = mine ? hist.items : null;
        list.replaceChildren(h('option', { value: '', text: error
            ? t(['The dates could not be read here.', 'Datele nu au putut fi citite aici.'])
            : items === null ? t(['Looking for the dates here…', 'Se caută datele aici…']) : t(['Newest', 'Cele mai noi']) }));
        const seen = new Set();
        (items || []).slice().sort((a, b) => a.dateMs - b.dateMs).reverse().forEach((tick) => {
            const value = new Date(tick.dateMs).toISOString().slice(0, 10);
            if (seen.has(value)) return;
            seen.add(value);
            list.append(h('option', { value, text: tick.label + (tick.provider ? ' · ' + tick.provider : '') }));
        });
        if (chosen && !seen.has(chosen)) list.append(h('option', { value: chosen, text: chosen + t([' (chosen)', ' (aleasă)']) }));
        list.value = chosen || '';
    }
    function renderHistoricalStatus() {
        const el = histStatusEl;
        if (!BM || !el || !el.isConnected) return;
        const key = BM.lastHistorical();
        let message;
        if (key === 'wayback') {
            const now = BM.wayback.current();
            if (now && now.item) message = t(['Showing the release of ', 'Se afișează lansarea din ']) + now.item.releaseDateLabel + ' (#' + now.item.releaseNum + ')';
            else if (now && now.pending) message = t(['Looking for the release nearest that date…', 'Se caută lansarea cea mai apropiată de acea dată…']);
            else message = t(['No release is known at the map centre yet.', 'Nicio lansare cunoscută încă în centrul hărții.']);
        } else if (key === 'hls') message = t(['The granules of a 30-day window around the date, composited on the fly.', 'Granulele unei ferestre de 30 de zile în jurul datei, compuse pe loc.']);
        else message = t(['Every tile shows its newest capture on or before the date.', 'Fiecare placă arată cea mai nouă captură de la data aleasă sau anterioară.']);
        el.textContent = message;
    }
    function historicalBox() {
        const active = BM.lastHistorical();
        const def = BM.source(active);
        const box = h('div', { class: 'ts-src-hist' });
        const pills = h('div', { class: 'ts-src-pills', role: 'group', 'aria-label': t(['Historical imagery source', 'Sursa imaginilor istorice']) });
        BM.HISTORICAL.forEach((key) => {
            const source = BM.source(key);
            pills.append(h('button', { type: 'button', class: 'ts-src-btn', 'aria-pressed': String(key === active), text: source.short, title: t(source.name), onclick: () => {
                if (key === BM.lastHistorical()) return;
                BM.setLastHistorical(key);
                hist.at = '';                     /* another source, another list */
                setBase('historical');
            } }));
        });
        pills.append(iconButton('info', t(['Source info', 'Informații sursă']), () => openInfo(basemapEntry(active))));
        const date = h('input', { type: 'date', class: 'ts-src-date', min: def.minDate, max: BM.today(), value: BM.getDate(active), 'aria-label': t(['Date', 'Dată']) + ' · ' + t(def.name), onchange: () => {
            BM.setDate(active, date.value);
            fillHistoricalDates();
            renderHistoricalStatus();
        } });
        const newest = h('button', { type: 'button', class: 'ts-src-btn', 'aria-pressed': String(!BM.getDate(active)), text: t(['Newest', 'Cele mai noi']), onclick: () => {
            BM.setDate(active, '');
            date.value = '';
            fillHistoricalDates();
            renderHistoricalStatus();
        } });
        const list = h('select', { class: 'ts-src-select', 'aria-label': t(['Dates at the map centre', 'Date în centrul hărții']), onchange: () => {
            if (!list.value) return;
            date.value = list.value;
            BM.setDate(active, list.value);
            fillHistoricalDates();
            renderHistoricalStatus();
        } });
        histListEl = list;
        histStatusEl = h('p', { class: 'ts-src-note' });
        box.append(pills, h('label', { class: 'ts-src-inline' }, h('span', { text: t(['Date', 'Dată']) }), date, newest), list, histStatusEl);
        return box;
    }

    /* ── raster basemaps and overlays of your own ──────────────────────── */
    const STACKS = [['under', ['Under relief', 'Sub relief']], ['over', ['Over hypso', 'Peste hipsometrie']], ['top', ['On top', 'Deasupra']]];
    const ALPHAS = [['served', ['As served', 'Cum este servit']], ['opaque', ['Opaque', 'Opac']], ['multiply', ['Dark over', 'Întunecă peste']], ['screen', ['Light over', 'Luminează peste']]];
    const liveRasters = new Map();
    const rasterSignature = (r) => [r.url, r.type, r.layers, r.stack, r.alphaMode, r.tileSize, r.tms, r.minzoom, r.maxzoom, r.bounds, r.format, r.transparent, r.version, r.styles, JSON.stringify(r.extra)].join('|');
    const rasterOpacity = (r) => (r.opacity / 100) * (state.globalOpacity / 100);
    /* XYZ rasters: a composited grid layer drawing the source's boundary
       tiles into each map-zoom tile. In range it is the tile itself; above
       the source's last zoom it crops the covering tile; below the first
       zoom it draws the covering tiles (stride-sampled past 16×16, which is
       the minified map at that zoom anyway). Leaflet's own min/maxNativeZoom
       scaling would mint 4^gap DOM tiles under the viewport when zoomed out
       below a source's first zoom — the historical PMTiles layers froze on
       exactly that — so _clampZoom is neutralised and the tile count stays
       bounded at every zoom; the declared native range still informs the
       3D mirror. */
    function xyzRasterLayer(r, common) {
        const big = r.tileSize === 512;
        const urlOffset = big ? -1 : 0;              // 512 px tiles are asked one zoom below the map's
        const nMin = r.minzoom != null ? r.minzoom : 0;
        const nMax = r.maxzoom != null ? r.maxzoom : 22;
        const tilePx = big ? 512 : 256;
        const tileUrl = (z, x, y) => {
            const yy = r.tms ? Math.pow(2, z) - 1 - y : y;
            return r.url.replace('{z}', z).replace('{x}', x).replace('{y}', yy)
                .replace('{s}', 'abc'[Math.abs(x + y) % 3]);
        };
        const layer = L.gridLayer(Object.assign({}, common, {
            tileSize: tilePx, maxZoom: 22,
            minNativeZoom: nMin - urlOffset, maxNativeZoom: nMax - urlOffset, keepBuffer: 2
        }));
        layer._clampZoom = (z) => z;
        layer.createTile = (coords, done) => {
            const canvas = document.createElement('canvas');
            canvas.width = tilePx;
            canvas.height = tilePx;
            const ctx = canvas.getContext('2d');
            const plan = xyzBoundaryPlan(coords.z, coords.x, coords.y, urlOffset, nMin, nMax);
            let remaining = plan.draws.length;
            let finished = false;
            const finish = () => { if (!finished) { finished = true; done(null, canvas); } };
            plan.draws.forEach((d) => {
                const img = new Image();
                let retried = false;
                const settle = () => { if (--remaining <= 0) finish(); };
                img.onload = () => {
                    try {
                        const iw = img.naturalWidth || tilePx;
                        const ih = img.naturalHeight || tilePx;
                        ctx.drawImage(img, d.sx * iw, d.sy * ih, d.sw * iw, d.sh * ih,
                            d.dx * tilePx, d.dy * tilePx, d.dw * tilePx, d.dh * tilePx);
                    } catch (e) { /* a failed cell stays blank */ }
                    settle();
                };
                img.onerror = () => {
                    if (!retried) { retried = true; img.crossOrigin = null; img.src = tileUrl(plan.z, d.x, d.y); }
                    else settle();
                };
                img.crossOrigin = 'anonymous';
                img.src = tileUrl(plan.z, d.x, d.y);
            });
            if (!remaining) finish();
            return canvas;
        };
        /* The 3D mirror asks the layer itself for a tile URL template
           (js/map3d-mirror.js): answer with the boundary tile covering the
           asked coords. */
        layer.getTileUrl = (coords) => {
            const urlZ = coords.z + urlOffset;
            const z = Math.min(Math.max(urlZ, nMin), nMax);
            const shift = urlZ - z;
            const scale = Math.pow(2, Math.abs(shift));
            const x = shift >= 0 ? Math.floor(coords.x / scale) : coords.x * scale;
            const y = shift >= 0 ? Math.floor(coords.y / scale) : coords.y * scale;
            return tileUrl(z, x, y);
        };
        return layer;
    }
    function rasterLayer(r) {
        const m = map();
        const paneName = 'dl-src-' + r.id;
        const pane = m.getPane(paneName) || m.createPane(paneName);
        pane.style.zIndex = String(({ under: 399, over: 401, top: 660 })[r.stack] || 401);
        pane.style.pointerEvents = 'none';
        pane.style.mixBlendMode = r.alphaMode === 'multiply' ? 'multiply' : r.alphaMode === 'screen' ? 'screen' : 'normal';
        // Every source shows at every map zoom: the layer's own min/max zoom
        // never hides it. WMS renders server-side at any zoom; XYZ tiles are
        // fetched at the source's boundary zooms and composited into the
        // map-zoom tile (xyzBoundaryPlan / xyzRasterLayer below).
        const common = { pane: paneName, opacity: rasterOpacity(r), minZoom: 0, attribution: r.attribution || '', name: r.name };
        if (r.bounds) common.bounds = leafBounds(r.bounds);
        let layer;
        if (r.type === 'wms') {
            layer = L.tileLayer.wms(r.url, Object.assign({}, r.extra, {
                layers: r.layers, styles: r.styles || '', format: r.format || 'image/png', transparent: !!r.transparent, version: r.version || '1.1.1'
            }, common, { maxZoom: 22 }));
        } else {
            layer = xyzRasterLayer(r, common);
        }
        if (r.alphaMode === 'opaque') layer.options.className = 'ts-src-opaque';
        return layer;
    }
    // Only what is switched on is on the map: a hidden layer loads no tiles.
    function syncRasters() {
        const m = map();
        if (!m) return;
        const wanted = new Map(state.rasters.filter((r) => state.visible[r.id]).map((r) => [r.id, r]));
        for (const [id, entry] of liveRasters) {
            const r = wanted.get(id);
            if (!r || entry.signature !== rasterSignature(r)) { entry.layer.remove(); liveRasters.delete(id); }
        }
        for (const [id, r] of wanted) {
            if (liveRasters.has(id)) continue;
            const layer = rasterLayer(r);
            layer.addTo(m);
            liveRasters.set(id, { layer, signature: rasterSignature(r) });
        }
        for (const [stack] of STACKS) {
            state.rasters.filter((r) => r.stack === stack && liveRasters.has(r.id)).forEach((r) => {
                const pane = m.getPane('dl-src-' + r.id);
                if (pane) pane.parentNode.append(pane);
            });
        }
        applyBaseVisibility();
    }
    function rasterEntry(r) {
        return {
            id: r.id, name: r.name, kindLabel: (r.role === 'overlay' ? t(['Overlay', 'Suprapunere']) : t(['Basemap', 'Hartă de bază'])) + ' · ' + (r.type === 'wms' ? 'WMS' : 'XYZ'),
            description: r.description || '', provider: r.attribution || '', attribution: r.attribution || '', licenseName: r.licenseName || '', licenseUrl: r.licenseUrl || '',
            infoUrl: r.infoUrl || '', resolution: S.gsdText(S.sourceGsd(r, centreLat())), url: r.type === 'wms' ? S.wmsTemplate(r) : r.url,
            type: r.type === 'wms' ? 'wms' : 'xyz', tileSize: r.tileSize, maxzoom: r.maxzoom, bounds: r.bounds, gdal: r.type === 'wms'
        };
    }

    /* ── what a source becomes in the info views ───────────────────────── */
    function terrainEntry(b) {
        const compare = b.custom ? S.compareWithMapterhorn(b) : null;
        return {
            id: b.id, name: b.name, kindLabel: b.servedAs || b.type, description: b.description || '', provider: b.attribution || '', attribution: b.attribution || '',
            attributionNote: b.attributionNote || '', licenseName: b.licenseName || '', licenseUrl: b.licenseUrl || '', infoUrl: b.infoUrl || '',
            resolution: S.gsdText(S.sourceGsd(b, centreLat())), url: b.url, type: b.type, tileSize: b.tileSize, maxzoom: b.maxzoom, bounds: b.bounds,
            citation: b.citation || '', doi: b.doi || '', provenance: S.provenanceKind(b), compare, custom: !!b.custom
        };
    }
    function copyText(value) {
        const done = () => setStatus(t(['Copied.', 'Copiat.']));
        const fallback = () => {
            const area = h('textarea', { value, style: 'position:fixed;left:-999px;top:0' });
            document.body.append(area);
            area.select();
            try { document.execCommand('copy'); done(); } catch (e) { setStatus(t(['This browser cannot copy.', 'Acest browser nu poate copia.'])); }
            area.remove();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(value).then(done, fallback);
        else fallback();
    }
    function copyRow(label, value) {
        return h('div', { class: 'ts-src-copy' },
            h('div', { class: 'ts-src-copy-head' }, h('span', { text: label }), iconButton('copy', t(['Copy', 'Copiază']), () => copyText(value))),
            h('pre', { text: value }));
    }
    const VERDICTS = {
        new: ['New data here', 'Date noi aici'], finer: ['Finer than World hillshade here', 'Mai fin decât World hillshade aici'],
        bareearth: ['Bare-earth where World hillshade has a surface model', 'Teren gol unde World hillshade are un model de suprafață'],
        same: ['Same grid as World hillshade here', 'Aceeași grilă ca World hillshade aici'], coarser: ['Coarser than World hillshade here', 'Mai grosier decât World hillshade aici']
    };
    function sourceBlock(entry) {
        const el = h('div', { class: 'ts-src-info' });
        el.append(h('div', { class: 'ts-src-info-head' }, h('strong', { text: entry.name }), h('span', { class: 'ts-src-kind', text: entry.kindLabel || '' })));
        if (entry.description) el.append(h('p', { text: entry.description }));
        const rows = h('dl', { class: 'ts-src-dl' });
        const add = (label, value, href) => { if (value) rows.append(h('dt', { text: label }), h('dd', {}, href ? link(shortUrl(value), href) : h('span', { text: value }))); };
        add(t(['Provider', 'Furnizor']), entry.provider);
        add(t(['Licence', 'Licență']), entry.licenseName, entry.licenseUrl);
        add(t(['Resolution', 'Rezoluție']), entry.resolution);
        add(t(['Dataset page', 'Pagina setului de date']), entry.infoUrl, entry.infoUrl);
        add(t(['Extent', 'Extindere']), entry.bounds ? entry.bounds.map((v) => +v.toFixed(4)).join(', ') : '');
        add('DOI', entry.doi);
        if (entry.compare) rows.append(h('dt', { text: t(['Compared with World hillshade', 'Comparat cu World hillshade']) }), h('dd', { text: t(VERDICTS[entry.compare.verdict]) + ' (' + S.formatRes(entry.compare.ours) + ' vs ' + S.formatRes(entry.compare.theirs) + ')' }));
        if (rows.childElementCount) el.append(rows);
        if (entry.attributionNote) el.append(h('p', { class: 'ts-src-note', text: entry.attributionNote }));
        if (entry.citation) el.append(h('p', { class: 'ts-src-note', text: entry.citation }));
        for (const row of entry.tileRows || S.tileUrlRows(entry)) el.append(copyRow(row.label, row.value));
        const command = entry.gdal === false ? '' : S.gdalCommand(entry, viewBbox());
        if (command) el.append(copyRow(t(['GDAL command for the view', 'Comandă GDAL pentru vizualizare']), command));
        if (entry.provenance) el.append(button(['Show data provenance at map center', 'Arată proveniența datelor în centrul hărții'], () => showProvenance(entry, el), 'ts-src-wide'));
        return el;
    }
    function showProvenance(entry, block) {
        const c = viewCentre();
        const m = map();
        if (!c || !m) return;
        const out = h('div', { class: 'ts-src-prov', text: t(['Asking the source…', 'Se întreabă sursa…']) });
        block.append(out);
        S.fetchProvenance(entry.provenance, c[0], c[1], Math.round(m.getZoom()), env).then((result) => {
            out.replaceChildren(h('strong', { text: t(['At the map center', 'În centrul hărții']) + ' (z' + result.tile.z + ')' }));
            const list = h('ul');
            result.sources.forEach((s) => {
                if (result.kind === 'aws') list.append(h('li', { text: s.name + (s.resolutionM ? ' · ' + S.formatRes(s.resolutionM) : '') }));
                else {
                    const a = s.attribution || {};
                    list.append(h('li', {}, h('span', { text: [a.name || s.code, a.producer, a.license, a.resolution != null ? a.resolution + ' m' : null].filter(Boolean).join(' · ') }), a.website ? ' ' : null, a.website ? link(shortUrl(a.website), a.website) : null));
                }
            });
            if (!result.sources.length) list.append(h('li', { text: t(['The source names none here.', 'Sursa nu numește niciuna aici.']) }));
            out.append(list);
        }, (err) => out.replaceChildren(h('span', { class: 'ts-error', text: (err && err.message) || String(err) })));
    }

    /* ── the modal ─────────────────────────────────────────────────────── */
    const modal = h('div', { class: 'ts-src-modal', hidden: true, role: 'dialog', 'aria-modal': 'true' });
    const modalTitle = h('strong', { class: 'ts-src-modal-title' });
    const modalBody = h('div', { class: 'ts-src-modal-body' });
    modal.append(h('div', { class: 'ts-src-modal-card' },
        h('div', { class: 'ts-src-modal-head' }, modalTitle, iconButton('close', t(['Close', 'Închide']), closeModal)),
        modalBody));
    modal.addEventListener('click', (event) => { if (event.target === modal) closeModal(); });
    sheet.append(modal);
    sheet.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.hidden) { event.stopImmediatePropagation(); closeModal(); }
    }, true);
    let lastFocus = null;
    function openModal(title, build) {
        lastFocus = document.activeElement;
        modalTitle.textContent = title;
        modalBody.replaceChildren();
        build(modalBody);
        modal.hidden = false;
        modalBody.scrollTop = 0;
        modalBody.querySelector('input, select, button')?.focus({ preventScroll: true });
    }
    function closeModal() {
        if (modal.hidden) return;
        modal.hidden = true;
        modalBody.replaceChildren();
        if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    }
    const openInfo = (entry) => openModal(entry.name, (body) => body.append(sourceBlock(entry)));
    const fit = (bounds) => { if (map() && bounds) map().fitBounds(leafBounds(bounds)); };

    /* ── Terrain ───────────────────────────────────────────────────────── */
    let editTerrains = false;
    const terrainFilter = h('input', { type: 'search', class: 'ts-src-filter', placeholder: t(['Filter terrain sources…', 'Filtrează sursele de teren…']), oninput: renderTerrain });
    cap(aria(terrainFilter, ['Filter terrain sources…', 'Filtrează sursele de teren…']), ['Filter terrain sources…', 'Filtrează sursele de teren…']).dataset.placeholderPair = '1';
    const terrainList = h('div', { class: 'ts-src-list' });
    const terrainStatus = h('div', { class: 'ts-src-status', role: 'status' });
    const setStatus = (message) => { terrainStatus.textContent = message || ''; };
    const editTerrainButton = button(['Edit', 'Editează'], () => { editTerrains = !editTerrains; renderTerrain(); }, 'ts-src-toggle');
    function addTerrain(input, quiet) {
        const result = S.normalizeTerrainSource(Object.assign({ id: 'lib-' + input.id }, input));
        if (!result.ok) throw new Error(Object.values(result.errors)[0]);
        const source = result.source;
        // The id says which entry this is: the library's, or the one being edited.
        const existing = state.terrains.find((s) => s.id === source.id);
        if (existing) return existing;
        state.terrains.push(source);
        save();
        if (!quiet) setStatus(t(['Added ', 'Adăugat ']) + source.name);
        return source;
    }
    function renderTerrain() {
        const current = currentTerrain();
        const currentId = current ? current.id : state.terrain;
        const filter = terrainFilter.value.trim();
        const entries = terrainEntries().filter((e) => !filter || S.searchLibrary([e], (x) => x.name + ' ' + (x.description || ''), filter).length);
        terrainList.replaceChildren();
        const row = (entry) => {
            const el = h('div', { class: 'ts-src-row' + (entry.id === currentId ? ' is-current' : '') });
            const radio = h('input', { type: 'radio', name: 'ts-src-terrain', checked: entry.id === currentId, 'aria-label': entry.name, onchange: () => selectTerrain(entry.id) });
            el.append(radio, h('span', { class: 'ts-src-name', text: entry.name, title: entry.description || entry.name }));
            if (entry.missingKey) el.append(h('span', { class: 'ts-src-kind', text: t(['key needed', 'cheie necesară']) }));
            el.append(iconButton('info', t(['Source info', 'Informații sursă']), () => openInfo(terrainEntry(entry))));
            if (entry.infoUrl) el.append(iconButton('link', t(['Documentation', 'Documentație']), () => window.open(entry.infoUrl, '_blank', 'noopener')));
            if (entry.bounds) el.append(iconButton('pin', t(['Zoom to its extent', 'Mărește la extinderea sa']), () => fit(entry.bounds)));
            if (entry.custom && editTerrains) el.append(iconButton('trash', t(['Remove', 'Elimină']), () => {
                state.terrains = state.terrains.filter((s) => 'custom:' + s.id !== entry.id);
                save();
                if (state.terrain === entry.id) selectTerrain(builtinTerrains()[0]?.id || '', false);
                renderTerrain();
                renderInfo();
            }));
            return el;
        };
        const builtins = entries.filter((e) => !e.custom), custom = entries.filter((e) => e.custom);
        terrainList.append(h('div', { class: 'ts-src-heading', text: t(['Default Terrains', 'Terenuri implicite']) }));
        builtins.forEach((e) => terrainList.append(row(e)));
        terrainList.append(h('div', { class: 'ts-src-heading', text: t(['Bring Your Own Data', 'Adaugă propriile date']) }));
        if (!custom.length) terrainList.append(h('p', { class: 'ts-src-empty', text: t(['No terrain source of your own yet. Open the Library or add one.', 'Nicio sursă de teren proprie. Deschide Biblioteca sau adaugă una.']) }));
        custom.forEach((e) => terrainList.append(row(e)));
        editTerrainButton.setAttribute('aria-pressed', String(editTerrains));
        editTerrainButton.hidden = !state.terrains.length;
    }

    /* ── the library and the forms ─────────────────────────────────────── */
    function openLibrary(kind) {
        const terrain = kind === 'terrain';
        const rows = terrain ? LIB.terrain : LIB.basemap;
        openModal(terrain ? t(['Terrain dataset library', 'Biblioteca de seturi de teren']) : t(['Raster basemap library', 'Biblioteca de hărți raster']), (body) => {
            const filter = h('input', { type: 'search', class: 'ts-src-filter', placeholder: t(['Search the library…', 'Caută în bibliotecă…']) });
            const list = h('div', { class: 'ts-src-lib' });
            const render = () => {
                const found = S.searchLibrary(rows, (r) => [r.name, r.description, r.attribution, r.libraryGroup, r.type].join(' '), filter.value);
                list.replaceChildren();
                if (!found.length) list.append(h('p', { class: 'ts-src-empty', text: t(['Nothing matches.', 'Nimic nu se potrivește.']) }));
                found.forEach((r) => {
                    const detail = terrain
                        ? [S.SERVED_AS[r.type] || r.type, r.resolutionM ? r.resolutionM + ' m' : null, r.maxzoom != null ? 'z' + r.maxzoom : null].filter(Boolean).join(' · ')
                        : [(r.role || 'basemap') === 'overlay' ? t(['Overlay', 'Suprapunere']) : t(['Basemap', 'Hartă de bază']), r.type === 'wms' ? 'WMS' : 'XYZ', r.maxzoom != null ? 'z' + r.maxzoom : null].filter(Boolean).join(' · ');
                    const added = terrain ? state.terrains.some((s) => s.url === r.url) : state.rasters.some((s) => s.url === r.url);
                    list.append(h('div', { class: 'ts-src-librow' },
                        h('div', {}, h('span', { class: 'ts-src-name', text: r.name }), h('small', { text: detail + (r.attribution ? ' · ' + r.attribution : '') })),
                        iconButton('info', t(['Source info', 'Informații sursă']), () => openInfo(terrain ? terrainEntry(r) : rasterEntry(S.normalizeRasterSource(Object.assign({}, r, { role: r.role || 'basemap' })).source))),
                        h('button', { type: 'button', class: 'ts-src-btn', disabled: added, text: added ? t(['Added', 'Adăugat']) : t(['Add', 'Adaugă']), onclick: () => {
                            try {
                                if (terrain) addTerrain(r);
                                else addRaster(r, true);
                                renderAll();
                                render();
                            } catch (e) { setStatus(e.message || String(e)); }
                        } })));
                });
            };
            filter.addEventListener('input', render);
            body.append(filter, h('p', { class: 'ts-src-note', text: terrain
                ? t(['National and global elevation datasets served as XYZ tiles with Terrarium or Terrain-RGB encoding.', 'Seturi de elevație naționale și globale servite ca plăci XYZ cu codare Terrarium sau Terrain-RGB.'])
                : t(['Raster basemaps and overlays served as XYZ tiles or WMS GetMap.', 'Hărți de bază și suprapuneri raster servite ca plăci XYZ sau WMS GetMap.']) }), list);
            render();
        });
    }
    function addRaster(input, quiet) {
        const result = S.normalizeRasterSource(Object.assign({
            id: 'lib-' + input.id, role: input.role || 'basemap', opacity: input.opacity != null ? input.opacity : 100,
            alphaMode: input.alphaMode === 'screen' ? 'screen' : input.alphaMode === 'opaque' ? 'opaque' : 'served', stack: input.stack === 'top' ? 'top' : 'over'
        }, input));
        if (!result.ok) throw new Error(Object.values(result.errors)[0]);
        const source = result.source;
        // Two services can share a tile address and differ in zoom range or credit: the id tells them apart.
        const existing = state.rasters.find((s) => s.id === source.id);
        if (existing) return existing;
        state.rasters.push(source);
        state.visible[source.id] = true;
        save();
        if (!quiet) setStatus(t(['Added ', 'Adăugat ']) + source.name);
        return source;
    }
    // One tile of a source, read cross-origin the way the map reads it.
    function testSource(source) {
        let url = source.url;
        const point = source.bounds ? [(source.bounds[0] + source.bounds[2]) / 2, (source.bounds[1] + source.bounds[3]) / 2] : [0, 0];
        if (source.type === 'wms') {
            const d = 0.01;
            const mercator = (lng, lat) => [lng * 20037508.34 / 180, Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 20037508.34 / Math.PI];
            const a = mercator(point[0] - d, point[1] - d), b = mercator(point[0] + d, point[1] + d);
            url = S.wmsTemplate(source).replace('{bbox-epsg-3857}', [a[0], a[1], b[0], b[1]].map((v) => v.toFixed(2)).join(','));
        } else {
            const tile = S.lngLatToTile(point[0], point[1], Math.min(source.maxzoom != null ? source.maxzoom : 15, 12));
            url = url.replace('{z}', tile.z).replace('{x}', tile.x).replace('{y}', tile.y);
        }
        return fetch(url, { mode: 'cors', credentials: 'omit' }).then((res) => {
            if (!res.ok) throw new Error(t(['The server answered ', 'Serverul a răspuns ']) + res.status + t([' for a tile at that place.', ' pentru o placă în acel loc.']));
            return true;
        }, () => { throw new Error(t(['The server does not let this page read its tiles (CORS).', 'Serverul nu lasă această pagină să-i citească plăcile (CORS).'])); });
    }
    function openForm(kind, existing) {
        const terrain = kind === 'terrain';
        const source = existing || (terrain ? { type: 'terrarium', tileSize: 256, minzoom: 0, maxzoom: 15 } : { role: kind === 'basemap' ? 'basemap' : 'overlay', type: 'xyz', minzoom: 0, maxzoom: 18, opacity: 100, alphaMode: 'served', stack: 'over', transparent: true });
        const fields = {};
        const field = (id, label, control) => { fields[id] = control; return h('label', { class: 'ts-src-field' }, h('span', { text: label }), control); };
        const input = (id, value, attrs) => h('input', Object.assign({ type: 'text', value: value == null ? '' : value }, attrs || {}));
        const select = (id, value, options) => { const el = h('select', {}, options.map(([v, label]) => h('option', { value: v, text: label }))); el.value = value; return el; };
        const errors = h('div', { class: 'ts-src-errors', role: 'status' });
        openModal((existing ? t(['Edit ', 'Editează ']) : t(['Add ', 'Adaugă '])) + (terrain ? t(['terrain source', 'sursă de teren']) : kind === 'basemap' ? t(['basemap', 'hartă de bază']) : t(['overlay', 'suprapunere'])), (body) => {
            const form = h('form', { class: 'ts-src-form', onsubmit: (event) => { event.preventDefault(); submit(); } });
            form.append(field('name', t(['Name', 'Nume']) + ' *', input('name', source.name, { maxlength: 120 })));
            if (terrain) {
                form.append(field('type', t(['Encoding', 'Codare']), select('type', source.type, [['terrarium', 'Terrarium'], ['terrainrgb', 'Terrain-RGB'], ['tilejson', 'TileJSON']])));
                form.append(field('url', 'URL *', input('url', source.url, { placeholder: 'https://…/{z}/{x}/{y}.png' })));
                form.append(field('tileSize', t(['Tile size', 'Dimensiunea plăcii']), select('tileSize', String(source.tileSize || 256), [['256', '256 px'], ['512', '512 px']])));
            } else {
                form.append(field('type', t(['Type', 'Tip']), select('type', source.type, [['xyz', 'XYZ tiles'], ['wms', 'WMS GetMap']])));
                form.append(field('url', 'URL *', input('url', source.url, { placeholder: source.type === 'wms' ? 'https://…/wms?service=WMS&request=GetMap&layers=…' : 'https://…/{z}/{x}/{y}.png' })));
                form.append(field('layers', t(['WMS layers', 'Straturi WMS']), input('layers', source.layers)));
                form.append(field('opacity', t(['Opacity %', 'Opacitate %']), input('opacity', source.opacity, { type: 'number', min: 0, max: 100 })));
                form.append(field('alphaMode', t(['Transparency', 'Transparență']), select('alphaMode', source.alphaMode, ALPHAS.map(([v, pair]) => [v, t(pair)]))));
                form.append(field('stack', t(['Stack', 'Stivă']), select('stack', source.stack, STACKS.map(([v, pair]) => [v, t(pair)]))));
            }
            form.append(field('minzoom', t(['Min zoom', 'Zoom minim']), input('minzoom', source.minzoom, { type: 'number', min: 0, max: 22 })));
            form.append(field('maxzoom', t(['Max zoom', 'Zoom maxim']), input('maxzoom', source.maxzoom, { type: 'number', min: 0, max: 22 })));
            form.append(field('bounds', t(['Bounds · west, south, east, north', 'Extindere · vest, sud, est, nord']), input('bounds', Array.isArray(source.bounds) ? source.bounds.join(',') : source.bounds, { placeholder: '-9.5,35.9,4.4,43.9' })));
            if (terrain) form.append(field('resolutionM', t(['Grid · m', 'Grilă · m']), input('resolutionM', source.resolutionM, { type: 'number', min: 0, step: 'any' })));
            form.append(field('attribution', t(['Attribution', 'Atribuire']), input('attribution', source.attribution)));
            form.append(field('infoUrl', t(['Dataset page', 'Pagina setului de date']), input('infoUrl', source.infoUrl, { placeholder: 'https://…' })));
            form.append(field('licenseName', t(['Licence', 'Licență']), input('licenseName', source.licenseName)));
            form.append(field('description', t(['Description', 'Descriere']), h('textarea', { rows: 3 }, source.description || '')));
            form.append(errors, h('div', { class: 'ts-src-form-actions' }, h('button', { type: 'submit', class: 'ts-src-btn ts-src-primary', text: t(['Save', 'Salvează']) }), h('button', { type: 'button', class: 'ts-src-btn', text: t(['Cancel', 'Anulează']), onclick: closeModal })));
            body.append(form);
        });
        function submit() {
            const value = {};
            for (const [id, control] of Object.entries(fields)) value[id] = control.value;
            value.id = source.id;
            value.bounds = value.bounds.trim();
            if (terrain) value.tileSize = Number(value.tileSize);
            else value.role = source.role;
            const result = terrain ? S.normalizeTerrainSource(value) : S.normalizeRasterSource(value);
            if (!result.ok) { errors.replaceChildren(...Object.values(result.errors).map((message) => h('div', { text: message }))); return; }
            const candidate = result.source;
            errors.replaceChildren(h('div', { text: t(['Checking the source…', 'Se verifică sursa…']) }));
            const resolved = terrain && candidate.type === 'tilejson'
                ? S.resolveTileJson(candidate.url, env).then((info) => Object.assign(candidate, { type: 'terrarium', url: info.url, minzoom: info.minzoom, maxzoom: info.maxzoom != null ? info.maxzoom : candidate.maxzoom, bounds: info.bounds || candidate.bounds, attribution: candidate.attribution || info.attribution, tilejson: candidate.url }))
                : Promise.resolve(candidate);
            resolved.then((final) => testSource(final).then(() => final, (error) => {
                // A raster only has to be visible: reading it cross-origin is for the export alone.
                if (terrain) throw error;
                final.warning = error.message;
                return final;
            })).then((final) => {
                const list = terrain ? state.terrains : state.rasters;
                const at = list.findIndex((s) => s.id === final.id);
                if (at >= 0) list[at] = final; else list.push(final);
                if (!terrain) state.visible[final.id] = true;
                save();
                closeModal();
                setStatus(final.warning ? t(['Saved with a warning: ', 'Salvat cu avertisment: ']) + final.warning : t(['Saved ', 'Salvat ']) + final.name);
                renderAll();
                if (terrain) selectTerrain('custom:' + final.id);
            }).catch((error) => errors.replaceChildren(h('div', { text: error.message || String(error) })));
        }
    }

    /* ── Basemaps and Overlays ─────────────────────────────────────────── */
    let editRasters = false;
    const basemapRows = h('div', { class: 'ts-src-list' });
    const vectorBasemapBox = h('div', { class: 'ts-src-list' });
    /* The vector-layers controls (Buildings Overture/VIDA, OSM roads) belong
       with the basemap: they mount in the Layers sidebar directly under the
       Raster Basemap card (the first visualization mode), not in this sheet.
       The card must stay put: a sibling after it survives the card's own
       settings fold being folded away and any fold relocation above. */
    const vectorBasemapHost = h('div', { class: 'dl-vector-host' },
        h('div', { class: 'ts-src-heading', text: t(['Vector layers', 'Straturi vectoriale']) }), vectorBasemapBox);
    const baseCard = document.querySelector('.vm-mode[data-mode="base"]');
    if (baseCard && baseCard.parentNode) baseCard.parentNode.insertBefore(vectorBasemapHost, baseCard.nextSibling);
    else {
        const vizPanel = document.getElementById('vizPanel');
        if (vizPanel) vizPanel.appendChild(vectorBasemapHost);
    }
    const basemapOpacity = h('input', { type: 'range', min: 0, max: 100, step: 5, 'aria-label': t(['Basemap opacity', 'Opacitatea hărții de bază']), oninput: () => driveBaseOpacity('input'), onchange: () => driveBaseOpacity('change') });
    const rasterLists = { basemap: h('div', { class: 'ts-src-list' }), overlay: h('div', { class: 'ts-src-list' }) };
    const globalOpacity = h('input', { type: 'range', min: 0, max: 100, step: 1, value: state.globalOpacity, 'aria-label': t(['All overlays opacity', 'Opacitatea tuturor suprapunerilor']), oninput: () => { state.globalOpacity = Number(globalOpacity.value); save(); updateRasterOpacity(); } });
    const editRasterButton = button(['Edit', 'Editează'], () => { editRasters = !editRasters; renderRasters(); }, 'ts-src-toggle');
    const removePaper = button(['Remove paper', 'Elimină hârtia'], () => {
        const gone = state.rasters.filter((r) => r.provider === 'allmaps');
        state.rasters = state.rasters.filter((r) => r.provider !== 'allmaps');
        gone.forEach((r) => delete state.visible[r.id]);
        save();
        setStatus(t(['Removed ', 'Eliminate ']) + gone.length + t([' Allmaps overlay(s).', ' suprapuneri Allmaps.']));
        renderAll();
    });
    function driveBaseOpacity(type) {
        const range = baseRange();
        if (!range) return;
        range.value = basemapOpacity.value;
        range.dispatchEvent(new Event(type, { bubbles: true }));
    }
    function hideCustomBasemaps() {
        if (!customBasemapOn()) return;
        state.rasters.forEach((r) => { if (r.role === 'basemap') state.visible[r.id] = false; });
        save();
        syncRasters();
        renderRasters();
    }
    function updateRasterOpacity() {
        for (const [id, entry] of liveRasters) {
            const r = state.rasters.find((x) => x.id === id);
            if (r) entry.layer.setOpacity(rasterOpacity(r));
        }
    }
    function renderBasemaps() {
        const base = currentBase();
        const custom = customBasemapOn();
        basemapRows.replaceChildren();
        if (!BM) {
            basemapRows.append(h('p', { class: 'ts-src-empty', text: t(['The default basemaps could not be loaded (js/basemap-sources.js).', 'Hărțile de bază implicite nu au putut fi încărcate (js/basemap-sources.js).']) }));
            return;
        }
        BM.ROWS.forEach((row) => {
            const on = !custom && (row.sources ? BM.isHistorical(base) : base === row.key);
            const el = h('div', { class: 'ts-src-row' + (on ? ' is-current' : '') });
            const name = h('span', { class: 'ts-src-name', text: t(row.name) });
            if (row.key === 'bing' && capture.bing.label) name.append(h('small', { class: 'ts-src-capture', text: '(' + capture.bing.label + ')' }));
            if (row.key === 'esri' && capture.esri.label) name.append(h('small', { class: 'ts-src-capture', text: '(' + capture.esri.label + ')' }));
            el.append(h('input', { type: 'radio', name: 'ts-src-base', checked: on, 'aria-label': t(row.name), onchange: () => { hideCustomBasemaps(); setBase(row.key); } }), name);
            if (row.key === 'esri' && !esriAuto()) {
                const help = iconButton('help', t(['Find the capture date of Esri imagery at the map centre', 'Aflați data capturii imaginilor Esri în centrul hărții']), resolveEsriDate);
                help.disabled = capture.esri.loading;
                el.append(help);
            }
            if (INFO_ROWS.includes(row.key)) el.append(iconButton('info', t(['Source info', 'Informații sursă']), () => openInfo(basemapEntry(row.key))));
            basemapRows.append(el);
            if (row.key === 'historical' && on) {
                basemapRows.append(historicalBox());
                // The date list and the status line are filled once the box is
                // on the page (they are skipped while it is not).
                fillHistoricalDates();
                renderHistoricalStatus();
            }
        });
        const range = baseRange();
        if (range) basemapOpacity.value = range.value;
    }
    function renderRasters() {
        for (const role of ['basemap', 'overlay']) {
            const box = rasterLists[role];
            box.replaceChildren();
            const rows = state.rasters.filter((r) => r.role === role);
            if (!rows.length) {
                box.append(h('p', { class: 'ts-src-empty', text: role === 'basemap'
                    ? t(['No raster basemap of your own yet.', 'Nicio hartă de bază raster proprie.'])
                    : t(['No raster overlay of your own yet.', 'Nicio suprapunere raster proprie.']) }));
                continue;
            }
            rows.forEach((r) => {
                const on = !!state.visible[r.id];
                const row = h('div', { class: 'ts-src-row' + (on ? ' is-current' : '') });
                const toggle = h('input', { type: 'checkbox', checked: on, 'aria-label': r.name, onchange: () => {
                    state.visible[r.id] = toggle.checked;
                    save();
                    syncRasters();
                    renderRasters();
                    renderBasemaps();
                    renderInfo();
                    if (coverage.on && coverage.extents) refreshCoverage();
                } });
                row.append(toggle, h('span', { class: 'ts-src-name', text: r.name, title: r.description || r.name }));
                row.append(iconButton('info', t(['Source info', 'Informații sursă']), () => openInfo(rasterEntry(r))));
                if (r.bounds) row.append(iconButton('pin', t(['Zoom to its extent', 'Mărește la extinderea sa']), () => fit(r.bounds)));
                if (editRasters) {
                    const move = (step) => {
                        const at = state.rasters.indexOf(r), to = at + step;
                        if (to < 0 || to >= state.rasters.length) return;
                        state.rasters.splice(to, 0, state.rasters.splice(at, 1)[0]);
                        save();
                        syncRasters();
                        renderRasters();
                    };
                    row.append(iconButton('up', t(['Raise', 'Ridică']), () => move(-1)), iconButton('down', t(['Lower', 'Coboară']), () => move(1)));
                    row.append(iconButton('trash', t(['Remove', 'Elimină']), () => {
                        state.rasters = state.rasters.filter((x) => x.id !== r.id);
                        delete state.visible[r.id];
                        save();
                        renderAll();
                    }));
                }
                box.append(row);
                if (!on && !editRasters) return;
                const opacity = h('input', { type: 'range', min: 0, max: 100, step: 1, value: r.opacity, 'aria-label': t(['Opacity', 'Opacitate']) + ' · ' + r.name, oninput: () => { r.opacity = Number(opacity.value); save(); updateRasterOpacity(); } });
                const alpha = h('select', { class: 'ts-src-select', 'aria-label': t(['Transparency', 'Transparență']) + ' · ' + r.name, onchange: () => { r.alphaMode = alpha.value; save(); syncRasters(); } }, ALPHAS.map(([v, pair]) => h('option', { value: v, text: t(pair) })));
                alpha.value = r.alphaMode;
                const stack = h('select', { class: 'ts-src-select', 'aria-label': t(['Stack', 'Stivă']) + ' · ' + r.name, onchange: () => { r.stack = stack.value; save(); syncRasters(); } }, STACKS.map(([v, pair]) => h('option', { value: v, text: t(pair) })));
                stack.value = r.stack;
                box.append(h('div', { class: 'ts-src-opts' }, opacity, alpha, stack));
            });
        }
        editRasterButton.setAttribute('aria-pressed', String(editRasters));
        editRasterButton.hidden = !state.rasters.length;
        removePaper.hidden = !state.rasters.some((r) => r.provider === 'allmaps');
    }

    /* ── Sources Coverage ──────────────────────────────────────────────── */
    const cache = S.createQueryCache({ ttlMs: 10 * 60 * 1000, max: 300 });
    const openGroups = new Set();
    const counts = new Map();
    const errors = new Map();
    let drawn = [];
    let coverageLayer = null;
    let loadToken = 0;
    let controller = null;
    let viewTimer = 0;
    let groupsCache = null;
    const groups = () => { if (!groupsCache) groupsCache = S.coverageGroups(coverageContext()); return groupsCache; };
    const invalidateGroups = () => { groupsCache = null; };
    function coverageContext() {
        const DL = registry();
        const defs = DL && typeof DL.list === 'function' ? DL.list().filter((d) => !d.stub) : [];
        return {
            terrains: state.terrains, rasters: state.rasters, defs, lang: lang(),
            groupLabel: (d) => { const label = DL && DL.GROUPS && DL.GROUPS[d.group] && DL.GROUPS[d.group].label; return label ? label[lang()] || label.en || d.group : d.group; }
        };
    }
    const master = h('input', { type: 'checkbox', class: 'ts-src-master', checked: !!coverage.on, 'aria-label': t(['Show sources coverage', 'Arată acoperirea surselor']), onchange: () => { coverage.on = master.checked; save(); refreshCoverage(); } });
    master.addEventListener('click', (event) => event.stopPropagation());
    const covFilter = h('input', { type: 'search', class: 'ts-src-filter', value: coverage.filter || '', placeholder: t(['Filter terrain, basemaps and catalogs…', 'Filtrează teren, hărți de bază și cataloage…']), oninput: () => { coverage.filter = covFilter.value; save(); renderTree(); } });
    cap(aria(covFilter, ['Filter terrain, basemaps and catalogs…', 'Filtrează teren, hărți de bază și cataloage…']), ['Filter terrain, basemaps and catalogs…', 'Filtrează teren, hărți de bază și cataloage…']).dataset.placeholderPair = '1';
    const shownLabel = h('span', { class: 'ts-src-count' });
    const tree = h('div', { class: 'ts-cov-tree' });
    const resultsFilter = h('input', { type: 'search', class: 'ts-src-filter', placeholder: t(['Search the checked catalogs…', 'Caută în cataloagele bifate…']), oninput: renderResults });
    cap(aria(resultsFilter, ['Search the checked catalogs…', 'Caută în cataloagele bifate…']), ['Search the checked catalogs…', 'Caută în cataloagele bifate…']).dataset.placeholderPair = '1';
    const centreOnly = h('input', { type: 'checkbox', checked: !!coverage.centreOnly, onchange: () => { coverage.centreOnly = centreOnly.checked; save(); renderResults(); } });
    const resultsTitle = h('span', { class: 'ts-src-name' });
    const resultsBody = h('div', { class: 'ts-cov-results' });
    const squash = (value) => String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

    function writeUrl() {
        try {
            const url = new URL(location.href);
            const value = S.serializeSelection(coverage.picks, groups());
            if (value) url.searchParams.set('coverage', value); else url.searchParams.delete('coverage');
            history.replaceState(null, '', url);
        } catch (e) { /* a sandboxed frame: the selection stays in this browser */ }
    }
    function joinLibrary(leafId) {
        try {
            if (leafId.startsWith('lib:')) addTerrain(LIB.terrain.find((s) => s.id === leafId.slice(4)), true);
            else if (leafId.startsWith('blib:')) addRaster(LIB.basemap.find((s) => s.id === leafId.slice(5)), true);
        } catch (e) { setStatus(e.message || String(e)); }
    }
    function setPick(id, on) {
        const g = groups();
        const leaves = S.groupLeaves(g, id);
        const ids = (leaves.length ? leaves.map((l) => l.id) : [id]).filter((x) => S.findLeaf(g, x));
        const picks = new Set(coverage.picks);
        ids.forEach((x) => { if (on) picks.add(x); else picks.delete(x); });
        coverage.picks = Array.from(picks);
        if (on && !coverage.on) { coverage.on = true; master.checked = true; }
        let joined = false;
        if (on && coverage.join) ids.forEach((x) => { const before = state.terrains.length + state.rasters.length; joinLibrary(x); joined = joined || state.terrains.length + state.rasters.length !== before; });
        save();
        writeUrl();
        if (joined) { invalidateGroups(); syncRasters(); renderTerrain(); renderRasters(); }
        renderTree();
        refreshCoverage();
    }
    function loadView(id, view, zoom, signal) {
        if (id === 'mapterhorn') return S.loadMapterhornCoverage(view, { env, zoom, signal });
        if (id === 'qmsAll') return S.loadQmsCoverage(view, { env, signal });
        return S.loadAllmapsCoverage(id, view, { env, signal });
    }
    function refreshCoverage() {
        const m = map();
        if (!coverage.on || !m) {
            drawn = [];
            counts.clear();
            errors.clear();
            renderLayer();
            renderResults();
            renderTree();
            return;
        }
        const g = groups();
        const view = viewBbox();
        const zoom = Math.round(m.getZoom());
        const token = ++loadToken;
        if (controller) controller.abort();
        controller = typeof AbortController === 'function' ? new AbortController() : null;
        const pending = [];
        coverage.picks.forEach((id) => {
            const leaf = S.findLeaf(g, id);
            if (!leaf) return;
            if (!leaf.view) { pending.push(S.loadCoverageFeatures(id, g).then((fc) => ({ leaf: id, features: fc.features }))); return; }
            counts.set(id, { loading: true, done: 0 });
            const signal = controller ? controller.signal : undefined;
            pending.push(cache.get(id + ':' + zoom + ':' + S.bboxKey(view), (own) => loadView(id, view, zoom, own), signal).then((fc) => {
                counts.set(id, { loading: false, done: fc.features.length });
                errors.delete(id);
                return { leaf: id, features: fc.features };
            }, (error) => {
                if (error && error.name === 'AbortError') return null;
                counts.set(id, { loading: false, done: 0 });
                errors.set(id, (error && error.message) || String(error));
                return { leaf: id, features: [] };
            }));
        });
        renderTree();
        Promise.all(pending).then((list) => {
            if (token !== loadToken) return;
            drawn = list.filter(Boolean);
            renderLayer();
            renderResults();
            renderTree();
        });
    }
    function onView() {
        clearTimeout(viewTimer);
        viewTimer = setTimeout(() => {
            if (!coverage.on) return;
            if (coverage.follow) refreshCoverage(); else renderResults();
        }, 350);
    }
    function activeExtents() {
        const out = [];
        const add = (id, name, bounds) => { if (bounds) out.push({ type: 'Feature', geometry: S.rect(bounds), properties: { overlay: 'active:' + id, label: name, color: '#111', hollow: true, lineOpacity: 0.95, detail: 'active source' } }); };
        const terrain = currentTerrain();
        if (terrain) add(terrain.id, terrain.name, terrain.bounds);
        state.rasters.filter((r) => state.visible[r.id]).forEach((r) => add(r.id, r.name, r.bounds));
        return out;
    }
    function styleOf(feature) {
        const p = feature.properties || {};
        const fill = !coverage.outlines && !p.noFill && !p.hollow;
        return {
            color: p.color || '#555', weight: coverage.width, opacity: p.lineOpacity != null ? p.lineOpacity : 0.9,
            fill, fillColor: p.color || '#555', fillOpacity: fill ? (p.opacity != null ? p.opacity : 0.16) : 0,
            dashArray: p.hollow ? '5 4' : null, interactive: false
        };
    }
    function renderLayer() {
        const m = map();
        if (!m) return;
        if (!coverageLayer) {
            const pane = m.getPane('dl-src-coverage') || m.createPane('dl-src-coverage');
            pane.style.zIndex = '680';
            pane.style.pointerEvents = 'none';
            coverageLayer = L.geoJSON([], { pane: 'dl-src-coverage', renderer: L.canvas({ pane: 'dl-src-coverage', padding: 0.5 }), interactive: false, style: styleOf });
            coverageLayer._dl3dSkip = true;   // a guide, not data: neither mirrored in 3D nor exported
        }
        const features = [];
        drawn.forEach((entry) => entry.features.forEach((f) => features.push(f)));
        if (coverage.extents) activeExtents().forEach((f) => features.push(f));
        coverageLayer.clearLayers();
        if (features.length) coverageLayer.addData({ type: 'FeatureCollection', features });
        // Leaflet keeps a group's children on the map as well as in the group.
        coverageLayer.eachLayer((child) => { child._dl3dSkip = true; });
        if (coverage.on && features.length) { if (!m.hasLayer(coverageLayer)) coverageLayer.addTo(m); }
        else if (m.hasLayer(coverageLayer)) m.removeLayer(coverageLayer);
        shownLabel.textContent = t(['Shown', 'Afișate']) + ': ' + features.length;
    }
    function featuresAt(latlng) {
        const p = [latlng.lng, latlng.lat], out = [];
        drawn.forEach((entry) => entry.features.forEach((f) => {
            if (!f._bb) f._bb = S.geometryBounds(f.geometry);
            const b = f._bb;
            if (!b || p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) return;
            const g = f.geometry;
            const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
            if (polys.some((rings) => S.pointInPolygon(p, rings))) out.push({ leaf: entry.leaf, feature: f });
        }));
        return out;
    }
    const hover = h('div', { class: 'ts-cov-hover', hidden: true });
    let hoverFrame = 0;
    function hideHover() { hover.hidden = true; }
    function onMove(event) {
        if (!coverage.on || !drawn.length || !modal.hidden) return hideHover();
        if (hoverFrame) return;
        const { latlng, containerPoint } = event;
        hoverFrame = requestAnimationFrame(() => {
            hoverFrame = 0;
            const found = featuresAt(latlng);
            if (!found.length) return hideHover();
            hover.replaceChildren(...found.slice(0, 6).map((f) => h('div', {}, h('i', { class: 'ts-dot', style: 'background:' + ((f.feature.properties && f.feature.properties.color) || '#888') }), h('span', { text: (f.feature.properties && f.feature.properties.label) || f.leaf }))),
                found.length > 6 ? h('small', { text: '+' + (found.length - 6) }) : null);
            hover.hidden = false;
            hover.style.transform = 'translate(' + (containerPoint.x + 14) + 'px,' + (containerPoint.y + 14) + 'px)';
        });
    }
    function onClick(event) {
        if (!coverage.on || !drawn.length || !modal.hidden) return;
        const found = featuresAt(event.latlng);
        if (!found.length) return;
        const d = 0.0005, c = [event.latlng.lng, event.latlng.lat];
        const items = found.map((entry) => S.coverageItems({ leaf: entry.leaf, features: [entry.feature] }, groups(), [c[0] - d, c[1] - d, c[0] + d, c[1] + d], c)[0]).filter(Boolean);
        if (items.length) openCursorDialog(items);
    }

    /* ── search results, and the list under the cursor ─────────────────── */
    const usable = (item) => !!(item.useAs && item.useId && !item.needsKey);
    function resultRow(item) {
        const row = h('div', { class: 'ts-cov-res' });
        if (item.thumb) row.append(h('img', { class: 'ts-cov-thumb', src: item.thumb, alt: '', loading: 'lazy' }));
        row.append(h('div', { class: 'ts-cov-resmain' },
            h('span', { class: 'ts-src-name', text: item.label, title: item.label }),
            h('small', { text: [item.detail, S.overlapLabel(item.stats)].filter(Boolean).join(' · ') })));
        if (item.url) row.append(iconButton('link', t(['Open its page', 'Deschide pagina sa']), () => window.open(item.url, '_blank', 'noopener')));
        if (usable(item)) {
            const use = h('button', { type: 'button', class: 'ts-src-btn', text: t(['Use', 'Folosește']), title: useTitle(item), onclick: () => {
                use.disabled = true;
                useItem(item).then((done) => {
                    setStatus(done.message);
                    if (!done.ok) { use.disabled = false; return; }
                    use.textContent = item.useAs === 'terrain' ? t(['In use', 'În uz']) : t(['On the map', 'Pe hartă']);
                }, (error) => { use.disabled = false; setStatus(error.message || String(error)); });
            } });
            row.append(use);
        }
        return row;
    }
    const RESULT_ORDER = { mapterhorn: 0, national: 0, library: 0, yourTerrain: 0, yourBasemaps: 1, basemapLibrary: 1, layers: 1, histLayers: 2, qms: 2, allmaps: 2 };
    function renderResults() {
        resultsBody.replaceChildren();
        const m = map();
        if (!coverage.on || !m || !drawn.length) { resultsTitle.textContent = t(['Search results', 'Rezultate']) + ' · 0'; return; }
        let items = S.coverageInView(drawn, groups(), viewBbox(), viewCentre());
        if (coverage.centreOnly) items = items.filter((item) => item.stats.atCentre);
        const words = S.queryWords(resultsFilter.value);
        if (words.length) items = items.filter((item) => words.every((w) => squash(item.label + ' ' + item.detail + ' ' + item.group.label).includes(w)));
        resultsTitle.textContent = t(['Search results', 'Rezultate']) + ' · ' + items.length + ' ' + t(['in view', 'în câmpul vizual']);
        const byGroup = new Map();
        items.forEach((item) => { if (!byGroup.has(item.group.key)) byGroup.set(item.group.key, []); byGroup.get(item.group.key).push(item); });
        Array.from(byGroup.values()).sort((a, b) => (RESULT_ORDER[a[0].group.root] ?? 3) - (RESULT_ORDER[b[0].group.root] ?? 3))
            .forEach((list) => {
                resultsBody.append(h('div', { class: 'ts-cov-resgroup' }, h('i', { class: 'ts-dot', style: 'background:' + list[0].group.color }), h('span', { text: list[0].group.label }), h('small', { text: String(list.length) })));
                list.slice(0, 100).forEach((item) => resultsBody.append(resultRow(item)));
                if (list.length > 100) resultsBody.append(h('p', { class: 'ts-src-empty', text: '… ' + (list.length - 100) + ' ' + t(['more', 'în plus']) }));
            });
    }
    const session = { sort: '', pictured: {}, plain: {} };
    let storedResults = {};
    try { storedResults = JSON.parse(localStorage.getItem('dl.sources.results') || '{}') || {}; } catch (e) { storedResults = {}; }
    function openCursorDialog(items) {
        const pictured = items.some((item) => item.thumb);
        const start = S.coverageResultsDefaults(S.coverageResultsKind(items), session, storedResults, pictured);
        const prefs = { view: start.view, large: start.large, sort: start.sort, dated: false, withPicture: false, usable: false, minCover: 0, minInView: 0, groups: [] };
        const remember = () => {
            (pictured ? session.pictured : session.plain)[prefs.view] = { view: prefs.view, large: prefs.large };
            session.sort = prefs.sort;
            storedResults.sort = prefs.sort;
            try { localStorage.setItem('dl.sources.results', JSON.stringify(storedResults)); } catch (e) { /* session only */ }
        };
        openModal(t(['Coverage under the cursor', 'Acoperire sub cursor']), (body) => {
            const count = h('span', { class: 'ts-src-count' });
            const list = h('div', { class: 'ts-cov-dialog' });
            const render = () => {
                const found = S.sortCoverage(S.filterCoverage(items, prefs), prefs.sort);
                count.textContent = found.length + ' / ' + items.length;
                list.className = 'ts-cov-dialog ' + (prefs.view === 'grid' ? 'is-grid' : 'is-list') + (prefs.large ? ' is-large' : '');
                list.replaceChildren(...found.map(resultRow));
                if (!found.length) list.append(h('p', { class: 'ts-src-empty', text: t(['Nothing passes the filters.', 'Nimic nu trece de filtre.']) }));
            };
            const sortSelect = h('select', { class: 'ts-src-select', 'aria-label': t(['Sort', 'Ordonare']), onchange: () => { prefs.sort = sortSelect.value; remember(); render(); } },
                Object.entries(S.COVERAGE_SORTS).map(([value, label]) => h('option', { value, text: label })));
            sortSelect.value = prefs.sort;
            const overlap = (key, pair) => {
                const sel = h('select', { class: 'ts-src-select', 'aria-label': t(pair), onchange: () => { prefs[key] = Number(sel.value); render(); } },
                    S.OVERLAP_STEPS.map((v) => h('option', { value: v, text: v ? '≥ ' + Math.round(v * 100) + ' %' : t(['any', 'oricât']) })));
                sel.value = String(prefs[key]);
                return h('label', { class: 'ts-src-inline' }, text(pair), sel);
            };
            const check = (key, pair) => {
                const box = h('input', { type: 'checkbox', checked: prefs[key], onchange: () => { prefs[key] = box.checked; render(); } });
                return h('label', { class: 'ts-src-switch' }, box, text(pair));
            };
            const views = [['list', ['List', 'Listă']], ['grid', ['Grid', 'Grilă']]].map(([value, pair]) => {
                const btn = h('button', { type: 'button', class: 'ts-src-btn', 'aria-pressed': String(prefs.view === value), onclick: () => {
                    prefs.view = value;
                    remember();
                    views.forEach((other) => other.setAttribute('aria-pressed', String(other === btn)));
                    render();
                } }, text(pair));
                return btn;
            });
            const chips = S.hitGroups(items).map((group) => {
                const chip = h('button', { type: 'button', class: 'ts-src-chip', 'aria-pressed': 'false', onclick: () => {
                    prefs.groups = prefs.groups.includes(group.key) ? prefs.groups.filter((k) => k !== group.key) : prefs.groups.concat(group.key);
                    chip.setAttribute('aria-pressed', String(prefs.groups.includes(group.key)));
                    render();
                } }, h('i', { class: 'ts-dot', style: 'background:' + group.color }), h('span', { text: group.label + ' · ' + group.count }));
                return chip;
            });
            body.append(h('div', { class: 'ts-src-dialogbar' }, views, sortSelect, count),
                h('div', { class: 'ts-src-dialogbar' }, check('dated', ['Dated', 'Cu dată']), check('withPicture', ['With picture', 'Cu imagine']), check('usable', ['Usable', 'Utilizabil']), overlap('minCover', ['Covers view', 'Acoperă vizualizarea']), overlap('minInView', ['In view', 'În vizualizare'])),
                chips.length ? h('div', { class: 'ts-src-chips' }, chips) : null, list);
            render();
        });
    }

    /* ── Use ───────────────────────────────────────────────────────────── */
    const NOW_TERRAIN = ['Now the elevation source.', 'Acum este sursa de elevație.'];
    const ON_MAP = ['Added to the map.', 'Adăugat pe hartă.'];
    const USE_AS = { terrain: ['Use as terrain', 'Folosește ca teren'], basemap: ['Use as basemap', 'Folosește ca hartă de bază'], overlay: ['Use as overlay', 'Folosește ca suprapunere'], layer: ['Use as layer', 'Folosește ca strat'] };
    const useTitle = (item) => t(USE_AS[item.useAs] || USE_AS.layer);
    // Each answer is { ok, message }: ok is what the row's button becomes.
    function useItem(item) {
        try {
            if (item.useAs === 'terrain') return Promise.resolve({ ok: true, message: useTerrain(item.useId) });
            if (item.useAs === 'layer') return Promise.resolve(useLayer(item.useId));
            return useRaster(item);
        } catch (error) { return Promise.reject(error); }
    }
    function useTerrain(id) {
        if (builtinTerrains().some((b) => b.id === id)) { selectTerrain(id); return t(NOW_TERRAIN); }
        let source = state.terrains.find((s) => s.id === id);
        if (!source) {
            const lib = LIB.terrain.find((s) => s.id === id);
            if (!lib) throw new Error(t(['This terrain source is gone.', 'Această sursă de teren nu mai există.']));
            source = addTerrain(lib);
            renderTerrain();
        }
        selectTerrain('custom:' + source.id);
        return t(NOW_TERRAIN);
    }
    function useRaster(item) {
        let source = state.rasters.find((r) => r.id === item.useId);
        if (!source) {
            if (item.provider === 'qms' || String(item.leaf).startsWith('qms')) {
                return S.loadQmsDetail(item.useId, { env }).then((detail) => {
                    const added = addRaster(Object.assign({}, detail, { id: 'qms-' + detail.id, role: 'overlay', opacity: 100 }));
                    state.visible[added.id] = true;
                    save();
                    renderAll();
                    return { ok: true, message: t(ON_MAP) };
                });
            }
            if (item.provider === 'allmaps') {
                const meta = S.allmapsMeta.get(item.useId);
                if (!meta) throw new Error(t(['This map is no longer in the list.', 'Această hartă nu mai este în listă.']));
                source = addRaster({ id: 'allmaps-' + meta.id, name: meta.label, role: 'overlay', type: 'xyz', url: S.allmapsTileUrl(meta.annotationUrl), bounds: item.bounds, maxzoom: 18, opacity: 70, alphaMode: 'multiply', attribution: 'Allmaps', infoUrl: meta.pageUrl, description: meta.detail, provider: 'allmaps' });
            } else {
                const lib = LIB.basemap.find((s) => s.id === item.useId);
                if (!lib) throw new Error(t(['This source is gone.', 'Această sursă nu mai există.']));
                source = addRaster(lib);
            }
        }
        state.visible[source.id] = true;
        save();
        renderAll();
        return Promise.resolve({ ok: true, message: t(ON_MAP) });
    }
    function useLayer(id) {
        const DL = registry();
        const def = DL && typeof DL.get === 'function' ? DL.get(id) : null;
        if (!def) throw new Error(t(['This layer is not in the catalogue.', 'Acest strat nu este în catalog.']));
        if (DL.is2dActive(def)) return t(['Already on the map.', 'Deja pe hartă.']);
        const ui = def.ui || {};
        let el = null;
        try { el = ui.toggle ? document.getElementById(ui.toggle) : ui.selector ? document.querySelector(ui.selector) : null; } catch (e) { el = null; }
        // The layer's own switch, so the Layers panel's rules (Premium among them) decide.
        if (el && el.type === 'checkbox' && !el.disabled) {
            el.click();
            if (DL.is2dActive(def)) return { ok: true, message: t(['Switched on: ', 'Activat: ']) + S.defTitle(def, lang()) };
            if (el.closest('.transp-layer-row[data-category="premium"]') && !window._dlIsPremium?.()) return { ok: false, message: t(['A Premium layer: the Layers panel asks for Premium.', 'Strat Premium: panoul Straturi cere Premium.']) };
            return { ok: false, message: t(['It stayed off: the Layers panel did not allow it.', 'A rămas oprit: panoul Straturi nu a permis.']) };
        }
        document.getElementById('transpTab')?.click();
        return { ok: false, message: t(['No switch of its own: turn it on in the Layers panel.', 'Fără comutator propriu: activează-l din panoul Straturi.']) };
    }

    /* ── the tree ──────────────────────────────────────────────────────── */
    function renderTree() {
        const g = groups();
        const words = S.queryWords(coverage.filter || '');
        const picks = new Set(coverage.picks);
        const matches = (leaf) => !words.length || words.every((w) => squash(leaf.label + ' ' + (leaf.detail || '')).includes(w));
        const countOf = (leaf) => S.formatItemCount(S.footprintLeafItems(picks.has(leaf.id), counts.get(leaf.id) && counts.get(leaf.id).loading, counts.get(leaf.id) && counts.get(leaf.id).done));
        tree.replaceChildren();
        const groupEl = (group) => {
            const leaves = group.leaves.filter(matches);
            const children = g.filter((x) => x.parent === group.key).map(groupEl).filter(Boolean);
            if (words.length && !leaves.length && !children.length) return null;
            const all = S.groupLeaves(g, group.key);
            const picked = all.filter((l) => picks.has(l.id)).length;
            const details = h('details', { class: 'ts-cov-group', 'data-key': group.key, open: words.length ? true : openGroups.has(group.key) });
            details.addEventListener('toggle', () => { if (details.open) openGroups.add(group.key); else openGroups.delete(group.key); });
            const box = h('input', { type: 'checkbox', checked: all.length > 0 && picked === all.length, indeterminate: picked > 0 && picked < all.length, 'aria-label': group.label, onchange: () => setPick(group.key, box.checked) });
            box.addEventListener('click', (event) => event.stopPropagation());
            const total = S.formatItemCount(S.aggregateItems(all.map((l) => S.footprintLeafItems(picks.has(l.id), counts.get(l.id) && counts.get(l.id).loading, counts.get(l.id) && counts.get(l.id).done))));
            const body = h('div', { class: 'ts-cov-leaves' });
            if (group.note) body.append(h('p', { class: 'ts-src-note', text: group.note }));
            leaves.forEach((leaf) => {
                const row = h('div', { class: 'ts-cov-leaf' });
                const cb = h('input', { type: 'checkbox', checked: picks.has(leaf.id), 'data-leaf': leaf.id, 'aria-label': leaf.label, onchange: () => setPick(leaf.id, cb.checked) });
                row.append(h('label', {}, cb, h('i', { class: 'ts-dot', style: 'background:' + leaf.color }), h('span', { class: 'ts-src-name', text: leaf.label, title: leaf.label }), leaf.detail ? h('small', { text: leaf.detail }) : null));
                const count = countOf(leaf);
                if (count) row.append(h('span', { class: 'ts-src-badge', text: count }));
                if (errors.has(leaf.id)) row.append(h('span', { class: 'ts-error', text: errors.get(leaf.id), title: errors.get(leaf.id) }));
                if (leaf.bounds) row.append(iconButton('pin', t(['Zoom to its extent', 'Mărește la extinderea sa']), () => fit(leaf.bounds)));
                body.append(row);
            });
            children.forEach((child) => body.append(child));
            details.append(h('summary', {}, box, h('i', { class: 'ts-dot', style: 'background:' + group.color }), h('span', { class: 'ts-src-name', text: group.label }), total ? h('span', { class: 'ts-src-badge', text: total }) : null), body);
            return details;
        };
        [['Terrain', ['Terrain', 'Teren']], ['Static', ['Basemaps · Static', 'Hărți de bază · statice']], ['Historical', ['Basemaps · Historical', 'Hărți de bază · istorice']]].forEach(([key, pair]) => {
            const roots = g.filter((x) => x.section === key && !x.parent).map(groupEl).filter(Boolean);
            if (roots.length) tree.append(h('div', { class: 'ts-src-heading', text: t(pair) }), ...roots);
        });
    }

    /* ── Source info ───────────────────────────────────────────────────── */
    const infoBody = h('div', { class: 'ts-src-infos' });
    function renderInfo() {
        infoBody.replaceChildren();
        const base = currentBase();
        if (customBasemapOn()) state.rasters.filter((r) => r.role === 'basemap' && state.visible[r.id]).forEach((r) => infoBody.append(sourceBlock(rasterEntry(r))));
        else if (BM && base !== 'none' && base !== 'local' && BM.source(base)) infoBody.append(sourceBlock(basemapEntry(base)));
        state.rasters.filter((r) => r.role === 'overlay' && state.visible[r.id]).forEach((r) => infoBody.append(sourceBlock(rasterEntry(r))));
        const terrain = currentTerrain();
        if (terrain) infoBody.append(sourceBlock(terrainEntry(terrain)));
    }

    /* ── the section ───────────────────────────────────────────────────── */
    let basemapFold = null;
    /* The capture dates and the date lists are asked for only while the
     * Basemaps fold is really on screen (the viewer's isOpen). */
    const basemapFoldOpen = () => !!basemapFold && basemapFold.open && basemapFold.getClientRects().length > 0;
    const fold = (pair, ...kids) => { const el = h('details', { class: 'ts-src-sub' }); el.append(h('summary', {}, text(pair)), ...kids); return el; };
    const row = (...kids) => h('div', { class: 'ts-src-bar' }, kids);
    const switchRow = (key, pair, tip, after) => {
        const box = h('input', { type: 'checkbox', checked: !!coverage[key], onchange: () => { coverage[key] = box.checked; save(); if (after) after(); } });
        return h('label', { class: 'ts-src-switch', title: tip }, box, text(pair));
    };
    const controls = h('details', { class: 'ts-src-controls' },
        h('summary', {}, text(['Controls', 'Comenzi'])),
        row(shownLabel, button(['none', 'niciunul'], () => { coverage.picks = []; save(); writeUrl(); renderTree(); refreshCoverage(); }), button(['clear', 'șterge'], () => { coverage.filter = ''; covFilter.value = ''; save(); renderTree(); })),
        switchRow('follow', ['Follow the view', 'Urmează vizualizarea'], t(['Off: the catalogs are not asked again as the map moves.', 'Oprit: cataloagele nu mai sunt întrebate când harta se mișcă.']), () => { if (coverage.follow) refreshCoverage(); }),
        switchRow('outlines', ['Outlines only', 'Doar contururi'], t(['Draw the footprints as outlines, with no fill.', 'Desenează amprentele doar ca contururi, fără umplere.']), renderLayer),
        switchRow('join', ['Picks join my sources', 'Alegerile intră în sursele mele'], t(['On: a library dataset you tick here is also added to your sources, ready to use.', 'Pornit: un set din bibliotecă pe care îl bifezi aici este adăugat și în sursele tale, gata de folosire.'])),
        switchRow('extents', ["Active sources' extents", 'Extinderile surselor active'], t(['Outline what the active terrain source and the visible rasters cover.', 'Conturează ce acoperă sursa de teren activă și rasterele vizibile.']), refreshCoverage),
        h('label', { class: 'ts-src-inline' }, text(['Outline width', 'Lățimea conturului']), h('input', { type: 'range', min: 1, max: 5, step: 0.5, value: coverage.width, 'aria-label': t(['Outline width', 'Lățimea conturului']), oninput: (event) => { coverage.width = Number(event.target.value); save(); renderLayer(); } })));
    const catalogs = h('details', { class: 'ts-src-controls', open: true },
        h('summary', {}, text(['Catalogs', 'Cataloage'])),
        row(button(['Expand all', 'Extinde tot'], () => tree.querySelectorAll('details').forEach((d) => { d.open = true; })), button(['Fold all', 'Restrânge tot'], () => tree.querySelectorAll('details').forEach((d) => { d.open = false; }))),
        tree);
    const coverageBody = h('div', { class: 'ts-src-coverage' },
        fold(['Coverage overlays', 'Suprapuneri de acoperire'], covFilter, controls, catalogs,
            row(resultsTitle, h('label', { class: 'ts-src-switch' }, centreOnly, text(['Centre only', 'Doar centrul']))), resultsFilter, resultsBody),
        fold(['Source info', 'Informații sursă'], infoBody));
    section.classList.add('ts-sources');
    section.append(h('summary', {}, text(['Sources', 'Surse'])),
        fold(['Terrain', 'Teren'], terrainList,
            row(terrainFilter),
            row(button(['Library', 'Bibliotecă'], () => openLibrary('terrain')), button(['Add Terrain', 'Adaugă teren'], () => openForm('terrain')), editTerrainButton,
                button(['Remove all', 'Elimină tot'], () => { state.terrains = []; save(); if (String(state.terrain).startsWith('custom:')) selectTerrain(builtinTerrains()[0]?.id || '', false); renderAll(); })),
            terrainStatus,
            h('p', { class: 'ts-src-note', text: t(['The elevation source feeds the 2D terrain overlays (hillshade, hypso, analysis, relief). The 3D terrain mesh keeps the provider it was opened with.', 'Sursa de elevație alimentează suprapunerile 2D (umbrire, hipsometrie, analiză, relief). Rețeaua 3D păstrează furnizorul cu care a fost deschisă.']) })),
        basemapFold = fold(['Basemaps and Overlays', 'Hărți de bază și suprapuneri'],
            h('div', { class: 'ts-src-heading', text: t(['Default Basemaps', 'Hărți de bază implicite']) }), basemapRows,
            row(h('label', { class: 'ts-src-inline' }, text(['Basemap opacity', 'Opacitatea hărții de bază']), basemapOpacity)),
            h('p', { class: 'ts-src-note', text: t(['DetectLab shows one map: the side-by-side split view of basemaps is not available here.', 'DetectLab afișează o singură hartă: vizualizarea alăturată a mai multor hărți de bază nu este disponibilă aici.']) }),
            h('div', { class: 'ts-src-heading', text: t(['Raster basemaps', 'Hărți de bază raster']) }), rasterLists.basemap,
            h('div', { class: 'ts-src-heading', text: t(['Raster overlays', 'Suprapuneri raster']) }), rasterLists.overlay,
            row(h('label', { class: 'ts-src-inline' }, text(['All overlays opacity', 'Opacitatea tuturor suprapunerilor']), globalOpacity)),
            row(button(['Library', 'Bibliotecă'], () => openLibrary('basemap')), button(['Add Basemap', 'Adaugă hartă de bază'], () => openForm('basemap')), button(['Add Overlay', 'Adaugă suprapunere'], () => openForm('overlay')), editRasterButton, removePaper),
            h('p', { class: 'ts-src-note', text: t(['A basemap or overlay that is switched off is not on the map and loads no tiles.', 'O hartă de bază sau o suprapunere oprită nu este pe hartă și nu încarcă plăci.']) })),
        (() => { const el = fold(['Sources Coverage', 'Acoperirea surselor'], coverageBody); el.querySelector('summary').append(master); return el; })());
    // The Raster Basemap mode's own settings (js/visualization-modes.js) live
    // with the basemaps: the fold before Sources Coverage.
    const modeFold = section.querySelector('#vm-base-fold');
    if (modeFold) {
        const folds = section.querySelectorAll(':scope > details');
        folds[folds.length - 2].append(modeFold);
    }

    function renderAll() {
        invalidateGroups();
        // The elevation selects of the Visualization fold list the sources of
        // your own too, and are only rebuilt when that fold refreshes.
        if (window.DetectLabVisualization) window.DetectLabVisualization.sync();
        syncRasters();
        renderTerrain();
        renderBasemaps();
        if (window.DetectLabVectorBasemap) window.DetectLabVectorBasemap.mount(vectorBasemapBox);
        renderRasters();
        renderTree();
        renderInfo();
        if (coverage.on) refreshCoverage(); else renderResults();
    }
    let observed = null;
    function onBaseLayers() {
        const base = currentBase();
        // A default basemap was chosen while a raster basemap of your own was
        // on (in the fold): the raster makes way for it. "None" in the fold is
        // the raster's own doing (applyBaseVisibility) and leaves it alone.
        if (customBasemapOn() && baseSelect()?.value !== 'none') {
            state.rasters.forEach((r) => { if (r.role === 'basemap') state.visible[r.id] = false; });
            save();
            hiddenBase = '';
            syncRasters();
            renderRasters();
        }
        state.base = { key: base };
        save();
        showInFold(base);
        renderBasemaps();
        renderInfo();
        scheduleDates();
    }
    function sync() {
        const m = map();
        if (m && m !== observed) {
            observed = m;
            m.on('moveend zoomend', onView);
            m.on('moveend', scheduleDates);
            m.on('mousemove', onMove);
            m.on('mouseout', hideHover);
            m.on('click', onClick);
            m.on('layeradd layerremove', (event) => {
                if (event.layer && event.layer.options && event.layer.options.pane === 'pane_satellite') queueMicrotask(onBaseLayers);
            });
            m.getContainer().append(hover);
            state.base = { key: currentBase() };
            syncRasters();
        }
        const select = shadeSelect();
        if (select && select.value && select.value !== state.terrain && terrainEntries().some((e) => e.id === select.value)) state.terrain = select.value;
        renderBasemaps();
        renderInfo();
    }
    function translate() {
        for (const [el, pair] of captions) {
            if (el.dataset.placeholderPair) el.placeholder = t(pair);
            else el.textContent = t(pair);
        }
        for (const [el, pair] of labels) el.setAttribute('aria-label', t(pair));
        renderAll();
    }
    try {
        const fromUrl = new URLSearchParams(location.search).get('coverage');
        if (fromUrl) coverage.picks = S.parseSelection(fromUrl, groups());
    } catch (e) { /* no address to read */ }
    const wanted = state.terrain;
    if (wanted && wanted !== (shadeSelect() || {}).value && terrainEntries().some((e) => e.id === wanted)) selectTerrain(wanted, false);
    shadeSelect()?.addEventListener('change', () => {
        const id = shadeSelect().value;
        // A LiDAR layer is not an elevation source (the Hillshade row draws it;
        // every other mode keeps the terrain): the sheet keeps the terrain it had.
        if (terrainEntries().some((e) => e.id === id)) {
            state.terrain = id;
            save();
        }
        renderTerrain();
        renderInfo();
        if (coverage.on && coverage.extents) refreshCoverage();
    });
    baseSelect()?.addEventListener('change', () => queueMicrotask(() => { renderBasemaps(); renderInfo(); scheduleDates(); }));
    for (const el of [section, basemapFold]) el?.addEventListener('toggle', () => { if (basemapFoldOpen()) scheduleDates(); });
    /* A Wayback release is resolved long after the row was drawn: the status
     * line follows it without rebuilding the picker under the user's hand. */
    BM?.onChange((key) => { if (key === 'wayback') renderHistoricalStatus(); });
    baseRange()?.addEventListener('input', () => { const range = baseRange(); if (range) basemapOpacity.value = range.value; });
    renderAll();
    return { sync, translate };
};

/* Pure boundary-plan math, exposed for test-raster-zoom-clamp.js. */
window.initTerrainSources._xyzBoundaryPlan = xyzBoundaryPlan;
