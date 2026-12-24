/* ==========================================================================
 * DetectLab Tools — the Drawing tool's engine.
 *
 *   window.DetectLabToolsDrawing
 *     state                     layers, features, mode, iterator (read-only)
 *     subscribe(fn)             anything changed: fn(reason)
 *     init() / ensure()         restore what was kept; ensure() also loads
 *                               Terra Draw and attaches it to the map on screen
 *     setMode(mode) / setIdle(on) / claimsClicks() / linkedActive()
 *     layers: addLayer, removeLayer, renameLayer, setActiveLayer,
 *             setLayerHidden, setLayerColor, setLayerStrokeWidth
 *     setVisible, setOpacity, setMultiLayer, setEdit, setPersist
 *     snapshot() / restoreSnapshot(snap)   the kept copy, for per-user cloud sync
 *     importFile(file) / importUrl(url, keepInLink) / exportBlob(scope)
 *     featureCount(layerId) / layerFeatures(layerId) / zoomToLayer(id)
 *     deleteFeature(id)
 *     iterator: iteratorStart / iteratorStop / iteratorStep / iteratorSet /
 *               iteratorList / iteratorSetZoom / iteratorSetSort /
 *               iteratorSetFilter / iteratorDelete
 *     pure                      the layer, style, link and iterator rules
 *
 * Terra Draw (js/vendor/terra-draw.umd.js, MIT) holds the features of the map
 * on screen; this module keeps the layers they belong to, their styling, the
 * import and export, the Feature Iterator and what is remembered between
 * visits. One instance at a time: the drawings move with the view (2D ⇄ 3D).
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/TerraDrawSystem.tsx (layers, mode styles,
 * import / export, the Feature Iterator), lib/drawing-link-rule.ts and
 * lib/feature-iterator-link.ts.
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsDrawing = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    const F = (root && root.DetectLabToolsDrawingFormat) || null;
    const M = (root && root.DetectLabToolsMap) || null;
    const FALLBACK_STORE = {
        get: () => Promise.resolve(undefined),
        set: () => Promise.resolve(false),
        remove: () => Promise.resolve(false),
        keys: () => Promise.resolve([]),
        prefs: { get: (key, fallback) => fallback, set: () => false, remove() {} }
    };
    const S = (root && root.DetectLabToolsStore) || FALLBACK_STORE;
    const BASE = ((root && root.document && root.document.currentScript && root.document.currentScript.src) || '').replace(/[^/]*$/, 'vendor/');

    const PALETTE = ['#3b82f6ff', '#ef4444ff', '#22c55eff', '#f59e0bff', '#a855f7ff', '#06b6d4ff'];
    const SELECT_ACCENT = '#f59e0b';
    const ITERATOR_ACCENT = '#f59e0b';
    /* An area's interior is drawn at half the layer's fill alpha, so the map
     * under it shows through; points, lines and outlines keep the full alpha. */
    const AREA_FILL_OPACITY = 0.5;
    /* terra-draw's default pointerDistance is 40 px: any click that close to
     * the previous vertex is swallowed and one that close to the closing point
     * finishes the shape. 8 px while drawing; select keeps a slightly larger
     * grab radius for vertex handles. */
    const DRAW_POINTER_DISTANCE = 8;
    const SELECT_POINTER_DISTANCE = 12;
    const IDLE_MODE = 'static';
    const MODES = ['select', 'point', 'linestring', 'polygon', 'rectangle', 'circle'];
    const CHUNK = 2000;
    const KEY_PREFIX = 'drawing.layer.';
    const GUIDANCE_KEYS = ['selectionPoint', 'midPoint', 'closingPoint', 'coordinatePoint', 'snappingPoint'];

    /* ══════════════════════════════════════════════════════════════════════
     *  Pure rules
     * ══════════════════════════════════════════════════════════════════════ */

    let idCounter = 0;
    function newId(prefix) {
        return prefix + Date.now().toString(36) + '-' + (++idCounter).toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    }
    /** A random UUID (version 4): terra-draw's default id strategy accepts
     *  nothing else for a feature added from outside. */
    function uuid() {
        try {
            if (root && root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
        } catch (e) { /* fall through */ }
        const bytes = new Uint8Array(16);
        try {
            if (root && root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(bytes);
            else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        } catch (e) {
            for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
    }

    /* ── layers ─────────────────────────────────────────────────────────── */

    /** 8-digit hex (#rrggbbaa) → the 6-digit colour Terra Draw wants and the
     *  opacity the alpha channel carries. */
    function splitHexAlpha(hex) {
        const text = String(hex || '');
        const color = text.length >= 7 ? text.slice(0, 7) : text;
        const alphaHex = text.length >= 9 ? text.slice(7, 9) : 'ff';
        const parsed = parseInt(alphaHex, 16);
        return { color, opacity: Number.isFinite(parsed) ? parsed / 255 : 1 };
    }
    /** Darkens the RGB part of a (possibly alpha-carrying) hex colour by
     *  `amount` (0–1), keeping the alpha channel untouched. */
    function darkenHex(hex, amount) {
        const split = splitHexAlpha(hex);
        const factor = 1 - amount;
        const channel = (n) => Math.round(Math.max(0, Math.min(255, n)) * factor).toString(16).padStart(2, '0');
        const r = parseInt(split.color.slice(1, 3), 16);
        const g = parseInt(split.color.slice(3, 5), 16);
        const b = parseInt(split.color.slice(5, 7), 16);
        return '#' + channel(r) + channel(g) + channel(b) + Math.round(split.opacity * 255).toString(16).padStart(2, '0');
    }
    function isHexColor(value) {
        return typeof value === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value);
    }
    /** A new layer, with the next colour of the palette. */
    function makeLayer(index, name, id) {
        const fillColor = PALETTE[index % PALETTE.length];
        return { id: id || newId('L'), name: name || 'Layer ' + (index + 1), fillColor, strokeColor: darkenHex(fillColor, 0.2), strokeWidth: 2 };
    }
    /* Fixed id: the layer a user draws into before ever touching the layer
     * controls is the same layer on every visit, so what was drawn into it is
     * found again. */
    const DEFAULT_LAYER = { id: 'default-layer', name: 'Layer 1', fillColor: PALETTE[0], strokeColor: darkenHex(PALETTE[0], 0.2), strokeWidth: 2 };
    /** The layer a feature renders as: its own, else the first (legacy
     *  features and files that name a layer this session does not have). */
    function resolveLayer(layers, feature) {
        const id = feature && feature.properties ? feature.properties.layerId : undefined;
        return layers.find((l) => l.id === id) || layers[0] || DEFAULT_LAYER;
    }
    function layerIdOf(layers, feature) {
        return resolveLayer(layers, feature).id;
    }

    /**
     * The per-layer styling of every mode. fillColor is the "marker fill" — a
     * point's own dot, a polygon's interior, a drawn circle's interior, AND a
     * linestring's only colour; strokeColor is the outline drawn around fill
     * shapes; strokeWidth is that outline's thickness and the linestring's own
     * width. A hidden layer (or hidden drawings) is drawn at zero opacity AND
     * zero width — opacity alone leaves a 1 px hairline on some GPUs, width
     * alone leaves polygon fills.
     */
    function buildModeStyles(layers, visible, opacity) {
        const shown = visible !== false;
        const alpha = opacity === null || opacity === undefined ? 1 : opacity;
        const layerOf = (feature) => resolveLayer(layers, feature);
        const hiddenOf = (feature) => !shown || !!layerOf(feature).hidden;
        const fillOf = (feature) => splitHexAlpha(layerOf(feature).fillColor).color;
        const fillOpacityOf = (feature) => (hiddenOf(feature) ? 0 : splitHexAlpha(layerOf(feature).fillColor).opacity * alpha);
        const areaFillOpacityOf = (feature) => fillOpacityOf(feature) * AREA_FILL_OPACITY;
        const strokeOf = (feature) => splitHexAlpha(layerOf(feature).strokeColor).color;
        const strokeOpacityOf = (feature) => (hiddenOf(feature) ? 0 : splitHexAlpha(layerOf(feature).strokeColor).opacity * alpha);
        const strokeWidthOf = (feature) => (hiddenOf(feature) ? 0 : layerOf(feature).strokeWidth);
        const pointWidthOf = (feature) => (hiddenOf(feature) ? 0 : 6);
        return {
            point: {
                pointColor: fillOf, pointOpacity: fillOpacityOf, pointWidth: pointWidthOf,
                pointOutlineColor: strokeOf, pointOutlineOpacity: strokeOpacityOf, pointOutlineWidth: strokeWidthOf
            },
            linestring: { lineStringColor: fillOf, lineStringOpacity: fillOpacityOf, lineStringWidth: strokeWidthOf },
            polygon: { fillColor: fillOf, fillOpacity: areaFillOpacityOf, outlineColor: strokeOf, outlineOpacity: strokeOpacityOf, outlineWidth: strokeWidthOf },
            rectangle: { fillColor: fillOf, fillOpacity: areaFillOpacityOf, outlineColor: strokeOf, outlineOpacity: strokeOpacityOf, outlineWidth: strokeWidthOf },
            circle: { fillColor: fillOf, fillOpacity: areaFillOpacityOf, outlineColor: strokeOf, outlineOpacity: strokeOpacityOf, outlineWidth: strokeWidthOf },
            /* A selected feature is a saturated accent stroke, wider than the
             * layer's, with the vertex and midpoint handles in the same accent. */
            select: {
                selectedPointColor: fillOf, selectedPointOpacity: fillOpacityOf, selectedPointWidth: (f) => pointWidthOf(f) + 2,
                selectedPointOutlineColor: SELECT_ACCENT, selectedPointOutlineOpacity: strokeOpacityOf, selectedPointOutlineWidth: (f) => strokeWidthOf(f) + 2,
                selectedLineStringColor: SELECT_ACCENT, selectedLineStringOpacity: fillOpacityOf, selectedLineStringWidth: (f) => strokeWidthOf(f) + 2,
                selectedPolygonColor: fillOf, selectedPolygonFillOpacity: areaFillOpacityOf,
                selectedPolygonOutlineColor: SELECT_ACCENT, selectedPolygonOutlineOpacity: strokeOpacityOf, selectedPolygonOutlineWidth: (f) => strokeWidthOf(f) + 2,
                selectionPointColor: '#ffffff', selectionPointOutlineColor: SELECT_ACCENT, selectionPointWidth: 5, selectionPointOutlineWidth: 2,
                midPointColor: SELECT_ACCENT, midPointOutlineColor: '#ffffff', midPointWidth: 4, midPointOutlineWidth: 1
            }
        };
    }

    /** terra-draw's snapshot also holds its guidance features (selection and
     *  mid-points, a polygon's closing point, coordinate and snapping
     *  points). They are not the user's drawing: never counted, exported or
     *  stored; nor are terra-draw's own flags on the user's features. */
    function userFeatures(snapshot) {
        const out = [];
        (snapshot || []).forEach((feature) => {
            if (!feature || !feature.geometry || !feature.properties) return;
            if (GUIDANCE_KEYS.some((key) => feature.properties[key])) return;
            const properties = {};
            Object.keys(feature.properties).forEach((key) => {
                if (F && F.RESERVED.indexOf(key) !== -1 && key !== 'mode' && key !== 'layerId') return;
                properties[key] = feature.properties[key];
            });
            out.push({ type: 'Feature', id: feature.id, geometry: feature.geometry, properties });
        });
        return out;
    }

    /* ── links ──────────────────────────────────────────────────────────── */

    /** Whether the page was opened from a link carrying its own state: a
     *  query, on a fresh navigation (a reload or a back/forward step keeps
     *  what the page had). */
    function openedFromLink(search, navigationType) {
        const query = String(search || '').replace(/^\?/, '');
        return query.length > 0 && navigationType !== 'reload' && navigationType !== 'back_forward';
    }
    /**
     * Which remembered layers a page shows when it opens, once per load:
     * - opened from a link that carries its own state: the layers that link's
     *   drawingUrl names are on; every other remembered layer stays in the
     *   list, switched off, and a linked one is not fetched until it is on;
     * - a reload, a back/forward step or the bare address: the layers as they
     *   were left, the linked ones that are on fetched again.
     * The untouched default layer is left alone.
     */
    function applyDrawingLinkRule(layers, opts) {
        let changed = false;
        const out = layers.map((layer) => {
            if (!opts.fromLink || (opts.isUntouchedDefault && opts.isUntouchedDefault(layer))) return layer;
            const named = !!layer.sourceUrl && opts.linkUrls.includes(layer.sourceUrl);
            if (named === !layer.hidden) return layer;
            changed = true;
            const next = Object.assign({}, layer);
            if (named) delete next.hidden;
            else next.hidden = true;
            return next;
        });
        const restoreUrls = out.filter((l) => l.sourceUrl && !l.hidden && !opts.linkUrls.includes(l.sourceUrl)).map((l) => l.sourceUrl);
        return { layers: out, restoreUrls, changed };
    }
    /** The ?drawingUrl= addresses the page was opened with, in link order. */
    function linkDrawingUrls(params) {
        const raw = params.get('drawingUrl');
        if (!raw) return [];
        return raw.split(',').map((s) => s.split('%2C').join(',').trim()).filter(Boolean);
    }
    /** A link that starts the Feature Iterator. */
    function linkStartsIterator(params) {
        return params.get('scrollTo') === 'featureIterator' || params.has('iteratorLayer') || params.has('iteratorIndex') || params.has('iteratorFeature');
    }
    /** The layer a link starts the Feature Iterator on, or undefined to wait
     *  (its features are not loaded yet). Never a layer this browser kept
     *  from an earlier visit unless the link names it. */
    function pickLinkIteratorLayer(layers, hasFeatures, link) {
        const wanted = link.iteratorLayer ? String(link.iteratorLayer).trim() : '';
        if (wanted) {
            const named = layers.find((l) => l.id === wanted || l.sourceUrl === wanted || l.name.trim().toLowerCase() === wanted.toLowerCase());
            return named && hasFeatures(named) ? named : undefined;
        }
        if (link.drawingUrls.length > 0) {
            for (const url of link.drawingUrls) {
                const layer = layers.find((l) => l.sourceUrl === url);
                if (layer && hasFeatures(layer)) return layer;
            }
            return undefined;
        }
        return layers.find(hasFeatures);
    }
    /** `?iteratorFeature=` → the index of that feature in the walked list, or
     *  -1. `property:value` matches a property (compared as text; the first
     *  `:` splits, so a value may hold colons); a bare value matches the
     *  feature's id, then an `id`, `name` or `title` property. */
    function findIteratorFeature(features, spec) {
        const text = String(spec);
        const i = text.indexOf(':');
        if (i > 0) {
            const k = text.slice(0, i), v = text.slice(i + 1);
            const at = features.findIndex((f) => f.properties && f.properties[k] !== undefined && f.properties[k] !== null && String(f.properties[k]) === v);
            if (at !== -1) return at;
        }
        const byId = features.findIndex((f) => f.id !== undefined && String(f.id) === text);
        if (byId !== -1) return byId;
        for (const k of ['id', 'name', 'title']) {
            const at = features.findIndex((f) => f.properties && f.properties[k] !== undefined && f.properties[k] !== null && String(f.properties[k]) === text);
            if (at !== -1) return at;
        }
        return -1;
    }

    /* ── the Feature Iterator's list ────────────────────────────────────── */

    /** The numeric properties an iterator can order by (the first 200
     *  features are looked at). */
    function iteratorSortKeys(features) {
        const keys = new Set();
        features.slice(0, 200).forEach((f) => {
            Object.keys((f && f.properties) || {}).forEach((k) => {
                if (typeof f.properties[k] === 'number' && Number.isFinite(f.properties[k])) keys.add(k);
            });
        });
        return [...keys];
    }
    /** One value of a text property that takes few distinct values (a status,
     *  a class), as "property:value" with its count. */
    function iteratorFilterOptions(features) {
        const counts = new Map();
        features.forEach((f) => {
            Object.keys((f && f.properties) || {}).forEach((k) => {
                const v = f.properties[k];
                if (typeof v !== 'string' || !v || k === 'mode' || k === 'layerId') return;
                let m = counts.get(k);
                if (!m) { m = new Map(); counts.set(k, m); }
                if (m.size <= 40) m.set(v, (m.get(v) || 0) + 1);
            });
        });
        const out = [];
        counts.forEach((m, k) => {
            if (m.size < 2 || m.size > 40) return;
            [...m].sort((a, b) => b[1] - a[1]).forEach(([v, n]) => out.push({ id: k + ':' + v, label: k + ': ' + v + ' (' + n + ')' }));
        });
        return out;
    }
    /** What the iterator walks: the layer's features, narrowed by the filter
     *  (it narrows what is walked, not what is drawn), ordered by a numeric
     *  property — highest first unless `asc`; features without it go last. */
    function iteratorFeatures(features, opts) {
        let list = features;
        const filter = opts && opts.filter;
        if (filter && iteratorFilterOptions(features).some((o) => o.id === filter)) {
            const i = filter.indexOf(':'), k = filter.slice(0, i), v = filter.slice(i + 1);
            list = list.filter((f) => f.properties && f.properties[k] === v);
        }
        const sort = opts && opts.sort;
        if (!sort || !iteratorSortKeys(list).includes(sort)) return list;
        const asc = !!(opts && opts.asc);
        const missing = asc ? Infinity : -Infinity;
        const value = (f) => {
            const v = f.properties ? f.properties[sort] : undefined;
            return typeof v === 'number' && Number.isFinite(v) ? v : missing;
        };
        return list.slice().sort((a, b) => (asc ? value(a) - value(b) : value(b) - value(a)) || 0);
    }

    const pure = {
        PALETTE,
        DEFAULT_LAYER,
        splitHexAlpha,
        darkenHex,
        isHexColor,
        makeLayer,
        resolveLayer,
        layerIdOf,
        buildModeStyles,
        userFeatures,
        openedFromLink,
        applyDrawingLinkRule,
        linkDrawingUrls,
        linkStartsIterator,
        pickLinkIteratorLayer,
        findIteratorFeature,
        iteratorSortKeys,
        iteratorFilterOptions,
        iteratorFeatures
    };

    /* ══════════════════════════════════════════════════════════════════════
     *  The engine
     * ══════════════════════════════════════════════════════════════════════ */

    const state = {
        layers: [Object.assign({}, DEFAULT_LAYER)],
        activeLayerId: DEFAULT_LAYER.id,
        visible: true,
        opacity: 1,
        multiLayer: true,
        edit: false,
        mode: 'select', // the mode picked by the user
        idle: false, // another click tool has the map: the drawings wait
        features: [],
        loading: {}, // sourceUrl → true while a linked layer is fetched
        failed: {}, // sourceUrl → why it could not be fetched
        iterator: { layerId: null, index: 0, zoom: null, sort: null, asc: false, filter: null },
        pending: false, // Terra Draw is loading / attaching
        error: null
    };
    const listeners = new Set();
    let instance = null; // { draw, adapter, map, kind, tdCursor, hover, onHover }
    let initPromise = null;
    let attachToken = 0;
    let wanted = false;
    let libsPromise = null;
    let syncTimer = null;
    let lastSyncMs = 0;
    let persistTimer = null;
    let savedJson = {};
    const loadedUrls = new Set();
    let linkStart = null; // { index?, feature? } from the link, until the iterator first runs
    let linkIteratorDone = false;
    let linkParams = null;
    let onClaim = null;

    function emit(reason) {
        listeners.forEach((fn) => {
            try { fn(reason); } catch (error) { console.error('[Tools] drawing listener failed:', error); }
        });
    }
    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
    function navigationType() {
        try {
            const entry = root.performance && root.performance.getEntriesByType && root.performance.getEntriesByType('navigation')[0];
            return entry ? entry.type : undefined;
        } catch (e) {
            return undefined;
        }
    }
    function urlParams() {
        if (!linkParams) {
            try { linkParams = new URLSearchParams(root.location ? root.location.search : ''); } catch (e) { linkParams = new URLSearchParams(''); }
        }
        return linkParams;
    }

    /* ── what is remembered ─────────────────────────────────────────────── */

    function loadPrefs() {
        const stored = S.prefs.get('drawing.layers', null);
        if (Array.isArray(stored) && stored.length) {
            const layers = stored.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string' && isHexColor(l.fillColor) && isHexColor(l.strokeColor));
            if (layers.length) state.layers = layers.map((l) => Object.assign({}, l));
        }
        const active = S.prefs.get('drawing.activeLayerId', null);
        state.activeLayerId = state.layers.some((l) => l.id === active) ? active : state.layers[0].id;
        state.visible = S.prefs.get('drawing.visible', true) !== false;
        const opacity = Number(S.prefs.get('drawing.opacity', 1));
        state.opacity = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
        state.multiLayer = S.prefs.get('drawing.multiLayer', true) !== false;
        state.edit = S.prefs.get('drawing.edit', false) === true;
    }
    function savePrefs() {
        S.prefs.set('drawing.layers', state.layers);
        S.prefs.set('drawing.activeLayerId', state.activeLayerId);
        S.prefs.set('drawing.visible', state.visible);
        S.prefs.set('drawing.opacity', state.opacity);
        S.prefs.set('drawing.multiLayer', state.multiLayer);
        S.prefs.set('drawing.edit', state.edit);
    }
    function persistEnabled() {
        return S.prefs.get('drawing.persist', true) !== false;
    }
    async function hydrate() {
        if (!persistEnabled()) return;
        const keys = await S.keys(KEY_PREFIX);
        const known = new Set(state.layers.map((l) => l.id));
        for (const key of keys) {
            const id = key.slice(KEY_PREFIX.length);
            if (!known.has(id)) { await S.remove(key); continue; }
            const record = await S.get(key);
            if (record && Array.isArray(record.features)) {
                record.features.forEach((feature) => {
                    if (feature && feature.geometry && feature.properties && feature.properties.layerId === id) state.features.push(feature);
                });
            }
        }
    }
    function schedulePersist() {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(persistNow, 1500);
    }
    async function persistNow() {
        persistTimer = null;
        if (!persistEnabled()) return;
        const live = new Set();
        for (const layer of state.layers) {
            if (layer.sourceUrl) continue; // a linked layer is fetched again, never stored
            const key = KEY_PREFIX + layer.id;
            live.add(key);
            const own = state.features.filter((f) => layerIdOf(state.layers, f) === layer.id);
            const json = JSON.stringify(own);
            if (json === savedJson[layer.id]) continue;
            const ok = await S.set(key, { id: layer.id, features: own, savedAt: Date.now() });
            if (ok) savedJson[layer.id] = json;
        }
        const keys = await S.keys(KEY_PREFIX);
        for (const key of keys) {
            if (live.has(key)) continue;
            await S.remove(key);
            delete savedJson[key.slice(KEY_PREFIX.length)];
        }
    }

    /* ── the address bar ────────────────────────────────────────────────── */

    function writeLink() {
        try {
            const url = new URL(root.location.href);
            const urls = state.layers.filter((l) => l.sourceUrl && !l.hidden).map((l) => l.sourceUrl);
            // A comma separates two addresses in the parameter; one inside an
            // address travels as %2C (linkDrawingUrls puts it back).
            if (urls.length) url.searchParams.set('drawingUrl', urls.map((u) => u.split(',').join('%2C')).join(','));
            else url.searchParams.delete('drawingUrl');
            const it = state.iterator;
            const set = (name, value) => (value === null || value === undefined || value === '' ? url.searchParams.delete(name) : url.searchParams.set(name, value));
            set('iteratorLayer', it.layerId);
            set('iteratorIndex', it.layerId ? String(it.index + 1) : null);
            set('iteratorSort', it.sort ? it.sort + (it.asc ? ':asc' : '') : null);
            set('iteratorFilter', it.filter);
            root.history.replaceState(null, '', url);
        } catch (e) { /* a sandboxed frame: the state stays in this browser */ }
    }

    /* ── Terra Draw ─────────────────────────────────────────────────────── */

    function inject(src) {
        return new Promise((resolve, reject) => {
            const script = root.document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = () => { script.remove(); resolve(); };
            script.onerror = () => { script.remove(); reject(new Error('Could not load ' + src)); };
            root.document.head.appendChild(script);
        });
    }
    function loadLibs() {
        if (root.terraDraw) return Promise.resolve(root.terraDraw);
        if (libsPromise) return libsPromise;
        libsPromise = inject(BASE + 'terra-draw.umd.js')
            .then(() => {
                /* The Leaflet adapter's UMD build reads the `leaflet` global. */
                root.leaflet = root.leaflet || root.L;
                return Promise.all([
                    inject(BASE + 'terra-draw-maplibre-gl-adapter.umd.js'),
                    inject(BASE + 'terra-draw-leaflet-adapter.umd.js')
                ]);
            })
            .then(() => {
                if (!root.terraDraw) throw new Error('Terra Draw did not start');
                return root.terraDraw;
            });
        libsPromise.catch(() => { libsPromise = null; });
        return libsPromise;
    }
    /** The 3D deck's style document must be in before a layer can be added. */
    async function waitForStyle(map, token) {
        for (let i = 0; i < 100; i++) {
            if (token !== attachToken) return;
            try {
                const style = map.getStyle && map.getStyle();
                if (style && Array.isArray(style.layers)) return;
            } catch (e) { /* not ready */ }
            await sleep(100);
        }
        throw new Error('The 3D map has no style to draw on');
    }
    function create(view) {
        const td = root.terraDraw;
        const is2d = view.kind === '2d';
        const inst = { draw: null, adapter: null, map: view.map, kind: view.kind, tdCursor: 'unset', hover: false, onHover: null };
        /* The MapLibre adapter's UMD build spells its class with a capital L
         * (TerraDrawMapLibreGLAdapter); older builds without it are accepted too. */
        const ml = root.terraDrawMaplibreGlAdapter || {};
        const MapLibreAdapter = ml.TerraDrawMapLibreGLAdapter || ml.TerraDrawMaplibreGlAdapter;
        inst.adapter = is2d
            ? new root.terraDrawLeafletAdapter.TerraDrawLeafletAdapter({ lib: root.L, map: view.map })
            : new MapLibreAdapter({ map: view.map });
        /* terra-draw's select mode sets a hover cursor only on the feature
         * that is ALREADY selected, and clears the cursor on every other
         * pointer move. Over any drawn feature in select mode this tool
         * claims a pointer whenever terra-draw has none of its own. */
        const setCursor = inst.adapter.setCursor.bind(inst.adapter);
        inst.adapter.setCursor = (cursor) => {
            inst.tdCursor = cursor;
            setCursor(cursor === 'unset' && inst.hover ? 'pointer' : cursor);
        };
        const styles = buildModeStyles(state.layers, state.visible, state.opacity);
        inst.draw = new td.TerraDraw({
            adapter: inst.adapter,
            modes: [
                new td.TerraDrawSelectMode({
                    flags: {
                        point: { feature: { draggable: true, coordinates: { draggable: true } } },
                        linestring: { feature: { draggable: true, coordinates: { draggable: true, deletable: true } } },
                        polygon: { feature: { draggable: true, coordinates: { draggable: true, deletable: true } } },
                        rectangle: { feature: { draggable: true, coordinates: { draggable: true } } },
                        circle: { feature: { draggable: true, coordinates: { draggable: true } } },
                        arbitrary: { feature: {} }
                    },
                    styles: styles.select,
                    pointerDistance: SELECT_POINTER_DISTANCE
                }),
                new td.TerraDrawPointMode({ styles: styles.point, pointerDistance: DRAW_POINTER_DISTANCE }),
                new td.TerraDrawLineStringMode({ styles: styles.linestring, pointerDistance: DRAW_POINTER_DISTANCE }),
                new td.TerraDrawPolygonMode({ styles: styles.polygon, pointerDistance: DRAW_POINTER_DISTANCE }),
                new td.TerraDrawRectangleMode({ styles: styles.rectangle, pointerDistance: DRAW_POINTER_DISTANCE }),
                new td.TerraDrawCircleMode({ styles: styles.circle, pointerDistance: DRAW_POINTER_DISTANCE })
            ]
        });
        inst.draw.on('change', (ids, type) => onChange(inst, ids, type));
        inst.draw.on('select', (id) => onSelect(inst, id));
        inst.draw.start();
        let lastHover = 0;
        inst.onHover = (event) => {
            const now = Date.now();
            if (now - lastHover < 50) return;
            lastHover = now;
            let hit = false;
            if (!state.idle && inst.draw.getMode() === 'select') {
                const at = is2d ? event.latlng : event.lngLat;
                try {
                    hit = inst.draw.getFeaturesAtLngLat({ lng: at.lng, lat: at.lat }, { pointerDistance: SELECT_POINTER_DISTANCE, ignoreSelectFeatures: true }).length > 0;
                } catch (e) { /* the store is mid-update */ }
            }
            if (hit === inst.hover) return;
            inst.hover = hit;
            if (inst.tdCursor === 'unset') setCursor(hit ? 'pointer' : 'unset');
        };
        view.map.on('mousemove', inst.onHover);
        if (is2d) raisePanes(view.map);
        return inst;
    }
    /** Terra Draw's Leaflet adapter puts its panes at z-index 600 + its own
     *  order (10–50): under DetectLab's overlays. The drawings belong on top. */
    function raisePanes(map) {
        const panes = map._panes || {};
        Object.keys(panes).forEach((name) => {
            if (/^\d+$/.test(name)) panes[name].style.zIndex = String(660 + Number(name) / 10);
        });
    }
    function teardown() {
        attachToken++;
        if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
        const inst = instance;
        instance = null;
        if (!inst) return;
        try { inst.map.off('mousemove', inst.onHover); } catch (e) { /* the map is gone */ }
        try { inst.draw.stop(); } catch (e) { /* the map is gone */ }
    }
    /** Terra Draw on the map showing now, holding what `state.features` says. */
    async function attach() {
        wanted = true;
        const view = M ? M.view() : null;
        if (instance && view && instance.map === view.map) return;
        teardown();
        const token = ++attachToken;
        if (!view) { emit('ready'); return; }
        state.pending = true;
        emit('ready');
        try {
            await loadLibs();
            if (token !== attachToken) return;
            if (view.kind === '3d') await waitForStyle(view.map, token);
            if (token !== attachToken) return;
            instance = create(view);
            await reconcile();
            applyMode();
            state.error = null;
        } catch (error) {
            state.error = String(error && error.message ? error.message : error);
            console.error('[Tools] drawing:', error);
        }
        state.pending = false;
        emit('ready');
    }
    /** The live store made to hold exactly `state.features`. */
    async function reconcile() {
        const inst = instance;
        if (!inst) return;
        const token = attachToken;
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const have = new Map();
        userFeatures(inst.draw.getSnapshot()).forEach((f) => have.set(String(f.id), f));
        const want = new Map();
        state.features.forEach((f) => want.set(String(f.id), f));
        const stale = [];
        have.forEach((feature, id) => {
            const target = want.get(id);
            if (!target || !same(feature.geometry, target.geometry) || !same(feature.properties, target.properties)) stale.push(feature.id);
        });
        if (stale.length) inst.draw.removeFeatures(stale);
        const missing = [...want.values()].filter((f) => !have.has(String(f.id)));
        let refused = 0;
        let reason = '';
        for (const chunk of F.chunked(missing, CHUNK)) {
            if (token !== attachToken || instance !== inst) return { added: 0, refused: 0, reason: '' };
            const result = inst.draw.addFeatures(chunk);
            (result || []).forEach((r) => {
                if (!r || r.valid !== false) return;
                refused++;
                if (!reason) reason = String(r.reason || 'invalid');
            });
            if (missing.length > CHUNK) await sleep(0);
        }
        if (token !== attachToken || instance !== inst) return { added: 0, refused: 0, reason: '' };
        // The store now holds what was asked for: make the mirror agree with it
        // (a feature terra-draw refused is not on the map, so it is not kept).
        state.features = userFeatures(inst.draw.getSnapshot());
        restyle();
        if (inst.kind === '2d') raisePanes(inst.map);
        return { added: missing.length - refused, refused, reason };
    }
    function restyle() {
        if (!instance) return;
        const styles = buildModeStyles(state.layers, state.visible, state.opacity);
        const used = new Set(state.features.map((f) => f.properties.mode));
        ['point', 'linestring', 'polygon', 'rectangle', 'circle'].forEach((mode) => {
            if (!used.has(mode)) return;
            try { instance.draw.updateModeOptions(mode, { styles: styles[mode] }); } catch (e) { /* the mode is not there */ }
        });
        try { instance.draw.updateModeOptions('select', { styles: styles.select }); } catch (e) { /* the mode is not there */ }
    }
    function applyMode() {
        if (!instance) return;
        /* A linked layer is read-only: nothing drawn into it or changed in
         * it would be kept (see linkedActive). */
        const mode = state.idle || !state.layers.length || linkedActive() ? IDLE_MODE : state.mode;
        try {
            if (instance.draw.getMode() !== mode) instance.draw.setMode(mode);
        } catch (e) { /* not attached yet */ }
        if (instance.hover) {
            instance.hover = false;
            if (instance.tdCursor === 'unset') instance.adapter.setCursor('unset');
        }
        // A crosshair while drawing (css/tools.css): select and static keep the map's own.
        try {
            const host = instance.map.getContainer && instance.map.getContainer();
            if (host && host.classList) host.classList.toggle('tl-drawing-active', mode !== 'select' && mode !== IDLE_MODE);
        } catch (e) { /* the map is going away */ }
    }
    function onChange(inst, ids, type) {
        if (inst !== instance) return;
        if (type === 'create') setTimeout(() => tagNew(inst, ids), 0);
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(sync, lastSyncMs > 30 ? 250 : 16);
        if (inst.kind === '2d') {
            const raf = root.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
            raf(() => { if (inst === instance) raisePanes(inst.map); });
        }
    }
    /** A feature that just entered the store without a layer is tagged with
     *  the active one, so it renders (and counts) as belonging to it. Only
     *  the new `layerId` key is passed on: every feature's properties already
     *  carry `mode`, which terra-draw treats as reserved. */
    function tagNew(inst, ids) {
        if (inst !== instance || !state.layers.some((l) => l.id === state.activeLayerId)) return;
        (ids || []).forEach((id) => {
            try {
                const feature = inst.draw.getSnapshotFeature(id);
                if (!feature || !feature.properties || feature.properties.layerId != null || GUIDANCE_KEYS.some((k) => feature.properties[k])) return;
                inst.draw.updateFeatureProperties(id, { layerId: state.activeLayerId });
            } catch (e) { /* the feature is gone already */ }
        });
    }
    function sync() {
        syncTimer = null;
        if (!instance) return;
        const t0 = root.performance ? root.performance.now() : Date.now();
        try { state.features = userFeatures(instance.draw.getSnapshot()); } catch (e) { return; }
        lastSyncMs = (root.performance ? root.performance.now() : Date.now()) - t0;
        clampIterator();
        highlight();
        schedulePersist();
        emit('features');
    }
    function onSelect(inst, id) {
        if (inst !== instance || !state.iterator.layerId) return;
        const at = iteratorList().findIndex((f) => String(f.id) === String(id));
        if (at !== -1 && at !== state.iterator.index) {
            state.iterator.index = at;
            highlight();
            emit('iterator');
        }
    }
    function onKeyDown(event) {
        const target = event.target;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
        if (state.iterator.layerId) {
            const key = event.key;
            if (key === 'ArrowRight' || key === 'n' || key === 'N') { event.preventDefault(); event.stopPropagation(); iteratorStep(1); return; }
            if (key === 'ArrowLeft' || key === 'p' || key === 'P') { event.preventDefault(); event.stopPropagation(); iteratorStep(-1); return; }
            if (key === 'd' || key === 'D' || key === 'Delete' || key === 'Backspace') { event.preventDefault(); event.stopPropagation(); iteratorDelete(); return; }
        }
        if (!instance || state.idle || linkedActive()) return;
        if (event.key === 'Escape' && state.mode !== 'select') {
            setMode('select');
            return;
        }
        if (event.key === 'Backspace' && instance.draw.getMode() === 'select') {
            // A Mac keyboard has no Delete without Fn: Backspace deletes the selection too.
            const selected = instance.draw.getSnapshot().filter((f) => f.properties && f.properties.selected).map((f) => f.id);
            if (selected.length) {
                event.preventDefault();
                instance.draw.removeFeatures(selected);
            }
        }
    }

    /* ── modes ──────────────────────────────────────────────────────────── */

    /** Whether the drawing tools are taking the map's clicks (Select edits
     *  drawings, the others draw). False only while waiting in the static
     *  mode for another click tool. */
    function claimsClicks() {
        return !state.idle;
    }
    /** Pick a mode. False when there is no layer to draw into, or when the
     *  active layer is linked (it is read-only). */
    function setMode(mode) {
        if (MODES.indexOf(mode) === -1) return false;
        if (mode !== 'select' && !state.layers.length) return false;
        if (linkedActive()) return false;
        state.mode = mode;
        state.idle = false;
        applyMode();
        emit('mode');
        // Picking Select or a drawing mode switches the other click tools off.
        if (onClaim) { try { onClaim(mode); } catch (error) { console.error('[Tools] drawing claim:', error); } }
        return true;
    }
    /** Another click tool has the map: the drawings stay visible but cannot
     *  be selected or dragged until it lets go. */
    function setIdle(idle) {
        state.idle = !!idle;
        applyMode();
        emit('mode');
    }

    /* ── layers ─────────────────────────────────────────────────────────── */

    function activeLayer() {
        return state.layers.find((l) => l.id === state.activeLayerId) || state.layers[0] || null;
    }
    /**
     * True while the active layer is linked to a URL. Such a layer shows the
     * file as it is at that address: it is fetched again on every visit and
     * never stored, so anything drawn into it, moved in it or deleted from
     * it would be gone at the next visit. While one is active the drawings
     * are read-only (Terra Draw waits in its static mode, as it does for a
     * click tool); picking another layer brings the picked mode back.
     */
    function linkedActive() {
        const layer = activeLayer();
        return !!(layer && layer.sourceUrl);
    }
    function isLinkedFeature(feature) {
        const layer = state.layers.find((l) => l.id === layerIdOf(state.layers, feature));
        return !!(layer && layer.sourceUrl);
    }
    function layerFeatures(layerId) {
        return state.features.filter((f) => layerIdOf(state.layers, f) === layerId);
    }
    function featureCount(layerId) {
        return layerFeatures(layerId).length;
    }
    function showDrawings() {
        if (state.visible) return;
        state.visible = true;
        savePrefs();
        restyle();
    }
    function addLayer(name) {
        const layer = makeLayer(state.layers.length, name);
        state.layers.push(layer);
        state.activeLayerId = layer.id;
        savePrefs();
        applyMode();
        writeLink();
        emit('layers');
        return layer.id;
    }
    function removeLayer(layerId) {
        const gone = state.layers.find((l) => l.id === layerId);
        if (!gone) return;
        const own = new Set(layerFeatures(layerId).map((f) => String(f.id)));
        if (instance && own.size) {
            try { instance.draw.removeFeatures(layerFeatures(layerId).map((f) => f.id)); } catch (e) { /* removed by the sync below */ }
        }
        state.features = state.features.filter((f) => !own.has(String(f.id)));
        state.layers = state.layers.filter((l) => l.id !== layerId);
        if (gone.sourceUrl) loadedUrls.delete(gone.sourceUrl);
        if (state.activeLayerId === layerId) state.activeLayerId = state.layers.length ? state.layers[0].id : '';
        if (state.iterator.layerId === layerId) state.iterator.layerId = null;
        S.remove(KEY_PREFIX + layerId);
        delete savedJson[layerId];
        savePrefs();
        applyMode();
        restyle();
        clampIterator();
        highlight();
        schedulePersist();
        writeLink();
        emit('layers');
    }
    function renameLayer(layerId, name) {
        const layer = state.layers.find((l) => l.id === layerId);
        if (!layer || typeof name !== 'string' || !name.trim()) return;
        layer.name = name.trim();
        savePrefs();
        emit('layers');
    }
    function setActiveLayer(layerId) {
        if (!state.layers.some((l) => l.id === layerId)) return;
        state.activeLayerId = layerId;
        savePrefs();
        applyMode();
        emit('layers');
    }
    function setLayerHidden(layerId, hidden) {
        const layer = state.layers.find((l) => l.id === layerId);
        if (!layer) return;
        if (hidden) layer.hidden = true;
        else delete layer.hidden;
        if (!hidden) {
            showDrawings();
            // A linked layer switched on is fetched again when it never was this session.
            if (layer.sourceUrl && !loadedUrls.has(layer.sourceUrl) && !layerFeatures(layerId).length) fetchLinked(layer.sourceUrl, layer.id);
        }
        savePrefs();
        restyle();
        highlight();
        writeLink();
        emit('layers');
    }
    function setLayerColor(layerId, key, value) {
        const layer = state.layers.find((l) => l.id === layerId);
        if (!layer || (key !== 'fillColor' && key !== 'strokeColor') || !isHexColor(value)) return;
        layer[key] = value.length === 7 ? value + 'ff' : value;
        showDrawings();
        savePrefs();
        restyle();
        emit('layers');
    }
    function setLayerStrokeWidth(layerId, width) {
        const layer = state.layers.find((l) => l.id === layerId);
        const value = Number(width);
        if (!layer || !Number.isFinite(value)) return;
        layer.strokeWidth = Math.max(0.5, Math.min(5, value));
        showDrawings();
        savePrefs();
        restyle();
        emit('layers');
    }
    function setVisible(visible) {
        state.visible = !!visible;
        savePrefs();
        restyle();
        highlight();
        emit('layers');
    }
    function setOpacity(opacity) {
        const value = Number(opacity);
        if (!Number.isFinite(value)) return;
        state.opacity = Math.max(0, Math.min(1, value));
        if (!state.visible) state.visible = true; // the opacity of hidden drawings shows nothing
        savePrefs();
        restyle();
        emit('layers');
    }
    function setMultiLayer(on) {
        state.multiLayer = !!on;
        if (!state.multiLayer && state.layers.length) state.activeLayerId = state.layers[0].id;
        savePrefs();
        emit('layers');
    }
    function setEdit(on) {
        state.edit = !!on;
        savePrefs();
        emit('layers');
    }
    function setPersist(on) {
        S.prefs.set('drawing.persist', !!on);
        if (on) schedulePersist();
        emit('layers');
    }
    function zoomToLayer(layerId) {
        const bbox = F.featuresBbox(layerFeatures(layerId));
        if (bbox && M) M.fit(bbox);
    }
    /** Removes a feature from the map and from what is kept. The mirror is
     *  updated at once (the store's own change event follows): the Feature
     *  Iterator needs the list without the deleted feature right away.
     *  False, and nothing is removed, for a feature of a linked layer. */
    function deleteFeature(id) {
        const target = state.features.find((f) => String(f.id) === String(id));
        if (target && isLinkedFeature(target)) return false;
        state.features = state.features.filter((f) => String(f.id) !== String(id));
        if (instance) {
            try { instance.draw.removeFeatures([id]); } catch (e) { /* not in the store: the mirror is right all the same */ }
        }
        clampIterator();
        highlight();
        schedulePersist();
        emit('features');
        return true;
    }

    /* ── import and export ──────────────────────────────────────────────── */

    async function fetchVector(url) {
        const get = async (address) => {
            const response = await fetch(address);
            if (!response.ok) throw new Error('the server answered ' + response.status);
            return response;
        };
        const format = F.formatFromName(url);
        if (format === 'shp') {
            const base = url.replace(/\.shp([?#].*)?$/i, '');
            const [shp, dbf, prj] = await Promise.all([get(base + '.shp'), get(base + '.dbf').then((r) => r.arrayBuffer(), () => null), get(base + '.prj').then((r) => r.text(), () => null)]);
            return { data: { shp: await shp.arrayBuffer(), dbf, prj }, format };
        }
        const response = await get(url);
        const data = new Uint8Array(await response.arrayBuffer());
        return { data, format: format || F.sniffFormat(data, response.headers.get('content-type') || '') };
    }
    /**
     * Adds vector data to the drawing as its own layer — the one funnel for a
     * picked file, a pasted URL and the ?drawingUrl= parameter. Resolves to
     * the number of features added, rejects with a readable message otherwise.
     * With `sourceUrl`, an existing layer already fed by that URL is refilled
     * instead of duplicated. Every feature of the file lands in this one
     * layer, whatever `layerId` it carries.
     */
    async function importSource(opts) {
        if (!F) throw new Error('The vector format reader (js/tools-drawing-format.js) is not loaded.');
        const name = opts.name || 'Imported';
        const parsed = await F.parse(opts.format, opts.data);
        const existing = opts.sourceUrl ? state.layers.find((l) => l.sourceUrl === opts.sourceUrl) : null;
        const layer = existing || Object.assign(makeLayer(state.layers.length, name, opts.layerId), opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {});
        const normalized = F.normalize(parsed, layer.id, uuid);
        if (!normalized.features.length) throw new Error('"' + name + '" has no importable features.');
        await ensure();
        if (!existing) state.layers.push(layer);
        state.features = state.features.filter((f) => layerIdOf(state.layers, f) !== layer.id).concat(normalized.features);
        state.activeLayerId = layer.id;
        state.visible = true;
        state.opacity = 1;
        savePrefs();
        const done = await reconcile();
        if (done && done.refused) console.warn('[Tools] drawing: ' + done.refused + ' of ' + normalized.features.length + ' feature(s) of "' + name + '" were refused by Terra Draw (' + done.reason + ')');
        const drawn = featureCount(layer.id);
        if (!drawn) {
            // Nothing could be drawn: leave no empty layer behind (the previous
            // content of a refilled linked layer is gone all the same).
            if (!existing) state.layers = state.layers.filter((l) => l.id !== layer.id);
            state.activeLayerId = state.layers.length ? state.layers[0].id : '';
            savePrefs();
            applyMode();
            emit('import');
            throw new Error('"' + name + '": none of its ' + normalized.features.length + ' feature(s) could be drawn' + (done && done.reason ? ' (' + done.reason + ')' : '') + '.');
        }
        applyMode();
        if (opts.fit !== false && normalized.bbox && M && !linkStartsIterator(urlParams())) M.fit(normalized.bbox);
        schedulePersist();
        writeLink();
        startIteratorFromLink();
        emit('import');
        return normalized.features.length;
    }
    async function importFile(file) {
        const format = F.formatFromName(file.name);
        if (!format) throw new Error('"' + file.name + '": unsupported format (GeoJSON, KML, GPX, FlatGeobuf or a CSV of points expected).');
        const data = new Uint8Array(await file.arrayBuffer());
        return importSource({ data, format, name: file.name.replace(/\.[^./]+$/, '') || file.name });
    }
    async function importUrl(url, keepInLink) {
        const address = String(url || '').trim();
        if (!address) throw new Error('No URL to import.');
        const got = await fetchVector(address);
        if (keepInLink) loadedUrls.add(address);
        return importSource({ data: got.data, format: got.format, name: F.nameFromUrl(address), sourceUrl: keepInLink ? address : undefined });
    }
    async function fetchLinked(url, layerId) {
        if (state.loading[url]) return;
        state.loading[url] = true;
        delete state.failed[url];
        emit('loading');
        try {
            const got = await fetchVector(url);
            loadedUrls.add(url);
            await importSource({ data: got.data, format: got.format, name: F.nameFromUrl(url), sourceUrl: url, layerId });
        } catch (error) {
            state.failed[url] = String(error && error.message ? error.message : error);
            console.error('[Tools] drawingUrl ' + url + ':', error);
        }
        delete state.loading[url];
        emit('loading');
    }
    /** scope: 'flat' (every layer in one .geojson), 'perLayer' (a .geojson per
     *  layer in a .zip) or 'active' (the active layer as one .geojson). */
    function exportBlob(scope) {
        const encoder = new TextEncoder();
        if (scope === 'active') {
            const layer = activeLayer();
            const own = layer ? layerFeatures(layer.id) : [];
            return { blob: new Blob([F.toGeoJSON(own)], { type: 'application/geo+json' }), filename: 'DetectLab-drawings_' + F.slugify(layer ? layer.name : 'layer') + '.geojson', count: own.length };
        }
        if (scope === 'perLayer') {
            const used = new Set();
            const files = [];
            state.layers.forEach((layer) => {
                const own = layerFeatures(layer.id);
                if (!own.length) return; // an empty .geojson is useful to nobody
                let name = F.slugify(layer.name);
                if (used.has(name)) {
                    let n = 2;
                    while (used.has(name + '-' + n)) n++;
                    name = name + '-' + n;
                }
                used.add(name);
                files.push({ name: name + '.geojson', data: encoder.encode(F.toGeoJSON(own)) });
            });
            return { blob: new Blob([F.zipStore(files)], { type: 'application/zip' }), filename: 'DetectLab-drawings.zip', count: state.features.length };
        }
        return { blob: new Blob([F.toGeoJSON(state.features)], { type: 'application/geo+json' }), filename: 'DetectLab-drawings.geojson', count: state.features.length };
    }

    /* ── the Feature Iterator ───────────────────────────────────────────── */

    function iteratorList() {
        const it = state.iterator;
        if (!it.layerId) return [];
        return iteratorFeatures(layerFeatures(it.layerId), { filter: it.filter, sort: it.sort, asc: it.asc });
    }
    function clampIterator() {
        const it = state.iterator;
        if (!it.layerId) return;
        const total = iteratorList().length;
        it.index = total ? Math.max(0, Math.min(total - 1, it.index)) : 0;
    }
    function flyTo(feature) {
        if (!feature || !feature.geometry || !M) return;
        const geometry = feature.geometry;
        if (geometry.type === 'Point') {
            M.centerOn(geometry.coordinates[0], geometry.coordinates[1], state.iterator.zoom === null ? undefined : state.iterator.zoom);
            return;
        }
        const bbox = F.featuresBbox([feature]);
        if (bbox) M.fit(bbox, 0.2);
    }
    /** The feature the iterator is on, ringed on the map in the accent
     *  colour. Hidden with its layer: no ring around what is not drawn. */
    function highlight() {
        if (!M) return;
        const it = state.iterator;
        const layer = state.layers.find((l) => l.id === it.layerId);
        const feature = it.layerId && layer && !layer.hidden ? iteratorList()[it.index] : null;
        if (!feature) { M.remove('drawing-iterator'); return; }
        const geometry = feature.geometry;
        if (geometry.type === 'Point') {
            M.marker('drawing-iterator', { lng: geometry.coordinates[0], lat: geometry.coordinates[1], color: ITERATOR_ACCENT, hollow: true });
            M.remove('drawing-iterator-line');
            return;
        }
        M.remove('drawing-iterator');
        M.line('drawing-iterator-line', { segments: outlineOf(geometry).map((coords) => ({ coords, color: ITERATOR_ACCENT })), width: 4, opacity: 1 });
    }
    /** Every line of a geometry (a line's own coordinates, each ring of a
     *  polygon), for the ring the iterator draws around the current feature. */
    function outlineOf(geometry) {
        if (!geometry) return [];
        switch (geometry.type) {
            case 'LineString': return [geometry.coordinates];
            case 'MultiLineString': return geometry.coordinates.slice();
            case 'Polygon': return geometry.coordinates.slice();
            case 'MultiPolygon': return geometry.coordinates.reduce((all, polygon) => all.concat(polygon), []);
            case 'GeometryCollection': return (geometry.geometries || []).reduce((all, g) => all.concat(outlineOf(g)), []);
            default: return [];
        }
    }
    function navigate() {
        clampIterator();
        highlight();
        const feature = iteratorList()[state.iterator.index];
        if (feature) flyTo(feature);
        writeLink();
        emit('iterator');
    }
    function iteratorStart(layerId) {
        if (!state.layers.some((l) => l.id === layerId)) return;
        state.iterator.layerId = layerId;
        state.iterator.index = 0;
        const list = iteratorList();
        if (linkStart && list.length) {
            // A link's starting feature is resolved once, where the list is known.
            const start = linkStart;
            linkStart = null;
            const at = start.feature ? findIteratorFeature(list, start.feature) : -1;
            state.iterator.index = at !== -1 ? at : Math.min(start.index === undefined ? 0 : start.index, list.length - 1);
        }
        navigate();
    }
    function iteratorStop() {
        state.iterator.layerId = null;
        state.iterator.index = 0;
        highlight();
        writeLink();
        emit('iterator');
    }
    function iteratorStep(delta) {
        const total = iteratorList().length;
        if (!total) return;
        state.iterator.index = (((state.iterator.index + delta) % total) + total) % total; // wraps both ways
        navigate();
    }
    function iteratorSet(index) {
        const total = iteratorList().length;
        if (!total) return;
        const value = Math.round(Number(index));
        if (!Number.isFinite(value)) return;
        state.iterator.index = Math.max(0, Math.min(total - 1, value));
        navigate();
    }
    function iteratorSetZoom(zoom) {
        const value = Number(zoom);
        state.iterator.zoom = zoom === '' || zoom === null || !Number.isFinite(value) ? null : value;
        emit('iterator');
    }
    function iteratorSetSort(prop, asc) {
        state.iterator.sort = prop || null;
        state.iterator.asc = !!asc;
        state.iterator.index = 0;
        navigate();
    }
    function iteratorSetFilter(filter) {
        state.iterator.filter = filter || null;
        state.iterator.index = 0;
        navigate();
    }
    function iteratorDelete() {
        const feature = iteratorList()[state.iterator.index];
        if (!feature || feature.id === undefined) return;
        const id = feature.id;
        const index = state.iterator.index;
        if (!deleteFeature(id)) return;
        const remaining = iteratorList();
        if (remaining.length) {
            state.iterator.index = index >= remaining.length ? remaining.length - 1 : index;
            highlight();
            flyTo(remaining[state.iterator.index]);
        }
        writeLink();
        emit('iterator');
    }
    /** A link that starts the iterator (?scrollTo=featureIterator, or any
     *  parameter that says where to start it) does so once, when its layer
     *  has features. */
    function startIteratorFromLink() {
        if (linkIteratorDone) return;
        const params = urlParams();
        if (!linkStartsIterator(params)) { linkIteratorDone = true; return; }
        const layer = pickLinkIteratorLayer(state.layers, (l) => featureCount(l.id) > 0, { iteratorLayer: params.get('iteratorLayer'), drawingUrls: linkDrawingUrls(params) });
        if (!layer) return;
        linkIteratorDone = true;
        iteratorStart(layer.id);
        emit('link-iterator');
    }

    /* ── start ──────────────────────────────────────────────────────────── */

    function applyLinkRule() {
        const params = urlParams();
        const linkUrls = linkDrawingUrls(params);
        const rule = applyDrawingLinkRule(state.layers, {
            fromLink: openedFromLink(root.location ? root.location.search : '', navigationType()),
            linkUrls,
            isUntouchedDefault: (l) => l.id === DEFAULT_LAYER.id && l.name === DEFAULT_LAYER.name && !l.sourceUrl
        });
        if (rule.changed) {
            state.layers = rule.layers;
            savePrefs();
        }
        state.layers.forEach((layer) => {
            if (!layer.sourceUrl || layer.hidden) return;
            if (!layerFeatures(layer.id).length) fetchLinked(layer.sourceUrl, layer.id);
            else loadedUrls.add(layer.sourceUrl);
        });
        linkUrls.forEach((url) => {
            if (!state.layers.some((l) => l.sourceUrl === url)) fetchLinked(url, null);
        });
        const n = Number(params.get('iteratorIndex'));
        const feature = params.get('iteratorFeature') || undefined;
        const index = params.has('iteratorIndex') && Number.isFinite(n) && n >= 1 ? Math.round(n) - 1 : undefined;
        if (index !== undefined || feature) linkStart = { index, feature };
        const sort = (params.get('iteratorSort') || '').replace(/:(asc|desc)$/, '');
        state.iterator.sort = sort || null;
        state.iterator.asc = /:asc$/.test(params.get('iteratorSort') || '');
        state.iterator.filter = params.get('iteratorFilter') || null;
        writeLink();
    }
    function init() {
        if (initPromise) return initPromise;
        initPromise = (async () => {
            loadPrefs();
            await hydrate();
            applyLinkRule();
            if (root.addEventListener) root.addEventListener('keydown', onKeyDown, true);
            if (M) M.onView(() => { if (wanted) attach(); });
            startIteratorFromLink();
            emit('init');
            // Drawings kept from an earlier visit are on the map without waiting for the panel.
            if (state.features.length || state.iterator.layerId) await attach();
        })();
        return initPromise;
    }
    /** Restores what was kept, then loads Terra Draw and attaches it to the
     *  map on screen. */
    function ensure() {
        return init().then(attach);
    }

    /** A plain copy of everything worth keeping between visits or devices:
     *  the (non-linked) layers with their styling, the features drawn into
     *  them and the panel's own switches. Linked layers are excluded —
     *  they are fetched again from their URL, never stored. */
    function snapshot() {
        const layers = state.layers.filter((l) => !l.sourceUrl);
        const ids = new Set(layers.map((l) => l.id));
        const copy = (value) => JSON.parse(JSON.stringify(value));
        return {
            v: 1,
            layers: layers.map(copy),
            activeLayerId: ids.has(state.activeLayerId) ? state.activeLayerId : (layers[0] ? layers[0].id : null),
            visible: state.visible,
            opacity: state.opacity,
            multiLayer: state.multiLayer,
            edit: state.edit,
            features: state.features
                .filter((f) => ids.has(layerIdOf(state.layers, f)))
                .map(copy)
        };
    }

    /** Replaces the kept layers and features with a snapshot's — the
     *  signed-in user's cloud copy, say. Linked layers and their features
     *  stay. Resolves false, changing nothing, when the snapshot carries
     *  no usable layer. */
    function restoreSnapshot(snap) {
        if (!snap || !Array.isArray(snap.layers)) return Promise.resolve(false);
        const layers = snap.layers.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string' && isHexColor(l.fillColor) && isHexColor(l.strokeColor));
        if (!layers.length) return Promise.resolve(false);
        const ids = new Set(layers.map((l) => l.id));
        const features = userFeatures(Array.isArray(snap.features) ? snap.features : [])
            .filter((f) => ids.has(f.properties.layerId));
        const linked = state.layers.filter((l) => l.sourceUrl);
        const linkedIds = new Set(linked.map((l) => l.id));
        const kept = state.features.filter((f) => linkedIds.has(layerIdOf(state.layers, f)));
        state.layers = [...linked, ...layers.map((l) => Object.assign({}, l))];
        state.features = [...kept, ...features];
        state.activeLayerId = ids.has(snap.activeLayerId) ? snap.activeLayerId : layers[0].id;
        if (typeof snap.visible === 'boolean') state.visible = snap.visible;
        if (Number.isFinite(snap.opacity)) state.opacity = Math.max(0, Math.min(1, snap.opacity));
        if (typeof snap.multiLayer === 'boolean') state.multiLayer = snap.multiLayer;
        if (typeof snap.edit === 'boolean') state.edit = snap.edit;
        if (!state.layers.some((l) => l.id === state.iterator.layerId)) state.iterator.layerId = null;
        clampIterator();
        savePrefs();
        schedulePersist();
        writeLink();
        emit('restore');
        if (!instance) return Promise.resolve(true);
        applyMode();
        return reconcile().then(() => true, () => true);
    }

    return {
        state,
        pure,
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        /** Called when the user picks a drawing mode (Select included): the
         *  other click tools must let go of the map. */
        set onClaim(fn) { onClaim = fn; },
        get onClaim() { return onClaim; },
        init,
        ensure,
        snapshot,
        restoreSnapshot,
        isReady: () => !!instance,
        /** The mode terra-draw is in ('static' while it waits or when there
         *  is no layer), or null before it is attached. */
        liveMode: () => (instance ? instance.draw.getMode() : null),
        claimsClicks,
        linkedActive,
        setMode,
        setIdle,
        activeLayer,
        layerFeatures,
        featureCount,
        addLayer,
        removeLayer,
        renameLayer,
        setActiveLayer,
        setLayerHidden,
        setLayerColor,
        setLayerStrokeWidth,
        setVisible,
        setOpacity,
        setMultiLayer,
        setEdit,
        setPersist,
        persistEnabled,
        zoomToLayer,
        deleteFeature,
        importFile,
        importUrl,
        exportBlob,
        iteratorList,
        iteratorStart,
        iteratorStop,
        iteratorStep,
        iteratorSet,
        iteratorSetZoom,
        iteratorSetSort,
        iteratorSetFilter,
        iteratorDelete
    };
});
