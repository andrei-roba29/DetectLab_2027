/* The 1 km area of the mobile 3D view (web and installed app).
 *
 * On a phone or tablet, three rows of Visualization Modes are drawn in 3D only
 * inside a 1 km radius the user picks: LiDAR/Hillshade, Relief Visualization
 * and Lighting Effects. Only the tiles touching that circle are asked for.
 * Every other layer, and the terrain itself, loads as before. 2D and desktop
 * are unchanged.
 *
 * The area lasts for one 3D visit. A 1 km LiDAR disc already chosen in the
 * "LiDAR in 3D" dialog is reused, so the point is not asked for twice. */
(function (root, document) {
    'use strict';
    const RADIUS_KM = 1;
    const EQUATOR_M = 40075016.686;
    const PENDING = Object.freeze({ pending: true });
    let chosen = null,
        banner = null,
        choosing = null;

    function isMobile() {
        try {
            if (root.matchMedia('(max-width: 768px)').matches) return true;
            const screen = root.screen || {};
            return (
                root.matchMedia('(pointer: coarse)').matches &&
                Math.min(screen.width || Infinity, screen.height || Infinity) <= 1100
            );
        } catch {
            return false;
        }
    }
    function area() {
        if (chosen) return chosen;
        const focus = root.DetectLabMap3D?.getLidarFocus?.();
        const disc = focus && focus.scope === 'disc' && focus.mask;
        return disc ? { lat: disc.lat, lng: disc.lng, radiusKm: RADIUS_KM } : null;
    }
    /** What a restricted row may draw in 3D: null (no limit), the area, or
     *  { pending: true } while no area has been picked (draw nothing). */
    const current = () => (isMobile() ? area() || PENDING : null);
    const rows = () => root.DetectLabVisualization?.restrictedRows?.() || [];
    const needsChoice = () => isMobile() && !area() && rows().length > 0;

    function announce() {
        if (root.CustomEvent) root.dispatchEvent(new root.CustomEvent('detectlab:vizarea'));
    }
    function set(point) {
        chosen = point ? { lat: point.lat, lng: point.lng, radiusKm: RADIUS_KM } : null;
        announce();
    }

    /* ── the circle, in Web-Mercator units (the world is 0…1) ── */
    function mercator(disc) {
        const rad = (disc.lat * Math.PI) / 180;
        return {
            x: (disc.lng + 180) / 360,
            y: (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2,
            r: (disc.radiusKm * 1000) / (EQUATOR_M * Math.cos(rad))
        };
    }
    function touches(disc, z, x, y) {
        const m = mercator(disc),
            n = Math.pow(2, z);
        const dx = Math.max(x / n - m.x, 0, m.x - (x + 1) / n);
        const dy = Math.max(y / n - m.y, 0, m.y - (y + 1) / n);
        return dx * dx + dy * dy <= m.r * m.r;
    }
    /** [west, south, east, north] of the circle: a raster source's `bounds`. */
    function bounds(disc) {
        const dLat = disc.radiusKm / 111.32;
        const dLng = dLat / Math.max(0.01, Math.cos((disc.lat * Math.PI) / 180));
        return [disc.lng - dLng, disc.lat - dLat, disc.lng + dLng, disc.lat + dLat];
    }
    /** The tile with everything outside the circle made transparent. */
    async function clip(bitmap, disc, coords) {
        if (!bitmap) return bitmap;
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const m = mercator(disc),
            n = Math.pow(2, coords.z);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.beginPath();
        ctx.arc((m.x * n - coords.x) * canvas.width, (m.y * n - coords.y) * canvas.height, m.r * n * canvas.width, 0, 2 * Math.PI);
        ctx.fill();
        bitmap.close?.();
        return root.createImageBitmap(canvas, { premultiplyAlpha: 'premultiply' });
    }

    /* ── picking the point ──
     * A tap only proposes the area: the point and its circle are drawn, the
     * user may tap elsewhere, and “See in 3D” confirms. */
    const COPY = {
        ro: {
            text: 'Atinge harta pentru a alege zona de 1 km.',
            picked: 'Rază de 1 km în jurul punctului. Atinge din nou ca să o muți.',
            go: 'Vezi în 3D',
            cancel: 'Renunță'
        },
        en: {
            text: 'Tap the map to choose the 1 km area.',
            picked: '1 km radius around the point. Tap again to move it.',
            go: 'See in 3D',
            cancel: 'Cancel'
        }
    };
    function hideBar() {
        banner?.remove();
        banner = null;
    }
    /** The bar at the bottom of the screen. Returns { ready() }, which enables
     *  “See in 3D” once a point is on the map. */
    function showBar(onConfirm, onCancel) {
        hideBar();
        const copy = COPY[root._currentLang?.() === 'ro' ? 'ro' : 'en'];
        banner = document.createElement('div');
        banner.id = 'viz-area-pick';
        banner.setAttribute('role', 'status');
        banner.style.cssText =
            'position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 84px);z-index:100000;' +
            'display:flex;flex-direction:column;gap:10px;max-width:420px;margin:0 auto;padding:12px 14px;' +
            'border-radius:14px;background:#0a1526;color:#ffe9b8;border:1px solid #c8a96e;font-size:14px;line-height:1.35';
        const text = document.createElement('span');
        text.textContent = copy.text;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:10px';
        const button = (label, style, action) => {
            const node = document.createElement('button');
            node.type = 'button';
            node.textContent = label;
            node.style.cssText = 'min-height:44px;padding:8px 14px;border-radius:10px;border:1px solid #c8a96e;font:inherit;' + style;
            node.onclick = action;
            row.appendChild(node);
            return node;
        };
        button(copy.cancel, 'background:none;color:inherit', onCancel);
        const go = button(copy.go, 'flex:1;background:#c8a96e;color:#0a1526;font-weight:600', onConfirm);
        go.disabled = true;
        go.style.opacity = '0.45';
        banner.append(text, row);
        document.body.appendChild(banner);
        return {
            ready() {
                text.textContent = copy.picked;
                go.disabled = false;
                go.style.opacity = '1';
            }
        };
    }

    /** The circle as a GeoJSON ring, for the 3D map. */
    function ring(point) {
        const [w, s, e, n] = bounds({ lat: point.lat, lng: point.lng, radiusKm: RADIUS_KM });
        return Array.from({ length: 65 }, (_, i) => {
            const a = (i / 64) * 2 * Math.PI;
            return [point.lng + ((e - w) / 2) * Math.cos(a), point.lat + ((n - s) / 2) * Math.sin(a)];
        });
    }
    const SHAPE = 'viz-area-preview';
    function clear3d(map) {
        for (const id of [SHAPE + '-fill', SHAPE + '-line', SHAPE + '-dot']) if (map.getLayer?.(id)) map.removeLayer(id);
        if (map.getSource?.(SHAPE)) map.removeSource(SHAPE);
    }
    function draw3d(map, point) {
        const data = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring(point)] } },
                { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [point.lng, point.lat] } }
            ]
        };
        if (map.getSource(SHAPE)) return map.getSource(SHAPE).setData(data);
        map.addSource(SHAPE, { type: 'geojson', data });
        const polygon = ['==', ['geometry-type'], 'Polygon'];
        map.addLayer({ id: SHAPE + '-fill', type: 'fill', source: SHAPE, filter: polygon, paint: { 'fill-color': '#c8a96e', 'fill-opacity': 0.18 } });
        map.addLayer({ id: SHAPE + '-line', type: 'line', source: SHAPE, filter: polygon, paint: { 'line-color': '#ffe9b8', 'line-width': 2 } });
        map.addLayer({
            id: SHAPE + '-dot', type: 'circle', source: SHAPE, filter: ['==', ['geometry-type'], 'Point'],
            paint: { 'circle-radius': 6, 'circle-color': '#c8a96e', 'circle-stroke-color': '#ffe9b8', 'circle-stroke-width': 2 }
        });
    }

    /** Ask for the point, on the 3D map when it is open, else on the 2D map.
     *  Resolves true once confirmed, false when cancelled. */
    function choose() {
        if (choosing) return choosing.promise;
        const pending = {};
        pending.promise = new Promise((resolve) => {
            const viewer = root.DetectLabMap3D;
            const map3d = viewer?.isOpen?.() ? viewer.getMap?.() : null;
            const lidar = root.DetectLabLidar3D;
            let done = false,
                point = null,
                bar = null;
            const propose = (next) => {
                point = next;
                if (map3d) draw3d(map3d, point);
                else lidar.showArea?.({ lat: point.lat, lng: point.lng, radiusKm: RADIUS_KM });
                bar?.ready();
            };
            const onTap = (event) => propose({ lat: event.lngLat.lat, lng: event.lngLat.lng });
            function finish(confirmed) {
                if (done) return;
                done = true;
                choosing = null;
                hideBar();
                if (map3d) {
                    map3d.off('click', onTap);
                    clear3d(map3d);
                } else {
                    lidar?.endPick?.({ silent: true });
                    lidar?.clearDisc?.();
                }
                if (confirmed) set(point);
                resolve(!!confirmed);
            }
            pending.cancel = () => finish(false);
            if (map3d) map3d.on('click', onTap);
            else if (!lidar?.beginPick?.({ radiusKm: RADIUS_KM, keep: true, onPick: propose, onCancel: pending.cancel })) {
                resolve(false);
                return;
            }
            choosing = pending;
            bar = showBar(() => point && finish(true), pending.cancel);
        });
        return pending.promise;
    }
    /** The step before 3D opens. */
    const beforeEnter = () => (needsChoice() ? choose() : Promise.resolve(true));

    root.addEventListener?.('detectlab:3d-closed', () => {
        choosing?.cancel();
        chosen = null;
    });

    root.DLVizArea = { RADIUS_KM, isMobile, area, current, needsChoice, set, mercator, touches, bounds, clip, choose, beforeEnter, showBar, hideBar };
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : null);
