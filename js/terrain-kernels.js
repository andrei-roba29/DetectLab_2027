/* Pure raster math shared by the worker and the non-worker fallback.
 * Heights in metres. Columns point east, rows south. Input includes a halo
 * from adjacent tiles; output is the central 256 × 256 pixels only. */
(() => {
    'use strict';
    if (typeof importScripts === 'function' && !globalThis.DLTerrainReference)
        importScripts('terrain-reference.js?v=1');
    const ref = globalThis.DLTerrainReference || require('./terrain-reference.js');
    const N = 256,
        rad = Math.PI / 180;
    const clamp = (x) => Math.max(0, Math.min(1, x));
    const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const ramps = {
        gray: ['#000000', '#ffffff'],
        terrain: ['#368755', '#fecf71', '#fe87b4'],
        earth: ['#0a537a', '#377f57', '#e6d995', '#956543', '#fffdf3'],
        viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
        magma: ['#000004', '#51127c', '#b73779', '#fc8961', '#fcfdbf'],
        diverge: ['#164a90', '#f7f7f7', '#ac262d'],
        compass: ['#e74d41', '#efd95c', '#5dd478', '#36bce2', '#5255c5', '#cc51ae', '#e74d41']
    };
    const stops = (p) => ref.ramps[p.ramp]?.map((s) => s[1]) || ramps[p.ramp] || [p.low, p.middle, p.high];
    function preview(p) {
        const list = ref.ramps[p.ramp];
        if (!list) return stops(p);
        return list.map(
            ([v, color]) => color + ' ' + (100 * (v - list[0][0])) / (list[list.length - 1][0] - list[0][0]) + '%'
        );
    }
    function palette(p) {
        // A resolved ramp (js/terrain-ramps.js) is a list of [position, colour]
        // over 0..1; the older choices are still looked up by name.
        const list = p.rampStops || ref.ramps[p.ramp];
        const colors = (list ? list.map((s) => s[1]) : stops(p)).map((hex) => [
            ...rgb(hex),
            hex.length === 9 ? parseInt(hex.slice(7), 16) : 255
        ]);
        const positions = list
            ? p.rampStops
                ? list.map((s) => s[0])
                : list.map(([v], i, all) => (v - all[0][0]) / (all[all.length - 1][0] - all[0][0]))
            : colors.map((_, i) => i / (colors.length - 1));
        // Hard bands: a stop's colour holds until the next stop (Shape Index always did).
        const discrete = p.rampStops ? !!p.rampDiscrete : p.ramp === 'shape';
        const lut = new Uint8ClampedArray(1025 * 4);
        for (let i = 0; i <= 1024; i++) {
            const v = p.invert ? 1 - i / 1024 : i / 1024;
            let a = 0;
            while (a < colors.length - 2 && positions[a + 1] <= v) a++;
            const span = positions[a + 1] - positions[a];
            const t = discrete
                ? Number(a === colors.length - 2 && v >= positions[a + 1])
                : span > 0
                  ? (v - positions[a]) / span
                  : 0;
            // MapLibre interpolates premultiplied stops. Transparent white
            // at zero LRM/TPI must not wash out the neighbouring tint.
            const left = (1 - t) * colors[a][3],
                right = t * colors[a + 1][3],
                alpha = left + right;
            lut[i * 4 + 3] = alpha;
            if (alpha)
                for (let c = 0; c < 3; c++)
                    lut[i * 4 + c] = (colors[a][c] * left + colors[a + 1][c] * right) / alpha;
        }
        return lut;
    }
    // Summed-area tables make a box average O(1) for any smoothing radius.
    function boxMean(data, width, radius) {
        const stride = width + 1;
        const sums = new Float64Array(stride * stride),
            count = new Uint32Array(stride * stride);
        for (let y = 0; y < width; y++) {
            let sum = 0,
                n = 0;
            for (let x = 0; x < width; x++) {
                const h = data[y * width + x],
                    j = (y + 1) * stride + x + 1;
                if (Number.isFinite(h)) {
                    sum += h;
                    n++;
                }
                sums[j] = sums[j - stride] + sum;
                count[j] = count[j - stride] + n;
            }
        }
        return (x, y) => {
            const a = (y - radius) * stride + x - radius,
                b = a + 2 * radius + 1;
            const c = a + (2 * radius + 1) * stride,
                d = c + 2 * radius + 1;
            return (sums[d] - sums[c] - sums[b] + sums[a]) / (count[d] - count[c] - count[b] + count[a]);
        };
    }
    // Horn gradients, tensor, curvature, lighting and octave sampling follow
    // Terrain Viewer f687dc8 (MIT; see vendor/terrain-viewer-LICENSE.txt).
    function tensor(key, grid, i, width, m) {
        let xx = 0,
            yy = 0,
            xy = 0;
        for (let row = -1; row <= 1; row++)
            for (let col = -1; col <= 1; col++) {
                const k = i + row * width + col,
                    t = k - width,
                    b = k + width;
                const x =
                    (grid[t - 1] + 2 * grid[k - 1] + grid[b - 1] - (grid[t + 1] + 2 * grid[k + 1] + grid[b + 1])) /
                    m;
                const y =
                    (grid[b - 1] + 2 * grid[b] + grid[b + 1] - (grid[t - 1] + 2 * grid[t] + grid[t + 1])) / m;
                xx += x * x;
                yy += y * y;
                xy += x * y;
            }
        xx /= 9;
        yy /= 9;
        xy /= 9;
        const trace = xx + yy;
        if (trace < 1e-9) return 0;
        if (key === 'blobness') return ((100 / 64) * (xx * yy - xy * xy)) / trace;
        if (key === 'orientation') return (180 - (0.5 * Math.atan2(2 * xy, xx - yy)) / rad) % 180;
        const disc = Math.hypot(xx - yy, 2 * xy);
        return (100 * (trace - disc)) / (trace + disc);
    }
    const octave = (r) => Math.min(6, Math.max(1, Math.round(Math.log2(r))));
    function ancestorHeight({ padded, stride, scale, xOffsetTiles, yOffsetTiles }, x, y) {
        const u = (xOffsetTiles * N + x + 0.5) / scale + 0.5,
            v = (yOffsetTiles * N + y + 0.5) / scale + 0.5;
        const a = Math.floor(u),
            b = Math.floor(v),
            fx = u - a,
            fy = v - b,
            k = b * stride + a;
        return (
            (padded[k] * (1 - fx) + padded[k + 1] * fx) * (1 - fy) +
            (padded[k + stride] * (1 - fx) + padded[k + stride + 1] * fx) * fy
        );
    }
    /* The LRM trend for a radius given in metres: the ancestor level is
       chosen per tile from the radius in pixels at that tile's ground
       resolution (so the same metres mean the same trend at every zoom),
       with the sample blended across the bracketing pyramid levels —
       trilinear sampling, the mip-chain analogue of a Gaussian scale
       space. Levels the pass did not fetch fall back to the nearest one. */
    function lrmTrendSampler(pyramid, radiusPx) {
        const levels = Object.keys(pyramid || {})
            .map(Number)
            .filter((l) => pyramid[l])
            .sort((a, b) => a - b);
        if (!levels.length) return () => NaN;
        const lf = Math.min(6, Math.max(1, Math.log2(Math.max(1, radiusPx))));
        let lo = levels[0],
            hi = levels[levels.length - 1];
        for (const l of levels) {
            if (l <= lf) lo = l;
            if (l >= lf) {
                hi = l;
                break;
            }
        }
        if (lo === hi) return (x, y) => ancestorHeight(pyramid[lo], x, y);
        const f = (lf - lo) / (hi - lo);
        return (x, y) => ancestorHeight(pyramid[lo], x, y) * (1 - f) + ancestorHeight(pyramid[hi], x, y) * f;
    }
    function lightVectors(p) {
        const b = (p.bearing || 0) * rad,
            t = (p.pitch || 0) * rad;
        const cb = Math.cos(b),
            sb = Math.sin(b),
            ct = Math.cos(t),
            st = Math.sin(t);
        const lights = [];
        for (let i = 0; i < (p.live ? p.count || 1 : 1); i++) {
            const suffix = i ? i + 1 : '';
            const az = p['azimuth' + suffix] * rad,
                el = p['altitude' + suffix] * rad;
            const a = Math.sin(az) * Math.cos(el),
                c = Math.cos(az) * Math.cos(el),
                z = Math.sin(el);
            const [x, y, h] = p.camera
                ? [-a * cb - c * sb * ct + z * sb * st, a * sb - c * cb * ct + z * cb * st, c * st + z * ct]
                : [-a, -c, z];
            lights.push({ x, y, h, half: Math.hypot(x, y, h + 1), color: rgb(p['color' + suffix] || '#ffffff') });
        }
        return { lights, vx: sb * st, vy: cb * st, vz: ct };
    }
    // Terrain Viewer f687dc8, tile-server/direct.mjs and lib/layer-paints.ts
    // (MIT; see vendor/terrain-viewer-LICENSE.txt). Shade the raw DEM, not
    // the colour or the derived field. Keep the zoom gain out of analysis.
    function hillshade(p, grid, coords, halo, tileSize = N) {
        const stride = N + 2 * halo;
        const z = Math.max(0, coords.z - (tileSize === 512 ? 1 : 0));
        const gain = z < 2 ? 0.4 : z < 4.5 ? 0.35 : 0.3;
        const scale = N * 2 ** (coords.z - 28.2562 + Math.max(0, 15 - z) * gain);
        // The prepare texture stores each signed gradient in one byte.
        const prepare = (sum) => ((Math.round(clamp((sum * scale) / 8 + 128 / 255) * 255) - 128) * 8) / 255;
        const pixels = new Uint8ClampedArray(N * N * 4);
        const values = new Float32Array(N * N);
        values.colors = pixels;
        const standard = p.method === 'standard';
        const multi = p.method === 'aspect' || p.method === 'duotone';
        const ex = multi ? 0.5 : (p.exaggeration ?? 1);
        const factor = standard ? 1 : 2 * ex;
        const base = 1.875 - 1.75 * Math.min(1, ex);
        const power = base ** (Math.PI / 2) - 1;
        const accent = rgb(p.accent || '#808080');
        const basic = p.method === 'basic';
        const presets = {
            aspect: [
                [270, 30, '#00bfff', '#ff4000'],
                [315, 30, '#0000ff', '#ffff00'],
                [0, 30, '#bf00ff', '#40ff00'],
                [45, 30, '#ff0080', '#00ff80']
            ],
            duotone: [
                [315, 35, '#000000', '#ffffff'],
                [45, 35, '#b8692e', '#4a90d9']
            ]
        };
        const lights = (
            presets[p.method] || [
                [
                    p.azimuth,
                    basic ? 90 - (90 - p.altitude) / 6.28 : p.altitude,
                    p.shadow || '#000000',
                    p.highlight || '#ffffff'
                ]
            ]
        ).map(([a, h, dark, bright]) => ({
            x: -Math.sin(a * rad) * Math.cos(h * rad),
            y: Math.cos(a * rad) * Math.cos(h * rad),
            z: Math.sin(h * rad),
            dark: rgb(dark),
            bright: rgb(bright)
        }));
        const sun = lights[0];
        for (let row = 0; row < N; row++) {
            const latitudeScale = Math.cosh(Math.PI * (1 - (2 * (coords.y + (row + 0.5) / N)) / 2 ** coords.z));
            for (let col = 0; col < N; col++) {
                const i = (row + halo) * stride + col + halo,
                    j = row * N + col,
                    k = j * 4;
                const a = grid[i - stride - 1],
                    c = grid[i - stride + 1],
                    g = grid[i + stride - 1],
                    q = grid[i + stride + 1];
                const dx = prepare(c + 2 * grid[i + 1] + q - (a + 2 * grid[i - 1] + g)) * latitudeScale * factor;
                const dy =
                    prepare(g + 2 * grid[i + stride] + q - (a + 2 * grid[i - stride] + c)) *
                    latitudeScale *
                    factor;
                if (!Number.isFinite(dx + dy + grid[i])) continue;
                const len = Math.sqrt(dx * dx + dy * dy),
                    normal = 1 / Math.sqrt(1 + len * len);
                let alpha = 0,
                    red = 0,
                    green = 0,
                    blue = 0;
                if (multi || basic) {
                    for (const light of lights) {
                        const s = 2 * clamp((light.z + dx * light.x + dy * light.y) * normal) - 1;
                        const color = s > 0 ? light.bright : light.dark,
                            weight = Math.abs(s) / lights.length;
                        red += weight * color[0];
                        green += weight * color[1];
                        blue += weight * color[2];
                        alpha += weight;
                    }
                } else {
                    let mix,
                        weight,
                        accentWeight = 0;
                    if (standard || p.method === 'igor') {
                        const aspect = dx !== 0 ? Math.atan2(dy, -dx) : (Math.PI / 2) * (dy > 0 ? 1 : -1);
                        mix = Math.abs(((aspect / Math.PI + p.azimuth / 180 + 1.5) % 2) - 1);
                        if (standard) {
                            const slope = Math.atan(0.625 * len);
                            const scaled = power ? (((base ** slope - 1) / power) * Math.PI) / 2 : slope;
                            const intensity = clamp(2 * ex);
                            weight = Math.sin(scaled) * intensity;
                            accentWeight = (1 - Math.cos(scaled)) * intensity * (1 - weight);
                        } else weight = (2 * Math.atan(len)) / Math.PI;
                    } else {
                        const dot = clamp((sun.z + dx * sun.x + dy * sun.y) * normal);
                        mix = 1 - (2 * Math.acos(dot)) / Math.PI;
                        weight = (2 * Math.atan(len)) / Math.PI;
                    }
                    const dark = weight * (1 - mix),
                        bright = weight * mix;
                    alpha = weight + accentWeight;
                    red = sun.dark[0] * dark + sun.bright[0] * bright + accent[0] * accentWeight;
                    green = sun.dark[1] * dark + sun.bright[1] * bright + accent[1] * accentWeight;
                    blue = sun.dark[2] * dark + sun.bright[2] * bright + accent[2] * accentWeight;
                }
                // Canvas ImageData takes straight RGBA, unlike shader outputs.
                if (alpha > 0) {
                    pixels[k] = red / alpha;
                    pixels[k + 1] = green / alpha;
                    pixels[k + 2] = blue / alpha;
                    pixels[k + 3] = 255 * alpha;
                }
                values[j] = (red + green + blue) / 765 + (1 - alpha) * 0.5;
            }
        }
        return values;
    }
    function measure(key, p, grid, coords, halo, other, job = {}) {
        if (key === 'shade') return hillshade(p, grid, coords, halo, job.tileSize);
        const width = N + 2 * halo,
            world = N * 2 ** coords.z;
        const m =
            (2 * Math.PI * 6378137) / world / Math.cosh(Math.PI * (1 - (2 * (coords.y + 0.5)) / 2 ** coords.z));
        const values = new Float32Array(N * N),
            pyramid = job.pyramid || {};
        const az = p.azimuth * rad,
            alt = p.altitude * rad,
            lx = Math.sin(az),
            ly = -Math.cos(az);
        const exaggeration = p.exaggeration ?? 1;
        // Multiple effects can share a larger padded grid. Shift its origin,
        // retaining its row stride, so each kernel sees exactly its own halo.
        const crop = (r) => grid.subarray((halo - r) * (width + 1));
        if (key === 'svf' || key === 'openness') {
            const fast = p.precision === 'fast',
                radius = fast ? Math.min(8, p.radius) : p.radius;
            const farRings = [];
            if (fast && p.radius > 8)
                for (let l = 4; l <= Math.max(4, octave(p.radius)); l++) {
                    const ring = pyramid[l];
                    farRings.push({ ...ring, distM: m * ring.scale });
                }
            ref.computeHorizonRows(
                {
                    n: N,
                    padded: crop(radius),
                    stride: width,
                    nearRadiusPx: radius,
                    groundResolutionM: m,
                    fast,
                    aggregate: key,
                    sign: p.negative ? -1 : 1,
                    farRings
                },
                0,
                N,
                values
            );
            return values;
        }
        if (key === 'dominance') {
            const levels = [];
            for (let l = octave(p.inner); l <= octave(p.radius); l++) {
                const ring = pyramid[l];
                levels.push({ ...ring, invDist: 1 / (m * ring.scale) });
            }
            ref.computeLocalDominanceRows(
                { center: crop(0), centerWidth: width, n: N, levels, observer: p.observer },
                0,
                N,
                values
            );
            return values;
        }
        if (key === 'shadow') {
            const input = {
                padded: crop(p.radius),
                stride: width,
                n: N,
                radiusPx: p.radius,
                dRow: ly,
                dCol: lx,
                groundResM: m / exaggeration
            };
            // Three weighted sweeps across the solar disc approximate the
            // live shader's angular smoothstep, without blurring nearby ridges.
            const samples = p.soft
                ? [
                      [-0.2665, 0.25],
                      [0, 0.5],
                      [0.2665, 0.25]
                  ]
                : [[0, 1]];
            const out = new Uint8ClampedArray(4 * N * N);
            for (const [offset, weight] of samples) {
                out.fill(0);
                ref.computeShadowTile({ ...input, altitudeRad: alt + offset * rad }, out);
                for (let i = 0; i < values.length; i++) if (out[i * 4 + 3]) values[i] += weight;
            }
            return values;
        }
        const lighting = key === 'phong' && lightVectors(p);
        /* Metres (Gaussian) LRM: the trend sampler for this tile's ground
           resolution, built once; pixels mode keeps the single octave. */
        const lrmTrend =
            key === 'lrm' && p.smoothingMode !== 'pixels' ? lrmTrendSampler(pyramid, p.radius / m) : null;
        const texture = job.texture;
        if (key === 'matcap' || (key === 'phong' && p.live)) values.colors = new Uint8ClampedArray(N * N * 4);
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const j = y * N + x,
                    i = (y + halo) * width + x + halo,
                    h = grid[i];
                if (!Number.isFinite(h)) {
                    values[j] = NaN;
                    continue;
                }
                if (key === 'lrm') {
                    values[j] = lrmTrend ? h - lrmTrend(x, y) : h - ancestorHeight(pyramid[octave(p.radius)], x, y);
                    continue;
                }
                const w = grid[i - 1],
                    e = grid[i + 1],
                    n = grid[i - width],
                    s = grid[i + width];
                const nw = grid[i - width - 1],
                    ne = grid[i - width + 1],
                    sw = grid[i + width - 1],
                    se = grid[i + width + 1];
                const dx = ((ne + 2 * e + se - (nw + 2 * w + sw)) * exaggeration) / (8 * m),
                    dy = ((sw + 2 * s + se - (nw + 2 * n + ne)) * exaggeration) / (8 * m);
                const g = dx * dx + dy * dy;
                let v;
                switch (key) {
                    case 'elevation':
                        v = h;
                        break;
                    case 'difference':
                        v = (h - other[j]) * (p.reverse ? -1 : 1) + (p.offset || 0);
                        if (Math.abs(v) < p.deadband) v = NaN;
                        break;
                    case 'slope':
                        v = Math.atan(Math.sqrt(g)) / rad;
                        break;
                    case 'aspect':
                        v = g ? (Math.atan2(-dx, dy) / rad + 360 + (p.shift || 0)) % 360 : 0;
                        break;
                    case 'tpi':
                        v = h - (w + e + n + s + nw + ne + sw + se) / 8;
                        break;
                    case 'tri':
                        v = Math.sqrt(
                            (w - h) ** 2 +
                                (e - h) ** 2 +
                                (n - h) ** 2 +
                                (s - h) ** 2 +
                                (nw - h) ** 2 +
                                (ne - h) ** 2 +
                                (sw - h) ** 2 +
                                (se - h) ** 2
                        );
                        break;
                    case 'roughness':
                        v = Math.max(h, w, e, n, s, nw, ne, sw, se) - Math.min(h, w, e, n, s, nw, ne, sw, se);
                        break;
                    case 'curvature':
                    case 'shape': {
                        const a = (w + e - 2 * h) / (m * m),
                            b = (n + s - 2 * h) / (m * m),
                            c = (ne - nw - se + sw) / (4 * m * m);
                        const dx = (e - w) / (2 * m),
                            dy = (s - n) / (2 * m),
                            g = dx * dx + dy * dy;
                        const delta = Math.hypot(a - b, 2 * c);
                        if (key === 'shape') v = (2 * Math.atan2(a + b, delta)) / Math.PI;
                        else if (p.type === 'profile')
                            v =
                                g >= 1e-12
                                    ? (100 * (a * dx * dx + 2 * c * dx * dy + b * dy * dy)) / (g * (1 + g) ** 1.5)
                                    : 0;
                        else if (p.type === 'plan')
                            v = g >= 1e-12 ? (100 * (a * dy * dy - 2 * c * dx * dy + b * dx * dx)) / g ** 1.5 : 0;
                        else if (p.type === 'gaussian') v = 10000 * (a * b - c * c);
                        else if (p.type === 'casorati') v = 100 * Math.sqrt((a * a + b * b + 2 * c * c) / 2);
                        else v = 100 * (a + b);
                        break;
                    }
                    case 'blobness':
                    case 'ratio':
                    case 'orientation':
                        v = tensor(key, grid, i, width, m);
                        break;
                    case 'phong':
                    case 'matcap': {
                        // Unlike slope, the reference normal uses unscaled Horn sums.
                        const nz = 1 / Math.sqrt(1 + 64 * g),
                            nx = 8 * dx * nz,
                            ny = -8 * dy * nz;
                        const k = j * 4;
                        if (key === 'matcap') {
                            const u = clamp(0.5 + 0.5 * (nx * Math.cos(az) + ny * Math.sin(az)));
                            const t = clamp(0.5 + 0.5 * (-nx * Math.sin(az) + ny * Math.cos(az)));
                            const offset = 4 * (Math.round(t * 511) * 512 + Math.round(u * 511));
                            for (let c = 0; c < 3; c++) values.colors[k + c] = texture[offset + c];
                            values.colors[k + 3] = 255;
                            v = (texture[offset] + texture[offset + 1] + texture[offset + 2]) / 765;
                            break;
                        }
                        const { lights, vx, vy, vz } = lighting;
                        let r = 0,
                            green = 0,
                            b = 0,
                            spec = 0;
                        for (const light of lights) {
                            const dot = nx * light.x + ny * light.y + nz * light.h;
                            const d = Math.max(0, dot) / lights.length;
                            r += (d * light.color[0]) / 255;
                            green += (d * light.color[1]) / 255;
                            b += (d * light.color[2]) / 255;
                            spec += Math.max(0, (dot + nz) / light.half) ** p.gloss / lights.length;
                        }
                        const rim = p.rim * (1 - clamp(nx * vx + ny * vy + nz * vz)) ** p.falloff;
                        const add = p.specular * spec + (p.dark ? 0 : rim),
                            factor = p.dark ? 1 - clamp(rim) : 1;
                        if (p.live) {
                            const denom = p.ambient + p.diffuse || 1;
                            const red = ((p.ambient + p.diffuse * r) * factor) / denom;
                            const gr = ((p.ambient + p.diffuse * green) * factor) / denom;
                            const blue = ((p.ambient + p.diffuse * b) * factor) / denom;
                            v = (red + gr + blue) / 3 + add;
                            // Separate multiply and additive panes on the flat map.
                            if (job.pass) {
                                values.colors[k] = 255 * (job.pass === 'add' ? add : red);
                                values.colors[k + 1] = 255 * (job.pass === 'add' ? add : gr);
                                values.colors[k + 2] = 255 * (job.pass === 'add' ? add : blue);
                                values.colors[k + 3] = 255;
                            } else {
                                // Single transparent canvas for the 3D mirror.
                                const min = Math.min(red, gr, blue),
                                    alpha = clamp(Math.max(1 - min, add));
                                values.colors[k] = (255 * (red - min + add)) / alpha;
                                values.colors[k + 1] = (255 * (gr - min + add)) / alpha;
                                values.colors[k + 2] = (255 * (blue - min + add)) / alpha;
                                values.colors[k + 3] = 255 * alpha;
                            }
                        } else v = clamp(p.ambient + p.diffuse * r) * factor + add;
                        break;
                    }
                    default:
                        throw Error('Unknown terrain measure: ' + key);
                }
                values[j] = v;
            }
        }
        return values;
    }
    // The graticule's spacing in degrees when its density is left on Auto: the
    // nearest 90° / 2ⁿ to a table that halves with every zoom level, so the
    // lines of each zoom are a subset of the next one's.
    const GRID_DENSITY = { 0: 30, 1: 15, 2: 10, 3: 7.5, 4: 5, 5: 3, 6: 2, 7: 1.5, 8: 0.75, 9: 0.5, 10: 0.25, 11: 0.125, 12: 0.075, 13: 0.05, 14: 0.025 };
    function niceDensity(zoom) {
        const z = Math.max(0, Math.floor(zoom));
        const raw = z <= 14 ? GRID_DENSITY[z] : GRID_DENSITY[14] / 2 ** (z - 14);
        return 90 / 2 ** Math.max(0, Math.round(Math.log2(90 / raw)));
    }
    function contours(ctx, grid, coords, halo, p, settings, job) {
        const colors = [p.minorColor, p.majorColor, p.isoColor];
        const labels = [];
        if (p.lines || p.iso) {
            const fields = new Map();
            function field(key) {
                if (!fields.has(key))
                    fields.set(key, measure(key, settings[key] || p, grid, coords, halo, null, job));
                return fields.get(key);
            }
            const jobs = [];
            if (p.lines) {
                const heights = field(p.reference);
                if (p.minor) jobs.push([heights, p.minor, 0]);
                jobs.push([heights, p.major, 1]);
            }
            if (p.iso) {
                let f = field(p.metric);
                if (p.smoothing) {
                    const mean = boxMean(f, N, p.smoothing);
                    f = f.map((v, j) => {
                        const x = j % N,
                            y = j >> 8;
                        return Math.min(x, y, 255 - x, 255 - y) < p.smoothing ? v : mean(x, y);
                    });
                }
                jobs.push([f, p.repeat ? p.interval : 0, 2]);
            }
            for (const [field, step, index] of jobs) {
                const width =
                    index === 2
                        ? (p.isoWeight ?? p.isoWidth ?? 2)
                        : (p.weight ?? p.width ?? 1) * (index === 0 ? 0.65 : 1);
                ctx.fillStyle = colors[index];
                const occupied = new Set();
                for (let y = 0; y < N; y++)
                    for (let x = 0; x < N; x++) {
                        const i = y * N + x,
                            h = field[i];
                        if (!Number.isFinite(h)) continue;
                        const level = step ? Math.floor(h / step) : Number(h >= p.value);
                        const left = x ? field[i - 1] : h,
                            top = y ? field[i - N] : h;
                        const a = step ? Math.floor(left / step) : Number(left >= p.value);
                        const b = step ? Math.floor(top / step) : Number(top >= p.value);
                        if (level !== a || level !== b) {
                            ctx.fillRect(x, y, width, width);
                            if (index === 2 && p.teeth && (x + y) % 9 === 0)
                                ctx.fillRect(x, y, Math.sign(h - left) * 4 || 1, Math.sign(h - top) * 4 || 1);
                            const cell = (x >> 7) + 2 * (y >> 7);
                            if (
                                index === 1 &&
                                p.labels &&
                                !occupied.has(cell) &&
                                x > 24 &&
                                x < 232 &&
                                y > 14 &&
                                y < 242
                            ) {
                                labels.push([Math.max(level, a, b) * step + ' m', x, y]);
                                occupied.add(cell);
                            }
                        } else if (index === 2 && !step && p.fill && level) {
                            ctx.globalAlpha = p.fillOpacity / 100;
                            ctx.fillRect(x, y, 1, 1);
                            ctx.globalAlpha = 1;
                        }
                    }
            }
        }
        if (p.grid) {
            const world = N * 2 ** coords.z;
            const lat = (py) => Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / world))) / rad;
            const north = lat(coords.y * N),
                south = lat((coords.y + 1) * N),
                west = (coords.x * N * 360) / world - 180;
            const step = p.density > 0 ? p.density : niceDensity(coords.z);
            ctx.strokeStyle = p.gridColor;
            ctx.lineWidth = p.gridWidth;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            for (let lon = Math.ceil(west / step) * step; lon < west + 360 / 2 ** coords.z; lon += step) {
                const x = ((lon - west) * world) / 360;
                ctx.moveTo(x, 0);
                ctx.lineTo(x, N);
                if (p.gridLabels) labels.push([+lon.toFixed(6) + '°', x, 18]);
            }
            for (let a = Math.ceil(south / step) * step; a < north; a += step) {
                const y = (world * (1 - Math.asinh(Math.tan(a * rad)) / Math.PI)) / 2 - coords.y * N;
                ctx.moveTo(0, y);
                ctx.lineTo(N, y);
                if (p.gridLabels) labels.push([+a.toFixed(6) + '°', 34, y]);
            }
            ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'white';
        ctx.fillStyle = '#202020';
        ctx.textAlign = 'center';
        ctx.font = '11px sans-serif';
        for (const [text, x, y] of labels) {
            ctx.strokeText(text, x, y);
            ctx.fillText(text, x, y);
        }
    }
    function render(ctx, job) {
        const { grid, coords, halo, mode, settings, other } = job;
        if (mode === 'contours') return contours(ctx, grid, coords, halo, settings.contours, settings, job);
        const image = ctx.createImageData(N, N),
            out = image.data;
        for (const key of job.active) {
            const p = settings[key];
            const data = measure(key, p, grid, coords, halo, other, job);
            if (key === 'shade') {
                // Hillshade is a dedicated pane: no LUT or second alpha blend.
                out.set(data.colors);
                continue;
            }
            let ramp = p;
            if (key === 'phong' || key === 'matcap') ramp = { ramp: 'gray' };
            if (key === 'shadow') ramp = { low: p.color, middle: p.color, high: p.color };
            const lut = data.colors || palette(ramp);
            // No Min/Max of its own: the range the ramp was drawn for.
            let lo = p.min ?? p.rampLo ?? 0,
                hi = p.max ?? p.rampHi ?? 1;
            if (p.symmetric) {
                hi = Math.max(Math.abs(lo), Math.abs(hi));
                lo = -hi;
            }
            for (let i = 0; i < data.length; i++) {
                const value = data[i];
                if (
                    !Number.isFinite(value) ||
                    !Number.isFinite(grid[(Math.floor(i / N) + halo) * (N + 2 * halo) + (i % N) + halo])
                )
                    continue;
                const raster = key === 'phong' && !p.live;
                const offset = data.colors
                    ? 4 * i
                    : 4 * Math.round(1024 * (raster ? Number(value > 1) : clamp((value - lo) / (hi - lo))));
                const alpha =
                    ((((p.opacity ?? 100) / 100) * lut[offset + 3]) / 255) *
                    (key === 'shadow' ? value : raster ? clamp(Math.abs(1 - value)) : 1);
                const j = 4 * i,
                    previous = (out[j + 3] / 255) * (1 - alpha),
                    total = alpha + previous;
                if (!total) continue;
                for (let c = 0; c < 3; c++) out[j + c] = (out[j + c] * previous + lut[offset + c] * alpha) / total;
                out[j + 3] = total * 255;
            }
        }
        ctx.putImageData(image, 0, 0);
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = { measure, render };
    else if (typeof document !== 'undefined') {
        window.renderTerrainPixels = render;
        window.terrainRampStops = preview;
    } else
        self.onmessage = ({ data }) => {
            try {
                const canvas = new OffscreenCanvas(N, N);
                /* A CPU canvas, so the bitmap handed on is CPU pixels. An
                 * ordinary OffscreenCanvas is GPU-backed when the browser can
                 * accelerate it, and the page then has to pull the bitmap back
                 * from the GPU process to put it on a tile (a synchronous
                 * round trip that waits for the map's own rendering): measured
                 * here at 1,027 ms for the first tile of a layer, against 0 ms
                 * with this option. */
                render(canvas.getContext('2d', { willReadFrequently: true }), data);
                const bitmap = canvas.transferToImageBitmap();
                self.postMessage({ bitmap }, [bitmap]);
            } catch (error) {
                self.postMessage({ error: error.message });
            }
        };
})();
