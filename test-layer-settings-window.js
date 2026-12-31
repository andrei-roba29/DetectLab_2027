'use strict';
/* Layers with more settings than their slider open a window with – and ×. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const win = read('js/layer-settings-window.js'), mirror = read('js/vertical-opacity-control.js');
const html = read('index.html'), sw = read('sw.js');

assert.strictEqual(typeof require('./js/layer-settings-window.js').open, 'function');
assert.ok(/DetectLabWindowDock\.minimize/.test(win), '– sends the window to the bottom drawer');
assert.ok(/'×'/.test(win) && /'–'/.test(win));
assert.ok(mirror.includes('if (added || closePanel) openLayerWindow(source);'));
assert.ok(mirror.includes('DetectLabLayerWindows.release(slot.source)'), 'the window follows its slider off the map');
assert.ok(read('js/window-resize.js').includes("'.lsw-window'"), 'vertical resize grip');
['js/layer-settings-window.js', 'css/layer-settings-window.css'].forEach(f => {
    assert.ok(html.includes(f + '?v=20261231-layer-windows'), f);
    assert.ok(sw.includes("'" + f + "?v=20261231-layer-windows'"), f);
});
console.log('PASS test-layer-settings-window');
