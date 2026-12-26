'use strict';
/* Installed-app (PWA) rule for LiDAR hillshade in 3D (v519, widened v528).
 *  - standalone + LiDAR hillshade at 3D entry: the LiDAR dialog is ALWAYS
 *    forced onto the chosen 1 km disc (no whole layers, no hillshade-alone
 *    exception — fetching/preparing the whole pyramid crashed the app);
 *  - the lock is central in showDialog(), so the 3D bar's change button and
 *    the dock's expand obey it too in standalone, radius pinned to 1 km;
 *  - effects switched on live in 3D over a whole layer: a warning offers
 *    "Choose area" (the forced-disc dialog) or "Continue without effects"
 *    (the effect rows go off); cancelling the area choice keeps settings;
 *  - in a browser tab the gate keeps its whole-layers / disc choice. In 2D
 *    the layer (and effects) always apply over the whole surface. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = (p) => fs.readFileSync(p, 'utf8');
const focus = read('js/lidar-3d-focus.js');
const modes = read('js/visualization-modes.js');
const css = read('css/map3d-terrain.css');
const html = read('index.html');

/* Standalone detection + the gate branch. */
assert(focus.includes("root.matchMedia('(display-mode: standalone)')"), 'focus: standalone detection');
assert(focus.includes('function standalonePWA()'), 'focus: standalonePWA helper');
assert(focus.includes("showDialog({ mode: 'gate', scope: 'disc', radiusKm: 1, forceDisc: true })"), 'focus: entry forced onto the disc');
assert(focus.includes('if (standalonePWA() && !usePhoto) {'), 'focus: PWA gate branch is unconditional (not effects-gated)');
assert(!focus.includes('hillshade alone opens entirely, with no dialog'), 'focus: no hillshade-alone whole-layer exception any more');

/* forceDisc locks the dialog to the disc and explains why — centrally in
 * showDialog(), so the gate, the 3D bar button and the dock all obey the
 * 1 km constraint in the installed app, with the radius pinned to 1. */
assert(focus.includes('dialog.forceDisc = !!options.forceDisc || standalonePWA()'), 'focus: dialog forces the disc in standalone');
assert(focus.includes('if (standalonePWA()) dialog.radiusKm = 1;'), 'focus: radius pinned to 1 km in standalone');
assert(focus.includes('doar pe discul de {km} km'), 'focus: RO note explains the PWA 1 km constraint');
assert(focus.includes('only over the {km} km disc you pick'), 'focus: EN note explains the PWA 1 km constraint');
assert(focus.includes("if (dialog.forceDisc && normalScope(scope) !== SCOPE_DISC) return;"), 'focus: whole scope locked out');
assert(focus.includes("if (dialog.forceDisc && scope === SCOPE_FULL) button.hidden = true;"), 'focus: whole button hidden');
assert(focus.includes("t('comboNote'"), 'focus: forced-disc explanation shown');

/* The live warning and its two exits. */
assert(focus.includes('function warnComboEffects()'), 'focus: warnComboEffects');
assert(focus.includes("showDialog({ mode: 'live', scope: 'disc', radiusKm: DEFAULT_RADIUS_KM, forceDisc: true })"), 'focus: Choose area opens the forced disc live');
assert(focus.includes("settleWarn('none')"), 'focus: Continue without effects');
assert(focus.includes("warnContinue: 'Continuă fără efecte'"), 'focus: RO continue label');
assert(focus.includes("warnChoose: 'Alege zona'"), 'focus: RO choose label');
assert(css.includes('#map3d-focus-warn'), 'css: warning sheet styles');

/* The Hillshade row's own LiDAR overlay joins the gate's layers in the
 * installed app — without it the gate never saw that hillshade at all. */
assert(modes.includes('function lidarShade()'), 'modes: lidarShade() exposes the row overlay');
assert(modes.includes('lidarShade,'), 'modes: lidarShade exported');
assert(focus.includes('function vizShadeState()'), 'focus: vizShadeState helper');
assert(focus.includes("shadeEntry.layer._dlLidar = { key: 'lidar.' + shadeEntry.key, label: shadeEntry.label }"), 'focus: shade overlay tagged into activeLayers');
assert(focus.includes("root.matchMedia('(display-mode: minimal-ui)')"), 'focus: standalone detection covers non-standalone display modes');

/* The modes report the combination and can switch its rows off. */
assert(modes.includes("['relief', 'analysis', 'lighting'].filter("), 'modes: combo = relief/analysis/lighting rows on');
assert(modes.includes('function checkComboWarning()'), 'modes: live combo check');
assert(modes.includes('checkComboWarning();'), 'modes: checked on every commit');
assert(modes.includes("focus.scope === 'disc'"), 'modes: no warning over a prepared disc');
assert(modes.includes("if (choice === 'none') disableEffects(lidarComboState().effects);"), 'modes: continue-without-effects turns rows off');
assert(modes.includes('lidarCombo: lidarComboState'), 'modes: lidarCombo exposed for the gate');

/* Asset tags for the release. */
for (const asset of [
    'js/lidar-3d-focus.js?v=20261226-pwa-hillshade-disc',
    'js/visualization-modes.js?v=20261226-pwa-hillshade-disc',
    'css/map3d-terrain.css?v=20261226-anim-minus-button'
])
    assert(html.includes(asset), `index.html loads ${asset}`);

console.log('PASS: installed-app hillshade rule (always the chosen 1 km disc in 3D, live warning as safety net)');
