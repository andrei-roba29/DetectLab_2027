/* ==========================================================================
 * DetectLab Tools — the Animation fold of the terrain sheet.
 *
 * The engine is js/tools-animation.js (poses, playback, the 360° spin, the
 * field of view, video export, the saved videos); this file is the controls.
 * Same shape as the other folds of the sheet: the sheet hands over an empty
 * <details> and gets { sync, translate } back.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/CameraUtilities.tsx.
 * ========================================================================== */
window.initToolsAnimation = function (section, ctx) {
    'use strict';
    const UI = window.DetectLabToolsUI;
    const A = window.DetectLabToolsAnimation;
    if (!UI || !A) return { sync() {}, translate() {}, onView() {} };
    /* One engine for every mount: the Tools-sheet fold (js/tools.js) and the
     * Animation window over the 3D view (js/map3d-terrain.js) show the same
     * poses, spin and exports, so a second A.create() would split the state.
     * The engine resolves the 3D map live through DetectLabMap3D.getMap(),
     * so sharing it across mounts is safe. ctx.engine still wins when given. */
    const E = (ctx && ctx.engine) ||
        (window.__dlSharedAnimationEngine || (window.__dlSharedAnimationEngine = A.create()));
    const icon = UI.icon;
    const { t, fmt } = UI.texts({
        title: ['Animation', 'Animație'],
        need3d: ['Open the 3D view to animate its camera.', 'Deschideți vizualizarea 3D pentru a-i anima camera.'],
        open3d: ['Open 3D view', 'Deschide vizualizarea 3D'],
        openFailed: ['The 3D view could not be opened.', 'Vizualizarea 3D nu a putut fi deschisă.'],
        needPremium: ['The 3D view requires Premium.', 'Vizualizarea 3D necesită Premium.'],
        fovGroup: ['Animation & FOV', 'Animație și FOV'],
        keyframes: ['Keyframes', 'Chei de animație'],
        complete: ['Complete', 'Complet'], smooth: ['Smooth', 'Lin'],
        modeTip: [
            'Smooth: animates only camera poses. Complete: also animates the terrain exaggeration, the light and the satellite period.',
            'Lin: animează doar pozele camerei. Complet: animează și exagerarea reliefului, lumina și perioada satelitului.'
        ],
        setPose1: ['Set Pose 1', 'Setează poza 1'], pose1: ['Pose 1', 'Poza 1'],
        setPose2: ['Set Pose 2', 'Setează poza 2'], pose2: ['Pose 2', 'Poza 2'],
        pose2Tip: ['Set Pose 1 first', 'Setați mai întâi poza 1'],
        play: ['Play', 'Redă'], stop: ['Stop', 'Oprește'],
        spin: ['360°', '360°'],
        duration: ['Duration (s)', 'Durată (s)'],
        loop: ['Loop', 'Buclă'],
        loopNone: ['None', 'Fără'], loopForward: ['Forward ↻', 'Înainte ↻'], loopBounce: ['Bounce ↔', 'Înapoi și înainte ↔'],
        steps: ['{label}: {n} dates, {from} → {to}, {each} s each', '{label}: {n} date, {from} → {to}, câte {each} s fiecare'],
        waitPlayback: ['Wait for tiles while playing', 'Așteaptă dalele în timpul redării'],
        waitPlaybackTip: [
            'Live playback stops its clock on each new date until the 3D view has its tiles (exports have their own switch below).',
            'Redarea live își oprește ceasul la fiecare dată nouă până când vizualizarea 3D își are dalele (exportul are propriul comutator mai jos).'
        ],
        exportGroup: ['Export Video', 'Export video'],
        resolution: ['Resolution', 'Rezoluție'], fps: ['FPS', 'FPS'], quality: ['Render quality', 'Calitatea randării'],
        waitExport: ['Wait for tiles', 'Așteaptă dalele'],
        waitExportTip: [
            'Before each frame, wait until the 3D view has loaded its tiles and stopped drawing: every frame complete, a pre-rendered look. Off: capture whatever is on screen.',
            'Înainte de fiecare cadru, așteptați până când vizualizarea 3D și-a încărcat dalele și nu mai desenează: fiecare cadru complet, un aspect pre-randat. Oprit: se capturează ce este pe ecran.'
        ],
        timeout: ['Timeout per frame (s)', 'Timeout per cadru (s)'],
        timeoutTip: ['Longest wait per frame, in seconds: the frame is captured anyway after it.', 'Cea mai lungă așteptare per cadru, în secunde: cadrul este capturat oricum după ea.'],
        export: ['Export Video', 'Export video'], exporting: ['Exporting…', 'Se exportă…'], cancel: ['Cancel', 'Anulează'],
        exportTip: ['Capture both poses first', 'Capturați mai întâi ambele poze'],
        statusWaiting: ['Waiting for tiles — frame {i} of {n}…', 'Se așteaptă dalele — cadrul {i} din {n}…'],
        statusTimedOut: ['{n} frame(s) captured before their tiles finished loading (timeout).', '{n} cadru(e) capturate înainte ca dalele să se încarce complet (timeout).'],
        statusNotKept: ['The video was downloaded but could not be kept in the browser\'s list.', 'Videoclipul a fost descărcat, dar nu a putut fi păstrat în lista browserului.'],
        statusCancelled: ['Export cancelled.', 'Export anulat.'],
        statusFailed: ['Export failed: {why}', 'Export eșuat: {why}'],
        exported: ['Video exported: {name}', 'Videoclip exportat: {name}'],
        videos: ['Saved videos', 'Videoclipuri salvate'],
        noVideos: ['No exported videos yet.', 'Niciun videoclip exportat încă.'],
        rename: ['Rename', 'Redenumește'], download: ['Download', 'Descarcă'], remove: ['Delete', 'Șterge'],
        need3dToast: ['Open the 3D view first.', 'Deschideți mai întâi vizualizarea 3D.']
    });
    const CODEC_NAMES = { mp4: 'MP4', h264: 'H.264', webm: 'WebM' };
    const find = (selector) => section.querySelector(selector);
    const raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : (fn) => setTimeout(fn, 16);

    section.innerHTML = `
        <summary><span data-tl="title"></span></summary>
        <div class="tl-body">
            <div class="tl-need3d" data-need3d hidden>
                <p class="tl-hint" data-tl="need3d"></p>
                <button type="button" class="tl-btn" data-action="open3d" data-tl="open3d"></button>
            </div>
            <div class="tl-group" data-tl="fovGroup"></div>
            <div class="tl-row tl-row-3">
                <button type="button" class="tl-btn" data-action="fov40">VFOV 40°</button>
                <button type="button" class="tl-btn" data-action="spin" aria-pressed="false"></button>
                <button type="button" class="tl-btn" data-action="fov10">VFOV 10°</button>
            </div>
            <div class="tl-group-head">
                <span class="tl-group" data-tl="keyframes"></span>
                <label class="tl-switch" data-mode-tip>
                    <span data-tl="complete"></span><input type="checkbox" data-key="smooth"><i></i><span data-tl="smooth"></span>
                </label>
            </div>
            <div class="tl-row tl-row-3">
                <button type="button" class="tl-btn" data-action="pose1"></button>
                <button type="button" class="tl-btn" data-action="play" aria-pressed="false"></button>
                <button type="button" class="tl-btn" data-action="pose2"></button>
            </div>
            <div class="tl-poses" data-poses></div>
            <div class="tl-timeline">
                <span data-out="elapsed"></span>
                <input type="range" min="0" max="100" step="0.5" data-action="progress" data-tl-title="keyframes">
                <span data-out="total"></span>
            </div>
            <div class="tl-row tl-row-2">
                <label class="tl-field"><span class="tl-label" data-tl="duration"></span>
                    <span class="tl-input-unit"><input type="number" class="tl-input" min="0.5" max="300" step="0.5" data-key="durationSec"><span class="tl-unit">s</span></span></label>
                <label class="tl-field"><span class="tl-label" data-tl="loop"></span>
                    <select class="tl-select" data-key="loop">
                        <option value="none" data-tl="loopNone"></option>
                        <option value="forward" data-tl="loopForward"></option>
                        <option value="bounce" data-tl="loopBounce"></option>
                    </select></label>
            </div>
            <div data-steps hidden>
                <p class="tl-hint" data-steps-line></p>
                <div class="tl-row"><label class="tl-switch" data-wait-tip><input type="checkbox" data-key="waitTilesPlayback"><i></i><span data-tl="waitPlayback"></span></label></div>
            </div>
            <div class="tl-group" data-tl="exportGroup"></div>
            <div class="tl-row tl-row-export">
                <label class="tl-field"><span class="tl-label" data-tl="resolution"></span>
                    <select class="tl-select" data-key="resolution"></select></label>
                <label class="tl-field tl-narrow"><span class="tl-label" data-tl="fps"></span>
                    <input type="number" class="tl-input" min="1" max="120" step="1" data-key="fps"></label>
                <label class="tl-field"><span class="tl-label" data-tl="quality"></span>
                    <select class="tl-select" data-key="quality"></select></label>
            </div>
            <div class="tl-row">
                <label class="tl-switch tl-grow" data-export-tip><input type="checkbox" data-key="waitTilesExport"><i></i><span data-tl="waitExport"></span></label>
                <span class="tl-input-unit" data-timeout-tip><input type="number" class="tl-input tl-input-narrow" min="1" max="300" step="1" data-key="tileTimeoutSec" data-tl-aria="timeout"><span class="tl-unit">s</span></span>
            </div>
            <button type="button" class="tl-btn tl-btn-wide" data-action="export"></button>
            <p class="tl-note" data-status role="status" hidden></p>
            <div class="tl-videos" data-videos></div>
        </div>`;

    const el = {
        need3d: find('[data-need3d]'),
        spin: find('[data-action="spin"]'),
        pose1: find('[data-action="pose1"]'),
        pose2: find('[data-action="pose2"]'),
        play: find('[data-action="play"]'),
        poses: find('[data-poses]'),
        progress: find('[data-action="progress"]'),
        elapsed: find('[data-out="elapsed"]'),
        total: find('[data-out="total"]'),
        steps: find('[data-steps]'),
        stepsLine: find('[data-steps-line]'),
        export: find('[data-action="export"]'),
        status: find('[data-status]'),
        videos: find('[data-videos]')
    };
    const inputs = {};
    section.querySelectorAll('[data-key]').forEach((input) => { inputs[input.dataset.key] = input; });
    find('[data-key="resolution"]').innerHTML = A.EXPORT_RESOLUTIONS.map((r) => `<option value="${UI.esc(r.label)}">${UI.esc(r.label)}</option>`).join('');
    find('[data-key="quality"]').innerHTML = A.RENDER_QUALITY_OPTIONS.map((q) => `<option value="${UI.esc(q.value)}">${UI.esc(q.label)}</option>`).join('');

    const setValue = (input, value) => {
        if (document.activeElement !== input && input.value !== String(value)) input.value = value;
    };
    const formatBytes = (bytes) => {
        const n = Number(bytes) || 0;
        if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
        if (n >= 1024) return Math.round(n / 1024) + ' KB';
        return n + ' B';
    };
    const poseLine = (p) => (p ? `z${p.pose.zoom.toFixed(1)} ${p.pose.lng.toFixed(2)}°/${p.pose.lat.toFixed(2)}°` : '');

    /* ── what the panel shows ──────────────────────────────────────────── */

    function renderTimeline() {
        const s = E.state;
        const canPlay = !!(s.pose1 && s.pose2);
        el.elapsed.textContent = (canPlay ? s.progress * s.durationSec : 0).toFixed(1) + 's';
        el.total.textContent = canPlay ? s.durationSec.toFixed(1) + 's' : '--';
        if (!dragging) el.progress.value = String(Math.round(s.progress * 100));
    }
    function renderStatus() {
        const s = E.state;
        const text = s.status
            ? fmt(s.status.key === 'waiting' ? 'statusWaiting' : s.status.key === 'timedOut' ? 'statusTimedOut' : s.status.key === 'notKept' ? 'statusNotKept' : s.status.key === 'cancelled' ? 'statusCancelled' : 'statusFailed', s.status.params)
            : '';
        el.status.hidden = !text;
        el.status.textContent = text;
        el.status.classList.toggle('is-error', !!s.status && (s.status.key === 'failed' || s.status.key === 'notKept'));
    }
    function renderVideos() {
        const list = E.state.videos;
        if (!list.length) {
            el.videos.innerHTML = `<p class="tl-hint">${UI.esc(t('noVideos'))}</p>`;
            return;
        }
        el.videos.innerHTML = `<div class="tl-group">${UI.esc(t('videos'))}</div>` + list.map((v) => `
            <div class="tl-video" data-id="${UI.esc(v.id)}">
                <button type="button" class="tl-video-name" data-action="rename" title="${UI.esc(t('rename'))}" aria-label="${UI.esc(t('rename'))}">${UI.esc(v.name)}</button>
                <span class="tl-video-meta">${UI.esc(`${new Date(v.createdAt).toLocaleString()} · ${(v.durationSec || 0).toFixed(1)}s · ${v.width}×${v.height} · ${formatBytes(v.sizeBytes)}`)}</span>
                <span class="tl-head-actions">
                    <button type="button" class="tl-icon" data-action="download" title="${UI.esc(t('download'))}" aria-label="${UI.esc(t('download'))}">${icon('download')}</button>
                    <button type="button" class="tl-icon" data-action="remove" title="${UI.esc(t('remove'))}" aria-label="${UI.esc(t('remove'))}">${icon('trash')}</button>
                </span>
            </div>`).join('');
    }
    function render() {
        const s = E.state;
        const has3d = !!E.getMap();
        const busy = s.exporting;
        const canPlay = !!(s.pose1 && s.pose2) && has3d;
        el.need3d.hidden = has3d;
        section.querySelectorAll('[data-action="fov40"], [data-action="fov10"], [data-action="spin"], [data-action="pose1"]').forEach((b) => { b.disabled = !has3d || busy; });
        el.spin.textContent = s.spinning ? t('stop') : t('spin');
        el.spin.setAttribute('aria-pressed', String(s.spinning));
        el.spin.classList.toggle('is-on', s.spinning);
        find('[data-mode-tip]').title = t('modeTip');
        find('[data-wait-tip]').title = t('waitPlaybackTip');
        find('[data-export-tip]').title = t('waitExportTip');
        find('[data-timeout-tip]').title = t('timeoutTip');
        inputs.smooth.checked = s.smooth;
        inputs.smooth.disabled = busy;
        el.pose1.textContent = s.pose1 ? t('pose1') + ' ✓' : t('setPose1');
        el.pose1.classList.toggle('is-set', !!s.pose1);
        el.pose2.textContent = s.pose2 ? t('pose2') + ' ✓' : t('setPose2');
        el.pose2.classList.toggle('is-set', !!s.pose2);
        el.pose2.disabled = !has3d || busy || !s.pose1;
        el.pose2.title = s.pose1 ? '' : t('pose2Tip');
        el.play.innerHTML = s.playing ? icon('stop') + `<span>${UI.esc(t('stop'))}</span>` : icon('play') + `<span>${UI.esc(t('play'))}</span>`;
        el.play.setAttribute('aria-pressed', String(s.playing));
        el.play.classList.toggle('is-on', s.playing);
        el.play.disabled = !canPlay || busy;
        el.poses.innerHTML = s.pose1 || s.pose2
            ? `<span title="${UI.esc(s.pose1 ? JSON.stringify(s.pose1.pose, null, 2) : '')}">${UI.esc(poseLine(s.pose1))}</span><span title="${UI.esc(s.pose2 ? JSON.stringify(s.pose2.pose, null, 2) : '')}">${UI.esc(poseLine(s.pose2))}</span>`
            : '';
        el.progress.disabled = !canPlay || busy;
        renderTimeline();
        setValue(inputs.durationSec, s.durationSec);
        inputs.durationSec.disabled = busy;
        inputs.loop.value = s.loop;
        inputs.loop.disabled = busy;
        const info = E.stepInfo();
        el.steps.hidden = !info;
        if (info) el.stepsLine.textContent = fmt('steps', { label: info.label, n: info.count, from: info.from, to: info.to, each: info.secondsEach.toFixed(2) });
        inputs.waitTilesPlayback.checked = s.waitTilesPlayback;
        inputs.waitTilesPlayback.disabled = busy;
        inputs.resolution.value = s.resolution;
        inputs.resolution.disabled = busy;
        setValue(inputs.fps, s.fps);
        inputs.fps.disabled = busy;
        inputs.quality.value = s.quality;
        inputs.quality.disabled = busy;
        inputs.waitTilesExport.checked = s.waitTilesExport;
        inputs.waitTilesExport.disabled = busy;
        setValue(inputs.tileTimeoutSec, s.tileTimeoutSec);
        inputs.tileTimeoutSec.disabled = busy || !s.waitTilesExport;
        if (busy) {
            const percent = Math.round(s.exportProgress * 100);
            const codec = CODEC_NAMES[s.exportCodec] || '';
            el.export.innerHTML = `<span class="tl-spin" aria-hidden="true">${icon('spinner')}</span>` +
                `<span class="tl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></span>` +
                `<span class="tl-bar-text">${UI.esc(codec ? percent + '% · ' + codec : t('exporting'))}</span>`;
            el.export.title = t('cancel');
            el.export.disabled = false;
        } else {
            el.export.innerHTML = icon('film') + `<span>${UI.esc(t('export'))}</span>`;
            el.export.title = canPlay ? '' : t('exportTip');
            el.export.disabled = !canPlay;
        }
        renderStatus();
    }

    /* ── what the controls do ──────────────────────────────────────────── */

    let dragging = false;
    let pending = null;
    let frame = 0;
    function schedule(kind) {
        pending = pending === 'full' || kind === 'full' ? 'full' : kind;
        if (frame) return;
        frame = raf(() => {
            frame = 0;
            const what = pending;
            pending = null;
            if (what === 'progress') renderTimeline();
            else if (what === 'videos') renderVideos();
            else render();
        });
    }
    E.subscribe((reason) => schedule(reason === 'progress' ? 'progress' : reason === 'videos' ? 'videos' : 'full'));

    function capturePose(which) {
        const snapshot = E.capture();
        if (!snapshot) {
            UI.toast(t('need3dToast'), 'error');
            return;
        }
        if (which === 1) E.setPose1(snapshot);
        else E.setPose2(snapshot);
    }
    function startRename(row) {
        const id = row.dataset.id;
        const name = row.querySelector('.tl-video-name');
        if (!name) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'tl-input tl-video-rename';
        input.value = name.textContent;
        input.setAttribute('aria-label', t('rename'));
        let done = false;
        const finish = (commit) => {
            if (done) return;
            done = true;
            if (commit && input.value.trim() && input.value.trim() !== name.textContent) E.renameVideo(id, input.value);
            else renderVideos();
        };
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') finish(true);
            else if (event.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
        name.replaceWith(input);
        input.focus();
        input.select();
    }

    section.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button || !section.contains(button) || button.disabled) return;
        const s = E.state;
        const action = button.dataset.action;
        if (action === 'open3d') {
            const viewer = window.DetectLabMap3D;
            if (!viewer || typeof viewer.open !== 'function') return;
            // The deck's own gate (js/map3d-terrain.js) refuses without
            // Premium; say so here instead of "could not be opened".
            if (!(typeof window._dlIsPremium === 'function' && window._dlIsPremium())) {
                UI.toast(t('needPremium'), 'error');
                return;
            }
            Promise.resolve(viewer.open()).then((ok) => { if (!ok) UI.toast(t('openFailed'), 'error'); }).catch(() => UI.toast(t('openFailed'), 'error'));
        } else if (action === 'fov40') E.setFov(40);
        else if (action === 'fov10') E.setFov(10);
        else if (action === 'spin') E.toggleSpin();
        else if (action === 'pose1') capturePose(1);
        else if (action === 'pose2') capturePose(2);
        else if (action === 'play') {
            if (s.playing) E.stop();
            else E.play(s.progress >= 1 ? 0 : s.progress);
        } else if (action === 'export') {
            if (s.exporting) {
                E.cancelExport();
                return;
            }
            E.exportVideo().then((result) => {
                if (result) UI.toast(fmt('exported', { name: result.filename }));
                else if (E.state.status && E.state.status.key === 'failed') UI.toast(fmt('statusFailed', E.state.status.params), 'error');
            }).catch((error) => UI.toast(String(error && error.message ? error.message : error), 'error'));
        } else if (action === 'rename') startRename(button.closest('.tl-video'));
        else if (action === 'download' || action === 'remove') {
            const id = button.closest('.tl-video').dataset.id;
            if (action === 'remove') {
                E.deleteVideo(id);
                return;
            }
            E.videoBlob(id).then((blob) => {
                if (!blob) return;
                const meta = E.state.videos.find((v) => v.id === id);
                const extension = blob.type.indexOf('mp4') !== -1 ? 'mp4' : blob.type.indexOf('h264') !== -1 ? 'h264' : 'webm';
                UI.download(blob, (meta ? meta.name : 'DetectLab-animation').replace(/[^\w.\-→× ]+/g, '_') + '.' + extension);
            });
        }
    });
    section.addEventListener('input', (event) => {
        const target = event.target;
        if (target === el.progress) {
            E.scrub(Number(target.value) / 100);
            return;
        }
        const key = target.dataset.key;
        if (key === 'durationSec' || key === 'fps' || key === 'tileTimeoutSec') {
            const value = Number(target.value);
            // An empty or half-typed field is left alone until it is valid.
            if (target.value !== '' && Number.isFinite(value) && value > 0) E.set(key, value);
        }
    });
    section.addEventListener('change', (event) => {
        const target = event.target;
        const key = target.dataset.key;
        if (!key) return;
        if (target.type === 'checkbox') E.set(key, target.checked);
        else if (target.tagName === 'SELECT') E.set(key, target.value);
        else {
            const value = Number(target.value);
            E.set(key, target.value !== '' && Number.isFinite(value) && value > 0 ? value : E.state[key]);
            target.value = String(E.state[key]);
        }
    });
    el.progress.addEventListener('pointerdown', () => { dragging = true; });
    ['pointerup', 'pointercancel', 'change'].forEach((type) => el.progress.addEventListener(type, () => { dragging = false; }));

    function onView() {
        E.syncView();
        render();
    }
    function sync() {
        onView();
        E.refreshVideos();
    }
    function translate() {
        UI.labels(section, t);
        render();
        renderVideos();
    }
    translate();
    return { sync, translate, onView, engine: E };
};
