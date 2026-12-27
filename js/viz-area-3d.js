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

    /* ── picking the point ── */
    const COPY = {
        ro: {
            text: 'Atinge harta pentru a alege zona de 1 km. Hillshade, vizualizarea reliefului și efectele de lumină se încarcă în 3D doar acolo.',
            cancel: 'Renunță'
        },
        en: {
            text: 'Tap the map to choose the 1 km area. Hillshade, relief visualization and lighting effects load in 3D only there.',
            cancel: 'Cancel'
        }
    };
    function showBanner(onCancel) {
        hideBanner();
        const copy = COPY[root._currentLang?.() === 'ro' ? 'ro' : 'en'];
        banner = document.createElement('div');
        banner.id = 'viz-area-pick';
        banner.setAttribute('role', 'status');
        banner.style.cssText =
            'position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 72px);z-index:100000;' +
            'display:flex;gap:12px;align-items:center;max-width:460px;margin:0 auto;padding:12px 14px;' +
            'border-radius:12px;background:#0a1526;color:#ffe9b8;border:1px solid #c8a96e;font-size:14px;line-height:1.35';
        const text = document.createElement('span');
        text.style.flex = '1';
        text.textContent = copy.text;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = copy.cancel;
        button.style.cssText = 'padding:8px 12px;border-radius:8px;border:1px solid #c8a96e;background:none;color:inherit';
        button.onclick = onCancel;
        banner.append(text, button);
        document.body.appendChild(banner);
    }
    function hideBanner() {
        banner?.remove();
        banner = null;
    }
    /** Ask for the point, on the 3D map when it is open, else on the 2D map.
     *  Resolves true once picked, false when cancelled. */
    function choose() {
        if (choosing) return choosing.promise;
        const pending = {};
        pending.promise = new Promise((resolve) => {
            const viewer = root.DetectLabMap3D;
            const map3d = viewer?.isOpen?.() ? viewer.getMap?.() : null;
            let done = false;
            const onTap = (event) => finish({ lat: event.lngLat.lat, lng: event.lngLat.lng });
            function finish(point) {
                if (done) return;
                done = true;
                choosing = null;
                hideBanner();
                if (map3d) map3d.off('click', onTap);
                else root.DetectLabLidar3D?.endPick?.({ silent: true });
                if (point) set(point);
                resolve(!!point);
            }
            pending.cancel = () => finish(null);
            if (map3d) map3d.on('click', onTap);
            else if (
                !root.DetectLabLidar3D?.beginPick?.({ radiusKm: RADIUS_KM, onPick: finish, onCancel: () => finish(null) })
            ) {
                resolve(false);
                return;
            }
            choosing = pending;
            showBanner(pending.cancel);
        });
        return pending.promise;
    }
    /** The step before 3D opens. */
    const beforeEnter = () => (needsChoice() ? choose() : Promise.resolve(true));

    root.addEventListener?.('detectlab:3d-closed', () => {
        choosing?.cancel();
        chosen = null;
    });

    root.DLVizArea = { RADIUS_KM, isMobile, area, current, needsChoice, set, mercator, touches, bounds, clip, choose, beforeEnter };
})(typeof window !== 'undefined' ? window : globalThis, typeof document !== 'undefined' ? document : null);
