'use strict';
// The Animation tool's engine (js/tools-animation.js): the maths of a
// keyframe flight and its frame schedule, and the engine itself — poses,
// playback, the 360° spin, the field of view, video export and the saved
// videos — against a fake 3D map, a fake clock and a fake recorder.
const assert = require('assert');

// The export falls back from MediaBunny to WebCodecs to MediaRecorder and says
// so on the console each time; here that is the expected path.
const warnings = [];
console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const SAT = ['2012', '2018', '2021', 'prezent'];

function fakeMap() {
    const cam = { lng: 0, lat: 0, zoom: 10, pitch: 0, bearing: 0, roll: 0, vfov: 36.869898, elevation: 100, clamped: true };
    const calls = { jump: [], fov: [], repaint: 0, clamp: [], bearing: [] };
    const handlers = {};
    const map = {
        cam, calls, handlers,
        tilesLoaded: true,
        getCenter: () => ({ lng: cam.lng, lat: cam.lat }),
        getZoom: () => cam.zoom, getPitch: () => cam.pitch, getBearing: () => cam.bearing, getRoll: () => cam.roll,
        getVerticalFieldOfView: () => cam.vfov,
        setVerticalFieldOfView(v) { cam.vfov = v; calls.fov.push(v); },
        getCameraTargetElevation: () => cam.elevation,
        setCenterClampedToGround(on) { cam.clamped = on; calls.clamp.push(on); },
        jumpTo(o) {
            calls.jump.push(o);
            cam.lng = o.center[0]; cam.lat = o.center[1]; cam.zoom = o.zoom; cam.pitch = o.pitch;
            cam.bearing = o.bearing; cam.roll = o.roll;
            if ('elevation' in o) cam.elevation = o.elevation;
        },
        setBearing(b) { cam.bearing = b; calls.bearing.push(b); },
        triggerRepaint() { calls.repaint++; (handlers.render || []).slice().forEach((fn) => fn()); },
        loaded: () => true, areTilesLoaded: () => map.tilesLoaded, isMoving: () => false,
        on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
        off(type, fn) { handlers[type] = (handlers[type] || []).filter((f) => f !== fn); },
        getCanvas: () => map.canvas,
        getContainer: () => map.container,
        getPixelRatio: () => map.pixelRatio,
        setPixelRatio(v) { map.pixelRatio = v; },
        resize() { map.resized = (map.resized || 0) + 1; },
        terrain: { getElevationForLngLat: () => 50 },
        canvas: { width: 800, height: 600, dispatchEvent() {} },
        container: { style: {} },
        pixelRatio: 2
    };
    return map;
}

class FakeMediaRecorder {
    static isTypeSupported(type) { return type === 'video/webm;codecs=vp9'; }
    constructor(stream, options) { this.stream = stream; this.options = options; FakeMediaRecorder.last = this; }
    start() { this.started = true; }
    stop() {
        this.stopped = true;
        if (this.ondataavailable) this.ondataavailable({ data: new Blob([new Uint8Array(64)], { type: this.options.mimeType }) });
        if (this.onstop) this.onstop();
    }
}

/** A window with a 3D view in it, a store, a clock and a frame queue. */
function world() {
    const store = new Map();
    const prefs = new Map();
    const S = {
        get: (key) => Promise.resolve(store.get(key)),
        set: (key, value) => { store.set(key, value); return Promise.resolve(true); },
        remove: (key) => { store.delete(key); return Promise.resolve(true); },
        keys: (prefix) => Promise.resolve([...store.keys()].filter((key) => key.startsWith(prefix || ''))),
        prefs: {
            get: (key, fallback) => (prefs.has(key) ? JSON.parse(prefs.get(key)) : fallback),
            set: (key, value) => { prefs.set(key, JSON.stringify(value)); return true; },
            remove: (key) => { prefs.delete(key); }
        }
    };
    const frames = [];
    let nextId = 0;
    const clock = { t: 1000 };
    const raf = {
        request(fn) { frames.push({ id: ++nextId, fn }); return nextId; },
        cancel(id) { const at = frames.findIndex((f) => f.id === id); if (at >= 0) frames.splice(at, 1); }
    };
    const map = fakeMap();
    const viewer = {
        open: true, hold: false, syncCount: 0, exaggeration: 1,
        isOpen: () => viewer.open,
        getMap: () => (viewer.open ? viewer.map : null),
        map,
        setCameraHold(on) { viewer.hold = on; },
        getSyncCount: () => viewer.syncCount,
        setExaggeration(v) { viewer.exaggeration = v; },
        getExaggeration: () => viewer.exaggeration
    };
    const light = { azimuth: 315, altitude: 45, applied: 0 };
    const sat = { period: 'prezent', calls: [] };
    const draws = { count: 0, frames: 0 };
    const downloads = [];
    const root = {
        DetectLabMap3D: viewer,
        DetectLabToolsStore: S,
        DetectLabVisualization: { light, applyLight() { light.applied++; } },
        document: {
            currentScript: { src: 'file:///nonexistent/tools-animation.js' },
            querySelectorAll: () => [],
            createElement(tag) {
                if (tag === 'canvas') {
                    return {
                        width: 0, height: 0,
                        getContext: () => ({ drawImage() { draws.count++; } }),
                        captureStream: () => ({ getVideoTracks: () => [{ requestFrame() { draws.frames++; } }] })
                    };
                }
                return { click() { downloads.push(this.download); }, remove() {}, style: {} };
            },
            body: { appendChild() {} }
        },
        URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
        MouseEvent: class {},
        MediaRecorder: FakeMediaRecorder,
        setSatPeriod(index) { sat.period = SAT[index]; root._satPeriod = SAT[index]; sat.calls.push(index); viewer.syncCount++; },
        _satPeriod: 'prezent',
        _dlMap: { hasLayer: () => true },
        _satLayer: {},
        requestAnimationFrame: (fn) => raf.request(fn),
        cancelAnimationFrame: (id) => raf.cancel(id),
        performance: { now: () => clock.t }
    };
    root.window = root;
    global.window = root;
    delete require.cache[require.resolve('./js/tools-animation.js')];
    const A = require('./js/tools-animation.js');
    const engine = A.create({ raf, now: () => clock.t });
    const w = {
        A, engine, map, viewer, light, sat, draws, downloads, store, prefs, clock, frames, root,
        /** One frame: the clock moves on, every queued callback runs once. */
        step(count = 1, dt = 16) {
            for (let i = 0; i < count; i++) {
                clock.t += dt;
                frames.splice(0, frames.length).forEach((f) => f.fn(clock.t));
            }
        },
        /** Run an async job to its end, feeding it frames. */
        async pump(promise, limit = 6000) {
            let settled = false, value, error;
            promise.then((v) => { settled = true; value = v; }, (e) => { settled = true; error = e; });
            for (let i = 0; i < limit && !settled; i++) {
                await new Promise((resolve) => setImmediate(resolve));
                if (!settled) w.step();
            }
            if (!settled) throw new Error('the job did not settle within ' + limit + ' frames');
            if (error) throw error;
            return value;
        },
        /** Put the camera somewhere and take a pose of it. */
        pose(o) {
            Object.assign(map.cam, o);
            if (o.sat) { sat.period = o.sat; w.root._satPeriod = o.sat; }
            const snapshot = engine.capture();
            assert.ok(snapshot, 'a pose needs the 3D view');
            return snapshot;
        },
        playUntilStopped(limit = 4000) {
            for (let i = 0; i < limit && engine.state.playing; i++) w.step();
            assert.ok(!engine.state.playing, 'playback stopped');
        }
    };
    return w;
}

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

/* ── the maths ───────────────────────────────────────────────────────── */

test('the camera eases with a smootherstep and turns the short way round', () => {
    const { A } = world();
    const p1 = { lng: 0, lat: 0, zoom: 10, pitch: 0, bearing: 350, roll: 0, vfov: 40 };
    const p2 = { lng: 10, lat: 20, zoom: 14, pitch: 60, bearing: 10, roll: 5, vfov: 10 };
    assert.deepStrictEqual(A.cameraAt(p1, p2, 0), { lng: 0, lat: 0, zoom: 10, pitch: 0, bearing: 350, roll: 0, vfov: 40 });
    assert.deepStrictEqual(A.cameraAt(p1, p2, 1), { lng: 10, lat: 20, zoom: 14, pitch: 60, bearing: 10, roll: 5, vfov: 10 });
    const mid = A.cameraAt(p1, p2, 0.5);
    near(mid.lng, 5); near(mid.lat, 10); near(mid.zoom, 12); near(mid.pitch, 30);
    // 350° → 10° passes through north, not the long way round.
    near(mid.bearing, 0); near(mid.roll, 2.5); near(mid.vfov, 25);
    // A quarter of the time is not a quarter of the way: the ease is slow at the ends.
    assert.ok(A.cameraAt(p1, p2, 0.25).zoom < 11);
    assert.strictEqual(A.cameraAt(p1, p2, 7).zoom, 14, 'a progress out of range is clamped');
    assert.strictEqual(A.cameraAt(p1, p2, -3).zoom, 10);
    assert.strictEqual(A.cameraAt(p1, p2, NaN).zoom, 10);
    near(A.smootherstep(0.5), 0.5);
    // Both eases start slower than the clock; the smootherstep more so.
    assert.ok(A.smoothstep(0.25) < 0.25 && A.smootherstep(0.25) < A.smoothstep(0.25));
    near(A.smoothstep(0.25), 0.15625); near(A.smootherstep(0.25), 0.103515625);
});

test('numeric channels: only the ones both poses carry are animated', () => {
    const { A } = world();
    assert.deepStrictEqual(A.numericAt({ exaggeration: 1, lightAzimuth: 300 }, { exaggeration: 3, lightAzimuth: 320 }, 0.5), { exaggeration: 2, lightAzimuth: 310 });
    assert.deepStrictEqual(A.numericAt({ a: 1, b: 2 }, { a: 5 }, 1), { a: 5 });
    assert.deepStrictEqual(A.numericAt(null, { a: 1 }, 1), {});
    assert.deepStrictEqual(A.numericAt({ a: NaN }, { a: 1 }, 1), {});
});

test('the frame schedule: duration × fps, at least one frame', () => {
    const { A } = world();
    assert.deepStrictEqual(A.frameSchedule({ durationSec: 3, fps: 60 }), { totalFrames: 180, durationSec: 3 });
    assert.strictEqual(A.frameSchedule({ durationSec: 0.5, fps: 60 }).totalFrames, 30);
    assert.strictEqual(A.frameSchedule({ durationSec: 0.01, fps: 60 }).totalFrames, 1);
    assert.strictEqual(A.frameSchedule({ durationSec: -5, fps: 60 }).totalFrames, 1);
    assert.strictEqual(A.frameSchedule({ durationSec: 2, fps: 0 }).totalFrames, 60, 'no fps: 30');
    assert.strictEqual(A.frameProgress(0, 10), 0);
    assert.strictEqual(A.frameProgress(9, 10), 0.9, 'the last frame is not the last pose');
    assert.strictEqual(A.frameProgress(3, 0), 0);
});

test('stepping: an equal share of the timeline per value, both directions', () => {
    const { A } = world();
    assert.strictEqual(A.stepAt(0, 0.5), -1);
    assert.deepStrictEqual([0, 0.24, 0.25, 0.49, 0.5, 0.99, 1].map((t) => A.stepAt(4, t)), [0, 0, 1, 1, 2, 3, 3]);
    const values = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    assert.deepStrictEqual(A.stepRange(values, 'a', 'd'), [0, 1, 2, 3]);
    assert.deepStrictEqual(A.stepRange(values, 'c', 'a'), [2, 1, 0], 'the older pick plays backwards');
    assert.deepStrictEqual(A.stepRange(values, 'b', 'b'), [1]);
    assert.deepStrictEqual(A.stepRange(values, 'a', 'zz'), []);
});

test('does anything move between two poses?', () => {
    const { A } = world();
    const pose = (over, numeric) => ({ pose: Object.assign({ lng: 0, lat: 0, zoom: 10, pitch: 0, bearing: 0, roll: 0, vfov: 40, elevation: NaN }, over), numeric: numeric || {} });
    assert.strictEqual(A.channelsMove({ a: 1 }, { a: 1 }), false);
    assert.strictEqual(A.channelsMove({ a: 1 }, { a: 2 }), true);
    assert.strictEqual(A.channelsMove({ a: 1 }, { b: 2 }), false);
    assert.strictEqual(A.channelsMove({ a: NaN }, { a: NaN }), false, 'an unknown height on both poses is not a move');
    assert.strictEqual(A.posesMove(pose({}), pose({}), true), false);
    assert.strictEqual(A.posesMove(pose({}), pose({ zoom: 11 }), true), true);
    assert.strictEqual(A.posesMove(pose({}), pose({ elevation: 12 }), true), true);
    assert.strictEqual(A.posesMove(pose({}, { exaggeration: 1 }), pose({}, { exaggeration: 2 }), true), true);
    assert.strictEqual(A.posesMove(pose({}, { exaggeration: 1 }), pose({}, { exaggeration: 2 }), false), false, 'Smooth: the camera only');
});

test('frame runs: a moving camera renders every frame, a still one renders each date once', () => {
    const { A } = world();
    assert.deepStrictEqual(A.frameRuns({ totalFrames: 4, moving: true, stepLengths: [2] }), [{ start: 0, length: 1 }, { start: 1, length: 1 }, { start: 2, length: 1 }, { start: 3, length: 1 }]);
    assert.deepStrictEqual(A.frameRuns({ totalFrames: 12, moving: false, stepLengths: [3] }), [{ start: 0, length: 4 }, { start: 4, length: 4 }, { start: 8, length: 4 }]);
    assert.deepStrictEqual(A.frameRuns({ totalFrames: 5, moving: false, stepLengths: [] }), [{ start: 0, length: 5 }]);
    assert.deepStrictEqual(A.frameRuns({ totalFrames: 5, moving: false, stepLengths: [1] }), [{ start: 0, length: 5 }]);
    assert.deepStrictEqual(A.frameRuns({ totalFrames: 0, moving: true, stepLengths: [] }), []);
    assert.deepStrictEqual(A.runTiming({ start: 8, length: 4 }, 10), { timestamp: 0.8, duration: 0.4 });
});

test('the export settings have the reference defaults', () => {
    const { A } = world();
    assert.strictEqual(A.EXPORT_RESOLUTIONS.length, 7);
    assert.deepStrictEqual(A.resolutionOf('nope'), { label: '1080p FHD 16:9', width: 1920, height: 1080 });
    assert.deepStrictEqual(A.resolutionOf('Native'), { label: 'Native', width: 0, height: 0 });
    assert.deepStrictEqual(A.qualityOf('nope').extraFrames, 2);
    assert.strictEqual(A.qualityOf('hq').extraFrames, 10);
    assert.strictEqual(A.qualityOf('quick').extraFrames, 0);
    assert.strictEqual(A.avcLevel(640, 360), 'avc1.42E01E');
    assert.strictEqual(A.avcLevel(1280, 720), 'avc1.42E014');
    assert.strictEqual(A.avcLevel(1920, 1080), 'avc1.42E01F');
    assert.strictEqual(A.avcLevel(3840, 2160), 'avc1.42E028');
    assert.strictEqual(A.avcLevel(4096, 2304), 'avc1.42E033');
    near(A.DEFAULT_VFOV, 36.869898);
});

/* ── the engine ──────────────────────────────────────────────────────── */

test('without the 3D view there is nothing to animate', async () => {
    const w = world();
    w.viewer.open = false;
    assert.strictEqual(w.engine.capture(), null);
    assert.strictEqual(w.engine.setPose1(null), true, 'clearing a pose is allowed');
    assert.strictEqual(w.engine.play(), false);
    assert.strictEqual(await w.engine.exportVideo(), null);
    w.engine.toggleSpin();
    assert.strictEqual(w.engine.state.spinning, false);
});

test('poses are captured, kept and restored; pose 2 needs pose 1', () => {
    const w = world();
    const { engine, map, prefs } = w;
    assert.strictEqual(engine.setPose2(w.pose({ zoom: 12 })), false, 'no pose 1 yet');
    assert.strictEqual(engine.setPose1(w.pose({ lng: 1, lat: 2, zoom: 10, pitch: 30, bearing: 90 })), true);
    assert.strictEqual(engine.setPose2(w.pose({ lng: 3, lat: 4, zoom: 14, pitch: 60, bearing: 180 })), true);
    assert.deepStrictEqual(engine.state.pose1.pose, { lng: 1, lat: 2, zoom: 10, pitch: 30, bearing: 90, roll: 0, vfov: 36.869898, elevation: 100 });
    assert.strictEqual(engine.state.pose2.pose.zoom, 14);
    assert.deepStrictEqual(engine.state.pose1.numeric, { exaggeration: 1, lightAzimuth: 315, lightAltitude: 45 });
    assert.deepStrictEqual(engine.state.pose1.discrete, { 'sat-period': 'prezent' });
    assert.deepStrictEqual(JSON.parse(prefs.get('animation.pose2')).pose.lng, 3);
    // A new engine over the same store starts where the last one left off.
    const again = w.A.create({ raf: { request: () => 1, cancel() {} }, now: () => w.clock.t });
    assert.strictEqual(again.state.pose1.pose.lat, 2);
    assert.strictEqual(again.state.pose2.pose.zoom, 14);
    // Clearing pose 1 takes pose 2 with it.
    engine.setPose1(null);
    assert.strictEqual(engine.state.pose2, null);
    assert.strictEqual(JSON.parse(prefs.get('animation.pose2')), null);
    near(map.cam.zoom, 14);
});

test('a pose that is not a pose is refused', () => {
    const w = world();
    assert.strictEqual(w.engine.setPose1({ pose: { lng: 0, lat: 0, zoom: 'x', pitch: 0, bearing: 0, vfov: 40 } }), false);
    assert.strictEqual(w.engine.setPose1({}), false);
    assert.strictEqual(w.engine.state.pose1, null);
});

test('Play flies pose 1 → pose 2 with one jumpTo per frame, at a held height, and stops on pose 2', () => {
    const w = world();
    const { engine, map, viewer } = w;
    engine.setPose1(w.pose({ lng: 0, lat: 0, zoom: 10, pitch: 0, bearing: 0, elevation: 500 }));
    engine.setPose2(w.pose({ lng: 2, lat: 4, zoom: 14, pitch: 60, bearing: 90, elevation: 900 }));
    engine.set('loop', 'none');
    engine.set('durationSec', 1);
    map.calls.jump.length = 0;
    assert.strictEqual(engine.play(), true);
    assert.strictEqual(viewer.hold, true, 'the idle settle must not touch the camera');
    assert.strictEqual(map.cam.clamped, false);
    const seen = [];
    for (let i = 0; i < 400 && engine.state.playing; i++) { w.step(); seen.push(engine.state.progress); }
    assert.ok(!engine.state.playing);
    assert.ok(seen.length >= 60 && seen.length <= 66, 'about 63 frames in a second: ' + seen.length);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], 'progress only goes forward');
    assert.strictEqual(engine.state.progress, 1);
    near(map.cam.lng, 2); near(map.cam.lat, 4); near(map.cam.zoom, 14); near(map.cam.pitch, 60); near(map.cam.bearing, 90);
    near(map.cam.elevation, 900, 1e-6);
    assert.strictEqual(viewer.hold, false, 'the camera is handed back');
    // Every jump spells the height out: a straight line in height as well.
    assert.ok(map.calls.jump.length >= 60);
    map.calls.jump.forEach((jump) => {
        assert.ok('elevation' in jump, 'the jump carries the target height');
        assert.ok(jump.elevation >= 500 - 1e-6 && jump.elevation <= 900 + 1e-6);
    });
    assert.ok(map.calls.clamp.every((on) => on === false), 'the clamp stays off for the whole flight');
    assert.strictEqual(engine.play(0), true, 'Play again starts over');
    engine.stop();
    assert.strictEqual(engine.state.playing, false);
});

test('a pose without a height flies at the height playback started from', () => {
    const w = world();
    const { engine, map } = w;
    engine.setPose1(w.pose({ lng: 0, lat: 0, zoom: 10 }));
    engine.setPose2(w.pose({ lng: 1, lat: 0, zoom: 12 }));
    engine.state.pose1.pose.elevation = NaN;
    engine.state.pose2.pose.elevation = NaN;
    map.terrain.getElevationForLngLat = () => null;
    engine.set('loop', 'none');
    engine.set('durationSec', 0.5);
    engine.play();
    w.playUntilStopped();
    map.calls.jump.forEach((jump) => near(jump.elevation, 100, 1e-9));
});

test('Bounce plays back and forth; Forward restarts', () => {
    const w = world();
    const { engine } = w;
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 14 }));
    engine.set('durationSec', 0.5);
    engine.set('loop', 'bounce');
    engine.play();
    const seen = [];
    for (let i = 0; i < 200; i++) { w.step(); seen.push(engine.state.progress); }
    assert.ok(engine.state.playing, 'Bounce never ends');
    const peak = seen.indexOf(Math.max(...seen));
    assert.ok(peak > 20 && peak < 60, 'it reaches the far pose: ' + peak);
    assert.ok(seen[peak + 20] < seen[peak], 'and comes back');
    engine.stop();
    engine.set('loop', 'forward');
    engine.play();
    const again = [];
    for (let i = 0; i < 100; i++) { w.step(); again.push(engine.state.progress); }
    const top = again.indexOf(Math.max(...again));
    assert.ok(again[top + 1] < 0.2, 'Forward starts over from pose 1');
    engine.stop();
});

test('Complete steps the satellite period on the linear progress; Smooth leaves it alone', () => {
    const w = world();
    const { engine, sat } = w;
    engine.setPose1(w.pose({ zoom: 10, sat: '2012' }));
    engine.setPose2(w.pose({ zoom: 10, sat: 'prezent' }));
    engine.set('durationSec', 2);
    engine.set('loop', 'none');
    assert.deepStrictEqual(engine.stepInfo(), { label: 'Satellite period', count: 4, from: '2012', to: '2025', secondsEach: 0.5 });
    assert.strictEqual(engine.stepCount(), 4);
    sat.calls.length = 0;
    engine.play();
    const at = [];
    for (let i = 0; i < 400 && engine.state.playing; i++) { w.step(); at.push([engine.state.progress, sat.period]); }
    // The map shows the last pose's date (2025) when Play is pressed: the
    // flight starts by switching to pose 1's.
    assert.deepStrictEqual(sat.calls, [0, 1, 2, 3]);
    // Each date holds a quarter of the time (linear), not a share of the eased camera.
    const share = (period) => at.filter((row) => row[1] === period).length / at.length;
    for (const period of SAT) assert.ok(Math.abs(share(period) - 0.25) < 0.03, `${period}: ${share(period)}`);
    engine.set('smooth', true);
    assert.strictEqual(engine.stepInfo(), null);
    assert.strictEqual(engine.stepCount(), 1);
    sat.calls.length = 0;
    engine.play();
    w.playUntilStopped();
    assert.deepStrictEqual(sat.calls, []);
    // Backwards: the older date plays last.
    engine.set('smooth', false);
    engine.setPose1(w.pose({ zoom: 10, sat: '2021' }));
    engine.setPose2(w.pose({ zoom: 10, sat: '2018' }));
    sat.calls.length = 0;
    engine.play();
    w.playUntilStopped();
    assert.deepStrictEqual(sat.calls, [2, 1]);
});

test('"Wait for tiles while playing" holds the clock on a new date until its tiles are in', () => {
    const w = world();
    const { engine, map, sat, viewer } = w;
    engine.setPose1(w.pose({ zoom: 10, sat: '2012' }));
    engine.setPose2(w.pose({ zoom: 10, sat: '2018' }));
    engine.set('durationSec', 2);
    engine.set('loop', 'none');
    engine.set('waitTilesPlayback', true);
    let settleIn = 0;
    let seen = 0;
    let held = null;
    map.areTilesLoaded = () => settleIn <= 0;
    engine.play();
    const progress = [];
    for (let i = 0; i < 2000 && engine.state.playing; i++) {
        w.step();
        progress.push(engine.state.progress);
        if (sat.calls.length > seen) {
            // A date has just been written: the deck re-lays itself, and for
            // the second date its tiles need 20 more frames.
            seen = sat.calls.length;
            viewer.syncCount++;
            if (seen === 2) held = { at: progress.length - 1, value: progress[progress.length - 1] };
            settleIn = seen === 2 ? 20 : 1;
        }
        if (settleIn > 0) settleIn--;
    }
    assert.ok(!engine.state.playing);
    assert.ok(held, 'the step to the second date happened');
    assert.ok(held.value >= 0.5 && held.value < 0.52, 'at half time: ' + held.value);
    const still = progress.slice(held.at, held.at + 18);
    assert.ok(still.every((p) => p === held.value), 'the clock stood still while the tiles loaded: ' + still.join(','));
    assert.ok(progress[held.at + 25] > held.value, 'and moved on afterwards');
    // Without the switch nothing is held.
    engine.set('waitTilesPlayback', false);
    map.areTilesLoaded = () => true;
    sat.calls.length = 0;
    engine.play();
    const plain = [];
    for (let i = 0; i < 600 && engine.state.playing; i++) { w.step(); plain.push(engine.state.progress); }
    const plainStep = plain.findIndex((p) => p >= 0.5);
    assert.ok(plain[plainStep + 1] > plain[plainStep]);
});

test('the timeline slider shows a progress without playing', () => {
    const w = world();
    const { engine, map, viewer } = w;
    engine.setPose1(w.pose({ lng: 0, zoom: 10, bearing: 350 }));
    engine.setPose2(w.pose({ lng: 10, zoom: 14, bearing: 10 }));
    map.calls.jump.length = 0;
    engine.scrub(0.5);
    assert.strictEqual(engine.state.playing, false);
    assert.strictEqual(engine.state.progress, 0.5);
    assert.strictEqual(map.calls.jump.length, 1);
    near(map.cam.lng, 5); near(map.cam.zoom, 12); near(map.cam.bearing, 0);
    assert.strictEqual(viewer.hold, true);
    engine.scrub(7);
    assert.strictEqual(engine.state.progress, 1);
    engine.scrub(-1);
    assert.strictEqual(engine.state.progress, 0);
    // While playing, the slider moves the playhead.
    engine.set('loop', 'forward');
    engine.play();
    w.step(10);
    engine.scrub(0.9);
    near(engine.state.progress, 0.9, 0.02);
    engine.stop();
});

test('the 360° spin eases in, cruises at one turn in 30 s and eases out', () => {
    const w = world();
    const { engine, map } = w;
    engine.toggleSpin();
    assert.strictEqual(engine.state.spinning, true);
    const first = [];
    for (let i = 0; i < 10; i++) { const before = map.cam.bearing; w.step(); first.push(map.cam.bearing - before); }
    assert.ok(first[0] < 0.01 && first[9] > first[0], 'slow at first');
    w.step(240);   // 4 s more: the cruise is reached
    const before = map.cam.bearing;
    w.step(100);   // 1.6 s
    near(((map.cam.bearing - before + 360) % 360) / 1.6, 12, 0.05);
    const turned = (map.cam.bearing - 0 + 360) % 360;
    // 5.6 s: the 1.5 s ease-in covers 9°, the cruise 4.1 s × 12°/s = 49.2°.
    near(turned, 58.2, 0.2);
    engine.toggleSpin();
    assert.strictEqual(engine.state.spinning, true, 'it eases out before it stops');
    w.step(120);
    assert.strictEqual(engine.state.spinning, false);
    const rest = map.cam.bearing;
    w.step(10);
    assert.strictEqual(map.cam.bearing, rest);
});

test('the field of view eases to its new value in 800 ms, is remembered, and comes back after a flight', () => {
    const w = world();
    const { engine, map, prefs } = w;
    engine.setFov(40);
    w.step(25);
    assert.ok(map.cam.vfov > 36.9 && map.cam.vfov < 40, 'on its way');
    w.step(40);
    near(map.cam.vfov, 40, 1e-9);
    assert.strictEqual(engine.state.vfov, 40);
    assert.strictEqual(JSON.parse(prefs.get('animation.vfov')), 40);
    // Poses taken with a narrow lens; after the flight the view goes back to 40°.
    map.cam.vfov = 10;
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 12 }));
    engine.set('loop', 'none');
    engine.set('durationSec', 0.5);
    engine.setFov(40);
    w.step(80);
    engine.play();
    w.step(5);
    near(map.cam.vfov, 10, 1e-9, 'the flight uses the poses\' lens');
    w.playUntilStopped();
    w.step(80);
    near(map.cam.vfov, 40, 1e-9, 'and the setting is back');
    // Clamped to what a camera can do.
    engine.setFov(500);
    w.step(80);
    near(map.cam.vfov, 150, 1e-9);
});

test('a 3D view that just opened gets the remembered field of view', () => {
    const w = world();
    const { engine, viewer } = w;
    engine.setFov(10);
    w.step(80);
    const other = fakeMap();
    other.cam.vfov = 36.869898;
    viewer.map = other;
    engine.syncView();
    near(other.cam.vfov, 10, 1e-9);
    // The same view again is left alone.
    other.cam.vfov = 12;
    engine.syncView();
    near(other.cam.vfov, 12, 1e-9);
});

test('the settings are clamped, and a key that is not a setting is refused', () => {
    const w = world();
    const { engine } = w;
    engine.set('durationSec', 1000);
    assert.strictEqual(engine.state.durationSec, 300);
    engine.set('durationSec', 0.1);
    assert.strictEqual(engine.state.durationSec, 0.5);
    engine.set('fps', 0);
    assert.strictEqual(engine.state.fps, 1);
    engine.set('fps', 200.4);
    assert.strictEqual(engine.state.fps, 120);
    engine.set('tileTimeoutSec', -3);
    assert.strictEqual(engine.state.tileTimeoutSec, 1);
    engine.set('loop', 'sideways');
    assert.strictEqual(engine.state.loop, 'bounce');
    engine.set('resolution', 'nope');
    assert.strictEqual(engine.state.resolution, '1080p FHD 16:9');
    engine.set('quality', 'hq');
    assert.strictEqual(engine.state.quality, 'hq');
    engine.set('smooth', 1);
    assert.strictEqual(engine.state.smooth, true);
    engine.set('nope', 1);
    engine.set('playing', true);
    engine.set('progress', 0.5);
    assert.strictEqual(engine.state.playing, false);
    assert.strictEqual(engine.state.progress, 0);
    assert.ok('nope' in engine.state === false);
});

/* ── video export ────────────────────────────────────────────────────── */

test('a still camera over two satellite dates renders one frame per date and records a video', async () => {
    const w = world();
    const { engine, map, sat, draws, downloads, store } = w;
    engine.setPose1(w.pose({ zoom: 10, sat: '2018' }));
    engine.setPose2(w.pose({ zoom: 10, sat: '2021' }));
    engine.set('durationSec', 1);
    engine.set('fps', 10);
    engine.set('waitTilesExport', false);
    sat.calls.length = 0;
    const result = await w.pump(engine.exportVideo());
    assert.ok(result, 'the export finished');
    assert.strictEqual(draws.count, 2, 'one render per date, not ten');
    assert.strictEqual(draws.frames, 10, 'the recorder is fed every frame');
    // Each date is put on the map once; then the view goes back to pose 1's.
    assert.deepStrictEqual(sat.calls, [1, 2, 1]);
    assert.strictEqual(result.filename.endsWith('.webm'), true, 'no MediaBunny and no WebCodecs here: MediaRecorder');
    assert.strictEqual(result.record.width, 1920);
    assert.strictEqual(result.record.height, 1080);
    assert.strictEqual(result.record.fps, 10);
    assert.strictEqual(result.record.durationSec, 1);
    assert.strictEqual(result.record.name, '2018 → 2021 · 1920×1080');
    assert.strictEqual(result.saved, true);
    assert.ok(store.has('video.' + result.record.id));
    assert.deepStrictEqual(downloads, [result.filename]);
    // The view is put back as it was.
    assert.strictEqual(map.container.style.width, undefined);
    assert.strictEqual(map.container.style.position, undefined);
    assert.strictEqual(map.pixelRatio, 2);
    assert.strictEqual(engine.state.exporting, false);
    assert.strictEqual(engine.state.progress, 0);
    assert.strictEqual(w.viewer.hold, false);
    assert.strictEqual(map.cam.clamped, false);
    assert.strictEqual(FakeMediaRecorder.last.options.mimeType, 'video/webm;codecs=vp9');
    assert.strictEqual(engine.state.videos.length, 1);
    assert.strictEqual(engine.state.videos[0].blob, undefined, 'the list carries no blobs');
});

test('a moving camera renders every frame; Native keeps the canvas size (even)', async () => {
    const w = world();
    const { engine, map, draws } = w;
    engine.setPose1(w.pose({ zoom: 10, lng: 0 }));
    engine.setPose2(w.pose({ zoom: 12, lng: 1 }));
    engine.set('durationSec', 0.5);
    engine.set('fps', 10);
    engine.set('resolution', 'Native');
    engine.set('quality', 'quick');
    engine.set('waitTilesExport', false);
    map.canvas.width = 801;
    map.canvas.height = 601;
    const result = await w.pump(engine.exportVideo());
    assert.strictEqual(draws.count, 5);
    assert.strictEqual(result.record.width, 802);
    assert.strictEqual(result.record.height, 602);
    assert.strictEqual(result.record.name, 'Animation · 802×602');
    assert.strictEqual(map.container.style.width, undefined);
    near(map.cam.zoom, 10, 1e-9, 'back at pose 1');
});

test('"Wait for tiles" waits for each frame, and counts the ones that timed out', async () => {
    const w = world();
    const { engine, map, draws } = w;
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 11 }));
    engine.set('durationSec', 0.5);
    engine.set('fps', 4);
    engine.set('tileTimeoutSec', 1);
    map.areTilesLoaded = () => false;
    const result = await w.pump(engine.exportVideo());
    assert.strictEqual(draws.count, 2);
    assert.strictEqual(result.timedOut, 2);
    assert.deepStrictEqual(engine.state.status, { key: 'timedOut', params: { n: 2 } });
    // With the tiles in, nothing times out.
    map.areTilesLoaded = () => true;
    const again = await w.pump(engine.exportVideo());
    assert.strictEqual(again.timedOut, 0);
    assert.strictEqual(engine.state.status, null);
});

test('an export can be cancelled', async () => {
    const w = world();
    const { engine, draws } = w;
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 11 }));
    engine.set('durationSec', 2);
    engine.set('fps', 30);
    engine.set('waitTilesExport', false);
    const job = engine.exportVideo();
    await new Promise((resolve) => setImmediate(resolve));
    w.step(5);
    assert.strictEqual(engine.state.exporting, true);
    engine.cancelExport();
    const result = await w.pump(job);
    assert.strictEqual(result, null);
    assert.deepStrictEqual(engine.state.status, { key: 'cancelled', params: {} });
    assert.strictEqual(engine.state.exporting, false);
    assert.ok(draws.count < 60, 'it stopped early: ' + draws.count);
    assert.strictEqual(w.viewer.hold, false);
});

test('the saved videos: list, rename, download, delete', async () => {
    const w = world();
    const { engine } = w;
    assert.deepStrictEqual(await engine.refreshVideos(), []);
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 11 }));
    engine.set('durationSec', 0.5);
    engine.set('fps', 2);
    engine.set('waitTilesExport', false);
    const result = await w.pump(engine.exportVideo());
    const id = result.record.id;
    assert.strictEqual((await engine.refreshVideos()).length, 1);
    assert.strictEqual(await engine.renameVideo(id, '  My flight '), true);
    assert.strictEqual(engine.state.videos[0].name, 'My flight');
    assert.strictEqual(await engine.renameVideo('nope', 'x'), false);
    const blob = await engine.videoBlob(id);
    assert.ok(blob instanceof Blob);
    assert.strictEqual(blob.size, 64);
    assert.strictEqual(await engine.videoBlob('nope'), null);
    assert.strictEqual(await engine.deleteVideo(id), true);
    assert.strictEqual(engine.state.videos.length, 0);
});

test('a store that refuses the video still downloads it', async () => {
    const w = world();
    const { engine, downloads, root } = w;
    root.DetectLabToolsStore.set = () => Promise.resolve(false);
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.setPose2(w.pose({ zoom: 11 }));
    engine.set('durationSec', 0.5);
    engine.set('fps', 2);
    engine.set('waitTilesExport', false);
    const result = await w.pump(engine.exportVideo());
    assert.strictEqual(result.saved, false);
    assert.deepStrictEqual(engine.state.status, { key: 'notKept', params: {} });
    assert.strictEqual(downloads.length, 1);
});

test('the listener hears what changed', () => {
    const w = world();
    const { engine } = w;
    const reasons = [];
    const off = engine.subscribe((reason) => reasons.push(reason));
    engine.setPose1(w.pose({ zoom: 10 }));
    engine.set('fps', 30);
    engine.setFov(40);
    w.step(80);
    engine.toggleSpin();
    engine.toggleSpin();
    w.step(120);
    off();
    engine.set('fps', 60);
    assert.deepStrictEqual(reasons.slice(0, 4), ['poses', 'settings', 'fov', 'spin']);
    assert.ok(reasons.includes('spin') && reasons.filter((r) => r === 'spin').length === 2);
    assert.strictEqual(reasons.length, 5, 'nothing after unsubscribing');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ok  ' + name);
        } catch (error) {
            failed++;
            console.log('FAIL  ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
