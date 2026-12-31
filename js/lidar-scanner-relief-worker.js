/* Relief Scan detector (from the standalone relief-scan app). Pure terrain analysis, no DOM. Runs as a Web Worker. */
// Pure terrain analysis. No DOM. dem: metres, W x H, res: metres per pixel.
function detectAll(dem, W, H, res, opt, progress) {
  opt = opt || {}; progress = progress || function () {};
  const N = W * H, PI = Math.PI;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const sat = (v, a, b) => clamp((v - a) / (b - a), 0, 1);

  function box1(src, dst, w, h, r) { // horizontal box blur, writes transposed
    const k = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = src[o] * (r + 1);
      for (let i = 1; i <= r; i++) s += src[o + Math.min(i, w - 1)];
      for (let x = 0; x < w; x++) {
        dst[x * h + y] = s * k;
        s += src[o + Math.min(x + r + 1, w - 1)] - src[o + Math.max(x - r, 0)];
      }
    }
  }
  function blur(src, sigma) {
    let a = Float32Array.from(src), b = new Float32Array(N);
    if (sigma < 2) { // true gaussian for small kernels
      const r = Math.max(1, Math.ceil(sigma * 3)), k = []; let t = 0;
      for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k.push(v); t += v; }
      const pass = (s, d, w, h) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let i = -r; i <= r; i++) v += k[i + r] * s[y * w + clamp(x + i, 0, w - 1)]; d[x * h + y] = v / t; } };
      pass(a, b, W, H); pass(b, a, H, W); return a;
    }
    const n = 3, ideal = Math.sqrt(12 * sigma * sigma / n + 1); let wl = Math.floor(ideal); if (wl % 2 === 0) wl--;
    const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
    for (let i = 0; i < n; i++) { const r = ((i < m ? wl : wl + 2) - 1) / 2; box1(a, b, W, H, r); box1(b, a, H, W, r); }
    return a;
  }
  function median(arr, step) { const s = []; for (let i = 0; i < arr.length; i += step) s.push(arr[i]); s.sort((p, q) => p - q); return s[s.length >> 1] || 0; }

  // work around the mean: float32 precision
  let mean = 0; for (let i = 0; i < N; i++) mean += dem[i]; mean /= N;
  const Z = new Float32Array(N); for (let i = 0; i < N; i++) Z[i] = dem[i] - mean;

  progress('Removing the natural terrain');
  const Zs = blur(Z, 0.8);
  const back = blur(Z, Math.max(14 / res, 6));
  const LR = new Float32Array(N); for (let i = 0; i < N; i++) LR[i] = Zs[i] - back[i];
  const wide = blur(Z, Math.max(10 / res, 4));
  const slope = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; slope[i] = Math.hypot(wide[i + 1] - wide[i - 1], wide[i + W] - wide[i - W]) / (2 * res); }

  progress('Tracing banks and ditches');
  // ridge/valley strength in metres, over a few widths
  const sigs = [...new Set([[1.8, 1.3], [3.2, 1.9], [5, 2.8]].map(q => +Math.max(q[0] / res, q[1]).toFixed(2)))];
  const S = new Float32Array(N), TH = new Float32Array(N); // signed strength (+bank, -ditch), normal angle
  for (const sg of sigs) {
    const G = blur(Z, sg), s2 = sg * sg;
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = y * W + x, c = 2 * G[i];
      const xx = G[i + 1] + G[i - 1] - c, yy = G[i + W] + G[i - W] - c, xy = (G[i + W + 1] + G[i - W - 1] - G[i + W - 1] - G[i - W + 1]) / 4;
      const tr = (xx + yy) / 2, d = Math.sqrt((xx - yy) * (xx - yy) / 4 + xy * xy), l1 = tr + d, l2 = tr - d;
      const big = Math.abs(l1) > Math.abs(l2) ? l1 : l2, sm = big === l1 ? l2 : l1;
      const v = -s2 * (big - Math.sign(big) * Math.min(Math.abs(big), Math.abs(sm))); // line-like part only
      if (Math.abs(v) > Math.abs(S[i])) { S[i] = v; let a = 0.5 * Math.atan2(2 * xy, xx - yy); if (big === l2) a += PI / 2; TH[i] = a; }
    }
  }
  const A = new Float32Array(N); for (let i = 0; i < N; i++) A[i] = Math.abs(S[i]);
  const noise = Math.max(median(A, 7), 0.004);
  const loc = blur(A, Math.max(60 / res, 25));
  const SN = new Float32Array(N); for (let i = 0; i < N; i++) SN[i] = A[i] / Math.max(loc[i], noise, 0.008);
  // thin to crest lines
  const T = new Int8Array(N), pts = [];
  const at = (F, x, y) => { const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * W + x0; return (F[i] * (1 - fx) + F[i + 1] * fx) * (1 - fy) + (F[i + W] * (1 - fx) + F[i + W + 1] * fx) * fy; };
  const edge = Math.ceil(2.5 * Math.max(...sigs)) + 3; // blurring invents lines along the border
  for (let y = edge; y < H - edge; y++) for (let x = edge; x < W - edge; x++) {
    const i = y * W + x; if (SN[i] < 1.5) continue;
    const c = Math.cos(TH[i]), s = Math.sin(TH[i]), g = Math.sign(S[i]);
    if (S[i] * g >= at(S, x + c, y + s) * g && S[i] * g > at(S, x - c, y - s) * g) { T[i] = g; pts.push(i); }
  }

  const off = Math.max(5 / res, 3);
  const RL = i => { const x = i % W, y = i / W | 0, c = Math.cos(TH[i]) * off, s = Math.sin(TH[i]) * off; if (x < off + 2 || y < off + 2 || x > W - off - 3 || y > H - off - 3) return A[i] * 3; return Math.abs(Zs[i] - (at(Zs, x + c, y + s) + at(Zs, x - c, y - s)) / 2); };
  const angDiff = (a, b) => { let d = Math.abs(a - b) % PI; return d > PI / 2 ? PI - d : d; };
  // nearest crest pixel of sign g near (x,y) whose normal matches ang; returns index or -1
  function near(x, y, g, ang, tol, da) {
    let best = -1, bd = 1e9; const x0 = Math.round(x), y0 = Math.round(y), t = Math.ceil(tol);
    for (let j = -t; j <= t; j++) for (let k = -t; k <= t; k++) {
      const xx = x0 + k, yy = y0 + j; if (xx < 2 || yy < 2 || xx >= W - 2 || yy >= H - 2) continue;
      const i = yy * W + xx; if (T[i] !== g) continue;
      const d = (xx - x) * (xx - x) + (yy - y) * (yy - y); if (d > tol * tol + .5 || d >= bd || angDiff(TH[i], ang) > da) continue; bd = d; best = i;
    } return best;
  }

  const found = [];

  // ---- rings
  progress('Looking for rings');
  const rMin = Math.max(6 / res, 5), rMax = Math.min(110 / res, Math.min(W, H) / 3), rings = [];
  function ringCheck(cx, cy, r, g) {
    const n = Math.round(clamp(2 * PI * r / 2, 24, 90)), tol = Math.max(1.5, r * .07); let hit = 0, sn = 0, amp = 0, dev = 0, devs = [];
    const sect = new Uint8Array(12);
    for (let k = 0; k < n; k++) {
      const a = k / n * 2 * PI, i = near(cx + r * Math.cos(a), cy + r * Math.sin(a), g, a, tol, .45);
      if (i < 0) continue; hit++; sn += SN[i]; amp += RL(i); devs.push(Math.hypot(i % W - cx, (i / W | 0) - cy) - r); sect[Math.floor(k / n * 12)] = 1;
    }
    if (!hit) return { cov: 0 };
    const m = devs.reduce((p, q) => p + q, 0) / hit; dev = Math.sqrt(devs.reduce((p, q) => p + (q - m) * (q - m), 0) / hit);
    return { cov: hit / n, sn: sn / hit, amp: amp / hit, dev: dev / r, sect: sect.reduce((p, q) => p + q, 0) };
  }
  for (let r = rMin; r <= rMax; r *= 1.11) {
    const cs = Math.max(1, r * .1), aw = Math.ceil(W / cs) + 1, ah = Math.ceil(H / cs) + 1;
    const acc = [new Float32Array(aw * ah), new Float32Array(aw * ah)];
    for (const i of pts) {
      const x = i % W, y = i / W | 0, w = Math.min(SN[i], 3) / 3, b = acc[T[i] > 0 ? 0 : 1], c = Math.cos(TH[i]) * r, s = Math.sin(TH[i]) * r;
      for (const q of [1, -1]) { const u = Math.floor((x + q * c) / cs), v = Math.floor((y + q * s) / cs); if (u >= 0 && v >= 0 && u < aw && v < ah) b[v * aw + u] += w; }
    }
    for (let q = 0; q < 2; q++) {
      const b = acc[q], need = 2 * PI * r * .2, g = q ? -1 : 1;
      for (let v = 1; v < ah - 1; v++) for (let u = 1; u < aw - 1; u++) {
        let s = 0, mx = 0; const o = v * aw + u; for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) { const z = b[o + j * aw + k]; s += z; if (z > mx) mx = z; }
        if (s < need || b[o] < mx) continue;
        let bx = (u + .5) * cs, by = (v + .5) * cs, br = r, best = ringCheck(bx, by, br, g);
        if (best.cov < .3) continue;
        for (let st = cs; st > .4; st /= 2) for (let rep = 0; rep < 2; rep++) for (const [dx, dy, dr] of [[st, 0, 0], [-st, 0, 0], [0, st, 0], [0, -st, 0], [0, 0, st], [0, 0, -st]]) {
          const c = ringCheck(bx + dx, by + dy, br + dr, g); if (c.cov - (c.dev || 0) > best.cov - best.dev) { best = c; bx += dx; by += dy; br += dr; }
        }
        if (best.cov < .6 || best.sect < 9 || br < rMin * .9) continue;
        if (bx - br < 2 || by - br < 2 || bx + br > W - 2 || by + br > H - 2) continue;
        rings.push({ x: bx, y: by, r: br, g, ...best, q: best.cov * Math.min(best.sn, 4) });
      }
    }
  }
  rings.sort((a, b) => b.q - a.q);
  const ringKeep = [];
  for (const a of rings) if (!ringKeep.some(b => { const d = Math.hypot(a.x - b.x, a.y - b.y); return d < .45 * Math.max(a.r, b.r) || d < .7 * (a.r + b.r) && Math.max(a.r, b.r) / Math.min(a.r, b.r) < 1.6; })) ringKeep.push(a);

  // ---- straight segments
  progress('Looking for straight lines and corners');
  const used = new Uint8Array(N), segs = [], minSeg = Math.max(14 / res, 9);
  const order = pts.slice().sort((a, b) => SN[b] - SN[a]);
  for (const s0 of order) {
    if (used[s0] || SN[s0] < 1.8) continue;
    const st = [s0], mem = [], g = T[s0]; used[s0] = 1; let cs = Math.cos(2 * TH[s0]), sn = Math.sin(2 * TH[s0]);
    while (st.length) {
      const i = st.pop(); mem.push(i); const x = i % W, y = i / W | 0, cur = .5 * Math.atan2(sn, cs);
      for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) { const xx = x + k, yy = y + j; if (xx < 2 || yy < 2 || xx >= W - 2 || yy >= H - 2) continue; const n = yy * W + xx; if (used[n] || T[n] !== g || angDiff(TH[n], cur) > .3) continue; used[n] = 1; st.push(n); cs += Math.cos(2 * TH[n]); sn += Math.sin(2 * TH[n]); }
    }
    if (mem.length < minSeg * .7) continue;
    let mx = 0, my = 0, q = 0, am = 0; for (const i of mem) { mx += i % W; my += i / W | 0; q += SN[i]; am += RL(i); } mx /= mem.length; my /= mem.length;
    let xx = 0, yy = 0, xy = 0; for (const i of mem) { const a = i % W - mx, b = (i / W | 0) - my; xx += a * a; yy += b * b; xy += a * b; }
    const th = .5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(th), s = Math.sin(th); let lo = 1e9, hi = -1e9, e = 0;
    for (const i of mem) { const a = i % W - mx, b = (i / W | 0) - my, t = a * c + b * s; if (t < lo) lo = t; if (t > hi) hi = t; e += (b * c - a * s) ** 2; }
    e = Math.sqrt(e / mem.length); const L = hi - lo;
    if (L < minSeg || e > Math.max(1.2, L * .035)) continue;
    segs.push({ th, g, x: mx + c * (lo + hi) / 2, y: my + s * (lo + hi) / 2, L, sn: q / mem.length, amp: am / mem.length, e, fill: Math.min(1, mem.length / L) });
  }
  // join collinear pieces
  segs.sort((a, b) => b.L - a.L);
  for (let ch = true, it = 0; ch && it < 4; it++) {
    ch = false;
    for (let i = 0; i < segs.length; i++) { const a = segs[i]; if (!a) continue;
      for (let j = i + 1; j < segs.length; j++) { const b = segs[j]; if (!b || a.g !== b.g || angDiff(a.th, b.th) > .09) continue;
        const c = Math.cos(a.th), s = Math.sin(a.th), dx = b.x - a.x, dy = b.y - a.y, t = dx * c + dy * s, p = Math.abs(dy * c - dx * s), gap = Math.abs(t) - (a.L + b.L) / 2;
        if (p > 2.5 || gap > Math.min(.35 * (a.L + b.L), 30 / res + 4)) continue;
        const lo = Math.min(-a.L / 2, t - b.L / 2), hi = Math.max(a.L / 2, t + b.L / 2), wa = a.L / (a.L + b.L);
        a.fill = Math.min(1, (a.fill * a.L + b.fill * b.L) / (hi - lo)); a.sn = a.sn * wa + b.sn * (1 - wa); a.amp = a.amp * wa + b.amp * (1 - wa);
        a.x += c * (lo + hi) / 2; a.y += s * (lo + hi) / 2; a.L = hi - lo; segs[j] = null; ch = true;
      } }
  }
  let sg = segs.filter(Boolean).sort((a, b) => b.L * b.sn - a.L * a.sn).slice(0, 700);

  // ---- rectangles
  progress('Looking for enclosures');
  function sideCov(x0, y0, x1, y1, g) {
    const L = Math.hypot(x1 - x0, y1 - y0), n = Math.max(6, Math.round(L / 1.5)), ang = Math.atan2(y1 - y0, x1 - x0) + PI / 2; let h = 0, sn = 0, am = 0;
    for (let k = 0; k <= n; k++) { const f = .06 + .88 * k / n, i = near(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, g, ang, 2, .4); if (i >= 0) { h++; sn += SN[i]; am += RL(i); } }
    return { c: h / (n + 1), sn: h ? sn / h : 0, am: h ? am / h : 0 };
  }
  const dMin = Math.max(12 / res, 8), dMax = Math.min(260 / res, Math.min(W, H) * .7), rects = [];
  for (let i = 0; i < sg.length; i++) for (let j = i + 1; j < sg.length; j++) {
    const a = sg[i], b = sg[j]; if (a.g !== b.g || angDiff(a.th, b.th) > .13) continue;
    const c = Math.cos(a.th), s = Math.sin(a.th), dx = b.x - a.x, dy = b.y - a.y, t = dx * c + dy * s, p = dy * c - dx * s, d = Math.abs(p);
    if (d < dMin || d > dMax) continue;
    const lo = Math.max(-a.L / 2, t - b.L / 2), hi = Math.min(a.L / 2, t + b.L / 2); if (hi - lo < .5 * Math.min(a.L, b.L)) continue;
    const ends = [];
    for (const e of sg) { if (e.g !== a.g || angDiff(e.th, a.th + PI / 2) > .15 || e.L < .4 * d) continue; const ex = e.x - a.x, ey = e.y - a.y, et = ex * c + ey * s, ep = (ey * c - ex * s) / p; if (ep < .15 || ep > .85) continue; if (et > lo - .5 * d && et < hi + .5 * d) ends.push(et); }
    if (!ends.length) continue;
    const cand = [...new Set([...ends, Math.min(-a.L / 2, t - b.L / 2), Math.max(a.L / 2, t + b.L / 2)].map(v => Math.round(v)))].sort((p, q) => p - q);
    for (let u = 0; u < cand.length; u++) for (let v = u + 1; v < cand.length; v++) {
      const l = cand[v] - cand[u]; if (l < dMin || l > dMax || l / d > 5 || d / l > 5) continue;
      const P = (q, w) => [a.x + c * q - s * w, a.y + s * q + c * w], c4 = [P(cand[u], 0), P(cand[v], 0), P(cand[v], p), P(cand[u], p)];
      if (c4.some(q => q[0] < 2 || q[1] < 2 || q[0] > W - 2 || q[1] > H - 2)) continue;
      const sd = c4.map((q, k) => { const w = c4[(k + 1) % 4]; return sideCov(q[0], q[1], w[0], w[1], a.g); }), cs = sd.map(q => q.c), cov = (l * (cs[0] + cs[2]) + d * (cs[1] + cs[3])) / (2 * (l + d)), so = cs.slice().sort((p, q) => p - q);
      if (so[1] < .5 || cov < .6) continue;
      const sn = sd.reduce((p, q) => p + q.sn, 0) / 4, am = sd.reduce((p, q) => p + q.am, 0) / 4;
      rects.push({ c4, l, d, cov, min: so[0], sn, amp: am, g: a.g, x: (c4[0][0] + c4[2][0]) / 2, y: (c4[0][1] + c4[2][1]) / 2, q: (cov + .5 * so[0]) * Math.min(sn, 4) });
    }
  }
  rects.sort((a, b) => b.q - a.q);
  const rectKeep = [];
  for (const a of rects) if (!rectKeep.some(b => Math.hypot(a.x - b.x, a.y - b.y) < .6 * Math.max(Math.min(a.l, a.d), Math.min(b.l, b.d)))) rectKeep.push(a);

  // ---- closed outlines of any shape: for each centre, the best closed path round it
  progress('Tracing irregular enclosures'); const T0 = Date.now();
  const NX = new Float32Array(N), NY = new Float32Array(N); for (let i = 0; i < N; i++) if (SN[i] > .6) { NX[i] = Math.cos(TH[i]) * Math.min(SN[i], 3.5); NY[i] = Math.sin(TH[i]) * Math.min(SN[i], 3.5); }
  // rays worked out once per size: pixel offsets and the normal each must match. Rejects hopeless centres cheaply.
  const GX = [new Float32Array(N), new Float32Array(N)], GY = [new Float32Array(N), new Float32Array(N)]; for (let i = 0; i < N; i++) { const q = S[i] > 0 ? 0 : 1; GX[q][i] = NX[i]; GY[q][i] = NY[i]; }
  function rays(R0, R1, asp, rot) {
    const n = 24, order = [], q = Math.sqrt(asp), cr = Math.cos(rot), sr = Math.sin(rot), m = Math.ceil((R1 - R0) / 1.2) + 1, off = new Int32Array(n * m), nx = new Float32Array(n), ny = new Float32Array(n); let ext = 0;
    for (let t = 0; t < n; t++) order.push((t * 7) % n);
    order.forEach((a, t) => { const u = Math.cos(a / n * 2 * PI), v = Math.sin(a / n * 2 * PI), dx = u * q * cr - v / q * sr, dy = u * q * sr + v / q * cr, x = u / q * cr - v * q * sr, y = u / q * sr + v * q * cr, h = Math.hypot(x, y); nx[t] = x / h; ny[t] = y / h; for (let k = 0; k < m; k++) { const X = Math.round(dx * (R0 + k * 1.2)), Y = Math.round(dy * (R0 + k * 1.2)); ext = Math.max(ext, Math.abs(X), Math.abs(Y)); off[t * m + k] = Y * W + X; } });
    return { n, m, off, nx, ny, ext };
  }
  function promising(cx, cy, g, T) {
    const x = Math.round(cx), y = Math.round(cy), A = GX[g > 0 ? 0 : 1], B = GY[g > 0 ? 0 : 1], { n, m, off, nx, ny } = T, c = y * W + x; let bad = 0;
    if (x - T.ext < 1 || y - T.ext < 1 || x + T.ext >= W - 1 || y + T.ext >= H - 1) return true; // near the border: leave it to the full check
    for (let t = 0; t < n; t++) { const u = nx[t], v = ny[t]; let ok = false; for (let k = t * m, e = k + m; k < e; k++) { const i = c + off[k], w = A[i] * u + B[i] * v; if (w > 1.3 || w < -1.3) { ok = true; break; } } if (!ok && ++bad > 9) return false; }
    return true;
  }
  // best closed path through a strip G (n steps round, m offsets across), at most `step` offsets of change per step
  function loopPath(G, n, m, step, pen) {
    const L = n * 2, B = new Int16Array(L * m); let P = new Float32Array(m), Q = new Float32Array(m);
    for (let l = 0; l < L; l++) { const o = (l % n) * m; for (let k = 0; k < m; k++) { let b = -1e9, bi = k; const lo = Math.max(0, k - step), hi = Math.min(m - 1, k + step); for (let j = lo; j <= hi; j++) { const v = P[j] - Math.abs(j - k) * pen; if (v > b) { b = v; bi = j; } } Q[k] = b + G[o + k]; B[l * m + k] = bi; } [P, Q] = [Q, P]; }
    let k = 0; for (let j = 1; j < m; j++) if (P[j] > P[k]) k = j;
    const r = new Int16Array(n), last = k; let first = 0; for (let l = L - 1; l >= n; l--) { r[l - n] = k; first = k; k = B[l * m + k]; }
    return Math.abs(first - last) > step + 1 ? null : r;
  }
  // asp, rot: start from a circle (1) or a stretched ellipse, so long shapes are reached from one centre
  function trace(cx, cy, R0, R1, g, quick, asp = 1, rot = 0) {
    return traceOn(S, NX, NY, W, H, cx, cy, R0, R1, g, quick, asp, rot);
  }
  function traceOn(S, NX, NY, W, H, cx, cy, R0, R1, g, quick, asp, rot) {
    const nA = Math.round(clamp(2 * PI * R1 / 3, 36, 96)), nR = Math.round(clamp((R1 - R0) / 1.2, 8, 60)), dr = (R1 - R0) / (nR - 1), G = new Float32Array(nA * nR), q = Math.sqrt(asp), cr = Math.cos(rot), sr = Math.sin(rot), DX = [], DY = [];
    let good = 0, left = nA;
    for (let a = 0; a < nA; a++, left--) {
      const u = Math.cos(a / nA * 2 * PI), v0 = Math.sin(a / nA * 2 * PI), dx = u * q * cr - v0 / q * sr, dy = u * q * sr + v0 / q * cr; let nx = u / q * cr - v0 * q * sr, ny = u / q * sr + v0 * q * cr; const h = Math.hypot(nx, ny); nx /= h; ny /= h; DX.push(dx); DY.push(dy); let mx = 0;
      for (let k = 0; k < nR; k++) { const x = Math.round(cx + dx * (R0 + k * dr)), y = Math.round(cy + dy * (R0 + k * dr)); if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) continue; const i = y * W + x; if (S[i] * g <= 0) continue; const v = Math.abs(NX[i] * nx + NY[i] * ny); G[a * nR + k] = v; if (v > mx) mx = v; }
      if (mx > 1.4) good++; if (quick && good + left < nA * .62) return null;
    }
    const rr = loopPath(G, nA, nR, Math.max(1, Math.ceil(R1 * 2 * PI / nA * 1.1 / dr)), dr * .18); if (!rr) return null;
    return Array.from(rr, (_, i) => { const r = R0 + dr * (rr[(i + nA - 1) % nA] + 2 * rr[i] + rr[(i + 1) % nA]) / 4; return [cx + r * DX[i], cy + r * DY[i]]; });
  }
  // slide an outline onto the crest nearby, working from its own direction instead of a centre: this is what reaches corners
  function refine(p, g, band) {
    let per = 0; const cum = [0]; for (let i = 0; i < p.length; i++) { const b = p[(i + 1) % p.length]; per += Math.hypot(b[0] - p[i][0], b[1] - p[i][1]); cum.push(per); }
    const n = Math.round(clamp(per / 2.2, 24, 260)), Q = []; for (let k = 0, i = 0; k < n; k++) { const t = k / n * per; while (cum[i + 1] < t) i++; const f = (t - cum[i]) / Math.max(cum[i + 1] - cum[i], 1e-6), a = p[i], b = p[(i + 1) % p.length]; Q.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); }
    const w = Math.max(2, Math.round(n * .02)), m = 2 * Math.round(band) + 1, h = (m - 1) / 2, G = new Float32Array(n * m), NN = [];
    for (let k = 0; k < n; k++) { const a = Q[(k + n - w) % n], b = Q[(k + w) % n], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / d, ny = -(b[0] - a[0]) / d; NN.push([nx, ny]); for (let j = 0; j < m; j++) { const x = Math.round(Q[k][0] + nx * (j - h)), y = Math.round(Q[k][1] + ny * (j - h)); if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) continue; const i = y * W + x; if (S[i] * g > 0) G[k * m + j] = Math.max(Math.abs(NX[i] * nx + NY[i] * ny), .75 * Math.hypot(NX[i], NY[i])); } }
    const r = loopPath(G, n, m, 2, .12); if (!r) return p;
    return Q.map((q, k) => { const o = (r[(k + n - 1) % n] + 2 * r[k] + r[(k + 1) % n]) / 4 - h; return [q[0] + NN[k][0] * o, q[1] + NN[k][1] * o]; });
  }
  const inside = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
  function shape(p) { let A2 = 0, P = 0, x = 0, y = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], c = a[0] * b[1] - b[0] * a[1]; A2 += c; P += Math.hypot(b[0] - a[0], b[1] - a[1]); x += (a[0] + b[0]) * c; y += (a[1] + b[1]) * c; }
    const cx = x / (3 * A2), cy = y / (3 * A2); let lo = [1e9, 0], hi = 0; for (let t = 0; t < 18; t++) { const c = Math.cos(t / 18 * PI), s = Math.sin(t / 18 * PI); let a = 1e9, b = -1e9; for (const q of p) { const v = q[0] * c + q[1] * s; if (v < a) a = v; if (v > b) b = v; } if (b - a < lo[0]) lo = [b - a, t]; if (b - a > hi) hi = b - a; }
    return { area: Math.abs(A2) / 2, per: P, cx, cy, comp: 2 * PI * Math.abs(A2) / (P * P), short: lo[0], long: hi }; }
  function outlineCheck(p, g) {
    const n = p.length; let len = 0, hit = 0, sn = 0, am = 0, w = 0, gap = 0, run = 0, first = -1; const seen = [];
    for (let i = 0; i < n; i++) { const a = p[(i + n - 1) % n], b = p[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2, q = near(p[i][0], p[i][1], g, Math.atan2(b[1] - a[1], b[0] - a[0]) + PI / 2, Math.min(3.5, Math.max(1.8, l * .6)), .5); len += l; seen.push([q >= 0, l]); if (q >= 0) { hit += l; sn += SN[q] * l; am += RL(q) * l; w += l; } }
    for (let i = 0; i < 2 * n; i++) { const q = seen[i % n]; run = q[0] ? 0 : run + q[1]; if (run > gap) gap = run; }
    return { cov: hit / len, sn: w ? sn / w : 0, amp: w ? am / w : 0, gap: Math.min(1, gap / len) };
  }
  const encs = [], rough = [], starts = [[1, 0]]; for (let t = 0; t < 4; t++) starts.push([1.9, t * PI / 4]);
  for (let R = Math.max(18 / res, 8); R <= Math.min(420 / res, Math.min(W, H) * .42); R *= 1.35) {
    for (const [asp, rot] of starts) { if (asp > 1 && R < Math.max(34 / res, 18)) continue; const st = Math.max(2, R * (asp > 1 ? .36 : .3)), T = rays(R * .42, R, asp, rot);
     for (const g of [1, -1]) for (let cy = R * .7; cy < H - R * .7; cy += st) for (let cx = R * .7; cx < W - R * .7; cx += st) {
      if (!promising(cx, cy, g, T)) continue; const p = trace(cx, cy, R * .42, R, g, true, asp, rot); if (!p) continue;
      const s = shape(p); if (s.comp < .5) continue; const c = outlineCheck(p, g);
      const q = c.cov * Math.min(c.sn, 4) * (1 - c.gap) * Math.sqrt(s.comp) * (1 + .12 * Math.log(s.long)); if (c.cov < .54 || c.sn < 1.6) continue; rough.push({ p, s, c, g, R, asp, q });
     }
    }
  }
  rough.sort((a, b) => b.q - a.q);
  const seen = [];
  for (const o of rough) {
    if (seen.filter(b => b.g === o.g && Math.hypot(b.s.cx - o.s.cx, b.s.cy - o.s.cy) < .13 * o.s.long && Math.abs(Math.log(b.s.area / o.s.area)) < .3).length >= 2) continue; seen.push(o);
    let { p, s, c } = o; const g = o.g;
    if (o.asp === 1) { const p2 = trace(s.cx, s.cy, o.R * .38, o.R * 1.08, g), c2 = p2 && outlineCheck(p2, g); if (c2 && c2.cov > c.cov) { p = p2; c = c2; } }
    s = shape(p); if (c.cov < .58) continue;
    for (const f of [.16, .07]) { const p2 = refine(p, g, Math.max(3, Math.min(s.short * f, 24))), c2 = outlineCheck(p2, g), s2 = shape(p2); if (c2.cov >= c.cov - .02 && s2.comp > .55 && s2.area > .75 * s.area) { p = p2; c = c2; s = s2; } }
    if (c.cov < .68 || c.gap > .24 || s.comp < .6 || s.short / s.long < .33 || c.sn < 1.9) continue;
    if (p.some(q => q[0] < 3 || q[1] < 3 || q[0] > W - 3 || q[1] > H - 3)) continue;
    encs.push({ p, ...s, ...c, g, x: s.cx, y: s.cy, q: c.cov * Math.min(c.sn, 4) * (1 - c.gap) * Math.sqrt(s.comp) * (1 + .12 * Math.log(s.long)) });
  }
  encs.sort((a, b) => b.q - a.q);
  // two outlines conflict if they share an edge or cover much the same ground; one simply nested in the other does not
  const shared = (a, b) => { const t = Math.max(3.5, .03 * b.long); let n = 0; for (const q of a.p) if (b.p.some(r => Math.abs(r[0] - q[0]) < t && Math.abs(r[1] - q[1]) < t)) n++; return n / a.p.length; };
  const covers = (a, b) => { let n = 0, k = 0; for (let u = 0; u < 9; u++) for (let v = 0; v < 9; v++) { const x = a.x + (u - 4) / 9 * a.long, y = a.y + (v - 4) / 9 * a.long; if (!inside(x, y, a.p)) continue; k++; if (inside(x, y, b.p)) n++; } return k ? n / k : 0; };
  const encKeep = [];
  for (const a of encs) {
    const hit = encKeep.filter(b => { if (Math.hypot(a.x - b.x, a.y - b.y) > .55 * (a.long + b.long)) return false; const [s, l] = a.area < b.area ? [a, b] : [b, a], c = covers(s, l), r = s.area / l.area; return shared(s, l) > .25 || c > .15 && (c < .95 || r > .55 || s.cov < .8); });
    if (!hit.length) { encKeep.push(a); continue; }
    // a fuller outline replaces the fragment that was built on one part of it
    if (hit.every(b => a.area > 1.3 * b.area && shared(b, a) > .35 && a.cov > b.cov - .14 && a.q > .72 * b.q)) { for (const b of hit) encKeep.splice(encKeep.indexOf(b), 1); encKeep.push(a); }
  }
  if (opt.time) opt.time(Date.now() - T0, rough.length, seen.length);
  if (opt.encs) opt.encs(encKeep);

  // ---- mounds and hollows
  progress('Looking for mounds and hollows');
  const blobs = [];
  for (let r = Math.max(4 / res, 3); r <= Math.min(45 / res, Math.min(W, H) / 8); r *= 1.3) {
    const g1 = blur(Z, r * .55), g2 = blur(Z, r * 1.1), D = new Float32Array(N), ab = new Float32Array(N); for (let i = 0; i < N; i++) { D[i] = g1[i] - g2[i]; ab[i] = Math.abs(D[i]); }
    const md = Math.max(median(ab, 11) * 1.48, .01), m = Math.ceil(r * 2.2), k = Math.max(1, Math.round(r * .4));
    for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) {
      const i = y * W + x, v = ab[i]; if (v < 3 * md || v < .03) continue; const g = Math.sign(D[i]);
      let ok = true; for (let j = -k; j <= k && ok; j++) for (let q = -k; q <= k; q++) if (D[i + j * W + q] * g > v) { ok = false; break; } if (!ok) continue;
      // profile in 16 directions, after removing the plane through the rim
      const n = 16, rim = []; let sx = 0, sy = 0, m0 = 0; const R = r * 1.9;
      for (let a = 0; a < n; a++) { const th = a / n * 2 * PI, z = at(Zs, x + R * Math.cos(th), y + R * Math.sin(th)); rim.push(z); m0 += z / n; sx += z * Math.cos(th) * 2 / n; sy += z * Math.sin(th) * 2 / n; }
      const h = (at(g1.length ? Zs : Zs, x, y) - m0) * g; if (h < .12) continue;
      let drop = 0; const rad = [];
      for (let a = 0; a < n; a++) { const th = a / n * 2 * PI, c = Math.cos(th), s = Math.sin(th); let hr = R; for (let q = 1; q <= R; q += .5) { const z = (at(Zs, x + q * c, y + q * s) - m0 - (sx * c + sy * s) * q / R) * g; if (z < h / 2) { hr = q; break; } } rad.push(hr); const rz = (rim[a] - m0 - (sx * c + sy * s)) * g; if (rz < .35 * h) drop++; }
      const mr = rad.reduce((p, q) => p + q, 0) / n, sd = Math.sqrt(rad.reduce((p, q) => p + (q - mr) ** 2, 0) / n) / mr;
      if (drop < 14 || sd > .3 || mr > R * .8) continue;
      blobs.push({ x, y, edge: rad.map((_, a) => { const v = (rad[(a + 15) % 16] + 2 * rad[a] + rad[(a + 1) % 16]) / 4 * 1.4; return [x + v * Math.cos(a / 8 * PI), y + v * Math.sin(a / 8 * PI)]; }), r: mr * 1.5, g, h, z: v / md, sd, drop: drop / n, tilt: Math.hypot(sx, sy) / (R * res), q: (v / md) * (1 - sd) });
    }
  }
  blobs.sort((a, b) => b.q - a.q);
  const blobKeep = [];
  for (const a of blobs) if (!blobKeep.some(b => Math.hypot(a.x - b.x, a.y - b.y) < .9 * Math.max(a.r, b.r))) blobKeep.push(a);

  // ---- open curves: follow a crest both ways while it bends gently, stepping over short gaps
  progress('Following curved banks and ditches');
  const curves = [], taken = new Uint8Array(N), minC = Math.max(70 / res, 20);
  // a wider scale as well, for broad silted ditches
  const wS = Math.max(9 / res, 3.4), WG = blur(Z, wS), cS = new Float32Array(N), cT = new Float32Array(N); { const s2 = wS * wS; for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) { const i = y * W + x, c = 2 * WG[i], xx = WG[i + 1] + WG[i - 1] - c, yy = WG[i + W] + WG[i - W] - c, xy = (WG[i + W + 1] + WG[i - W - 1] - WG[i + W - 1] - WG[i - W + 1]) / 4, tr = (xx + yy) / 2, d = Math.sqrt((xx - yy) * (xx - yy) / 4 + xy * xy), l1 = tr + d, l2 = tr - d, big = Math.abs(l1) > Math.abs(l2) ? l1 : l2, sm = big === l1 ? l2 : l1; cS[i] = -s2 * (big - Math.sign(big) * Math.min(Math.abs(big), Math.abs(sm))); cT[i] = .5 * Math.atan2(2 * xy, xx - yy) + (big === l2 ? PI / 2 : 0); } }
  const cA = cS.map(Math.abs), cN = Math.max(median(cA, 7), .006), cL = blur(cA, Math.max(150 / res, 40)), cQ = new Float32Array(N), cP = new Int8Array(N), cs0 = [];
  for (let i = 0; i < N; i++) cQ[i] = cA[i] / Math.max(Math.min(cL[i], 2.5 * cN), cN, .01);
  const cE = Math.ceil(2.5 * wS) + 3; for (let y = cE; y < H - cE; y++) for (let x = cE; x < W - cE; x++) { const i = y * W + x; if (cQ[i] < 1.5) continue; const c = Math.cos(cT[i]), q = Math.sin(cT[i]), g = Math.sign(cS[i]); if (cS[i] * g >= at(cS, x + c, y + q) * g && cS[i] * g > at(cS, x - c, y - q) * g) { cP[i] = g; if (cQ[i] > 2.6) cs0.push(i); } }
  cs0.sort((a, b) => cQ[b] - cQ[a]);
  const reach = 7;
  function follow(i0, dir) {
    const g = cP[i0], out = []; let x = i0 % W, y = i0 / W | 0, d = dir, miss = 0;
    for (let n = 0; n < 900; n++) {
      let best = -1, bv = 0, bd = 0; const dx = Math.cos(d), dy = Math.sin(d);
      for (let j = -reach; j <= reach; j++) for (let k = -reach; k <= reach; k++) { const r = Math.hypot(k, j); if (r < 1.5 || r > reach) continue; const c = (k * dx + j * dy) / r; if (c < .8) continue; const xx = Math.round(x + k), yy = Math.round(y + j); if (xx < 3 || yy < 3 || xx >= W - 3 || yy >= H - 3) continue; const q = yy * W + xx; if (cP[q] !== g || taken[q]) continue; let t = cT[q] + PI / 2; const al = Math.cos(t - d); if (Math.abs(al) < .75) continue; const v = c * c * c * Math.abs(al) * (.6 + Math.min(cQ[q], 5) / 5) / (r + 2); if (v > bv) { bv = v; best = q; bd = al < 0 ? t + PI : t; } }
      if (best < 0) break;
      const nx = best % W, ny = best / W | 0, m = Math.atan2(ny - y, nx - x); x = nx; y = ny; d = Math.atan2(.5 * Math.sin(d) + .3 * Math.sin(bd) + .2 * Math.sin(m), .5 * Math.cos(d) + .3 * Math.cos(bd) + .2 * Math.cos(m)); out.push([x, y, best]);
    }
    return out;
  }
  for (const i of cs0) {
    if (taken[i]) continue; const t = cT[i] + PI / 2, a = follow(i, t), b = follow(i, t + PI), P = [...b.reverse(), [i % W, i / W | 0, i], ...a];
    for (const q of P) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) taken[q[2] + j * W + k] = 1;
    let L = 0, turn = 0, sn = 0; for (let k = 1; k < P.length; k++) L += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]); if (L < minC) continue;
    for (const q of P) sn += Math.min(cQ[q[2]], 6); sn /= P.length;
    let p = P.map(q => [q[0], q[1]]); for (let it = 0; it < 3; it++) p = p.map((q, k) => k && k < p.length - 1 ? [(p[k - 1][0] + 2 * q[0] + p[k + 1][0]) / 4, (p[k - 1][1] + 2 * q[1] + p[k + 1][1]) / 4] : q);
    const st = Math.max(1, Math.round(p.length * 8 / L)); p = p.filter((_, k) => k % st === 0 || k === p.length - 1); for (let k = 2; k < p.length; k++) { let u = Math.atan2(p[k][1] - p[k - 1][1], p[k][0] - p[k - 1][0]) - Math.atan2(p[k - 1][1] - p[k - 2][1], p[k - 1][0] - p[k - 2][0]); u = Math.abs(Math.atan2(Math.sin(u), Math.cos(u))); turn += u; }
    const chord = Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]), o = Math.max(9 / res, 4), am = P.map(q => { const c = Math.cos(cT[q[2]]) * o, s = Math.sin(cT[q[2]]) * o, x = q[0], y = q[1]; return x > o + 2 && y > o + 2 && x < W - o - 3 && y < H - o - 3 ? Math.abs(Zs[q[2]] - (at(Zs, x + c, y + s) + at(Zs, x - c, y - s)) / 2) : 0; }).sort((u, v) => u - v);
    curves.push({ p, L, sn, g: cP[i], wig: turn / (L / 10), turn, chord, amp: am[am.length >> 1], x: p[p.length >> 1][0], y: p[p.length >> 1][1] });
  }

  // ---- bank and ditch side by side. The third derivative across them ignores slopes and rounded ground, so steep flanks nearby don't drown them.
  progress('Looking for banks with a ditch alongside');
  const pairs = [], dirs = []; for (let k = 0; k < 12; k++) { const a = k / 12 * PI, c = Math.cos(a), q = Math.sin(a); dirs.push([a, c * c * c, 3 * c * c * q, 3 * c * q * q, q * q * q]); }
  for (const sg of [...new Set([3.2, 4.8, 7.2, 10.5].map(m => +Math.max(m / res, 1.25).toFixed(2)))]) {
    const G = blur(Z, sg), E = new Float32Array(N), ET = new Float32Array(N), s3 = sg * sg * sg, h = Math.max(1, Math.round(sg * .8)), h3 = s3 / (h * h * h), m = Math.ceil(sg * 3) + 2 * h + 3;
    for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) {
      const i = y * W + x, a = h, b = h * W;
      const xxx = (G[i + 2 * a] - 2 * G[i + a] + 2 * G[i - a] - G[i - 2 * a]) / 2, yyy = (G[i + 2 * b] - 2 * G[i + b] + 2 * G[i - b] - G[i - 2 * b]) / 2;
      const xxy = ((G[i + a + b] - 2 * G[i + b] + G[i - a + b]) - (G[i + a - b] - 2 * G[i - b] + G[i - a - b])) / 2, xyy = ((G[i + a + b] - 2 * G[i + a] + G[i + a - b]) - (G[i - a + b] - 2 * G[i - a] + G[i - a - b])) / 2;
      let bv = 0, bt = 0; for (const d of dirs) { const v = d[1] * xxx + d[2] * xxy + d[3] * xyy + d[4] * yyy; if (Math.abs(v) > Math.abs(bv)) { bv = v; bt = d[0]; } }
      E[i] = Math.abs(bv) * h3; ET[i] = bv > 0 ? bt : bt + PI; // points from bank to ditch
    }
    const md = Math.max(median(E, 7), .003), C = new Uint8Array(N), seeds = [], used2 = new Uint8Array(N);
    for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) { const i = y * W + x; if (E[i] < 2.2 * md) continue; const c = Math.cos(ET[i]), q = Math.sin(ET[i]); if (E[i] >= at(E, x + c, y + q) && E[i] > at(E, x - c, y - q)) { C[i] = 1; if (E[i] > 4 * md) seeds.push(i); } }
    seeds.sort((a, b) => E[b] - E[a]);
    const walk = (i0, sgn) => { const o = []; let x = i0 % W, y = i0 / W | 0, d = ET[i0] + sgn * PI / 2; for (let n = 0; n < 500; n++) { let best = -1, bv = 0; const dx = Math.cos(d), dy = Math.sin(d); for (let j = -5; j <= 5; j++) for (let k = -5; k <= 5; k++) { const r = Math.hypot(k, j); if (r < 1.4 || r > 5.2) continue; const c = (k * dx + j * dy) / r; if (c < .8) continue; const q = (y + j) * W + x + k; if (!C[q] || used2[q]) continue; const al = Math.cos(ET[q] + sgn * PI / 2 - d); if (al < .8) continue; const v = c * c * al / (r + 2); if (v > bv) { bv = v; best = q; } } if (best < 0) break; const e = ET[best] + sgn * PI / 2; x = best % W; y = best / W | 0; d = Math.atan2(.6 * Math.sin(d) + .4 * Math.sin(e), .6 * Math.cos(d) + .4 * Math.cos(e)); o.push(best); if (x < m || y < m || x >= W - m || y >= H - m) break; } return o; };
    for (const i of seeds) {
      if (used2[i]) continue; const P = [...walk(i, -1).reverse(), i, ...walk(i, 1)]; for (const q of P) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) used2[q + j * W + k] = 1;
      if (P.length < 4) continue; const rough2 = P.map(q => [q % W, q / W | 0]); let L = 0; const cum = [0]; for (let k = 1; k < P.length; k++) { L += Math.hypot(rough2[k][0] - rough2[k - 1][0], rough2[k][1] - rough2[k - 1][1]); cum.push(L); }
      if (L < Math.max(35 / res, 8)) continue;
      // stations every 2 px: read the section across and measure bank and ditch against the ground on their own outer side
      const n = Math.max(5, Math.round(L / 2)), St = []; for (let k = 0, j = 0; k <= n; k++) { const t = k / n * L; while (j < cum.length - 2 && cum[j + 1] < t) j++; const f = (t - cum[j]) / (cum[j + 1] - cum[j] || 1); St.push([rough2[j][0] + (rough2[j + 1][0] - rough2[j][0]) * f, rough2[j][1] + (rough2[j + 1][1] - rough2[j][1]) * f]); }
      for (let it = 0; it < 3; it++) for (let k = 1; k < n; k++) St[k] = [(St[k - 1][0] + 2 * St[k][0] + St[k + 1][0]) / 4, (St[k - 1][1] + 2 * St[k][1] + St[k + 1][1]) / 4];
      const g = 1.75 * sg, reach2 = 3.1 * g, stp = Math.max(.5, g / 8), M = Math.ceil(reach2 / stp), sec = St.map((p, k) => { const a = St[Math.max(0, k - 2)], b = St[Math.min(n, k + 2)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; let nx = (b[1] - a[1]) / d, ny = -(b[0] - a[0]) / d; const q = P[Math.min(P.length - 1, Math.round(k / n * (P.length - 1)))]; if (nx * Math.cos(ET[q]) + ny * Math.sin(ET[q]) < 0) { nx = -nx; ny = -ny; } const v = []; for (let u = -M; u <= M; u++) { const x = clamp(p[0] + nx * u * stp, 1, W - 3), y = clamp(p[1] + ny * u * stp, 1, H - 3); v.push(at(Zs, x, y)); } return { v, nx, ny }; });
      const bankP = [], ditchP = [], B = [], D = [], ok = [];
      for (let k = 0; k <= n; k++) {
        const v = new Array(2 * M + 1).fill(0); let w = 0; for (let j = -2; j <= 2; j++) { const q = sec[k + j]; if (!q) continue; w++; for (let u = 0; u <= 2 * M; u++) v[u] += q.v[u]; } for (let u = 0; u <= 2 * M; u++) v[u] /= w;
        const pos = u => (u - M) * stp, fit = (a, b) => { let c = 0, x = 0, y = 0, xx = 0, xy = 0; for (let u = 0; u <= 2 * M; u++) { const p = pos(u); if (p < a || p > b) continue; c++; x += p; y += v[u]; xx += p * p; xy += p * v[u]; } const sl = (c * xy - x * y) / (c * xx - x * x || 1); return p => (y - sl * x) / c + sl * p; };
        const lo = fit(-3.1 * g, -1.5 * g), hi = fit(1.5 * g, 3.1 * g); let b = -1e9, bu = 0, d = -1e9, du = 0;
        for (let u = 0; u <= 2 * M; u++) { const p = pos(u); if (p > -1.25 * g && p <= -.1 * g) { const q = v[u] - lo(p); if (q > b) { b = q; bu = p; } } if (p >= .1 * g && p < 1.25 * g) { const q = hi(p) - v[u]; if (q > d) { d = q; du = p; } } }
        // each must also stand out from the straight line joining the ground on both sides
        const mid = p => { const a = lo(-1.5 * g), c = hi(1.5 * g); return a + (c - a) * (p + 1.5 * g) / (3 * g); }, bb = Math.min(b, v[Math.round(bu / stp) + M] - mid(bu)), dd = Math.min(d, mid(du) - v[Math.round(du / stp) + M]);
        B.push(bb); D.push(dd); ok.push(bb > .1 && dd > .1 && Math.min(bb, dd) > .22 * Math.max(bb, dd)); const q = sec[k]; bankP.push([St[k][0] + q.nx * bu, St[k][1] + q.ny * bu]); ditchP.push([St[k][0] + q.nx * du, St[k][1] + q.ny * du]);
      }
      // longest run that holds together, allowing short breaks such as an entrance
      let best = [0, -1], a = -1, last = -1; const brk = Math.max(2, Math.round(7 / res)); for (let k = 0; k <= n; k++) if (ok[k]) { if (a < 0 || k - last > brk) a = k; last = k; if (k - a > best[1] - best[0]) best = [a, k]; }
      const [k0, k1] = best, cnt = k1 - k0 + 1; if (cnt < 4) continue; let len = 0; for (let k = k0 + 1; k <= k1; k++) len += Math.hypot(St[k][0] - St[k - 1][0], St[k][1] - St[k - 1][1]); if (len < Math.max(35 / res, 8)) continue;
      const cut = q => q.slice(k0, k1 + 1), hold = cut(ok).filter(Boolean).length / cnt, md2 = q => cut(q).sort((x, y) => x - y)[cnt >> 1], bH = md2(B), dH = md2(D), low = Math.min(bH, dH), mins = cut(B).map((q, k) => Math.min(q, D[k0 + k])), mean2 = mins.reduce((p, q) => p + q, 0) / cnt, sd = Math.sqrt(mins.reduce((p, q) => p + (q - mean2) ** 2, 0) / cnt);
      if (hold < .7 || low < .12) continue;
      let smooth = q => { for (let it = 0; it < 4; it++) q = q.map((p, k) => k && k < q.length - 1 ? [(q[k - 1][0] + 2 * p[0] + q[k + 1][0]) / 4, (q[k - 1][1] + 2 * p[1] + q[k + 1][1]) / 4] : p); const st = Math.max(1, Math.round(q.length / 14)); return q.filter((_, k) => k % st === 0 || k === q.length - 1); };
      const p1 = St[k0], p2 = St[k1], chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), mk = k0 + (cnt >> 1), c0 = St[mk];
      // does the ground fall away beyond both ends? then it closes off a ridge or promontory
      const zc = at(Zs, clamp(c0[0], 1, W - 3), clamp(c0[1], 1, H - 3)), fall = [[p1, p2], [p2, p1]].map(([e, o]) => { const q = Math.hypot(e[0] - o[0], e[1] - o[1]) || 1, ux = (e[0] - o[0]) / q, uy = (e[1] - o[1]) / q; let dr = 0, stp2 = 0; for (let r = 0; r <= 90 / res; r += Math.max(1, 5 / res)) { const x = e[0] + ux * r, y = e[1] + uy * r; if (x < 3 || y < 3 || x > W - 4 || y > H - 4) break; dr = Math.max(dr, zc - at(Zs, x, y)); stp2 = Math.max(stp2, slope[Math.round(y) * W + Math.round(x)]); } return dr > 4 && stp2 > .16; });
      pairs.push({ x: c0[0], y: c0[1], len, bH, dH, hold, steady: mean2 / (sd + .03), straight: chord / len, spur: fall[0] && fall[1], half: fall[0] || fall[1], bank: smooth(cut(bankP)), ditch: smooth(cut(ditchP)), g, q: low / (low + .25) * Math.min(1, len * res / 80) * hold * Math.min(1, mean2 / (sd + .03) / 2) });
    }
  }
  pairs.sort((a, b) => b.q - a.q);
  const pairKeep = [], along = (P, Q, t) => P.filter(p => Q.some((q, i) => { const r = Q[i + 1] || q, vx = r[0] - q[0], vy = r[1] - q[1], f = clamp(((p[0] - q[0]) * vx + (p[1] - q[1]) * vy) / (vx * vx + vy * vy || 1), 0, 1); return Math.hypot(p[0] - q[0] - f * vx, p[1] - q[1] - f * vy) < t; })).length / P.length;
  for (const a of pairs) { const t = Math.max(4, 1.3 * a.g); if (!pairKeep.some(b => along([...a.bank, ...a.ditch], [...b.bank], t) + along([...a.bank, ...a.ditch], [...b.ditch], t) > .5)) pairKeep.push(a); }

  // ---- assemble and score
  progress('Ranking');
  const slopeAt = (x, y) => slope[clamp(Math.round(y), 1, H - 2) * W + clamp(Math.round(x), 1, W - 2)];
  const flat = s => 1 - sat(s, .15, .5);
  function add(f, parts, why) {
    const sl = slopeAt(f.x, f.y); parts.push([.1, flat(sl)]); if (sl > .3) why.push(['-', `Steep ground (${Math.round(sl * 100)}%), where erosion makes similar shapes`]);
    f.score = Math.round(100 * parts.reduce((p, q) => p + q[0] * q[1], 0)); f.why = why; f.slope = sl; found.push(f);
  }
  const covWord = c => `${Math.round(c * 100)}%`;
  for (const a of rectKeep) add({ type: 'rect', cov: a.cov, sign: a.g, x: a.x, y: a.y, poly: a.c4, size: Math.max(a.l, a.d) * res, size2: Math.min(a.l, a.d) * res, relief: a.amp },
    [[.45, sat(a.cov, .5, .95)], [.2, sat(a.min, .1, .8)], [.25, sat(a.sn, 1.6, 4)]],
    [['+', `Four near-right-angle corners, outline ${covWord(a.cov)} traceable`], [a.min > .5 ? '+' : '-', a.min > .5 ? 'All four sides visible' : `Weakest side only ${covWord(a.min)} visible`], [a.sn > 2.5 ? '+' : '-', `Edges ${a.sn.toFixed(1)}× stronger than nearby texture`]]);
  for (const a of ringKeep) {
    if (rectKeep.some(b => Math.hypot(a.x - b.x, a.y - b.y) < .5 * Math.max(b.l, b.d) && a.r < Math.max(b.l, b.d))) continue;
    add({ type: 'ring', cov: a.cov, sign: a.g, x: a.x, y: a.y, r: a.r, edge: trace(a.x, a.y, a.r * .8, a.r * 1.2, a.g), size: 2 * a.r * res, relief: a.amp },
      [[.5, sat(a.cov, .5, .95)], [.15, 1 - sat(a.dev, .02, .09)], [.25, sat(a.sn, 1.6, 4)]],
      [['+', `Circle ${covWord(a.cov)} traceable`], [a.dev < .05 ? '+' : '-', a.dev < .05 ? 'Very regular radius' : 'Slightly irregular radius'], [a.sn > 2.5 ? '+' : '-', `Edge ${a.sn.toFixed(1)}× stronger than nearby texture`]]);
  }
  for (const a of encKeep) {
    // a clean circle or rectangle at the same place explains it better
    const twin = found.filter(b => (b.type === 'ring' || b.type === 'rect') && Math.hypot(a.x - b.x, a.y - b.y) < .3 * a.long && b.size / res > .6 * a.long);
    const wins = b => b.size / res > .7 * a.long && b.cov > (b.type === 'rect' ? a.cov - .12 : a.cov - .08) && b.score >= 54;
    if (twin.some(wins)) continue;
    for (const b of twin) if (b.size / res <= 1.3 * a.long) found.splice(found.indexOf(b), 1);
    add({ type: 'outline', sign: a.g, x: a.x, y: a.y, edge: a.p, size: a.long * res, size2: a.short * res, relief: a.amp },
      [[.4, sat(a.cov, .6, .92)], [.15, 1 - sat(a.gap, .04, .24)], [.25, sat(a.sn, 1.7, 3.3)], [.1, sat(a.comp, .6, .85)]],
      [['+', `Closed outline, ${covWord(a.cov)} traceable`], [a.gap < .1 ? '+' : '-', a.gap < .1 ? 'No large gaps' : `Largest gap is ${covWord(a.gap)} of the outline`], [a.sn > 2.4 ? '+' : '-', `Edge ${a.sn.toFixed(1)}× stronger than nearby texture`], ['-', 'Also check for quarries, ponds, forts and modern earthworks']]);
  }
  const dEdge = (a, e) => { let m = 1e9; for (const q of e) m = Math.min(m, Math.hypot(a.x - q[0], a.y - q[1])); return m; };
  for (const a of blobKeep) {
    let foot = 0;
    const hug = found.find(b => b.type === 'outline' && Math.hypot(a.x - b.x, a.y - b.y) < .25 * b.size / res && b.size / res < 7 * a.r && a.h > 1.2 * b.relief);
    if (hug) { found.splice(found.indexOf(hug), 1); foot = hug.score; } // that outline is only the edge of this mound
    // pieces of a larger enclosure's own bank or ditch, or bulky bits of its interior
    if (found.some(b => b.type === 'outline' && b.stars !== 0 && b.score >= 54 && b.size / res > 3 * a.r && (dEdge(a, b.edge) < a.r + Math.max(2, b.size / res > 8 * a.r ? Math.min(22, .07 * b.size) / res : 0) || Math.hypot(a.x - b.x, a.y - b.y) < .5 * b.size2 / res && a.r > .1 * b.size / res))) continue;
    const o = found.find(b => b.type === 'ring' && Math.hypot(a.x - b.x, a.y - b.y) < .5 * b.r + 2);
    if (o) {
      if (a.h > 1.4 * o.relief && a.r > .3 * o.r && a.r < 1.3 * o.r) { found.splice(found.indexOf(o), 1); foot = o.score; } // the "ring" is the edge of this mound
      else { if (a.g > 0 && a.r < o.r * 1.1 && !o.mound) { o.mound = true; o.score = Math.min(100, o.score + 8); o.why.push(['+', `Raised centre, ${a.h.toFixed(1)} m high`]); } if (a.r < o.r * 1.6) continue; }
    }
    if (found.some(b => b.type === 'rect' && Math.hypot(a.x - b.x, a.y - b.y) * res < .55 * b.size)) continue;
    const ratio = a.h / (2 * a.r * res);
    add({ type: a.g > 0 ? 'mound' : 'hollow', sign: a.g, x: a.x, y: a.y, r: a.r, edge: a.edge, size: 2 * a.r * res, relief: a.h },
      [[.35, 1 - sat(a.sd, .05, .3)], [.35, sat(a.z, 2.5, 10)], [.1, sat(a.drop, .85, 1)], [.1, ratio > .015 && ratio < .3 ? 1 : 0], [.1, foot / 80]],
      [[a.sd < .15 ? '+' : '-', a.sd < .15 ? 'Round outline' : 'Uneven outline'], [a.z > 8 ? '+' : '-', `${a.z.toFixed(0)}× the usual bumpiness at this size`], ...(foot ? [['+', 'Its edge forms a near-complete circle']] : []), ...(a.g < 0 ? [['-', 'Hollows are often quarries, sinkholes or craters']] : [])]);
  }
  // lines: drop those explained by a shape, group parallel runs
  const minL = Math.max(60 / res, 18);
  const lines = sg.filter(a => a.L >= minL && a.fill > .55 && !found.some(b => b.type === 'outline' && b.score >= 54 && b.size / res > .6 * a.L && [-.3, 0, .3].every(f => dEdge({ x: a.x + Math.cos(a.th) * f * a.L, y: a.y + Math.sin(a.th) * f * a.L }, b.edge) < Math.max(5, .06 * b.size / res))) && !rectKeep.some(b => { const c = Math.cos(a.th), s = Math.sin(a.th); let k = 0; for (const f of [-.35, 0, .35]) { const x = a.x + c * f * a.L, y = a.y + s * f * a.L; if (b.c4.some((p, i) => { const q = b.c4[(i + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]), t = ((x - p[0]) * (q[0] - p[0]) + (y - p[1]) * (q[1] - p[1])) / l; return t > 0 && t < l && Math.abs((x - p[0]) * (q[1] - p[1]) - (y - p[1]) * (q[0] - p[0])) / l < 5; })) k++; } return k >= 2; }));
  const par = lines.map((_, i) => i), root = i => par[i] === i ? i : (par[i] = root(par[i]));
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j]; if (angDiff(a.th, b.th) > .1) continue; const c = Math.cos(a.th), s = Math.sin(a.th), dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dy * c - dx * s) < Math.max(30 / res, 8) && Math.abs(dx * c + dy * s) < .4 * (a.L + b.L)) par[root(j)] = root(i);
  }
  const grp = {}; lines.forEach((l, i) => (grp[root(i)] = grp[root(i)] || []).push(l));
  const ends = a => { const c = Math.cos(a.th) * a.L / 2, s = Math.sin(a.th) * a.L / 2; return [[a.x - c, a.y - s], [a.x + c, a.y + s]]; };
  for (const g of Object.values(grp)) {
    const a = g.reduce((p, q) => q.L * q.sn > p.L * p.sn ? q : p);
    if (g.length >= 6) { add({ type: 'series', sign: 0, x: a.x, y: a.y, multi: g.map(ends), count: g.length, size: a.L * res, relief: a.amp }, [[.3, .8]], [['-', `${g.length} parallel lines: usually ploughing, drainage or forestry, sometimes old ridge-and-furrow`]]); continue; }
    for (const l of g) add({ type: l.g > 0 ? 'bank' : 'ditch', sign: l.g, x: l.x, y: l.y, line: ends(l), size: l.L * res, relief: l.amp },
      [[.25, sat(l.L * res, 60, 300)], [.15, sat(l.fill, .5, .95)], [.25, sat(l.sn, 1.6, 4)]],
      [['+', `Straight for ${Math.round(l.L * res)} m`], [l.sn > 2.5 ? '+' : '-', `${l.sn.toFixed(1)}× stronger than nearby texture`], ['-', 'Lines are often modern tracks, drains or field edges']]);
  }
  const pts2 = f => f.edge || f.poly || (f.path || f.line || []), segD = (x, y, P, closed) => { let m = 1e9; for (let i = 0; i < P.length - (closed ? 0 : 1); i++) { const a = P[i], b = P[(i + 1) % P.length], vx = b[0] - a[0], vy = b[1] - a[1], t = clamp(((x - a[0]) * vx + (y - a[1]) * vy) / (vx * vx + vy * vy || 1), 0, 1); m = Math.min(m, Math.hypot(x - a[0] - t * vx, y - a[1] - t * vy)); } return m; };
  const big = found.filter(f => /ring|rect|outline/.test(f.type) && f.score >= 54);
  curves.sort((a, b) => b.L * b.sn - a.L * a.sn);
  for (const c of curves.slice(0, 160)) {
    const near2 = (P, closed, t) => c.p.filter(q => segD(q[0], q[1], P, closed) < t).length / c.p.length;
    if (big.some(f => near2(pts2(f), true, Math.max(4, .035 * f.size / res)) > .5)) continue; // already drawn as that enclosure
    // does it keep a steady distance from an enclosure? then it is probably an outer work
    let round = null; for (const f of big) { if (f.type === 'ring' && f.size < 40) continue; const E = pts2(f), D = c.p.map(q => segD(q[0], q[1], E, true)), m = D.reduce((p, q) => p + q, 0) / D.length, sd = Math.sqrt(D.reduce((p, q) => p + (q - m) ** 2, 0) / D.length); if (m < .4 * f.size / res && sd < .45 * m && c.L > .35 * f.size / res && !inside(c.x, c.y, E)) round = f; }
    const straight = c.chord > .985 * c.L, L = c.L * res;
    const twin = found.filter(f => f.line && f.sign === c.g && [0, .25, .5, .75, 1].filter(t => segD(f.line[0][0] + t * (f.line[1][0] - f.line[0][0]), f.line[0][1] + t * (f.line[1][1] - f.line[0][1]), c.p) < 5).length >= 4);
    if (straight && twin.length) continue; for (const f of twin) found.splice(found.indexOf(f), 1);
    add({ type: c.g > 0 ? 'bank' : 'ditch', curved: !straight, outer: !!round, sign: c.g, x: c.x, y: c.y, path: c.p, size: L, relief: c.amp },
      [[.2, sat(L, 70, 400)], [.25, sat(c.sn, 2.2, 4.5)], [.15, 1 - sat(c.wig, .12, .4)], [.25, round ? 1 : 0]],
      [['+', `Continuous for ${Math.round(L)} m`], [c.sn > 3.2 ? '+' : '-', `${c.sn.toFixed(1)}× stronger than the usual texture`], ...(round ? [['+', 'Runs alongside an enclosure: possibly an outer ditch or bank']] : [['-', 'Curves are often streams, terraces, roads or drains']])]);
  }
  for (const a of pairKeep.slice(0, 60)) {
    const host = big.filter(f => along(a.ditch, [...pts2(f), pts2(f)[0]], Math.max(5, .05 * f.size / res)) > .55 || along(a.bank, [...pts2(f), pts2(f)[0]], Math.max(5, .05 * f.size / res)) > .55);
    if (found.some(o => /mound|hollow|ring/.test(o.type) && o.score >= 60 && a.len < 5 * o.r && along([[o.x, o.y]], [...a.bank, ...a.ditch.slice().reverse()], 1.6 * o.r) > 0)) continue; // only the edge of a clear mound or ring
    if (host.length && !a.spur) continue; // a side of an enclosure already found
    for (const f of host) if (f.size > 1.3 * a.len * res && !f.onSpur) { f.onSpur = true; f.score = Math.max(0, f.score - 22); f.why.push(['-', 'Much of this outline is the natural edge of high ground, closed off by the bank and ditch']); }
    const L = a.len * res, low = Math.min(a.bH, a.dH), f = { type: 'bank', pair: true, spur: a.spur, sign: 1, x: a.x, y: a.y, path: a.bank, path2: a.ditch, size: L, relief: a.bH + a.dH };
    add(f, [[.2, sat(a.hold, .65, .95)], [.2, sat(low, .1, .4)], [.15, sat(a.steady, .8, 2.5)], [.1, sat(L, 30, 90)], [.1, sat(a.straight, .8, .97)], [.25, a.spur ? 1 : a.half ? .35 : 0], [.05, L < 450 ? 1 : 0]],
      [['+', `Bank ${a.bH.toFixed(1)} m high with a ditch ${a.dH.toFixed(1)} m deep running beside it for ${Math.round(L)} m`], [a.hold > .85 ? '+' : '-', `Both visible along ${covWord(a.hold)} of that length`], ...(a.spur ? [['+', 'Cuts across high ground that falls away at both ends, like a promontory defence']] : []), ['-', L > 450 ? 'This long, a road or canal is more likely' : 'Road cuttings and field edges can look alike']]);
    if (f.score < 54) continue; // clear pair: the single lines it is made of are no longer listed separately
    for (const o of [...found]) if (o !== f && !o.pair && (o.line || o.path) && o.size < 1.6 * L) { const P = o.path || [0, .25, .5, .75, 1].map(t => [o.line[0][0] + t * (o.line[1][0] - o.line[0][0]), o.line[0][1] + t * (o.line[1][1] - o.line[0][1])]), t = Math.max(4, 1.2 * a.g); if (Math.max(along(P, a.bank, t), along(P, a.ditch, t)) > .5) found.splice(found.indexOf(o), 1); }
    for (const o of [...found]) if (/mound|hollow/.test(o.type) && o.score < f.score && o.score < 68 && o.size < L && along([[o.x, o.y]], a.bank, Math.max(3, a.g)) + along([[o.x, o.y]], a.ditch, Math.max(3, a.g)) > 0) found.splice(found.indexOf(o), 1);
  }
  // bumps and dips that are only pieces of a well-traced curve
  const cv = found.filter(f => f.path && f.score >= 54);
  for (const f of [...found]) if (/mound|hollow/.test(f.type) && cv.some(c => c.size / res > 6 * f.r && segD(f.x, f.y, c.path) < Math.max(3, .8 * f.r))) found.splice(found.indexOf(f), 1);
  if (res > 3) for (const f of found) if (/mound|hollow/.test(f.type)) { f.score = Math.round(f.score * .78); f.why.push(['-', 'Pixels are too coarse to judge its true shape']); }
  for (const f of found) f.stars = f.score >= 82 ? 5 : f.score >= 68 ? 4 : f.score >= 54 ? 3 : f.score >= 40 ? 2 : 1;
  found.sort((a, b) => b.score - a.score);
  return { found: found.slice(0, 250), LR, Zs, total: found.length };
}

// How many pixels wide the finest real detail is. Data enlarged from a coarser grid is smooth between its original points.
function detailOf(dem, W, H, err) {
  const nv = 1.5 * (err || 0) ** 2 / 3; let d = 1; // nv: roughness expected from height rounding alone
  for (let k = 1; k <= 8 && k * 16 < W; k *= 2) {
    const v = []; let s = 0; for (let y = k; y < H - k; y += 5) for (let x = k; x < W - k; x += 3) { const i = y * W + x, a = Math.abs(dem[i] - (dem[i - k] + dem[i + k]) / 2); v.push(a); s += a * a; }
    v.sort((p, q) => p - q); const ms = s / v.length, sig = Math.max(ms - nv, 0), med = Math.max(v[v.length >> 1] ** 2 - .45 * nv, 0);
    if (nv && sig < 2 * nv) continue; // too close to the rounding to tell
    if (sig < 1e-8 || Math.sqrt(med / sig) < .36) d = 2 * k; else break;
  }
  return d;
}

function renderLayers(Zs, LR, W, H, res) {
  const N = W * H, out = {}, mk = () => new Uint8ClampedArray(N * 4);
  // relief: four light directions averaged, plus fine texture from local relief
  const ab = []; for (let i = 0; i < N; i += 13) ab.push(Math.abs(LR[i])); ab.sort((a, b) => a - b); const hi = Math.max(ab[Math.floor(ab.length * .97)], .05);
  const rel = mk(), lrm = mk(), slp = mk(), sky = mk(), L = [315, 0, 45, 270].map(a => a * Math.PI / 180), wt = [.45, .2, .2, .15], ze = 3;
  const D = []; for (let a = 0; a < 12; a++) { const t = a / 12 * 2 * Math.PI, q = []; for (const r of [1, 2, 3, 5, 8, 12]) q.push([Math.round(Math.cos(t) * r), Math.round(Math.sin(t) * r)]); D.push(q.map(p => [p[0], p[1], Math.hypot(p[0], p[1]) * res])); }
  const sv = new Float32Array(N).fill(1);
  for (let y = 12; y < H - 12; y++) for (let x = 12; x < W - 12; x++) { const i = y * W + x, z = Zs[i]; let s = 0; for (const q of D) { let m = 0; for (const p of q) { const t = (Zs[i + p[1] * W + p[0]] - z) / p[2]; if (t > m) m = t; } s += m / Math.sqrt(1 + m * m); } sv[i] = 1 - s / 12; }
  const ss = []; for (let i = 0; i < N; i += 13) ss.push(sv[i]); ss.sort((a, b) => a - b); const s0 = ss[Math.floor(ss.length * .02)], s1 = Math.max(ss[Math.floor(ss.length * .98)], s0 + .01);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, o = i * 4, xl = x ? i - 1 : i, xr = x < W - 1 ? i + 1 : i, yu = y ? i - W : i, yd = y < H - 1 ? i + W : i;
    const sx = (Zs[xr] - Zs[xl]) / (2 * res), sy = (Zs[yd] - Zs[yu]) / (2 * res), gx = .3 * sx + .9 * (LR[xr] - LR[xl]) / (2 * res), gy = .3 * sy + .9 * (LR[yd] - LR[yu]) / (2 * res), n = 1 / Math.sqrt(1 + ze * ze * (gx * gx + gy * gy)); let v = 0;
    for (let k = 0; k < 4; k++) v += wt[k] * Math.max(0, n * (.707 + .707 * ze * (-gx * Math.sin(L[k]) + gy * Math.cos(L[k]))));
    const t = Math.max(-1, Math.min(1, LR[i] / hi)), g = 255 * Math.max(0, Math.min(1, .5 + (v - .707) * 1.1 + t * .1));
    rel[o] = g; rel[o + 1] = g; rel[o + 2] = g * .98; rel[o + 3] = 255;
    const a = Math.abs(t) ** .8, c = t > 0 ? [196, 84, 20] : [24, 92, 160]; for (let k = 0; k < 3; k++) lrm[o + k] = 244 + (c[k] - 244) * a; lrm[o + 3] = 255;
    const s = 255 * (1 - Math.min(1, Math.hypot(sx, sy) / .7)) ; slp[o] = slp[o + 1] = slp[o + 2] = s; slp[o + 3] = 255;
    const w = 255 * Math.max(0, Math.min(1, (sv[i] - s0) / (s1 - s0))); sky[o] = sky[o + 1] = sky[o + 2] = w; sky[o + 3] = 255;
  }
  return { relief: rel, local: lrm, slope: slp, sky };
}
if (typeof module !== 'undefined') module.exports = { detailOf, detectAll, renderLayers };

self.onmessage = e => {
  const { dem, W, H, res, err } = e.data;
  try {
    const detail = detailOf(dem, W, H, err);
    const r = detectAll(dem, W, H, res, {}, m => self.postMessage({ step: m }));
    self.postMessage({ done: 1, detail, found: r.found, total: r.total, Zs: r.Zs }, [r.Zs.buffer]);
  } catch (x) { self.postMessage({ error: x.message }); }
};
