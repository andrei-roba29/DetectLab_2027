/* ============================================================================
 * dl-dropdown.js — every <select> drawn by the frontend, not the device
 * ----------------------------------------------------------------------------
 * A native <select>'s open list is rendered by the operating system: its
 * font size and look are the device's, not the app's — in the installed PWA
 * the list text comes out visibly larger than the surrounding UI text.
 *
 * This module enhances every <select> in the app (the ones already in the
 * page and the ones the modules build later, via a MutationObserver) with
 * a frontend-drawn trigger + listbox (css/styles.css, .dl-select). The
 * native element stays in the DOM as the source of truth — value,
 * change events, form behaviour and every existing handler keep working
 * untouched; picking a row sets the value and dispatches the same
 * 'change' a native pick would. The trigger and the list inherit the
 * font of the panel around the select, so dropdown text is the UI's text
 * size everywhere. A select that must stay native opts out with
 * data-dl-plain.
 *
 * Exposes window.DLDropdown { enhance(select), enhanceAll(scope?) }.
 * ========================================================================== */
(function (root) {
    'use strict';

    var CHEVRON =
        '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
    var valueDesc = null;
    try {
        valueDesc = Object.getOwnPropertyDescriptor(root.HTMLSelectElement.prototype, 'value');
    } catch (e) {
        valueDesc = null;
    }

    function accessibleName(select) {
        var byLabel = select.getAttribute('aria-label');
        if (byLabel) return byLabel;
        if (select.id && root.document) {
            var label = root.document.querySelector('label[for="' + select.id + '"]');
            if (label && label.textContent.trim()) return label.textContent.trim();
        }
        return select.getAttribute('title') || '';
    }

    function enhance(select) {
        if (!select || select._dlEnhanced || select.tagName !== 'SELECT' || select.multiple) return null;
        if (select.hasAttribute('data-dl-plain')) return null;
        if (!select.parentNode) return null;
        select._dlEnhanced = true;

        var wrap = root.document.createElement('span');
        /* The select's own classes (and inline style) describe the control —
         * width, padding, colours, font — so they move to the wrapper and
         * the trigger inside inherits them. A classless, styleless select
         * gets the bare control look from CSS (.dl-select--bare). */
        var bare = !select.className && !select.getAttribute('style');
        wrap.className = 'dl-select' + (bare ? ' dl-select--bare' : '') + (select.className ? ' ' + select.className : '');
        if (select.getAttribute('style')) wrap.setAttribute('style', select.getAttribute('style'));
        select.parentNode.insertBefore(wrap, select);
        wrap.appendChild(select);

        var trigger = root.document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'dl-select-trigger';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        var caption = root.document.createElement('span');
        caption.className = 'dl-select-name';
        var chev = root.document.createElement('span');
        chev.className = 'dl-select-chev';
        chev.innerHTML = CHEVRON;
        trigger.appendChild(caption);
        trigger.appendChild(chev);
        var list = root.document.createElement('div');
        list.className = 'dl-select-list';
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        wrap.appendChild(trigger);
        wrap.appendChild(list);

        function syncCaption() {
            var opt = select.options && select.options[select.selectedIndex];
            caption.textContent = opt ? opt.textContent : '';
            trigger.disabled = !!select.disabled;
            var name = accessibleName(select);
            if (name) trigger.setAttribute('aria-label', name);
        }
        function rowButton(option) {
            var button = root.document.createElement('button');
            button.type = 'button';
            button.className = 'dl-select-item';
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', String(option.value === select.value));
            /* The label sits in its own start-aligned span (CSS ellipsizes
             * it inside the control-width list); the full text stays
             * available as the row's title. */
            var label = root.document.createElement('span');
            label.className = 'dl-select-item-name';
            label.textContent = option.textContent;
            button.appendChild(label);
            button.title = option.textContent;
            button.disabled = !!option.disabled;
            button.addEventListener('click', function () {
                select.value = option.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                syncCaption();
                close();
                trigger.focus();
            });
            return button;
        }
        function buildList() {
            list.replaceChildren();
            Array.prototype.forEach.call(select.children, function (child) {
                if (child.tagName === 'OPTGROUP') {
                    var head = root.document.createElement('div');
                    head.className = 'dl-select-group';
                    head.textContent = child.label;
                    list.appendChild(head);
                    Array.prototype.forEach.call(child.children, function (option) {
                        if (option.tagName === 'OPTION') list.appendChild(rowButton(option));
                    });
                } else if (child.tagName === 'OPTION') list.appendChild(rowButton(child));
            });
        }
        function close() {
            if (list.hidden) return;
            list.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            root.document.removeEventListener('pointerdown', outside, true);
        }
        function outside(event) {
            if (!wrap.contains(event.target)) close();
        }
        function open() {
            syncCaption();
            buildList();
            list.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
            root.document.addEventListener('pointerdown', outside, true);
            fitVertically();
            fitHorizontally();
            // Scroll the list only. scrollIntoView() also scrolls every
            // ancestor, which pushed the whole layers window sideways.
            var current = list.querySelector('[aria-selected="true"]');
            if (current) {
                var bottom = current.offsetTop + current.offsetHeight;
                if (current.offsetTop < list.scrollTop) list.scrollTop = current.offsetTop;
                else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
            }
        }
        /* The screen, narrowed by every ancestor that clips on this axis. */
        function visibleBox(axis) {
            var x = axis === 'x';
            var view = root.document.documentElement;
            var min = 4;
            var max = ((x ? view.clientWidth : root.innerHeight) || root.innerWidth) - 4;
            for (var node = wrap.parentElement; node && node !== root.document.body; node = node.parentElement) {
                var style = root.getComputedStyle(node);
                if ((x ? style.overflowX : style.overflowY) === 'visible') continue;
                var box = node.getBoundingClientRect();
                min = Math.max(min, (x ? box.left : box.top) + 4);
                max = Math.min(max, (x ? box.right : box.bottom) - 4);
            }
            return { min: min, max: max };
        }
        /* Open towards the side with room and never past the panel's edge:
         * a list that opened upwards out of a scrolling panel could not be
         * reached at all. */
        function fitVertically() {
            list.style.maxHeight = '';
            wrap.classList.remove('dl-select-up');
            var rect = wrap.getBoundingClientRect();
            var box = visibleBox('y');
            var wanted = Math.min(list.scrollHeight + 2, 264);
            var below = box.max - rect.bottom - 4;
            var above = rect.top - box.min - 4;
            var up = below < wanted && above > below;
            wrap.classList.toggle('dl-select-up', up);
            var room = up ? above : below;
            if (room > 0 && room < wanted) list.style.maxHeight = Math.max(room, 40) + 'px';
        }
        /* Keep the list inside the screen and inside whatever panel clips it:
         * a select near the right edge would otherwise open half outside. */
        function fitHorizontally() {
            list.style.left = '';
            list.style.maxWidth = '';
            list.style.minWidth = '';
            var box = visibleBox('x');
            var min = box.min;
            var max = box.max;
            if (max <= min) return;
            if (list.getBoundingClientRect().width > max - min) {
                list.style.minWidth = '0';
                list.style.maxWidth = (max - min) + 'px';
            }
            var rect = list.getBoundingClientRect();
            var shift = 0;
            if (rect.right > max) shift = max - rect.right;
            if (rect.left + shift < min) shift = min - rect.left;
            if (shift) list.style.left = shift + 'px';
        }
        trigger.addEventListener('click', function () {
            if (list.hidden) open();
            else close();
        });
        trigger.addEventListener('keydown', function (event) {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            open();
            var current = list.querySelector('[aria-selected="true"]') || list.querySelector('.dl-select-item:not(:disabled)');
            if (current) current.focus();
        });
        trigger.addEventListener('focus', syncCaption);
        list.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') {
                close();
                trigger.focus();
                return;
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            var items = Array.prototype.filter.call(
                list.querySelectorAll('.dl-select-item'),
                function (b) { return !b.disabled; }
            );
            if (!items.length) return;
            var i = items.indexOf(root.document.activeElement);
            items[(i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
        });
        select.addEventListener('change', syncCaption);
        /* Programmatic value sets (settings restore writes .value directly)
         * must reach the caption too. */
        if (valueDesc && valueDesc.set) {
            try {
                Object.defineProperty(select, 'value', {
                    configurable: true,
                    enumerable: valueDesc.enumerable,
                    get: function () { return valueDesc.get.call(this); },
                    set: function (v) {
                        valueDesc.set.call(this, v);
                        syncCaption();
                    }
                });
            } catch (e) { /* the open/change syncs still cover picking */ }
        }
        /* Rebuilt option lists (fill() repopulates selects on sync): keep
         * the caption honest and rebuild an open list. */
        if (root.MutationObserver) {
            new root.MutationObserver(function () {
                syncCaption();
                if (!list.hidden) buildList();
            }).observe(select, { childList: true, attributes: true, attributeFilter: ['disabled'] });
        }
        syncCaption();
        return wrap;
    }

    function enhanceAll(scope) {
        var host = scope || root.document;
        if (!host || typeof host.querySelectorAll !== 'function') return;
        Array.prototype.forEach.call(host.querySelectorAll('select'), enhance);
    }

    function watch(node) {
        if (!node || node.nodeType !== 1) return;
        if (node.tagName === 'SELECT') enhance(node);
        else enhanceAll(node);
    }

    if (root.document) {
        if (root.document.readyState === 'loading')
            root.document.addEventListener('DOMContentLoaded', function () { enhanceAll(); });
        else enhanceAll();
        if (root.MutationObserver && root.document.body) {
            new root.MutationObserver(function (records) {
                records.forEach(function (record) {
                    Array.prototype.forEach.call(record.addedNodes, watch);
                });
            }).observe(root.document.body, { childList: true, subtree: true });
        }
    }

    root.DLDropdown = { enhance: enhance, enhanceAll: enhanceAll };
})(window);
