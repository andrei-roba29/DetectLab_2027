/* ==========================================================================
 * DetectLab Tools — the Sun Shadow Calculator fold of the terrain sheet.
 *
 * Forward: set the light (pad or date/time), click to place an object — the
 * shadow it would cast is computed and drawn. Reverse: click the object's
 * base, then its real shadow tip as seen in the imagery — the light direction
 * (and the closest matching day/time) is back-solved from the two points and
 * the object's height, and written into the app's shared light.
 *
 * The maths is js/tools-solar.js; the pins and the line are js/tools-map.js.
 * The light is the one DetectLab's Options → Light Direction drives
 * (window.DetectLabVisualization.light), so the hillshade and the shadows
 * follow what this tool sets, and the other way round.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/sun-shadow-calculator-section.tsx (with
 * light-direction-control.tsx and XYPad.tsx).
 * ========================================================================== */
window.initToolsSunShadow = function (section, ctx) {
    'use strict';
    const UI = window.DetectLabToolsUI;
    const Solar = window.DetectLabToolsSolar;
    const M = window.DetectLabToolsMap;
    const S = window.DetectLabToolsStore;
    if (!UI || !Solar || !M) return { sync() {}, translate() {}, setActive() {}, onMapClick() {}, onView() {}, state: {} };
    const NS = 'http://www.w3.org/2000/svg';
    const { t, fmt } = UI.texts({
        title: ['Sun Shadow Calculator', 'Calculator de umbre solare'],
        pick: ['Pick point on click', 'Alege punctul cu un clic'],
        mode: ['Mode', 'Mod'],
        forward: ['Forward', 'Direct'], reverse: ['Reverse', 'Invers'],
        tipForward: [
            'Set the light (pad or date/time), click to place an object — the shadow it would cast is computed and drawn.',
            'Setați lumina (pad sau dată/oră), faceți clic pentru a plasa un obiect — umbra pe care ar arunca-o este calculată și desenată.'
        ],
        tipReverse: [
            "Click the object's base, then its real shadow tip as seen in the imagery — the light direction (and closest matching day/time) is back-solved from the two points and the object height.",
            'Faceți clic pe baza obiectului, apoi pe vârful umbrei sale reale din imagine — direcția luminii (și cea mai apropiată zi/oră) este dedusă din cele două puncte și înălțimea obiectului.'
        ],
        forwardHint: [
            'Click the map to place an object and measure the shadow it casts at the current sun position.',
            'Faceți clic pe hartă pentru a plasa un obiect și a măsura umbra pe care o aruncă la poziția curentă a soarelui.'
        ],
        forwardNote: [
            "The precise capture date of the imagery matters a lot here — it directly sets the sun's elevation, which the shadow length is very sensitive to. Also pick the point as the object's ground projection — where its base meets the flat, horizontal ground — since that's the point the drawn line connects to the shadow's tip; it doesn't account for real terrain slope.",
            'Data exactă a capturii imaginii contează foarte mult aici — ea stabilește direct înălțimea soarelui, de care lungimea umbrei depinde foarte mult. Alegeți și punctul ca proiecție pe sol a obiectului — locul unde baza sa întâlnește terenul plan, orizontal — deoarece acolo se conectează linia desenată cu vârful umbrei; nu ține cont de panta reală a terenului.'
        ],
        reverseHint: [
            "Click the object's ground-projected base, then the real shadow tip visible in the imagery — the light direction those two points + the object's height imply is back-solved into a closest-matching day/time below (there are generically two candidate days per year; whichever is nearer the day already set is picked). Assumes flat ground between the two points, same as Forward mode.",
            'Faceți clic pe baza proiectată pe sol a obiectului, apoi pe vârful umbrei reale vizibil în imagine — direcția luminii pe care o implică cele două puncte și înălțimea obiectului este dedusă în cea mai apropiată zi/oră mai jos (în general există două zile candidate pe an; se alege cea mai apropiată de ziua deja setată). Presupune teren plan între cele două puncte, ca în modul Direct.'
        ],
        light: ['Light direction', 'Direcția luminii'],
        free: ['Free', 'Liber'], datetime: ['Datetime', 'Dată și oră'],
        date: ['Date', 'Dată'], time: ['Time', 'Ora'], clock: ['Clock', 'Ceas'],
        local: ['Local', 'Local'], utc: ['UTC', 'UTC'],
        height: ['Object height', 'Înălțimea obiectului'],
        color: ['Color', 'Culoare'], width: ['Width', 'Lățime'],
        point: ['Point', 'Punct'], base: ['Base', 'Bază'], tip: ['Shadow tip', 'Vârful umbrei'],
        clickMap: ['click the map', 'faceți clic pe hartă'],
        clickTip: ["click the shadow's tip", 'faceți clic pe vârful umbrei'],
        length: ['Shadow length', 'Lungimea umbrei'],
        below: ['Sun below horizon', 'Soarele este sub orizont'],
        veryLong: ['Very long (sun near horizon)', 'Foarte lungă (soarele aproape de orizont)'],
        direction: ['Light direction', 'Direcția luminii'],
        match: ['Closest match', 'Cea mai apropiată potrivire'],
        solar: ['solar', 'solar'],
        same: ['Base and shadow tip are (almost) the same point — click a real shadow tip.', 'Baza și vârful umbrei sunt (aproape) același punct — faceți clic pe un vârf real de umbră.'],
        needHeight: ['Set the object height to solve the light direction.', 'Setați înălțimea obiectului pentru a deduce direcția luminii.'],
        impossible: ['The sun never reaches this direction at this latitude: the match is the closest it gets.', 'Soarele nu ajunge niciodată în această direcție la această latitudine: potrivirea este cea mai apropiată.'],
        clearPoint: ['Clear point', 'Șterge punctul'], clearPoints: ['Clear points', 'Șterge punctele'],
        none: ['No point picked yet.', 'Niciun punct ales încă.'],
        padAria: ['Light direction: azimuth and altitude', 'Direcția luminii: azimut și altitudine'],
        padTitle: ['Drag, or scroll to turn the light · Shift+scroll raises or lowers it', 'Trageți sau rotiți roata pentru a întoarce lumina · Shift+roată o ridică sau o coboară']
    });

    const BASE_COLOR = '#f59e0b';
    const TIP_COLOR = '#3b82f6';
    /* Past this the sun is grazing the horizon: the shadow is technically
     * endless, so it is said rather than drawn across the whole map. */
    const MAX_DRAWABLE_SHADOW_M = 50000;
    const prefs = {
        get(key, fallback) { return S ? S.prefs.get('sun.' + key, fallback) : fallback; },
        set(key, value) { if (S) S.prefs.set('sun.' + key, value); }
    };
    const state = {
        active: false,
        mode: prefs.get('mode', 'forward') === 'reverse' ? 'reverse' : 'forward',
        base: null,
        tip: null,
        height: Math.max(0, Number(prefs.get('height', 10)) || 0),
        color: /^#[0-9a-f]{6}$/i.test(prefs.get('color', '#ffffff')) ? prefs.get('color', '#ffffff') : '#ffffff',
        width: Math.max(1, Math.min(10, Math.round(Number(prefs.get('width', 3)) || 3)))
    };
    let lastApplied = '';
    let padSeq = 0;

    const viz = () => window.DetectLabVisualization || null;
    const light = () => {
        const v = viz();
        return v && v.light ? v.light : { azimuth: 315, altitude: 45, mode: 'free', day: 172, hour: 12, clock: 'local' };
    };
    const center = () => M.center() || { lat: 0, lng: 0 };
    const find = (selector) => section.querySelector(selector);

    section.innerHTML = `
        <summary><span data-tl="title"></span></summary>
        <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="active"><i></i><span data-tl="pick"></span></label></div>
        <div class="tl-body" data-body hidden>
            <div class="tl-setting"><span class="tl-label" data-tl="mode"></span>
                <div class="tl-seg" role="group" data-tl-aria="mode">
                    <button type="button" data-mode="forward" data-tl="forward"></button>
                    <button type="button" data-mode="reverse" data-tl="reverse"></button>
                </div></div>
            <p class="tl-hint" data-hint></p>
            <details class="tl-sub" open><summary data-tl="light"></summary>
                <div class="tl-sub-body">
                    <div class="tl-setting"><span class="tl-label" data-tl="mode"></span>
                        <div class="tl-seg" role="group" data-tl-aria="mode">
                            <button type="button" data-light="free" data-tl="free"></button>
                            <button type="button" data-light="datetime" data-tl="datetime"></button>
                        </div></div>
                    <div class="tl-setting" data-datetime><span class="tl-label" data-tl="date"></span><output data-out="day"></output>
                        <input type="range" min="1" max="365" step="1" data-action="day" data-tl-title="date"></div>
                    <div class="tl-setting" data-datetime><span class="tl-label" data-tl="time"></span><output data-out="hour"></output>
                        <input type="range" min="0" max="24" step="0.016666666666666666" data-action="hour" data-tl-title="time"></div>
                    <div class="tl-setting" data-datetime><span class="tl-label" data-tl="clock"></span>
                        <div class="tl-seg" role="group" data-tl-aria="clock">
                            <button type="button" data-clock="local" data-tl="local"></button>
                            <button type="button" data-clock="utc" data-tl="utc"></button>
                        </div></div>
                    <div class="tl-pad" tabindex="0" role="slider"></div>
                </div>
            </details>
            <div class="tl-setting"><span class="tl-label" data-tl="height"></span>
                <input type="number" min="0" step="1" data-action="height" data-tl-aria="height"><span class="tl-unit">m</span></div>
            <div class="tl-setting"><span class="tl-label" data-tl="color"></span>
                <input type="color" class="tl-swatch" data-action="color" data-tl-title="color"></div>
            <div class="tl-setting"><span class="tl-label" data-tl="width"></span><output data-out="width"></output>
                <input type="range" min="1" max="10" step="1" data-action="width" data-tl-title="width"></div>
            <div class="tl-result"></div>
        </div>`;

    /* ── the pad: the light on a dome seen from above ───────────────────── */

    const R = 100;
    const rad = Math.PI / 180;
    const project = (azimuth, elevation) => {
        const a = (90 - azimuth) * rad;
        const r = R * Math.cos(elevation * rad);
        return [r * Math.cos(a), -r * Math.sin(a)];
    };
    const padHost = find('.tl-pad');
    const hatchId = 'tl-sun-hatch-' + ++padSeq;
    padHost.innerHTML = `<svg viewBox="-112 -112 224 224" aria-hidden="true">
        <defs><pattern id="${hatchId}" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse"><line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" stroke-opacity=".35"/></pattern></defs>
        <circle class="tl-pad-ring" r="${R}"/><path class="tl-pad-hatch" fill="url(#${hatchId})" fill-rule="evenodd"/><path class="tl-pad-lens"/>
        <g class="tl-pad-labels"><text x="0" y="${-R - 6}" text-anchor="middle" dominant-baseline="middle">N</text><text x="${R + 6}" y="0" text-anchor="middle" dominant-baseline="middle">E</text><text x="0" y="${R + 6}" text-anchor="middle" dominant-baseline="middle">S</text><text x="${-R - 6}" y="0" text-anchor="middle" dominant-baseline="middle">W</text></g>
        <line class="tl-pad-ray"/><circle class="tl-pad-pill" r="8"/></svg>`;
    const padHatch = padHost.querySelector('.tl-pad-hatch');
    const padLens = padHost.querySelector('.tl-pad-lens');
    const padRay = padHost.querySelector('.tl-pad-ray');
    const padPill = padHost.querySelector('.tl-pad-pill');
    const envelopes = new Map();
    function envelope(lat) {
        const key = Math.round(lat * 10);
        if (!envelopes.has(key)) envelopes.set(key, Solar.yearlySunEnvelope(lat));
        return envelopes.get(key);
    }
    function drawPad() {
        const l = light();
        const c = center();
        const [x, y] = project(l.azimuth, l.altitude);
        const datetime = l.mode === 'datetime';
        let path = '';
        if (datetime) {
            const env = envelope(c.lat);
            const points = (list) => list.map((p) => project(p.azimuth, p.elevation).map((v) => v.toFixed(1)).join(' '));
            path = env.upper.length ? `M ${points(env.upper).join(' L ')} L ${points([...env.lower].reverse()).join(' L ')} Z` : '';
        }
        padHatch.setAttribute('d', datetime ? `M ${R} 0 A ${R} ${R} 0 1 0 ${-R} 0 A ${R} ${R} 0 1 0 ${R} 0 Z ${path}` : '');
        padLens.setAttribute('d', path);
        padRay.setAttribute('x2', x.toFixed(1));
        padRay.setAttribute('y2', y.toFixed(1));
        padPill.setAttribute('cx', x.toFixed(1));
        padPill.setAttribute('cy', y.toFixed(1));
        padPill.setAttribute('class', 'tl-pad-pill' + (datetime && !Solar.isSunPositionReachable(c.lat, l.azimuth, l.altitude, 2) ? ' is-unreachable' : ''));
        padHost.setAttribute('aria-valuetext', l.azimuth.toFixed(1) + '° · ' + l.altitude.toFixed(1) + '°');
    }
    /** The light, at a minute's precision in Datetime: the shadow length is
     *  very sensitive to the sun's elevation, a quarter of an hour is coarse. */
    function commitLight(azimuth, altitude, live) {
        const v = viz();
        if (!v) return;
        const l = light();
        if (l.mode === 'datetime' && typeof v.sunToLight === 'function') {
            const c = center();
            // The exact day, not the calendar one: a dragged direction stays
            // where it was put (a rounded day moves the sun by up to 0.11°).
            const inverse = Solar.inverseSunPosition(c.lat, azimuth, altitude, l.day);
            l.day = inverse.dayOfYearExact;
            l.hour = Math.round(Solar.clockHourFromSolar(c.lat, c.lng, inverse.dayOfYear, inverse.hourLocalSolar, l.clock) * 60) / 60;
            v.sunToLight(live);
        } else if (typeof v.setLight === 'function') {
            v.setLight(azimuth, altitude, live);
        } else {
            l.azimuth = azimuth;
            l.altitude = altitude;
            if (typeof v.update === 'function') v.update();
        }
    }
    function fromPad(event) {
        const box = padHost.getBoundingClientRect();
        if (!box.width || !box.height) return;
        let x = ((event.clientX - box.left) / box.width) * 224 - 112;
        let y = ((event.clientY - box.top) / box.height) * 224 - 112;
        const mag = Math.hypot(x, y) || 1e-6;
        if (mag > R) {
            x *= R / mag;
            y *= R / mag;
        }
        let azimuth = 90 - Math.atan2(-y, x) / rad;
        azimuth = ((azimuth % 360) + 360) % 360;
        commitLight(azimuth, Math.acos(Math.min(mag / R, 1)) / rad, true);
    }
    let dragging = false;
    padHost.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        try { padHost.setPointerCapture(event.pointerId); } catch (e) { /* not capturable */ }
        dragging = true;
        fromPad(event);
    });
    padHost.addEventListener('pointermove', (event) => {
        if (!dragging) return;
        event.preventDefault();
        fromPad(event);
    });
    const endDrag = (event) => {
        if (!dragging) return;
        dragging = false;
        try { padHost.releasePointerCapture(event.pointerId); } catch (e) { /* already released */ }
        const l = light();
        commitLight(l.azimuth, l.altitude, false);
    };
    padHost.addEventListener('pointerup', endDrag);
    padHost.addEventListener('pointercancel', endDrag);
    padHost.addEventListener('keydown', (event) => {
        const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[event.key];
        if (!step) return;
        event.preventDefault();
        const l = light();
        commitLight(l.azimuth + step[0], Math.max(0, Math.min(90, l.altitude + step[1])), false);
    });
    padHost.addEventListener('wheel', (event) => {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
        const turn = Math.max(-15, Math.min(15, event.deltaY * unit * 0.05));
        if (!turn) return;
        const l = light();
        if (event.shiftKey) commitLight(l.azimuth, Math.max(0, Math.min(90, l.altitude - turn)), true);
        else commitLight(l.azimuth + turn, l.altitude, true);
    }, { passive: false });

    /* ── what the tool computes ─────────────────────────────────────────── */

    const formatLength = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : m.toFixed(1) + ' m');
    function solved() {
        if (state.mode !== 'reverse' || !state.base || !state.tip || !(state.height > 0)) return null;
        return Solar.reverseShadow(state.base, state.tip, state.height, light().day);
    }
    /** The reverse-solved light goes into the app's shared light, once per
     *  (base, tip, height): Datetime, on the solved day and time. */
    function applyReverse() {
        const answer = solved();
        if (!answer) return;
        const key = [state.base.lng, state.base.lat, answer.azimuthDeg, answer.elevationDeg, answer.dayOfYear, answer.hourLocalSolar].join('|');
        if (key === lastApplied) return;
        lastApplied = key;
        const v = viz();
        const l = light();
        if (!v || typeof v.sunToLight !== 'function') return;
        const c = center();
        const uiHour = Solar.clockHourFromSolar(c.lat, c.lng, answer.dayOfYear, answer.hourLocalSolar, l.clock);
        // The app's light is a sun at a quarter hour: the solve is pushed in
        // on that grid (the direction shown is the sun's at that time).
        l.mode = 'datetime';
        l.day = answer.dayOfYear;
        l.hour = Math.round(uiHour * 4) / 4;
        v.sunToLight(false);
    }
    function paintMap() {
        if (!state.active) {
            M.remove('sun-base');
            M.remove('sun-tip');
            M.remove('sun-line');
            return;
        }
        if (state.base) M.marker('sun-base', { lng: state.base.lng, lat: state.base.lat, color: BASE_COLOR });
        else M.remove('sun-base');
        if (state.mode === 'reverse' && state.tip) M.marker('sun-tip', { lng: state.tip.lng, lat: state.tip.lat, color: TIP_COLOR });
        else M.remove('sun-tip');
        let coords = null;
        if (state.mode === 'reverse') {
            if (state.base && state.tip) coords = [[state.base.lng, state.base.lat], [state.tip.lng, state.tip.lat]];
        } else if (state.base) {
            const l = light();
            const length = Solar.forwardShadow(state.height, l.altitude);
            if (length !== null && length > 0 && length < MAX_DRAWABLE_SHADOW_M) {
                const tip = Solar.shadowTip(state.base, l.azimuth, l.altitude, state.height);
                coords = [[state.base.lng, state.base.lat], [tip.lng, tip.lat]];
            }
        }
        if (coords) M.line('sun-line', { segments: [{ coords, color: state.color }], width: state.width, opacity: 1 });
        else M.remove('sun-line');
    }

    /* ── the panel ──────────────────────────────────────────────────────── */

    const setValue = (el, value) => {
        if (el && document.activeElement !== el && el.value !== String(value)) el.value = value;
    };
    const row = (labelKey, value, strong) => `<div class="tl-trow${strong ? ' is-strong' : ''}"><span>${UI.esc(t(labelKey))}</span><span class="tl-tval">${UI.esc(value)}</span></div>`;
    const dot = (color) => `<i class="tl-dot" style="background:${color}"></i>`;

    function renderResult() {
        const host = find('.tl-result');
        let html = '';
        if (state.mode === 'forward') {
            if (state.base) {
                const length = Solar.forwardShadow(state.height, light().altitude);
                const text = length === null ? t('below') : length >= MAX_DRAWABLE_SHADOW_M ? t('veryLong') : formatLength(length);
                html += row('point', UI.latlng(state.base));
                html += row('length', text, true);
                html += `<button type="button" class="tl-text" data-action="clear">${UI.esc(t('clearPoint'))}</button>`;
            } else {
                html += `<p class="tl-hint">${UI.esc(t('none'))}</p>`;
            }
        } else {
            html += `<div class="tl-trow"><span>${dot(BASE_COLOR)}${UI.esc(t('base'))}</span><span class="tl-tval">${UI.esc(state.base ? UI.latlng(state.base) : t('clickMap'))}</span></div>`;
            html += `<div class="tl-trow"><span>${dot(TIP_COLOR)}${UI.esc(t('tip'))}</span><span class="tl-tval">${UI.esc(state.tip ? UI.latlng(state.tip) : state.base ? t('clickTip') : '—')}</span></div>`;
            const answer = solved();
            if (answer) {
                html += row('length', formatLength(answer.distanceM), true);
                html += row('direction', answer.azimuthDeg.toFixed(1) + '° az · ' + answer.elevationDeg.toFixed(1) + '° el', true);
                html += row('match', Solar.formatDayOfYear(answer.dayOfYear) + ' · ' + Solar.formatHour(answer.hourLocalSolar) + ' ' + t('solar'), true);
                if (answer.impossible) html += `<p class="tl-note">${UI.esc(t('impossible'))}</p>`;
            } else if (state.base && state.tip) {
                const text = state.height > 0 ? t('same') : t('needHeight');
                html += `<p class="tl-note is-error">${UI.esc(text)}</p>`;
            }
            html += `<button type="button" class="tl-text" data-action="clear"${state.base || state.tip ? '' : ' disabled'}>${UI.esc(t('clearPoints'))}</button>`;
        }
        host.innerHTML = html;
    }
    function render() {
        const l = light();
        find('[data-action="active"]').checked = state.active;
        find('[data-body]').hidden = !state.active;
        section.querySelectorAll('[data-mode]').forEach((button) => {
            button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
            button.title = t(button.dataset.mode === 'forward' ? 'tipForward' : 'tipReverse');
        });
        find('[data-hint]').textContent = t(state.mode === 'forward' ? 'forwardHint' : 'reverseHint');
        section.querySelectorAll('[data-light]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.light === l.mode)));
        section.querySelectorAll('[data-datetime]').forEach((el) => { el.hidden = l.mode !== 'datetime'; });
        setValue(find('[data-action="day"]'), l.day);
        find('[data-out="day"]').textContent = Solar.formatDayOfYear(l.day);
        setValue(find('[data-action="hour"]'), l.hour);
        find('[data-out="hour"]').textContent = Solar.formatHour(l.hour);
        section.querySelectorAll('[data-clock]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.clock === l.clock)));
        padHost.setAttribute('aria-label', t('padAria'));
        padHost.title = t('padTitle');
        drawPad();
        setValue(find('[data-action="height"]'), state.height);
        setValue(find('[data-action="color"]'), state.color);
        setValue(find('[data-action="width"]'), state.width);
        find('[data-out="width"]').textContent = String(state.width);
        renderResult();
        paintMap();
    }

    /* ── what the controls do ───────────────────────────────────────────── */

    function clear() {
        state.base = null;
        state.tip = null;
        lastApplied = '';
    }
    function setActive(on) {
        if (on === state.active) return;
        state.active = on;
        if (!on) clear();
        if (on) ctx.claim('sun');
        else ctx.release('sun');
        render();
    }
    function onMapClick(position) {
        if (!state.active) return;
        const point = { lng: position.lng, lat: position.lat };
        if (state.mode === 'forward' || !state.base || state.tip) {
            // Reverse is a two-click sequence: base, then shadow tip. A third
            // click starts over, so re-measuring is click-click-click-click.
            state.base = point;
            state.tip = null;
        } else {
            state.tip = point;
        }
        applyReverse();
        render();
    }

    section.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button || !section.contains(button)) return;
        if (button.dataset.mode) {
            state.mode = button.dataset.mode;
            prefs.set('mode', state.mode);
            clear();
            render();
        } else if (button.dataset.light) {
            const l = light();
            l.mode = button.dataset.light;
            if (viz() && typeof viz().sunToLight === 'function') viz().sunToLight(false);
            render();
        } else if (button.dataset.clock) {
            const l = light();
            const c = center();
            const solar = Solar.solarHourFromClock(c.lat, c.lng, l.day, l.hour, l.clock);
            l.clock = button.dataset.clock;
            l.hour = Solar.clockHourFromSolar(c.lat, c.lng, l.day, solar, l.clock);
            if (viz() && typeof viz().sunToLight === 'function') viz().sunToLight(false);
            render();
        } else if (button.dataset.action === 'clear') {
            clear();
            render();
        }
    });
    section.addEventListener('input', (event) => {
        const target = event.target;
        const action = target.dataset.action;
        const l = light();
        const v = viz();
        if (action === 'day') {
            l.day = Math.max(1, Math.min(365, Math.round(Number(target.value))));
            if (v && typeof v.sunToLight === 'function') v.sunToLight(true);
            render();
        } else if (action === 'hour') {
            l.hour = Math.max(0, Math.min(24, Math.round(Number(target.value) * 60) / 60));
            if (v && typeof v.sunToLight === 'function') v.sunToLight(true);
            render();
        } else if (action === 'width') {
            state.width = Math.max(1, Math.min(10, Math.round(Number(target.value))));
            find('[data-out="width"]').textContent = String(state.width);
            paintMap();
        }
    });
    section.addEventListener('change', (event) => {
        const target = event.target;
        const action = target.dataset.action;
        if (action === 'active') {
            setActive(target.checked);
        } else if (action === 'height') {
            state.height = Math.max(0, Number(target.value) || 0);
            prefs.set('height', state.height);
            applyReverse();
            render();
        } else if (action === 'color') {
            state.color = target.value;
            prefs.set('color', state.color);
            paintMap();
        } else if (action === 'width') {
            state.width = Math.max(1, Math.min(10, Math.round(Number(target.value))));
            prefs.set('width', state.width);
            render();
        }
    });

    let offLight = null;
    function subscribe() {
        const v = viz();
        if (offLight || !v || typeof v.onLightSync !== 'function') return;
        offLight = v.onLightSync(() => { if (state.active) render(); });
    }
    function translate() {
        UI.labels(section, t);
        render();
    }
    function sync() {
        subscribe();
        render();
    }
    function onView() {
        render();
    }
    translate();
    return { sync, translate, setActive, onMapClick, onView, state };
};
