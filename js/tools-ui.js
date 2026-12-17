/* ==========================================================================
 * DetectLab Tools — what the four tool panels share.
 *
 *   window.DetectLabToolsUI
 *     icon(key)                  an inline SVG (24 px, stroke = currentColor)
 *     lang()                     'ro' | 'en'
 *     texts(table)               → { t(key), fmt(key, params) } for a [en, ro] table
 *     labels(root, t)            fills every [data-tl], [data-tl-title], …
 *     esc(value)                 HTML-escaped text
 *     num(value, digits)         '123.4' or '—'
 *     distance(m)                '123 m' / '1.23 km' / '—'
 *     latlng(point)              '45.123456, 23.123456'
 *     toast(message, tone)       a short message at the bottom of the screen
 *     download(blob, filename)
 * ========================================================================== */
(function () {
    'use strict';

    const PATHS = {
        pencil: 'M4 20l4-1 11-11-3-3L5 16zM14 7l3 3',
        mountain: 'M3 20l6-10 4 6 2-3 6 7z',
        sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19',
        film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4',
        play: 'M7 4l13 8-13 8z',
        stop: 'M6 6h12v12H6z',
        trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
        plus: 'M12 5v14M5 12h14',
        upload: 'M12 16V4m-5 5 5-5 5 5M4 20h16',
        download: 'M12 4v12m-5-5 5 5 5-5M4 20h16',
        link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
        close: 'M6 6l12 12M18 6 6 18',
        target: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
        route: 'M6 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 16h7a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h7',
        eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
        camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
        refresh: 'M4 12a8 8 0 0 1 14-5M20 12a8 8 0 0 1-14 5M18 3v4h-4M6 21v-4h4',
        dock: 'M3 5h18v14H3zM3 14h18',
        prev: 'M15 5l-7 7 7 7',
        next: 'M9 5l7 7-7 7',
        zoom: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.5-4.5M8 11h6M11 8v6',
        select: 'M5 3l14 7-6 2-2 6z',
        line: 'M5 19L19 5M5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM19 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
        polygon: 'M12 3l8 7-3 10H7L4 10z',
        rectangle: 'M4 6h16v12H4z',
        circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
        loop: 'M17 3l3 3-3 3M4 12V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 12v3a3 3 0 0 1-3 3H4',
        clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
        calendar: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4',
        layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
        edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
        help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01',
        chevron: 'M6 9l6 6 6-6',
        spinner: 'M12 3a9 9 0 1 0 9 9'
    };

    function icon(key) {
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' + (PATHS[key] || '') + '"/></svg>';
    }
    function lang() {
        try {
            return window._currentLang && window._currentLang() === 'ro' ? 'ro' : 'en';
        } catch (e) {
            return 'en';
        }
    }
    /** A [en, ro] table → t(key) and fmt(key, { name: value }). */
    function texts(table) {
        const t = (key) => (table[key] ? table[key][lang() === 'ro' ? 1 : 0] : key);
        const fmt = (key, params) => t(key).replace(/\{(\w+)\}/g, (_, name) => (params && params[name] != null ? params[name] : ''));
        return { t, fmt };
    }
    /** Fills the static labels of a panel: data-tl (text), data-tl-title
     *  (title + aria-label), data-tl-aria, data-tl-placeholder. */
    function labels(root, t) {
        root.querySelectorAll('[data-tl]').forEach((el) => { el.textContent = t(el.dataset.tl); });
        root.querySelectorAll('[data-tl-title]').forEach((el) => {
            const text = t(el.dataset.tlTitle);
            el.title = text;
            el.setAttribute('aria-label', text);
        });
        root.querySelectorAll('[data-tl-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.tlAria)); });
        root.querySelectorAll('[data-tl-placeholder]').forEach((el) => { el.setAttribute('placeholder', t(el.dataset.tlPlaceholder)); });
    }
    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function num(value, digits) {
        return Number.isFinite(value) ? value.toFixed(digits === undefined ? 1 : digits) : '—';
    }
    function distance(m) {
        if (!Number.isFinite(m)) return '—';
        if (Math.abs(m) >= 1000) return (m / 1000).toFixed(2) + ' km';
        return Math.round(m) + ' m';
    }
    function latlng(point) {
        return point ? point.lat.toFixed(6) + ', ' + point.lng.toFixed(6) : '—';
    }

    let toastEl = null;
    let toastTimer = null;
    function toast(message, tone) {
        if (!document.body || !message) return;
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'tl-toast';
            toastEl.setAttribute('role', 'status');
            document.body.appendChild(toastEl);
        }
        toastEl.textContent = message;
        toastEl.dataset.tone = tone || 'info';
        toastEl.classList.add('is-on');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), tone === 'error' ? 6000 : 3200);
    }
    function download(blob, filename) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }

    window.DetectLabToolsUI = { icon, lang, texts, labels, esc, num, distance, latlng, toast, download, PATHS };
})();
