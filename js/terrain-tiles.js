/* Numeric elevation overlays. A GridLayer with createTile(coords, done) also
 * works with the existing 3D canvas mirror without a second tile service. */
(() => {
    'use strict';
    const size = 256;
    const cache = new Map();
    const order = ['hypsometry', 'relief', 'analysis', 'lighting', 'contours'];

    async function decode(url, encoding) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = url;
        await img.decode();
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
            const rgb = pixels[k] * 65536 + pixels[k+1] * 256 + pixels[k+2];
            dem[i] = !pixels[k+3] ? NaN : encoding === 'mapbox' ? rgb / 10 - 10000 : rgb / 256 - 32768;
        }
        return dem;
    }

    // Share both in-flight requests and decoded heights (32 tiles = 8 MiB).
    function elevation(source, coords) {
        const url = L.Util.template(source.tiles[0], coords);
        const key = source.encoding + ':' + url;
        let promise = cache.get(key);
        if (promise) cache.delete(key);
        else promise = decode(url, source.encoding).catch(error => {
            if (cache.get(key) === promise) cache.delete(key);
            throw error;
        });
        cache.set(key, promise);
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        return promise;
    }

    function grid(ctx, {x,y,z}) {
        const world = size * 2 ** z;
        const latitude = py => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / world))) * 180 / Math.PI;
        const north = latitude(y * size), south = latitude((y+1) * size);
        const west = x * size * 360 / world - 180;
        const interval = 10 ** Math.floor(Math.log10(360 / 2 ** z));
        ctx.strokeStyle = 'rgba(32,55,76,.65)';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let lon = Math.ceil(west/interval)*interval; lon < west + 360/2**z; lon += interval) {
            const px = (lon-west)*world/360;
            ctx.moveTo(px,0); ctx.lineTo(px,size);
        }
        for (let lat = Math.ceil(south/interval)*interval; lat < north; lat += interval) {
            const py = world * (1 - Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2 - y*size;
            ctx.moveTo(0,py); ctx.lineTo(size,py);
        }
        ctx.stroke();
    }

    function render(ctx, dem, coords, mode, option) {
        const image = ctx.createImageData(size, size);
        const out = image.data;
        const world = size * 2 ** coords.z;
        const radius = mode === 'relief' ? Number(option) : 1;
        const azimuth = Number(option) * Math.PI / 180;
        const sunX = Math.sin(azimuth), sunY = -Math.cos(azimuth);
        for (let y = 0; y < size; y++) {
            const mercator = Math.PI * (1 - 2 * (coords.y*size + y + .5) / world);
            const metres = 40075016.686 / world / Math.cosh(mercator);
            const up = Math.min(y, radius), down = Math.min(size-1-y, radius);
            for (let x = 0; x < size; x++) {
                const i = y*size + x, k = i*4, h = dem[i];
                if (!Number.isFinite(h)) continue;
                const left = Math.min(x, radius), right = Math.min(size-1-x, radius);
                const w = dem[i-left], e = dem[i+right], n = dem[i-up*size], s = dem[i+down*size];
                if (mode !== 'hypsometry' && !Number.isFinite(w+e+n+s)) continue;
                const dx = (e-w)/((left+right)*metres), dy = (s-n)/((up+down)*metres);
                let r, g, b;
                if (mode === 'contours') {
                    const step = Number(option);
                    const level = Math.floor(h/step);
                    if (Math.floor(w/step) === level && Math.floor(n/step) === level) continue;
                    r=72; g=49; b=24;
                } else if (mode === 'hypsometry') {
                    const t = Math.min(1, Math.max(0, h/Number(option)));
                    r=54+200*Math.min(1,2*t); g=135+75*Math.sin(Math.PI*t); b=85+95*t;
                    if (h < 0) { r=44; g=125; b=176; }
                } else if (mode === 'relief') {
                    // Four-direction relative height, not a full low-pass LRM.
                    // Weight the shorter edge samples so a planar slope stays neutral at tile edges.
                    const across = (w*right + e*left)/(left+right);
                    const along = (n*down + s*up)/(up+down);
                    r=g=b=128 + 70 * (h-(across+along)/2) / Math.max(1, metres*radius*.1);
                } else if (mode === 'analysis') {
                    const slope = Math.atan(Math.sqrt(dx*dx+dy*dy))*180/Math.PI;
                    const t = Math.min(1, slope/Number(option));
                    r=50+205*Math.min(1,t*2); g=185-140*t*t; b=150-120*t;
                } else {
                    // Lambertian illumination, sun altitude 45°, azimuth clockwise from north.
                    r=g=b=255*Math.max(0, (1-dx*sunX-dy*sunY)/Math.sqrt(2*(1+dx*dx+dy*dy)));
                }
                out[k]=r; out[k+1]=g; out[k+2]=b; out[k+3]=mode === 'contours' ? 190 : 255;
            }
        }
        ctx.putImageData(image, 0, 0);
    }

    window.createTerrainOverlay = (map, mode, option, showGrid, name) => {
        const source = window.DetectLabLayers.terrainSource();
        if (!source.tiles.length || source.missingKey) throw Error('DEM unavailable');
        const pane = 'dl-viz-' + mode;
        const host = map.getPane(pane) || map.createPane(pane);
        host.style.zIndex = 400;
        host.style.pointerEvents = 'none';
        // Reinsert only our panes in visual order, above the basemap and below data overlays.
        for (const key of order) {
            const el = map.getPane('dl-viz-' + key);
            if (el) el.parentNode.append(el);
        }
        const layer = L.gridLayer({name, pane, tileSize:size, maxNativeZoom:source.maxzoom,
            minZoom:source.minzoom, maxZoom:20, keepBuffer:1, updateWhenIdle:true, attribution:source.attribution});
        layer.createTile = function (coords, done) {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            elevation(source, coords).then(dem => {
                const ctx = canvas.getContext('2d');
                render(ctx, dem, coords, mode, option);
                if (mode === 'contours' && showGrid) grid(ctx, coords);
            }).then(() => done(null, canvas), error => done(error, canvas));
            return canvas;
        };
        return layer;
    };
})();
