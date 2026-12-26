'use strict';
/* v518: every terrain-viewer palette and matcap texture carries a preview
   beside its name — in the closed picker and in each row of the list —
   like terrain-viewer's ramp/material selects. A native <select> cannot
   show per-option previews, so both pickers are listbox widgets now. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = (p) => fs.readFileSync(p, 'utf8');
const options = read('js/terrain-options.js');
const css = read('css/terrain-sheet.css');
const html = read('index.html');

/* The shared listbox: trigger + rows, each row painting its own preview. */
assert(options.includes('function previewPicker(host, spec)'), 'options: previewPicker widget');
assert(options.includes("setAttribute('aria-haspopup', 'listbox')"), 'options: trigger announces a listbox');
assert(options.includes("paintSlot(node(row, 'span', null, 'vm-picker-swatch'), id)"), 'options: every row paints its preview');
assert(options.includes('paintSlot(triggerSlot, id)'), 'options: the closed trigger paints its preview');

/* Palettes: gradient strip per ramp (custom from the edited stops),
   native ramp <select> gone. */
assert(options.includes("swatch.className = 'vm-ramp-swatch'"), 'options: ramp swatch element');
assert(options.includes('ramps.gradient(ramp)'), 'options: swatch is the ramp gradient');
assert(options.includes("ramp: 'custom'"), 'options: custom swatch from the custom stops');
assert(!options.includes("const input = node(pick, 'select')"), 'options: no native ramp select anymore');
assert(options.includes('picker.build(options)'), 'options: palette list rebuilt when choices change');

/* Matcap textures: circular sphere thumbnail per material, same image
   files the engines draw from; the old cycle <select> is gone. */
assert(options.includes("img.className = 'vm-matcap-thumb'"), 'options: matcap thumbnail');
assert(options.includes("'images/terrain/' +"), 'options: thumbnails are the engine textures');
assert(options.includes('matcap-normal-sphere.png') && options.includes('matcap-duotone-sphere.png'), 'options: sphere pngs mapped');
assert(!options.includes("cycle('material'"), 'options: material is no longer a plain cycle select');
assert(options.includes("param: 'material'"), 'options: material picker keeps its param hook');

/* Styles: 48x16 gradient strips, round 24px thumbnails (20px in the
   trigger), the floating list opening upwards near the viewport edge. */
for (const rule of ['.vm-picker-list', '.vm-picker-up .vm-picker-list', '.vm-ramp-swatch { width: 48px; height: 16px;', '.vm-matcap-thumb { width: 24px; height: 24px;', 'border-radius: 50%'])
    assert(css.includes(rule), `css: ${rule}`);

/* Asset tags for the release. */
for (const asset of ['js/terrain-options.js?v=18', 'css/terrain-sheet.css?v=14'])
    assert(html.includes(asset), `index.html loads ${asset}`);

console.log('PASS: every palette and matcap texture shows its preview beside its name (trigger + list rows)');
