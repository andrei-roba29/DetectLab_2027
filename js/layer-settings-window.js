/* Settings windows for mirrored layers.
 *
 * When a layer's slider is put on the map (js/vertical-opacity-control.js) and
 * that layer has more settings than the slider, a window with those settings
 * opens too. The settings are MOVED from the layers panel (never cloned), so
 * ids and listeners keep working, and go back when the window closes.
 *   –  minimizes into the bottom drawer (js/map-window-dock.js)
 *   ×  closes; the slider stays on the map
 * The window also closes when its slider leaves the map. */
(function (root) {
    'use strict';

    var windows = [];          /* {id, key, el, body, sources:[], parts:[], title} */
    var seq = 0;

    function $(sel, host) { return (host || document).querySelector(sel); }
    function kids(node) { return node ? Array.prototype.slice.call(node.children) : []; }
    function list() { return Array.prototype.filter.call(arguments, Boolean); }
    function en() { return !!(root._currentLang && root._currentLang() === 'en'); }

    /* The settings belonging to a slider: {nodes, open} or null. `open` lists
       collapsed containers that must show inside the window. */
    function settingsFor(source) {
        var id = source.id || '', row, nodes = [], open = [];
        var sub = source.closest('.vm-controls') ? source.closest('.vm-controls') : null;
        if (id === 'lidarScannerDistance') {
            row = $('#lidarScannerRow');
            var distanceHead = source.previousElementSibling;
            nodes = kids(row).filter(function (n) {
                return n !== source && n !== distanceHead &&
                    !n.matches('.transp-layer-label, .premium-layer-lock-badge, button, .lsw-placeholder');
            });
        } else if (id === 'archeoPotDistance') {
            nodes = list($('#archeoPotentialRow .archeo-pot-mode'), $('#archeoPotStatus'), $('#archeoPotSummary'),
                $('#archeoPotLegendBubbles'), $('#archeoPotLegendHeat'));
        } else if (id === 'firingPlansOpacitySlider' || source.closest('#firingPlansVectorOpacityRow')) {
            nodes = list($('.firingplans-bg-toggle'), $('#firingPlansVectorOpacityRow'), $('#firingPlansVectorStatus'));
        } else if (id === 'hoardsOpacitySlider') {
            nodes = list($('#hoardsSubLayers'));
            open = nodes;
        } else if (id === 'romanOpacitySlider') {
            nodes = list($('#romanSubLayers'));
            open = nodes;
        } else if (/^lidarRo\dmOpacitySlider$/.test(id)) {
            nodes = list($('.lidar-gray-backing-option', source.parentElement));
        } else if (/^vegfp\w+OpacitySlider$/.test(id)) {
            var parts = kids(source.parentElement);
            nodes = list(parts[1], parts[parts.length - 1]).filter(function (n) { return n !== source; });
        } else if (id === 'satellite60sMapOpacitySlider') {
            var after = source.nextElementSibling;
            while (after) { nodes.push(after); after = after.nextElementSibling; }
        } else if (source.closest('.lidar-country-row')) {
            var select = $('select', source.closest('.lidar-country-row'));
            if (select) nodes = [select.closest('.dl-select') || select];
        } else if (source.parentElement && source.parentElement.matches('.vm-opacity')) {
            var opacityRow = source.parentElement;
            nodes = kids(opacityRow.parentElement).filter(function (n) { return n !== opacityRow && !n.matches('.lsw-placeholder'); });
        } else if (source.parentElement && source.parentElement.tagName === 'SUMMARY') {
            nodes = list($('.vm-controls', source.parentElement.parentElement));
            open = nodes;
        } else if (sub) {
            nodes = [sub];
            open = nodes;
        }
        /* Nothing to show (e.g. a 3D-only option while in 2D): no window. */
        var shown = nodes.filter(function (n) {
            return open.indexOf(n) !== -1 || !root.getComputedStyle || root.getComputedStyle(n).display !== 'none';
        });
        return shown.length ? { nodes: nodes, open: open, viz: !!source.closest('#vizPanel') } : null;
    }

    /* A window already holding this slider or these settings. */
    function find(source, found) {
        for (var i = 0; i < windows.length; i++) {
            var w = windows[i];
            if (w.sources.indexOf(source.id || source) !== -1) return w;
            if (w.el.contains(source)) return w;
            if (found && w.parts.some(function (p) { return found.nodes.indexOf(p.node) !== -1; })) return w;
        }
        return null;
    }

    /* The visualisation controls are styled under #vizPanel; repeat those rules
       for the window body, with the same (id level) specificity. */
    var vizStyled = false;
    function copyVizStyles() {
        if (vizStyled) return;
        vizStyled = true;
        function rules(listOfRules) {
            return Array.prototype.map.call(listOfRules, function (rule) {
                if (rule.selectorText) {
                    return rule.selectorText.indexOf('#vizPanel') === -1 ? '' :
                        rule.cssText.split('#vizPanel').join(':is(.lsw-viz,#lsw-none)');
                }
                if (rule.media && rule.cssRules) {
                    var inner = rules(rule.cssRules);
                    return inner ? '@media ' + rule.media.mediaText + '{' + inner + '}' : '';
                }
                return '';
            }).join('');
        }
        var css = '';
        Array.prototype.forEach.call(document.styleSheets, function (sheet) {
            try { css += rules(sheet.cssRules); } catch (e) { /* cross-origin sheet */ }
        });
        var style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
    }

    function small() { return (root.innerWidth || 1000) < 700; }

    function show(w) {
        if (root.DetectLabWindowDock) root.DetectLabWindowDock.remove(w.id);
        /* Phones have room for one window: the others go to the bottom bar. */
        if (small()) windows.forEach(function (o) { if (o !== w && !o.el.hidden) minimize(o); });
        w.el.hidden = false;
    }

    function minimize(w) {
        w.el.hidden = true;
        if (root.DetectLabWindowDock) root.DetectLabWindowDock.minimize(w.id, w.title, function () { show(w); });
        else w.el.hidden = false;
    }

    function close(w) {
        var index = windows.indexOf(w);
        if (index === -1) return;
        windows.splice(index, 1);
        if (root.DetectLabWindowDock) root.DetectLabWindowDock.remove(w.id);
        w.parts.forEach(function (p) {
            p.node.classList.remove('lsw-force');
            if (p.anchor.parentNode) p.anchor.parentNode.replaceChild(p.node, p.anchor);
        });
        if (w.placeholder && w.placeholder.parentNode) w.placeholder.parentNode.removeChild(w.placeholder);
        w.el.remove();
    }

    function button(cls, label, text, onClick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.setAttribute('aria-label', label);
        b.title = label;
        b.textContent = text;
        b.addEventListener('click', function (event) { event.stopPropagation(); onClick(); });
        return b;
    }

    /* The header drags the window around the map. */
    function drag(el, handle) {
        var from = null;
        handle.addEventListener('pointerdown', function (event) {
            if (event.target.closest('button')) return;
            from = { x: event.clientX - el.offsetLeft, y: event.clientY - el.offsetTop };
            if (handle.setPointerCapture) handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', function (event) {
            if (!from) return;
            var host = el.parentElement;
            el.style.left = Math.max(0, Math.min(host.clientWidth - el.offsetWidth, event.clientX - from.x)) + 'px';
            el.style.top = Math.max(0, Math.min(host.clientHeight - 48, event.clientY - from.y)) + 'px';
        });
        handle.addEventListener('pointerup', function () { from = null; });
        handle.addEventListener('pointercancel', function () { from = null; });
    }

    function create(source, title, found) {
        title = String(title || '').replace(/^Opacit(ate|y)( %)?\s*·\s*/i, '') || String(title || '');
        var host = $('#map-section .map-frame') || $('.map-frame') || document.body;
        var w = { id: 'layer-settings-' + (++seq), title: title, sources: [], parts: [] };
        var el = w.el = document.createElement('div');
        el.className = 'lsw-window' + (windows.length ? ' lsw-second' : '');
        el.id = w.id;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', title);
        var head = document.createElement('div');
        head.className = 'lsw-head';
        var name = document.createElement('span');
        name.className = 'lsw-title';
        name.textContent = title;
        head.appendChild(name);
        head.appendChild(button('lsw-btn', en() ? 'Minimize' : 'Minimizează', '–', function () { minimize(w); }));
        head.appendChild(button('lsw-btn', en() ? 'Close' : 'Închide', '×', function () { close(w); }));
        w.body = document.createElement('div');
        w.body.className = 'lsw-body';
        if (found.viz) { w.body.className += ' lsw-viz'; copyVizStyles(); }
        el.appendChild(head);
        el.appendChild(w.body);
        /* Map gestures must not start through the window. */
        ['click', 'dblclick', 'pointerdown', 'mousedown', 'touchstart', 'wheel'].forEach(function (type) {
            el.addEventListener(type, function (event) { event.stopPropagation(); }, { passive: true });
        });
        drag(el, head);

        var first = found.nodes[0];
        w.placeholder = button('lsw-placeholder', '', '', function () { show(w); });
        w.placeholder.removeAttribute('aria-label');
        w.placeholder.textContent = en() ? 'Settings are open in the map window' : 'Setările sunt deschise în fereastra de pe hartă';
        w.placeholder.title = w.placeholder.textContent;
        first.parentNode.insertBefore(w.placeholder, first);
        found.nodes.forEach(function (node) {
            var anchor = document.createComment('lsw');
            node.parentNode.replaceChild(anchor, node);
            w.body.appendChild(node);
            if (found.open.indexOf(node) !== -1) node.classList.add('lsw-force');
            w.parts.push({ node: node, anchor: anchor });
        });
        host.appendChild(el);
        windows.push(w);
        return w;
    }

    var api = {
        settingsFor: settingsFor,
        /* A slider was put on the map (or its layer tapped again). */
        open: function (source, title) {
            if (!source || !source.closest) return;
            var w = find(source, null);
            if (!w) {
                var found = settingsFor(source);
                if (!found) return;
                w = find(source, found) || create(source, title, found);
            }
            var key = source.id || source;
            if (w.sources.indexOf(key) === -1) w.sources.push(key);
            show(w);
        },
        /* A slider left the map. */
        release: function (source) {
            if (!source) return;
            var key = source.id || source;
            windows.slice().forEach(function (w) {
                var i = w.sources.indexOf(key);
                if (i === -1) return;
                w.sources.splice(i, 1);
                if (!w.sources.length) close(w);
            });
        },
        /* Bring back the window of a slider, if it is open or minimized. */
        show: function (sourceId) {
            for (var i = 0; i < windows.length; i++) {
                if (windows[i].sources.indexOf(sourceId) !== -1) { show(windows[i]); return true; }
            }
            return false;
        }
    };
    root.DetectLabLayerWindows = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
