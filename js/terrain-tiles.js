/* Numeric elevation overlays. A GridLayer with createTile(coords, done) also
 * works with the existing 3D canvas mirror without a second tile service. */
(() => {
    'use strict';
    const size = 256;
    const cache = new Map();
    const order = ['local', 'shade', 'hypsometry', 'relief', 'analysis', 'lighting', 'contours'];

    async function decode(url, encoding) {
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
                        reject(Error('Elevation tile timeout'));
                    }, 12000);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        // Interpolation of encoded RGB channels corrupts heights at byte carries.
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, size, size);
        const pixels = ctx.getImageData(0, 0, size, size).data;
        const dem = new Float32Array(size * size);
        for (let i = 0; i < dem.length; i++) {
            const k = i * 4;
            const rgb = pixels[k] * 65536 + pixels[k + 1] * 256 + pixels[k + 2];
            dem[i] = !pixels[k + 3] ? NaN : encoding === 'mapbox' ? rgb / 10 - 10000 : rgb / 256 - 32768;
        }
        return dem;
    }

    // Share both in-flight requests and decoded heights (32 tiles = 8 MiB).
    function elevation(source, coords) {
        const url = L.Util.template(source.tiles[0], coords);
        const key = source.encoding + ':' + url;
        let promise = cache.get(key);
        if (promise) cache.delete(key);
        else
            promise = decode(url, source.encoding).catch((error) => {
                if (cache.get(key) === promise) cache.delete(key);
                throw error;
            });
        cache.set(key, promise);
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        return promise;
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
    async function padded(source, coords, halo) {
        const stride = size + 2 * halo,
            world = 2 ** coords.z;
        if (!halo) return elevation(source, coords);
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
        if (!coords.y) for (let r = 0; r < halo; r++) grid.copyWithin(r * stride, halo * stride, (halo + 1) * stride);
        if (coords.y === world - 1)
            for (let r = 0; r < halo; r++)
                grid.copyWithin((halo + size + r) * stride, (halo + size - 1) * stride, (halo + size) * stride);
        return grid;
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
        ctx.globalAlpha = p.opacity / 100;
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
    const queue = [];
    const workers = [{}, {}];
    let fallback = !window.Worker || !window.OffscreenCanvas || location.protocol === 'about:';
    function pump() {
        const slot = workers.find((s) => !s.busy);
        if (!slot || !queue.length) return;
        const task = queue.shift();
        slot.busy = true;
        task(slot).finally(() => {
            slot.busy = false;
            pump();
        });
    }
    async function draw(slot, ctx, job) {
        if (!fallback) {
            try {
                const worker = (slot.worker ||= new Worker('js/terrain-kernels.js?v=1'));
                const bitmap = await new Promise((resolve, reject) => {
                    worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.bitmap));
                    worker.onerror = reject;
                    worker.postMessage(job);
                });
                ctx.drawImage(bitmap, 0, 0);
                bitmap.close();
                return;
            } catch {
                slot.worker?.terminate();
                slot.worker = null;
                fallback = true;
            }
        }
        window.renderTerrainPixels(ctx, job);
    }
    window.createTerrainOverlay = (map, mode, settings, active, name, files) => {
        const local = mode === 'local';
        const contour = mode === 'contours' && settings.contours;
        const shadows = active.includes('buildings') ? projectShadows(files, settings.buildings) : null;
        active = active.filter((id) => id !== 'buildings');
        const gridOnly = !active.length || (contour && !contour.lines && !contour.iso);
        const source = local || gridOnly ? { minzoom: 0, maxzoom: 20 } : window.DetectLabLayers.terrainSource();
        if (!local && !gridOnly && (!source.tiles.length || source.missingKey)) throw Error('DEM unavailable');
        const pane = 'dl-viz-' + mode;
        const host = map.getPane(pane) || map.createPane(pane);
        host.style.zIndex = local ? 399 : 400;
        host.style.pointerEvents = 'none';
        for (const key of order) {
            const el = map.getPane('dl-viz-' + key);
            if (el) el.parentNode.append(el);
        }
        const layer = L.gridLayer({
            name,
            pane,
            tileSize: size,
            maxNativeZoom: source.maxzoom,
            minZoom: source.minzoom,
            maxZoom: 20,
            keepBuffer: 1,
            updateWhenIdle: true,
            attribution: source.attribution
        });
        const needed = contour ? [contour.reference, contour.metric] : active;
        const halo =
            gridOnly || local
                ? 0
                : Math.max(
                      ...needed.map((key) => {
                          if (key === 'elevation' || key === 'difference') return 0;
                          if (['ratio', 'orientation', 'blobness'].includes(key)) return 2;
                          return settings[key]?.radius || 1;
                      })
                  );
        const cancelled = new WeakSet();
        layer.on('tileunload', (e) => cancelled.add(e.tile));
        layer.createTile = function (coords, done) {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            queue.push(async (slot) => {
                if (cancelled.has(canvas)) return;
                const ctx = canvas.getContext('2d');
                try {
                    if (local) await localTile(files, coords, null, ctx);
                    else {
                        const grid = gridOnly ? null : await padded(source, coords, halo);
                        if (cancelled.has(canvas)) return;
                        const other = active.includes('difference')
                            ? await localTile(files, coords, settings.difference.encoding)
                            : null;
                        if (active.length)
                            await draw(slot, ctx, {
                                grid,
                                coords: { x: coords.x, y: coords.y, z: coords.z },
                                halo,
                                mode,
                                settings,
                                other,
                                active
                            });
                        if (shadows) drawShadows(ctx, shadows, settings.buildings, coords);
                    }
                } catch (error) {
                    done(error, canvas);
                    return;
                }
                if (!cancelled.has(canvas)) done(null, canvas);
            });
            pump();
            return canvas;
        };
        return layer;
    };
})();
