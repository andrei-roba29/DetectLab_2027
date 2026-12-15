#!/usr/bin/env node
/* Rebuild the vendored MapLibre GL JS from its npm package.
 *
 * Why a build step at all: from 6.x the package ships ES modules only
 * (`dist/maplibre-gl.mjs` + a separate worker module), and DetectLab loads the
 * SDK as a classic <script> that defines `window.maplibregl` (js/map3d-terrain.js
 * and js/heritage-global.js both look the namespace up on `window`). So the two
 * modules are bundled into classic scripts:
 *
 *   js/maplibre-gl.js         IIFE, global `maplibregl`  (the SDK)
 *   js/maplibre-gl-worker.js  IIFE, classic Web Worker   (tile parsing / DEM decode)
 *   css/maplibre-gl.css       copied unchanged
 *   js/vendor/maplibre-gl-LICENSE.txt
 *
 * The worker URL is NOT left to the SDK: its own default is derived from
 * `import.meta.url`, which a classic script does not have. A footer sets
 * `maplibregl.config.WORKER_URL` from the script's own URL (and carries the
 * script's ?v= cache-busting tag over to the worker).
 *
 * Usage:
 *   node tools/build-maplibre.mjs                       # download + build
 *   MAPLIBRE_TARBALL=/path/maplibre-gl-6.22.0.tgz node tools/build-maplibre.mjs
 *   ESBUILD_BIN=/path/to/esbuild node tools/build-maplibre.mjs
 *
 * esbuild is not a dependency of the site (there is no package.json): the
 * script runs whatever `ESBUILD_BIN` points at, or `npx esbuild`.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const VERSION = process.env.MAPLIBRE_VERSION || '6.22.0';
const TARBALL = process.env.MAPLIBRE_TARBALL || '';
const ESBUILD = process.env.ESBUILD_BIN || 'npx';
const ESBUILD_ARGS = process.env.ESBUILD_BIN ? [] : ['--yes', 'esbuild@0.25'];

const FOOTER = `(function(){var s=document.currentScript&&document.currentScript.src;if(!s)return;` +
    `globalThis.__DL_MAPLIBRE_URL__=s;var g=globalThis.maplibregl;if(g&&g.config){` +
    `var q=s.indexOf('?');g.config.WORKER_URL=new URL('maplibre-gl-worker.js'+(q<0?'':s.slice(q)),s).href;}})();`;

function run(cmd, args, opts = {}) {
    const result = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
    if (result.status !== 0) {
        throw new Error(`${cmd} ${args.join(' ')} failed with exit code ${result.status}`);
    }
}

async function fetchTarball() {
    const url = `https://registry.npmjs.org/maplibre-gl/-/maplibre-gl-${VERSION}.tgz`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`download failed: ${response.status} ${url}`);
    const file = join(work, `maplibre-gl-${VERSION}.tgz`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return file;
}

const work = mkdtempSync(join(tmpdir(), 'maplibre-build-'));
try {
    const tarball = TARBALL || await fetchTarball();
    run('tar', ['-xzf', tarball, '-C', work, 'package/dist', 'package/package.json', 'package/LICENSE.txt']);
    const dist = join(work, 'package', 'dist');
    const pkg = JSON.parse(readFileSync(join(work, 'package', 'package.json'), 'utf8'));
    if (pkg.version !== VERSION) throw new Error(`tarball is ${pkg.version}, expected ${VERSION}`);
    for (const file of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) {
        if (!statSync(join(dist, file)).isFile()) throw new Error(`missing ${file} in the package`);
    }

    /* `import.meta.url` only exists in a module; the footer supplies the same
     * value from `document.currentScript`, so the SDK's own worker-URL fallback
     * still resolves next to the bundle if config.WORKER_URL is ever cleared. */
    /* Only the whitespace is squeezed, never the syntax: the package is
     * already minified, and re-minifying it is not merely redundant — esbuild
     * 0.25 rewrites `let t = x; return t ||= y` into `return x || (t = y)`, a
     * reference to a variable it just dropped (MapLibre 6.22's
     * findTileInCaches). The bundle then throws "t is not defined" the first
     * time terrain asks for a tile. */
    const common = ['--bundle', '--format=iife', '--target=es2022', '--minify-whitespace', '--legal-comments=eof',
        '--define:import.meta.url=globalThis.__DL_MAPLIBRE_URL__'];
    mkdirSync(join(root, 'js', 'vendor'), { recursive: true });
    run(ESBUILD, [...ESBUILD_ARGS, join(dist, 'maplibre-gl.mjs'), ...common,
        '--global-name=maplibregl', `--footer:js=${FOOTER}`,
        `--outfile=${join(root, 'js', 'maplibre-gl.js')}`]);
    run(ESBUILD, [...ESBUILD_ARGS, join(dist, 'maplibre-gl-worker.mjs'), ...common,
        `--outfile=${join(root, 'js', 'maplibre-gl-worker.js')}`]);
    cpSync(join(dist, 'maplibre-gl.css'), join(root, 'css', 'maplibre-gl.css'));
    cpSync(join(work, 'package', 'LICENSE.txt'), join(root, 'js', 'vendor', 'maplibre-gl-LICENSE.txt'));

    patchCoveringTiles(join(root, 'js', 'maplibre-gl.js'));

    for (const file of ['js/maplibre-gl.js', 'js/maplibre-gl-worker.js', 'css/maplibre-gl.css']) {
        console.log(`${file}  ${(statSync(join(root, file)).size / 1024).toFixed(0)} kB`);
    }
    console.log(`MapLibre GL JS ${VERSION} vendored.`);
} finally {
    rmSync(work, { recursive: true, force: true });
}

/**
 * Local patch: coveringTiles() must sort by real distance on mixed zoom levels.
 *
 * The package (6.22.0 included) still compares the map centre, in
 * nominal-zoom tile units, with a tile's own x/y at ITS zoom:
 *
 *     distanceSq: sqrLen([centerPoint[0] - .5 - x, centerPoint[1] - .5 - y])
 *
 * A pitched / terrain view mixes zoom levels (z18 under the camera, z12 at the
 * horizon), so every coarser tile gets a meaningless distance and the load
 * order depends on where on Earth the view is — "the tiles that load first are
 * in the distance". The fix scales each tile centre into the nominal grid
 * first (upstream maplibre/maplibre-gl-js#8494, still open). DetectLab has
 * carried it since 5.24.0; it is re-applied here on every rebuild.
 *
 * The identifiers are the minifier's, so they are read from the bundle itself
 * rather than hard-coded, and the patch fails loudly when the upstream key
 * changes shape (which is the moment to check whether #8494 has landed).
 */
function patchCoveringTiles(file) {
    const source = readFileSync(file, 'utf8');
    const key = /distanceSq:([$\w]+)\(\[([$\w]+)\[0\]-\.5-([$\w]+),([$\w]+)\[1\]-\.5-([$\w]+)\]\)/;
    const found = key.exec(source);
    if (!found) {
        if (source.includes('DetectLab: coveringTiles nearest-first')) return;   // already patched
        throw new Error('coveringTiles sort key not found — check upstream #8494 before re-vendoring');
    }
    if (source.includes('DetectLab: coveringTiles nearest-first')) {
        throw new Error('coveringTiles sort key found next to the DetectLab patch — the bundle was patched twice');
    }
    const [, sqrLen, centre, tileX, , tileY] = found;
    /* `let dz = nominalZ - it.zoom` introduces both names, right before the key. */
    const zoom = /let [$\w]+=([$\w]+)-([$\w]+)\.zoom,/g;
    let nominal = null;
    let tileZoom = null;
    for (let match = zoom.exec(source); match; match = zoom.exec(source)) {
        if (match.index > found.index) break;
        nominal = match[1];
        tileZoom = `${match[2]}.zoom`;
    }
    if (!nominal || !tileZoom) throw new Error('coveringTiles zoom names not found next to the sort key');
    const scale = `Math.pow(2,${nominal}-${tileZoom})`;
    const patched = source.replace(key,
        `/*! DetectLab: coveringTiles nearest-first (upstream #8494) */` +
        `distanceSq:${sqrLen}([${centre}[0]-(${tileX}+.5)*${scale},${centre}[1]-(${tileY}+.5)*${scale}])`);
    if (patched === source) throw new Error('coveringTiles patch did not apply');
    writeFileSync(file, patched);
    console.log('patched coveringTiles: nearest-first on mixed zoom levels (upstream #8494)');
}
