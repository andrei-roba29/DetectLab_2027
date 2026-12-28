/* The Options fold: the settings of every switched-on visualization mode, one
 * section each. js/visualization-modes.js builds the fold and the section
 * shells (one per mode, shown only while its mode is on) and passes their
 * bodies in `panels`; this file fills them. The Raster Basemap's few settings
 * live with the sources (panels.base), as they do in the reference.
 *
 * A ramp choice is a string in settings[key].ramp, resolved on the main thread
 * by js/terrain-ramps.js: the library ('classic/…', 'cet/…', …), DetectLab's
 * own ('builtin/…'), 'custom' (settings[key].customStops) or an older effect
 * name. resolveRamps() adds what the kernels draw (rampStops, rampDiscrete,
 * rampLo, rampHi) to the snapshot the worker gets.
 *
 * The layout, the light pad and the sun position follow Iconem's terrain-viewer
 * (MIT, see js/vendor/terrain-viewer-LICENSE.txt); the solar formulas are the
 * usual spherical-astronomy identities (Cooper's declination). */
window.buildTerrainOptions = function (rows, panels, refresh) {
    'use strict';
    const ramps = window.DLTerrainRamps;
    const settings = {},
        fields = [],
        groups = {},
        files = {},
        names = {},
        syncers = new Set(),
        captions = [];
    const onSync = (fn) => {
        syncers.add(fn);
        return () => syncers.delete(fn);
    };
    // One light for hillshade, Phong and both kinds of shadow.
    const light = { azimuth: 315, altitude: 45, mode: 'free', day: 172, hour: 12, clock: 'local' };
    /* The sections that carry a „Reset to default” button: every large
     * settings group but the Raster Basemap, whose source the sheet
     * re-syncs from the basemap on show anyway. */
    const RESET_GROUPS = ['shade', 'contours', 'hypsometry', 'relief', 'analysis', 'lighting', 'background'];
    const LIGHT_DEFAULTS = { azimuth: 315, altitude: 45, mode: 'free', day: 172, hour: 12, clock: 'local' };
    // Session-only edits of named ramps: ramp id → { stops?, discrete?, bw? }.
    const session = {};
    const advanced = { analysis: true, relief: true, lighting: true };
    let parent, key, mode, credit, footprints, reliefFolder, groupHost = null;
    // The slider being dragged: update() leaves its thumb alone while it is.
    let editing = null;
    const ro = () => window._currentLang?.() === 'ro';
    const text = (label) => label.split('|')[Number(ro())] || label.split('|')[0];
    const words = (label) => (typeof label === 'function' ? label() : text(label));
    const say = (el, label, attr) => {
        captions.push([el, label, attr]);
        if (attr) el.setAttribute(attr, words(label));
        else el.textContent = words(label);
        return el;
    };
    /** A tooltip that is also the control's accessible name. */
    const named = (el, name) => say(say(el, name, 'title'), name, 'aria-label');
    function node(parent, tag, label, cls) {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (label) say(el, label);
        parent.append(el);
        return el;
    }
    const svg = (d) =>
        `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
    const ICON = {
        reset: svg('M3 4v6h6M3 10a9 9 0 1 1 2 8'),
        prev: svg('M15 6l-6 6 6 6'),
        next: svg('M9 6l6 6-6 6'),
        pencil: svg('M4 20l1-4L16 5l3 3L8 19zM14 7l3 3'),
        brush: svg('M14 4l6 6-8 8H6v-6zM6 18c-2 0-3 1-3 3 2 0 4 0 4-2'),
        trash: svg('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'),
        plus: svg('M12 5v14M5 12h14'),
        info: svg('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7.5v.5'),
        sigma: svg('M6 5h12l-7 7 7 7H6'),
        once: svg('M3 20l6-10 4 6 3-4 5 8z'),
        follow: svg('M3 20l6-10 4 6 3-4 5 8zM17 3v6h-6M17 9a6 6 0 0 0-6-1'),
        down: svg('M6 9l6 6 6-6')
    };
    const fmt = (v, decimals = 2) => String(Number(Number(v).toFixed(decimals)));
    const rad = Math.PI / 180;
    const DEG = 180 / Math.PI;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const wrap24 = (h) => ((h % 24) + 24) % 24;

    function section(id) {
        parent = panels[id];
        key = mode = id;
        settings[id] = {};
        groups[id] = [];
        if (RESET_GROUPS.includes(id)) {
            const bar = node(parent, 'div', null, 'vm-resetbar');
            const btn = node(bar, 'button', 'Reset to default|Resetează la valorile implicite', 'vm-reset');
            btn.type = 'button';
            btn.onclick = () => resetGroup(id);
        }
    }
    const title = (label) => node(parent, 'div', label, 'vm-group-title');
    function vis(line, show) {
        if (show) onSync(() => (line.hidden = !show()));
        return line;
    }
    let tipCount = 0;
    /** A "?" that unfolds the explanation under its row. */
    function tip(line, tipText, noteHost = line.parentNode) {
        const id = 'vm-note-' + ++tipCount;
        const button = node(line, 'button', null, 'vm-tip');
        button.type = 'button';
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', id);
        say(button, 'Explanation|Explicație', 'aria-label');
        say(button, tipText, 'title');
        button.innerHTML = ICON.info;
        const note = node(noteHost, 'p', tipText, 'vm-note');
        note.id = id;
        note.hidden = true;
        button.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            note.hidden = !note.hidden;
            button.setAttribute('aria-expanded', String(!note.hidden));
        };
        return button;
    }
    /** A setting changed: redraw the controls, then tell the modes. */
    function changed(id, data = settings[key], target = key, group = mode) {
        update();
        refresh(group, id, target);
    }
    /* „Reset to default”: the section's settings (its sub-groups included)
     * back to the ones captured when the sheet was built, controls redrawn,
     * layers rebuilt. The shared light goes back to its defaults with
     * Hillshade and Lighting (the two sections that own it), and both rows
     * are refreshed then, since they read the same light. A row's on/off
     * state is not part of its settings snapshot — it is kept. */
    const groupDefaults = {};
    /* What the Hillshade group held before the LiDAR „Default settings” tick
     * went on (main settings, sub-groups and the shared light), so unticking
     * gives the operator's own settings back instead of the defaults the
     * tick imposed. Null while the tick is off (and after a group Reset,
     * which returns everything — tick included — to the snapshot). */
    let lidarUserShade = null;
    function restoreInto(target, snap) {
        for (const k of Object.keys(target)) if (!(k in snap)) delete target[k];
        Object.assign(target, JSON.parse(JSON.stringify(snap)));
    }
    function resetGroup(id) {
        const snap = groupDefaults[id];
        if (!snap) return;
        /* A Reset puts the tick back to its snapshot state (off), so a saved
         * pre-tick shade no longer belongs to anything. */
        if (id === 'shade') lidarUserShade = null;
        const touchesLight = id === 'shade' || id === 'lighting';
        if (touchesLight) Object.assign(light, { ...LIGHT_DEFAULTS });
        /* The LiDAR layer in the elevation select is a layer choice, not a
           setting: resetting the Hillshade group (and the „Default settings”
           tick on those layers) puts the paint back to defaults without
           deselecting the layer it was asked for. */
        const keepLidar = id === 'shade' ? settings.shade.lidar : undefined;
        restoreInto(settings[id], snap.main);
        for (const sub of Object.keys(snap.subs)) restoreInto(settings[sub], snap.subs[sub]);
        if (id === 'shade') {
            settings.shade.lidar = keepLidar;
            /* The elevation select's own holder, apart from settings.shade. */
            for (const s of sourceSelects) if (s.lidar) s.data.source = snap.main.source;
        }
        update();
        if (touchesLight) {
            refresh('shade', 'reset', 'shade');
            refresh('lighting', 'reset', 'lighting');
        } else refresh(id, 'reset', id);
    }

    // ── rows ────────────────────────────────────────────────────────────────
    function check(id, label, value = false, tipText = '', o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting vm-check');
        const wrap = node(line, 'label');
        const input = node(wrap, 'input');
        input.type = 'checkbox';
        input.checked = !!value;
        node(wrap, 'span', label);
        input.dataset.param = id;
        input.dataset.target = target;
        data[id] = !!value;
        if (tipText) tip(line, tipText);
        input.onchange = () => {
            data[id] = input.checked;
            if (o.onChange) o.onChange(data[id], data);
            changed(id, data, target, modeKey);
        };
        fields.push({ input, line, data, id });
        vis(line, o.show);
        return input;
    }
    /** Label and value over a full-width slider, like the reference's SliderControl. */
    function slider(id, label, value, min, max, step, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting vm-slider');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        const output = node(line, 'output');
        const input = node(line, 'input');
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.step = step;
        input.value = value;
        input.dataset.param = id;
        input.dataset.target = target;
        const decimals = o.decimals ?? (step < 0.1 ? 2 : step < 1 ? 1 : 0);
        const show = o.format ? (v) => o.format(Number(v)) : (v) => Number(v).toFixed(decimals) + (o.suffix || '');
        output.textContent = show(value);
        data[id] = value;
        const commit = () => {
            const next = Number(input.value);
            data[id] = next;
            if (o.commit) o.commit(next, data);
            else {
                if (o.onChange) o.onChange(next, data);
                changed(id, data, target, modeKey);
            }
        };
        const release = () => {
            if (editing === input) editing = null;
        };
        input.onpointerdown = () => (editing = input);
        input.onpointerup = input.onpointercancel = input.onblur = release;
        input.oninput = () => {
            output.textContent = show(input.value);
            // live: the value is applied while it moves, not when it is let go.
            if (o.live) commit();
        };
        input.onchange = () => {
            release();
            commit();
        };
        fields.push({ input, line, data, id, output, show });
        vis(line, o.show);
        return input;
    }
    function number(id, label, value, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        const input = node(line, 'input');
        input.type = 'number';
        input.step = o.step ?? 'any';
        input.required = true;
        if (o.min != null) input.min = o.min;
        if (o.max != null) input.max = o.max;
        input.value = value;
        input.dataset.param = id;
        input.dataset.target = target;
        data[id] = value;
        input.onchange = () => {
            const next = Number(input.value);
            if (input.value === '' || !input.checkValidity() || !Number.isFinite(next) || (o.test && !o.test(next, data))) {
                input.value = data[id];
                return;
            }
            data[id] = next;
            if (o.onChange) o.onChange(next, data);
            changed(id, data, target, modeKey);
        };
        fields.push({ input, line, data, id });
        vis(line, o.show);
        return input;
    }
    /** {v: name} | [[v, name], …] | [{ group, items: [[v, name], …] }, …] */
    function fill(select, options) {
        select.replaceChildren();
        for (const entry of Array.isArray(options) ? options : Object.entries(options)) {
            if (Array.isArray(entry)) node(select, 'option', entry[1]).value = entry[0];
            else {
                const group = node(select, 'optgroup');
                group.label = text(entry.group);
                for (const [v, name] of entry.items) node(group, 'option', name).value = v;
            }
        }
    }
    function select(id, label, value, options, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        const input = node(line, 'select');
        fill(input, options);
        input.value = value;
        input.dataset.param = id;
        input.dataset.target = target;
        data[id] = value;
        input.onchange = () => {
            data[id] = input.value;
            if (o.onChange) o.onChange(input.value, data);
            changed(id, data, target, modeKey);
        };
        fields.push({ input, line, data, id });
        vis(line, o.show);
        return input;
    }
    /** A select with previous / next buttons (the reference's CycleButtonGroup). */
    function cycle(id, label, value, options, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting vm-cycle');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        const wrap = node(line, 'div', null, 'vm-cycle-pick');
        const input = node(wrap, 'select');
        fill(input, options);
        input.value = value;
        input.dataset.param = id;
        input.dataset.target = target;
        const step = (d) => {
            const i = options.findIndex(([v]) => v === input.value);
            input.value = options[(i + d + options.length) % options.length][0];
            input.dispatchEvent(new Event('change'));
        };
        for (const [d, icon, name] of [
            [-1, ICON.prev, 'Previous|Anterioara'],
            [1, ICON.next, 'Next|Următoarea']
        ]) {
            const button = node(wrap, 'button', null, 'vm-step');
            button.type = 'button';
            button.innerHTML = icon;
            named(button, name);
            button.onclick = () => step(d);
        }
        data[id] = value;
        input.onchange = () => {
            data[id] = input.value;
            if (o.onChange) o.onChange(input.value, data);
            changed(id, data, target, modeKey);
        };
        fields.push({ input, line, data, id });
        vis(line, o.show);
        return input;
    }
    /**
     * A dropdown listbox whose closed trigger and every row carry a
     * preview beside the name — a gradient strip for colour ramps, a
     * sphere thumbnail for matcap materials — like the reference's
     * ramp/material selects (a native <select> cannot show any).
     * spec: { name, param, target, items: () => entries,
     *         preview: (id) => element, current: () => id, pick: (id) => void }
     * entries: [[id, label], …] | [{ group, items: [[id, label], …] }, …]
     * The owner rebuilds and syncs it from its own onSync: build(entries)
     * when the choice list changes, sync() on every update. */
    function previewPicker(host, spec) {
        const wrap = node(host, 'div', null, 'vm-picker');
        const trigger = node(wrap, 'button', null, 'vm-picker-trigger');
        trigger.type = 'button';
        trigger.dataset.param = spec.param;
        trigger.dataset.target = spec.target;
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        named(trigger, spec.name);
        const triggerSlot = node(trigger, 'span', null, 'vm-picker-swatch');
        const caption = node(trigger, 'span', null, 'vm-picker-name');
        const chev = node(trigger, 'span', null, 'vm-picker-chev');
        chev.innerHTML = ICON.down;
        const list = node(wrap, 'div', null, 'vm-picker-list');
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        const rows = new Map();
        const labels = new Map();
        let shown = null;
        const close = () => {
            if (list.hidden) return;
            list.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            document.removeEventListener('pointerdown', outside, true);
        };
        const outside = (e) => {
            if (!wrap.contains(e.target)) close();
        };
        const open = () => {
            list.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
            document.addEventListener('pointerdown', outside, true);
            /* Open upwards when the list would run off the viewport. */
            const rect = wrap.getBoundingClientRect();
            wrap.classList.toggle('vm-picker-up', rect.bottom + Math.min(list.scrollHeight, 264) > innerHeight - 8);
            rows.get(spec.current())?.row.scrollIntoView({ block: 'nearest' });
        };
        trigger.onclick = () => (list.hidden ? open() : close());
        trigger.onkeydown = (e) => {
            if (e.key !== 'ArrowDown') return;
            e.preventDefault();
            open();
            rows.get(spec.current())?.row.focus();
        };
        list.onkeydown = (e) => {
            if (e.key === 'Escape') {
                close();
                trigger.focus();
                return;
            }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const items = [...rows.values()].map((r) => r.row);
            if (!items.length) return;
            const i = items.indexOf(document.activeElement);
            items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
        };
        const paintSlot = (slot, id) => slot.replaceChildren(spec.preview(id));
        function build(entries) {
            list.replaceChildren();
            rows.clear();
            labels.clear();
            const addRow = (id, label) => {
                labels.set(id, label);
                const row = node(list, 'button', null, 'vm-picker-item');
                row.type = 'button';
                row.setAttribute('role', 'option');
                paintSlot(node(row, 'span', null, 'vm-picker-swatch'), id);
                node(row, 'span', label, 'vm-picker-name');
                row.onclick = () => {
                    spec.pick(id);
                    sync();
                    close();
                    trigger.focus();
                };
                rows.set(id, { row, slot: row.firstElementChild });
            };
            for (const entry of entries) {
                if (Array.isArray(entry)) addRow(entry[0], entry[1]);
                else {
                    node(list, 'div', entry.group, 'vm-picker-group');
                    for (const [id, label] of entry.items) addRow(id, label);
                }
            }
            shown = null;
        }
        function sync() {
            const id = spec.current();
            if (id !== shown) {
                paintSlot(triggerSlot, id);
                shown = id;
            }
            caption.textContent = words(labels.get(id) ?? String(id));
            for (const [rid, { row }] of rows) row.setAttribute('aria-selected', String(rid === id));
        }
        /* Re-render one choice's preview (a custom ramp's stops change
           without the choice list — or the current id — changing). */
        function repaint(id) {
            const rec = rows.get(id);
            if (rec) paintSlot(rec.slot, id);
            if (id === spec.current()) paintSlot(triggerSlot, id);
        }
        return { wrap, trigger, build, sync, repaint, close };
    }
    /** One choice out of a few: [[value, name, tooltip?], …]. */
    function segmented(id, label, value, options, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        const seg = node(line, 'div', null, 'vm-seg');
        seg.setAttribute('role', 'group');
        const current = () => (o.current ? o.current() : data[id]);
        const buttons = options.map(([v, name, tipText]) => {
            const button = node(seg, 'button', name);
            button.type = 'button';
            button.dataset.value = v;
            button.dataset.param = id;
            button.dataset.target = target;
            if (tipText) say(button, tipText, 'title');
            button.onclick = () => {
                if (o.disabled?.(v) || String(current()) === String(v)) return;
                data[id] = v;
                if (o.commit) o.commit(v, data);
                else {
                    if (o.onChange) o.onChange(v, data);
                    changed(id, data, target, modeKey);
                }
            };
            return button;
        });
        data[id] = value;
        onSync(() => {
            const now = String(current());
            for (const button of buttons) {
                button.setAttribute('aria-pressed', String(button.dataset.value === now));
                button.disabled = !!o.disabled?.(button.dataset.value);
            }
        });
        vis(line, o.show);
        return line;
    }
    /** A colour, with an alpha channel only where transparency means something. */
    // Every open colour popover closes on the next click elsewhere.
    const pops = new Set();
    document.addEventListener('pointerdown', (event) => {
        for (const wrap of pops) if (!wrap.contains(event.target)) wrap.querySelector('.vm-pop').hidden = true;
    });
    /** A colour chip that unfolds a picker (and an alpha slider where transparency means something). */
    function swatch(host, get, set, o = {}) {
        const wrap = node(host, 'div', null, 'vm-swatch');
        const button = node(wrap, 'button');
        button.type = 'button';
        if (o.label) named(button, o.label);
        const chip = node(button, 'i');
        const pop = node(wrap, 'div', null, 'vm-pop');
        pop.hidden = true;
        const color = node(pop, 'input');
        color.type = 'color';
        say(color, 'Colour|Culoare', 'aria-label');
        const alpha = o.alpha ? node(pop, 'input') : null;
        if (alpha) {
            alpha.type = 'range';
            alpha.min = 0;
            alpha.max = 100;
            alpha.step = 1;
            say(alpha, 'Alpha %|Alfa %', 'aria-label');
        }
        // The chip's colour is a layer over the stylesheet's checkerboard, so a
        // transparent colour shows the board and an opaque one hides it.
        const paint = (v) => {
            chip.style.setProperty('--c', v);
            color.value = v.slice(0, 7);
            if (alpha) alpha.value = Math.round((parseInt(v.slice(7, 9) || 'ff', 16) / 255) * 100);
        };
        const write = () => {
            const a = alpha ? Math.round((Number(alpha.value) / 100) * 255) : 255;
            const next = color.value + (a >= 255 ? '' : a.toString(16).padStart(2, '0'));
            set(next);
            chip.style.setProperty('--c', next);
        };
        color.oninput = write;
        color.onchange = () => o.commit && o.commit();
        if (alpha) {
            alpha.oninput = write;
            alpha.onchange = () => o.commit && o.commit();
        }
        if (o.reset) {
            const reset = node(pop, 'button', null, 'vm-icon');
            reset.type = 'button';
            reset.innerHTML = ICON.reset;
            const tipText = 'Reset to the default colour|Resetează la culoarea implicită';
            named(reset, tipText);
            reset.onclick = () => {
                set(o.reset);
                paint(o.reset);
                if (o.commit) o.commit();
            };
        }
        button.onclick = () => {
            const open = pop.hidden;
            for (const other of pops) other.querySelector('.vm-pop').hidden = true;
            pop.hidden = !open;
        };
        pops.add(wrap);
        paint(get());
        const off = onSync(() => paint(get()));
        if (o.offs) o.offs.push(() => {
            off();
            pops.delete(wrap);
        });
        return wrap;
    }
    function color(id, label, value, o = {}) {
        const data = o.data || settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting');
        node(line, 'span', label, 'vm-label');
        if (o.tip) tip(line, o.tip);
        data[id] = value;
        swatch(
            line,
            () => data[id],
            (v) => (data[id] = v),
            { label, alpha: o.alpha, reset: value, commit: () => changed(id, data, target, modeKey) }
        );
        vis(line, o.show);
        return line;
    }
    /** A fold inside the current container; end() returns to it. */
    function fold(label, open = false) {
        const host = parent;
        const details = node(host, 'details', null, 'vm-fold');
        details.open = open;
        node(details, 'summary', label);
        parent = node(details, 'div', null, 'vm-fold-body');
        return { details, body: parent, end: () => (parent = host) };
    }
    function folder(id, label) {
        const wrap = node(parent, 'div', null, 'vm-folder');
        node(wrap, 'span', label);
        const input = node(wrap, 'input');
        input.type = 'file';
        input.multiple = true;
        input.webkitdirectory = true;
        const status = node(wrap, 'small');
        input.onchange = () => {
            const tiles = new Map();
            for (const file of input.files) {
                const match = file.webkitRelativePath.match(/(?:^|\/)(\d+\/\d+\/\d+)\.(png|jpe?g|webp)$/i);
                if (match) tiles.set(match[1], file);
            }
            files[id] = tiles;
            status.textContent = tiles.size + ' XYZ';
            if (id === 'base') settings.base.source = 'local';
            else {
                settings.difference.enabled = true;
                settings.difference.source = 'local';
            }
            update();
            refresh(id);
        };
        return wrap;
    }

    // ── ramps ───────────────────────────────────────────────────────────────
    const near = (c) => {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
        return (r <= 4 && g <= 4 && b <= 4) || (r >= 251 && g >= 251 && b >= 251);
    };
    const mix = (a, b) => {
        const channels = [1, 3, 5].map((i) => Math.round((parseInt(a.slice(i, i + 2), 16) + parseInt(b.slice(i, i + 2), 16)) / 2));
        return '#' + channels.map((v) => v.toString(16).padStart(2, '0')).join('');
    };
    /** What a layer's settings draw, with this session's edits of named ramps. */
    function rampOf(p) {
        const edit = p.ramp !== 'custom' && ramps.get(p.ramp) ? session[p.ramp] : null;
        if (!edit) return ramps.resolve(p);
        let out = edit.stops
            ? ramps.resolve({ ramp: 'custom', customStops: edit.stops, customDiscrete: edit.discrete })
            : ramps.resolve(p);
        if (edit.bw) out = { ...out, stops: out.stops.map(([pos, c]) => [pos, near(c) ? c.slice(0, 7) + '00' : c]) };
        return out;
    }
    const DEFAULT_SLOPE_STOPS = [
        { value: 0, color: '#2ecc40' },
        { value: 10, color: '#ffdc00' },
        { value: 20, color: '#ff851b' },
        { value: 35, color: '#ff4136' }
    ];
    const DEFAULT_SHAPE_STOPS = [
        { value: -1, color: '#2166ac' },
        { value: -0.5, color: '#92c5de' },
        { value: 0, color: '#ffffff' },
        { value: 0.5, color: '#f4a582' },
        { value: 1, color: '#b2182b' }
    ];
    const copyStops = (list) => list.map((stop) => ({ ...stop }));

    /** A number that commits on Enter or blur and nudges with the arrow keys. */
    function boundInput(host, get, commit, o = {}) {
        const input = node(host, 'input', null, 'vm-bound');
        input.type = 'text';
        input.inputMode = 'decimal';
        if (o.placeholder) {
            input.placeholder = text(o.placeholder);
            captions.push([input, o.placeholder, 'placeholder']);
        }
        if (o.label) named(input, o.label);
        const sync = () => {
            if (document.activeElement !== input) {
                const v = get();
                input.value = v == null || !Number.isFinite(v) ? '' : fmt(v);
            }
        };
        const push = () => {
            if (input.value === '') return commit(undefined);
            const v = parseFloat(input.value);
            if (Number.isFinite(v)) commit(v);
            else sync();
        };
        input.onchange = push;
        input.onkeydown = (event) => {
            if (event.key === 'Enter') input.blur();
            else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                const base = parseFloat(input.value);
                const step = o.step || 1;
                const next = Math.round(((Number.isFinite(base) ? base : 0) + (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1)) * 1e6) / 1e6;
                input.value = fmt(next);
                commit(next);
            }
        };
        sync();
        const off = onSync(sync);
        if (o.offs) o.offs.push(off);
        return input;
    }

    /** Continuous / Discrete and one row per stop: colour, value, delete. */
    function stopsEditor(host, o) {
        const head = node(host, 'div', null, 'vm-stops-head');
        node(head, 'span', o.title || 'Custom Stops|Opriri personalizate', 'vm-label');
        const seg = node(head, 'div', null, 'vm-seg');
        const buttons = [
            ['continuous', 'Continuous|Continuu'],
            ['discrete', 'Discrete|Discret']
        ].map(([v, name]) => {
            const button = node(seg, 'button', name);
            button.type = 'button';
            button.onclick = () => {
                if (!!o.isDiscrete() !== (v === 'discrete')) o.setDiscrete(v === 'discrete');
            };
            return button;
        });
        const list = node(host, 'div', null, 'vm-stops-list');
        const add = node(host, 'button', null, 'vm-add');
        add.type = 'button';
        add.innerHTML = ICON.plus;
        node(add, 'span', 'Add Stop|Adaugă oprire');
        const rows = [];
        const stops = () => o.get();
        // live: only the preview follows (a colour being dragged); otherwise the map redraws too.
        function patch(index, change, live) {
            const next = stops().map((stop) => ({ ...stop }));
            change(next, index);
            o.set(next);
            if (!live) o.commit();
        }
        function row() {
            const index = rows.length;
            const offs = [];
            const line = node(list, 'div', null, 'vm-stop');
            swatch(
                line,
                () => stops()[index]?.color || '#888888',
                (v) =>
                    patch(
                        index,
                        (next, i) => {
                            if (next[i]) next[i].color = v;
                        },
                        true
                    ),
                { label: 'Stop colour|Culoarea opririi', alpha: true, offs, commit: () => o.commit() }
            );
            boundInput(
                line,
                () => stops()[index]?.value,
                (v) => {
                    if (v === undefined) return;
                    patch(index, (next, i) => {
                        next[i].value = v;
                        // Keep the stops strictly ascending around the edit.
                        for (let j = i + 1; j < next.length; j++) if (next[j].value <= next[j - 1].value) next[j].value = next[j - 1].value + 1;
                        for (let j = i - 1; j >= 0; j--) if (next[j].value >= next[j + 1].value) next[j].value = next[j + 1].value - 1;
                    });
                },
                { label: 'Stop value|Valoarea opririi', offs }
            );
            const remove = node(line, 'button', null, 'vm-icon');
            remove.type = 'button';
            remove.innerHTML = ICON.trash;
            named(remove, 'Remove stop|Șterge oprirea');
            remove.onclick = () => {
                if (stops().length > 2) {
                    o.set(stops().filter((_, i) => i !== index));
                    o.commit();
                }
            };
            return { line, offs };
        }
        const drop = () => {
            const gone = rows.pop();
            gone.offs.forEach((off) => off());
            gone.line.remove();
        };
        add.onclick = () => {
            const next = stops().map((stop) => ({ ...stop }));
            // Half-way across the widest gap, so the new stop stays inside the range.
            let at = next.length,
                gap = -Infinity;
            for (let i = 1; i < next.length; i++) {
                const g = next[i].value - next[i - 1].value;
                if (g > gap) {
                    gap = g;
                    at = i;
                }
            }
            if (at === next.length) next.push({ value: next[next.length - 1].value + 5, color: '#888888' });
            else
                next.splice(at, 0, {
                    value: (next[at].value + next[at - 1].value) / 2,
                    color: mix(next[at - 1].color, next[at].color)
                });
            o.set(next);
            o.commit();
        };
        onSync(() => {
            // A hidden editor keeps no rows (a 512-stop ramp would be 512 of them).
            if (o.active && !o.active()) {
                while (rows.length) drop();
                return;
            }
            const current = stops();
            while (rows.length < current.length) rows.push(row());
            while (rows.length > current.length) drop();
            current.forEach((stop, i) => {
                rows[i].line.lastElementChild.disabled = current.length <= 2;
            });
            buttons[0].setAttribute('aria-pressed', String(!o.isDiscrete()));
            buttons[1].setAttribute('aria-pressed', String(!!o.isDiscrete()));
        });
        return host;
    }

    /**
     * The range a ramp is spread over: two bounds (or one magnitude when
     * Symmetric Range is on) over a slider; until they are set, the ramp's own
     * bounds show. o: { data, label, lo, hi, step (number or () => …), log,
     * bounds: () => [lo, hi], commit(lo, hi), head: (el) => …, ends: bool }.
     */
    function rangeRow(host, o) {
        const data = o.data,
            target = key,
            modeKey = mode;
        const each = (v) => (typeof v === 'function' ? v() : v);
        const spec = () => ({ lo: each(o.lo), hi: each(o.hi), step: each(o.step) });
        const head = node(host, 'div', null, 'vm-range-head');
        node(head, 'span', o.label, 'vm-label');
        if (o.head) o.head(head);
        const inputs = node(host, 'div', null, 'vm-range-inputs');
        const minInput = boundInput(inputs, () => eff()[0], (v) => v !== undefined && commitRange(v, eff()[1]), {
            placeholder: 'Min',
            label: 'Minimum|Minim'
        });
        const maxInput = boundInput(inputs, () => eff()[1], (v) => v !== undefined && commitRange(eff()[0], v), {
            placeholder: 'Max',
            label: 'Maximum|Maxim'
        });
        const magInput = boundInput(inputs, () => Math.max(Math.abs(eff()[0]), Math.abs(eff()[1])), (v) => v !== undefined && commitRange(-Math.abs(v), Math.abs(v)), {
            placeholder: '± magnitude',
            label: 'Magnitude|Mărime'
        });
        const track = node(host, 'div', null, 'vm-dual');
        const low = node(track, 'input', null, 'vm-dual-low');
        const high = node(track, 'input', null, 'vm-dual-high');
        for (const [input, name] of [
            [low, 'Minimum|Minim'],
            [high, 'Maximum|Maxim']
        ]) {
            input.type = 'range';
            say(input, name, 'aria-label');
        }
        const ends = node(host, 'div', null, 'vm-range-ends');
        const endLo = node(ends, 'span');
        const endHi = node(ends, 'span');
        if (o.ends) {
            // The slider's own reach, wider than the range it carries.
            ends.append(
                boundInput(
                    ends,
                    () => data.boundLo,
                    (v) => {
                        if (v === undefined || !Number.isFinite(v)) return;
                        data.boundLo = v;
                        update();
                    },
                    { placeholder: 'Min', label: 'Slider minimum|Minimul cursorului' }
                ),
                boundInput(
                    ends,
                    () => data.boundHi,
                    (v) => {
                        if (v === undefined || !Number.isFinite(v)) return;
                        data.boundHi = v;
                        update();
                    },
                    { placeholder: 'Max', label: 'Slider maximum|Maximul cursorului' }
                )
            );
        }

        function eff() {
            const b = o.bounds();
            let lo = data.min ?? b[0],
                hi = data.max ?? b[1];
            if (data.symmetric) {
                const m = Math.max(Math.abs(lo), Math.abs(hi));
                lo = -m;
                hi = m;
            }
            return [lo, hi];
        }
        function commitRange(lo, hi) {
            if (lo > hi) [lo, hi] = [Math.min(lo, hi), Math.max(lo, hi)];
            o.commit(lo, hi);
        }
        // nDSM: a log slider, so 1 cm and 100 m are both within reach.
        const STEPS = 1000,
            RANGE_MIN = 0.01;
        const roundRange = (m) => {
            const digits = clamp(1 - Math.floor(Math.log10(m)), 0, 2);
            const f = 10 ** digits;
            return Math.round(m * f) / f;
        };
        const top = () => Math.max(100, Math.ceil(Math.max(Math.abs(eff()[0]), Math.abs(eff()[1]))));
        const fromSlider = (pos) => {
            const t = top();
            const p = clamp(pos, 0, STEPS) / STEPS;
            return Math.max(RANGE_MIN, Math.min(t, roundRange(RANGE_MIN * (t / RANGE_MIN) ** p)));
        };
        const toSlider = (m) => {
            const t = top();
            const v = clamp(m || 0, RANGE_MIN, t);
            return t <= RANGE_MIN ? 0 : (Math.log(v / RANGE_MIN) / Math.log(t / RANGE_MIN)) * STEPS;
        };
        const paint = () => {
            const [lo, hi] = eff();
            const s = spec();
            if (data.symmetric) {
                const m = Math.max(Math.abs(lo), Math.abs(hi));
                if (o.log) {
                    high.min = 0;
                    high.max = STEPS;
                    high.step = 1;
                    high.value = toSlider(m);
                } else {
                    const mLo = Math.max(s.lo >= 0 ? s.lo : s.step, s.step),
                        mHi = Math.max(s.hi, mLo);
                    high.min = mLo;
                    high.max = mHi;
                    high.step = s.step;
                    high.value = clamp(m, mLo, mHi);
                }
                track.style.setProperty('--lo', '0');
            } else {
                for (const input of [low, high]) {
                    input.min = s.lo;
                    input.max = s.hi;
                    input.step = s.step;
                }
                low.value = clamp(lo, s.lo, s.hi);
                high.value = clamp(hi, s.lo, s.hi);
                track.style.setProperty('--lo', (Number(low.value) - Number(low.min)) / (Number(low.max) - Number(low.min) || 1));
            }
            const span = Number(high.max) - Number(high.min) || 1;
            track.style.setProperty('--hi', (Number(high.value) - Number(high.min)) / span);
        };
        // While dragging only the track is repainted: paint() would put the
        // handles back on the values that are committed on “change”.
        const fill = () => {
            const span = Number(high.max) - Number(high.min) || 1;
            track.style.setProperty('--lo', data.symmetric ? '0' : (Number(low.value) - Number(high.min)) / span);
            track.style.setProperty('--hi', (Number(high.value) - Number(high.min)) / span);
        };
        low.oninput = () => {
            if (Number(low.value) > Number(high.value)) low.value = high.value;
            fill();
        };
        high.oninput = () => {
            if (!data.symmetric && Number(high.value) < Number(low.value)) high.value = low.value;
            fill();
        };
        low.onchange = () => {
            commitRange(Number(low.value), Math.max(Number(high.value), Number(low.value)));
        };
        high.onchange = () => {
            if (data.symmetric) {
                const m = o.log ? fromSlider(Number(high.value)) : Number(high.value);
                commitRange(-m, m);
            } else commitRange(Math.min(Number(low.value), Number(high.value)), Number(high.value));
        };
        onSync(() => {
            const s = spec();
            const sym = !!data.symmetric;
            low.hidden = minInput.hidden = maxInput.hidden = sym;
            magInput.hidden = !sym;
            high.setAttribute('aria-label', text(sym ? 'Magnitude|Mărime' : 'Maximum|Maxim'));
            endLo.hidden = endHi.hidden = !!o.ends;
            endLo.textContent = fmt(sym ? (o.log ? RANGE_MIN : Math.max(s.lo >= 0 ? s.lo : 0, 0)) : s.lo);
            endHi.textContent = fmt(o.log && sym ? top() : s.hi);
            paint();
        });
        void target;
        void modeKey;
        return { eff, paint };
    }

    /**
     * Color Ramp (reset, picker, preview, this session's edits), the range or
     * the custom stops, Symmetric Range and Invert Ramp.
     * spec: { ramp, anchor, tabs, symmetric, stops, discrete, onRamp,
     *         range: { label, lo, hi, step, log, head, ends, after, initial, sticky } }
     */
    function palette(spec) {
        const data = settings[key],
            target = key,
            modeKey = mode;
        const r = spec.range;
        // What the custom stops start from: the effect's own, or blue–cream–red
        // around zero for a symmetric one, or the slope classes.
        const defaultStops = () => {
            if (spec.stops) return copyStops(spec.stops);
            if (!spec.symmetric) return copyStops(DEFAULT_SLOPE_STOPS);
            const m = spec.magnitude || 1;
            return [
                { value: -m, color: '#14558e' },
                { value: 0, color: '#e8ecd4' },
                { value: m, color: '#ac262d' }
            ];
        };
        const defaults = () => ({
            ramp: spec.ramp,
            customStops: defaultStops(),
            customDiscrete: !!spec.discrete,
            min: r.initial ? r.initial[0] : undefined,
            max: r.initial ? r.initial[1] : undefined,
            symmetric: !!spec.symmetric,
            invert: false
        });
        Object.assign(data, defaults(), { tab: 'classic' });
        if (r.ends) data.boundLo = data.boundHi = undefined;
        const box = node(parent, 'div', null, 'vm-ramp');
        const head = node(box, 'div', null, 'vm-ramp-head');
        node(head, 'span', 'Color Ramp|Paletă de culori', 'vm-label');
        if (spec.tabs) {
            const links = node(head, 'span', null, 'vm-links');
            for (const [name, href, tipText] of [
                ['CET', 'https://colorcet.com/', "Peter Kovesi's perceptually-uniform CET colormaps|Colormaps CET uniforme perceptual"],
                ['cpt-city', 'http://seaviewsensing.com/pub/cpt-city/index.html', 'Load advanced color ramps|Încarcă palete avansate']
            ]) {
                const link = node(links, 'a', name);
                link.href = href;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                say(link, tipText, 'title');
            }
        }
        const reset = node(head, 'button', null, 'vm-icon');
        reset.type = 'button';
        reset.innerHTML = ICON.reset;
        named(reset, 'Reset the ramp and range|Resetează paleta și intervalul');
        reset.onclick = () => {
            Object.assign(data, defaults(), { tab: data.tab });
            if (r.ends) data.boundLo = data.boundHi = undefined;
            if (spec.onRamp) spec.onRamp(data.ramp, data);
            changed('ramp', data, target, modeKey);
        };
        let tab = data.tab;
        const tabs = spec.tabs ? node(box, 'div', null, 'vm-tabs') : null;
        const tabButtons = [];
        if (tabs) {
            tabButtons.push(
                ...ramps.categories.map(([id, name]) => {
                    const button = node(tabs, 'button', name);
                    button.type = 'button';
                    button.dataset.tab = id;
                    button.onclick = () => {
                        tab = id;
                        data.tab = id;
                        const ids = ramps.list(tab);
                        if (!ids.includes(data.ramp) && data.ramp !== 'custom' && ids.length) data.ramp = ids[0];
                        if (data.ramp !== 'custom') {
                            data.min = data.max = undefined;
                            data.boundLo = data.boundHi = undefined;
                            if (r.sticky) [data.min, data.max] = r.initial;
                        }
                        if (spec.onRamp) spec.onRamp(data.ramp, data);
                        changed('ramp', data, target, modeKey);
                    };
                    return button;
                })
            );
        }
        /* Choosing a ramp: a different ramp brings its own bounds. */
        const chooseRamp = (id) => {
            data.ramp = id;
            if (data.ramp !== 'custom') {
                data.min = data.max = undefined;
                data.boundLo = data.boundHi = undefined;
                if (r.sticky) [data.min, data.max] = r.initial;
            }
            if (spec.onRamp) spec.onRamp(data.ramp, data);
            changed('ramp', data, target, modeKey);
        };
        /* Every ramp carries its gradient strip beside its name — in the
           closed picker and in each row of its list, like the reference. */
        const rampSwatch = (id) => {
            const swatch = document.createElement('span');
            swatch.className = 'vm-ramp-swatch';
            const ramp =
                id === 'custom'
                    ? ramps.resolve({
                          ramp: 'custom',
                          customStops: data.customStops,
                          customDiscrete: data.customDiscrete
                      })
                    : ramps.get(id) || ramps.resolve({ ramp: id });
            if (ramp) swatch.style.background = ramps.gradient(ramp);
            return swatch;
        };
        const pick = node(box, 'div', null, 'vm-ramp-pick');
        const picker = previewPicker(pick, {
            name: 'Color Ramp|Paletă de culori',
            param: 'ramp',
            target,
            items: () => choices(),
            preview: rampSwatch,
            current: () => data.ramp,
            pick: chooseRamp
        });
        let pickerStamp = '';
        const stepButtons = [];
        if (spec.tabs)
            for (const [d, icon, name] of [
                [-1, ICON.prev, 'Previous ramp|Paleta anterioară'],
                [1, ICON.next, 'Next ramp|Paleta următoare']
            ]) {
                const button = node(pick, 'button', null, 'vm-step');
                button.type = 'button';
                button.innerHTML = icon;
                named(button, name);
                button.onclick = () => {
                    const ids = ramps.list(tab);
                    if (!ids.length) return;
                    const i = ids.indexOf(data.ramp);
                    chooseRamp(ids[(i + d + ids.length) % ids.length]);
                };
                stepButtons.push(button);
            }
        const brush = node(pick, 'button', null, 'vm-icon');
        brush.type = 'button';
        brush.innerHTML = ICON.brush;
        const brushTip = "Make this ramp's (near-)black or white stop transparent — this session only (no-op if it has neither)|Fă transparentă oprirea (aproape) neagră sau albă a paletei — doar în această sesiune";
        named(brush, brushTip);
        brush.onclick = () => {
            const edit = (session[data.ramp] ||= {});
            edit.bw = !edit.bw;
            if (!edit.bw && !edit.stops) delete session[data.ramp];
            changed('ramp', data, target, modeKey);
        };
        const pencil = node(pick, 'button', null, 'vm-icon');
        pencil.type = 'button';
        pencil.innerHTML = ICON.pencil;
        const pencilTip = "Live-edit this ramp's stops for the current session (not saved)|Editează opririle paletei în această sesiune (nu se salvează)";
        named(pencil, pencilTip);
        const preview = node(box, 'div', null, 'vm-preview');
        const credit = node(box, 'small', null, 'vm-credit');
        const sessionBox = node(box, 'div', null, 'vm-session');
        sessionBox.hidden = true;
        const sessionHead = node(sessionBox, 'div', null, 'vm-ramp-head');
        node(sessionHead, 'span', 'Session-only edit|Editare doar în sesiune', 'vm-label');
        const sessionReset = node(sessionHead, 'button', null, 'vm-icon');
        sessionReset.type = 'button';
        sessionReset.innerHTML = ICON.reset;
        named(sessionReset, 'Reset|Resetează');
        sessionReset.onclick = () => {
            delete session[data.ramp];
            changed('ramp', data, target, modeKey);
        };
        const edit = () => session[data.ramp] || {};
        stopsEditor(node(sessionBox, 'div', null, 'vm-stops'), {
            title: 'Stops|Opriri',
            active: () => !sessionBox.hidden,
            get: () => edit().stops || ramps.stopsOf({ ramp: data.ramp }),
            set: (stops) => {
                (session[data.ramp] ||= {}).stops = stops;
                update();
            },
            isDiscrete: () => (edit().stops ? !!edit().discrete : !!ramps.get(data.ramp)?.discrete),
            setDiscrete: (v) => {
                const e = (session[data.ramp] ||= {});
                e.stops = e.stops || ramps.stopsOf({ ramp: data.ramp });
                e.discrete = v;
                update();
                changed('ramp', data, target, modeKey);
            },
            commit: () => changed('ramp', data, target, modeKey)
        });
        pencil.onclick = () => {
            sessionBox.hidden = !sessionBox.hidden;
            update();
        };
        const rangeBox = node(box, 'div', null, 'vm-range');
        const stopsBox = node(box, 'div', null, 'vm-stops-wrap');
        const checks = node(box, 'div', null, 'vm-checks');
        const host = parent;
        parent = checks;
        check('symmetric', 'Symmetric Range|Interval simetric', data.symmetric, '', { data });
        check('invert', 'Invert Ramp|Inversează paleta', false, '', { data });
        parent = host;
        const stopsHost = node(stopsBox, 'div', null, 'vm-stops');
        stopsEditor(stopsHost, {
            active: () => data.ramp === 'custom',
            get: () => data.customStops,
            set: (stops) => {
                data.customStops = stops;
                update();
            },
            isDiscrete: () => data.customDiscrete,
            setDiscrete: (v) => {
                data.customDiscrete = v;
                update();
                changed('customDiscrete', data, target, modeKey);
            },
            commit: () => changed('customStops', data, target, modeKey)
        });
        rangeRow(rangeBox, {
            data,
            label: r.label,
            lo: r.lo,
            hi: r.hi,
            step: r.step,
            log: r.log,
            ends: r.ends,
            head: r.head,
            bounds: () => {
                const ramp = rampOf(data);
                return [ramp.lo, ramp.hi];
            },
            commit: (lo, hi) => {
                data.min = lo;
                data.max = hi;
                if (r.after) r.after();
                changed('min', data, target, modeKey);
            }
        });
        const labelFor = (id) =>
            id === 'custom' ? '-- Custom Colorramp Stops --|-- Opriri personalizate --' : (ramps.get(id) || { name: id }).name;
        const LICENSES = { cc3: 'CC BY 3.0', cc4: 'CC BY 4.0', gpl: 'GPL', gplv2: 'GPL-2.0', gpl3: 'GPL-3.0', mit: 'MIT', apache: 'Apache-2.0' };
        const choices = () => {
            if (spec.tabs) {
                const ids = ['custom', ...ramps.list(tab)];
                if (!ids.includes(data.ramp)) ids.push(data.ramp);
                return ids.map((id) => [id, id === 'custom' ? labelFor(id) : (ramps.get(id)?.discrete ? ' (D) ' : ' (C) ') + labelFor(id)]);
            }
            const all = ramps.list('classic');
            // The effect's own ramps first, then the rest of the library; the
            // custom stops sit right under the ramp they start from.
            const own = spec.own ? all.filter((id) => spec.own.test(id)) : all;
            const rest = all.filter((id) => !own.includes(id));
            const mine = own.flatMap((id) => (id === spec.anchor ? [id, 'custom'] : [id]));
            if (!mine.includes('custom')) mine.push('custom');
            if (!all.includes(data.ramp) && data.ramp !== 'custom') rest.push(data.ramp);
            const groups = [{ group: names[key] || 'Ramps|Palete', items: mine.map((id) => [id, labelFor(id)]) }];
            if (rest.length) groups.push({ group: 'Other ramps|Alte palete', items: rest.map((id) => [id, labelFor(id)]) });
            return groups;
        };
        onSync(() => {
            const custom = data.ramp === 'custom';
            const named = !custom && !!ramps.get(data.ramp);
            const options = choices();
            const stamp = JSON.stringify(options);
            if (pickerStamp !== stamp) {
                pickerStamp = stamp;
                picker.build(options);
            }
            picker.sync();
            /* The custom row's strip follows the edited stops. */
            picker.repaint('custom');
            const info = ramps.get(data.ramp);
            credit.textContent = info ? [info.author, LICENSES[info.license] || info.license].filter(Boolean).join(' · ') : '';
            for (const button of tabButtons) button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
            preview.style.background = ramps.gradient(rampOf(data), data.invert);
            brush.hidden = pencil.hidden = !named;
            brush.setAttribute('aria-pressed', String(!!edit().bw));
            sessionReset.hidden = !session[data.ramp];
            rangeBox.hidden = custom;
            stopsBox.hidden = !custom;
            checks.firstElementChild.hidden = custom;
            if (spec.tabs) for (const button of stepButtons) button.disabled = data.ramp === 'custom';
        });
        return { box };
    }

    // ── sub-modes ───────────────────────────────────────────────────────────
    /** A row with its own switch and opacity; its settings unfold under it. */
    function group(id, label, enabled = false, tipText = '', o = {}) {
        const modeKey = mode;
        key = id;
        names[id] = label;
        groups[mode].push(id);
        const data = (settings[id] = { enabled, opacity: { aspect: 50, shadow: 60, buildings: 50 }[id] ?? 100 });
        // Under the section, or inside the group fold it belongs to.
        const panel = node(groupHost || panels[mode], 'details', null, 'vm-sub');
        panel.dataset.effect = id;
        const summary = node(panel, 'summary');
        const wrap = node(summary, 'label');
        const input = node(wrap, 'input');
        input.type = 'checkbox';
        input.checked = enabled;
        input.dataset.param = 'enabled';
        input.dataset.target = id;
        const caption = node(wrap, 'span', label);
        caption.id = 'vm-label-' + id;
        input.setAttribute('aria-labelledby', caption.id);
        // Only the checkbox switches the effect; the rest of the row unfolds
        // its settings.
        wrap.addEventListener('click', (event) => event.stopPropagation());
        const body = node(panel, 'div', null, 'vm-controls');
        const tipButton = tipText ? tip(summary, tipText, body) : null;
        const opacity = node(summary, 'input');
        opacity.type = 'range';
        opacity.min = 0;
        opacity.max = 100;
        opacity.value = data.opacity;
        opacity.dataset.param = 'opacity';
        opacity.dataset.target = id;
        say(opacity, () => text('Opacity %|Opacitate %') + ' · ' + text(label), 'aria-label');
        opacity.addEventListener('click', (event) => event.stopPropagation());
        opacity.addEventListener('keydown', (event) => event.stopPropagation());
        input.onchange = () => {
            data.enabled = input.checked;
            changed('enabled', data, id, modeKey);
        };
        opacity.onchange = () => {
            data.opacity = Number(opacity.value);
            changed('opacity', data, id, modeKey);
        };
        fields.push({ input, line: panel, data, id: 'enabled' });
        fields.push({ input: opacity, line: panel, data, id: 'opacity' });
        let wasBare = null;
        onSync(() => {
            // The settings need both the effect and Advanced on (the Buildings
            // source is always there, as in the reference).
            const bare = !(data.enabled && (advanced[modeKey] || o.always));
            body.hidden = bare;
            panel.classList.toggle('is-bare', bare);
            if (bare !== wasBare) panel.open = !bare;
            wasBare = bare;
            if (tipButton) tipButton.hidden = bare;
            opacity.disabled = !data.enabled;
        });
        parent = body;
        return panel;
    }

    // ── the shared light ────────────────────────────────────────────────────
    // One direction and altitude for hillshade, Phong and both shadows, set
    // either freely on the pad or from a day and a time (the sun's position at
    // the map centre).
    const threeD = () => !!window.DetectLabMap3D?.isOpen?.();
    const activeMap = () => (threeD() ? window.DetectLabMap3D.getMap?.() : null) || window._dlMap || null;
    const center = () => {
        const c = activeMap()?.getCenter?.();
        return c ? { lat: c.lat, lng: c.lng } : { lat: 0, lng: 0 };
    };
    const utcOffset = (day) => {
        const { lat, lng } = center();
        const instant = new Date(Date.UTC(2026, 0, 1, 12) + (Math.round(day) - 1) * 86400000);
        try {
            if (typeof window.tzlookup !== 'function') throw Error('no timezone lookup');
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: window.tzlookup(lat, lng),
                hourCycle: 'h23',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            }).formatToParts(instant);
            const get = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
            return (Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - instant.getTime()) / 3600000;
        } catch {
            // No zone for this spot: the mean solar offset of its meridian.
            return Math.round(lng / 15);
        }
    };
    const solarHourFromUi = (day, hour) => {
        const { lng } = center();
        return light.clock === 'utc' ? wrap24(hour + lng / 15) : wrap24(hour - utcOffset(day) + lng / 15);
    };
    const uiHourFromSolar = (day, solar, clock = light.clock) => {
        const { lng } = center();
        return clock === 'utc' ? wrap24(solar - lng / 15) : wrap24(solar - lng / 15 + utcOffset(day));
    };
    const declination = (day) => 23.45 * Math.sin((rad * 360 * (284 + day)) / 365);
    function sunPosition(lat, day, hourSolar) {
        const phi = lat * rad,
            delta = declination(day) * rad,
            H = (hourSolar - 12) * 15 * rad;
        const altitude = Math.asin(clamp(Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(H), -1, 1));
        const cosAz = (Math.sin(delta) - Math.sin(altitude) * Math.sin(phi)) / (Math.cos(altitude) * Math.cos(phi) || 1e-6);
        const az0 = Math.acos(clamp(cosAz, -1, 1)) * DEG;
        return { azimuth: H > 0 ? 360 - az0 : az0, altitude: altitude * DEG };
    }
    function inverseSun(lat, azimuth, elevation, refDay) {
        const phi = lat * rad,
            az = azimuth * rad,
            el = elevation * rad;
        const delta = Math.asin(clamp(Math.sin(phi) * Math.sin(el) + Math.cos(phi) * Math.cos(el) * Math.cos(az), -1, 1)) * DEG;
        let H = Math.abs(Math.cos(phi)) < 1e-9 ? 0 : Math.atan2(Math.sin(az), Math.cos(az) * Math.sin(phi) - Math.tan(el) * Math.cos(phi)) * DEG + 180;
        while (H > 180) H -= 360;
        while (H <= -180) H += 360;
        const wrapDay = (n) => {
            let d = n % 365;
            if (d <= 0) d += 365;
            return d;
        };
        const distance = (a, b) => {
            const d = Math.abs(a - b) % 365;
            return Math.min(d, 365 - d);
        };
        const term = Math.asin(clamp(delta / 23.45, -1, 1)) * DEG;
        const n1 = wrapDay((365 / 360) * term - 284),
            n2 = wrapDay((365 / 360) * (180 - term) - 284);
        return { day: Math.round(distance(n1, refDay) <= distance(n2, refDay) ? n1 : n2), hour: wrap24(12 + H / 15) };
    }
    function dayLength(lat, day) {
        const cosH0 = -Math.tan(lat * rad) * Math.tan(declination(day) * rad);
        if (cosH0 <= -1) return { sunrise: 0, sunset: 24, polarDay: true, polarNight: false };
        if (cosH0 >= 1) return { sunrise: 12, sunset: 12, polarDay: false, polarNight: true };
        const H0 = Math.acos(cosH0) * DEG;
        return { sunrise: 12 - H0 / 15, sunset: 12 + H0 / 15, polarDay: false, polarNight: false };
    }
    const reachable = (lat, az, el) =>
        Math.abs(Math.sin(lat * rad) * Math.sin(el * rad) + Math.cos(lat * rad) * Math.cos(az * rad) * Math.cos(el * rad)) <= Math.sin((23.45 + 2) * rad) + 1e-9;
    const formatHour = (hour) => {
        const h = clamp(hour, 0, 24);
        let hh = Math.floor(h),
            mm = Math.round((h - hh) * 60);
        if (mm === 60) {
            hh += 1;
            mm = 0;
        }
        return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    };
    const formatDay = (day) =>
        new Date(Date.UTC(2026, 0, Math.round(day))).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const fromSun = (day, hour) => {
        const s = sunPosition(center().lat, day, solarHourFromUi(day, hour));
        return [Math.round((((s.azimuth % 360) + 360) % 360) * 10) / 10, Math.round(clamp(s.altitude, 0, 90) * 10) / 10];
    };
    // One redraw per interval while a value keeps moving: the first at once,
    // the last always. Terrain Viewer settled on this for the light
    // (use-debounced-state.ts, LIGHT_TILE_THROTTLE_MS = 50). A debounce drew
    // nothing until the pointer rested, so a turn of the light only ever landed,
    // all at once, when it stopped.
    const LIGHT_INTERVAL = 50;
    function paced(run, interval) {
        let timer, drawn = 0;
        const fire = () => {
            drawn = performance.now();
            run();
        };
        return (live) => {
            clearTimeout(timer);
            if (live) {
                const wait = drawn + interval - performance.now();
                if (wait > 0) {
                    timer = setTimeout(fire, wait);
                    return;
                }
            }
            fire();
        };
    }
    let sunAt = { lat: 0, lng: 0 };
    let sunAutomatic = false;
    const drawLight = paced(() => {
        refresh('shade', 'light', 'shade', sunAutomatic);
        refresh('lighting', 'light', 'phong', sunAutomatic);
    }, LIGHT_INTERVAL);
    // Lights 2 and 3 of Phong have directions of their own.
    const drawPhong = paced(() => refresh('lighting', 'light', 'phong'), LIGHT_INTERVAL);
    // A step — the wheel, an arrow key — glides to its place: the light covers
    // the degrees in between, and a step that arrives mid-glide starts from
    // where the light is now. The sun of Datetime moves in quarter hours, so
    // there a step simply lands.
    const GLIDE_MS = 160;
    let glide = null;
    function stepLight(azimuth, altitude) {
        const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (light.mode === 'datetime' || calm || !window.requestAnimationFrame) return setLight(azimuth, altitude, false);
        const from = { azimuth: light.azimuth, altitude: light.altitude };
        const turn = ((azimuth - from.azimuth + 540) % 360) - 180;
        const state = { to: { azimuth: from.azimuth + turn, altitude }, raf: 0 };
        glide = state;
        const start = performance.now();
        const frame = (now) => {
            if (glide !== state) return;
            const t = clamp((now - start) / GLIDE_MS, 0, 1);
            const eased = 1 - (1 - t) ** 3;
            setLight(from.azimuth + turn * eased, from.altitude + (state.to.altitude - from.altitude) * eased, t < 1);
            if (t < 1) state.raf = requestAnimationFrame(frame);
            else glide = null;
        };
        state.raf = requestAnimationFrame(frame);
    }
    // automatic: the sun followed the map, nobody touched the light. The rows
    // then redraw without counting as the user's own hillshade decision.
    function applyLight(live, automatic) {
        sunAutomatic = !!automatic;
        // A light that is set outright ends a glide that was still under way.
        if (!live) glide = null;
        update();
        drawLight(live);
    }
    function setLight(azimuth, altitude, live) {
        light.azimuth = Math.round((((azimuth % 360) + 360) % 360) * 10) / 10;
        light.altitude = Math.round(clamp(altitude, 0, 90) * 10) / 10;
        const inverse = inverseSun(center().lat, light.azimuth, light.altitude, light.day);
        light.day = inverse.day;
        light.hour = Math.round(uiHourFromSolar(inverse.day, inverse.hour) * 4) / 4;
        if (light.mode === 'datetime') {
            // The sun is the truth in Datetime: the sliders snap to the nearest quarter hour.
            const [a, b] = fromSun(light.day, light.hour);
            if (Math.abs(a - light.azimuth) > 0.05 || Math.abs(b - light.altitude) > 0.05) {
                light.azimuth = a;
                light.altitude = b;
            }
        }
        applyLight(live);
    }
    const sunToLight = (live, automatic) => {
        if (light.mode === 'datetime') [light.azimuth, light.altitude] = fromSun(light.day, light.hour);
        sunAt = center();
        applyLight(live, automatic);
    };
    // Datetime follows the map: the same day and time is a different sun
    // somewhere else. Only a real move is worth a rebuild.
    const sunMaps = new WeakSet();
    onSync(() => {
        if (light.mode !== 'datetime') return;
        for (const map of [window._dlMap, threeD() ? window.DetectLabMap3D.getMap?.() : null]) {
            if (!map || sunMaps.has(map) || typeof map.on !== 'function') continue;
            sunMaps.add(map);
            map.on('moveend', () => {
                if (light.mode !== 'datetime') return;
                const c = center();
                if (Math.abs(c.lat - sunAt.lat) < 0.25 && Math.abs(c.lng - sunAt.lng) < 0.25) return;
                sunToLight(false, true);
            });
        }
    });

    const R = 100;
    const project = (az, el) => {
        const a = (90 - az) * rad,
            r = R * Math.cos(el * rad);
        return [r * Math.cos(a), -r * Math.sin(a)];
    };
    const envelopes = new Map();
    /** Every (azimuth, altitude) the sun reaches on some day of the year at a latitude. */
    function envelope(lat) {
        const cacheKey = Math.round(lat * 10);
        if (!envelopes.has(cacheKey)) {
            const phi = lat * rad,
                limit = Math.sin(23.45 * rad),
                upper = [],
                lower = [];
            for (let i = 0; i <= 72; i++) {
                const az = i * 5,
                    cosAz = Math.cos(az * rad);
                let max = null,
                    min = null;
                for (let el = 0; el <= 90; el++) {
                    const f = Math.sin(phi) * Math.sin(el * rad) + Math.cos(phi) * cosAz * Math.cos(el * rad);
                    if (Math.abs(f) > limit + 1e-9) continue;
                    if (max === null || el > max) max = el;
                    if (min === null || el < min) min = el;
                }
                if (max !== null) {
                    upper.push([az, max]);
                    lower.push([az, min]);
                }
            }
            envelopes.set(cacheKey, { upper, lower });
        }
        return envelopes.get(cacheKey);
    }
    const NS = 'http://www.w3.org/2000/svg';
    let padCount = 0;
    /**
     * The light on a dome seen from above: the rim is the horizon, the centre
     * the zenith. o: { minEl, maxEl, fixedAzimuth, fixedElevation, camera(),
     * lights(), pillColor() }.
     */
    function pad(o = {}) {
        const minEl = o.minEl ?? 0,
            maxEl = o.maxEl ?? 90;
        const pid = 'vm-hatch-' + ++padCount;
        const host = node(parent, 'div', null, 'vm-pad');
        host.tabIndex = 0;
        host.setAttribute('role', 'slider');
        say(host, 'Light direction: azimuth and altitude|Direcția luminii: azimut și altitudine', 'aria-label');
        say(
            host,
            'Drag, or scroll to turn the light · Shift+scroll raises or lowers it|Trageți sau rotiți roata pentru a întoarce lumina · Shift+roată o ridică sau o coboară',
            'title'
        );
        host.innerHTML = `<svg viewBox="-112 -112 224 224" aria-hidden="true">
<defs><pattern id="${pid}" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse"><line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" stroke-opacity=".35"/></pattern></defs>
<circle class="vm-pad-ring" r="${R * Math.cos(minEl * rad)}"/>${maxEl < 90 ? `<circle class="vm-pad-ring is-inner" r="${R * Math.cos(maxEl * rad)}"/>` : ''}
<path class="vm-pad-hatch" fill="url(#${pid})" fill-rule="evenodd"/><path class="vm-pad-lens"/>
<line class="vm-pad-fixed"/><circle class="vm-pad-fixed"/>
<g class="vm-pad-labels"></g><g class="vm-pad-rays"></g></svg>`;
        const find = (selector) => host.querySelector(selector);
        const hatch = find('.vm-pad-hatch'),
            lens = find('.vm-pad-lens'),
            fixedLine = find('line.vm-pad-fixed'),
            fixedRing = find('circle.vm-pad-fixed'),
            labels = find('.vm-pad-labels'),
            rays = find('.vm-pad-rays');
        const fixed = () => [
            typeof o.fixedAzimuth === 'function' ? o.fixedAzimuth() : (o.fixedAzimuth ?? null),
            typeof o.fixedElevation === 'function' ? o.fixedElevation() : (o.fixedElevation ?? null)
        ];
        const toDeg = (x, y) => {
            let az = 90 - Math.atan2(-y, x) * DEG;
            az = ((az % 360) + 360) % 360;
            return { azimuth: az, altitude: clamp(Math.acos(Math.min(Math.hypot(x, y) / R, 1)) * DEG, minEl, maxEl) };
        };
        const at = (event) => {
            const box = host.getBoundingClientRect();
            return [((event.clientX - box.left) / box.width) * 224 - 112, ((event.clientY - box.top) / box.height) * 224 - 112];
        };
        const extras = () => {
            const p = settings.phong;
            if (!o.lights?.() || light.mode !== 'free') return [];
            return [2, 3].filter((i) => (p.count || 1) >= i).map((i) => ({ i, azimuth: p['azimuth' + i], altitude: p['altitude' + i], color: p['color' + i] }));
        };
        const pick = (event) => {
            const [x, y] = at(event);
            let best = -1,
                bestD = 14 * 14;
            for (const extra of extras()) {
                const [px, py] = project(extra.azimuth, extra.altitude);
                const d = (px - x) ** 2 + (py - y) ** 2;
                if (d < bestD) {
                    bestD = d;
                    best = extra.i;
                }
            }
            const [mx, my] = project(light.azimuth, light.altitude);
            return best >= 0 && (mx - x) ** 2 + (my - y) ** 2 > bestD ? best : -1;
        };
        let drag = -1,
            dragging = false;
        const move = (event) => {
            const box = host.getBoundingClientRect();
            if (!box.width || !box.height) return;
            let [x, y] = at(event);
            const maxR = R * Math.cos(minEl * rad),
                minR = R * Math.cos(maxEl * rad);
            const mag = Math.hypot(x, y) || 1e-6;
            if (mag > maxR) {
                x *= maxR / mag;
                y *= maxR / mag;
            }
            if (drag >= 0) {
                const v = toDeg(x, y),
                    p = settings.phong;
                p['azimuth' + drag] = Math.round(v.azimuth * 10) / 10;
                p['altitude' + drag] = Math.round(v.altitude * 10) / 10;
                update();
                drawPhong(true);
                return;
            }
            const [fixedAz, fixedEl] = fixed();
            if (fixedAz != null) {
                const a = (90 - fixedAz) * rad;
                const along = clamp(Math.abs(x * Math.cos(a) + y * Math.sin(a)), minR, maxR);
                setLight(fixedAz, Math.acos(along / R) * DEG, true);
                return;
            }
            if (fixedEl != null) {
                const ring = R * Math.cos(fixedEl * rad);
                setLight(toDeg((x / mag) * ring, (y / mag) * ring).azimuth, fixedEl, true);
                return;
            }
            if (mag < minR) {
                x *= minR / mag;
                y *= minR / mag;
            }
            const v = toDeg(x, y);
            setLight(v.azimuth, v.altitude, true);
        };
        host.onpointerdown = (event) => {
            event.preventDefault();
            glide = null;
            host.setPointerCapture(event.pointerId);
            dragging = true;
            drag = pick(event);
            move(event);
        };
        host.onpointermove = (event) => {
            if (!dragging) return;
            event.preventDefault();
            move(event);
        };
        const end = (event) => {
            if (!dragging) return;
            dragging = false;
            drag = -1;
            if (host.hasPointerCapture?.(event.pointerId)) host.releasePointerCapture(event.pointerId);
            applyLight(false);
        };
        host.onpointerup = end;
        host.onpointercancel = end;
        host.onkeydown = (event) => {
            const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[event.key];
            if (!step) return;
            event.preventDefault();
            const [fixedAz, fixedEl] = fixed();
            stepLight(fixedAz ?? light.azimuth + step[0], clamp((fixedEl ?? light.altitude) + step[1], minEl, maxEl));
        };
        // The wheel turns the light around the dome (Shift: up and down). A
        // pixel of wheel travel is 0.05°, so one notch of a wheel is 5° — the
        // step of the arrow keys — and a trackpad turns it continuously.
        const WHEEL_DEG = 0.05;
        host.addEventListener(
            'wheel',
            (event) => {
                event.preventDefault();
                const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
                const turn = clamp(event.deltaY * unit * WHEEL_DEG, -15, 15);
                if (!turn) return;
                const [fixedAz, fixedEl] = fixed();
                const around = fixedAz == null && (fixedEl != null || !event.shiftKey);
                // A step that arrives mid-glide adds to where the light is going.
                const to = glide ? glide.to : light;
                stepLight(
                    fixedAz ?? to.azimuth + (around ? turn : 0),
                    clamp(fixedEl ?? to.altitude + (around ? 0 : -turn), minEl, maxEl)
                );
            },
            { passive: false }
        );
        const draw = () => {
            const [fixedAz, fixedEl] = fixed();
            const az = fixedAz ?? light.azimuth,
                el = fixedEl ?? light.altitude;
            const [x, y] = project(az, el);
            const datetime = light.mode === 'datetime';
            const lat = center().lat;
            let path = '';
            if (datetime) {
                const env = envelope(lat);
                const points = (list) => list.map(([a, e]) => project(a, e).map((v) => v.toFixed(1)).join(' '));
                const rr = R * Math.cos(minEl * rad);
                path = env.upper.length ? `M ${points(env.upper).join(' L ')} L ${points([...env.lower].reverse()).join(' L ')} Z` : '';
                hatch.setAttribute('d', `M ${rr} 0 A ${rr} ${rr} 0 1 0 ${-rr} 0 A ${rr} ${rr} 0 1 0 ${rr} 0 Z ${path}`);
            } else hatch.setAttribute('d', '');
            lens.setAttribute('d', path);
            const r1 = R * Math.cos(minEl * rad),
                r2 = R * Math.cos(maxEl * rad);
            if (fixedAz != null) {
                const a = (90 - fixedAz) * rad;
                fixedLine.setAttribute('x1', r1 * Math.cos(a));
                fixedLine.setAttribute('y1', -r1 * Math.sin(a));
                fixedLine.setAttribute('x2', r2 * Math.cos(a));
                fixedLine.setAttribute('y2', -r2 * Math.sin(a));
            }
            fixedLine.style.display = fixedAz != null ? '' : 'none';
            fixedRing.setAttribute('r', fixedEl != null ? R * Math.cos(fixedEl * rad) : 0);
            const camera = !!o.camera?.();
            const names = camera ? ['', '', '', ''] : ['N', 'E', 'S', 'W'];
            const places = [
                [0, -R - 6],
                [R + 6, 0],
                [0, R + 6],
                [-R - 6, 0]
            ];
            labels.replaceChildren(
                ...names.map((name, i) => {
                    if (camera) {
                        // Arrows are drawn, not typed: a font without U+2190..2193 would show nothing.
                        const t = document.createElementNS(NS, 'path');
                        t.setAttribute('d', 'M0 -4.5V4.5M-3.2 -1.3L0 -4.5L3.2 -1.3');
                        t.setAttribute('transform', `translate(${places[i][0]} ${places[i][1]}) rotate(${i * 90})`);
                        t.setAttribute('class', 'vm-pad-arrow');
                        return t;
                    }
                    const t = document.createElementNS(NS, 'text');
                    t.textContent = name;
                    t.setAttribute('x', places[i][0]);
                    t.setAttribute('y', places[i][1]);
                    t.setAttribute('text-anchor', 'middle');
                    t.setAttribute('dominant-baseline', 'middle');
                    return t;
                })
            );
            const line = (px, py, color) => {
                const l = document.createElementNS(NS, 'line');
                l.setAttribute('x1', 0);
                l.setAttribute('y1', 0);
                l.setAttribute('x2', px);
                l.setAttribute('y2', py);
                l.setAttribute('class', 'vm-pad-ray');
                if (color) l.style.stroke = color;
                return l;
            };
            const pill = (px, py, color, unreachable) => {
                const c = document.createElementNS(NS, 'circle');
                c.setAttribute('cx', px);
                c.setAttribute('cy', py);
                c.setAttribute('r', 8);
                c.setAttribute('class', 'vm-pad-pill' + (unreachable ? ' is-unreachable' : ''));
                if (color) c.style.stroke = color;
                return c;
            };
            const parts = [line(x, y, o.pillColor?.()), pill(x, y, '', datetime && !reachable(lat, az, el))];
            for (const extra of extras()) {
                const [px, py] = project(extra.azimuth, extra.altitude);
                parts.push(line(px, py, extra.color), pill(px, py, extra.color, false));
            }
            rays.replaceChildren(...parts);
            host.setAttribute('aria-valuetext', fmt(az, 1) + '° · ' + fmt(el, 1) + '°');
        };
        onSync(draw);
        return host;
    }
    const ARROW_TURN = { '↑': 0, '→': 90, '↓': 180, '←': 270 };
    /** A small arrow as inline SVG, pointing the way the given character points. */
    function arrowIcon(char) {
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '-5 -5 10 10');
        svg.setAttribute('class', 'vm-arrow');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', 'M0 -4V4M-2.8 -1.2L0 -4L2.8 -1.2');
        path.setAttribute('transform', `rotate(${ARROW_TURN[char] ?? 0})`);
        svg.append(path);
        return svg;
    }
    function ticks(line, list, min, max) {
        const host = node(line.parentNode, 'div', null, 'vm-ticks');
        const paint = () => {
            host.replaceChildren(
                ...list().map(([value, name]) => {
                    const arrow = /^([↑↓←→])/.exec(name || '');
                    const tick = node(host, 'span', arrow ? name.slice(1) : name || '');
                    tick.style.left = clamp(((value - min) / (max - min)) * 100, 0, 100) + '%';
                    if (arrow) tick.prepend(arrowIcon(arrow[1]));
                    return tick;
                })
            );
        };
        paint();
        onSync(paint);
        return host;
    }
    /** Mode, Lights, Date and Time over the pad. */
    function lightControl(o = {}) {
        segmented(
            'mode',
            'Mode|Mod',
            light.mode,
            [
                ['free', 'Free|Liber', 'Drag the pad to set any light azimuth + elevation freely — the closest matching day/time is back-solved.|Trageți pad-ul pentru a seta liber azimutul și altitudinea luminii; ziua și ora apropiate se calculează invers.'],
                ['datetime', 'Datetime|Dată și oră', 'Set the day + time with the sliders, or drag the pad directly — either one updates the other, using the map-centre latitude/longitude.|Setați ziua și ora cu cursoarele sau trageți pad-ul; se folosește latitudinea și longitudinea din centrul hărții.']
            ],
            {
                data: light,
                commit: (v) => {
                    light.mode = v;
                    sunToLight();
                }
            }
        );
        if (o.lights) {
            const p = settings.phong;
            const line = node(parent, 'div', null, 'vm-setting');
            node(line, 'span', 'Lights|Lumini', 'vm-label');
            const chips = node(line, 'div', null, 'vm-light-chips');
            const swatches = [1, 2, 3].map((i) => {
                const id = i > 1 ? 'color' + i : 'color';
                const chip = swatch(chips, () => p[id], (v) => (p[id] = v), {
                    label: `Light ${i}|Lumina ${i}`,
                    commit: () => changed(id, p, 'phong', 'lighting')
                });
                chip.dataset.light = i;
                return chip;
            });
            const seg = node(line, 'div', null, 'vm-seg');
            const buttons = [
                [1, 'One light: the app light, shared with hillshade and shadows.|O lumină: lumina aplicației, comună cu hillshade și umbrele.'],
                [2, 'Two lights: the app light plus a second one with its own direction and colour, Phong only.|Două lumini: lumina aplicației plus a doua cu direcție și culoare proprii, doar Phong.'],
                [3, 'Three lights, each with its own direction and colour, Phong only. Drag their pills on the pad.|Trei lumini, fiecare cu direcție și culoare proprii, doar Phong. Trageți-le pastilele pe pad.']
            ].map(([n, tipText]) => {
                const button = node(seg, 'button', String(n));
                button.type = 'button';
                button.dataset.value = n;
                say(button, tipText, 'title');
                button.onclick = () => {
                    p.count = n;
                    changed('count', p, 'phong', 'lighting');
                };
                return button;
            });
            onSync(() => {
                for (const button of buttons) button.setAttribute('aria-pressed', String(Number(button.dataset.value) === (p.count || 1)));
                swatches.forEach((chip, i) => (chip.hidden = i + 1 > (p.count || 1)));
            });
            vis(line, () => !!o.lights() && light.mode === 'free');
        }
        const dateLine = slider('day', 'Date|Dată', light.day, 1, 365, 1, { data: light, format: formatDay, live: true, commit: () => sunToLight(true) });
        const dateTicks = ticks(dateLine, () => [[79, 'Spr'], [172, 'Sum'], [265, 'Aut'], [355, 'Win']], 1, 365);
        const timeLine = slider('hour', 'Time|Ora', light.hour, 0, 24, 0.25, { data: light, format: formatHour, live: true, commit: () => sunToLight(true) });
        const timeTicks = ticks(
            timeLine,
            () => {
                const range = dayLength(center().lat, light.day);
                if (range.polarDay || range.polarNight) return [];
                const sunrise = uiHourFromSolar(light.day, range.sunrise),
                    sunset = uiHourFromSolar(light.day, range.sunset);
                return [
                    [sunrise, '↑' + formatHour(sunrise)],
                    [sunset, '↓' + formatHour(sunset)]
                ];
            },
            0,
            24
        );
        const clockLine = segmented(
            'clock',
            'Clock|Ceas',
            light.clock,
            [
                ['local', 'Local', "Local: the civil clock at the map centre, including that place's own daylight-saving rules.|Local: ceasul civil din centrul hărții, cu regulile locale de oră de vară."],
                ['utc', 'UTC', 'UTC: reads UTC directly, independent of the map centre.|UTC: citește direct ora UTC, independent de centrul hărții.']
            ],
            {
                data: light,
                commit: (v) => {
                    const solar = solarHourFromUi(light.day, light.hour);
                    light.clock = v;
                    light.hour = Math.round(uiHourFromSolar(light.day, solar) * 4) / 4;
                    applyLight(false);
                }
            }
        );
        for (const line of [dateLine.parentNode, dateTicks, timeLine.parentNode, timeTicks, clockLine])
            vis(line, () => light.mode === 'datetime');
        pad(o);
    }

    // ── sources ─────────────────────────────────────────────────────────────
    /* The elevation sources are read again on every update(): a source added
     * later (a terrain source of your own, from the Sources section) joins
     * both selects without rebuilding the panel. */
    const sourceSelects = [];
    let sourceIds = null;
    /* The Romanian LiDAR layers the Hillshade row can be drawn from
     * (js/lidar-hillshade.js). They are not elevation — the services publish
     * hillshades the provider rendered — so they sit at the end of the
     * elevation select as a group of their own, and only the Hillshade row
     * reads them: every other mode keeps the elevation source. */
    const LIDAR_PREFIX = 'lidar:';
    const lidarKeyOf = (value) => {
        const H = window.DLLidarHillshade;
        const id = String(value || '');
        const key = id.startsWith(LIDAR_PREFIX) ? id.slice(LIDAR_PREFIX.length) : '';
        return H && H.KEYS.includes(key) ? key : '';
    };
    function lidarOptions(input) {
        const H = window.DLLidarHillshade;
        if (!H) return;
        const group = node(input, 'optgroup');
        say(group, 'LiDAR Romania|LiDAR România', 'label');
        for (const key of H.KEYS) node(group, 'option', H.NAMES[key]).value = LIDAR_PREFIX + key;
    }
    function syncSources() {
        const current = window.terrainRasterSources();
        const ids = Object.keys(current).join('\n');
        if (ids !== sourceIds) {
            sourceIds = ids;
            for (const { input, data, local, lidar } of sourceSelects) {
                input.replaceChildren();
                if (local) node(input, 'option', local).value = 'local';
                for (const [id, s] of Object.entries(current)) node(input, 'option', s.label || id).value = id;
                if (lidar) lidarOptions(input);
                if (data.source in current || data.source === 'local') input.value = data.source;
            }
        }
        return current;
    }
    const groundResolution = () => {
        const zoom = activeMap()?.getZoom?.() ?? 10;
        return (2 * Math.PI * 6378137 * Math.cos(center().lat * rad)) / (256 * 2 ** zoom);
    };
    const meters = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m');

    // ── Contours & GeoGrid ──────────────────────────────────────────────────
    const MINOR = [0, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    const MULTIPLIERS = [2, 4, 5, 10, 20, 25, 50, 100];
    const MAJOR = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const DENSITY = [0, 0.5, 1, 2, 5, 10, 15, 30, 45];
    const nearest = (list, value) => list.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(list[best] - value) ? i : best), 0);
    // The iso-line's measures: id, name, group, unit, min, max, step, default value, default interval.
    // The lighting ones are the 0..1 brightness the kernels write, not the reference's 0..255 luma.
    const MEASURES = [
        ['elevation', 'Elevation|Altitudine', 'Terrain|Teren', ' m', -500, 9000, 1, 1000, 100],
        ['slope', 'Slope|Pantă', 'Terrain analysis|Analiză de teren', '°', 0, 90, 1, 30, 10],
        ['aspect', 'Aspect|Orientare', 'Terrain analysis|Analiză de teren', '°', 0, 360, 1, 180, 45],
        ['tri', 'Ruggedness (TRI)|Rugozitate (TRI)', 'Terrain analysis|Analiză de teren', ' m', 0, 200, 0.5, 10, 5],
        ['tpi', 'Position index (TPI)|Indice de poziție (TPI)', 'Terrain analysis|Analiză de teren', ' m', -100, 100, 0.5, 0, 5],
        ['roughness', 'Roughness|Rugozitate', 'Terrain analysis|Analiză de teren', ' m', 0, 200, 0.5, 10, 5],
        ['curvature', 'Curvature|Curbură', 'Terrain analysis|Analiză de teren', '', -100, 100, 0.1, 0, 1],
        ['shape', 'Shape index|Indice de formă', 'Terrain analysis|Analiză de teren', '', -1, 1, 0.05, 0, 0.25],
        ['blobness', 'Blobness', 'Terrain analysis|Analiză de teren', '', -10, 10, 0.1, 1, 1],
        ['ratio', 'Eigen ratio|Raportul valorilor proprii', 'Terrain analysis|Analiză de teren', '%', 0, 100, 1, 50, 10],
        ['orientation', 'Orientation|Orientare', 'Terrain analysis|Analiză de teren', '°', 0, 180, 1, 90, 15],
        ['lrm', 'Local relief (LRM)|Relief local (LRM)', 'Relief visualization|Vizualizarea reliefului', ' m', -50, 50, 0.1, 0, 2],
        ['phong', 'Phong shading (brightness)|Umbre Phong (luminozitate)', 'Lighting|Iluminare', '', 0, 2, 0.05, 0.5, 0.25],
        ['matcap', 'Matcap shading|Umbre Matcap', 'Lighting|Iluminare', '', 0, 1, 0.05, 0.5, 0.25],
        ['shadow', 'Hard shadow (0 shaded, 1 lit)|Umbră dură (0 umbrit, 1 luminat)', 'Lighting|Iluminare', '', 0, 1, 0.05, 0.5, 0.5]
    ];
    const measureOf = (id) => MEASURES.find((m) => m[0] === id) || MEASURES[0];
    const measureValue = (m, v) => fmt(v) + m[3];
    const measureAt = (m, index) => clamp(m[4] + index * m[6], m[4], m[5]);
    function checkToggle(id, label, value, toggleId, toggleValue, options) {
        const data = settings[key];
        const target = key,
            modeKey = mode;
        const line = node(parent, 'div', null, 'vm-setting vm-check');
        const wrap = node(line, 'label');
        const input = node(wrap, 'input');
        input.type = 'checkbox';
        input.checked = !!value;
        input.dataset.param = id;
        input.dataset.target = target;
        node(wrap, 'span', label);
        data[id] = !!value;
        data[toggleId] = toggleValue;
        const seg = node(line, 'div', null, 'vm-seg');
        const buttons = options.map(([v, name]) => {
            const button = node(seg, 'button', name);
            button.type = 'button';
            button.dataset.value = v;
            button.onclick = () => {
                data[toggleId] = v;
                changed(toggleId, data, target, modeKey);
            };
            return button;
        });
        input.onchange = () => {
            data[id] = input.checked;
            changed(id, data, target, modeKey);
        };
        onSync(() => {
            for (const button of buttons) {
                button.setAttribute('aria-pressed', String(Number(button.dataset.value) === Number(data[toggleId])));
                button.disabled = !data[id];
            }
        });
        fields.push({ input, line, data, id });
        return line;
    }

    section('contours');
    {
        const c = settings.contours;
        // Absolute and LRM keep their own intervals: LRM's range is far narrower.
        Object.assign(c, { absMinor: 50, absMajor: 250, lrmMinor: 5, lrmMajor: 20 });
        const pair = () => (c.reference === 'lrm' ? ['lrmMinor', 'lrmMajor'] : ['absMinor', 'absMajor']);
        const linesOn = () => c.lines;
        checkToggle('lines', 'Show Contour Lines|Afișează curbele de nivel', true, 'weight', 1, [[1, '1×'], [2, '2×'], [4, '4×']]);
        check('labels', 'Show Contour Labels|Etichete pentru curbele de nivel', false, '', { show: linesOn });
        segmented(
            'reference',
            'Reference|Referință',
            'elevation',
            [
                ['elevation', 'Absolute', 'Reference is real elevation in meters.|Referința este altitudinea reală în metri.'],
                ['lrm', 'LRM', 'Reference is height above/below the local neighborhood mean (Local Relief Model).|Referința este înălțimea față de media vecinătății locale (model local de relief).']
            ],
            { show: linesOn }
        );
        slider('minorIndex', 'Minor|Secundare', nearest(MINOR, c.absMinor), 0, MINOR.length - 1, 1, {
            data: c,
            show: linesOn,
            format: (v) => (MINOR[v] ? `Minor: ${MINOR[v]} m` : 'Minor: Off'),
            commit: (index) => {
                const [minorField, majorField] = pair();
                const next = MINOR[index];
                const current = c[minorField];
                const major = c[majorField];
                if (next === 0) {
                    // Turning minor off keeps the major lines where they are.
                    c[minorField] = 0;
                    c[majorField] = major;
                } else if (current === 0) {
                    // Coming back from Off: keep the major interval when it is a listed multiple.
                    const ratio = major / next;
                    const keep = MULTIPLIERS.some((m) => Math.abs(m - ratio) < 1e-9);
                    c[minorField] = next;
                    c[majorField] = keep ? major : next * 5;
                } else {
                    const multiplier = MULTIPLIERS[nearest(MULTIPLIERS, major / current)];
                    c[minorField] = next;
                    c[majorField] = next * multiplier;
                }
                c.minorIndex = index;
                changed('minor', c);
            }
        });
        const majorInput = slider('majorIndex', 'Major|Principale', 0, 0, MULTIPLIERS.length - 1, 1, {
            data: c,
            show: linesOn,
            format: (v) => {
                const [minorField] = pair();
                const minor = c[minorField];
                return minor ? `Major: ${minor * MULTIPLIERS[v]} m (${MULTIPLIERS[v]}×)` : `Major: ${MAJOR[v]} m`;
            },
            commit: (index) => {
                const [minorField, majorField] = pair();
                c.majorIndex = index;
                c[majorField] = c[minorField] ? c[minorField] * MULTIPLIERS[index] : MAJOR[index];
                changed('major', c);
            }
        });
        // The stored intervals follow the two sliders; the kernels read minor/major.
        onSync(() => {
            const [minorField, majorField] = pair();
            const minor = c[minorField];
            c.minorIndex = nearest(MINOR, minor);
            if (minor) {
                c.majorIndex = nearest(MULTIPLIERS, c[majorField] / minor);
                c[majorField] = minor * MULTIPLIERS[c.majorIndex];
                majorInput.max = MULTIPLIERS.length - 1;
            } else {
                c.majorIndex = nearest(MAJOR, c[majorField]);
                c[majorField] = MAJOR[c.majorIndex];
                majorInput.max = MAJOR.length - 1;
            }
            c.minor = c[minorField];
            c.major = c[majorField];
        });
        color('color', 'Line Color|Culoarea liniilor', '#816037', { alpha: true, show: linesOn });

        title('Geogrid / Graticule|Grilă geografică');
        check('grid', 'Show GeoGrid / Graticules|Afișează grila geografică', true);
        const gridOn = () => c.grid;
        check('gridLabels', 'Show Geogrid Labels (north-up only)|Etichete pentru grilă (doar cu nordul sus)', false, '', { show: gridOn });
        slider('densityIndex', 'Density|Densitate', 0, 0, DENSITY.length - 1, 1, {
            data: c,
            show: gridOn,
            format: (v) => `Density: ${DENSITY[v] ? DENSITY[v] + '°' : 'Auto'}`,
            commit: (index) => {
                c.densityIndex = index;
                c.density = DENSITY[index];
                changed('density', c);
            }
        });
        onSync(() => {
            c.densityIndex = nearest(DENSITY, c.density ?? 0);
            c.density = DENSITY[c.densityIndex];
        });
        slider('gridWidth', 'Width · px|Grosime · px', 1, 0.1, 3, 0.1, { suffix: 'px', show: gridOn });
        color('gridColor', 'Grid Color|Culoarea grilei', '#38556b', { alpha: true, show: gridOn });

        title('Iso-line|Izolinie');
        node(
            parent,
            'p',
            'A line where a measure crosses a value (an iso-slope at 30° for avalanche terrain or 80° for cliffs, a lake or flood level, a sky-view factor, where the Phong shading is brighter than), or a line every interval of the measure. Any terrain analysis, relief visualization or lighting mode can be the measure, with that mode\'s own settings.|O linie acolo unde o mărime trece printr-o valoare (izo-pantă la 30° pentru teren de avalanșă sau 80° pentru stânci, un nivel de lac sau de inundație, un factor de vizibilitate a cerului, unde umbrele Phong sunt mai luminoase) sau o linie la fiecare interval al măsurii. Orice mod de analiză, relief sau iluminare poate fi mărimea, cu setările proprii.',
            'vm-note'
        );
        checkToggle('iso', 'Show Iso-line|Afișează izolinia', false, 'isoWeight', 2, [[1, '1×'], [2, '2×'], [4, '4×']]);
        const isoOn = () => c.iso;
        const atValue = () => isoOn() && !c.repeat;
        select(
            'metric',
            'Measure|Mărime',
            'elevation',
            ['Terrain|Teren', 'Terrain analysis|Analiză de teren', 'Relief visualization|Vizualizarea reliefului', 'Lighting|Iluminare'].map((groupName) => ({
                group: groupName,
                items: MEASURES.filter((m) => m[2] === groupName).map((m) => [m[0], m[1]])
            })),
            {
                show: isoOn,
                onChange: (id) => {
                    const m = measureOf(id);
                    c.value = m[7];
                    c.interval = m[8];
                }
            }
        );
        segmented(
            'repeat',
            'Draw|Desen',
            false,
            [
                [false, 'At a value|La o valoare', 'One line where the measure crosses the value, and a fill of the area above: both from one set of polygons, so the fill stops on the line.|O linie unde mărimea trece prin valoare și o umplere a zonei de deasupra: ambele din același set de poligoane, deci umplerea se oprește pe linie.'],
                [true, 'Every interval|La fiecare interval', 'Contours of the measure itself: a line every interval (slope every 10°, a sky-view factor every 0.05).|Curbe ale măsurii înseși: o linie la fiecare interval (pantă la fiecare 10°, factor de vizibilitate la fiecare 0,05).']
            ],
            { show: isoOn }
        );
        const valueSlider = slider('valueIndex', 'Line at|Linia la', 0, 0, 1, 1, {
            data: c,
            show: atValue,
            format: (v) => 'Line at ' + measureValue(measureOf(c.metric), measureAt(measureOf(c.metric), v)),
            commit: (index) => {
                c.value = measureAt(measureOf(c.metric), index);
                changed('value', c);
            }
        });
        const valueInput = number('value', 'Exact value|Valoare exactă', 1000, {
            show: atValue,
            onChange: (v) => {
                const m = measureOf(c.metric);
                c.value = clamp(v, m[4], m[5]);
            }
        });
        const intervalInput = number('interval', 'Interval', 100, { min: 0.001, show: () => isoOn() && c.repeat });
        onSync(() => {
            const m = measureOf(c.metric);
            c.value = clamp(Number.isFinite(c.value) ? c.value : m[7], m[4], m[5]);
            valueSlider.max = Math.round((m[5] - m[4]) / m[6]);
            c.valueIndex = clamp(Math.round((c.value - m[4]) / m[6]), 0, Number(valueSlider.max));
            for (const input of [valueInput, intervalInput]) {
                input.min = m[4];
                input.max = m[5];
                // Any in-range number: the slider above offers the round steps.
                input.step = 'any';
            }
            intervalInput.min = m[6];
        });
        slider('smoothing', 'Smoothing · px|Netezire · px', 0, 0, 16, 1, { suffix: ' px', show: atValue });
        check('teeth', 'Cliff teeth|Hașuri de abrupt', false, "Teeth along the line, as a map's cliff symbol: the hatching sits on the steep side, so both edges of a steep band carry it.|Dinți de-a lungul liniei, ca simbolul de abrupt al unei hărți: hașurile stau pe partea abruptă, deci ambele margini ale unei benzi abrupte le poartă.", {
            show: () => atValue() && c.metric === 'slope'
        });
        check('fill', 'Fill the area above|Umple zona de deasupra', false, "The area above the value painted in the line's colour: the polygons whose boundary the line is, so the fill stops exactly on it.|Zona de deasupra valorii este pictată în culoarea liniei; umplerea se oprește exact pe linie.", { show: atValue });
        slider('fillOpacity', 'Fill opacity %|Opacitatea umplerii %', 30, 0, 100, 1, { suffix: '%', show: () => atValue() && c.fill });
        color('isoColor', 'Line Color|Culoarea liniei', '#ef4444', { alpha: true, show: isoOn });
        // The kernels read the two line colours and the iso-line's own.
        onSync(() => {
            c.minorColor = c.majorColor = c.color;
        });
    }

    // ── Hillshade ───────────────────────────────────────────────────────────
    section('shade');
    {
        const sources = syncSources();
        const labels = Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.label || id]));
        /* What the select shows: an elevation source, or one of the LiDAR
         * layers at the end of the list. settings.shade.source stays the
         * elevation source every other mode reads, whatever is shown;
         * settings.shade.lidar is the LiDAR layer the row draws. */
        const pick = { source: Object.keys(labels)[0] };
        settings.shade.source = pick.source;
        settings.shade.lidar = '';
        const sourceInput = select('source', 'Elevation source · all modes|Sursă de elevație · toate modurile', pick.source, labels, {
            data: pick,
            onChange: (value) => {
                const key = lidarKeyOf(value);
                settings.shade.lidar = key;
                if (!key) settings.shade.source = value;
            }
        });
        lidarOptions(sourceInput);
        sourceSelects.push({ input: sourceInput, data: pick, lidar: true });
        /* Two notes, one per situation. With the LiDAR elevation archive
         * (js/lidar-source.js) the relief is lit live from it; without a
         * readable archive (no signed URL in the deployment, or its header
         * cannot be read) the elevation source above is lit live over the
         * provider's own hillshade instead (js/terrain-gl.js): the provider's
         * tile stays as the base relief — it is far finer than the elevation
         * source — and the row's light shades translucently over it, so the
         * detail remains and direction and altitude still move the shading. */
        const lidarArchive = () => {
            try {
                return !!window.DetectLabLidar?.isConfigured?.();
            } catch {
                return false;
            }
        };
        const lidarNote = node(
            parent,
            'p',
            'A LiDAR layer is drawn as the hillshade, in the row\'s colours, with its light (direction and altitude), exaggeration and opacity: the relief is lit live from the LiDAR elevation archive. Where the archive has no elevation for the ground, the provider\'s own hillshade is drawn instead, with its light already in it. Tick „Default settings” to see the layer exactly as published on ArcGIS instead. The other modes keep the elevation source you had.|Un strat LiDAR este desenat ca hillshade, în culorile rândului, cu lumina lui (direcție și altitudine), exagerarea și opacitatea lui: relieful este luminat live din arhiva de elevație LiDAR. Acolo unde arhiva nu are elevație pentru teren, se desenează hillshade-ul furnizorului, cu lumina deja în el. Bifați „Setări implicite” pentru a vedea stratul exact ca pe ArcGIS. Celelalte moduri păstrează sursa de elevație pe care o aveați.',
            'vm-note'
        );
        vis(lidarNote, () => !!settings.shade.lidar && lidarArchive());
        const lidarBakedNote = node(
            parent,
            'p',
            'A LiDAR layer is drawn as the hillshade, in the row\'s colours, with its light (direction and altitude), exaggeration and opacity: with no readable LiDAR elevation archive, the provider\'s own hillshade stays as the base relief and the relief is lit live from the elevation source above, translucently over it, so its detail remains and the light still moves the shading. Tick „Default settings” to see the layer exactly as published on ArcGIS instead. The other modes keep the elevation source you had.|Un strat LiDAR este desenat ca hillshade, în culorile rândului, cu lumina lui (direcție și altitudine), exagerarea și opacitatea lui: fără o arhivă de elevație LiDAR care poate fi citită, hillshade-ul furnizorului rămâne relieful de bază, iar relieful este luminat live din sursa de elevație de mai sus, translucid peste el — detaliul lui rămâne, iar lumina mișcă în continuare umbrirea. Bifați „Setări implicite” pentru a vedea stratul exact ca pe ArcGIS. Celelalte moduri păstrează sursa de elevație pe care o aveați.',
            'vm-note'
        );
        vis(lidarBakedNote, () => !!settings.shade.lidar && !lidarArchive());
        /* „Default settings”: while a LiDAR layer is chosen, ticking this
         * STAYS ticked and puts the row back to its defaults: the layer is
         * then drawn exactly as published on ArcGIS (the provider's own
         * hillshade tiles, untouched — js/lidar-hillshade.js reads the tick
         * and js/terrain-gl.js adds no live shading over it). The settings
         * held before the tick are saved and come back when it is unticked;
         * the chosen LiDAR layer is kept either way. */
        check('lidarDefault', 'Default settings|Setări implicite', false,
            'Ticked: this row goes back to its default settings and the LiDAR layer is drawn exactly as published on ArcGIS — the provider hillshade tiles as they are, with no live light of the row over them. Your previous settings come back when you untick.|Bifat: acest rând revine la setările implicite, iar stratul LiDAR este desenat exact ca pe ArcGIS — tile-urile hillshade ale furnizorului așa cum sunt, fără lumina live a rândului peste ele. Reveniți la setările anterioare când debifați.', {
            show: () => !!settings.shade.lidar,
            onChange: (v) => {
                if (v) {
                    /* Save the operator's shade (and light) before the reset
                     * overwrites it; the tick itself is not part of the save. */
                    const saved = {
                        main: JSON.parse(JSON.stringify(settings.shade)),
                        subs: {},
                        light: { ...light }
                    };
                    saved.main.lidarDefault = false;
                    for (const sub of groups.shade || [])
                        if (settings[sub]) saved.subs[sub] = JSON.parse(JSON.stringify(settings[sub]));
                    resetGroup('shade');
                    lidarUserShade = saved;
                    /* The reset restored the snapshot (tick off): put the
                     * tick back on, visibly and in the settings the tiles
                     * and the GL stack read. */
                    settings.shade.lidarDefault = true;
                    update();
                    refresh('shade', 'lidarDefault', 'shade');
                } else if (lidarUserShade) {
                    const saved = lidarUserShade;
                    lidarUserShade = null;
                    const keepLidar = settings.shade.lidar;
                    restoreInto(settings.shade, saved.main);
                    for (const sub of Object.keys(saved.subs)) restoreInto(settings[sub], saved.subs[sub]);
                    settings.shade.lidar = keepLidar;
                    settings.shade.lidarDefault = false;
                    Object.assign(light, saved.light);
                    for (const s of sourceSelects) if (s.lidar) s.data.source = settings.shade.source;
                    update();
                    refresh('shade', 'lidarDefault', 'shade');
                    refresh('lighting', 'lidarDefault', 'lighting');
                }
            }
        });
        credit = node(parent, 'small', null, 'vm-credit');
        const s = settings.shade;
        const supports = {
            direction: () => ['standard', 'combined', 'igor', 'basic'].includes(s.method),
            altitude: () => ['combined', 'basic'].includes(s.method),
            exaggeration: () => ['standard', 'combined', 'igor', 'basic'].includes(s.method),
            colors: () => ['standard', 'combined', 'igor', 'basic'].includes(s.method),
            accent: () => s.method === 'standard'
        };
        cycle('method', 'Hillshade Method|Metodă hillshade', 'combined', [
            ['combined', 'Combined [2d]|Combinată [2d]'],
            ['standard', 'Standard [1d]'],
            ['aspect', 'Aspect (Multidir Colors)|Aspect (culori multidirecționale)'],
            ['duotone', 'Duotone NW/NE (warm south, cold north)|Duoton NV/NE (sud cald, nord rece)'],
            ['igor', 'Igor [1d]'],
            ['basic', 'Basic [2d]|De bază [2d]']
        ]);
        const padFold = fold('Illumination Azimuth and Elevation|Azimutul și altitudinea iluminării', false);
        lightControl({
            minEl: 1,
            maxEl: 90,
            fixedAzimuth: () => (supports.direction() ? null : 315),
            fixedElevation: () => (supports.altitude() ? null : 45)
        });
        padFold.end();
        vis(padFold.details, () => supports.direction() || supports.altitude());
        const advancedFold = fold('Advanced|Avansat', false);
        slider('azimuth', 'Illumination Direction|Direcția iluminării', 315, 0, 360, 1, {
            suffix: '°',
            show: supports.direction,
            live: true,
            commit: (v) => setLight(v, light.altitude, true)
        });
        slider('altitude', 'Illumination Altitude|Altitudinea iluminării', 45, 0, 90, 1, {
            suffix: '°',
            show: supports.altitude,
            live: true,
            commit: (v) => setLight(light.azimuth, v, true)
        });
        slider('exaggeration', 'Hillshade Exaggeration|Exagerare hillshade', 1, 0, 1, 0.01, { decimals: 2, show: supports.exaggeration });
        advancedFold.end();
        vis(advancedFold.details, () => supports.direction() || supports.altitude() || supports.exaggeration());
        const colorsFold = fold('Hillshade Colors|Culorile hillshade', false);
        color('shadow', 'Shadow Color|Culoarea umbrei', '#000000', { show: supports.colors });
        color('highlight', 'Highlight Color|Culoarea luminii', '#ffffff', { show: supports.colors });
        color('accent', 'Accent', '#808080', { show: supports.accent });
        colorsFold.end();
        vis(colorsFold.details, () => supports.colors() || supports.accent());
    }

    // ── Raster Basemap: its few settings stay with the sources ─────────────
    section('base');
    title('Raster Basemap|Hartă de bază raster');
    node(
        parent,
        'p',
        'What the Raster Basemap mode shows: one of the default basemaps, a local XYZ folder, or nothing at all. The dates of the historical imagery are picked in Sources ▸ Basemaps.|Ce afișează modul Raster Basemap: una dintre hărțile de bază implicite, un director XYZ local sau nimic. Datele imaginilor istorice se aleg în Surse ▸ Hărți de bază.',
        'vm-note'
    );
    select(
        'source',
        'Basemap|Hartă de bază',
        'esri',
        {
            historical: 'Historical Imagery|Imagini istorice',
            google: 'Google Hybrid',
            bing: 'Bing Aerial',
            esri: 'ESRI World Imagery',
            googlesat: 'Google Satellite',
            osm: 'OpenStreetMap',
            local: 'Local XYZ',
            none: 'None|Fără hartă'
        },
        {
            onChange: (next) => {
                if (next === 'local') return;
                const BM = window.DetectLabBasemaps;
                /* One row in the sheet is three dated sources: the fold shows
                 * the row, the sheet's pills say which source it means. */
                window.setArcgisBasemap(next === 'historical' ? (BM ? BM.lastHistorical() : 'wayback') : next);
            }
        }
    );
    folder('base', 'Local XYZ · z/x/y.png, .jpg, .webp');

    // ── Elevation Color (Hypso) ─────────────────────────────────────────────
    section('hypsometry');
    settings.elevation = settings.hypsometry;
    {
        const data = settings.elevation;
        const computeStep = (lo, hi) => 10 ** Math.floor(Math.log10(Math.max(hi - lo, 1e-6) / 100));
        const reach = () => [data.boundLo ?? Math.floor(rampOf(data).lo), data.boundHi ?? Math.ceil(rampOf(data).hi)];
        let status;
        let autoTimer;
        const read = async (percentiles) => {
            try {
                return (await window.terrainElevationRange?.(activeMap(), settings.shade.source, percentiles)) || null;
            } catch {
                return null;
            }
        };
        const setRange = (range, auto) => {
            const span = range.max - range.min;
            data.min = Math.round(range.min * 10) / 10;
            data.max = Math.round(range.max * 10) / 10;
            // The slider reaches a little beyond what was read.
            data.boundLo = Math.floor(range.min - span * 0.2);
            data.boundHi = Math.ceil(range.max + span * 0.2);
            data.auto = auto;
            changed('min', data, 'elevation', 'hypsometry');
        };
        // "Follow the view": the 1st and 99th percentiles of the tiles on screen.
        const follow = async () => {
            const range = await read(true);
            if (!range || !data.auto) return;
            if (data.min !== undefined && Math.abs(range.min - data.min) + Math.abs(range.max - data.max) < 0.02 * Math.max(1, data.max - data.min)) return;
            setRange(range, true);
        };
        const hooked = new WeakSet();
        const hook = () => {
            const maps = [window._dlMap, threeD() ? window.DetectLabMap3D.getMap?.() : null].filter(Boolean);
            for (const map of maps) {
                if (hooked.has(map) || typeof map.on !== 'function') continue;
                hooked.add(map);
                map.on('moveend', () => {
                    clearTimeout(autoTimer);
                    autoTimer = setTimeout(() => data.auto && follow(), 150);
                });
            }
        };
        onSync(() => data.auto && hook());
        const state = () => (data.auto ? 'follow' : data.min !== undefined ? 'once' : 'off');
        const RANGE_TIPS = {
            off: "Range: the ramp's own bounds. Click to set it once from the terrain in view|Interval: limitele paletei. Apăsați pentru a-l fixa o dată din terenul din vedere",
            once: 'Range: set, fixed. Click to make it follow the view (1st to 99th percentile of the elevations in view)|Interval: fixat. Apăsați pentru a urmări vederea (percentilele 1 și 99 ale altitudinilor din vedere)',
            follow: "Range: follows the view (1st to 99th percentile). Click to go back to the ramp's own bounds|Interval: urmărește vederea (percentilele 1 și 99). Apăsați pentru a reveni la limitele paletei"
        };
        palette({
            ramp: 'builtin/terrain',
            tabs: true,
            stops: [
                { value: 0, color: '#368755' },
                { value: 1250, color: '#fecf71' },
                { value: 2500, color: '#fe87b4' }
            ],
            symmetric: false,
            range: {
                label: '',
                ends: true,
                lo: () => (data.symmetric ? 0 : reach()[0]),
                hi: () => reach()[1],
                step: () => computeStep(...reach()),
                after: () => (data.auto = false),
                head: (el) => {
                    const box = node(el, 'label', null, 'vm-minmax');
                    const minMax = node(box, 'input');
                    minMax.type = 'checkbox';
                    minMax.dataset.param = 'customMinMax';
                    minMax.dataset.target = 'elevation';
                    node(box, 'span', 'Min/Max');
                    const tipText = 'Set custom bounds/elevation range for hypsometric tinting|Setați limite proprii pentru intervalul de altitudine al colorării hipsometrice';
                    say(minMax, tipText, 'title');
                    minMax.onchange = () => {
                        if (minMax.checked) {
                            const bounds = rampOf(data);
                            data.min = bounds.lo;
                            data.max = bounds.hi;
                        } else {
                            data.min = data.max = undefined;
                            data.auto = false;
                        }
                        changed('min', data, 'elevation', 'hypsometry');
                    };
                    onSync(() => (minMax.checked = data.min !== undefined));
                    const reset = node(el, 'button', null, 'vm-icon');
                    reset.type = 'button';
                    reset.innerHTML = ICON.reset;
                    const resetTip = 'Reset Elevation Bounds to Color-ramp default min/max|Resetează limitele de altitudine la minimul/maximul paletei';
                    named(reset, resetTip);
                    reset.onclick = () => {
                        data.min = data.max = undefined;
                        data.boundLo = data.boundHi = undefined;
                        data.auto = false;
                        changed('min', data, 'elevation', 'hypsometry');
                    };
                    const mode = node(el, 'button', null, 'vm-icon');
                    mode.type = 'button';
                    mode.onclick = async () => {
                        if (state() === 'off') {
                            status.textContent = text('Reading the terrain in view…|Se citește terenul din vedere…');
                            const range = await read(false);
                            status.textContent = range ? '' : text('No elevation tiles in view yet.|Încă nu sunt dale de elevație în vedere.');
                            if (range) setRange(range, false);
                        } else if (state() === 'once') {
                            status.textContent = text('Reading the terrain in view…|Se citește terenul din vedere…');
                            const range = await read(true);
                            status.textContent = range ? '' : text('No elevation tiles in view yet.|Încă nu sunt dale de elevație în vedere.');
                            if (range) setRange(range, true);
                        } else {
                            status.textContent = '';
                            data.min = data.max = undefined;
                            data.auto = false;
                            changed('min', data, 'elevation', 'hypsometry');
                        }
                    };
                    onSync(() => {
                        const current = state();
                        mode.innerHTML = current === 'follow' ? ICON.follow : ICON.once;
                        mode.title = text(RANGE_TIPS[current]);
                        mode.setAttribute('aria-label', text(RANGE_TIPS[current]));
                        mode.setAttribute('aria-pressed', String(current !== 'off'));
                    });
                }
            }
        });
        status = node(parent, 'p', null, 'vm-note');
        status.setAttribute('role', 'status');
    }

    // ── Relief Visualization ────────────────────────────────────────────────
    const advancedBox = () => {
        const modeKey = mode;
        const box = node(parent, 'div', null, 'vm-advanced');
        vis(box, () => advanced[modeKey]);
        parent = box;
        return box;
    };
    /** A px radius over its slider: a number box beside the label. */
    function withPx(line, get, commit, min, max, label) {
        line.insertBefore(
            boundInput(line, get, (v) => v !== undefined && commit(clamp(Math.round(v), min, max)), { label, step: 1 }),
            line.querySelector('output')
        );
    }
    const searchRadius = (label, value, min, max) => {
        const data = settings[key],
            target = key,
            modeKey = mode;
        const input = slider('radius', label, value, min, max, 1, {
            data,
            format: (v) => `${fmt(v)} px ≈ ${meters(v * groundResolution())}`,
            commit: (v) => {
                data.radius = v;
                changed('radius', data, target, modeKey);
            }
        });
        withPx(
            input.parentNode,
            () => data.radius,
            (v) => {
                data.radius = v;
                changed('radius', data, target, modeKey);
            },
            min,
            max,
            label
        );
    };
    const precision = () => {
        segmented('precision', 'Precision|Precizie', 'fast', [
            ['precise', 'Precise|Precisă'],
            ['fast', 'Fast|Rapidă']
        ]);
        node(
            parent,
            'p',
            'Fast only checks doubling radii near the center (1, 2, 4, 8px...), then switches to sampling the coarse tile pyramid for the rest of a larger radius — cheaper at any radius, but can slightly underestimate occlusion from a narrow ridge nearby or a distant one.|Varianta rapidă verifică doar raze care se dublează lângă centru (1, 2, 4, 8 px…), apoi trece la piramida de dale grosiere pentru restul razei: mai ieftină la orice rază, dar poate subestima puțin obturarea de către o creastă îngustă sau îndepărtată.',
            'vm-note'
        );
    };

    section('relief');
    group(
        'lrm',
        'Local Relief Model|Model local de relief (LRM)',
        true,
        'Elevation relative to a smoothed regional trend (wider neighborhood than Topographic Position). Somewhat like HAG (Height Above Ground), but the "ground" is that smoothed local trend, not a classified bare-earth surface.|Altitudinea față de o tendință regională netezită (vecinătate mai largă decât poziția topografică). Asemănător cu HAG, dar „solul” este tendința locală netezită.'
    );
    {
        const d = settings.lrm;
        /* Smoothing: how the regional trend the relief is measured against
           is smoothed. Metres (Gaussian) — the default — keeps one ground
           distance at every zoom, blending the pyramid levels that bracket
           it; Pixels (fast) keeps the single pyramid octave of a pixel
           radius, whatever the zoom. `radius` is metres in the first mode
           and pixels in the second; switching modes converts it at the
           current resolution so the trend stays the same. */
        d.smoothingMode = 'metres';
        d.radius = 50;
        palette({
            ramp: 'classic/lrm-diverging',
            own: /^classic\/lrm-/,
            magnitude: 20,
            anchor: 'classic/slope-plantopo',
            symmetric: true,
            range: { label: 'LRM Range (m)|Interval LRM (m)', lo: -100, hi: 100, step: 1 }
        });
        select(
            'smoothingMode',
            'Smoothing|Netezire',
            'metres',
            [
                ['metres', 'Metres (Gaussian)|Metri (Gaussian)'],
                ['pixels', 'Pixels (fast)|Pixeli (rapizi)']
            ],
            {
                data: d,
                onChange: (mode) => {
                    const res = groundResolution();
                    d.radius =
                        mode === 'pixels'
                            ? clamp(Math.round(d.radius / res), 2, 64)
                            : clamp(Math.round(d.radius * res), 1, 5000);
                }
            }
        );
        // Older saves carry only a pixel radius (no smoothingMode): they
        // open in Metres, the radius read as metres, until Pixels is picked.
        onSync(() => {
            if (d.smoothingMode !== 'pixels' && d.smoothingMode !== 'metres') d.smoothingMode = 'metres';
        });
        const commitRadius = () => changed('radius', d, 'lrm', 'relief');
        const metresRow = slider('radius', 'Smoothing Radius (m)|Rază de netezire (m)', 50, 1, 1000, 1, {
            data: d,
            format: (v) => `${fmt(v)} m`,
            show: () => d.smoothingMode !== 'pixels',
            commit: (v) => {
                d.radius = v;
                commitRadius();
            }
        });
        withPx(
            metresRow.parentNode,
            () => d.radius,
            (v) => {
                d.radius = v;
                commitRadius();
            },
            1,
            5000,
            'Smoothing Radius (m)|Rază de netezire (m)'
        );
        const pixelsRow = slider('radius', 'Smoothing Radius (px)|Rază de netezire (px)', 16, 2, 64, 1, {
            data: d,
            format: (v) => `${fmt(v)} px ≈ ${meters(v * groundResolution())}`,
            show: () => d.smoothingMode === 'pixels',
            commit: (v) => {
                d.radius = v;
                commitRadius();
            }
        });
        withPx(
            pixelsRow.parentNode,
            () => d.radius,
            (v) => {
                d.radius = v;
                commitRadius();
            },
            2,
            64,
            'Smoothing Radius (px)|Rază de netezire (px)'
        );
        /* Both sliders bind `radius` and write their build value into it;
           the metres default must be what a fresh save starts from. */
        d.radius = 50;
    }
    group(
        'difference',
        'nDSM / Difference|nDSM / Diferență',
        false,
        "This view's terrain minus another terrain source: heights of buildings and trees (a DSM minus a DTM), or change between two dates. The view keeps its own terrain for hillshade, contours and 3D.|Terenul vederii minus altă sursă de teren: înălțimea clădirilor și a copacilor (DSM minus DTM) sau schimbarea între două date. Vederea își păstrează terenul pentru hillshade, curbe de nivel și 3D."
    );
    {
        const d = settings.difference;
        Object.assign(d, { offset: 0, deadband: 0 });
        const labels = Object.fromEntries(Object.entries(syncSources()).map(([id, s]) => [id, s.label || id]));
        sourceSelects.push({
            input: select('source', 'Subtract (e.g. a DTM, or an earlier date)|Se scade (ex. un DTM sau o dată anterioară)', 'local', { local: 'Local XYZ', ...labels }),
            data: d,
            local: 'Local XYZ'
        });
        const formula = node(parent, 'p', null, 'vm-note');
        formula.setAttribute('role', 'status');
        onSync(() => {
            const catalog = window.terrainRasterSources();
            const terrain = catalog[settings.shade.source]?.label || settings.shade.source;
            const other = d.source === 'local' ? text('Local XYZ') : catalog[d.source]?.label || d.source;
            const same = d.source === settings.shade.source;
            formula.classList.toggle('is-warn', same);
            formula.textContent = same
                ? text('This is the elevation source itself: the difference would be 0 everywhere. Pick another source.|Aceasta este chiar sursa de elevație: diferența ar fi 0 peste tot. Alegeți altă sursă.')
                : '= ' + (d.reverse ? other : terrain) + ' − ' + (d.reverse ? terrain : other);
        });
        check('reverse', 'Invert (subtracted source − terrain)|Inversează (sursa scăzută − teren)', false);
        advancedBox();
        palette({
            ramp: 'classic/diverging-blue-transparent-red',
            own: /ndsm-heights|diverging-blue-transparent-red/,
            magnitude: 25,
            anchor: 'classic/ndsm-heights',
            symmetric: true,
            // The ramp itself is drawn over ±1; a height difference is read in metres.
            range: { label: 'Range (m)|Interval (m)', lo: -100, hi: 100, step: 1, log: true, initial: [-25, 25], sticky: true }
        });
        // Offset: typed, or measured (Σ) over the tiles on screen.
        const offsetLine = node(parent, 'div', null, 'vm-setting');
        node(offsetLine, 'span', 'Offset|Decalaj', 'vm-label');
        const sigma = node(offsetLine, 'button', null, 'vm-icon');
        sigma.type = 'button';
        sigma.innerHTML = ICON.sigma;
        const offsetInput = node(offsetLine, 'input');
        offsetInput.type = 'number';
        offsetInput.step = '0.1';
        offsetInput.dataset.param = 'offset';
        offsetInput.dataset.target = 'difference';
        say(offsetInput, 'Offset (m)|Decalaj (m)', 'aria-label');
        const offsetStatus = node(parent, 'p', null, 'vm-note');
        offsetStatus.setAttribute('role', 'status');
        const OFFSET_TIPS = {
            measure: 'Measure the constant between the two sources over the area on screen (interquartile mean) and set the offset so the difference centres on zero: for a datum or co-registration difference, or two dates of the same ground.|Măsoară constanta dintre cele două surse pe zona din ecran (media intercuartilică) și setează decalajul astfel încât diferența să fie centrată pe zero.',
            reset: 'Reset the offset to 0 m. Use this for a true nDSM: zero means bare earth, and the measured constant was the height of what stands on it.|Resetează decalajul la 0 m. Folosiți pentru un nDSM adevărat: zero înseamnă pământ gol.'
        };
        sigma.onclick = async () => {
            if (d.offset) {
                d.offset = 0;
                offsetStatus.textContent = '';
                changed('offset', d, 'difference', 'relief');
                return;
            }
            offsetStatus.textContent = text('Measuring…|Se măsoară…');
            let result = null;
            try {
                result = await window.terrainDifferenceOffset?.(
                    activeMap(),
                    settings.shade.source,
                    d.source,
                    d.reverse,
                    d.source === 'local' ? { files: files.relief, encoding: d.encoding } : null
                );
            } catch {
                result = null;
            }
            if (!result) offsetStatus.textContent = text('Both sources have to be readable here: pick a terrain source and wait for its tiles.|Ambele surse trebuie să poată fi citite aici: alegeți o sursă de teren și așteptați dalele.');
            else if (!result.ok) offsetStatus.textContent = text(`Not enough overlap on screen: only ${result.count} pixels had both sources. Move to where both have data and try again.|Suprapunere insuficientă: doar ${result.count} pixeli au avut ambele surse. Mutați-vă unde ambele au date.`);
            else {
                d.offset = Math.round(-result.mean * 10) / 10;
                offsetStatus.textContent = `${fmt(d.offset, 1)} m · ${result.count} px · z${result.z}`;
                changed('offset', d, 'difference', 'relief');
            }
        };
        offsetInput.onchange = () => {
            const v = Number(offsetInput.value);
            if (offsetInput.value === '' || !Number.isFinite(v)) {
                offsetInput.value = d.offset;
                return;
            }
            d.offset = Math.round(v * 10) / 10;
            offsetStatus.textContent = '';
            changed('offset', d, 'difference', 'relief');
        };
        onSync(() => {
            if (document.activeElement !== offsetInput) offsetInput.value = d.offset;
            const tipText = d.offset ? OFFSET_TIPS.reset : OFFSET_TIPS.measure;
            sigma.title = text(tipText);
            sigma.setAttribute('aria-label', text(tipText));
        });
        // Min. Change: differences smaller than this, either way, are not drawn.
        const DEADBAND_MAX = 15,
            FINE = 40;
        const deadbandFrom = (pos) => Math.round((pos <= FINE ? pos * 0.05 : 2 + (pos - FINE) * 0.25) * 100) / 100;
        const deadbandTo = (m) => Math.round((m <= 2 ? m / 0.05 : FINE + (m - 2) / 0.25) * 1e6) / 1e6;
        const deadLine = node(parent, 'div', null, 'vm-setting vm-slider');
        node(deadLine, 'span', 'Min. Change|Schimbare minimă', 'vm-label');
        tip(deadLine, "Differences smaller than this, either way, are not drawn: hide changes below the DEMs' own error (their noise floor). Up to 15 m, in finer steps under 2 m|Diferențele mai mici decât aceasta, în orice sens, nu se desenează: ascundeți schimbările sub eroarea propriilor DEM-uri. Până la 15 m, cu pași mai fini sub 2 m");
        const deadOut = node(deadLine, 'output');
        const deadInput = node(deadLine, 'input');
        deadInput.type = 'range';
        deadInput.min = 0;
        deadInput.max = FINE + (DEADBAND_MAX - 2) / 0.25;
        deadInput.step = 1;
        deadInput.dataset.param = 'deadband';
        deadInput.dataset.target = 'difference';
        const deadNumber = boundInput(
            deadLine,
            () => d.deadband,
            (v) => {
                if (v === undefined) return;
                d.deadband = v > 0 ? Math.min(DEADBAND_MAX, Math.round(v * 100) / 100) : 0;
                changed('deadband', d, 'difference', 'relief');
            },
            { label: 'Min. Change (m)|Schimbare minimă (m)', step: 0.05 }
        );
        deadLine.insertBefore(deadNumber, deadInput);
        deadInput.oninput = () => {
            deadOut.textContent = fmt(deadbandFrom(Number(deadInput.value))) + ' m';
        };
        deadInput.onchange = () => {
            d.deadband = deadbandFrom(Number(deadInput.value));
            changed('deadband', d, 'difference', 'relief');
        };
        onSync(() => {
            deadInput.value = deadbandTo(d.deadband || 0);
            deadOut.textContent = fmt(d.deadband || 0) + ' m';
        });
        // A local folder may hold the second surface.
        reliefFolder = folder('relief', 'DEM B · local XYZ (z/x/y.png)');
        select('encoding', 'Encoding B|Codificare B', 'default', { default: 'RGB · offset 32768', mapbox: 'Terrain-RGB' }, {
            show: () => d.source === 'local'
        });
    }
    group(
        'svf',
        'Sky View Factor|Factor de vizibilitate a cerului',
        false,
        'Fraction of the sky hemisphere visible from each point — low in enclosed pits/canyons, high on open summits/ridges.|Fracțiunea din emisfera cerului vizibilă din fiecare punct: mică în gropi și canioane închise, mare pe vârfuri și creste deschise.'
    );
    palette({
        ramp: 'classic/svf-default',
        own: /^classic\/svf-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Sky View Factor Range (%)|Interval SVF (%)', lo: 0, hi: 200, step: 1 }
    });
    precision();
    searchRadius('Search Radius (px)|Rază de căutare (px)', 8, 2, 32);
    group(
        'openness',
        'Openness|Deschidere',
        false,
        'Mean angular distance from zenith to the horizon across several directions — reads above flat (90°) on ridges/summits (Positive mode) or in valleys/pits (Negative mode).|Distanța unghiulară medie de la zenit la orizont pe mai multe direcții: peste 90° pe creste și vârfuri (modul pozitiv) sau în văi și gropi (modul negativ).'
    );
    segmented('negative', 'Mode|Mod', false, [
        [false, 'Positive|Pozitivă'],
        [true, 'Negative|Negativă']
    ]);
    {
        const note = node(parent, 'p', null, 'vm-note');
        onSync(() => (note.textContent = text(settings.openness.negative ? 'Highlights enclosed valleys/pits.|Evidențiază văile și gropile închise.' : 'Highlights exposed ridges/summits.|Evidențiază crestele și vârfurile expuse.')));
    }
    palette({
        ramp: 'classic/openness-default',
        own: /^classic\/openness-/,
        magnitude: 15,
        anchor: 'classic/slope-plantopo',
        symmetric: true,
        range: { label: 'Openness Range (°)|Interval deschidere (°)', lo: -100, hi: 100, step: 0.5 }
    });
    precision();
    searchRadius('Search Radius (px)|Rază de căutare (px)', 8, 2, 32);
    group(
        'dominance',
        'Local Dominance|Dominanță locală',
        false,
        'Mean downward view angle onto the surrounding terrain over a ring of distances (Hesse 2016) — high on mounds/ridges that look down on their surroundings, low in enclosed depressions. Complements Openness for isolating closed mounds and pits.|Unghiul mediu de privire în jos asupra terenului din jur, pe un inel de distanțe (Hesse 2016): mare pe movilă și creste care domină împrejurimile, mic în depresiuni închise.'
    );
    palette({
        ramp: 'classic/local-dominance-default',
        own: /^classic\/local-dominance-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Local Dominance Range (°)|Interval dominanță locală (°)', lo: -30, hi: 30, step: 0.5 }
    });
    {
        // Radius annulus: a two-thumb slider in octaves.
        const d = settings.dominance;
        Object.assign(d, { inner: 8, radius: 32 });
        const line = node(parent, 'div', null, 'vm-setting vm-slider');
        node(line, 'span', 'Radius Annulus|Inelul de raze', 'vm-label');
        const output = node(line, 'output');
        const track = node(line, 'div', null, 'vm-dual');
        const low = node(track, 'input', null, 'vm-dual-low');
        const high = node(track, 'input', null, 'vm-dual-high');
        for (const [input, name] of [
            [low, 'Inner radius (px)|Rază interioară (px)'],
            [high, 'Outer radius (px)|Rază exterioară (px)']
        ]) {
            input.type = 'range';
            input.min = 1;
            input.max = 6;
            input.step = 1;
            say(input, name, 'aria-label');
        }
        const paint = () => {
            const res = groundResolution();
            output.textContent = `${d.inner}–${d.radius} px ≈ ${meters(d.inner * res)}–${meters(d.radius * res)}`;
            low.value = Math.log2(d.inner);
            high.value = Math.log2(d.radius);
            track.style.setProperty('--lo', (Number(low.value) - 1) / 5);
            track.style.setProperty('--hi', (Number(high.value) - 1) / 5);
        };
        const fill = () => {
            track.style.setProperty('--lo', (Number(low.value) - 1) / 5);
            track.style.setProperty('--hi', (Number(high.value) - 1) / 5);
        };
        low.oninput = () => {
            if (Number(low.value) > Number(high.value)) low.value = high.value;
            fill();
        };
        high.oninput = () => {
            if (Number(high.value) < Number(low.value)) high.value = low.value;
            fill();
        };
        low.onchange = () => {
            d.inner = 2 ** Number(low.value);
            changed('inner', d, 'dominance', 'relief');
        };
        high.onchange = () => {
            d.radius = 2 ** Number(high.value);
            changed('radius', d, 'dominance', 'relief');
        };
        onSync(paint);
        number('observer', 'Observer height · m|Înălțimea observatorului · m', 1.6, { min: 0, max: 200 });
    }

    // ── Terrain Analysis ────────────────────────────────────────────────────
    // id, name, explanation, default magnitude, slider max, slider step, symmetric
    const CURVATURE = [
        ['profile', 'Profile (Flow Acceleration)|Profil (accelerarea curgerii)', 'Rate of slope change along the steepest-descent direction, affects flow acceleration.|Rata de schimbare a pantei pe direcția celei mai abrupte coborâri; influențează accelerarea curgerii.', 5, 20, 0.1, true],
        ['plan', 'Plan (Convergence/Divergence)|Plan (convergență/divergență)', 'Rate of aspect change across contours, affects flow convergence/divergence. Equivalent to the divergence of the normalized gradient field, div(∇z/|∇z|).|Rata de schimbare a orientării peste curbele de nivel; influențează convergența/divergența curgerii.', 20, 100, 0.5, true],
        ['combined', 'Mean/Combined|Medie/Combinată', "General curvature — mean curvature H = (κ₁+κ₂)/2 in the small-slope approximation (the discrete Laplacian, ∇²z) — surface bending that doesn't separate flow direction from contour direction.|Curbura generală — curbura medie H = (κ₁+κ₂)/2 în aproximația pantelor mici (laplacianul discret).", 1, 10, 0.1, true],
        ['gaussian', 'Gaussian Curvature (Det Hessian)|Curbură gaussiană (det Hessian)', 'Determinant of the Hessian (fxx·fyy − fxy²) — Gaussian curvature K = κ₁·κ₂, a blob/saddle detector: positive at bowl/dome-shaped extrema, negative at saddle points.|Determinantul hessianului — curbura gaussiană K = κ₁·κ₂: pozitivă la extreme de tip castron/dom, negativă în puncte șa.', 1, 4, 0.02, true],
        ['casorati', 'Casorati Curvature|Curbură Casorati', 'sqrt((κ₁²+κ₂²)/2) — how strongly curved the surface is, regardless of shape (dome, ridge, saddle, valley, or bowl all count equally). Always ≥ 0; complements Shape Index, which captures shape without magnitude.|sqrt((κ₁²+κ₂²)/2) — cât de puternic este curbată suprafața, indiferent de formă. Întotdeauna ≥ 0.', 5, 20, 0.1, false]
    ];
    const analysisGroup = (label) => {
        const f = fold(label, true);
        f.details.classList.add('vm-group');
        groupHost = f.body;
        return {
            details: f.details,
            end() {
                f.end();
                groupHost = null;
            }
        };
    };
    section('analysis');
    const surface = analysisGroup('Surface derivatives|Derivate de suprafață');
    group('slope', 'Slope|Pantă', true, 'Magnitude of the gradient.|Mărimea gradientului.');
    palette({
        ramp: 'classic/slope-plantopo',
        own: /^classic\/slope-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Slope Range (°)|Interval pantă (°)', lo: 0, hi: 90, step: 1 }
    });
    group('aspect', 'Aspect|Orientare', false, 'Direction of the gradient.|Direcția gradientului.');
    slider('shift', 'Aspect shift °|Decalaj orientare °', 0, 0, 360, 1, { suffix: '°' });
    palette({
        ramp: 'classic/aspect-compass',
        own: /^classic\/aspect-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Aspect Range (°)|Interval orientare (°)', lo: 0, hi: 360, step: 1 }
    });
    group(
        'curvature',
        'Curvature|Curbură',
        false,
        'Rate of slope change — Profile, Plan/Divergence, Mean/Combined, or Gaussian curvature (Det Hessian). Useful for ridge/valley mapping — try the Diverging or Monochrome color ramp below.|Rata de schimbare a pantei — profil, plan/divergență, medie/combinată sau curbură gaussiană. Utilă pentru cartarea crestelor și văilor.'
    );
    {
        const d = settings.curvature;
        const current = () => CURVATURE.find((c) => c[0] === d.type) || CURVATURE[2];
        // A different type lives on a different scale: start from its own range.
        const ownRange = () => {
            const c = current();
            d.symmetric = c[6];
            d.min = c[6] ? -c[3] : 0;
            d.max = c[3];
        };
        cycle(
            'type',
            'Type|Tip',
            'combined',
            CURVATURE.map(([id, name]) => [id, name]),
            { onChange: ownRange }
        );
        const note = node(parent, 'p', null, 'vm-note');
        onSync(() => (note.textContent = text(current()[2])));
        palette({
            ramp: 'classic/curvature-diverging',
            own: /^classic\/(curvature|transparent)-/,
            magnitude: 1,
            anchor: 'classic/slope-plantopo',
            symmetric: true,
            onRamp: ownRange,
            range: {
                label: 'Curvature Range|Interval curbură',
                lo: () => (d.symmetric || current()[6] ? -current()[4] : 0),
                hi: () => current()[4],
                step: () => current()[5]
            }
        });
        ownRange();
    }
    surface.end();
    const neighborhood = analysisGroup('Neighborhood statistics|Statistici de vecinătate');
    group('tpi', 'Topographic Position|Poziție topografică', false, 'Elevation relative to neighborhood mean.|Altitudinea față de media vecinătății.');
    palette({
        ramp: 'classic/tpi-diverging',
        own: /^classic\/tpi-/,
        magnitude: 20,
        anchor: 'classic/slope-plantopo',
        symmetric: true,
        range: { label: 'TPI Range (m)|Interval TPI (m)', lo: -50, hi: 50, step: 1 }
    });
    group('tri', 'Terrain Ruggedness|Rugozitate topografică (TRI)', false, 'TRI (Terrain Ruggedness Index): mean elevation difference to neighbors.|TRI: diferența medie de altitudine față de vecini.');
    palette({
        ramp: 'classic/tri-default',
        own: /^classic\/tri-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Terrain Ruggedness Range (m)|Interval TRI (m)', lo: 0, hi: 250, step: 1 }
    });
    group('roughness', 'Roughness|Rugozitate', false, 'Max − min elevation in a neighborhood.|Altitudinea maximă minus minimă într-o vecinătate.');
    palette({
        ramp: 'classic/roughness-default',
        own: /^classic\/roughness-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Roughness Range (m)|Interval rugozitate (m)', lo: 0, hi: 250, step: 1 }
    });
    group(
        'shape',
        'Shape Index|Indice de formă',
        false,
        "Koenderink & van Doorn's scale-free local shape descriptor, from the same principal curvatures as Casorati Curvature: +1 dome/peak, +0.5 ridge, 0 saddle, −0.5 valley, −1 pit/bowl.|Descriptor local de formă fără scară: +1 dom/vârf, +0.5 creastă, 0 șa, −0.5 vale, −1 groapă."
    );
    palette({
        ramp: 'custom',
        stops: DEFAULT_SHAPE_STOPS,
        own: /diverging-blue-white-red/,
        discrete: true,
        anchor: 'classic/slope-plantopo',
        symmetric: true,
        range: { label: 'Shape Index Range|Interval indice de formă', lo: -1, hi: 1, step: 0.05 }
    });
    neighborhood.end();
    const principal = analysisGroup('Principal Components|Componente principale');
    group(
        'blobness',
        'Blobness',
        false,
        'Structure-tensor (2D PCA of the local gradient field) measure — det/trace, conflating shape with steepness: high at peaks/pits/saddles, low on a uniform slope or straight ridge.|Măsură pe tensorul de structură (PCA 2D al câmpului local de gradient): mare la vârfuri, gropi și șei, mică pe o pantă uniformă.'
    );
    palette({
        ramp: 'classic/blobness-default',
        own: /^classic\/blobness-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Blobness Range|Interval blobness', lo: 0, hi: 10, step: 0.1 }
    });
    group(
        'ratio',
        'Eigenvalue Ratio|Raportul valorilor proprii',
        false,
        'λmin/λmax of the same structure tensor as Blobness — shape only, independent of steepness: 0 = coherent edge (slope, ridge, or valley), 100 = isotropic blob (peak/pit/saddle).|λmin/λmax al aceluiași tensor de structură — doar forma: 0 = margine coerentă, 100 = pată izotropă.'
    );
    palette({
        ramp: 'classic/eigen-ratio-default',
        own: /^classic\/eigen-ratio-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Eigenvalue Ratio Range (%)|Interval raport valori proprii (%)', lo: 0, hi: 100, step: 1 }
    });
    group(
        'orientation',
        'Dominant Orientation|Orientare dominantă',
        false,
        "Axis (0-180°) of the structure tensor's dominant eigenvector — which way a linear feature (ridge, valley, fault line) runs. Most meaningful where Eigenvalue Ratio is low; closer to noise where it's high.|Axa (0–180°) a vectorului propriu dominant: direcția în care merge o trăsătură liniară (creastă, vale, falie)."
    );
    palette({
        ramp: 'classic/orientation-default',
        own: /^classic\/orientation-/,
        anchor: 'classic/slope-plantopo',
        symmetric: false,
        range: { label: 'Dominant Orientation Range (°)|Interval orientare dominantă (°)', lo: 0, hi: 180, step: 1 }
    });
    principal.end();

    // ── Lighting Effects ────────────────────────────────────────────────────
    const MATERIALS = [
        ['normal_sphere', 'Normal Sphere'],
        ['duotone_sphere', 'Duotone NW/NE Sphere'],
        ['basic_1', 'Basic 1'],
        ['basic_2', 'Basic 2'],
        ['basic_dark', 'Basic Dark'],
        ['basic_side', 'Basic Side-Lit'],
        ['ceramic_dark', 'Ceramic Dark'],
        ['ceramic_lightbulb', 'Ceramic Lightbulb'],
        ['clay_brown', 'Clay Brown'],
        ['clay_muddy', 'Clay Muddy'],
        ['clay_studio', 'Clay Studio'],
        ['jade', 'Jade'],
        ['metal_anisotropic', 'Metal Anisotropic'],
        ['metal_carpaint', 'Metal Carpaint'],
        ['metal_lead', 'Metal Lead'],
        ['metal_shiny', 'Metal Shiny'],
        ['pearl', 'Pearl'],
        ['resin', 'Resin'],
        ['skin', 'Skin'],
        ['toon', 'Toon']
    ];
    section('lighting');
    group(
        'phong',
        'Phong',
        true,
        'Ambient+diffuse+specular shading against the raster basemap as albedo, with a movable light — a physically-flavored alternative to a matcap material.|Umbre ambientale, difuze și speculare față de harta de bază ca albedo, cu o lumină mobilă.'
    );
    {
        const p = settings.phong;
        Object.assign(p, { count: 1, color: '#ffffff', color2: '#4a90d9', color3: '#b8692e', azimuth2: 45, altitude2: 35, azimuth3: 135, altitude3: 35 });
        const intensities = fold('Intensities|Intensități', true);
        slider('albedo', 'Albedo (Raster Basemap Opacity)|Albedo (opacitatea hărții de bază)', 100, 0, 100, 5, {
            suffix: '%',
            commit: (v) => {
                rows.base.range.value = v;
                refresh('base', 'opacity', 'base');
            }
        });
        slider('diffuse', 'Diffuse Strength|Intensitatea difuziei', 0.8, 0, 1, 0.05, { decimals: 2 });
        slider('specular', 'Specular Strength|Intensitatea reflexiei', 0.2, 0, 1, 0.05, { decimals: 2 });
        slider('rim', 'Fresnel Rim|Contur Fresnel', 0, 0, 1, 0.05, { decimals: 2 });
        slider('falloff', 'Rim Falloff|Atenuarea conturului', 3, 1, 16, 0.5, { decimals: 1, show: () => p.rim > 0 });
        slider('ambient', 'Ambient|Ambiental', 0.35, 0, 1, 0.05, { decimals: 2 });
        slider('gloss', 'Gloss|Luciu', 32, 1, 100, 1);
        slider('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1, { decimals: 1 });
        check('dark', 'Dark rim|Contur întunecat', false);
        check(
            'live',
            'Live · multiply + highlights|Live · multiplicare + reflexii',
            true,
            'On the flat map: two blended canvases (darkening and highlights kept apart, like the 3D view) and all three lights. Off: one plain shaded canvas.|Pe harta plată: două pânze combinate (întunecarea și reflexiile separate, ca în 3D) și toate cele trei lumini. Oprit: o singură pânză umbrită.'
        );
        intensities.end();
        segmented('camera', 'Light Anchor|Ancora luminii', true, [
            [false, 'Absolute', "Light stays fixed to compass directions as you rotate the map — matches maplibre's own hillshade illumination direction.|Lumina rămâne fixă față de punctele cardinale când rotiți harta."],
            [true, 'Camera', 'Light stays fixed relative to the camera — it appears to follow you as you rotate the map, like a headlamp.|Lumina rămâne fixă față de cameră, ca o lanternă de cap.']
        ]);
        const lightFold = fold('Light Direction|Direcția luminii', true);
        lightControl({
            camera: () => !!p.camera,
            lights: () => threeD() || !!p.live,
            pillColor: () => ((p.count || 1) > 1 && p.color && !/^#f{6}$/i.test(p.color) ? p.color : '')
        });
        lightFold.end();
    }
    group(
        'matcap',
        'Matcap',
        false,
        'Shades the terrain surface from a material-capture image (like a 3D sculpting tool) instead of a directional light.|Umbrește suprafața terenului cu o imagine de material, în loc de o lumină direcțională.'
    );
    {
        /* The material sphere beside its name — in the closed picker and
           in every row, like the reference's material select. The images
           are the ones the engines draw from (js/terrain-tiles.js). */
        const m = settings.matcap,
            modeKey = mode;
        m.material = 'clay_studio';
        const line = node(parent, 'div', null, 'vm-setting');
        node(line, 'span', 'Material', 'vm-label');
        const row = node(line, 'div', null, 'vm-ramp-pick');
        const picker = previewPicker(row, {
            name: 'Material',
            param: 'material',
            target: 'matcap',
            items: () => MATERIALS,
            preview: (id) => {
                const img = document.createElement('img');
                img.className = 'vm-matcap-thumb';
                img.alt = '';
                img.loading = 'lazy';
                img.decoding = 'async';
                img.src =
                    'images/terrain/' +
                    ({ normal_sphere: 'matcap-normal-sphere.png', duotone_sphere: 'matcap-duotone-sphere.png' }[id] ||
                        id + '.jpg');
                return img;
            },
            current: () => m.material,
            pick: (id) => {
                m.material = id;
                changed('material', m, 'matcap', modeKey);
            }
        });
        picker.build(MATERIALS);
        for (const [d, icon, name] of [
            [-1, ICON.prev, 'Previous|Anterioara'],
            [1, ICON.next, 'Next|Următoarea']
        ]) {
            const button = node(row, 'button', null, 'vm-step');
            button.type = 'button';
            button.innerHTML = icon;
            named(button, name);
            button.onclick = () => {
                const i = MATERIALS.findIndex(([v]) => v === m.material);
                m.material = MATERIALS[(i + d + MATERIALS.length) % MATERIALS.length][0];
                changed('material', m, 'matcap', modeKey);
                picker.sync();
            };
        }
        fields.push({ input: picker.trigger, line, data: m, id: 'material' });
        onSync(() => picker.sync());
    }
    slider('azimuth', 'Sphere Rotation|Rotația sferei', 0, 0, 360, 1, { suffix: '°' });
    segmented('camera', 'Light Anchor|Ancora luminii', true, [
        [false, 'Absolute', 'Material pinned to compass directions — an east-facing slope always samples the same spot on the sphere, whatever the camera does.|Materialul este fixat pe punctele cardinale, oricare ar fi camera.'],
        [true, 'Camera', "Classic matcap: the material follows the camera's real pitch and bearing, like a sphere held up to the current view.|Matcap clasic: materialul urmărește înclinarea și orientarea camerei."]
    ]);
    slider('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1, { decimals: 1 });
    group(
        'shadow',
        'Terrain (+ buildings if DSM)|Teren (+ clădiri dacă este DSM)',
        false,
        "Cast shadows of the elevation source: the bare ground with a terrain model (DTM, e.g. World hillshade), buildings and trees too with a surface model (DSM). Darkens a pixel wherever the ground between it and the sun rises above the sun's own angle in the sky. Live (GPU) marches every pixel's ray over the view, in the 3D view; Tiles (CPU) computes them per tile within the Search Radius (256 px by default). Shares Phong/Hillshade's light direction. On real relief most slopes are under 30°, so long shadows need a low sun: the outer rim of the pad.|Umbrele aruncate de sursa de elevație. Live (GPU) calculează în 3D; dalele (CPU) calculează pe fiecare dală în raza de căutare. Aceeași direcție a luminii ca la Phong și hillshade."
    );
    {
        const s = settings.shadow;
        const tiles = () => !threeD() || s.renderer === 'tiles';
        segmented(
            'renderer',
            'Renderer|Motor de randare',
            'live',
            [
                ['live', 'Live (GPU)', 'Rays marched per pixel on the GPU over the view: the sun moves in real time, no radius. Runs in the 3D view.|Raze calculate pe GPU în 3D: soarele se mișcă în timp real, fără rază de căutare.'],
                ['tiles', 'Tiles (CPU)', 'Computed per tile on the CPU within the Search Radius: the flat map always uses these.|Calculate pe fiecare dală, în raza de căutare; harta plată folosește întotdeauna această variantă.']
            ],
            {
                current: () => (threeD() ? s.renderer : 'tiles'),
                disabled: (v) => v === 'live' && !threeD()
            }
        );
        segmented(
            'soft',
            'Edge|Margine',
            true,
            [
                [true, 'Soft|Difuză', "Penumbra from the sun's 0.53° disc: the share of the disc above the horizon, so an edge widens with its distance from the ridge casting it.|Penumbră de la discul solar de 0,53°: marginea se lărgește cu distanța față de creasta care o aruncă."],
                [false, 'Hard|Dură', "In or out of shadow at the sun's centre, as the tiles and exports.|În umbră sau nu, la centrul soarelui."]
            ],
            { show: () => threeD() && s.renderer === 'live' }
        );
        slider('radius', 'Search Radius (px)|Rază de căutare (px)', 256, 2, 256, 1, { show: tiles });
        slider('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1, { decimals: 1, show: tiles });
        color('color', 'Shadow Color|Culoarea umbrei', '#000000');
    }
    group(
        'buildings',
        'Buildings (Vector shadows)|Clădiri (umbre vectoriale)',
        false,
        "Shadows cast by buildings, from the footprints and heights of a vector source: OpenStreetMap through OpenFreeMap by default (OSM height or levels), or a GeoJSON file of your own with a height field. Drawn on flat ground at each building's foot, from zoom 13. Draped over 3D terrain but not bent by it. Same light as terrain shadows.|Umbrele clădirilor, din amprentele și înălțimile unei surse vectoriale: OpenStreetMap prin OpenFreeMap sau un fișier GeoJSON propriu. Desenate pe teren plat, de la zoom 13.",
        { always: true }
    );
    {
        const b = settings.buildings;
        // Vector shadows keep their own tint; the colour above is the terrain's.
        b.color = '#24202b';
        select(
            'source',
            'Buildings from|Clădiri din',
            'osm',
            { osm: 'OpenStreetMap (OpenFreeMap)', local: 'GeoJSON' },
            { tip: 'The vector source the footprints and heights are read from. The overlay itself need not be on.|Sursa vectorială din care se citesc amprentele și înălțimile.' }
        );
        node(parent, 'small', 'OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors · ODbL', 'vm-credit');
        footprints = node(parent, 'div', null, 'vm-folder');
        node(footprints, 'span', 'Buildings · GeoJSON (WGS84)|Clădiri · GeoJSON (WGS84)');
        const input = node(footprints, 'input');
        input.type = 'file';
        input.accept = '.geojson,.json';
        const result = node(footprints, 'small');
        input.onchange = async () => {
            const file = input.files[0];
            if (!file) return;
            try {
                if (file.size > 10000000) throw Error();
                const features = JSON.parse(await file.text()).features;
                const shapes = [];
                for (const { geometry, properties } of features) {
                    const polygons =
                        geometry?.type === 'MultiPolygon'
                            ? geometry.coordinates
                            : geometry?.type === 'Polygon'
                              ? [geometry.coordinates]
                              : [];
                    for (const rings of polygons) {
                        const points = rings[0];
                        if (
                            !points ||
                            points.length < 3 ||
                            !points.every(
                                ([x, y]) =>
                                    Number.isFinite(x) &&
                                    Number.isFinite(y) &&
                                    Math.abs(x) <= 180 &&
                                    Math.abs(y) <= 85.05
                            )
                        )
                            continue;
                        const height = parseFloat(properties?.height) || 3 * Number(properties?.['building:levels']);
                        shapes.push({ height: height > 0 && height < 2000 ? height : null, points });
                    }
                }
                if (!shapes.length) throw Error();
                files.lighting = shapes;
                result.textContent = shapes.length + ' ' + text('buildings|clădiri');
                settings.buildings.source = 'local';
                settings.buildings.enabled = true;
                update();
                refresh('lighting');
            } catch {
                result.textContent = text('Invalid GeoJSON or over 10 MB|GeoJSON invalid sau peste 10 MB');
            }
        };
        number('height', 'Default height · m|Înălțime implicită · m', 9, { min: 1, max: 1000, show: () => b.source !== 'osm' });
    }
    {
        parent = panels.lighting;
        const shared = fold('Light Direction (shared with Phong/Hillshade)|Direcția luminii (comună cu Phong/Hillshade)', false);
        lightControl({});
        shared.end();
        vis(shared.details, () => (settings.shadow.enabled || settings.buildings.enabled) && advanced.lighting);
    }

    // ── Background ──────────────────────────────────────────────────────────
    section('background');
    {
        const b = settings.background;
        vis(
            node(parent, 'p', 'Sky, horizon and fog show in 3D view only, with the map tilted.|Cerul, orizontul și ceața apar doar în 3D, cu harta înclinată.', 'vm-note'),
            () => !threeD()
        );
        check('match', 'Match Theme Colors|Potrivește culorile temei', true, "Use DetectLab's own sky, horizon and fog colours; only the fog blend stays adjustable.|Folosește culorile proprii ale DetectLab pentru cer, orizont și ceață; doar amestecul ceții rămâne reglabil.");
        const own = () => !b.match;
        // DetectLab's own fog-ground-blend (js/layer-registry.js) is 0.12.
        slider('fogBlend', 'Fog Blend|Amestecul ceții', 12, 0, 100, 1, { suffix: '%', show: () => b.match });
        color('sky', 'Sky Color|Culoarea cerului', '#80ccff', { show: own });
        slider('skyBlend', 'Sky Color Blend|Amestecul culorii cerului', 50, 0, 100, 1, { suffix: '%', show: own });
        color('horizon', 'Horizon Color|Culoarea orizontului', '#ccddff', { show: own });
        slider('horizonBlend', 'Horizon Color Blend|Amestecul culorii orizontului', 50, 0, 100, 1, { suffix: '%', show: own });
        color('fog', 'Fog Color|Culoarea ceții', '#fcf0dd', { show: own });
        slider('fogBlend', 'Fog Color Blend|Amestecul culorii ceții', 12, 0, 100, 1, { suffix: '%', show: own });
        check('layer', 'Map Background Layer|Stratul de fundal al hărții', true, 'Toggle off if layers have display issues|Dezactivați dacă straturile au probleme de afișare');
    }

    // ── state ───────────────────────────────────────────────────────────────
    function update() {
        syncSources();
        // One light for hillshade, Phong and both kinds of shadow.
        for (const k of ['shade', 'phong', 'shadow', 'buildings']) {
            settings[k].azimuth = light.azimuth;
            settings[k].altitude = light.altitude;
        }
        for (const sync of syncers) sync();
        for (const f of fields) {
            const v = f.data[f.id];
            if (f.input.type === 'checkbox') f.input.checked = !!v;
            else if (f.input !== editing && f.input.value !== String(v ?? '')) f.input.value = v ?? '';
            if (f.output) f.output.textContent = f.show(v);
        }
        footprints.hidden = settings.buildings.source !== 'local';
        reliefFolder.hidden = settings.difference.source !== 'local';
        credit.textContent =
            (settings.shade.lidar && window.DLLidarHillshade?.layer(settings.shade.lidar)?.attribution) ||
            syncSources()[settings.shade.source]?.attribution ||
            '';
        settings.phong.albedo = Number(rows.base.range.value);
    }
    function translate() {
        for (const [el, name, attr] of captions) {
            if (attr) el.setAttribute(attr, words(name));
            else el.textContent = words(name);
        }
        // The texts a sync writes (formulas, notes) follow the language too.
        update();
    }
    /** What the worker draws: the resolved ramp of every layer that has one. */
    function resolveRamps(snapshot) {
        for (const p of Object.values(snapshot)) {
            if (!p || typeof p !== 'object' || !('ramp' in p)) continue;
            const ramp = rampOf(p);
            p.rampStops = ramp.stops;
            p.rampDiscrete = ramp.discrete;
            p.rampLo = ramp.lo;
            p.rampHi = ramp.hi;
        }
        return snapshot;
    }
    update();
    /* The defaults the Reset buttons go back to: the settings as built,
       section by section, sub-groups included (captured after the first
       update(), so the shared light's copies are in them). */
    for (const id of RESET_GROUPS) {
        if (!settings[id]) continue;
        const subs = {};
        for (const sub of groups[id] || []) if (settings[sub]) subs[sub] = JSON.parse(JSON.stringify(settings[sub]));
        groupDefaults[id] = { main: JSON.parse(JSON.stringify(settings[id])), subs };
    }
    return {
        settings,
        groups,
        files,
        update,
        translate,
        light,
        /* The tools (Sun Shadow Calculator, Animation) drive the same light
         * the pad above drives, and follow it when it is turned elsewhere. */
        setLight,
        sunToLight,
        /* The light as it stands (azimuth / altitude written by hand, the way
         * a keyframe flight interpolates it), applied without back-solving. */
        applyLight,
        onSync,
        resolveRamps,
        setAdvanced(id, value) {
            advanced[id] = value;
            update();
        }
    };
};
