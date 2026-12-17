/* ==========================================================================
 * DetectLab Tools — the Animation tool's engine.
 *
 *   window.DetectLabToolsAnimation
 *     pure                      the maths: easing, camera at a progress, the
 *                               frame schedule, the runs of identical frames
 *     create(options)           the engine: poses, playback, 360° spin, field
 *                               of view, video export, the saved videos
 *
 * A pose is the 3D camera (centre, zoom, pitch, bearing, roll, vertical field
 * of view, the height of the camera's target) plus, in Complete mode, the
 * numeric state that is animated with it (terrain exaggeration, the light's
 * azimuth and altitude) and the satellite period (a discrete track: stepped
 * through, never interpolated). Playback flies pose 1 → pose 2 with a
 * smootherstep, one jumpTo per frame with the target height spelled out, so
 * the flight is a straight line that does not bob over the ridges.
 *
 * Export renders each run of identical frames once and holds it for the run's
 * length. MediaBunny (MP4/H.264) → WebCodecs (a bare .h264) → MediaRecorder
 * (WebM), whichever the browser can do. The 3D canvas is read inside the
 * frame that drew it (DetectLab keeps preserveDrawingBuffer off).
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/CameraUtilities.tsx, lib/keyframe-steps.ts and
 * lib/map-settle.ts.
 * ========================================================================== */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabToolsAnimation = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
    'use strict';

    var BASE = ((root && root.document && root.document.currentScript && root.document.currentScript.src) || '').replace(/[^/]*$/, 'vendor/');
    var CRUISE_DEG_PER_MS = 360 / 30000;
    var EASE_MS = 1500;
    var FOV_ANI_MS = 800;
    var DEFAULT_VFOV = 36.869898;
    var VFOV_MIN = 1;
    var VFOV_MAX = 150;
    var SAT_ORDER = ['2012', '2018', '2021', 'prezent'];
    var SAT_LABELS = { '2012': '2012', '2018': '2018', '2021': '2021', 'prezent': '2025' };
    var SAT_TRACK = 'sat-period';
    var VIDEO_PREFIX = 'video.';
    var EXPORT_RESOLUTIONS = [
        { label: 'Quick 360p 16:9', width: 640, height: 360 },
        { label: '720p 16:9', width: 1280, height: 720 },
        { label: '1080p FHD 16:9', width: 1920, height: 1080 },
        { label: '4K UHD 16:9', width: 3840, height: 2160 },
        { label: 'Native', width: 0, height: 0 },
        { label: '1080×1080 1:1', width: 1080, height: 1080 },
        { label: '2048×2048 1:1', width: 2048, height: 2048 }
    ];
    var RENDER_QUALITY_OPTIONS = [
        { value: 'quick', label: 'Quick (0 extra frames)', extraFrames: 0 },
        { value: 'normal', label: 'Normal (2 extra frames)', extraFrames: 2 },
        { value: 'hq', label: 'HQ (10 extra frames)', extraFrames: 10 }
    ];

    /* ── pure ───────────────────────────────────────────────────────────── */

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function smoothstep(t) { return t * t * (3 - 2 * t); }
    function smootherstep(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
    function lerp(a, b, t) { return a + (b - a) * t; }
    /** The short way round: 350° → 10° turns through north, not the long way. */
    function lerpAngle(a, b, t) {
        var d = ((b - a + 540) % 360) - 180;
        return a + d * t;
    }

    /** The camera at a raw progress (0..1): eased with a smootherstep. */
    function cameraAt(p1, p2, raw) {
        var t = smootherstep(clamp(Number.isFinite(raw) ? raw : 0, 0, 1));
        return {
            lng: lerp(p1.lng, p2.lng, t),
            lat: lerp(p1.lat, p2.lat, t),
            zoom: lerp(p1.zoom, p2.zoom, t),
            pitch: lerp(p1.pitch, p2.pitch, t),
            // Kept in [0, 360): the long way round is never taken, and the
            // far pose's bearing is its own, not 370 for 10.
            bearing: ((lerpAngle(p1.bearing, p2.bearing, t) % 360) + 360) % 360,
            roll: lerp(p1.roll || 0, p2.roll || 0, t),
            vfov: lerp(p1.vfov, p2.vfov, t)
        };
    }
    /** The numeric channels both poses carry, at the eased progress. */
    function numericAt(a, b, t) {
        var out = {};
        var left = a || {};
        var right = b || {};
        Object.keys(left).forEach(function (k) {
            if (k in right && Number.isFinite(left[k]) && Number.isFinite(right[k])) out[k] = lerp(left[k], right[k], t);
        });
        return out;
    }
    function eased(raw) { return smootherstep(clamp(Number.isFinite(raw) ? raw : 0, 0, 1)); }

    /** Frame count of an animation: duration × fps, at least one frame. */
    function frameSchedule(o) {
        var fps = o.fps > 0 && Number.isFinite(o.fps) ? o.fps : 30;
        var durationSec = Number.isFinite(o.durationSec) ? Math.max(0, o.durationSec) : 0;
        return { totalFrames: Math.max(1, Math.ceil(durationSec * fps)), durationSec: durationSec };
    }
    /** Progress of frame i of `total` (0 for the first, never 1). */
    function frameProgress(i, total) { return total > 0 ? i / total : 0; }
    /** Which step of an n-step range a linear progress shows: each step
     *  holds an equal share of the timeline, the last one reached at 1. */
    function stepAt(n, t) {
        if (n <= 0) return -1;
        return Math.min(n - 1, Math.floor(clamp(Number.isFinite(t) ? t : 0, 0, 1) * n));
    }
    /** The indices a stepping visits from one pick to another, in playing
     *  order: every value between the two, both ends included, backwards
     *  when the second pick is the older one. */
    function stepRange(values, from, to) {
        var a = values.findIndex(function (v) { return v.id === from; });
        var b = values.findIndex(function (v) { return v.id === to; });
        if (a === -1 || b === -1) return [];
        var out = [];
        for (var i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(i);
        return a <= b ? out : out.reverse();
    }
    /** True when some channel present in both records has a different value
     *  (NaN equals NaN: an unknown height on both poses stays unknown). */
    function channelsMove(a, b) {
        return Object.keys(a).some(function (k) {
            if (!(k in b)) return false;
            var x = a[k];
            var y = b[k];
            return x !== y && !(Number.isNaN(x) && Number.isNaN(y));
        });
    }
    /** True when anything continuous changes between the two poses: the
     *  camera, or — with the state animated — a numeric channel. A pair that
     *  only steps the satellite period shows the same picture between steps. */
    function posesMove(p1, p2, withState) {
        var keys = ['lng', 'lat', 'zoom', 'pitch', 'bearing', 'roll', 'vfov', 'elevation'];
        var cam = function (p) {
            var out = {};
            keys.forEach(function (k) { out[k] = p.pose[k]; });
            return out;
        };
        if (channelsMove(cam(p1), cam(p2))) return true;
        if (!withState) return false;
        var a = p1.numeric || {};
        var b = p2.numeric || {};
        return Object.keys(a).some(function (k) { return k in b && a[k] !== b[k]; });
    }
    /** Consecutive frames that show the same picture: rendered and captured
     *  once, then held for `length` frames. */
    function frameRuns(o) {
        var total = Math.max(0, Math.floor(o.totalFrames));
        if (o.moving) return Array.from({ length: total }, function (_, i) { return { start: i, length: 1 }; });
        var runs = [];
        var prev = '';
        for (var i = 0; i < total; i++) {
            var key = (o.stepLengths || []).map(function (n) { return stepAt(n, frameProgress(i, total)); }).join(',');
            if (runs.length && key === prev) runs[runs.length - 1].length++;
            else runs.push({ start: i, length: 1 });
            prev = key;
        }
        return runs;
    }
    /** A run's sample timing in seconds. */
    function runTiming(run, fps) { return { timestamp: run.start / fps, duration: run.length / fps }; }
    /** An H.264 level that holds a picture of this size (baseline profile). */
    function avcLevel(width, height) {
        var area = width * height;
        if (area <= 414720) return 'avc1.42E01E';
        if (area <= 983040) return 'avc1.42E014';
        if (area <= 2228224) return 'avc1.42E01F';
        if (area <= 8912896) return 'avc1.42E028';
        return 'avc1.42E033';
    }
    function resolutionOf(label) {
        return EXPORT_RESOLUTIONS.find(function (r) { return r.label === label; }) || EXPORT_RESOLUTIONS[2];
    }
    function qualityOf(value) {
        return RENDER_QUALITY_OPTIONS.find(function (q) { return q.value === value; }) || RENDER_QUALITY_OPTIONS[1];
    }

    var pure = {
        EXPORT_RESOLUTIONS: EXPORT_RESOLUTIONS,
        RENDER_QUALITY_OPTIONS: RENDER_QUALITY_OPTIONS,
        DEFAULT_VFOV: DEFAULT_VFOV,
        clamp: clamp,
        smoothstep: smoothstep,
        smootherstep: smootherstep,
        lerp: lerp,
        lerpAngle: lerpAngle,
        eased: eased,
        cameraAt: cameraAt,
        numericAt: numericAt,
        frameSchedule: frameSchedule,
        frameProgress: frameProgress,
        stepAt: stepAt,
        stepRange: stepRange,
        channelsMove: channelsMove,
        posesMove: posesMove,
        frameRuns: frameRuns,
        runTiming: runTiming,
        avcLevel: avcLevel,
        resolutionOf: resolutionOf,
        qualityOf: qualityOf
    };

    /* ── the engine ─────────────────────────────────────────────────────── */

    var FALLBACK_STORE = {
        get: function () { return Promise.resolve(undefined); },
        set: function () { return Promise.resolve(false); },
        remove: function () { return Promise.resolve(false); },
        keys: function () { return Promise.resolve([]); },
        prefs: { get: function (key, fallback) { return fallback; }, set: function () { return false; }, remove: function () {} }
    };

    function RafEngine(raf) {
        this.raf = raf;
        this.id = null;
        this.tick = null;
    }
    RafEngine.prototype.start = function (tick) {
        var self = this;
        this.stop();
        this.tick = tick;
        var loop = function (now) {
            if (!self.tick) return;
            var cont = false;
            try { cont = self.tick(now); } catch (error) {
                console.error('[Tools] animation:', error);
                cont = false;
            }
            if (cont && self.tick) self.id = self.raf.request(loop);
            else {
                self.id = null;
                self.tick = null;
            }
        };
        this.id = this.raf.request(loop);
    };
    RafEngine.prototype.stop = function () {
        if (this.id !== null) this.raf.cancel(this.id);
        this.id = null;
        this.tick = null;
    };
    RafEngine.prototype.running = function () { return this.id !== null; };

    function create(options) {
        var opts = options || {};
        var viewer = root.DetectLabMap3D || null;
        var S = (root && root.DetectLabToolsStore) || FALLBACK_STORE;
        var raf = opts.raf || {
            request: function (fn) { return root.requestAnimationFrame(fn); },
            cancel: function (id) { root.cancelAnimationFrame(id); }
        };
        var now = opts.now || function () { return root.performance.now(); };
        var nextFrame = function () { return new Promise(function (resolve) { raf.request(function () { resolve(); }); }); };
        var viz = function () { return root.DetectLabVisualization || null; };
        var light = function () {
            var v = viz();
            return v && v.light ? v.light : { azimuth: 315, altitude: 45 };
        };
        var pref = function (key, fallback) { return S.prefs.get('animation.' + key, fallback); };
        var save = function (key, value) { S.prefs.set('animation.' + key, value); };
        var num = function (value, fallback) { return Number.isFinite(Number(value)) ? Number(value) : fallback; };
        var pose = function (value) {
            if (!value || typeof value !== 'object' || !value.pose) return null;
            var p = value.pose;
            if (!['lng', 'lat', 'zoom', 'pitch', 'bearing', 'vfov'].every(function (k) { return Number.isFinite(p[k]); })) return null;
            return {
                pose: {
                    lng: p.lng, lat: p.lat, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing,
                    roll: num(p.roll, 0), vfov: p.vfov, elevation: num(p.elevation, NaN)
                },
                numeric: value.numeric && typeof value.numeric === 'object' ? value.numeric : {},
                discrete: value.discrete && typeof value.discrete === 'object' ? value.discrete : {}
            };
        };

        var state = {
            pose1: pose(pref('pose1', null)),
            pose2: pose(pref('pose2', null)),
            smooth: pref('smooth', false) === true,
            durationSec: clamp(num(pref('durationSec', 3), 3), 0.5, 300),
            loop: ['none', 'forward', 'bounce'].indexOf(pref('loop', 'bounce')) !== -1 ? pref('loop', 'bounce') : 'bounce',
            waitTilesPlayback: pref('waitTilesPlayback', false) === true,
            vfov: pref('vfov', null) === null ? null : clamp(num(pref('vfov', null), DEFAULT_VFOV), VFOV_MIN, VFOV_MAX),
            resolution: resolutionOf(pref('resolution', '1080p FHD 16:9')).label,
            fps: clamp(Math.round(num(pref('fps', 60), 60)), 1, 120),
            quality: qualityOf(pref('quality', 'normal')).value,
            waitTilesExport: pref('waitTilesExport', true) !== false,
            tileTimeoutSec: clamp(num(pref('tileTimeoutSec', 20), 20), 1, 300),
            playing: false,
            progress: 0,
            spinning: false,
            exporting: false,
            exportProgress: 0,
            exportCodec: '',
            status: null, // { key, params } — the UI words it
            videos: []
        };
        var listeners = new Set();
        var anim = new RafEngine(raf);
        var spinEngine = new RafEngine(raf);
        var fovEngine = new RafEngine(raf);
        var playbackElevation = { value: null };
        var lastApplied = new Map();
        var syncAtStep = 0;
        var playStart = 0;
        var playOffset = 0;
        var bounceDir = 1;
        var hold = null;
        var spin = { last: null, elapsed: 0, stoppingAt: null };
        var scrubTimer = null;
        var fovMap = null;
        var cancelRequested = false;

        function emit(reason) {
            listeners.forEach(function (fn) {
                try { fn(reason); } catch (error) { console.error('[Tools] animation listener failed:', error); }
            });
        }
        function getMap() {
            try {
                return viewer && viewer.isOpen && viewer.isOpen() ? viewer.getMap() : null;
            } catch (e) {
                return null;
            }
        }

        /* ── the satellite period: the discrete track ───────────────────── */

        function satTrack() {
            if (typeof root.setSatPeriod !== 'function') return null;
            var ticks = root.document ? root.document.querySelectorAll('#satPeriodTicks span') : [];
            var values = SAT_ORDER.map(function (id, i) {
                var label = ticks.length === SAT_ORDER.length ? String(ticks[i].textContent || '').trim() : '';
                return { id: id, label: label || SAT_LABELS[id], order: i };
            });
            return {
                id: SAT_TRACK,
                label: 'Satellite period',
                values: values,
                currentIndex: Math.max(0, SAT_ORDER.indexOf(root._satPeriod)),
                apply: function (index) { root.setSatPeriod(index); }
            };
        }
        /** Is the satellite layer on the 2D map (the deck mirrors it)? */
        function satelliteOn() {
            try {
                var map = root._dlMap;
                var layer = root._satLayer;
                return !!(map && layer && typeof map.hasLayer === 'function' && map.hasLayer(layer));
            } catch (e) {
                return false;
            }
        }
        function discreteRuns(p1, p2) {
            var track = satTrack();
            if (!track || !p1 || !p2) return [];
            var from = p1.discrete && p1.discrete[track.id];
            var to = p2.discrete && p2.discrete[track.id];
            if (!from || !to) return [];
            var range = stepRange(track.values, from, to);
            return range.length ? [{ track: track, range: range }] : [];
        }
        /** The number of values the stepping visits (1 when nothing steps). */
        function stepCount() {
            if (state.smooth || !state.pose1 || !state.pose2) return 1;
            return discreteRuns(state.pose1, state.pose2).reduce(function (n, r) { return Math.max(n, r.range.length); }, 1);
        }
        /** What the stepping visits, for the panel's line. */
        function stepInfo() {
            if (state.smooth || !state.pose1 || !state.pose2) return null;
            var runs = discreteRuns(state.pose1, state.pose2).filter(function (r) { return r.range.length > 1; });
            if (!runs.length) return null;
            var run = runs[0];
            return {
                label: run.track.label,
                count: run.range.length,
                from: run.track.values[run.range[0]].label,
                to: run.track.values[run.range[run.range.length - 1]].label,
                secondsEach: state.durationSec / run.range.length
            };
        }
        /** Put the track on its step for linear progress `raw`. True when a
         *  step was written (the caller may then wait for the new tiles). */
        function applyDiscrete(raw, p1, p2) {
            var changed = false;
            discreteRuns(p1, p2).forEach(function (run) {
                var index = run.range[stepAt(run.range.length, raw)];
                var value = run.track.values[index];
                if (!value || lastApplied.get(run.track.id) === value.id) return;
                lastApplied.set(run.track.id, value.id);
                if (run.track.currentIndex !== index) {
                    run.track.apply(index);
                    syncAtStep = viewer && typeof viewer.getSyncCount === 'function' ? viewer.getSyncCount() : 0;
                    changed = true;
                }
            });
            return changed;
        }
        /** True once the 3D deck has re-laid itself after the last step. */
        function stepCommitted() {
            if (!viewer || typeof viewer.getSyncCount !== 'function') return true;
            return viewer.getSyncCount() > syncAtStep;
        }

        /* ── the camera ─────────────────────────────────────────────────── */

        function targetElevation(map) {
            try {
                if (typeof map.getCameraTargetElevation === 'function') return map.getCameraTargetElevation();
                if (typeof map.getCenterElevation === 'function') return map.getCenterElevation();
            } catch (e) { /* fall through */ }
            var t = map._camera && map._camera.transform ? map._camera.transform : map.transform;
            return t && Number.isFinite(t.elevation) ? t.elevation : NaN;
        }
        function groundAt(map, lng, lat) {
            try {
                var t = map._camera && map._camera.transform ? map._camera.transform : map.transform;
                var e = map.terrain && typeof map.terrain.getElevationForLngLat === 'function' ? map.terrain.getElevationForLngLat({ lng: lng, lat: lat }, t) : null;
                return Number.isFinite(e) ? e : null;
            } catch (error) {
                return null;
            }
        }
        function holdPlaybackElevation(map) {
            var e = targetElevation(map);
            playbackElevation.value = Number.isFinite(e) ? e : null;
        }
        function applyNumeric(p1, p2, t, exporting) {
            var nums = numericAt(p1.numeric, p2.numeric, t);
            if ('exaggeration' in nums && viewer && typeof viewer.setExaggeration === 'function') {
                // A change of exaggeration re-drapes the terrain (on the next
                // frame). An export takes it in 0.05 steps so the frames wait
                // for a handful of drapes rather than one per frame.
                var wanted = exporting ? Math.round(nums.exaggeration * 20) / 20 : nums.exaggeration;
                if (Math.abs(wanted - viewer.getExaggeration()) > 1e-3) viewer.setExaggeration(wanted);
            }
            if ('lightAzimuth' in nums && 'lightAltitude' in nums) {
                var l = light();
                if (Math.abs(nums.lightAzimuth - l.azimuth) > 0.05 || Math.abs(nums.lightAltitude - l.altitude) > 0.05) {
                    l.azimuth = Math.round((((nums.lightAzimuth % 360) + 360) % 360) * 10) / 10;
                    l.altitude = Math.round(clamp(nums.lightAltitude, 0, 90) * 10) / 10;
                    var v = viz();
                    if (v && typeof v.applyLight === 'function') v.applyLight(false);
                }
            }
        }
        /**
         * Apply a raw [0..1] progress to the map (and, in Complete mode, to
         * the state). True when a discrete step was written.
         *
         * jumpTo with the elevation spelled out, not easeTo: an unfrozen
         * easeTo glides the camera target's height to the terrain under the
         * destination, so a flight driven by one easeTo per frame bobs over
         * every ridge. The height is the one the target had when playback
         * began, or the two poses' own heights when they carry one.
         */
        function applyProgress(raw, p1, p2) {
            var map = getMap();
            if (!map) return false;
            var cam = cameraAt(p1.pose, p2.pose, raw);
            var t = eased(raw);
            var held = playbackElevation.value;
            // A pose captured before the field existed (NaN) uses the terrain
            // height under its own centre, then the height held at play start.
            var heightOf = function (p) {
                if (Number.isFinite(p.elevation)) return p.elevation;
                var ground = groundAt(map, p.lng, p.lat);
                return ground === null ? held : ground;
            };
            var e1 = heightOf(p1.pose);
            var e2 = heightOf(p2.pose);
            var elevation = e1 !== null && e1 !== undefined && e2 !== null && e2 !== undefined ? lerp(e1, e2, t) : held;
            var jump = { center: [cam.lng, cam.lat], zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, roll: cam.roll };
            if (elevation !== null && elevation !== undefined) jump.elevation = elevation;
            map.jumpTo(jump);
            if (typeof map.setVerticalFieldOfView === 'function') map.setVerticalFieldOfView(cam.vfov);
            map.triggerRepaint();
            if (state.smooth) return false;
            applyNumeric(p1, p2, t, state.exporting);
            // The steps follow the linear progress: each date holds an equal
            // share of the animation, where the eased t would rush the middle.
            return applyDiscrete(clamp(Number.isFinite(raw) ? raw : 0, 0, 1), p1, p2);
        }

        /** The pose the map shows now. */
        function capture() {
            var map = getMap();
            if (!map) return null;
            var c = map.getCenter();
            var l = light();
            return {
                pose: {
                    lng: c.lng, lat: c.lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
                    roll: typeof map.getRoll === 'function' ? map.getRoll() : 0,
                    vfov: typeof map.getVerticalFieldOfView === 'function' ? map.getVerticalFieldOfView() : DEFAULT_VFOV,
                    elevation: targetElevation(map)
                },
                // Everything is captured whatever the mode: switching Smooth
                // off later animates the state the poses were taken with.
                numeric: {
                    exaggeration: viewer && typeof viewer.getExaggeration === 'function' ? viewer.getExaggeration() : 1,
                    lightAzimuth: l.azimuth,
                    lightAltitude: l.altitude
                },
                discrete: { 'sat-period': SAT_ORDER.indexOf(root._satPeriod) === -1 ? 'prezent' : root._satPeriod }
            };
        }

        function setPose(which, snapshot) {
            if (which === 2 && !state.pose1) return false;
            if (snapshot !== null && snapshot !== undefined && !pose(snapshot)) return false;
            var value = snapshot === null || snapshot === undefined ? null : pose(snapshot);
            if (which === 1) {
                state.pose1 = value;
                save('pose1', value);
                if (!value) {
                    state.pose2 = null;
                    save('pose2', null);
                }
            } else {
                state.pose2 = value;
                save('pose2', value);
            }
            state.progress = 0;
            emit('poses');
            return true;
        }

        /* ── playback ───────────────────────────────────────────────────── */

        function isMapSettled(map) {
            try {
                return map.loaded() && map.areTilesLoaded() && !map.isMoving();
            } catch (e) {
                return true; // a removed map: nothing to wait for
            }
        }
        /** Resolves true when the map settled, false on timeout or cancel. */
        function waitForSettled(map, o) {
            var quietMs = o.quietMs === undefined ? 200 : o.quietMs;
            var start = now();
            var lastActivity = start;
            var onData = function () { lastActivity = now(); };
            try {
                map.on('dataloading', onData);
                map.on('sourcedataloading', onData);
            } catch (e) { /* a map that is going away */ }
            var chain = Promise.resolve();
            for (var f = 0; f < (o.minFrames || 2); f++) chain = chain.then(nextFrame);
            return chain.then(function loop() {
                if (cancelRequested) return false;
                var t = now();
                var settled = isMapSettled(map);
                if (settled && t - lastActivity >= quietMs) return true;
                if (!settled && o.onWaiting) o.onWaiting();
                if (t - start >= o.timeoutMs) return false;
                // Tiles still loading do not trigger a render by themselves:
                // nudge the map so the loaded flags are re-evaluated.
                if (!settled) map.triggerRepaint();
                return nextFrame().then(loop);
            }).then(function (ok) {
                try {
                    map.off('dataloading', onData);
                    map.off('sourcedataloading', onData);
                } catch (e) { /* gone */ }
                return ok;
            }, function (error) {
                try {
                    map.off('dataloading', onData);
                    map.off('sourcedataloading', onData);
                } catch (e) { /* gone */ }
                throw error;
            });
        }

        function releaseCamera() {
            playbackElevation.value = null;
            if (viewer && typeof viewer.setCameraHold === 'function') viewer.setCameraHold(false);
        }
        /** Playback has ended, paused or finished: the camera is handed back
         *  and the view eases from the poses' field of view to the setting's. */
        function endPlayback() {
            var map = getMap();
            if (map) {
                try { map.setCenterClampedToGround(false); } catch (e) { /* older MapLibre */ }
            }
            releaseCamera();
            state.playing = false;
            var target = state.vfov;
            if (map && target !== null && typeof map.getVerticalFieldOfView === 'function' && Math.abs(map.getVerticalFieldOfView() - target) > 1e-3) setFov(target, false);
            emit('play');
        }
        function stop() {
            if (!state.playing) {
                anim.stop();
                return;
            }
            anim.stop();
            hold = null;
            endPlayback();
        }
        function play(fromProgress) {
            if (!state.pose1 || !state.pose2 || state.exporting) return false;
            var map = getMap();
            if (!map) return false;
            anim.stop();
            if (viewer && typeof viewer.setCameraHold === 'function') viewer.setCameraHold(true);
            // Off for the flight: with the clamp on, MapLibre re-reads the
            // ground under the centre every frame and the height would not hold.
            try { map.setCenterClampedToGround(false); } catch (e) { /* older MapLibre */ }
            holdPlaybackElevation(map);
            bounceDir = 1;
            playOffset = clamp(num(fromProgress, 0), 0, 1);
            playStart = now();
            lastApplied.clear();
            hold = null;
            state.playing = true;
            emit('play');
            anim.start(function () {
                var p1 = state.pose1;
                var p2 = state.pose2;
                var current = getMap();
                if (!p1 || !p2 || !current) {
                    endPlayback();
                    return false;
                }
                try { current.setCenterClampedToGround(false); } catch (e) { /* older MapLibre */ }
                var t = now();
                // Holding on a new step until its tiles are in: the clock
                // stands still (the start time slides with it).
                if (hold) {
                    var dt = t - hold.last;
                    hold.last = t;
                    hold.frames++;
                    var done = hold.frames > 3 && stepCommitted() && isMapSettled(current);
                    if (!done && t - hold.since < state.tileTimeoutSec * 1000) {
                        playStart += dt;
                        return true;
                    }
                    hold = null;
                }
                var raw = clamp(playOffset + (t - playStart) / (state.durationSec * 1000), 0, 1);
                if (raw >= 1) {
                    if (state.loop === 'none') {
                        applyProgress(1, p1, p2);
                        state.progress = 1;
                        endPlayback();
                        return false;
                    }
                    playStart = t;
                    playOffset = 0;
                    raw = 0;
                    if (state.loop === 'bounce') bounceDir = -bounceDir;
                }
                var shown = bounceDir === 1 ? raw : 1 - raw;
                var stepped = applyProgress(shown, p1, p2);
                if (stepped && state.waitTilesPlayback) hold = { since: t, last: t, frames: 0 };
                state.progress = shown;
                emit('progress');
                return true;
            });
            return true;
        }
        /** The timeline slider: show this progress without playing. */
        function scrub(raw) {
            var p1 = state.pose1;
            var p2 = state.pose2;
            var map = getMap();
            if (!p1 || !p2 || !map || state.exporting) return;
            var value = clamp(num(raw, 0), 0, 1);
            state.progress = value;
            if (!state.playing) lastApplied.clear();
            if (playbackElevation.value === null) {
                if (viewer && typeof viewer.setCameraHold === 'function') viewer.setCameraHold(true);
                holdPlaybackElevation(map);
            }
            applyProgress(value, p1, p2);
            if (!state.playing) {
                if (scrubTimer) clearTimeout(scrubTimer);
                scrubTimer = setTimeout(function () {
                    scrubTimer = null;
                    if (!anim.running()) releaseCamera();
                }, 1500);
            } else {
                playOffset = value;
                playStart = now();
            }
            emit('progress');
        }

        /* ── 360° spin ──────────────────────────────────────────────────── */

        function startSpin() {
            var map = getMap();
            if (!map || state.exporting) return;
            spin = { last: null, elapsed: 0, stoppingAt: null };
            state.spinning = true;
            emit('spin');
            spinEngine.start(function (t) {
                var current = getMap();
                if (!current) {
                    state.spinning = false;
                    emit('spin');
                    return false;
                }
                var delta = spin.last !== null ? t - spin.last : 0;
                spin.last = t;
                spin.elapsed += delta;
                var speedIn = smoothstep(Math.min(spin.elapsed / EASE_MS, 1));
                var mul;
                if (spin.stoppingAt !== null) {
                    var tOut = Math.min((t - spin.stoppingAt) / EASE_MS, 1);
                    mul = (1 - smoothstep(tOut)) * speedIn;
                    if (tOut >= 1) {
                        spin.stoppingAt = null;
                        state.spinning = false;
                        emit('spin');
                        return false;
                    }
                } else {
                    mul = speedIn;
                }
                current.setBearing((current.getBearing() + CRUISE_DEG_PER_MS * delta * mul) % 360);
                return true;
            });
        }
        function stopSpin() {
            if (spinEngine.running() && spin.stoppingAt === null) spin.stoppingAt = now();
        }
        function toggleSpin() {
            if (state.spinning) stopSpin();
            else startSpin();
        }

        /* ── field of view ──────────────────────────────────────────────── */

        function setFov(targetDeg, remember) {
            var map = getMap();
            var target = clamp(num(targetDeg, DEFAULT_VFOV), VFOV_MIN, VFOV_MAX);
            if (remember !== false) {
                state.vfov = target;
                save('vfov', target);
                fovMap = map;
            }
            if (!map || typeof map.setVerticalFieldOfView !== 'function') {
                emit('fov');
                return;
            }
            var startFov = map.getVerticalFieldOfView();
            var startTime = now();
            fovEngine.start(function () {
                var current = getMap();
                if (!current) return false;
                var t = Math.min((now() - startTime) / FOV_ANI_MS, 1);
                current.setVerticalFieldOfView(lerp(startFov, target, smoothstep(t)));
                current.triggerRepaint();
                if (t >= 1) {
                    raf.request(function () { var m = getMap(); if (m) m.resize(); });
                    return false;
                }
                return true;
            });
            emit('fov');
        }
        /** A 3D view that just opened gets the field of view that was set. */
        function syncView() {
            var map = getMap();
            if (!map || state.vfov === null || map === fovMap || state.playing || state.exporting) return;
            if (typeof map.setVerticalFieldOfView !== 'function') return;
            fovMap = map;
            if (Math.abs(map.getVerticalFieldOfView() - state.vfov) > 1e-3) map.setVerticalFieldOfView(state.vfov);
        }

        /* ── settings ───────────────────────────────────────────────────── */

        var LIMITS = {
            durationSec: [0.5, 300], fps: [1, 120], tileTimeoutSec: [1, 300]
        };
        function set(key, value) {
            if (!(key in state) || key === 'playing' || key === 'progress' || key === 'exporting') return;
            if (key === 'loop') {
                if (['none', 'forward', 'bounce'].indexOf(value) === -1) return;
            } else if (LIMITS[key]) {
                value = clamp(num(value, state[key]), LIMITS[key][0], LIMITS[key][1]);
                if (key === 'fps') value = Math.round(value);
            } else if (key === 'resolution') {
                value = resolutionOf(value).label;
            } else if (key === 'quality') {
                value = qualityOf(value).value;
            } else if (['smooth', 'waitTilesPlayback', 'waitTilesExport'].indexOf(key) !== -1) {
                value = !!value;
            } else {
                return;
            }
            if (state[key] === value) return;
            state[key] = value;
            save(key, value);
            emit('settings');
        }

        /* ── video export ───────────────────────────────────────────────── */

        function download(blob, filename) {
            var link = root.document.createElement('a');
            link.href = root.URL.createObjectURL(blob);
            link.download = filename;
            root.document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { root.URL.revokeObjectURL(link.href); }, 30000);
        }
        function resizeForExport(map, width, height) {
            var container = map.getContainer();
            var prev = {
                width: container.style.width, height: container.style.height, position: container.style.position,
                left: container.style.left, top: container.style.top, zIndex: container.style.zIndex,
                pixelRatio: map.getPixelRatio()
            };
            container.style.position = 'absolute';
            container.style.left = '0';
            container.style.top = '0';
            container.style.zIndex = '0';
            container.style.width = width + 'px';
            container.style.height = height + 'px';
            map.setPixelRatio(1);
            map.resize();
            map.triggerRepaint();
            return nextFrame().then(nextFrame).then(function () { return prev; });
        }
        function restoreCanvas(map, prev) {
            var container = map.getContainer();
            container.style.width = prev.width;
            container.style.height = prev.height;
            container.style.position = prev.position;
            container.style.left = prev.left;
            container.style.top = prev.top;
            container.style.zIndex = prev.zIndex;
            map.setPixelRatio(prev.pixelRatio);
            map.resize();
            map.triggerRepaint();
            return nextFrame();
        }
        /** Copy the 3D canvas into the stage inside the frame that drew it:
         *  the drawing buffer is only readable there (preserveDrawingBuffer
         *  is off). */
        function captureInto(map, ctx, stage) {
            return new Promise(function (resolve, reject) {
                var timer = setTimeout(function () {
                    map.off('render', onRender);
                    reject(new Error('The 3D view did not draw a frame that could be captured.'));
                }, 4000);
                function onRender() {
                    clearTimeout(timer);
                    map.off('render', onRender);
                    try {
                        ctx.drawImage(map.getCanvas(), 0, 0, stage.width, stage.height);
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                }
                map.on('render', onRender);
                map.triggerRepaint();
            });
        }
        function waitForCommit(timeoutMs) {
            var start = now();
            var loop = function () {
                if (cancelRequested || stepCommitted() || now() - start >= timeoutMs) return null;
                return nextFrame().then(loop);
            };
            return Promise.resolve(loop());
        }
        function checkCancel() {
            if (cancelRequested) {
                var error = new Error('Export cancelled.');
                error.cancelled = true;
                throw error;
            }
        }
        /** MediaBunny muxes the stage's frames into a real MP4 (H.264). */
        async function exportMediaBunny(stage, fps, totalFrames, runs, onProgress, recordFrame) {
            var mb = await import(BASE + 'mediabunny.min.mjs');
            var chunks = [];
            var output = new mb.Output({
                format: new mb.Mp4OutputFormat({ fastStart: 'fragmented' }),
                target: new mb.StreamTarget(new WritableStream({
                    write: function (chunk) { chunks.push(chunk.data); }
                }))
            });
            var videoSource = new mb.CanvasSource(stage, { codec: 'avc', bitrate: mb.QUALITY_HIGH, keyFrameInterval: 1.0 });
            output.addVideoTrack(videoSource, { frameRate: fps });
            await output.start();
            try {
                for (var r = 0; r < runs.length; r++) {
                    var run = runs[r];
                    await recordFrame(run.start, totalFrames);
                    // One sample held for the whole run: MP4 samples carry their
                    // own duration, so a date shown for 2 s is one encoded frame.
                    var timing = runTiming(run, fps);
                    await videoSource.add(timing.timestamp, timing.duration);
                    onProgress((run.start + run.length) / totalFrames, 'mp4');
                }
                await output.finalize();
                return new Blob(chunks, { type: await output.getMimeType() });
            } catch (error) {
                try { await output.cancel(); } catch (e) { /* already gone */ }
                throw error;
            }
        }
        /** Raw WebCodecs: a bare H.264 elementary stream (no container). */
        async function exportWebCodecs(stage, fps, totalFrames, runs, onProgress, recordFrame) {
            if (typeof root.VideoEncoder !== 'function') throw new Error('WebCodecs API not supported');
            var chunks = [];
            var failure = null;
            var encoder = new root.VideoEncoder({
                output: function (chunk) {
                    var data = new Uint8Array(chunk.byteLength);
                    chunk.copyTo(data);
                    chunks.push(data);
                },
                error: function (error) { failure = error; }
            });
            encoder.configure({
                codec: avcLevel(stage.width, stage.height),
                width: stage.width, height: stage.height,
                bitrate: 8000000,
                framerate: fps,
                avc: { format: 'annexb' }
            });
            try {
                for (var r = 0; r < runs.length; r++) {
                    var run = runs[r];
                    await recordFrame(run.start, totalFrames);
                    // A bare stream has no sample durations: the run's picture is
                    // captured once and encoded once per frame (no render, no wait).
                    var bitmap = await createImageBitmap(stage);
                    for (var i = run.start; i < run.start + run.length; i++) {
                        var frame = new root.VideoFrame(bitmap, { timestamp: (i / fps) * 1000000, duration: (1 / fps) * 1000000 });
                        encoder.encode(frame, { keyFrame: i % 30 === 0 });
                        frame.close();
                    }
                    bitmap.close();
                    if (failure) throw failure;
                    onProgress((run.start + run.length) / totalFrames, 'h264');
                }
                await encoder.flush();
            } finally {
                if (encoder.state !== 'closed') encoder.close();
            }
            if (failure) throw failure;
            return new Blob(chunks, { type: 'video/h264' });
        }
        /** MediaRecorder times frames by the wall clock: a run is rendered
         *  once, then its picture is re-sent once per frame, a frame apart. */
        function exportMediaRecorder(stage, fps, totalFrames, runs, onProgress, recordFrame) {
            var codecOptions = [
                { mimeType: 'video/webm;codecs=vp9', name: 'MediaRecorder (VP9)' },
                { mimeType: 'video/webm;codecs=vp8', name: 'MediaRecorder (VP8)' },
                { mimeType: 'video/webm', name: 'MediaRecorder (WebM)' }
            ];
            var selected = codecOptions.find(function (c) { return root.MediaRecorder.isTypeSupported(c.mimeType); }) || codecOptions[2];
            var stream = stage.captureStream(0);
            var recorder = new root.MediaRecorder(stream, { mimeType: selected.mimeType, videoBitsPerSecond: 12000000 });
            var chunks = [];
            var failure = null;
            return new Promise(function (resolve, reject) {
                recorder.ondataavailable = function (event) { if (event.data.size > 0) chunks.push(event.data); };
                // A frame that could not be taken stops the recorder too: what
                // was recorded by then is not a video, it is a failed export.
                recorder.onstop = function () {
                    if (failure) reject(failure);
                    else resolve(new Blob(chunks, { type: selected.mimeType }));
                };
                recorder.onerror = function (event) { reject((event && event.error) || new Error('The recorder failed.')); };
                recorder.start();
                var r = 0;
                var next = function () {
                    if (r >= runs.length) {
                        recorder.stop();
                        return;
                    }
                    var run = runs[r];
                    recordFrame(run.start, totalFrames).then(function () {
                        var track = stream.getVideoTracks()[0];
                        var k = 0;
                        var send = function () {
                            if (k >= run.length) {
                                onProgress((run.start + run.length) / totalFrames, 'webm');
                                r++;
                                raf.request(next);
                                return;
                            }
                            var step = function () {
                                if (track && typeof track.requestFrame === 'function') track.requestFrame();
                                k++;
                                send();
                            };
                            // The first frame at once, the others a frame apart.
                            if (k > 0) raf.request(step);
                            else step();
                        };
                        send();
                    }).catch(function (error) {
                        failure = error;
                        try { recorder.stop(); } catch (e) { reject(error); }
                    });
                };
                next();
            });
        }

        /**
         * Render the animation to a video file, download it and keep it in
         * the browser's video list. Resolves { blob, filename, record, saved }.
         */
        async function exportVideo() {
            var p1 = state.pose1;
            var p2 = state.pose2;
            var map = getMap();
            if (!p1 || !p2 || !map || state.exporting) return null;
            var canvas = map.getCanvas();
            if (!canvas) return null;
            stop();
            if (spinEngine.running()) {
                spinEngine.stop();
                state.spinning = false;
            }
            // Nothing else may touch the camera while the frames are taken:
            // not the field-of-view ease, not the timer that lets go of a scrub.
            fovEngine.stop();
            if (scrubTimer) {
                clearTimeout(scrubTimer);
                scrubTimer = null;
            }
            lastApplied.clear();
            cancelRequested = false;
            state.exporting = true;
            state.exportProgress = 0;
            state.exportCodec = '';
            state.status = null;
            emit('export');
            var complete = !state.smooth;
            var sched = frameSchedule({ durationSec: state.durationSec, fps: state.fps });
            var totalFrames = sched.totalFrames;
            // Frames that show the same picture are rendered once (a still
            // camera on one satellite period): one render per date.
            var runs = frameRuns({
                totalFrames: totalFrames,
                moving: posesMove(p1, p2, complete),
                stepLengths: complete ? discreteRuns(p1, p2).map(function (r) { return r.range.length; }) : []
            });
            var res = resolutionOf(state.resolution);
            var targetW = res.width;
            var targetH = res.height;
            if (!targetW) {
                targetW = canvas.width % 2 === 0 ? canvas.width : canvas.width + 1;
                targetH = canvas.height % 2 === 0 ? canvas.height : canvas.height + 1;
            }
            var quality = qualityOf(state.quality);
            var timeoutMs = state.tileTimeoutSec * 1000;
            var timedOut = 0;
            var prev = null;
            var stage = root.document.createElement('canvas');
            stage.width = targetW;
            stage.height = targetH;
            var ctx = stage.getContext('2d');
            var onProgress = function (progress, codec) {
                state.exportProgress = progress;
                state.exportCodec = codec;
                emit('export');
            };
            var recordFrame = async function (frameIndex, total) {
                var stepped = applyProgress(frameProgress(frameIndex, total), p1, p2);
                if (state.waitTilesExport) {
                    // A new step first has to reach the 3D deck: the 2D map
                    // swaps its overlay, the deck re-lays itself.
                    if (stepped) await waitForCommit(3000);
                    var ok = await waitForSettled(map, {
                        timeoutMs: timeoutMs,
                        // After a step the source swap can trail the commit by
                        // a moment: a longer quiet window keeps a map idle on
                        // the old date from passing for settled.
                        quietMs: stepped ? 300 : 60,
                        minFrames: stepped ? 3 : 1,
                        onWaiting: function () {
                            state.status = { key: 'waiting', params: { i: frameIndex + 1, n: total } };
                            emit('export');
                        }
                    });
                    if (!ok) timedOut++;
                    state.status = timedOut ? { key: 'timedOut', params: { n: timedOut } } : null;
                }
                for (var f = 0; f < 2 + quality.extraFrames; f++) await nextFrame();
                checkCancel();
                await captureInto(map, ctx, stage);
                checkCancel();
            };
            var result = null;
            try {
                if (viewer && typeof viewer.setCameraHold === 'function') viewer.setCameraHold(true);
                try { map.setCenterClampedToGround(false); } catch (e) { /* older MapLibre */ }
                holdPlaybackElevation(map);
                prev = await resizeForExport(map, targetW, targetH);
                var blob;
                var extension = 'mp4';
                try {
                    blob = await exportMediaBunny(stage, state.fps, totalFrames, runs, onProgress, recordFrame);
                } catch (mediaBunnyError) {
                    if (mediaBunnyError && mediaBunnyError.cancelled) throw mediaBunnyError;
                    console.warn('[Tools] MediaBunny export failed, falling back to WebCodecs:', mediaBunnyError);
                    lastApplied.clear();
                    try {
                        blob = await exportWebCodecs(stage, state.fps, totalFrames, runs, onProgress, recordFrame);
                        extension = 'h264';
                    } catch (webCodecsError) {
                        if (webCodecsError && webCodecsError.cancelled) throw webCodecsError;
                        console.warn('[Tools] WebCodecs export failed, falling back to MediaRecorder:', webCodecsError);
                        lastApplied.clear();
                        blob = await exportMediaRecorder(stage, state.fps, totalFrames, runs, onProgress, recordFrame);
                        extension = 'webm';
                    }
                }
                var createdAt = Date.now();
                var filename = 'DetectLab-animation-' + createdAt + '.' + extension;
                download(blob, filename);
                var info = complete ? stepInfo() : null;
                var record = {
                    id: createdAt + '-' + Math.random().toString(36).slice(2, 8),
                    name: (info ? info.from + ' → ' + info.to : 'Animation') + ' · ' + targetW + '×' + targetH,
                    createdAt: createdAt,
                    durationSec: totalFrames / state.fps,
                    sizeBytes: blob.size,
                    mimeType: blob.type || (extension === 'mp4' ? 'video/mp4' : extension === 'h264' ? 'video/h264' : 'video/webm'),
                    width: targetW,
                    height: targetH,
                    fps: state.fps,
                    blob: blob
                };
                var saved = await S.set(VIDEO_PREFIX + record.id, record);
                if (!saved) state.status = { key: 'notKept', params: {} };
                result = { blob: blob, filename: filename, record: record, saved: saved, timedOut: timedOut };
            } catch (error) {
                var cancelled = !!(error && error.cancelled);
                state.status = { key: cancelled ? 'cancelled' : 'failed', params: cancelled ? {} : { why: String(error && error.message ? error.message : error) } };
                result = null;
            } finally {
                if (prev) {
                    try { await restoreCanvas(map, prev); } catch (e) { /* the map is gone */ }
                }
                try {
                    map.getCanvas().dispatchEvent(new root.MouseEvent('mousemove', { bubbles: true }));
                } catch (e) { /* no DOM events here */ }
                lastApplied.clear();
                playbackElevation.value = null;
                if (state.pose1 && state.pose2) applyProgress(0, state.pose1, state.pose2);
                state.progress = 0;
                state.exporting = false;
                if (viewer && typeof viewer.setCameraHold === 'function') viewer.setCameraHold(false);
                emit('export');
            }
            if (result) await refreshVideos();
            return result;
        }
        function cancelExport() {
            if (state.exporting) cancelRequested = true;
        }

        /* ── the saved videos ───────────────────────────────────────────── */

        function meta(record) {
            var out = {};
            Object.keys(record).forEach(function (k) { if (k !== 'blob') out[k] = record[k]; });
            return out;
        }
        async function refreshVideos() {
            var keys = await S.keys(VIDEO_PREFIX);
            var records = await Promise.all(keys.map(function (key) { return S.get(key); }));
            state.videos = records
                .filter(function (r) { return r && typeof r === 'object' && r.id; })
                .map(meta)
                .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
            emit('videos');
            return state.videos;
        }
        async function videoBlob(id) {
            var record = await S.get(VIDEO_PREFIX + id);
            return record && record.blob ? record.blob : null;
        }
        async function renameVideo(id, name) {
            var record = await S.get(VIDEO_PREFIX + id);
            if (!record) return false;
            record.name = String(name || '').trim() || record.name;
            var ok = await S.set(VIDEO_PREFIX + id, record);
            await refreshVideos();
            return ok;
        }
        async function deleteVideo(id) {
            var ok = await S.remove(VIDEO_PREFIX + id);
            await refreshVideos();
            return ok;
        }

        function dispose() {
            anim.stop();
            spinEngine.stop();
            fovEngine.stop();
            if (scrubTimer) clearTimeout(scrubTimer);
            releaseCamera();
            listeners.clear();
        }

        return {
            state: state,
            pure: pure,
            subscribe: function (fn) {
                listeners.add(fn);
                return function () { listeners.delete(fn); };
            },
            getMap: getMap,
            capture: capture,
            setPose1: function (snapshot) { return setPose(1, snapshot); },
            setPose2: function (snapshot) { return setPose(2, snapshot); },
            set: set,
            play: play,
            stop: stop,
            scrub: scrub,
            toggleSpin: toggleSpin,
            setFov: setFov,
            syncView: syncView,
            stepCount: stepCount,
            stepInfo: stepInfo,
            satelliteOn: satelliteOn,
            exportVideo: exportVideo,
            cancelExport: cancelExport,
            refreshVideos: refreshVideos,
            videoBlob: videoBlob,
            renameVideo: renameVideo,
            deleteVideo: deleteVideo,
            dispose: dispose
        };
    }

    return Object.assign({ create: create, pure: pure }, pure);
});
