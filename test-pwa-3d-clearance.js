/* Regression checks for the installed PWA's 3D bottom controls. */
const assert = require('assert');
const fs = require('fs');
const css = fs.readFileSync('css/map3d-terrain.css', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
function rule(selector) {
  const start = css.indexOf(selector);
  assert(start >= 0, `missing ${selector}`);
  return css.slice(start, css.indexOf('}', css.indexOf('{', start)));
}
const group = rule('body.is-pwa.is-3d .m3d-toggle-group');
/* The basemap control that used to sit beside the group is gone (v474), so
 * the group itself is centred on the lower edge. */
assert(group.includes('96px') && /left:\s*50%/.test(group) && /translateX\(-50%\)/.test(group));
assert(!css.includes('arcgisBasemapCtrl') && !css.includes('arcgis-basemap'),
  'the 3D skin positions no basemap control');
assert(group.includes('--map3d-safe-area-bottom'));
assert(group.includes('--country-exit-lift'));
const focus = rule('body.is-pwa #map3d-focus');
assert(focus.includes('calc(16px + max(var(--pwa-bottom-controls-clearance, 44px), var(--map3d-safe-area-bottom'));
assert(focus.includes('padding-bottom: var(--m3d-focus-bottom-clearance)'));
// The shell clearance includes viewport bleed. Never sum the safe area twice.
const clearance = (bleed, safeArea) => 16 + Math.max(44 + bleed, safeArea);
assert.equal(clearance(0, 0), 60, 'zero-inset Android still clears the navigation bar');
assert.equal(clearance(28, 0), 88, 'map bleed is included');
assert.equal(clearance(0, 34), 60, 'safe area is not added a second time');
assert.equal(clearance(0, 64), 80, 'larger OS insets are respected');
assert(rule('body.is-pwa #map3d-focus .m3d-focus-card').includes('calc(100% - 16px - var(--m3d-focus-bottom-clearance))'));
assert(rule('body.is-pwa.is-3d #map3d-bar').includes('142px'));
assert(html.includes('css/map3d-terrain.css?v=20261218-terrain-viewer-only'));
assert(sw.includes('css/map3d-terrain.css?v=20261218-terrain-viewer-only'));
console.log('PWA 3D clearance checks passed');
assert(rule('body.is-pwa.is-3d #map3d-bar.collapsed .m3d-actions').includes('display: flex'));
assert(!css.includes('body.is-pwa.is-3d #map3d-bar.collapsed .m3d-row'));
