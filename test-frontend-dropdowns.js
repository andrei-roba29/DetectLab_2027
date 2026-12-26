'use strict';
/* v520: every dropdown list is drawn by the frontend, not the device.
 * js/dl-dropdown.js enhances every <select> (static ones at load, dynamic
 * ones via MutationObserver) with a .dl-select trigger + listbox whose
 * font is inherited from the surrounding panel — the native element stays
 * underneath as the source of truth, so values and change events are
 * untouched. The OS-rendered list (device text size, worst in the PWA)
 * never shows. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = (p) => fs.readFileSync(p, 'utf8');
const enhancer = read('js/dl-dropdown.js');
const styles = read('css/styles.css');
const sheetCss = read('css/terrain-sheet.css');
const apmCss = read('css/next-gen-apm.css');
const html = read('index.html');

/* The enhancer: wraps the select, drives it, observes late additions. */
assert(enhancer.includes('function enhance(select)'), 'enhancer: enhance()');
assert(enhancer.includes("root.DLDropdown"), 'enhancer: DLDropdown exposed');
assert(enhancer.includes('MutationObserver'), 'enhancer: dynamic selects caught via observer');
assert(enhancer.includes("select.dispatchEvent(new Event('change', { bubbles: true }))"), 'enhancer: picking dispatches the native change');
assert(enhancer.includes("select.hasAttribute('data-dl-plain')"), 'enhancer: opt-out kept');
assert(enhancer.includes("select.tagName !== 'SELECT' || select.multiple"), 'enhancer: single selects only');

/* The frontend design: trigger + list inherit the panel font (the UI's
 * text size), the native list never renders. */
for (const rule of [
    '.dl-select-trigger {',
    '.dl-select-list {',
    '.dl-select-item[aria-selected',
    '.dl-select:has(> select[hidden]) { display: none !important; }',
    '.dl-select > select {'
])
    assert(styles.includes(rule), `styles.css: ${rule}`);
assert(styles.includes('font: inherit'), 'styles.css: dropdown text inherits the UI font');

/* The terrain rows keep the widths their selects had. */
assert(sheetCss.includes('.vm-setting > .dl-select { flex: 0 1 60%'), 'terrain-sheet.css: setting-row width kept');
assert(sheetCss.includes('.vm-cycle-pick > .dl-select { flex: 1; min-width: 0; }'), 'terrain-sheet.css: cycle-pick width kept');

/* Options sit at the start of their row and the open list is only as
 * wide as its control: it used to size to the longest option
 * (width: max-content, up to 320px), stick out of the side layers panel
 * and shove the panel content sideways. */
const listRule = styles.slice(styles.indexOf('.dl-select-list {'), styles.indexOf('.dl-select-up .dl-select-list'));
assert(!listRule.includes('width: max-content'), 'styles.css: list no longer sizes to the longest option');
assert(styles.includes('    width: 100%;\n    max-width: 100%;'), 'styles.css: list is control-width');
assert(styles.includes('    right: auto;'), 'styles.css: list anchored at the start edge only');
assert(styles.includes('justify-content: flex-start'), 'styles.css: trigger/items start-aligned');
assert(styles.includes('.dl-select-item-name {'), 'styles.css: item label span ellipsizes');
assert(styles.includes('    text-align: left;\n}\n\n.dl-select-item:hover,'), 'styles.css: item label start-aligned');
assert(enhancer.includes("label.className = 'dl-select-item-name'"), 'enhancer: item label wrapped in a span');
assert(enhancer.includes('button.title = option.textContent'), 'enhancer: full option text kept as title');
assert(sheetCss.includes('.vm-picker-item { display: flex; align-items: center; justify-content: flex-start;'), 'terrain-sheet.css: picker items start-aligned');
assert(apmCss.includes('.apm-run-card .dl-select-group { text-align: left; }'), 'next-gen-apm.css: dropdowns in the centred card stay start-aligned');

/* Asset tags for the release. */
for (const asset of ['js/dl-dropdown.js?v=4', 'css/styles.css?v=20261226-dropdown-start-align', 'css/terrain-sheet.css?v=15'])
    assert(html.includes(asset), `index.html loads ${asset}`);

console.log('PASS: all dropdowns are frontend-drawn (native select underneath, UI font everywhere)');
