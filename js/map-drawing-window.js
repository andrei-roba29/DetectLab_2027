/* ==========================================================================
 * DetectLab — the Drawing window on the 2D map.
 *
 * Pressing the pin button (#btnCoord, js/map-app.js) also opens this
 * window: the terrain-viewer's Drawing fold (js/tools-drawing-ui.js) in
 * its own floating card, re-skinned to the same dark glass as the 3D
 * Animation window (v510). The fold fills itself from the shared engine
 * (js/tools-drawing.js), so the sheet's Drawing fold and this window are
 * two views of the same layers: modes, styling, import/export, the
 * Feature Iterator — everything the terrain-viewer Drawing does, here on
 * the 2D Leaflet map (the engine's map adapter already serves both).
 *
 * window.DetectLabDrawingWindow = { open, close, toggle, isOpen, translate }
 * ========================================================================== */
(function (root) {
    'use strict';
    if (!root || root.DetectLabDrawingWindow) return;

    var TEXTS = {
        title: ['Drawing', 'Desenare'],
        collapse: ['Collapse', 'Restrânge'],
        expand: ['Expand', 'Extinde'],
        close: ['Close drawing panel', 'Închide panoul de desenare'],
        scrollDown: ['Scroll down', 'Derulează în jos']
    };

    function lang() {
        try { return root._currentLang && root._currentLang() === 'ro' ? 1 : 0; }
        catch (e) { return 0; }
    }
    function t(key) {
        var pair = TEXTS[key];
        return pair ? pair[lang()] : key;
    }

    var CHEVRON_UP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 15l7-7 7 7"/></svg>';
    var CHEVRON_DOWN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 9l7 7 7-7"/></svg>';
    var CLOSE_X = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    /* The fallback loader's files, in dependency order — the subset of
     * js/tools.js's list the Drawing fold needs, fetched the same way when
     * the sheet's own API (DetectLabTools.ready) is unavailable. */
    var DRAW_FILES = ['tools-store', 'tools-ui', 'tools-elevation', 'tools-drawing-format', 'tools-map', 'tools-drawing', 'tools-drawing-ui'];
    var DRAW_VERSION = '20261224-drawing-window-pin';

    var win = null;
    var fold = null;
    var ui = null;
    var loading = null;

    function ensureWindow() {
        if (win) return win;
        win = document.createElement('div');
        win.id = 'map-drawing-window';
        win.className = 'dl-draw-window';
        win.setAttribute('role', 'dialog');
        win.setAttribute('aria-labelledby', 'map-drawing-title');
        win.hidden = true;
        win.innerHTML =
            '<div class="dl-draw-head">' +
                '<h2 id="map-drawing-title" class="dl-draw-title"></h2>' +
                '<button type="button" class="dl-draw-x">' + CLOSE_X + '</button>' +
            '</div>' +
            '<div class="dl-draw-bodywrap">' +
                '<div id="map-drawing-body" class="dl-draw-body">' +
                    /* initToolsDrawing fills this <details> with its own summary +
                     * controls; the summary stays hidden (the window header already
                     * carries the title) and the details stays open. */
                    '<details class="dl-draw-fold" id="map-drawing-fold" open></details>' +
                '</div>' +
                '<button type="button" class="dl-draw-scrollcue" hidden>' + CHEVRON_DOWN + '</button>' +
            '</div>' +
            '<div class="dl-draw-foot">' +
                '<button type="button" class="dl-draw-min" aria-expanded="true" aria-controls="map-drawing-body">' +
                    CHEVRON_UP + '<span class="dl-draw-min-label"></span>' +
                '</button>' +
            '</div>';
        document.body.appendChild(win);
        fold = win.querySelector('#map-drawing-fold');
        win.querySelector('.dl-draw-x').addEventListener('click', function () { close(); });
        win.querySelector('.dl-draw-min').addEventListener('click', function () {
            setCollapsed(!win.classList.contains('is-collapsed'));
        });
        win.querySelector('.dl-draw-scrollcue').addEventListener('click', function () { scrollBodyDown(); });
        var body = win.querySelector('.dl-draw-body');
        body.addEventListener('scroll', function () { updateScrollCue(); }, { passive: true });
        if (typeof root.ResizeObserver === 'function') {
            var observer = new root.ResizeObserver(function () { updateScrollCue(); });
            observer.observe(body);
            if (fold) observer.observe(fold);
        }
        root.addEventListener('resize', updateScrollCue);
        refreshCopy();
        return win;
    }

    function refreshCopy() {
        if (!win) return;
        var title = win.querySelector('.dl-draw-title');
        if (title) title.textContent = t('title');
        var closeBtn = win.querySelector('.dl-draw-x');
        if (closeBtn) {
            closeBtn.title = t('close');
            closeBtn.setAttribute('aria-label', t('close'));
        }
        var min = win.querySelector('.dl-draw-min');
        if (min) {
            var label = t(win.classList.contains('is-collapsed') ? 'expand' : 'collapse');
            min.title = label;
            min.setAttribute('aria-label', label);
            var minLabel = min.querySelector('.dl-draw-min-label');
            if (minLabel) minLabel.textContent = label;
        }
        if (ui && typeof ui.translate === 'function') ui.translate();
        updateScrollCue();
    }

    /* The scroll cue: a chevron pinned to the body's bottom edge, shown
     * only while the (scrollable) body still has content below the fold.
     * Tapping it scrolls most of a page down. */
    function updateScrollCue() {
        if (!win) return;
        var body = win.querySelector('.dl-draw-body');
        var cue = win.querySelector('.dl-draw-scrollcue');
        if (!body || !cue) return;
        var canScroll = body.scrollHeight > body.clientHeight + 4;
        var atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
        cue.hidden = !(canScroll && !atBottom && !win.hidden && !win.classList.contains('is-collapsed'));
        cue.title = t('scrollDown');
        cue.setAttribute('aria-label', t('scrollDown'));
    }

    function scrollBodyDown() {
        var body = win && win.querySelector('.dl-draw-body');
        if (!body) return;
        var step = Math.max(80, Math.round(body.clientHeight * 0.85));
        try { body.scrollBy({ top: step, behavior: 'smooth' }); }
        catch (e) { body.scrollTop += step; }
        root.setTimeout(updateScrollCue, 350);
    }

    function setCollapsed(collapsed) {
        if (!win) return;
        win.classList.toggle('is-collapsed', collapsed);
        var wrap = win.querySelector('.dl-draw-bodywrap');
        if (wrap) wrap.hidden = collapsed;
        var min = win.querySelector('.dl-draw-min');
        if (min) min.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        refreshCopy();
    }

    function open() {
        var w = ensureWindow();
        w.hidden = false;
        setCollapsed(false);
        refreshCopy();
        mountUI();
        root.setTimeout(updateScrollCue, 0);
    }

    function close() {
        if (win) win.hidden = true;
    }

    function toggle() {
        var w = ensureWindow();
        if (w.hidden) open(); else close();
    }

    function isOpen() {
        return !!win && !win.hidden;
    }

    function loadFiles() {
        if (loading) return loading;
        loading = new Promise(function (resolve, reject) {
            var left = DRAW_FILES.length;
            DRAW_FILES.forEach(function (name) {
                var script = document.createElement('script');
                /* Not async: the files are fetched together but run in the
                 * order they were added, which is their dependency order —
                 * the same contract as the sheet's loader (js/tools.js). */
                script.async = false;
                script.src = 'js/' + name + '.js?v=' + DRAW_VERSION;
                script.onload = function () { if (--left === 0) resolve(); };
                script.onerror = function () { reject(new Error('Could not load js/' + name + '.js')); };
                document.head.appendChild(script);
            });
        }).catch(function (error) {
            loading = null;
            throw error;
        });
        return loading;
    }

    function loadTools() {
        var api = root.DetectLabTools;
        var viaApi = (api && typeof api.ready === 'function')
            ? api.ready()
            : Promise.reject(new Error('tools API missing'));
        return viaApi.catch(function () { return loadFiles(); });
    }

    function mountUI() {
        if (ui) { ui.sync(); return; }
        loadTools().then(function () {
            if (!ui && fold && typeof root.initToolsDrawing === 'function') {
                var mounted = root.initToolsDrawing(fold, {});
                /* initToolsDrawing hands back a no-op stub when its engine
                 * or helpers are missing; only a real mount (one carrying
                 * start()) is kept, so the next open can retry. */
                if (mounted && typeof mounted.start === 'function') ui = mounted;
            }
            if (ui) ui.sync();
            updateScrollCue();
        }).catch(function () { /* the tools could not be fetched; the window keeps its empty fold */ });
    }

    root.DetectLabDrawingWindow = {
        open: open,
        close: close,
        toggle: toggle,
        isOpen: isOpen,
        translate: refreshCopy
    };
})(typeof window !== 'undefined' ? window : null);
