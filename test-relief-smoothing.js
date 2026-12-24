'use strict';
/* v517: the Relief (LRM) settings in the layers sidebar carry a Smoothing
   mode — "Metres (Gaussian)" (the default) or "Pixels (fast)" — and the
   tile pipeline fetches the pyramid levels each mode needs. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = (p) => fs.readFileSync(p, 'utf8');
const options = read('js/terrain-options.js');
const tiles = read('js/terrain-tiles.js');
const kernels = read('js/terrain-kernels.js');
const html = read('index.html');

/* The sidebar select: label, the two options in order, metres first. */
assert(options.includes("'smoothingMode'"), 'options: smoothingMode select');
assert(options.includes("'Smoothing|Netezire'"), 'options: Smoothing label');
const metresAt = options.indexOf("'Metres (Gaussian)|Metri (Gaussian)'");
const pixelsAt = options.indexOf("'Pixels (fast)|Pixeli (rapizi)'");
assert(metresAt > -1 && pixelsAt > metresAt, 'options: Metres (Gaussian) listed before Pixels (fast)');
/* The default is Metres (Gaussian), for the control and for fresh saves. */
assert(options.includes("d.smoothingMode = 'metres'"), 'options: fresh saves default to metres');
assert(options.includes("'smoothingMode',\n            'Smoothing|Netezire',\n            'metres'"), 'options: select starts on metres');
/* Switching modes converts the radius at the current ground resolution. */
assert(options.includes("mode === 'pixels'"), 'options: metres<->pixels conversion on switch');
assert(options.includes("d.smoothingMode !== 'pixels'"), 'options: radius rows follow the mode');
/* Older saves without smoothingMode open in Metres instead of a blank. */
assert(
    options.includes("if (d.smoothingMode !== 'pixels' && d.smoothingMode !== 'metres') d.smoothingMode = 'metres'"),
    'options: legacy saves normalised to metres'
);

/* The tile pipeline: pixels fetches the one octave, metres every level. */
assert(tiles.includes("if (p.smoothingMode === 'pixels') octaves.add(octave(p.radius))"), 'tiles: pixels octave');
assert(tiles.includes('for (let l = 1; l <= 6; l++) octaves.add(l)'), 'tiles: metres fetches all levels');

/* The kernel: metres goes through the trilinear trend sampler at the
   tile's own ground resolution; pixels keeps the single ancestor octave. */
assert(kernels.includes('function lrmTrendSampler'), 'kernels: trend sampler');
assert(kernels.includes('lrmTrendSampler(pyramid, p.radius / m)'), 'kernels: metres radius at tile resolution');
assert(kernels.includes("p.smoothingMode !== 'pixels'"), 'kernels: metres is the default path');

/* Asset tags for the release. */
for (const asset of ['js/terrain-kernels.js?v=6', 'js/terrain-options.js?v=18', 'js/terrain-tiles.js?v=13'])
    assert(html.includes(asset), `index.html loads ${asset}`);

console.log('PASS: relief smoothing mode (Metres (Gaussian) default) wired through UI, tiles and kernels');
