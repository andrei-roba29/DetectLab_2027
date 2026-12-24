/*
 * test-3d-switch-anchor.js
 * ───────────────────────────────────────────────────────────────────────────
 * The 2D/3D switch heads Leaflet's bottom-left control column in the
 * installed PWA (v474: the base-layer button that used to head that column is
 * gone, so the switch now sits directly above Leaflet's own corner).
 *
 * Leaflet stacks that corner in flow and every environment moves it — the
 * installed PWA adds the Detect button and rides the home-indicator inset,
 * mobile-web fullscreen makes the corner position:fixed above the browser bar
 * — so js/map3d-terrain.js MEASURES the corner against .map-wrapper and
 * publishes three custom properties the stylesheet reads:
 *     --m3d-anchor-bottom   wrapper bottom → the corner's top edge + 8px gap
 *     --m3d-anchor-left     wrapper left   → the first control's left edge
 *     --m3d-stack-top       wrapper bottom → the switch's own top edge
 *
 * Run:  node test-3d-switch-anchor.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
const skin = read('css/map3d-terrain.css');
const viewer = read('js/map3d-terrain.js');
const skinFlat = skin.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ');

function ruleOf(source, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(escaped + '\\s*\\{([^}]*)\\}').exec(source);
    assert(match, 'missing CSS rule for ' + selector);
    return match[1];
}

/* The column, in the numbers the CSS fallback and the measurement share:
 * Leaflet's own corner margins are 10px (css/leaflet.css); the compass column
 * is 38px buttons with an 8px gap (css/styles.css). */
const GAP = 8;
const COMPASS_WEB = 38;                      // compass
const COMPASS_PWA = 38 + 8 + 38;             // compass + Detect
const LEAFLET_MARGIN = 10;
const SWITCH_H_WEB = 36;
const SWITCH_H_TOUCH = 44;
const SAFE_AREA = 34;                        // an iPhone home indicator

const ANCHOR_WEB = COMPASS_WEB + LEAFLET_MARGIN + GAP;                    // 56px
const ANCHOR_PWA = COMPASS_PWA + LEAFLET_MARGIN + GAP + SAFE_AREA;       // 136px = 102px + inset

console.log('[Test] the 2D/3D switch is anchored to Leaflet’s bottom-left corner…');

/* ═════════════════════════════════════════════════════════════════════
 * 1. The stylesheet places the switch by the measured anchor
 * ═════════════════════════════════════════════════════════════════════ */
{
    const group = ruleOf(skinFlat, '.m3d-toggle-group');
    assert(!/position:/.test(group) && !/bottom:/.test(group) && !/left:/.test(group),
        'the shared rule carries no positioning — placement is environment-specific');

    const pwa = ruleOf(skinFlat, 'body.is-pwa .m3d-toggle-group');
    assert(/position:\s*absolute/.test(pwa));
    assert(/bottom:\s*var\(--m3d-anchor-bottom, calc\(102px \+ var\(--map3d-safe-area-bottom, env\(safe-area-inset-bottom, 0px\)\)\)\)/.test(pwa),
        'reading --m3d-anchor-bottom with the 102px + inset fallback');
    assert(/left:\s*var\(--m3d-anchor-left, 10px\)/.test(pwa),
        'and --m3d-anchor-left, left-aligned with the column controls');
    assert(!/--country-exit-lift|--layer-dock-clearance/.test(pwa),
        'the column rule reads neither bottom-centre lift variable');

    const web = ruleOf(skinFlat, 'body:not(.is-pwa) .m3d-toggle-group');
    assert(/bottom:\s*66px/.test(web) && /left:\s*50%/.test(web) && /translateX\(-50%\)/.test(web),
        'the website switch stays bottom-centre');

    const pwa3d = ruleOf(skinFlat, 'body.is-pwa.is-3d .m3d-toggle-group');
    assert(/left:\s*50%/.test(pwa3d) && /translateX\(-50%\)/.test(pwa3d) && !/--m3d-anchor/.test(pwa3d),
        'while 3D is on the group leaves the column and centres');

    assert.strictEqual(ANCHOR_WEB, 56, 'website: 38 + 10 + 8 = 56px');
    assert.strictEqual(ANCHOR_PWA - SAFE_AREA, 102, 'installed PWA: 84 + 10 + 8 = 102px (+ inset)');
    assert(!/arcgisBasemapCtrl|arcgis-basemap/.test(skin), 'the skin positions no basemap control');
    console.log('  ✓ .m3d-toggle-group: PWA column above Leaflet’s corner; website bottom-centre untouched');
}

/* ═════════════════════════════════════════════════════════════════════
 * 2. The viewer measures the corner and follows it
 * ═════════════════════════════════════════════════════════════════════ */
{
    assert(/var LEAFLET_CORNER = '#detectlab-map \.leaflet-bottom\.leaflet-left';/.test(viewer),
        'the viewer measures Leaflet’s own bottom-left corner');
    assert(!/arcgisBasemapCtrl|BASEMAP_LIFT_ID|m3d-basemap-lift/.test(viewer),
        'and knows nothing about the removed base-layer button');
    assert(/var ANCHOR_GAP = 8;/.test(viewer), 'with an 8px gap above it');
    assert(/function syncToggleAnchor\(\)/.test(viewer) && /function watchToggleAnchor\(\)/.test(viewer) &&
           /function startAnchorWatch\(\)/.test(viewer),
        'the anchor is measured, watched and retried');
    assert(/querySelectorAll\('\.leaflet-control'\)/.test(viewer),
        'the left anchor measures the first visible control, not the corner box (Leaflet insets its controls 10px)');
    assert(/host\.style\.setProperty\('--m3d-anchor-bottom'/.test(viewer) &&
           /host\.style\.setProperty\('--m3d-anchor-left'/.test(viewer) &&
           /host\.style\.setProperty\('--m3d-stack-top'/.test(viewer),
        'all three properties are published on .map-wrapper');
    assert(/host\.style\.removeProperty\('--m3d-anchor-bottom'\)/.test(viewer),
        'and removed again when there is no corner to measure, so the CSS fallbacks apply');
    assert(/root\.addEventListener\('resize', queueAnchorSync\)/.test(viewer) &&
           /root\.addEventListener\('orientationchange', queueAnchorSync\)/.test(viewer) &&
           /document\.addEventListener\('fullscreenchange', queueAnchorSync\)/.test(viewer),
        'resize, rotation and fullscreen re-measure the anchor');
    assert(/observer\.observe\(corner\)/.test(viewer) && /observer\.observe\(host\)/.test(viewer),
        'the corner and the wrapper are observed');
    assert(/new root\.MutationObserver\(queueAnchorSync\)/.test(viewer) && /attributeFilter: \['class'\]/.test(viewer),
        'body class changes (is-pwa, fullscreen) re-measure it too');
    assert(/map\.on\('resize', queueAnchorSync\)/.test(viewer),
        'and so does a Leaflet resize with no window resize behind it');
    assert(/anchorAttempts > 40/.test(viewer), 'the measurement retries while the corner is still missing');
    assert(/_syncToggleAnchor: syncToggleAnchor/.test(viewer) && /_toggleAnchor: function \(\)/.test(viewer),
        'the anchor is exposed for diagnostics and tests');
    console.log('  ✓ js/map3d-terrain.js measures the Leaflet corner, publishes the anchor and follows it');
}

/* ═════════════════════════════════════════════════════════════════════
 * 3. The measurement itself, run against a stub column (no browser needed)
 * ═════════════════════════════════════════════════════════════════════ */
{
    const start = viewer.indexOf('    var LEAFLET_CORNER = ');
    const end = viewer.indexOf('    function ensureToggle() {');
    assert(start > 0 && end > start, 'the anchor block can be lifted out of the viewer');
    const anchorSource = viewer.slice(start, end);

    function element(rect, name) {
        const props = {};
        return {
            name: name,
            rect: rect,
            style: {
                setProperty(key, value) { props[key] = value; },
                removeProperty(key) { delete props[key]; },
                getPropertyValue(key) { return Object.prototype.hasOwnProperty.call(props, key) ? props[key] : ''; }
            },
            props: props,
            getBoundingClientRect() { return this.rect; }
        };
    }

    /* A 560px-tall wrapper at (200,100), exactly the way .map-wrapper sits on
     * the website; the corner's top edge follows from the column's height. */
    function harness(options) {
        const opts = options || {};
        const wrapperBottom = 660;
        const column = (opts.pwa ? COMPASS_PWA : COMPASS_WEB) + LEAFLET_MARGIN + (opts.pwa ? SAFE_AREA : 0);
        const cornerTop = wrapperBottom - column;
        const wrapper = element({ top: 100, bottom: wrapperBottom, left: 200, right: 1000, height: 560 }, 'wrapper');
        const corner = opts.noCorner ? null
            : element({ top: cornerTop, bottom: wrapperBottom, left: opts.cornerLeft != null ? opts.cornerLeft : 211, right: 245, height: column }, 'corner');
        if (corner && opts.controls) {
            const controlEls = opts.controls.map((r) => element(r, 'control'));
            corner.querySelectorAll = function (selector) {
                assert.strictEqual(selector, '.leaflet-control', 'the anchor measures the corner controls');
                return controlEls;
            };
        }
        const group = element({ top: 0, bottom: 0, left: 0, right: 0, height: opts.groupHeight || SWITCH_H_WEB }, 'group');
        const observed = [];
        const context = {
            wrapper: function () { return wrapper; },
            leafletMap: function () { return null; },
            toggleGroup: group,
            bar: null,
            document: {
                querySelector: function (selector) { return selector === '#detectlab-map .leaflet-bottom.leaflet-left' ? corner : null; },
                getElementById: function () { return null; },
                addEventListener: function () {},
                body: {}
            },
            root: {
                addEventListener: function () {},
                setInterval: function () { return 1; },
                clearInterval: function () {},
                requestAnimationFrame: function (fn) { fn(); return 1; },
                ResizeObserver: function () { this.observe = function (el) { observed.push(el); }; },
                MutationObserver: function () { this.observe = function () {}; }
            },
            console: console
        };
        context.window = context;
        vm.createContext(context);
        vm.runInContext(anchorSource, context);
        return { context: context, wrapper: wrapper, corner: corner, group: group, observed: observed };
    }

    /* ── website: the switch lands 8px above the corner, left-aligned ── */
    {
        const h = harness({});
        assert.strictEqual(h.context.syncToggleAnchor(), true, 'the website column is measured');
        assert.strictEqual(h.wrapper.props['--m3d-anchor-bottom'], ANCHOR_WEB + 'px',
            'anchor-bottom = wrapper bottom − corner top + 8px gap');
        assert.strictEqual(h.wrapper.props['--m3d-anchor-left'], '11px',
            'anchor-left = the corner’s left edge (1px wrapper border + Leaflet’s 10px)');
        assert.strictEqual(h.wrapper.props['--m3d-stack-top'], (ANCHOR_WEB + SWITCH_H_WEB) + 'px',
            'stack-top = the anchor plus the switch’s own height');
    }

    /* ── installed PWA: the Detect button and the inset both count ── */
    {
        const h = harness({ pwa: true, groupHeight: SWITCH_H_TOUCH });
        assert.strictEqual(h.context.syncToggleAnchor(), true);
        assert.strictEqual(h.wrapper.props['--m3d-anchor-bottom'], ANCHOR_PWA + 'px',
            'the PWA column is 102px + the home-indicator inset');
        assert.strictEqual(h.wrapper.props['--m3d-stack-top'], (ANCHOR_PWA + SWITCH_H_TOUCH) + 'px',
            'and the switch’s top edge follows its 44px touch height');
    }

    /* ── the left edge is the first visible CONTROL's, not the corner's ──
     * In the real layout the corner box starts at the map edge (1px past the
     * wrapper's left, its border) while Leaflet insets every control by its
     * 10px left margin — measuring the corner parked the switch one margin
     * left of the compass/Detect column it heads. */
    {
        const h = harness({ pwa: true, cornerLeft: 201, controls: [
            { top: 0, bottom: 0, left: 211, right: 249, width: 0, height: 0 },
            { top: 500, bottom: 538, left: 211, right: 249, width: 38, height: 38 }
        ]});
        assert.strictEqual(h.context.syncToggleAnchor(), true, 'the column with controls is measured');
        assert.strictEqual(h.wrapper.props['--m3d-anchor-left'], '11px',
            'anchor-left = the first visible control’s edge (hidden controls are skipped)');
    }

    /* ── no corner (a bare harness, or before Leaflet built it) ── */
    {
        const h = harness({ noCorner: true });
        h.wrapper.props['--m3d-anchor-bottom'] = '999px';
        assert.strictEqual(h.context.syncToggleAnchor(), false, 'nothing to measure');
        assert.strictEqual(h.wrapper.style.getPropertyValue('--m3d-anchor-bottom'), '',
            'the stale anchor is dropped so the stylesheet’s fallback places the switch');
    }

    /* ── not laid out yet: keep the previous anchor rather than publish 0 ── */
    {
        const h = harness({});
        h.context.syncToggleAnchor();
        h.corner.rect = { top: 0, bottom: 0, left: 0, right: 0, height: 0 };
        assert.strictEqual(h.context.syncToggleAnchor(), false, 'a zero-height corner is not an anchor');
        assert.strictEqual(h.wrapper.props['--m3d-anchor-bottom'], ANCHOR_WEB + 'px',
            'the last good anchor survives a measurement that found no layout');
    }

    /* ── the watchers are installed once, on the real elements ── */
    {
        const h = harness({});
        h.context.startAnchorWatch();
        h.context.startAnchorWatch();
        assert.deepStrictEqual(h.observed, [h.corner, h.wrapper],
            'the Leaflet corner and the wrapper are observed once');
    }

    /* ── the exposed diagnostics read the same properties ── */
    {
        const h = harness({ pwa: true, groupHeight: SWITCH_H_TOUCH });
        h.context.syncToggleAnchor();
        const read2 = {
            bottom: parseFloat(h.wrapper.style.getPropertyValue('--m3d-anchor-bottom')),
            left: parseFloat(h.wrapper.style.getPropertyValue('--m3d-anchor-left')),
            stackTop: parseFloat(h.wrapper.style.getPropertyValue('--m3d-stack-top'))
        };
        assert.strictEqual(read2.bottom, ANCHOR_PWA);
        assert.strictEqual(read2.stackTop - read2.bottom, SWITCH_H_TOUCH,
            'stack-top − anchor-bottom is the switch’s height, which is what the 3D bar clears');
    }
    console.log('  ✓ the measurement: website 56px, PWA 102px + inset, missing corner, no layout');
}

console.log('\nAll 3D switch anchor tests passed ✔');
