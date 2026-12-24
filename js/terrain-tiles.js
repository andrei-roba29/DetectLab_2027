/* Numeric elevation overlays. A GridLayer with createTile(coords, done) also
 * works with the existing 3D canvas mirror without a second tile service. */
(() => {
    'use strict';
    const size = 256;
    const cache = new Map();
    // Terrain Viewer's LayerOrderSlots, bottom to top. The first analysis
    // and relief effects (slope and LRM) keep the original pane names.
    const order = [
        'local',
        'hypsometry',
        'analysis',
        'aspect',
        'tri',
        'curvature',
        'tpi',
        'relief',
        'difference',
        'roughness',
        'shape',
        'blobness',
        'ratio',
        'orientation',
        'svf',
        'openness',
        'dominance',
        'shade',
        // The Romanian LiDAR layers of the Hillshade row (js/lidar-hillshade.js),
        // drawn over the row's own hillshade.
        'lidar',
        'matcap',
        'lighting',
        'highlights',
        'materials',
        'contours'
    ];

    // The Sources section's own terrain sources (js/terrain-sources-ui.js),
    // already in the shape the engine reads, keyed by their catalog id.
    function withCustom(result) {
        const custom = typeof window.terrainCustomSources === 'function' ? window.terrainCustomSources() : null;
        if (custom) Object.keys(custom).forEach((id) => { if (!result[id]) result[id] = custom[id]; });
        return result;
    }
    // Worldwide raster sources in Terrain Viewer f687dc8. Reuse DetectLab's
    // configured AWS and MapTiler templates. API keys never enter worker jobs.
    function sources() {
        const registry = window.DetectLabLayers;
        const configured = registry.terrainSource();
        const aws = registry.TERRAIN_PROVIDERS?.['aws-terrarium'];
        if (!aws) return withCustom({ configured });
        const result = {
            mapterhorn: {
                sparse: true,
                label: 'World hillshade',
                tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
                tileSize: 512,
                maxzoom: 18,
                attribution: '© World hillshade · mapterhorn.com'
            },
            esri: {
                label: 'Esri World Elevation · LERC',
                tileSize: 256,
                encoding: 'lerc',
                maxzoom: 16,
                tiles: [
                    'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/TopoBathy3D/ImageServer/tile/{z}/{y}/{x}'
                ],
                attribution:
                    'Esri World Elevation · Vantor, Airbus DS, USGS, NGA, NASA, CGIAR, GEBCO, LINZ, Ordnance Survey'
            },
            aws: { ...aws, label: 'AWS Terrain · Mapzen' }
        };
        const cfg = registry.config?.().terrain || {};
        if (cfg.mapboxKey)
            result.mapbox = {
                label: 'Mapbox Terrain-RGB',
                tileSize: 256,
                maxzoom: 14,
                encoding: 'mapbox',
                attribution: '© Mapbox',
                tiles: [
                    'https://api.mapbox.com/v4/mapbox.terrain-rgb/{z}/{x}/{y}.png?access_token=' +
                        encodeURIComponent(cfg.mapboxKey)
                ]
            };
        const tilerKey = cfg.maptilerKey || (cfg.provider === 'maptiler' && cfg.key);
        if (tilerKey) {
            const spec = registry.TERRAIN_PROVIDERS.maptiler;
            result.maptiler = {
                ...spec,
                tiles: spec.tiles.map((t) => t.replace('{key}', encodeURIComponent(tilerKey)))
            };
        }
        if (cfg.cesiumIonKey)
            result.cesium = {
                label: 'Cesium World Terrain · ellipsoid',
                maxzoom: 16,
                attribution: 'Cesium ion · World Terrain',
                protocol: 'cesium',
                load: (coords) => window.terrainGlobal.ionTile(coords, cfg.cesiumIonKey)
            };
        result.gem15 = {
            label: 'GEM-15 DTM · z7+',
            minzoom: 7,
            maxzoom: 13,
            attribution: 'Google Research · GEM-15 DTM (experimental), CC BY 4.0',
            protocol: 'gem15',
            load: (coords) => window.terrainGlobal.gemTile(coords)
        };
        // The 3D view's own provider, when it is not one of the entries above
        // already (World hillshade is the default there and here) or when its tiles
        // were overridden.
        if (
            !configured.missingKey &&
            (cfg.tiles?.length ||
                (!result[configured.provider] && !['aws-terrarium', 'maptiler'].includes(configured.provider)))
        )
            result.configured = configured;
        return withCustom(result);
    }
    window.terrainRasterSources = sources;
    /* The pyramid levels a set of effects reads besides the tile's own grid
     * (js/terrain-kernels.js): LRM's smoothed ancestor, the far rings of a
     * fast SVF / openness and the levels of the dominance annulus. */
    const octave = (r) => Math.max(1, Math.min(6, Math.round(Math.log2(r))));
    function octavesFor(needed, settings) {
        const octaves = new Set();
        for (const k of needed) {
            const p = settings[k];
            if (!p) continue;
            /* Pixels (fast): the single octave of the pixel radius.
               Metres (Gaussian): every level — the radius in pixels moves
               with the zoom, so the kernel blends whichever pair brackets
               it at the tile's own ground resolution; the ancestor grids
               are cached and shared between neighbouring tiles. */
            if (k === 'lrm')
                if (p.smoothingMode === 'pixels') octaves.add(octave(p.radius));
                else for (let l = 1; l <= 6; l++) octaves.add(l);
            if (k === 'dominance') for (let l = octave(p.inner); l <= octave(p.radius); l++) octaves.add(l);
            if ((k === 'svf' || k === 'openness') && p.precision === 'fast' && p.radius > 8)
                for (let l = 4; l <= Math.max(4, octave(p.radius)); l++) octaves.add(l);
        }
        return octaves;
    }
    /* The halo (pixels of the neighbouring tiles) the widest kernel needs. */
    function haloFor(needed, settings, gridOnly) {
        if (gridOnly) return 0;
        return Math.max(
            ...needed.map((key) => {
                if (['elevation', 'difference', 'lrm', 'dominance'].includes(key)) return 0;
                if (settings[key]?.precision === 'fast') return Math.min(8, settings[key].radius);
                if (['ratio', 'orientation', 'blobness'].includes(key)) return 2;
                return settings[key]?.radius || 1;
            })
        );
    }
    /* The ancestor grids of a tile at the levels `octaves` names. */
    async function pyramid(source, coords, octaves) {
        const rings = {};
        await Promise.all(
            [...octaves].map(async (l) => {
                const level = Math.max(0, Math.min(l, coords.z - (source.minzoom || 0))),
                    scale = 2 ** level;
                const ancestor = { x: coords.x >> level, y: coords.y >> level, z: coords.z - level };
                const data = await padded(source, ancestor, 1);
                rings[l] = {
                    padded: data,
                    stride: size + 2,
                    scale,
                    xOffsetTiles: coords.x % scale,
                    yOffsetTiles: coords.y % scale
                };
            })
        );
        return rings;
    }
    const textures = new Map();
    /** One image through an <img> element — the fallback for imagePixels(). */
    async function elementImage(url) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = url;
        let timer;
        try {
            await Promise.race([
                img.decode(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        img.removeAttribute('src');
                        reject(Error('Tile timeout'));
                    }, 12000);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
        return img;
    }
    /** One image as a decoded bitmap, fetched the way the 3D map fetches its
     *  own tiles. */
    async function fetchBitmap(url) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timer;
        try {
            const res = await Promise.race([
                fetch(url, controller ? { signal: controller.signal } : undefined),
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        if (controller) controller.abort();
                        reject(Error('Tile timeout'));
                    }, 12000);
                })
            ]);
            if (!res.ok) throw Error('Missing elevation tile');
            /* No premultiplication and no colour conversion: these are data
             * tiles, and a DEM packs its heights into the RGB of pixels that
             * may be transparent. */
            return await createImageBitmap(await res.blob(), {
                premultiplyAlpha: 'none',
                colorSpaceConversion: 'none'
            });
        } finally {
            clearTimeout(timer);
        }
    }
    /** One image as n×n RGBA pixels. */
    async function imagePixels(url, n) {
        /* fetch + createImageBitmap, like every tile of the 3D view (Iconem's
         * terrain-viewer decodes each tile from a fetch and hands the map a
         * bitmap). An <img> that is not in the document is requested at the
         * lowest priority the browser has, so under load — a zoom asking for a
         * hundred tiles at once — the elevation tiles of an overlay queued up
         * behind all of them, and in 3D the mirrored tiles gave up after 12 s
         * (“Tile timeout”, a hole in the layer). fetch() is scheduled with the
         * map's own tiles and decodes off the main thread. */
        let bitmap = null;
        if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
            try {
                bitmap = await fetchBitmap(url);
            } catch (error) {
                /* A 404 (sparse coverage) or a timeout is an answer: asking
                 * again through an element would only wait twice. Anything
                 * else (a connect-src policy, an offline browser) is retried
                 * the old way. */
                if (/^Missing|^Tile timeout/.test(String(error && error.message))) throw error;
            }
        }
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = n;
        /* This canvas exists to be read back once. Without willReadFrequently
         * the browser keeps it on the GPU and getImageData() waits for every
         * WebGL command the page has issued — in 3D that is the whole map
         * frame, so decoding one elevation tile could stall the main thread
         * for as long as a frame takes to draw. A CPU canvas is a memcpy. */
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = false;
        try {
            if (bitmap) ctx.drawImage(bitmap, 0, 0, n, n);
            else ctx.drawImage(await elementImage(url), 0, 0, n, n);
            return ctx.getImageData(0, 0, n, n).data;
        } finally {
            if (bitmap) bitmap.close();
        }
    }
    function matcap(id) {
        const path =
            { normal_sphere: 'matcap-normal-sphere.png', duotone_sphere: 'matcap-duotone-sphere.png' }[id] ||
            id + '.jpg';
        if (!textures.has(id))
            textures.set(
                id,
                imagePixels('images/terrain/' + path, 512).catch((e) => {
                    textures.delete(id);
                    throw e;
                })
            );
        return textures.get(id);
    }
    async function decode(url, encoding, n = size) {
        const dem = new Float32Array(n * n);
        if (encoding === 'lerc') {
            const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
            if (!res.ok) throw Error('Missing elevation tile');
            const tile = window.Lerc.decode(await res.arrayBuffer());
            if (tile.width !== tile.height || ![256, 257].includes(tile.width))
                throw Error('Invalid elevation grid');
            const mask = tile.bandMasks?.[0] || tile.mask;
            // TopoBathy3D includes the next tile's boundary vertices (257x257).
            let valid = 0;
            for (let i = 0; i < dem.length; i++) {
                const index = Math.floor(i / n) * tile.width + (i % n),
                    z = tile.pixels[0][index];
                if (mask?.[index] === 0 || !Number.isFinite(z) || z === tile.noDataValues?.[0]) dem[i] = NaN;
                else {
                    dem[i] = z;
                    valid++;
                }
            }
            if (!valid) throw Error('Empty elevation tile');
        } else {
            const pixels = await imagePixels(url, n);
            for (let i = 0; i < dem.length; i++) {
                const k = i * 4,
                    rgb = pixels[k] * 65536 + pixels[k + 1] * 256 + pixels[k + 2];
                dem[i] =
                    pixels[k + 3] !== 255 ? NaN : encoding === 'mapbox' ? rgb / 10 - 10000 : rgb / 256 - 32768;
            }
        }
        return dem;
    }
    // Leaflet uses 256-pixel XYZ. One 512px source tile at z-1 contains
    // four full-resolution Leaflet tiles at z. Never resize packed RGB.
    const maxZoom = (source) => source.maxzoom + (source.tileSize === 512 ? 1 : 0);
    async function parentTile(source, { x, y, z }) {
        const parent = await padded(source, { x: x >> 1, y: y >> 1, z: z - 1 }, 1);
        const sub = new Float32Array(size * size);
        // Interpolate decoded heights, including the adjacent tile's border.
        for (let j = 0; j < size; j++)
            for (let i = 0; i < size; i++) {
                const u = (x % 2) * 128 + i / 2 + 0.75,
                    v = (y % 2) * 128 + j / 2 + 0.75;
                const a = Math.floor(u),
                    b = Math.floor(v),
                    fx = u - a,
                    fy = v - b,
                    k = b * 258 + a;
                sub[j * size + i] =
                    (parent[k] * (1 - fx) + parent[k + 1] * fx) * (1 - fy) +
                    (parent[k + 258] * (1 - fx) + parent[k + 259] * fx) * fy;
            }
        return sub;
    }
    const parents = new Map();
    function overzoom(source, coords) {
        const key = [source.protocol || source.tiles[0], coords.z, coords.x, coords.y].join(':');
        if (!parents.has(key)) {
            const promise = parentTile(source, coords).catch((e) => {
                parents.delete(key);
                throw e;
            });
            parents.set(key, promise);
            if (parents.size > 96) parents.delete(parents.keys().next().value);
        }
        return parents.get(key);
    }
    async function elevation(source, coords) {
        if (coords.z > maxZoom(source)) return overzoom(source, coords);
        if (source.sparse || source.encoding === 'lerc') {
            const parent = parents.get([source.tiles[0], coords.z, coords.x, coords.y].join(':'));
            if (parent) return parent;
        }
        const native = source.tileSize || size;
        const shift = native === 512 && coords.z > 0 ? 1 : 0;
        const z = coords.z - shift,
            x = coords.x >> shift,
            y = coords.y >> shift;
        const url = source.protocol
            ? [source.protocol, z, x, y].join('/')
            : L.Util.template(source.tiles[0], { x, y, z });
        const key = native + ':' + source.encoding + ':' + url;
        let promise = cache.get(key);
        if (promise) cache.delete(key);
        else
            promise = (source.load ? source.load(coords) : decode(url, source.encoding, native)).catch((error) => {
                if (cache.get(key) === promise) cache.delete(key);
                throw error;
            });
        cache.set(key, promise);
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        let tile;
        try {
            tile = await promise;
        } catch (error) {
            /* Sparse coverage (World hillshade past its overview answers 404):
             * the parent tile stands in, at every zoom — a hole in a sparse
             * pyramid is not "elevation unavailable", and failing the tile
             * put that message on the whole row for what is a missing tile
             * among the rest. (At z=0 there is no parent; the throw stands.) */
            if (source.sparse && coords.z > 0) return overzoom(source, coords);
            if (z <= 12 || (!source.sparse && source.encoding !== 'lerc')) throw error;
            return overzoom(source, coords);
        }
        if (native === size) return tile;
        const sub = new Float32Array(size * size);
        for (let row = 0; row < size; row++) {
            const start = ((coords.y % 2) * size + row) * native + (coords.x % 2) * size;
            if (shift) sub.set(tile.subarray(start, start + size), row * size);
            else for (let i = 0; i < size; i++) sub[row * size + i] = tile[2 * (row * native + i)];
        }
        return sub;
    }
    // A separate local folder may hold a second elevation surface, or a
    // raster map. Only files selected in the browser are opened.
    async function localTile(files, coords, encoding, ctx) {
        const file = files?.get(`${coords.z}/${coords.x}/${coords.y}`);
        if (!file) throw Error('No local tile');
        const url = URL.createObjectURL(file);
        try {
            if (!ctx) return await decode(url, encoding);
            const img = new Image();
            img.src = url;
            await img.decode();
            ctx.drawImage(img, 0, 0, size, size);
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    // The grid a tile is computed from: its own heights plus a halo of its
    // neighbours'. Turning the light redraws every tile on screen from the same
    // heights, so the grids are kept (the least recently used go first) instead
    // of being fetched and assembled again for each light.
    const grids = new Map();
    let gridBytes = 0;
    const GRID_BUDGET = 64 * 1024 * 1024;
    async function assemble(source, coords, halo) {
        const stride = size + 2 * halo,
            world = 2 ** coords.z;
        const grid = new Float32Array(stride * stride);
        const jobs = [];
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                const x = (coords.x + dx + world) % world,
                    y = coords.y + dy;
                const left = dx < 0 ? size - halo : 0,
                    right = dx > 0 ? halo : size;
                const top = dy < 0 ? size - halo : 0,
                    bottom = dy > 0 ? halo : size;
                if (y < 0 || y >= world) continue;
                jobs.push(
                    elevation(source, { x, y, z: coords.z }).then((tile) => {
                        for (let row = top; row < bottom; row++) {
                            const dst = (halo + dy * size + row) * stride + halo + dx * size + left;
                            grid.set(tile.subarray(row * size + left, row * size + right), dst);
                        }
                    })
                );
            }
        await Promise.all(jobs);
        if (!coords.y)
            for (let r = 0; r < halo; r++) grid.copyWithin(r * stride, halo * stride, (halo + 1) * stride);
        if (coords.y === world - 1)
            for (let r = 0; r < halo; r++)
                grid.copyWithin((halo + size + r) * stride, (halo + size - 1) * stride, (halo + size) * stride);
        return grid;
    }
    function padded(source, coords, halo) {
        if (!halo) return elevation(source, coords);
        const key = [source.protocol || source.tiles[0], coords.z, coords.x, coords.y, halo].join(':');
        let pending = grids.get(key);
        if (pending) {
            grids.delete(key);
            grids.set(key, pending);
            return pending;
        }
        pending = assemble(source, coords, halo);
        grids.set(key, pending);
        pending.then(
            (grid) => {
                if (grids.get(key) !== pending) return;
                gridBytes += grid.byteLength;
                for (const [oldest, data] of grids) {
                    if (gridBytes <= GRID_BUDGET || grids.size < 2) break;
                    grids.delete(oldest);
                    gridBytes -= data.byteLength;
                }
            },
            () => {
                if (grids.get(key) === pending) grids.delete(key);
            }
        );
        return pending;
    }
    // Terrain Viewer's default building source (OpenMapTiles schema).
    // Reuse the app's MVT reader; TileJSON chooses the weekly release.
    let planet;
    const footprints = new Map();
    async function buildingTile(x, y, z) {
        const key = `${z}/${x}/${y}`;
        if (footprints.has(key)) return footprints.get(key);
        const task = (async () => {
            planet ??= fetch('https://tiles.openfreemap.org/planet', { signal: AbortSignal.timeout(12000) })
                .then((r) => r.json())
                .then((data) => {
                    if (new URL(data.tiles[0]).origin !== 'https://tiles.openfreemap.org')
                        throw Error('Invalid tile source');
                    return data.tiles[0];
                })
                .catch((error) => {
                    planet = null;
                    throw error;
                });
            const url = L.Util.template(await planet, { x, y, z });
            const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
            if (res.status === 204 || res.status === 404) return [];
            if (!res.ok) throw Error('Building tiles unavailable');
            const layer = window.FinlandTM35.mvtDecode(await res.arrayBuffer()).layers.find(
                (l) => l.name === 'building'
            );
            if (!layer) return [];
            const shapes = [],
                n = 2 ** z;
            for (const f of layer.features) {
                if (f.type !== 3) continue;
                for (const ring of f.parts) {
                    let area = 0;
                    for (let i = 1; i < ring.length; i++)
                        area += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
                    if (area <= 0) continue;
                    const points = ring.map(([u, v]) => [
                        ((x + u / layer.extent) / n) * 360 - 180,
                        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v / layer.extent)) / n))) * 180) / Math.PI
                    ]);
                    shapes.push({ points, height: Number(f.tags.render_height) });
                }
            }
            return shapes;
        })().catch((error) => {
            footprints.delete(key);
            throw error;
        });
        footprints.set(key, task);
        if (footprints.size > 24) footprints.delete(footprints.keys().next().value);
        return task;
    }
    async function buildingShadows(coords, p) {
        if (coords.z < 13) return [];
        const z = Math.min(14, coords.z),
            scale = 2 ** (coords.z - z),
            n = 2 ** z;
        const jobs = [];
        // Include neighbours toward the sun: walls there can cast into this tile.
        const az = (p.azimuth * Math.PI) / 180;
        const cols = new Set([0, Math.sign(Math.sin(az))]),
            rows = new Set([0, -Math.sign(Math.cos(az))]);
        for (const dx of cols)
            for (const dy of rows) {
                const x = (Math.floor(coords.x / scale) + dx + n) % n,
                    y = Math.floor(coords.y / scale) + dy;
                if (y >= 0 && y < n) jobs.push(buildingTile(x, y, z));
            }
        return projectShadows((await Promise.all(jobs)).flat(), p);
    }
    // Project WGS84 footprints once. Heights are metres above local ground.
    function projectShadows(shapes, p) {
        const rad = Math.PI / 180,
            az = p.azimuth * rad;
        return shapes.map((shape) => {
            const points = shape.points.map(([lon, lat]) => [
                (lon + 180) / 360,
                (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2
            ]);
            const distance =
                (shape.height || p.height) /
                (Math.tan(p.altitude * rad) * 40075016.686 * Math.cos(shape.points[0][1] * rad));
            const dx = -distance * Math.sin(az),
                dy = distance * Math.cos(az);
            let x0 = 1,
                y0 = 1,
                x1 = 0,
                y1 = 0;
            for (const [x, y] of points) {
                x0 = Math.min(x0, x, x + dx);
                x1 = Math.max(x1, x, x + dx);
                y0 = Math.min(y0, y, y + dy);
                y1 = Math.max(y1, y, y + dy);
            }
            return { points, dx, dy, x0, y0, x1, y1 };
        });
    }
    function drawShadows(ctx, shapes, p, coords) {
        const n = 2 ** coords.z;
        ctx.fillStyle = p.color;

        for (const { points, dx, dy, x0, x1, y0, y1 } of shapes) {
            if (x0 * n > coords.x + 1 || x1 * n < coords.x || y0 * n > coords.y + 1 || y1 * n < coords.y) continue;
            const path = new Path2D();
            const line = (x, y) => path.lineTo((x * n - coords.x) * size, (y * n - coords.y) * size);
            for (const [x, y] of points) line(x + dx, y + dy);
            path.closePath();
            ctx.fill(path);
            // Project the walls connecting the roof shadow to the footprint.
            for (let i = 1; i < points.length; i++) {
                const [x, y] = points[i - 1],
                    [u, v] = points[i];
                ctx.beginPath();
                for (const [a, b] of [
                    [x, y],
                    [u, v],
                    [u + dx, v + dy],
                    [x + dx, y + dy]
                ])
                    ctx.lineTo((a * n - coords.x) * size, (b * n - coords.y) * size);
                ctx.fill();
            }
        }
    }
    // Bound queued DEM memory and avoid blocking map gestures during ray tracing.
    // The queue holds tiles, not closures, and a tile is in it at most once
    // (see offer() below), so it is never longer than the tiles on screen.
    const queue = [];
    // Terrain Viewer spreads a view over four workers (use-debounced-state.ts):
    // a light that turns redraws every tile on screen, so the pool has to keep up.
    const workers = Array.from(
        { length: Math.max(2, Math.min(4, ((window.navigator && window.navigator.hardwareConcurrency) || 4) - 1)) },
        () => ({})
    );
    let fallback = !window.Worker || !window.OffscreenCanvas || location.protocol === 'about:';
    function pump() {
        while (queue.length) {
            const slot = workers.find((s) => !s.busy);
            if (!slot) return;
            const entry = queue.shift();
            slot.busy = true;
            entry.waiting = false;
            entry.turn(slot).finally(() => {
                slot.busy = false;
                pump();
            });
        }
    }
    /** A drawn canvas as a bitmap: the workers hand one over, and so does the
     *  main thread. Where the browser has no createImageBitmap (imagePixels
     *  falls back to <img> there too) the canvas itself is passed on. */
    const asBitmap = (canvas) => (typeof createImageBitmap === 'function' ? createImageBitmap(canvas) : canvas);
    /** One kernel job as a bitmap: a worker of the pool, or the same kernels
     *  on the main thread where workers are not available. */
    async function kernelBitmap(slot, job) {
        if (!fallback) {
            try {
                const worker = (slot.worker ||= new Worker('js/terrain-kernels.js?v=6'));
                return await new Promise((resolve, reject) => {
                    worker.onmessage = ({ data }) =>
                        data.error ? reject(Error(data.error)) : resolve(data.bitmap);
                    worker.onerror = reject;
                    worker.postMessage(job);
                });
            } catch {
                slot.worker?.terminate();
                slot.worker = null;
                fallback = true;
            }
        }
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        window.renderTerrainPixels(canvas.getContext('2d', { willReadFrequently: true }), job);
        return asBitmap(canvas);
    }
    /** The same job, queued behind the tiles already waiting for a worker
     *  (js/terrain-gl.js asks for the tiles of its MapLibre raster layers). */
    function runJob(job) {
        return new Promise((resolve, reject) => {
            queue.push({ waiting: false, turn: (slot) => kernelBitmap(slot, job).then(resolve, reject) });
            pump();
        });
    }
    // ── what the Options fold measures over the tiles on screen ────────────
    // The elevation range in view (Min/Max, "Follow the view") and the constant
    // between two sources (the Difference offset). Both read the tiles the
    // overlays draw, at a zoom that keeps the sample to a dozen of them.
    function viewTiles(map, source) {
        const bounds = map?.getBounds?.();
        if (!bounds) return null;
        const clampLat = (lat) => Math.max(-85.0511, Math.min(85.0511, lat));
        const project = (lat, lng, z) => {
            const n = 2 ** z;
            return [
                Math.max(0, Math.min(n - 1, Math.floor(((lng + 180) / 360) * n))),
                Math.max(0, Math.min(n - 1, Math.floor(((1 - Math.asinh(Math.tan((clampLat(lat) * Math.PI) / 180)) / Math.PI) / 2) * n)))
            ];
        };
        const west = Math.min(bounds.getWest(), bounds.getEast()),
            east = Math.max(bounds.getWest(), bounds.getEast());
        let z = Math.max(0, Math.min(Math.floor(map.getZoom?.() ?? 0), maxZoom(source), 14));
        for (;;) {
            const [x0, y0] = project(bounds.getNorth(), west, z),
                [x1, y1] = project(bounds.getSouth(), east, z),
                tiles = [];
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ x, y, z });
            if (tiles.length <= 12 || z <= 0) return tiles;
            z--;
        }
    }
    const SAMPLE = 4;
    function sample(grid, visit) {
        for (let y = 0; y < size; y += SAMPLE)
            for (let x = 0; x < size; x += SAMPLE) {
                const v = grid[y * size + x];
                if (Number.isFinite(v)) visit(v);
            }
    }
    /** { min, max, count, z } of the source's elevations in view, or null. */
    window.terrainElevationRange = async (map, sourceId, percentiles) => {
        const source = sources()[sourceId];
        const tiles = source && viewTiles(map, source);
        if (!tiles?.length) return null;
        const grids = await Promise.all(tiles.map((coords) => elevation(source, coords).catch(() => null)));
        const values = [];
        for (const grid of grids) if (grid) sample(grid, (v) => values.push(v));
        if (!values.length) return null;
        let min = Infinity,
            max = -Infinity;
        if (percentiles) {
            values.sort((a, b) => a - b);
            min = values[Math.floor((values.length - 1) * 0.01)];
            max = values[Math.ceil((values.length - 1) * 0.99)];
        } else for (const v of values) {
            if (v < min) min = v;
            if (v > max) max = v;
        }
        return { min, max, count: values.length, z: tiles[0].z };
    };
    /** The interquartile mean of (a − b), or b − a when reversed, over the view. */
    window.terrainDifferenceOffset = async (map, aId, bId, reverse, local) => {
        const catalog = sources();
        const a = catalog[aId],
            b = bId === 'local' ? 'local' : catalog[bId];
        const tiles = a && viewTiles(map, a);
        if (!tiles?.length || !b || aId === bId) return null;
        const grids = await Promise.all(
            tiles.map(async (coords) => {
                const [p, q] = await Promise.all([
                    elevation(a, coords).catch(() => null),
                    b === 'local'
                        ? localTile(local?.files, coords, local?.encoding === 'mapbox' ? 'mapbox' : undefined).catch(() => null)
                        : elevation(b, coords).catch(() => null)
                ]);
                return p && q ? [p, q] : null;
            })
        );
        const diffs = [];
        for (const pair of grids)
            if (pair)
                for (let y = 0; y < size; y += SAMPLE)
                    for (let x = 0; x < size; x += SAMPLE) {
                        const p = pair[0][y * size + x],
                            q = pair[1][y * size + x];
                        if (Number.isFinite(p) && Number.isFinite(q)) diffs.push(reverse ? q - p : p - q);
                    }
        const count = diffs.length,
            z = tiles[0].z;
        if (count < 200) return { ok: false, count, z };
        diffs.sort((p, q) => p - q);
        const lo = diffs[Math.floor((count - 1) * 0.25)],
            hi = diffs[Math.ceil((count - 1) * 0.75)];
        let sum = 0,
            kept = 0;
        for (const d of diffs)
            if (d >= lo && d <= hi) {
                sum += d;
                kept++;
            }
        return { ok: true, mean: sum / kept, count, z };
    };
    /** What an overlay is drawn from: its source(s), the halo and pyramid
     *  levels its kernels read, and the building shadows painted on top. The
     *  Leaflet layer and the MapLibre raster layers (js/terrain-gl.js) draw
     *  from the same spec, tile for tile. */
    function overlaySpec(mode, settings, active, files, pass) {
        const local = mode === 'local';
        const contour = mode === 'contours' && settings.contours;
        const osm = active.includes('buildings') && settings.buildings.source === 'osm';
        let shadows = active.includes('buildings') && !osm ? projectShadows(files, settings.buildings) : null;
        active = active.filter((id) => id !== 'buildings');
        const gridOnly = !active.length || (contour && !contour.lines && !contour.iso);
        const catalog = sources();
        const source = local || gridOnly ? { minzoom: 0, maxzoom: 20 } : catalog[settings.shade.source];
        const secondary = active.includes('difference') && catalog[settings.difference.source];
        if (!local && !gridOnly && ((!source.load && !source.tiles?.length) || source.missingKey))
            throw Error('DEM unavailable');
        const needed = contour
            ? [contour.lines && contour.reference, contour.iso && contour.metric].filter(Boolean)
            : active;
        return {
            mode,
            settings,
            active,
            pass,
            files,
            local,
            osm,
            shadows,
            gridOnly,
            source,
            secondary,
            needed,
            octaves: octavesFor(needed, settings),
            halo: haloFor(needed, settings, gridOnly || local),
            attribution: [
                source.attribution,
                secondary?.attribution,
                osm ? 'OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors' : null
            ]
                .filter(Boolean)
                .join(' · ')
        };
    }
    /** One tile of an overlay as a bitmap: the same steps for the Leaflet
     *  layer and for a MapLibre raster layer. The Leaflet layer draws straight
     *  onto its tile canvas (`into`), runs the kernel job on the worker slot it
     *  already holds (`run`) and drops the rest when the tile is unloaded
     *  (`stop`); the MapLibre layers get a bitmap back. */
    async function tileBitmap(spec, coords, options) {
        const { run, stop, into } = options || {};
        const { mode, settings, active, pass, files, local, osm, gridOnly, source, secondary, needed, halo } = spec;
        const canvas = into || document.createElement('canvas');
        if (!into) canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (local) await localTile(files, coords, null, ctx);
        else {
            const grid = gridOnly ? null : await padded(source, coords, halo);
            if (stop?.()) return null;
            const other = active.includes('difference')
                ? secondary
                    ? await elevation(secondary, coords)
                    : await localTile(files, coords, settings.difference.encoding)
                : null;
            if (active.length) {
                const job = {
                    grid,
                    coords: { x: coords.x, y: coords.y, z: coords.z },
                    halo,
                    tileSize: source.tileSize || size,
                    mode,
                    pass,
                    settings,
                    other,
                    pyramid: await pyramid(source, coords, spec.octaves),
                    texture: needed.includes('matcap') ? await matcap(settings.matcap.material) : null,
                    active
                };
                if (stop?.()) return null;
                const bitmap = await (run || runJob)(job);
                /* A tile that is already on screen keeps what it shows until the
                 * new pixels are complete: no blank frame between two lights. */
                ctx.clearRect(0, 0, size, size);
                ctx.drawImage(bitmap, 0, 0);
                bitmap.close?.();
            }
            if (spec.shadows || osm) {
                // Shadows alone own the whole tile: the old ones go first.
                if (!active.length) ctx.clearRect(0, 0, size, size);
                const shapes = spec.shadows || (await buildingShadows(coords, settings.buildings));
                // Paint the union once, so overlapping walls don't darken twice.
                const mask = document.createElement('canvas');
                mask.width = mask.height = size;
                /* Drawn once into a canvas that stays on the CPU: a GPU-backed
                 * mask would be read back through the GPU process (see the
                 * worker in terrain-kernels.js). */
                drawShadows(mask.getContext('2d', { willReadFrequently: true }), shapes, settings.buildings, coords);
                ctx.globalAlpha = settings.buildings.opacity / 100;
                ctx.drawImage(mask, 0, 0);
            }
        }
        return into ? null : asBitmap(canvas);
    }
    window.createTerrainOverlay = (map, mode, settings, active, name, files, pass) => {
        const spec = overlaySpec(mode, settings, active, files, pass);
        const { local, source, secondary } = spec;
        const pane = 'dl-viz-' + mode;
        const host = map.getPane(pane) || map.createPane(pane);
        host.style.zIndex = local ? 399 : 400;
        host.style.pointerEvents = 'none';
        host.style.mixBlendMode = pass === 'add' ? 'plus-lighter' : pass || 'normal';
        for (const key of order) {
            const el = map.getPane('dl-viz-' + key);
            if (el) el.parentNode.append(el);
        }
        const layer = L.gridLayer({
            name,
            pane,
            tileSize: size,
            // CSS uses DOM order within z=400; the 3D mirror needs an explicit tie-breaker.
            terrainOrder: (order.indexOf(mode) + 1) / (order.length + 1),
            maxNativeZoom: maxZoom(source),
            minZoom: Math.max(source.minzoom || 0, secondary?.minzoom || 0),
            maxZoom: 20,
            keepBuffer: 1,
            updateWhenIdle: true,
            attribution: spec.attribution
        });
        const cancelled = new WeakSet();
        // The tiles Leaflet holds, by canvas, and what each still owes: the
        // `done` of its first render.
        const tiles = new Map();
        layer.on('tileunload', (e) => {
            cancelled.add(e.tile);
            tiles.delete(e.tile);
        });
        /** One turn at a tile: draw it with the settings as they are now.
         *  The tile holds a worker slot for the whole turn, so its kernel job
         *  runs on that slot: queueing it (runJob) would wait for a slot that
         *  only this tile could free. */
        async function paint(entry, slot) {
            const { canvas, coords } = entry;
            if (cancelled.has(canvas)) return;
            try {
                /* Drawn once, then handed on: to the 2D map as it is, and to
                 * the 3D view as pixels (js/map3d-mirror.js snapshots this
                 * canvas). On the GPU that snapshot is a synchronous readback
                 * of whatever the map has drawn so far, so the tile canvas
                 * stays on the CPU. */
                await tileBitmap(spec, coords, {
                    run: (job) => kernelBitmap(slot, job),
                    stop: () => cancelled.has(canvas),
                    into: canvas
                });
                if (cancelled.has(canvas)) return;
            } catch (error) {
                // A tile that is already on screen keeps what it shows.
                if (entry.done) {
                    const done = entry.done;
                    entry.done = null;
                    done(error, canvas);
                }
                return;
            }
            if (cancelled.has(canvas)) return;
            if (entry.done) {
                const done = entry.done;
                entry.done = null;
                done(null, canvas);
            }
        }
        /**
         * Ask for a tile to be drawn. A turn of the light never queues a tile
         * twice: one that waits is drawn with the newest light when its turn
         * comes, one that is being drawn is queued again when it is done. So
         * the queue stays as long as the view, every tile gets its turn, and no
         * tile is left behind when the light moves faster than the workers.
         */
        function offer(entry, first) {
            if (cancelled.has(entry.canvas)) return;
            if (entry.running) {
                entry.again = true;
                return;
            }
            if (entry.waiting) return;
            entry.waiting = true;
            if (first) queue.unshift(entry);
            else queue.push(entry);
            pump();
        }
        layer.createTile = function (coords, done) {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            const entry = { canvas, coords, done, waiting: false, running: false, again: false, turn: null };
            entry.turn = async (slot) => {
                entry.running = true;
                entry.again = false;
                try {
                    await paint(entry, slot);
                } finally {
                    entry.running = false;
                    // The light turned while this tile was being drawn: once more.
                    if (entry.again) offer(entry, false);
                }
            };
            // The 3D mirror renders tiles of its own through this method
            // (js/map3d-mirror.js renderTile). They are not on the 2D map, so
            // the light never repaints them here: the deck asks for them again.
            const onMap = !this._dl3dRendering;
            if (onMap) tiles.set(canvas, entry);
            offer(entry, onMap);
            return canvas;
        };
        // What the light reads: a turn of the light copies these from the
        // settings as they are now.
        const LIT = ['shade', 'phong', 'shadow', 'buildings', 'matcap'];
        /** Turn the light of the tiles already on screen. No layer is rebuilt,
         *  so no tile goes blank. Returns { changed, tiles }: whether the
         *  light moved, and how many tiles are being redrawn. */
        layer.relight = (next) => {
            if (local) return { changed: false, tiles: 0 };
            const stamp = JSON.stringify(LIT.map((key) => next[key] || null));
            if (stamp === layer._dlLit) return { changed: false, tiles: 0 };
            layer._dlLit = stamp;
            for (const key of LIT) if (settings[key] && next[key]) Object.assign(settings[key], next[key]);
            if (spec.shadows) spec.shadows = projectShadows(files, settings.buildings);
            for (const entry of tiles.values()) offer(entry, false);
            return { changed: true, tiles: tiles.size };
        };
        return layer;
    };
    /* What the MapLibre terrain layers (js/terrain-gl.js) read: the same
     * grids, the same worker kernels, tile for tile. Declared last, because
     * maxZoom is a const arrow that only exists once the file has run. */
    window.DLTerrainTiles = {
        size,
        order,
        sources,
        maxZoom,
        elevation,
        padded,
        localTile,
        matcap,
        octavesFor,
        haloFor,
        pyramid,
        runJob,
        overlaySpec,
        tileBitmap,
        projectShadows,
        buildingShadows
    };
})();
