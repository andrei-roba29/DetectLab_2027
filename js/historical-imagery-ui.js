/* ════════════════════════════════════════════════════════════════════════
   DetectLab — Historical images: the switch and the year bar
   ────────────────────────────────────────────────────────────────────────
   The "Historical images" switch of the Raster Basemap row (the card itself
   is built by js/visualization-modes.js) and the bar at the bottom of the
   main map that lists the years with an image at the map centre.

   The bar is fed by js/historical-imagery.js and only shows what the engine
   has found so far: picking a year replaces the base satellite image with
   that year's image, "Present" brings the base back. Nothing here draws an
   image of its own — with the switch off the bar is hidden and no request is
   made.
   ════════════════════════════════════════════════════════════════════════ */
(function () {
    'use strict';

    var engine = window.DetectLabHistoricalImagery;
    if (!engine) return;
    var doc = document;
    var frame = doc.querySelector('.map-frame');
    if (!frame) return;

    var strings = {
        region: ['Historical images', 'Imagini istorice'],
        years: ['Years with an image at the map centre', 'Anii cu imagine în centrul hărții'],
        present: ['Present', 'Prezent'],
        presentStatus: ['Present-day base map', 'Harta de bază actuală'],
        available: ['years with an image here', 'ani cu imagine aici'],
        loading: ['Looking for images at the map centre', 'Se caută imagini în centrul hărții'],
        searching: ['Looking for images at the new centre', 'Se caută imagini la noul centru'],
        none: [
            'No historical image covers the map centre. Move the map or zoom in.',
            'Nicio imagine istorică nu acoperă centrul hărții. Mută harta sau apropie-te.'
        ],
        noMap: ['The map is not ready yet.', 'Harta nu este încă pregătită.'],
        missing: ['That year has no image at the map centre.', 'Anul ales nu are imagine în centrul hărții.'],
        loadError: ['This image could not be loaded here.', 'Această imagine nu a putut fi încărcată aici.'],
        only2d: ['drawn on the 2D map only', 'doar pe harta 2D'],
        close: ['Close historical images', 'Închide imaginile istorice'],
        prev: ['Previous image of this year', 'Imaginea anterioară a acestui an'],
        next: ['Next image of this year', 'Imaginea următoare a acestui an']
    };
    function t(pair) {
        return pair[(typeof window._currentLang === 'function' && window._currentLang()) === 'ro' ? 1 : 0];
    }
    /** Attribution strings carry HTML entities ("&copy;"); as text they must
     *  not show the entity itself. A <textarea> decodes them without ever
     *  putting the string into a document. */
    function plain(html) {
        var box = doc.createElement('textarea');
        box.innerHTML = String(html == null ? '' : html);
        return box.value;
    }
    function safeUrl(url) { return /^https?:\/\//i.test(String(url || '')) ? String(url) : ''; }
    function viewer3dOpen() {
        var viewer = window.DetectLabMap3D;
        try { return !!(viewer && typeof viewer.isOpen === 'function' && viewer.isOpen()); } catch (e) { return false; }
    }

    /* ── the bar ────────────────────────────────────────────────────────── */

    var bar = doc.createElement('div');
    bar.className = 'hist-bar';
    bar.id = 'historicalImagesBar';
    bar.hidden = true;
    bar.setAttribute('role', 'region');
    bar.innerHTML =
        '<div class="hist-head">' +
            '<span class="hist-title"></span>' +
            '<span class="hist-status" role="status" aria-live="polite"></span>' +
            '<span class="hist-step" hidden>' +
                '<button type="button" class="hist-arrow" data-step="-1">\u2039</button>' +
                '<span class="hist-count"></span>' +
                '<button type="button" class="hist-arrow" data-step="1">\u203a</button>' +
            '</span>' +
            '<button type="button" class="hist-close">\u00d7</button>' +
        '</div>' +
        '<div class="hist-years" role="group"></div>' +
        '<div class="hist-credit" hidden></div>';
    frame.appendChild(bar);

    var titleEl = bar.querySelector('.hist-title');
    var statusEl = bar.querySelector('.hist-status');
    var stepWrap = bar.querySelector('.hist-step');
    var countEl = bar.querySelector('.hist-count');
    var closeBtn = bar.querySelector('.hist-close');
    var row = bar.querySelector('.hist-years');
    var creditEl = bar.querySelector('.hist-credit');

    var signature = null;        /* the year list the chips were built from */
    var shownId = null;          /* the entry the pressed chip was centred on */

    function makeChip(label, value) {
        var chip = doc.createElement('button');
        chip.type = 'button';
        chip.className = 'hist-year' + (value === 'present' ? ' hist-present' : '');
        chip.dataset.year = String(value);
        chip.textContent = label;
        chip.setAttribute('aria-pressed', 'false');
        chip.addEventListener('click', function () {
            if (value === 'present') engine.selectPresent();
            else engine.selectYear(Number(value));
        });
        return chip;
    }
    function centreChip(chip, smooth) {
        if (!chip || !row.clientWidth) return;
        var max = row.scrollWidth - row.clientWidth;
        var left = Math.max(0, Math.min(max, chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2));
        if (typeof row.scrollTo === 'function') row.scrollTo({ left: left, behavior: smooth ? 'smooth' : 'auto' });
        else row.scrollLeft = left;
    }
    function chipFor(value) { return row.querySelector('[data-year="' + value + '"]'); }

    function renderYears(state) {
        var next = state.years.map(function (group) { return group.year; }).join(',');
        var selected = state.selected;
        var pressed = selected ? String(selected.year) : 'present';
        var rebuilt = next !== signature;
        if (rebuilt) {
            signature = next;
            row.textContent = '';
            state.years.forEach(function (group) { row.appendChild(makeChip(String(group.year), group.year)); });
            row.appendChild(makeChip(t(strings.present), 'present'));
            /* A new list opens where the choice is: on the selected year, or
               at its right end (the recent years and the present). */
            centreChip(chipFor(pressed) || row.lastElementChild, false);
            shownId = selected ? selected.id : null;
        }
        for (var i = 0; i < row.children.length; i++) {
            var chip = row.children[i];
            chip.setAttribute('aria-pressed', String(chip.dataset.year === pressed));
        }
        var id = selected ? selected.id : null;
        if (!rebuilt && id !== shownId) {
            shownId = id;
            centreChip(chipFor(pressed), true);
        }
    }

    function statusText(state) {
        if (state.error === 'map') return t(strings.noMap);
        if (state.layerError === 'load') return t(strings.loadError);
        if (state.layerError === 'missing') return t(strings.missing);
        var progress = state.loading && state.progress && state.progress.total
            ? ' ' + state.progress.done + '/' + state.progress.total
            : '';
        if (state.pending || (state.loading && !state.years.length)) return t(strings.loading) + progress;
        if (state.loading && state.stale) return t(strings.searching) + progress;
        if (!state.years.length) return t(strings.none);
        var entry = state.selected;
        if (!entry) {
            return t(strings.presentStatus) + ' \u00b7 ' + state.years.length + ' ' + t(strings.available);
        }
        var text = entry.year + ' \u00b7 ' + entry.sourceShort + ' \u00b7 ' + entry.label;
        if (entry.when && String(entry.when) !== String(entry.year)) text += ' \u00b7 ' + entry.when;
        /* The two global series are canvas tiles: the 3D deck cannot read
           them as a tile URL, so there the year shows the terrain alone. */
        if ((entry.type === 'timelapse' || entry.type === 'pc') && viewer3dOpen()) text += ' \u2014 ' + t(strings.only2d);
        return text;
    }

    function renderHead(state) {
        var text = statusText(state);
        if (statusEl.textContent !== text) statusEl.textContent = text;
        var selected = state.selected;
        var group = null;
        if (selected) {
            for (var i = 0; i < state.years.length; i++) {
                if (state.years[i].year === selected.year) { group = state.years[i]; break; }
            }
        }
        var several = !!(group && group.entries.length > 1);
        stepWrap.hidden = !several;
        if (several) countEl.textContent = (engine.selectedIndex() + 1) + '/' + group.entries.length;
    }

    function renderCredit(state) {
        var entry = state.selected;
        creditEl.hidden = !entry;
        if (!entry) { creditEl.textContent = ''; return; }
        var text = plain(entry.attribution);
        var url = safeUrl(entry.infoUrl);
        creditEl.textContent = '';
        if (url) {
            var link = doc.createElement('a');
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = text;
            creditEl.appendChild(link);
        } else {
            creditEl.textContent = text;
        }
        creditEl.title = [entry.licence, entry.note].filter(Boolean).join(' \u2014 ');
    }

    var retry = null;
    function watchForMap(state) {
        if (state.error !== 'map') {
            if (retry) { clearInterval(retry); retry = null; }
            return;
        }
        if (retry) return;
        /* The switch was flipped before the map existed: look again. */
        retry = setInterval(function () {
            if (!engine.isEnabled()) return;
            if (!window._dlMap) return;
            clearInterval(retry);
            retry = null;
            engine.refresh();
        }, 500);
    }

    function syncBox(state) {
        var box = doc.getElementById('vm-historical');
        if (box && box.checked !== state.enabled) box.checked = state.enabled;
    }

    /* What the bar needs on the map frame (css/historical-imagery.css):
     *  · --hist-bar-h    its own height, so the controls that share the bottom
     *                    edge can step above it;
     *  · --hist-stack-top the top edge of the 2D/3D switch in the installed
     *                    PWA's bottom-left column, measured by
     *                    js/map3d-terrain.js on .map-wrapper — a sibling of the
     *                    bar, so the value is copied here. */
    var published = { height: '', stack: '' };
    function publishHeight() {
        var mapEl = doc.getElementById('detectlab-map');
        var host = mapEl && mapEl.parentNode;
        var stack = '';
        try {
            stack = host && typeof window.getComputedStyle === 'function'
                ? String(window.getComputedStyle(host).getPropertyValue('--m3d-stack-top') || '').trim()
                : '';
        } catch (e) { stack = ''; }
        var height = '';
        if (!bar.hidden) {
            var measured = bar.offsetHeight;
            if (measured) height = measured + 'px';
        }
        if (height !== published.height) {
            published.height = height;
            if (height) frame.style.setProperty('--hist-bar-h', height);
            else frame.style.removeProperty('--hist-bar-h');
            /* In 3D the analysis dock is measured above the switch and the 3D
             * bar, which have just moved: that measurement runs on `resize`. */
            if (doc.body && doc.body.classList.contains('is-3d') && typeof window.dispatchEvent === 'function') {
                try { window.dispatchEvent(new Event('resize')); } catch (e) { /* optional */ }
            }
        }
        if (stack !== published.stack) {
            published.stack = stack;
            if (stack) frame.style.setProperty('--hist-stack-top', stack);
            else frame.style.removeProperty('--hist-stack-top');
        }
    }

    function render(state) {
        syncBox(state);
        bar.hidden = !state.enabled;
        if (!state.enabled) {
            signature = null;
            shownId = null;
            watchForMap(state);
            publishHeight();
            return;
        }
        renderYears(state);
        renderHead(state);
        renderCredit(state);
        watchForMap(state);
        publishHeight();
    }

    function translate() {
        bar.setAttribute('aria-label', t(strings.region));
        row.setAttribute('aria-label', t(strings.years));
        closeBtn.title = t(strings.close);
        closeBtn.setAttribute('aria-label', t(strings.close));
        bar.querySelector('[data-step="-1"]').title = t(strings.prev);
        bar.querySelector('[data-step="-1"]').setAttribute('aria-label', t(strings.prev));
        bar.querySelector('[data-step="1"]').title = t(strings.next);
        bar.querySelector('[data-step="1"]').setAttribute('aria-label', t(strings.next));
        var present = chipFor('present');
        if (present) present.textContent = t(strings.present);
    }

    /* ── events ─────────────────────────────────────────────────────────── */

    closeBtn.addEventListener('click', function () { engine.setEnabled(false); });
    bar.querySelectorAll('.hist-arrow').forEach(function (button) {
        button.addEventListener('click', function () { engine.step(Number(button.dataset.step)); });
    });

    /* A mouse wheel over the years scrolls them sideways, and only while
       there is somewhere to go: at either end the page keeps scrolling. */
    row.addEventListener('wheel', function (event) {
        if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        var max = row.scrollWidth - row.clientWidth;
        if (max <= 0) return;
        var before = row.scrollLeft;
        var next = Math.max(0, Math.min(max, before + (event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY)));
        if (next === before) return;
        row.scrollLeft = next;
        event.preventDefault();
    }, { passive: false });

    /* Arrow keys walk the years: the chip that takes the focus is the one
       that gets picked, like a tab strip. */
    row.addEventListener('keydown', function (event) {
        var key = event.key;
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
        var chips = Array.prototype.slice.call(row.children);
        if (!chips.length) return;
        var at = chips.indexOf(doc.activeElement);
        if (at === -1) {
            at = chips.indexOf(row.querySelector('[aria-pressed="true"]'));
            if (at === -1) at = chips.length - 1;
        }
        var to = key === 'ArrowLeft' ? at - 1 : key === 'ArrowRight' ? at + 1 : key === 'Home' ? 0 : chips.length - 1;
        if (to < 0 || to >= chips.length) return;
        event.preventDefault();
        chips[to].focus();
        chips[to].click();
    });

    doc.addEventListener('detectlab:langchange', function () {
        translate();
        render(engine.getState());
    });

    /* The switch lives in the Raster Basemap card (js/visualization-modes.js).
       It is wired as soon as it exists, and follows the engine from then on
       (the bar's × turns the engine off, the switch unticks). */
    var wired = false;
    function wireBox() {
        if (wired) return;
        var box = doc.getElementById('vm-historical');
        if (!box) return;
        wired = true;
        box.addEventListener('change', function () { engine.setEnabled(box.checked); });
        box.checked = engine.isEnabled();
    }
    wireBox();
    if (!wired) {
        var host = doc.getElementById('vizPanel');
        if (host && typeof MutationObserver === 'function') {
            var observer = new MutationObserver(function () {
                wireBox();
                if (wired) observer.disconnect();
            });
            observer.observe(host, { childList: true, subtree: true });
        }
    }

    if (typeof ResizeObserver === 'function') {
        try { new ResizeObserver(publishHeight).observe(bar); } catch (e) { /* the render path still publishes */ }
    }
    /* The column the bar sits above in the installed PWA is re-measured on
       resize (rotation, a button joining the compass column). */
    window.addEventListener('resize', publishHeight);

    window.DetectLabHistoricalImageryUI = { translate: translate, render: render };
    translate();
    engine.on(render);
    render(engine.getState());
})();
