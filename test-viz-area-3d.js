'use strict';
/* The 1 km area of the mobile 3D view (js/viz-area-3d.js). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = (p) => fs.readFileSync(p, 'utf8');

function load({ mobile, rows = [], focus = null }) {
    const root = {
        matchMedia: (q) => ({ matches: mobile && q.includes('768') }),
        DetectLabVisualization: { restrictedRows: () => rows },
        DetectLabMap3D: { getLidarFocus: () => focus },
        addEventListener() {}
    };
    new Function('window', read('js/viz-area-3d.js').replace(/\(typeof window[^\n]*\);\s*$/, '(window, null);'))(root);
    return root.DLVizArea;
}

const desktop = load({ mobile: false, rows: ['relief'] });
assert.equal(desktop.current(), null, 'desktop is not limited');
assert.equal(desktop.needsChoice(), false);

const other = load({ mobile: true });
assert.equal(other.needsChoice(), false, 'no question while the three rows are off');

const phone = load({ mobile: true, rows: ['lighting'] });
assert.equal(phone.needsChoice(), true);
assert.equal(phone.current().pending, true, 'nothing is drawn before an area is chosen');
phone.set({ lat: 47.66, lng: 23.57 });
assert.equal(phone.current().radiusKm, 1);
assert.equal(phone.needsChoice(), false);

const disc = phone.current();
const m = phone.mercator(disc);
const z = 16;
const x = Math.floor(m.x * 2 ** z);
const y = Math.floor(m.y * 2 ** z);
assert(phone.touches(disc, z, x, y), 'the centre tile is drawn');
assert(!phone.touches(disc, z, x + 8, y), 'a tile 3 km away is not asked for');
const [w, s, e, n] = phone.bounds(disc);
assert(Math.abs((n - s) * 111.32 - 2) < 0.01 && e > w, 'bounds are 2 km across');

const reused = load({
    mobile: true,
    rows: ['shade'],
    focus: { scope: 'disc', mask: { lat: 46, lng: 24, radiusKm: 1 } }
});
assert.equal(reused.needsChoice(), false, 'a LiDAR disc answers the question');
assert.equal(reused.current().lat, 46);

/* Wiring. */
assert(read('js/visualization-modes.js').includes("const RESTRICTED = ['shade', 'relief', 'lighting'];"));
assert(read('js/map3d-terrain.js').includes('root.DLVizArea.beforeEnter()'));
assert(read('index.html').includes('js/viz-area-3d.js?v='));
assert(read('sw.js').includes('js/viz-area-3d.js?v='));
console.log('PASS: mobile 3D 1 km area');
