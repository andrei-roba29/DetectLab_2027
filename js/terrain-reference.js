/* Adapted from Iconem/terrain-viewer f687dc8 (MIT, Copyright 2025 Iconem).
 * See vendor/terrain-viewer-LICENSE.txt. Pure CPU kernels; keep float values
 * for color mapping instead of packing the result into RGB elevation bytes. */
(function (root) {
    'use strict';
    const api = {};
    // horizon-kernel.ts
    {
        const DIRECTIONS = 8;
        const RAD_TO_DEG = 180 / Math.PI;
        const DIR_VECTORS = Array.from({ length: DIRECTIONS }, (_, i) => {
            const angle = (2 * Math.PI * i) / DIRECTIONS;
            return [Math.sin(angle), Math.cos(angle)];
        });
        const FAR_SUB_ANGLES = [-0.3, 0, 0.3];
        const FAR_DIR_OFFSETS = DIR_VECTORS.map(([dRow, dCol]) =>
            FAR_SUB_ANGLES.map((spread) => {
                const cosA = Math.cos(spread),
                    sinA = Math.sin(spread);
                return [dRow * cosA + dCol * sinA, dCol * cosA - dRow * sinA];
            })
        );
        function buildRays(stride, radiusPx, fast, groundResolutionM) {
            const steps = [];
            if (fast) {
                for (let r = 1; r <= radiusPx; r *= 2) steps.push(r);
                if (steps[steps.length - 1] !== radiusPx) steps.push(radiusPx);
            } else {
                for (let r = 1; r <= radiusPx; r++) steps.push(r);
            }
            return DIR_VECTORS.map(([dRow, dCol]) => {
                const offsets = [];
                const invDist = [];
                for (const r of steps) {
                    const rr = Math.round(r * dRow);
                    const rc = Math.round(r * dCol);
                    const dist = Math.sqrt(rr * rr + rc * rc) * groundResolutionM;
                    if (dist === 0) continue;
                    if (offsets.includes(rr * stride + rc)) continue;
                    offsets.push(rr * stride + rc);
                    invDist.push(1 / dist);
                }
                return { offsets: Int32Array.from(offsets), invDist: Float64Array.from(invDist) };
            });
        }
        function computeHorizonRows(input, row0, row1, out) {
            const { padded, stride, n, nearRadiusPx, groundResolutionM, sign, fast, aggregate, farRings } = input;
            const rays = buildRays(stride, nearRadiusPx, fast, groundResolutionM);
            const angles = new Float64Array(DIRECTIONS);
            const svf = aggregate === 'svf';
            const best = new Float64Array(DIRECTIONS * n);
            const center = new Float64Array(n);
            const S = FAR_SUB_ANGLES.length;
            const far = farRings.map((ring) => {
                const max = ring.stride - 1,
                    m = DIRECTIONS * S;
                const X0 = new Int32Array(m * n),
                    X1 = new Int32Array(m * n),
                    FX = new Float64Array(m * n);
                for (let q = 0; q < m; q++) {
                    const sub = FAR_DIR_OFFSETS[(q / S) | 0][q % S];
                    for (let col = 0; col < n; col++) {
                        const ax = (ring.xOffsetTiles * n + col + 0.5) / ring.scale - 0.5;
                        const gx = ax + sub[1] + 1;
                        const x0 = Math.floor(gx);
                        FX[q * n + col] = gx - x0;
                        X0[q * n + col] = x0 < 0 ? 0 : x0 > max ? max : x0;
                        X1[q * n + col] = x0 + 1 < 0 ? 0 : x0 + 1 > max ? max : x0 + 1;
                    }
                }
                return { X0, X1, FX, R0: new Int32Array(m), R1: new Int32Array(m), FY: new Float64Array(m), max };
            });
            for (let row = row0; row < row1; row++) {
                const rowBase = (row + nearRadiusPx) * stride + nearRadiusPx;
                for (let col = 0; col < n; col++) center[col] = padded[rowBase + col];
                best.fill(-Infinity);
                for (let i = 0; i < DIRECTIONS; i++) {
                    const { offsets, invDist } = rays[i];
                    const b0 = i * n;
                    for (let j = 0; j < offsets.length; j++) {
                        const off = rowBase + offsets[j],
                            k = sign * invDist[j];
                        for (let col = 0; col < n; col++) {
                            const t = (padded[off + col] - center[col]) * k;
                            if (t > best[b0 + col]) best[b0 + col] = t;
                        }
                    }
                }
                for (let r = 0; r < far.length; r++) {
                    const ring = farRings[r],
                        f = far[r],
                        max = f.max;
                    const ay = (ring.yOffsetTiles * n + row + 0.5) / ring.scale - 0.5;
                    for (let q = 0; q < DIRECTIONS * S; q++) {
                        const gy = ay + FAR_DIR_OFFSETS[(q / S) | 0][q % S][0] + 1;
                        const y0 = Math.floor(gy);
                        f.FY[q] = gy - y0;
                        f.R0[q] = (y0 < 0 ? 0 : y0 > max ? max : y0) * ring.stride;
                        f.R1[q] = (y0 + 1 < 0 ? 0 : y0 + 1 > max ? max : y0 + 1) * ring.stride;
                    }
                }
                for (let col = 0; col < n; col++) {
                    const c = center[col];
                    for (let i = 0; i < DIRECTIONS; i++) {
                        const maxT = best[i * n + col];
                        angles[i] = maxT === -Infinity ? 0 : maxT;
                    }
                    for (let r = 0; r < far.length; r++) {
                        const ring = farRings[r],
                            P = ring.padded,
                            { X0, X1, FX, R0, R1, FY } = far[r];
                        for (let i = 0; i < DIRECTIONS; i++) {
                            let maxDiff = -Infinity;
                            for (let j = 0; j < S; j++) {
                                const q = i * S + j,
                                    p = q * n + col;
                                const fx = FX[p],
                                    fy = FY[q],
                                    x0c = X0[p],
                                    x1c = X1[p],
                                    r0 = R0[q],
                                    r1 = R1[q];
                                const sample =
                                    P[r0 + x0c] * (1 - fx) * (1 - fy) +
                                    P[r0 + x1c] * fx * (1 - fy) +
                                    P[r1 + x0c] * (1 - fx) * fy +
                                    P[r1 + x1c] * fx * fy;
                                const d = (sample - c) * sign;
                                if (d > maxDiff) maxDiff = d;
                            }
                            if (maxDiff !== -Infinity) {
                                const t = maxDiff / ring.distM;
                                if (t > angles[i]) angles[i] = t;
                            }
                        }
                    }
                    let value;
                    if (svf) {
                        let s = 0;
                        for (let i = 0; i < DIRECTIONS; i++) {
                            const t = angles[i];
                            if (t > 0) s += t / Math.sqrt(1 + t * t);
                        }
                        value = (1 - s / DIRECTIONS) * 100;
                    } else {
                        let s = 0;
                        for (let i = 0; i < DIRECTIONS; i++) s += Math.atan(angles[i]);
                        value = -(s / DIRECTIONS) * RAD_TO_DEG;
                    }
                    out[row * n + col] = value;
                }
            }
        }
        api.computeHorizonRows = computeHorizonRows;
    }
    // local-dominance-kernel.ts
    {
        const OBSERVER_HEIGHT_M = 1.6;
        const RAD_TO_DEG = 180 / Math.PI;
        const DIR_COUNT = 8;
        const DIR_ROWS = Float64Array.from({ length: DIR_COUNT }, (_, i) =>
            Math.sin((2 * Math.PI * i) / DIR_COUNT)
        );
        const DIR_COLS = Float64Array.from({ length: DIR_COUNT }, (_, i) =>
            Math.cos((2 * Math.PI * i) / DIR_COUNT)
        );
        function computeLocalDominanceRows(input, row0, row1, out) {
            const { center, centerWidth, n, levels } = input;
            const levelCount = levels.length;
            const m = levelCount * DIR_COUNT;
            const X0 = new Int32Array(m * n),
                X1 = new Int32Array(m * n),
                FX = new Float64Array(m * n);
            const R0 = new Int32Array(m),
                R1 = new Int32Array(m),
                FY = new Float64Array(m);
            for (let li = 0; li < levelCount; li++) {
                const level = levels[li],
                    max = level.stride - 1;
                for (let d = 0; d < DIR_COUNT; d++) {
                    const q = (li * DIR_COUNT + d) * n;
                    for (let col = 0; col < n; col++) {
                        const pcx = (level.xOffsetTiles * n + col + 0.5) / level.scale - 0.5;
                        const gx = pcx + DIR_COLS[d] + 1;
                        const x0 = Math.floor(gx);
                        FX[q + col] = gx - x0;
                        X0[q + col] = x0 < 0 ? 0 : x0 > max ? max : x0;
                        X1[q + col] = x0 + 1 < 0 ? 0 : x0 + 1 > max ? max : x0 + 1;
                    }
                }
            }
            for (let row = row0; row < row1; row++) {
                for (let li = 0; li < levelCount; li++) {
                    const level = levels[li],
                        max = level.stride - 1,
                        stride = level.stride;
                    const pcy = (level.yOffsetTiles * n + row + 0.5) / level.scale - 0.5;
                    for (let d = 0; d < DIR_COUNT; d++) {
                        const gy = pcy + DIR_ROWS[d] + 1;
                        const y0 = Math.floor(gy),
                            q = li * DIR_COUNT + d;
                        FY[q] = gy - y0;
                        R0[q] = (y0 < 0 ? 0 : y0 > max ? max : y0) * stride;
                        R1[q] = (y0 + 1 < 0 ? 0 : y0 + 1 > max ? max : y0 + 1) * stride;
                    }
                }
                for (let col = 0; col < n; col++) {
                    const observerElev = center[row * centerWidth + col] + (input.observer ?? OBSERVER_HEIGHT_M);
                    let sum = 0;
                    for (let li = 0; li < levelCount; li++) {
                        const { padded, invDist } = levels[li];
                        for (let d = 0; d < DIR_COUNT; d++) {
                            const q = li * DIR_COUNT + d,
                                p = q * n + col;
                            const fx = FX[p],
                                fy = FY[q],
                                x0c = X0[p],
                                x1c = X1[p],
                                r0 = R0[q],
                                r1 = R1[q];
                            const terrain =
                                padded[r0 + x0c] * (1 - fx) * (1 - fy) +
                                padded[r0 + x1c] * fx * (1 - fy) +
                                padded[r1 + x0c] * (1 - fx) * fy +
                                padded[r1 + x1c] * fx * fy;
                            sum += Math.atan((observerElev - terrain) * invDist);
                        }
                    }
                    const count = levelCount * DIR_COUNT;
                    const value = count > 0 ? (sum / count) * RAD_TO_DEG : 0;
                    out[row * n + col] = value;
                }
            }
        }
        api.computeLocalDominanceRows = computeLocalDominanceRows;
    }
    // shadow-kernel.ts
    {
        const NONE = -1e30;
        function computeShadowTile(input, out) {
            const { padded, stride, n, radiusPx: halo, dRow, dCol, groundResM, altitudeRad } = input;
            if (altitudeRad >= Math.PI / 2) return;
            const rowMajor = Math.abs(dRow) >= Math.abs(dCol);
            const a = rowMajor ? dRow : dCol;
            if (a === 0) return;
            const sa = a > 0 ? 1 : -1;
            const b = (rowMajor ? dCol : dRow) / Math.abs(a);
            const stepLen = Math.hypot(1, b);
            const drop = stepLen * groundResM * Math.tan(altitudeRad);
            let J = Math.floor(halo / stepLen + 1e-9);
            const majS = rowMajor ? stride : 1,
                minS = rowMajor ? 1 : stride;
            if (drop > 0) {
                let top = -Infinity,
                    low = Infinity;
                const reachR = Math.ceil(halo * Math.abs(dRow)),
                    reachC = Math.ceil(halo * Math.abs(dCol));
                const r0 = dRow < 0 ? halo - reachR : halo,
                    r1 = dRow < 0 ? halo + n : halo + n + reachR;
                const c0 = dCol < 0 ? halo - reachC : halo,
                    c1 = dCol < 0 ? halo + n : halo + n + reachC;
                for (let r = Math.max(0, r0 - 1); r < Math.min(stride, r1 + 1); r++) {
                    for (
                        let i = r * stride + Math.max(0, c0 - 1), e = r * stride + Math.min(stride, c1 + 1);
                        i < e;
                        i++
                    ) {
                        const v = padded[i];
                        if (v > top) top = v;
                    }
                }
                for (let r = 0; r < n; r++) {
                    for (let i = (r + halo) * stride + halo, e = i + n; i < e; i++) {
                        const v = padded[i];
                        if (v < low) low = v;
                    }
                }
                if (!(top > low)) return;
                J = Math.min(J, Math.floor((top - low) / drop));
            }
            if (J <= 0) {
                if (altitudeRad < 0) for (let i = 3; i < out.length; i += 4) out[i] = 255;
                return;
            }
            const iDown = sa > 0 ? halo : halo + n - 1;
            const span = -b * (n - 1);
            const cMin = Math.floor(halo + Math.min(0, span));
            const cMax = Math.floor(halo + n - 1 + Math.max(0, span)) + 1;
            const nCols = cMax - cMin + 1;
            const tLo = new Int32Array(nCols),
                tHi = new Int32Array(nCols);
            for (let j = 0; j < nCols; j++) {
                const c = cMin + j;
                let uLo = 0,
                    uHi = n - 1;
                if (b !== 0) {
                    const e0 = (halo - c - 1) / b,
                        e1 = (halo + n - c) / b;
                    uLo = Math.max(0, Math.floor(Math.min(e0, e1)));
                    uHi = Math.min(n - 1, Math.ceil(Math.max(e0, e1)));
                }
                tLo[j] = uLo + 1;
                tHi[j] = uLo > uHi ? -1 : uHi + J;
            }
            const T = n - 1 + J;
            const g = new Float32Array(T * nCols),
                pre = new Float32Array(T * nCols);
            const lastMinor = stride - 1;
            for (let t = 1; t <= T; t++) {
                const k = t - 1,
                    row = k * nCols,
                    blockStart = k % J === 0;
                const majBase = (iDown + sa * t) * majS;
                const s = b * t,
                    fl = Math.floor(s),
                    f = s - fl;
                const sub = t * drop;
                for (let j = 0; j < nCols; j++) {
                    if (t < tLo[j] || t > tHi[j]) continue;
                    let m0 = cMin + j + fl,
                        m1 = m0 + 1;
                    if (m0 < 0) m0 = m1 = 0;
                    else if (m1 > lastMinor) {
                        m1 = lastMinor;
                        if (m0 > lastMinor) m0 = lastMinor;
                    }
                    const h0 = padded[majBase + m0 * minS];
                    const v = h0 + (padded[majBase + m1 * minS] - h0) * f - sub;
                    g[row + j] = v;
                    const p = blockStart ? v : pre[row - nCols + j];
                    pre[row + j] = v > p ? v : p;
                }
            }
            const suf = new Float32Array(nCols),
                win = new Float32Array(nCols);
            for (let k = T - 1; k >= 0; k--) {
                const row = k * nCols,
                    blockEnd = k === T - 1 || k % J === J - 1;
                for (let j = 0; j < nCols; j++) {
                    const v = g[row + j];
                    suf[j] = blockEnd || v > suf[j] ? v : suf[j];
                }
                if (k >= n) continue;
                const u = k,
                    pRow = (u + J - 1) * nCols;
                for (let j = 0; j < nCols; j++) {
                    if (u + 1 < tLo[j] || u + J > tHi[j]) {
                        win[j] = NONE;
                        continue;
                    }
                    const p2 = pre[pRow + j],
                        q = suf[j];
                    win[j] = p2 > q ? p2 : q;
                }
                const p = sa > 0 ? u : n - 1 - u;
                const s = -b * u,
                    f0 = Math.floor(s),
                    f = s - f0;
                const wBase = halo + f0 - cMin;
                const rise = u * drop;
                const majBase = (halo + p) * majS;
                for (let q = 0; q < n; q++) {
                    const w0 = win[wBase + q];
                    const cast = w0 + (win[wBase + q + 1] - w0) * f + rise;
                    if (cast > padded[majBase + (halo + q) * minS])
                        out[(rowMajor ? p * n + q : q * n + p) * 4 + 3] = 255;
                }
            }
        }
        api.computeShadowTile = computeShadowTile;
    }
    // lib/color-ramps.ts, including transparent stops.
    api.ramps = {
        slope: [
            [0, '#00000000'],
            [29, '#00000000'],
            [30, '#f5f79cff'],
            [35, '#f9c857ff'],
            [40, '#fa6538ff'],
            [45, '#ea482fff'],
            [50, '#dd3228ff'],
            [55, '#d82525ff']
        ],
        aspect: [
            [0, '#ff0000ff'],
            [45, '#ffa500ff'],
            [90, '#ffff00ff'],
            [135, '#00ff00ff'],
            [180, '#00ffffff'],
            [225, '#0000ffff'],
            [270, '#8000ffff'],
            [315, '#ff00ffff'],
            [360, '#ff0000ff']
        ],
        curvature: [
            [-20, '#b2182bff'],
            [-5, '#f4a582ff'],
            [0, '#ffffff00'],
            [5, '#92c5deff'],
            [20, '#2166acff']
        ],
        tri: [
            [0, '#ffffff00'],
            [5, '#fff7bcff'],
            [15, '#fec44fff'],
            [30, '#d95f0eff'],
            [50, '#990000ff']
        ],
        tpi: [
            [-20, '#2166acff'],
            [-5, '#92c5deff'],
            [0, '#ffffff00'],
            [5, '#fdae61ff'],
            [20, '#b2182bff']
        ],
        roughness: [
            [0, '#ffffff00'],
            [5, '#e0ecf4ff'],
            [15, '#9ebcdaff'],
            [30, '#8c6bb1ff'],
            [50, '#6e016bff']
        ],
        lrm: [
            [-20, '#2166acff'],
            [-5, '#92c5deff'],
            [0, '#ffffff00'],
            [5, '#fdae61ff'],
            [20, '#b2182bff']
        ],
        difference: [
            [-1, '#2166acff'],
            [-0.5, '#92c5de99'],
            [0, '#ffffff00'],
            [0.5, '#f4a58299'],
            [1, '#b2182bff']
        ],
        ratio: [
            [0, '#ffffff00'],
            [25, '#efedf5ff'],
            [50, '#bcbddcff'],
            [75, '#807dbaff'],
            [100, '#54278fff']
        ],
        orientation: [
            [0, '#e6550dff'],
            [45, '#f0c83cff'],
            [90, '#3182bdff'],
            [135, '#965ab4ff'],
            [180, '#e6550dff']
        ],
        blobness: [
            [0, '#ffffff00'],
            [5, '#e5f5f9ff'],
            [15, '#99d8c9ff'],
            [30, '#2ca25fff'],
            [50, '#006d2cff']
        ],
        svf: [
            [0, '#141423ff'],
            [40, '#464b6eff'],
            [70, '#96a0beff'],
            [90, '#dce1ebff'],
            [100, '#ffffffff']
        ],
        openness: [
            [-15, '#0f0f0fff'],
            [-5, '#5a5a5aff'],
            [0, '#a0a0a0ff'],
            [5, '#d2d2d2ff'],
            [15, '#ffffffff']
        ],
        dominance: [
            [-5, '#141423ff'],
            [0, '#555864ff'],
            [3, '#9698a0ff'],
            [8, '#d7dadeff'],
            [15, '#ffffffff']
        ],
        shape: [
            [-1, '#2166ac'],
            [-0.5, '#92c5de'],
            [0, '#ffffff'],
            [0.5, '#f4a582'],
            [1, '#b2182b']
        ]
    };
    root.DLTerrainReference = api;
    if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
