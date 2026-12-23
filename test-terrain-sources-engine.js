'use strict';
// The Sources engine (js/terrain-sources.js) in Node: resolution, validation,
// the search, the query cache, overlap with the view, the coverage tree and
// its link form, the vector-tile decoder and the per-view catalogs — all with
// stand-ins, no network.   node test-terrain-sources-engine.js
const assert = require('assert');
const S = require('./js/terrain-sources.js');

let passed = 0;
const failures = [];
const check = (ok, what) => { if (ok) passed++; else failures.push(what); console.log((ok ? '  ok   ' : '  FAIL ') + what); };
const near = (a, b, tol, what) => { const ok = Math.abs(a - b) <= tol; check(ok, `${what} (${a} vs ${b})`); return ok; };
const section = title => console.log('\n' + title);
const rejects = (fn, what) => { try { fn(); check(false, what); } catch (e) { check(true, what); } };

/* A minimal MVT encoder: one polygon layer, enough for the decoder's tests. */
function varint(v) { const out = []; do { let b = v & 0x7f; v = Math.floor(v / 128); if (v) b |= 0x80; out.push(b); } while (v); return out; }
const tag = (field, wire) => varint((field << 3) | wire);
const bytes = (field, payload) => tag(field, 2).concat(varint(payload.length), payload);
const str = (field, value) => bytes(field, Array.from(Buffer.from(value, 'utf8')));
function mvtTile(layers) {
    const out = [];
    layers.forEach(layer => {
        const keys = [], values = [], features = [];
        layer.features.forEach(f => {
            const k = Object.keys(f.tags);
            const idx = k.map(key => { let i = keys.indexOf(key); if (i < 0) { keys.push(key); i = keys.length - 1; } return i; });
            const packed = [];
            k.forEach((key, i) => {
                let vi = values.findIndex(v => v.value === f.tags[key]);
                if (vi < 0) { values.push({ value: f.tags[key], bytes: str(1, String(f.tags[key])) }); vi = values.length - 1; }
                packed.push(idx[i], vi);
            });
            const commands = [];
            let cx = 0, cy = 0;                                                    // every point is a delta from the last
            f.rings.forEach(ring => {
                commands.push(9, zigzag(ring[0][0] - cx), zigzag(ring[0][1] - cy)); // MoveTo 1
                cx = ring[0][0]; cy = ring[0][1];
                commands.push((ring.length - 1) << 3 | 2);                         // LineTo n-1
                ring.slice(1).forEach(p => { commands.push(zigzag(p[0] - cx), zigzag(p[1] - cy)); cx = p[0]; cy = p[1]; });
                commands.push(15);                                                 // ClosePath
            });
            const g = []; commands.forEach(c => g.push.apply(g, varint(c)));
            const body = [].concat(tag(3, 0), varint(3), bytes(4, g));              // type = POLYGON, geometry
            if (packed.length) {
                const p = []; packed.forEach(v => p.push.apply(p, varint(v)));
                body.push.apply(body, bytes(2, p));
            }
            features.push(bytes(2, body));
        });
        const body = [].concat(str(1, layer.name), ...features, ...keys.map(k => str(3, k)), ...values.map(v => bytes(4, v.bytes)), tag(5, 0), varint(layer.extent || 4096));
        out.push.apply(out, bytes(3, body));
    });
    return new Uint8Array(out);
}
function zigzag(v) { return v >= 0 ? v * 2 : -v * 2 - 1; }
/* The same decoder the browser uses (js/finland-tm35.js exposes it on window). */
function loadDecoder() {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const code = fs.readFileSync(path.join(__dirname, 'js/finland-tm35.js'), 'utf8');
    const sandbox = { window: {}, self: {}, globalThis: {}, console };
    sandbox.window.FinlandTM35 = undefined;
    vm.runInNewContext(code, sandbox);
    const api = sandbox.window.FinlandTM35 || sandbox.FinlandTM35;
    assert(api && typeof api.mvtDecode === 'function', 'finland-tm35.js must expose mvtDecode');
    return api.mvtDecode;
}
const ahn0 = fc => fc.features.find(f => f.properties.source === 'ahn');
const jsonResponse = (body, init) => Object.assign({
    ok: true, status: 200, json: () => Promise.resolve(body), arrayBuffer: () => Promise.resolve(new TextEncoder().encode(JSON.stringify(body)).buffer)
}, init || {});

(async () => {
    section('Ground resolution');
    near(S.gsdFromZoom(18, 0, 256), 0.5972, 0.001, 'one 256 px pixel at z18 on the equator');
    near(S.gsdFromZoom(18, 0, 512), 0.2986, 0.001, 'World hillshade 512 px tiles are half that');
    near(S.gsdFromZoom(15, 60, 256), 2.3887, 0.001, 'z15 at 60° N');
    near(S.gsdFromZoom(15, 0, 256), 4.7773, 0.001, 'z15 on the equator');
    check(S.gsdText(S.sourceGsd({ resolutionM: 0.5 })) === '50 cm/px', 'a declared grid is not an estimate');
    check(S.gsdText(S.sourceGsd({ maxzoom: 17 }, 0)) === '~1.2 m/px (zoom 17)', 'a max zoom gives an estimate');
    check(S.sourceGsd({}) === null, 'neither: nothing to say');
    check(S.coverageGsdMeters({ resolutionM: 2 }, 0) === 2 && S.coverageGsdMeters({}, 0) === Infinity, 'ordering key: declared, else unknown last');

    section('Built-in terrains and the engine source');
    const env = {
        terrainRasterSources: () => ({
            mapterhorn: { label: 'World hillshade', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], tileSize: 512, maxzoom: 18, sparse: true, attribution: '© World hillshade' },
            esri: { label: 'Esri', encoding: 'lerc', tiles: ['https://elevation3d.arcgis.com/{z}/{y}/{x}'], maxzoom: 16 },
            aws: { label: 'AWS', tiles: ['https://s3/{z}/{x}/{y}.png'], maxzoom: 15 },
            maptiler: { label: 'MapTiler', encoding: 'mapbox', tiles: ['https://api.maptiler.com/{z}/{x}/{y}?key=k'], maxzoom: 12 },
            gem15: { label: 'GEM-15', protocol: 'gem15', maxzoom: 13, minzoom: 7 }
        })
    };
    const builtins = S.builtinTerrains(env);
    check(builtins.length === 5 && builtins.map(b => b.id).join() === 'mapterhorn,esri,aws,maptiler,gem15', 'every source of terrainRasterSources() is a row');
    check(builtins.find(b => b.id === 'esri').type === 'lerc' && builtins.find(b => b.id === 'maptiler').type === 'terrainrgb' && builtins.find(b => b.id === 'gem15').type === 'gem15', 'the encoding follows the source');
    check(builtins.find(b => b.id === 'aws').doi === '10.60489/RODA.6W7PSW', 'a built-in carries its citation');
    const engine = S.engineSource({ name: 'Mine', url: 'https://x/{z}/{x}/{y}.png', type: 'terrainrgb', tileSize: 256, maxzoom: 14, minzoom: 3, attribution: 'me' });
    check(engine.encoding === 'mapbox' && engine.tiles.length === 1 && engine.maxzoom === 14 && engine.minzoom === 3, 'a catalog entry becomes what the tile engine reads');
    check(S.engineSource({ name: 'None', url: '' }).tiles.length === 0, 'no address: nothing to read');

    section('Validation');
    const good = S.normalizeTerrainSource({ name: ' Spain ', type: 'terrainrgb', url: 'https://x/{z}/{x}/{y}.png', tileSize: 512, maxzoom: 15, bounds: '-9.5,35.9,4.4,43.9', resolutionM: '5', infoUrl: 'https://example.org' });
    check(good.ok && good.source.name === 'Spain' && good.source.tileSize === 512 && good.source.bounds.join() === '-9.5,35.9,4.4,43.9' && good.source.resolutionM === 5, 'a complete terrain source is accepted and cleaned');
    const bad = S.normalizeTerrainSource({ name: '', type: 'cog', url: 'ftp://x', maxzoom: 40, bounds: '4,3,2,1', resolutionM: -1, infoUrl: 'nope' });
    check(!bad.ok && ['name', 'type', 'url', 'maxzoom', 'bounds', 'resolutionM', 'infoUrl'].every(k => bad.errors[k]), 'every wrong field is named');
    check(S.normalizeTerrainSource({ name: 'T', type: 'tilejson', url: 'https://x/tilejson' }).ok, 'TileJSON takes a plain address');
    check(S.normalizeTerrainSource({ name: 'T', type: 'terrarium', url: 'https://x/{z}/{x}/{y}.png', bounds: '' }).source.bounds === null, 'empty bounds mean worldwide');
    const raster = S.normalizeRasterSource({ name: 'Old map', role: 'overlay', type: 'wms', url: 'https://wms.example/geoserver?service=WMS&request=GetMap&layers=a:b&format=image/png&bbox={bbox-epsg-3857}', maxzoom: 12, opacity: 60, alphaMode: 'multiply', bounds: [1, 2, 3, 4] });
    check(raster.ok && raster.source.url === 'https://wms.example/geoserver' && raster.source.layers === 'a:b' && raster.source.opacity === 60 && raster.source.alphaMode === 'multiply' && raster.source.bounds.join() === '1,2,3,4', 'a WMS overlay is accepted');
    check(!S.normalizeRasterSource({ name: 'x', type: 'wms', url: 'https://wms.example/', layers: '' }).ok, 'a WMS without a layer name is refused');
    check(!S.normalizeRasterSource({ name: 'x', type: 'xyz', url: 'https://x/{z}/{x}.png' }).ok, 'an XYZ template needs y');
    const wms = S.wmsParams('https://view.example/geoserver/wms?service=WMS&version=1.1.1&request=GetMap&layers=msg:rgb&styles=&format=image/png&transparent=true&srs=EPSG:3857&width=256&height=256&bbox={bbox-epsg-3857}&time=2020');
    check(wms.base === 'https://view.example/geoserver/wms' && wms.layers === 'msg:rgb' && wms.transparent && wms.version === '1.1.1' && wms.extra.time === '2020', 'a GetMap template becomes L.tileLayer.wms options');
    await S.resolveTileJson('https://x/tilejson', { fetch: () => Promise.resolve(jsonResponse({ tiles: ['https://x/{z}/{x}/{y}.png'], minzoom: 2, maxzoom: 9, bounds: [1, 2, 3, 4], attribution: '© x' })) })
        .then(r => check(r.url === 'https://x/{z}/{x}/{y}.png' && r.maxzoom === 9 && r.bounds.join() === '1,2,3,4', 'a TileJSON resolves to its first tile template'))
        .catch(() => check(false, 'a TileJSON resolves to its first tile template'));
    await S.resolveTileJson('https://x/tilejson', { fetch: () => Promise.resolve(jsonResponse({ tiles: [] })) })
        .then(() => check(false, 'a TileJSON without tiles is refused'))
        .catch(() => check(true, 'a TileJSON without tiles is refused'));

    section('Compared with World hillshade');
    const verdict = (name, resolutionM) => S.compareWithMapterhorn({ name, resolutionM });
    check(verdict('NLD - AHN', 0.5).verdict === 'finer' && verdict('NLD - AHN', 0.5).theirs === 5, 'a finer national grid');
    check(verdict('ITA - TINITALY', 10).verdict === 'coarser', 'a coarser national grid');
    check(verdict('MEX - INEGI', 15).verdict === 'new' && verdict('MEX - INEGI', 15).theirs === 30, 'where World hillshade falls back to GLO-30');
    check(verdict('Global - SRTM', 30).verdict === 'same' && verdict('Global - SRTM', 90).verdict === 'coarser', 'the global fallback');
    check(verdict('FRA - IGN', 0.5).verdict === 'same', 'the same grid');
    check(verdict('X - Bathymetry 10m', 10).verdict === 'new', 'bathymetry has no counterpart');
    check(verdict('ART - painting', 0.001) === null && verdict('No grid') === null, 'nothing to compare');
    check(S.formatRes(0.5) === '0.5 m' && S.formatRes(115) === '115 m', 'resolutions print without trailing zeros');

    section('Text search');
    const rows = ['ESA WorldCover 10m Land Cover', 'Sentinel-2 cloudless', 'IGN LiDAR HD', 'Strava heatmap'];
    const find = q => S.searchLibrary(rows, r => r, q);
    check(find('landcover').length === 1 && find('land cover').length === 1 && find('land-cover').length === 1, 'separators do not count');
    check(find('sentinel cloudless').length === 1, 'every word must be found');
    check(find('lancover').length === 1, 'a dropped letter still finds it');
    check(find('lidar').length === 1 && find('LIDAR').length === 1, 'case does not matter');
    check(find('strava').length === 1 && find('ign').length === 1, 'an exact word never picks up near misses');
    check(find('').length === rows.length && find('zzzz').length === 0, 'empty query: everything; nonsense: nothing');

    section('Query cache');
    const key = S.bboxKey([10, 20, 11, 21]);
    check(key === S.bboxKey([10.0001, 20.0001, 11.0001, 21.0001]), 'a view nudged by a hair shares its key');
    check(key !== S.bboxKey([10, 20, 12, 22]), 'a different extent is another key');
    let clock = 0, runs = 0;
    const cache = S.createQueryCache({ ttlMs: 100, max: 2, now: () => clock });
    const run = () => { runs++; return Promise.resolve('answer' + runs); };
    check(await cache.get('a', run) === 'answer1' && await cache.get('a', run) === 'answer1' && runs === 1, 'a kept answer is not asked again');
    let release;
    const slow = () => new Promise(resolve => { release = () => resolve('slow'); });
    const first = cache.get('b', slow), second = cache.get('b', slow);
    check(runs === 1, 'a running query is shared');
    release();
    check(await first === 'slow' && await second === 'slow', 'both callers get the same answer');
    const ctrl = new AbortController();
    const waiting = cache.get('c', () => new Promise(() => {}), ctrl.signal);
    ctrl.abort();
    await waiting.then(() => check(false, 'an aborted caller is let go'), e => check(e.name === 'AbortError', 'an aborted caller is let go'));
    clock = 200;
    check(await cache.get('a', run) === 'answer2', 'an answer older than the TTL is asked again');
    await cache.get('d', () => Promise.resolve('d')).catch(() => {});
    await cache.get('e', () => Promise.resolve('e')).catch(() => {});
    check(cache.size === 2, 'the cache keeps at most its budget');
    check(await cache.get('x', () => Promise.reject(new Error('boom'))).then(() => false, () => true) && cache.peek('x') === undefined, 'a failed query is not kept');

    section('Overlap with the view');
    const view = [10, 20, 11, 21], centre = [10.5, 20.5];
    const inside = S.overlapStats(S.rect([10.2, 20.2, 10.8, 20.8]), view, centre);
    check(inside && near(inside.cover, 0.36, 1e-9, 'cover') && near(inside.inView, 1, 1e-9, 'inView') && inside.atCentre, 'a footprint inside the view: all of it in view');
    const around = S.overlapStats(S.rect([9, 19, 12, 22]), view, centre);
    check(around && near(around.cover, 1, 1e-9, 'cover') && near(around.inView, 1 / 9, 1e-9, 'inView') && around.atCentre, 'a footprint around the view: all of the view covered');
    const half = S.overlapStats(S.rect([10.5, 20, 11.5, 21]), view, centre);
    check(half && near(half.cover, 0.5, 1e-9, 'cover') && near(half.inView, 0.5, 1e-9, 'inView') && near(half.iou, 1 / 3, 1e-9, 'iou') && half.atCentre, 'half in, half out');
    const edge = S.overlapStats(S.rect([11, 20, 12, 21]), view, centre);
    check(edge && near(edge.cover, 0, 1e-9, 'cover') && !edge.atCentre, 'touching the edge is not covering');
    check(S.overlapStats({ type: 'Point', coordinates: [10.5, 20.5] }, view, centre) === null, 'a point has no area');
    const multi = S.overlapStats({ type: 'MultiPolygon', coordinates: [S.rect([10, 20, 10.5, 20.5]).coordinates, S.rect([10.5, 20.5, 11, 21]).coordinates] }, view, centre);
    check(multi && near(multi.cover, 0.5, 1e-9, 'cover') && near(multi.inView, 1, 1e-9, 'inView'), 'a multipolygon adds its parts up');
    const hole = { type: 'Polygon', coordinates: [S.rect([10, 20, 11, 21]).coordinates[0], S.rect([10.4, 20.4, 10.6, 20.6]).coordinates[0]] };
    check(S.overlapStats(hole, view, centre) && !S.overlapStats(hole, view, centre).atCentre, 'the centre inside a hole is not covered');
    const far = S.itemOverlapStats([179, 10, 180, 11], null, [179.5, 10.2, 180.5, 10.8], [179.7, 10.5]);
    check(far && far.cover > 0.5, 'a footprint on the other side of the antimeridian');
    check(S.overlapPct(1) === '100%' && S.overlapPct(0.004) === '<1%' && S.overlapPct(0.37) === '37%', 'shares print as the lists show them');
    check(S.overlapLabel(half) === 'IoU 33% · covers 50% of the view' && S.overlapLabel(inside) === 'IoU 36% · 100% of it in view, 36% of the view', 'the label names the more telling half');

    section('The coverage tree');
    const defs = [
        { id: 'lidar.nl-ahn', group: 'lidar', kind: 'dynamic', title: { en: 'Netherlands · AHN', ro: 'Țările de Jos · AHN' }, bounds: [[50.65, 3.2], [53.7, 7.25]], maxNativeZoom: 19, tileSize: 256 },
        { id: 'hist.austrian', group: 'hist-free', kind: 'xyz', title: { en: 'Austrian map 1860' }, bounds: [[20.5, 10.9], [20.9, 11.5]], maxNativeZoom: 16 },
        { id: 'premium.walachia-1855', group: 'hist-premium', kind: 'xyz', title: { en: 'Valahia 1855' }, bounds: [[43.6, 25.0], [45.3, 28.0]] },
        { id: 'uat.uat', group: 'uat', kind: 'wms', title: { en: 'UAT' }, bounds: [[20, 10], [22, 12]], maxNativeZoom: 16 },
        { id: 'base.imagery', group: 'base', kind: 'xyz', title: { en: 'Imagery' } },
        { id: 'sat.vhr-2012', group: 'sat-hist', kind: 'wms', title: { en: 'Satellite 2012 (Copernicus VHR)' }, bounds: [[34, -25], [72, 45]] }
    ];
    const ctx = {
        terrains: [{ id: 't1', name: 'My DEM', type: 'terrarium', bounds: [1, 2, 3, 4], maxzoom: 12 }, { id: 't2', name: 'World', type: 'terrarium' }],
        rasters: [{ id: 'r1', name: 'My overlay', role: 'overlay', type: 'xyz', bounds: [10, 20, 11, 21], maxzoom: 18 }],
        defs, lang: 'ro', groupLabel: d => ({ 'hist-free': 'Hărți istorice', 'hist-premium': 'Hărți istorice premium', uat: 'UAT', 'sat-hist': 'Satelit istoric' }[d.group] || d.group)
    };
    const groups = S.coverageGroups(ctx);
    const keys = groups.map(g => g.key);
    check(['mapterhorn', 'national', 'library', 'yourTerrain', 'yourBasemaps', 'basemapLibrary', 'layers', 'histLayers', 'qms', 'allmaps'].every(k => keys.includes(k)), 'every group of the three sections is there');
    check(groups.filter(g => g.section === 'Terrain').length === 4 && groups.filter(g => g.section === 'Static').length >= 3 && groups.filter(g => g.section === 'Historical').length >= 4, 'the sections hold the groups');
    const national = groups.find(g => g.key === 'national');
    check(national.leaves.length === 1 && national.leaves[0].label === 'Țările de Jos · AHN' && national.leaves[0].useAs === 'layer', 'a registry layer is a leaf, in the page language');
    check(groups.find(g => g.key === 'yourTerrain').leaves.length === 1, 'a source without bounds has no footprint');
    check(groups.find(g => g.key === 'layers').leaves.length === 0 && groups.some(g => g.parent === 'layers' && g.key === 'reg:uat'), 'the layer groups hang under DetectLab layers');
    check(groups.some(g => g.parent === 'histLayers' && g.key === 'hist:hist-free') && groups.some(g => g.parent === 'histLayers' && g.key === 'hist:sat-hist'), 'historical groups hang under the historical root');
    check(S.findLeaf(groups, 'reg:hist.austrian').year === 1860 && S.findLeaf(groups, 'reg:premium.walachia-1855').year === 1855 && S.findLeaf(groups, 'reg:sat.vhr-2012').year === 2012, 'a year in the title is the leaf\'s year');
    check(!S.findLeaf(groups, 'reg:base.imagery') && !S.findLeaf(groups, 'reg:uat.uat') === false, 'a worldwide basemap has no footprint; a bounded layer has one');
    check(S.groupLeaves(groups, 'layers').length === 1 && S.groupLeaves(groups, 'histLayers').length === 3, 'leaves of a group include its children\'s');
    check(S.coverageGroupOfLeaf(groups, 'reg:uat.uat').key === 'reg:uat' && S.coverageGroupOfLeaf(groups, 'reg:uat.uat').root === 'layers' && S.coverageGroupOfLeaf(groups, 'reg:hist.austrian').root === 'histLayers' && S.coverageGroupOfLeaf(groups, 'mapterhorn').key === 'mapterhorn', 'a leaf knows its group and the top group it sits under');
    check(S.coverageSourcePrefix('lib:x', 'IGN LiDAR') === 'Terrain library · ' && S.coverageSourcePrefix('mapterhorn', 'World hillshade coverage') === '', 'the prefix is dropped when the label already names the source');

    section('The selection in a link');
    const libLeaves = S.groupLeaves(groups, 'library').map(l => l.id);
    const selected = ['mapterhorn'].concat(libLeaves, ['reg:uat.uat']);
    const link = S.serializeSelection(selected, groups);
    check(link === 'mapterhorn,library,layers', 'a wholly selected group folds into its key: ' + link);
    check(JSON.stringify(S.parseSelection(link, groups)) === JSON.stringify(selected), 'and unfolds to the same leaves');
    const some = libLeaves.slice(1);
    check(S.serializeSelection(some, groups) === some.join(','), 'a partly selected group spills its leaves out');
    check(S.parseSelection('reg:uat.uat,unknown', groups).join() === 'reg:uat.uat,unknown', 'an unknown id is kept, not dropped');
    check(S.parseSelection('', groups).length === 0 && S.serializeSelection([], groups) === '', 'nothing selected: empty');

    section('Footprints and what they hold for the view');
    const drawn = await Promise.all(['reg:uat.uat', 'raster:r1', 'reg:hist.austrian', 'reg:lidar.nl-ahn'].map(async id => ({ leaf: id, features: (await S.loadCoverageFeatures(id, groups)).features })));
    check(drawn[0].features.length === 1 && drawn[0].features[0].properties.overlay === 'reg:uat.uat' && drawn[0].features[0].geometry.type === 'Polygon', 'a bounded leaf is one rectangle');
    check((await S.loadCoverageFeatures('mapterhorn', groups)).features.length === 0, 'a per-view catalog has no static footprint');
    const inView = S.coverageInView(drawn, groups, view, centre);
    check(inView.length === 3 && inView.map(h => h.overlay).join() === 'raster:r1,reg:uat.uat,reg:hist.austrian', 'only what touches the view, best match first');
    check(inView[0].stats.atCentre && near(inView[0].stats.iou, 1, 1e-9, 'iou'), 'the overlay the size of the view scores 1');
    check(inView[0].useAs === 'overlay' && inView[0].useId === 'r1' && inView[0].group.key === 'yourBasemaps', 'a row knows what Use does and where it sits');
    check(inView[2].year === 1860 && inView[2].group.key === 'hist:hist-free' && inView[2].group.root === 'histLayers' && inView[2].useAs === 'layer', 'a historical sheet carries its year and its group');
    const shifted = S.coverageInView(drawn, groups, [10.8, 20.4, 11.4, 20.8], [11.1, 20.6]);
    check(shifted.length === 3 && shifted.filter(h => h.stats.atCentre).map(h => h.overlay).sort().join() === 'reg:hist.austrian,reg:uat.uat', 'a footprint in the view but away from its centre is listed, and left out when only the centre counts');
    check(await S.loadCoverageFeatures('reg:uat.uat', groups) === await S.loadCoverageFeatures('reg:uat.uat', groups), 'the same leaf answers the same footprints');

    section('Counts, filters and orders');
    check(S.formatItemCount(S.aggregateItems([{ loading: false, done: 12 }, { loading: false, done: 30 }])) === '42', 'done leaves add up');
    check(S.formatItemCount(S.aggregateItems([{ loading: false, done: 12 }, { loading: true, done: 5, total: 75 }])) === '17/87', 'a loading leaf reads done/total');
    check(S.formatItemCount(S.aggregateItems([{ loading: true, done: 0 }])) === '0/0+', 'a leaf with no total yet keeps the sum open');
    check(S.formatItemCount(S.aggregateItems([null, null])) === '' && S.footprintLeafItems(false, true, 3) === null, 'nothing switched on: no count');
    check(S.footprintLeafItems(true, false, undefined) === null && S.footprintLeafItems(true, true, 3).loading, 'a leaf drawn from tiles has no count');
    check(S.formatItemCount(S.footprintLeafItems(true, false, 12)) === '12' && S.formatItemCount(S.footprintLeafItems(true, true, 3)) === '0/0+', 'one leaf that answered shows its own count');
    const hits = inView.concat([
        { label: 'Old sheet 1739', detail: 'map', group: { key: 'hist:hist-free', label: 'Hărți istorice' }, gsdM: 2, dateMs: Date.UTC(1739, 0, 1), dateApprox: true, stats: { cover: 0.1, inView: 0.9, iou: 0.1, atCentre: false }, thumb: 'https://x/t.jpg' },
        { label: 'No year', detail: 'x', group: { key: 'yourBasemaps', label: 'Your' }, gsdM: 5, stats: { cover: 0.2, inView: 0.2, iou: 0.11, atCentre: false } }
    ]);
    check(S.filterCoverage(hits, { text: '', groups: [], dated: false, withPicture: false, usable: false, minCover: 0, minInView: 0 }).length === 5, 'no filter: everything');
    check(S.filterCoverage(hits, { text: 'sheet', groups: [], dated: false, withPicture: false, usable: false, minCover: 0, minInView: 0 }).length === 1, 'words filter the rows');
    check(S.filterCoverage(hits, { text: '', groups: ['yourBasemaps'], dated: false, withPicture: false, usable: false, minCover: 0, minInView: 0 }).length === 2, 'a source filter keeps its group');
    check(S.filterCoverage(hits, { text: '', groups: [], dated: true, withPicture: false, usable: false, minCover: 0, minInView: 0 }).length === 2, 'dated only');
    check(S.filterCoverage(hits, { text: '', groups: [], dated: false, withPicture: true, usable: false, minCover: 0, minInView: 0 }).length === 1, 'with a picture only');
    check(S.filterCoverage(hits, { text: '', groups: [], dated: false, withPicture: false, usable: true, minCover: 0, minInView: 0 }).length === 3, 'usable only');
    check(S.filterCoverage(hits, { text: '', groups: [], dated: false, withPicture: false, usable: false, minCover: 0.5, minInView: 0 }).length === 2, 'covers at least half the view');
    check(S.sortCoverage(hits, 'date-asc')[0].label === 'Old sheet 1739' && S.sortCoverage(hits, 'date-asc')[1].label === 'Austrian map 1860' && S.sortCoverage(hits, 'date-asc')[4].label === 'No year', 'oldest first, undated last');
    check(S.sortCoverage(hits, 'date-desc')[4].label === 'No year', 'newest first puts the undated last as well');
    check(S.sortCoverage(hits, 'gsd')[0].label === 'My overlay' && S.sortCoverage(hits, 'name')[0].label === 'Austrian map 1860', 'finest first; by name');
    check(S.hitGroups(hits).length === 3 && S.hitGroups(hits)[0].count === 2, 'the list\'s groups with their counts');
    check(S.coverageResultsKind(hits) === 'other' && S.coverageResultsKind([hits[2]]) === 'oldMaps' && S.coverageResultsKind([{ group: { key: 'a', root: 'library' }, useAs: 'terrain' }, { group: { key: 'b', root: 'mapterhorn' } }]) === 'terrain', 'what a list mostly holds');
    const defaults = S.coverageResultsDefaults('oldMaps', {}, { sort: 'match' }, true);
    check(defaults.view === 'grid' && defaults.large && defaults.sort === 'date-asc', 'a gallery of old maps opens as a grid, oldest first');
    check(S.coverageResultsDefaults('terrain', { sort: 'name' }, { sort: 'match' }, false).sort === 'name', 'a pick this session wins');

    section('Vector tiles');
    const decode = loadDecoder();
    const tile = mvtTile([{ name: 'coverage', extent: 4096, features: [
        { tags: { source: 'ahn' }, rings: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]]] },
        { tags: { source: 'glo30' }, rings: [[[100, 100], [300, 100], [300, 300], [100, 300], [100, 100]]] }
    ] }]);
    const decoded = decode(tile.buffer.slice(tile.byteOffset, tile.byteOffset + tile.byteLength));
    check(decoded.layers.length === 1 && decoded.layers[0].features.length === 2 && decoded.layers[0].features[0].tags.source === 'ahn', 'the test tile decodes');
    const features = S.mvtFeatures(tile, 2, 1, 1, decode);
    check(features.length === 2 && features[0].properties.source === 'ahn' && features[1].properties.source === 'glo30', 'every polygon becomes a feature with its tags');
    near(features[0].geometry.coordinates[0][0][0], -90, 1e-9, 'the tile z2/x1 starts at 90° W');
    near(features[0].geometry.coordinates[0][0][1], 66.5133, 1e-3, 'the tile\'s north edge at z2, y1');
    near(features[0].geometry.coordinates[0][2][1], 0, 1e-9, 'the tile\'s south edge is the equator');
    const withHole = S.mvtFeatures(mvtTile([{ name: 'coverage', features: [{ tags: { source: 'x' }, rings: [
        [[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]],
        [[1000, 1000], [1000, 3000], [3000, 3000], [3000, 1000], [1000, 1000]]
    ] }] }]), 0, 0, 0, decode);
    check(withHole[0].geometry.type === 'Polygon' && withHole[0].geometry.coordinates.length === 2, 'a counter-clockwise ring inside a clockwise one is its hole');
    check(S.mvtFeatures(new Uint8Array(0), 0, 0, 0, decode).length === 0, 'an empty tile has no features');

    section('World hillshade coverage for a view');
    const attribution = [{ source: 'ahn', name: 'AHN', producer: 'Rijkswaterstaat', license: 'CC BY 4.0', resolution: 0.5, website: 'https://www.ahn.nl/' }, { source: 'glo30', name: 'Copernicus GLO-30', producer: 'ESA', license: 'open', resolution: 30 }];
    const coverageEnv = {
        fetch: url => { check(url === 'https://download.mapterhorn.com/attribution.json', 'the attribution table is asked once'); return Promise.resolve(jsonResponse(attribution)); },
        fetchBytes: url => {
            const m = /coverage\/(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(url);
            check(!!m, 'a coverage tile address');
            if (Number(m[1]) !== 2) return Promise.resolve({ missing: true });
            return Promise.resolve({ data: tile.buffer.slice(tile.byteOffset, tile.byteOffset + tile.byteLength) });
        },
        mvtDecode: decode
    };
    const coverage = await S.loadMapterhornCoverage([-90, 0.0001, -0.0001, 66.5], { env: coverageEnv, zoom: 2 });
    check(coverage.features.length === 2, 'the tiles of the view are decoded');
    check(ahn0(coverage).properties.useAs === 'terrain' && ahn0(coverage).properties.useId === 'mapterhorn', 'a covered area offers World hillshade as its terrain');
    const ahn = ahn0(coverage);
    check(ahn.properties.label === 'AHN' && ahn.properties.detail.includes('Rijkswaterstaat') && ahn.properties.resolutionM === 0.5 && !ahn.properties.hollow, 'a national source carries its attribution');
    check(coverage.features.find(f => f.properties.source === 'glo30').properties.hollow, 'the Copernicus fallback is hollow');
    await S.loadMapterhornCoverage([-90, 0.0001, -0.0001, 66.5], { env: coverageEnv, zoom: 9 })
        .then(fc => check(fc.features.length === 2, 'a zoom the pyramid has no tile for falls back to the one it has'))
        .catch(() => check(false, 'a zoom the pyramid has no tile for falls back to the one it has'));
    await S.loadMapterhornCoverage([0, 0, 1, 1], { env: Object.assign({}, coverageEnv, { fetchBytes: () => Promise.resolve({ missing: true }) }), zoom: 9 })
        .then(fc => check(fc.features.length === 0, 'a view with no coverage tiles answers empty, not an error'))
        .catch(() => check(false, 'a view with no coverage tiles answers empty, not an error'));
    await S.loadMapterhornCoverage([0, 0, 1, 1], { env: Object.assign({}, coverageEnv, { mvtDecode: null }), zoom: 9 })
        .then(() => check(false, 'without a decoder the catalog says so'))
        .catch(e => check(/decoder/.test(e.message), 'without a decoder the catalog says so'));

    section('NextGIS QMS');
    const qmsEnv = { fetch: url => {
        check(url.startsWith('https://qms.nextgis.com/api/v1/geoservices/?intersects_extent=POLYGON'), 'the view is sent as a WKT polygon');
        check(url.includes('cumulative_status=works'), 'only working services');
        return Promise.resolve(jsonResponse({ next: null, results: [
            { id: 7, name: 'Town plan', type: 'tms', extent: 'SRID=4326;POLYGON((10.2 20.2,10.8 20.2,10.8 20.8,10.2 20.8,10.2 20.2))' },
            { id: 8, name: 'Whole world', type: 'wms', extent: 'SRID=4326;POLYGON((-180 -85,180 -85,180 85,-180 85,-180 -85))' },
            { id: 9, name: 'Broken', type: 'wmts', extent: 'SRID=4326;POLYGON((10 20,11 20,11 21,10 21,10 20))' },
            { id: 10, name: 'No extent', type: 'tms', extent: null }
        ] }));
    } };
    const qms = await S.loadQmsCoverage(view, { env: qmsEnv });
    check(qms.features.length === 1 && qms.features[0].properties.overlay === 'qms:7' && qms.features[0].properties.useId === '7', 'only a working TMS/WMS sized to the zoom is listed');
    check(qms.features[0].properties.hollow && qms.features[0].properties.detail.includes('TMS'), 'a QMS footprint is an outline');
    check(S.parseQmsExtent('SRID=4326;MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((2 2,3 2,3 3,2 2)))').length === 2, 'a multipolygon extent parses');
    check(S.parseQmsExtent('POINT(1 2)') === null, 'anything else is not an extent');
    const detail = await S.loadQmsDetail(7, { env: { fetch: url => { check(url === 'https://qms.nextgis.com/api/v1/geoservices/7/', 'the service record is asked by id'); return Promise.resolve(jsonResponse({ id: 7, name: 'Town plan', type: 'tms', url: 'https://tiles.example/{z}/{x}/{y}.png', z_min: 3, z_max: 17, y_origin_top: true, copyright_text: '© Town', license_name: 'CC BY' })); } } });
    check(detail.url === 'https://tiles.example/{z}/{x}/{y}.png' && detail.maxzoom === 17 && detail.attribution === '© Town' && detail.provider === 'qms', 'a QMS record becomes a source of your own');

    section('Allmaps');
    const mapFeature = (id, title, ring) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { id: 'https://annotations.allmaps.org/maps/' + id, resource: { id: 'https://www.davidrumsey.com/luna/servlet/iiif/' + id + '/canvas', provider: [{ label: { en: ['Rumsey'] } }], partOf: [{ label: { en: [title] } }] }, _allmaps: { area: 25000000, scale: 4000 }, modified: '2026-01-02' } });
    const allmapsEnv = { fetch: url => {
        check(url.startsWith('https://annotations.allmaps.org/maps.geojson?'), 'the maps endpoint is asked');
        check(/intersects=20\.\d+,10\.\d+,21\.\d+,11\.\d+/.test(decodeURIComponent(url)), 'the box is latitude first');
        return Promise.resolve(jsonResponse({ type: 'FeatureCollection', features: [mapFeature('a1', 'Plan de Paris 1739', [[10.2, 20.2], [10.6, 20.2], [10.6, 20.6], [10.2, 20.2]]), mapFeature('a1', 'Plan de Paris 1739', [[10.2, 20.2], [10.6, 20.2], [10.6, 20.6], [10.2, 20.2]])] }));
    } };
    const allmaps = await S.loadAllmapsCoverage('allmapsRumsey', view, { env: allmapsEnv });
    check(allmaps.features.length === 1, 'the same map twice is listed once');
    const p = allmaps.features[0].properties;
    check(p.label === 'Rumsey · Plan de Paris 1739' && p.year === 1739 && p.useAs === 'overlay' && p.hollow && p.thumb.endsWith('/full/!256,256/0/default.jpg'), 'an old map: title, year, thumbnail, usable as an overlay');
    check(p.url === 'https://www.davidrumsey.com/luna/servlet/detail/a1' && near(p.resolutionM, 0.00025, 1e-9, 'scale'), 'its page and its scale');
    check(S.allmapsMeta.get('a1').annotationUrl === 'https://annotations.allmaps.org/maps/a1', 'its annotation is kept for Use');
    check(S.allmapsTileUrl('https://annotations.allmaps.org/maps/a1') === 'https://allmaps.xyz/{z}/{x}/{y}.png?url=https%3A%2F%2Fannotations.allmaps.org%2Fmaps%2Fa1', 'the tile address that draws it');

    section('Data provenance at a point');
    check(S.lngLatToTile(10.5, 20.5, 5).x === 16 && S.lngLatToTile(10.5, 20.5, 5).y === 14, 'the slippy tile of a point');
    check(S.lngLatToTile(0, 0, 0).x === 0 && S.lngLatToTile(180, 90, 3).x === 7 && S.lngLatToTile(180, 90, 3).y === 0, 'the tile is clamped to the pyramid');
    const awsEnv = { fetch: (url, init) => {
        check(url.startsWith('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'), 'the AWS tile is asked');
        check(init && init.credentials === 'omit', 'without credentials');
        if (/\/5\/16\/14\.png$/.test(url)) return Promise.resolve({ ok: true, status: 200, headers: { get: h => h === 'x-amz-meta-x-imagery-sources' ? 'srtm/srtm_20_04.tif, ned13/ned13_1arcsec.tif, gmted/gmted_mea075.tif, unknown/x.tif' : null }, body: { cancel: () => { check(true, 'only the status is wanted: the body is dropped'); } } });
        return Promise.resolve({ ok: false, status: 404, headers: { get: () => null } });
    } };
    const aws = await S.fetchProvenance('aws', 10.5, 20.5, 5, awsEnv);
    check(aws.kind === 'aws' && aws.tile.z === 5, 'the tile at the requested zoom');
    check(aws.sources.map(s => s.name).join('|') === 'USGS 3DEP / NED (USA)|SRTM|GMTED2010 (coarse, low-zoom global fill)|unknown', 'the mosaicked datasets, finest first');
    check(aws.sources[2].resolutionM === 231, 'GMTED reads its arc-seconds from the file name');
    const provEnv = { fetch: url => url.includes('attribution.json') ? Promise.resolve(jsonResponse(attribution)) : Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(tile.buffer.slice(tile.byteOffset, tile.byteOffset + tile.byteLength)) }), mvtDecode: decode };
    const prov = await S.fetchProvenance('mapterhorn', 10.5, 20.5, 2, provEnv);
    check(prov.kind === 'mapterhorn' && prov.sources.map(s => s.code).join() === 'ahn,glo30' && prov.sources[0].attribution.producer === 'Rijkswaterstaat', 'World hillshade: the sources of the tile, joined with their attribution');
    check(S.provenanceKind({ id: 'aws' }) === 'aws' && S.provenanceKind({ id: 'esri' }) === null, 'only the two open sources publish a lookup');
    await S.fetchProvenance('esri', 0, 0, 5, {}).then(() => check(false, 'another source says it has none'), e => check(/no per-location lookup/.test(e.message), 'another source says it has none'));

    section('Source info');
    const entry = { name: 'World hillshade', type: 'terrarium', url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp', tileSize: 512, maxzoom: 18 };
    const rows2 = S.tileUrlRows(entry);
    check(rows2.length === 2 && rows2[0].value === entry.url && rows2[1].value.includes('<Service name="TMS">') && rows2[1].value.includes('<BlockSizeX>512</BlockSizeX>'), 'a tile URL and the tile service GDAL reads it through');
    check(S.tileUrlRows({ url: 'ion/1' }).length === 0, 'a protocol source has no tile address to copy');
    const cmd = S.gdalCommand(entry, view);
    check(cmd.startsWith('gdal_translate -outsize 2048 0 -projwin 10 21 11 20 -projwin_srs EPSG:4326 "<GDAL_WMS>') && cmd.includes('--calc="(A*256+B+C/256)-32768"'), 'the GDAL command for the view, with the Terrarium decode step');
    check(S.gdalCommand({ type: 'terrainrgb', url: 'https://x/{z}/{x}/{y}.png', maxzoom: 14 }, view).includes('(A*256+B+C/256)*0.1-10000'), 'Terrain-RGB decodes with its own formula');
    check(S.gdalCommand({ type: 'lerc', url: 'https://x/{z}/{y}/{x}' }, view).split('\n').length === 1, 'a codec GDAL reads natively needs no decode step');
    const wmsEntry = S.normalizeRasterSource({ name: 'Snow', type: 'wms', role: 'overlay', url: 'https://view.example/geoserver/wms?service=WMS&version=1.1.1&request=GetMap&layers=msg:rgb&styles=&format=image/png&transparent=true&srs=EPSG:3857&bbox={bbox-epsg-3857}&time=2020', maxzoom: 9 }).source;
    check(S.tileUrlRows(wmsEntry)[0].value === 'https://view.example/geoserver/wms?service=WMS&request=GetMap&layers=msg:rgb&styles=&format=image/png&transparent=true&version=1.1.1&width=256&height=256&srs=EPSG:3857&bbox={bbox-epsg-3857}&time=2020', 'a WMS source shows the GetMap template to copy');
    check(S.gdalCommand(wmsEntry, view).startsWith('gdal_translate -of GTiff -projwin 10 21 11 20 -projwin_srs EPSG:4326 "WMS:https://view.example/geoserver/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=msg:rgb&STYLES=&SRS=EPSG:3857&FORMAT=image/png&BBOX=1113194.908,2273030.927,1224514.399,2391878.588"'), 'and the GDAL WMS command for the view');
    check(S.attributionText('Tiles &copy; Esri &mdash; Source: Esri, <b>USDA</b> &amp; USGS') === 'Tiles © Esri — Source: Esri, USDA & USGS', 'the credit line as plain text');

    console.log(`\n${passed} checks passed, ${failures.length} failed`);
    if (failures.length) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
