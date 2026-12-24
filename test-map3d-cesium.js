#!/usr/bin/env node
/* Regression: the MapLibre 3D view remains, but Cesium is no longer offered. */
const assert = require('assert');
const fs = require('fs');
const viewer = fs.readFileSync('js/map3d-terrain.js', 'utf8');
const registry = fs.readFileSync('js/layer-registry.js', 'utf8');
const css = fs.readFileSync('css/map3d-terrain.css', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
assert(!/cesium/i.test(viewer + registry + css), 'Cesium implementation and configuration are removed');
/* The 3D bar no longer carries a basemap picker (v474): the base map is
 * chosen in the terrain sheet through the shared 2D setter. */
assert(!/<option value="(?:imagery|topographic|terrain)">/.test(viewer) && !viewer.includes('basemapSelect'),
    'the 3D viewer offers no basemap picker of its own');
assert(viewer.includes("engine: 'maplibre'"), 'MapLibre 3D remains available');
for (const [asset, tag] of Object.entries({
    'js/map3d-terrain.js': '20261224-toggle-anchor-controls',
    'js/layer-registry.js': '20261223-hist-lowzoom-guard',
    'css/map3d-terrain.css': '20261224-anim-window-restyle'
})) {
    const url = asset + '?v=' + tag;
    assert(html.includes(url) && sw.includes(url), url + ' is updated in the page and service worker');
}
console.log('Cesium removal regression checks passed.');
