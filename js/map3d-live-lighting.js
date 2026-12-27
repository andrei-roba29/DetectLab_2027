/* ============================================================================
 * map3d-live-lighting.js — live GL lighting effects on the 3D terrain map
 * ----------------------------------------------------------------------------
 * Matcap, Phong and terrain shadows as MapLibre custom layers that read the
 * DEM tiles themselves and shade them per fragment:
 *
 *   • a parameter change is a uniform write and one repaint — no tile is
 *     re-requested, re-rendered or re-uploaded, and no layer is re-ordered;
 *   • a camera move never touches the layer list. MapLibre drapes the layers
 *     into its terrain tiles through renderToTerrainTile() and redraws them
 *     when terrainTileRevision changes (which, for the view-dependent terms,
 *     is whenever bearing or pitch moved);
 *   • a layer exists only while its effect is on: it is mounted when the
 *     effect is switched on and removed when it is switched off, and a
 *     renderer that is not supported here (the shadow's shader refused by the
 *     GPU, a map without createTileMesh) is reported so the tiles renderer
 *     draws that effect instead — as the reference's wrappers do.
 *
 * This is the mechanism of Iconem's terrain-viewer (MIT, see
 * js/vendor/terrain-viewer-LICENSE.txt), ported to plain script code:
 *   lib/live-dem-gl-layer.ts       → LiveDemGlLayer  (DEM textures, both draw paths)
 *   lib/matcap-live-gl-layer.ts    → MatcapLiveLayer
 *   lib/phong-live-gl-layer.ts     → PhongLiveLayer
 *   lib/shadow-live-gl-layer.ts    → ShadowLiveLayer
 *   lib/shadow-live-math.ts        → the mosaic layouts and the ray-march shader
 *   lib/normal-derived-protocol.ts → DEM tile fetch / decode / neighbour stitching
 *
 * Exposes window.DetectLabLiveLighting:
 *   .create(maplibre, map, { dem, imagesBase, maxTextures, maxTiles, farField,
 *                             decodedBytes, onUnsupported(name, reason),
 *                             onChange(mounted) }) →
 *       { ids(), layers, apply(snapshot), hide(), dispose(), stats(),
 *         fallback(), mounted() }
 * ========================================================================== */
(function (root) {
    'use strict';
    if (!root) return;

    /* ── constants ─────────────────────────────────────────────────────── */
    var MAX_CACHED_TEXTURES = 96;
    var MAX_CHILD_DEPTH = 3;
    var MAX_FALLBACK_DEPTH = 8;
    var MESH_GRANULARITY = 64;
    /* The decoded tiles are bounded in BYTES, not in tiles: one 512 px tile
     * (the LiDAR archive) is 1 MB of Float32Array, so a bound of 400 tiles
     * was up to 400 MB of heap on a phone. */
    var DECODED_CACHE_BYTES = 64 * 1024 * 1024;
    var DECODED_CACHE_MIN = 2; /* a tile being asked for, and the one before it */
    var decodedBudget = DECODED_CACHE_BYTES;
    var RETRY_MS = 30000;
    var NODATA = -1e7;
    var EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137;
    var RAD_TO_DEG = 180 / Math.PI;

    function tileRowToLatRad(y, z) {
        var n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
        return Math.atan(Math.sinh(n));
    }
    function groundResolutionM(latDeg, zoom, tileSize) {
        return (EARTH_CIRCUMFERENCE_M * Math.cos(latDeg / RAD_TO_DEG)) / (tileSize * Math.pow(2, zoom));
    }
    function wrapX(x, z) {
        var s = Math.pow(2, z);
        return ((x % s) + s) % s;
    }
    function keyOf(t) {
        return t.z + '/' + t.x + '/' + t.y;
    }
    function num(value, fallback) {
        var n = Number(value);
        return isFinite(n) ? n : fallback;
    }
    function hexToRgb(hex) {
        var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
        if (!m) return [1, 1, 1];
        var n = parseInt(m[1], 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    function tileUrl(template, z, x, y) {
        return String(template).replace(/\{z\}/g, z).replace(/\{x\}/g, x).replace(/\{y\}/g, y);
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  DEM TILES — fetch, decode, stitch the neighbours
     * ═══════════════════════════════════════════════════════════════════════ */
    function makeCanvas(w, h) {
        if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
        var canvas = root.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        return canvas;
    }

    function decodeBitmap(blob) {
        if (typeof createImageBitmap === 'function') {
            return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(function () {
                return createImageBitmap(blob);
            });
        }
        return new Promise(function (resolve, reject) {
            var url = URL.createObjectURL(blob);
            var img = new Image();
            img.onload = function () {
                URL.revokeObjectURL(url);
                resolve(img);
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                reject(new Error('image decode failed'));
            };
            img.src = url;
        });
    }

    /** One upstream tile as elevations in metres (Terrarium or Mapbox Terrain-RGB). */
    function decodeTile(url, encoding, signal) {
        return fetch(url, { signal: signal, credentials: 'omit' })
            .then(function (res) {
                /* Sparse coverage (World hillshade past its overview) answers 404: no tile, not an error. */
                if (res.status === 404 || res.status === 204) return null;
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return res.blob();
            })
            .then(function (blob) {
                if (!blob) return null;
                return decodeBitmap(blob).then(function (bitmap) {
                    try {
                        var w = bitmap.width;
                        var h = bitmap.height;
                        var canvas = makeCanvas(w, h);
                        var ctx = canvas.getContext('2d', { willReadFrequently: true });
                        ctx.imageSmoothingEnabled = false;
                        ctx.drawImage(bitmap, 0, 0);
                        var px = ctx.getImageData(0, 0, w, h).data;
                        var elevations = new Float32Array(w * h);
                        var valid = null;
                        var terrarium = encoding !== 'mapbox';
                        for (var i = 0, j = 0; i < w * h; i++, j += 4) {
                            var r = px[j];
                            var g = px[j + 1];
                            var b = px[j + 2];
                            elevations[i] = terrarium
                                ? r * 256 + g + b / 256 - 32768
                                : -10000 + (r * 65536 + g * 256 + b) * 0.1;
                            if (px[j + 3] < 255) {
                                if (!valid) valid = new Uint8Array(w * h).fill(1);
                                valid[i] = 0;
                            }
                        }
                        return { data: elevations, width: w, height: h, valid: valid };
                    } finally {
                        if (bitmap.close) bitmap.close();
                    }
                });
            });
    }

    /* Decoded tiles are shared by every consumer (the padded grids of Matcap and
     * Phong, the mosaics of the shadows). A tile that is not there is remembered
     * for RETRY_MS, so a sparse pyramid is not asked for again on every frame.
     * What is held is bounded in bytes: the least recently used tiles go first,
     * and a tile a consumer already holds the promise of still resolves. */
    var decoded = new Map(); /* key → { promise, bytes }, least recently used first */
    var decodedBytes = 0;
    var missing = new Map();

    function bytesOf(tile) {
        return tile && tile.width ? tile.width * tile.height * (tile.valid ? 5 : 4) : 0;
    }
    function trimDecoded() {
        while (decoded.size > DECODED_CACHE_MIN && decodedBytes > decodedBudget) {
            var oldest = decoded.entries().next().value;
            if (!oldest) break;
            decoded.delete(oldest[0]);
            decodedBytes -= oldest[1].bytes;
        }
    }

    function fetchDecoded(dem, z, x, y, signal) {
        var url = tileUrl(dem.template, z, x, y);
        var encoding = dem.encoding;
        var key = encoding + '|' + url;
        var hit = decoded.get(key);
        if (hit) {
            decoded.delete(key);
            decoded.set(key, hit);
            return hit.promise;
        }
        var failedAt = missing.get(key);
        if (failedAt && Date.now() - failedAt < RETRY_MS) return Promise.resolve(null);
        missing.delete(key);
        /* A DEM that brings its own loader — the LiDAR archive, read through
         * the one shared PMTiles instance — answers with the same tile shape
         * (or null for a tile it does not have), without an HTTP request. */
        var request = typeof dem.load === 'function' ? dem.load(z, x, y, signal) : decodeTile(url, encoding, signal);
        var entry = { promise: null, bytes: 0 };
        entry.promise = request.then(
            function (tile) {
                if (!tile) {
                    if (decoded.get(key) === entry) decoded.delete(key);
                    missing.set(key, Date.now());
                    return tile;
                }
                if (decoded.get(key) === entry) {
                    entry.bytes = bytesOf(tile);
                    decodedBytes += entry.bytes;
                    trimDecoded();
                }
                return tile;
            },
            function (error) {
                if (decoded.get(key) === entry) decoded.delete(key);
                if (error && error.name === 'AbortError') throw error;
                missing.set(key, Date.now());
                return null;
            }
        );
        decoded.set(key, entry);
        trimDecoded();
        return entry.promise;
    }

    /** A tile whose side is a whole multiple of n, averaged down to n. */
    function fitTile(tile, n) {
        if (tile.width === n || tile.width !== tile.height || tile.width < n || tile.width % n !== 0) return tile;
        var k = tile.width / n;
        var data = new Float32Array(n * n);
        var valid = tile.valid ? new Uint8Array(n * n) : null;
        for (var j = 0; j < n; j++) {
            for (var i = 0; i < n; i++) {
                var sum = 0;
                var cnt = 0;
                for (var dj = 0; dj < k; dj++) {
                    var row = (j * k + dj) * tile.width + i * k;
                    for (var di = 0; di < k; di++) {
                        if (tile.valid && !tile.valid[row + di]) continue;
                        sum += tile.data[row + di];
                        cnt++;
                    }
                }
                data[j * n + i] = cnt ? sum / cnt : tile.data[j * k * tile.width + i * k];
                if (valid) valid[j * n + i] = cnt ? 1 : 0;
            }
        }
        return { data: data, width: n, height: n, valid: valid };
    }

    function meanValid(tile) {
        var sum = 0;
        var cnt = 0;
        for (var i = 0; i < tile.data.length; i++) {
            var v = tile.data[i];
            if ((!tile.valid || tile.valid[i]) && isFinite(v)) {
                sum += v;
                cnt++;
            }
        }
        return cnt ? sum / cnt : 0;
    }

    function fetchNeighbours(dem, z, x, y, rings, signal) {
        var world = Math.pow(2, z);
        var jobs = {};
        var waits = [];
        for (var tdy = -rings; tdy <= rings; tdy++) {
            var ty = y + tdy;
            if (ty < 0 || ty >= world) continue;
            for (var tdx = -rings; tdx <= rings; tdx++) {
                waits.push(
                    fetchDecoded(dem, z, wrapX(x + tdx, z), ty, signal).then(
                        (function (key) {
                            return function (tile) {
                                jobs[key] = tile;
                            };
                        })(tdx + ',' + tdy)
                    )
                );
            }
        }
        return Promise.all(waits).then(function () {
            return jobs;
        });
    }

    /** The tile and a `halo`-pixel border stitched from its real neighbours, so
     *  the Horn stencil never sees a seam. A missing neighbour stands in as the
     *  centre tile (edge clamp); a texel with no data takes the tile's mean. */
    function fetchPaddedGrid(dem, z, x, y, halo, signal) {
        var n = dem.tileSize;
        var rings = Math.max(1, Math.ceil(halo / n));
        return fetchNeighbours(dem, z, x, y, rings, signal).then(function (jobs) {
            var center = jobs['0,0'];
            if (!center) throw new Error('no DEM tile at ' + z + '/' + x + '/' + y);
            var fill = meanValid(fitTile(center, n));
            var stride = n + 2 * halo;
            var padded = new Float32Array(stride * stride);
            for (var pr = 0; pr < stride; pr++) {
                var globalRow = pr - halo;
                var tdy = Math.min(rings, Math.max(-rings, Math.floor(globalRow / n)));
                var srcRow = globalRow - tdy * n;
                for (var tdx = -rings; tdx <= rings; tdx++) {
                    var pc0 = Math.max(0, halo + tdx * n);
                    var pc1 = Math.min(stride, halo + (tdx + 1) * n);
                    if (pc1 <= pc0) continue;
                    var source = fitTile(jobs[tdx + ',' + tdy] || center, n);
                    var r = Math.min(Math.max(srcRow, 0), source.height - 1);
                    var base = r * source.width;
                    var maxC = source.width - 1;
                    var shift = halo + tdx * n;
                    for (var pc = pc0; pc < pc1; pc++) {
                        var c = pc - shift;
                        if (c < 0) c = 0;
                        else if (c > maxC) c = maxC;
                        var v = source.data[base + c];
                        padded[pr * stride + pc] = (source.valid && !source.valid[base + c]) || !isFinite(v) ? fill : v;
                    }
                }
            }
            return { padded: padded, stride: stride };
        });
    }

    /** One tile on its own, for the shadow mosaics: a fresh n×n array whose
     *  texels without data sit far below any ground (they neither cast nor receive). */
    function fetchTileGrid(dem, z, x, y, signal) {
        var n = dem.tileSize;
        return fetchDecoded(dem, z, wrapX(x, z), y, signal).then(function (tile) {
            if (!tile) return null;
            var src = fitTile(tile, n);
            var data = new Float32Array(n * n);
            var max = -Infinity;
            for (var i = 0; i < data.length; i++) {
                var v = src.data[i];
                if ((src.valid && !src.valid[i]) || !isFinite(v)) data[i] = NODATA;
                else {
                    data[i] = v;
                    if (v > max) max = v;
                }
            }
            return { data: data, max: max };
        });
    }

    /** An n×n grid stretched over 2^levels times its own extent (bilinear, the
     *  texels without data left out of the interpolation). */
    function resampleGrid(grid, n, levels) {
        var s = Math.pow(2, levels);
        var src = grid.data;
        var out = new Float32Array(n * n);
        var max = -Infinity;
        for (var j = 0; j < n; j++) {
            var fy = (j + 0.5) / s - 0.5;
            var y0 = Math.floor(fy);
            var ty = fy - y0;
            for (var i = 0; i < n; i++) {
                var fx = (i + 0.5) / s - 0.5;
                var x0 = Math.floor(fx);
                var tx = fx - x0;
                var sum = 0;
                var weight = 0;
                for (var dy = 0; dy < 2; dy++) {
                    var yy = Math.min(n - 1, Math.max(0, y0 + dy));
                    for (var dx = 0; dx < 2; dx++) {
                        var v = src[yy * n + Math.min(n - 1, Math.max(0, x0 + dx))];
                        if (v <= NODATA / 2) continue;
                        var w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
                        sum += v * w;
                        weight += w;
                    }
                }
                var value = weight > 0 ? sum / weight : NODATA;
                out[j * n + i] = value;
                if (value > max) max = value;
            }
        }
        return { data: out, max: max };
    }

    /** A tile for the shadow mosaics — or, when the provider does not serve it
     *  at that zoom (past the real coverage of the DEM, a hole in a sparse
     *  pyramid), the nearest ancestor it does serve, resampled to this tile's
     *  grid. Without it the mosaic slot stayed “no data” for ever and the
     *  shadows were not drawn at all. */
    function fetchTileGridDeep(dem, z, x, y, signal) {
        var minzoom = dem.minzoom || 0;
        var step = function (k) {
            if (k > MAX_FALLBACK_DEPTH || z - k < minzoom) return Promise.resolve(null);
            var s = Math.pow(2, k);
            var tz = z - k;
            var tx = Math.floor(x / s);
            var ty = Math.floor(y / s);
            if (isMissingTile(dem, tz, tx, ty)) return step(k + 1);
            return fetchTileGrid(dem, tz, tx, ty, signal).then(function (grid) {
                if (!grid) return step(k + 1);
                return k ? resampleGrid(grid, dem.tileSize, k) : grid;
            });
        };
        return step(0);
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  GL — programs, and leaving the context as MapLibre handed it over
     * ═══════════════════════════════════════════════════════════════════════ */
    function compileShader(gl, type, source, tag) {
        var shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            var info = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error('[' + tag + '] shader compile failed: ' + info);
        }
        return shader;
    }

    function compileProgram(gl, vertexSrc, fragmentSrc, tag) {
        var program = gl.createProgram();
        gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, vertexSrc, tag));
        gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, fragmentSrc, tag));
        /* a_pos at location 0 for every 2D variant, so the one mesh VAO fits all. */
        gl.bindAttribLocation(program, 0, 'a_pos');
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            var info = gl.getProgramInfoLog(program);
            gl.deleteProgram(program);
            throw new Error('[' + tag + '] program link failed: ' + info);
        }
        return program;
    }

    /** What a draw leaves behind. MapLibre re-applies its own state after a
     *  custom layer (context.setDirty() right after the call, and again at the
     *  start of every frame), so nothing is read back here. A getParameter is a
     *  synchronous round trip to the GPU process: the four blend queries this
     *  used to make before every terrain tile stalled the main thread for as
     *  long as the GPU was busy with the frame before it — 12 s of a 6 s
     *  rotation in the headless probe — which is what made looking around with
     *  the light on feel stuck. terrain-viewer's layers never query state. */
    function leaveDrawState(gl) {
        gl.bindVertexArray(null);
        gl.useProgram(null);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    /** True while a tile that answered “no tile” (or failed) is still remembered
     *  as such: asking for it again would only repeat the answer. */
    function isMissingTile(dem, z, x, y) {
        var at = missing.get(dem.encoding + '|' + tileUrl(dem.template, z, wrapX(x, z), y));
        return !!at && Date.now() - at < RETRY_MS;
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  SHADERS
     * ═══════════════════════════════════════════════════════════════════════ */
    /* Per-fragment normals from the tile's Float32 elevation grid, spliced into
     * the Matcap and Phong fragment shaders. NEAREST + texelFetch only; the
     * filtering happens in demAt() so the derivative is evaluated on the exact
     * bilinear surface everywhere. */
    var DEM_NORMAL_GLSL = `
uniform highp sampler2D u_dem;
uniform float u_demDim;        // n — the tile's own pixel count (texture is n+2)
uniform float u_invGroundRes;  // 1 / (mercator-corrected metres per pixel) at this tile

float demTexel(ivec2 c) {
  // c is a tile-pixel index in [-1, n]; +1 shifts into the padded texture.
  return texelFetch(u_dem, clamp(c + ivec2(1), ivec2(0), ivec2(int(u_demDim) + 1)), 0).r;
}

// Bilinear elevation at continuous tile-pixel coords p in [0, n].
float demAt(vec2 p) {
  vec2 base = p - 0.5;
  ivec2 i = ivec2(floor(base));
  vec2 f = base - vec2(i);
  float e00 = demTexel(i);
  float e10 = demTexel(i + ivec2(1, 0));
  float e01 = demTexel(i + ivec2(0, 1));
  float e11 = demTexel(i + ivec2(1, 1));
  return mix(mix(e00, e10, f.x), mix(e01, e11, f.x), f.y);
}

// The Horn gradient of the raster pipeline: dx is west − east (NEGATED vs
// standard), dy is south − north, and there is deliberately no /8. Every
// consumer is calibrated to it: do not "fix" it here.
vec2 hornDxDy(vec2 p) {
  float a0 = demAt(p + vec2(-1.0, -1.0));
  float a1 = demAt(p + vec2( 0.0, -1.0));
  float a2 = demAt(p + vec2( 1.0, -1.0));
  float a3 = demAt(p + vec2(-1.0,  0.0));
  float a5 = demAt(p + vec2( 1.0,  0.0));
  float a6 = demAt(p + vec2(-1.0,  1.0));
  float a7 = demAt(p + vec2( 0.0,  1.0));
  float a8 = demAt(p + vec2( 1.0,  1.0));
  return vec2(
    (a0 + a3 + a3 + a6 - (a2 + a5 + a5 + a8)) * u_invGroundRes,
    (a6 + a7 + a7 + a8 - (a0 + a1 + a1 + a2)) * u_invGroundRes
  );
}

// (x=east, y=south, z=up) tile-local unit normal, with live exaggeration.
vec3 demNormal(vec2 uv, float exaggeration) {
  vec2 g = hornDxDy(uv * u_demDim);
  return normalize(vec3(-g * exaggeration, 1.0));
}
`;

    /* Terrain tile: one attribute-less quad (TRIANGLE_STRIP of 4) in the terrain
     * tile's clip space; corner (0,0) is the north-west one, (1,1) the south-east. */
    var TERRAIN_TILE_VERT = `#version 300 es
uniform vec4 u_rect;   // clip x, y of the north-west then the south-east corner
uniform vec4 u_uvRect; // the same corners in the DEM texture (v grows south)
out vec2 v_uv;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  v_uv = mix(u_uvRect.xy, u_uvRect.zw, c);
  gl_Position = vec4(mix(u_rect.xy, u_rect.zw, c), 0.0, 1.0);
}
`;

    /* 2D: the tile's mesh through MapLibre's projection prelude. */
    function mapTileVertexShader(prelude, define) {
        return `#version 300 es
${prelude}
${define}
in vec2 a_pos;
uniform vec4 u_uvRect;
out vec2 v_uv;
void main() {
  v_uv = mix(u_uvRect.xy, u_uvRect.zw, a_pos / 8192.0);
  gl_Position = projectTile(a_pos);
}
`;
    }

    var MATCAP_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_matcap;
uniform float u_rotationRad;
uniform float u_exaggeration;
uniform float u_opacity;
uniform bool u_lightRelativeToCamera;
// Camera basis in the same tile-local (x=east, y=south, z=up) frame the
// normals live in — computed once per draw CPU-side from bearing/pitch.
uniform vec3 u_cameraRight;
uniform vec3 u_cameraUp;
out vec4 fragColor;
${DEM_NORMAL_GLSL}
uniform vec2 u_discCentre;   // the mobile 3D area, in this shader's uv
uniform vec2 u_discRadius;   // x <= 0: no limit

void main() {
  if (u_discRadius.x > 0.0 && length((v_uv - u_discCentre) / u_discRadius) > 1.0) discard;
  vec3 n = demNormal(v_uv, u_exaggeration);

  // Only the material's apparent orientation rotates (Sphere Rotation).
  float cb = cos(u_rotationRad);
  float sb = sin(u_rotationRad);
  vec3 rotatedN = vec3(n.x * cb + n.y * sb, -n.x * sb + n.y * cb, n.z);

  vec2 uv;
  if (u_lightRelativeToCamera) {
    // "Camera": the classic view-space matcap — the normal projected onto the
    // camera's live right/up axes. The Horn gradient's x is negated against
    // the geometric normal (see hornDxDy), so it is corrected here, at the one
    // consumer that projects onto real camera axes.
    vec3 nGeo = vec3(-rotatedN.x, rotatedN.y, rotatedN.z);
    uv = vec2(0.5 + 0.5 * dot(nGeo, u_cameraRight),
              0.5 - 0.5 * dot(nGeo, u_cameraUp));
  } else {
    // "Absolute": tile-space orthographic lookup, pinned to compass directions.
    uv = rotatedN.xy * 0.5 + 0.5;
  }
  vec3 matcapColor = texture(u_matcap, uv).rgb;
  // Premultiplied, at the layer opacity.
  fragColor = vec4(matcapColor * u_opacity, u_opacity);
}
`;

    var PHONG_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform vec3 u_lightDir[3];
uniform vec3 u_lightColor[3];
uniform int u_lightCount;
uniform float u_ambient;
uniform float u_shininess;
uniform float u_diffuseStrength;
uniform float u_specularStrength;
uniform float u_fresnelStrength;
uniform float u_fresnelPower;
uniform float u_fresnelDark; // 1 = darken (multiply), 0 = add white
uniform vec3 u_viewDir;
uniform float u_exaggeration;
uniform float u_opacity;
uniform int u_pass; // 0 = multiply, 1 = add
out vec4 fragColor;
${DEM_NORMAL_GLSL}
uniform vec2 u_discCentre;   // the mobile 3D area, in this shader's uv
uniform vec2 u_discRadius;   // x <= 0: no limit

void main() {
  if (u_discRadius.x > 0.0 && length((v_uv - u_discCentre) / u_discRadius) > 1.0) discard;
  vec3 n = demNormal(v_uv, u_exaggeration);

  vec3 V = vec3(0.0, 0.0, 1.0);
  // Up to three lights, each with a colour: the diffuse terms add per channel
  // and are averaged so a slope every light reaches stays at the single-light
  // maximum; specular is averaged the same way.
  vec3 diffuseRgb = vec3(0.0);
  float specDotSum = 0.0;
  for (int i = 0; i < 3; i++) {
    if (i >= u_lightCount) break;
    vec3 L = u_lightDir[i];
    vec3 H = normalize(L + V);
    diffuseRgb += u_lightColor[i] * max(dot(n, L), 0.0);
    specDotSum += pow(max(dot(n, H), 0.0), u_shininess);
  }
  float count = float(max(u_lightCount, 1));
  vec3 diffuse = u_diffuseStrength * diffuseRgb / count;
  // Normalized for the multiply-compositing model: a fully lit slope maps to
  // exactly 1 (the albedo is left untouched there), everything else darkens
  // proportionally — so turning Diffuse Strength down flattens the shading
  // instead of darkening the whole map.
  vec3 diffuseIntensity = clamp((vec3(u_ambient) + diffuse) / max(u_ambient + u_diffuseStrength, 1e-4), 0.0, 1.0);
  float specular = u_specularStrength * specDotSum / count;
  // Fresnel rim (Schlick): strongest where the surface turns away from the camera.
  float rim = u_fresnelStrength * pow(1.0 - clamp(dot(n, u_viewDir), 0.0, 1.0), u_fresnelPower);
  // A dark rim goes into the multiplicative channel, a light one into the
  // additive channel with the specular.
  vec3 shade = mix(vec3(1.0), diffuseIntensity * (1.0 - u_fresnelDark * clamp(rim, 0.0, 1.0)), u_opacity);
  float add = clamp((specular + (1.0 - u_fresnelDark) * rim) * u_opacity, 0.0, 1.0);

  if (u_pass == 0) {
    // Under blendFuncSeparate(ZERO, ONE_MINUS_SRC_COLOR, ONE, ONE_MINUS_SRC_ALPHA):
    // dst.rgb * shade, and the mean darkening as alpha for an empty stack.
    vec3 darken = vec3(1.0) - shade;
    fragColor = vec4(darken, (darken.r + darken.g + darken.b) / 3.0);
  } else {
    // Under blendFunc(ONE, ONE): the specular added, alpha untouched.
    fragColor = vec4(vec3(add), 0.0);
  }
}
`;

    /* ═══════════════════════════════════════════════════════════════════════
     *  DEM TEXTURES — one cache for every live layer
     * ═══════════════════════════════════════════════════════════════════════ */
    function DemTextures(gl, dem, max) {
        this.gl = gl;
        this.dem = dem;
        this.max = max || MAX_CACHED_TEXTURES;
        this.entries = new Map();
        this.pending = new Set();
        /* The layers that draw from this store: a texture arriving changes
         * what each of them draws, so each one is told. */
        this.layers = [];
        this.clock = 0;
        this.disposed = false;
        this.signal = typeof AbortController === 'function' ? new AbortController() : null;
    }
    DemTextures.prototype.tick = function () {
        this.clock += 1;
    };
    DemTextures.prototype.get = function (key) {
        return this.entries.get(key) || null;
    };
    DemTextures.prototype.touch = function (entry) {
        entry.lastUsed = this.clock;
    };
    DemTextures.prototype.isMissing = function (t) {
        return isMissingTile(this.dem, t.z, t.x, t.y);
    };
    DemTextures.prototype.request = function (t, layer) {
        /* Registered even when the tile is already being fetched for another
         * layer: it draws from the texture too, so it must hear when it lands. */
        if (this.layers.indexOf(layer) < 0) this.layers.push(layer);
        var key = keyOf(t);
        if (this.pending.has(key)) return;
        this.pending.add(key);
        var self = this;
        fetchPaddedGrid(this.dem, t.z, t.x, t.y, 1, this.signal && this.signal.signal)
            .then(function (grid) {
                self.pending.delete(key);
                if (self.disposed) return;
                var gl = self.gl;
                var texture = gl.createTexture();
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                // NEAREST: the shader texelFetches and does its own bilinear.
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, grid.stride, grid.stride, 0, gl.RED, gl.FLOAT, grid.padded);
                var lat = tileRowToLatRad(t.y + 0.5, t.z) * RAD_TO_DEG;
                self.entries.set(key, {
                    texture: texture,
                    lastUsed: self.clock,
                    invGroundRes: 1 / groundResolutionM(lat, t.z, self.dem.tileSize)
                });
                /* Before the next frame, so MapLibre redraws the draped tiles
                 * with the new texture in that very frame. */
                self.layers.forEach(function (each) {
                    each.changed();
                });
            })
            .catch(function (error) {
                self.pending.delete(key);
                if (error && error.name === 'AbortError') return;
                if (!layer.loggedFetchError) {
                    layer.loggedFetchError = true;
                    console.warn('[live-lighting] DEM tile ' + key + ' unavailable: ' + ((error && error.message) || error));
                }
                /* A tile that never arrives changes what has to be asked for
                 * next: resolve() turns to the nearest ancestor the provider
                 * does serve. That happens on a rendered frame, and a map that
                 * was idle when the answer came renders none — the fallback
                 * was never started and the light stayed invisible until the
                 * user happened to move the map. Schedule the frame here. */
                if (!self.disposed) {
                    self.layers.forEach(function (each) {
                        each.changed();
                    });
                }
            });
    };
    /** A layer that was removed from the map is not told about textures any more. */
    DemTextures.prototype.forget = function (layer) {
        var at = this.layers.indexOf(layer);
        if (at >= 0) this.layers.splice(at, 1);
    };
    DemTextures.prototype.prune = function () {
        if (this.entries.size <= this.max) return;
        var self = this;
        var list = Array.from(this.entries.entries()).sort(function (a, b) {
            return a[1].lastUsed - b[1].lastUsed;
        });
        var overflow = list.length - this.max;
        for (var i = 0; i < overflow; i++) {
            // Never evict a tile a layer touched during this frame (each layer
            // ticks the clock once per frame, so that is the last three ticks).
            if (list[i][1].lastUsed >= this.clock - 3) break;
            self.gl.deleteTexture(list[i][1].texture);
            self.entries.delete(list[i][0]);
        }
    };
    DemTextures.prototype.dispose = function () {
        this.disposed = true;
        if (this.signal) this.signal.abort();
        var gl = this.gl;
        this.entries.forEach(function (entry) {
            gl.deleteTexture(entry.texture);
        });
        this.entries.clear();
        this.pending.clear();
    };

    /* ═══════════════════════════════════════════════════════════════════════
     *  THE SHARED LAYER — DEM textures and the two draw paths
     * ═══════════════════════════════════════════════════════════════════════ */
    /** Clip rect of region r inside terrain tile t, and r's uv inside DEM tile a.
     *  r is the finest of the three and lies inside both (quadtree nesting). */
    function quadFor(t, r, a) {
        var ts = Math.pow(2, r.z - t.z);
        var tx = t.x * ts;
        var ty = t.y * ts;
        var as = Math.pow(2, r.z - a.z);
        var ax = a.x * as;
        var ay = a.y * as;
        return {
            rect: [
                ((r.x - tx) / ts) * 2 - 1,
                1 - ((r.y - ty) / ts) * 2,
                ((r.x + 1 - tx) / ts) * 2 - 1,
                1 - ((r.y + 1 - ty) / ts) * 2
            ],
            uv: [(r.x - ax) / as, (r.y - ay) / as, (r.x + 1 - ax) / as, (r.y + 1 - ay) / as]
        };
    }

    /* The mobile 3D area (js/viz-area-3d.js): { x, y, r } in Web-Mercator
     * units, or null when the light is not limited. */
    function discOf(area) {
        return area && root.DLVizArea ? root.DLVizArea.mercator(area) : null;
    }
    /** Does tile (z, x, y) share any ground with the circle? */
    function inDisc(disc, t) {
        if (!disc) return true;
        var n = Math.pow(2, t.z);
        var x = ((t.x % n) + n) % n;
        var dx = Math.max(x / n - disc.x, 0, disc.x - (x + 1) / n);
        var dy = Math.max(t.y / n - disc.y, 0, disc.y - (t.y + 1) / n);
        return dx * dx + dy * dy <= disc.r * disc.r;
    }

    class LiveDemGlLayer {
        constructor(id, maplibre, store, options, fragmentShader, tag) {
            this.id = id;
            this.type = 'custom';
            this.renderingMode = '2d';
            this.maplibre = maplibre;
            this.store = store;
            this.options = options;
            this.fragmentShader = fragmentShader;
            this.tag = tag;
            this.map = null;
            this.gl = null;
            this.disposed = false;
            this.mapPrograms = new Map();
            this.terrainProgram = null;
            this.uniformCache = new Map();
            this.meshVao = null;
            this.emptyVao = null;
            this.meshBuffers = [];
            this.indexCount = 0;
            this.indexType = 0;
            this.revision = 0;
            this.viewKey = '';
            this.loggedError = false;
            this.loggedFetchError = false;
        }

        /** Whether the shading depends on the camera's bearing or pitch. */
        viewDependent() {
            return false;
        }
        /** False while a resource the shading needs is still loading (draw nothing). */
        ready() {
            return true;
        }
        /** Sets the shading uniforms (and binds extra textures, units 1+) on the bound program. */
        setShadingUniforms() {}
        /** Sets the blending and calls drawAll() once per pass. */
        drawPasses(gl, program, drawAll) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            drawAll();
        }

        /** Read by MapLibre once per frame, before it decides which terrain
         *  tiles to redraw. */
        get terrainTileRevision() {
            var map = this.map;
            if (map && this.viewDependent()) {
                var key = map.getBearing() + ',' + map.getPitch();
                if (key !== this.viewKey) {
                    this.viewKey = key;
                    this.revision++;
                }
            }
            return this.revision;
        }

        /** Something drawn changed: redraw the draped terrain tiles and the map. */
        changed() {
            this.revision++;
            if (this.map && this.map.triggerRepaint) this.map.triggerRepaint();
        }

        /** Live parameter update: uniforms only, no remount, no refetch. */
        updateOptions(patch) {
            Object.assign(this.options, patch);
            this.changed();
        }

        uniform(gl, program, name) {
            var cache = this.uniformCache.get(program);
            if (!cache) this.uniformCache.set(program, (cache = new Map()));
            if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
            return cache.get(name);
        }

        onAdd(map, gl) {
            this.map = map;
            this.gl = gl;
            var mesh = this.maplibre.createTileMesh({ granularity: MESH_GRANULARITY });
            this.meshVao = gl.createVertexArray();
            gl.bindVertexArray(this.meshVao);
            var vertexBuffer = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.SHORT, false, 0, 0);
            var indexBuffer = gl.createBuffer();
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
            this.indexType = mesh.uses32bitIndices ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
            this.indexCount = mesh.indices.byteLength / (mesh.uses32bitIndices ? 4 : 2);
            gl.bindVertexArray(null);
            this.meshBuffers = [vertexBuffer, indexBuffer];
            // No attribute enabled: the terrain-tile quad comes from gl_VertexID.
            this.emptyVao = gl.createVertexArray();
            this.terrainProgram = compileProgram(gl, TERRAIN_TILE_VERT, this.fragmentShader, this.tag);
        }

        onRemove(map, gl) {
            this.disposed = true;
            /* The DEM textures belong to the store, which the controller
             * disposes; a layer only gives back what it created itself. */
            this.mapPrograms.forEach(function (program) {
                gl.deleteProgram(program);
            });
            this.mapPrograms.clear();
            if (this.terrainProgram) gl.deleteProgram(this.terrainProgram);
            this.terrainProgram = null;
            this.uniformCache.clear();
            for (var b = 0; b < this.meshBuffers.length; b++) gl.deleteBuffer(this.meshBuffers[b]);
            this.meshBuffers = [];
            if (this.meshVao) gl.deleteVertexArray(this.meshVao);
            if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
            this.meshVao = this.emptyVao = null;
            this.gl = null;
            this.map = null;
        }

        mapProgram(gl, shaderData) {
            var program = this.mapPrograms.get(shaderData.variantName);
            if (!program) {
                program = compileProgram(
                    gl,
                    mapTileVertexShader(shaderData.vertexShaderPrelude, shaderData.define),
                    this.fragmentShader,
                    this.tag
                );
                this.mapPrograms.set(shaderData.variantName, program);
            }
            return program;
        }

        /** The texture to draw for tile w: its own, else (while it loads) the
         *  nearest loaded ancestor. Marks what it returns as used this frame.
         *
         *  A tile the provider does not serve never arrives — past the real
         *  coverage of the DEM (World hillshade declares z18 everywhere, but many
         *  places have real tiles only down to z15–z17, and z12 where it falls
         *  back to GLO-30; the AWS pyramid ends at z15) or in a hole of a
         *  sparse pyramid. Asking for it again on every frame repeated the same
         *  answer, and since no ancestor was ever loaded either, nothing was
         *  drawn at all: the light stayed invisible at exactly the zooms a site
         *  is looked at. So the nearest ancestor the provider does serve is
         *  asked for instead, and its sub-rectangle is drawn — the stand-in
         *  MapLibre's own terrain uses for the same tile. */
        resolve(w) {
            /* Outside the chosen area: nothing is asked for, nothing drawn. */
            if (!inDisc(discOf(this.options.area), w)) return null;
            var store = this.store;
            var own = store.get(keyOf(w));
            if (own) {
                store.touch(own);
                return { entry: own, a: w };
            }
            var minzoom = store.dem.minzoom || 0;
            var asked = false;
            for (var k = 0; k <= MAX_FALLBACK_DEPTH && w.z - k >= minzoom; k++) {
                var a = k
                    ? { z: w.z - k, x: Math.floor(w.x / Math.pow(2, k)), y: Math.floor(w.y / Math.pow(2, k)) }
                    : w;
                var entry = store.get(keyOf(a));
                if (entry) {
                    store.touch(entry);
                    return { entry: entry, a: a };
                }
                if (!asked && !store.isMissing(a)) {
                    store.request(a, this);
                    asked = true;
                }
            }
            return null;
        }

        /** The DEM tiles to draw into terrain tile t, rendered at rttSize pixels:
         *  MapLibre sizes those textures for rttSize / qualityFactor CSS pixels,
         *  so the zoom is picked for DEM texels ≈ device pixels. */
        wantedTiles(t, rttSize, qualityFactor) {
            var dem = this.store.dem;
            var tileSize = dem.tileSize;
            var minzoom = dem.minzoom || 0;
            var maxzoom = dem.maxzoom == null ? 22 : dem.maxzoom;
            var dpr = root.devicePixelRatio || 1;
            var depth = Math.min(
                MAX_CHILD_DEPTH,
                Math.max(0, Math.round(Math.log2(((rttSize / qualityFactor) * dpr) / tileSize)))
            );
            var zL = Math.min(maxzoom, Math.max(minzoom, t.z + depth));
            if (zL - t.z > MAX_CHILD_DEPTH) return [];
            if (zL <= t.z) {
                var k = Math.pow(2, t.z - zL);
                return [{ z: zL, x: Math.floor(t.x / k), y: Math.floor(t.y / k) }];
            }
            var n = Math.pow(2, zL - t.z);
            var out = [];
            for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) out.push({ z: zL, x: t.x * n + i, y: t.y * n + j });
            return out;
        }

        terrainDraws(t, rttSize, qualityFactor) {
            var draws = [];
            var wanted = this.wantedTiles(t, rttSize, qualityFactor);
            for (var i = 0; i < wanted.length; i++) {
                var w = wanted[i];
                var hit = this.resolve(w);
                if (!hit) continue;
                var r = w.z >= t.z ? w : t;
                var q = quadFor(t, r, hit.a);
                draws.push({ entry: hit.entry, a: hit.a, rect: q.rect, uv: q.uv });
            }
            return draws;
        }

        setCommonUniforms(gl, program) {
            gl.uniform1i(this.uniform(gl, program, 'u_dem'), 0);
            gl.uniform1f(this.uniform(gl, program, 'u_demDim'), this.store.dem.tileSize);
            this.setShadingUniforms(gl, program);
            gl.activeTexture(gl.TEXTURE0);
        }

        /** The circle in the uv of DEM tile a, for the fragment shader. */
        setDisc(gl, program, a) {
            var disc = discOf(this.options.area);
            var n = Math.pow(2, a.z);
            var r = disc ? disc.r * n : 0;
            gl.uniform2f(this.uniform(gl, program, 'u_discCentre'), disc ? disc.x * n - a.x : 0, disc ? disc.y * n - a.y : 0);
            gl.uniform2f(this.uniform(gl, program, 'u_discRadius'), r, r);
        }

        logOnce(where, err) {
            if (this.loggedError) return;
            this.loggedError = true;
            console.error('[' + this.tag + '] ' + where + ' failed — disabling further logging for this layer:', err);
        }

        /** Terrain on: once per frame, before MapLibre redraws any terrain tile.
         *  Marks (and fetches) the DEM tiles every renderable terrain tile wants. */
        prerender(gl) {
            var terrain = this.map && this.map.terrain;
            if (!terrain) return;
            try {
                this.store.tick();
                this.ready(gl);
                var qualityFactor = terrain.qualityFactor || 2;
                var rttSize = ((terrain.tileManager && terrain.tileManager.tileSize) || 512) * qualityFactor;
                var tiles = (terrain.tileManager && terrain.tileManager.getRenderableTiles && terrain.tileManager.getRenderableTiles()) || [];
                for (var i = 0; i < tiles.length; i++) {
                    var tile = tiles[i];
                    if (!tile) continue;
                    var wanted = this.wantedTiles(tile.tileID.canonical, rttSize, qualityFactor);
                    for (var j = 0; j < wanted.length; j++) this.resolve(wanted[j]);
                }
                this.store.prune();
            } catch (err) {
                this.logOnce('prerender()', err);
            }
        }

        /** Terrain on: draws the layer's flat shading for one terrain tile into
         *  the bound tile target; MapLibre drapes it over the relief. */
        renderToTerrainTile(gl, input) {
            var program = this.terrainProgram;
            if (!program || !this.emptyVao) return;
            var terrain = this.map && this.map.terrain;
            try {
                if (!this.ready(gl)) return;
                var draws = this.terrainDraws(input.tileID.canonical, input.width, (terrain && terrain.qualityFactor) || 2);
                if (!draws.length) return;
                gl.useProgram(program);
                gl.bindVertexArray(this.emptyVao);
                this.setCommonUniforms(gl, program);
                var uRect = this.uniform(gl, program, 'u_rect');
                var uUvRect = this.uniform(gl, program, 'u_uvRect');
                var uInvGroundRes = this.uniform(gl, program, 'u_invGroundRes');
                this.drawPasses(gl, program, () => {
                    for (var i = 0; i < draws.length; i++) {
                        var d = draws[i];
                        gl.bindTexture(gl.TEXTURE_2D, d.entry.texture);
                        gl.uniform1f(uInvGroundRes, d.entry.invGroundRes);
                        gl.uniform4fv(uRect, d.rect);
                        gl.uniform4fv(uUvRect, d.uv);
                        this.setDisc(gl, program, d.a);
                        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                    }
                });
            } catch (err) {
                this.logOnce('renderToTerrainTile()', err);
            } finally {
                leaveDrawState(gl);
            }
        }

        /** Terrain off: the covering tiles, flat, onto the map. */
        render(glArg, args) {
            var gl = glArg;
            var map = this.map;
            if (!map || !this.meshVao) return;
            try {
                if (!this.ready(gl)) return;
                var program = this.mapProgram(gl, args.shaderData);
                this.store.tick();
                var dem = this.store.dem;
                var dpr = root.devicePixelRatio || 1;
                var tileIDs = map.coveringTiles({
                    tileSize: Math.max(1, Math.round(dem.tileSize / dpr)),
                    minzoom: dem.minzoom,
                    maxzoom: dem.maxzoom
                });
                var draws = [];
                for (var i = 0; i < tileIDs.length; i++) {
                    var tileID = tileIDs[i];
                    var w = tileID.canonical;
                    var hit = this.resolve(w);
                    if (hit) draws.push({ tileID: tileID, entry: hit.entry, a: hit.a, uv: quadFor(w, w, hit.a).uv });
                }
                gl.useProgram(program);
                gl.bindVertexArray(this.meshVao);
                // Covering tiles never overlap, so no depth is needed.
                gl.disable(gl.DEPTH_TEST);
                gl.disable(gl.STENCIL_TEST);
                this.setCommonUniforms(gl, program);
                var self = this;
                var u = function (name) {
                    return self.uniform(gl, program, name);
                };
                this.drawPasses(gl, program, () => {
                    for (var k = 0; k < draws.length; k++) {
                        var d = draws[k];
                        // MapLibre's projection uniforms for this tile, what the
                        // prelude's projectTile() reads.
                        var p = args.getProjectionData({
                            tileID: { canonical: d.tileID.canonical, wrap: d.tileID.wrap },
                            applyGlobeMatrix: true
                        });
                        gl.uniformMatrix4fv(u('u_projection_matrix'), false, p.mainMatrix);
                        gl.uniform4fv(u('u_projection_tile_mercator_coords'), p.tileMercatorCoords);
                        gl.uniform4fv(u('u_projection_clipping_plane'), p.clippingPlane);
                        gl.uniform1f(u('u_projection_transition'), p.projectionTransition);
                        gl.uniformMatrix4fv(u('u_projection_fallback_matrix'), false, p.fallbackMatrix);
                        gl.bindTexture(gl.TEXTURE_2D, d.entry.texture);
                        gl.uniform1f(u('u_invGroundRes'), d.entry.invGroundRes);
                        gl.uniform4fv(u('u_uvRect'), d.uv);
                        self.setDisc(gl, program, d.a);
                        gl.drawElements(gl.TRIANGLES, this.indexCount, this.indexType, 0);
                    }
                });
                this.store.prune();
            } catch (err) {
                this.logOnce('render()', err);
            } finally {
                leaveDrawState(gl);
            }
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  MATCAP
     * ═══════════════════════════════════════════════════════════════════════ */
    class MatcapLiveLayer extends LiveDemGlLayer {
        constructor(id, maplibre, store, options) {
            super(id, maplibre, store, options, MATCAP_FRAGMENT, 'matcap-live');
            this.matcapTexture = null;
            this.matcapUrl = null;
            this.matcapLoading = false;
            this.loggedMatcapError = false;
        }

        viewDependent() {
            return !!this.options.lightRelativeToCamera;
        }

        onRemove(map, gl) {
            if (this.matcapTexture) gl.deleteTexture(this.matcapTexture);
            this.matcapTexture = null;
            this.matcapUrl = null;
            super.onRemove(map, gl);
        }

        /** Kicks off the material image load when the URL changed; nothing is
         *  drawn until the first image is in. */
        ready(gl) {
            if (this.options.matcapUrl !== this.matcapUrl && !this.matcapLoading) this.loadMatcap(gl, this.options.matcapUrl);
            return !!this.matcapTexture;
        }

        loadMatcap(gl, url) {
            var self = this;
            this.matcapLoading = true;
            fetch(url)
                .then(function (res) {
                    if (!res.ok) throw new Error('HTTP ' + res.status);
                    return res.blob();
                })
                .then(decodeBitmap)
                .then(function (bitmap) {
                    self.matcapLoading = false;
                    if (self.disposed || !self.gl) {
                        if (bitmap.close) bitmap.close();
                        return;
                    }
                    var texture = gl.createTexture();
                    gl.activeTexture(gl.TEXTURE2);
                    gl.bindTexture(gl.TEXTURE_2D, texture);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                    if (bitmap.close) bitmap.close();
                    if (self.matcapTexture) gl.deleteTexture(self.matcapTexture);
                    self.matcapTexture = texture;
                    self.matcapUrl = url;
                    self.changed();
                })
                .catch(function (err) {
                    self.matcapLoading = false;
                    if (!self.loggedMatcapError) {
                        self.loggedMatcapError = true;
                        console.error('[matcap-live] material image fetch failed: ' + url, err);
                    }
                });
        }

        setShadingUniforms(gl, program) {
            var map = this.map;
            var u = (name) => this.uniform(gl, program, name);
            gl.uniform1i(u('u_matcap'), 2);
            gl.uniform1f(u('u_rotationRad'), (this.options.rotationDeg * Math.PI) / 180);
            gl.uniform1f(u('u_exaggeration'), this.options.exaggeration);
            gl.uniform1f(u('u_opacity'), this.options.opacity);
            gl.uniform1i(u('u_lightRelativeToCamera'), this.options.lightRelativeToCamera ? 1 : 0);
            // Camera basis for the view-space lookup, analytic from bearing/pitch
            // (right-handed ENU, y negated into tile coords). Roll is ignored.
            if (this.options.lightRelativeToCamera) {
                var bRad = (map.getBearing() * Math.PI) / 180;
                var pRad = (map.getPitch() * Math.PI) / 180;
                gl.uniform3f(u('u_cameraRight'), Math.cos(bRad), Math.sin(bRad), 0);
                gl.uniform3f(
                    u('u_cameraUp'),
                    Math.sin(bRad) * Math.cos(pRad),
                    -Math.cos(bRad) * Math.cos(pRad),
                    Math.sin(pRad)
                );
            } else {
                gl.uniform3f(u('u_cameraRight'), 1, 0, 0);
                gl.uniform3f(u('u_cameraUp'), 0, -1, 0);
            }
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, this.matcapTexture);
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  PHONG
     * ═══════════════════════════════════════════════════════════════════════ */
    class PhongLiveLayer extends LiveDemGlLayer {
        constructor(id, maplibre, store, options) {
            super(id, maplibre, store, options, PHONG_FRAGMENT, 'phong-live');
        }

        viewDependent() {
            return !!this.options.lightRelativeToCamera || (this.options.fresnelStrength || 0) > 0;
        }

        setShadingUniforms(gl, program) {
            var map = this.map;
            var u = (name) => this.uniform(gl, program, name);
            var bRad = (map.getBearing() * Math.PI) / 180;
            var pRad = (map.getPitch() * Math.PI) / 180;
            // Compass azimuth + altitude → unit light vector in the SAME
            // (x=east, y=south, z=up) space the normals live in. These signs are
            // the raster pipeline's (js/terrain-kernels.js), verified against the
            // light pad and MapLibre's own hillshade: do not flip them.
            var toLightVec = (dirDeg, altDeg) => {
                var azRad = (dirDeg * Math.PI) / 180;
                var elRad = (altDeg * Math.PI) / 180;
                var cosEl = Math.cos(elRad);
                var lx0 = -Math.sin(azRad) * cosEl;
                var ly0 = -Math.cos(azRad) * cosEl;
                var lz0 = Math.sin(elRad);
                if (!this.options.lightRelativeToCamera) return [lx0, ly0, lz0];
                // Camera-relative ("headlamp"): (dir, alt) is an offset from the
                // camera's own orientation.
                var sinB = Math.sin(bRad);
                var cosB = Math.cos(bRad);
                var sinP = Math.sin(pRad);
                var cosP = Math.cos(pRad);
                var sinAz = Math.sin(azRad);
                var cosAz = Math.cos(azRad);
                var tx = cosEl * (sinAz * cosB + cosAz * sinB * cosP) + lz0 * (-sinB * sinP);
                var ty = cosEl * (sinAz * sinB + cosAz * -cosB * cosP) + lz0 * (cosB * sinP);
                var tz = cosEl * (cosAz * sinP) + lz0 * cosP;
                var lx = -tx;
                var ly = ty;
                var lz = tz;
                var len = Math.hypot(lx, ly, lz) || 1;
                return [lx / len, ly / len, lz / len];
            };
            var lights = [
                { vec: toLightVec(this.options.lightDir, this.options.lightAlt), color: this.options.lightColor || [1, 1, 1] }
            ];
            (this.options.extraLights || []).slice(0, 2).forEach((light) => {
                lights.push({ vec: toLightVec(light.dir, light.alt), color: light.color });
            });
            var dirs = new Float32Array(9);
            var cols = new Float32Array(9);
            lights.forEach((light, i) => {
                dirs.set(light.vec, i * 3);
                cols.set(light.color, i * 3);
            });
            gl.uniform3fv(u('u_lightDir'), dirs);
            gl.uniform3fv(u('u_lightColor'), cols);
            gl.uniform1i(u('u_lightCount'), lights.length);
            gl.uniform1f(u('u_ambient'), this.options.ambient);
            gl.uniform1f(u('u_shininess'), this.options.shininess);
            gl.uniform1f(u('u_diffuseStrength'), this.options.diffuseStrength);
            gl.uniform1f(u('u_specularStrength'), this.options.specularStrength);
            gl.uniform1f(u('u_fresnelStrength'), this.options.fresnelStrength || 0);
            gl.uniform1f(u('u_fresnelPower'), this.options.fresnelPower || 3);
            gl.uniform1f(u('u_fresnelDark'), this.options.fresnelDark ? 1 : 0);
            // Ground-to-camera direction in the normals' frame.
            gl.uniform3f(u('u_viewDir'), Math.sin(bRad) * Math.sin(pRad), Math.cos(bRad) * Math.sin(pRad), Math.cos(pRad));
            gl.uniform1f(u('u_exaggeration'), this.options.exaggeration);
            gl.uniform1f(u('u_opacity'), this.options.opacity);
        }

        drawPasses(gl, program, drawAll) {
            var uPass = this.uniform(gl, program, 'u_pass');
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.uniform1i(uPass, 0);
            drawAll();
            if (this.options.specularStrength > 0 || ((this.options.fresnelStrength || 0) > 0 && !this.options.fresnelDark)) {
                gl.blendFunc(gl.ONE, gl.ONE);
                gl.uniform1i(uPass, 1);
                drawAll();
            }
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  TERRAIN SHADOWS — the mosaic layouts and the ray march
     * ═══════════════════════════════════════════════════════════════════════ */
    var SHADOW_STEP_GROWTH = 1 / 40;
    function shadowStepsToReach(reach) {
        var d = 0;
        var steps = 0;
        while (d < reach) {
            d += Math.max(1, d * SHADOW_STEP_GROWTH);
            steps++;
        }
        return steps;
    }
    var SHADOW_MOSAIC_MAX_SIDE = 6144;
    var SHADOW_MOSAIC_MAX_TILES = 48;
    var SHADOW_MAX_STEPS = shadowStepsToReach(SHADOW_MOSAIC_MAX_SIDE * Math.SQRT2);
    var MERCATOR_EQUATOR_M = 2 * Math.PI * 6378137;
    var EARTH_RADIUS_M = 6371008.8;
    var REFRACTION_K = 0.13;
    var CURVATURE_PER_M2 = (1 - REFRACTION_K) / (2 * EARTH_RADIUS_M);
    var SUN_RADIUS_DEG = 0.2665;
    var FAR_LEVELS = 3;
    var FAR_MAX_TILES = 36;
    var FAR_MARGIN_TILES = 3;
    var MAX_ALT_RAD = (89.999 * Math.PI) / 180;

    /** Unit step TOWARD the sun in mosaic texel space (x east, y south). */
    function sunStepVector(azimuthDeg) {
        var a = (azimuthDeg * Math.PI) / 180;
        return [Math.sin(a), -Math.cos(a)];
    }

    function lngLatToMercator(lng, lat) {
        var clamped = Math.max(-85.051129, Math.min(85.051129, lat));
        var s = Math.sin((clamped * Math.PI) / 180);
        return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
    }

    /** The mosaic for a view: DEM tiles at about one texel per CSS pixel, the
     *  view's tiles plus `margin` tiles on every side, one zoom coarser at a
     *  time until it fits maxTiles and maxSide. Null when even minzoom does not fit. */
    function chooseMosaicLayout(bounds, mapZoom, tileSize, opts) {
        var o = opts || {};
        var minzoom = o.minzoom == null ? 0 : o.minzoom;
        var maxzoom = o.maxzoom == null ? 22 : o.maxzoom;
        var margin = o.margin == null ? 1 : o.margin;
        var maxTiles = o.maxTiles || SHADOW_MOSAIC_MAX_TILES;
        var maxSide = o.maxSide || SHADOW_MOSAIC_MAX_SIDE;
        var target = mapZoom + Math.log2(512 / tileSize);
        var z = o.preferZ !== undefined && Math.abs(target - o.preferZ) <= 0.75 ? o.preferZ : Math.round(target);
        z = Math.max(minzoom, Math.min(maxzoom, z));
        for (; z >= minzoom; z--) {
            var s = Math.pow(2, z);
            // A bound exactly on a tile edge belongs to the tile before it.
            var tx0 = Math.floor(bounds.x0 * s) - margin;
            var tx1 = Math.ceil(bounds.x1 * s) - 1 + margin;
            var ty0 = Math.max(0, Math.floor(bounds.y0 * s) - margin);
            var ty1 = Math.min(s - 1, Math.ceil(bounds.y1 * s) - 1 + margin);
            var nx = Math.min(s, tx1 - tx0 + 1);
            var ny = ty1 - ty0 + 1;
            if (nx > 0 && ny > 0 && nx * ny <= maxTiles && nx * tileSize <= maxSide && ny * tileSize <= maxSide) {
                return { z: z, x0: nx === s ? 0 : tx0, y0: ty0, nx: nx, ny: ny };
            }
        }
        return null;
    }

    function layoutContains(outer, inner) {
        if (outer.z !== inner.z) return false;
        if (inner.y0 < outer.y0 || inner.y0 + inner.ny > outer.y0 + outer.ny) return false;
        if (outer.nx === Math.pow(2, outer.z)) return true;
        return inner.x0 >= outer.x0 && inner.x0 + inner.nx <= outer.x0 + outer.nx;
    }

    /** The far-field mosaic around a view mosaic: FAR_LEVELS zooms coarser, the
     *  view mosaic's footprint plus up to FAR_MARGIN_TILES coarse tiles on every side. */
    function chooseFarLayout(fine, tileSize, opts) {
        var o = opts || {};
        var minzoom = o.minzoom == null ? 0 : o.minzoom;
        var levels = o.levels == null ? FAR_LEVELS : o.levels;
        var margin = o.margin == null ? FAR_MARGIN_TILES : o.margin;
        var maxTiles = o.maxTiles || FAR_MAX_TILES;
        var maxSide = o.maxSide || SHADOW_MOSAIC_MAX_SIDE;
        if (fine.nx >= Math.pow(2, fine.z)) return null;
        var z = Math.max(minzoom, fine.z - levels);
        if (z >= fine.z) return null;
        var k = Math.pow(2, fine.z - z);
        var s = Math.pow(2, z);
        var cx0 = Math.floor(fine.x0 / k);
        var cx1 = Math.floor((fine.x0 + fine.nx - 1) / k);
        var cy0 = Math.floor(fine.y0 / k);
        var cy1 = Math.floor((fine.y0 + fine.ny - 1) / k);
        for (var m = margin; m >= 1; m--) {
            var x0 = cx0 - m;
            var nx = cx1 + m - x0 + 1;
            var y0 = Math.max(0, cy0 - m);
            var ny = Math.min(s - 1, cy1 + m) - y0 + 1;
            if (nx < s && nx * ny <= maxTiles && nx * tileSize <= maxSide && ny * tileSize <= maxSide) {
                return { z: z, x0: x0, y0: y0, nx: nx, ny: ny };
            }
        }
        return null;
    }

    /** Where a view-mosaic texel lands in the far mosaic: far = fine · scale + offset. */
    function farTransform(fine, far, tileSize) {
        var scale = Math.pow(2, far.z - fine.z);
        return {
            scale: scale,
            offsetX: (fine.x0 * scale - far.x0) * tileSize,
            offsetY: (fine.y0 * scale - far.y0) * tileSize
        };
    }

    /* The fragment shader of the live shadow layer. Expects `in vec2 v_uv`, the
     * view-mosaic uv: from its own elevation a fragment marches toward the sun,
     * across the view mosaic first and then over the far one, keeping the
     * highest horizon angle (the ground lowered by the Earth's curvature less
     * refraction) until the horizon is above the sun's disc (shadow), the ray
     * leaves the far mosaic, or it is above everything (lit). */
    function shadowFragmentShader() {
        return `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_mosaic; // R32F, metres, row 0 = north
uniform vec2 u_size;              // view mosaic size in texels
uniform float u_mercY0;           // Web Mercator y (0..1) of its north edge
uniform float u_mercPerTexel;     // 1 / (tileSize * 2^z)
uniform float u_fineMax;          // highest elevation in the view mosaic
uniform highp sampler2D u_far;    // far-field mosaic, coarser
uniform bool u_hasFar;
uniform vec2 u_farSize;
uniform float u_farScale;         // far texel = view texel * scale + offset
uniform vec2 u_farOffset;
uniform float u_farMercY0;
uniform float u_farMercPerTexel;
uniform float u_allMax;           // highest elevation in both mosaics
uniform vec2 u_sunStep;           // unit step toward the sun, texels (east, south)
uniform float u_alt;              // sun altitude, radians
uniform float u_sunRadius;        // sun disc radius, radians (0: hard edge)
uniform float u_curv;             // curvature drop per m² (0: flat Earth)
uniform float u_opacity;
uniform vec3 u_color;             // the shadow colour (black by default)
in vec2 v_uv;
out vec4 fragColor;
uniform vec2 u_discCentre;   // the mobile 3D area, in this shader's uv
uniform vec2 u_discRadius;   // x <= 0: no limit

const float NODATA_BELOW = ${(NODATA / 10).toFixed(1)};
const float GROWTH = ${SHADOW_STEP_GROWTH.toFixed(8)};
const int MAX_STEPS = ${SHADOW_MAX_STEPS};
const float PI = 3.141592653589793;
const float EQUATOR_M = ${MERCATOR_EQUATOR_M.toFixed(3)};
const float MAX_ALT = ${MAX_ALT_RAD.toFixed(8)};

float fineTexel(ivec2 c) { return texelFetch(u_mosaic, clamp(c, ivec2(0), ivec2(u_size) - 1), 0).r; }
float farTexel(ivec2 c) { return texelFetch(u_far, clamp(c, ivec2(0), ivec2(u_farSize) - 1), 0).r; }

// Continuous texel coords (centres at i + 0.5), full float precision, four
// texelFetches, no hardware filtering.
float fineElev(vec2 p) {
  vec2 b = p - 0.5; ivec2 i = ivec2(floor(b)); vec2 f = b - vec2(i);
  return mix(mix(fineTexel(i), fineTexel(i + ivec2(1, 0)), f.x), mix(fineTexel(i + ivec2(0, 1)), fineTexel(i + ivec2(1, 1)), f.x), f.y);
}
float farElev(vec2 p) {
  vec2 b = p - 0.5; ivec2 i = ivec2(floor(b)); vec2 f = b - vec2(i);
  return mix(mix(farTexel(i), farTexel(i + ivec2(1, 0)), f.x), mix(farTexel(i + ivec2(0, 1)), farTexel(i + ivec2(1, 1)), f.x), f.y);
}

// Mercator scale 1 / cos(lat), cos(lat) = 1 / cosh(pi (1 - 2y)).
float texelMeters(float mercY, float mercPerTexel) { return EQUATOR_M * mercPerTexel / cosh(PI * (1.0 - 2.0 * mercY)); }

float boxExit(vec2 p, vec2 s, vec2 size) {
  float tx = s.x > 0.0 ? (size.x - 0.5 - p.x) / s.x : s.x < 0.0 ? (0.5 - p.x) / s.x : 1e30;
  float ty = s.y > 0.0 ? (size.y - 0.5 - p.y) / s.y : s.y < 0.0 ? (0.5 - p.y) / s.y : 1e30;
  return max(0.0, min(tx, ty));
}

void main() {
  if (u_discRadius.x > 0.0 && length((v_uv - u_discCentre) / u_discRadius) > 1.0) discard;
  vec2 p = v_uv * u_size;
  if (p.x < 0.0 || p.y < 0.0 || p.x > u_size.x || p.y > u_size.y) discard;
  float h0 = fineElev(p);
  if (h0 < NODATA_BELOW) discard;
  float vis = 0.0;
  if (u_alt + u_sunRadius > 0.0) {
    float tanLo = tan(min(MAX_ALT, u_alt - u_sunRadius));
    float tanHi = tan(min(MAX_ALT, u_alt + u_sunRadius));
    vec2 s = u_sunStep;
    float mpt0 = texelMeters(u_mercY0 + p.y * u_mercPerTexel, u_mercPerTexel);
    float horizon = 0.0;
    bool blocked = false;
    bool above = false;
    float dExit = boxExit(p, s, u_size);
    float d = 0.0;
    for (int i = 0; i < MAX_STEPS; i++) {
      d += max(1.0, d * GROWTH);
      if (d > dExit) break;
      float dm = d * mpt0;
      float drop = dm * dm * u_curv;
      float ray = h0 + dm * tanLo + drop;
      if (ray > u_fineMax) { above = ray > u_allMax; break; }
      float e = (fineElev(p + s * d) - h0 - drop) / dm;
      if (e > horizon) { horizon = e; if (horizon > tanHi) { blocked = true; break; } }
    }
    if (!blocked && !above && u_hasFar) {
      float t = dExit * u_farScale;
      float dm = dExit * mpt0;
      vec2 c = p * u_farScale + u_farOffset;
      for (int i = 0; i < MAX_STEPS; i++) {
        float stp = max(1.0, t * GROWTH);
        t += stp;
        vec2 q = c + s * t;
        if (q.x < 0.5 || q.y < 0.5 || q.x > u_farSize.x - 0.5 || q.y > u_farSize.y - 0.5) break;
        dm += stp * texelMeters(u_farMercY0 + (q.y - 0.5 * s.y * stp) * u_farMercPerTexel, u_farMercPerTexel);
        float drop = dm * dm * u_curv;
        if (h0 + dm * tanLo + drop > u_allMax) break;
        float e = (farElev(q) - h0 - drop) / dm;
        if (e > horizon) { horizon = e; if (horizon > tanHi) { blocked = true; break; } }
      }
    }
    if (!blocked) {
      if (u_sunRadius <= 0.0) vis = horizon > tan(u_alt) ? 0.0 : 1.0;
      else vis = smoothstep(-u_sunRadius, u_sunRadius, u_alt - atan(horizon));
    }
  }
  float a = u_opacity * (1.0 - vis);
  if (a <= 0.0) discard;
  fragColor = vec4(u_color * a, a);
}
`;
    }

    /** One R32F texture holding a rectangle of DEM tiles at one zoom (the view
     *  mosaic or the far-field one), filled slot by slot as tiles arrive. */
    class MosaicTexture {
        constructor(tileSize) {
            this.tileSize = tileSize;
            this.layout = null;
            this.texture = null;
            this.uploaded = [];
            this.maxElev = -Infinity;
        }
        get ready() {
            return !!this.texture && !!this.layout && this.maxElev > -Infinity;
        }
        get width() {
            return this.layout ? this.layout.nx * this.tileSize : 0;
        }
        get height() {
            return this.layout ? this.layout.ny * this.tileSize : 0;
        }
        slotKeys() {
            var l = this.layout;
            if (!l) return [];
            var keys = [];
            for (var j = 0; j < l.ny; j++) {
                for (var i = 0; i < l.nx; i++) keys.push(l.z + '/' + wrapX(l.x0 + i, l.z) + '/' + (l.y0 + j));
            }
            return keys;
        }
        /** A new rectangle: the texture is kept when the size matches; slots
         *  whose tile is not decoded yet start as no data. */
        setLayout(gl, layout, nodataTile, hasGrid) {
            var n = this.tileSize;
            var prev = this.layout;
            var sameSize = !!prev && prev.nx === layout.nx && prev.ny === layout.ny;
            this.layout = layout;
            this.uploaded = new Array(layout.nx * layout.ny).fill(false);
            if (!this.texture || !sameSize) {
                if (this.texture) gl.deleteTexture(this.texture);
                this.texture = gl.createTexture();
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, this.texture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, layout.nx * n, layout.ny * n);
            }
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            for (var j = 0; j < layout.ny; j++) {
                for (var i = 0; i < layout.nx; i++) {
                    var key = layout.z + '/' + wrapX(layout.x0 + i, layout.z) + '/' + (layout.y0 + j);
                    if (!hasGrid(key)) gl.texSubImage2D(gl.TEXTURE_2D, 0, i * n, j * n, n, n, gl.RED, gl.FLOAT, nodataTile);
                }
            }
            this.maxElev = -Infinity;
        }
        /** Uploads the decoded tiles not in the texture yet; asks for the
         *  missing ones. Whether anything was uploaded. */
        update(gl, grids, fetch) {
            var l = this.layout;
            if (!l || !this.texture) return false;
            var any = false;
            var n = this.tileSize;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            for (var j = 0; j < l.ny; j++) {
                for (var i = 0; i < l.nx; i++) {
                    var slot = j * l.nx + i;
                    if (this.uploaded[slot]) continue;
                    var x = wrapX(l.x0 + i, l.z);
                    var y = l.y0 + j;
                    var grid = grids.get(l.z + '/' + x + '/' + y);
                    if (!grid) {
                        fetch(l.z, x, y);
                        continue;
                    }
                    gl.texSubImage2D(gl.TEXTURE_2D, 0, i * n, j * n, n, n, gl.RED, gl.FLOAT, grid.data);
                    this.uploaded[slot] = true;
                    if (grid.max > this.maxElev) this.maxElev = grid.max;
                    any = true;
                }
            }
            return any;
        }
        dispose(gl) {
            if (this.texture) gl.deleteTexture(this.texture);
            this.texture = null;
            this.layout = null;
        }
    }

    class ShadowLiveLayer {
        constructor(id, maplibre, store, options) {
            this.id = id;
            this.type = 'custom';
            this.renderingMode = '2d';
            this.maplibre = maplibre;
            this.store = store;
            this.options = options;
            this.tag = 'shadow-live';
            this.map = null;
            this.gl = null;
            this.disposed = false;
            this.failed = false;
            this.mapPrograms = new Map();
            this.terrainProgram = null;
            this.uniformCache = new Map();
            this.meshVao = null;
            this.emptyVao = null;
            this.meshBuffers = [];
            this.indexCount = 0;
            this.indexType = 0;
            this.maxSide = SHADOW_MOSAIC_MAX_SIDE;
            this.grids = new Map();
            this.pending = new Set();
            /* Slots whose tile and ancestors hold no data at all (key → when). */
            this.absent = new Map();
            this.view = new MosaicTexture(store.dem.tileSize);
            this.far = new MosaicTexture(store.dem.tileSize);
            this.nodataTile = null;
            this.revision = 0;
            this.loggedFetchError = false;
            this.loggedError = false;
            /* Set by the controller: this GPU cannot run the march. */
            this.onUnsupported = null;
        }

        /** Read by MapLibre once per frame: the draped terrain tiles are redrawn when it moves. */
        get terrainTileRevision() {
            return this.revision;
        }

        changed() {
            this.revision++;
            if (this.map && this.map.triggerRepaint) this.map.triggerRepaint();
        }

        /** Sun, opacity, soft edge: uniforms only. */
        updateOptions(patch) {
            Object.assign(this.options, patch);
            this.changed();
        }

        uniform(gl, program, name) {
            var cache = this.uniformCache.get(program);
            if (!cache) this.uniformCache.set(program, (cache = new Map()));
            if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
            return cache.get(name);
        }

        /** The renderer cannot do its work on this GPU: once, and the caller is
         *  told, so the tiles renderer draws the shadows instead (the
         *  reference's fail() → onUnsupported → the shadow:// raster layer). */
        fail(where, err) {
            if (this.failed) return;
            this.failed = true;
            console.error('[' + this.tag + '] ' + where + ' failed — falling back to the shadow tiles:', err);
            if (typeof this.onUnsupported === 'function') {
                try {
                    this.onUnsupported(where + ': ' + ((err && err.message) || err));
                } catch (e) {
                    /* a listener that throws never blocks the fallback */
                }
            }
        }

        onAdd(map, gl) {
            this.map = map;
            this.gl = gl;
            try {
                this.maxSide = Math.min(SHADOW_MOSAIC_MAX_SIDE, gl.getParameter(gl.MAX_TEXTURE_SIZE));
                var mesh = this.maplibre.createTileMesh({ granularity: MESH_GRANULARITY });
                this.meshVao = gl.createVertexArray();
                gl.bindVertexArray(this.meshVao);
                var vertexBuffer = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
                gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.SHORT, false, 0, 0);
                var indexBuffer = gl.createBuffer();
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
                this.indexType = mesh.uses32bitIndices ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
                this.indexCount = mesh.indices.byteLength / (mesh.uses32bitIndices ? 4 : 2);
                gl.bindVertexArray(null);
                this.meshBuffers = [vertexBuffer, indexBuffer];
                this.emptyVao = gl.createVertexArray();
                this.terrainProgram = compileProgram(gl, TERRAIN_TILE_VERT, shadowFragmentShader(), this.tag);
            } catch (err) {
                this.fail('onAdd()', err);
            }
        }

        onRemove(map, gl) {
            this.disposed = true;
            this.view.dispose(gl);
            this.far.dispose(gl);
            this.mapPrograms.forEach(function (program) {
                gl.deleteProgram(program);
            });
            this.mapPrograms.clear();
            if (this.terrainProgram) gl.deleteProgram(this.terrainProgram);
            this.terrainProgram = null;
            this.uniformCache.clear();
            for (var b = 0; b < this.meshBuffers.length; b++) gl.deleteBuffer(this.meshBuffers[b]);
            this.meshBuffers = [];
            if (this.meshVao) gl.deleteVertexArray(this.meshVao);
            if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
            this.meshVao = this.emptyVao = null;
            this.grids.clear();
            this.pending.clear();
            this.gl = null;
            this.map = null;
        }

        fetchGrid(z, x, y) {
            var key = z + '/' + x + '/' + y;
            if (this.pending.has(key) || this.grids.has(key)) return;
            var gone = this.absent.get(key);
            if (gone && Date.now() - gone < RETRY_MS) return;
            this.absent.delete(key);
            this.pending.add(key);
            var self = this;
            var signal = this.store.signal && this.store.signal.signal;
            fetchTileGridDeep(this.store.dem, z, x, y, signal)
                .then(function (grid) {
                    self.pending.delete(key);
                    if (self.disposed) return;
                    if (grid) {
                        self.grids.set(key, grid);
                        self.pruneGrids();
                        /* The mosaic is uploaded in prerender(); bumping here makes
                         * the frame that uploads it redraw the draped tiles too. */
                        self.changed();
                    } else {
                        /* Neither this tile nor an ancestor has data: a mosaic
                         * slot that is empty for good, not one still loading. */
                        self.absent.set(key, Date.now());
                    }
                })
                .catch(function (err) {
                    self.pending.delete(key);
                    if (err && err.name !== 'AbortError' && !self.disposed && !self.loggedFetchError) {
                        self.loggedFetchError = true;
                        console.error('[shadow-live] DEM tile fetch failed (' + key + ')', err);
                    }
                });
        }

        hasGrid(key) {
            return this.grids.has(key);
        }

        /** Drops the oldest decoded tiles outside both mosaics. */
        pruneGrids() {
            if (this.grids.size <= this.maxGrids()) return;
            var keep = new Set(this.view.slotKeys().concat(this.far.slotKeys()));
            for (var key of this.grids.keys()) {
                if (this.grids.size <= this.maxGrids()) break;
                if (!keep.has(key)) this.grids.delete(key);
            }
        }

        maxGrids() {
            return (this.options.maxTiles || SHADOW_MOSAIC_MAX_TILES) + (this.options.farField === false ? 0 : FAR_MAX_TILES) + 16;
        }

        /** Once per frame, before any draw: picks the mosaics for the view,
         *  fetches their missing tiles and uploads the ones that arrived. */
        updateMosaics(gl) {
            var map = this.map;
            if (!map) return;
            var b = map.getBounds();
            var nw = lngLatToMercator(b.getWest(), b.getNorth());
            var se = lngLatToMercator(b.getEast(), b.getSouth());
            var bounds = { x0: nw[0], y0: nw[1], x1: se[0], y1: se[1] };
            /* A chosen area: the mosaic covers it, not the whole view. */
            var disc = discOf(this.options.area);
            if (disc) bounds = { x0: disc.x - disc.r, y0: disc.y - disc.r, x1: disc.x + disc.r, y1: disc.y + disc.r };
            var dem = this.store.dem;
            var opts = {
                minzoom: dem.minzoom || 0,
                maxzoom: dem.maxzoom == null ? 22 : dem.maxzoom,
                maxSide: this.maxSide,
                maxTiles: this.options.maxTiles
            };
            var needed = chooseMosaicLayout(
                bounds,
                map.getZoom(),
                dem.tileSize,
                Object.assign({}, opts, { margin: disc ? 0 : 1, preferZ: this.view.layout ? this.view.layout.z : undefined })
            );
            if (!needed) return;
            var n = dem.tileSize;
            if (!this.nodataTile || this.nodataTile.length !== n * n) this.nodataTile = new Float32Array(n * n).fill(NODATA);
            var self = this;
            /* The mosaics are uploaded exactly as stored. The reference sets
             * these three flags, reads the old ones back and puts them back;
             * nothing is read back here, because MapLibre marks its cached state
             * dirty after prerender() and at the start of every frame, and a
             * state query is a synchronous round trip to the GPU process. */
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
            /* Every upload here follows a revision bump made before this frame
             * (a new layout, or a tile arriving between frames), so the draped
             * tiles were already released for it — no further bump. */
            if (!this.view.layout || !layoutContains(this.view.layout, needed)) {
                // A second tile of slack where it fits, so small pans keep the mosaic.
                var roomy = chooseMosaicLayout(bounds, map.getZoom(), dem.tileSize, Object.assign({}, opts, { margin: disc ? 0 : 2, preferZ: needed.z }));
                this.view.setLayout(gl, roomy && roomy.z === needed.z ? roomy : needed, this.nodataTile, function (key) {
                    return self.hasGrid(key);
                });
                this.revision++;
            }
            this.view.update(gl, this.grids, function (z, x, y) {
                self.fetchGrid(z, x, y);
            });
            // The far field, around the view mosaic as laid out: kept while it
            // still holds a one-tile margin around it, else laid out anew.
            var farOpts = { minzoom: dem.minzoom || 0, maxSide: this.maxSide, maxTiles: this.options.farMaxTiles };
            var farNeeded = this.options.farField === false || disc ? null : chooseFarLayout(this.view.layout, dem.tileSize, farOpts);
            if (!farNeeded) {
                if (this.far.layout) {
                    this.far.dispose(gl);
                    this.revision++;
                }
            } else {
                var farMin = chooseFarLayout(this.view.layout, dem.tileSize, Object.assign({}, farOpts, { margin: 1 }));
                if (!this.far.layout || !farMin || !layoutContains(this.far.layout, farMin)) {
                    this.far.setLayout(gl, farNeeded, this.nodataTile, function (key) {
                        return self.hasGrid(key);
                    });
                    this.revision++;
                }
                this.far.update(gl, this.grids, function (z, x, y) {
                    self.fetchGrid(z, x, y);
                });
            }
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, null);
        }

        /** View-mosaic uv of the NW and SE corners of tile (z, x unwrapped, y). */
        uvRect(z, x, y) {
            var l = this.view.layout;
            var k = Math.pow(2, l.z - z);
            var gx = x * k;
            // A whole-world mosaic: bring the tile into the mosaic's own world copy.
            var s = Math.pow(2, l.z);
            if (l.nx === s) gx = ((((gx - l.x0) % s) + s) % s) + l.x0;
            var gy = y * k;
            return [(gx - l.x0) / l.nx, (gy - l.y0) / l.ny, (gx + k - l.x0) / l.nx, (gy + k - l.y0) / l.ny];
        }

        isReady() {
            return !this.failed && this.view.ready;
        }

        setShadingUniforms(gl, program) {
            var l = this.view.layout;
            var n = this.store.dem.tileSize;
            var u = (name) => this.uniform(gl, program, name);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, this.view.texture);
            gl.uniform1i(u('u_mosaic'), 0);
            var disc = discOf(this.options.area);
            var s = Math.pow(2, l.z);
            gl.uniform2f(u('u_discCentre'), disc ? (disc.x * s - l.x0) / l.nx : 0, disc ? (disc.y * s - l.y0) / l.ny : 0);
            gl.uniform2f(u('u_discRadius'), disc ? (disc.r * s) / l.nx : 0, disc ? (disc.r * s) / l.ny : 0);
            gl.uniform2f(u('u_size'), this.view.width, this.view.height);
            gl.uniform1f(u('u_mercY0'), l.y0 / Math.pow(2, l.z));
            gl.uniform1f(u('u_mercPerTexel'), 1 / (n * Math.pow(2, l.z)));
            gl.uniform1f(u('u_fineMax'), this.view.maxElev);
            var hasFar = this.far.ready;
            var fl = this.far.layout;
            gl.activeTexture(gl.TEXTURE1);
            // Something R32F is bound either way; the shader reads it only with u_hasFar.
            gl.bindTexture(gl.TEXTURE_2D, hasFar ? this.far.texture : this.view.texture);
            gl.uniform1i(u('u_far'), 1);
            gl.uniform1i(u('u_hasFar'), hasFar ? 1 : 0);
            if (hasFar && fl) {
                var t = farTransform(l, fl, n);
                gl.uniform2f(u('u_farSize'), this.far.width, this.far.height);
                gl.uniform1f(u('u_farScale'), t.scale);
                gl.uniform2f(u('u_farOffset'), t.offsetX, t.offsetY);
                gl.uniform1f(u('u_farMercY0'), fl.y0 / Math.pow(2, fl.z));
                gl.uniform1f(u('u_farMercPerTexel'), 1 / (n * Math.pow(2, fl.z)));
            }
            gl.uniform1f(u('u_allMax'), Math.max(this.view.maxElev, hasFar ? this.far.maxElev : -Infinity));
            gl.activeTexture(gl.TEXTURE0);
            var step = sunStepVector(this.options.azimuthDeg);
            gl.uniform2f(u('u_sunStep'), step[0], step[1]);
            gl.uniform1f(u('u_alt'), (this.options.altitudeDeg * Math.PI) / 180);
            gl.uniform1f(u('u_sunRadius'), this.options.soft === false ? 0 : (SUN_RADIUS_DEG * Math.PI) / 180);
            gl.uniform1f(u('u_curv'), CURVATURE_PER_M2);
            gl.uniform1f(u('u_opacity'), Math.max(0, Math.min(1, this.options.opacity)));
            gl.uniform3f(u('u_color'), this.options.color[0], this.options.color[1], this.options.color[2]);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }

        prerender(gl) {
            if (this.failed || !this.map) return;
            try {
                this.updateMosaics(gl);
            } catch (err) {
                this.fail('prerender()', err);
            }
        }

        /** Terrain on: the shadows of one terrain tile into its render target. */
        renderToTerrainTile(gl, input) {
            var program = this.terrainProgram;
            if (!program || !this.emptyVao || !this.isReady()) return;
            try {
                var c = input.tileID.canonical;
                var x = c.x + (input.tileID.wrap || 0) * Math.pow(2, c.z);
                gl.useProgram(program);
                gl.bindVertexArray(this.emptyVao);
                this.setShadingUniforms(gl, program);
                gl.uniform4f(this.uniform(gl, program, 'u_rect'), -1, 1, 1, -1);
                gl.uniform4fv(this.uniform(gl, program, 'u_uvRect'), this.uvRect(c.z, x, c.y));
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            } catch (err) {
                this.fail('renderToTerrainTile()', err);
            } finally {
                gl.bindVertexArray(null);
                gl.useProgram(null);
                this.unbindTextures(gl);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            }
        }

        /** The mosaics are bound on units 0 and 1 for the march: leave them. */
        unbindTextures(gl) {
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, null);
        }

        /** Terrain off: the view mosaic's loaded tiles, flat. */
        render(gl, args) {
            if (!this.meshVao || !this.isReady()) return;
            try {
                var self = this;
                var program = this.mapPrograms.get(args.shaderData.variantName);
                if (!program) {
                    program = compileProgram(
                        gl,
                        mapTileVertexShader(args.shaderData.vertexShaderPrelude, args.shaderData.define),
                        shadowFragmentShader(),
                        this.tag
                    );
                    this.mapPrograms.set(args.shaderData.variantName, program);
                }
                var l = this.view.layout;
                var s = Math.pow(2, l.z);
                // A whole-world mosaic (x0 = 0) is drawn on the world copy under the view's centre.
                var wrapShift = l.nx === s && this.map ? Math.floor(lngLatToMercator(this.map.getCenter().lng, 0)[0]) : 0;
                gl.useProgram(program);
                gl.bindVertexArray(this.meshVao);
                gl.disable(gl.DEPTH_TEST);
                gl.disable(gl.STENCIL_TEST);
                this.setShadingUniforms(gl, program);
                var u = function (name) {
                    return self.uniform(gl, program, name);
                };
                for (var j = 0; j < l.ny; j++) {
                    for (var i = 0; i < l.nx; i++) {
                        if (!this.view.uploaded[j * l.nx + i]) continue;
                        var ux = l.x0 + i;
                        var canonical = { z: l.z, x: wrapX(ux, l.z), y: l.y0 + j };
                        var p = args.getProjectionData({
                            tileID: { canonical: canonical, wrap: Math.floor(ux / s) + wrapShift },
                            applyGlobeMatrix: true
                        });
                        gl.uniformMatrix4fv(u('u_projection_matrix'), false, p.mainMatrix);
                        gl.uniform4fv(u('u_projection_tile_mercator_coords'), p.tileMercatorCoords);
                        gl.uniform4fv(u('u_projection_clipping_plane'), p.clippingPlane);
                        gl.uniform1f(u('u_projection_transition'), p.projectionTransition);
                        gl.uniformMatrix4fv(u('u_projection_fallback_matrix'), false, p.fallbackMatrix);
                        gl.uniform4f(u('u_uvRect'), i / l.nx, j / l.ny, (i + 1) / l.nx, (j + 1) / l.ny);
                        gl.drawElements(gl.TRIANGLES, this.indexCount, this.indexType, 0);
                    }
                }
            } catch (err) {
                this.fail('render()', err);
            } finally {
                gl.bindVertexArray(null);
                gl.useProgram(null);
                this.unbindTextures(gl);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            }
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  THE CPU TWIN — what the shadow shader does, for the tests
     * ═══════════════════════════════════════════════════════════════════════ */
    /** Bilinear elevation at continuous texel coords (centres at i + 0.5), edge-clamped. */
    function bilinearAt(grid, w, h, px, py) {
        var bx = px - 0.5;
        var by = py - 0.5;
        var ix = Math.floor(bx);
        var iy = Math.floor(by);
        var fx = bx - ix;
        var fy = by - iy;
        var t = function (x, y) {
            return grid[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
        };
        var top = t(ix, iy) * (1 - fx) + t(ix + 1, iy) * fx;
        var bottom = t(ix, iy + 1) * (1 - fx) + t(ix + 1, iy + 1) * fx;
        return top * (1 - fy) + bottom * fy;
    }

    function texelGroundMeters(mercY, mercPerTexel) {
        return (MERCATOR_EQUATOR_M * mercPerTexel) / Math.cosh(Math.PI * (1 - 2 * mercY));
    }

    function boxExitDistance(px, py, sx, sy, w, h) {
        var tx = sx > 0 ? (w - 0.5 - px) / sx : sx < 0 ? (0.5 - px) / sx : Infinity;
        var ty = sy > 0 ? (h - 0.5 - py) / sy : sy < 0 ? (0.5 - py) / sy : Infinity;
        return Math.max(0, Math.min(tx, ty));
    }

    /**
     * Fraction of the sun visible from the fragment at texel coords (px, py)
     * of the view mosaic `fine`: 0 in shadow, 1 lit, in between in a soft
     * edge. Line for line what shadowFragmentShader()'s main() does.
     *
     * @param {{data: Float32Array, w: number, h: number, mercY0: number, mercPerTexel: number, maxElev: number}} fine
     * @param {{azimuthDeg: number, altitudeDeg: number, sunRadiusDeg?: number, curvature?: number,
     *          far?: {grid: object, scale: number, offsetX: number, offsetY: number}, growth?: number, maxSteps?: number}} o
     */
    function sunVisibilityCpu(fine, px, py, o) {
        var deg = Math.PI / 180;
        var r = (o.sunRadiusDeg == null ? 0 : o.sunRadiusDeg) * deg;
        var alt = o.altitudeDeg * deg;
        if (alt + r <= 0) return 0;
        var growth = o.growth == null ? SHADOW_STEP_GROWTH : o.growth;
        var maxSteps = o.maxSteps == null ? SHADOW_MAX_STEPS : o.maxSteps;
        var curv = o.curvature == null ? 0 : o.curvature;
        var tanLo = Math.tan(Math.min(MAX_ALT_RAD, alt - r));
        var tanHi = Math.tan(Math.min(MAX_ALT_RAD, alt + r));
        var step = sunStepVector(o.azimuthDeg);
        var sx = step[0];
        var sy = step[1];
        var h0 = bilinearAt(fine.data, fine.w, fine.h, px, py);
        var allMax = Math.max(fine.maxElev, o.far ? o.far.grid.maxElev : -Infinity);
        var mpt0 = texelGroundMeters(fine.mercY0 + py * fine.mercPerTexel, fine.mercPerTexel);
        var horizon = 0;
        var blocked = false;
        var above = false;
        var dExit = boxExitDistance(px, py, sx, sy, fine.w, fine.h);
        var d = 0;
        for (var i = 0; i < maxSteps; i++) {
            d += Math.max(1, d * growth);
            if (d > dExit) break;
            var dm = d * mpt0;
            var drop = dm * dm * curv;
            var ray = h0 + dm * tanLo + drop;
            if (ray > fine.maxElev) {
                above = ray > allMax;
                break;
            }
            var e = (bilinearAt(fine.data, fine.w, fine.h, px + sx * d, py + sy * d) - h0 - drop) / dm;
            if (e > horizon) {
                horizon = e;
                if (horizon > tanHi) {
                    blocked = true;
                    break;
                }
            }
        }
        if (!blocked && !above && o.far) {
            var g = o.far.grid;
            var t = dExit * o.far.scale;
            var farDm = dExit * mpt0;
            var cx = px * o.far.scale + o.far.offsetX;
            var cy = py * o.far.scale + o.far.offsetY;
            for (var k = 0; k < maxSteps; k++) {
                var stp = Math.max(1, t * growth);
                t += stp;
                var qx = cx + sx * t;
                var qy = cy + sy * t;
                if (qx < 0.5 || qy < 0.5 || qx > g.w - 0.5 || qy > g.h - 0.5) break;
                farDm += stp * texelGroundMeters(g.mercY0 + (qy - 0.5 * sy * stp) * g.mercPerTexel, g.mercPerTexel);
                var farDrop = farDm * farDm * curv;
                if (h0 + farDm * tanLo + farDrop > allMax) break;
                var fe = (bilinearAt(g.data, g.w, g.h, qx, qy) - h0 - farDrop) / farDm;
                if (fe > horizon) {
                    horizon = fe;
                    if (horizon > tanHi) {
                        blocked = true;
                        break;
                    }
                }
            }
        }
        if (blocked) return 0;
        if (r <= 0) return horizon > Math.tan(alt) ? 0 : 1;
        var x = Math.min(1, Math.max(0, (alt - Math.atan(horizon) + r) / (2 * r)));
        return x * x * (3 - 2 * x);
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  CONTROLLER — one layer per effect, mounted while that effect is on
     * -----------------------------------------------------------------------
     *  The reference's wrappers (MatcapLiveGlLayer.tsx, PhongLiveGlLayer.tsx,
     *  ShadowLiveGlLayer.tsx) mount a layer when its effect is enabled, remove
     *  it when it is not, retry on the next frame while the map refuses
     *  addLayer, put a layer a style reload dropped back, and — for the
     *  shadows — hand the effect to the raster layer when the GPU cannot run
     *  the march. That is what this does, in plain script code.
     * ═══════════════════════════════════════════════════════════════════════ */
    function matcapUrl(base, id) {
        /* images/terrain/: matcap-normal-sphere.png, matcap-duotone-sphere.png, <id>.jpg */
        var file = id === 'normal_sphere' || id === 'duotone_sphere' ? 'matcap-' + id.replace(/_/g, '-') + '.png' : id + '.jpg';
        var path = base + file;
        try {
            return new URL(path, root.document.baseURI).href;
        } catch (e) {
            return path;
        }
    }

    /**
     * @param {object} maplibre  the MapLibre namespace (createTileMesh)
     * @param {object} map       the MapLibre map the layers are added to
     * @param {object} options   { dem: { template, encoding, tileSize, minzoom, maxzoom, load? },
     *                             imagesBase, maxTextures, maxTiles, farField, decodedBytes,
     *                             onUnsupported(name, reason), onChange(mounted) }
     */
    function create(maplibre, map, options) {
        var opts = options || {};
        var dem = opts.dem;
        if (!dem || !dem.template) throw new Error('live lighting needs a DEM template');
        var gl = null;
        try {
            gl = map.getCanvas().getContext('webgl2');
        } catch (e) {
            gl = null;
        }
        if (!gl) throw new Error('live lighting needs WebGL2');
        if (!maplibre || typeof maplibre.createTileMesh !== 'function') {
            throw new Error('live lighting needs MapLibre 6.13 or newer');
        }
        if (opts.decodedBytes) decodedBudget = opts.decodedBytes;
        var store = new DemTextures(gl, dem, opts.maxTextures);
        var base = opts.imagesBase || 'images/terrain/';
        var order = ['matcap', 'phong', 'shadow'];
        var IDS = { matcap: 'm3d-live-matcap', phong: 'm3d-live-phong', shadow: 'm3d-live-shadow' };
        var layers = { matcap: null, phong: null, shadow: null }; /* the mounted instances */
        var patches = { matcap: null, phong: null, shadow: null }; /* what each was last told */
        var signatures = { matcap: null, phong: null, shadow: null };
        var wanted = { matcap: false, phong: false, shadow: false };
        var unsupported = { matcap: false, phong: false, shadow: false };
        var disposed = false;
        var raf = 0;
        var retries = 0;
        var MAX_RETRIES = 120;

        /** A layer was added or removed: the caller stacks its layers again.
         *  Only then — a pass that mounts and removes nothing (the light
         *  slider moving, every 50 ms) must not wake the caller, which would
         *  ask for another pass, and another. A layer that was dropped by a
         *  style reload and put back is a new layer at the top of the map:
         *  the set of names is the same, the order is not. */
        var generation = 0;
        var lastTold = '';
        function notify() {
            var stamp = generation + '|' + mounted();
            if (stamp === lastTold) return;
            lastTold = stamp;
            if (typeof opts.onChange !== 'function') return;
            try {
                opts.onChange(mounted());
            } catch (e) {
                /* a listener that throws never blocks the layers */
            }
        }

        function make(name) {
            if (name === 'matcap')
                return new MatcapLiveLayer(IDS.matcap, maplibre, store, {
                    matcapUrl: '',
                    rotationDeg: 0,
                    exaggeration: 1,
                    opacity: 1,
                    lightRelativeToCamera: true
                });
            if (name === 'phong')
                return new PhongLiveLayer(IDS.phong, maplibre, store, {
                    lightDir: 315,
                    lightAlt: 45,
                    lightRelativeToCamera: true,
                    lightColor: [1, 1, 1],
                    extraLights: [],
                    ambient: 0.35,
                    shininess: 32,
                    diffuseStrength: 0.8,
                    specularStrength: 0.2,
                    fresnelStrength: 0,
                    fresnelPower: 3,
                    fresnelDark: false,
                    exaggeration: 1,
                    opacity: 1
                });
            var shadow = new ShadowLiveLayer(IDS.shadow, maplibre, store, {
                azimuthDeg: 315,
                altitudeDeg: 45,
                opacity: 0.6,
                soft: true,
                color: [0, 0, 0],
                farField: opts.farField !== false,
                maxTiles: opts.maxTiles,
                farMaxTiles: opts.farMaxTiles
            });
            shadow.onUnsupported = function (reason) {
                giveUp('shadow', reason);
            };
            return shadow;
        }

        /** This GPU cannot run the effect: the layer goes, and the caller is
         *  told once so the tiles renderer draws it instead. */
        function giveUp(name, reason) {
            if (unsupported[name]) return;
            unsupported[name] = true;
            wanted[name] = false;
            unmount(name);
            if (typeof opts.onUnsupported === 'function') {
                try {
                    opts.onUnsupported(name, String(reason || 'unsupported'));
                } catch (e) {
                    /* a listener that throws never blocks the fallback */
                }
            }
        }

        /** The layer of an effect that is on, added when it is not there yet. */
        function mount(name) {
            var layer = layers[name];
            if (layer && map.getLayer(layer.id)) return layer;
            layers[name] = null;
            generation += 1;
            /* A layer of that id nobody owns (one a controller before this left
             * behind): the same id cannot be added twice. */
            try {
                if (map.getLayer(IDS[name])) map.removeLayer(IDS[name]);
            } catch (e) {
                /* the map is going away */
            }
            layer = make(name);
            try {
                map.addLayer(layer);
            } catch (error) {
                /* onAdd may have run half way: the style may hold the layer. */
                try {
                    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
                } catch (e) {
                    /* ignore */
                }
                var message = String((error && error.message) || error);
                /* A style that is still loading refuses addLayer: the next
                 * frame tries again. Anything else is this GPU's answer. */
                if (!/not done loading|is not loaded|style is not/i.test(message)) giveUp(name, message);
                return null;
            }
            if (!map.getLayer(layer.id)) return null;
            /* The shadow layer tells the controller itself when its shader is
             * refused, from inside onAdd: it was added, and it goes again. */
            if (layer.failed || layer.disposed || unsupported[name]) {
                store.forget(layer);
                try {
                    map.removeLayer(layer.id);
                } catch (e) {
                    /* the map is going away */
                }
                notify();
                return null;
            }
            layers[name] = layer;
            signatures[name] = null;
            notify();
            return layer;
        }

        function unmount(name) {
            var layer = layers[name];
            layers[name] = null;
            signatures[name] = null;
            if (!layer) return;
            generation += 1;
            store.forget(layer);
            try {
                if (map.getLayer(layer.id)) map.removeLayer(layer.id);
            } catch (e) {
                /* the map is going away */
            }
            notify();
        }

        /** A style that was not ready yet: try again on the next frame. */
        function retry() {
            if (disposed || raf || retries >= MAX_RETRIES) return;
            if (typeof root.requestAnimationFrame !== 'function') return;
            raf = root.requestAnimationFrame(function () {
                raf = 0;
                retries += 1;
                if (disposed) return;
                order.forEach(function (name) {
                    if (wanted[name] && !layers[name]) mount(name);
                });
            });
        }

        /** A style reload dropped a layer that is still wanted: put it back. */
        function reattach() {
            if (disposed) return;
            order.forEach(function (name) {
                var layer = layers[name];
                if (!wanted[name] || (layer && map.getLayer(layer.id))) return;
                layers[name] = null;
                layer = mount(name);
                if (layer && patches[name]) {
                    layer.updateOptions(patches[name]);
                    signatures[name] = JSON.stringify(patches[name]);
                }
            });
            notify();
        }

        /** One effect: on → mounted and told its parameters; off → removed. */
        function set(name, on, patch) {
            if (disposed) return;
            if (!on || unsupported[name]) {
                wanted[name] = false;
                if (layers[name]) unmount(name);
                return;
            }
            wanted[name] = true;
            var layer = layers[name];
            if (!layer || !map.getLayer(layer.id)) {
                layer = mount(name);
                if (!layer) {
                    retry();
                    return;
                }
            }
            patches[name] = patch;
            var next = JSON.stringify(patch);
            if (signatures[name] === next) return;
            signatures[name] = next;
            layer.updateOptions(patch);
        }

        /** Applies a lighting snapshot (js/visualization-modes.js → lighting3D()). */
        function apply(snapshot) {
            if (disposed) return false;
            var master = snapshot && snapshot.enabled ? Math.max(0, Math.min(1, num(snapshot.master, 1))) : 0;
            var on = !!snapshot && !!snapshot.enabled && master > 0;
            var m = (snapshot && snapshot.matcap) || {};
            var p = (snapshot && snapshot.phong) || {};
            var s = (snapshot && snapshot.shadow) || {};
            var area = (snapshot && snapshot.area) || null;
            var effect = function (v) {
                return Math.max(0, Math.min(1, (num(v, 100) / 100) * master));
            };
            set('matcap', on && !!m.enabled, {
                area: area,
                matcapUrl: matcapUrl(base, m.material || 'clay_studio'),
                rotationDeg: num(m.azimuth, 0),
                exaggeration: num(m.exaggeration, 1),
                opacity: effect(m.opacity),
                lightRelativeToCamera: !!m.camera
            });
            var count = Math.max(1, Math.min(3, Math.round(num(p.count, 1))));
            var extra = [];
            if (count > 1) extra.push({ dir: num(p.azimuth2, 45), alt: num(p.altitude2, 35), color: hexToRgb(p.color2) });
            if (count > 2) extra.push({ dir: num(p.azimuth3, 135), alt: num(p.altitude3, 35), color: hexToRgb(p.color3) });
            set('phong', on && !!p.enabled, {
                area: area,
                lightDir: num(p.azimuth, 315),
                lightAlt: num(p.altitude, 45),
                lightRelativeToCamera: !!p.camera,
                lightColor: hexToRgb(p.color),
                extraLights: extra,
                ambient: num(p.ambient, 0.35),
                shininess: num(p.gloss, 32),
                diffuseStrength: num(p.diffuse, 0.8),
                specularStrength: num(p.specular, 0.2),
                fresnelStrength: num(p.rim, 0),
                fresnelPower: num(p.falloff, 3),
                fresnelDark: !!p.dark,
                exaggeration: num(p.exaggeration, 1),
                opacity: effect(p.opacity)
            });
            /* Tiles (CPU) is the other renderer of the panel: no live layer. */
            set('shadow', on && !!s.enabled && s.renderer !== 'tiles', {
                area: area,
                azimuthDeg: num(s.azimuth, 315),
                altitudeDeg: num(s.altitude, 45),
                opacity: effect(s.opacity),
                soft: s.soft !== false,
                color: hexToRgb(s.color || '#000000')
            });
            return true;
        }

        function hide() {
            if (disposed) return;
            order.forEach(function (name) {
                wanted[name] = false;
                unmount(name);
            });
        }

        function dispose() {
            if (disposed) return;
            disposed = true;
            if (raf && typeof root.cancelAnimationFrame === 'function') root.cancelAnimationFrame(raf);
            raf = 0;
            if (typeof map.off === 'function') map.off('styledata', reattach);
            order.forEach(function (name) {
                wanted[name] = false;
                unmount(name);
            });
            store.dispose();
        }

        function mounted() {
            return order
                .filter(function (name) {
                    return !!layers[name] && !!map.getLayer(layers[name].id);
                })
                .join(',');
        }

        function stats() {
            var s = {
                mounted: mounted(),
                textures: store.entries.size,
                pending: store.pending.size,
                shadowGrids: 0,
                viewMosaic: null,
                farMosaic: null,
                revisions: { matcap: 0, phong: 0, shadow: 0 },
                unsupported: { matcap: unsupported.matcap, phong: unsupported.phong, shadow: unsupported.shadow }
            };
            order.forEach(function (name) {
                if (layers[name]) s.revisions[name] = layers[name].revision;
            });
            if (layers.shadow) {
                s.shadowGrids = layers.shadow.grids.size;
                s.viewMosaic = layers.shadow.view.layout;
                s.farMosaic = layers.shadow.far.layout;
            }
            return s;
        }

        if (typeof map.on === 'function') map.on('styledata', reattach);

        return {
            ids: function () {
                return order.map(function (name) {
                    return IDS[name];
                });
            },
            layers: layers,
            apply: apply,
            hide: hide,
            dispose: dispose,
            stats: stats,
            /** The effects this GPU could not run: the tiles renderer draws them. */
            fallback: function () {
                return { matcap: unsupported.matcap, phong: unsupported.phong, shadow: unsupported.shadow };
            },
            mounted: mounted
        };
    }

    var api = {
        VERSION: '2026-12-23-live-lighting-v3',
        create: create,
        /* exposed for the tests: the pure parts of the shadow renderer */
        _math: {
            chooseMosaicLayout: chooseMosaicLayout,
            layoutContains: layoutContains,
            chooseFarLayout: chooseFarLayout,
            farTransform: farTransform,
            sunStepVector: sunStepVector,
            lngLatToMercator: lngLatToMercator,
            bilinearAt: bilinearAt,
            texelGroundMeters: texelGroundMeters,
            boxExitDistance: boxExitDistance,
            sunVisibilityCpu: sunVisibilityCpu,
            shadowStepsToReach: shadowStepsToReach,
            SHADOW_STEP_GROWTH: SHADOW_STEP_GROWTH,
            SHADOW_MAX_STEPS: SHADOW_MAX_STEPS,
            SHADOW_MOSAIC_MAX_SIDE: SHADOW_MOSAIC_MAX_SIDE,
            SHADOW_MOSAIC_MAX_TILES: SHADOW_MOSAIC_MAX_TILES,
            FAR_LEVELS: FAR_LEVELS,
            FAR_MAX_TILES: FAR_MAX_TILES,
            SUN_RADIUS_DEG: SUN_RADIUS_DEG,
            CURVATURE_PER_M2: CURVATURE_PER_M2
        },
        _dem: {
            fetchPaddedGrid: fetchPaddedGrid,
            fetchTileGrid: fetchTileGrid,
            fetchDecoded: fetchDecoded,
            decoded: decoded,
            get decodedBytes() {
                return decodedBytes;
            }
        }
    };
    root.DetectLabLiveLighting = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
