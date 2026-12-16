// Builds js/terrain-sources-library.js from the Iconem terrain-viewer library
// (lib/custom-sources.json, MIT). Only the entries DetectLab can serve are
// kept: XYZ elevation tiles (Terrarium / Terrain-RGB) and raster basemaps /
// overlays addressed as XYZ tiles or as a WMS GetMap template.
//   node tools/build-source-library.mjs /path/to/terrain-viewer/lib/custom-sources.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const input = process.argv[2] || process.env.TERRAIN_VIEWER_LIBRARY;
if (!input) {
    console.error('Usage: node tools/build-source-library.mjs <terrain-viewer lib/custom-sources.json>');
    process.exit(1);
}
const src = JSON.parse(fs.readFileSync(input, 'utf8'));
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '').map((k) => [k, o[k]]));
const http = (u) => /^https?:\/\//.test(String(u || ''));
const xyz = (u) => /\{z\}/.test(u) && /\{x\}/.test(u) && /\{y\}/.test(u);

const TERRAIN_KEYS = ['id', 'name', 'type', 'url', 'tileSize', 'minzoom', 'maxzoom', 'bounds', 'resolutionM', 'bulkResolutionM',
    'infoUrl', 'attribution', 'licenseName', 'licenseUrl', 'description', 'citation', 'doi', 'shortName', 'section'];
const BASEMAP_KEYS = ['id', 'name', 'url', 'type', 'role', 'minzoom', 'maxzoom', 'tileSize', 'bounds', 'attribution', 'licenseName', 'licenseUrl',
    'infoUrl', 'description', 'libraryGroup', 'alphaMode', 'stack', 'opacity', 'underzoom', 'shortName', 'citation', 'doi', 'captureDate'];

const terrain = src.SAMPLE_TERRAIN_SOURCES
    .filter((s) => ['terrarium', 'terrainrgb'].includes(s.type) && http(s.url))
    .map((s) => pick(s, TERRAIN_KEYS));
const basemap = src.SAMPLE_BASEMAPS_SOURCES
    .filter((s) => !s.apiKey && (
        (s.type === 'tms' && http(s.url) && xyz(s.url)) ||
        (s.type === 'wmts' && http(s.url) && xyz(s.url)) ||
        (s.type === 'wms' && http(s.url) && /[?&]layers=/i.test(s.url) && /\{bbox-epsg-3857\}/.test(s.url))
    ))
    .map((s) => {
        const out = pick(s, BASEMAP_KEYS);
        if (s.type === 'wmts') out.type = 'tms';           // an XYZ template in disguise
        return out;
    });

const body = `/* The source library of the Sources section: national and global terrain
 * datasets DetectLab can read as elevation tiles, and raster basemaps and
 * overlays addressed as XYZ tiles or WMS GetMap. Generated from the Iconem
 * terrain-viewer library (lib/custom-sources.json, MIT licence, (c) Iconem);
 * regenerate with tools/build-source-library.mjs when that file changes.
 * Entries the DetectLab tile engine cannot serve (COG, VRT, STAC, PMTiles,
 * raw WCS/WMS float rasters, keyed services) are left out. */
(function (root) {
    'use strict';
    var LIBRARY = ${JSON.stringify({ terrain, basemap, mapterhornBest: src.MAPTERHORN_BEST_RESOLUTION_M }, null, 1).replace(/\n/g, '\n    ')};
    if (typeof module !== 'undefined' && module.exports) module.exports = LIBRARY;
    if (root) root.DETECTLAB_SOURCE_LIBRARY = LIBRARY;
}(typeof window !== 'undefined' ? window : globalThis));
`;
const out = path.join(here, '..', 'js', 'terrain-sources-library.js');
fs.writeFileSync(out, body);
console.log('terrain', terrain.length, 'basemap', basemap.length, 'bytes', body.length, '->', out);
console.log(terrain.map((s) => s.id).join(', '));
const groups = {};
basemap.forEach((s) => { const k = (s.libraryGroup || 'other') + '/' + s.type + '/' + (s.role || 'basemap'); groups[k] = (groups[k] || 0) + 1; });
console.log(JSON.stringify(groups));
