/*!
 * DetectLab — Next-Gen APM · main-thread panel (MANUAL and TRAIN).
 *
 * The user switches the feature on, picks a search point on the map, chooses a mode and runs the
 * model. Results are drawn on the existing Leaflet map (window._dlMap). Premium is checked with the
 * app's own entitlement function (window._dlIsPremium). Nothing here touches the legacy
 * archeo-potential layer.
 *
 * Depends on: DetectLabApmCore, DetectLabApmPipeline, DetectLabApmSites, DetectLabApmProviders,
 *             DetectLabApmI18n, Leaflet (L).
 */
(function (root) {
    'use strict';

    var WORKER_URL = 'js/apm-next/apm-worker.js?v=20261109-apm-run-overlay';
    var DEBUG_KEY = 'apmDebug';                    // shared with apm-providers.js
    var TRAIN_AREA_KM = 50;

    var core = function () { return root.DetectLabApmCore; };
    var pipe = function () { return root.DetectLabApmPipeline; };
    var sites = function () { return root.DetectLabApmSites; };
    var prov = function () { return root.DetectLabApmProviders; };
    var I18N = function () { return root.DetectLabApmI18n; };

    /* ── state ───────────────────────────────────────────────────────────── */

    var state = {
        mode: 'manual',
        category: 'settlements', includeApproximate: false, backgroundType: 'random',
        enabled: false,
        opacity: 1,
        centre: null,               // { lat, lon } picked on the map
        picking: false,
        radiusKm: 5,
        siteInput: 'builtin', csvAllowed: false,
        records: null,              // provider records for the current TRAIN centre
        restoredRobustIndices: [],
        sitesToken: null,
        sitesLoading: false,
        sitesRetrievedAt: null,
        periodChosen: false,       // becomes true at load; All periods is the default
        period: null,               // { key, label, start, end } or null = all periods (if chosen)
        periods: [],                // groupPeriods() output for the chosen centre
        curveText: null,            // editable curve text per curve name
        result: null,
        busy: false,
        reportBusy: false,          // the Archeological Report owns the sessions
        token: null,
        manualSession: { worker: null, analysisKey: null, provenance: null, stats: null, waterClasses: [] },
        trainSession: { worker: null, analysisKey: null, provenance: null, stats: null, waterClasses: [] }
    };

    function isHoard() { return state.category === 'hoards'; }
    function hoardTrainingKm() {
        var cfg = root.DetectLabHoardConfig;
        return cfg && cfg.trainingRadiusKm ? cfg.trainingRadiusKm : 150;
    }
    function trainingKm() { return isHoard() ? hoardTrainingKm() : TRAIN_AREA_KM; }
    function hoardRecords() { return root.DetectLabHoardProvider; }
    function changeCategory() {
        if (state.busy) return;
        cancelSiteLoad(); state.category = els.category.value; state.records = null; state.period = null; state.siteCount = null; state.periodChosen = false;
        state.includeApproximate = false; els.approximate.checked = false; if (els.csvInput) els.csvInput.value = ''; state.backgroundType = 'random'; els.background.value = 'random';
        state.csvAllowed = isHoard(); renderModeTabs(); drawCentre(); loadPeriods(); updateGate();
        if (state.centre) loadBuiltinSites();
    }

    var map = null, layer = null, centreMarker = null, radiusCircle = null, downweightedLayer = null;
    var els = {}, ui = { panel: null, btn: null };
    var loadingPreview = null, previewParams = null;
    var runOverlay = null;          // full-screen TRAIN overlay (see apm-run-overlay.js)
    function stopLoadingPreview() {
        if (previewParams) previewParams.onPreview = null;
        if (loadingPreview) loadingPreview.stop();
        loadingPreview = null; previewParams = null;
        // The overlay borrowed the widget as its animation; without it the rings
        // come back instead of an empty card.
        if (runOverlay && runOverlay.clearAnimation) runOverlay.clearAnimation();
    }

    /* ── full-screen run overlay ─────────────────────────────────────────────
     * While TRAIN runs, the animation is on screen with the page blurred behind
     * it and the loading bar under it, instead of a 6 px bar inside the panel.
     * The panel keeps its own bar and status for readers who scrolled away; the
     * overlay is a second, unmissable view of the same run. */
    function openRunOverlay(opts) {
        var O = root.DetectLabApmRunOverlay;
        closeRunOverlay();
        if (!O || typeof O.create !== 'function') return null;
        try {
            runOverlay = O.create({
                t: T,
                titleKey: (opts && opts.titleKey) || 'run.overlayTitle',
                onCancel: opts && opts.onCancel,
                animationHost: opts && opts.animationHost,
                onClose: opts && opts.onClose
            });
        } catch (ignore) { runOverlay = null; }
        return runOverlay;
    }

    function closeRunOverlay() {
        if (runOverlay) { try { runOverlay.close(); } catch (ignore) {} runOverlay = null; }
        // The preview widget belongs to the panel; the overlay only borrows it.
        if (els.previewHost && !els.previewHost.parentNode && ui.panel && els.controls) {
            ui.panel.insertBefore(els.previewHost, els.controls);
        }
    }

    var i18nBindings = [];          // [{ el, key, attr }] refreshed on language change

    /* ── small helpers ───────────────────────────────────────────────────── */

    function lang() {
        try {
            if (typeof root._currentLang === 'function') return I18N().normaliseLang(root._currentLang());
            var stored = root.localStorage && root.localStorage.getItem('detectlab_lang');
            if (stored) return I18N().normaliseLang(stored);
        } catch (e) { /* storage blocked */ }
        return I18N().normaliseLang(document.documentElement.lang || 'en');
    }

    function T(key, vars) { return I18N().t(key, lang(), vars); }

    /** Translate a keyed message { key, vars }; nested keyed messages (e.g. a reason) are translated too. */
    function tm(m) {
        if (m == null) return '';
        if (typeof m === 'string') return m;
        var vars = {};
        Object.keys(m.vars || {}).forEach(function (k) {
            var v = m.vars[k];
            vars[k] = (v && typeof v === 'object' && v.key) ? tm(v) : v;
        });
        return T(m.key, vars);
    }
    /** Text for an error thrown by the pipeline or core (keyed) or by plain code (message). */
    function errText(e) {
        if (e && e.key) return tm({ key: e.key, vars: e.vars });
        return e && e.message ? e.message : String(e);
    }

    function isPremium() {
        try { return typeof root._dlIsPremium === 'function' ? !!root._dlIsPremium() : false; }
        catch (e) { return false; }
    }

    function getMap() { return root._dlMap || root.map || null; }

    function h(tag, attrs, children) {
        var node = document.createElement(tag);
        if (attrs) Object.keys(attrs).forEach(function (k) {
            var v = attrs[k];
            if (v === false || v == null) return;
            if (k === 'text') node.textContent = v;
            else if (k === 'key') bind(node, v, 'text');
            else if (k === 'class') node.className = v;
            else if (k.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(k.slice(2), v);
            else if (v === true) node.setAttribute(k, '');
            else node.setAttribute(k, String(v));
        });
        (children || []).forEach(function (c) {
            if (c == null) return;
            node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        });
        return node;
    }

    /** Register a node whose text follows a translation key (updated on language change). */
    function bind(node, key, attr, vars) {
        i18nBindings.push({ el: node, key: key, attr: attr || 'text', vars: vars || null });
        applyBinding(i18nBindings[i18nBindings.length - 1]);
        return node;
    }
    function applyBinding(b) {
        var s = T(b.key, b.vars);
        if (b.attr === 'text') b.el.textContent = s;
        else b.el.setAttribute(b.attr, s);
    }
    /* Re-point an existing i18n binding, so a control that loads a different
     * category is renamed for that category and still follows language changes. */
    function rebind(node, key) {
        for (var i = 0; i < i18nBindings.length; i++) {
            if (i18nBindings[i].el !== node) continue;
            i18nBindings[i].key = key;
            applyBinding(i18nBindings[i]);
            return;
        }
        bind(node, key);
    }

    function refreshI18n() {
        i18nBindings.forEach(applyBinding);
        renderPoint();
        renderModeTabs();
        if (state.result) renderResult(state.result);
        renderPeriods();
        updateGate();
    }

    function fmtKm2(v) { return (Math.round(v * 100) / 100).toLocaleString(lang() === 'ro' ? 'ro-RO' : 'en-GB', { maximumFractionDigits: 2 }) + ' km²'; }
    function fmtNum(v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); }

    function setStatus(text, kind) {
        if (!els.status) return;
        els.status.textContent = text || '';
        els.status.className = 'apm-status' + (kind ? ' apm-status-' + kind : '');
    }

    function setProgress(text, pct) {
        els.progress.hidden = false;
        els.progressBar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
        setStatus(text, 'busy');
    }

    /* ── gate and switch ─────────────────────────────────────────────────── */

    /** Single source for the on/off state and the premium gate. */
    function isRunnable() { return state.enabled && isPremium(); }

    function setEnabled(on) {
        state.enabled = !!on;
        if (!on) { stopPick(); cancelRun(); cancelSiteLoad(); clearResult(); clearCentre(); }
        else {
            drawCentre();
            if (state.mode === 'train' && state.centre && !state.records) loadBuiltinSites();
        }
        renderSwitch();
        updateGate();
        if (ui.panel) {
            if (on) {
                hideDock();
                var layers = document.getElementById('transpPanel');
                if (layers && layers.classList.contains('open') && typeof root.toggleTranspPanel === 'function') root.toggleTranspPanel();
                togglePanel(true);
            }
            else { hideDock(); togglePanel(false); }
        }
    }

    function renderSwitch() {
        var rowToggle = document.getElementById('apmNextToggle');
        if (rowToggle) rowToggle.checked = state.enabled;
        if (!els.switch) return;
        els.switch.setAttribute('aria-checked', String(state.enabled));
        els.switchText.textContent = state.enabled ? T('switch.on') : T('switch.off');
        if (ui.btn) ui.btn.classList.toggle('apm-fab-off', !state.enabled);
    }

    function fabSub() {
        if (!isPremium()) return T('btn.sub.locked');
        return state.enabled ? T('btn.sub.on') : T('btn.sub.off');
    }

    function updateGate() {
        var premium = isPremium();
        var on = state.enabled;
        els.gate.hidden = premium && on;
        els.gate.textContent = !premium ? T('gate.premium') : T('gate.off');
        var canRunNow = premium && on && !state.busy;
        /* The hoard release gate is deliberately NOT part of `disabled`: a dead
         * button explains nothing. The button stays clickable and the click
         * states exactly which reviews are still open (run() refuses before any
         * terrain request). The data gate itself is unchanged. */
        var trainBlocked = state.mode === 'train' && (!state.periodChosen || !state.records || (state.siteCount != null && state.siteCount < 10));
        els.run.disabled = !canRunNow || !state.centre || trainBlocked;
        var hoardModules = root.DetectLabApmHoards;
        var hoardClosed = state.mode === 'train' && isHoard() && !(hoardModules && hoardModules.trainingAllowed());
        // Only the closed gate explains itself here; the override is stated on
        // the result (warn.hoardOverride), not as a paragraph in the panel.
        els.run.title = hoardClosed ? T('hoard.pending') : '';
        if (els.hoardPending) els.hoardPending.hidden = !isHoard() || !hoardClosed;
        els.run.textContent = state.mode === 'train' ? T('run.train') : T('run.manual');
        els.pickBtn.disabled = !premium || !on || state.busy;
        els.loadSites.disabled = !premium || !on || !state.centre || state.busy || state.sitesLoading;
        els.controls.classList.toggle('apm-disabled', !(premium && on));
        if (ui.btn) {
            ui.btn.setAttribute('aria-expanded', String(!ui.panel.hidden));
            var sub = ui.btn.querySelector('.apm-fab-sub');
            if (sub) sub.textContent = fabSub();
        }
    }

    /* ── point selection on the map ──────────────────────────────────────── */

    /* Shared flag: while a point is being picked, every other map click handler in the app returns early
     * (they check window.dlApmPicking). The flag is set by startPick and cleared by stopPick. */

    function onMapPick(e) {
        if (!state.picking) return;
        if (e && e.originalEvent && e.originalEvent.target && e.originalEvent.target.closest &&
            e.originalEvent.target.closest('.apm-panel, .apm-fab, #apmNextBtn')) return;     // clicks on the panel never pick
        stopPick(true);
        state.centre = { lat: e.latlng.lat, lon: e.latlng.lng };
        onCentreChanged();
        togglePanel(true);
    }

    function startPick() {
        map = getMap();
        if (!map) { setStatus(T('status.noMap'), 'error'); return; }
        state.picking = true;
        root.dlApmPicking = true;
        if (typeof map.closePopup === 'function') map.closePopup();
        map.on('click', onMapPick);
        if (map.getContainer) map.getContainer().style.cursor = 'crosshair';
        renderPickButton();
        // Selection owns panel visibility until a map point is accepted or picking is cancelled.
        // The body class also guards against global/PWA styles overriding the hidden attribute.
        document.body.classList.add('apm-picking');
        if (document.activeElement && ui.panel.contains(document.activeElement)) document.activeElement.blur();
        setPanelVisible(false);
    }

    /* endAfterClick: called from inside the map click. The flag then stays set until that click has
     * reached every handler (Leaflet runs them in one pass), so handlers registered later still see it. */
    function stopPick(endAfterClick) {
        if (!state.picking) return;
        state.picking = false;
        document.body.classList.remove('apm-picking');
        var m = getMap();
        if (m) { m.off('click', onMapPick); if (m.getContainer) m.getContainer().style.cursor = ''; }
        if (endAfterClick) setTimeout(function () { if (!state.picking) root.dlApmPicking = false; }, 0);
        else root.dlApmPicking = false;
        renderPickButton();
    }

    function renderPickButton() {
        els.pickBtn.textContent = state.picking ? T('point.pickActive') : T('point.pick');
        els.pickBtn.setAttribute('aria-pressed', String(state.picking));
    }

    function renderPoint() {
        if (!els.pointText) return;
        els.pointText.textContent = state.centre
            ? T('point.at', { lat: state.centre.lat.toFixed(5), lon: state.centre.lon.toFixed(5) })
            : T('point.none');
        renderPickButton();
    }

    function drawCentre() {
        var m = getMap();
        if (!state.enabled || !m || !state.centre || !root.L) return;
        if (centreMarker) m.removeLayer(centreMarker);
        if (radiusCircle) m.removeLayer(radiusCircle);
        var ll = [state.centre.lat, state.centre.lon];
        var r = state.mode === 'train' ? trainingKm() * 1000 : state.radiusKm * 1000;
        centreMarker = root.L.circleMarker(ll, { radius: 5, color: '#ffffff', weight: 2, fillColor: '#89cff0', fillOpacity: 1, interactive: false }).addTo(m);
        radiusCircle = root.L.circle(ll, { radius: r, color: '#89cff0', weight: 2, fill: false, dashArray: '6 6', interactive: false }).addTo(m);
    }

    function clearCentre() {
        var m = getMap();
        if (m && centreMarker) m.removeLayer(centreMarker);
        if (m && radiusCircle) m.removeLayer(radiusCircle);
        centreMarker = radiusCircle = null;
    }

    function onCentreChanged() {
        renderPoint();
        drawCentre();
        cancelSiteLoad();
        state.siteInput = 'builtin'; state.csvAllowed = isHoard();
        if (els.csvRow) els.csvRow.hidden = !isHoard();
        state.records = null; state.periodChosen = false; state.period = null; state.siteCount = null;
        loadPeriods();
        if (state.mode === 'train') loadBuiltinSites();
        updateGate();
    }

    /* ── MANUAL parameters ───────────────────────────────────────────────── */

    function readRadius() {
        var v = parseFloat(els.radius.value);
        return core().validateRadiusKm(v);        // throws a readable error outside 1–10 km
    }

    /** Curves from the editor. Throws with a readable message when any curve is invalid. */
    function readCurves() {
        var C = core();
        var raw = { slope: null, altitude: null, aspectDeviation: null, soil: null, water: {} };
        var errors = [];
        ['slope', 'altitude', 'aspectDeviation', 'soil'].forEach(function (name) {
            var p = C.parseCurveText(state.curveText[name]);
            if (p.errors.length) errors.push(name + ': ' + p.errors.map(tm).join('; '));
            raw[name] = p.points;
        });
        C.WATER_CLASSES.forEach(function (cls) {
            var p = C.parseCurveText(state.curveText['water_' + cls]);
            if (p.errors.length) errors.push('water ' + cls + ': ' + p.errors.map(tm).join('; '));
            raw.water[cls] = p.points;
        });
        if (errors.length) throw new Error(errors.join(' | '));
        var checked = C.validateCurves(raw);
        var parts = [];
        Object.keys(checked.errors).forEach(function (k) { parts.push(k + ': ' + checked.errors[k].map(tm).join('; ')); });
        if (parts.length) throw new Error(parts.join(' | '));
        return checked.curves;
    }

    /** override: { centre, radiusKm, token, onProgress } — the Archeological
     *  Report runs THIS panel's configuration on ITS OWN circle, so the panel
     *  centre/radius/token are optional when an override supplies them. */
    function readManualParams(override) {
        override = override || {};
        if (!getMap()) throw new Error(T('status.noMap'));
        var centre = override.centre || state.centre;
        if (!centre) throw new Error(T('status.noPoint'));
        var radiusKm = override.radiusKm != null ? override.radiusKm : readRadius();
        var wRelief = parseFloat(els.wRelief.value), wWater = parseFloat(els.wWater.value), wSoil = parseFloat(els.wSoil.value);
        [wRelief, wWater, wSoil].forEach(function (w) { if (!(isFinite(w) && w >= 0)) throw new Error(T('status.noWeights')); });
        if (wRelief + wWater + wSoil <= 0) throw new Error(T('status.noWeights'));
        var classes = core().WATER_CLASSES.filter(function (c) { return els.water[c].checked; });
        var thresholds = core().validateManualThresholds({
            medium: parseFloat(els.tMed.value) / 100, high: parseFloat(els.tHigh.value) / 100, veryhigh: parseFloat(els.tVery.value) / 100
        });
        var minArea = parseFloat(els.minArea.value);
        if (!(minArea >= 0)) throw core().keyedError('err.minArea', {}, 'Minimum polygon area must be zero or positive.');
        return {
            centre: centre,
            radiusKm: radiusKm,
            smoothDem: !!els.smooth.checked,
            includeDrainage: !!els.drainage.checked,
            strahlerMap: readStrahlerMap(),
            curves: readCurves(),
            weights: { relief: wRelief, water: wWater, soil: wSoil },
            minSlopeDeg: parseFloat(els.minSlope.value),
            waterClasses: classes,
            thresholds: thresholds,
            minAreaM2: minArea,
            workerUrl: WORKER_URL,
            token: override.token !== undefined ? override.token : state.token,
            onProgress: override.onProgress
        };
    }

    /** Strahler → size class map from the advanced panel. Throws a keyed error when invalid. */
    function readStrahlerMap() {
        var out = { small: [], medium: [], large: [] }, seen = {}, ok = true;
        core().WATER_CLASSES.forEach(function (c) {
            if (!out[c]) return;
            var raw = String(els.strahler[c].value || '').split(',');
            raw.forEach(function (t) {
                t = t.trim();
                if (!t) return;
                var n = Number(t);
                if (!(/^\d+$/.test(t) && n >= 1 && n <= 20)) { ok = false; return; }
                if (seen[n]) { ok = false; return; }
                seen[n] = true;
                out[c].push(n);
            });
        });
        if (!ok) throw core().keyedError('err.strahler', {}, 'Strahler orders must be whole numbers from 1 to 20, each in at most one class.');
        return out;
    }

    /* ── TRAIN: Romania RPC or explicit CSV input ──────────────────────────────────────────── */

    /** Site count for the chosen centre and period, with the warning / block thresholds (TRAIN). */
    function renderSiteCount() {
        if (!els.countNote) return;
        if (!state.records || !state.centre) { els.countNote.textContent = ''; els.countNote.className = 'apm-note'; state.siteCount = null; return; }
        var pool = isHoard() ? hoardRecords().filter(state.records,state.centre,state.period) : sites().filterSites(state.records, { center: state.centre, radiusKm: 50, period: state.period, dedupeM: state.siteInput === 'csv' ? 50 : -1,
            // Outside Romania the merged catalogues include ARIADNE grid-cell points
            // (one per 152 m cell, 110 m positional error): the shared 100 m ceiling
            // would silently drop every one of them.
            maxAccuracyM: outsideRegion() ? outsideAcceptAccuracyM() : undefined });
        var n = isHoard() && state.records._meta && state.records._meta.insufficient ? state.records._meta.usable : pool.sites.length;
        state.siteCount = n;
        var st = pipe().trainSiteStatus(n, 10, 30);
        var cls = 'apm-note', text;
        if (n === 0) { text = T('train.noSites'); cls = 'apm-note apm-count-block'; }
        else if (st.status === 'block') { text = T('train.countBlock', { n: n, min: st.min }); cls = 'apm-note apm-count-block'; }
        else if (st.status === 'warn') { text = T('train.countWarn', { n: n, rec: st.rec }); cls = 'apm-note apm-count-warn'; }
        else { text = T('train.countOk', { n: n }); cls = 'apm-note apm-count-ok'; }
        if (isHoard()) text = T(n < 10 ? 'hoard.countBlock' : n < 30 ? 'hoard.countWarn' : 'hoard.countOk', { n:n });
        els.countNote.textContent = text;
        els.countNote.className = cls;
    }

    // Outside Romania there is no national repertory: two catalogues answer, and
    // apm-outside-sites merges them so a place attested by both appears once.
    var outsideProviderCache;
    function outsideProvider() {
        if (outsideProviderCache !== undefined) return outsideProviderCache;
        outsideProviderCache = null;
        try {
            var outside = root.DetectLabApmOutsideSites, dare = root.DetectLabApmDareSites;
            if (!outside || !dare) return outsideProviderCache;
            var ariadne = null;
            if (root.DetectLabAriadneProvider && root.DetectLabAriadneConfig && root.DetectLabAriadneUpstream) {
                // Subject-only: the parser keeps Site/monument, and the panel says the
                // portal's period filters are still not configured.
                // 300 ms between tile calls: this is the user's own browser, not the
                // shared gateway (which keeps 1500 ms). Nine tiles ≈ 3 s.
                // The closed gateway function is not deployed, so the browser talks to
                // the portal directly; 300 ms between tile calls keeps that polite on the
                // user's own connection (the server mode keeps 1500 ms).
                var base = root.DetectLabAriadneConfig;
                var cfg = Object.assign({}, base, {
                    transport: base.transport === 'server' && base.functionsUrl ? 'server' : 'browser',
                    subjectOnlyPositive: true,
                    minSpacingMs: 300
                });
                ariadne = root.DetectLabAriadneProvider.createProvider({
                    config: cfg,
                    transport: root.DetectLabAriadneUpstream.create(cfg, {})
                });
            }
            outsideProviderCache = outside.createProvider({ dare: dare.createProvider(), ariadne: ariadne });
        } catch (error) {
            outsideProviderCache = null;
        }
        return outsideProviderCache;
    }

    /* Denmark answers from Fund og Fortidsminder (CC0): settlements from the
     * register's habitation vocabulary, hoards from Depotfund + Møntfund. The
     * module is standalone; without it the previous behaviour stays. */
    function denmarkApi() { return root.DetectLabApmDenmarkSites || null; }

    function insideDenmark(centre) {
        var api = denmarkApi();
        return !!(api && centre && api.insideDenmark(centre.lat, centre.lon));
    }

    var denmarkProviderCache;
    function denmarkProvider() {
        if (denmarkProviderCache !== undefined) return denmarkProviderCache;
        denmarkProviderCache = null;
        try {
            var api = denmarkApi();
            if (api) denmarkProviderCache = api.createProvider();
        } catch (error) {
            denmarkProviderCache = null;
        }
        return denmarkProviderCache;
    }

    function settlementGetSites(centre, radiusKm, token) {
        // Denmark first: the national register is the only site source wired for
        // Danish ground, and it says so in the status line.
        var dk = denmarkProvider();
        if (dk && insideDenmark(centre)) {
            return dk.getSites(centre, radiusKm, { token: token, signal: token && token.signal });
        }
        var provider = outsideProvider();
        var inside = root.DetectLabRomaniaApmSites.insideRomania(centre.lat, centre.lon);
        if (provider && !inside) return provider.getSites(centre, radiusKm, { token: token, signal: token.signal });
        return root.DetectLabRomaniaApmSites.createProvider().getSites(centre, radiusKm, { token: token });
    }

    /** True when the loaded site list came from the Danish register. */
    function denmarkRegion() {
        return !!(state.records && state.records._meta && state.records._meta.region === 'denmark');
    }

    /** Status line for the Danish register: counts, types, truncation, failures. */
    function denmarkStatus(meta, isHoardRun) {
        var src = (meta && meta.sources && meta.sources.register) || {};
        var types = (meta && meta.featureTypes) || {};
        var parts = Object.keys(types).map(function (k) { return k + ' ' + types[k]; });
        var notes = [];
        if (src.truncated) notes.push(T('train.denmarkTruncated', { n: src.truncated }));
        if (src.droppedOverBudget) notes.push(T('train.denmarkBudget', { n: src.droppedOverBudget }));
        if (src.failed && src.ok) notes.push(T('train.denmarkPartial', { n: src.failed }));
        return T(isHoardRun ? 'hoard.denmarkLoaded' : 'train.denmarkLoaded', {
            n: (meta && meta.returned) || 0,
            features: src.features || 0,
            parts: parts.join(', ') || '—',
            failed: !src.ok ? ' ' + T('train.denmarkFailed', { msg: (src.errors || []).join('; ') || '—' }) : '',
            notes: notes.length ? T('train.outsideNotes', { msg: notes.join('; ') }) : ''
        });
    }

    /** Where the positives came from, for the exported result. */
    function siteSourceInfo() {
        if (state.siteInput === 'csv') {
            return { id: 'csv', label: 'Uploaded CSV', url: null, positionAccuracy: 'CSV supplied accuracy' };
        }
        if (denmarkRegion()) {
            return isHoard()
                ? { id: 'denmark-heritage-hoards', label: 'Fund og Fortidsminder — Denmark (Depotfund / Møntfund)',
                    url: 'kulturarv.dk WFS (public:fundogfortidsminder_punkt_*)', positionAccuracy: 'Feature points; 50 m working value' }
                : { id: 'denmark-heritage', label: 'Fund og Fortidsminder — Denmark',
                    url: 'kulturarv.dk WFS (public:fundogfortidsminder_punkt_*)', positionAccuracy: 'Feature points; 50 m working value' };
        }
        if (isHoard()) {
            return { id: 'hoards', label: 'DARMC / RAN hoards', url: 'Supabase apm_hoards_within RPC',
                positionAccuracy: 'Position class from the source row' };
        }
        if (outsideRegion()) {
            return { id: 'dare+ariadne', label: 'DARE + ARIADNE (outside Romania)',
                url: 'DARE geojson.php + ARIADNE portal /api/search',
                positionAccuracy: 'Merged catalogues; DARE points and ARIADNE geopoints or 152 m grid cells (110 m)' };
        }
        return { id: 'romania-repertory', label: 'Romanian National Archaeological Repertory',
            url: 'Supabase archaeological_sites_a RPC',
            positionAccuracy: 'COORD=DA; empty opt-in=' + !!root.DetectLabRomaniaApmConfig.includeEmptyCoord };
    }

    /** The position-accuracy ceiling the outside catalogues need (see apm-outside-sites). */
    function outsideAcceptAccuracyM() {
        var api = root.DetectLabApmOutsideSites;
        return api && api.CONFIG && api.CONFIG.acceptAccuracyM ? api.CONFIG.acceptAccuracyM : 150;
    }

    /** True when the loaded site list is the DARE + ARIADNE answer for a non-Romanian point. */
    function outsideRegion() {
        return !!(state.records && state.records._meta && state.records._meta.region === 'outside-romania');
    }

    function outsideStatus(meta) {
        var sources = (meta && meta.sources) || {};
        var dare = sources.dare || {}, ariadne = sources.ariadne || {};
        var parts = [];
        if (dare.ok) parts.push('DARE ' + dare.records);
        // Both catalogues are always named. "Answered with nothing usable" and
        // "never asked" are different facts and must not look the same.
        if (ariadne.records) {
            parts.push('ARIADNE ' + ariadne.records + (ariadne.cellPoints
                ? ' (' + T('train.outsideCells', { n: ariadne.cellPoints }) + ')' : ''));
        } else if (ariadne.ok) {
            parts.push('ARIADNE 0 (' + T('train.outsidePortalEmpty', { detail: outsideAriadneDetail(ariadne) }) + ')');
        } else {
            parts.push('ARIADNE 0 (' + T('train.outsidePortalEmpty', { detail: ariadne.error || T('train.outsidePortalNotAsked') }) + ')');
        }
        var failed = [], notes = [];
        if (!dare.ok && dare.error) failed.push('DARE: ' + dare.error);
        if (ariadne.droppedOverBudget) notes.push('ARIADNE: ' + T('train.outsidePortalBudget', { n: ariadne.droppedOverBudget }));
        if (ariadne.cellsCapped) notes.push('ARIADNE: ' + T('train.outsidePortalCapped', { n: ariadne.cellsCapped }));
        if (ariadne.droppedNearDare) notes.push('ARIADNE: ' + T('train.outsidePortalNearDare', { n: ariadne.droppedNearDare }));
        return T('train.outsideLoaded', {
            n: (meta && meta.returned) || 0,
            parts: parts.join(' + ') || '—',
            merged: meta && meta.attestedByBoth != null ? meta.attestedByBoth : ((meta && meta.merged) || 0),
            failed: failed.length ? ' ' + T('train.outsideFailed', { msg: failed.join('; ') }) : '',
            notes: notes.length ? T('train.outsideNotes', { msg: notes.join('; ') }) : ''
        });
    }

    /** Why ARIADNE contributed no point: what it answered, and what we had to drop. */
    function outsideAriadneDetail(ariadne) {
        var rej = ariadne.rejected || {};
        var rejected = Object.keys(rej).reduce(function (n, k) { return n + rej[k]; }, 0);
        var bits = [];
        bits.push(T('train.outsidePortalSaw', { hits: ariadne.sawHits || 0, cells: ariadne.sawCells || 0 }));
        if (rejected) bits.push(T('train.outsidePortalRejected', { n: rejected }));
        if (!ariadne.sawHits && !ariadne.sawCells && ariadne.requests) bits.push(T('train.outsidePortalNoReply', { n: ariadne.requests }));
        return bits.join(', ');
    }

    function cancelSiteLoad() {
        if (state.sitesToken) state.sitesToken.cancelled = true;
        state.sitesToken = null;
        state.sitesLoading = false;
    }

    function loadBuiltinSites() {
        if (!state.centre || !isRunnable() || state.busy) return;
        cancelSiteLoad();
        var token = { cancelled: false };
        state.sitesToken = token;
        state.sitesLoading = true;
        state.records = null; state.siteCount = null; state.periodChosen = false; state.period = null; state.restoredRobustIndices = [];
        state.siteInput = 'builtin'; state.csvAllowed = isHoard();
        if (els.csvRow) els.csvRow.hidden = !isHoard();
        loadPeriods();
        setStatus(T('train.loading'), 'busy');
        updateGate();
        (isHoard()
            ? (insideDenmark(state.centre) && denmarkProvider()
                ? denmarkProvider().getHoards(state.centre, trainingKm(), { token: token, signal: token && token.signal })
                : hoardRecords().createProvider().getSites(state.centre, trainingKm(), { token: token, filters: { include_approximate: state.includeApproximate } }))
            : settlementGetSites(state.centre, trainingKm(), token)).then(function (records) {
            if (token.cancelled) return;
            state.records = records;
            if (isHoard() && records._meta && records._meta.offerCsv) { state.csvAllowed = true; els.csvRow.hidden = false; }
            state.sitesRetrievedAt = new Date().toISOString();
            state.periodChosen = true; // TRAIN defaults to All periods; narrower periods are optional.
            if (records._meta && records._meta.outsideRomania) {
                state.records = [];
                state.csvAllowed = true; els.csvRow.hidden = false;
                setStatus(T('train.outsideRomania'), 'error');
            }
            loadPeriods();
            if (records._meta && records._meta.region === 'denmark') {
                setStatus(denmarkStatus(records._meta, isHoard()), records._meta.incomplete ? 'warn' : 'ok');
                // Below ten positives the run is blocked; a CSV stays the escape hatch.
                if (records.length < 10) { state.csvAllowed = true; if (els.csvRow) els.csvRow.hidden = false; }
            }
            if (records._meta && records._meta.region === 'outside-romania') {
                setStatus(outsideStatus(records._meta), records._meta.incomplete ? 'warn' : 'ok');
                // Same rule as the hoards: below ten the run is blocked, and a CSV is the
                // way out. Offer it instead of leaving a dead end.
                if (records.length < 10) { state.csvAllowed = true; if (els.csvRow) els.csvRow.hidden = false; }
            }
            if (!(records._meta && records._meta.outsideRomania) &&
                !(records._meta && (records._meta.region === 'outside-romania' || records._meta.region === 'denmark'))) {
                var meta = records._meta || {};
                setStatus(T(isHoard() && meta.insufficient ? 'hoard.countBlock' : periodNoteKey(true), { n: meta.usable || 0 }), isHoard() && meta.insufficient ? 'error' : 'ok');
                // A zero because the toggle is off is not the same as a zero because
                // there is nothing here: say which one it is.
                if (isHoard() && meta.insufficient && !state.includeApproximate && Number(meta.approximate_available) > 0) {
                    setStatus(T('hoard.approximateAvailable', { n: meta.approximate_available }), 'warn');
                }
            }
        }).catch(function (err) {
            if (!token.cancelled) {
                state.csvAllowed = true; els.csvRow.hidden = false;
                setStatus(T('train.loadError', { msg: errText(err) }), 'error');
            }
        }).then(function () {
            if (state.sitesToken !== token) return;
            state.sitesToken = null;
            state.sitesLoading = false;
            updateGate();
        });
    }

    // Explicit user action only. Never invoked automatically after a database error.
    async function onCsvUpload(event) {
        var file = event.target.files && event.target.files[0];
        if (!file || !state.csvAllowed || state.busy || !state.centre) return;
        cancelSiteLoad();
        state.records = null; state.siteCount = null; loadPeriods(); updateGate();
        var token = { cancelled: false };
        state.sitesToken = token;
        try {
            var csvText = await file.text();
            var parsed = sites().parseSitesCsv(csvText, 'csv');
            if (token.cancelled) return;
            if (parsed.report.errors.length) throw new Error(parsed.report.errors.join(' '));
            var records = isHoard() ? hoardRecords().fromCsv(csvText,state.centre,state.includeApproximate) : await prov().createCsvSiteProvider(parsed.records, file.name).getSites(state.centre, TRAIN_AREA_KM);
            if (token.cancelled) return;
            state.records = records; state.siteInput = 'csv'; state.period = null; state.periodChosen = true;
            state.sitesRetrievedAt = new Date().toISOString();
            loadPeriods(); updateGate(); setStatus(T('train.csvLoaded', { n: records.length }), 'ok');
        } catch (error) {
            if (!token.cancelled) setStatus(errText(error), 'error');
        } finally {
            if (state.sitesToken === token) state.sitesToken = null;
        }
    }

    function loadPeriods() {
        if (!state.records || !state.centre) { state.periods = []; renderPeriods(); renderSiteCount(); return; }
        var pool = isHoard() ? {periods:[]} : pipe().sitePool(state.records, state.centre);
        state.periods = isHoard() ? hoardRecords().groups(state.records) : pool.periods;
        if (state.period) {
            var keep = state.periods.some(function (g) { return g.key === state.period.key && g.selectable; });
            if (!keep) { state.period = null; state.periodChosen = false; }
        }
        renderPeriods();
        renderSiteCount();
    }

    /* The period note must speak about what was actually loaded: hoards are
     * deposits, not settlements, and the same window serves both. */
    function periodNoteKey(chosen) {
        if (isHoard()) return chosen ? 'hoard.periodApplied' : 'hoard.periodHelp';
        return chosen ? 'train.periodApplied' : 'train.periodHelp';
    }

    function renderPeriods() {
        if (!els.period) return;
        if (els.loadSites) rebind(els.loadSites, isHoard() ? 'hoard.reload' : 'train.reload');
        els.period.textContent = '';
        els.period.appendChild(h('option', { value: '', disabled: true, text: T(isHoard() ? 'hoard.choosePeriod' : 'train.choosePeriod') }));
        els.period.appendChild(h('option', { value: 'all', text: T('train.allPeriods') }));
        state.periods.forEach(function (g, i) {
            var dates = g.start != null && g.end != null ? ' · ' + formatYear(g.start) + ' – ' + formatYear(g.end) : '';
            var label = g.label + dates + ' (' + g.count + ')' + (g.count < 10 ? ' — ' + T('train.countBlock', { n: g.count, min: 10 }) : g.count < 30 ? ' — ' + T('train.countWarn', { n: g.count, rec: 30 }) : '') + (g.undated ? ' — ' + T('train.noNumericDates') : '');
            els.period.appendChild(h('option', { value: String(i), disabled: !g.selectable || g.count < 10, text: label }));
        });
        var sel = state.periodChosen ? 'all' : '';
        if (state.period) {
            var idx = state.periods.findIndex(function (g) { return g.key === state.period.key; });
            if (idx >= 0) sel = String(idx);
        }
        els.period.value = sel;
        els.period.disabled = !state.records || state.busy;
        els.periodHint.textContent = state.records ? T(periodNoteKey(state.periodChosen)) : '';
        els.periodRow.hidden = !state.records;
        els.sitesCount.textContent = state.records ? T(isHoard() ? 'hoard.loaded' : 'train.loaded', { n: state.records.length }) : '';
        var meta = state.records && state.records._meta;
        if (isHoard()) {
            var unavailable = T('train.countUnavailable');
            function count(key) { return meta && meta[key] != null ? meta[key] : unavailable; }
            els.siteSummary.textContent = meta ? T('hoard.summary', { total:meta.total_in_area == null ? meta.returned : meta.total_in_area, approximate:count('excluded_approximate'), adds:count('approximate_available'), duplicates:count('excluded_duplicates'), unknown:count('excluded_unknown_position'), undated:count('unknown_period') }) + (meta.truncated ? ' ' + T('train.truncated') : '') : '';
            return;
        }
        if (els.siteSummary) {
            var unknown = T('train.countUnavailable');
            els.siteSummary.textContent = meta && !meta.outsideRomania ? T('train.summary', {
                total: meta.total == null ? unknown : meta.total,
                approximate: meta.excludedPosition == null ? unknown : meta.excludedPosition,
                empty: meta.excludedUnknownPosition == null ? unknown : meta.excludedUnknownPosition,
                geometry: meta.excludedGeometry, type: meta.excludedType, unknown: meta.unknownPeriod
            }) + (meta.truncated ? ' ' + T('train.truncated') : '') +
                (meta.areaCrossesBorder ? ' ' + T('warn.romaniaBorder') : '') +
                (meta.includeEmptyCoord ? ' ' + T('train.emptyIncluded') : '') +
                (meta.excludedHoard ? ' ' + T('hoard.settlementExcluded',{n:meta.excludedHoard}) : '') : '';
        }
    }

    function formatYear(y) { return y <= 0 ? (1 - y) + ' BCE' : y + ' CE'; }

    function onPeriodChanged() {
        if (state.busy) return;
        var v = els.period.value;
        state.periodChosen = v === 'all';
        state.period = null;
        if (v !== 'all' && v !== '') {
            var g = state.periods[Number(v)];
            if (g && g.selectable) {
                state.period = { key: g.key, group: g.group, label: g.label, start: g.start, end: g.end };
                state.periodChosen = true;
            }
        }
        els.periodHint.textContent = T(periodNoteKey(state.periodChosen));
        renderSiteCount();
    }

    /* ── run / cancel ────────────────────────────────────────────────────── */

    function run() {
        if (!isRunnable()) { updateGate(); return; }
        // The report window may be running this engine as its APM baseline.
        if (state.reportBusy) { setStatus('APM Next-Gen is busy with the Archeological Report.', 'busy'); return; }
        var mode = state.mode;
        var params;
        try {
            if (mode === 'train') {
                if (isHoard() && !root.DetectLabApmHoards.trainingAllowed()) throw new Error(T('hoard.pending'));
                if (!state.centre) throw new Error(T('status.noPoint'));
                if (!state.records) throw new Error(T('train.loading'));
                if (!state.periodChosen) throw new Error(T(isHoard() ? 'hoard.choosePeriod' : 'train.choosePeriod'));
                if (state.siteCount != null && state.siteCount < 10) throw new Error(T(isHoard() ? 'hoard.countBlock' : 'train.countBlock', { n: state.siteCount, min: 10 }));
                params = {
                    centre: state.centre,
                    records: state.records,
                    siteSource: Object.assign({}, siteSourceInfo(), {
                        selectedPeriod: state.period || 'all',
                        retrievedAt: state.sitesRetrievedAt,
                        label: siteSourceInfo().label,
                        url: siteSourceInfo().url,
                        positionAccuracy: siteSourceInfo().positionAccuracy
                    }),
                    // Restricted to Romanian territory only when the Romanian repertory is
                    // the site source. Outside Romania (DARE + ARIADNE) the box itself defines
                    // the background: a Romania-only predicate there rejects every candidate
                    // and the fit ends with "needs both site and background samples".
                    // The Romanian predicate answers "is this inside the national
                    // repertory's territory?"; it is wrong for every non-Romanian source,
                    // Denmark included, and would leave zero background samples.
                    backgroundAllowed: state.siteInput === 'csv' || isHoard() || outsideRegion() || denmarkRegion() ? null
                        : function (lat, lon) { return root.DetectLabRomaniaApmSites.insideRomania(lat, lon); },
                    period: state.period,
                    // Same prediction window as settlements: the result must cover
                    // the same area, with the same exclusions and the same render.
                    radiusKm: TRAIN_AREA_KM,
                    category: isHoard() ? 'hoards' : 'settlements', backgroundType: state.backgroundType,
                    minSlopeDeg: parseFloat(els.minSlope.value),
                    smoothDem: !!els.smooth.checked,
                    includeDrainage: !!els.drainage.checked,
                    strahlerMap: readStrahlerMap(),
                    waterClasses: core().WATER_CLASSES.filter(function (c) { return els.water[c].checked; }),
                    workerUrl: WORKER_URL
                };
            } else {
                params = readManualParams();
            }
        } catch (e) {
            setStatus(errText(e), 'error');
            return;
        }

        var runToken = { cancelled: false };
        state.token = runToken;
        params.token = runToken;
        state.busy = true;
        setBusyUi(true);
        setProgress(T('status.starting'), 2);
        stopLoadingPreview();
        // The variable analysis is the animation: real training samples, their
        // terrain values and how water/relief/soil are measured for them.
        var wantsPreview = mode === 'train' && els.previewCb.checked && root.DetectLabApmLoadingPreview;
        // TRAIN is the long run: put the animation on screen, blur the page and
        // hang the loading bar underneath it.
        if (mode === 'train') {
            if (openRunOverlay({ titleKey: isHoard() ? 'run.overlayHoardTitle' : 'run.overlayTitle',
                onCancel: cancelRun })) {
                runOverlay.update({ pct: 2, label: T('status.starting') });
            }
        }
        if (wantsPreview) {
            try {
                previewParams = params;
                // The overlay already holds the host; the widget draws inside it.
                loadingPreview = root.DetectLabApmLoadingPreview.create({ host: els.previewHost, t: T,
                    onCancel: cancelRun, onSkip: stopLoadingPreview, onStop: function () { params.onPreview = null; } });
                var view = loadingPreview;
                // Only now is the widget real: hand it to the overlay as the animation.
                if (runOverlay && runOverlay.setAnimation) {
                    runOverlay.setAnimation(els.previewHost);
                    // New host, new width: let the widget re-measure its canvas.
                    try { root.document.dispatchEvent(new root.Event('detectlab:hostchange')); } catch (ignore) {}
                }
                params.onPreview = function (event) { if (state.token === runToken && !runToken.cancelled) view.update(event); };
                ui.panel.scrollTop = 0;
            } catch (ignore) { stopLoadingPreview(); els.previewHost.replaceChildren(); }
        }
        params.onProgress = function (key, pct, vars) {
            if (state.token === runToken && !runToken.cancelled) {
                var label = T(key, vars);
                setProgress(label, pct);
                if (runOverlay) runOverlay.update({ pct: pct, label: label });
                if (loadingPreview) loadingPreview.setStage(key, vars);
            }
        };
        var session = mode === 'train' ? state.trainSession : state.manualSession;
        var job = mode === 'train' ? (isHoard() && state.backgroundType === 'known-sites' ? hoardRecords().createProvider().getKnownSites(state.centre).then(function(data){params.knownSites=data; return pipe().runTrain(session,params);}) : pipe().runTrain(session, params)) : pipe().runManual(session, params);

        job.then(function (res) {
            if (state.token !== runToken || runToken.cancelled) return;
            state.result = res;
            drawResult(res);
            setStatus(hasWarnings(res) ? T('status.doneWarn') : T('status.done'), 'ok');
        }).catch(function (err) {
            if (state.token !== runToken) return;
            if (pipe().isCancelled(err)) { setStatus(T('status.cancelled')); return; }
            setStatus(T('status.error', { msg: errText(err) }), 'error');
        }).then(function () {
            if (state.token !== runToken) return;
            stopLoadingPreview();
            closeRunOverlay();
            state.token = null;
            state.busy = false;
            setBusyUi(false);
            updateGate();
        });
    }

    function cancelRun() {
        stopLoadingPreview();
        closeRunOverlay();
        if (state.token) state.token.cancelled = true;
        [state.manualSession, state.trainSession].forEach(function (s) {
            if (s.worker) { s.worker.terminate(); s.worker = null; s.analysisKey = null; }
        });
        if (state.busy) { state.busy = false; setBusyUi(false); setStatus(T('status.cancelled')); }
    }

    function setBusyUi(busy) {
        els.cancel.hidden = !busy;
        els.period.disabled = busy || !state.records;
        [els.category,els.approximate,els.background].forEach(function(el){if(el)el.disabled=busy;});
        if (!busy) els.progress.hidden = true;
        updateGate();
    }

    /* ── rendering results and legend ────────────────────────────────────── */

    function clearResult() {
        var m = getMap();
        if (layer && m) m.removeLayer(layer);
        if (downweightedLayer && m) m.removeLayer(downweightedLayer);
        downweightedLayer = null; layer = null;
        state.result = null;
        els.results.hidden = true;
        els.exportBtn.disabled = true;
        els.clearBtn.disabled = true;
    }

    /** Built lazily on tap: no DOM node/table retained for every contour. */
    function hotspotPopup(feature,res) {
        var p=feature.properties||{},e=p.explanation;
        var box=h('div',{class:'apm-popup apm-hotspot-explanation'},[
            h('strong',{text:T('explain.title')}),
            h('div',{text:T('potential.'+(p.class||'veryhigh'))}),
            h('div',{text:p.areaM2!=null?T('result.area',{v:fmtKm2(p.areaM2/1e6)}):''})
        ]);
        function note(key,vars,cls){box.appendChild(h('p',{class:cls||'apm-explain-note',text:T(key,vars)}));}
        function num(n,d){return Number.isFinite(n)?n.toLocaleString(lang()==='ro'?'ro-RO':'en-GB',
            {minimumFractionDigits:d||0,maximumFractionDigits:d||0}):'—';}
        if(!e||e.status!=='available')note('explain.unavailable');
        else {
            note('explain.score',{mean:num(e.score.mean*100,1),min:num(e.score.min*100,1),max:num(e.score.max*100,1),threshold:num(e.threshold*100,1)});
            note(e.mode==='train'?'explain.train':'explain.manual');
            var period=res&&res.provenance&&res.provenance.sites&&res.provenance.sites.selectedPeriod;
            if(!period&&res)period=res.period;
            if(e.mode==='train'&&period)note('explain.period',{period:period==='all'?T('train.allPeriods'):
                (typeof period==='object'?period.label||T('explain.selectedPeriod'):String(period))});
            note('explain.scope',{n:num(e.cells)});
            var active=e.variables.filter(function(v){return v.weight>0&&v.contribution>0;});
            if(active.length)note('explain.leading',{variables:active.slice(0,2).map(function(v){return T('explain.var.'+v.id);}).join(', ')});
            var list=h('ul',{class:'apm-explain-variables'}),o=e.observations;
            e.variables.forEach(function(v){
                var row=h('li',{},[h('strong',{text:T('explain.var.'+v.id)})]);
                if(!v.weight)row.appendChild(h('div',{text:T('explain.unused')}));
                else {
                    row.appendChild(h('div',{text:T('explain.term',{fit:num(v.suitability*100,1),weight:num(v.weight*100,1),points:num(v.contribution*100,1)})}));
                    if(v.id==='altitude')row.appendChild(h('div',{text:T('explain.percentile',{v:num(o.altitudePercentile*100,1)})}));
                    if(v.id==='soil')row.appendChild(h('div',{text:T('explain.percentile',{v:num(o.soilPercentile*100,1)})}));
                    if(v.id==='slope')row.appendChild(h('div',{text:T('explain.slope',{v:num(o.slopeDeg,1)})}));
                    if(v.id==='aspect'){
                        row.appendChild(h('div',{text:o.aspectDeg==null?T('explain.mixedAspect'):T('explain.aspect',{v:num(o.aspectDeg,1)})}));
                        if(o.neutralAspectCells)row.appendChild(h('div',{text:T('explain.neutralAspect',{n:num(o.neutralAspectCells)})}));
                    }
                    if(v.id==='water'){
                        row.appendChild(h('div',{text:T('explain.bestWater')}));
                        if(!o.water.length)row.appendChild(h('div',{text:T('explain.noWater')}));
                        o.water.forEach(function(w){row.appendChild(h('div',{text:T('explain.waterDistance',
                            {class:T('water.'+w.class),v:num(w.meanM),n:num(w.cells)})}));});
                    }
                }
                list.appendChild(row);
            });
            box.appendChild(list);note('explain.terms');
        }
        note('explain.caution',{},'apm-explain-caution');
        return box;
    }

    function drawResult(res) {
        var m = getMap();
        if (layer && m) m.removeLayer(layer);
        // Separate panes keep outlines above the heat texture without blocking map gestures.
        if (m && !m.getPane('apmHeat')) {
            m.createPane('apmHeat').style.zIndex = 410;
            m.getPane('apmHeat').style.pointerEvents = 'none';
        }
        if (m && !m.getPane('apmHotspots')) m.createPane('apmHotspots').style.zIndex = 420;
        var outlines = root.L.geoJSON(res.geojson, {
            pane: 'apmHotspots',
            filter: function (f) { return f.properties.class === 'veryhigh'; },
            interactive: true,
            // Simplify the contour per zoom level: fewer path vertices to
            // re-project after every zoom on phones, visually identical.
            smoothFactor: 1.5,
            style: function () { return { color: '#d9f5ff', weight: 2, fill: true, fillColor: '#d9f5ff', fillOpacity: 0.001, fillRule: 'evenodd', opacity: 0.95, className: 'apm-hotspot-outline' }; },
            onEachFeature: function (f, l) {
                l.bindPopup(function(){return hotspotPopup(f,res);}, {
                    className:'apm-explanation-popup',minWidth:200,maxWidth:320,maxHeight:320,
                    autoPanPadding:[16,16]
                });
            }
        });
        var layers = [];
        if (res.heatmap && root.DetectLabApmHeatmap) layers.push(root.DetectLabApmHeatmap.createLayer(res.heatmap, root.L, { pane: 'apmHeat' }));
        layers.push(outlines);
        layer = root.L.layerGroup(layers);
        if (m && layer.addTo) layer.addTo(m);
        applyOpacity();
        renderResult(res);
        renderDownweightedSites(res);
        els.exportBtn.disabled = false;
        els.clearBtn.disabled = false;
    }

    function renderDownweightedSites(res) {
        var m=getMap();if(downweightedLayer&&m)m.removeLayer(downweightedLayer);downweightedLayer=null;
        var list=res&&res.mode==='train'&&res.diagnostics&&res.diagnostics.downweightedSites||[];
        if(!m||!root.L||!list.length)return;
        var markers=list.map(function(site){var marker=root.L.circleMarker([site.lat,site.lon],{radius:6,color:'#777',weight:2,fillColor:'#aaa',fillOpacity:.9});
            var reason=(site.reason||[]).map(function(k){return T('robust.var.'+k);}).join(', ')||T('robust.unusual');
            marker.bindTooltip(T('robust.tooltip',{reason:reason}));
            var box=h('div',{class:'apm-robust-popup'},[h('div',{text:reason}),h('button',{type:'button',class:'apm-btn apm-small',text:T('robust.restoreOne')})]);
            box.querySelector('button').addEventListener('click',function(){restoreRobust([site.sampleIndex]);});marker.bindPopup(box);return marker;});
        downweightedLayer=root.L.layerGroup(markers).addTo(m);
    }

    function restoreRobust(indices) {
        if(state.busy||!indices.length)return;
        indices.forEach(function(i){if(i!=null&&state.restoredRobustIndices.indexOf(i)<0)state.restoredRobustIndices.push(i);});
        state.busy=true;setBusyUi(true);setStatus(T('robust.restoring'),'busy');
        pipe().rerunTrain(state.trainSession,state.restoredRobustIndices).then(function(res){state.result=res;drawResult(res);setStatus(T('robust.restored'),'ok');}).catch(function(err){setStatus(T('status.error',{msg:errText(err)}),'error');}).then(function(){state.busy=false;setBusyUi(false);});
    }

    function applyOpacity() {
        var m = getMap();
        if (!m || !m.getPane) return;
        ['apmHeat', 'apmHotspots'].forEach(function (name) {
            var pane = m.getPane(name);
            if (pane) pane.style.opacity = String(state.opacity);
        });
    }

    function heatColour(classId, res) {
        var hm = root.DetectLabApmHeatmap;
        var thresholds = res && res.thresholds || { medium: 0.55, high: 0.7, veryhigh: 0.85 };
        return hm ? 'rgb(' + hm.colourAt(thresholds[classId], hm.stops(thresholds)).join(',') + ')' : '#ff633d';
    }

    function appendHeatLegend(container, res) {
        var hm = root.DetectLabApmHeatmap;
        var thresholds = res && res.thresholds || { medium: 0.55, high: 0.7, veryhigh: 0.85 };
        var ramp = hm ? hm.stops(thresholds) : [];
        var background = ramp.length ? 'linear-gradient(to right,' + ramp.map(function (stop) {
            return 'rgb(' + stop.colour.join(',') + ') ' + (stop.value * 100) + '%';
        }).join(',') + ')' : 'linear-gradient(to right,#243b7b,#35c6b4,#ffc857,#ff633d,#a81935)';
        container.appendChild(h('div', { class: 'apm-heat-ramp', role: 'img', 'aria-label': T('result.heatScale'), style: 'background:' + background }));
        container.appendChild(h('div', { class: 'apm-heat-labels' }, [h('span', { text: T('result.lower') }), h('span', { text: T('result.higher') })]));
        container.appendChild(h('div', { class: 'apm-legend-row' }, [h('span', { class: 'apm-hotspot-swatch' }), h('span', { text: T('result.hotspotsOnly') })]));
        if (res && res.thresholds) container.appendChild(h('div', { class: 'apm-note', text: T('result.hotspotCutoff', { v: Number(thresholds.veryhigh).toPrecision(3) }) }));
    }

    /* Keys starting with "info." are plain notes (shown in the same list, not counted as warnings). */
    function isInfoNote(m) { return !!m && typeof m.key === 'string' && m.key.indexOf('info.') === 0; }
    function hasWarnings(res) { return (res.warnings || []).some(function (w) { return !isInfoNote(w); }); }

    function renderResult(res) {
        var C = core();
        els.heatLegend.textContent = '';
        appendHeatLegend(els.heatLegend, res);
        var hotspotCount = res.geojson.features.filter(function (f) { return f.properties.class === 'veryhigh'; }).length;
        els.hotspotNote.textContent = T(hotspotCount ? 'result.hybridHelp' : 'result.noHotspots');
        els.resultRows.textContent = '';
        C.CLASSES.forEach(function (c) {
            var v = res.areaKm2 ? res.areaKm2[c.id] : 0;
            els.resultRows.appendChild(h('div', { class: 'apm-row' }, [
                h('span', { class: 'apm-swatch', style: 'background:' + heatColour(c.id, res) }),
                h('span', { class: 'apm-row-label', text: T('potential.' + c.id) }),
                h('span', { class: 'apm-row-value', text: fmtKm2(v || 0) })
            ]));
        });
        var prov = res.provenance || {};
        var parts = [];
        if (prov.dem) parts.push(T('result.dem') + ': ' + prov.dem.label + ' · ' + prov.dem.cellM + ' m' +
            (prov.dem.version ? ' · v' + prov.dem.version : '') + (prov.dem.tier === 'fallback' ? ' · ' + T('result.fallback') : ''));
        parts.push(T('result.water') + ': ' + (prov.water ? prov.water.label : T('result.waterNone')));
        if (prov.sites) parts.push(T('train.sitesTitle') + ': ' + prov.sites.label);
        parts.push(T('result.mode') + ': ' + (res.mode === 'train' ? T('mode.train') : T('mode.manual')));
        els.provenance.textContent = parts.join(' · ');

        els.warnings.textContent = '';
        (res.warnings || []).forEach(function (w) {
            var info = isInfoNote(w);
            els.warnings.appendChild(h('li', { class: info ? 'apm-info-note' : null, text: tm(w) }));
        });
        els.warnings.hidden = !(res.warnings && res.warnings.length);

        els.diag.textContent = '';
        if (res.mode === 'train' && res.diagnostics) {
            var d = res.diagnostics;
            var weights = d.weights ? Object.keys(d.weights).map(function (k) { return k + ' ' + fmtNum(d.weights[k], 2); }).join(', ') : T('result.none');
            var excluded = (d.excluded && d.excluded.length)
                ? d.excluded.map(function (e) { return e.variable + ' (' + e.reason + ')'; }).join('; ') : T('result.none');
            var hardText=Object.keys(d.hardExcluded||{}).filter(function(k){return d.hardExcluded[k];}).map(function(k){return T('robust.hard.'+k)+': '+d.hardExcluded[k];}).join(', ')||'0';
            var rows = [
                [T('robust.sitesUsed'), String(d.sitesUsed)],
                [T('robust.hardExcluded'), String(d.hardExcludedTotal || 0) + ' (' + hardText + ')'],
                [T('robust.positionRadius'), T('robust.positionRadiusValue',{v:d.positionMedianRadiusM||60})],
                [T('robust.downweighted'), String((d.downweightedSites||[]).length)],
                [T('robust.aucRobust'), fmtNum(d.cvRobust && d.cvRobust.auc, 2)],
                [T('robust.aucPlain'), fmtNum(d.cvPlain && d.cvPlain.auc, 2)],
                [T('robust.kvammeRobust'), fmtNum(d.cvRobust && d.cvRobust.kvamme75, 2)],
                [T('robust.kvammePlain'), fmtNum(d.cvPlain && d.cvPlain.kvamme75, 2)],
                [T('robust.weightChange'), fmtNum(d.weightChange, 2)],
                [T('result.confidence'), String(d.confidence || '—')],
                [T('result.weights'), weights],
                [T('result.excluded'), excluded]
            ];
            els.diag.appendChild(h('h4', { text: T('result.diag') }));
            rows.forEach(function (r) {
                els.diag.appendChild(h('div', { class: 'apm-row apm-row-diag' }, [
                    h('span', { class: 'apm-row-label', text: r[0] }),
                    h('span', { class: 'apm-row-value', text: r[1] })
                ]));
            });
            if(d.downweightedSites&&d.downweightedSites.length){var restoreAll=h('button',{type:'button',class:'apm-btn apm-small',text:T('robust.restoreAll'),onclick:function(){restoreRobust(d.downweightedSites.map(function(s){return s.sampleIndex;}));}});els.diag.appendChild(restoreAll);}
        }
        els.results.hidden = false;
    }

    function exportGeoJson() {
        if (!state.result) return;
        var res = state.result;
        var fc = JSON.parse(JSON.stringify(res.geojson));
        fc.features = fc.features.filter(function (f) { return f.properties.class === 'veryhigh'; });
        fc.metadata = {
            tool: 'DetectLab Next-Gen APM',
            mode: res.mode || state.mode,
            generated: new Date().toISOString(),
            centre: state.centre,
            radiusKm: state.mode === 'train' ? TRAIN_AREA_KM : state.radiusKm,
            provenance: res.provenance,
            warnings: res.warnings,
            diagnostics: res.diagnostics || null,
            rendering: { type: 'continuous-score-heatmap + veryhigh-only polygons', polygonClass: 'veryhigh',
                thresholds: res.thresholds, areas: 'classified score raster; not filtered polygon areas',
                heatmap: res.heatmap ? { width: res.heatmap.w, height: res.heatmap.h,
                    west: res.heatmap.west, north: res.heatmap.north, dLon: res.heatmap.dLon, dLat: res.heatmap.dLat,
                    aggregation: res.heatmap.aggregation } : null }
        };
        downloadBlob(JSON.stringify(fc), 'application/geo+json',
            'apm-' + (res.mode || 'manual') + '-' + new Date().toISOString().slice(0, 10) + '.geojson');
    }

    function downloadBlob(text, type, name) {
        var blob = new Blob([text], { type: type });
        var url = URL.createObjectURL(blob);
        var a = h('a', { href: url, download: name });
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
    }

    /* ── debug log ───────────────────────────────────────────────────────── */

    function setDebugMode(on) {
        prov().setDebug(on);
        try {
            if (on) root.localStorage.setItem(DEBUG_KEY, '1');
            else root.localStorage.removeItem(DEBUG_KEY);
        } catch (e) { /* ignore */ }
        renderDebugLog();
    }

    function debugRow(rec) {
        if (rec.kind === 'step') {
            var why = rec.reason ? ' — ' + tm(rec.reason) : '';
            return h('div', { class: 'apm-debug-row' + (rec.outcome === 'failed' ? ' apm-debug-bad' : '') }, [
                h('span', { class: 'apm-debug-code', text: String(rec.step).toUpperCase() }),
                h('span', { class: 'apm-debug-ms', text: rec.ms != null ? rec.ms + ' ms' : '' }),
                h('span', { class: 'apm-debug-url', text: rec.label + ' → ' + rec.outcome + why, title: rec.endpoint || '' })
            ]);
        }
        if (rec.kind === 'caps') {
            return h('div', { class: 'apm-debug-row' }, [
                h('span', { class: 'apm-debug-code', text: 'CAPS' }),
                h('span', { class: 'apm-debug-url', text: (rec.endpoint || '') + ' · ' + (rec.coverageId || (rec.layers || []).length + ' layers'), title: rec.endpoint || '' })
            ]);
        }
        var bad = rec.status == null || rec.status >= 400;
        var extra = [rec.contentType, rec.bytes != null ? rec.bytes + ' B' : null, rec.step, rec.reason ? tm(rec.reason) : null].filter(Boolean).join(' · ');
        return h('div', { class: 'apm-debug-row' + (bad ? ' apm-debug-bad' : '') }, [
            h('span', { class: 'apm-debug-code', text: rec.status != null ? String(rec.status) : 'ERR' }),
            h('span', { class: 'apm-debug-ms', text: rec.ms + ' ms' }),
            h('span', { class: 'apm-debug-url', text: rec.method + ' ' + rec.url + (rec.proxied ? ' (proxy)' : ''), title: rec.url }),
            extra ? h('span', { class: 'apm-debug-hint', text: extra }) : null
        ]);
    }

    /** Settings snapshot for the diagnostics export. Never throws. */
    function collectSettings() {
        function num(el) { return el ? Number(el.value) : null; }
        function chk(el) { return el ? !!el.checked : null; }
        var out = { mode: state.mode, radiusKm: state.radiusKm, period: state.period, smoothDem: chk(els.smooth),
            includeDrainage: chk(els.drainage), waterClasses: null, weights: null, minSlopeDeg: num(els.minSlope),
            minAreaM2: num(els.minArea), thresholdsPct: null, strahlerMap: null,
            demProxyEnabled: prov().CONFIG.proxy.enabled, debugMode: prov().isDebug() };
        try { out.waterClasses = core().WATER_CLASSES.filter(function (c) { return els.water[c].checked; }); } catch (e) { /* ignore */ }
        try { out.weights = { relief: num(els.wRelief), water: num(els.wWater), soil: num(els.wSoil) }; } catch (e) { /* ignore */ }
        try { out.thresholdsPct = { medium: num(els.tMed), high: num(els.tHigh), veryhigh: num(els.tVery) }; } catch (e) { /* ignore */ }
        try { out.strahlerMap = readStrahlerMap(); } catch (e) { out.strahlerMap = 'invalid: ' + errText(e); }
        return out;
    }

    /** Diagnostics bundle: request/step log, app version, user agent, point, radius and settings. */
    function diagnosticsBundle() {
        var res = state.result || null;
        return {
            generated: new Date().toISOString(),
            appVersion: prov().APP_VERSION,
            userAgent: root.navigator ? root.navigator.userAgent : null,
            page: root.location ? root.location.pathname : null,
            point: state.centre,
            radiusKm: state.mode === 'train' ? TRAIN_AREA_KM : state.radiusKm,
            settings: collectSettings(),
            // A support bundle must never hide an override in force.
            hoards: root.DetectLabApmHoards ? { reviewed: root.DetectLabApmHoards.ready(), trainingAllowed: root.DetectLabApmHoards.trainingAllowed(),
                override: root.DetectLabApmHoards.overridden(), openReviews: root.DetectLabApmHoards.openReviews() } : null,
            lastResult: res ? { mode: res.mode, provenance: res.provenance, warnings: res.warnings } : null,
            log: prov().getDebugLog()
        };
    }

    function renderDebugLog() {
        if (!els.debugList) return;
        var log = prov().getDebugLog();
        els.debugList.textContent = '';
        if (!log.length) els.debugList.appendChild(h('div', { class: 'apm-note', text: T('debug.empty') }));
        log.slice(-100).forEach(function (rec) { els.debugList.appendChild(debugRow(rec)); });
    }

    /* ── panel construction ──────────────────────────────────────────────── */

    function slider(key, min, max, step, value) {
        var input = h('input', { type: 'range', min: min, max: max, step: step, value: value });
        var out = h('output', { text: String(value) });
        input.addEventListener('input', function () { out.textContent = input.value; });
        var label = h('span', { key: key });
        return { row: h('label', { class: 'apm-field' }, [label, input, out]), input: input };
    }

    function numberField(key, value, opts) {
        var input = h('input', Object.assign({ type: 'number', value: value }, opts || {}));
        return { row: h('label', { class: 'apm-field' }, [h('span', { key: key }), input]), input: input };
    }

    function checkbox(key, checked) {
        var cb = h('input', { type: 'checkbox' });
        cb.checked = !!checked;
        return { cb: cb, row: h('label', { class: 'apm-check' }, [cb, h('span', { key: key })]) };
    }

    function defaultCurveText(name) {
        var C = core().DEFAULT_CURVES;
        var pts = name.indexOf('water_') === 0 ? C.water[name.slice(6)] : C[name];
        return pts.map(function (p) { return p[0] + ', ' + p[1]; }).join('\n');
    }

    function buildPanel() {
        var C = core();
        state.curveText = {};
        ['slope', 'altitude', 'aspectDeviation', 'soil'].concat(C.WATER_CLASSES.map(function (c) { return 'water_' + c; }))
            .forEach(function (n) { state.curveText[n] = defaultCurveText(n); });

        // Mode tabs
        var tabManual = h('button', { type: 'button', class: 'apm-tab', 'aria-pressed': 'true', onclick: function () { setMode('manual'); } });
        var tabTrain = h('button', { type: 'button', class: 'apm-tab', 'aria-pressed': 'false', onclick: function () { setMode('train'); } });
        bind(tabManual, 'mode.manual'); bind(tabTrain, 'mode.train');
        els.tabManual = tabManual; els.tabTrain = tabTrain;

        // On / off switch and premium gate
        els.switchText = h('span', { class: 'apm-switch-text' });
        els.switch = h('button', {
            type: 'button', role: 'switch', class: 'apm-switch', 'aria-checked': 'false',
            onclick: function () { setEnabled(!state.enabled); }
        }, [h('span', { class: 'apm-switch-knob' }), els.switchText]);
        els.gate = h('div', { class: 'apm-gate', role: 'note' });

        // Search point and radius
        els.pickBtn = h('button', { type: 'button', class: 'apm-btn apm-wide', onclick: function () { state.picking ? stopPick() : startPick(); } });
        els.pointText = h('div', { class: 'apm-point' });
        var radius = numberField('radius.label', state.radiusKm, { min: 1, max: 10, step: 0.5 });
        els.radius = radius.input;
        radius.input.addEventListener('change', function () {
            try { state.radiusKm = readRadius(); drawCentre(); } catch (e) { /* run() reports the error */ }
        });
        els.radiusRow = radius.row;
        els.trainNote = h('div', { class: 'apm-note', key: 'train.area' });

        // Weights
        var wRel = slider('weights.relief', 0, 1, 0.05, 0.6);
        var wWat = slider('weights.water', 0, 1, 0.05, 0.4);
        var wSoil = slider('weights.soil', 0, 1, 0.05, 0);
        els.wRelief = wRel.input; els.wWater = wWat.input; els.wSoil = wSoil.input;

        // Water classes and smoothing
        els.water = {};
        var waterRows = C.WATER_CLASSES.map(function (c) {
            var cb = checkbox('water.' + c, c !== 'artificial');
            els.water[c] = cb.cb;
            return cb.row;
        });
        var waterGroup = h('fieldset', { class: 'apm-group' }, [h('legend', { key: 'water.title' }), h('div', { class: 'apm-checks' }, waterRows)]);
        // EU-Hydro Drainage Network: advanced, off by default (modelled, not a mapped river)
        var drain = checkbox('water.drainage', false);
        els.drainage = drain.cb;
        var drainBox = h('div', { class: 'apm-drain' }, [drain.row, h('div', { class: 'apm-note', key: 'water.drainageNote' })]);
        var strahlerDefaults = prov().defaultStrahlerMap();
        els.strahler = {};
        var strahlerRows = core().WATER_CLASSES.filter(function (c) { return strahlerDefaults[c]; }).map(function (c) {
            var input = h('input', { type: 'text', class: 'apm-strahler-input', value: strahlerDefaults[c].join(', '), spellcheck: 'false' });
            els.strahler[c] = input;
            return h('label', { class: 'apm-field' }, [h('span', { key: 'water.' + c }), input]);
        });
        var strahlerBox = h('div', { class: 'apm-strahler' }, [h('span', { class: 'apm-note', key: 'water.strahler' })]
            .concat(strahlerRows, [h('div', { class: 'apm-note', key: 'water.strahlerNote' })]));
        var waterAdv = h('details', { class: 'apm-group' }, [h('summary', { key: 'water.advanced' }), drainBox, strahlerBox]);
        waterGroup.appendChild(waterAdv);
        var smooth = checkbox('smooth.label', false);
        els.smooth = smooth.cb;

        // Advanced
        var minSlope = numberField('adv.minSlope', 0.5, { min: 0, max: 20, step: 0.5 });
        var minArea = numberField('adv.minArea', 2500, { min: 0, step: 500 });
        var tMed = numberField('adv.tMed', 55, { min: 0, max: 99, step: 1 });
        var tHigh = numberField('adv.tHigh', 70, { min: 1, max: 99, step: 1 });
        var tVery = numberField('adv.tVery', 85, { min: 1, max: 100, step: 1 });
        els.minSlope = minSlope.input; els.minArea = minArea.input;
        els.tMed = tMed.input; els.tHigh = tHigh.input; els.tVery = tVery.input;

        // Curves (editable text, one "x, y" per line)
        var curveBlocks = Object.keys(state.curveText).map(function (name) {
            var ta = h('textarea', { class: 'apm-curve', rows: 4, spellcheck: 'false', 'data-curve': name });
            ta.value = state.curveText[name];
            ta.addEventListener('input', function () { state.curveText[name] = ta.value; });
            els['curve_' + name] = ta;
            var reset = h('button', { type: 'button', class: 'apm-btn apm-small', onclick: function () {
                state.curveText[name] = defaultCurveText(name); ta.value = state.curveText[name];
            } });
            bind(reset, 'curves.reset');
            return h('div', { class: 'apm-curve-block' }, [
                h('div', { class: 'apm-curve-head' }, [h('strong', { key: 'curves.' + name }), reset]),
                ta
            ]);
        });
        els.curveNote = h('div', { class: 'apm-note', key: 'curves.trainNote' });
        els.curvesBox = h('div', { class: 'apm-curves' }, [h('div', { class: 'apm-note', key: 'curves.help' })].concat(curveBlocks, [els.curveNote]));

        // TRAIN inputs
        els.category = h('select',{class:'apm-select apm-category-picker',onchange:changeCategory},[h('option',{value:'settlements',key:'hoard.settlements'}),h('option',{value:'hoards',key:'hoard.category'})]);
        els.approximate = h('input',{type:'checkbox',onchange:function(){state.includeApproximate=els.approximate.checked; if(state.siteInput==='csv'){ els.csvInput.value=''; state.records=null; state.periodChosen=false; loadPeriods(); updateGate(); setStatus(T('hoard.reupload'),'warn'); } else loadBuiltinSites();}});
        els.approximateRow = h('label',{class:'apm-field'},[els.approximate,h('span',{key:'hoard.approximate'})]);
        els.background = h('select',{class:'apm-select',onchange:function(){state.backgroundType=els.background.value;}},[h('option',{value:'random',key:'hoard.random'}),h('option',{value:'known-sites',key:'hoard.known'})]);
        els.hoardPending = h('div',{class:'apm-note',key:'hoard.pending'});
        // Hoard options are controls only: no radius/licence/chronology essays
        // and no override paragraph in the panel. The override still travels
        // with the result it belongs to (warn.hoardOverride).
        els.hoardOptions = h('div',{class:'apm-hoard-options'},[els.approximateRow,h('label',{class:'apm-field'},[h('span',{key:'hoard.background'}),els.background]),els.hoardPending]);
        els.loadSites = bind(h('button', { type: 'button', class: 'apm-btn apm-small', onclick: loadBuiltinSites }), 'train.reload');
        els.sitesCount = h('span', { class: 'apm-note' });
        els.csvInput = h('input', { type: 'file', accept: '.csv,text/csv', onchange: onCsvUpload });
        els.csvRow = h('label', { class: 'apm-field', hidden: true }, [h('span', { key: 'train.csvUpload' }), els.csvInput]);
        els.siteSummary = h('div', { class: 'apm-note', role: 'status' });
        els.period = h('select', { class: 'apm-select apm-period-picker', onchange: function () { onPeriodChanged(); updateGate(); } });
        els.periodRow = h('label', { class: 'apm-field' }, [h('span', { key: 'train.period' }), els.period]);
        els.periodRow.hidden = true;
        els.periodHint = h('div', { class: 'apm-note apm-period-hint', role: 'status' });
        els.countNote = h('div', { class: 'apm-note', role: 'status' });
        els.previewCb = h('input', { id: 'apmLoadingPreviewEnabled', type: 'checkbox', checked: true });
        els.previewOption = h('label', { class: 'apm-check' }, [els.previewCb, h('span', { key: 'preview.enable' })]);
        els.previewHost = h('div', { class: 'apm-preview-host' });
        els.trainBox = h('div', { class: 'apm-train' }, [
            h('label',{class:'apm-field'},[h('span',{key:'hoard.selector'}),els.category]),els.hoardOptions,
            (els.settlementSourceNote = h('div', { class: 'apm-note', key: 'train.sourceNote' })),
            els.loadSites, els.csvRow, els.sitesCount, els.siteSummary, els.periodRow, els.periodHint, els.countNote, els.previewOption,
            (els.settlementAreaNote = h('div', { class: 'apm-note', key: 'train.area' }))
        ]);

        // Actions and status
        els.run = h('button', { type: 'button', class: 'apm-btn apm-primary', onclick: run });
        els.cancel = h('button', { type: 'button', class: 'apm-btn', hidden: true, onclick: cancelRun });
        bind(els.cancel, 'run.cancel');
        els.exportBtn = h('button', { type: 'button', class: 'apm-btn', disabled: true, onclick: exportGeoJson });
        bind(els.exportBtn, 'run.export');
        els.clearBtn = h('button', { type: 'button', class: 'apm-btn', disabled: true, onclick: clearResult });
        bind(els.clearBtn, 'run.clear');
        els.progressBar = h('div', { class: 'apm-progress-bar' });
        els.progress = h('div', { class: 'apm-progress', hidden: true }, [els.progressBar]);
        els.status = h('div', { class: 'apm-status', role: 'status', 'aria-live': 'polite' });

        // Results
        els.resultRows = h('div', { class: 'apm-rows' });
        els.provenance = h('div', { class: 'apm-provenance' });
        els.heatLegend = h('div', { class: 'apm-result-scale' });
        els.hotspotNote = h('div', { class: 'apm-note' });
        els.warnings = h('ul', { class: 'apm-warnings', hidden: true });
        els.diag = h('div', { class: 'apm-diag' });
        els.results = h('div', { class: 'apm-results', hidden: true }, [
            h('h4', { key: 'result.title' }), els.heatLegend, els.hotspotNote, els.resultRows, els.provenance, els.warnings, els.diag
        ]);

        // Debug
        els.debugCb = h('input', { type: 'checkbox' });
        els.debugCb.checked = prov().isDebug();
        els.debugCb.addEventListener('change', function () { setDebugMode(els.debugCb.checked); });
        els.debugList = h('div', { class: 'apm-debug-list' });
        var dlBtn = h('button', { type: 'button', class: 'apm-btn apm-small', onclick: function () {
            downloadBlob(JSON.stringify(diagnosticsBundle(), null, 2),
                'application/json', 'apm-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
        } });
        bind(dlBtn, 'diag.download');
        var clBtn = h('button', { type: 'button', class: 'apm-btn apm-small', onclick: function () { prov().clearDebugLog(); renderDebugLog(); } });
        bind(clBtn, 'debug.clear');
        prov().onDebug(function () { renderDebugLog(); });

        var close = h('button', { type: 'button', class: 'apm-close', onclick: function () { minimizePanel(); } });
        close.setAttribute('aria-label', 'Minimize configuration');
        close.title = 'Minimize configuration';
        close.textContent = '−';

        var manualOnly = h('div', { class: 'apm-manual-only' }, [
            h('fieldset', { class: 'apm-group' }, [h('legend', { key: 'weights.title' }), wRel.row, wWat.row, wSoil.row]),
            h('details', { class: 'apm-group' }, [h('summary', { key: 'adv.title' }), minSlope.row, tMed.row, tHigh.row, tVery.row, minArea.row]),
            h('details', { class: 'apm-group' }, [h('summary', { key: 'curves.title' }), els.curvesBox])
        ]);
        var trainOnly = h('div', { class: 'apm-train-only' }, [
            h('fieldset', { class: 'apm-group' }, [h('legend', { key: 'train.sitesTitle' }), els.trainBox])
        ]);
        els.manualOnly = manualOnly; els.trainOnly = trainOnly;

        els.controls = h('div', { class: 'apm-controls' }, [
            h('div', { class: 'apm-group' }, [
                h('div', { class: 'apm-group-title', key: 'mode.label' }),
                h('div', { class: 'apm-tabs' }, [tabManual, tabTrain]),
                els.introManual = h('p', { class: 'apm-intro', key: 'intro.manual' }),
                els.introTrain = h('p', { class: 'apm-intro', key: 'intro.train' })
            ]),
            h('div', { class: 'apm-group' }, [
                h('div', { class: 'apm-group-title', key: 'point.title' }),
                els.pickBtn, els.pointText, els.radiusRow, els.trainNote
            ]),
            manualOnly, trainOnly, waterGroup,
            h('div', { class: 'apm-group' }, [
                h('label', { class: 'apm-check' }, [smooth.cb, h('span', { key: 'smooth.label' })])
            ])
        ]);

        var debugBox = h('details', { class: 'apm-group' }, [
            h('summary', { key: 'debug.title' }),
            h('label', { class: 'apm-check' }, [els.debugCb, h('span', { key: 'debug.mode' })]),
            h('div', { class: 'apm-actions' }, [dlBtn, clBtn]),
            els.debugList
        ]);

        var panel = h('section', { class: 'apm-panel', id: 'apmNextPanel', hidden: true, 'aria-hidden': 'true', 'aria-label': 'Next-Gen APM' }, [
            h('header', { class: 'apm-head' }, [
                h('h3', { key: 'panel.title' }),
                h('div', { class: 'apm-head-right' }, [close])
            ]),
            els.gate,
            els.previewHost,
            els.controls,
            h('div', { class: 'apm-actions' }, [els.run, els.cancel, els.exportBtn, els.clearBtn]),
            els.progress,
            els.status,
            els.results,
            debugBox
        ]);

        renderSwitch();
        renderPeriods();
        renderModeTabs();
        renderPoint();
        return panel;
    }

    function renderModeTabs() {
        if (!els.tabManual) return;
        var manual = state.mode === 'manual';
        els.tabManual.setAttribute('aria-pressed', String(manual));
        els.tabTrain.setAttribute('aria-pressed', String(!manual));
        els.manualOnly.hidden = !manual;
        els.trainOnly.hidden = manual;
        els.curveNote.hidden = manual;
        els.curvesBox.querySelectorAll('textarea').forEach(function (ta) { ta.disabled = !manual; });
        els.radiusRow.hidden = !manual;
        if (els.hoardOptions) els.hoardOptions.hidden = !isHoard();
        if (els.previewOption) els.previewOption.hidden = false;   // hoards get the same analysis preview
        if (els.settlementSourceNote) els.settlementSourceNote.hidden = isHoard();
        if (els.settlementAreaNote) els.settlementAreaNote.hidden = isHoard();
        els.trainNote.hidden = manual || isHoard();
        els.introManual.hidden = !manual;
        els.introTrain.hidden = manual || isHoard();
        els.controls.classList.toggle('apm-mode-train', !manual);
    }

    function setMode(mode) {
        if (mode === state.mode) return;
        if (state.busy) return;
        if (mode !== 'train' && state.sitesLoading) { cancelSiteLoad(); setStatus('', ''); }
        stopLoadingPreview();
        state.mode = mode;
        renderModeTabs();
        if (state.centre) drawCentre();
        if (mode === 'train') {
            if (state.records) loadPeriods();
            else if (!state.sitesLoading) loadBuiltinSites();
        }
        updateGate();
    }

    function setPanelVisible(open) {
        ui.panel.hidden = !open;
        ui.panel.setAttribute('aria-hidden', String(!open));
        document.body.classList.toggle('apm-panel-open', open);
        if (ui.btn) ui.btn.setAttribute('aria-expanded', String(open));
    }

    function togglePanel(force) {
        var open = typeof force === 'boolean' ? force : ui.panel.hidden;
        // Neither the layer-list button nor an external open() may cover the map mid-selection.
        if (open && state.picking) { setPanelVisible(false); return; }
        if (!open) { stopPick(); stopLoadingPreview(); } // close preview, not the background analysis
        setPanelVisible(open);
        if (open) { hideDock(); updateGate(); renderDebugLog(); }
    }

    function hideDock() {
        if (root.DetectLabWindowDock) root.DetectLabWindowDock.remove('apm-next');
    }

    function minimizePanel() {
        if (!root.DetectLabWindowDock) return;
        togglePanel(false);
        if (state.enabled) {
            root.DetectLabWindowDock.minimize('apm-next', T('panel.title'), function () { togglePanel(true); });
        }
    }

    function onLanguageChange() { refreshI18n(); }

    function init() {
        var needed = [root.DetectLabApmHeatmap, root.DetectLabApmPipeline, root.DetectLabApmCore, root.DetectLabApmSites, root.DetectLabApmProviders, root.DetectLabApmI18n];
        if (needed.some(function (m) { return !m; })) return;     // a script is missing: stay silent
        if (ui.panel) return;

        /* The switch used to come back on from localStorage
         * ('detectlab_apm_next').  Every layer starts off when the site opens
         * (2026-12-21), so nothing is read or written any more: the visitor
         * turns the layer on, and that choice lasts for this visit. */
        state.enabled = false;

        ui.panel = buildPanel();
        var rowToggle = document.getElementById('apmNextToggle');
        var opacity = document.getElementById('apmNextOpacity');
        if (rowToggle) rowToggle.addEventListener('change', function () { setEnabled(rowToggle.checked); });
        if (opacity) opacity.addEventListener('input', function () {
            state.opacity = Math.max(0, Math.min(1, Number(opacity.value) / 100));
            applyOpacity();
        });
        var host = document.querySelector('#map-section .map-frame') || document.querySelector('.map-frame') || document.body;
        host.appendChild(ui.panel);
        // Keep a launcher for standalone embeddings without the layer list.
        if (!rowToggle) {
            ui.btn = h('button', { type: 'button', id: 'apmNextBtn', class: 'apm-fab', 'aria-expanded': 'false', 'aria-controls': 'apmNextPanel', text: 'APM', onclick: function () { togglePanel(); } });
            host.appendChild(ui.btn);
        }
        document.addEventListener('detectlab:langchange', onLanguageChange);
        renderSwitch();
        updateGate();
        // The layer starts off, so there is nothing to minimize at startup:
        // the window stays closed (including PWA relaunches) until the visitor
        // turns the layer on. A window that was open when the page was left is
        // minimized to the drawer by the visibility handler instead.
        if (state.enabled && rowToggle) minimizePanel();
    }

    /* ── Archeological Report integration ──────────────────────────────────
     * The report window can use this panel's configuration as its APM
     * baseline: the same curves / weights / thresholds set up here ("custom"),
     * or a model trained on the known-site pool for the period the report
     * window asks for ("train"). The report supplies its own centre, radius,
     * period and cancellation token — everything else is read from this panel,
     * so the two features can never drift apart. */

    var reportSites = { key: null, records: null };

    function reportCentreKey(centre) {
        return Number(centre.lat).toFixed(5) + ',' + Number(centre.lon).toFixed(5);
    }

    /** Known-site pool for a report centre (50 km, cached per centre). */
    function loadReportSites(centre, token) {
        var key = 'settlements:' + reportCentreKey(centre);
        if (reportSites.key === key && reportSites.records) {
            return Promise.resolve(reportSites.records);
        }
        var provider = root.DetectLabRomaniaApmSites;
        if (!provider || typeof provider.createProvider !== 'function') {
            return Promise.reject(new Error('The known-sites dataset is unavailable.'));
        }
        var t = token || { cancelled: false };
        return provider.createProvider().getSites(centre, TRAIN_AREA_KM, { token: t }).then(function (records) {
            if (t.cancelled) throw new Error('Cancelled');
            if (records._meta && records._meta.outsideRomania) {
                throw new Error('The report point is outside the Romanian training dataset.');
            }
            reportSites = { key: key, records: records };
            return records;
        });
    }

    /** Hoard pool for a report centre — the same provider and 150 km window the
     * panel's TEZAURE mode uses, so the report never invents its own dataset. */
    function loadReportHoardSites(centre, token) {
        var provider = hoardRecords();
        if (!provider || typeof provider.createProvider !== 'function') {
            return Promise.reject(new Error('The hoard dataset is unavailable.'));
        }
        if (root.DetectLabApmHoards && !root.DetectLabApmHoards.trainingAllowed()) {
            return Promise.reject(new Error(T('hoard.pending')));
        }
        var key = 'hoards:' + reportCentreKey(centre);
        if (reportSites.key === key && reportSites.records) {
            return Promise.resolve(reportSites.records);
        }
        var t = token || { cancelled: false };
        return provider.createProvider().getSites(centre, hoardTrainingKm(),
            { token: t, filters: { include_approximate: !!state.includeApproximate } }).then(function (records) {
            if (t.cancelled) throw new Error('Cancelled');
            if (records._meta && records._meta.outsideRomania) {
                throw new Error('The report point is outside the hoard training dataset.');
            }
            reportSites = { key: key, records: records };
            return records;
        });
    }

    /** Period groups the report's TRAIN baseline can offer for this centre. */
    function reportPeriods(centre, token, category) {
        if (category === 'hoards') {
            return loadReportHoardSites(centre, token).then(function (records) {
                return hoardRecords().groups(records);
            });
        }
        return loadReportSites(centre, token).then(function (records) {
            return pipe().sitePool(records, centre).periods;
        });
    }

    /** Run this panel's configuration as someone else's APM baseline.
     * opts: { mode: 'custom'|'train', centre:{lat,lon}, radiusKm, periodKey,
     *         token, onProgress } → Promise<result> (geojson + thresholds). */
    function reportRun(opts) {
        opts = opts || {};
        if (!pipe() || !core()) return Promise.reject(new Error('APM Next-Gen is not loaded.'));
        if (state.busy || state.reportBusy) return Promise.reject(new Error('APM Next-Gen is already running — wait for it to finish.'));
        if (!els.wRelief) return Promise.reject(new Error('The APM Next-Gen panel is not ready yet.'));
        var centre = opts.centre;
        if (!centre) return Promise.reject(new Error(T('status.noPoint')));
        // Claim the shared worker sessions so the panel cannot start a second
        // analysis on top of the report's run (and vice versa).
        state.reportBusy = true;
        // The report gets the same on-screen animation and loading bar; the bar
        // follows this engine's own progress, the stage text says whose run it is.
        var reportOverlay = openRunOverlay({ titleKey: opts.mode === 'train' ? 'run.overlayReportTrain' : 'run.overlayReportCustom' });
        var reportLabel = T(opts.mode === 'train' ? 'run.overlayReportTrain' : 'run.overlayReportCustom');
        if (reportOverlay) reportOverlay.update({ pct: 1, label: reportLabel });
        // The report gets the same variable analysis: the panel's preview widget
        // is borrowed into the window and handed back when the run ends.
        var reportPreview = null, reportPreviewParams = null;
        function stopReportPreview() {
            if (reportPreviewParams) reportPreviewParams.onPreview = null;
            if (reportPreview) { try { reportPreview.stop(); } catch (ignore) {} }
            reportPreview = null; reportPreviewParams = null;
            if (reportOverlay && reportOverlay.clearAnimation) reportOverlay.clearAnimation();
        }
        function startReportPreview(params) {
            if (opts.mode !== 'train' || !reportOverlay || !els.previewCb || !els.previewCb.checked || !root.DetectLabApmLoadingPreview) return;
            try {
                reportPreviewParams = params;
                reportPreview = root.DetectLabApmLoadingPreview.create({ host: els.previewHost, t: T,
                    onCancel: function () { if (opts.token) opts.token.cancelled = true; },
                    onSkip: stopReportPreview,
                    onStop: function () { if (reportPreviewParams) reportPreviewParams.onPreview = null; } });
                reportOverlay.setAnimation(els.previewHost);
                try { root.document.dispatchEvent(new root.Event('detectlab:hostchange')); } catch (ignore) {}
                params.onPreview = function (event) { if (reportPreview) reportPreview.update(event); };
            } catch (ignore) { stopReportPreview(); els.previewHost.replaceChildren(); }
        }
        function closeReportOverlay() {
            stopReportPreview();
            // closeRunOverlay() removes the window and puts the preview host back.
            if (runOverlay === reportOverlay) closeRunOverlay();
            else if (reportOverlay) { try { reportOverlay.close(); } catch (ignore) {} }
            reportOverlay = null;
        }
        function release(value) { state.reportBusy = false; closeReportOverlay(); return value; }
        function releaseReject(err) { state.reportBusy = false; closeReportOverlay(); throw err; }
        function reportProgress(key, pct, vars) {
            if (reportOverlay) reportOverlay.update({ pct: pct, label: T(key, vars) });
            if (typeof opts.onProgress === 'function') opts.onProgress(key, pct, vars);
        }
        if (opts.mode === 'train') {
            // The report's trained baseline can learn from settlements or from
            // hoards; only the dataset (and its period groups) changes — the
            // model, the classes and the rendering stay exactly the same.
            var category = opts.category === 'hoards' ? 'hoards' : 'settlements';
            var loader = category === 'hoards' ? loadReportHoardSites : loadReportSites;
            return loader(centre, opts.token).then(function (records) {
                var groups = category === 'hoards' ? hoardRecords().groups(records) : pipe().sitePool(records, centre).periods;
                var period = null;
                if (opts.periodKey && opts.periodKey !== 'all') {
                    period = groups.filter(function (p) { return p.key === opts.periodKey; })[0] || null;
                    if (!period) throw new Error('Unknown training period.');
                }
                var params = {
                    centre: centre,
                    records: records,
                    period: period,
                    radiusKm: opts.radiusKm,
                    category: category,
                    backgroundType: category === 'hoards' ? state.backgroundType : 'random',
                    minSlopeDeg: parseFloat(els.minSlope.value),
                    smoothDem: !!els.smooth.checked,
                    includeDrainage: !!els.drainage.checked,
                    strahlerMap: readStrahlerMap(),
                    waterClasses: core().WATER_CLASSES.filter(function (c) { return els.water[c].checked; }),
                    workerUrl: WORKER_URL,
                    token: opts.token,
                    onProgress: reportProgress
                };
                startReportPreview(params);
                return pipe().runTrain(state.trainSession, params).then(function (res) {
                    res.mode = 'train';
                    res.category = category;
                    res.period = period;
                    return res;
                });
            }).then(release, releaseReject);
        }
        var params = readManualParams({
            centre: centre, radiusKm: opts.radiusKm,
            token: opts.token, onProgress: reportProgress
        });
        return pipe().runManual(state.manualSession, params).then(function (res) {
            res.mode = 'custom';
            return res;
        }).then(release, releaseReject);
    }

    root.DetectLabApmUi = {
        tm: tm,
        diagnosticsBundle: diagnosticsBundle,
        hotspotPopup: hotspotPopup,
        init: init,
        open: function () { togglePanel(true); },
        close: function () { togglePanel(false); },
        setEnabled: function (on) { setEnabled(on); },
        isEnabled: function () { return state.enabled; },
        report: { run: reportRun, periods: reportPeriods },
        state: function () { return { mode: state.mode, enabled: state.enabled, centre: state.centre, radiusKm: state.radiusKm, period: state.period, picking: state.picking }; }
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})(typeof window !== 'undefined' ? window : this);
