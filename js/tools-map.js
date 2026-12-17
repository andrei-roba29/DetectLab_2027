/* ==========================================================================
 * DetectLab Tools — the map under the tools.
 *
 *   window.DetectLabToolsMap
 *     start()            watch the map on screen (2D Leaflet ⇄ 3D MapLibre)
 *     view()             the map the tools act on: { kind: '2d' | '3d', map }
 *     onClick(fn)        a click on that map: fn({ lng, lat, originalEvent })
 *     onView(fn)         the map changed (2D ⇄ 3D, or the first one appeared)
 *     marker(id, spec)   a pin with an optional label:
 *                        { lng, lat, color, label, hollow }
 *     line(id, spec)     { segments: [{ coords: [[lng, lat], …], color }],
 *                          width, opacity, dashed }
 *     remove(id)         drop a marker or a line
 *     slicer(params)     the Plane Slicer layer, or null to take it off
 *     source()           the DEM the active view shows
 *     tileZoom(source)   the zoom of the tiles on screen
 *     radii()            the search radii (px) of the modes the readings use
 *     elevation()        the 3D mesh height under a point (null in 2D)
 *     fit(bbox, share)   frame [west, south, east, north], `share` of the view left free
 *     centerOn(lng, lat, zoom)
 *     center(), zoom()
 *
 * DetectLab has one map on screen at a time: the 2D Leaflet map, or the 3D
 * MapLibre deck over it. The tools draw on whichever is showing, and every
 * pin, line and slicer tile moves over with the view — the tools themselves
 * only ever describe what should be on the map.
 * ========================================================================== */
(function () {
    'use strict';
    const E = window.DetectLabToolsElevation;
    const viewer = window.DetectLabMap3D;
    const SLICER_SOURCE = 'tl-slicer';
    const SLICER_LAYER = 'tl-slicer-layer';
    /* The slicer keeps the values it compared for this many bytes of tiles,
     * so dragging the altitude slider repaints without reading the DEM again. */
    const CACHE_BYTES = 48 * 1024 * 1024;
    const PIN_PANE = 'dl-tools-pins';
    const LINE_PANE = 'dl-tools-lines';
    const SLICER_PANE = 'dl-tools-slicer';

    let view = null;                // { kind, map }
    const clicks = new Set();
    const watchers = new Set();
    const overlays = new Map();     // id → { type, spec, handles }
    let slicerSpec = null;
    let slicerHandle = null;
    let slicerGeneration = 0;
    const cache = new Map();
    let cacheBytes = 0;
    let timer = null;
    let protocol = false;
    let retries = 0;

    /* ── which map ──────────────────────────────────────────────────────── */

    function resolve() {
        try {
            if (viewer && viewer.isOpen && viewer.isOpen()) {
                const map = viewer.getMap && viewer.getMap();
                if (map) return { kind: '3d', map };
            }
        } catch (e) { /* the deck is still opening */ }
        const map = window._dlMap;
        return map ? { kind: '2d', map } : null;
    }

    function onLeafletClick(event) {
        emit({ lng: event.latlng.lng, lat: event.latlng.lat, originalEvent: event.originalEvent });
    }
    function onMapLibreClick(event) {
        emit({ lng: event.lngLat.lng, lat: event.lngLat.lat, originalEvent: event.originalEvent });
    }
    function emit(point) {
        clicks.forEach((fn) => {
            try { fn(point); } catch (error) { console.error('[Tools] click tool failed:', error); }
        });
    }
    function onMoveEnd() {
        /* A label that would run off the right edge moves to the pin's left. */
        let changed = false;
        overlays.forEach((entry) => {
            if (entry.type !== 'marker' || !entry.spec.label) return;
            const side = sideFor(view, entry.spec.lng, entry.spec.lat);
            if (side !== entry.side) changed = true;
        });
        if (changed) redrawAll();
    }
    function bind() {
        if (!view) return;
        try {
            view.map.on('click', view.kind === '2d' ? onLeafletClick : onMapLibreClick);
            view.map.on('moveend', onMoveEnd);
        } catch (e) { /* not ready */ }
    }
    function unbind() {
        if (!view) return;
        try {
            view.map.off('click', view.kind === '2d' ? onLeafletClick : onMapLibreClick);
            view.map.off('moveend', onMoveEnd);
        } catch (e) { /* gone */ }
    }

    /** The map changed: draw everything again on the new one. */
    function check() {
        const next = resolve();
        if ((next && next.map) === (view && view.map)) return;
        unbind();
        view = next;
        retries = 0;
        bind();
        redrawAll();
        applySlicer();
        watchers.forEach((fn) => {
            try { fn(view); } catch (error) { console.error('[Tools] view watcher failed:', error); }
        });
    }
    function start() {
        if (timer) return;
        check();
        /* The deck announces itself; the poll is the fallback for a hand-off
         * that fires before the new map exists, and for the 2D map that the
         * app publishes after the sheet. */
        timer = setInterval(check, 1000);
        window.addEventListener('detectlab:3d-ready', check);
        window.addEventListener('detectlab:3d-closed', check);
    }

    /* ── pins ───────────────────────────────────────────────────────────── */

    /** The label goes on the left of a pin that sits near the right edge. */
    function sideFor(v, lng, lat) {
        try {
            if (v.kind === '2d') {
                const size = v.map.getSize();
                return v.map.latLngToContainerPoint([lat, lng]).x > size.x - 150 ? 'left' : 'right';
            }
            const width = v.map.getContainer().clientWidth;
            return v.map.project([lng, lat]).x > width - 150 ? 'left' : 'right';
        } catch (e) {
            return 'right';
        }
    }
    function pin(spec, side) {
        const el = document.createElement('div');
        el.className = 'tl-pin tl-pin-' + side;
        const dot = document.createElement('span');
        dot.className = 'tl-pin-dot';
        if (spec.hollow) {
            dot.style.background = '#fff';
            dot.style.borderColor = spec.color || '#ef4444';
        } else dot.style.background = spec.color || '#ef4444';
        el.append(dot);
        if (spec.label) {
            const label = document.createElement('span');
            label.className = 'tl-pin-label';
            label.textContent = spec.label;
            el.append(label);
        }
        return el;
    }
    function drawMarker(v, spec, side) {
        const el = pin(spec, side);
        if (v.kind === '2d') {
            const L = window.L;
            if (!L || !L.marker) return [];
            return [
                L.marker([spec.lat, spec.lng], {
                    icon: L.divIcon({ className: 'tl-pin-icon', html: el.outerHTML, iconSize: [0, 0], iconAnchor: [0, 0] }),
                    pane: pane(v.map, PIN_PANE, 668),
                    interactive: false,
                    keyboard: false
                }).addTo(v.map)
            ];
        }
        const ml = window.maplibregl;
        if (!ml || !ml.Marker) return [];
        return [new ml.Marker({ element: el, anchor: 'center' }).setLngLat([spec.lng, spec.lat]).addTo(v.map)];
    }

    /* ── lines ──────────────────────────────────────────────────────────── */

    function pane(map, name, zIndex) {
        const host = map.getPane(name) || map.createPane(name);
        host.style.zIndex = String(zIndex);
        host.style.pointerEvents = 'none';
        return name;
    }
    function drawLine(v, id, spec) {
        const segments = spec.segments || [];
        const width = spec.width || 3;
        const opacity = spec.opacity === null || spec.opacity === undefined ? 1 : spec.opacity;
        if (v.kind === '2d') {
            const L = window.L;
            if (!L || !L.polyline) return [];
            const name = pane(v.map, LINE_PANE, 645);
            return segments.map((segment) =>
                L.polyline(
                    segment.coords.map((c) => [c[1], c[0]]),
                    {
                        pane: name,
                        color: segment.color || '#3b82f6',
                        weight: width,
                        opacity,
                        dashArray: spec.dashed ? '6 5' : null,
                        lineCap: 'round',
                        lineJoin: 'round',
                        interactive: false
                    }
                ).addTo(v.map)
            );
        }
        const map = v.map;
        const sourceId = 'tl-line-' + id;
        const layerId = sourceId + '-layer';
        const data = {
            type: 'FeatureCollection',
            features: segments.map((segment) => ({
                type: 'Feature',
                properties: { color: segment.color || '#3b82f6' },
                geometry: { type: 'LineString', coordinates: segment.coords }
            }))
        };
        const paint = {
            'line-color': ['get', 'color'],
            'line-width': width,
            'line-opacity': opacity,
            'line-dasharray': spec.dashed ? [2, 1.6] : undefined
        };
        map.addSource(sourceId, { type: 'geojson', data });
        map.addLayer({
            id: layerId,
            type: 'line',
            source: sourceId,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint
        });
        return [
            {
                remove() {
                    if (map.getLayer(layerId)) map.removeLayer(layerId);
                    if (map.getSource(sourceId)) map.removeSource(sourceId);
                }
            }
        ];
    }

    /* ── what is on the map ─────────────────────────────────────────────── */

    function drawOne(id, entry) {
        if (!view) return [];
        if (entry.type === 'marker') {
            entry.side = sideFor(view, entry.spec.lng, entry.spec.lat);
            return drawMarker(view, entry.spec, entry.side);
        }
        return drawLine(view, id, entry.spec);
    }
    function drop(entry) {
        entry.handles.forEach((handle) => {
            try { handle.remove(); } catch (e) { /* the map is gone */ }
        });
        entry.handles = [];
    }
    /** Every overlay again, on the map showing now. The 3D deck can refuse a
     *  layer while its style is still loading: try again shortly. */
    function redrawAll() {
        let failed = false;
        overlays.forEach((entry, id) => {
            drop(entry);
            try {
                entry.handles = drawOne(id, entry);
            } catch (error) {
                failed = true;
                console.warn('[Tools] overlay not drawn yet:', error && error.message);
            }
        });
        if (failed && view && view.kind === '3d' && retries++ < 20) setTimeout(redrawAll, 300);
    }
    function put(id, type, spec) {
        const entry = overlays.get(id);
        if (entry && JSON.stringify(entry.spec) === JSON.stringify(spec)) return;
        if (entry) drop(entry);
        const next = { type, spec, handles: [], side: null };
        overlays.set(id, next);
        try {
            next.handles = drawOne(id, next);
        } catch (error) {
            console.warn('[Tools] overlay not drawn:', error && error.message);
        }
    }
    function remove(id) {
        const entry = overlays.get(id);
        if (!entry) return;
        drop(entry);
        overlays.delete(id);
    }

    /* ── the Plane Slicer ───────────────────────────────────────────────── */

    /** The tile (z, x, y) of `size` px as a box of world pixels at the zoom
     *  the source can be read at: a tile past the pyramid's end is a piece of
     *  its ancestor. */
    function tileBox(source, z, x, y, size) {
        const zoom = Math.max(source.minzoom, Math.min(source.maxzoom, z));
        const span = size * Math.pow(2, zoom - z);
        return { zoom, box: [x * span, y * span, (x + 1) * span, (y + 1) * span] };
    }
    function cachedValues(source, z, x, y, size, params, signal) {
        const tile = tileBox(source, z, x, y, size);
        const key = [source.id, params.reference === 'lrm' ? 'lrm' + E.lrmLevel(params.lrmRadius) : 'abs', tile.zoom, tile.box.join(','), size].join('|');
        const hit = cache.get(key);
        if (hit) {
            cache.delete(key);
            cache.set(key, hit);
            return Promise.resolve(hit);
        }
        return E.slicerValues(source, tile.zoom, tile.box, size, params, signal).then((read) => {
            const values = read.values;
            if (values.length === size * size) {
                cache.set(key, values);
                cacheBytes += values.byteLength;
                while (cacheBytes > CACHE_BYTES && cache.size > 1) {
                    const oldest = cache.keys().next().value;
                    cacheBytes -= cache.get(oldest).byteLength;
                    cache.delete(oldest);
                }
            }
            return values;
        });
    }
    /* The opacity lives on the layer, so the cached values (and the tiles
     * drawn from them) do not depend on it. */
    function paint(values, size, params) {
        return E.slicerPixels(values, size, { value: params.value, side: params.side, color: params.color, opacity: 1 });
    }
    /* A PNG of `size` × `size` RGBA bytes.
     *
     * Encoded without a canvas where the browser has CompressionStream: a
     * canvas readback (toBlob) waits on the GPU process, so a slicer tile
     * asked for while the 3D map is drawing stalls the page for as long as
     * the map's own frame takes. Deflating the scanlines here never touches
     * the GPU. The canvas stays as the fallback. */
    const CRC_TABLE = (() => {
        const table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c >>> 0;
        }
        return table;
    })();
    function crc32(bytes, from, to) {
        let c = 0xffffffff;
        for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    }
    function pngChunk(type, data) {
        const out = new Uint8Array(12 + data.length);
        const view = new DataView(out.buffer);
        view.setUint32(0, data.length);
        for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
        out.set(data, 8);
        view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
        return out;
    }
    function encodePng(rgba, size) {
        const stride = size * 4 + 1;
        const raw = new Uint8Array(stride * size);
        for (let y = 0; y < size; y++) raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * stride + 1);
        const header = new Uint8Array(13);
        const view = new DataView(header.buffer);
        view.setUint32(0, size);
        view.setUint32(4, size);
        header[8] = 8;   /* 8 bits per channel */
        header[9] = 6;   /* RGBA */
        const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', header)];
        /* 'deflate' is the zlib stream an IDAT chunk holds. */
        return new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate')))
            .arrayBuffer()
            .then((zlib) => {
                const tail = [pngChunk('IDAT', new Uint8Array(zlib)), pngChunk('IEND', new Uint8Array(0))];
                const total = parts.concat(tail).reduce((n, part) => n + part.length, 0);
                const out = new Uint8Array(total);
                let at = 0;
                for (const part of parts.concat(tail)) {
                    out.set(part, at);
                    at += part.length;
                }
                return out.buffer;
            });
    }
    function toPng(rgba, size) {
        if (typeof CompressionStream === 'function' && typeof Response === 'function') {
            try {
                return encodePng(rgba, size).catch(() => toPngWithCanvas(rgba, size));
            } catch (error) {
                /* fall through to the canvas */
            }
        }
        return toPngWithCanvas(rgba, size);
    }
    function toPngWithCanvas(rgba, size) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').putImageData(new ImageData(rgba, size, size), 0, 0);
        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then(resolve, reject) : reject(new Error('The slicer tile could not be encoded.'))), 'image/png');
        });
    }
    let blank = null;
    function blankTile() {
        if (!blank) blank = toPng(new Uint8ClampedArray(4), 1);
        return blank;
    }
    function ensureProtocol() {
        const ml = window.maplibregl;
        if (protocol || !ml || typeof ml.addProtocol !== 'function') return;
        protocol = true;
        ml.addProtocol('dlslicer', (params, abortController) => {
            const match = /^dlslicer:\/\/(\d+)\/(\d+)\/(\d+)/.exec(String((params && params.url) || ''));
            /* `source` is the function above: the DEM is `dem` here. */
            const dem = slicerSpec ? source() : null;
            if (!match || !dem) return Promise.reject(new Error('[Tools] malformed dlslicer:// URL'));
            const z = Number(match[1]), x = Number(match[2]), y = Number(match[3]);
            if (x >= Math.pow(2, z) || y >= Math.pow(2, z)) return blankTile().then((data) => ({ data }));
            const signal = abortController && abortController.signal;
            const size = dem.tileSize;
            return cachedValues(dem, z, x, y, size, slicerSpec, signal)
                .then((values) => toPng(paint(values, size, slicerSpec), size))
                .then((data) => ({ data }));
        });
    }
    function addSlicer3d(map, source, params) {
        ensureProtocol();
        const style = map.getStyle && map.getStyle();
        const firstSymbol = style && style.layers ? style.layers.find((layer) => layer.type === 'symbol') : null;
        map.addSource(SLICER_SOURCE, {
            type: 'raster',
            tiles: ['dlslicer://{z}/{x}/{y}'],
            tileSize: source.tileSize,
            minzoom: source.minzoom,
            maxzoom: source.maxzoom,
            attribution: source.attribution
        });
        map.addLayer(
            {
                id: SLICER_LAYER,
                type: 'raster',
                source: SLICER_SOURCE,
                paint: { 'raster-opacity': params.opacity, 'raster-resampling': 'nearest' }
            },
            firstSymbol ? firstSymbol.id : undefined
        );
        return {
            setOpacity(opacity) {
                if (map.getLayer(SLICER_LAYER)) map.setPaintProperty(SLICER_LAYER, 'raster-opacity', opacity);
            },
            remove() {
                if (map.getLayer(SLICER_LAYER)) map.removeLayer(SLICER_LAYER);
                if (map.getSource(SLICER_SOURCE)) map.removeSource(SLICER_SOURCE);
            }
        };
    }
    function addSlicer2d(map, source, params) {
        const L = window.L;
        if (!L || !L.GridLayer) return null;
        const name = pane(map, SLICER_PANE, 405);
        const Layer = L.GridLayer.extend({
            createTile(coords, done) {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 256;
                const generation = slicerGeneration;
                /* Leaflet's own 256 px tile, on the DEM's grid: one level up for
                 * a 512 px source, the same zoom for a 256 px one. */
                const zoom = E.leafletTileZoom(coords.z, source.tileSize, 1);
                cachedValues(source, zoom, coords.x, coords.y, 256, params, null).then(
                    (values) => {
                        if (generation === slicerGeneration) {
                            canvas.getContext('2d').putImageData(new ImageData(paint(values, 256, params), 256, 256), 0, 0);
                        }
                        done(null, canvas);
                    },
                    (error) => done(error, canvas)
                );
                return canvas;
            }
        });
        const layer = new Layer({
            pane: name,
            tileSize: 256,
            opacity: params.opacity,
            keepBuffer: 1,
            updateWhenZooming: false,
            maxZoom: 20,
            attribution: source.attribution
        });
        layer.addTo(map);
        return {
            setOpacity(opacity) { layer.setOpacity(opacity); },
            remove() { map.removeLayer(layer); }
        };
    }
    function applySlicer() {
        if (slicerHandle) {
            try { slicerHandle.remove(); } catch (e) { /* the map is gone */ }
            slicerHandle = null;
        }
        if (!slicerSpec || !view) return;
        const source_ = source();
        if (!source_) return;
        try {
            slicerHandle = view.kind === '3d' ? addSlicer3d(view.map, source_, slicerSpec) : addSlicer2d(view.map, source_, slicerSpec);
        } catch (error) {
            console.warn('[Tools] slicer not drawn:', error && error.message);
        }
    }
    /** Show the slicer with these parameters, or take it off with null. Only
     *  the opacity changed: the tiles stay, the layer's opacity moves. */
    function slicer(params) {
        const next = params ? Object.assign({}, params) : null;
        const prev = slicerSpec;
        slicerSpec = next;
        if (!next) {
            slicerGeneration++;
            applySlicer();
            return;
        }
        const sameTiles =
            prev &&
            prev.value === next.value &&
            prev.side === next.side &&
            String(prev.color) === String(next.color) &&
            prev.reference === next.reference &&
            prev.lrmRadius === next.lrmRadius;
        if (sameTiles && slicerHandle) {
            slicerHandle.setOpacity(next.opacity);
            return;
        }
        slicerGeneration++;
        applySlicer();
    }

    /* ── what the tools ask the map ─────────────────────────────────────── */

    /** The DEM the active view shows: in 2D the one the shading is drawn
     *  from (Sources → Terrain), in 3D the one the deck drapes. */
    function source() {
        if (!E) return null;
        let id = null;
        if (view && view.kind === '2d') {
            try { id = document.querySelector('#vm-shade [data-param="source"]')?.value || null; } catch (e) { id = null; }
        }
        return E.demSource(id);
    }
    /** The zoom of the tiles on screen: the modes' radii are in its pixels. */
    function tileZoom(source_) {
        if (!view || !source_) return 0;
        return view.kind === '3d'
            ? E.viewTileZoom(view.map.getZoom(), source_.tileSize)
            : E.leafletTileZoom(view.map.getZoom(), source_.tileSize, view.map.options.zoomSnap);
    }
    /** The search radii (px) of the modes the readings come from. */
    function radii() {
        const settings = (window.DetectLabVisualization && window.DetectLabVisualization.settings) || {};
        const of = (mode, fallback) => {
            const value = settings[mode] && settings[mode].radius;
            return Number.isFinite(value) ? value : fallback;
        };
        return { svf: of('svf', 8), openness: of('openness', 8), shadow: of('shadow', 256), lrm: of('lrm', 16) };
    }
    /** The 3D mesh's height under a point, true metres; null in 2D. */
    function elevation(lng, lat) {
        if (!view || view.kind !== '3d') return null;
        try {
            const height = view.map.queryTerrainElevation([lng, lat]);
            if (!Number.isFinite(height)) return null;
            const exaggeration = viewer && viewer.getExaggeration ? viewer.getExaggeration() : 1;
            return height / (exaggeration || 1);
        } catch (e) {
            return null;
        }
    }
    /** Frame [west, south, east, north]. `fraction` is the share of the view
     *  left free on every side (0.2: a fifth); without it, 48 px. */
    function fit(bbox, fraction) {
        if (!view || !Array.isArray(bbox) || bbox.length !== 4 || bbox.some((n) => !Number.isFinite(n))) return;
        const [west, south, east, north] = bbox;
        try {
            const pad = (width, height) => (fraction > 0 ? [width * fraction, height * fraction] : [48, 48]);
            if (view.kind === '2d') {
                const size = view.map.getSize();
                const [x, y] = pad(size.x, size.y);
                view.map.fitBounds([[south, west], [north, east]], { padding: [x, y], maxZoom: 17 });
            } else {
                const host = view.map.getContainer();
                const [x, y] = pad(host.clientWidth, host.clientHeight);
                view.map.fitBounds([[west, south], [east, north]], { padding: { top: y, right: x, bottom: y, left: x }, maxZoom: 17, duration: 800 });
            }
        } catch (e) { /* a map that is going away */ }
    }
    /** Move the view to a point, at `zoom` (or the zoom it has). */
    function centerOn(lng, lat, zoom_) {
        if (!view || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
        try {
            if (view.kind === '2d') view.map.setView([lat, lng], zoom_ === null || zoom_ === undefined ? view.map.getZoom() : zoom_, { animate: true });
            else view.map.easeTo({ center: [lng, lat], zoom: zoom_ === null || zoom_ === undefined ? view.map.getZoom() : zoom_, duration: 500 });
        } catch (e) { /* a map that is going away */ }
    }
    function center() {
        if (!view) return null;
        const c = view.map.getCenter();
        return { lng: c.lng, lat: c.lat };
    }
    function zoom() {
        return view ? view.map.getZoom() : 0;
    }

    window.DetectLabToolsMap = {
        start,
        view: () => view,
        onClick(fn) {
            clicks.add(fn);
            return () => clicks.delete(fn);
        },
        onView(fn) {
            watchers.add(fn);
            return () => watchers.delete(fn);
        },
        marker(id, spec) {
            if (!spec) return remove(id);
            put(id, 'marker', spec);
        },
        line(id, spec) {
            if (!spec) return remove(id);
            put(id, 'line', spec);
        },
        remove,
        slicer,
        /** Forget the slicer's cached values: the DEM behind them changed. */
        invalidate() {
            cache.clear();
            cacheBytes = 0;
            slicerGeneration++;
            applySlicer();
        },
        source,
        tileZoom,
        radii,
        elevation,
        fit,
        centerOn,
        center,
        zoom
    };
})();
