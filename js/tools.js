/* ==========================================================================
 * DetectLab Tools — the four folds of the terrain sheet, and the map clicks
 * they share.
 *
 *   window.initDetectLabTools(body)   the sheet's .ts-body, with four empty
 *                                     <details> in it: Drawing, Elevation
 *                                     Picker, Sun Shadow Calculator, Animation
 *                                     → { sync, translate }
 *   window.DetectLabTools.ready()     the tools once their files are loaded
 *
 * The tools' own files (js/tools-*.js, about 430 KB) are fetched the first
 * time one of the four folds is opened, not with the shell: the sheet is on
 * every page, the tools are not. Until then sync() and translate() do nothing,
 * and are replayed once the files are in.
 *
 * One tool at a time has the map's clicks, as in terrain-viewer
 * (lib/map-click-tools.ts): the two click tools (Elevation Picker, Sun Shadow
 * Calculator) exclude each other, and either of them puts the drawings in the
 * idle mode — they stay on the map but cannot be selected or dragged until the
 * click tool lets go. Picking a drawing mode switches the click tools off.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt).
 * ========================================================================== */
window.initDetectLabTools = function (body) {
    'use strict';
    const VERSION = '20261231-animation-panel';
    /* In dependency order: the engines read each other's globals as they load. */
    const FILES = [
        'tools-store', 'tools-ui', 'tools-solar', 'tools-elevation', 'tools-routing',
        'tools-drawing-format', 'tools-map', 'tools-profile-chart', 'tools-drawing',
        'tools-drawing-ui', 'tools-elevation-ui', 'tools-solar-ui',
        'tools-animation', 'tools-animation-ui'
    ];
    const folds = {
        drawing: body.querySelector('#tsToolsDrawing'),
        elevation: body.querySelector('#tsToolsElevation'),
        sun: body.querySelector('#tsToolsSun'),
        animation: body.querySelector('#tsToolsAnimation')
    };
    const list = Object.keys(folds).map((name) => folds[name]);
    const idle = { sync() {}, translate() {}, tools: null };
    if (list.some((fold) => !fold)) return idle;

    let tools = null;
    let loading = null;

    function inject() {
        return new Promise((resolve, reject) => {
            let left = FILES.length;
            const failed = (name) => reject(new Error('Could not load js/' + name + '.js'));
            FILES.forEach((name, i) => {
                const script = document.createElement('script');
                /* Not async: the files are fetched together but run in the
                 * order they were added, which is their dependency order. */
                script.async = false;
                script.src = 'js/' + name + '.js?v=' + VERSION;
                script.onload = () => { if (--left === 0) resolve(); };
                script.onerror = () => failed(name);
                document.head.appendChild(script);
            });
        });
    }

    function build() {
        const M = window.DetectLabToolsMap;
        const D = window.DetectLabToolsDrawing;
        const UI = window.DetectLabToolsUI;
        const inits = [window.initToolsDrawing, window.initToolsElevation, window.initToolsSunShadow, window.initToolsAnimation];
        if (!M || !D || !UI || inits.some((init) => typeof init !== 'function')) return null;

        /** The click tool that has the map: 'elevation' | 'sun' | null. */
        let current = null;
        const clickTools = { elevation: null, sun: null };
        const ctx = {
            /** Take the map's clicks; every other click tool lets go. */
            claim(tool) {
                current = tool;
                Object.keys(clickTools).forEach((name) => {
                    if (name !== tool && clickTools[name]) clickTools[name].setActive(false);
                });
                D.setIdle(true);
            },
            /** Give them back; the drawings can be selected again. */
            release(tool) {
                if (current !== tool) return;
                current = null;
                D.setIdle(false);
            }
        };

        const drawing = window.initToolsDrawing(folds.drawing, ctx);
        const elevation = window.initToolsElevation(folds.elevation, ctx);
        const sun = window.initToolsSunShadow(folds.sun, ctx);
        const animation = window.initToolsAnimation(folds.animation, ctx);
        clickTools.elevation = elevation;
        clickTools.sun = sun;
        const all = [drawing, elevation, sun, animation];

        /* A drawing mode was picked: the tool switched on wins. */
        D.onClaim = () => {
            current = null;
            Object.keys(clickTools).forEach((name) => {
                if (clickTools[name]) clickTools[name].setActive(false);
            });
        };
        /* A click on the map goes to the click tool that has it. With none on,
         * the drawings' own handlers (Terra Draw) see it. */
        M.onClick((point) => {
            if (current && clickTools[current]) clickTools[current].onMapClick(point);
        });
        /* The map on screen changed (2D ⇄ 3D, or the first one appeared). */
        M.onView(() => {
            [elevation, sun, animation].forEach((tool) => {
                if (tool.onView) tool.onView();
            });
        });
        M.start();

        return {
            sync() {
                all.forEach((tool) => { if (tool.sync) tool.sync(); });
            },
            translate() {
                all.forEach((tool) => { if (tool.translate) tool.translate(); });
            },
            tools: { drawing, elevation, sun, animation }
        };
    }

    function ready() {
        if (!loading) {
            loading = inject().then(() => {
                tools = build();
                if (!tools) throw new Error('The tools did not start');
                tools.sync();
                tools.translate();
                return tools;
            }).catch((error) => {
                loading = null;
                console.error('[Tools] not loaded:', error);
                throw error;
            });
        }
        return loading;
    }

    list.forEach((fold) => {
        fold.addEventListener('toggle', () => {
            if (!fold.open) return;
            ready().catch(() => {
                const note = fold.querySelector('.tl-load-error');
                if (note) note.hidden = false;
            });
        });
        /* What a fold shows if its files cannot be fetched (offline, first visit). */
        const note = document.createElement('p');
        note.className = 'tl-note is-error tl-load-error';
        note.hidden = true;
        note.textContent = window._currentLang && window._currentLang() === 'ro'
            ? 'Instrumentele nu au putut fi încărcate. Verificați conexiunea și redeschideți secțiunea.'
            : 'The tools could not be loaded. Check the connection and open the section again.';
        fold.appendChild(note);
    });

    /* The Elevation Picker is also offered in the layers window, right under
     * Lighting Effects. There is ONE picker (one point, one profile): the place
     * where it is opened gets it, the other keeps a closed header in its spot.
     * (.vm-sun is the layers-window skin, css/tools.css.) */
    const pickerStub = document.createElement('details');
    pickerStub.className = 'ts-tools';
    pickerStub.appendChild(document.createElement('summary'));
    const nameStub = () => {
        pickerStub.firstChild.textContent = window._currentLang && window._currentLang() === 'ro'
            ? 'Selector de elevație' : 'Elevation Picker';
    };
    const lighting = document.querySelector('#vizPanel [data-mode="lighting"]');
    if (lighting) {
        pickerStub.classList.add('vm-sun');
        nameStub();
        lighting.after(pickerStub);
        pickerStub.addEventListener('toggle', () => {
            if (!pickerStub.open) return;
            const picker = folds.elevation;
            const here = document.createComment('');
            pickerStub.replaceWith(here);
            picker.replaceWith(pickerStub);
            here.replaceWith(picker);
            const inPanel = picker.parentNode === lighting.parentNode;
            picker.classList.toggle('vm-sun', inPanel);
            pickerStub.classList.toggle('vm-sun', !inPanel);
            pickerStub.open = false;
            picker.open = true;
        });
    }

    const api = {
        /** The sheet's sync(): the tools are not loaded yet → nothing to do. */
        sync() {
            if (tools) tools.sync();
        },
        translate() {
            nameStub();
            if (tools) tools.translate();
        },
        get tools() { return tools ? tools.tools : null; },
        ready
    };
    window.DetectLabTools = api;
    return api;
};
