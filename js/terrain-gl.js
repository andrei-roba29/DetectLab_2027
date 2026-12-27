/* Iconem's terrain-viewer draws its terrain layers with MapLibre itself: a
 * native `hillshade` and a native `color-relief` over a `raster-dem` source,
 * plain `raster` layers over tiles its own kernels compute, and live GL layers
 * for matcap / phong / shadows. DetectLab drew the same modes twice — CPU
 * canvas tiles in Leaflet panes (2D) and those tiles mirrored into the 3D deck
 * — which is why hillshade made zooming slower, why hillshade + relief drifted
 * apart while zooming, and why the lighting effects did the same.
 *
 * This file draws them once, the viewer's way:
 *
 *   2D   a hidden, non-interactive MapLibre map (the host) glued to the
 *        Leaflet map: same centre, zoom (Leaflet zoom − 1 with 256 px tiles)
 *        and size, redrawn in the frame that moves it. It stays north-up:
 *        its pane is a child of Leaflet's map pane, which js/map-rotate.js
 *        turns with CSS, so the light stays anchored to the map exactly as on
 *        a rotated viewer map.
 *   3D   the same layer definitions on the terrain map itself, in the deck's
 *        z ≤ 400 slot, instead of the mirrored canvas tiles.
 *
 * The paint rules are the viewer's own (lib/layer-paints.ts, lib/color-ramps.ts
 * — MIT, see js/vendor/terrain-viewer-LICENSE.txt). js/terrain-tiles.js keeps
 * its Leaflet overlays as the fallback for a browser without WebGL, and for
 * the tests that run without MapLibre. */
(function (root) {
    'use strict';
    const T = root.DLTerrainTiles || null;
    const DEM_ID = 'dl-gl-dem';
    // The live lighting layers of js/map3d-live-lighting.js, by the slot they
    // take in the stack (its ids are fixed; the layers are added on top).
    const LIVE_IDS = { matcap: 'm3d-live-matcap', lighting: 'm3d-live-phong', materials: 'm3d-live-shadow' };
    // Bottom → top: Terrain Viewer's LayerOrderSlots, with building shadows as
    // their own slot above the terrain shadows.
    const ORDER = T ? T.order.concat(['buildings']) : [];
    const DEM_HOLE_M = -10000;
    /* Maps whose GPU refused a live lighting effect (js/map3d-live-lighting.js
     * onUnsupported): the Lighting Effects row is drawn by the Leaflet
     * overlays there, as on a browser without WebGL2. */
    const gaveUp = new WeakSet();
    const fallbackOf = (snapshot, name) =>
        !!snapshot && !!snapshot.enabled && !!(snapshot[name] && snapshot[name].enabled) && (name !== 'shadow' || snapshot.shadow.renderer !== 'tiles');
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    const hexToRgb = (hex) => {
        const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex));
        return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
    };
    /** The DEM the live lighting layers can take (js/map3d-live-lighting.js):
     *  plain XYZ tiles in Terrarium or Mapbox Terrain-RGB. Null for anything
     *  else — LERC, a protocol, a loader, a local file: no live form there. */
    function liveDem(sourceId) {
        let source = null;
        try {
            source = T && T.sources()[sourceId];
        } catch {
            source = null;
        }
        const encoding = (source && source.encoding) || 'terrarium';
        return source &&
            source.tiles &&
            source.tiles.length &&
            !source.missingKey &&
            !source.protocol &&
            !source.load &&
            (encoding === 'terrarium' || encoding === 'mapbox')
            ? {
                  template: source.tiles[0],
                  encoding,
                  tileSize: source.tileSize || 256,
                  minzoom: source.minzoom || 0,
                  maxzoom: source.maxzoom
              }
            : null;
    }

    // ── paint: the viewer's rules, over DetectLab's settings ────────────────
    /** computeHillshadePaint (lib/layer-paints.ts). `shade` is DetectLab's
     *  Hillshade settings (method combined | standard | aspect | duotone |
     *  igor | basic); `opacity` is the row's 0..1. As in the viewer the
     *  opacity is the alpha of the shadow / highlight colours, so the two
     *  multi-directional presets (which carry their own colours) ignore it. */
    function hillshadePaint(shade, opacity) {
        const s = shade || {};
        const method = s.method || 'combined';
        const paint = {};
        if (method === 'aspect' || method === 'duotone') {
            paint['hillshade-method'] = 'multidirectional';
            if (method === 'aspect') {
                // multidr-colors
                paint['hillshade-highlight-color'] = ['#FF4000', '#FFFF00', '#40ff00', '#00FF80'];
                paint['hillshade-shadow-color'] = ['#00bfff', '#0000ff', '#bf00ff', '#FF0080'];
                paint['hillshade-illumination-direction'] = [270, 315, 0, 45];
                paint['hillshade-illumination-altitude'] = [30, 30, 30, 30];
            } else {
                // duotone-nw-ne
                paint['hillshade-highlight-color'] = ['#FFFFFF', '#4A90D9'];
                paint['hillshade-shadow-color'] = ['#000000', '#B8692E'];
                paint['hillshade-illumination-direction'] = [315, 45];
                paint['hillshade-illumination-altitude'] = [35, 35];
            }
        } else {
            const alpha = clamp01(num(opacity, 1));
            const shadow = hexToRgb(s.shadow || '#000000');
            const highlight = hexToRgb(s.highlight || '#ffffff');
            paint['hillshade-illumination-direction'] = num(s.azimuth, 315);
            paint['hillshade-shadow-color'] = `rgba(${shadow[0]}, ${shadow[1]}, ${shadow[2]}, ${alpha})`;
            paint['hillshade-highlight-color'] = `rgba(${highlight[0]}, ${highlight[1]}, ${highlight[2]}, ${alpha})`;
            if (method === 'combined' || method === 'basic') {
                const altitude = num(s.altitude, 45);
                // "Fix something that looks like a bug on mapillary side"
                paint['hillshade-illumination-altitude'] = method === 'basic' ? 90 - (90 - altitude) / 6.28 : altitude;
            }
            paint['hillshade-exaggeration'] = num(s.exaggeration, 1);
            if (method === 'standard') paint['hillshade-accent-color'] = s.accent || '#808080';
            else paint['hillshade-method'] = method;
        }
        paint['hillshade-illumination-anchor'] = 'map';
        return paint;
    }
    /** The same hillshade paint, its colours' alpha scaled by `scale`
     *  (hex and rgb() count as opaque). For the composite fallback of the
     *  LiDAR row: the live hillshade stands over the provider's baked
     *  tiles, and only a translucent shading can sit over a base relief
     *  without burying it. Values it cannot parse are left alone. */
    function scaledAlphaPaint(paint, scale) {
        const factor = clamp01(Number(scale));
        const one = (value) => {
            if (Array.isArray(value)) return value.map(one);
            if (typeof value !== 'string') return value;
            const text = value.trim();
            let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
            if (m) {
                let hex = m[1];
                if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
                const n = parseInt(hex, 16);
                return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${factor})`;
            }
            m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
            if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${clamp01(Number(m[4] == null ? 1 : m[4]) * factor)})`;
            return value;
        };
        const out = { ...paint };
        for (const key of ['hillshade-shadow-color', 'hillshade-highlight-color', 'hillshade-accent-color'])
            if (key in out) out[key] = one(out[key]);
        return out;
    }

    const css = (color) => {
        const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})?$/i.exec(String(color));
        if (!m) return String(color);
        const r = parseInt(m[1], 16),
            g = parseInt(m[2], 16),
            b = parseInt(m[3], 16);
        return m[4] ? `rgba(${r}, ${g}, ${b}, ${Number((parseInt(m[4], 16) / 255).toFixed(4))})` : `rgb(${r}, ${g}, ${b})`;
    };
    /** A resolved ramp (js/terrain-ramps.js: stops over 0..1, the range they
     *  were drawn for) as the viewer's real-unit stops: [elevation, colour],
     *  strictly ascending, in metres. The range is what the kernels draw over
     *  (js/terrain-kernels.js render): Min/Max, else the ramp's own bounds. */
    function realStops(p) {
        const list =
            Array.isArray(p.rampStops) && p.rampStops.length
                ? p.rampStops
                : root.DLTerrainRamps
                  ? root.DLTerrainRamps.resolve(p).stops
                  : [];
        let lo = p.min ?? p.rampLo ?? 0,
            hi = p.max ?? p.rampHi ?? 1;
        if (p.symmetric) {
            hi = Math.max(Math.abs(lo), Math.abs(hi));
            lo = -hi;
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) return [];
        let stops = list.map(([pos, color]) => [pos, color]);
        // Invert: the colour of the mirrored position.
        if (p.invert) stops = stops.map(([pos, color]) => [1 - pos, color]).reverse();
        const out = [];
        for (const [pos, color] of stops) {
            const value = lo + pos * (hi - lo);
            if (!Number.isFinite(value)) continue;
            const last = out[out.length - 1];
            // MapLibre's validator wants strictly ascending stops: equal
            // values collapse to the later colour.
            if (last && value <= last[0]) {
                if (value === last[0]) out[out.length - 1] = [value, css(color)];
                continue;
            }
            out.push([value, css(color)]);
        }
        return out;
    }
    /** withTopStop (lib/layer-paints.ts): a discrete ramp's last pair a hair
     *  apart collapses in the DEM's own encoding, and the shader then divides
     *  0 by 0 for every value at or above it. One more stop keeps it apart. */
    function withTopStop(colors) {
        if (!Array.isArray(colors) || colors[0] !== 'interpolate' || colors.length < 7) return colors;
        const last = colors[colors.length - 2],
            before = colors[colors.length - 4];
        if (typeof last !== 'number' || typeof before !== 'number' || last - before >= 0.25) return colors;
        return [...colors, last + 0.25, colors[colors.length - 1]];
    }
    /** withHoleStop (lib/layer-paints.ts): the DEM floor (nodata) is painted
     *  transparent instead of taking the ramp's lowest colour. */
    function withHoleStop(colors) {
        if (!Array.isArray(colors) || colors[0] !== 'interpolate' || colors.length < 7) return colors;
        const firstValue = colors[3];
        if (typeof firstValue !== 'number' || firstValue <= DEM_HOLE_M + 1) return colors;
        return [...colors.slice(0, 3), DEM_HOLE_M, 'rgba(0, 0, 0, 0)', DEM_HOLE_M + 0.5, colors[4], ...colors.slice(3)];
    }
    /** computeColorReliefPaint (lib/layer-paints.ts) over DetectLab's resolved
     *  ramp: `p` is the Elevation Hypso settings, `opacity` the row's 0..1. */
    function colorReliefPaint(p, opacity) {
        const settings = p || {};
        const stops = realStops(settings);
        const colors = ['interpolate', ['linear'], ['elevation']];
        if (stops.length < 2) colors.push(0, 'rgb(0, 0, 0)', 1, 'rgb(255, 255, 255)');
        else if (settings.rampDiscrete) {
            // Hard bands: hold each colour up to a hair before the next stop
            // (buildCustomRampColors).
            let minGap = Infinity;
            for (let i = 1; i < stops.length; i++) minGap = Math.min(minGap, stops[i][0] - stops[i - 1][0]);
            const eps = Number.isFinite(minGap) && minGap > 0 ? Math.min(1e-3, minGap / 1000) : 1e-3;
            colors.push(stops[0][0], stops[0][1]);
            for (let i = 1; i < stops.length; i++) colors.push(stops[i][0] - eps, stops[i - 1][1], stops[i][0], stops[i][1]);
        } else for (const [value, color] of stops) colors.push(value, color);
        return { 'color-relief-opacity': clamp01(num(opacity, 1)), 'color-relief-color': withTopStop(withHoleStop(colors)) };
    }

    /** A 256 × 256 grid of heights as a Terrarium tile (1/256 m). Nodata is
     *  the DEM floor, exactly as the viewer writes its holes: RGB (88, 240, 0)
     *  is −10000 m, which the colour relief paints transparent. */
    function encodeDem(grid, n) {
        const out = new Uint8ClampedArray(n * n * 4);
        for (let i = 0, k = 0; i < grid.length; i++, k += 4) {
            const v = grid[i];
            if (!Number.isFinite(v)) {
                out[k] = 88;
                out[k + 1] = 240;
                out[k + 2] = 0;
                out[k + 3] = 255;
                continue;
            }
            const whole = Math.floor((Math.max(-32768, Math.min(32767.99, v)) + 32768) * 256);
            out[k] = (whole >> 16) & 255;
            out[k + 1] = (whole >> 8) & 255;
            out[k + 2] = whole & 255;
            out[k + 3] = 255;
        }
        return out;
    }
    const demUrl = (sourceId) => 'dl-dem://' + encodeURIComponent(sourceId) + '/{z}/{x}/{y}';
    const tileUrl = (id, rev) => 'dl-tile://' + id + '/' + rev + '/{z}/{x}/{y}';

    /* ── the LiDAR archive as a DEM the 2D host can light ───────────────────
     * The eight services of the Hillshade row publish hillshades the provider
     * rendered: a tile is one grey level per pixel and cannot be lit again.
     * The elevation behind them is the LiDAR archive (js/lidar-source.js) —
     * the DEM the 3D terrain is draped on. Read as a raster-dem source here,
     * the row's own hillshade (direction, altitude, exaggeration, colours,
     * method) is drawn from it, live, exactly as terrain-viewer draws its
     * hillshade from its DEM. The baked tiles stay for the ground the
     * archive has no elevation for.
     * When the archive cannot be read at all (no signed URL in the deployment,
     * or its header fails — an expired token reads exactly like that), the
     * elevation source the row keeps for the other modes stands in as the
     * live DEM over the LiDAR extent: coarser than the archive, but the
     * row's light (direction and altitude) still moves the relief instead of
     * doing nothing. In that case the provider's tiles stay as the base
     * relief (they are far finer than the stand-in DEM) and the live
     * hillshade is shaded translucently over them, so direction and
     * altitude move the shading without hiding the LiDAR detail. */
    const LIDAR_DEM = 'lidar-pmtiles';
    const LIDAR_DEM_ID = 'dl-gl-lidar-dem';
    const LIDAR_SHADE_ID = 'dl-gl-lidar-shade';
    const LIDAR_OUTLINE_ID = 'dl-gl-lidar-outline';
    const LIDAR_OUTLINE_SRC = 'dl-gl-lidar-outline-src';
    const LIDAR_VEIL_ID = 'dl-gl-lidar-veil';
    const LIDAR_VEIL_SRC = 'dl-gl-lidar-veil-src';
    /** Texels a tile leaves empty take the height of the valid texels around
     *  them (a few rings), so the edge of the data is not a cliff; what is
     *  still empty becomes the DEM floor, which is never lit. */
    function fillHoles(tile) {
        const data = tile.data;
        const w = tile.width;
        const h = tile.height;
        if (!tile.valid) return data;
        let mask = tile.valid;
        for (let pass = 0; pass < 4; pass++) {
            const next = mask.slice();
            let filled = 0;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = y * w + x;
                    if (mask[i]) continue;
                    let sum = 0;
                    let count = 0;
                    for (let dy = -1; dy <= 1; dy++) {
                        const yy = y + dy;
                        if (yy < 0 || yy >= h) continue;
                        for (let dx = -1; dx <= 1; dx++) {
                            const xx = x + dx;
                            if (xx < 0 || xx >= w) continue;
                            const j = yy * w + xx;
                            if (mask[j]) {
                                sum += data[j];
                                count++;
                            }
                        }
                    }
                    if (count) {
                        data[i] = sum / count;
                        next[i] = 1;
                        filled++;
                    }
                }
            }
            mask = next;
            if (!filled) break;
        }
        for (let i = 0; i < data.length; i++) if (!mask[i]) data[i] = NaN;
        return data;
    }
    /** One archive tile as a Terrarium image, for the raster-dem source. A
     *  tile the archive does not have REJECTS, so MapLibre stands in with the
     *  parent tile (as it does for the 3D terrain) instead of drawing a hole. */
    async function lidarDemBitmap(coords, signal) {
        const L = root.DetectLabLidar;
        if (!L || typeof L.decodeTile !== 'function') throw Error('LiDAR archive unavailable');
        const tile = await L.decodeTile(coords.z, coords.x, coords.y, signal);
        if (!tile) {
            const error = Error('LiDAR tile not found in the archive: ' + coords.z + '/' + coords.x + '/' + coords.y);
            error.lidarMissingTile = true;
            error.lidarTile = true;
            throw error;
        }
        const pixels = new ImageData(encodeDem(fillHoles(tile), tile.width), tile.width, tile.height);
        return { data: await createImageBitmap(pixels, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) };
    }

    /* ── the Romanian LiDAR layers of the Hillshade row ─────────────────────
     * Their tiles are hillshades the providers rendered, so the row's light
     * is already in them: what the row's settings do to a tile is painted
     * here, on its pixels (js/lidar-hillshade.js). */
    const lidarTiles = new Map(); // layer key → { def, params, rev, stamp, restamp }
    const lidarUrl = (key, rev) => 'dl-lidar://' + key + '/' + rev + '/{z}/{x}/{y}';
    async function lidarBitmap(record, coords, abortController) {
        const H = root.DLLidarHillshade;
        const frame = await H.frame(record.def, coords, abortController && abortController.signal);
        if (!frame) return null;
        const version = H.neutralVersion(record.def.key);
        const tone = H.neutral(record.def.key, record.def, coords, frame);
        const out = new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height);
        H.paint(out, record.params, tone, H.backdropOf(record.def.key));
        // The tiles told the row what their flat tone is: once this tile is
        // loaded, the layer is asked for its tiles again and painted with it.
        if (H.neutralVersion(record.def.key) !== version && record.restamp) setTimeout(record.restamp, 0);
        // The raster shader un-premultiplies what it reads: the bitmap is premultiplied.
        try {
            return await createImageBitmap(out, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
        } catch {
            return createImageBitmap(out);
        }
    }

    // ── the mobile 3D area (js/viz-area-3d.js) ──────────────────────────────
    /** A tile of a layer limited to a circle: not drawn (and nothing fetched
     *  for it) outside, clipped to the circle on the rim. */
    async function within(disc, coords, draw) {
        if (!disc) return draw();
        const area = root.DLVizArea;
        if (!area.touches(disc, coords.z, coords.x, coords.y)) return null;
        return area.clip(await draw(), disc, coords);
    }
    const discKey = (disc) => (disc ? disc.lat + ',' + disc.lng + ',' + disc.radiusKm : '');

    // ── protocols: the DEM, the tiles the kernels draw, the LiDAR tiles ─────
    const tiles = new Map(); // layer id → { spec, rev, stamp }
    let protocols = false;
    function registerProtocols(maplibre) {
        if (protocols || !maplibre || typeof maplibre.addProtocol !== 'function' || !T) return false;
        protocols = true;
        maplibre.addProtocol('dl-dem', async ({ url }, abortController) => {
            const m = /^dl-dem:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(String(url || ''));
            if (!m) throw Error('malformed dl-dem:// URL');
            const id = decodeURIComponent(m[1]);
            const coords = { x: Number(m[3]), y: Number(m[4]), z: Number(m[2]) };
            /* lidarDemBitmap already answers what a protocol answers: { data: ImageBitmap }. */
            if (id === LIDAR_DEM) return lidarDemBitmap(coords, abortController && abortController.signal);
            const source = T.sources()[id];
            if (!source) return { data: null };
            const n = T.size;
            const grid = await T.elevation(source, coords);
            const pixels = new ImageData(encodeDem(grid, n), n, n);
            return { data: await createImageBitmap(pixels, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) };
        });
        maplibre.addProtocol('dl-tile', async ({ url }, abortController) => {
            const m = /^dl-tile:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(String(url || ''));
            if (!m) throw Error('malformed dl-tile:// URL');
            const record = tiles.get(m[1]);
            // The layer is gone, or this tile belongs to a light that has
            // moved on: nothing to draw.
            if (!record || Number(m[2]) !== record.rev) return { data: null };
            if (abortController && abortController.signal && abortController.signal.aborted) return { data: null };
            const coords = { x: Number(m[4]), y: Number(m[5]), z: Number(m[3]) };
            return { data: await within(record.disc, coords, () => T.tileBitmap(record.spec, coords)) };
        });
        maplibre.addProtocol('dl-lidar', async ({ url }, abortController) => {
            const m = /^dl-lidar:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(String(url || ''));
            if (!m) throw Error('malformed dl-lidar:// URL');
            const record = lidarTiles.get(m[1]);
            // The layer is gone, or this tile belongs to settings that have moved on.
            if (!record || Number(m[2]) !== record.rev) return { data: null };
            if (abortController && abortController.signal && abortController.signal.aborted) return { data: null };
            const coords = { x: Number(m[4]), y: Number(m[5]), z: Number(m[3]) };
            /* The live hillshade's DEM has elevation for this ground: the
             * live hillshade draws it, and the provider's own light is not
             * stacked under it. */
            if (record.live && (await record.live(coords, abortController && abortController.signal))) return { data: null };
            return { data: await within(record.disc, coords, () => lidarBitmap(record, coords, abortController)) };
        });
        return true;
    }

    // ── one stack of layers on one MapLibre map ─────────────────────────────
    const stacks = new WeakMap(); // MapLibre map → stack
    function createStack(maplibre, map, opts) {
        const o = opts || {};
        const prefix = o.prefix || 'dl-gl-';
        const slots = Object.create(null); // slot → { id, kind, shape?, live? }
        const lidarLayers = new Map(); // LiDAR key → { id, sourceId }
        const listeners = [];
        let demKey = null;
        let live = null,
            liveKey = null;
        const idOf = (slot) => prefix + slot;
        const ready = () => (typeof map.isStyleLoaded === 'function' ? map.isStyleLoaded() : true);
        const changed = () => {
            if (typeof o.onChange === 'function') o.onChange();
        };
        function whenReady() {
            if (ready()) return Promise.resolve();
            return new Promise((resolve) => {
                const started = Date.now();
                const check = () => {
                    if (ready() || Date.now() - started > 8000) resolve();
                    else setTimeout(check, 50);
                };
                check();
            });
        }
        /** The layers a slot holds, bottom → top: one, or the LiDAR layers. */
        function slotIds(slot) {
            if (slot === 'lidar') {
                const ids = [...lidarLayers.values()].map((entry) => entry.id).filter((id) => map.getLayer(id));
                if (map.getLayer(LIDAR_SHADE_ID)) ids.push(LIDAR_SHADE_ID);
                /* Over the live shade: it dims that shade (and the basemap)
                 * outside the traced coverage only — see lidarOutline. */
                if (map.getLayer(LIDAR_VEIL_ID)) ids.push(LIDAR_VEIL_ID);
                return ids;
            }
            const entry = slots[slot];
            return entry && map.getLayer(entry.id) ? [entry.id] : [];
        }
        function beforeIdOf(slot) {
            for (let i = ORDER.indexOf(slot) + 1; i < ORDER.length; i++) {
                const first = slotIds(ORDER[i])[0];
                if (first) return first;
            }
            return undefined;
        }
        function removeSlot(slot) {
            const entry = slots[slot];
            if (!entry) return;
            delete slots[slot];
            if (entry.live) return; // the live lighting module owns its layers
            if (map.getLayer(entry.id)) map.removeLayer(entry.id);
            const sourceId = entry.id + '-src';
            if (entry.kind === 'raster' && map.getSource(sourceId)) map.removeSource(sourceId);
            tiles.delete(entry.id);
        }
        /** The stack's own order, bottom → top. On the 3D map the deck does
         *  the stacking (it owns every layer), so nothing moves here. */
        function reorder() {
            if (o.external) return;
            const ids = ORDER.flatMap(slotIds);
            if (!ids.length) return;
            const current = typeof map.getLayersOrder === 'function' ? map.getLayersOrder() : null;
            if (current && current.filter((id) => ids.includes(id)).join() === ids.join()) return;
            for (let i = ids.length - 1; i >= 0; i--) map.moveLayer(ids[i], ids[i + 1]);
        }
        /** The elevation source every native layer reads. A raster-dem source
         *  cannot change its tiles once it exists, so a new source replaces
         *  the old one (the layers that read it are added again by their rows). */
        function setDem(sourceId) {
            let source = null;
            try {
                source = T.sources()[sourceId];
            } catch {
                source = null;
            }
            if (!source || source.missingKey || (!source.load && !(source.tiles && source.tiles.length)))
                throw Error('DEM unavailable');
            const key = sourceId + '|' + (source.tiles ? source.tiles[0] : source.protocol || '');
            if (key === demKey && map.getSource(DEM_ID)) return true;
            for (const slot of ['hypsometry', 'shade']) removeSlot(slot);
            if (map.getSource(DEM_ID)) map.removeSource(DEM_ID);
            const minzoom = source.minzoom || 0;
            map.addSource(DEM_ID, {
                type: 'raster-dem',
                tiles: [demUrl(sourceId)],
                tileSize: 256,
                encoding: 'terrarium',
                minzoom,
                maxzoom: Math.max(T.maxZoom(source), minzoom)
            });
            demKey = key;
            changed();
            return true;
        }
        function native(slot, type, paint) {
            if (!paint) {
                removeSlot(slot);
                return true;
            }
            if (!demKey || !map.getSource(DEM_ID)) return false;
            const id = idOf(slot);
            /* Scalar ⇄ array paint values cannot be interpolated into each
             * other (MapLayers.tsx keys the viewer's layer on them): a change
             * of shape rebuilds the layer. */
            const shape = JSON.stringify(
                [paint['hillshade-highlight-color'], paint['hillshade-shadow-color'], paint['hillshade-method'] || ''].map(
                    (v) => (Array.isArray(v) ? 'a' + v.length : typeof v)
                )
            );
            const entry = slots[slot];
            if (entry) {
                if (entry.kind === type && entry.shape === shape && map.getLayer(id)) {
                    for (const key of Object.keys(paint)) map.setPaintProperty(id, key, paint[key]);
                    return true;
                }
                removeSlot(slot);
            }
            map.addLayer({ id, type, source: DEM_ID, paint }, beforeIdOf(slot));
            slots[slot] = { id, kind: type, shape };
            reorder();
            changed();
            return true;
        }
        /** A layer over tiles the kernels draw (js/terrain-tiles.js). */
        function raster(slot, spec, opacity, disc) {
            if (!spec) {
                removeSlot(slot);
                return true;
            }
            const id = idOf(slot),
                sourceId = id + '-src';
            const stamp = JSON.stringify([spec.settings, spec.active, spec.pass, spec.shadows]);
            const entry = slots[slot];
            if (entry && entry.kind === 'raster' && entry.disc === discKey(disc) && map.getLayer(id) && map.getSource(sourceId)) {
                const record = tiles.get(id);
                record.spec = spec;
                if (record.stamp !== stamp) {
                    record.stamp = stamp;
                    record.rev += 1;
                    map.getSource(sourceId).setTiles([tileUrl(id, record.rev)]);
                }
                map.setPaintProperty(id, 'raster-opacity', clamp01(num(opacity, 1)));
                return true;
            }
            removeSlot(slot);
            tiles.set(id, { spec, rev: 1, stamp, disc });
            const source = { type: 'raster', tiles: [tileUrl(id, 1)], tileSize: 256, minzoom: 0 };
            if (disc) source.bounds = root.DLVizArea.bounds(disc);
            map.addSource(sourceId, source);
            map.addLayer(
                {
                    id,
                    type: 'raster',
                    source: sourceId,
                    /* The viewer's raster layers: no cross-fade, linear
                     * resampling (MapLayers.tsx MatcapRasterLayer). */
                    paint: { 'raster-opacity': clamp01(num(opacity, 1)), 'raster-resampling': 'linear', 'raster-fade-duration': 0 }
                },
                beforeIdOf(slot)
            );
            slots[slot] = { id, kind: 'raster', disc: discKey(disc) };
            reorder();
            changed();
            return true;
        }
        /* ── the LiDAR hillshade of the row: the archive as a DEM, lit live ── */
        let lidarDemKey = null;
        /* Which DEM the live hillshade reads: 'archive', or 'source:<id>' for
         * the elevation source standing in while the archive cannot be read
         * (see lidarDem). Null before either is installed. lidar() asks it
         * whether the provider's baked tiles are held back at all (only the
         * archive holds them back); lidarShade() asks it whether the live
         * hillshade is shaded translucently over them instead of replacing
         * them. */
        let lidarDemMode = null;
        /* The alpha the live hillshade keeps in that composite case: strong
         * enough that direction and altitude visibly move the shading,
         * weak enough that the provider's own relief shows through. */
        const LIDAR_COMPOSITE_ALPHA = 0.45;
        function removeLidarShade() {
            if (!map.getLayer(LIDAR_SHADE_ID)) return false;
            map.removeLayer(LIDAR_SHADE_ID);
            delete slots.lidarShade;
            return true;
        }
        /** Removes the hillshade and the DEM source; true when there was any. */
        function removeLidarDem() {
            const had = !!map.getSource(LIDAR_DEM_ID);
            removeLidarShade();
            if (had) map.removeSource(LIDAR_DEM_ID);
            lidarDemKey = null;
            lidarDemMode = null;
            return had;
        }
        /** The archive as a raster-dem source, over the extent of the LiDAR
         *  layers the row draws (one definition, or several: the union of
         *  their extents). When the archive is not configured or its header
         *  cannot be read, `fallbackSourceId` (the elevation source the row
         *  keeps for the other modes) is installed over the same extent
         *  instead. The row's light then shades translucently over the
         *  provider's tiles (see lidarShade), which stay as the base relief:
         *  the stand-in DEM is far coarser than they are, and burying them
         *  under it hid the very layers the row was asked to draw. Resolves
         *  false only when neither DEM can be had — the baked tiles are then
         *  all there is, with the provider's light in them. */
        function lidarDem(def, fallbackSourceId) {
            const defs = (Array.isArray(def) ? def : [def]).filter((d) => d && Array.isArray(d.bounds) && d.bounds.length === 4);
            const bounds = defs.length
                ? [
                      Math.min(...defs.map((d) => d.bounds[0])),
                      Math.min(...defs.map((d) => d.bounds[1])),
                      Math.max(...defs.map((d) => d.bounds[2])),
                      Math.max(...defs.map((d) => d.bounds[3]))
                  ]
                : null;
            const attribution = [...new Set(defs.map((d) => d.attribution).filter(Boolean))].join(' ');
            /* The elevation source as the live DEM, read through the same
             * dl-dem protocol the row's own DEM uses (heights decoded by
             * js/terrain-tiles.js, re-encoded as Terrarium). */
            const fallback = () => {
                let source = null;
                try {
                    source = fallbackSourceId && T ? T.sources()[fallbackSourceId] : null;
                } catch {
                    source = null;
                }
                /* The same usable-source test as liveDem() above: image
                 * tiles in Terrarium / Mapbox encoding, nothing that needs
                 * a loader or a protocol. */
                const encoding = (source && source.encoding) || 'terrarium';
                if (
                    !source ||
                    source.missingKey ||
                    source.protocol ||
                    source.load ||
                    !(source.tiles && source.tiles.length) ||
                    (encoding !== 'terrarium' && encoding !== 'mapbox')
                )
                    return false;
                const key = 'fallback:' + fallbackSourceId + '|' + JSON.stringify(bounds);
                if (key === lidarDemKey && map.getSource(LIDAR_DEM_ID)) return true;
                removeLidarDem();
                const minzoom = source.minzoom || 0;
                const maxzoom = Number.isFinite(T.maxZoom(source)) ? Math.max(T.maxZoom(source), minzoom) : 18;
                const spec = {
                    type: 'raster-dem',
                    tiles: [demUrl(fallbackSourceId)],
                    tileSize: 256,
                    encoding: 'terrarium',
                    minzoom,
                    maxzoom,
                    attribution: attribution || source.attribution || 'LiDAR elevation (fallback DEM)'
                };
                if (bounds) spec.bounds = bounds;
                map.addSource(LIDAR_DEM_ID, spec);
                lidarDemKey = key;
                lidarDemMode = 'source:' + fallbackSourceId;
                return true;
            };
            const L = root.DetectLabLidar;
            if (!L || typeof L.isConfigured !== 'function' || !L.isConfigured() || typeof L.header !== 'function') {
                /* No archive: the elevation source stands in, and whatever
                 * DEM source is there is replaced by it (or removed). */
                const ok = fallback();
                if (!ok) removeLidarDem();
                return Promise.resolve(ok);
            }
            return L.header()
                .then((header) => {
                    const key = JSON.stringify([bounds, header.minZoom, header.maxZoom]);
                    if (key === lidarDemKey && map.getSource(LIDAR_DEM_ID)) return true;
                    removeLidarDem();
                    const spec = {
                        type: 'raster-dem',
                        tiles: [demUrl(LIDAR_DEM)],
                        tileSize: 512,
                        encoding: 'terrarium',
                        minzoom: header.minZoom,
                        maxzoom: header.maxZoom,
                        attribution: attribution || 'LiDAR elevation (PMTiles)'
                    };
                    if (bounds) spec.bounds = bounds;
                    map.addSource(LIDAR_DEM_ID, spec);
                    lidarDemKey = key;
                    lidarDemMode = 'archive';
                    return true;
                })
                /* The archive is configured but could not be read (an expired
                 * signed URL reads exactly like this): the elevation source
                 * stands in, so the light is not dead. */
                .catch(() => {
                    const ok = fallback();
                    if (!ok) removeLidarDem();
                    return ok;
                });
        }
        /** The row's hillshade over that DEM: MapLibre's native hillshade
         *  layer, with the row's paint. A change of paint is a paint write;
         *  a change of shape (scalar ⇄ array, another set of properties)
         *  rebuilds the layer, as the viewer's key does. */
        function lidarShade(paint) {
            if (!paint) {
                if (slots.lidarShade) {
                    removeLidarShade();
                    reorder();
                    changed();
                }
                return true;
            }
            if (!map.getSource(LIDAR_DEM_ID)) return false;
            /* Composite fallback: the live hillshade stands over the
             * provider's baked tiles, shaded translucently (the baked
             * layer is stacked below it, see lidar()). */
            if (lidarDemMode && lidarDemMode.indexOf('source:') === 0) paint = scaledAlphaPaint(paint, LIDAR_COMPOSITE_ALPHA);
            const shape =
                JSON.stringify(
                    [paint['hillshade-highlight-color'], paint['hillshade-shadow-color'], paint['hillshade-method'] || ''].map((v) =>
                        Array.isArray(v) ? 'a' + v.length : typeof v
                    )
                ) + JSON.stringify(Object.keys(paint).sort());
            const entry = slots.lidarShade;
            if (entry && entry.shape === shape && map.getLayer(LIDAR_SHADE_ID)) {
                for (const key of Object.keys(paint)) {
                    if (JSON.stringify(entry.paint[key]) === JSON.stringify(paint[key])) continue;
                    map.setPaintProperty(LIDAR_SHADE_ID, key, paint[key]);
                }
                entry.paint = paint;
                return true;
            }
            removeLidarShade();
            /* No zoom window: the archive's last level is overzoomed by
             * MapLibre, so the row's light is at work at every zoom — and
             * the provider's tiles, which carry their own light, are hidden
             * wherever the archive has elevation (see lidar()). Over the
             * fallback DEM they stay, under this translucent shading. */
            map.addLayer({ id: LIDAR_SHADE_ID, type: 'hillshade', source: LIDAR_DEM_ID, paint }, beforeIdOf('lidar'));
            slots.lidarShade = { id: LIDAR_SHADE_ID, kind: 'hillshade', shape, paint };
            reorder();
            changed();
            return true;
        }
        /** One raster layer per selected Romanian LiDAR layer, in the slot
         *  above the hillshade: its own tiles, painted with the row's colours,
         *  exaggeration and opacity (js/lidar-hillshade.js). A layer whose
         *  settings did not move keeps its tiles; one whose settings moved is
         *  asked for them again and painted from the pixels already held.
         *  Where the archive has elevation for a tile, the tile is not drawn:
         *  the live hillshade above it is that ground's relief. With the
         *  elevation source standing in for an unreadable archive the tile
         *  is always drawn, and the live hillshade is shaded translucently
         *  over it (see lidarShade). */
        function removeLidar(key) {
            const entry = lidarLayers.get(key);
            if (!entry) return;
            lidarLayers.delete(key);
            if (map.getLayer(entry.id)) map.removeLayer(entry.id);
            if (map.getSource(entry.sourceId)) map.removeSource(entry.sourceId);
            lidarTiles.delete(key);
            const top = [...lidarLayers.values()].pop();
            if (top) slots.lidar = { id: top.id, kind: 'lidar' };
            else delete slots.lidar;
        }
        function lidar(shade, keys, opacity, disc) {
            const H = root.DLLidarHillshade;
            const wanted = H ? (keys || []).filter((key) => H.layer(key)) : [];
            if (!wanted.length && removeLidarDem()) {
                /* The hillshade went with the last layer: the stack is stacked
                 * again, and the deck is told. */
                reorder();
                changed();
            }
            const L = root.DetectLabLidar;
            /* Where the provider's baked tile is held back: only where the
             * archive itself has elevation (`DetectLabLidar.covers`) — there
             * the live hillshade over the archive's heights is that ground's
             * relief. With the elevation source standing in for an unreadable
             * archive the tile is never held back: the stand-in DEM is far
             * coarser than the tile, so the tile stays as the base relief and
             * the live hillshade is shaded translucently over it (see
             * lidarShade). Burying the fine tile under the coarse relief was
             * the v489 behaviour; it read as the stand-in source cropped to
             * the layer's extent, with the LiDAR layer nowhere to be seen. */
            const viaFallback = lidarDemMode && lidarDemMode.indexOf('source:') === 0;
            /* „Default settings” ticked: the layer is drawn exactly as
             * published on ArcGIS, so the provider tile is never held back
             * for the live hillshade — there is no live hillshade then (the
             * row's applyNow removes it), and the tiles paint raw
             * (DLLidarHillshade.params reads the same tick). */
            const asPublished = !!(shade && shade.lidarDefault);
            const live =
                disc || asPublished || viaFallback || !H || !L || typeof L.covers !== 'function'
                    ? null
                    : (coords, signal) => L.covers(coords.z, coords.x, coords.y, signal);
            let removed = false;
            for (const key of [...lidarLayers.keys()])
                if (!wanted.includes(key)) {
                    removeLidar(key);
                    removed = true;
                }
            if (removed) {
                reorder();
                changed();
            }
            for (const key of wanted) {
                const def = H.layer(key);
                const params = H.params(shade, opacity);
                // The layer's own reading (flat tone, backdrop) is not part of
                // it: a tile that moves the reading asks for a restamp itself.
                const stamp = JSON.stringify(params);
                const entry = lidarLayers.get(key);
                const record = lidarTiles.get(key);
                if (entry && record && discKey(record.disc) === discKey(disc) && map.getLayer(entry.id) && map.getSource(entry.sourceId)) {
                    record.params = params;
                    record.live = live;
                    if (record.stamp !== stamp) {
                        record.stamp = stamp;
                        record.rev += 1;
                        map.getSource(entry.sourceId).setTiles([lidarUrl(key, record.rev)]);
                    }
                    continue;
                }
                removeLidar(key);
                const id = idOf('lidar') + '-' + key,
                    sourceId = id + '-src';
                const fresh = { def, params, rev: 1, stamp, restamp: null, live, disc };
                lidarTiles.set(key, fresh);
                fresh.restamp = () => {
                    const source = map.getSource(sourceId);
                    if (source && lidarTiles.get(key) === fresh) source.setTiles([lidarUrl(key, fresh.rev)]);
                };
                const source = {
                    type: 'raster',
                    tiles: [lidarUrl(key, 1)],
                    tileSize: 256,
                    minzoom: def.minzoom,
                    maxzoom: def.maxzoom,
                    attribution: def.attribution
                };
                if (disc) source.bounds = root.DLVizArea.bounds(disc);
                if (def.bounds) source.bounds = def.bounds;
                map.addSource(sourceId, source);
                map.addLayer(
                    {
                        id,
                        type: 'raster',
                        source: sourceId,
                        /* As the viewer's raster layers: no cross-fade, linear resampling. */
                        paint: { 'raster-opacity': 1, 'raster-resampling': 'linear', 'raster-fade-duration': 0 }
                    },
                    beforeIdOf('lidar')
                );
                lidarLayers.set(key, { id, sourceId });
                slots.lidar = { id, kind: 'lidar' };
                reorder();
                changed();
            }
            /* Where the layers' data is: the dashed coverage outline,
             * derived from the tiles (js/lidar-hillshade.js outline()). */
            lidarOutline(wanted.map((key) => H && H.layer(key)), !asPublished);
            return true;
        }
        /* The dashed outline of the drawn layers' coverage, so the user can
         * see where an activated LiDAR layer actually is. The geometry is
         * walked from the tiles themselves and cached per layer in
         * js/lidar-hillshade.js; a layer whose walk answers nothing falls
         * back to its published extent rectangle. Each call supersedes the
         * last (a light turn re-enters lidar()): only the newest answer is
         * drawn. */
        /* The veil over the ground outside the traced coverage: the live
         * shade (archive or composite) fills the whole published rectangle,
         * so behind the provider's fine tiles a coarser hillshade showed
         * wherever the layer itself has no data, and the rectangle passed
         * for the layer's extent. The veil — the world with the traced
         * rings cut out as holes — dims everything outside the coverage the
         * outline walks, and nothing inside it: the layer's own pixels and
         * shading are untouched. Ring orientation follows the vector-tile
         * convention (outer one way, holes the other; the signed area
         * decides), as the outline's fallback rectangle already does. */
        function orientRing(ring, negative) {
            let area = 0;
            for (let i = 0; i < ring.length; i++) {
                const p = ring[i],
                    q = ring[(i + 1) % ring.length];
                area += p[0] * q[1] - q[0] * p[1];
            }
            return (area < 0) === negative ? ring : ring.slice().reverse();
        }
        function veilRings(rings) {
            const world = [
                [-180, -85.0511],
                [180, -85.0511],
                [180, 85.0511],
                [-180, 85.0511],
                [-180, -85.0511]
            ];
            return [orientRing(world, true), ...rings.filter((r) => r && r.length > 2).map((r) => orientRing(r, false))];
        }
        function removeLidarVeil() {
            if (map.getLayer(LIDAR_VEIL_ID)) map.removeLayer(LIDAR_VEIL_ID);
            if (map.getSource(LIDAR_VEIL_SRC)) map.removeSource(LIDAR_VEIL_SRC);
        }
        let lidarOutlineStamp = 0;
        function removeLidarOutline() {
            lidarOutlineStamp++;
            if (map.getLayer(LIDAR_OUTLINE_ID)) map.removeLayer(LIDAR_OUTLINE_ID);
            if (map.getSource(LIDAR_OUTLINE_SRC)) map.removeSource(LIDAR_OUTLINE_SRC);
        }
        function lidarOutline(defs, wantVeil) {
            const list = (defs || []).filter(Boolean);
            if (!list.length) {
                removeLidarOutline();
                removeLidarVeil();
                return;
            }
            /* Drawn exactly as published (the tick): no veil over the
             * surroundings either — what the publisher's map shows. */
            if (wantVeil === false) removeLidarVeil();
            const H = root.DLLidarHillshade;
            const stamp = ++lidarOutlineStamp;
            const rect = (b) =>
                b
                    ? [
                          [
                              [b[0], b[1]],
                              [b[2], b[1]],
                              [b[2], b[3]],
                              [b[0], b[3]],
                              [b[0], b[1]]
                          ]
                      ]
                    : [];
            const asked = list.map((def) =>
                H && typeof H.outline === 'function'
                    ? H.outline(def.key).catch(() => null)
                    : Promise.resolve(null)
            );
            Promise.all(asked)
                .then((results) => {
                    if (stamp !== lidarOutlineStamp) return;
                    const rings = [];
                    results.forEach((r, i) => {
                        const use = r && r.length ? r : rect(list[i].bounds);
                        for (const ring of use) rings.push(ring);
                    });
                    if (!rings.length) {
                        removeLidarOutline();
                        removeLidarVeil();
                        return;
                    }
                    const data = {
                        type: 'FeatureCollection',
                        features: [
                            { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: rings } }
                        ]
                    };
                    if (wantVeil !== false) {
                        const veilData = {
                            type: 'FeatureCollection',
                            features: [
                                {
                                    type: 'Feature',
                                    properties: {},
                                    geometry: { type: 'Polygon', coordinates: veilRings(rings) }
                                }
                            ]
                        };
                        const veilSource = map.getSource(LIDAR_VEIL_SRC);
                        if (veilSource && typeof veilSource.setData === 'function') veilSource.setData(veilData);
                        else {
                            removeLidarVeil();
                            map.addSource(LIDAR_VEIL_SRC, { type: 'geojson', data: veilData });
                            map.addLayer(
                                {
                                    id: LIDAR_VEIL_ID,
                                    type: 'fill',
                                    source: LIDAR_VEIL_SRC,
                                    paint: { 'fill-color': '#050507', 'fill-opacity': 0.4 }
                                },
                                map.getLayer(LIDAR_OUTLINE_ID) ? LIDAR_OUTLINE_ID : beforeIdOf('matcap')
                            );
                        }
                    }
                    const source = map.getSource(LIDAR_OUTLINE_SRC);
                    if (source && typeof source.setData === 'function') source.setData(data);
                    else {
                        removeLidarOutline();
                        lidarOutlineStamp = stamp;
                        map.addSource(LIDAR_OUTLINE_SRC, { type: 'geojson', data });
                        map.addLayer(
                            {
                                id: LIDAR_OUTLINE_ID,
                                type: 'line',
                                source: LIDAR_OUTLINE_SRC,
                                paint: {
                                    'line-color': '#ff5533',
                                    'line-width': 2,
                                    'line-dasharray': [2, 1.4],
                                    'line-opacity': 0.95
                                }
                            },
                            beforeIdOf('matcap')
                        );
                    }
                    reorder();
                    changed();
                })
                .catch(() => {});
        }
        /** Matcap / Phong / terrain shadows as live GL layers. On the 3D map
         *  the viewer module owns them (externalLighting). */
        function lighting(snapshot, sourceId) {
            if (o.externalLighting) return true;
            const api = root.DetectLabLiveLighting;
            if (!snapshot) {
                if (live) {
                    live.dispose();
                    live = null;
                    liveKey = null;
                    syncLive();
                }
                return true;
            }
            if (!api || typeof api.create !== 'function') return false;
            const dem = liveDem(sourceId);
            if (!dem) {
                if (live) {
                    live.hide();
                    syncLive();
                }
                return false;
            }
            const key = JSON.stringify(dem);
            if (live && liveKey !== key) {
                live.dispose();
                live = null;
            }
            if (!live) {
                try {
                    live = api.create(maplibre, map, {
                        dem,
                        imagesBase: 'images/terrain/',
                        maxTextures: o.maxTextures || 32,
                        maxTiles: o.maxTiles || 24,
                        farField: o.farField !== false,
                        decodedBytes: o.decodedBytes,
                        /* This GPU cannot run an effect: its layer is gone for
                         * good, and the row goes back to the overlays that
                         * drew it before (canLight answers false from here on). */
                        onUnsupported: () => gaveUp.add(map),
                        /* A layer mounted, a layer removed (the effect was
                         * switched off), a layer a style reload dropped and
                         * that was put back: the stack follows. */
                        onChange: syncLive
                    });
                } catch {
                    live = null;
                }
                if (!live) return false;
                liveKey = key;
            }
            const ok = live.apply(snapshot);
            syncLive();
            /* An effect that is on and could not be drawn: the row is told, and
             * redraws itself with the overlays. */
            const lost = live.fallback ? Object.keys(live.fallback()).some((name) => fallbackOf(snapshot, name)) : false;
            return ok && !lost;
        }
        /** The slots the live layers take, by what is really on the map. */
        function syncLive() {
            for (const slot of Object.keys(LIVE_IDS)) {
                if (map.getLayer(LIVE_IDS[slot])) slots[slot] = { id: LIVE_IDS[slot], kind: 'live', live: true };
                else if (slots[slot] && slots[slot].live) delete slots[slot];
            }
            reorder();
            changed();
        }
        const clear = (slot) => {
            if (slot === 'shade') native(slot, 'hillshade', null);
            else if (slot === 'hypsometry') native(slot, 'color-relief', null);
            else if (slot === 'lighting') lighting(null);
            else if (slot === 'lidar') lidar(null);
            else raster(slot, null);
        };
        const ids = (from, to) => ORDER.slice(ORDER.indexOf(from), to == null ? undefined : ORDER.indexOf(to)).flatMap(slotIds);
        if (typeof map.on === 'function')
            map.on('error', (event) => {
                const error = (event && event.error) || event;
                listeners.slice().forEach((fn) => fn(error));
            });
        return {
            map,
            whenReady,
            setDem,
            hillshade: (paint) => native('shade', 'hillshade', paint),
            colorRelief: (paint) => native('hypsometry', 'color-relief', paint),
            raster,
            lidar,
            lidarDem,
            lidarShade,
            lighting,
            clear,
            /* For the 3D deck: what sits below the live lighting layers
             * (everything up to the hillshade) and what sits above them. */
            below: () => ids('local', 'matcap'),
            above: () => ids('materials'),
            onError: (fn) => listeners.push(fn),
            stats: () => ({ dem: demKey, slots: Object.keys(slots), lidar: [...lidarLayers.keys()], live: live ? live.stats() : null })
        };
    }
    function stackFor(map) {
        if (!stacks.has(map))
            stacks.set(
                map,
                createStack(root.maplibregl, map, {
                    external: true,
                    externalLighting: true,
                    onChange: () => {
                        const viewer = root.DetectLabMap3D;
                        if (!viewer || typeof viewer.syncLayers !== 'function') return;
                        clearTimeout(stackFor.timer);
                        stackFor.timer = setTimeout(() => viewer.syncLayers(), 60);
                    }
                })
            );
        return stacks.get(map);
    }

    // ── the 2D host: a MapLibre map glued to the Leaflet map ────────────────
    const hosts = new WeakMap(); // Leaflet map → Promise<stack|null>
    const hostStacks = new WeakMap(); // Leaflet map → stack, once it exists
    let enabled = false;
    function createHost(lmap, maplibre) {
        const parent = lmap.getPane('mapPane') || lmap.getContainer();
        const pane = document.createElement('div');
        pane.className = 'dl-terrain-gl-pane';
        pane.style.cssText =
            'position:absolute;left:0;top:0;z-index:400;pointer-events:none;overflow:hidden;contain:strict;';
        const wrap = document.createElement('div');
        /* Leaflet only animates a zoom when something in the container is
         * zoom-animated (js/leaflet.js _nothingToAnimate): the host says so. */
        wrap.className = 'leaflet-zoom-animated';
        wrap.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 0;';
        pane.append(wrap);
        parent.append(pane);
        const center = lmap.getCenter();
        const map = new maplibre.Map({
            container: wrap,
            style: {
                version: 8,
                sources: {},
                layers: [{ id: 'dl-gl-bg', type: 'background', paint: { 'background-color': 'rgba(0,0,0,0)' } }]
            },
            center: [center.lng, center.lat],
            zoom: lmap.getZoom() - 1,
            bearing: 0,
            interactive: false,
            attributionControl: false,
            fadeDuration: 0,
            trackResize: false,
            canvasContextAttributes: { antialias: false }
        });
        const stack = createStack(maplibre, map, {});
        let lastSize = { x: 0, y: 0 },
            lastPos = { x: 0, y: 0 },
            lastSig = '',
            zoomed = false,
            zoomTurn = 0,
            raf = 0,
            awake = 0;
        const paused = () => !!root.DetectLabMap3D?.isOpen?.();
        function sync() {
            const size = lmap.getSize();
            if (size.x !== lastSize.x || size.y !== lastSize.y) {
                lastSize = size;
                pane.style.width = size.x + 'px';
                pane.style.height = size.y + 'px';
                map.resize();
            }
            /* The map pane moves under a pan (inertia, flyTo): the host stays
             * where the viewport is, so it is moved the opposite way. */
            const pos = typeof lmap._getMapPanePos === 'function' ? lmap._getMapPanePos() : null;
            const px = pos ? pos.x : 0,
                py = pos ? pos.y : 0;
            if (px !== lastPos.x || py !== lastPos.y) {
                lastPos = { x: px, y: py };
                pane.style.transform = `translate3d(${-px}px, ${-py}px, 0)`;
            }
            const animating = !!lmap._animatingZoom;
            /* While Leaflet animates a zoom, its panes keep the view they have
             * and are scaled by CSS: so does the host (see zoomAnim). It is
             * moved to the new view when the animation is over. */
            if (!paused() && !(zoomed && animating)) {
                const c = lmap.getCenter(),
                    z = lmap.getZoom();
                const sig = c.lng + ',' + c.lat + ',' + z;
                if (sig !== lastSig) {
                    lastSig = sig;
                    /* North-up, always: the pane turns with Leaflet's map
                     * pane, so a bearing here would turn the terrain twice. */
                    map.jumpTo({ center: [c.lng, c.lat], zoom: z - 1, bearing: 0 });
                    map.redraw();
                }
            }
            /* A CSS zoom animation is over: the host is drawn at the new view
             * first, then let go of the transform that scaled the old one. */
            if (zoomed && !animating) {
                zoomed = false;
                const turn = ++zoomTurn;
                const drop = () => {
                    // A new zoom animation took over: its transform stays.
                    if (turn !== zoomTurn) return;
                    wrap.style.transition = 'none';
                    wrap.style.transform = 'none';
                };
                map.once('render', drop);
                setTimeout(drop, 120);
            }
        }
        /** Leaflet's own zoom animation: the panes are scaled with the same
         *  transform and the same 250 ms curve, so the host is glued to them
         *  (js/leaflet.js _setZoomTransform). */
        function zoomAnim(event) {
            if (paused() || typeof lmap._getNewPixelOrigin !== 'function') return;
            const scale = lmap.getZoomScale(event.zoom, lmap._zoom);
            const from = lmap._pixelOrigin,
                to = lmap._getNewPixelOrigin(event.center, event.zoom);
            /* What a tile level gets: origin × scale − new origin (js/leaflet.js
             * _setZoomTransform). The host's pane is moved back by the map
             * pane's position, which the scale has to undo as well. */
            const pos = typeof lmap._getMapPanePos === 'function' ? lmap._getMapPanePos() : null;
            const tx = Math.round(from.x * scale - to.x + (pos ? pos.x * (1 - scale) : 0)),
                ty = Math.round(from.y * scale - to.y + (pos ? pos.y * (1 - scale) : 0));
            wrap.style.transition = 'transform 0.25s cubic-bezier(0,0,0.25,1)';
            wrap.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
            zoomed = true;
            zoomTurn++;
        }
        function frame() {
            raf = 0;
            sync();
            if (--awake > 0) raf = requestAnimationFrame(frame);
        }
        const wake = () => {
            awake = Math.max(awake, 120);
            if (!raf) raf = requestAnimationFrame(frame);
        };
        for (const name of ['movestart', 'zoomstart', 'move', 'zoom', 'rotate', 'resize', 'viewreset', 'moveend', 'zoomend'])
            lmap.on(name, () => {
                sync();
                wake();
            });
        lmap.on('zoomanim', (event) => {
            zoomAnim(event);
            wake();
        });
        sync();
        return stack;
    }
    /** Load MapLibre and glue a host to this Leaflet map. Resolves null (and
     *  the Leaflet overlays stay) when there is no MapLibre or no WebGL. */
    function enable(lmap) {
        if (!lmap) return Promise.resolve(null);
        if (hosts.has(lmap)) return hosts.get(lmap);
        const promise = (async () => {
            const viewer = root.DetectLabMap3D;
            if (!T || !viewer || typeof viewer.loadMapLibre !== 'function') return null;
            const maplibre = await viewer.loadMapLibre();
            if (!registerProtocols(maplibre)) return null;
            const stack = createHost(lmap, maplibre);
            hostStacks.set(lmap, stack);
            enabled = true;
            if (typeof root.dispatchEvent === 'function' && typeof root.CustomEvent === 'function')
                root.dispatchEvent(new root.CustomEvent('dl-terrain-gl-ready'));
            return stack;
        })().catch(() => null);
        hosts.set(lmap, promise);
        return promise;
    }
    /** Can the Lighting Effects row be drawn as live GL layers on this map's
     *  host? The live layers (js/map3d-live-lighting.js) take plain XYZ
     *  Terrarium / Terrain-RGB tiles and need WebGL2 and MapLibre's tile mesh;
     *  anything else — a LERC source, a protocol, a local file, no live
     *  lighting script — and the row keeps the Leaflet overlays that drew it
     *  before, which read every kind of source. */
    function canLight(settings, lmap) {
        if (!liveDem(settings && settings.shade && settings.shade.source)) return false;
        const api = root.DetectLabLiveLighting;
        const maplibre = root.maplibregl;
        if (!api || typeof api.create !== 'function') return false;
        if (!maplibre || typeof maplibre.createTileMesh !== 'function') return false;
        const stack = lmap && hostStacks.get(lmap);
        if (!stack || !stack.map) return false;
        if (gaveUp.has(stack.map)) return false;
        try {
            return !!stack.map.getCanvas().getContext('webgl2');
        } catch {
            return false;
        }
    }
    const viewerMap = () => {
        const viewer = root.DetectLabMap3D;
        try {
            return viewer && typeof viewer.isOpen === 'function' && viewer.isOpen() && typeof viewer.getMap === 'function'
                ? viewer.getMap()
                : null;
        } catch {
            return null;
        }
    };
    const isEnabled = () => enabled || !!viewerMap();

    // ── what a row of the sheet gets instead of a Leaflet overlay ───────────
    /** A layer with the interface js/visualization-modes.js uses (addTo,
     *  remove, setOpacity, on, relight), backed by the stack. Null when this
     *  mode has no MapLibre form, or MapLibre is not there: the row then
     *  falls back to the Leaflet overlay. */
    function layer(lmap, mode, settings, active, name, files, pass) {
        if (!T || !ORDER.includes(mode) || !isEnabled()) return null;
        /* Lighting Effects have a live form only over a DEM the live layers
         * can take (canLight). Over any other source the row keeps the
         * Leaflet overlays that drew it before: they read every kind of
         * source. */
        if (mode === 'lighting' && !canLight(settings, lmap)) return null;
        if (mode === 'lidar' && !root.DLLidarHillshade) return null;
        const keys = Array.isArray(active) ? active.slice() : [];
        const listeners = {};
        let attached = false,
            bound = null,
            lit = null,
            queued = false;
        const snapshot = () => {
            const on = (id) => keys.includes(id);
            return {
                enabled: true,
                master: layer.options.opacity,
                matcap: { ...settings.matcap, enabled: on('matcap') },
                phong: { ...settings.phong, enabled: on('phong') },
                shadow: { ...settings.shadow, enabled: on('shadow') }
            };
        };
        const target = () => {
            const map = viewerMap();
            if (map) return stackFor(map);
            return hosts.get(lmap) || null;
        };
        function applyNow() {
            queued = false;
            const wanted = target();
            return Promise.resolve(wanted)
                .then((stack) => {
                    if (bound && bound !== stack) {
                        try {
                            bound.clear(mode);
                        } catch {
                            /* the map it was on is gone */
                        }
                    }
                    bound = stack || null;
                    if (!stack) return null;
                    return stack.whenReady().then(() => stack);
                })
                .then((stack) => {
                    if (!stack) return;
                    if (!attached) {
                        stack.clear(mode);
                        if (mode === 'lidar') root.DetectLabMap3D?.applyHillshade?.(null);
                        return;
                    }
                    /* Mobile 3D: a restricted row is drawn inside its 1 km
                     * area only, and not at all before one is chosen. */
                    const disc = layer.restrict3d && stack.map === viewerMap() ? root.DLVizArea?.current() || null : null;
                    if (disc && disc.pending) {
                        stack.clear(mode);
                        if (mode === 'lidar' || mode === 'shade') root.DetectLabMap3D?.applyHillshade?.(null);
                        return;
                    }
                    if (mode === 'shade' && disc) {
                        /* The native hillshade cannot be cut to a circle: the
                         * kernel's own tiles draw it here. */
                        stack.raster(mode, T.overlaySpec(mode, settings, ['shade'], files), layer.options.opacity, disc);
                        root.DetectLabMap3D?.applyHillshade?.(null);
                    } else if (mode === 'shade') {
                        stack.setDem(settings.shade.source);
                        stack.hillshade(hillshadePaint(settings.shade, layer.options.opacity));
                    } else if (mode === 'hypsometry') {
                        stack.setDem(settings.shade.source);
                        stack.colorRelief(colorReliefPaint(settings.elevation, layer.options.opacity));
                    } else if (mode === 'lighting') {
                        if (stack.lighting(snapshot(), settings.shade.source) === false)
                            layer.fire('tileerror', { error: Error('the live lighting layers cannot draw this') });
                    } else if (mode === 'lidar') {
                        /* The row's hillshade, lit from the LiDAR elevation:
                         * the paint is the row's own (direction, altitude,
                         * exaggeration, colours, method). With the „Default
                         * settings” tick the layer is instead drawn exactly
                         * as published on ArcGIS: no live hillshade at all,
                         * the provider's own tiles raw (their params read
                         * the tick in js/lidar-hillshade.js). */
                        const asPublished = !!(settings.shade && settings.shade.lidarDefault);
                        const paint = hillshadePaint(settings.shade, layer.options.opacity);
                        if (disc) {
                            /* No live hillshade over the whole archive: the
                             * chosen layer's own tiles, inside the area. */
                            stack.lidarShade(null);
                            stack.lidar(settings.shade, keys, layer.options.opacity, disc);
                            root.DetectLabMap3D?.applyHillshade?.(null);
                        } else if (stack.external) {
                            /* 3D: the viewer's own hillshade layer reads the
                             * DEM the terrain is draped on, and takes the
                             * row's settings (its own paint rules, its own
                             * opacity). As published: no live shade on the
                             * terrain either. */
                            stack.lidar(settings.shade, keys, layer.options.opacity);
                            root.DetectLabMap3D?.applyHillshade?.(asPublished ? null : settings.shade);
                        } else if (asPublished) {
                            stack.lidarShade(null);
                            stack.lidar(settings.shade, keys, layer.options.opacity);
                        } else {
                            const H = root.DLLidarHillshade;
                            const defs = H ? keys.map((key) => H.layer(key)).filter(Boolean) : [];
                            stack.lidarDem(defs, settings.shade.source).then((live) => {
                                if (!attached || bound !== stack) return;
                                stack.lidarShade(live ? paint : null);
                                stack.lidar(settings.shade, keys, layer.options.opacity);
                            });
                        }
                    } else stack.raster(mode, T.overlaySpec(mode, settings, keys.slice(), files, pass), layer.options.opacity, disc);
                })
                .catch((error) => layer.fire('tileerror', { error }));
        }
        const schedule = () => {
            if (queued) return;
            queued = true;
            Promise.resolve().then(applyNow);
        };
        const layer = {
            options: { name, pane: 'dl-viz-' + mode, opacity: 1, gl: true },
            _dlGl: true,
            on(type, fn) {
                (listeners[type] = listeners[type] || []).push(fn);
                return layer;
            },
            once(type, fn) {
                return layer.on(type, fn);
            },
            fire(type, data) {
                (listeners[type] || []).slice().forEach((fn) => fn(data));
                return layer;
            },
            isLoading: () => false,
            setOpacity(value) {
                layer.options.opacity = value;
                if (attached) schedule();
                return layer;
            },
            addTo() {
                attached = true;
                schedule();
                return layer;
            },
            remove() {
                attached = false;
                schedule();
                return layer;
            },
            /** The shared light turned, or a setting of the row moved
             *  (js/visualization-modes.js relight). */
            relight(next) {
                const LIT = ['shade', 'phong', 'shadow', 'buildings', 'matcap'];
                const stamp = JSON.stringify(LIT.map((key) => (next && next[key]) || null));
                if (stamp === lit) return { changed: false, tiles: 0 };
                lit = stamp;
                for (const key of LIT) if (settings[key] && next && next[key]) Object.assign(settings[key], next[key]);
                if (attached) schedule();
                /* The LiDAR row's 3D copy is the viewer's own hillshade layer,
                 * which applyNow writes directly: the deck has nothing to
                 * re-read for it. */
                return { changed: true, tiles: 0, deck: mode !== 'lidar' };
            },
            /** 2D ⇄ 3D: the same layer on the other map. */
            retarget: schedule
        };
        return layer;
    }

    const api = {
        VERSION: '2026-12-23-terrain-gl-v7',
        ORDER,
        hillshadePaint,
        colorReliefPaint,
        realStops,
        encodeDem,
        demUrl,
        registerProtocols,
        enable,
        isEnabled,
        canLight,
        layer,
        /** The stack on a MapLibre map (the 3D deck reads its layer ids). */
        stackFor,
        deckIds(map) {
            const stack = stacks.get(map);
            return stack ? { below: stack.below(), above: stack.above() } : null;
        }
    };
    root.DLTerrainGL = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
