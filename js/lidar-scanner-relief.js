/* LiDAR Scanner — "Relief-scan" method.
 *
 * The detection of the standalone relief-scan app, run over a circle instead of
 * a square: the circle's bounding square is cut into blocks (so the pixel size
 * stays fine at large radii), each block is analysed on two elevation sources
 * (the app's LiDAR archive with Mapterhorn's finer tiles, and Esri TopoBathy
 * 3D), features found in both are merged, only those inside the circle are
 * kept, and they are checked against mapped buildings and recorded heritage
 * (js/vendor/site-filter.js). The detector itself runs in
 * js/lidar-scanner-relief-worker.js. UI lives in js/lidar-scanner.js. */
(function (root) {
    'use strict';

    var WORKER_URL = 'js/lidar-scanner-relief-worker.js?v=20261231-relief-scan';
    var SUPABASE = 'https://dacboefvooxgsngxkavx.supabase.co';
    var SUPABASE_KEY = 'sb_publishable_amKa8N585WyB41bXibtTKQ_GTx3B7a8';
    var FINE = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp', FINE_MAX = 17;
    var ESRI = 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/TopoBathy3D/ImageServer/tile/{z}/{y}/{x}';
    var C = 40075016.686, RAD = Math.PI / 180, K = 111320, PAD = 24;
    var APART = 100;              /* m: buildings and other records */
    var MAX_CHECKED = 800;        /* best shapes sent to the exclusion check */
    var MIN_STARS = 3;

    function mx(lon) { return (lon + 180) / 360; }
    function my(lat) { return .5 - Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) / (2 * Math.PI); }
    function ulon(x) { return x * 360 - 180; }
    function ulat(y) { return (2 * Math.atan(Math.exp((.5 - y) * 2 * Math.PI)) - Math.PI / 2) / RAD; }
    function distM(aLat, aLng, bLat, bLng) {
        return Math.hypot((bLng - aLng) * K * Math.cos((aLat + bLat) / 2 * RAD), (bLat - aLat) * K);
    }
    function tileUrl(t, z, x, y) { return t.replace('{z}', z).replace('{x}', x).replace('{y}', y); }
    function smallScreen() { return Math.min(root.innerWidth || 1000, root.innerHeight || 1000) < 600; }
    function cancelledError() { var e = new Error('Scan stopped'); e.cancelled = true; return e; }

    /* Blocks of the circle's bounding square that actually touch the circle. */
    function blocksFor(lat, lng, radiusM, blockM) {
        var side = 2 * radiusM, n = Math.max(1, Math.ceil(side / blockM - 1e-9));
        var half = radiusM / (C * Math.cos(lat * RAD)), cx = mx(lng), cy = my(lat), w = 2 * half / n, out = [];
        for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
            var x0 = cx - half + i * w, y0 = cy - half + j * w;
            var dx = Math.max(x0 - cx, 0, cx - x0 - w), dy = Math.max(y0 - cy, 0, cy - y0 - w);
            if (Math.hypot(dx, dy) <= half) out.push({ x0: x0, x1: x0 + w, y0: y0, y1: y0 + w, lat: lat, side: side / n });
        }
        return out;
    }

    /* ── elevation sources ─────────────────────────────────────────────── */
    async function terrarium(blob) {
        var b = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        var w = b.width, n = w * b.height, c = new OffscreenCanvas(w, b.height), g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(b, 0, 0);
        var d = g.getImageData(0, 0, w, b.height).data, o = new Float32Array(n);
        for (var i = 0, j = 0; i < n; i++, j += 4) o[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
        return { a: o, w: w };
    }
    function fillHoles(a, valid) {
        var s = 0, n = 0, i;
        for (i = 0; i < a.length; i++) if (valid[i]) { s += a[i]; n++; }
        if (!n) return null;
        for (i = 0; i < a.length; i++) if (!valid[i]) a[i] = s / n;
        return a;
    }

    async function openSources(signal) {
        var lidar = root.DetectLabLidar, hdr = null, archiveError = '';
        if (lidar && lidar.isConfigured()) {
            try { hdr = await lidar.header(); } catch (e) { archiveError = (e && e.message) || String(e); }
        }
        var file = {
            id: 'file', short: hdr ? 'LiDAR' : 'Mapterhorn', TS: 512, node: false, off: .5, err: 0,
            min: hdr ? hdr.minZoom : 0, max: FINE_MAX, cache: new Map(), lost: '',
            raw: async function (z, x, y) {
                if (hdr && z <= hdr.maxZoom) {
                    if (z < hdr.minZoom) return null;
                    var t = await lidar.decodeTile(z, x, y, signal);
                    if (!t) return null;
                    var a = t.valid ? fillHoles(t.data, t.valid) : t.data;
                    return a ? { a: a, w: t.width } : null;
                }
                var r;
                try { r = await fetch(tileUrl(FINE, z, x, y), { signal: signal }); } catch (e) { if (signal.aborted) throw cancelledError(); this.lost = 'fine'; return null; }
                if (r.status === 404 || r.status === 204) return null;
                if (!r.ok) { this.lost = 'fine'; return null; }
                return terrarium(await r.blob());
            }
        };
        var esri = {
            id: 'esri', short: 'Esri', TS: 256, node: true, off: 0, err: .1, min: 0, max: 18, cache: new Map(), lost: '',
            raw: async function (z, x, y) {
                if (!root.Lerc || typeof root.Lerc.decode !== 'function') throw new Error('The LERC decoder is not loaded.');
                var r;
                try { r = await fetch(tileUrl(ESRI, z, x, y), { signal: signal }); } catch (e) { if (signal.aborted) throw cancelledError(); throw new Error("Esri's elevation service couldn't be reached."); }
                if (r.status === 404 || r.status === 204) return null;
                if (!r.ok) throw new Error("Esri's elevation service refused the request (" + r.status + ').');
                var b = await r.arrayBuffer(), h = String.fromCharCode.apply(null, new Uint8Array(b, 0, Math.min(4, b.byteLength)));
                if (h !== 'Lerc' && h !== 'CntZ') return null;
                var d = root.Lerc.decode(b), px = d.pixels && d.pixels[0];
                if (!px) return null;
                var p = Float32Array.from(px), mask = d.maskData || d.mask;
                if (mask && !fillHoles(p, mask)) return null;
                return { a: p, w: d.width };
            }
        };
        return { list: [file, esri], archiveError: archiveError };
    }

    /* quarter of the parent tile, enlarged x2 */
    function resample(s, p, cx, cy) {
        var w = p.w, S = s.TS + (s.node ? 1 : 0), h = s.TS / 2, o = new Float32Array(S * S);
        function at(c, i) { return Math.min(Math.max(c * h + (s.node ? i / 2 : (i + .5) / 2 - .5), 0), w - 1.001); }
        for (var y = 0; y < S; y++) for (var x = 0; x < S; x++) {
            var u = at(cx, x), v = at(cy, y), a = u | 0, b = v | 0, f = u - a, g = v - b, i = b * w + a;
            o[y * S + x] = (p.a[i] * (1 - f) + p.a[i + 1] * f) * (1 - g) + (p.a[i + w] * (1 - f) + p.a[i + w + 1] * f) * g;
        }
        return { a: o, w: S };
    }
    /* Missing detail is filled from the parent; nz = zoom the data really came from. */
    function tile(s, z, x, y) {
        var c = s.cache, k = z + '/' + x + '/' + y;
        if (c.has(k)) { var v = c.get(k); c.delete(k); c.set(k, v); return v; }
        var p = (async function () {
            var t = z <= s.max ? await s.raw(z, x, y) : null;
            if (t) return { a: t.a, w: t.w, nz: z };
            var S = s.TS + (s.node ? 1 : 0);
            if (z <= s.min) return { a: new Float32Array(S * S), w: S, nz: -1 };
            var q = await tile(s, z - 1, x >> 1, y >> 1), r = resample(s, q, x & 1, y & 1);
            r.nz = q.nz;
            return r;
        })();
        c.set(k, p);
        p.catch(function () { c.delete(k); });
        while (c.size > (s.TS === 256 ? 260 : 80)) c.delete(c.keys().next().value);
        return p;
    }

    function ground(s, z, lat) { return C * Math.cos(lat * RAD) / (s.TS * Math.pow(2, z)); }
    async function pool(items, n, fn) {
        var i = 0;
        await Promise.all(Array.from({ length: n }, async function () { while (i < items.length) await fn(items[i++]); }));
    }

    function detect(job, data, say) {
        return new Promise(function (resolve, reject) {
            if (job.signal.aborted) return reject(cancelledError());
            if (!job.worker) job.worker = new Worker(WORKER_URL);
            var w = job.worker;
            function onAbort() { drop(); reject(cancelledError()); }
            function drop() { w.terminate(); job.worker = null; }
            function done() { job.signal.removeEventListener('abort', onAbort); }
            job.signal.addEventListener('abort', onAbort, { once: true });
            w.onmessage = function (e) {
                if (e.data.step) return say(e.data.step.charAt(0).toLowerCase() + e.data.step.slice(1));
                done();
                if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data);
            };
            w.onerror = function (e) { done(); drop(); reject(new Error(e.message || 'The detector stopped unexpectedly.')); };
            w.postMessage(data, [data.dem.buffer]);
        });
    }

    /* One block of one source. */
    async function analyse(job, s, b, say) {
        var cap = smallScreen() ? 1150 : 1500, z = s.max;
        while (z > s.min && b.side / ground(s, z, b.lat) > cap) z--;
        var best = -1, probes = [[.5, .5], [.2, .2], [.8, .8], [.2, .8], [.8, .2]];
        for (var i = 0; i < probes.length; i++) {
            var N0 = Math.pow(2, z), t = await tile(s, z, Math.floor((b.x0 + probes[i][0] * (b.x1 - b.x0)) * N0), Math.floor((b.y0 + probes[i][1] * (b.y1 - b.y0)) * N0));
            best = Math.max(best, t.nz);
        }
        if (best < 0) return null;
        z = best;
        var T = s.TS, n = T * Math.pow(2, z), res = ground(s, z, b.lat), px = (b.x1 - b.x0) * n;
        var pad = Math.ceil(Math.max(PAD, (120 - px) / 2)), X0 = Math.round(b.x0 * n) - pad, Y0 = Math.round(b.y0 * n) - pad;
        var W = Math.round(px) + 2 * pad, H = W, dem = new Float32Array(W * H), todo = [], N = Math.pow(2, z);
        for (var ty = Math.floor(Y0 / T); ty * T < Y0 + H; ty++) for (var tx = Math.floor(X0 / T); tx * T < X0 + W; tx++) todo.push([tx, ty]);
        var got = 0, native = 0;
        await pool(todo, 8, async function (p) {
            if (job.signal.aborted) throw cancelledError();
            var tx = p[0], ty = p[1], t = await tile(s, z, ((tx % N) + N) % N, Math.min(Math.max(ty, 0), N - 1));
            if (t.nz === z) native++;
            say('tiles ' + (++got) + '/' + todo.length);
            for (var y = Math.max(0, ty * T - Y0); y < Math.min(H, (ty + 1) * T - Y0); y++) {
                var a = Math.max(0, tx * T - X0), e = Math.min(W, (tx + 1) * T - X0), so = (y + Y0 - ty * T) * t.w + a + X0 - tx * T;
                dem.set(t.a.subarray(so, so + e - a), y * W + a);
            }
        });
        var lo = Infinity, hi = -Infinity;
        for (var k = 0; k < dem.length; k++) { if (dem[k] < lo) lo = dem[k]; if (dem[k] > hi) hi = dem[k]; }
        if (hi - lo < .01) return null;                       /* sea / no coverage */
        if (lo < -12000 || hi > 9000) throw new Error('The heights look wrong.');
        var r = await detect(job, { dem: dem, W: W, H: H, res: res, err: s.err }, say);
        var S = {
            id: s.id, W: W, H: H, res: res, Zs: r.Zs, detail: r.detail, share: native / todo.length,
            ll: function (x, y) { return [ulon((X0 + x + s.off) / n), ulat((Y0 + y + s.off) / n)]; }
        };
        S.found = r.found
            .filter(function (f) { return f.stars >= 2 && f.x >= pad && f.y >= pad && f.x <= W - pad && f.y <= H - pad; })
            .map(function (f) { var p = S.ll(f.x, f.y); return Object.assign({}, f, { lon: p[0], lat: p[1], S: S }); });
        return S;
    }

    /* ── same feature in both sources ──────────────────────────────────── */
    function group(f) { return /ring|rect|outline/.test(f.type) ? 'enc' : /bank|ditch/.test(f.type) ? 'line' : f.type; }
    function same(a, b) {
        if (group(a) !== group(b)) return false;
        var A = a.S, B = b.S, dx = (b.lon - a.lon) * K * Math.cos(a.lat * RAD), dy = (a.lat - b.lat) * K, d = Math.hypot(dx, dy), slack = 1.5 * Math.max(A.res, B.res) + 3;
        if (d > a.size + b.size + 200) return false;
        if (a.path || b.path) { /* curves: most of the shorter one must run along the other */
            var P = function (f) { return (f.path || f.line).map(function (q) { return f.S.ll(q[0], q[1]); }).map(function (q) { return [(q[0] - a.lon) * K * Math.cos(a.lat * RAD), (q[1] - a.lat) * K]; }); };
            var seg = function (p, L) {
                var m = 1e9;
                for (var i = 1; i < L.length; i++) {
                    var u = L[i - 1], v = L[i], x = v[0] - u[0], y = v[1] - u[1], t = Math.min(1, Math.max(0, ((p[0] - u[0]) * x + (p[1] - u[1]) * y) / (x * x + y * y || 1)));
                    m = Math.min(m, Math.hypot(p[0] - u[0] - t * x, p[1] - u[1] - t * y));
                }
                return m;
            };
            var p = P(a), q = P(b), tmp;
            if (a.size > b.size) { tmp = p; p = q; q = tmp; }
            return a.sign === b.sign && p.filter(function (z) { return seg(z, q) < slack + 4; }).length > .6 * p.length;
        }
        if (group(a) === 'line') {
            var g = function (l) { return Math.atan2(l[1][1] - l[0][1], l[1][0] - l[0][0]); };
            var t = g(a.line), diff = Math.abs(t - g(b.line)) % Math.PI;
            diff = Math.min(diff, Math.PI - diff);
            return diff < .14 && Math.abs(dy * Math.cos(t) - dx * Math.sin(t)) < slack && d < .5 * (a.size + b.size);
        }
        return Math.max(a.size, b.size) / Math.min(a.size, b.size) < 1.7 && d < Math.max(.3 * Math.min(a.size, b.size), slack);
    }
    function merge(found) {
        var out = [], used = new Set();
        var all = found.slice().sort(function (p, q) { return q.score - p.score; });
        all.forEach(function (f) {
            if (used.has(f)) return;
            used.add(f);
            var m = Object.assign({}, f, { by: {} });
            m.by[f.S.id] = f;
            var best = null, bs = Infinity;
            all.forEach(function (g) {
                if (used.has(g) || g.S.id === f.S.id || !same(f, g)) return;
                var d = distM(f.lat, f.lon, g.lat, g.lon) + Math.abs(Math.log(g.size / f.size));
                if (d < bs) { bs = d; best = g; }
            });
            if (best) { used.add(best); m.by[best.S.id] = best; }
            m.where = m.by.file && m.by.esri ? 'both' : m.by.file ? 'file' : 'esri';
            out.push(m);
        });
        out.slice().forEach(function (m) {
            if (group(m) === 'enc' && m.where !== 'both' && out.some(function (o) {
                return o !== m && group(o) === 'enc' && !o.by[m.where] && o.score >= m.score + 12 && o.score >= 68 &&
                    distM(o.lat, o.lon, m.lat, m.lon) < .5 * Math.max(o.size, m.size) && m.size > .5 * o.size;
            })) out.splice(out.indexOf(m), 1);
        });
        out.sort(function (p, q) { return q.stars - p.stars || (q.where === 'both') - (p.where === 'both') || q.score - p.score; });
        return out;
    }

    /* ── presentation data ─────────────────────────────────────────────── */
    var NAMES = {
        ring: [['Raised ring', 'Inel în relief'], ['Ring ditch', 'Șanț circular']],
        rect: [['Banked enclosure', 'Incintă cu val'], ['Ditched enclosure', 'Incintă cu șanț']],
        outline: [['Banked enclosure, irregular', 'Incintă neregulată cu val'], ['Ditched enclosure, irregular', 'Incintă neregulată cu șanț']],
        mound: [['Mound', 'Movilă'], ['Mound', 'Movilă']],
        hollow: [['Hollow', 'Adâncitură'], ['Hollow', 'Adâncitură']],
        bank: [['Straight bank', 'Val drept'], ['Straight bank', 'Val drept']],
        ditch: [['Straight ditch', 'Șanț drept'], ['Straight ditch', 'Șanț drept']],
        series: [['Parallel lines', 'Linii paralele'], ['Parallel lines', 'Linii paralele']]
    };
    function name(f) {
        var n = f.pair ? (f.spur ? ['Bank and ditch across high ground', 'Val și șanț peste un pinten'] : ['Bank with ditch', 'Val cu șanț']) :
            f.curved ? (f.outer ? (f.sign < 0 ? ['Outer ditch', 'Șanț exterior'] : ['Outer bank', 'Val exterior']) : f.sign < 0 ? ['Curved ditch', 'Șanț curb'] : ['Curved bank', 'Val curb']) :
            f.mound ? ['Mound inside a ring', 'Movilă într-un inel'] : NAMES[f.type][f.sign < 0 ? 1 : 0];
        return n[0] + ' / ' + n[1];
    }
    function sizeText(f) {
        return /rect|outline/.test(f.type) ? Math.round(f.size) + ' × ' + Math.round(f.size2) + ' m' :
            /bank|ditch|series/.test(f.type) ? Math.round(f.size) + ' m long' : Math.round(f.size) + ' m across';
    }
    /* Outlines as [lon, lat] line strings. */
    function geomOf(f) {
        var p = function (q) { return f.S.ll(q[0], q[1]); };
        if (f.poly) return [f.poly.concat([f.poly[0]]).map(p)];
        if (f.path2) return [f.path.map(p), f.path2.map(p)];
        if (f.path) return [f.path.map(p)];
        if (f.line) return [f.line.map(p)];
        if (f.multi) return f.multi.map(function (l) { return l.map(p); });
        if (f.edge) return [f.edge.concat([f.edge[0]]).map(p)];
        var o = [];
        for (var i = 0; i <= 48; i++) { var a = i / 48 * 2 * Math.PI; o.push(p([f.x + f.r * Math.cos(a), f.y + f.r * Math.sin(a)])); }
        return [o];
    }
    /* Cross-section through the shape, slope removed. */
    function profile(f) {
        var S = f.S, W = S.W, H = S.H, Zs = S.Zs, res = S.res;
        var half = f.r ? f.r * 1.8 : f.poly || f.type === 'outline' ? f.size / res * .8 : f.pair ? Math.max(38 / res, 12) : Math.max(20 / res, 10);
        var a = 0, mid = f.path && f.path.length >> 1;
        var l = f.path ? [f.path[Math.max(0, mid - 1)], f.path[Math.min(f.path.length - 1, mid + 1)]] : f.line || (f.multi && f.multi[0]);
        if (l) a = Math.atan2(l[1][1] - l[0][1], l[1][0] - l[0][0]) + Math.PI / 2;
        else if (f.poly) a = Math.atan2(f.poly[1][1] - f.poly[0][1], f.poly[1][0] - f.poly[0][0]);
        var P = [];
        for (var i = 0; i <= 120; i++) {
            var t = (i / 60 - 1) * half, x = Math.round(f.x + t * Math.cos(a)), y = Math.round(f.y + t * Math.sin(a));
            if (x >= 0 && y >= 0 && x < W && y < H) P.push([t * res, Zs[y * W + x]]);
        }
        if (P.length < 5) return '';
        var z0 = P[0][1], z1 = P[P.length - 1][1], n = P.length - 1;
        var q = P.map(function (p, i) { return [p[0], p[1] - z0 - (z1 - z0) * i / n]; });
        var lo = Math.min.apply(null, q.map(function (p) { return p[1]; })), hi = Math.max.apply(null, q.map(function (p) { return p[1]; }));
        var rg = Math.max(hi - lo, .1), w = q[n][0] - q[0][0];
        var d = q.map(function (p, i) { return (i ? 'L' : 'M') + ((p[0] - q[0][0]) / w * 296).toFixed(1) + ' ' + (62 - (p[1] - lo) / rg * 52).toFixed(1); }).join('');
        return '<svg viewBox="0 0 296 82" width="100%" role="img" aria-label="Cross-section, ' + rg.toFixed(1) + ' metres of relief over ' + Math.round(w) + ' metres">' +
            '<path d="' + d + 'L296 66L0 66Z" fill="rgba(140,255,102,.13)"/><path d="' + d + '" fill="none" stroke="#8cff66" stroke-width="1.6"/>' +
            '<text x="0" y="79" font-size="11" fill="rgba(245,240,235,.6)">Section / Secțiune ' + Math.round(w) + ' m · ' + rg.toFixed(1) + ' m</text></svg>';
    }

    /* ── keep away from buildings and recorded heritage ────────────────── */
    var guard = null;
    function siteFilter() {
        if (!guard && root.SiteFilter && root.pmtiles) {
            guard = root.SiteFilter.create({ PMTiles: root.pmtiles.PMTiles, supabase: SUPABASE, key: SUPABASE_KEY });
        }
        return guard;
    }
    /* Sets result.near[i] and result.failed. Safe to call again after a failure. */
    async function check(result, say) {
        var g = siteFilter();
        if (!g) {
            result.near = result.candidates.map(function () { return []; });
            result.failed = [{ name: 'buildings and heritage records', why: 'the filter is not loaded' }];
            return result;
        }
        var shapes = result.candidates.map(function (m) {
            return { versions: Object.keys(m.by).map(function (id) { var f = m.by[id]; return { area: !(f.path || f.line || f.multi), lines: f.lines }; }) };
        });
        var r = await g.check(shapes, APART, function (n, all) { say('Checking buildings and heritage / Verificare clădiri și patrimoniu ' + n + '/' + all); });
        result.near = r.near;
        result.failed = r.failed;
        return result;
    }

    /* ── the scan ──────────────────────────────────────────────────────── */
    /**
     * @param {{lat:number,lng:number,radiusM:number,signal:AbortSignal,say:function(string)}} opts
     * @returns candidates (rated 3 stars or more, inside the circle) plus their exclusion check
     */
    async function scan(opts) {
        var say = opts.say || function () {}, signal = opts.signal || new AbortController().signal;
        var job = { signal: signal, worker: null };
        try {
            var opened = await openSources(signal);
            var blocks = blocksFor(opts.lat, opts.lng, opts.radiusM, smallScreen() ? 7500 : 10000);
            var found = [], stats = {};
            opened.list.forEach(function (s) { stats[s.id] = { short: s.short, ok: 0, failed: 0, why: '', res: 0, detail: 1 }; });
            for (var b = 0; b < blocks.length; b++) {
                for (var k = 0; k < opened.list.length; k++) {
                    var s = opened.list[k], st = stats[s.id];
                    if (signal.aborted) throw cancelledError();
                    var prefix = 'Relief-scan ' + (b + 1) + '/' + blocks.length + ' · ' + s.short + ': ';
                    try {
                        var S = await analyse(job, s, blocks[b], function (m) { say(prefix + m); });
                        if (!S) continue;
                        st.ok++;
                        st.res = Math.max(st.res, S.res);
                        st.detail = Math.max(st.detail, S.detail || 1);
                        S.found.forEach(function (f) {
                            if (distM(opts.lat, opts.lng, f.lat, f.lon) > opts.radiusM) return;
                            f.lines = geomOf(f);
                            f.profile = profile(f);
                            found.push(f);
                        });
                        S.Zs = null;                          /* heights are no longer needed */
                        S.found = null;
                    } catch (e) {
                        if (signal.aborted || (e && e.cancelled)) throw cancelledError();
                        st.failed++;
                        st.why = (e && e.message) || String(e);
                    }
                }
            }
            var done = Object.keys(stats).filter(function (id) { return stats[id].ok; });
            var failures = Object.keys(stats).filter(function (id) { return stats[id].failed; });
            if (!done.length && failures.length) {
                throw new Error(failures.map(function (id) { return stats[id].short + ': ' + stats[id].why; }).join(' · '));
            }
            say('Merging the two sources / Se unesc cele două surse…');
            var all = merge(found).filter(function (m) { return m.stars >= MIN_STARS; });
            var result = { candidates: all.slice(0, MAX_CHECKED), trimmed: Math.max(0, all.length - MAX_CHECKED), stats: stats, notes: [], near: [], failed: [] };
            done.forEach(function (id) {
                var x = stats[id];
                result.notes.push(x.short + ': ' + x.res.toFixed(1) + ' m/pixel' + (x.detail > 1 ? ' (real detail ~' + (x.detail * x.res).toFixed(1) + ' m)' : ''));
            });
            failures.forEach(function (id) { result.notes.push(stats[id].short + ' failed in ' + stats[id].failed + ' block(s): ' + stats[id].why); });
            if (opened.archiveError) result.notes.push('LiDAR archive unavailable: ' + opened.archiveError);
            if (result.trimmed) result.notes.push('Only the best ' + MAX_CHECKED + ' shapes are listed; use a smaller radius for the rest.');
            await check(result, say);
            if (signal.aborted) throw cancelledError();
            return result;
        } finally {
            if (job.worker) job.worker.terminate();
        }
    }

    var api = {
        APART: APART,
        scan: scan,
        check: check,
        blocksFor: blocksFor,
        merge: merge,
        same: same,
        name: name,
        sizeText: sizeText,
        geomOf: geomOf
    };
    root.DetectLabReliefScan = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
