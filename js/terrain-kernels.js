/* Pure raster math shared by the worker and the non-worker fallback.
 * Heights in metres. Columns point east, rows south. Input includes a halo
 * from adjacent tiles; output is the central 256 × 256 pixels only. */
(() => {
    'use strict';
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
        slope: ['#32b996', '#ff965a', '#ff2d1e'],
        compass: ['#e74d41', '#efd95c', '#5dd478', '#36bce2', '#5255c5', '#cc51ae', '#e74d41']
    };
    const stops = (p) => ramps[p.ramp] || [p.low, p.middle, p.high];
    function palette(p) {
        const colors = stops(p).map(rgb);
        const lut = new Uint8ClampedArray(256 * 3);
        for (let i = 0; i < 256; i++) {
            const v = ((p.invert ? 255 - i : i) * (colors.length - 1)) / 255;
            const a = Math.min(Math.floor(v), colors.length - 2);
            for (let c = 0; c < 3; c++) lut[i * 3 + c] = colors[a][c] + (colors[a + 1][c] - colors[a][c]) * (v - a);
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
    function rays(p, stride) {
        const directions = p.precision === 'precise' ? 16 : 8;
        const result = [];
        for (let k = 0; k < directions; k++) {
            const angle = (k * 2 * Math.PI) / directions,
                ray = [];
            for (let r = p.inner || 1; r <= p.radius; r += p.precision === 'precise' ? 1 : Math.max(1, r >> 2)) {
                const x = Math.round(r * Math.sin(angle)),
                    y = Math.round(r * Math.cos(angle));
                ray.push([y * stride + x, Math.sqrt(x * x + y * y)]);
            }
            result.push(ray);
        }
        return result;
    }
    function horizon(key, dem, i, m, paths, p) {
        let sum = 0,
            count = 0;
        const sign = p.negative ? -1 : 1;
        for (const ray of paths) {
            let max = -Infinity;
            for (let k = 0; k < ray.length; k++) {
                const z = dem[i + ray[k][0]];
                if (!Number.isFinite(z)) continue;
                const distance = ray[k][1] * m;
                if (key === 'dominance') {
                    sum += Math.atan((dem[i] + p.observer - z) / distance) / rad;
                    count++;
                } else max = Math.max(max, (sign * (z - dem[i])) / distance);
            }
            if (max === -Infinity) continue;
            sum += key === 'svf' ? 1 - Math.sin(Math.atan(Math.max(0, max))) : 90 - Math.atan(max) / rad;
            count++;
        }
        return sum / count;
    }
    // 3×3 average of gradient outer products. Orientation is axial, not an aspect.
    function tensor(key, d, i, s, m) {
        let xx = 0,
            yy = 0,
            xy = 0;
        for (let row = -1; row <= 1; row++)
            for (let col = -1; col <= 1; col++) {
                const j = i + row * s + col;
                const x = (d[j + 1] - d[j - 1]) / (2 * m),
                    y = (d[j + s] - d[j - s]) / (2 * m);
                xx += x * x;
                yy += y * y;
                xy += x * y;
            }
        const trace = xx + yy,
            delta = Math.hypot(xx - yy, 2 * xy);
        if (key === 'orientation') return Math.atan2(2 * xy, xx - yy) / (2 * rad);
        if (!trace) return 0;
        return key === 'ratio' ? (100 * (trace - delta)) / (trace + delta) : (xx * yy - xy * xy) / (9 * trace);
    }
    function measure(key, p, grid, coords, halo, other) {
        const width = N + 2 * halo,
            world = N * 2 ** coords.z;
        const values = new Float32Array(N * N);
        const mean = key === 'lrm' ? boxMean(grid, width, p.radius) : null;
        const paths = ['svf', 'openness', 'dominance'].includes(key) ? rays(p, width) : null;
        const az = p.azimuth * rad,
            alt = p.altitude * rad;
        const lx = Math.sin(az),
            ly = -Math.cos(az),
            lz = Math.sin(alt),
            horizontal = Math.cos(alt);
        const exaggeration = p.exaggeration ?? 1;
        for (let y = 0; y < N; y++) {
            const m = 40075016.686 / world / Math.cosh(Math.PI * (1 - (2 * (coords.y * N + y + 0.5)) / world));
            for (let x = 0; x < N; x++) {
                const j = y * N + x,
                    i = (y + halo) * width + x + halo,
                    h = grid[i];
                if (!Number.isFinite(h)) {
                    values[j] = NaN;
                    continue;
                }
                if (mean) {
                    values[j] = h - mean(x + halo, y + halo);
                    continue;
                }
                if (paths) {
                    values[j] = horizon(key, grid, i, m, paths, p);
                    continue;
                }
                const w = grid[i - 1],
                    e = grid[i + 1],
                    n = grid[i - width],
                    s = grid[i + width];
                const dx = ((e - w) / (2 * m)) * exaggeration,
                    dy = ((s - n) / (2 * m)) * exaggeration;
                const g = dx * dx + dy * dy;
                const nw = grid[i - width - 1],
                    ne = grid[i - width + 1],
                    sw = grid[i + width - 1],
                    se = grid[i + width + 1];
                let v;
                switch (key) {
                    case 'elevation':
                        v = h;
                        break;
                    case 'difference':
                        v = (h - other[j]) * (p.reverse ? -1 : 1);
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
                            c = (se + nw - sw - ne) / (4 * m * m);
                        const delta = Math.hypot(a - b, 2 * c);
                        if (key === 'shape') v = (2 * Math.atan2(-a - b, delta)) / Math.PI;
                        else if (p.type === 'profile')
                            v = g ? -(a * dx * dx + 2 * c * dx * dy + b * dy * dy) / (g * (1 + g) ** 1.5) : 0;
                        else if (p.type === 'plan')
                            v = g ? (a * dy * dy - 2 * c * dx * dy + b * dx * dx) / g ** 1.5 : 0;
                        else if (p.type === 'gaussian') v = a * b - c * c;
                        else if (p.type === 'casorati') v = Math.sqrt((a * a + b * b + 2 * c * c) / 2);
                        else v = (a + b) / 2;
                        break;
                    }
                    case 'blobness':
                    case 'ratio':
                    case 'orientation':
                        v = tensor(key, grid, i, width, m);
                        break;
                    case 'shadow': {
                        let obstruction = -Infinity;
                        for (let r = 1; r <= p.radius; r++) {
                            const z = grid[i + Math.round(ly * r) * width + Math.round(lx * r)];
                            if (Number.isFinite(z))
                                obstruction = Math.max(obstruction, ((z - h) * exaggeration) / (r * m));
                        }
                        const angle = Math.atan(obstruction) - alt;
                        v = p.soft ? clamp(0.5 + angle / (0.53 * rad)) : Number(angle > 0);
                        break;
                    }
                    case 'shade':
                    case 'phong':
                    case 'matcap': {
                        const nz = 1 / Math.sqrt(1 + g),
                            cosine = -(dx * lx + dy * ly) * nz;
                        const dot = cosine * horizontal + nz * lz;
                        if (key === 'phong') {
                            const specular = Math.max(0, 2 * dot * nz - lz) ** p.gloss;
                            v =
                                p.ambient +
                                p.diffuse * Math.max(0, dot) +
                                p.specular * specular +
                                p.rim * (1 - nz) ** p.falloff;
                        } else if (key === 'matcap') {
                            // UVs on a material sphere, rotated around the viewing axis.
                            const u = -(dx * Math.cos(az) - dy * Math.sin(az)) * nz;
                            const t = -(dx * Math.sin(az) + dy * Math.cos(az)) * nz;
                            const light = Math.max(0, 0.8 * nz - 0.36 * u - 0.48 * t);
                            v =
                                p.material === 'chrome'
                                    ? 0.42 + 0.35 * Math.sin(t * 9 + 2 * u) + 0.45 * light ** 16
                                    : 0.12 + 0.82 * light + 0.22 * light ** 14;
                        } else if (p.method === 'igor') {
                            const relative = g
                                ? Math.acos(Math.min(1, Math.max(-1, cosine / Math.sqrt(1 - nz * nz)))) / Math.PI
                                : 0;
                            v = 1 - ((2 * Math.atan(Math.sqrt(g))) / Math.PI) * relative;
                        } else if (p.method === 'aspect')
                            v = g ? (Math.atan2(-dx, dy) / (2 * Math.PI) + 1 + p.azimuth / 360) % 1 : 0;
                        else if (p.method === 'duotone') v = 0.5 + 0.5 * horizontal * cosine;
                        else if (p.method === 'combined') v = ((dot + 1) * nz) / 2;
                        else if (p.method === 'basic') v = (dot + 1) / 2;
                        else v = Math.max(0, dot);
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
    function contours(ctx, grid, coords, halo, p, settings) {
        const colors = [p.minorColor, p.majorColor, p.isoColor];
        const labels = [];
        if (p.lines || p.iso) {
            const fields = new Map();
            function field(key) {
                if (!fields.has(key)) fields.set(key, measure(key, settings[key] || p, grid, coords, halo));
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
                const width = index === 2 ? p.isoWidth : p.width * (index === 0 ? 0.65 : 1);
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
            const step = 10 ** Math.floor(Math.log10(360 / 2 ** coords.z)) / p.density;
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
        if (mode === 'contours') return contours(ctx, grid, coords, halo, settings.contours, settings);
        const image = ctx.createImageData(N, N),
            out = image.data;
        for (const key of job.active) {
            const p = settings[key];
            const data = measure(key, p, grid, coords, halo, other);
            let ramp = p;
            if (key === 'shade')
                ramp =
                    p.method === 'duotone'
                        ? { low: '#316ca7', middle: p.accent, high: '#f6ad73' }
                        : {
                              ramp: p.method === 'aspect' ? 'compass' : 'custom',
                              low: p.shadow,
                              middle: p.accent,
                              high: p.highlight
                          };
            if (key === 'phong' || key === 'matcap') ramp = { low: '#050509', middle: p.color, high: '#ffffff' };
            if (key === 'shadow') ramp = { low: p.color, middle: p.color, high: p.color };
            const lut = palette(ramp);
            let lo = p.min ?? 0,
                hi = p.max ?? 1;
            if (p.symmetric) {
                hi = Math.max(Math.abs(lo), Math.abs(hi));
                lo = -hi;
            }
            for (let i = 0; i < data.length; i++) {
                const value = data[i];
                if (!Number.isFinite(value)) continue;
                const offset = 3 * Math.round(255 * clamp((value - lo) / (hi - lo)));
                const alpha = ((p.opacity ?? 100) / 100) * (key === 'shadow' ? value : 1);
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
        window.terrainRampStops = stops;
    } else
        self.onmessage = ({ data }) => {
            try {
                const canvas = new OffscreenCanvas(N, N);
                render(canvas.getContext('2d'), data);
                const bitmap = canvas.transferToImageBitmap();
                self.postMessage({ bitmap }, [bitmap]);
            } catch (error) {
                self.postMessage({ error: error.message });
            }
        };
})();
