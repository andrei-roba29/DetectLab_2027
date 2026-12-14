/* Cesium tile selection, rasterisation, GEM-15 release and STAC conventions
 * adapted from Terrain Viewer f687dc8 (MIT, Copyright 2025 Iconem).
 * See vendor/terrain-viewer-LICENSE.txt. No provider token is sent to a worker. */
(() => {
    'use strict';
    const TILE_SIZE = 256,
        MAX_LAT = 85.051129,
        DEFAULT_MAX_LEVEL = 15;
    function zoomBoost(z) {
        if (z <= 6) return 2;
        if (z <= 9) return 1;
        return 0;
    }
    const lat2merc = (lat) =>
        Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 360));
    const merc2lat = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI);
    function mercTileBounds(z, x, y) {
        const n = 2 ** z;
        const west = (x / n) * 360 - 180;
        const east = ((x + 1) / n) * 360 - 180;
        const north = merc2lat(Math.PI * (1 - (2 * y) / n));
        const south = merc2lat(Math.PI * (1 - (2 * (y + 1)) / n));
        return { west, south, east, north };
    }
    function geoTileBounds(level, col, row) {
        const span = 360 / 2 ** (level + 1);
        return {
            west: -180 + col * span,
            east: -180 + (col + 1) * span,
            south: -90 + row * span,
            north: -90 + (row + 1) * span
        };
    }
    const ionEndpoints = new Map();
    function resolveIon(assetId, ionToken, force = false) {
        const key = assetId;
        if (force) ionEndpoints.delete(key);
        let p = ionEndpoints.get(key);
        if (!p) {
            p = fetch(`https://api.cesium.com/v1/assets/${assetId}/endpoint`, {
                headers: { Authorization: `Bearer ${ionToken}` }
            })
                .then((r) => {
                    if (!r.ok)
                        throw new Error(
                            `Cesium ion ${r.status} for asset ${assetId} - check terrain configuration`
                        );
                    return r.json();
                })
                .then((d) => ({ base: d.url, token: d.accessToken }))
                .catch((e) => {
                    ionEndpoints.delete(key);
                    throw e;
                });
            ionEndpoints.set(key, p);
        }
        return p;
    }
    class TileNotFound extends Error {
        constructor(url) {
            super(`404 ${url}`);
            this.status = 404;
        }
    }
    const QM_ACCEPT = 'application/vnd.quantized-mesh,application/octet-stream;q=0.9';
    async function fetchMesh(url, auth, signal) {
        const headers = { Accept: QM_ACCEPT };
        if (auth) headers.Authorization = `Bearer ${auth}`;
        const r = await fetch(url, { headers, signal });
        if (r.status === 404 || r.status === 204) return null;
        if (r.status === 401) throw new TokenExpired();
        if (!r.ok) throw new Error(`quantized-mesh:// HTTP ${r.status} for ${url}`);
        const buf = await r.arrayBuffer();
        return buf.byteLength < 92 ? null : buf;
    }
    class TokenExpired extends Error {}
    function rasterise(positions, indices, out, heights, filled) {
        const lonSpan = out.east - out.west;
        const ySpan = out.northY - out.southY;
        const px = new Float32Array(positions.length / 3);
        const py = new Float32Array(positions.length / 3);
        for (let i = 0, v = 0; i < positions.length; i += 3, v++) {
            px[v] = ((positions[i] - out.west) / lonSpan) * TILE_SIZE;
            py[v] = ((out.northY - lat2merc(positions[i + 1])) / ySpan) * TILE_SIZE;
        }
        for (let t = 0; t < indices.length; t += 3) {
            const a = indices[t],
                b = indices[t + 1],
                c = indices[t + 2];
            const ax = px[a],
                ay = py[a],
                bx = px[b],
                by = py[b],
                cx = px[c],
                cy = py[c];
            const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
            if (area === 0 || !Number.isFinite(area)) continue;
            const inv = 1 / area;
            const az = positions[a * 3 + 2],
                bz = positions[b * 3 + 2],
                cz = positions[c * 3 + 2];
            const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
            const x1 = Math.min(TILE_SIZE - 1, Math.ceil(Math.max(ax, bx, cx)));
            const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
            const y1 = Math.min(TILE_SIZE - 1, Math.ceil(Math.max(ay, by, cy)));
            if (x1 < x0 || y1 < y0) continue;
            for (let row = y0; row <= y1; row++) {
                const cyPix = row + 0.5;
                for (let col = x0; col <= x1; col++) {
                    const cxPix = col + 0.5;
                    const w0 = ((bx - cxPix) * (cy - cyPix) - (cx - cxPix) * (by - cyPix)) * inv;
                    const w1 = ((cx - cxPix) * (ay - cyPix) - (ax - cxPix) * (cy - cyPix)) * inv;
                    const w2 = 1 - w0 - w1;
                    if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
                    const i = row * TILE_SIZE + col;
                    heights[i] = w0 * az + w1 * bz + w2 * cz;
                    filled[i] = 1;
                }
            }
        }
    }
    async function ionTile({ x, y, z }, ionToken) {
        const ep = await resolveIon('1', ionToken);
        let base = ep.base,
            auth = ep.token;
        const signal = AbortSignal.timeout(30000);
        const out = mercTileBounds(z, x, y);
        const northY = lat2merc(out.north),
            southY = lat2merc(out.south);
        const heights = new Float32Array(TILE_SIZE * TILE_SIZE);
        const filled = new Uint8Array(TILE_SIZE * TILE_SIZE);

        const wantedLevel = Math.max(0, Math.min(DEFAULT_MAX_LEVEL, z + zoomBoost(z)));
        const loadOne = async (level, col, row, retried = false) => {
            const url = `${base}${level}/${col}/${row}.terrain?v=1.2.0`;
            let buf;
            try {
                buf = await fetchMesh(url, auth, signal);
            } catch (e) {
                if (e instanceof TokenExpired && !retried) {
                    const ep2 = await resolveIon('1', ionToken, true);
                    base = ep2.base;
                    auth = ep2.token;
                    return loadOne(level, col, row, true);
                }
                throw e;
            }
            if (!buf) return;
            const b = geoTileBounds(level, col, row);
            const { positions, indices } = readMesh(buf, b);
            rasterise(positions, indices, { west: out.west, east: out.east, northY, southY }, heights, filled);
        };
        for (let level = wantedLevel; level >= 0 && level >= wantedLevel - 4; level--) {
            const span = 360 / 2 ** (level + 1);
            const colMin = Math.floor((out.west + 180) / span);
            const colMax = Math.floor((out.east - 1e-9 + 180) / span);
            const rowMin = Math.floor((out.south + 90) / span);
            const rowMax = Math.floor((out.north - 1e-9 + 90) / span);
            const jobs = [];
            for (let col = colMin; col <= colMax; col++)
                for (let row = rowMin; row <= rowMax; row++) jobs.push({ col, row });
            await Promise.all(jobs.map(({ col, row }) => loadOne(level, col, row)));
            if (signal.aborted) throw new Error('aborted');
            if (filled.some((v) => v)) break;
        }
        if (!filled.some((v) => v)) throw new TileNotFound('ion/1');
        for (let i = 0; i < filled.length; i++) if (!filled[i]) heights[i] = NaN;
        return heights;
    }
    const GEM15_BUCKET = 'climate-and-sustainability',
        GEM15_KNOWN_LATEST = 'gem-15_v1.1.0';
    let gem15Latest;
    function gem15LatestFolder() {
        if (gem15Latest) return gem15Latest;
        const list = async (prefix, extra = '') => {
            const r = await fetch(
                `https://storage.googleapis.com/storage/v1/b/${GEM15_BUCKET}/o?prefix=${encodeURIComponent(prefix)}&delimiter=%2F&fields=prefixes${extra}`
            );
            if (!r.ok) throw new Error(`HTTP ${r.status} listing ${prefix}`);
            return (await r.json())?.prefixes ?? [];
        };
        gem15Latest = (async () => {
            const folders = (await list('gem-15_v'))
                .map((p) => p.replace(/\/$/, ''))
                .filter((f) => /^gem-15_v\d+(?:\.\d+)*$/.test(f))
                .map((f) => ({ f, v: f.slice('gem-15_v'.length).split('.').map(Number) }))
                .sort((a, b) => {
                    for (let i = 0; i < 3; i++) {
                        const d = (b.v[i] ?? 0) - (a.v[i] ?? 0);
                        if (d) return d;
                    }
                    return 0;
                });
            for (const { f } of folders) if ((await list(`${f}/stac/gem-15/`, '&maxResults=1')).length) return f;
            return GEM15_KNOWN_LATEST;
        })().catch(() => GEM15_KNOWN_LATEST);
        return gem15Latest;
    }
    function gcsMediaUrl(bucket, object) {
        return `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`;
    }
    // Quantized-mesh 1.0: three delta/zigzag vertex streams, then the
    // aligned high-water-mark triangle index stream. Skip skirts/extensions.
    function readMesh(buffer, bounds) {
        const view = new DataView(buffer),
            min = view.getFloat32(24, true),
            max = view.getFloat32(28, true);
        const n = view.getUint32(88, true);
        if (n > (buffer.byteLength - 92) / 6) throw Error('Invalid mesh vertex count');
        const positions = new Float32Array(n * 3);
        const low = [bounds.west, bounds.south, min],
            high = [bounds.east, bounds.north, max];
        let offset = 92;
        for (let c = 0; c < 3; c++) {
            let q = 0;
            for (let i = 0; i < n; i++) {
                const code = view.getUint16(offset, true);
                offset += 2;
                q += (code >>> 1) ^ -(code & 1);
                positions[3 * i + c] = low[c] + (q * (high[c] - low[c])) / 32767;
            }
        }
        const bytes = n > 65536 ? 4 : 2;
        offset = Math.ceil(offset / bytes) * bytes;
        const count = view.getUint32(offset, true) * 3;
        offset += 4;
        if (count > (buffer.byteLength - offset) / bytes) throw Error('Invalid mesh triangles');
        const indices = new Uint32Array(count);
        let next = 0;
        for (let i = 0; i < count; i++, offset += bytes) {
            const code = bytes === 4 ? view.getUint32(offset, true) : view.getUint16(offset, true);
            if (code > next || next - code >= n) throw Error('Invalid mesh index');
            indices[i] = next - code;
            if (!code) next++;
        }
        return { positions, indices };
    }
    // Load the existing TIFF and projection libraries only for GEM-15.
    let readers;
    const cells = new Map();
    async function cell(prefix, lon, lat) {
        const num = (n) => (n < 0 ? 'm' + -n : String(n));
        const group = (n) => (n < 0 ? '' : 'p') + num(Math.floor(n / 10) * 10);
        const id = `w${num(lon)}s${num(lat)}`;
        if (cells.has(id)) return cells.get(id);
        const task = (async () => {
            const path = `${prefix}/stac/gem-15/${group(lat)}_${group(lon)}/${id}/${id}.json`;
            const response = await fetch(gcsMediaUrl(GEM15_BUCKET, path), { signal: AbortSignal.timeout(15000) });
            if (response.status === 404) return null;
            if (!response.ok) throw Error('GEM-15 STAC item unavailable');
            const asset = (await response.json()).assets?.dtm;
            if (!asset) return null;
            const code = Number(asset['proj:epsg']);
            const crs = `+proj=utm +zone=${code % 100}${code >= 32700 ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
            const object = asset.href.replace(
                /^https:\/\/storage\.googleapis\.com\/climate-and-sustainability\//,
                ''
            );
            const tiff = await window.GeoTIFF.fromUrl(gcsMediaUrl(GEM15_BUCKET, object));
            return { project: window.proj4('EPSG:4326', crs), transform: asset['proj:transform'], tiff };
        })().catch((error) => {
            cells.delete(id);
            throw error;
        });
        cells.set(id, task);
        if (cells.size > 24) cells.delete(cells.keys().next().value);
        return task;
    }
    async function gemTile({ x, y, z }) {
        if (z < 7) throw Error('GEM-15 requires zoom 7 or higher');
        readers ??= Promise.all([
            window.proj4 || import('./vendor/geopackage/proj4.js'),
            window.GeoTIFF || import('./vendor/geotiff.browser.js')
        ]);
        await readers;
        const prefix = await gem15LatestFolder();
        const out = new Float32Array(65536).fill(NaN),
            n = 2 ** z;
        // Partition pixel centers by their 1° STAC cell before reprojecting. A
        // tile can cross a UTM zone boundary, so no shared affine transform.
        const groups = new Map();
        for (let j = 0; j < 256; j++) {
            const lat = merc2lat(Math.PI * (1 - (2 * (y + (j + 0.5) / 256)) / n));
            if (lat < -61 || lat >= 84) continue;
            for (let i = 0; i < 256; i++) {
                const lon = ((x + (i + 0.5) / 256) / n) * 360 - 180;
                const a = Math.floor(lon),
                    b = Math.floor(lat),
                    id = a + 360 * b;
                if (!groups.has(id)) groups.set(id, { a, b, pixels: [] });
                groups.get(id).pixels.push([256 * j + i, lon, lat]);
            }
        }
        if (groups.size > 25) throw Error('GEM-15 cell limit');
        for (const { a, b, pixels } of groups.values()) {
            const source = await cell(prefix, a, b);
            if (!source) continue;
            const {
                project,
                tiff,
                transform: [dx, , ox, , dy, oy]
            } = source;
            const base = await tiff.getImage();
            let image = base;
            const target = (40075016.686 * Math.cos(((b + 0.5) * Math.PI) / 180)) / (n * 256);
            const count = await tiff.getImageCount();
            for (let k = 1; k < count; k++) {
                const candidate = await tiff.getImage(k);
                if ((dx * base.getWidth()) / candidate.getWidth() > target) break;
                image = candidate;
            }
            const w = image.getWidth(),
                h = image.getHeight();
            let x0 = w,
                x1 = 0,
                y0 = h,
                y1 = 0;
            for (const p of pixels) {
                const [u, v] = project.forward([p[1], p[2]]);
                const col = (p[1] = Math.floor((((u - ox) / dx) * w) / base.getWidth()));
                const row = (p[2] = Math.floor((((v - oy) / dy) * h) / base.getHeight()));
                x0 = Math.min(x0, col);
                x1 = Math.max(x1, col + 1);
                y0 = Math.min(y0, row);
                y1 = Math.max(y1, row + 1);
            }
            x0 = Math.max(0, x0);
            y0 = Math.max(0, y0);
            x1 = Math.min(w, x1);
            y1 = Math.min(h, y1);
            if (x0 >= x1 || y0 >= y1) continue;
            if ((x1 - x0) * (y1 - y0) > 4000000) throw Error('GEM-15 overview missing');
            const [data] = await image.readRasters({ window: [x0, y0, x1, y1], samples: [0] });
            for (const [i, u, v] of pixels)
                if (u >= x0 && u < x1 && v >= y0 && v < y1) out[i] = data[(v - y0) * (x1 - x0) + u - x0];
        }
        return out;
    }
    window.terrainGlobal = { ionTile, gemTile };
})();
